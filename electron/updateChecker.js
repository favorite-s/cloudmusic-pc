/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */

/** 只在用户主动点击“检查更新”时访问 GitHub 公开 Release 接口；不静默更新、不上传任何数据。 */
export const RELEASES_PAGE_URL = 'https://github.com/favorite-s/cloudmusic-pc/releases';
export const UPDATE_API_URL =
  'https://api.github.com/repos/favorite-s/cloudmusic-pc/releases/latest';
const MAX_RESPONSE_CHARS = 500 * 1024;
const MAX_NOTES_CHARS = 16000;

function normalizeVersionText(value) {
  return String(value == null ? '' : value).trim().replace(/^v/i, '');
}

/** 解析 vX.Y.Z[-pre]；返回 undefined 表示格式不合法。 */
export function parseVersion(value) {
  const text = normalizeVersionText(value);
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  if (!match) return undefined;
  return {
    parts: [Number(match[1]) || 0, Number(match[2]) || 0, Number(match[3]) || 0],
    prerelease: match[4] || '',
    text,
  };
}

function comparePrerelease(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1; // 正式版新于预发布版
  if (!b) return -1;
  const left = a.split('.');
  const right = b.split('.');
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const x = left[i];
    const y = right[i];
    if (x == null) return -1;
    if (y == null) return 1;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (xNumeric !== yNumeric) {
      return xNumeric ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

/** 语义版本比较：a > b 返回 1，a < b 返回 -1，相同返回 0；非法值返回 null。 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left.parts[i] !== right.parts[i]) return left.parts[i] > right.parts[i] ? 1 : -1;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

function releaseUrlFor(release, tag) {
  const raw = typeof release.html_url === 'string' ? release.html_url.trim() : '';
  if (/^https:\/\/github\.com\/favorite-s\/cloudmusic-pc\/releases(?:\/|$)/i.test(raw)) return raw;
  if (tag) return `${RELEASES_PAGE_URL}/tag/${encodeURIComponent(tag)}`;
  return RELEASES_PAGE_URL;
}

function isSafeUpdateUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function evaluateRelease(currentVersion, release, checkedAt = Date.now()) {
  const current = parseVersion(currentVersion);
  if (!current) {
    return {
      ok: false,
      status: 'error',
      currentVersion: String(currentVersion || ''),
      releaseUrl: RELEASES_PAGE_URL,
      checkedAt,
      message: '当前版本号格式无法识别，无法检查更新。',
    };
  }
  if (!release || typeof release !== 'object') {
    return {
      ok: false,
      status: 'error',
      currentVersion: current.text,
      releaseUrl: RELEASES_PAGE_URL,
      checkedAt,
      message: '发布信息格式无法识别，请打开发布页查看。',
    };
  }
  const tag = String(release.tag_name || release.name || '').trim();
  const latest = parseVersion(tag);
  if (!latest) {
    return {
      ok: false,
      status: 'error',
      currentVersion: current.text,
      releaseUrl: RELEASES_PAGE_URL,
      checkedAt,
      message: '发布信息里没有可识别的版本号，请打开发布页查看。',
    };
  }
  const cmp = compareVersions(latest.text, current.text);
  let status = 'latest';
  if (cmp > 0) status = 'available';
  else if (cmp < 0) status = 'ahead';
  const rawNotes = String(release.body || release.name || '').replace(/\r\n/g, '\n').trim();
  const notes =
    rawNotes.length > MAX_NOTES_CHARS
      ? `${rawNotes.slice(0, MAX_NOTES_CHARS)}\n…（更新说明较长，请到发布页查看完整内容）`
      : rawNotes;
  const result = {
    ok: true,
    status,
    currentVersion: current.text,
    latestVersion: latest.text,
    title: String(release.name || tag || `v${latest.text}`),
    notes,
    releaseUrl: releaseUrlFor(release, tag),
    publishedAt: typeof release.published_at === 'string' ? release.published_at : '',
    checkedAt,
  };
  if (status === 'available') {
    result.message = `发现新版本 v${latest.text}（当前 v${current.text}）。`;
  } else if (status === 'ahead') {
    result.message = `当前版本 v${current.text} 比线上最新 v${latest.text} 更新，可能是尚未发布的版本。`;
  } else {
    result.message = `当前已是最新版本 v${current.text}。`;
  }
  return result;
}

/**
 * 检查最新公开 Release。fetchImpl 可注入，方便离线单测；失败不抛出，返回可展示的错误结果。
 * 测试时可用 CLOUDMUSIC_UPDATE_URL 指向本地模拟接口。
 */
export async function checkForUpdate({
  currentVersion,
  fetchImpl = globalThis.fetch,
  apiUrl = process.env.CLOUDMUSIC_UPDATE_URL || UPDATE_API_URL,
  timeoutMs = 12000,
  userAgent = '',
} = {}) {
  const checkedAt = Date.now();
  const errorResult = (message) => ({
    ok: false,
    status: 'error',
    currentVersion: normalizeVersionText(currentVersion),
    releaseUrl: RELEASES_PAGE_URL,
    checkedAt,
    message,
  });
  if (!isSafeUpdateUrl(apiUrl)) return errorResult('更新检查地址无效，请打开发布页查看。');
  if (typeof fetchImpl !== 'function') return errorResult('当前环境无法联网检查，请打开发布页查看。');
  let timer = null;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 12000));
    const response = await fetchImpl(apiUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': userAgent || `cloudmusic-pc/${normalizeVersionText(currentVersion) || '1.0.0'}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: controller.signal,
    });
    const text = await response.text();
    if (text.length > MAX_RESPONSE_CHARS) {
      return errorResult('更新信息响应过大，请打开发布页查看。');
    }
    if (!response.ok) {
      if (response.status === 403 || response.status === 429) {
        return errorResult('GitHub 接口暂时限流，请稍后再试或直接打开发布页。');
      }
      if (response.status === 404) {
        return errorResult('尚未找到公开版本信息，请打开发布页查看。');
      }
      return errorResult(`检查更新失败（HTTP ${response.status}），请稍后再试或打开发布页。`);
    }
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      return errorResult('更新信息无法解析，请打开发布页查看。');
    }
    return evaluateRelease(currentVersion, json, checkedAt);
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return errorResult(
      aborted
        ? '检查更新超时，请检查网络或直接打开发布页。'
        : '检查更新失败，请检查网络或直接打开发布页。',
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
