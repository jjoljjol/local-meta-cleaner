// Image metadata parser + byte-level (lossless) segment remover.
// Supported: JPEG (APP1/APP11 C2PA/APP13/COM), PNG (tEXt/iTXt/zTXt/eXIf/tIME/caBX),
// WebP (EXIF/XMP/C2PA chunks). GIF is detect-only. DOM-free.

import { crc32, concatBytes } from './zip-core.js';
import { parseExifPayload, gpsDetail } from './tiff-core.js';

const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;

function u16be(b, p) { return (b[p] << 8) | b[p + 1]; }
function u32be(b, p) { return ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0; }
function u32le(b, p) { return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0; }

function ascii(b, start, end) {
  let out = '';
  const stop = Math.min(end, b.length);
  for (let i = start; i < stop; i++) out += String.fromCharCode(b[i]);
  return out;
}

function utf8(b, start, end) {
  const slice = b.subarray(start, Math.min(end, b.length));
  if (textDecoder) return textDecoder.decode(slice);
  return ascii(slice, 0, slice.length);
}

function hasAscii(b, start, end, text) {
  if (end - start < text.length) return false;
  for (let i = 0; i < text.length; i++) if (b[start + i] !== text.charCodeAt(i)) return false;
  return true;
}

function containsAscii(b, start, end, text) {
  const stop = Math.min(end, b.length) - text.length;
  for (let i = start; i <= stop; i++) if (hasAscii(b, i, end, text)) return true;
  return false;
}

function trunc(s, max = 80) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// ---------- magic sniffers ----------

export function sniffJpeg(b) {
  return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

export function sniffPng(b) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 8) return false;
  for (let i = 0; i < 8; i++) if (b[i] !== sig[i]) return false;
  return true;
}

export function sniffWebp(b) {
  return b.length >= 12 && hasAscii(b, 0, 4, 'RIFF') && hasAscii(b, 8, 12, 'WEBP');
}

export function sniffGif(b) {
  return b.length >= 6 && (hasAscii(b, 0, 6, 'GIF87a') || hasAscii(b, 0, 6, 'GIF89a'));
}

// ---------- shared item helpers ----------

export function parseXmpFields(text) {
  const out = { gps: null, creatorTool: '', creator: '' };
  if (!text) return out;
  const tool = text.match(/(?:xmp:CreatorTool|xap:CreatorTool|CreatorTool)\s*=\s*"([^"]+)"/);
  if (tool) out.creatorTool = tool[1];
  const creator = text.match(/<(?:dc:creator|Creator)[^>]*>[\s\S]{0,200}?<rdf:li[^>]*>([^<]+)<\/rdf:li>/);
  if (creator) out.creator = creator[1];
  if (!out.creator) {
    const attr = text.match(/(?:dc:creator|Creator)\s*=\s*"([^"]+)"/);
    if (attr) out.creator = attr[1];
  }
  const latM = text.match(/(?:exif:GPSLatitude|GPSLatitude)\s*=\s*"([^"]+)"/);
  const lonM = text.match(/(?:exif:GPSLongitude|GPSLongitude)\s*=\s*"([^"]+)"/);
  const dms = (value) => {
    const m = String(value).trim().match(/^(\d+(?:\.\d+)?)[, ]+(\d+(?:\.\d+)?)(?:[, ]+(\d+(?:\.\d+)?))?\s*([NSEW])?$/i);
    if (!m) return null;
    let deg = Number(m[1]) + Number(m[2]) / 60 + (m[3] ? Number(m[3]) / 3600 : 0);
    if (/[SW]/i.test(m[4] || '')) deg = -deg;
    return deg;
  };
  if (latM && lonM) {
    const lat = dms(latM[1]);
    const lon = dms(lonM[1]);
    if (lat !== null && lon !== null) out.gps = { lat, lon };
  }
  return out;
}

function createCollector() {
  const items = new Map();
  const add = (key, risk, detail = '') => {
    const prev = items.get(key);
    if (!prev) items.set(key, { key, risk, detail: trunc(detail) });
    else if (!prev.detail && detail) prev.detail = trunc(detail);
  };
  return { add, list: () => [...items.values()] };
}

export function collectExifItems(exif, add) {
  if (!exif || !exif.valid) return;
  if (exif.gps) add('gps', 'high', gpsDetail(exif.gps));
  const device = [exif.make, exif.model].filter(Boolean).join(' · ');
  if (device) add('device', 'medium', device);
  const ids = [exif.ownerName, exif.serial, exif.uniqueId].filter(Boolean).join(' · ');
  if (ids) add('serial', 'medium', ids);
  const when = exif.datetimeOriginal || exif.datetime || '';
  if (when) add('datetime', 'medium', when);
  const soft = [exif.software, exif.lensModel].filter(Boolean).join(' · ');
  if (soft) add('software', 'low', soft);
  const author = [exif.artist, exif.copyright].filter(Boolean).join(' · ');
  if (author) add('author', 'low', author);
}

