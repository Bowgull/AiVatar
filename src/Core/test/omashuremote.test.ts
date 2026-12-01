// The phone fire remote end to end, against the fake laptop (test/fakes/omashulaptop.ts) and a fake Wowhead: wake
// packet sent, sleep posted, state shown, chat read and sent, the name menu's commands, tooltips, whisper alerts, and
// who is let in. Nothing here touches the real laptop or the internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeLaptop } from './fakes/omashulaptop.ts';
import { Laptop, OmashuRemote, Wowhead, loadRemoteConfig, sendWake, zoneFromRaw, dangerOf, lineAt, omqLine, type RemoteConfig } from '../src/omashuremote.ts';
import { parseChatLine } from '../src/omashu.ts';
import dgram from 'node:dgram';
import { createHmac } from 'node:crypto';

const MAC = '02:00:5e:10:20:30';
const KEY = 'laptop-key-for-tests-only-0123456789';
const JOSH = 'josh-phone-key-0123456789abcdef';
const GUEST = 'guest-phone-key-0123456789abcdef';
const until = async (f: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await f()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error('timed out waiting');
};

async function rig(o: { wowhead?: Wowhead; now?: () => number; missGraceMs?: number; setup?: (lap: FakeLaptop) => void } = {}) {
  const lap = new FakeLaptop({ key: KEY, mac: MAC });
  await lap.start();
  o.setup?.(lap);
  const cfg: RemoteConfig = {
    port: 0, laptop: { url: lap.url, key: KEY, mac: MAC, broadcast: ['127.0.0.1'], wakePort: lap.udpPort },
    phones: [{ name: 'Josh', key: JOSH, chat: true }, { name: 'Guest', key: GUEST }],
  };
  const notes: string[] = [];
  const remote = new OmashuRemote({ cfg, host: '127.0.0.1', tickMs: { busy: 40, idle: 40 }, notify: t => notes.push(t), log: () => {}, wowhead: o.wowhead,
    push: () => {}, external: (async () => { throw new Error('no internet in tests'); }) as typeof fetch,
    now: o.now, missGraceMs: o.missGraceMs ?? (o.now ? undefined : 400) });
  const port = await remote.start();
  const base = `http://127.0.0.1:${port}`;
  const as = (key: string | null) => ({
    get: (p: string) => fetch(base + p, { headers: key ? { cookie: `omashu=${key}` } : {} }),
    post: (p: string, body: unknown = {}, extra: Record<string, string> = { 'x-omashu': '1' }) =>
      fetch(base + p, { method: 'POST', headers: { ...(key ? { cookie: `omashu=${key}` } : {}), 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body) }),
  });
  const poll = async (key = JOSH, q = '') => (await as(key).get('/api/poll' + q)).json() as Promise<{ fire: string; game: string | null; chat: boolean; whispers?: number; session?: string; lines?: { seq: number; kind: string; who?: string; text: unknown[] }[]; guild?: { name: string; level: number; cls: string; zone: string }[] | null; ah?: boolean }>;
  return { lap, remote, base, as, poll, notes, done: async () => { await remote.stop(); await lap.stop(); } };
}

test('dark: the fire is out while the laptop still answers; touching it posts /wake and it catches when dark ends', async () => {
  const r = await rig();
  try {
    r.lap.awake = true; r.lap.dark = true;
    await until(async () => (await r.poll()).fire === 'out');
    const w = await (await r.as(JOSH).post('/api/wake')).json();
    assert.equal(w.fire, 'waking');
    assert.equal(r.lap.wakePosts, 1);
    await until(async () => (await r.poll()).fire === 'lit');
    assert.equal(r.lap.wakePackets, 0, 'no magic packet when /wake answered');
    await r.as(JOSH).post('/api/wake');
    assert.equal(r.lap.wakePosts, 1, 'a second touch while lit does nothing');
  } finally { await r.done(); }
});

test('putting the fire out ends dark, not asleep: /state keeps answering, the fire shows out', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).fire === 'lit');
    assert.equal((await (await r.as(JOSH).post('/api/sleep')).json()).fire, 'sleeping');
    await until(async () => (await r.poll()).fire === 'out');
    assert.equal(r.lap.awake, true); assert.equal(r.lap.dark, true); assert.equal((await r.poll()).game, null);
    await r.as(JOSH).post('/api/sleep');
    assert.equal(r.lap.powerPosts, 1, 'no post when already dark');
  } finally { await r.done(); }
});

test('off stays off: a touch while WoW is still closing never lights it again (2026-11-11)', async () => {
  const r = await rig();
  try {
    r.lap.awake = true; r.lap.startWow(); r.lap.closeMs = 800;
    await until(async () => (await r.poll()).fire === 'lit');
    assert.equal((await (await r.as(JOSH).post('/api/sleep')).json()).fire, 'sleeping');
    assert.equal(r.lap.closing, true);
    // the TV still shows WoW, so he touches the fire again (and again)
    for (let i = 0; i < 3; i++) {
      const w = await (await r.as(JOSH).post('/api/wake')).json();
      assert.equal(w.fire, 'sleeping', 'the phone is told it is still going out');
      assert.equal((await r.poll()).fire, 'sleeping');
      await new Promise(res => setTimeout(res, 100));
    }
    assert.equal(r.lap.wakePackets, 0, 'no magic packet: the laptop answered, it is not asleep');
    assert.equal(r.lap.wakePosts, 0);
    await until(async () => (await r.poll()).fire === 'out');
    assert.equal(r.lap.dark, true, 'the close finished dark');
    await new Promise(res => setTimeout(res, 200));
    assert.equal(r.lap.dark, true, 'and stays dark');
    assert.equal(r.lap.wakePosts, 0);
    // a real touch afterwards still lights it
    assert.equal((await (await r.as(JOSH).post('/api/wake')).json()).fire, 'waking');
    await until(async () => (await r.poll()).fire === 'lit');
  } finally { await r.done(); }
});

test('busy is not asleep: /wake refused mid-something sends no magic packet and claims nothing', async () => {
  const r = await rig();
  try {
    r.lap.awake = true; r.lap.dark = true;
    await until(async () => (await r.poll()).fire === 'out');
    r.lap.closing = true;
    assert.equal((await (await r.as(JOSH).post('/api/wake')).json()).fire, 'out');
    await new Promise(res => setTimeout(res, 150));
    assert.equal(r.lap.wakePackets, 0);
    assert.equal((await r.poll()).fire, 'out');
  } finally { await r.done(); }
});

