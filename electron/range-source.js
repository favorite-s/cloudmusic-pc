/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { DESKTOP_UA, isCloud189Host } from './cloud.js';
import { validatePartialResponse, EntityGuard } from './transferGuard.js';

/** Range 请求带 Cookie 的白名单：只有 cloud.189.cn 及子域；第三方 CDN 直链一律不带。 */
export function rangeCookieForUrl(url, cookie) {
  try {
    return cookie && isCloud189Host(new URL(url).hostname) ? cookie : '';
  } catch {
    return '';
  }
}

const BLOCK_SIZE = 64 * 1024;
const DEFAULT_CONCURRENCY = 2;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError() {
  const err = new Error('已取消');
  err.name = 'AbortError';
  return err;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '?';
  }
}

/**
 * 把一段 CDN 文件拆成 64KB Range 块并行抓取，再按顺序交给 onChunk。
 *
 * 天翼云盘最终 CDN 链接自带 x-obs-traffic-limit=409600（约 50KB/s 单连接），
 * 因此在线播放 / 下载都必须并行 Range。块返回 401/403/410 时先刷新直链再重试，
 * 其它错误退避重试；全部失败才向上抛错。
 */
export async function pumpRange({
  cloud,
  songId,
  url,
  cookie,
  totalSize,
  start = 0,
  end,
  onChunk,
  logger,
  purpose = 'stream',
  concurrency = DEFAULT_CONCURRENCY,
  blockSize = BLOCK_SIZE,
  signal,
  validatorState = null,
}) {
  const total = Number(totalSize);
  if (!Number.isFinite(total) || total <= 0) throw new Error('未知文件大小');
  start = Math.max(0, Math.min(Math.floor(start), total - 1));
  end = Math.max(start, Math.min(Math.floor(end == null ? total - 1 : end), total - 1));
  const startBlock = Math.floor(start / blockSize);
  const endBlock = Math.floor(end / blockSize);

  let currentUrl = url;
  let stopped = false;
  let fatal = null;
  let refreshPromise = null;
  let lastRefreshAt = 0;
  let nextFetch = startBlock;
  const entity = validatorState?.guard || new EntityGuard(total, validatorState?.expectedValidator || null);
  // 滑动窗口：最多只预读 concurrency+2 个 64KB 块（约 0.5MB），避免整首歌的
  // ArrayBuffer 都堆在主进程内存里（68–150MB 单曲有 OOM 风险）。
  let consumed = startBlock - 1;
  const maxLeadBlocks = concurrency + 2;
  let inFlight = 0;
  const results = new Map();
  const waiters = new Map();
  const controllers = new Set();
  const log = (message) => {
    if (logger) logger.log(`[${purpose}] ${message}`);
  };
  // 直链刷新会顶掉旧签名：多个并发块同时收到 403 时，只允许一个刷新，其余复用新链；
  // 两次刷新之间留冷却时间。后台预加载用更长冷却压住 403 重试风暴，在线播放则尽快恢复。
  const refreshCooldownMs = purpose === 'preload' ? 1500 : 600;
  // 403 多数是 CDN 瞬时抖动；刷新直链会顶掉旧签名，反而让其它并发块一起 403。
  // 播放流先同 URL 退避重试 2 次（160ms）再刷新，刷新后仍保留同 URL 重试机会；
  // 预加载继续保持 1 次更长的退避，避免和播放抢链路。
  const sameUrlRetryLimit = purpose === 'preload' ? 1 : 2;
  const sameUrlRetryDelay = purpose === 'preload' ? 300 : 160;

  const stop = () => {
    stopped = true;
    for (const controller of controllers) {
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
    }
    for (const waiter of waiters.values()) waiter.reject(abortError());
    waiters.clear();
  };

  if (signal) {
    if (signal.aborted) throw abortError();
    signal.addEventListener('abort', stop, { once: true });
  }

  const refreshUrl = async () => {
    if (refreshPromise) return refreshPromise;
    const wait = Math.max(0, refreshCooldownMs - (Date.now() - lastRefreshAt));
    if (wait > 0) {
      await sleep(wait);
      if (refreshPromise) return refreshPromise;
      // 冷却期间已有别的块刷新过：直接复用当前直链。
      if (Date.now() - lastRefreshAt < refreshCooldownMs) return currentUrl;
    }
    lastRefreshAt = Date.now();
    refreshPromise = cloud
      .resolveSong(songId, { force: true })
      .then((fresh) => {
        currentUrl = fresh;
        log(`url refreshed id=${songId} host=${hostOf(fresh)}`);
        return fresh;
      })
      .finally(() => {
        refreshPromise = null;
      });
    return refreshPromise;
  };

  const fetchBlock = async (index) => {
    const blockStart = index * blockSize;
    const blockEnd = Math.min(blockStart + blockSize - 1, total - 1);
    let lastError = null;
    let refreshes = 0;
    let sameUrlAuthRetries = 0;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (stopped || (signal && signal.aborted)) throw abortError();
      const controller = new AbortController();
      controllers.add(controller);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 25000);
      try {
        const requestUrl = currentUrl;
        const headers = {
          'User-Agent': DESKTOP_UA,
          Referer: String(songId).startsWith('mc:') ? 'https://yun.139.com/' : 'https://cloud.189.cn/',
          Range: `bytes=${blockStart}-${blockEnd}`,
          'Accept-Encoding': 'identity',
        };
        // 会话 Cookie（JSESSIONID/COOKIE_LOGIN_USER）只发给 cloud.189.cn 自己；
        // 第三方 CDN 直链（cloudcube 等）不能拿到，否则会泄露网盘登录态。
        const rangeCookie = rangeCookieForUrl(requestUrl, cookie);
        if (rangeCookie) headers.Cookie = rangeCookie;
        const res = await fetch(requestUrl, {
          headers,
          redirect: 'follow',
          signal: controller.signal,
        });
        if (res.status === 206) {
          const checked = validatePartialResponse({
            status: res.status,
            headers: res.headers,
            requestedStart: blockStart,
            requestedEnd: blockEnd,
            expectedTotal: total,
            exactEnd: true,
          });
          if (!checked.ok) {
            try { await res.body?.cancel(); } catch { /* ignore */ }
            throw Object.assign(new Error(`分段响应校验失败：${checked.error}`), { resetRequired: true, fatal: true });
          }
          if (validatorState) {
            const accepted = entity.accept(206, res.headers);
            if (!accepted.ok) {
              try { await res.body?.cancel(); } catch { /* ignore */ }
              throw Object.assign(new Error(`断点续传校验失败：${accepted.error}`), { resetRequired: true, fatal: true });
            }
            validatorState.guard = entity;
            if (accepted.frozenNow) {
              try { validatorState.onChange?.(entity.validator, entity.total); } catch { /* ignore */ }
            }
          }
          const buf = Buffer.from(await res.arrayBuffer());
          const expected = blockEnd - blockStart + 1;
          if (buf.length === expected) return buf;
          lastError = new Error(`短读 ${buf.length}/${expected}`);
        } else if (res.status === 200) {
          try {
            await res.body?.cancel();
          } catch {
            /* ignore */
          }
          lastError = new Error('CDN 忽略了 Range');
          log(`block ${index} range ignored`);
          await sleep(250 * (attempt + 1));
        } else if (res.status === 401 || res.status === 403 || res.status === 410) {
          let bodyHint = '';
          try {
            bodyHint = (await res.text()).replace(/\s+/g, ' ').slice(0, 160);
          } catch {
            /* ignore */
          }
          lastError = new Error(`HTTP ${res.status}`);
          // 其它块可能已经刷新过直链；如果是这样，直接用新链接重试，不要再刷新一次，
          // 否则会形成“你刷新我也刷新”的连环 403（旧链接会被新链接顶掉）。
          if (requestUrl !== currentUrl) {
            sameUrlAuthRetries = 0;
            log(`block ${index} HTTP ${res.status}, using refreshed url`);
            continue;
          }
          // 先同 URL 退避重试，避免 CDN 的随机 403 触发刷新风暴；刷新后也保留重试机会。
          if (sameUrlAuthRetries < sameUrlRetryLimit) {
            sameUrlAuthRetries += 1;
            log(`block ${index} HTTP ${res.status}, same-url retry`);
            await sleep(sameUrlRetryDelay);
          } else {
            if (refreshes >= 2) break;
            refreshes += 1;
            sameUrlAuthRetries = 0;
            log(
              `block ${index} HTTP ${res.status}, refreshing url${bodyHint ? ` body=${bodyHint}` : ''}`,
            );
            try {
              await refreshUrl();
            } catch (err) {
              if (err && err.authRequired) throw err;
              lastError = err;
              await sleep(300);
            }
          }
        } else if ([429, 500, 502, 503, 504].includes(res.status)) {
          try {
            await res.body?.cancel();
          } catch {
            /* ignore */
          }
          lastError = new Error(`HTTP ${res.status}`);
          await sleep(300 * (attempt + 1));
        } else {
          try {
            await res.body?.cancel();
          } catch {
            /* ignore */
          }
          lastError = new Error(`HTTP ${res.status}`);
          await sleep(220 * (attempt + 1));
        }
      } catch (err) {
        if (err && err.fatal) throw err;
        if (stopped || (signal && signal.aborted)) throw abortError();
        if (err && err.authRequired) throw err;
        lastError = timedOut ? new Error('请求超时') : err;
        await sleep(260 * (attempt + 1));
      } finally {
        clearTimeout(timer);
        controllers.delete(controller);
      }
    }
    throw lastError || new Error('CDN 请求失败');
  };

  const schedule = () => {
    if (fatal || stopped) return;
    while (
      inFlight < concurrency &&
      nextFetch <= endBlock &&
      nextFetch - consumed - 1 < maxLeadBlocks
    ) {
      const index = nextFetch;
      nextFetch += 1;
      inFlight += 1;
      fetchBlock(index)
        .then((buf) => {
          inFlight -= 1;
          if (stopped) return;
          results.set(index, buf);
          const waiter = waiters.get(index);
          if (waiter) {
            waiters.delete(index);
            waiter.resolve(buf);
          }
          schedule();
        })
        .catch((err) => {
          inFlight -= 1;
          if (stopped) return;
          fatal = err;
          for (const waiter of waiters.values()) waiter.reject(err);
          waiters.clear();
          log(`block ${index} fatal ${err.message}`);
        });
    }
  };

  schedule();
  try {
    for (let index = startBlock; index <= endBlock; index += 1) {
      let buf = results.get(index);
      if (!buf) {
        if (fatal) throw fatal;
        buf = await new Promise((resolve, reject) => {
          waiters.set(index, { resolve, reject });
          schedule();
        });
      }
      results.delete(index);
      consumed = index;
      schedule();
      const from = index === startBlock ? start - index * blockSize : 0;
      const to = index === endBlock ? end - index * blockSize + 1 : buf.length;
      const chunk = buf.subarray(from, to);
      if (chunk.length > 0) await onChunk(chunk);
      if (stopped) throw abortError();
      if (fatal) throw fatal;
      schedule();
    }
  } finally {
    stop();
    if (signal) signal.removeEventListener('abort', stop);
  }
}
