// Test fixtures: build small but structurally valid MP4 / MOV / HEIC (ISO BMFF) bytes.
// No Node imports, so the same file works in the browser for E2E checks.

import { concatBytes } from './zip-core.js';
import { buildTiff, bytesOf } from './fixtures-image.js';
export { bytesOf };

const C2PA_UUID = new Uint8Array([0xd8, 0xfe, 0xc3, 0xd6, 0x1b, 0x0e, 0x48, 0x3c, 0x92, 0x97, 0x58, 0x28, 0x87, 0x7e, 0xc4, 0x81]);
const XMP_UUID = new Uint8Array([0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac]);

export function box(type, ...payloads) {
  const payload = payloads.length === 1 ? payloads[0] : concatBytes(payloads);
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length, false);
  if (typeof type === 'string') {
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  } else {
    out.set(type, 4);
  }
  out.set(payload, 8);
  return out;
}

export function u16b(v) { return new Uint8Array([(v >> 8) & 0xff, v & 0xff]); }
export function u32b(v) { return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]); }
export function u64b(v) {
  const hi = Math.floor(v / 4294967296);
  const lo = v >>> 0;
  return concatBytes([u32b(hi), u32b(lo)]);
}
function zeros(n) { return new Uint8Array(n); }

export function fullbox(version, flags, ...payloads) {
  return concatBytes([new Uint8Array([version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]), ...payloads]);
}

export function textAtom(type, text) {
  const data = bytesOf(text);
  return box(type, u16b(data.length), u16b(0), data);
}

export function ftypBox(major = 'isom', compat = ['isom', 'mp42'], minor = 512) {
  const brands = [major, ...compat].filter((v, i, a) => a.indexOf(v) === i);
  return box('ftyp', bytesOf(major), u32b(minor), ...brands.map((b) => bytesOf(b)));
}

function mvhd(creation, modification, version = 0) {
  const sizes = version === 1 ? 80 : 100;
  const head = version === 1
    ? fullbox(1, 0, u64b(creation), u64b(modification), u32b(1000), u64b(1000))
    : fullbox(0, 0, u32b(creation), u32b(modification), u32b(1000), u32b(1000));
  const rest = new Uint8Array(sizes - head.length);
  return box('mvhd', head, rest);
}

function tkhd(creation, modification, version = 0) {
  const head = version === 1
    ? fullbox(1, 3, u64b(creation), u64b(modification), u32b(1), u32b(0), u64b(1000))
    : fullbox(0, 3, u32b(creation), u32b(modification), u32b(1), u32b(0), u32b(1000));
  return box('tkhd', head, zeros(60));
}

function mdhd(creation, modification, version = 0) {
  const head = version === 1
    ? fullbox(1, 0, u64b(creation), u64b(modification), u32b(48000), u64b(48000))
    : fullbox(0, 0, u32b(creation), u32b(modification), u32b(48000), u32b(48000));
  return box('mdhd', head, zeros(4));
}

export function stcoBox(offset) {
  return box('stco', fullbox(0, 0, u32b(1), u32b(offset)));
}
export function co64Box(offset) {
  return box('co64', fullbox(0, 0, u32b(1), u64b(offset)));
}

export function metaKeysBox(entries) {
  const keys = [];
  entries.forEach((e) => {
    const keyBytes = bytesOf(e.key);
    keys.push(u32b(8 + keyBytes.length), bytesOf('mdta'), keyBytes);
  });
  const keysBox = box('keys', fullbox(0, 0, u32b(entries.length), ...keys));
  const ilstItems = entries.map((e, i) => {
    const value = bytesOf(e.value);
    return box(u32b(i + 1), box('data', u32b(1), u32b(0), value));
  });
  const ilst = box('ilst', ...ilstItems);
  const hdlr = box('hdlr', fullbox(0, 0, u32b(0), bytesOf('mdta'), zeros(12), new Uint8Array([0])));
  return box('meta', fullbox(0, 0), hdlr, keysBox, ilst);
}

export function c2paUuidBox() {
  return box('uuid', C2PA_UUID, bytesOf('c2pa'), zeros(8));
}

export function xmpUuidBox(xml = '<x:xmpmeta><rdf:Description xmp:CreatorTool="Camera App"/></x:xmpmeta>') {
  return box('uuid', XMP_UUID, bytesOf(xml));
}