test('asleep (no answer to /wake): the magic packet goes instead, and it catches when the laptop answers', async () => {
  const r = await rig();
  try {
    await until(async () => (await r.poll()).fire === 'out');
    const w = await (await r.as(JOSH).post('/api/wake')).json();
    assert.equal(w.fire, 'waking');
    await until(() => r.lap.wakePackets === 1);
    assert.equal(r.lap.wakePosts, 0);
    await until(async () => (await r.poll()).fire === 'lit');
    // a second touch while lit does not send another packet
    await r.as(JOSH).post('/api/wake');
    assert.equal(r.lap.wakePackets, 1);
  } finally { await r.done(); }
});

test('an older laptop (no "dark", /power sleeps it): posts /power once, out when it stops answering', async () => {
  const r = await rig();
  try {
    r.lap.awake = true; r.lap.old = true;
    await until(async () => (await r.poll(GUEST)).fire === 'lit');
    const s = await (await r.as(GUEST).post('/api/sleep')).json();
    assert.equal(s.fire, 'sleeping');
    assert.equal(r.lap.powerPosts, 1);
    await until(async () => (await r.poll(GUEST)).fire === 'out');
    await r.as(GUEST).post('/api/sleep');
    assert.equal(r.lap.powerPosts, 1, 'no post to a laptop already asleep');
  } finally { await r.done(); }
});

test('who gets in: paired phones on the home network; chat only for Joshua; posts need the header', async () => {
  const r = await rig();
  try {
    assert.equal((await r.as(null).get('/')).status, 401);
    assert.equal((await r.as('x'.repeat(30)).get('/api/poll')).status, 401);
    const page = await r.as(JOSH).get('/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Zelda controls[\s\S]*Powers/);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    // the home-screen icon: named in the page (the pairing link serves the same page), fetched without any cookie
    const html = await (await r.as(JOSH).get('/')).text();
    assert.match(html, /<link rel="apple-touch-icon" href="\/fire-icon-180\.png">/);
    assert.match(html, /<meta name="apple-mobile-web-app-title" content="Fire">/);
    assert.match(await (await fetch(`${r.base}/pair/${GUEST}`)).text(), /apple-touch-icon/);
    const icon = await r.as(null).get('/fire-icon-180.png');
    assert.equal(icon.status, 200); assert.equal(icon.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await icon.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString(), 'PNG'); assert.equal(png.readUInt32BE(16), 180); assert.equal(png.readUInt32BE(20), 180);
    // pairing sets the cookie
    const pair = await fetch(`${r.base}/pair/${GUEST}`);
    assert.equal(pair.status, 200);
    assert.match(pair.headers.get('set-cookie') ?? '', new RegExp(`omashu=${GUEST}.*HttpOnly.*SameSite=Strict`));
    // a post without the header (a plain form from another page) does nothing
    assert.equal((await r.as(JOSH).post('/api/wake', {}, {})).status, 403);
    assert.equal(r.lap.wakePackets, 0);
    // Guest: the fire yes, chat no
    r.lap.startWow(); r.lap.log('Morrowyn whispers: hi');
    await until(async () => (await r.poll()).chat === true);
    const lz = await r.poll(GUEST);
    assert.equal(lz.chat, false); assert.equal(lz.lines, undefined);
    assert.equal((await r.as(GUEST).post('/api/send', { to: 'say', text: 'hi' })).status, 403);
    assert.equal((await r.as(GUEST).get('/api/lookup?name=x')).status, 403);
  } finally { await r.done(); }
});

test('class colours (chat strip v2, 2026-11-11): a speaker\'s class reaches the phone, only on lines with a speaker', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    r.lap.log('[1. General - Tirisfal Glades] Class Consciousnes: hi all', new Date(), 'MAGE');
    r.lap.log('Guest says: hey', new Date());
    r.lap.log('You feel rested.', new Date(), 'WARLOCK');
    r.lap.log('Odd One says: x', new Date(), 'mage; color:red');
    await until(async () => ((await r.poll()).lines ?? []).length >= 4);
    const ls = (await r.poll()).lines as { who?: string; cls?: string; kind: string }[];
    assert.equal(ls[0].cls, 'MAGE');
    assert.equal(ls[1].cls, undefined);            // no class sent
    assert.equal(ls[2].cls, undefined);            // system line: no speaker, no colour
    assert.equal(ls[3].cls, undefined);            // only plain class tokens get through
  } finally { await r.done(); }
});

test('guild list (sheet 11): built from the add-on lines, swapped in only when complete, never shown as chat', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    r.lap.log('[Guild] Morrowyn Ash: grats on 11!');
    r.lap.log('{omashu-guild} 7 1/3 Morrowyn Ash|14|MAGE|Silverpine Forest');
    r.lap.log('{omashu-guild} 7 2/3 Hadrik Stone|12|WARRIOR|Undercity');
    await until(async () => ((await r.poll()).lines ?? []).length === 1);
    assert.equal((await r.poll()).guild, null);                       // 2 of 3: not yet
    r.lap.log('{omashu-guild} 7 3/3 Bujuju Banton|7|WARLOCK|Tirisfal Glades');
    await until(async () => Array.isArray((await r.poll()).guild));
    const p = await r.poll();
    assert.deepEqual(p.guild!.map(m => `${m.name} ${m.level} ${m.cls} ${m.zone}`),
      ['Morrowyn Ash 14 MAGE Silverpine Forest', 'Hadrik Stone 12 WARRIOR Undercity', 'Bujuju Banton 7 WARLOCK Tirisfal Glades']);
    assert.deepEqual(p.lines!.map(l => l.kind), ['guild']);           // the list lines never show as chat
    r.lap.log('{omashu-guild} 8 0/0');                                // nobody on
    await until(async () => ((await r.poll()).guild ?? [1]).length === 0);
    r.lap.stopWow();
    await until(async () => (await r.poll()).chat === false);
    assert.equal(r.remote.guild, null);
  } finally { await r.done(); }
});

test('chat: read while WoW is up, cleared when it closes, whispers counted and never buzzed (2026-11-27)', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    r.lap.log('Old-Realm whispers: before Aang looked');       // backlog: shown, not buzzed
    r.lap.log('[Guild] Morrowyn: grats on 11!');
    await until(async () => ((await r.poll()).lines ?? []).length === 2);
    assert.equal(r.notes.length, 0);
    r.lap.log('[2. Trade - City] Bellacoin: WTS |cff1eff00|Hitem:9811::::::::12:::::::|h[Grips of Control]|h|r 2g');
    r.lap.log('Hadrik Stone whispers: bring a mage too if you can');
    await until(async () => ((await r.poll()).lines ?? []).length === 4);
    await r.remote['tickRunning'];
    assert.equal(r.notes.length, 0, 'a whisper never buzzes the phone');
    const p = await r.poll();
    assert.equal(p.game, 'wow'); assert.equal(p.whispers, 2);
    assert.deepEqual(p.lines!.map(l => l.kind), ['whisper', 'guild', 'channel', 'whisper']);
    // only what is new after a seq, in the same session
    const newer = await r.poll(JOSH, `?after=${p.lines![2].seq}&session=${p.session}`);
    assert.deepEqual(newer.lines!.map(l => l.who), ['Hadrik Stone']);
    // seen
    await r.as(JOSH).post('/api/seen');
    assert.equal((await r.poll()).whispers, 0);
    // WoW closes: this session's chat is gone
    r.lap.stopWow();
    await until(async () => (await r.poll()).chat === false);
    assert.equal(r.remote.lines.length, 0);
  } finally { await r.done(); }
});

