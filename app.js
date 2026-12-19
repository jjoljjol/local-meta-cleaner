import { BRAND, formatPageTitle } from './app-core.js';
import { processFile, summarizeReports, makeCleanName, formatBytes, sortByRisk, FORMAT_LABELS, DEFAULT_OPTIONS } from './report-core.js';
import { buildZip } from './zip-core.js';
import { t, detectLang, LANGS } from './i18n.js';

const LANG_KEY = 'local-meta-cleaner:lang';
const OPTS_KEY = 'local-meta-cleaner:options';
const MEDIA_EXT = /\.(jpe?g|png|webp|heic|heif|mp4|mov|gif)$/i;
const MIME = {
  jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime',
};

const state = {
  lang: 'en',
  options: { ...DEFAULT_OPTIONS },
  entries: [],
  nextId: 1,
  busy: false,
  queue: [],
};

const $ = (id) => document.getElementById(id);
const els = {
  list: $('report-list'),
  empty: $('report-empty'),
  summary: $('summary-card'),
  files: $('stat-files'),
  removed: $('stat-removed'),
  kept: $('stat-kept'),
  saved: $('stat-saved'),
  zip: $('zip-btn'),
  clear: $('clear-btn'),
  progress: $('progress'),
  optIcc: $('opt-icc'),
  optC2pa: $('opt-c2pa'),
  fileInput: $('file-input'),
  folderInput: $('folder-input'),
  dropZone: $('drop-zone'),
};

function readStore(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStore(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode: settings just won't persist */ }
}

function queryLang() {
  try { return new URLSearchParams(location.search).get('lang'); } catch { return ''; }
}

function applyOptions(fromStore) {
  if (fromStore) {
    try {
      const saved = JSON.parse(readStore(OPTS_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        state.options = {
          removeICC: saved.removeICC === true,
          removeC2PA: saved.removeC2PA !== false,
        };
      }
    } catch { /* ignore corrupt settings */ }
  }
  els.optIcc.checked = state.options.removeICC;
  els.optC2pa.checked = state.options.removeC2PA;
}

function applyLang(lang) {
  state.lang = LANGS.includes(lang) ? lang : 'en';
  document.documentElement.lang = state.lang;
  document.title = formatPageTitle(t(state.lang, 'app.title'));
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(state.lang, el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-aria]')) {
    el.setAttribute('aria-label', t(state.lang, el.dataset.i18nAria));
  }
  for (const btn of document.querySelectorAll('.lang-btn')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === state.lang));
  }
  renderAll();
}

function setLang(lang) {
  writeStore(LANG_KEY, lang);
  applyLang(lang);
}

// ---------- processing ----------

function recomputeAll() {
  const taken = new Set();
  for (const entry of state.entries) {
    const report = processFile(entry.name, entry.input, state.options);
    entry.report = report;
    entry.outName = report.cleanable ? makeCleanName(entry.name, taken) : '';
    if (report.cleanable) taken.add(entry.outName.toLowerCase());
  }
}

function refreshSummary() {
  const reports = state.entries.map((e) => e.report);
  const s = summarizeReports(reports);
  els.summary.hidden = reports.length === 0;
  els.empty.hidden = reports.length > 0;
  els.files.textContent = String(s.files);
  els.removed.textContent = String(s.removedItems);
  els.kept.textContent = String(s.keptItems);
  els.saved.textContent = formatBytes(s.bytesSaved);
  const downloadable = state.entries.filter((e) => e.report.cleanable && e.report.bytes && !e.report.detectOnly);
  els.zip.disabled = downloadable.length === 0;
  els.clear.disabled = reports.length === 0;
}

