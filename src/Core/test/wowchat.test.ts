// The WoW home's chat list (sheet omashu/remote/28 C): assets/omashu/wowchat.js, loaded the way the phone loads it.
// Grouping into rows, unread counts, the NEW/QUIET split, the swipe order and where a reply goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parseChatLine, buildLine } from '../src/omashu.ts';

vm.runInThisContext(readFileSync(path.join(import.meta.dirname, '..', 'assets', 'omashu', 'wowchat.js'), 'utf8'));
const C = (globalThis as { WowChat?: any }).WowChat!;
type Row = { id: string; u: number; last: { seq: number } | null; kind: string; name: string };
const L = (seq: number, raw: string) => parseChatLine(`11/27 16:${String(10 + seq).padStart(2, '0')}:00.000  ${raw}`, seq)!;
const BASE = [
  L(1, '[1. General - Tirisfal Glades] Rowman Vonshlitz: If she smokes she pokes'),
  L(2, 'Ferathiel Mavelock whispers: pst for ginv :)'),
  L(3, '[3. LocalDefense - Tirisfal Glades] The Bulwark is under attack!'),
  L(4, '[Guild] Bujuju Banton: anyone got linen?'),
  L(5, '[Party] Nox Xerius: ready?'),
  L(6, '[4. LookingForGroup] Renga Tombkeeper: LF TANK ROL GTG!'),
  L(7, 'Hadrik whispers: hi'),
  L(8, 'To Hadrik: hey'),
  L(9, 'Bunji says: hello'),
];
const ids = (rs: Row[]) => rs.map(r => r.id);
const counts = (rs: Row[]) => rs.map(r => [r.id, r.u]);

test('grouping: every line lands in its own row, short channel names', () => {
  assert.deepEqual(BASE.map(l => C.chanOf(l)), ['gen', 'w:Ferathiel Mavelock', 'def', 'guild', 'party', 'lfg', 'w:Hadrik', 'w:Hadrik', null]);
  assert.equal(C.chanOf(L(20, '[Officer] Bujuju Banton: psst')), 'guild', 'officer reads with Guild');
  assert.equal(C.chanOf(L(21, '[Raid] Nox Xerius: pull')), 'party', 'raid reads with Party');
  assert.equal(C.chanOf(L(22, '[2. Trade - City] Seller: wts linen')), 'trade');
  assert.deepEqual([C.tagOf(BASE[2]), C.tagOf(BASE[5]), C.tagOf(BASE[0]), C.tagOf(BASE[3])], ['Defense', 'LFG', 'General', 'Guild']);
  assert.ok(C.inChan(BASE[8], 'all') && !C.inChan(BASE[8], 'gen'), 'Say lines live in Everything only');
});

test('list: Everything on top, NEW then QUIET, whispers one row per person, newest first', () => {
  const seen = C.initSeen(BASE, 1);   // Aang says one whisper is unread
  const R = C.rows(BASE, seen, 'Bunji');
  assert.equal(R.all.id, 'all');
  assert.deepEqual(counts(R.fresh), [['w:Hadrik', 1]]);
  assert.deepEqual(ids(R.quiet), ['w:Ferathiel Mavelock', 'guild', 'party', 'def', 'gen', 'lfg', 'trade']);
  assert.equal(R.quiet.find((r: Row) => r.id === 'trade').last, null, 'nobody spoke in Trade');
  assert.equal(R.quiet.find((r: Row) => r.id === 'w:Ferathiel Mavelock').name, 'Ferathiel Mavelock');
  // at most six whisper rows, the newest person first
  const many = [...BASE, ...['Aa', 'Bb', 'Cc', 'Dd', 'Ee', 'Ff'].map((n, i) => L(30 + i, `${n} whispers: yo`))];
  const all = C.rows(many, C.initSeen(many, 0), 'Bunji').quiet;
  assert.equal(all.filter((r: Row) => r.kind === 'whisper').length, 6);
  assert.equal(all[0].id, 'w:Ff');
});

