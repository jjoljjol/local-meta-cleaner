import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, concatBytes, buildZip } from './zip-core.js';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('concatBytes joins arrays without changing inputs', () => {
  const a = new Uint8Array([1, 2]);
  const b = new Uint8Array([3]);
  assert.deepEqual([...concatBytes([a, b])], [1, 2, 3]);
  assert.deepEqual([...a], [1, 2]);
});

test('buildZip writes a valid store-method archive with UTF-8 names', () => {
  const entries = [
    { name: 'photo_clean.jpg', data: new Uint8Array([1, 2, 3, 4, 5]) },
    { name: '사진_clean.png', data: new TextEncoder().encode('hello world') },
  ];
  const zip = buildZip(entries, new Date(2026, 11, 19, 10, 30, 0));
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);

  const eocdPos = zip.length - 22;
  assert.equal(dv.getUint32(eocdPos, true), 0x06054b50);
  assert.equal(dv.getUint16(eocdPos + 10, true), 2, 'entry count');
  const centralSize = dv.getUint32(eocdPos + 12, true);
  const centralOffset = dv.getUint32(eocdPos + 16, true);
  assert.equal(centralOffset + centralSize, eocdPos);

  let p = centralOffset;
  for (let i = 0; i < 2; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50);
    assert.equal(dv.getUint16(p + 8, true) & 0x0800, 0x0800, 'UTF-8 flag');
    assert.equal(dv.getUint16(p + 10, true), 0, 'store method');
    const nameLen = dv.getUint16(p + 28, true);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 24, true);
    const localOffset = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    assert.equal(name, entries[i].name);
    assert.equal(dv.getUint32(localOffset, true), 0x04034b50);
    const localNameLen = dv.getUint16(localOffset + 26, true);
    const dataStart = localOffset + 30 + localNameLen + dv.getUint16(localOffset + 28, true);
    const stored = zip.subarray(dataStart, dataStart + size);
    assert.deepEqual([...stored], [...entries[i].data]);
    assert.equal(crc32(stored), crc);
    p += 46 + nameLen;
  }
});

test('buildZip rejects unsupported input sizes', () => {
  assert.throws(() => buildZip('nope'), TypeError);
  assert.throws(() => buildZip(new Array(0x10000).fill({ name: 'a', data: new Uint8Array(0) })), RangeError);
});