test('sending: the review card\'s text and the name menu reach WoW as the approved commands only', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    const ok = async (body: unknown, line: string) => {
      const res = await r.as(JOSH).post('/api/send', body);
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(r.lap.typed.at(-1), line);
    };
    await ok({ to: 'guild', text: 'count me in for bandit keep after dinner' }, '/g count me in for bandit keep after dinner');
    await ok({ to: 'whisper', name: 'Bujuju Banton', text: 'phone remote test' }, '/w Bujuju Banton phone remote test');
    await ok({ to: 'channel', num: 4, text: 'LF1M mage' }, '/4 LF1M mage');
    await ok({ act: 'invite', name: 'Hadrik Stone' }, '/invite Hadrik Stone');
    await ok({ act: 'friend', name: 'Hadrik' }, '/friend Hadrik');
    await ok({ act: 'ignore', name: 'Hadrik' }, '/ignore Hadrik');
    await ok({ act: 'who', name: 'Gideon Byrne' }, '/who Gideon Byrne');
    await ok({ act: 'roll' }, '/roll');
    await ok({ act: 'reload' }, '/reload');
    await ok({ act: 'wave', name: 'Hadrik' }, '/wave Hadrik');
    await ok({ act: 'cheer', name: 'Hadrik Stone' }, '/cheer Hadrik Stone');
    await ok({ act: 'followme' }, '/followme');
    await ok({ act: 'healme', name: 'Gideon Byrne' }, '/healme Gideon Byrne');
    await ok({ act: 'congratulate', name: 'Hadrik' }, '/congratulate Hadrik');
    const sent = r.lap.typed.length;
    for (const bad of [{ to: 'say', text: '/run x' }, { act: 'script', name: 'x' }, { act: 'reload', name: 'Hadrik' }, { to: 'whisper', name: 'Bujuju', text: 'phone remote test' }, { to: 'whisper', name: 'A b c', text: 'x' }, { raw: '/run x' }]) {
      const res = await r.as(JOSH).post('/api/send', bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.equal(r.lap.typed.length, sent, 'nothing refused reached the laptop');
    // the real laptop answers a send about 1.5 s late: still a success
    r.lap.sendDelayMs = 1600;
    await ok({ to: 'party', text: 'slow one' }, '/p slow one');
    r.lap.sendDelayMs = 0;
    // the echo comes back through the log
    await until(async () => ((await r.poll()).lines ?? []).some(l => l.kind === 'guild' && l.who === 'Josh'));
    // WoW closed: not sent
    r.lap.stopWow();
    await until(async () => (await r.poll()).chat === false);
    assert.equal((await r.as(JOSH).post('/api/send', { to: 'say', text: 'hi' })).status, 409);
  } finally { await r.done(); }
});