test('unread: new lines count where they belong, never your own, and reading clears them', () => {
  const seen = C.initSeen(BASE, 0);
  assert.equal(C.rows(BASE, seen, 'Bunji').fresh.length, 0, 'a fresh session starts read');
  const more = [...BASE, L(10, '[Guild] Morrowyn: grats'), L(11, '[Guild] Bunji: ty'), L(12, '[3. LocalDefense - Tirisfal Glades] Crypto Exchange: alliance at sm'),
    L(13, 'Ferathiel Mavelock whispers: ?'), L(14, 'To Ferathiel Mavelock: no thanks'), L(15, '[Guild] Morrowyn: gz again')];
  assert.deepEqual(counts(C.rows(more, seen, 'Bunji').fresh), [['w:Ferathiel Mavelock', 1], ['guild', 2], ['def', 1]]);
  assert.equal(C.unread(more, 'w:Ferathiel Mavelock', seen, 'Bunji'), 1, 'what you whisper back is never unread');
  seen.guild = 15;
  assert.ok(!C.rows(more, seen, 'Bunji').fresh.some((r: Row) => r.id === 'guild'));
});

test('swipe order: the busy rows, as the list shows them', () => {
  const seen = C.initSeen(BASE, 0);
  const more = [...BASE, L(10, '[Party] Nox Xerius: go'), L(11, 'Hadrik whispers: there?'), L(12, '[1. General - Tirisfal Glades] Rowman Vonshlitz: lol'), L(13, '[Guild] Morrowyn: grats')];
  assert.deepEqual(C.busyOrder(C.rows(more, seen, 'Bunji')), ['w:Hadrik', 'guild', 'party', 'gen'], 'whispers first, then the channels in list order');
  assert.deepEqual(C.busyOrder(C.rows(BASE, seen, 'Bunji')), [], 'nothing busy: nothing to swipe to');
});

test('swipe order while reading: the open one stays, the order holds, newly busy ones join at the end', () => {
  assert.deepEqual(C.swipeOrder([], ['w:Hadrik', 'guild'], 'gen'), ['gen', 'w:Hadrik', 'guild'], 'a quiet channel opened from the list can still swipe on');
  assert.deepEqual(C.swipeOrder(['w:Hadrik', 'guild'], ['guild', 'def'], 'w:Hadrik'), ['w:Hadrik', 'guild', 'def'], 'read ones stay put, Defense joins');
  assert.deepEqual(C.swipeOrder(['guild'], [], 'guild'), ['guild'], 'alone: no dots');
});

test('reply goes to the channel being read; Everything goes to Say', () => {
  assert.deepEqual(C.replyTo('all', BASE, {}), { to: 'say' });
  assert.deepEqual(C.replyTo('w:Hadrik', BASE, {}), { to: 'whisper', name: 'Hadrik' });
  assert.deepEqual(C.replyTo('guild', BASE, {}), { to: 'guild' });
  assert.deepEqual(C.replyTo('party', BASE, {}), { to: 'party' });
  assert.deepEqual(C.replyTo('def', BASE, {}), { to: 'channel', num: 3 });
  assert.deepEqual(C.replyTo('lfg', BASE, {}), { to: 'channel', num: 4 });
  assert.deepEqual(C.replyTo('gen', BASE, {}), { to: 'channel', num: 1 });
  assert.deepEqual(C.replyTo('trade', BASE, { 2: 'Trade' }), { to: 'channel', num: 2 });
  assert.deepEqual(C.replyTo('trade', [], { 5: 'Trade - City' }), { to: 'channel', num: 5 }, 'from the channels WoW named');
  assert.deepEqual(C.replyTo('trade', [], {}), { to: 'channel', num: 2 }, 'nobody used it yet: its usual number');
  assert.equal(C.hint('all'), 'Say something…'); assert.equal(C.hint('w:Ferathiel Mavelock'), 'Whisper Ferathiel…'); assert.equal(C.hint('def'), 'Message Defense…');
  assert.equal(C.info('def').name, 'Defense'); assert.equal(C.info('w:Hadrik').sub, 'whisper');
  for (const id of ['all', 'w:Hadrik Stone', 'guild', 'party', 'def', 'gen', 'lfg', 'trade']) assert.ok(buildLine({ ...C.replyTo(id, BASE, {}), text: 'hi' }), id);
});

