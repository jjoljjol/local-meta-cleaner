// Test fixtures: build small but structurally valid JPEG / PNG / WebP / TIFF bytes.
// No Node imports, so the same file can be imported in the browser for E2E checks.

import { crc32, concatBytes } from './zip-core.js';

const enc = new TextEncoder();

export function bytesOf(text) {
  return enc.encode(String(text));
}

function u16beBytes(v) {
  return new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
}
function u32beBytes(v) {
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}
function u32Bytes(v, le) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, le);
  return b;
}
function u16Bytes(v, le) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, le);
  return b;
}

// ---------- TIFF / EXIF ----------

function dmsRationals(value, le) {
  const d = Math.floor(value);
  const mFloat = (value - d) * 60;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60 * 10000) / 10000;
  const parts = [[d, 1], [m, 1], [Math.round(s * 10000), 10000]];
  return parts.map(([num, den]) => concatBytes([u32Bytes(num, le), u32Bytes(den, le)]));
}

export function buildTiff(spec = {}) {
  const le = spec.le !== false;
  const ascii = (tag, value) => ({ tag, type: 2, count: value.length + 1, data: concatBytes([bytesOf(value), new Uint8Array([0])]) });
  const ifd0 = [];
  if (spec.orientation !== undefined) ifd0.push({ tag: 0x0112, type: 3, count: 1, data: u16Bytes(spec.orientation, le) });
  if (spec.make) ifd0.push(ascii(0x010f, spec.make));
  if (spec.model) ifd0.push(ascii(0x0110, spec.model));
  if (spec.software) ifd0.push(ascii(0x0131, spec.software));
  if (spec.datetime) ifd0.push(ascii(0x0132, spec.datetime));
  if (spec.artist) ifd0.push(ascii(0x013b, spec.artist));
  if (spec.copyright) ifd0.push(ascii(0x8298, spec.copyright));
  const exif = [];
  if (spec.datetimeOriginal) exif.push(ascii(0x9003, spec.datetimeOriginal));
  if (spec.serial) exif.push(ascii(0xa431, spec.serial));
  if (spec.ownerName) exif.push(ascii(0xa430, spec.ownerName));
  const gps = [];
  if (spec.gps) {
    const { lat, lon, altitude } = spec.gps;
    gps.push(ascii(1, lat < 0 ? 'S' : 'N'));
    gps.push({ tag: 2, type: 5, count: 3, data: concatBytes(dmsRationals(Math.abs(lat), le)) });
    gps.push(ascii(3, lon < 0 ? 'W' : 'E'));
    gps.push({ tag: 4, type: 5, count: 3, data: concatBytes(dmsRationals(Math.abs(lon), le)) });
    if (typeof altitude === 'number') {
      gps.push({ tag: 5, type: 1, count: 1, data: new Uint8Array([altitude < 0 ? 1 : 0]) });
      const alt = [u32Bytes(Math.round(Math.abs(altitude) * 100), le), u32Bytes(100, le)];
      gps.push({ tag: 6, type: 5, count: 1, data: concatBytes(alt) });
    }
  }
  const hasExif = exif.length > 0;
  const hasGps = gps.length > 0;
  const n0 = ifd0.length + (hasExif ? 1 : 0) + (hasGps ? 1 : 0);
  const ifd0Off = 8;
  const exifOff = ifd0Off + 2 + n0 * 12 + 4;
  const gpsOff = hasExif ? exifOff + 2 + exif.length * 12 + 4 : exifOff;
  const dataOff = hasGps ? gpsOff + 2 + gps.length * 12 + 4 : exifOff + (hasExif ? 2 + exif.length * 12 + 4 : 0);
  const all0 = [...ifd0];
  if (hasExif) all0.push({ tag: 0x8769, type: 4, count: 1, data: u32Bytes(exifOff, le) });
  if (hasGps) all0.push({ tag: 0x8825, type: 4, count: 1, data: u32Bytes(gpsOff, le) });

  let cursor = dataOff;
  const dataChunks = [];
  const place = (entry) => {
    if (entry.data.length <= 4) {
      const v = new Uint8Array(4);
      v.set(entry.data);
      return v;
    }
    const offset = cursor;
    cursor += entry.data.length;
    dataChunks.push(entry.data);
    if (cursor & 1) {
      dataChunks.push(new Uint8Array(1));
      cursor += 1;
    }
    return u32Bytes(offset, le);
  };
  const writeEntry = (e) => {
    const value = place(e);
    return concatBytes([exportU16(e.tag, le), exportU16(e.type, le), u32Bytes(e.count, le), value]);
  };
  const sections = [];
  sections.push(concatBytes([exportU16(all0.length, le), ...all0.map(writeEntry), u32Bytes(0, le)]));
  if (hasExif) sections.push(concatBytes([exportU16(exif.length, le), ...exif.map(writeEntry), u32Bytes(0, le)]));
  if (hasGps) sections.push(concatBytes([exportU16(gps.length, le), ...gps.map(writeEntry), u32Bytes(0, le)]));

  const header = concatBytes([le ? bytesOf('II') : bytesOf('MM'), exportU16(42, le), u32Bytes(8, le)]);
  const out = concatBytes([header, ...sections, ...dataChunks]);
  return out.subarray(0, cursor);
}

