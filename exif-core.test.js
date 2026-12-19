import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync, deflateSync } from 'node:zlib';
import {
  sniffJpeg, sniffPng, sniffWebp, sniffGif,
  readJpegSegments, analyzeJpeg, cleanJpeg,
  readPngChunks, analyzePng, cleanPng,
  readWebpChunks, analyzeWebp, cleanWebp,
  analyzeGif,
} from './exif-core.js';
import { crc32 } from './zip-core.js';
import { parseExifPayload } from './tiff-core.js';
import { buildJpeg, buildPng, buildWebp } from './fixtures-image.js';

const keys = (found) => found.map((f) => f.key).sort();
const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description xmp:CreatorTool="Lightroom 13" dc:creator="Jane Doe" exif:GPSLatitude="37,34.0N" exif:GPSLongitude="126,58.7E"/></x:xmpmeta>';

test('sniffers detect image signatures', () => {
  assert.equal(sniffJpeg(buildJpeg()), true);
  assert.equal(sniffPng(buildPng()), true);
  assert.equal(sniffWebp(buildWebp()), true);
  assert.equal(sniffGif(new Uint8Array([...Buffer.from('GIF89a'), 0, 0, 0])), true);
  assert.equal(sniffJpeg(buildPng()), false);
});

test('JPEG: analyze finds every metadata kind with risk badges', () => {
  const jpg = buildJpeg({
    exif: { make: 'Apple', model: 'iPhone 15 Pro', software: '17.1', datetime: '2026:12:18 09:30:00', artist: 'Hong Gildong', gps: { lat: 37.5665, lon: 126.978 } },
    xmp,
    icc: 'FAKE-ICC-DATA',
    iptc: 'IPTC caption',
    comment: 'Taken at home',
    c2pa: 'manifest-bytes',
  });
  const { found } = analyzeJpeg(jpg);
  assert.deepEqual(keys(found), ['author', 'c2pa', 'comment', 'datetime', 'device', 'gps', 'icc', 'iptc', 'software', 'xmp']);
  const byKey = Object.fromEntries(found.map((f) => [f.key, f]));
  assert.equal(byKey.gps.risk, 'high');
  assert.equal(byKey.device.risk, 'medium');
  assert.match(byKey.device.detail, /Apple · iPhone 15 Pro/);
  assert.equal(byKey.datetime.risk, 'medium');
  assert.equal(byKey.icc.risk, 'low');
  assert.match(byKey.software.detail, /17\.1|Lightroom 13/);
});

test('JPEG: default clean removes APP1/APP11/APP13/COM, keeps ICC and scan bytes (lossless)', () => {
  const scan = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc]);
  const jpg = buildJpeg({
    exif: { make: 'Apple', model: 'iPhone 15 Pro', software: '17.1', datetime: '2026:12:18 09:30:00', artist: 'Hong Gildong', gps: { lat: 37.5665, lon: 126.978 } },
    xmp, icc: 'FAKE-ICC-DATA', iptc: 'IPTC caption', comment: 'Taken at home', c2pa: 'manifest-bytes', scan,
  });
  const { bytes: clean } = cleanJpeg(jpg, {});
  assert.ok(clean.length < jpg.length);
  assert.deepEqual(keys(analyzeJpeg(clean).found), ['icc']);
  const segs = readJpegSegments(clean);
  assert.deepEqual(segs.map((s) => s.name), ['APP0', 'APP2', 'DQT', 'SOF0', 'DHT', 'SOS']);
  const scanAt = (buf) => buf.subarray(buf.length - scan.length - 2);
  assert.deepEqual([...scanAt(jpg)], [...scanAt(clean)]);
  assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
});

test('JPEG: removeICC and keep-C2PA options', () => {
  const jpg = buildJpeg({ exif: { make: 'Sony', gps: { lat: 1.5, lon: 2.5 } }, icc: 'ICC-BYTES', c2pa: 'manifest' });
  const noIcc = cleanJpeg(jpg, { removeICC: true }).bytes;
  assert.deepEqual(keys(analyzeJpeg(noIcc).found), []);
  assert.deepEqual(readJpegSegments(noIcc).map((s) => s.name), ['APP0', 'DQT', 'SOF0', 'DHT', 'SOS']);
  const keepC2pa = cleanJpeg(jpg, { removeICC: false, removeC2PA: false }).bytes;
  assert.deepEqual(keys(analyzeJpeg(keepC2pa).found), ['c2pa', 'icc']);
});

