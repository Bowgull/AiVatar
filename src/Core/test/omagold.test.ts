// The Gold page's rules and the list that ticks itself (src/omagold.ts, mockup omashu/remote/85).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLIPS, flips, goldView, HERBS, readPrices, tickList } from '../src/omagold.ts';
import { cleanErrand, type Errand } from '../src/omahome.ts';

// the real rows of 12 Dec 2026 (US PvP Horde)
const file = readPrices({ v: 1, u: 1765560000, i: { 3369: [1777, 1200, 2364, 3233, 12], 3818: [3990, 675, 1294, 218, 12], 3821: [785, 690, 901, 2000, 12], 4234: [323, 200, 399, 6693, 12], 4235: [1207, 1138, 1666, 1455, 12], 7909: [1033, 1000, 1400, 626, 12], 13463: [9000, 9000, 9000, 900, 12] } })!;

test('the price file: copper rows in, junk refused', () => {
  assert.equal(file.items.get(3369)!.usual, 2364); assert.equal(file.at, 1765560000000);
  assert.equal(readPrices({ v: 2, u: 1, i: {} }), null); assert.equal(readPrices('x'), null);
  assert.equal(readPrices({ v: 1, u: 1, i: { x: [1, 2, 3, 4, 5], 5: ['a', 1, 1, 1, 1] } }), null);
});
test('pick and skin: only what his skill allows, dearest first, his own zone when it grows there', () => {
  const g = goldView({ file, money: 300000, skills: { Herbalism: 174, Skinning: 199 }, zone: 'Arathi Highlands', level: 31 });
  assert.deepEqual(g.pick.map(x => x.n), ['Fadeleaf', 'Grave Moss', 'Goldthorn'], 'no Dreamfoil at 174');
  assert.equal(g.pick[0].where, 'Arathi Highlands'); assert.equal(g.pick[1].net, Math.round(1777 * 20 * 0.95));
  assert.deepEqual(g.skin.map(x => x.n), ['Heavy Hide']);
  assert.deepEqual(g.goal, { n: 'Dual spec', need: 500000 });
  assert.deepEqual(goldView({ file, money: null, skills: {}, zone: '', level: 31 }).pick, [], 'skills unknown: nothing claimed');
  assert.equal(goldView({ file: null, money: 5, skills: { Herbalism: 300 }, zone: '', level: 31 }).at, null);
});
test('flips: 15 to 30% under usual, never more than a fifth of his gold in one item', () => {
  const f = flips(file, 300000);
  assert.deepEqual(f.map(x => x.n), ['Aquamarine', 'Heavy Leather']);
  assert.equal(f[0].c, 10); assert.equal(f[0].buy, 1033); assert.equal(f[0].sell, 1400);
  for (const x of flips(file, 20000)) assert.ok(x.buy * x.c <= 4000, x.n);
  assert.deepEqual(flips(file, 100), [], 'too poor: nothing');
  assert.ok(!FLIPS.some(x => HERBS.some(h => h.id === x.id)), 'herbs move with the raids: never flipped');
});

const E = (o: Partial<Errand>): Errand => ({ n: 'Grave Moss', kind: 'item', id: 3369, c: 20, done: false, ...o });
test('a line to buy ticks once he carries that many', () => {
  assert.equal(tickList([E({ c: 5 })], { 3369: 4 }, false), null);
  assert.equal(tickList([E({ c: 5 })], { 3369: 5 }, false)![0].done, true);
  assert.equal(tickList([E({ c: 5, held: true })], { 3369: 5 }, false), null, 'he unticked it himself: left alone');
});
test('gather: picked, then sold; only what leaves his bags at the auction house counts', () => {
  let l = [E({ act: 'gather', verb: 'Pick' })];
  assert.equal(tickList(l, { 3369: 12 }, false), null);
  l = tickList(l, { 3369: 20 }, false)!; assert.equal(l[0].got, 20); assert.equal(l[0].done, false);
  l = tickList(l, { 3369: 10 }, false)!; assert.equal(l[0].sold, 0, 'banked or mailed: not sold');
  l = tickList(l, { 3369: 20 }, false)!;
  l = tickList(l, { 3369: 5 }, true)!; assert.equal(l[0].sold, 15); assert.equal(l[0].done, false);
  l = tickList(l, {}, true)!; assert.equal(l[0].done, true);
});
test('flip: counts on top of what he already carried', () => {
  let l = tickList([E({ act: 'flip', c: 10 })], { 3369: 3 }, false)!; assert.equal(l[0].base, 3);
  assert.equal(tickList(l, { 3369: 10 }, true), null);
  l = tickList(l, { 3369: 13 }, true)!; assert.equal(l[0].got, 13);
  l = tickList(l, { 3369: 3 }, true)!; assert.equal(l[0].done, true);
});
test('a Gold line survives being saved', () => {
  const e = cleanErrand({ n: 'Aquamarine', kind: 'item', id: 7909, c: 10, act: 'flip', buy: 1033, sell: 1400, base: 2, held: true, x: 1 })!;
  assert.deepEqual([e.act, e.buy, e.sell, e.base, e.held, 'x' in e], ['flip', 1033, 1400, 2, true, false]);
  assert.equal(cleanErrand({ n: 'A', kind: 'item', id: 1, act: 'nope' })!.act, undefined);
});
