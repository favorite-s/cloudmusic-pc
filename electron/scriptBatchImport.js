/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import vm from 'node:vm';
import { saveImportedScriptText } from './scriptImport.js';

const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_SOURCES = 200;
const URL_RE = /https?:\/\/[^\s<>"'`]+/i;

function normalizeText(text) {
  return String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** 自动识别文本编码：UTF-8（含/不含 BOM）、UTF-16、无 BOM UTF-16、GB18030，避免记事本另存后误判。 */
export function decodeImportedText(raw) {
  if (typeof raw === 'string') return normalizeText(raw);
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || '');
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return normalizeText(buf.subarray(3).toString('utf8'));
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return normalizeText(buf.subarray(2).toString('utf16le'));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    for (let i = 0; i + 1 < swapped.length; i += 2) [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
    return normalizeText(swapped.toString('utf16le'));
  }
  // 无 BOM 的 UTF-16：ASCII 字符高字节为 0，按零字节分布判断端序。
  if (buf.length >= 8 && buf.length % 2 === 0) {
    let evenZero = 0;
    let oddZero = 0;
    for (let i = 0; i + 1 < buf.length; i += 2) {
      if (buf[i] === 0) evenZero += 1;
      if (buf[i + 1] === 0) oddZero += 1;
    }
    const pairs = buf.length / 2;
    if (oddZero > pairs * 0.25 && evenZero < pairs * 0.05) return normalizeText(buf.toString('utf16le'));
    if (evenZero > pairs * 0.25 && oddZero < pairs * 0.05) {
      const swapped = Buffer.from(buf);
      for (let i = 0; i + 1 < swapped.length; i += 2) [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      return normalizeText(swapped.toString('utf16le'));
    }
  }
  try {
    return normalizeText(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    try {
      return normalizeText(new TextDecoder('gb18030').decode(buf));
    } catch {
      return normalizeText(buf.toString('utf8'));
    }
  }
}

function cleanName(raw, fallback = '') {
  const value = String(raw == null ? '' : raw)
    .replace(/\.(?:js|txt)$/i, '')
    .replace(/^[\s*#【\[（(]+|[\s*#】\]）)]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return value || fallback;
}

function metaName(scriptText, fallback) {
  try {
    const head = String(scriptText || '').slice(0, 4000);
    const blocks = [...head.matchAll(/\/\*\*?([\s\S]*?)\*\//g)];
    for (const block of blocks) {
      const name = block[1].match(/@name\s+([^\r\n*]+)/i);
      if (name && name[1].trim()) return cleanName(name[1], fallback);
    }
  } catch {
    /* ignore */
  }
  return cleanName(fallback, '导入的在线音源');
}

function nameFromUrl(url, fallback) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
    const last = parts[parts.length - 1] || '';
    const base = last.replace(/\.(?:js|txt|json)$/i, '');
    if (base && !/^(?:latest|index|main|min|dist|source)$/i.test(base)) return cleanName(base, fallback);
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      if (!/^(?:main|master|latest|dist|src|source|lx-music-source)$/i.test(parts[i])) return cleanName(parts[i], fallback);
    }
    return cleanName(u.hostname.replace(/^www\./, ''), fallback);
  } catch {
    return fallback;
  }
}

function stripUrlTail(url) {
  return String(url || '').replace(/[),.;，。；、\]】]+$/g, '');
}

/** 解析“每行一个音乐源 URL”的合集文本（支持纯链接、Markdown 链接、名称: 链接）。 */
function parseUrlCollection(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line && !/^(?:#|\/\/|--|;)/.test(line));
  if (lines.length === 0) return null;
  const entries = [];
  for (const line of lines) {
    const md = line.match(/^[-*•\d.\s]*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\s*$/i);
    if (md) {
      entries.push({ kind: 'url', name: cleanName(md[1], ''), url: stripUrlTail(md[2]) });
      continue;
    }
    const bare = line.match(/^[-*•\d.\s`"'<]*(https?:\/\/[^\s>'"`]+)[`"'>,]?$/i);
    if (bare) {
      const url = stripUrlTail(bare[1]);
      entries.push({ kind: 'url', name: nameFromUrl(url, `在线音源 ${entries.length + 1}`), url });
      continue;
    }
    const withName = line.match(/^[-*•\d.\s]*(.+?)\s*(?:[:：=｜|]\s*|\s+)(https?:\/\/\S+)\s*$/i);
    if (withName) {
      const url = stripUrlTail(withName[2].replace(/^[<`'"]+|[>`'"],?$/g, ''));
      entries.push({ kind: 'url', name: cleanName(withName[1], nameFromUrl(url, `在线音源 ${entries.length + 1}`)), url });
      continue;
    }
    return null;
  }
  return entries.length ? { entries, format: 'url-list' } : null;
}

/** 宽松链接合集：允许每行链接前后带说明、序号、中文标点或 Markdown 格式。 */
function extractLooseUrls(text) {
  const source = String(text).replace(/&amp;/gi, '&');
  const urls = [...source.matchAll(/https?:\/\/[^\s<>"'`]+/gi)]
    .map((m) => stripUrlTail(m[0]))
    .filter((url) => {
      try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
    });
  const unique = [...new Set(urls)];
  return unique.length ? { entries: unique.map((url, i) => ({ kind: 'url', name: nameFromUrl(url, `在线音源 ${i + 1}`), url })), format: 'url-list' } : null;
}

/** JSON 数组/对象：支持字符串数组、{name,url}、{name,script/code/text/content}、{sources:[…]}。 */
function parseJsonCollection(text) {
  const trimmed = text.trim();
  if (!/^[\[{]/.test(trimmed)) return null;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  let list = null;
  if (Array.isArray(parsed)) list = parsed;
  else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.sources)) list = parsed.sources;
  else if (parsed && typeof parsed === 'object' && typeof parsed.script === 'string') list = [parsed];
  if (!list) return null;
  const entries = [];
  for (const item of list) {
    const fallback = `导入的在线音源 ${entries.length + 1}`;
    if (typeof item === 'string') {
      if (/^https?:\/\//i.test(item.trim())) entries.push({ kind: 'url', name: nameFromUrl(item.trim(), fallback), url: item.trim() });
      else if (item.trim()) entries.push({ kind: 'local', name: metaName(item, fallback), text: item });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rawName = item.name || item.label || item.title || '';
    const rawUrl = item.url || item.baseUrl || item.src;
    const rawCode = item.script ?? item.code ?? item.text ?? item.content ?? item.source;
    if (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl.trim())) {
      const url = rawUrl.trim();
      entries.push({ kind: 'url', name: cleanName(rawName, '') || nameFromUrl(url, fallback), url });
    } else if (typeof rawCode === 'string' && rawCode.trim()) {
      entries.push({ kind: 'local', name: metaName(rawCode, cleanName(rawName, fallback)), text: rawCode });
    }
  }
  return entries.length ? { entries, format: 'json' } : null;
}

function compiles(code) {
  try {
    new vm.Script(code, { filename: 'lx-import-check.js' });
    return true;
  } catch {
    return false;
  }
}

/** 去掉下一个脚本文本前残留的纯文本标题/分隔线（仅在多脚本拼接格式中使用）。 */
function trimToCompilable(chunk) {
  let value = chunk.trim();
  if (!value) return '';
  if (compiles(value)) return value;
  const lines = value.split('\n');
  for (let drop = 1; drop <= Math.min(24, lines.length - 1); drop += 1) {
    const tail = lines[lines.length - drop - 1].trim();
    if (!tail) continue;
    const candidate = lines.slice(0, lines.length - drop).join('\n').trim();
    if (compiles(candidate)) return candidate;
  }
  return value;
}

function extractFencedBlocks(text) {
  return [...String(text).matchAll(/```[^\n\r]*\r?\n([\s\S]*?)```/g)].map((m) => m[1].trim()).filter(Boolean);
}

/** 兼容带说明文字的纯文本：从首个像 JavaScript 的行开始，到能通过语法检查的最短后缀为止。 */
function extractEmbeddedProgram(text) {
  const lines = text.split('\n');
  for (let start = 0; start < Math.min(lines.length, 80); start += 1) {
    if (!/^\s*(?:\/\*[\s*!]?|\/\/|['"]use strict|\b(?:const|let|var|function|class|async\s+function)\b|!function|\(function|\(\(\)\s*=>|\(async\s*\(\)\s*=>|module\.exports|exports\.|globalThis\.|[!(]\s*\{)/.test(lines[start])) continue;
    let candidate = lines.slice(start).join('\n').trim();
    const first = candidate;
    candidate = trimToCompilable(candidate);
    if (compiles(candidate)) return candidate;
    // trimToCompilable 只处理末尾残留；若前后仍有说明，再从尾部按行寻找可编译前缀。
    const arr = first.split('\n');
    for (let end = arr.length - 1; end >= Math.max(1, arr.length - 16); end -= 1) {
      const code = arr.slice(0, end).join('\n').trim();
      if (compiles(code)) return code;
    }
  }
  return '';
}

/** 多个 LX 脚本文本拼接：按每个带 @name 的 JSDoc 元数据块切分。 */
function splitConcatenatedScripts(text, fallbackName) {
  const starts = [];
  const rx = /\/\*\*?[\s\S]*?\*\//g;
  for (const m of String(text).matchAll(rx)) {
    const before = text.slice(0, m.index);
    const atLineStart = /(?:^|\n)[ \t]*$/.test(before);
    if (atLineStart && /@name\b/i.test(m[0])) starts.push(m.index);
  }
  if (starts.length < 2) return null;
  const chunks = [];
  for (let i = 0; i < starts.length; i += 1) {
    const raw = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : text.length);
    const code = trimToCompilable(raw);
    if (code && compiles(code)) chunks.push({ kind: 'local', name: metaName(code, `${fallbackName} ${i + 1}`), text: code });
  }
  if (chunks.length < 2) return null;
  // 名字相同会无法区分时追加序号。
  const seen = new Map();
  for (const item of chunks) {
    const n = (seen.get(item.name) || 0) + 1;
    seen.set(item.name, n);
    if (n > 1) item.name = `${item.name} (${n})`;
  }
  return { entries: chunks, format: 'concatenated-scripts' };
}

/**
 * 解析一段脚本文本：可能是单个 JS、拼接的多个带 @name 的 LX 脚本、JSON 合集或每行一个 URL。
 * 返回 { entries:[{kind:'local',name,text}|{kind:'url',name,url}], format }；无法识别时按单个脚本文本处理。
 */
export function parseScriptBatch(rawText, { fallbackName = '导入的在线音源' } = {}) {
  let text = decodeImportedText(rawText);
  if (!text.trim()) throw new Error('脚本文本为空');
  if (Buffer.byteLength(text, 'utf8') > MAX_BATCH_BYTES) throw new Error('脚本文本过大（上限 4MB）');
  const fenced = extractFencedBlocks(text);
  if (fenced.length) {
    const entries = [];
    let format = '';
    for (const block of fenced) {
      try {
        const parsed = parseScriptBatch(block, { fallbackName });
        entries.push(...parsed.entries);
        format = format || parsed.format;
      } catch {
        /* 多个代码块里可能混有示例，忽略无法识别的块 */
      }
    }
    if (entries.length) {
      if (entries.length > MAX_BATCH_SOURCES) throw new Error(`一次最多导入 ${MAX_BATCH_SOURCES} 个音乐源`);
      return { entries, format: fenced.length > 1 ? `fenced-${format}` : format };
    }
  }
  const fromJson = parseJsonCollection(text);
  const fromUrls = fromJson ? null : parseUrlCollection(text);
  const fromConcat = fromJson || fromUrls ? null : splitConcatenatedScripts(text, fallbackName);
  let result = fromJson || fromUrls || fromConcat;
  if (!result) {
    const code = text.trim();
    const looksLikeProgram = /(?:\b(?:const|let|var|function|class|module|exports|require|import|export|globalThis|global|return|if|for|while|try)\b|[(){}=;]|=>)/.test(code);
    if (!looksLikeProgram || !compiles(code)) {
      const embedded = looksLikeProgram ? extractEmbeddedProgram(code) : '';
      if (embedded) {
        result = { entries: [{ kind: 'local', name: metaName(embedded, fallbackName), text: embedded }], format: 'embedded-script' };
      } else if (!/(?:\b(?:const|let|var|function|class|require|module\.exports)\b|[{};])/.test(code)) {
        const loose = extractLooseUrls(text);
        if (!loose) throw new Error(`没有识别到有效的 LX 音乐源脚本或链接列表（${fallbackName}）；请确认文件是脚本源码、链接合集或 JSON，而不是说明文档`);
        result = loose;
      } else {
        throw new Error(`脚本语法无法识别（${fallbackName}）：请确认是未加密的原始 LX 脚本或 http(s) 链接列表`);
      }
    } else {
      result = { entries: [{ kind: 'local', name: metaName(code, fallbackName), text: code }], format: 'single-script' };
    }
  }
  if (result.entries.length > MAX_BATCH_SOURCES) throw new Error(`一次最多导入 ${MAX_BATCH_SOURCES} 个音乐源`);
  return result;
}

/** 解析并落盘：本地脚本每个单独保存为 .js，URL 源直接作为在线连接返回。 */
export function saveImportedScriptBatch({ dataDir, text, name = '' }) {
  const parsed = parseScriptBatch(text, { fallbackName: cleanName(name, '导入的在线音源') });
  const sources = [];
  const usedNames = new Map();
  for (const entry of parsed.entries) {
    let uniqueName = cleanName(entry.name, '导入的在线音源');
    const seen = usedNames.get(uniqueName) || 0;
    usedNames.set(uniqueName, seen + 1);
    if (seen > 0) uniqueName = `${uniqueName} (${seen + 1})`;
    if (entry.kind === 'url') {
      sources.push({ name: uniqueName, type: 'lx', baseUrl: entry.url, importedKind: 'url' });
    } else {
      const saved = saveImportedScriptText({ dataDir, text: entry.text, name: uniqueName });
      sources.push({ name: uniqueName, type: 'lx', baseUrl: saved.baseUrl, fileName: saved.fileName, importedKind: 'local' });
    }
  }
  return { format: parsed.format, count: sources.length, sources };
}
