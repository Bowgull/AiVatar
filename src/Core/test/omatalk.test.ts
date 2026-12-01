// OmaHome's page side, loaded the way the phone loads it, with a fake Capacitor: the native bridge (keyboard, haptics,
// fast mouse, lock card, deep links), hold-to-talk with a fake OmaSpeech (partials, level, slide-left cancel, let go to
// send), and how /api/send's answer becomes the sent tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

for (const f of ['omanative.js', 'omatalk.js', 'flamering.js']) vm.runInThisContext(readFileSync(path.join(import.meta.dirname, '..', 'assets', 'omashu', f), 'utf8'));
const G = globalThis as any;
const N = G.OmaNative, T = G.OmaTalk;

function fakeCap() {
  const calls: unknown[][] = [], ls: Record<string, ((e?: any) => void)[]> = {};
  const plugin = (name: string, extra: Record<string, unknown> = {}) => new Proxy({ ...extra }, { get: (o: any, k: string) => k in o ? o[k] : (...a: unknown[]) => { calls.push([name, k, ...a]); return Promise.resolve({ ok: true }); } });
  const Keyboard = plugin('Keyboard', { addListener: (ev: string, fn: any) => { (ls['kb:' + ev] ??= []).push(fn); return { remove() {} }; } });
  const OmaApp = plugin('OmaApp', { addListener: (ev: string, fn: any) => { (ls['app:' + ev] ??= []).push(fn); return { remove() {} }; } });
  const win = { Capacitor: { isNativePlatform: () => true, Plugins: { Keyboard, Haptics: plugin('Haptics'), OmaMouse: plugin('OmaMouse'), OmaApp, OmaSpeech: plugin('OmaSpeech') } }, navigator: {} };
  return { win, calls, fire: (k: string, e?: unknown) => (ls[k] ?? []).forEach(f => f(e)) };
}

test('Safari: no Capacitor, nothing native; buzz falls back to vibrate; no keyboard hook', () => {
  const v: unknown[] = [];
  const b = N.create({ navigator: { vibrate: (x: unknown) => v.push(x) } });
  assert.equal(b.native, false); assert.equal(b.speech, null); assert.equal(b.keyboard(() => {}), false);
  assert.equal(b.buzz('tap'), null); assert.deepEqual(v, [8]);
  assert.equal(b.move(1, 1, 0, 0), false, 'no fast lane: /api/mv stays');
});

test('the app: keyboard resize none + scroll off, the height comes through; haptics patterns told apart', async () => {
  const f = fakeCap(), b = N.create(f.win), seen: number[] = [];
  assert.equal(b.native, true);
  assert.equal(b.keyboard((h: number) => seen.push(h)), true);
  assert.deepEqual(f.calls.filter(c => c[0] === 'Keyboard').map(c => c[1]), ['setResizeMode', 'setScroll', 'setAccessoryBarVisible']);
  assert.deepEqual(f.calls[0][2], { mode: 'none' }); assert.deepEqual(f.calls[1][2], { isDisabled: true });
  f.fire('kb:keyboardWillShow', { keyboardHeight: 336.4 }); f.fire('kb:keyboardWillHide');
  assert.deepEqual(seen, [336, 0]);
  const pats = ['tap', 'whisper', 'danger', 'sale'].map(k => JSON.stringify(N.PATTERNS[k]));
  assert.equal(new Set(pats).size, 4, 'each pattern is different');
  b.buzz('whisper'); await new Promise(r => setTimeout(r, 250));
  assert.deepEqual(f.calls.filter(c => c[0] === 'Haptics').map(c => c[1]), ['impact', 'impact']);
});

test('fast mouse: configured from Aang, moves go through OmaMouse; the lock card follows WoW; deep links parse', async () => {
  const f = fakeCap(), b = N.create(f.win);
  assert.equal(await b.configureMouse({ host: 'laptop', port: 47801, key: 'k' }), true);
  assert.equal(b.move(7, 1, 2.5, -1), true);
  assert.deepEqual(f.calls.find(c => c[1] === 'move')!.slice(2), [{ s: 7, n: 1, x: 2.5, y: -1 }]);
  b.live(true); b.live(true); b.live(false);
  assert.deepEqual(f.calls.filter(c => c[1] === 'live').map(c => (c[2] as any).on), [true, false], 'told only on change');
  assert.deepEqual(N.parsePath('talk'), { talk: true });
  assert.deepEqual(N.parsePath('omahome://chat/whisper/Tavi%20Ember'), { chat: { kind: 'whisper', name: 'Tavi Ember' } });
  assert.deepEqual(N.parsePath('chat/guild'), { chat: { kind: 'guild', name: '' } });
  assert.equal(N.parsePath('chat/whisper'), null); assert.equal(N.parsePath('chat/trade/x'), null); assert.equal(N.parsePath(''), null);
  assert.equal(N.convoOf({ kind: 'whisper', name: 'Tavi Ember' }), 'w:Tavi Ember'); assert.equal(N.convoOf({ kind: 'say', name: '' }), 'all');
  const opened: unknown[] = []; let resumed = 0;
  b.onApp((p: unknown) => opened.push(p), () => resumed++);
  f.fire('app:open', { path: 'chat/party' }); f.fire('app:resume');
  assert.deepEqual(opened, [{ chat: { kind: 'party', name: '' } }]); assert.equal(resumed, 1);
});

