import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OPTIONS, detectFormat, isCleanable, analyzeBytes, processFile,
  makeCleanName, summarizeReports, formatBytes, sortByRisk, riskCounts,
} from './report-core.js';
import { buildJpeg, buildPng, buildWebp } from './fixtures-image.js';
import { buildMp4, buildHeic } from './fixtures-bmff.js';

const jpegSpec = {
  exif: { make: 'Apple', model: 'iPhone 15 Pro', software: '17.1', datetime: '2026:12:18 09:30:00', artist: 'Hong Gildong', gps: { lat: 37.5665, lon: 126.978 } },
  icc: 'FAKE-ICC-DATA', iptc: 'IPTC caption', comment: 'Taken at home', c2pa: 'manifest-bytes',
};

test('detectFormat and isCleanable cover every supported format', () => {
  assert.equal(detectFormat(buildJpeg()), 'jpeg');
  assert.equal(detectFormat(buildPng()), 'png');
  assert.equal(detectFormat(buildWebp()), 'webp');
  assert.equal(detectFormat(buildMp4()), 'mp4');
  assert.equal(detectFormat(buildMp4({ major: 'qt  ', compat: ['qt  '] })), 'mov');
  assert.equal(detectFormat(buildHeic()), 'heic');
  assert.equal(detectFormat(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0])), 'gif');
  assert.equal(detectFormat(new Uint8Array([1, 2, 3])), 'unknown');
  assert.equal(isCleanable('jpeg'), true);
  assert.equal(isCleanable('gif'), false);
  assert.equal(isCleanable('unknown'), false);
  assert.deepEqual({ ...DEFAULT_OPTIONS }, { removeICC: false, removeC2PA: true });
});

test('processFile JPEG: before/after report with removed and kept counts', () => {
  const jpg = buildJpeg(jpegSpec);
  const report = processFile('IMG_0001.JPG', jpg, {});
  assert.equal(report.format, 'jpeg');
  assert.equal(report.cleanable, true);
  assert.equal(report.mode, 'lossless');
  assert.equal(report.sizeBefore, jpg.length);
  assert.equal(report.sizeAfter, report.bytes.length);
  assert.ok(report.sizeAfter < report.sizeBefore);
  const removedKeys = report.removed.map((r) => r.key).sort();
  assert.deepEqual(removedKeys, ['author', 'c2pa', 'comment', 'datetime', 'device', 'gps', 'iptc', 'software']);
  assert.deepEqual(report.kept.map((r) => r.key), ['icc']);
  assert.equal(report.before.length, 9);
  assert.equal(report.after.length, 1);
  const after = analyzeBytes(report.bytes);
  assert.deepEqual(after.found.map((r) => r.key), ['icc']);
});

test('processFile reports kept Orientation and other removed EXIF items', () => {
  const jpg = buildJpeg({ exif: { orientation: 6, make: 'Apple', gps: { lat: 37.5, lon: 127.0 } } });
  const report = processFile('portrait.jpg', jpg, {});
  assert.ok(report.notes.includes('orientation-kept'));
  assert.equal(report.after.length, 0);
  assert.ok(report.removed.some((r) => r.key === 'gps'));
});

test('processFile honours removeICC and C2PA=keep options', () => {
  const jpg = buildJpeg(jpegSpec);
  const strict = processFile('a.jpg', jpg, { removeICC: true });
  assert.deepEqual(strict.kept, []);
  assert.ok(strict.removed.some((r) => r.key === 'icc'));

  const keepC2pa = processFile('a.jpg', jpg, { removeC2PA: false });
  assert.ok(keepC2pa.kept.some((r) => r.key === 'c2pa'));
  assert.ok(keepC2pa.removed.every((r) => r.key !== 'c2pa'));
  assert.ok(keepC2pa.notes.includes('c2pa-kept'));
});

