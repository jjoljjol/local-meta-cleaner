// Pure TIFF / EXIF parser (DOM-free). Reads IFD0, Exif IFD and GPS IFD.
// Used by the JPEG, PNG (eXIf), WebP (EXIF), HEIC and MP4/MOV readers.

const TAG = {
  MAKE: 0x010f,
  MODEL: 0x0110,
  ORIENTATION: 0x0112,
  SOFTWARE: 0x0131,
  DATETIME: 0x0132,
  ARTIST: 0x013b,
  COPYRIGHT: 0x8298,
  EXIF_IFD: 0x8769,
  GPS_IFD: 0x8825,
  DATETIME_ORIGINAL: 0x9003,
  DATETIME_DIGITIZED: 0x9004,
  OWNER_NAME: 0xa430,
  SERIAL: 0xa431,
  LENS_MODEL: 0xa434,
  UNIQUE_ID: 0xa420,
};

export function gpsDetail(gps) {
  if (!gps || typeof gps.lat !== 'number' || typeof gps.lon !== 'number') return '';
  const lat = `${Math.abs(gps.lat).toFixed(6)}°${gps.lat >= 0 ? 'N' : 'S'}`;
  const lon = `${Math.abs(gps.lon).toFixed(6)}°${gps.lon >= 0 ? 'E' : 'W'}`;
  let text = `${lat}, ${lon}`;
  if (typeof gps.altitude === 'number' && Number.isFinite(gps.altitude)) text += ` · ${gps.altitude.toFixed(1)} m`;
  return text;
}