test('voice level: -50..-12 dB to 0..1 with ^0.7; the envelope rises fast and settles slowly', () => {
  assert.equal(T.level(-60), 0); assert.equal(T.level(-12), 1); assert.equal(T.level(0), 1);
  assert.ok(Math.abs(T.level(-31) - Math.pow(0.5, 0.7)) < 1e-9);
  const e = T.envelope(); e.step(1, 0.05); const up = e.v; assert.ok(up > 0.6, 'one attack time: most of the way');
  e.step(1, 1); e.step(0, 0.05); assert.ok(e.v > 0.8, 'release is slower');
});

test('sent states: only a real ok is a tick; refused, busy, asleep and no answer are ash', () => {
  assert.equal(T.sentState({ ok: true, status: 200, j: { ok: true } }), 'sent');
  assert.equal(T.sentState({ ok: false, status: 409, j: { ok: false, why: 'busy' } }), 'failed');
  assert.equal(T.sentState({ ok: false, status: 400, j: { why: 'refused' } }), 'failed');
  assert.equal(T.sentState({ ok: false, status: 0, j: {} }), 'failed');
  assert.equal(T.sentState(null), 'failed');
});

function fakeSpeech(final = 'on my way grabbing my axe') {
  const ls: Record<string, ((e: any) => void)[]> = {}, calls: string[] = [];
  return {
    calls, emit: (ev: string, e: unknown) => (ls[ev] ?? []).forEach(f => f(e)),
    addListener: (ev: string, fn: any) => { (ls[ev] ??= []).push(fn); return { remove: () => { ls[ev] = ls[ev].filter(x => x !== fn); } }; },
    prepare: async () => { calls.push('prepare'); }, start: async () => { calls.push('start'); },
    stop: async () => { calls.push('stop'); return { text: final, ms: 300 }; }, cancel: async () => { calls.push('cancel'); },
  };
}

test('hold to talk: prepare then start on touch down, live words, level, let go -> stop -> corrected -> one send', async () => {
  const sp = fakeSpeech(), parts: string[] = [], levels: number[] = [], sent: string[] = [], ends: any[] = [];
  const h = T.hold({ speech: sp, correct: (t: string) => ({ text: t.replace('on my way', 'omw'), raw: t }), send: async (t: string) => { sent.push(t); },
    onPartial: (t: string) => parts.push(t), onLevel: (v: number) => levels.push(v), onEnd: (e: unknown) => ends.push(e) });
  assert.equal(await h.down(200), true);
  assert.deepEqual(sp.calls, ['prepare', 'start']);
  sp.emit('partial', { text: 'on my' }); sp.emit('partial', { text: 'on my way grabbing' }); sp.emit('level', { db: -31 });
  assert.deepEqual(parts, ['on my', 'on my way grabbing']); assert.equal(levels.length, 1);
  h.move(180); assert.equal(h.armed, false, 'a small slide is not a cancel');
  await h.up();
  assert.deepEqual(sp.calls, ['prepare', 'start', 'stop']);
  assert.deepEqual(sent, ['omw grabbing my axe']);
  assert.equal(ends[0].state, 'said'); assert.equal(ends[0].raw, 'on my way grabbing my axe');
  sp.emit('partial', { text: 'late' }); assert.equal(parts.length, 2, 'listeners removed after the hold');
});

test('hold to talk: slide left onto the cancel spot -> cancel, nothing sent; back off it -> sends again', async () => {
  const sp = fakeSpeech(), sent: string[] = [], arms: boolean[] = [], ends: any[] = [];
  const h = T.hold({ speech: sp, send: async (t: string) => { sent.push(t); }, onArm: (a: boolean) => arms.push(a), onEnd: (e: unknown) => ends.push(e) });
  await h.down(300);
  sp.emit('partial', { text: 'omw grabbing my axe first' });
  h.move(300 - T.CANCEL_DX - 1); assert.equal(h.armed, true);
  await h.up();
  assert.equal(sent.length, 0, 'nothing sent'); assert.ok(sp.calls.includes('cancel')); assert.ok(!sp.calls.includes('stop'));
  assert.equal(ends[0].state, 'cancelled'); assert.equal(ends[0].text, 'omw grabbing my axe first');
  const h2 = T.hold({ speech: fakeSpeech('hi'), send: async (t: string) => { sent.push(t); }, onArm: (a: boolean) => arms.push(a) });
  await h2.down(300); h2.move(100); h2.move(290); await h2.up();
  assert.deepEqual(sent, ['hi']); assert.deepEqual(arms, [true, true, false]);
});

test('hold to talk: nothing heard sends nothing; a let-go before the mic is ready cancels', async () => {
  const sent: string[] = [], ends: any[] = [];
  const h = T.hold({ speech: fakeSpeech(''), send: async (t: string) => { sent.push(t); }, onEnd: (e: unknown) => ends.push(e) });
  await h.down(0); await h.up();
  assert.equal(sent.length, 0, 'nothing sent'); assert.equal(ends[0].state, 'empty');
  const slow = { ...fakeSpeech('x'), prepare: () => new Promise(r => setTimeout(r, 50)) };
  const h2 = T.hold({ speech: slow, send: async (t: string) => { sent.push(t); }, onEnd: (e: unknown) => ends.push(e) });
  const d = h2.down(0); await h2.up(); await d;
  assert.deepEqual(sent, []); assert.equal(ends[1].state, 'empty');
});

test('the mic and the sent icons draw from the approved pixel rows', () => {
  const svg = G.FlameRing.micSvg(4);
  assert.match(svg, /width="96" height="92"/);
  assert.match(svg, /#b3342a/, 'the red body');
});