function formatOf(report) {
  return FORMAT_LABELS[report.format] || report.format.toUpperCase();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderFoundList(items, emptyKey) {
  if (!items.length) return el('p', 'none', t(state.lang, emptyKey));
  const ul = el('ul', 'found-list');
  for (const item of sortByRisk(items)) {
    const li = el('li');
    const risk = el('span', `risk ${item.risk}`, t(state.lang, `risk.${item.risk}`));
    const body = el('div');
    body.append(el('span', 'found-label', t(state.lang, `item.${item.key}`)));
    if (item.detail) body.append(el('span', 'found-detail', item.detail));
    li.append(risk, body);
    ul.append(li);
  }
  return ul;
}

function renderCard(entry) {
  const r = entry.report;
  const li = el('li', 'report-card');
  li.dataset.id = String(entry.id);

  const head = el('div', 'report-head');
  const headInfo = el('div');
  headInfo.append(el('p', 'file-name', entry.name));
  const meta = el('p', 'file-meta');
  meta.append(el('span', 'chip', formatOf(r)));
  meta.append(el('span', '', t(state.lang, 'card.size', { before: formatBytes(r.sizeBefore), after: formatBytes(r.sizeAfter) })));
  headInfo.append(meta);
  const removeBtn = el('button', 'icon-btn', '✕');
  removeBtn.type = 'button';
  removeBtn.setAttribute('aria-label', t(state.lang, 'card.remove', { name: entry.name }));
  removeBtn.addEventListener('click', () => removeEntry(entry.id));
  head.append(headInfo, removeBtn);
  li.append(head);

  const statusKey = r.detectOnly ? 'card.status.detectOnly' : r.mode === 'zeroed' ? 'card.status.zeroed' : 'card.status.lossless';
  li.append(el('span', r.detectOnly ? 'status detect' : 'status', t(state.lang, statusKey)));

  const grid = el('div', 'before-after');
  const beforePanel = el('div', 'panel');
  beforePanel.append(el('h3', '', `${t(state.lang, 'card.before')} · ${t(state.lang, 'card.found')}`));
  beforePanel.append(renderFoundList(r.before, 'card.none'));
  const afterPanel = el('div', 'panel');
  afterPanel.append(el('h3', '', `${t(state.lang, 'card.after')} · ${t(state.lang, 'card.remaining')}`));
  afterPanel.append(renderFoundList(r.after, 'card.none'));
  grid.append(beforePanel, afterPanel);
  li.append(grid);

  if (r.notes && r.notes.length) {
    const notes = el('ul', 'notes');
    for (const code of r.notes) notes.append(el('li', '', t(state.lang, `note.${code}`)));
    li.append(notes);
  }

  const actions = el('div', 'card-actions');
  const counts = r.detectOnly
    ? ''
    : `${t(state.lang, 'card.removed', { n: r.removed.length })} · ${t(state.lang, 'card.kept', { n: r.kept.length })}`;
  actions.append(el('span', 'counts', counts));
  if (r.cleanable && r.bytes && !r.detectOnly) {
    const dlWrap = el('div', 'download-wrap');
    // Same entry.outName (makeCleanName) is shown here and handed to a.download below.
    dlWrap.append(el('span', 'out-name', t(state.lang, 'card.savedAs', { name: entry.outName })));
    const dl = el('button', 'btn small', t(state.lang, 'card.download'));
    dl.type = 'button';
    dl.addEventListener('click', () => saveBlob(new Blob([r.bytes], { type: MIME[r.format] || 'application/octet-stream' }), entry.outName));
    dlWrap.append(dl);
    actions.append(dlWrap);
  }
  li.append(actions);
  return li;
}

function renderAll() {
  els.list.textContent = '';
  for (const entry of state.entries) {
    if (entry.report) els.list.append(renderCard(entry));
  }
  refreshSummary();
  if (state.busy) els.progress.textContent = els.progress.textContent || '';
}

// ---------- downloads ----------

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

let lastName = '';
function zipFileName() {
  if (!lastName) {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    lastName = `local-meta-cleaner-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
  }
  return lastName;
}

function downloadZip() {
  const items = state.entries.filter((e) => e.report.cleanable && e.report.bytes && !e.report.detectOnly);
  if (!items.length) return;
  const zip = buildZip(items.map((e) => ({ name: e.outName, data: e.report.bytes })));
  saveBlob(new Blob([zip], { type: 'application/zip' }), zipFileName());
}

// ---------- queue ----------

function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const f of files) state.queue.push(f);
  if (!state.busy) pumpQueue();
}

async function pumpQueue() {
  state.busy = true;
  els.progress.hidden = false;
  const total = state.entries.length + state.queue.length;
  let done = state.entries.length;
  try {
    while (state.queue.length) {
      const file = state.queue.shift();
      done += 1;
      els.progress.textContent = t(state.lang, 'progress', { done, total });
      let input;
      try {
        input = new Uint8Array(await file.arrayBuffer());
      } catch {
        continue;
      }
      const entry = { id: state.nextId++, name: file.name || 'file', input, report: null, outName: '' };
      const report = processFile(entry.name, entry.input, state.options);
      entry.report = report;
      const taken = new Set(state.entries.map((e) => e.outName.toLowerCase()).filter(Boolean));
      entry.outName = report.cleanable ? makeCleanName(entry.name, taken) : '';
      state.entries.push(entry);
      els.list.append(renderCard(entry));
      refreshSummary();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    state.busy = false;
    els.progress.hidden = true;
    els.progress.textContent = '';
    refreshSummary();
  }
}

function removeEntry(id) {
  state.entries = state.entries.filter((e) => e.id !== id);
  recomputeAll();
  renderAll();
}

function clearAll() {
  state.entries = [];
  state.queue = [];
  renderAll();
  els.fileInput.value = '';
  els.folderInput.value = '';
}

// ---------- events ----------

function onOptionChange() {
  state.options = { removeICC: els.optIcc.checked, removeC2PA: els.optC2pa.checked };
  writeStore(OPTS_KEY, JSON.stringify(state.options));
  if (state.busy) return;
  recomputeAll();
  renderAll();
}

function onFilesPicked(input, filterMedia) {
  const files = Array.from(input.files || []);
  const chosen = filterMedia ? files.filter((f) => MEDIA_EXT.test(f.name || '')) : files;
  addFiles(chosen);
  input.value = '';
}

function bind() {
  for (const btn of document.querySelectorAll('.lang-btn')) {
    btn.addEventListener('click', () => setLang(btn.dataset.lang));
  }
  els.optIcc.addEventListener('change', onOptionChange);
  els.optC2pa.addEventListener('change', onOptionChange);
  els.fileInput.addEventListener('change', () => onFilesPicked(els.fileInput, false));
  els.folderInput.addEventListener('change', () => onFilesPicked(els.folderInput, true));
  els.zip.addEventListener('click', downloadZip);
  els.clear.addEventListener('click', clearAll);

  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  for (const type of ['dragenter', 'dragover']) {
    els.dropZone.addEventListener(type, (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      els.dropZone.classList.add('is-over');
    });
  }
  els.dropZone.addEventListener('dragleave', (e) => {
    if (e.target === els.dropZone) els.dropZone.classList.remove('is-over');
  });
  els.dropZone.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    els.dropZone.classList.remove('is-over');
    addFiles(e.dataTransfer.files);
  });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
}

function init() {
  for (const node of document.querySelectorAll('[data-brand]')) node.textContent = BRAND;
  state.lang = detectLang({ saved: readStore(LANG_KEY), query: queryLang(), browser: navigator.language });
  applyOptions(true);
  bind();
  applyLang(state.lang);
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

init();
