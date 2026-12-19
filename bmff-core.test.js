import test from 'node:test';
import assert from 'node:assert/strict';
import { sniffBmff, analyzeBmff, cleanBmff, analyzeHeic, cleanHeic, readBox, childBoxes } from './bmff-core.js';
import { buildMp4, buildFmp4, buildHeic, box, fullbox, iinfBox, ilocBox, ftypBox, bytesOf } from './fixtures-bmff.js';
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

test('MP4: top-level udta metadata is detected and removed', () => {
  const mp4 = buildMp4({
    payload: PAYLOAD, udta: null,
    topUdta: { xyz: '+37.5665+126.9780/', mak: 'Apple', mod: 'iPhone 15 Pro', author: 'Hong Gildong' },
  });
  const before = analyzeBmff(mp4).found;
  assert.ok(keys(before).includes('gps'));
  assert.ok(keys(before).includes('device'));
  assert.ok(keys(before).includes('author'));
  const { bytes: clean, mode, notes } = cleanBmff(mp4, {});
  assert.equal(mode, 'lossless');
  assert.deepEqual(notes, []);
  assert.deepEqual(keys(analyzeBmff(clean).found), []);
  assert.equal(top(clean).some((b) => b.type === 'udta'), false);
  const offsets = stcoOffsets(clean);
  assert.deepEqual([...clean.subarray(offsets[0], offsets[0] + PAYLOAD.length)], [...PAYLOAD]);
});

test('MP4: XMP uuid is reported separately from C2PA and removed; C2PA option still decides C2PA', () => {
  const xml = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description xmp:CreatorTool="Camera App" dc:creator="Jane Doe" exif:GPSLatitude="35,34.0N" exif:GPSLongitude="129,4.5E"/></x:xmpmeta>';
  const mp4 = buildMp4({ payload: PAYLOAD, udta: null, xmpUuid: xml });
  const before = analyzeBmff(mp4).found;
  assert.ok(keys(before).includes('xmp'));
  assert.ok(keys(before).includes('c2pa'));
  assert.match(before.find((f) => f.key === 'xmp').detail, /uuid/i);
  assert.match(before.find((f) => f.key === 'c2pa').detail, /C2PA/);

  const cleaned = cleanBmff(mp4, {}).bytes;
  assert.deepEqual(keys(analyzeBmff(cleaned).found), []);
  assert.equal(top(cleaned).some((b) => b.type === 'uuid'), false);

  const keptC2pa = cleanBmff(mp4, { removeC2PA: false }).bytes;
  assert.deepEqual(keys(analyzeBmff(keptC2pa).found), ['c2pa']);
  assert.equal(top(keptC2pa).filter((b) => b.type === 'uuid').length, 1);
});

function readFmp4Offsets(bytes) {
  const boxes = top(bytes);
  const sidx = boxes.find((b) => b.type === 'sidx');
  const moof = boxes.find((b) => b.type === 'moof');
  const mdat = boxes.find((b) => b.type === 'mdat');
  const mfra = boxes.find((b) => b.type === 'mfra');
  assert.ok(sidx && moof && mdat && mfra, 'all fragmented boxes present');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sidxFirst = dv.getUint32(sidx.dataStart + 16, false);
  const sidxCount = dv.getUint16(sidx.dataStart + 22, false);
  const sidxRefSize = dv.getUint32(sidx.dataStart + 24, false) & 0x7fffffff;
  const traf = childBoxes(bytes, moof).find((b) => b.type === 'traf');
  const trun = childBoxes(bytes, traf).find((b) => b.type === 'trun');
  const trunOffset = dv.getInt32(trun.dataStart + 8, false);
  const tfra = childBoxes(bytes, mfra).find((b) => b.type === 'tfra');
  const tfraMoofOffset = dv.getUint32(tfra.dataStart + 20, false);
  return {
    boxes, sidx, moof, mdat, mfra, sidxFirst, sidxCount, sidxRefSize, trunOffset, tfraMoofOffset,
    sidxTarget: sidx.end + sidxFirst,
    trunTarget: moof.start + trunOffset,
  };
}

