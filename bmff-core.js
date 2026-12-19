// ISO BMFF (MP4 / MOV / HEIC) metadata parser and remover. DOM-free.
// MP4/MOV: removes moov/udta, moov/meta, top-level meta and C2PA JUMBF boxes,
// zeros creation/modification times in mvhd/tkhd/mdhd, and rewrites stco/co64
// chunk offsets so the media still plays.
// HEIC: finds the Exif item through meta/iinf/iloc and overwrites its bytes in
// place (file structure untouched). Falls back to report-only when unsafe.

import { parseExifPayload, gpsDetail } from './tiff-core.js';
import { collectExifItems, parseXmpFields } from './exif-core.js';
import { concatBytes } from './zip-core.js';

function u16(b, p) { return (b[p] << 8) | b[p + 1]; }
function u32(b, p) { return ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0; }
function u64(b, p) { return u32(b, p) * 4294967296 + u32(b, p + 4); }
function fourcc(b, p) { return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]); }
function ascii(b, start, end) {
  let out = '';
  for (let i = start; i < Math.min(end, b.length); i++) {
    const c = b[i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}
function utf8(b, start, end) {
  const slice = b.subarray(start, Math.min(end, b.length));
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8', { fatal: false }).decode(slice);
  return ascii(b, start, end);
}
function trunc(s, max = 80) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);
const C2PA_UUID = [0xd8, 0xfe, 0xc3, 0xd6, 0x1b, 0x0e, 0x48, 0x3c, 0x92, 0x97, 0x58, 0x28, 0x87, 0x7e, 0xc4, 0x81];
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'mvex', 'moof', 'traf']);

export function sniffBmff(b) {
  if (b.length < 12 || fourcc(b, 4) !== 'ftyp') return '';
  const box = readBox(b, 0, b.length);
  if (!box || box.type !== 'ftyp') return '';
  const major = fourcc(b, 8);
  const brands = [major];
  for (let p = 16; p + 4 <= box.end; p += 4) brands.push(fourcc(b, p));
  if (brands.some((x) => HEIC_BRANDS.has(x))) return 'heic';
  if (brands.some((x) => x === 'qt  ')) return 'mov';
  if (brands.some((x) => /^(isom|iso\d|mp4|avc1|M4V|dash|3gp|3g2|mmp4|f4v)/.test(x))) return 'mp4';
  return '';
}

export function readBox(b, pos, end) {
  if (pos + 8 > end) return null;
  let size = u32(b, pos);
  const type = fourcc(b, pos + 4);
  let header = 8;
  if (size === 1) {
    if (pos + 16 > end) return null;
    size = u64(b, pos + 8);
    header = 16;
  } else if (size === 0) {
    size = end - pos;
  }
  if (size < header || pos + size > end) return null;
  return { type, start: pos, size, header, dataStart: pos + header, end: pos + size };
}

export function childBoxes(b, box) {
  const out = [];
  let pos = box.dataStart + (box.type === 'meta' ? 4 : 0);
  while (pos + 8 <= box.end) {
    const c = readBox(b, pos, box.end);
    if (!c) break;
    out.push(c);
    pos = c.end;
  }
  return out;
}

function topBoxes(b) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= b.length) {
    const box = readBox(b, pos, b.length);
    if (!box) break;
    out.push(box);
    if (box.end <= pos) break;
    pos = box.end;
  }
  return out;
}

