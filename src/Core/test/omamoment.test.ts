// What the phone shows first and which key glows (assets/omashu/omamoment.js, mockups 83 and 84).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../assets/omashu/omamoment.js';
const M = (globalThis as unknown as { OmaMoment: { create(): { glow: Record<string, boolean> }; first(s: object, seen?: number): string; step(m: object, s: object, page: string, busy?: boolean): string | null } }).OmaMoment;
const S = (o = {}) => ({ chat: true, ah: false, typing: false, unread: 0, point: null, level: 31, town: null, ...o });

test('opening: the page that fits the game', () => {
  assert.equal(M.first(S({ chat: false, ah: true })), 'now', 'WoW closed');
  assert.equal(M.first(S({ ah: true, unread: 2, town: 'Orgrimmar' })), 'mouse'); assert.equal(M.first(S({ typing: true })), 'mouse');
  assert.equal(M.first(S({ unread: 1, point: 'Reverence' })), 'whisper');
  assert.equal(M.first(S({ point: 'Reverence' }), 30), 'level'); assert.equal(M.first(S({ point: 'Reverence' }), 31), 'chat', 'the card takes over once a level');
  assert.equal(M.first(S({ town: 'Orgrimmar' })), 'now'); assert.equal(M.first(S()), 'chat');
});
test('already on a page: it stays and the key glows; only the auction house opens Mouse', () => {
  const m = M.create();
  assert.equal(M.step(m, S({ town: 'Orgrimmar' }), 'chat'), null); assert.deepEqual(m.glow, {}, 'the first look is where he already was');
  M.step(m, S(), 'chat');
  assert.equal(M.step(m, S({ town: 'Orgrimmar' }), 'chat'), null); assert.deepEqual(m.glow, { now: true });
  M.step(m, S({ town: 'Orgrimmar' }), 'now'); assert.deepEqual(m.glow, {}, 'opened: out');
  assert.equal(M.step(m, S({ ah: true }), 'chat', true), null, 'typing: never pulled away'); assert.deepEqual(m.glow, { pad: true });
  M.step(m, S(), 'chat'); assert.deepEqual(m.glow, {}, 'the auction house closed');
  assert.equal(M.step(m, S({ ah: true }), 'chat'), 'pad');
  M.step(m, S(), 'gold'); assert.equal(M.step(m, S({ typing: true }), 'gold'), null); assert.deepEqual(m.glow, { pad: true });
  assert.equal(M.step(m, S({ chat: false }), 'gold'), null); assert.deepEqual(m.glow, {});
});