test('auction search (sheet 14): the tab follows the auction house, the search reaches aux only while it is open', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    assert.equal((await r.poll()).ah, false, 'no auction house: no Auction tab');
    assert.equal((await r.as(JOSH).post('/api/ah', { text: 'Linen Cloth' })).status, 409, 'not at the auction house: nothing typed');
    assert.equal(r.lap.searched.length, 0);
    r.lap.ah = true;
    await until(async () => (await r.poll()).ah === true);
    await until(async () => ((await (await r.as(JOSH).get('/api/items')).json()).items ?? []).length === 4);
    assert.deepEqual((await (await r.as(JOSH).get('/api/items')).json()).items[0], ['Tin Ore', 1, 0, 0], 'item names reach the phone for suggestions');
    assert.equal((await r.as(JOSH).get('/api/item/999999.jpg')).status, 404, 'a picture only for items on the list');
    assert.equal((await r.as(GUEST).get('/api/item/2771.jpg')).status, 403, 'a phone without chat gets no pictures');
    assert.equal((await r.as(GUEST).get('/api/items')).status, 403, 'a phone without chat gets no item list');
    const ok = await r.as(JOSH).post('/api/ah', { text: '  Linen Cloth ' });
    assert.equal(ok.status, 200);
    assert.deepEqual(r.lap.searched, ['Linen Cloth']);
    for (const bad of [{ text: '' }, { text: 'x'.repeat(61) }, { text: 'a|cff' }, { text: 'a\nb' }, { text: 5 }, {}]) {
      assert.equal((await r.as(JOSH).post('/api/ah', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal(r.lap.searched.length, 1, 'nothing refused reached the laptop');
    // the Switch window button: ImprovedForever's window <-> the game's own (2026-11-26)
    assert.equal((await r.as(JOSH).post('/api/ah', { swap: true })).status, 200);
    assert.equal(r.lap.swaps, 1, 'one key press on the laptop');
    // which window is up reaches the phone, for the lever (sheet 21, 2026-11-27)
    r.lap.win = 'improved';
    await until(async () => (await r.poll()).ahWin === 'improved');
    r.lap.win = 'game';
    await until(async () => (await r.poll()).ahWin === 'game');
    r.lap.win = 'nonsense' as never;
    await until(async () => (await r.poll()).ahWin === null);
    // typing into any game text box (sheet 24): mail, trade, bank; the phone hears when a box has the keyboard
    assert.equal((await r.as(JOSH).post('/api/type', { t: 'Bunji' })).status, 409, 'no game box: nothing typed');
    r.lap.typing = true;
    await until(async () => (await r.poll()).typing === true);
    assert.equal((await r.as(JOSH).post('/api/type', { t: 'Bunji' })).status, 200);
    assert.equal((await r.as(JOSH).post('/api/type', { k: 'tab' })).status, 200);
    assert.equal((await r.as(JOSH).post('/api/type', { k: 'back', n: 2 })).status, 200);
    assert.deepEqual(r.lap.typed, [{ t: 'Bunji' }, { k: 'tab' }, { k: 'back', n: 2 }]);
    for (const bad of [{}, { t: '' }, { t: 'a\nb' }, { t: 'a|c' }, { k: 'f4' }, { k: 'back' }, { k: 'back', n: 99 }, { t: 'x'.repeat(61) }]) {
      assert.equal((await r.as(JOSH).post('/api/type', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await r.as(GUEST).post('/api/type', { t: 'x' })).status, 403, 'a phone without chat cannot type');
    assert.equal(r.lap.typed.length, 3, 'nothing refused reached the laptop');
    r.lap.typing = false;
    await until(async () => (await r.poll()).typing === false);
    assert.equal((await r.as(GUEST).post('/api/ah', { swap: true })).status, 403, 'a phone without chat cannot switch');
    assert.equal((await r.as(JOSH).post('/api/ah', { swap: 'yes' })).status, 400, 'only swap:true switches');
    assert.equal(r.lap.swaps, 1);
    assert.equal((await r.as(GUEST).post('/api/ah', { text: 'Linen Cloth' })).status, 403, 'a phone without chat cannot search');
    assert.equal((await r.as(JOSH).post('/api/ah', { text: 'Linen Cloth' }, {})).status, 403, 'a page elsewhere cannot post');
    r.lap.ah = false;
    await until(async () => (await r.poll()).ah === false);
    r.lap.stopWow();
    await until(async () => (await r.poll()).chat === false);
    assert.equal((await r.poll()).ah, undefined, 'WoW closed: nothing about the auction house');
  } finally { await r.done(); }
});

test('paladin book (sheet 18): made from OmaBook\'s save while WoW runs, only for a paladin, only for the chat phone', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    assert.equal((await r.as(JOSH).get('/api/book')).status, 404, 'no save yet: no book');
    assert.equal(((await r.poll()) as { book?: unknown }).book, null);
    r.lap.bookSave = { class: 'WARLOCK', name: 'Bujuju', level: 30 };
    r.remote['bookAskedAt'] = 0;
    await until(() => r.lap.bookIds.length > 0);
    assert.equal((await r.as(JOSH).get('/api/book')).status, 404, 'a warlock gets no paladin book');
    r.lap.bookSave = { class: 'PALADIN', name: 'Bunji', level: 23, unspent: 1, talents: { Deflection: 5, 'Improved Judgement': 2, Conviction: 3, 'Pursuit of Justice': 2, 'Seal of Command': 1 }, bags: {}, faction: 'Horde' };   // Icy Veins' order (2026-11-27)
    r.lap.bookPrices = { 929: 1800, 1710: 15000, 3241: 900, 99999: 5 };
    r.remote['bookAskedAt'] = 0;
    await until(async () => ((await r.poll()) as { book?: { level: number } | null }).book?.level === 23);
    assert.ok(r.lap.bookIds.includes('929') && r.lap.bookIds.includes('3241'), 'asks prices for potions and stones');
    const bk = await (await r.as(JOSH).get('/api/book')).json();
    assert.equal(bk.name, 'Bunji');
    assert.equal(bk.cards[0].t, 'Spend your talent point');
    assert.match(bk.cards[0].d, /Sanctified Judgement, rank 1 of 3/);
    assert.ok(bk.restock.some((x: { t: string; price: string[] }) => x.t === 'Healing Potion ×5' && x.price[0] === 'AH 18s'), 'auction prices reach the restock list');
    assert.equal((await r.as(GUEST).get('/api/book')).status, 403, 'a phone without chat gets no book');
    const icon = await r.as(JOSH).get('/book/icons/classicon_paladin.jpg');
    assert.equal(icon.status, 200); assert.equal(icon.headers.get('content-type'), 'image/jpeg');
    assert.equal((await r.as(JOSH).get('/book/icons/..%2Fremote.jpg')).status, 404, 'only plain icon names');
    assert.equal((await r.as(JOSH).get('/book/icons/nope_not_here.jpg')).status, 404);
    // WoW rewriting the save at /reload: the laptop answers "no book" for a moment; the book stays (2026-11-26)
    const save = r.lap.bookSave;
    const freshLook = async () => { r.lap.bookIds = []; r.remote['bookAskedAt'] = 0; await until(() => r.lap.bookIds.length > 0); await r.remote['tickRunning']; };
    r.lap.bookSave = null;
    await freshLook();
    assert.equal(((await r.poll()) as { book?: { level: number } | null }).book?.level, 23, 'a save mid-rewrite keeps the book');
    assert.equal((await r.as(JOSH).get('/api/book')).status, 200);
    r.lap.bookSave = save;
    // a blip (a loading screen, a busy moment): the laptop misses a look or two; the book and chat stay (2026-11-26)
    const missed = r.remote['misses'] as number;
    r.lap.awake = false;
    await until(() => (r.remote['misses'] as number) >= missed + 2);
    r.lap.awake = true;
    const p = await r.poll() as { chat: boolean; fire: string; book?: { level: number } | null };
    assert.equal(p.chat, true, 'chat stays through a blip'); assert.equal(p.fire, 'lit'); assert.equal(p.book?.level, 23, 'the book stays through a blip');
    assert.equal((await r.as(JOSH).get('/api/book')).status, 200);
    await until(() => r.remote['misses'] === 0);
    // a laptop that stays silent is gone: fire out, book closed
    r.lap.awake = false;
    await until(async () => (await r.poll()).fire === 'out');
    assert.equal((await r.as(JOSH).get('/api/book')).status, 404, 'silent laptop: the book closes');
    r.lap.awake = true;
    await until(async () => (await r.poll()).chat === true);
    r.lap.stopWow();
    await until(async () => (await r.poll()).chat === false);
    assert.equal((await r.as(JOSH).get('/api/book')).status, 404, 'WoW closed: the book closes too');
    // another character logs in: their save replaces the book (a warlock's: no book)
    r.lap.startWow(); r.lap.bookSave = save;
    await until(async () => ((await r.poll()) as { book?: { level: number } | null }).book?.level === 23);
    r.lap.bookSave = { class: 'WARLOCK', name: 'Bujuju', level: 30 };
    await freshLook();
    assert.equal((await r.as(JOSH).get('/api/book')).status, 404, 'another character: the book goes');
  } finally { await r.done(); }
});

test('a long loading screen (2026-11-26): WoW counts as gone only after 30 s with no answer, however many looks missed', async () => {
  let t = 1_000_000;
  const r = await rig({ now: () => t });
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    r.lap.awake = false;
    await until(() => (r.remote['misses'] as number) >= 8);
    t += 25_000;
    await until(() => (r.remote['misses'] as number) >= 10);
    const p = await r.poll();
    assert.equal(p.fire, 'lit'); assert.equal(p.chat, true, 'many misses inside 30 s: still in WoW');
    t += 6_000;
    await until(async () => (await r.poll()).fire === 'out');
    assert.equal((await r.poll()).chat, false);
  } finally { await r.done(); }
});

test('one look at a time (2026-11-26): a send during a slow look waits for it instead of starting a second', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    r.lap.stateDelayMs = 800;
    await until(() => r.lap.stateOpen === 1);
    r.lap.stateOpenMax = 0;
    assert.equal((await r.as(JOSH).post('/api/send', { act: 'roll' })).status, 200);   // asks for a look in 300 ms
    await new Promise(res => setTimeout(res, 1500));
    assert.equal(r.lap.stateOpenMax, 1, 'never two looks at once');
  } finally { await r.done(); }
});