function collectXmpItems(xmp, add) {
  if (xmp.gps) add('gps', 'high', gpsDetail(xmp.gps));
  if (xmp.creatorTool) add('software', 'low', xmp.creatorTool);
  if (xmp.creator) add('author', 'low', xmp.creator);
  add('xmp', 'low', 'XMP');
}

// ---------- JPEG ----------

const JPEG_NAMES = { 0xe0: 'APP0', 0xe1: 'APP1', 0xe2: 'APP2', 0xe3: 'APP3', 0xe4: 'APP4', 0xe5: 'APP5', 0xe6: 'APP6', 0xe7: 'APP7', 0xe8: 'APP8', 0xe9: 'APP9', 0xea: 'APP10', 0xeb: 'APP11', 0xec: 'APP12', 0xed: 'APP13', 0xee: 'APP14', 0xef: 'APP15', 0xfe: 'COM', 0xdb: 'DQT', 0xc0: 'SOF0', 0xc2: 'SOF2', 0xc4: 'DHT', 0xdd: 'DRI', 0xda: 'SOS', 0xd9: 'EOI' };

export function readJpegSegments(bytes) {
  const segs = [];
  const len = bytes.length;
  let pos = 2;
  while (pos + 1 < len) {
    if (bytes[pos] !== 0xff) break;
    let m = pos + 1;
    while (m < len && bytes[m] === 0xff) m++;
    if (m >= len) break;
    const marker = bytes[m];
    if (marker === 0xd9) {
      segs.push({ marker, name: 'EOI', start: pos, end: len, payloadStart: m + 1, payloadEnd: len });
      break;
    }
    if (marker === 0xda) {
      segs.push({ marker, name: 'SOS', start: pos, end: len, payloadStart: m + 1, payloadEnd: len });
      break;
    }
    if (m + 2 >= len) break;
    const size = u16be(bytes, m + 1);
    const segEnd = m + 1 + size;
    if (size < 2 || segEnd > len) break;
    segs.push({ marker, name: JPEG_NAMES[marker] || `FF${marker.toString(16)}`, start: pos, end: segEnd, payloadStart: m + 3, payloadEnd: segEnd });
    pos = segEnd;
  }
  return segs;
}

function minimalExifApp1(orientation, le) {
  // Minimal TIFF: header + one IFD0 entry (Orientation, SHORT, 1) + next-IFD pointer.
  const tiff = new Uint8Array(26);
  const dv = new DataView(tiff.buffer);
  tiff[0] = le ? 0x49 : 0x4d;
  tiff[1] = le ? 0x49 : 0x4d;
  dv.setUint16(2, 42, le);
  dv.setUint32(4, 8, le);
  dv.setUint16(8, 1, le);
  dv.setUint16(10, 0x0112, le);
  dv.setUint16(12, 3, le);
  dv.setUint32(14, 1, le);
  dv.setUint16(18, orientation, le);
  const payload = new Uint8Array(6 + tiff.length);
  payload.set([0x45, 0x78, 0x69, 0x66, 0, 0], 0);
  payload.set(tiff, 6);
  const seg = new Uint8Array(4 + payload.length);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  new DataView(seg.buffer).setUint16(2, payload.length + 2, false);
  seg.set(payload, 4);
  return seg;
}

export function analyzeJpeg(bytes) {
  const { add, list } = createCollector();
  for (const seg of readJpegSegments(bytes)) {
    const p = seg.payloadStart;
    const e = seg.payloadEnd;
    if (seg.marker === 0xe1) {
      if (hasAscii(bytes, p, e, 'Exif\0\0')) {
        collectExifItems(parseExifPayload(bytes, p, e), add);
      } else if (hasAscii(bytes, p, e, 'http://ns.adobe.com/xap/1.0/\0')) {
        collectXmpItems(parseXmpFields(utf8(bytes, p + 29, e)), add);
      } else {
        add('comment', 'low', seg.name);
      }
    } else if (seg.marker === 0xe2) {
      if (hasAscii(bytes, p, e, 'ICC_PROFILE\0')) add('icc', 'low', 'ICC');
    } else if (seg.marker === 0xed) {
      add('iptc', 'low', 'IPTC');
    } else if (seg.marker === 0xeb) {
      if (containsAscii(bytes, p, e, 'c2pa') || containsAscii(bytes, p, e, 'jumb') || hasAscii(bytes, p, e, 'JP')) add('c2pa', 'low', 'C2PA / JUMBF');
    } else if (seg.marker === 0xfe) {
      add('comment', 'low', utf8(bytes, p, e));
    }
  }
  return { found: list() };
}

