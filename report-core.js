// Report builder: detects the format, cleans bytes, compares before/after.
// Pure functions only (DOM-free) so every rule is covered by `node --test`.

import { sniffJpeg, sniffPng, sniffWebp, sniffGif, analyzeJpeg, cleanJpeg, analyzePng, cleanPng, analyzeWebp, cleanWebp, analyzeGif } from './exif-core.js';
import { sniffBmff, analyzeBmff, cleanBmff, analyzeHeic, cleanHeic } from './bmff-core.js';

export const DEFAULT_OPTIONS = Object.freeze({ removeICC: false, removeC2PA: true });
export const CLEANABLE_FORMATS = Object.freeze(['jpeg', 'png', 'webp', 'heic', 'mp4', 'mov']);
export const DETECT_ONLY_FORMATS = Object.freeze(['gif']);
export const RISK_ORDER = Object.freeze({ high: 3, medium: 2, low: 1 });

export function detectFormat(bytes) {
  if (!bytes || !bytes.length) return 'unknown';
  if (sniffJpeg(bytes)) return 'jpeg';
  if (sniffPng(bytes)) return 'png';
  if (sniffWebp(bytes)) return 'webp';
  if (sniffGif(bytes)) return 'gif';
  const bmff = sniffBmff(bytes);
  if (bmff) return bmff;
  return 'unknown';
}

export function isCleanable(format) {
  return CLEANABLE_FORMATS.includes(format);
}

export function analyzeBytes(bytes) {
  const format = detectFormat(bytes);
  let found = [];
  if (format === 'jpeg') found = analyzeJpeg(bytes).found;
  else if (format === 'png') found = analyzePng(bytes).found;
  else if (format === 'webp') found = analyzeWebp(bytes).found;
  else if (format === 'gif') found = analyzeGif(bytes).found;
  else if (format === 'heic') found = analyzeHeic(bytes).found;
  else if (format === 'mp4' || format === 'mov') found = analyzeBmff(bytes).found;
  return { format, found };
}

export function riskCounts(found = []) {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const item of found) if (item.risk in counts) counts[item.risk]++;
  return counts;
}

/**
 * Clean one file and return a full before/after report.
 * @returns {object} report; `bytes` is a Uint8Array for cleanable formats, else null.
 */
export function processFile(name, input, options = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const format = detectFormat(bytes);
  const cleanable = isCleanable(format);
  const before = analyzeBytes(bytes);

  if (!cleanable) {
    return {
      name,
      format,
      cleanable: false,
      detectOnly: true,
      mode: 'detect-only',
      sizeBefore: bytes.length,
      sizeAfter: bytes.length,
      before: before.found,
      after: before.found,
      removed: [],
      kept: before.found,
      notes: [format === 'gif' ? 'gif-detect-only' : 'unsupported'],
      bytes: null,
    };
  }

  const hadC2pa = before.found.some((item) => item.key === 'c2pa');
  let result;
  if (format === 'jpeg') result = cleanJpeg(bytes, opts);
  else if (format === 'png') result = cleanPng(bytes, opts);
  else if (format === 'webp') result = cleanWebp(bytes, opts);
  else if (format === 'heic') result = cleanHeic(bytes, opts);
  else result = cleanBmff(bytes, opts);

  const out = result.bytes;
  const after = analyzeBytes(out);
  const afterKeys = new Set(after.found.map((item) => item.key));
  const removed = before.found.filter((item) => !afterKeys.has(item.key));
  const notes = [...(result.notes || [])];
  if (hadC2pa && opts.removeC2PA === false && !notes.includes('c2pa-kept')) notes.push('c2pa-kept');

  return {
    name,
    format,
    cleanable: true,
    detectOnly: result.mode === 'detect-only',
    mode: result.mode,
    sizeBefore: bytes.length,
    sizeAfter: out.length,
    before: before.found,
    after: after.found,
    removed,
    kept: after.found,
    notes,
    bytes: out,
  };
}

/** `IMG_0001.JPG` -> `IMG_0001_clean.JPG`, with `(2)`, `(3)`… on collision. */
export function makeCleanName(originalName, taken = new Set()) {
  const raw = String(originalName || 'file').split(/[\\/]/).pop() || 'file';
  const dot = raw.lastIndexOf('.');
  const base = dot > 0 ? raw.slice(0, dot) : raw;
  const ext = dot > 0 ? raw.slice(dot) : '';
  let candidate = `${base}_clean${ext}`;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${base}_clean (${n})${ext}`;
    n++;
  }
  return candidate;
}

export function summarizeReports(reports = []) {
  const summary = {
    files: reports.length,
    cleaned: 0,
    detectOnly: 0,
    removedItems: 0,
    keptItems: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    bytesSaved: 0,
  };
  for (const r of reports) {
    summary.bytesBefore += r.sizeBefore;
    if (r.cleanable && !r.detectOnly) {
      summary.cleaned++;
      summary.bytesAfter += r.sizeAfter;
      summary.removedItems += r.removed.length;
      summary.keptItems += r.kept.length;
      summary.bytesSaved += Math.max(0, r.sizeBefore - r.sizeAfter);
    } else {
      summary.detectOnly++;
    }
  }
  return summary;
}

export function formatBytes(n) {
  const value = Number(n) || 0;
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = value / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

export function sortByRisk(found = []) {
  return [...found].sort((a, b) => (RISK_ORDER[b.risk] || 0) - (RISK_ORDER[a.risk] || 0));
}

export const FORMAT_LABELS = Object.freeze({ jpeg: 'JPG', png: 'PNG', webp: 'WebP', gif: 'GIF', heic: 'HEIC', mp4: 'MP4', mov: 'MOV', unknown: '—' });