test('Aang just started (2026-11-26): /api/poll answers 503 until the first look at the laptop is done', async () => {
  const r = await rig({ setup: lap => { lap.startWow(); lap.stateDelayMs = 400; } });
  try {
    const first = await r.as(JOSH).get('/api/poll');
    assert.equal(first.status, 503, 'nothing known yet: no game:null that would wipe the phone');
    await until(async () => (await r.as(JOSH).get('/api/poll')).status === 200);
    assert.equal((await r.poll()).game, 'wow');
  } finally { await r.done(); }
});

test('a long backlog (2026-11-26): all of the laptop\'s lines arrive, not just its oldest 500', async () => {
  const r = await rig({ setup: lap => { lap.startWow(); for (let i = 1; i <= 800; i++) lap.log(`[Guild] Morrowyn: line ${i}`); } });
  try {
    await until(() => r.remote.lines.length === 800);
    const ls = (await r.poll()).lines!;
    assert.equal(ls.length, 500);
    assert.deepEqual(ls.at(-1)!.text, [{ s: 'line 800' }]);
    r.lap.log('[Guild] Morrowyn: and one more');
    await until(() => r.remote.lines.length === 801);
    assert.equal(r.notes.length, 0, 'backlog never buzzes');
  } finally { await r.done(); }
});

test('trackpad (sheet 19): moves, wheel, buttons and park reach the laptop in order, only clean ones, only for the chat phone', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    for (const m of [{ dx: 12.345, dy: -3 }, { w: -2 }, { b: 'l', d: true }, { b: 'l', d: false }, { park: true }]) assert.equal((await r.as(JOSH).post('/api/mouse', m)).status, 200, JSON.stringify(m));
    assert.deepEqual(r.lap.mouse, [{ dx: 12.35, dy: -3 }, { w: -2 }, { b: 'l', d: true }, { b: 'l', d: false }, { park: true }]);
    for (const bad of [{}, { dx: 'x' }, { dx: 99999 }, { b: 'm', d: true }, { b: 'l' }, { w: 1.5 }, { w: 99 }]) assert.equal((await r.as(JOSH).post('/api/mouse', bad)).status, 400, JSON.stringify(bad));
    assert.equal((await r.as(GUEST).post('/api/mouse', { dx: 1 })).status, 403, 'a phone without chat cannot move the mouse');
    assert.equal((await r.as(JOSH).post('/api/mouse', { dx: 1 }, {})).status, 403, 'a page elsewhere cannot post');
    r.lap.stopWow();
    await until(async () => (await r.poll()).chat === false);
    assert.equal((await r.as(JOSH).post('/api/mouse', { dx: 1 })).status, 409, 'no WoW: nothing moves');
    assert.equal(r.lap.mouse.length, 5);
  } finally { await r.done(); }
});

test('tooltips: by id when the log kept codes, by name when not; HTML never reaches the phone', async () => {
  const calls: string[] = [];
  const fake: typeof fetch = async (u) => {
    const url = String(u); calls.push(url);
    if (url.includes('/search/suggestions-template')) return Response.json({ results: [{ type: 6, id: 1, name: 'Grips of Control' }, { type: 3, id: 9811, name: 'Grips of Control' }] });
    if (url.includes('/tooltip/item/9811')) return Response.json({ name: 'Grips of Control', quality: 2, tooltip: '<b class="q2">Grips of Control</b><br>Binds when equipped<table width="100%"><tr><td>Hands</td><th>Cloth</th></tr></table><img src=x onerror=alert(1)>18 Armor' });
    return new Response('nope', { status: 404 });
  };
  const r = await rig({ wowhead: new Wowhead('classic', fake, { tip: 'https://tip.test', search: 'https://search.test' }) });
  try {
    const byId = await (await r.as(JOSH).get('/api/lookup?kind=item&id=9811')).json();
    assert.equal(byId.name, 'Grips of Control'); assert.equal(byId.q, 2);
    assert.ok(byId.lines.some((l: { l: string; r?: string }) => l.l === 'Hands' && l.r === 'Cloth'));
    assert.ok(!JSON.stringify(byId).includes('<'));
    assert.equal(calls[0], 'https://tip.test/classic/tooltip/item/9811?locale=0');
    const byName = await (await r.as(JOSH).get('/api/lookup?name=Grips%20of%20Control')).json();
    assert.equal(byName.kind, 'item', 'items win over spells of the same name');
    assert.equal(calls.filter(c => c.includes('/tooltip/')).length, 1, 'the second ask came from the cache');
    assert.equal((await r.as(JOSH).get('/api/lookup?name=Nothing')).status, 404);
  } finally { await r.done(); }
});

test('settings: phones without a key get one and the file is saved', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aang-omashu-'));
  const f = path.join(dir, 'omashu-remote.json');
  assert.equal(loadRemoteConfig(f), null);
  writeFileSync(f, JSON.stringify({ laptop: { url: 'http://laptop.test:47800', key: 'k' }, phones: [{ name: 'Josh', chat: true }, { name: 'Guest' }] }));
  const c = loadRemoteConfig(f)!;
  assert.ok(c.phones.every(p => p.key.length >= 20));
  assert.notEqual(c.phones[0].key, c.phones[1].key);
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).phones.map((p: { key: string }) => p.key), c.phones.map(p => p.key));
});

test('the wake packet goes out over UDP', async () => {
  const lap = new FakeLaptop({ key: KEY, mac: MAC });
  await lap.start();
  try {
    await sendWake(MAC, ['127.0.0.1'], lap.udpPort);
    await until(() => lap.wakePackets === 1);
    await sendWake('02:00:5e:99:99:99', ['127.0.0.1'], lap.udpPort);   // someone else's MAC wakes nothing
    await new Promise(r => setTimeout(r, 50));
    assert.equal(lap.wakePackets, 1);
  } finally { await lap.stop(); }
});

