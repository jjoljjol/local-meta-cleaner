import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGS, DEFAULT_LANG, TRANSLATIONS, normalizeLang, detectLang, hasKey, t } from './i18n.js';

test('every language has the same keys and no empty string', () => {
  const enKeys = Object.keys(TRANSLATIONS.en).sort();
  for (const lang of LANGS) {
    assert.ok(TRANSLATIONS[lang], `missing language ${lang}`);
    assert.deepEqual(Object.keys(TRANSLATIONS[lang]).sort(), enKeys, `key mismatch for ${lang}`);
    for (const key of enKeys) {
      assert.equal(typeof TRANSLATIONS[lang][key], 'string', `${lang}.${key}`);
      assert.ok(TRANSLATIONS[lang][key].trim().length > 0, `${lang}.${key} is empty`);
    }
  }
  assert.ok(enKeys.length >= 70);
});

test('Korean copy is actually Korean and the privacy badge stays in English', () => {
  assert.match(TRANSLATIONS.ko['hero.title'], /[가-힣]/);
  assert.match(TRANSLATIONS.en['hero.title'], /[A-Za-z]/);
  assert.equal(TRANSLATIONS.ko['badge.private'], '100% in your browser — 0 upload');
  assert.equal(TRANSLATIONS.en['badge.private'], '100% in your browser — 0 upload');
});

test('honest disclosure about SynthID / AI labels is present in both languages', () => {
  for (const lang of LANGS) {
    assert.match(TRANSLATIONS[lang]['notice.notRemoved'], /SynthID/);
    assert.match(TRANSLATIONS[lang]['faq.a4'], /SynthID/);
    assert.match(TRANSLATIONS[lang]['notice.c2pa'], /C2PA/);
    assert.match(TRANSLATIONS[lang]['notice.keeps'], /ICC/);
  }
});

test('no real name, personal email or phone number in the copy', () => {
  const all = JSON.stringify(TRANSLATIONS);
  assert.equal(/JB Park/i.test(all), false);
  assert.equal(/[\w.+-]+@[\w-]+\.[\w.]+/.test(all), false);
});

test('t() interpolates variables and falls back safely', () => {
  assert.equal(t('ko', 'card.removed', { n: 3 }), '제거 3개');
  assert.equal(t('en', 'card.removed', { n: 3 }), 'Removed 3');
  assert.equal(t('en', 'card.size', { before: '1 KB', after: '2 KB' }), '1 KB → 2 KB');
  assert.equal(t('fr', 'actions.zip'), 'Download ZIP');
  assert.equal(t('en', 'no.such.key'), 'no.such.key');
  assert.equal(t('en', 'card.removed'), 'Removed {n}');
});

test('normalizeLang and detectLang choose query, then saved, then browser', () => {
  assert.equal(normalizeLang('ko-KR'), 'ko');
  assert.equal(normalizeLang('EN-us'), 'en');
  assert.equal(normalizeLang('fr'), '');
  assert.equal(normalizeLang(''), '');
  assert.equal(DEFAULT_LANG, 'en');
  assert.equal(detectLang({ query: 'en', saved: 'ko', browser: 'ko-KR' }), 'en');
  assert.equal(detectLang({ saved: 'ko', browser: 'en-US' }), 'ko');
  assert.equal(detectLang({ browser: 'ko-KR' }), 'ko');
  assert.equal(detectLang({ browser: 'de-DE' }), 'en');
  assert.equal(detectLang({}), 'en');
  assert.equal(hasKey('ko', 'hero.title'), true);
  assert.equal(hasKey('en', 'nope'), false);
});
