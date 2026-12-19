import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTiff, parseExifPayload, gpsDetail } from './tiff-core.js';
import { buildTiff, bytesOf } from './fixtures-image.js';

const spec = {
  make: 'Apple',
  model: 'iPhone 15 Pro',
  software: '17.1.2',
  datetime: '2026:12:18 09:30:00',
  datetimeOriginal: '2026:12:17 18:45:12',
  artist: 'Hong Gildong',
  copyright: '(c) Hong',
  serial: 'SER-1234',
  ownerName: 'Owner Name',
  gps: { lat: 37.5665, lon: 126.978, altitude: 38.5 },
};

test('parseTiff reads little-endian IFD0, Exif IFD and GPS IFD', () => {
  const t = parseTiff(buildTiff({ ...spec, le: true }));
  assert.equal(t.valid, true);
  assert.equal(t.make, 'Apple');
  assert.equal(t.model, 'iPhone 15 Pro');
  assert.equal(t.software, '17.1.2');
  assert.equal(t.datetime, '2026:12:18 09:30:00');
  assert.equal(t.datetimeOriginal, '2026:12:17 18:45:12');
  assert.equal(t.artist, 'Hong Gildong');
  assert.equal(t.copyright, '(c) Hong');
  assert.equal(t.serial, 'SER-1234');
  assert.equal(t.ownerName, 'Owner Name');
  assert.ok(Math.abs(t.gps.lat - 37.5665) < 0.0001);
  assert.ok(Math.abs(t.gps.lon - 126.978) < 0.0001);
  assert.ok(Math.abs(t.gps.altitude - 38.5) < 0.01);
});

test('parseTiff reads big-endian TIFF', () => {
  const t = parseTiff(buildTiff({ ...spec, le: false, gps: { lat: -33.8688, lon: -151.2093 } }));
  assert.equal(t.valid, true);
  assert.equal(t.make, 'Apple');
  assert.equal(t.model, 'iPhone 15 Pro');
  assert.equal(t.software, '17.1.2');
  assert.equal(t.datetimeOriginal, '2026:12:17 18:45:12');
  assert.ok(Math.abs(t.gps.lat + 33.8688) < 0.0001);
  assert.ok(Math.abs(t.gps.lon + 151.2093) < 0.0001);
});

test('parseExifPayload skips the Exif\\0\\0 prefix', () => {
  const payload = new Uint8Array([...bytesOf('Exif\0\0'), ...buildTiff({ make: 'Sony', model: 'A7' })]);
  const t = parseExifPayload(payload, 0, payload.length);
  assert.equal(t.valid, true);
  assert.equal(t.make, 'Sony');
  assert.equal(t.model, 'A7');
});

test('malformed input never throws and reports valid=false', () => {
  for (const bad of [new Uint8Array(0), new Uint8Array([1, 2, 3]), new Uint8Array(40).fill(0xff)]) {
    const t = parseTiff(bad);
    assert.equal(t.valid, false);
    assert.equal(t.gps, null);
  }
  const truncated = parseTiff(bytesOf('MM\0*\0\0\0\x08\xff\xff\xff\xff'));
  assert.equal(truncated.gps, null);
  assert.equal(truncated.make, '');
});

test('gpsDetail formats coordinates', () => {
  assert.match(gpsDetail({ lat: 37.5665, lon: 126.978 }), /37\.566500°N, 126\.978000°E/);
  assert.match(gpsDetail({ lat: -33.8, lon: -70.6, altitude: 520 }), /33\.800000°S, 70\.600000°W · 520\.0 m/);
  assert.equal(gpsDetail(null), '');
});