function makeBox(type, payload) {
  const out = new Uint8Array(8 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  out.set(payload, 8);
  return out;
}

function mp4Time(value) {
  if (!value) return '';
  const unix = value - 2082844800;
  const d = new Date(unix * 1000);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

function timeFields(b, box) {
  const version = b[box.dataStart];
  const width = version === 1 ? 8 : 4;
  const read = (p) => (width === 8 ? u64(b, p) : u32(b, p));
  return { creation: read(box.dataStart + 4), modification: read(box.dataStart + 4 + width) };
}

function zeroTimes(data) {
  const version = data[0];
  if (version === 1) {
    data.fill(0, 4, 20);
  } else {
    data.fill(0, 4, 12);
  }
}

function isC2paBox(b, box) {
  if (box.type === 'jumb' || box.type === 'c2pa') return true;
  if (box.type === 'uuid' && box.dataStart + 16 <= box.end) {
    for (let i = 0; i < 16; i++) if (b[box.dataStart + i] !== C2PA_UUID[i]) return false;
    return true;
  }
  return false;
}

function parseIso6709(text) {
  const m = String(text || '').match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

function textAtom(b, box) {
  const len = box.end - box.dataStart;
  if (len >= 4) {
    const declared = u16(b, box.dataStart);
    if (declared === len - 4 || declared === len - 2 - 2) {
      const start = box.dataStart + (declared === len - 4 ? 4 : 2);
      return { value: ascii(b, start, box.end), utf8: utf8(b, start, box.end) };
    }
  }
  return { value: ascii(b, box.dataStart, box.end), utf8: utf8(b, box.dataStart, box.end) };
}

function parseMetaKeys(b, metaBox, state) {
  const kids = childBoxes(b, metaBox);
  const keysBox = kids.find((k) => k.type === 'keys' && k.dataStart + 8 <= k.end);
  const ilst = kids.find((k) => k.type === 'ilst');
  if (!keysBox || !ilst) return;
  const keys = [];
  let p = keysBox.dataStart + 4;
  const count = u32(b, p);
  p += 4;
  for (let i = 0; i < count && p + 8 <= keysBox.end; i++) {
    const size = u32(b, p);
    if (size < 8) break;
    keys.push(ascii(b, p + 8, p + size));
    p += size;
  }
  for (const item of childBoxes(b, ilst)) {
    const idx = u32(b, item.start + 4);
    const key = keys[idx - 1] || '';
    for (const data of childBoxes(b, item)) {
      if (data.type !== 'data' || data.dataStart + 8 > data.end) continue;
      const kind = u32(b, data.dataStart);
      const value = kind === 1 || kind === 2 ? utf8(b, data.dataStart + 8, data.end) : ascii(b, data.dataStart + 8, data.end);
      if (!value) continue;
      if (/location\.ISO6709$/i.test(key)) {
        const gps = parseIso6709(value);
        if (gps) state.gps = { ...(state.gps || {}), ...gps };
      } else if (/\.make$/i.test(key)) state.make = value;
      else if (/\.model$/i.test(key)) state.model = value;
      else if (/\.software$/i.test(key)) state.software = value;
      else if (/creationdate$/i.test(key)) state.datetime = value;
      else if (/\.(author|copyright)$/i.test(key)) state.author = value;
    }
  }
}

function collectState(state, add) {
  if (state.gps) add('gps', 'high', gpsDetail(state.gps));
  const device = [state.make, state.model].filter(Boolean).join(' · ');
  if (device) add('device', 'medium', device);
  if (state.datetime) add('datetime', 'medium', state.datetime);
  if (state.software) add('software', 'low', state.software);
  if (state.author) add('author', 'low', state.author);
}

function scanUdta(b, udtaBox, state) {
  for (const u of childBoxes(b, udtaBox)) {
    if (u.type === 'meta') {
      parseMetaKeys(b, u, state);
      continue;
    }
    const text = textAtom(b, u);
    if (u.type === '\u00a9xyz') {
      const gps = parseIso6709(text.value);
      if (gps) state.gps = { ...(state.gps || {}), ...gps };
    } else if (u.type === '\u00a9mak') state.make = text.utf8;
    else if (u.type === '\u00a9mod') state.model = text.utf8;
    else if (u.type === '\u00a9swr' || u.type === '\u00a9too' || u.type === '\u00a9fmt' || u.type === '\u00a9inf') state.software = state.software || text.utf8;
    else if (u.type === '\u00a9day') state.datetime = text.utf8;
    else if (u.type === '\u00a9ART' || u.type === '\u00a9cpy' || u.type === '\u00a9aut' || u.type === '\u00a9wrt') state.author = state.author || text.utf8;
    else if (u.type === '\u00a9cmt' || u.type === '\u00a9des' || u.type === '\u00a9nam') state.comment = state.comment || text.utf8;
    else if (u.type === 'XMP_') state.xmp = true;
    else state.other = state.other || u.type.replace(/^\u00a9/, '©');
  }
}

function scanMoov(b, box, state) {
  for (const child of childBoxes(b, box)) {
    if (CONTAINERS.has(child.type)) {
      scanMoov(b, child, state);
    } else if (child.type === 'udta') {
      scanUdta(b, child, state);
    } else if (child.type === 'meta') {
      parseMetaKeys(b, child, state);
    } else if (child.type === 'mvhd' || child.type === 'tkhd' || child.type === 'mdhd') {
      const { creation, modification } = timeFields(b, child);
      if (creation || modification) {
        state.datetime = state.datetime || mp4Time(creation || modification);
        state.hasTime = true;
      }
    }
  }
}

export function analyzeBmff(bytes) {
  const items = new Map();
  const add = (key, risk, detail = '') => {
    const prev = items.get(key);
    if (!prev) items.set(key, { key, risk, detail: trunc(detail) });
    else if (!prev.detail && detail) prev.detail = trunc(detail);
  };
  const state = {};
  for (const box of topBoxes(bytes)) {
    if (box.type === 'moov') scanMoov(bytes, box, state);
    else if (box.type === 'meta') parseMetaKeys(bytes, box, state);
    else if (box.type === 'udta') scanUdta(bytes, box, state);
    else if (isC2paBox(bytes, box)) add('c2pa', 'low', 'C2PA / JUMBF');
  }
  collectState(state, add);
  if (state.xmp) add('xmp', 'low', 'XMP');
  if (state.comment) add('comment', 'low', state.comment);
  if (state.other) add('comment', 'low', state.other);
  return { found: [...items.values()] };
}

function buildMoovPart(b, box, mapOffset) {
  if (box.type === 'udta' || box.type === 'meta') return null;
  if (CONTAINERS.has(box.type)) {
    const parts = [];
    for (const child of childBoxes(b, box)) {
      const part = buildMoovPart(b, child, mapOffset);
      if (part) parts.push(part);
    }
    return makeBox(box.type, concatBytes(parts));
  }
  const data = b.slice(box.dataStart, box.end);
  if (box.type === 'mvhd' || box.type === 'tkhd' || box.type === 'mdhd') zeroTimes(data);
  else if (box.type === 'stco') patchStco(data, mapOffset);
  else if (box.type === 'co64') patchCo64(data, mapOffset);
  else if (box.type === 'tfhd') patchTfhd(data, mapOffset);
  return makeBox(box.type, data);
}

function patchStco(data, mapOffset) {
  if (data.length < 12) return;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = dv.getUint32(4, false);
  for (let i = 0; i < count && 8 + (i + 1) * 4 <= data.length; i++) {
    const old = dv.getUint32(8 + i * 4, false);
    dv.setUint32(8 + i * 4, mapOffset(old), false);
  }
}

function patchCo64(data, mapOffset) {
  if (data.length < 16) return;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = dv.getUint32(4, false);
  for (let i = 0; i < count && 8 + (i + 1) * 8 <= data.length; i++) {
    const hi = dv.getUint32(8 + i * 8, false);
    const lo = dv.getUint32(12 + i * 8, false);
    const old = hi * 4294967296 + lo;
    const next = mapOffset(old);
    dv.setUint32(8 + i * 8, Math.floor(next / 4294967296), false);
    dv.setUint32(12 + i * 8, next >>> 0, false);
  }
}

function patchTfhd(data, mapOffset) {
  if (data.length < 12) return;
  const flags = (data[1] << 16) | (data[2] << 8) | data[3];
  if (!(flags & 0x000001) || data.length < 16) return;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const old = dv.getUint32(8, false) * 4294967296 + dv.getUint32(12, false);
  if (old === 0) return;
  const next = mapOffset(old);
  dv.setUint32(8, Math.floor(next / 4294967296), false);
  dv.setUint32(12, next >>> 0, false);
}

export function cleanBmff(bytes, options = {}) {
  const removeC2PA = options.removeC2PA !== false;
  const top = topBoxes(bytes);
  const moov = top.find((x) => x.type === 'moov');
  const dropped = (box) => box.type === 'meta' || (removeC2PA && isC2paBox(bytes, box));

  let moovDraft = null;
  if (moov) moovDraft = buildMoovPart(bytes, moov, (o) => o);

  const layout = [];
  let pos = 0;
  for (const box of top) {
    if (dropped(box)) continue;
    if (box.type === 'moov' && moovDraft) {
      layout.push({ box, newStart: pos, newSize: moovDraft.length, newDataStart: pos + 8, isMoov: true });
      pos += moovDraft.length;
    } else {
      layout.push({ box, newStart: pos, newSize: box.size, newDataStart: pos + box.header, isMoov: false });
      pos += box.size;
    }
  }

  const mapOffset = (old) => {
    for (const item of layout) {
      if (old >= item.box.start && old < item.box.end) {
        if (item.box.type === 'mdat') return item.newStart + (old - item.box.start);
      }
    }
    for (const item of layout) {
      if (old >= item.box.start && old < item.box.end) return item.newStart + (old - item.box.start);
    }
    return old;
  };

  const parts = [];
  for (const item of layout) {
    if (item.isMoov) {
      const rebuilt = buildMoovPart(bytes, item.box, mapOffset);
      if (rebuilt.length !== item.newSize) throw new Error('moov size changed during rebuild');
      parts.push(rebuilt);
    } else {
      parts.push(bytes.slice(item.box.start, item.box.end));
    }
  }
  return { bytes: concatBytes(parts), mode: 'lossless' };
}

// ---------- HEIC ----------

function parseInfe(b, box) {
  const p = box.dataStart;
  const version = b[p];
  let q = p + 4;
  const id = version >= 3 ? u32(b, q) : u16(b, q);
  q += version >= 3 ? 4 : 2;
  q += 2;
  const itemType = fourcc(b, q);
  q += 4;
  let nameEnd = q;
  while (nameEnd < box.end && b[nameEnd] !== 0) nameEnd++;
  const itemName = ascii(b, q, nameEnd);
  let contentType = '';
  if (itemType === 'mime') {
    const cStart = Math.min(nameEnd + 1, box.end);
    let cEnd = cStart;
    while (cEnd < box.end && b[cEnd] !== 0) cEnd++;
    contentType = ascii(b, cStart, cEnd);
  }
  return { id, itemType, itemName, contentType };
}

function parseMetaInfo(b, metaBox) {
  const info = { items: [], iloc: new Map() };
  for (const kid of childBoxes(b, metaBox)) {
    if (kid.type === 'iinf') {
      const version = b[kid.dataStart];
      let p = kid.dataStart + 4 + (version === 0 ? 2 : 4);
      while (p + 8 <= kid.end) {
        const infe = readBox(b, p, kid.end);
        if (!infe) break;
        if (infe.type === 'infe') info.items.push(parseInfe(b, infe));
        p = infe.end;
      }
    } else if (kid.type === 'iloc') {
      const p = kid.dataStart;
      const version = b[p];
      const b4 = b[p + 4];
      const b5 = b[p + 5];
      const offsetSize = b4 >> 4;
      const lengthSize = b4 & 15;
      const baseOffsetSize = b5 >> 4;
      const indexSize = version === 1 || version === 2 ? b5 & 15 : 0;
      let q = p + 6;
      const readSized = (size) => {
        let v = 0;
        for (let i = 0; i < size; i++) v = v * 256 + b[q + i];
        q += size;
        return v;
      };
      const count = version < 2 ? u16(b, q) : u32(b, q);
      q += version < 2 ? 2 : 4;
      for (let i = 0; i < count && q < kid.end; i++) {
        const id = version < 2 ? u16(b, q) : u32(b, q);
        q += version < 2 ? 2 : 4;
        let construction = 0;
        if (version === 1 || version === 2) {
          construction = u16(b, q) & 0x000f;
          q += 2;
        }
        q += 2;
        const baseOffset = readSized(baseOffsetSize);
        const extentCount = u16(b, q);
        q += 2;
        const extents = [];
        for (let k = 0; k < extentCount; k++) {
          if (indexSize) q += indexSize;
          const extentOffset = readSized(offsetSize);
          const extentLength = readSized(lengthSize);
          extents.push({ offset: baseOffset + extentOffset, length: extentLength, construction });
        }
        info.iloc.set(id, extents);
      }
    }
  }
  return info;
}

function exifAt(b, start, end) {
  const candidates = [];
  if (end - start >= 4) {
    const off = u32(b, start);
    candidates.push(start + 4 + off, start + off);
  }
  candidates.push(start);
  for (const c of candidates) {
    if (c < start || c >= end) continue;
    const parsed = parseExifPayload(b, c, end);
    if (parsed.valid) return parsed;
  }
  return null;
}

function scanHeic(bytes) {
  const items = new Map();
  const add = (key, risk, detail = '') => {
    if (!items.has(key)) items.set(key, { key, risk, detail: trunc(detail) });
  };
  const metaBox = topBoxes(bytes).find((x) => x.type === 'meta');
  if (!metaBox) return { items, extents: [], foundExif: false };
  const info = parseMetaInfo(bytes, metaBox);
  const extents = [];
  let foundExif = false;
  for (const item of info.items) {
    const locs = info.iloc.get(item.id) || [];
    if (item.itemType === 'Exif') {
      foundExif = true;
      for (const loc of locs) {
        if (loc.construction !== 0 || loc.length <= 0 || loc.offset + loc.length > bytes.length) continue;
        extents.push({ offset: loc.offset, length: loc.length });
        const parsed = exifAt(bytes, loc.offset, loc.offset + loc.length);
        if (parsed) collectExifItems(parsed, add);
      }
    } else if (item.itemType === 'mime' && /rdf\+xml/i.test(item.contentType)) {
      for (const loc of locs) {
        if (loc.construction !== 0 || loc.length <= 0 || loc.offset + loc.length > bytes.length) continue;
        const xml = utf8(bytes, loc.offset, loc.offset + loc.length).replace(/\0/g, '').trim();
        if (!xml) continue;
        extents.push({ offset: loc.offset, length: loc.length });
        const fields = parseXmpFields(xml);
        if (fields.gps) add('gps', 'high', gpsDetail(fields.gps));
        if (fields.creatorTool) add('software', 'low', fields.creatorTool);
        if (fields.creator) add('author', 'low', fields.creator);
        add('xmp', 'low', 'XMP');
      }
    }
  }
  return { items, extents, foundExif };
}

export function analyzeHeic(bytes) {
  const { items } = scanHeic(bytes);
  return { found: [...items.values()] };
}

export function cleanHeic(bytes) {
  const { items, extents, foundExif } = scanHeic(bytes);
  if (!extents.length) {
    const out = bytes.slice();
    return { bytes: out, mode: foundExif ? 'detect-only' : 'lossless', notes: foundExif ? ['heic-detect-only'] : [] };
  }
  const out = bytes.slice();
  for (const ext of extents) out.fill(0, ext.offset, ext.offset + ext.length);
  if (!items.size) return { bytes: out, mode: 'lossless', notes: [] };
  return { bytes: out, mode: 'zeroed', notes: ['heic-zeroed'] };
}