export function buildUdta(udta = {}) {
  const kids = [];
  if (udta.xyz) kids.push(textAtom('\u00a9xyz', udta.xyz));
  if (udta.mak) kids.push(textAtom('\u00a9mak', udta.mak));
  if (udta.mod) kids.push(textAtom('\u00a9mod', udta.mod));
  if (udta.swr) kids.push(textAtom('\u00a9swr', udta.swr));
  if (udta.day) kids.push(textAtom('\u00a9day', udta.day));
  if (udta.author) kids.push(textAtom('\u00a9ART', udta.author));
  if (udta.comment) kids.push(textAtom('\u00a9cmt', udta.comment));
  if (udta.metaKeys) kids.push(metaKeysBox(udta.metaKeys));
  return kids.length ? box('udta', ...kids) : null;
}

export function buildMp4(spec = {}) {
  const version = spec.version || 0;
  const creation = spec.creation ?? 3900000000;
  const modification = spec.modification ?? 3900000001;
  const mdhdCreation = spec.mdhdCreation ?? creation;
  const payload = spec.payload || bytesOf('HELLO-MEDIA-DATA-0123456789ABCDEF');
  const makeMoov = (chunkOffset) => {
    const stbl = box('stbl', spec.useCo64 ? co64Box(chunkOffset) : stcoBox(chunkOffset));
    const minf = box('minf', stbl);
    const mdia = box('mdia', mdhd(mdhdCreation, mdhdCreation + 1, version), minf);
    const trakUdta = spec.trakUdta ? buildUdta(spec.trakUdta) : null;
    const trak = box('trak', tkhd(creation, modification, version), mdia, ...(trakUdta ? [trakUdta] : []));
    const udta = spec.udta === null ? null : buildUdta(spec.udta === undefined ? { xyz: '+37.5665+126.9780/', mak: 'Apple', mod: 'iPhone 15 Pro', swr: '17.1', day: '2026-12-18T09:30:00+0900', author: 'Hong Gildong' } : spec.udta);
    const moovMeta = spec.moovMeta ? metaKeysBox(spec.moovMeta) : null;
    return box('moov', mvhd(creation, modification, version), trak, ...(udta ? [udta] : []), ...(moovMeta ? [moovMeta] : []));
  };
  const topMeta = spec.topMeta ? metaKeysBox(spec.topMeta) : null;
  const topUdta = spec.topUdta ? buildUdta(spec.topUdta) : null;
  const xmpUuid = spec.xmpUuid ? xmpUuidBox(typeof spec.xmpUuid === 'string' ? spec.xmpUuid : undefined) : null;
  const uuid = spec.c2pa === false ? null : c2paUuidBox();
  const ftyp = ftypBox(spec.major || 'isom', spec.compat || ['isom', 'mp42']);
  const pre = [ftyp, ...(topUdta ? [topUdta] : []), ...(topMeta ? [topMeta] : []), ...(xmpUuid ? [xmpUuid] : [])];
  const moovDraft = makeMoov(0);
  const mdats = spec.mdatPayloads || [payload];
  const preSize = concatBytes(pre).length + moovDraft.length + (uuid ? uuid.length : 0);
  let cursor = preSize;
  const moov = makeMoov(cursor + 8);
  cursor += moov.length;
  const parts = [...pre, moov];
  if (uuid) parts.push(uuid);
  for (const m of mdats) parts.push(box('mdat', m));
  return concatBytes(parts);
}

function i32b(v) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, v, false);
  return out;
}

function sidxBox(firstOffset, refSize) {
  return box('sidx', fullbox(0, 0, u32b(1), u32b(1000), u32b(0), u32b(firstOffset), u16b(0), u16b(1), u32b(refSize), u32b(500), u32b(0x90000000)));
}

function moofBox(dataOffset) {
  const tfhd = box('tfhd', fullbox(0, 0x020000, u32b(1)));
  const trun = box('trun', fullbox(0, 0x000201, u32b(1), i32b(dataOffset), u32b(4)));
  return box('moof', box('mfhd', fullbox(0, 0, u32b(1))), box('traf', tfhd, trun));
}

function tfraBox(moofOffset) {
  const entry = concatBytes([u32b(0), u32b(moofOffset), new Uint8Array([1, 1, 1])]);
  return box('tfra', fullbox(0, 0, u32b(1), u32b(0), u32b(1), entry));
}

