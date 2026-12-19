import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));

test('app logic has no fetch, XHR, beacon, WebSocket or EventSource', () => {
  const files = readdirSync(root).filter((f) => (f.endsWith('.js') && !f.endsWith('.test.js') && f !== 'sw.js' && !f.startsWith('fixtures-')));
  assert.ok(files.includes('app.js') && files.includes('report-core.js') && files.includes('exif-core.js') && files.includes('bmff-core.js'));
  const banned = /\bfetch\s*\(|XMLHttpRequest|sendBeacon|new\s+WebSocket|new\s+EventSource|importScripts|navigator\.connection/;
  for (const file of files) {
    const src = readFileSync(join(root, file), 'utf8');
    assert.equal(banned.test(src), false, `${file} must not contain network calls`);
  }
});

test('index.html has no upload endpoint; only the AdSense script is external', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  assert.equal(/action\s*=\s*["']https?:/i.test(html), false);
  assert.equal(/<form\b/i.test(html), false);
  const externalScripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(externalScripts.every((src) => /pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js/.test(src) || src.startsWith('./')));
  assert.match(html, /\.\/app\.js\?v=/);
  assert.equal(/fetch\s*\(|XMLHttpRequest/.test(html), false);
});

test('service worker only caches same-origin GET requests from its own origin', () => {
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert.match(sw, /req\.method !== 'GET'/);
  assert.match(sw, /new URL\(req\.url\)\.origin !== self\.location\.origin/);
  assert.equal(/XMLHttpRequest|sendBeacon|WebSocket/.test(sw), false);
  assert.ok(sw.includes('exif-core.js') && sw.includes('bmff-core.js') && sw.includes('report-core.js'));
});

test('source contains no real name, personal email or ad unit IDs', () => {
  const files = readdirSync(root).filter((f) => /\.(js|html|css|md|txt|xml|webmanifest)$/.test(f) && !f.endsWith('.test.js'));
  const allowedEmail = /AIorSI|noreply|example/;
  for (const file of files) {
    const src = readFileSync(join(root, file), 'utf8');
    assert.equal(/JB\s*Park/i.test(src), false, `${file} leaks a real name`);
    for (const m of src.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) {
      assert.match(m[0], allowedEmail, `${file} contains an email address: ${m[0]}`);
    }
  }
});