function exportU16(v, le) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, le);
  return b;
}

// ---------- JPEG ----------

function jpegSegment(marker, payload) {
  const len = payload.length + 2;
  return concatBytes([new Uint8Array([0xff, marker, (len >> 8) & 0xff, len & 0xff]), payload]);
}

export function buildJpeg(spec = {}) {
  const parts = [new Uint8Array([0xff, 0xd8])];
  parts.push(jpegSegment(0xe0, concatBytes([bytesOf('JFIF\0'), new Uint8Array([1, 1, 0, 0, 1, 0, 1, 0, 0])])));
  if (spec.exif) parts.push(jpegSegment(0xe1, concatBytes([bytesOf('Exif\0\0'), buildTiff(spec.exif)])));
  if (spec.xmp) parts.push(jpegSegment(0xe1, concatBytes([bytesOf('http://ns.adobe.com/xap/1.0/\0'), bytesOf(spec.xmp)])));
  if (spec.icc) {
    const icc = spec.icc instanceof Uint8Array ? spec.icc : bytesOf(spec.icc);
    parts.push(jpegSegment(0xe2, concatBytes([bytesOf('ICC_PROFILE\0'), new Uint8Array([1, 1]), icc])));
  }
  if (spec.c2pa) {
    const c2pa = spec.c2pa instanceof Uint8Array ? spec.c2pa : bytesOf(String(spec.c2pa));
    parts.push(jpegSegment(0xeb, concatBytes([bytesOf('JP'), new Uint8Array([0, 1, 0, 0, 0, 1]), bytesOf('c2pa'), c2pa])));
  }
  if (spec.iptc) parts.push(jpegSegment(0xed, concatBytes([bytesOf('Photoshop 3.0\0'), new Uint8Array([0x38, 0x42, 0x49, 0x4d, 4, 4, 0, 0, 0, 0, 0, 0]), bytesOf(spec.iptc)])));
  if (spec.comment) parts.push(jpegSegment(0xfe, bytesOf(spec.comment)));
  parts.push(jpegSegment(0xdb, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])));
  parts.push(jpegSegment(0xc0, new Uint8Array([8, 0, 1, 0, 1, 1, 1, 0x11, 0])));
  parts.push(jpegSegment(0xc4, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])));
  const scan = spec.scan || new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x11, 0x22, 0x33, 0x44]);
  parts.push(concatBytes([new Uint8Array([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]), scan, new Uint8Array([0xff, 0xd9])]));
  return concatBytes(parts);
}