test('PNG: clean removes tEXt/iTXt/zTXt/eXIf/tIME, recomputes CRC, keeps pixels identical', () => {
  const rawPixels = new Uint8Array([
    0, 255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 0, 255, 255, 255, 255,
    0, 10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255,
  ]);
  const idat = deflateSync(rawPixels);
  const png = buildPng({
    idat,
    text: { keyword: 'Author', value: 'Jane Doe' },
    ztxt: { keyword: 'Comment' },
    itxt: { keyword: 'XML:com.adobe.xmp', value: xmp },
    exif: { make: 'Canon', model: 'EOS R6', gps: { lat: 35.1796, lon: 129.0756 }, datetimeOriginal: '2026:01:02 03:04:05' },
    time: { year: 2026, month: 12, day: 18, hour: 9, minute: 30, second: 0 },
    icc: new Uint8Array([1, 2, 3, 4]),
    cabx: 'jumb-c2pa-data',
  });
  const before = analyzePng(png).found;
  assert.ok(keys(before).includes('gps'));
  assert.ok(keys(before).includes('device'));
  assert.ok(keys(before).includes('datetime'));
  assert.ok(keys(before).includes('author'));
  assert.ok(keys(before).includes('xmp'));
  assert.ok(keys(before).includes('c2pa'));
  assert.ok(keys(before).includes('icc'));

  const { bytes: clean } = cleanPng(png, {});
  const chunks = readPngChunks(clean);
  assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'iCCP', 'IDAT', 'IEND']);
  assert.deepEqual(keys(analyzePng(clean).found), ['icc']);

  for (const c of chunks) {
    const expected = crc32(clean.subarray(c.start + 4, c.dataEnd));
    const stored = ((clean[c.dataEnd] << 24) | (clean[c.dataEnd + 1] << 16) | (clean[c.dataEnd + 2] << 8) | clean[c.dataEnd + 3]) >>> 0;
    assert.equal(stored, expected, `CRC mismatch for ${c.type}`);
  }
  const idatChunk = (buf) => {
    const c = readPngChunks(buf).find((x) => x.type === 'IDAT');
    return buf.subarray(c.dataStart, c.dataEnd);
  };
  assert.deepEqual([...idatChunk(clean)], [...idat]);
  assert.deepEqual([...inflateSync(idatChunk(clean))], [...rawPixels]);

  const noIcc = cleanPng(png, { removeICC: true }).bytes;
  assert.deepEqual(readPngChunks(noIcc).map((c) => c.type), ['IHDR', 'IDAT', 'IEND']);
  const keepC2pa = cleanPng(png, { removeC2PA: false }).bytes;
  assert.deepEqual(keys(analyzePng(keepC2pa).found), ['c2pa', 'icc']);
});

