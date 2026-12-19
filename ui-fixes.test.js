import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { t, TRANSLATIONS } from './i18n.js';
import { makeCleanName } from './report-core.js';

const root = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(root, name), 'utf8');

test('saved filename is shown per language and matches makeCleanName output', () => {
  const outName = makeCleanName('test-gps.jpg');
  assert.equal(outName, 'test-gps_clean.jpg');
  assert.equal(t('ko', 'card.savedAs', { name: outName }), '저장 파일명: test-gps_clean.jpg');
  assert.equal(t('en', 'card.savedAs', { name: outName }), 'Saved as: test-gps_clean.jpg');
  const app = read('app.js');
  // The card label and the download both use the same entry.outName.
  assert.ok(app.includes("el('span', 'out-name', t(state.lang, 'card.savedAs', { name: entry.outName }))"));
  assert.ok(app.includes("{ type: MIME[r.format] || 'application/octet-stream' }), entry.outName)"));
  assert.ok(app.includes('a.download = filename;'));
  assert.ok(app.includes('makeCleanName(entry.name'));
});

test('saved filename is rendered as text only (XSS-safe)', () => {
  const hostile = '<img src=x onerror=alert(1)>_clean.jpg';
  const label = t('ko', 'card.savedAs', { name: hostile });
  assert.ok(label.includes(hostile), 'dictionary interpolation keeps the name verbatim');
  const app = read('app.js');
  const html = read('index.html');
  for (const src of [app, html]) {
    assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(src), false);
  }
  // The el() helper assigns through textContent, which never parses markup.
  assert.ok(app.includes('if (text !== undefined) node.textContent = text;'));
});

test('drop zone copy says there is no file count limit', () => {
  assert.match(TRANSLATIONS.ko['drop.hint'], /^개수 한도 없음\./);
  assert.equal(TRANSLATIONS.ko['drop.hint'].includes('한도 문구 없음'), false);
  assert.match(TRANSLATIONS.en['drop.hint'], /^No file count limit\./);
  assert.equal(TRANSLATIONS.en['drop.hint'].includes('No fixed limit'), false);
  const html = read('index.html');
  assert.match(html, /개수 한도 없음\. 브라우저 메모리 안에서/);
  assert.equal(html.includes('한도 문구 없음'), false);
});

test('C2PA is described as on by default, removable in Options', () => {
  assert.match(TRANSLATIONS.ko['notice.removes'], /C2PA\(기본 켜짐, 옵션에서 해제 가능\)/);
  assert.equal(TRANSLATIONS.ko['notice.removes'].includes('C2PA(선택'), false);
  assert.match(TRANSLATIONS.en['notice.removes'], /C2PA \(on by default, can be turned off in Options\)/);
  assert.equal(TRANSLATIONS.en['notice.removes'].includes('C2PA (optional'), false);
  const html = read('index.html');
  assert.match(html, /C2PA\(기본 켜짐, 옵션에서 해제 가능\)/);
  assert.equal(html.includes('C2PA(선택)'), false);
  // The checkbox default stays checked, matching the copy.
  assert.match(html, /id="opt-c2pa" checked/);
});

test('sticky header is released on narrow mobile viewports', () => {
  const css = read('styles.css');
  assert.match(css, /@media \(max-width:700px\)\{[\s\S]*?\.site-header\{position:static\}[\s\S]*?\}/);
  assert.match(css, /\.site-header\{[^}]*position:sticky;top:0/);
});

test('cache and asset versions are bumped together to 0.2.2', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '0.2.2');
  const sw = read('sw.js');
  assert.match(sw, /const CACHE = 'aiorsi-local-meta-cleaner-v0\.2\.2';/);
  assert.match(sw, /styles\.css\?v=0\.2\.2/);
  assert.match(sw, /app\.js\?v=0\.2\.2/);
  for (const name of ['index.html', 'privacy.html', 'terms.html']) {
    const html = read(name);
    assert.match(html, /styles\.css\?v=0\.2\.2/);
    assert.equal(html.includes('0.2.0'), false, `${name} still mentions 0.2.0`);
    assert.equal(html.includes('0.2.1'), false, `${name} still mentions 0.2.1`);
  }
  assert.match(read('index.html'), /app\.js\?v=0\.2\.2/);
  assert.equal(read('README.md').includes('0.2.0'), false);
  assert.equal(read('README.md').includes('0.2.1'), false);
});