function ascii(bytes, start, end) {
  let out = '';
  const stop = Math.min(end, bytes.length);
  for (let i = start; i < stop; i++) {
    const c = bytes[i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}

function findTiffStart(bytes, start, end) {
  // "Exif\0\0" prefix (JPEG APP1 / HEIC Exif item variant)
  if (end - start >= 6 && bytes[start] === 0x45 && bytes[start + 1] === 0x78 && bytes[start + 2] === 0x69 && bytes[start + 3] === 0x66 && bytes[start + 4] === 0 && bytes[start + 5] === 0) {
    return start + 6;
  }
  return start;
}

export function parseExifPayload(bytes, start = 0, end = bytes.length) {
  const tiffStart = findTiffStart(bytes, start, Math.min(end, bytes.length));
  return parseTiff(bytes, tiffStart, end);
}

export function parseTiff(bytes, tiffStart = 0, end = bytes.length) {
  const result = {
    valid: false,
    make: '',
    model: '',
    software: '',
    datetime: '',
    datetimeOriginal: '',
    artist: '',
    copyright: '',
    ownerName: '',
    serial: '',
    uniqueId: '',
    lensModel: '',
    orientation: 0,
    gps: null,
  };
  const limit = Math.min(end, bytes.length);
  if (tiffStart < 0 || tiffStart + 8 > limit) return result;

  const order = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49 ? 'II' : bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d ? 'MM' : '';
  if (!order) return result;
  const le = order === 'II';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (p) => (p >= 0 && p + 2 <= limit ? view.getUint16(p, le) : NaN);
  const u32 = (p) => (p >= 0 && p + 4 <= limit ? view.getUint32(p, le) : NaN);
  if (u16(tiffStart + 2) !== 42) return result;
  result.valid = true;

  const readAscii = (entryPos) => {
    const count = u32(entryPos + 4);
    if (!Number.isFinite(count) || count <= 0 || count > 65535) return '';
    const valuePos = count <= 4 ? entryPos + 8 : tiffStart + u32(entryPos + 8);
    if (!Number.isFinite(valuePos) || valuePos < 0 || valuePos >= limit) return '';
    return ascii(bytes, valuePos, Math.min(limit, valuePos + count));
  };

  const readRationals = (entryPos, type) => {
    const count = u32(entryPos + 4);
    if (!Number.isFinite(count) || count <= 0 || count > 16) return [];
    const valuePos = tiffStart + u32(entryPos + 8);
    if (!Number.isFinite(valuePos) || valuePos < 0) return [];
    const size = 8;
    if (valuePos + count * size > limit) return [];
    const out = [];
    for (let i = 0; i < count; i++) {
      const num = type === 10 ? view.getInt32(valuePos + i * size, le) : view.getUint32(valuePos + i * size, le);
      const den = type === 10 ? view.getInt32(valuePos + i * size + 4, le) : view.getUint32(valuePos + i * size + 4, le);
      out.push(den === 0 ? 0 : num / den);
    }
    return out;
  };

  const readIfd = (offset, onEntry) => {
    const pos = tiffStart + offset;
    const count = u16(pos);
    if (!Number.isFinite(count) || count > 512) return;
    for (let i = 0; i < count; i++) {
      const entry = pos + 2 + i * 12;
      if (entry + 12 > limit) break;
      onEntry(u16(entry), entry, u16(entry + 2));
    }
  };

  const applyExifEntry = (tag, entry, type) => {
    switch (tag) {
      case TAG.ORIENTATION: {
        if (type === 3) {
          const value = u16(entry + 8);
          result.orientation = value >= 1 && value <= 8 ? value : 0;
        }
        break;
      }
      case TAG.MAKE: result.make = readAscii(entry); break;
      case TAG.MODEL: result.model = readAscii(entry); break;
      case TAG.SOFTWARE: result.software = readAscii(entry); break;
      case TAG.DATETIME: result.datetime = readAscii(entry); break;
      case TAG.ARTIST: result.artist = readAscii(entry); break;
      case TAG.COPYRIGHT: result.copyright = readAscii(entry); break;
      case TAG.DATETIME_ORIGINAL: result.datetimeOriginal = readAscii(entry); break;
      case TAG.OWNER_NAME: result.ownerName = readAscii(entry); break;
      case TAG.SERIAL: result.serial = readAscii(entry); break;
      case TAG.UNIQUE_ID: result.uniqueId = readAscii(entry); break;
      case TAG.LENS_MODEL: result.lensModel = readAscii(entry); break;
      default: break;
    }
    return type;
  };

  const applyGpsEntry = (tag, entry, type, state) => {
    const asciiRef = () => {
      const count = u32(entry + 4);
      if (!Number.isFinite(count) || count <= 0 || count > 16) return '';
      const valuePos = count <= 4 ? entry + 8 : tiffStart + u32(entry + 8);
      return ascii(bytes, valuePos, Math.min(limit, valuePos + count));
    };
    switch (tag) {
      case 1: state.latRef = asciiRef(); break;
      case 2: state.lat = readRationals(entry, type); break;
      case 3: state.lonRef = asciiRef(); break;
      case 4: state.lon = readRationals(entry, type); break;
      case 5: state.altRef = bytes[entry + 8] ?? 0; break;
      case 6: state.alt = readRationals(entry, type); break;
      default: break;
    }
  };

  const toDegrees = (parts, ref) => {
    if (!Array.isArray(parts) || parts.length < 3) return null;
    let deg = parts[0] + parts[1] / 60 + parts[2] / 3600;
    if (!Number.isFinite(deg)) return null;
    const r = String(ref || '').toUpperCase();
    if (r === 'S' || r === 'W') deg = -deg;
    return deg;
  };

  let exifOffset = 0;
  let gpsOffset = 0;
  try {
    readIfd(u32(tiffStart + 4), (tag, entry, type) => {
      if (tag === TAG.EXIF_IFD && type === 4) exifOffset = u32(entry + 8);
      else if (tag === TAG.GPS_IFD && type === 4) gpsOffset = u32(entry + 8);
      else applyExifEntry(tag, entry, type);
    });
    if (exifOffset) {
      readIfd(exifOffset, (tag, entry, type) => applyExifEntry(tag, entry, type));
    }
    if (gpsOffset) {
      const state = { latRef: '', lonRef: '', lat: [], lon: [], alt: [], altRef: 0 };
      readIfd(gpsOffset, (tag, entry, type) => applyGpsEntry(tag, entry, type, state));
      const lat = toDegrees(state.lat, state.latRef);
      const lon = toDegrees(state.lon, state.lonRef);
      if (lat !== null && lon !== null) {
        const altitude = state.alt.length ? state.alt[0] * (state.altRef === 1 ? -1 : 1) : undefined;
        result.gps = { lat, lon, ...(Number.isFinite(altitude) ? { altitude } : {}) };
      }
    }
  } catch {
    // Malformed EXIF: keep whatever was parsed so far.
  }
  return result;
}