test('trackpad fast lane (sheet 21): /api/mv goes on as one signed UDP packet; bad ones and other phones are refused', async () => {
  const sock = dgram.createSocket('udp4');
  await new Promise<void>(res => sock.bind(0, '127.0.0.1', () => res()));
  const got: Buffer[] = []; sock.on('message', b => got.push(b));
  try {
    const lap = new Laptop({ url: 'http://127.0.0.1:1', key: 'secret', movePort: sock.address().port });
    lap.move(7, 3, 12.5, -40.25);
    await until(async () => got.length === 1);
    const b = got[0];
    assert.equal(b.length, 36);
    assert.equal(b.subarray(0, 4).toString('ascii'), 'OMV1');
    assert.deepEqual([b.readUInt32LE(4), b.readUInt32LE(8), b.readDoubleLE(12), b.readDoubleLE(20)], [7, 3, 12.5, -40.25]);
    assert.deepEqual(b.subarray(28), createHmac('sha256', 'secret').update(b.subarray(0, 28)).digest().subarray(0, 8), 'signed with the laptop key');
    assert.deepEqual(Laptop.movePacket('secret', 7, 3, 12.5, -40.25), b, 'same bytes every time');
  } finally { sock.close(); }
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    assert.equal((await r.as(JOSH).post('/api/mv', { s: 1, n: 1, x: 3, y: -2 })).status, 204);
    for (const bad of [{ s: -1, n: 1, x: 0, y: 0 }, { s: 1, n: 1.5, x: 0, y: 0 }, { s: 1, n: 1, x: 'a', y: 0 }, { s: 1, n: 1, x: 1e9, y: 0 }, {}]) {
      assert.equal((await r.as(JOSH).post('/api/mv', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await r.as(GUEST).post('/api/mv', { s: 1, n: 2, x: 0, y: 0 })).status, 403, 'only the chat phone');
  } finally { await r.done(); }
});

test('auction list (sheet 22): /api/prices passes each item\'s days, clean numbers only, chat phone only', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    const res = await r.as(JOSH).get('/api/prices?ids=2770,2771,abc,99999999');
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.deepEqual(j.items, { 2770: [[20783, 93, 99, 11618], [20784, 78, 213, 3638]] }, 'a bad day is dropped, and an item with none');
    assert.equal(r.lap.pricesAsked, '2770,2771', 'only clean ids reach the laptop');
    assert.equal((await r.as(JOSH).get('/api/prices?ids=abc')).status, 400);
    assert.equal((await r.as(GUEST).get('/api/prices?ids=2770')).status, 403);
  } finally { await r.done(); }
});

test('Add to Polestar (sheet 27): {omq: id} reaches WoW as /omq <id>, only whole ids 1..999999, only for the chat phone', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    await until(async () => (await r.poll()).chat === true);
    const res = await r.as(JOSH).post('/api/send', { omq: 99156 });
    assert.equal(res.status, 200);
    assert.equal(r.lap.typed.at(-1), '/omq 99156');
    assert.equal((await r.as(JOSH).post('/api/send', { omq: 1 })).status, 200);
    assert.equal((await r.as(JOSH).post('/api/send', { omq: 999999 })).status, 200);
    assert.equal(r.lap.typed.at(-1), '/omq 999999');
    const sent = r.lap.typed.length;
    for (const bad of [{ omq: 0 }, { omq: 1000000 }, { omq: -5 }, { omq: 12.5 }, { omq: '99156' }, { omq: null }, { omq: 99156, text: 'x' }, { omq: [1] }, { omq: 1e21 }]) {
      const b = await r.as(JOSH).post('/api/send', bad);
      assert.equal(b.status, 400, JSON.stringify(bad));
    }
    assert.equal((await r.as(GUEST).post('/api/send', { omq: 99156 })).status, 403, 'a phone without chat');
    assert.equal((await r.as(JOSH).post('/api/send', { omq: 99156 }, {})).status, 403, 'no header');
    assert.equal(r.lap.typed.length, sent, 'nothing refused reached the laptop');
    r.lap.stopWow();
    await until(async () => (await r.poll()).chat === false);
    assert.equal((await r.as(JOSH).post('/api/send', { omq: 99156 })).status, 409, 'WoW closed');
  } finally { await r.done(); }
});

test('danger, the pure parts: zone from the channel tag, attacks and Alliance call-outs, backlog times, /omq lines', () => {
  assert.equal(zoneFromRaw('11/27 16:53:00.000  [1. General - Tirisfal Glades] Gideon Byrne: hi'), 'Tirisfal Glades');
  assert.equal(zoneFromRaw('11/27 16:53:00.000  Changed Channel: |Hchannel:1|h[1. General - Silverpine Forest]|h'), 'Silverpine Forest');
  assert.equal(zoneFromRaw('11/27 16:53:00.000  [2. Trade - City] Bob: wts'), null, 'Trade is not a zone');
  assert.equal(zoneFromRaw('11/27 16:53:00.000  Bob says: [1. General - Mulgore]'), null, 'only the line\'s own tag');
  const atk = parseChatLine('11/27 16:53:00.000  [3. LocalDefense - Tirisfal Glades] The Bulwark is under attack!', 1)!;
  assert.deepEqual(dangerOf(atk), { kind: 'attack', place: 'The Bulwark', text: 'The Bulwark is under attack' });
  const ally = parseChatLine('11/27 16:55:00.000  [3. LocalDefense - Tirisfal Glades] Crypto Exchange: lots of alliance camping outside sm entrance', 2)!;
  assert.deepEqual(dangerOf(ally), { kind: 'alliance', who: 'Crypto Exchange', text: 'lots of alliance camping outside sm entrance' });
  assert.equal(dangerOf(parseChatLine('11/27 16:55:00.000  [1. General - Tirisfal Glades] Bob: alliance in brill', 3)!), null, 'Defense only');
  assert.equal(dangerOf(parseChatLine('11/27 16:55:00.000  [3. LocalDefense - Tirisfal Glades] Bob: anyone selling bags', 4)!), null);
  const now = new Date(2026, 10, 27, 17, 0).getTime();
  assert.equal(lineAt('4:53', now), new Date(2026, 10, 27, 16, 53).getTime());
  assert.equal(lineAt('5:10', now), new Date(2026, 10, 27, 5, 10).getTime(), 'a 12-hour time later than now is the morning one');
  assert.equal(lineAt('', now), now);
  assert.equal(omqLine({ omq: 5730 }), '/omq 5730');
  assert.equal(omqLine({ omqdrop: 99 }), '/omq drop 99', 'the Drop card (2026-11-28)');
  for (const bad of [{ omqdrop: '99' }, { omqdrop: 0 }, { omqdrop: 1.5 }, { omqdrop: 99, x: 1 }]) assert.equal(omqLine(bad), null, JSON.stringify(bad));
  assert.equal(omqLine({ omq: 0 }), null); assert.equal(omqLine({ omq: 5730, x: 1 }), null); assert.equal(omqLine([5730]), null);
});

