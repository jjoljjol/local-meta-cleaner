import test from 'node:test';
import assert from 'node:assert/strict';
import { sniffBmff, analyzeBmff, cleanBmff, analyzeHeic, cleanHeic, readBox, childBoxes } from './bmff-core.js';
import { buildMp4, buildHeic, box, fullbox, iinfBox, ilocBox, ftypBox, bytesOf } from './fixtures-bmff.js';
import { concatBytes } from './zip-core.js';

const keys = (found) => found.map((f) => f.key).sort();

function top(bytes) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= bytes.length) {
    const b = readBox(bytes, pos, bytes.length);
    if (!b) break;
    out.push(b);
    pos = b.end;
  }
  return out;
}

function findBox(bytes, container, path) {
  let list = top(bytes);
  let found = null;
  for (const type of path) {
    found = list.find((b) => b.type === type) || null;
    if (!found) return null;
    list = childBoxes(bytes, found);
  }
  return found;
}

function stcoOffsets(bytes, type = 'stco') {
  const trak = findBox(bytes, null, ['moov', 'trak']);
  const stbl = findBox(bytes, null, ['moov', 'trak', 'mdia', 'minf', 'stbl']);
  assert.ok(trak && stbl);
  const boxFound = childBoxes(bytes, stbl).find((b) => b.type === type);
  assert.ok(boxFound, `${type} missing`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(boxFound.dataStart + 4, false);
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(type === 'stco' ? dv.getUint32(boxFound.dataStart + 8 + i * 4, false) : Number(dv.getBigUint64(boxFound.dataStart + 8 + i * 8, false)));
  }
  return out;
}

const PAYLOAD = bytesOf('HELLO-MEDIA-DATA-0123456789ABCDEF-PAYLOAD');

test('sniffBmff classifies MP4, MOV and HEIC brands', () => {
  assert.equal(sniffBmff(buildMp4()), 'mp4');
  assert.equal(sniffBmff(buildMp4({ major: 'qt  ', compat: ['qt  '] })), 'mov');
  assert.equal(sniffBmff(buildHeic()), 'heic');
  assert.equal(sniffBmff(bytesOf('not a video')), '');
});

test('MP4: analyze finds GPS (©xyz), device, time, software, author and C2PA', () => {
  const mp4 = buildMp4({ payload: PAYLOAD });
  const { found } = analyzeBmff(mp4);
  assert.deepEqual(keys(found), ['author', 'c2pa', 'datetime', 'device', 'gps', 'software']);
  const byKey = Object.fromEntries(found.map((f) => [f.key, f]));
  assert.equal(byKey.gps.risk, 'high');
  assert.match(byKey.gps.detail, /37\.566500°N, 126\.978000°E/);
  assert.match(byKey.device.detail, /Apple · iPhone 15 Pro/);
  assert.equal(byKey.device.risk, 'medium');
  assert.match(byKey.datetime.detail, /2026-12-18T09:30:00\+0900/);
});

test('MP4: clean removes udta/C2PA, zeros times, keeps mdat payload reachable via rewritten stco', () => {
  const mp4 = buildMp4({ payload: PAYLOAD });
  const { bytes: clean, mode } = cleanBmff(mp4, {});
  assert.equal(mode, 'lossless');
  assert.ok(clean.length < mp4.length);
  assert.deepEqual(keys(analyzeBmff(clean).found), []);

  const moov = top(clean).find((b) => b.type === 'moov');
  assert.ok(moov);
  assert.equal(childBoxes(clean, moov).some((b) => b.type === 'udta' || b.type === 'meta'), false);
  assert.equal(top(clean).some((b) => b.type === 'uuid' || b.type === 'meta'), false);

  for (const path of [['moov', 'mvhd'], ['moov', 'trak', 'tkhd'], ['moov', 'trak', 'mdia', 'mdhd']]) {
    const b = findBox(clean, null, path);
    assert.ok(b, path.join('/'));
    const dv = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
    assert.equal(dv.getUint32(b.dataStart + 4, false), 0, `${path.join('/')} creation`);
    assert.equal(dv.getUint32(b.dataStart + 8, false), 0, `${path.join('/')} modification`);
  }

  const mdat = top(clean).find((b) => b.type === 'mdat');
  const offsets = stcoOffsets(clean);
  assert.deepEqual([...clean.subarray(offsets[0], offsets[0] + PAYLOAD.length)], [...PAYLOAD]);
  assert.equal(offsets[0], mdat.dataStart);
  const mvhd = findBox(clean, null, ['moov', 'mvhd']);
  const dv = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  assert.equal(dv.getUint32(mvhd.dataStart + 12, false), 1000, 'timescale');
  assert.equal(dv.getUint32(mvhd.dataStart + 16, false), 1000, 'duration');
});