// Fragmented MP4: ftyp, sidx, top-level udta, moov, moof, top-level meta, mdat, mfra.
// The removed udta sits between sidx and moof, and the removed meta sits between
// moof and mdat, so trun data_offset, sidx first_offset/reference_size and tfra
// moof_offset all change after cleaning.
export function buildFmp4(spec = {}) {
  const payload = spec.payload || bytesOf('FRAGMENTED-MEDIA-PAYLOAD-0123456789');
  const ftyp = ftypBox('isom', ['isom', 'iso6', 'mp42']);
  const topUdta = spec.topUdta === null ? null : buildUdta(spec.topUdta || { xyz: '+37.5665+126.9780/', mak: 'Apple', mod: 'iPhone 15 Pro' });
  const moov = box('moov', mvhd(3900000000, 3900000001, 0), box('trak', tkhd(3900000000, 3900000001, 0), box('mdia', mdhd(3900000000, 3900000001, 0), box('minf', box('stbl', box('stco', fullbox(0, 0, u32b(0))))))));
  const betweenMeta = spec.betweenMeta === null ? null : metaKeysBox(spec.betweenMeta || [
    { key: 'com.apple.quicktime.location.ISO6709', value: '+35.1796+129.0756+010.0/' },
    { key: 'com.apple.quicktime.make', value: 'Apple' },
  ]);
  const draftSidx = sidxBox(0, 0);
  const draftMoof = moofBox(0);
  const draftMfra = box('mfra', tfraBox(0), box('mfro', fullbox(0, 0, u32b(0))));
  const moofStart = ftyp.length + draftSidx.length + (topUdta ? topUdta.length : 0) + moov.length;
  const mdatStart = moofStart + draftMoof.length + (betweenMeta ? betweenMeta.length : 0);
  const mdat = box('mdat', payload);
  const sidxEnd = ftyp.length + draftSidx.length;
  const sidx = sidxBox(moofStart - sidxEnd, (mdatStart + mdat.length) - moofStart);
  const moof = moofBox((mdatStart + 8) - moofStart);
  const mfra = box('mfra', tfraBox(moofStart), box('mfro', fullbox(0, 0, u32b(draftMfra.length))));
  const parts = [ftyp, sidx];
  if (topUdta) parts.push(topUdta);
  parts.push(moov, moof);
  if (betweenMeta) parts.push(betweenMeta);
  parts.push(mdat, mfra);
  return concatBytes(parts);
}

// ---------- HEIC ----------

function infe(item) {
  const head = fullbox(2, 0, u16b(item.id), u16b(0), bytesOf(item.type));
  const name = concatBytes([bytesOf(item.name || ''), new Uint8Array([0])]);
  const mime = item.type === 'mime' ? concatBytes([bytesOf(item.contentType || 'application/rdf+xml'), new Uint8Array([0])]) : new Uint8Array(0);
  return box('infe', head, name, mime);
}

export function iinfBox(items) {
  return box('iinf', fullbox(0, 0, u16b(items.length), ...items.map(infe)));
}

export function ilocBox(entries) {
  const items = entries.map((e) => concatBytes([u16b(e.id), u16b(0), u16b(1), u32b(e.offset), u32b(e.length)]));
  return box('iloc', fullbox(0, 0, new Uint8Array([0x44, 0x00]), u16b(entries.length), ...items));
}

export function buildHeic(spec = {}) {
  const ftyp = ftypBox('heic', ['mif1', 'heic']);
  const exifTiff = buildTiff(spec.exif || { make: 'Apple', model: 'iPhone 15 Pro', datetimeOriginal: '2026:12:18 09:30:00', software: '17.1', gps: { lat: 37.5665, lon: 126.978, altitude: 38.5 } });
  const exifItemData = concatBytes([u32b(6), bytesOf('Exif\0\0'), exifTiff]);
  const items = [{ id: 1, type: 'Exif', name: 'Exif', data: exifItemData }];
  if (spec.xmp) items.push({ id: 2, type: 'mime', name: '', contentType: 'application/rdf+xml', data: bytesOf(spec.xmp) });
  if (spec.c2pa) items.push({ id: items.length + 1, type: 'c2pa', name: 'c2pa', data: spec.c2pa instanceof Uint8Array ? spec.c2pa : bytesOf(spec.c2pa) });
  if (spec.icc) items.push({ id: items.length + 1, type: 'ICC ', name: 'ICC', data: spec.icc instanceof Uint8Array ? spec.icc : bytesOf(spec.icc) });
  const hdlr = box('hdlr', fullbox(0, 0, u32b(0), bytesOf('pict'), zeros(12), new Uint8Array([0])));
  const makeMeta = (entries) => box('meta', fullbox(0, 0), hdlr, iinfBox(items), ilocBox(entries));
  const draft = makeMeta(items.map((it) => ({ id: it.id, offset: 0, length: it.data.length })));
  const mdatDataStart = ftyp.length + draft.length + 8;
  let cursor = mdatDataStart;
  const entries = items.map((it) => {
    const entry = { id: it.id, offset: cursor, length: it.data.length };
    cursor += it.data.length;
    return entry;
  });
  const meta = makeMeta(entries);
  const mdatPayload = concatBytes(items.map((it) => it.data));
  return concatBytes([ftyp, meta, box('mdat', mdatPayload)]);
}