test('danger (sheet 27): Defense lines in his zone reach Now; an attack buzzes once per zone per 10 min, never the backlog', async () => {
  let t = Date.now();
  const r = await rig({ now: () => t, missGraceMs: 400 });
  type P = { zone?: string | null; danger?: { kind: string; text: string; zone: string; who?: string }[]; book?: unknown };
  const poll = async () => await r.poll() as unknown as P;
  try {
    r.lap.startWow();
    r.lap.log('[3. LocalDefense - Tirisfal Glades] The Bulwark is under attack!');   // backlog: shown, not buzzed
    await until(async () => ((await poll()).danger ?? []).length === 1);
    let p = await poll();
    assert.equal(p.zone, 'Tirisfal Glades', 'the zone from the Defense tag');
    assert.deepEqual(p.danger!.map(d => [d.kind, d.text, d.zone]), [['attack', 'The Bulwark is under attack', 'Tirisfal Glades']]);
    assert.equal(r.notes.length, 0, 'the backlog never buzzes');
    r.lap.log('Ferathiel whispers: pst for ginv');
    r.lap.log('[3. LocalDefense - Tirisfal Glades] Brill is under attack!');
    await until(() => r.notes.length === 1);
    assert.equal(r.notes[0], 'Brill is under attack (Tirisfal Glades)');
    r.lap.log('[3. LocalDefense - Tirisfal Glades] Brill is under attack!');
    r.lap.log('[3. LocalDefense - Tirisfal Glades] Crypto Exchange: lots of alliance camping outside sm entrance');
    await until(async () => ((await poll()).danger ?? []).length === 4);
    await r.remote['tickRunning'];
    assert.equal(r.notes.length, 1, 'the same zone within 10 minutes: no second buzz; Alliance call-outs and whispers never buzz');
    assert.equal((await poll()).danger![0].kind, 'alliance', 'newest first');
    // he rides into Silverpine: the Tirisfal lines leave the card, the new zone buzzes on its own
    r.lap.log('Changed Channel: [1. General - Silverpine Forest]');
    await until(async () => (await poll()).zone === 'Silverpine Forest');
    assert.deepEqual((await poll()).danger, []);
    r.lap.log('[3. LocalDefense - Silverpine Forest] The Sepulcher is under attack!');
    await until(() => r.notes.length === 2);
    assert.equal(r.notes[1], 'The Sepulcher is under attack (Silverpine Forest)');
    // 11 minutes on: the same zone buzzes again; 16 minutes after a line it leaves the card
    t += 11 * 60_000;
    r.lap.log('[3. LocalDefense - Silverpine Forest] The Sepulcher is under attack!');
    await until(() => r.notes.length === 3);
    t += 5 * 60_000;
    p = await poll();
    assert.equal(p.danger!.length, 1, 'the 16-minute-old line is gone, the 5-minute-old one stays');
    assert.equal((await r.as(GUEST).get('/api/poll').then(x => x.json()) as P).danger, undefined, 'only the chat phone sees it');
  } finally { await r.done(); }
});