test('fMP4: moof/trun, sidx and mfra offsets are corrected after box removal', () => {
  const payload = bytesOf('FRAGMENTED-PAYLOAD-FOR-OFFSET-CHECK');
  const fmp4 = buildFmp4({ payload });
  assert.ok(keys(analyzeBmff(fmp4).found).includes('gps'));
  const before = readFmp4Offsets(fmp4);
  assert.equal(before.trunTarget, before.mdat.dataStart, 'fixture trun points at mdat payload');
  assert.equal(before.sidxTarget, before.moof.start, 'fixture sidx points at moof');
  assert.equal(before.sidxRefSize, before.mdat.end - before.moof.start);

  const { bytes: clean, mode, notes } = cleanBmff(fmp4, {});
  assert.equal(mode, 'lossless');
  assert.deepEqual(notes, []);
  assert.deepEqual(keys(analyzeBmff(clean).found), []);
  assert.ok(clean.length < fmp4.length);

  const after = readFmp4Offsets(clean);
  assert.deepEqual(after.boxes.map((b) => b.type), ['ftyp', 'sidx', 'moov', 'moof', 'mdat', 'mfra']);
  assert.equal(after.boxes[after.boxes.length - 1].end, clean.length, 'box parsing reaches end of file');
  assert.equal(after.sidxCount, 1);
  assert.equal(after.sidxTarget, after.moof.start, 'sidx first_offset follows moved moof');
  assert.equal(after.sidxRefSize, after.mdat.end - after.moof.start, 'sidx reference size excludes removed meta');
  assert.equal(after.trunTarget, after.mdat.dataStart, 'trun data_offset follows moved mdat');
  assert.equal(after.tfraMoofOffset, after.moof.start, 'tfra moof_offset follows moved moof');
  assert.deepEqual([...clean.subarray(after.trunTarget, after.trunTarget + payload.length)], [...payload]);
});

test('fMP4: unparseable moof returns the original file with an honest report note', () => {
  const fmp4 = buildFmp4({});
  const broken = fmp4.slice();
  let at = -1;
  for (let i = 0; i + 4 <= broken.length; i++) {
    if (broken[i] === 0x74 && broken[i + 1] === 0x66 && broken[i + 2] === 0x68 && broken[i + 3] === 0x64) { at = i; break; }
  }
  assert.ok(at > 0);
  broken[at + 3] = 0x58; // tfhd -> tfhX
  const result = cleanBmff(broken, {});
  assert.equal(result.mode, 'detect-only');
  assert.deepEqual(result.notes, ['bmff-unpatched']);
  assert.deepEqual([...result.bytes], [...broken], 'original bytes are returned unchanged');
});

test('HEIC: cleanHeic honours removeC2PA and removeICC options', () => {
  const c2paData = bytesOf('C2PA-HEIC-MANIFEST');
  const iccData = bytesOf('ICC-PROFILE-DATA');
  const heic = buildHeic({ xmp: '<x:xmpmeta><rdf:Description dc:creator="Jane"/></x:xmpmeta>', c2pa: c2paData, icc: iccData });
  assert.deepEqual(keys(analyzeHeic(heic).found), ['author', 'c2pa', 'datetime', 'device', 'gps', 'icc', 'software', 'xmp']);

  const defaultClean = cleanHeic(heic, {});
  assert.equal(defaultClean.mode, 'zeroed');
  assert.deepEqual(keys(analyzeHeic(defaultClean.bytes).found), ['icc'], 'C2PA removed by default, ICC kept');

  const keepBoth = cleanHeic(heic, { removeC2PA: false, removeICC: false });
  assert.equal(keepBoth.mode, 'zeroed');
  assert.deepEqual(keys(analyzeHeic(keepBoth.bytes).found), ['c2pa', 'icc']);
  const idxC2pa = heic.findIndex((v, i) => i + c2paData.length <= heic.length && c2paData.every((d, k) => heic[i + k] === d));
  assert.ok(idxC2pa > 0);
  assert.deepEqual([...keepBoth.bytes.subarray(idxC2pa, idxC2pa + c2paData.length)], [...c2paData]);

  const keepC2paRemoveIcc = cleanHeic(heic, { removeC2PA: false, removeICC: true });
  assert.deepEqual(keys(analyzeHeic(keepC2paRemoveIcc.bytes).found), ['c2pa']);

  const removeAll = cleanHeic(heic, { removeC2PA: true, removeICC: true });
  assert.deepEqual(keys(analyzeHeic(removeAll.bytes).found), []);
  assert.equal(removeAll.bytes.length, heic.length);
});
