/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  displayInfo,
  isNonMusic,
  norm,
  splitParts,
  trackNo,
} from '../shared/naming.js';

const BATCH_LIMIT = 80;
const LOOKUP_GAP_MS = 420;
const BETWEEN_BATCH_MS = 45 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 用于在线匹配的“基础歌名”：去掉 (Live)/(Remix)/[feat. ...] 等版本/合作标记、
 * 未闭合的括号（下载文件名可能被截断），以及曲目序号和反斜杠。
 * 只用于判断是不是同一首歌；最终展示标题仍保留当前文件里的版本信息。
 */
function titleBase(value) {
  let text = String(value || '');
  text = text.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  text = text.replace(/\[[^\]]*$/g, ' ').replace(/\([^)]*$/g, ' ');
  text = text.replace(/\s+feat\.?\s+.*$/i, ' ');
  text = text.replace(/\\/g, '');
  text = text.replace(/^0\d(?!\d)\s*[.、\-_)]?\s*/u, '').replace(/^\d{1,2}\s*[.、\-_)]\s*/u, '');
  return norm(text);
}

/**
 * 联网核对并补全曲目信息：
 * - 没有歌手的文件（如「最美的期待.mp3」「01 I Want You.m4a」）：先找曲库里同名的
 *   带歌手版本（本地优先，通常最准），找不到再联网按歌名匹配歌手；
 * - 有歌手但疑似「歌手 / 歌名」顺序放反的文件：联网核对后纠正。
 * 结果写入 namefix.json；和 UI 的自动整理（歌手|歌名归并）配合，同名重复会合并。
 */
export class NameFixer {
  constructor({ store, metadata, logger, emitUpdated, retryDelayMs = BETWEEN_BATCH_MS }) {
    this.store = store;
    this.metadata = metadata;
    this.logger = logger;
    this.emitUpdated = emitUpdated || (() => {});
    this.running = false;
    this.timer = null;
    this.pending = false;
    this.retryDelayMs = Math.max(10, Math.round(Number(retryDelayMs) || BETWEEN_BATCH_MS));
  }