test('processFile covers PNG, WebP, MP4, MOV and HEIC', () => {
  const png = processFile('shot.png', buildPng({ exif: { make: 'Canon', gps: { lat: 35.1, lon: 129.0 } }, text: { keyword: 'Author', value: 'Kim' } }));
  assert.equal(png.format, 'png');
  assert.ok(png.removed.some((r) => r.key === 'gps'));
  assert.ok(png.removed.some((r) => r.key === 'author'));
  assert.ok(png.bytes.length < png.sizeBefore);

  const webp = processFile('shot.webp', buildWebp({ exif: { make: 'Apple', gps: { lat: 35.1, lon: 129.0 } }, xmp: '<x:xmpmeta/>' }));
  assert.equal(webp.format, 'webp');
  assert.deepEqual(webp.after.map((r) => r.key), []);
  assert.ok(webp.bytes.length < webp.sizeBefore);

  const mp4 = processFile('clip.mp4', buildMp4());
  assert.equal(mp4.format, 'mp4');
  assert.ok(mp4.removed.some((r) => r.key === 'gps'));
  assert.equal(analyzeBytes(mp4.bytes).found.length, 0);
  assert.ok(mp4.bytes.length < mp4.sizeBefore);

  const mov = processFile('clip.mov', buildMp4({ major: 'qt  ', compat: ['qt  '] }));
  assert.equal(mov.format, 'mov');
  assert.deepEqual(mov.after.map((r) => r.key), []);

  const heic = processFile('IMG_0002.HEIC', buildHeic({}));
  assert.equal(heic.format, 'heic');
  assert.equal(heic.mode, 'zeroed');
  assert.equal(heic.sizeAfter, heic.sizeBefore);
  assert.ok(heic.notes.includes('heic-zeroed'));
  assert.ok(heic.removed.some((r) => r.key === 'gps'));
  assert.deepEqual(heic.after, []);
});

test('processFile reports GIF and unknown files as detect-only without changed bytes', () => {
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x3b]);
  const r = processFile('anim.gif', gif);
  assert.equal(r.cleanable, false);
  assert.equal(r.detectOnly, true);
  assert.equal(r.bytes, null);
  assert.deepEqual(r.notes, ['gif-detect-only']);
  const unknown = processFile('notes.txt', new TextEncoder().encode('hello'));
  assert.equal(unknown.format, 'unknown');
  assert.deepEqual(unknown.notes, ['unsupported']);
  assert.equal(unknown.bytes, null);
});

test('makeCleanName adds _clean and resolves collisions', () => {
  assert.equal(makeCleanName('IMG_0001.JPG'), 'IMG_0001_clean.JPG');
  assert.equal(makeCleanName('photo.jpeg'), 'photo_clean.jpeg');
  assert.equal(makeCleanName('noext'), 'noext_clean');
  assert.equal(makeCleanName('a.b.png'), 'a.b_clean.png');
  const taken = new Set();
  const first = makeCleanName('photo.jpg', taken);
  taken.add(first.toLowerCase());
  const second = makeCleanName('photo.jpg', taken);
  taken.add(second.toLowerCase());
  const third = makeCleanName('photo.jpg', taken);
  assert.deepEqual([first, second, third], ['photo_clean.jpg', 'photo_clean (2).jpg', 'photo_clean (3).jpg']);
  assert.equal(makeCleanName('folder/photo.jpg'), 'photo_clean.jpg');
});

test('summary, risk counts, sorting and byte formatting', () => {
  const reports = [
    processFile('a.jpg', buildJpeg(jpegSpec)),
    processFile('b.heic', buildHeic({})),
    processFile('c.gif', new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0x3b])),
  ];
  const s = summarizeReports(reports);
  assert.equal(s.files, 3);
  assert.equal(s.cleaned, 2);
  assert.equal(s.detectOnly, 1);
  assert.ok(s.removedItems >= 10);
  assert.equal(s.keptItems, 1);
  assert.equal(s.bytesBefore, reports[0].sizeBefore + reports[1].sizeBefore + reports[2].sizeBefore);
  assert.ok(s.bytesSaved > 0);
  assert.equal(s.bytesAfter, reports[0].sizeAfter + reports[1].sizeAfter);

  const found = [
    { key: 'software', risk: 'low' },
    { key: 'gps', risk: 'high' },
    { key: 'device', risk: 'medium' },
    { key: 'datetime', risk: 'medium' },
  ];
  assert.deepEqual(sortByRisk(found).map((f) => f.key), ['gps', 'device', 'datetime', 'software']);
  assert.deepEqual(riskCounts(found), { high: 1, medium: 2, low: 1 });

  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1.00 KB');
  assert.equal(formatBytes(15360), '15.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  assert.equal(summarizeReports([]).files, 0);
});