test('chat list (sheet 28 C): rows grouped NEW then QUIET, whispers one row per person, reply goes to what you read', async () => {
  const vm = await import('node:vm');
  vm.runInThisContext(readFileSync(path.join(import.meta.dirname, '..', 'assets', 'omashu', 'wowchat.js'), 'utf8'));   // the page's own file, as the phone runs it
  const C = (globalThis as { WowChat?: any }).WowChat!;
  const L = (seq: number, raw: string) => parseChatLine(`11/27 16:${String(40 + seq).padStart(2, '0')}:00.000  ${raw}`, seq)!;
  const lines = [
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
  assert.deepEqual(lines.map(l => C.chanOf(l)), ['gen', 'w:Ferathiel Mavelock', 'def', 'guild', 'party', 'lfg', 'w:Hadrik', 'w:Hadrik', null]);
  assert.equal(C.tagOf(lines[2]), 'Defense'); assert.equal(C.tagOf(lines[5]), 'LFG');
  // a fresh session with Aang saying 1 whisper is unread: only the newest whisper in counts, nothing else
  const seen = C.initSeen(lines, 1);
  let R = C.rows(lines, seen, 'Bunji');
  assert.equal(R.all.id, 'all');
  assert.deepEqual(R.fresh.map((r: { id: string; u: number }) => [r.id, r.u]), [['w:Hadrik', 1]]);
  assert.deepEqual(R.quiet.map((r: { id: string }) => r.id), ['w:Ferathiel Mavelock', 'guild', 'party', 'def', 'gen', 'lfg', 'trade'], 'whispers first, newest first, then the channels in order');
  assert.equal(R.quiet.find((r: { id: string }) => r.id === 'trade').last, null, 'nobody spoke in Trade');
  // new lines: they count where they belong; your own echo never does
  const more = [...lines, L(10, '[Guild] Morrowyn: grats'), L(11, '[Guild] Bunji: ty'), L(12, '[3. LocalDefense - Tirisfal Glades] Crypto Exchange: alliance at sm'), L(13, 'Ferathiel Mavelock whispers: ?')];
  R = C.rows(more, seen, 'Bunji');
  assert.deepEqual(R.fresh.map((r: { id: string; u: number }) => [r.id, r.u]), [['w:Ferathiel Mavelock', 1], ['w:Hadrik', 1], ['guild', 1], ['def', 1]]);
  assert.deepEqual(C.busyOrder(R), ['w:Ferathiel Mavelock', 'w:Hadrik', 'guild', 'def'], 'the swipe order: the busy rows as the list shows them');
  // reading a row clears it
  seen.guild = 13;
  assert.ok(!C.rows(more, seen, 'Bunji').fresh.some((r: { id: string }) => r.id === 'guild'));
  // where a reply goes: the channel you read, Everything to Say; a channel nobody used yet gets its usual number
  assert.deepEqual(C.replyTo('all', more, {}), { to: 'say' });
  assert.deepEqual(C.replyTo('w:Hadrik', more, {}), { to: 'whisper', name: 'Hadrik' });
  assert.deepEqual(C.replyTo('guild', more, {}), { to: 'guild' });
  assert.deepEqual(C.replyTo('party', more, {}), { to: 'party' });
  assert.deepEqual(C.replyTo('def', more, {}), { to: 'channel', num: 3 });
  assert.deepEqual(C.replyTo('lfg', more, {}), { to: 'channel', num: 4 });
  assert.deepEqual(C.replyTo('trade', more, { 2: 'Trade' }), { to: 'channel', num: 2 });
  assert.deepEqual(C.replyTo('trade', [], { 5: 'Trade' }), { to: 'channel', num: 5 }, 'from the channels WoW named');
  assert.equal(C.hint('all'), 'Say something…'); assert.equal(C.hint('w:Ferathiel Mavelock'), 'Whisper Ferathiel…'); assert.equal(C.hint('def'), 'Message Defense…');
  // every reply target is one the server builds a line for
  const { buildLine } = await import('../src/omashu.ts');
  for (const id of ['all', 'w:Hadrik Stone', 'guild', 'party', 'def', 'gen', 'lfg', 'trade']) assert.ok(buildLine({ ...C.replyTo(id, more, {}), text: 'hi' }), id);
});

test('add-on updates (sheet 34): the Update key starts one pass; the result lists what changed, clean strings only', async () => {
  const r = await rig();
  try {
    r.lap.startWow();
    const first = await r.as(JOSH).post('/api/addons', {}); assert.equal(first.status, 200, await first.clone().text());
    assert.equal(r.lap.addonUpdates, 1, 'one pass started on the laptop');
    assert.equal((await r.as(JOSH).post('/api/addons', {})).status, 409, 'a second press while it runs is turned away');
    let a = await (await r.as(JOSH).get('/api/addons')).json() as { running: boolean; done: unknown[] };
    assert.equal(a.running, true);
    r.lap.addonsRunning = false;
    r.lap.addonsDone = [{ name: 'auxForever', from: '0.8.1', to: '0.9.0.1' }, { name: '<b>x</b>', from: '1', to: '2' }, { name: 'Odd', from: 3, to: '4' }];
    a = await (await r.as(JOSH).get('/api/addons')).json() as { running: boolean; done: unknown[] };
    assert.equal(a.running, false);
    assert.deepEqual(a.done, [{ name: 'auxForever', from: '0.8.1', to: '0.9.0.1' }], 'markup and non-strings dropped');
    assert.equal((await r.as(GUEST).post('/api/addons', {})).status, 403, 'a phone without chat cannot update');
    assert.equal((await r.as(GUEST).get('/api/addons')).status, 403);
  } finally { await r.done(); }
});

test('music (sheet 35 v3): status cleaned for the phone, commands and balance pass through, bad asks refused', async () => {
  const r = await rig();
  try {
    r.lap.awake = true;
    let m = await (await r.as(JOSH).get('/api/music')).json() as any;
    assert.equal(m.laptop, true); assert.equal(m.up, true); assert.equal(m.playing, true);
    assert.equal(m.track.name, 'Marrakesh'); assert.deepEqual(m.track.artists, ['re os']); assert.equal(m.track.pos, 162474);
    assert.match(m.track.cover, /^https:\/\/i\.scdn\.co\/image\//);
    r.lap.musicStatus = { track: { name: 'X', album_cover_url: 'https://evil.example/x.jpg', position: -4, duration: 'a' } };
    m = await (await r.as(JOSH).get('/api/music')).json() as any;
    assert.equal(m.track.cover, '', 'only Spotify image URLs'); assert.equal(m.track.pos, 0); assert.equal(m.track.dur, 0);
    assert.equal((await r.as(JOSH).post('/api/music/do', { do: 'next' })).status, 200);
    assert.equal((await r.as(JOSH).post('/api/music/do', { do: 'seek', pos: 30000 })).status, 200);
    assert.deepEqual(r.lap.musicDone, [{ do: 'next' }, { do: 'seek', pos: 30000 }]);
    assert.equal((await r.as(JOSH).post('/api/music/do', { do: 'token' })).status, 400, 'unknown command refused');
    assert.equal((await r.as(JOSH).post('/api/music/do', { do: 'seek' })).status, 400, 'seek needs a position');
    assert.equal((await r.as(JOSH).post('/api/music/bal', { bal: 140, drag: true })).status, 200); assert.equal(r.lap.musicBal, 100, 'clamped');
    assert.equal((await r.as(JOSH).post('/api/music/bal', { bal: 'x' })).status, 400);
    r.lap.musicUp = false;
    m = await (await r.as(JOSH).get('/api/music')).json() as any; assert.equal(m.up, false); assert.equal(m.playing, false);
  } finally { await r.done(); }
});

test('a touch meant for the mouse pad never puts the fire out (2026-11-29: a tap on the dim edge closed the home, the next pad touch hit the fire and closed WoW)', async () => {
  const html = readFileSync(path.join(import.meta.dirname, '..', 'assets', 'omashu', 'remote.html'), 'utf8');
  assert.ok(html.includes('<script src="/firegate.js"></script>'), 'the page loads the fire gate');
  assert.match(html, /FireGate\.touch\(/, 'the fire asks the gate before it takes a touch');
  assert.match(html, /FireGate\.homeClosed\(/, 'closing the home tells the gate');
  const vm = await import('node:vm');
  vm.runInThisContext(readFileSync(path.join(import.meta.dirname, '..', 'assets', 'omashu', 'firegate.js'), 'utf8'));
  const F = (globalThis as { FireGate?: any }).FireGate!;
  const g = F.create();
  assert.equal(F.touch(g, 1000, true, 1), false, 'never while the WoW home is up');
  F.homeClosed(g, 5000);                                     // the edge tap closes the home
  assert.equal(F.touch(g, 5400, false, 2), false, 'the next pad touch, a moment later, does not reach the fire');
  assert.equal(F.lift(g, 2, 'up'), 'ignore', 'so its lift does nothing');
  assert.equal(F.touch(g, 5000 + F.QUIET_MS, false, 3), true, 'after the quiet spell a touch on the fire works again');
  assert.equal(F.lift(g, 9, 'up'), 'ignore', 'another finger lifting does not count');
  assert.equal(F.lift(g, 3, 'cancel'), 'drop', 'iPhone taking the touch away does nothing');
  assert.equal(F.touch(g, 20000, false, 4), true);
  assert.equal(F.lift(g, 4, 'up'), 'act', 'a real touch and lift on the fire still lights it or puts it out');
  // one answer saying WoW's chat is gone is a blip: the home stays up; two in a row close it
  assert.equal(F.chatOff(g, false, true), false);
  assert.equal(F.chatOff(g, true, true), false);
  assert.equal(F.chatOff(g, false, true), false);
  assert.equal(F.chatOff(g, false, true), true);
  assert.equal(F.chatOff(g, false, false), true, 'already off stays off');
  const r = await rig();
  try {
    const s = await r.as(JOSH).get('/firegate.js');
    assert.equal(s.status, 200, 'served to the phone');
    assert.match(await s.text(), /root\.FireGate/);
  } finally { await r.done(); }
});