  schedule(delay = 2500) {
    if (!this.store.settings.organize) return;
    this.pending = true;
    if (this.running || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.#run().catch(() => {});
    }, delay);
  }

  stop() {
    this.pending = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * 对没有歌手的文件，在现有曲库里找同名的带歌手版本。
   * 只有「同名版本只对应一个歌手」时才采用，避免把翻唱/同名异曲配错。
   */
  #findLocalMatch(song, library) {
    const info = displayInfo(song, true);
    if (info.artist) return null;
    const titleKey = norm(info.title);
    if (!titleKey) return null;
    const artists = new Map();
    for (const other of library) {
      if (!other || other.id === song.id || !other.name || isNonMusic(other.name)) continue;
      const otherInfo = displayInfo(other, true);
      if (!otherInfo.artist) continue;
      if (norm(otherInfo.title) !== titleKey) continue;
      const key = norm(otherInfo.artist);
      if (!key) continue;
      const prev = artists.get(key);
      if (!prev || (other.size || 0) > prev.size) {
        artists.set(key, {
          artist: otherInfo.artist,
          title: otherInfo.title,
          size: other.size || 0,
        });
      }
    }
    if (artists.size === 1) {
      const only = [...artists.values()][0];
      return { artist: only.artist, title: only.title };
    }
    return null;
  }

  async #run() {
    if (this.running) return;
    if (!this.store.settings.organize) {
      this.pending = false;
      return;
    }
    this.running = true;
    this.pending = false;
    let processed = 0;
    const stats = { local: 0, online: 0, swapped: 0, networkFail: 0 };
    try {
      const library = this.store.getLibrary();
      const candidates = library
        .filter((song) => {
          if (!song || !song.name) return false;
          if (isNonMusic(song.name)) return false;
          if (this.store.hasNameFix(song.name) || this.store.isNameChecked(song.name)) return false;
          return true;
        })
        .sort((a, b) => {
          // 先处理没有歌手的文件（用户最直接看到的「未知歌手」问题）。
          const ua = splitParts(a.name)[0] ? 1 : 0;
          const ub = splitParts(b.name)[0] ? 1 : 0;
          if (ua !== ub) return ua - ub;
          const pa = trackNo(splitParts(a.name)[0]) > 0 ? 0 : 1;
          const pb = trackNo(splitParts(b.name)[0]) > 0 ? 0 : 1;
          return pa - pb;
        })
        .slice(0, BATCH_LIMIT);

      for (const song of candidates) {
        if (!this.store.settings.organize) break;
        processed += 1;
        const info = displayInfo(song, true);
        const currentArtist = info.artist;
        const currentTitle = info.title;
        let fix = null;
        let kind = '';

        if (!currentArtist) {
          const local = this.#findLocalMatch(song, library);
          if (local) {
            fix = local;
            kind = 'local';
          }
        }

        let networkUsed = false;
        let lookupFailed = false;
        if (!fix) {
          let hit = null;
          try {
            networkUsed = true;
            hit = await this.metadata.lookupName(song.name);
          } catch (err) {
            hit = null;
            lookupFailed = true;
            if (this.logger && typeof this.logger.log === 'function') {
              this.logger.log(`namefix lookup fail ${song.name} ${err && err.message ? err.message : ''}`);
            }
          }
          if (hit) {
            const hitArtistRaw = hit[0] || '';
            const hitTitleRaw = hit[1] || '';
            const hitArtist = norm(hitArtistRaw);
            const hitTitle = norm(hitTitleRaw);
            if (!currentArtist) {
              // 没有歌手的文件：在线结果的基础歌名必须一致（允许 Live/Remix/feat 等版本差异），
              // 避免同名异曲乱配；展示标题保留当前文件名里的版本信息。
              const currentBase = titleBase(currentTitle);
              const hitBase = titleBase(hitTitleRaw);
              if (hitArtist && hitTitle && currentBase && hitBase && currentBase === hitBase) {
                fix = { artist: hitArtistRaw, title: currentTitle };
                kind = 'online';
              }
            } else {
              // 原有能力：识别「歌手 / 歌名」顺序放反的文件。
              const ca = norm(currentArtist);
              const ct = norm(currentTitle);
              if (
                hitArtist.length > 0 &&
                hitTitle.length > 1 &&
                hitArtist === ct &&
                hitArtist !== ca &&
                (ca.includes(hitTitle) || hitTitle.includes(ca))
              ) {
                fix = { artist: hitArtistRaw, title: hitTitleRaw };
                kind = 'swapped';
              }
            }
          }
        }

        if (lookupFailed) {
          // 网络/接口失败不能算“已核对无结果”：不写 namecheck，保留候选并在稍后自动重试。
          stats.networkFail += 1;
          this.pending = true;
          break;
        }
        this.store.markNameChecked(song.name);
        if (fix) {
          this.store.putNameFix(song.name, fix.artist, fix.title);
          const fresh = this.store.getSong(song.id);
          if (fresh) {
            fresh.artist = fix.artist;
            fresh.title = fix.title;
            this.store.saveLibrary();
            stats[kind] += 1;
            this.emitUpdated({ ...fresh });
          }
        }
        // 本地匹配不需要等待网络；只有真的发起联网查询时才节流。
        if (networkUsed) await sleep(LOOKUP_GAP_MS);
      }
      this.store.flushNameChecks();
      if (processed > 0) {
        const unknownLeft = this.store
          .getLibrary()
          .filter((song) => song && song.name && !isNonMusic(song.name) && !displayInfo(song, true).artist)
          .length;
        this.logger.log(
          `namefix checked=${processed} local=${stats.local} online=${stats.online} swapped=${stats.swapped} networkFail=${stats.networkFail} unknownLeft=${unknownLeft}`,
        );
      }
    } finally {
      this.running = false;
      if ((processed >= BATCH_LIMIT || this.pending) && this.store.settings.organize) {
        // 还有没核对完的，稍后再来一批，避免一次性给歌词/封面的接口太大压力。
        if (!this.timer) {
          this.timer = setTimeout(() => {
            this.timer = null;
            this.#run().catch(() => {});
          }, this.retryDelayMs);
        }
      }
    }
  }
}