test('your own lines: Forever shows your full name, the game knows the first (Joshua 2026-11-28, his Party line drawn as someone else\'s)', () => {
  assert.equal(C.isMe('Bunji Guardian', 'Bunji'), true);
  assert.equal(C.isMe('Bunji Guardian-Forever', 'Bunji'), true);
  assert.equal(C.isMe('Bunji', 'Bunji'), true);
  assert.equal(C.isMe('Bunjiro Ash', 'Bunji'), false);
  assert.equal(C.isMe('Morrowyn Ash', 'Bunji'), false);
  assert.equal(C.isMe('Bunji Guardian', ''), false);
});

// ---- the tabs (sheet 73 option A, look sheet 74, decided 2026-12-01) ----
test('tabs: fixed order All · Whispers · Guild · Party · Trade · General · Defense · LFG; empty channels tucked away', () => {
  const seen = C.initSeen(BASE, 0);
  const t = C.tabs(BASE, seen, 'Bunji', {});
  assert.deepEqual(t.map((x: { id: string }) => x.id), ['all', 'whispers', 'guild', 'party', 'gen', 'def', 'lfg'], 'nobody spoke in Trade: no Trade tab');
  assert.deepEqual(C.tabs([], {}, 'Bunji', {}).map((x: { id: string }) => x.id), ['all', 'whispers'], 'All and Whispers are always there');
  assert.ok(C.tabs(BASE, seen, 'Bunji', { view: 'trade' }).some((x: { id: string }) => x.id === 'trade'), 'the open one shows even when empty');
  assert.equal(C.tabs(BASE, seen, 'Bunji', {})[0].name, 'All');
  assert.equal(C.tabOf('w:Hadrik'), 'whispers'); assert.equal(C.tabOf('list'), 'whispers'); assert.equal(C.tabOf('guild'), 'guild');
});

test('tabs: unread per tab, whispers summed over people, the open chat and All never count', () => {
  const seen = C.initSeen(BASE, 0);
  const more = [...BASE, L(10, '[Guild] Morrowyn: grats'), L(11, '[Guild] Morrowyn: again'), L(12, 'Hadrik whispers: there?'), L(13, 'Ana whispers: yo'), L(14, '[Guild] Bunji: ty')];
  const u = (o: object) => Object.fromEntries(C.tabs(more, seen, 'Bunji', o).map((x: { id: string; u: number }) => [x.id, x.u]));
  assert.deepEqual(u({}), { all: 0, whispers: 2, guild: 2, party: 0, gen: 0, def: 0, lfg: 0 });
  assert.equal(u({ view: 'guild' }).guild, 0, 'the chat on screen is being read');
  assert.equal(u({ view: 'w:Hadrik' }).whispers, 1);
  assert.equal(u({ inbox: { Ana: 3 } }).whispers, 3, "Aang's inbox is the truth for whispers when the page has it");
});