// ---------- PNG ----------

export function pngChunk(type, data, fixCrc = true) {
  const typeBytes = bytesOf(type);
  const body = concatBytes([typeBytes, data]);
  const crc = crc32(body);
  return concatBytes([u32beBytes(data.length), body, u32beBytes(fixCrc ? crc : 0)]);
}

export function buildPng(spec = {}) {
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  parts.push(pngChunk('IHDR', concatBytes([u32beBytes(spec.width || 2), u32beBytes(spec.height || 2), new Uint8Array([8, 6, 0, 0, 0])])));
  if (spec.icc) parts.push(pngChunk('iCCP', concatBytes([bytesOf('sRGB\0'), new Uint8Array([0]), spec.icc])));
  if (spec.text) parts.push(pngChunk('tEXt', concatBytes([bytesOf(spec.text.keyword), new Uint8Array([0]), bytesOf(spec.text.value)])));
  if (spec.ztxt) parts.push(pngChunk('zTXt', concatBytes([bytesOf(spec.ztxt.keyword), new Uint8Array([0, 0]), spec.ztxt.data || new Uint8Array([1, 2, 3])])));
  if (spec.itxt) parts.push(pngChunk('iTXt', concatBytes([bytesOf(spec.itxt.keyword), new Uint8Array([0, 0, 0, 0, 0]), bytesOf(spec.itxt.value)])));
  if (spec.exif) parts.push(pngChunk('eXIf', buildTiff(spec.exif)));
  if (spec.time) {
    const d = spec.time;
    parts.push(pngChunk('tIME', concatBytes([u16beBytes(d.year), new Uint8Array([d.month, d.day, d.hour, d.minute, d.second])])));
  }
  if (spec.cabx) parts.push(pngChunk('caBX', spec.cabx instanceof Uint8Array ? spec.cabx : bytesOf(String(spec.cabx))));
  parts.push(pngChunk('IDAT', spec.idat || new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])));
  parts.push(pngChunk('IEND', new Uint8Array(0)));
  return concatBytes(parts);
}

// ---------- WebP ----------

export function webpChunk(fourcc, data) {
  const pad = data.length & 1 ? new Uint8Array(1) : new Uint8Array(0);
  return concatBytes([bytesOf(fourcc), new Uint8Array([data.length & 0xff, (data.length >> 8) & 0xff, (data.length >> 16) & 0xff, (data.length >>> 24) & 0xff]), data, pad]);
}

export function buildWebp(spec = {}) {
  const parts = [];
  if (spec.vp8xFlags !== undefined) {
    const canvas = new Uint8Array([0, 0, 0, 0, 0, 0]);
    canvas[0] = ((spec.width || 2) - 1) & 0xff;
    canvas[3] = ((spec.height || 2) - 1) & 0xff;
    parts.push(webpChunk('VP8X', concatBytes([new Uint8Array([spec.vp8xFlags]), new Uint8Array([0, 0, 0]), canvas])));
  }
  if (spec.icc) parts.push(webpChunk('ICCP', spec.icc instanceof Uint8Array ? spec.icc : bytesOf(spec.icc)));
  if (spec.exif) parts.push(webpChunk('EXIF', buildTiff(spec.exif)));
  if (spec.xmp) parts.push(webpChunk('XMP ', bytesOf(spec.xmp)));
  if (spec.c2pa) parts.push(webpChunk('C2PA', spec.c2pa instanceof Uint8Array ? spec.c2pa : bytesOf(spec.c2pa)));
  parts.push(webpChunk('VP8L', spec.vp8l || new Uint8Array([0x2f, 0, 0, 0, 0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0])));
  const body = concatBytes(parts);
  const header = new Uint8Array(12);
  header.set(bytesOf('RIFF'), 0);
  header.set(bytesOf('WEBP'), 8);
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  return concatBytes([header, body]);
}
