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

test('index.html has no upload endpoint, no external scripts and no AdSense', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  assert.equal(/action\s*=\s*["']https?:/i.test(html), false);
  assert.equal(/<form\b/i.test(html), false);
  const externalScripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(externalScripts.length > 0);
  assert.ok(externalScripts.every((src) => src.startsWith('./')), 'all script sources are local');
  assert.match(html, /\.\/app\.js\?v=/);
  assert.equal(/adsbygoogle|googlesyndication|google-adsense-account|ca-pub-/i.test(html), false);
  assert.equal(/fetch\s*\(|XMLHttpRequest/.test(html), false);
  assert.match(html, /100% in your browser — 0 upload/);
});

test('hidden ad slots remain as empty placeholders', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const slots = [...html.matchAll(/<aside[^>]*class="ad-slot"[^>]*>/g)].map((m) => m[0]);
  assert.ok(slots.length >= 1);
  for (const slot of slots) {
    assert.match(slot, /\bhidden\b/);
    assert.match(slot, /aria-hidden="true"/);
    assert.match(slot, /data-ad-slot="/);
  }
});

test('service worker uses network-first with an offline fallback', () => {
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  assert.match(sw, /req\.method !== 'GET'/);
  assert.match(sw, /new URL\(req\.url\)\.origin !== self\.location\.origin/);
  assert.ok(sw.includes('exif-core.js') && sw.includes('bmff-core.js') && sw.includes('report-core.js'));
  assert.ok(sw.indexOf('fetch(req)') > 0, 'network request is made first');
  assert.match(sw, /fetch\(req\)[\s\S]*?\.catch\(\(\) => caches\.match\(req\)/);
  assert.match(sw, /caches\.match\('\.\/index\.html'\)/);
  assert.equal(/XMLHttpRequest|sendBeacon|WebSocket|adsbygoogle/.test(sw), false);
});

test('source contains no real name, personal email or ad unit IDs', () => {
  const files = readdirSync(root).filter((f) => /\.(js|html|css|md|txt|xml|webmanifest)$/.test(f) && !f.endsWith('.test.js'));
  const allowedEmail = /AIorSI|noreply|example/;
  for (const file of files) {
    const src = readFileSync(join(root, file), 'utf8');
    assert.equal(/JB\s*Park/i.test(src), false, `${file} leaks a real name`);
    assert.equal(/ca-pub-\d+/.test(src), false, `${file} leaks an AdSense publisher ID`);
    for (const m of src.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) {
      assert.match(m[0], allowedEmail, `${file} contains an email address: ${m[0]}`);
    }
  }
});