test('whispers list: one row per person, newest first; level, zone and the light only from the guild list', () => {
  const lines = [...BASE, L(10, 'Morrowyn Ash whispers: you around?')];
  lines[lines.length - 1].cls = 'MAGE';
  const p = C.people(lines, C.initSeen(lines, 1), 'Bunji', { guild: [{ name: 'Morrowyn Ash', level: 14, cls: 'MAGE', zone: 'Silverpine Forest' }] });
  assert.deepEqual(p.map((r: { id: string }) => r.id), ['w:Morrowyn Ash', 'w:Hadrik', 'w:Ferathiel Mavelock']);
  assert.deepEqual([p[0].cls, p[0].level, p[0].zone, p[0].online, p[0].u], ['MAGE', 14, 'Silverpine Forest', true, 1]);
  assert.deepEqual([p[1].cls, p[1].level, p[1].zone, p[1].online], [null, null, null, false], 'a stranger: nothing invented');
  assert.equal(p[1].last.kind, 'whisper-out', 'the last line can be yours ("You: …")');
  assert.equal(C.people(BASE, {}, 'Bunji', { view: 'w:Nobody' })[0].id, 'w:Nobody', 'a person opened from a link shows even with no lines yet');
});

test('next unread: the first chat after the one on screen with something new; a person goes straight to their thread', () => {
  const seen = C.initSeen(BASE, 0);
  const more = [...BASE, L(10, '[2. Trade - City] Seller: wts linen'), L(11, '[2. Trade - City] Seller: cheap'), L(12, 'Hadrik whispers: there?')];
  const strip = C.tabs(more, seen, 'Bunji', { view: 'guild' }), ppl = C.people(more, seen, 'Bunji', {});
  assert.deepEqual(C.nextUnread(strip, ppl, 'guild'), { id: 'trade', tab: 'trade', name: 'Trade', n: 2 });
  assert.deepEqual(C.nextUnread(C.tabs(more, seen, 'Bunji', { view: 'trade' }), ppl, 'trade'), { id: 'w:Hadrik', tab: 'whispers', name: 'Hadrik', n: 1 }, 'wraps round to Whispers');
  assert.equal(C.nextUnread(C.tabs(BASE, seen, 'Bunji', {}), C.people(BASE, seen, 'Bunji', {}), 'all'), null, 'nothing new: no button');
});

test('NEW line: the first unread line of a chat, never your own; swipe neighbours stop at the ends', () => {
  const seen = C.initSeen(BASE, 0);
  const more = [...BASE, L(10, '[Guild] Bunji: hi'), L(11, '[Guild] Morrowyn: grats'), L(12, '[Guild] Morrowyn: again')];
  assert.equal(C.firstUnread(more, 'guild', seen, 'Bunji'), 11);
  assert.equal(C.firstUnread(BASE, 'guild', seen, 'Bunji'), 0);
  const strip = C.tabs(BASE, seen, 'Bunji', {});
  assert.deepEqual(C.neighbours(strip, 'all'), { prev: null, next: 'whispers' });
  assert.deepEqual(C.neighbours(strip, 'w:Hadrik'), { prev: 'all', next: 'guild' });
  assert.deepEqual(C.neighbours(strip, 'lfg'), { prev: 'def', next: null });
  assert.deepEqual([C.toName('all'), C.toName('w:Fox Glox'), C.toName('gen')], ['Say', 'Fox Glox', 'General']);
});

test('tab icons (sheet 74): every tab icon is in gameicons.js, which the page loads and the remote serves', () => {
  const dir = path.join(import.meta.dirname, '..', 'assets', 'omashu');
  const box: { window: { GI?: Record<string, string> } } = { window: {} };
  vm.runInNewContext(readFileSync(path.join(dir, 'gameicons.js'), 'utf8'), box);
  const GI = box.window.GI!;
  for (const t of C.TABS) assert.match(GI[t.icon] ?? '', /^M/, t.icon);
  for (const n of ['microphone', 'paper-plane']) assert.ok(GI[n], n);
  assert.match(readFileSync(path.join(dir, 'remote.html'), 'utf8'), /<script src="\/gameicons\.js"><\/script>/);
  assert.match(readFileSync(path.join(import.meta.dirname, '..', 'src', 'omashuremote.ts'), 'utf8'), /'\/gameicons\.js'\]/);
});
