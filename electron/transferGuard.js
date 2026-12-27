/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 断点续传/分段下载校验纯函数（无 I/O，供 range-source、Downloads、AudioCache 与单测共用）。
 * 任何元数据/范围/实体身份不一致都返回明确的 reset/fatal 结果，禁止把错位数据拼入成品。
 */

/** 严格解析单段 Content-Range: bytes A-B/T；多段、*、负值、B<T 不合法一律返回 null。 */
export function parseContentRange(value) {
  if (typeof value !== 'string') return null;
  const m = /^\s*bytes\s+(\d+)-(\d+)\/(\d+)\s*$/i.exec(value);
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (![start, end, total].every(Number.isSafeInteger)) return null;
  if (start < 0 || end < start || total <= 0 || end >= total) return null;
  return { start, end, total, length: end - start + 1 };
}

/**
 * 校验单段 206 响应。expectedTotal 未知(0)时仅允许由本次响应冻结；已知时必须相等。
 * 并行块必须恰好覆盖 requestedStart..requestedEnd；单连接合法短范围可返回 end<requestedEnd。
 */
export function validatePartialResponse({ status, headers, requestedStart, requestedEnd, expectedTotal = 0, contentLength = null, exactEnd = true }) {
  if (status !== 206) return { ok: false, reset: true, error: `HTTP ${status}` };
  const get = (name) => (typeof headers?.get === 'function' ? headers.get(name) : headers?.[name] ?? headers?.[name?.toLowerCase?.()]);
  const range = parseContentRange(get('content-range'));
  if (!range) return { ok: false, reset: true, error: 'Content-Range 缺失或格式无效' };
  if (range.start !== requestedStart) return { ok: false, reset: true, error: `Content-Range 起点错位 ${range.start}/${requestedStart}` };
  if (expectedTotal > 0 && range.total !== expectedTotal) return { ok: false, reset: true, error: `Content-Range 总长变化 ${range.total}/${expectedTotal}` };
  const wantEnd = Math.min(range.total - 1, requestedEnd == null ? range.total - 1 : requestedEnd);
  if (range.end > wantEnd) return { ok: false, reset: true, error: 'Content-Range 超出请求范围' };
  if (exactEnd && range.end !== wantEnd) return { ok: false, reset: true, error: `Content-Range 短范围 ${range.end}/${wantEnd}` };
  const clHeader = get('content-length');
  const cl = contentLength != null ? Number(contentLength) : clHeader == null || clHeader === '' ? null : Number(clHeader);
  if (cl != null && cl !== range.length) return { ok: false, reset: true, error: `Content-Length 与 Content-Range 不符 ${cl}/${range.length}` };
  return { ok: true, ...range };
}

/** 强 ETag 优先，弱 ETag 不用于续传身份；其次 Last-Modified。 */
export function extractValidator(headers) {
  const get = (name) => (typeof headers?.get === 'function' ? headers.get(name) : headers?.[name] ?? headers?.[name?.toLowerCase?.()]);
  const etag = String(get('etag') || '').trim();
  if (etag && !/^W\//i.test(etag)) return { kind: 'etag', value: etag };
  const modified = String(get('last-modified') || '').trim();
  if (modified) return { kind: 'last-modified', value: modified };
  return null;
}

export function sameValidator(a, b) {
  return Boolean(a && b && a.kind === b.kind && a.value === b.value);
}

/** 单段/整包实体身份状态：首个响应冻结 total+validator，后续每个 2xx 响应必须一致。 */
export class EntityGuard {
  constructor(expectedTotal = 0, expectedValidator = null) {
    this.total = Number(expectedTotal) || 0;
    this.validator = expectedValidator || null;
    this.frozen = Boolean(expectedValidator && this.total > 0);
  }

  /** @returns {{ok:boolean, reset?:boolean, frozenNow?:boolean, error?:string}} */
  accept(status, headers) {
    if (status !== 200 && status !== 206) return { ok: false, reset: true, error: `HTTP ${status}` };
    const validator = extractValidator(headers);
    if (this.frozen) {
      if (!validator || !sameValidator(validator, this.validator)) {
        return { ok: false, reset: true, error: '远端文件标识（ETag/Last-Modified）缺失或已变化' };
      }
      return { ok: true };
    }
    if (!validator) return { ok: false, reset: true, error: '远端未提供可用于续传的 ETag/Last-Modified' };
    this.validator = validator;
    this.frozen = true;
    return { ok: true, frozenNow: true };
  }
}