test('MP4: co64 offsets and time-version-1 boxes are rewritten correctly', () => {
  const mp4 = buildMp4({ payload: PAYLOAD, useCo64: true, version: 1, creation: 3900000100, modification: 3900000200 });
  const { bytes: clean } = cleanBmff(mp4, {});
  assert.deepEqual(keys(analyzeBmff(clean).found), []);
  const mdat = top(clean).find((b) => b.type === 'mdat');
  const [offset] = stcoOffsets(clean, 'co64');
  assert.equal(offset, mdat.dataStart);
  assert.deepEqual([...clean.subarray(offset, offset + PAYLOAD.length)], [...PAYLOAD]);
  const mvhd = findBox(clean, null, ['moov', 'mvhd']);
  const dv = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  assert.equal(dv.getBigUint64(mvhd.dataStart + 4, false), 0n);
  assert.equal(dv.getBigUint64(mvhd.dataStart + 12, false), 0n);
  assert.equal(dv.getUint32(mvhd.dataStart + 20, false), 1000);
});

test('MP4: keeping C2PA keeps only the origin signature', () => {
  const mp4 = buildMp4({ payload: PAYLOAD });
  const { bytes: clean } = cleanBmff(mp4, { removeC2PA: false });
  assert.deepEqual(keys(analyzeBmff(clean).found), ['c2pa']);
  assert.ok(top(clean).some((b) => b.type === 'uuid'));
});

test('MP4: top-level meta and QuickTime keys/ilst metadata are detected and removed', () => {
  const metaKeys = [
    { key: 'com.apple.quicktime.location.ISO6709', value: '+35.1796+129.0756+010.0/' },
    { key: 'com.apple.quicktime.make', value: 'Samsung' },
    { key: 'com.apple.quicktime.model', value: 'Galaxy S25' },
  ];
  const mp4 = buildMp4({ payload: PAYLOAD, udta: null, topMeta: metaKeys, trakUdta: { day: '2026-01-01T00:00:00+0900' } });
  const { found } = analyzeBmff(mp4);
  const gps = found.find((f) => f.key === 'gps');
  assert.match(gps.detail, /35\.179600°N, 129\.075600°E/);
  const { bytes: clean } = cleanBmff(mp4, {});
  assert.deepEqual(keys(analyzeBmff(clean).found), []);
  assert.equal(top(clean).some((b) => b.type === 'meta'), false);
  const offsets = stcoOffsets(clean);
  assert.deepEqual([...clean.subarray(offsets[0], offsets[0] + PAYLOAD.length)], [...PAYLOAD]);
});

test('MP4: malformed bytes do not throw', () => {
  for (const bad of [new Uint8Array(0), bytesOf('ftypisom'), new Uint8Array([0, 0, 0, 1, 0x66, 0x74, 0x79, 0x70])]) {
    const { found } = analyzeBmff(bad);
    assert.ok(Array.isArray(found));
  }
});

test('HEIC: analyzes EXIF item and erases it in place (same size, structure kept)', () => {
  const heic = buildHeic({ xmp: '<x:xmpmeta><rdf:Description xmp:CreatorTool="Photos App"/></x:xmpmeta>' });
  const { found } = analyzeHeic(heic);
  assert.deepEqual(keys(found), ['datetime', 'device', 'gps', 'software', 'xmp']);
  const gps = found.find((f) => f.key === 'gps');
  assert.match(gps.detail, /37\.566500°N/);
  const { bytes: clean, mode, notes } = cleanHeic(heic, {});
  assert.equal(mode, 'zeroed');
  assert.deepEqual(notes, ['heic-zeroed']);
  assert.equal(clean.length, heic.length, 'file size unchanged');
  assert.deepEqual(analyzeHeic(clean).found, []);
  assert.equal(top(clean).map((b) => b.type).join(','), 'ftyp,meta,mdat');
  assert.deepEqual(analyzeHeic(heic).found.length, 5);
  assert.equal(clean.some((v) => v !== 0), true);
});

test('HEIC: falls back to report-only when the Exif extent cannot be erased safely', () => {
  const ftyp = ftypBox('heic', ['mif1']);
  const meta = box('meta', fullbox(0, 0), iinfBox([{ id: 1, type: 'Exif', name: 'Exif' }]), ilocBox([]));
  const heic = concatBytes([ftyp, meta, box('mdat', bytesOf('dummy'))]);
  const { bytes: clean, mode, notes } = cleanHeic(heic, {});
  assert.equal(mode, 'detect-only');
  assert.deepEqual(notes, ['heic-detect-only']);
  assert.deepEqual([...clean], [...heic]);
});