export function cleanJpeg(bytes, options = {}) {
  const removeICC = options.removeICC === true;
  const removeC2PA = options.removeC2PA !== false;
  const segs = readJpegSegments(bytes);
  let orientation = 0;
  let orientationLe = true;
  let firstExif = false;
  for (const seg of segs) {
    if (seg.marker !== 0xe1 || !hasAscii(bytes, seg.payloadStart, seg.payloadEnd, 'Exif\0\0')) continue;
    if (!firstExif) {
      firstExif = true;
      const tiffStart = seg.payloadStart + 6;
      orientationLe = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
    }
    if (!orientation) {
      const parsed = parseExifPayload(bytes, seg.payloadStart, seg.payloadEnd);
      if (parsed.orientation > 1) orientation = parsed.orientation;
    }
  }
  const kept = [bytes.subarray(0, 2)];
  let orientationWritten = false;
  for (const seg of segs) {
    let drop = false;
    if (seg.marker === 0xe1) {
      if (hasAscii(bytes, seg.payloadStart, seg.payloadEnd, 'Exif\0\0')) {
        if (orientation > 1 && !orientationWritten) {
          kept.push(minimalExifApp1(orientation, orientationLe));
          orientationWritten = true;
        }
      }
      drop = true;
    } else if (seg.marker === 0xed || seg.marker === 0xfe) drop = true;
    else if (seg.marker === 0xeb) drop = removeC2PA;
    else if (seg.marker === 0xe2 && hasAscii(bytes, seg.payloadStart, seg.payloadEnd, 'ICC_PROFILE\0')) drop = removeICC;
    if (!drop) kept.push(bytes.subarray(seg.start, seg.end));
  }
  const notes = orientation > 1 ? ['orientation-kept'] : [];
  return { bytes: concatBytes(kept), mode: 'lossless', notes };
}

// ---------- PNG ----------

export function readPngChunks(bytes) {
  const chunks = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const length = u32be(bytes, pos);
    const type = ascii(bytes, pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    const end = dataEnd + 4;
    if (end > bytes.length) break;
    chunks.push({ type, start: pos, length, dataStart, dataEnd, end });
    pos = end;
    if (type === 'IEND') break;
  }
  return chunks;
}

function pngKeyword(bytes, start, end) {
  let p = start;
  while (p < end && bytes[p] !== 0) p++;
  return { keyword: ascii(bytes, start, Math.min(p, start + 80)), textStart: Math.min(p + 1, end) };
}

export function analyzePng(bytes) {
  const { add, list } = createCollector();
  for (const chunk of readPngChunks(bytes)) {
    const s = chunk.dataStart;
    const e = chunk.dataEnd;
    if (chunk.type === 'tEXt') {
      const { keyword, textStart } = pngKeyword(bytes, s, e);
      const text = utf8(bytes, textStart, e);
      const k = keyword.toLowerCase();
      if (k === 'author' || k === 'copyright') add('author', 'low', text);
      else if (k === 'software') add('software', 'low', text);
      else if (k === 'comment' || k === 'description' || k === 'title') add('comment', 'low', text);
      else add('comment', 'low', `${keyword}: ${text}`);
    } else if (chunk.type === 'zTXt') {
      const { keyword } = pngKeyword(bytes, s, e);
      add('comment', 'low', `${keyword} (zTXt)`);
    } else if (chunk.type === 'iTXt') {
      const { keyword, textStart } = pngKeyword(bytes, s, e);
      let p = textStart;
      const compressed = bytes[p] === 1;
      p += 1;
      p += 1; // compression method
      while (p < e && bytes[p] !== 0) p++; // language tag
      p += 1;
      while (p < e && bytes[p] !== 0) p++; // translated keyword
      p += 1;
      if (keyword === 'XML:com.adobe.xmp') {
        const xml = compressed ? '' : utf8(bytes, p, e);
        collectXmpItems(parseXmpFields(xml), add);
      } else {
        add('comment', 'low', `${keyword}${compressed ? ' (iTXt, compressed)' : ': ' + utf8(bytes, p, e)}`);
      }
    } else if (chunk.type === 'eXIf') {
      collectExifItems(parseExifPayload(bytes, s, e), add);
      add('xmp', 'low', 'eXIf');
    } else if (chunk.type === 'tIME') {
      if (e - s >= 7) {
        const year = u16be(bytes, s);
        const pad = (n) => String(n).padStart(2, '0');
        add('datetime', 'medium', `${year}-${pad(bytes[s + 2])}-${pad(bytes[s + 3])} ${pad(bytes[s + 4])}:${pad(bytes[s + 5])}:${pad(bytes[s + 6])}`);
      }
    } else if (chunk.type === 'caBX') {
      add('c2pa', 'low', 'C2PA / JUMBF');
    } else if (chunk.type === 'iCCP') {
      add('icc', 'low', 'ICC');
    }
  }
  return { found: list() };
}

