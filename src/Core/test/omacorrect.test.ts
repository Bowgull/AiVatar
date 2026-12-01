// OmaHome's correction step (assets/omashu/omacorrect.js), loaded the way the phone loads it: spelled-out letters,
// the phrase map, WoW's own words and chat names by spelling and by sound. Plain English is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DEFAULT_WORDS } from '../src/omahome.ts';

vm.runInThisContext(readFileSync(path.join(import.meta.dirname, '..', 'assets', 'omashu', 'omacorrect.js'), 'utf8'));
const C = (globalThis as { OmaCorrect?: any }).OmaCorrect!;
const words = {
  ...DEFAULT_WORDS,
  map: [...DEFAULT_WORDS.map, ['l f g', 'LFG'], ['l f m', 'LFM'], ['w t s', 'WTS'], ['x r s', 'XRs'], ['b r b', 'brb']],
  phrases: ['Orgrimmar', 'Ragefire Chasm', 'Ragefire', 'Linen Cloth', 'Linen Bandage', 'Undercity', 'Silverpine Forest', 'Tirisfal Glades'],
};
const fix = (s: string, names?: string[]) => C.create(words).correct(s, { names }).text;

test('the phrase map: whole words, any case, longest first; the raw text is kept for undo', () => {
  const r = C.create(words).correct('Looking for group ragefire chasm, thank you');
  assert.equal(r.text, 'LFG RFC, ty', 'the map shortens the dungeon');
  assert.equal(r.raw, 'Looking for group ragefire chasm, thank you');
  assert.ok(r.changes.some((c: string[]) => c[1] === 'LFG'));
  assert.equal(fix('on my way grabbing my axe first'), 'omw grabbing my axe first');
  assert.equal(fix('can you invite me'), 'can you inv');
  assert.equal(fix('invitation'), 'invitation', 'never inside a word');
});

test('spelled-out letters: runs of letter names become the abbreviation; a lone "you" or "see" stays', () => {
  assert.equal(fix('el eff em two more for ragefire'), 'LFM two more for Ragefire');
  assert.equal(fix('L F G'), 'LFG');
  assert.equal(fix('see you later'), 'see you later');
  assert.equal(fix('double you tee ess linen cloth'), 'WTS Linen Cloth');
  assert.equal(fix('x y z'), 'XYZ', 'unknown runs: capitals joined');
  assert.equal(fix('ex are ess for the run'), 'XRs for the run');
  assert.equal(fix('why are you here'), 'why are you here');
  assert.equal(fix('b r b'), 'brb');
});

test('WoW words and chat names: exact spelling fixed, close sounds found, plain words never shortened or changed', () => {
  assert.equal(fix('ty tavvy ember', ['Tavi Ember', 'Morrowyn Ash']), 'ty Tavi Ember');
  assert.equal(fix('meet you in org rim are'), 'meet you in Orgrimmar');
  assert.equal(fix('meet you in orgrimmar please'), 'meet you in Orgrimmar please');
  assert.equal(fix('need some help with the quest'), 'need some help with the quest');
  assert.equal(fix('wts linen cloth'), 'WTS Linen Cloth', 'hints keep their own spelling');
  assert.equal(fix(''), '');
});

test('Double Metaphone keys: sound-alikes share a key', () => {
  const k = C.doubleMetaphone;
  assert.equal(k('Orgrimmar')[0], k('org rim are')[0]);
  assert.equal(k('Tavi Ember')[0], k('tavvy ember')[0]);
  assert.notEqual(k('Undercity')[0], k('Orgrimmar')[0]);
  assert.deepEqual(k(''), ['', '']);
});

test('Talk to add: "buy 20 linen" is a quantity and a search', () => {
  assert.deepEqual(C.errandWords('buy 20 linen'), { qty: 20, q: 'linen', buy: true });
  assert.deepEqual(C.errandWords('learn first aid'), { qty: 1, q: 'learn first aid', buy: false });
  assert.deepEqual(C.errandWords('get mageweave.'), { qty: 1, q: 'mageweave', buy: true });
});

test('the real word file, when it is on this Mac: 40,000 phrases index without trouble', () => {
  const f = path.join(process.env.HOME ?? '', 'Library', 'Application Support', 'Aang', 'omahome-words.json');
  let j: any; try { j = JSON.parse(readFileSync(f, 'utf8')); } catch { return; }
  const c = C.create(j); const t0 = performance.now(); c.warm(); const ms = performance.now() - t0;
  assert.ok(ms < 5000, `index took ${ms} ms`);
  assert.equal(c.correct('L F G for ragefire chasm').text, 'LFG for Ragefire Chasm');
  assert.equal(c.correct('see you later').text, 'see you later');
});
