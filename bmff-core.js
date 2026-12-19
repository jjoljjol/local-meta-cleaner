// ISO BMFF (MP4 / MOV / HEIC) metadata parser and remover. DOM-free.
// MP4/MOV: removes moov/udta, moov/meta, top-level udta/meta, C2PA JUMBF boxes
// and top-level XMP uuid boxes, zeros creation/modification times in
// mvhd/tkhd/mdhd, and rewrites stco/co64/tfhd/trun/sidx/tfra offsets so the
// media still plays. Fragmented files that cannot be corrected safely are
// returned unchanged with a report-only note.
// HEIC: finds the Exif/XMP/C2PA/ICC item through meta/iinf/iloc (and ICC colr
// properties) and overwrites its bytes in place (file structure untouched).
// Falls back to report-only when unsafe.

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
const XMP_UUID = [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac];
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

function hasUuid(b, box, uuid) {
  if (box.type !== 'uuid' || box.dataStart + 16 > box.end) return false;
  for (let i = 0; i < 16; i++) if (b[box.dataStart + i] !== uuid[i]) return false;
  return true;
}

function isC2paBox(b, box) {
  if (box.type === 'jumb' || box.type === 'c2pa') return true;
  return hasUuid(b, box, C2PA_UUID);
}

function isXmpUuidBox(b, box) {
  return hasUuid(b, box, XMP_UUID);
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
    else if (isXmpUuidBox(bytes, box)) {
      const xml = utf8(bytes, box.dataStart + 16, box.end).replace(/\0/g, '');
      const fields = parseXmpFields(xml);
      if (fields.gps) add('gps', 'high', gpsDetail(fields.gps));
      if (fields.creatorTool) add('software', 'low', fields.creatorTool);
      if (fields.creator) add('author', 'low', fields.creator);
      add('xmp', 'low', 'XMP (uuid)');
    } else if (isC2paBox(bytes, box)) add('c2pa', 'low', 'C2PA / JUMBF');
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

// ---------- fragmented MP4 offset correction ----------

function writeU32(out, offset, value) {
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(offset, value >>> 0, false);
}

function writeU64(out, offset, value) {
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(offset, Math.floor(value / 4294967296), false);
  dv.setUint32(offset + 4, value >>> 0, false);
}

function patchTfhdInPlace(b, out, origin, box, mapOffset) {
  const p = box.dataStart;
  const end = box.end;
  if (p + 8 > end) throw new Error('tfhd too short');
  const flags = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
  let cursor = p + 8;
  let explicit = false;
  let baseOld = 0;
  let baseNew = 0;
  if (flags & 0x000001) {
    if (cursor + 8 > end) throw new Error('tfhd base offset truncated');
    baseOld = u64(b, cursor);
    baseNew = mapOffset(baseOld);
    writeU64(out, cursor - origin, baseNew);
    cursor += 8;
    explicit = true;
  }
  // Make sure the fixed optional fields fit before the box ends.
  const optional = ((flags & 0x000002) ? 4 : 0) + ((flags & 0x000008) ? 4 : 0)
    + ((flags & 0x000010) ? 4 : 0) + ((flags & 0x000020) ? 4 : 0);
  if (cursor + optional > end) throw new Error('tfhd fields truncated');
  return { explicit, baseOld, baseNew, defaultBaseIsMoof: (flags & 0x020000) !== 0 };
}

function patchTrunInPlace(b, out, origin, box, mapOffset, baseOld, baseNew) {
  const p = box.dataStart;
  const end = box.end;
  if (p + 8 > end) throw new Error('trun too short');
  const flags = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
  const sampleCount = u32(b, p + 4);
  let cursor = p + 8;
  if (flags & 0x000001) {
    if (cursor + 4 > end) throw new Error('trun data offset truncated');
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const oldOffset = view.getInt32(cursor, false);
    const oldTarget = baseOld + oldOffset;
    const newTarget = mapOffset(oldTarget);
    const newOffset = newTarget - baseNew;
    if (!Number.isInteger(newOffset) || newOffset < -2147483648 || newOffset > 2147483647) {
      throw new Error('trun data offset out of range');
    }
    new DataView(out.buffer, out.byteOffset, out.byteLength).setInt32(cursor - origin, newOffset, false);
    cursor += 4;
  }
  if (flags & 0x000004) cursor += 4;
  const perSample = ((flags & 0x000100) ? 4 : 0) + ((flags & 0x000200) ? 4 : 0)
    + ((flags & 0x000400) ? 4 : 0) + ((flags & 0x000800) ? 4 : 0);
  if (cursor + sampleCount * perSample > end) throw new Error('trun sample table truncated');
}

function patchMoof(b, box, mapOffset) {
  const out = b.slice(box.start, box.end);
  const origin = box.start;
  const trafs = childBoxes(b, box).filter((c) => c.type === 'traf');
  for (let i = 0; i < trafs.length; i++) {
    const traf = trafs[i];
    const kids = childBoxes(b, traf);
    const tfhd = kids.find((k) => k.type === 'tfhd');
    if (!tfhd) throw new Error('traf without tfhd');
    const info = patchTfhdInPlace(b, out, origin, tfhd, mapOffset);
    let baseOld;
    let baseNew;
    if (info.explicit) {
      baseOld = info.baseOld;
      baseNew = info.baseNew;
    } else {
      if (i > 0 && !info.defaultBaseIsMoof) throw new Error('implicit base offset for later traf is ambiguous');
      baseOld = box.start;
      baseNew = mapOffset(box.start);
    }
    for (const kid of kids) {
      if (kid.type === 'trun') patchTrunInPlace(b, out, origin, kid, mapOffset, baseOld, baseNew);
    }
  }
  return out;
}

function patchSidx(b, box, mapOffset, findKeptTopStart) {
  const out = b.slice(box.start, box.end);
  const origin = box.start;
  const p = box.dataStart;
  const end = box.end;
  if (p + 24 > end) throw new Error('sidx too short');
  const version = b[p];
  if (version > 1) throw new Error('unsupported sidx version');
  const header = version === 0 ? 24 : 32;
  if (p + header > end) throw new Error('sidx header truncated');
  const firstPos = version === 0 ? p + 16 : p + 20;
  const firstOffset = version === 0 ? u32(b, firstPos) : u64(b, firstPos);
  const count = u16(b, p + header - 2);
  let entryPos = p + header;
  if (entryPos + count * 12 > end) throw new Error('sidx entries truncated');

  const newEnd = mapOffset(end);
  let oldCursor = end + firstOffset;
  const firstBox = findKeptTopStart(oldCursor);
  if (!firstBox || (firstBox.type !== 'moof' && firstBox.type !== 'mdat')) throw new Error('sidx first reference is ambiguous');
  let newCursor = mapOffset(oldCursor);
  const newFirst = newCursor - newEnd;
  if (newFirst < 0) throw new Error('sidx first offset underflow');
  if (version === 0) {
    if (newFirst > 0xffffffff) throw new Error('sidx first offset overflow');
    writeU32(out, firstPos - origin, newFirst);
  } else writeU64(out, firstPos - origin, newFirst);

  for (let i = 0; i < count; i++) {
    const word = u32(b, entryPos);
    const type = word >>> 31;
    const refSize = word & 0x7fffffff;
    const oldStart = oldCursor;
    const oldRefEnd = oldStart + refSize;
    const refBox = findKeptTopStart(oldStart);
    if (!refBox) throw new Error('sidx reference start is ambiguous');
    if ((type === 0 && refBox.type !== 'moof' && refBox.type !== 'mdat') || (type === 1 && refBox.type !== 'sidx')) {
      throw new Error('sidx reference type does not match its target');
    }
    const newRefEnd = mapOffset(oldRefEnd);
    const newSize = newRefEnd - newCursor;
    if (!Number.isInteger(newSize) || newSize < 0 || newSize > 0x7fffffff) throw new Error('sidx reference size out of range');
    writeU32(out, entryPos - origin, ((type << 31) | newSize) >>> 0);
    oldCursor = oldRefEnd;
    newCursor = newRefEnd;
    entryPos += 12;
  }
  return out;
}

function patchMfra(b, box, mapOffset, isMoofStart) {
  const out = b.slice(box.start, box.end);
  const origin = box.start;
  for (const child of childBoxes(b, box)) {
    if (child.type !== 'tfra') continue;
    const p = child.dataStart;
    const end = child.end;
    if (p + 16 > end) throw new Error('tfra too short');
    const version = b[p];
    if (version > 1) throw new Error('unsupported tfra version');
    const sizes = u32(b, p + 8);
    const lenTraf = ((sizes >>> 4) & 3) + 1;
    const lenTrun = ((sizes >>> 2) & 3) + 1;
    const lenSample = (sizes & 3) + 1;
    const count = u32(b, p + 12);
    const timeSize = version === 0 ? 4 : 8;
    const entrySize = timeSize * 2 + lenTraf + lenTrun + lenSample;
    if (p + 16 + count * entrySize > end) throw new Error('tfra entries truncated');
    let cursor = p + 16;
    for (let i = 0; i < count; i++) {
      const offsetPos = cursor + timeSize;
      const old = version === 0 ? u32(b, offsetPos) : u64(b, offsetPos);
      if (!isMoofStart(old)) throw new Error('tfra moof offset does not point to a moof');
      const next = mapOffset(old);
      if (version === 0) {
        if (next > 0xffffffff) throw new Error('tfra moof offset overflow');
        writeU32(out, offsetPos - origin, next);
      } else writeU64(out, offsetPos - origin, next);
      cursor += entrySize;
    }
  }
  return out;
}

function cleanBmffDraft(bytes, options) {
  const removeC2PA = options.removeC2PA !== false;
  const top = topBoxes(bytes);
  if (top.length === 0 || top[top.length - 1].end !== bytes.length) throw new Error('top-level boxes do not cover the file');
  const moov = top.find((x) => x.type === 'moov');
  const dropped = (box) => box.type === 'meta' || box.type === 'udta'
    || isXmpUuidBox(bytes, box) || (removeC2PA && isC2paBox(bytes, box));

  let moovDraft = null;
  if (moov) moovDraft = buildMoovPart(bytes, moov, (o) => o);

  const layout = [];
  let pos = 0;
  for (const box of top) {
    if (dropped(box)) continue;
    if (box.type === 'moov' && moovDraft) {
      layout.push({ box, newStart: pos, newSize: moovDraft.length, isMoov: true });
      pos += moovDraft.length;
    } else {
      layout.push({ box, newStart: pos, newSize: box.size, isMoov: false });
      pos += box.size;
    }
  }

  const mapOffset = (old) => {
    if (!Number.isFinite(old) || old < 0) throw new Error('invalid offset');
    for (const item of layout) {
      if (old >= item.box.start && old < item.box.end) return item.newStart + (old - item.box.start);
    }
    for (const item of layout) {
      if (old === item.box.end) return item.newStart + item.newSize;
    }
    for (const item of layout) {
      if (old < item.box.start) return item.newStart;
    }
    if (old === bytes.length) return pos;
    return pos;
  };

  const mapOffsetChecked = (old, allowDropBoundary = false) => {
    if (!Number.isFinite(old) || old < 0 || old > bytes.length) throw new Error('offset out of range');
    for (const box of top) {
      if (!dropped(box) || old < box.start || old >= box.end) continue;
      // A boundary that is the end of the previous kept box is valid when the caller maps a range end.
      if (allowDropBoundary && old === box.start && layout.some((item) => item.box.end === old)) continue;
      throw new Error('offset points into a removed box');
    }
    return mapOffset(old);
  };
  const findKeptTopStart = (old) => top.find((box) => !dropped(box) && box.start === old) || null;
  const isMoofStart = (old) => top.some((box) => !dropped(box) && box.type === 'moof' && box.start === old);

  const parts = [];
  for (const item of layout) {
    const box = item.box;
    if (item.isMoov) {
      const rebuilt = buildMoovPart(bytes, box, mapOffsetChecked);
      if (rebuilt.length !== item.newSize) throw new Error('moov size changed during rebuild');
      parts.push(rebuilt);
    } else if (box.type === 'moof') {
      parts.push(patchMoof(bytes, box, mapOffsetChecked));
    } else if (box.type === 'sidx') {
      parts.push(patchSidx(bytes, box, (old) => mapOffsetChecked(old, true), findKeptTopStart));
    } else if (box.type === 'mfra') {
      parts.push(patchMfra(bytes, box, mapOffsetChecked, isMoofStart));
    } else {
      parts.push(bytes.slice(box.start, box.end));
    }
  }
  return { bytes: concatBytes(parts), mode: 'lossless', notes: [] };
}

export function cleanBmff(bytes, options = {}) {
  try {
    return cleanBmffDraft(bytes, options);
  } catch {
    // Never hand back a fragile or half-corrected video. Keep the original.
    return { bytes: bytes.slice(), mode: 'detect-only', notes: ['bmff-unpatched'] };
  }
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

function hasNonZero(b, start, end) {
  for (let i = start; i < end; i++) if (b[i] !== 0) return true;
  return false;
}

function heicItemKind(item) {
  if (item.itemType === 'Exif') return 'exif';
  if (item.itemType === 'mime' && /rdf\+xml/i.test(item.contentType)) return 'xmp';
  if (item.itemType === 'c2pa' || (item.itemType === 'mime' && /c2pa/i.test(item.contentType))) return 'c2pa';
  if (item.itemType === 'ICC ' || item.itemType === 'icc ' || item.itemType === 'prof' || item.itemType === 'rICC') return 'icc';
  if (item.itemType === 'mime' && /icc/i.test(item.contentType)) return 'icc';
  return '';
}

function scanHeicColr(bytes, metaBox, add, extents) {
  const iprp = childBoxes(bytes, metaBox).find((k) => k.type === 'iprp');
  if (!iprp) return;
  for (const ipco of childBoxes(bytes, iprp).filter((k) => k.type === 'ipco')) {
    for (const colr of childBoxes(bytes, ipco).filter((k) => k.type === 'colr')) {
      if (colr.dataStart + 4 > colr.end) continue;
      const colorType = fourcc(bytes, colr.dataStart);
      if (colorType !== 'prof' && colorType !== 'rICC') continue;
      const start = colr.dataStart + 4;
      const length = colr.end - start;
      if (length <= 0 || !hasNonZero(bytes, start, colr.end)) continue;
      add('icc', 'low', 'ICC');
      extents.push({ kind: 'icc', offset: start, length });
    }
  }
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
    const kind = heicItemKind(item);
    if (!kind) continue;
    const locs = info.iloc.get(item.id) || [];
    if (kind === 'exif') {
      foundExif = true;
      for (const loc of locs) {
        if (loc.construction !== 0 || loc.length <= 0 || loc.offset + loc.length > bytes.length) continue;
        extents.push({ kind: 'exif', offset: loc.offset, length: loc.length });
        const parsed = exifAt(bytes, loc.offset, loc.offset + loc.length);
        if (parsed) collectExifItems(parsed, add);
      }
    } else if (kind === 'xmp') {
      for (const loc of locs) {
        if (loc.construction !== 0 || loc.length <= 0 || loc.offset + loc.length > bytes.length) continue;
        const xml = utf8(bytes, loc.offset, loc.offset + loc.length).replace(/\0/g, '').trim();
        if (!xml) continue;
        extents.push({ kind: 'xmp', offset: loc.offset, length: loc.length });
        const fields = parseXmpFields(xml);
        if (fields.gps) add('gps', 'high', gpsDetail(fields.gps));
        if (fields.creatorTool) add('software', 'low', fields.creatorTool);
        if (fields.creator) add('author', 'low', fields.creator);
        add('xmp', 'low', 'XMP');
      }
    } else {
      const key = kind === 'c2pa' ? 'c2pa' : 'icc';
      let present = false;
      for (const loc of locs) {
        if (loc.construction !== 0 || loc.length <= 0 || loc.offset + loc.length > bytes.length) continue;
        if (!hasNonZero(bytes, loc.offset, loc.offset + loc.length)) continue;
        present = true;
        extents.push({ kind, offset: loc.offset, length: loc.length });
      }
      if (present) add(key, 'low', key === 'c2pa' ? 'C2PA / JUMBF' : 'ICC');
    }
  }
  scanHeicColr(bytes, metaBox, add, extents);
  return { items, extents, foundExif };
}

export function analyzeHeic(bytes) {
  const { items } = scanHeic(bytes);
  return { found: [...items.values()] };
}

export function cleanHeic(bytes, options = {}) {
  const removeC2PA = options.removeC2PA !== false;
  const removeICC = options.removeICC === true;
  const { items, extents, foundExif } = scanHeic(bytes);
  const targets = extents.filter((ext) => {
    if (ext.kind === 'c2pa') return removeC2PA;
    if (ext.kind === 'icc') return removeICC;
    return true;
  });
  if (!targets.length) {
    const out = bytes.slice();
    const detectOnly = foundExif && !extents.some((ext) => ext.kind === 'exif');
    return {
      bytes: out,
      mode: detectOnly ? 'detect-only' : 'lossless',
      notes: detectOnly ? ['heic-detect-only'] : [],
    };
  }
  const out = bytes.slice();
  for (const ext of targets) out.fill(0, ext.offset, ext.offset + ext.length);
  if (!items.size) return { bytes: out, mode: 'lossless', notes: [] };
  return { bytes: out, mode: 'zeroed', notes: ['heic-zeroed'] };
}