export function cleanPng(bytes, options = {}) {
  const removeICC = options.removeICC === true;
  const removeC2PA = options.removeC2PA !== false;
  const dropAlways = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME']);
  const out = [bytes.subarray(0, 8)];
  for (const chunk of readPngChunks(bytes)) {
    let drop = dropAlways.has(chunk.type);
    if (chunk.type === 'caBX' && removeC2PA) drop = true;
    if (chunk.type === 'iCCP' && removeICC) drop = true;
    if (drop) continue;
    const raw = bytes.slice(chunk.start, chunk.end);
    // Recompute CRC32 over type + data for every kept chunk.
    const crc = crc32(raw.subarray(4, 8 + chunk.length));
    raw[8 + chunk.length] = (crc >>> 24) & 0xff;
    raw[8 + chunk.length + 1] = (crc >>> 16) & 0xff;
    raw[8 + chunk.length + 2] = (crc >>> 8) & 0xff;
    raw[8 + chunk.length + 3] = crc & 0xff;
    out.push(raw);
  }
  return { bytes: concatBytes(out), mode: 'lossless' };
}

// ---------- WebP ----------

export function readWebpChunks(bytes) {
  const chunks = [];
  const riffSize = u32le(bytes, 4);
  const end = Math.min(bytes.length, 8 + riffSize);
  let pos = 12;
  while (pos + 8 <= end) {
    const fourcc = ascii(bytes, pos, pos + 4);
    const size = u32le(bytes, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > end) break;
    const chunkEnd = Math.min(end, dataEnd + (size & 1));
    chunks.push({ fourcc, size, start: pos, dataStart, dataEnd, end: chunkEnd });
    pos = chunkEnd;
  }
  return chunks;
}

const XMP_PREFIX = 'http://ns.adobe.com/xap/1.0/\0';

export function analyzeWebp(bytes) {
  const { add, list } = createCollector();
  for (const chunk of readWebpChunks(bytes)) {
    const s = chunk.dataStart;
    const e = chunk.dataEnd;
    if (chunk.fourcc === 'EXIF') {
      const parsed = parseExifPayload(bytes, s, e);
      collectExifItems(parsed, add);
      if (!parsed.valid) add('comment', 'low', 'EXIF');
    } else if (chunk.fourcc === 'XMP ') {
      let start = s;
      if (hasAscii(bytes, s, e, XMP_PREFIX)) start = s + XMP_PREFIX.length;
      collectXmpItems(parseXmpFields(utf8(bytes, start, e)), add);
    } else if (chunk.fourcc === 'ICCP') {
      add('icc', 'low', 'ICC');
    } else if (chunk.fourcc === 'C2PA') {
      add('c2pa', 'low', 'C2PA');
    }
  }
  return { found: list() };
}

export function cleanWebp(bytes, options = {}) {
  const removeICC = options.removeICC === true;
  const removeC2PA = options.removeC2PA !== false;
  const chunks = readWebpChunks(bytes);
  const removed = {
    exif: chunks.some((c) => c.fourcc === 'EXIF'),
    xmp: chunks.some((c) => c.fourcc === 'XMP '),
    icc: removeICC && chunks.some((c) => c.fourcc === 'ICCP'),
    c2pa: removeC2PA && chunks.some((c) => c.fourcc === 'C2PA'),
  };
  const kept = [];
  for (const chunk of chunks) {
    let drop = false;
    if (chunk.fourcc === 'EXIF') drop = true;
    else if (chunk.fourcc === 'XMP ') drop = true;
    else if (chunk.fourcc === 'ICCP' && removeICC) drop = true;
    else if (chunk.fourcc === 'C2PA' && removeC2PA) drop = true;
    if (drop) continue;
    const raw = bytes.slice(chunk.start, chunk.end);
    if (chunk.fourcc === 'VP8X' && chunk.dataEnd > chunk.dataStart) {
      let flags = raw[8];
      if (removed.exif) flags &= ~0x08;
      if (removed.xmp) flags &= ~0x04;
      if (removed.icc) flags &= ~0x20;
      if (removed.c2pa) flags &= ~0x01;
      raw[8] = flags;
    }
    kept.push(raw);
  }
  const body = concatBytes(kept);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0);
  header.set([0x57, 0x45, 0x42, 0x50], 8);
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  return { bytes: concatBytes([header, body]), mode: 'lossless' };
}

// ---------- GIF (detect only) ----------

export function analyzeGif(bytes) {
  const { add, list } = createCollector();
  if (containsAscii(bytes, 0, bytes.length, 'XMP DataXMP') || containsAscii(bytes, 0, bytes.length, 'http://ns.adobe.com/xap/1.0/')) {
    collectXmpItems({ gps: null, creatorTool: '', creator: '' }, add);
  }
  return { found: list() };
}
