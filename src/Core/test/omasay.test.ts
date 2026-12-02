// OmaHome's "Say it" (omahome PLAN.md "Voice", 2026-12-01), loaded the way the phone loads it: the long press, the
// word under the finger, the sound-it-out spelling, the sourced label, and the voice (a fake speechSynthesis). Also the
// page's wiring, read from remote.html: Say it never reaches the fire or hold-to-talk, and the flame ring's spacing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ASSETS = path.join(import.meta.dirname, '..', 'assets', 'omashu');
vm.runInThisContext(readFileSync(path.join(ASSETS, 'omasay.js'), 'utf8'));
const S = (globalThis as any).OmaSay;
const PAGE = readFileSync(path.join(ASSETS, 'remote.html'), 'utf8');

function clock() {
  let now = 0, id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms: number) => { timers.set(++id, { at: now + ms, fn }); return id; },
    clearTimeout: (k: number) => { timers.delete(k); },
    tick(ms: number) { now += ms; for (const [k, t] of [...timers]) if (t.at <= now) { timers.delete(k); t.fn(); } },
  };
}

test('sound it out: syllables split the usual way; short words stay whole; several words stay several', () => {
  const cases: Record<string, string> = {
    Orgrimmar: 'or-grim-mar', Undercity: 'un-der-ci-ty', Durotar: 'du-ro-tar', Mulgore: 'mul-gore', Silverpine: 'sil-ver-pine',
    Stormwind: 'storm-wind', 'Tirisfal Glades': 'ti-ris-fal glades', 'Thunder Bluff': 'thun-der bluff', Thrall: 'thrall', omw: 'omw',
    Kalimdor: 'ka-lim-dor', Shadowfang: 'sha-dow-fang',
  };
  for (const [w, want] of Object.entries(cases)) assert.equal(S.soundOut(w), want, w);
  assert.equal(S.soundOut(''), '');
});

test('words: each word and where it starts; the word at an index; apostrophes stay inside a word', () => {
  assert.deepEqual(S.words('omw, grabbing my axe’s'), [{ w: 'omw', i: 0 }, { w: 'grabbing', i: 5 }, { w: 'my', i: 14 }, { w: 'axe’s', i: 17 }]);
  assert.equal(S.wordAt('meet me in Orgrimmar!', 13), 'Orgrimmar');
  assert.equal(S.wordAt('meet me in Orgrimmar!', 7), null, 'a space');
  assert.equal(S.wordAt('', 0), null);
});

test('info: "how it\'s usually said" only for a word the list gives a source for; everything else is a plain guess', () => {
  const sourced = [['Orgrimmar', 'OR-grim-mar']];
  assert.deepEqual(S.info('orgrimmar', sourced), { word: 'orgrimmar', spelling: 'OR-grim-mar', sourced: true });
  assert.deepEqual(S.info('Undercity', sourced), { word: 'Undercity', spelling: 'un-der-ci-ty', sourced: false });
  assert.deepEqual(S.info('Undercity', undefined), { word: 'Undercity', spelling: 'un-der-ci-ty', sourced: false });
  assert.equal(S.info('  ', sourced), null);
});

test('long press: fires after 500 ms held still; a move past 10 px (a scroll) or an early lift is a normal touch', () => {
  const c = clock(), fired: number[][] = [];
  const p = S.press({ onFire: (x: number, y: number) => fired.push([x, y]), setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  p.down(100, 200); c.tick(499); assert.deepEqual(fired, []);
  c.tick(1); assert.deepEqual(fired, [[100, 200]]);
  assert.equal(p.up(), true, 'the lift after a hold says so (the page swallows its tap)');
  p.down(100, 200); c.tick(200); assert.equal(p.up(), false); c.tick(1000); assert.equal(fired.length, 1, 'lifted early: nothing');
  p.down(100, 200); p.move(104, 206); c.tick(500); assert.equal(fired.length, 2, 'a small wobble still counts');
  p.up();
  p.down(100, 200); p.move(100, 215); c.tick(1000); assert.equal(fired.length, 2, 'a scroll is not a hold');
  p.down(100, 200); p.cancel(); c.tick(1000); assert.equal(fired.length, 2, 'iPhone took the touch');
});

test('say: one utterance, anything earlier cut off; no voice on the page = false, never a throw', () => {
  const calls: string[] = [];
  class U { text: string; lang = ''; rate = 1; constructor(t: string) { this.text = t; } }
  const win = { speechSynthesis: { cancel: () => calls.push('cancel'), speak: (u: U) => calls.push(`speak ${u.text} ${u.lang} ${u.rate}`) }, SpeechSynthesisUtterance: U };
  assert.equal(S.say('Orgrimmar', win), true);
  assert.deepEqual(calls, ['cancel', 'speak Orgrimmar en-US 0.9']);
  assert.equal(S.say('Orgrimmar', {}), false);
  assert.equal(S.say('', win), false);
});

test('page wiring: loaded and served; a hold swallows its tap; never touches the fire or hold-to-talk', () => {
  assert.match(PAGE, /<script src="\/omasay\.js"><\/script>/);
  assert.match(readFileSync(path.join(import.meta.dirname, '..', 'src', 'omashuremote.ts'), 'utf8'), /'\/omasay\.js'[,\]]/);
  const sayFns = PAGE.slice(PAGE.indexOf('const SAYQ='), PAGE.indexOf('// ---------- say it, send it'));
  assert.ok(sayFns.length > 200);
  assert.doesNotMatch(sayFns, /FireGate|startTalk|OmaTalk|\/api\/(wake|sleep|send|use)/, 'Say it only speaks and shows');
  assert.match(sayFns, /if\(talk\)return/, 'nothing is said while he is talking');
  assert.match(PAGE, /sayOn\(logEl,logWord\)/, 'chat words');
  assert.match(PAGE, /querySelectorAll\('\.it'\)\.forEach\(e=>sayOn\(/, 'errand rows');
  assert.match(PAGE, /querySelectorAll\('\.bs'\)\.forEach\(e=>sayOn\(/, 'bag slots: a hold says it, never uses it');
  assert.match(PAGE, /how it’s usually said/);
  assert.match(sayFns, /if\(I\.sourced\)/, 'the label only with a source');
});

test('calm talk (sheet 76): one flat 64 pt mic key, a 236 px listening panel with 48 pt ✕ and ✓, no buzz while listening', () => {
  const css = (re: RegExp) => { const m = re.exec(PAGE); assert.ok(m, String(re)); return m![1]; };
  assert.equal(css(/\.cwrap \.plainmic\{width:(\d+)px;height:64px/), '64');
  assert.match(PAGE, /\.cwrap \.plainmic\{[^}]*background:#e8a940;box-shadow:0 0 0 1px #6a3e10/);
  assert.equal(css(/\.wh \.cwrap \.talk2\.on\{height:(\d+)px\}/), '236');
  assert.match(PAGE, /\.cwrap \.listen \.x,\.cwrap \.listen \.ok\{[^}]*width:48px;height:48px/);
  const talkFns = PAGE.slice(PAGE.indexOf('function startTalk('), PAGE.indexOf('// the waveform:'));
  assert.ok(talkFns.length > 200);
  assert.doesNotMatch(talkFns, /buzz\('tap'\)/, 'no haptics while listening');
  assert.match(PAGE, /function sendLine\([^]*?NB\.buzz\('tap'\)/, 'a light tap on send');
  assert.match(PAGE, /if\(st==='failed'&&was==='sending'\)NB\.buzz\('error'\)/, 'an error buzz when it fails');
});