test('WebP: clean removes EXIF/XMP chunks, fixes RIFF size and VP8X flags, keeps VP8L bytes', () => {
  const vp8l = new Uint8Array([0x2f, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const webp = buildWebp({
    vp8xFlags: 0x08 | 0x04 | 0x20 | 0x10,
    icc: new Uint8Array([9, 9, 9]),
    exif: { make: 'Apple', model: 'iPhone 15 Pro', gps: { lat: 37.5665, lon: 126.978 }, datetimeOriginal: '2026:12:18 09:30:00' },
    xmp,
    c2pa: 'c2pa-chunk',
    vp8l,
  });
  assert.ok(keys(analyzeWebp(webp).found).includes('gps'));
  const { bytes: clean } = cleanWebp(webp, {});
  assert.deepEqual(readWebpChunks(clean).map((c) => c.fourcc), ['VP8X', 'ICCP', 'VP8L']);
  assert.deepEqual(keys(analyzeWebp(clean).found), ['icc']);
  const riffSize = clean[4] | (clean[5] << 8) | (clean[6] << 16) | (clean[7] << 24);
  assert.equal(riffSize + 8, clean.length);
  const vp8x = readWebpChunks(clean).find((c) => c.fourcc === 'VP8X');
  assert.equal(clean[vp8x.dataStart] & 0x08, 0, 'EXIF flag cleared');
  assert.equal(clean[vp8x.dataStart] & 0x04, 0, 'XMP flag cleared');
  assert.equal(clean[vp8x.dataStart] & 0x20, 0x20, 'ICC flag kept');
  const vp8lOut = readWebpChunks(clean).find((c) => c.fourcc === 'VP8L');
  assert.deepEqual([...clean.subarray(vp8lOut.dataStart, vp8lOut.dataEnd)], [...vp8l]);

  const noIcc = cleanWebp(webp, { removeICC: true }).bytes;
  assert.deepEqual(readWebpChunks(noIcc).map((c) => c.fourcc), ['VP8X', 'VP8L']);
  const vp8xNoIcc = readWebpChunks(noIcc).find((c) => c.fourcc === 'VP8X');
  assert.equal(noIcc[vp8xNoIcc.dataStart] & 0x20, 0, 'ICC flag cleared');
});

test('GIF is detect-only (XMP comment is reported, bytes untouched)', () => {
  const gif = new Uint8Array([...Buffer.from('GIF89a'), 1, 0, 1, 0, 0, 0, 0, ...Buffer.from('XMP DataXMP'), 0x3b]);
  const { found } = analyzeGif(gif);
  assert.deepEqual(keys(found), ['xmp']);
});

test('JPEG: Orientation 6 is kept in a minimal APP1 and all other EXIF is removed', () => {
  const jpg = buildJpeg({
    exif: {
      orientation: 6, make: 'Apple', model: 'iPhone 15 Pro', software: '17.1',
      datetime: '2026:12:18 09:30:00', artist: 'Hong Gildong', gps: { lat: 37.5665, lon: 126.978 },
    },
    xmp,
    comment: 'Taken at home',
    c2pa: 'manifest-bytes',
  });
  const { bytes: clean, notes } = cleanJpeg(jpg, {});
  assert.deepEqual(notes, ['orientation-kept']);
  assert.deepEqual(keys(analyzeJpeg(clean).found), []);

  const exifSegs = readJpegSegments(clean).filter((s) => s.marker === 0xe1 && s.payloadEnd - s.payloadStart >= 6);
  assert.equal(exifSegs.length, 1, 'exactly one minimal EXIF APP1');
  assert.equal(exifSegs[0].payloadEnd - exifSegs[0].payloadStart, 32, 'minimal Exif\0\0 + 26-byte TIFF');
  const parsed = parseExifPayload(clean, exifSegs[0].payloadStart, exifSegs[0].payloadEnd);
  assert.equal(parsed.orientation, 6);
  assert.equal(parsed.gps, null);
  assert.equal(parsed.make, '');
  assert.equal(parsed.model, '');
  assert.equal(parsed.software, '');
  assert.equal(parsed.datetime, '');
  assert.equal(parsed.artist, '');
});

test('JPEG: big-endian Orientation 8 is also kept in a minimal APP1', () => {
  const jpg = buildJpeg({ exif: { le: false, orientation: 8, make: 'Canon', gps: { lat: 35.1, lon: 129.0 } } });
  const { bytes: clean, notes } = cleanJpeg(jpg, {});
  assert.deepEqual(notes, ['orientation-kept']);
  assert.deepEqual(keys(analyzeJpeg(clean).found), []);
  const seg = readJpegSegments(clean).find((s) => s.marker === 0xe1);
  assert.ok(seg);
  const parsed = parseExifPayload(clean, seg.payloadStart, seg.payloadEnd);
  assert.equal(parsed.orientation, 8);
  assert.equal(parsed.make, '');
  assert.equal(parsed.gps, null);
});

test('JPEG: Orientation 1 or missing Orientation leaves no APP1 behind', () => {
  for (const exif of [{ make: 'Apple', gps: { lat: 1, lon: 2 } }, { make: 'Apple', orientation: 1 }]) {
    const jpg = buildJpeg({ exif, xmp, comment: 'note' });
    const { bytes: clean, notes } = cleanJpeg(jpg, {});
    assert.deepEqual(notes, []);
    assert.deepEqual(keys(analyzeJpeg(clean).found), []);
    assert.deepEqual(readJpegSegments(clean).map((s) => s.name), ['APP0', 'DQT', 'SOF0', 'DHT', 'SOS']);
  }
});
