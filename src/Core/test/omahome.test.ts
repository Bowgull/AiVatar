// OmaHome's Aang side (omahome repo CONTRACT.md, 2026-12-01): chat alerts through ntfy and their rules, the whisper
// inbox, the Updates page (wow.json, the WowUp pass, changelogs that may be missing), errands kept on Aang, the bag
// snapshot riding the chat strip, /use, the app's config and expiry warning. Against the fake laptop; nothing here
// reaches the real laptop, WoW, ntfy or GitHub (every outside call goes to fakes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeLaptop } from './fakes/omashulaptop.ts';
import { OmashuRemote, Wowhead, type RemoteConfig } from '../src/omashuremote.ts';
import { parseBagsLine, parseChatLine, useLine } from '../src/omashu.ts';
import {
  addonEntries, alertsOf, BagSnapshot, byDay, ChatAlerts, cleanAlerts, cleanErrands, cleanInfo, cleanWowState, DEFAULT_ALERTS, ensureTopic,
  expiryPush, fetchChangelog, findErrands, headerText, HomeStore, loadWords, migrateErrands, ntfyRequest, updatePush, WhisperInbox, wowDiff, type Push,
} from '../src/omahome.ts';

const MAC = '02:00:5e:10:20:30', KEY = 'laptop-key-for-tests-only-0123456789', JOSH = 'josh-phone-key-0123456789abcdef', GUEST = 'guest-phone-key-0123456789abcdef';
const until = async (f: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await f()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error('timed out waiting');
};
const L = (raw: string, seq = 1) => parseChatLine(`12/01 18:${String(10 + (seq % 50)).padStart(2, '0')}:00.000  ${raw}`, seq)!;

// ------------------------------------------------------------------ pure rules

test('chat alerts: title, emoji tag and tap link per channel; switched-off channels and his own lines never alert', () => {
  const a = new ChatAlerts(), on = { ...DEFAULT_ALERTS, say: true };
  const w = a.decide(L('Tavi Ember whispers: anyone up for a dungeon'), 'Bunji', on, 0)!;
  assert.deepEqual(w, { title: 'Whisper · Tavi Ember', body: 'anyone up for a dungeon', tags: ['speech_balloon'], click: 'omahome://chat/whisper/Tavi%20Ember' });
  assert.equal(a.decide(L('[Guild] Morrowyn Ash: grats'), 'Bunji', on, 0)!.title, 'Guild · Morrowyn Ash');
  assert.deepEqual(a.decide(L('[Guild] Morrowyn Ash: grats'), 'Bunji', on, 0)!.tags, ['shield']);
  assert.deepEqual(a.decide(L('[Party] Hadrik Stone: inv me'), 'Bunji', on, 0)!.tags, ['crossed_swords']);
  assert.deepEqual(a.decide(L('Ana Reyes says: hi'), 'Bunji', on, 0)!.tags, ['left_speech_bubble']);
  assert.equal(a.decide(L('Ana Reyes says: hi'), 'Bunji', DEFAULT_ALERTS, 999_999), null, 'Say is off by default');
  assert.equal(a.decide(L('[Guild] Bunji Toastwalker: thanks all'), 'Bunji', on, 0), null, 'his own guild line');
  assert.equal(a.decide(L('To Tavi Ember: omw'), 'Bunji', on, 0), null, 'his own whisper out');
  assert.equal(a.decide(L('[2. Trade - City] Bellacoin: WTS stuff'), 'Bunji', on, 0), null, 'numbered channels never alert');
  assert.equal(a.decide(L('[Guild] Morrowyn Ash: x'), 'Bunji', { ...on, guild: false }, 0), null);
  assert.equal(a.decide(L('[Party] Hadrik Stone: x'), 'Bunji', { ...on, party: false }, 0), null);
  assert.equal(a.decide(L('Tavi Ember whispers: x'), 'Bunji', { ...on, whisper: false }, 0), null);
});

test('chat alerts: Say is rate limited to one alert per 30 s per sender; others are not', () => {
  const a = new ChatAlerts(), on = { ...DEFAULT_ALERTS, say: true };
  assert.ok(a.decide(L('Ana Reyes says: one'), 'Bunji', on, 1000));
  assert.equal(a.decide(L('Ana Reyes says: two'), 'Bunji', on, 20_000), null);
  assert.ok(a.decide(L('Thornwick Vale says: other person'), 'Bunji', on, 20_000));
  assert.ok(a.decide(L('Ana Reyes says: three'), 'Bunji', on, 31_000));
  assert.ok(a.decide(L('Tavi Ember whispers: a'), 'Bunji', on, 31_000));
  assert.ok(a.decide(L('Tavi Ember whispers: b'), 'Bunji', on, 31_001), 'whispers are never rate limited');
});

test('ntfy request: Title, Tags, Click headers; names outside ASCII go as RFC 2047; topic in the URL', () => {
  const r = ntfyRequest('https://ntfy.example/', 'omahome-abc', { title: 'Whisper · Fox', body: 'hi', tags: ['speech_balloon'], click: 'omahome://chat/whisper/Fox' });
  assert.equal(r.url, 'https://ntfy.example/omahome-abc');
  const h = r.init.headers as Record<string, string>;
  assert.equal(h.Tags, 'speech_balloon'); assert.equal(h.Click, 'omahome://chat/whisper/Fox');
  assert.match(h.Title, /^=\?UTF-8\?B\?/);
  assert.equal(Buffer.from(h.Title.slice(10, -2), 'base64').toString('utf8'), 'Whisper · Fox');
  assert.equal(headerText('Guild x'), 'Guild x');
  assert.equal(r.init.body, 'hi');
});

test('alert switches: all five booleans or refused; the topic is made once, long and random', () => {
  assert.deepEqual(cleanAlerts({ say: true, guild: false, party: true, whisper: true, updates: false }), { say: true, guild: false, party: true, whisper: true, updates: false });
  assert.equal(cleanAlerts({ say: true }), null);
  assert.equal(cleanAlerts({ say: 1, guild: false, party: true, whisper: true, updates: false }), null);
  assert.deepEqual(alertsOf(undefined), DEFAULT_ALERTS);
  const n: { topic?: string } = {};
  assert.equal(ensureTopic(n), true); const t = n.topic!;
  assert.ok(t.length >= 30 && /^[A-Za-z0-9_-]+$/.test(t));
  assert.equal(ensureTopic(n), false); assert.equal(n.topic, t);
});

test('whisper inbox: counts by person, opening one clears only that one, total for the Chat tab', () => {
  const i = new WhisperInbox();
  i.add('Tavi Ember'); i.add('Tavi Ember-Forever'); i.add('Ana Reyes');
  assert.deepEqual(i.unread, { 'Tavi Ember': 2, 'Ana Reyes': 1 });
  assert.equal(i.total(), 3);
  assert.equal(i.seen('Tavi Ember'), true); assert.equal(i.seen('Tavi Ember'), false);
  assert.equal(i.total(), 1);
  assert.deepEqual(new WhisperInbox({ 'Ana Reyes': 2, bad: -1, x: 'y' }).unread, { 'Ana Reyes': 2 });
});

test('updates: wow.json cleaned; first reading is the baseline; a patch, a new out-of-date add-on and a new Lua error are big', () => {
  assert.equal(cleanWowState({}), null);
  const a = cleanWowState({ version: '1.60.1.70938', interface: 16001, addonsOutOfDate: [], luaErrors: [], told: true })!;
  assert.deepEqual(wowDiff(null, a, 1), []);
  const b = cleanWowState({ version: '1.60.1.71205', updatedFrom: '1.60.1.70938', addonsOutOfDate: ['OmaPad'], luaErrors: ['OmaChat\\core.lua:12: attempt to index nil'] })!;
  const d = wowDiff(a, b, 5);
  assert.deepEqual(d.map(e => [e.kind, e.name, e.big]), [['wow', 'WoW', true], ['outdated', 'OmaPad', true], ['lua', 'OmaChat', true]]);
  assert.equal(d[0].from, '1.60.1.70938'); assert.equal(d[0].to, '1.60.1.71205'); assert.equal(d[0].text, null);
  assert.deepEqual(wowDiff(b, b, 9), [], 'nothing new, nothing told');
  assert.ok(updatePush(d[0])!.title.includes('WoW'));
});

test('updates: the WowUp pass becomes entries once; only our own Oma add-ons are big; grouped by day, newest first', () => {
  const seen = new Set<string>();
  const e = addonEntries([{ name: 'Polestar', from: '0.4.4.1', to: '0.4.5' }, { name: 'OmaGuide', from: '1.2', to: '1.3' }], seen, Date.UTC(2026, 11, 1, 12));
  assert.deepEqual(e.map(x => [x.name, x.big, x.ours]), [['Polestar', false, false], ['OmaGuide', true, true]]);
  assert.equal(updatePush(e[0]), null, 'routine add-on updates make no alert');
  assert.ok(updatePush(e[1]));
  assert.deepEqual(addonEntries([{ name: 'Polestar', from: '0.4.4.1', to: '0.4.5' }], seen, 2), [], 'same pass read twice');
  const days = byDay([...e, { at: Date.UTC(2026, 10, 29, 12), kind: 'addon', name: 'Old', big: false }]);
  assert.equal(days.length, 2); assert.equal(days[0].items.length, 2); assert.equal(days[1].items[0].name, 'Old');
});

test('changelog: GitHub release body for the version; no notes, a 404 or no source give null and a link, never made up', async () => {
  const calls: string[] = [];
  const gh = (status: number, body: unknown) => (async (u: string | URL | Request) => { calls.push(String(u)); return new Response(JSON.stringify(body), { status }); }) as typeof fetch;
  const ours = { at: 1, kind: 'addon' as const, name: 'OmaGuide', from: '1.2', to: '1.3', big: true };
  const hit = await fetchChangelog(ours, gh(200, [{ tag_name: 'OmaGuide-1.3', body: 'Fixed guide tabs.\r\n', html_url: 'https://github.com/Bowgull/oma-suite/releases/tag/OmaGuide-1.3' }]));
  assert.deepEqual(hit, { text: 'Fixed guide tabs.', link: 'https://github.com/Bowgull/oma-suite/releases/tag/OmaGuide-1.3' });
  assert.match(calls[0], /api\.github\.com\/repos\/Bowgull\/oma-suite\/releases/);
  assert.deepEqual(await fetchChangelog(ours, gh(200, [{ tag_name: 'OmaGuide-1.3', body: '' }])), { text: null, link: 'https://github.com/Bowgull/oma-suite/releases' });
  assert.deepEqual(await fetchChangelog(ours, gh(404, { message: 'Not Found' })), { text: null, link: 'https://github.com/Bowgull/oma-suite/releases' });
  assert.deepEqual(await fetchChangelog(ours, gh(200, [{ tag_name: 'OmaPad-9', body: 'other' }])), { text: null, link: 'https://github.com/Bowgull/oma-suite/releases' });
  const before = calls.length;
  const none = await fetchChangelog({ ...ours, name: 'Questie' }, gh(200, []));
  assert.equal(none.text, null); assert.match(none.link, /curseforge\.com.*Questie/); assert.equal(calls.length, before, 'no source, no call');
  const thrown = await fetchChangelog(ours, (async () => { throw new Error('offline'); }) as typeof fetch);
  assert.equal(thrown.text, null);
});

test('errands: quantity only on items; notes keep your words; the old phone list migrates once and adds up', () => {
  assert.deepEqual(cleanErrands([{ n: 'Linen Cloth', id: 2589, q: 1, c: 20 }, { n: 'first aid', kind: 'note', c: 4 }, { n: '' }, { n: 'Learn First Aid', kind: 'train', where: 'Nurse Neela · Brill' }]), [
    { n: 'Linen Cloth', kind: 'item', id: 2589, q: 1, c: 20, done: false },
    { n: 'first aid', kind: 'note', done: false },
    { n: 'Learn First Aid', kind: 'train', where: 'Nurse Neela · Brill', done: false },
  ]);
  assert.equal(cleanErrands('x'), null);
  const have = cleanErrands([{ n: 'Linen Cloth', id: 2589, c: 5 }])!;
  const m = migrateErrands(have, [{ n: 'linen cloth', id: 2589, q: 1, c: 3, done: false }, { n: 'Mageweave', id: 0, q: 1, c: 2 }]);
  assert.equal(m[0].c, 8); assert.equal(m.length, 2); assert.equal(m[1].kind, 'note', 'an old free-text row (no item) becomes a note');
});

test('errand search: trainers and skills, quests and places, best match first', () => {
  const f = findErrands('first aid', 'Undercity');
  assert.equal(f.best!.kind, 'train'); assert.equal(f.best!.n, 'Learn First Aid'); assert.ok(f.score <= 1);
  assert.match(f.best!.where, /Brill|Undercity/, 'the nearest trainer to Undercity');
  assert.equal(findErrands('hidden enem', 'Orgrimmar').best!.kind, 'quest');
  assert.equal(findErrands('two-handed axes', '').best!.n, 'Learn Two-Handed Axes');
  assert.equal(findErrands('brill', '').places[0].n, 'Brill');
  assert.equal(findErrands('x', '').best, null);
});

test('bags: the exact OmaChat lines parse; a snapshot counts only once all parts of one list are in; out of range refused', () => {
  const a = parseBagsLine('12/01 18:40:01.250  {omashu-bags} 12 1/2 0.1.6948.1,0.2.2589.20,0.3.858.5');
  assert.deepEqual(a, { list: 12, i: 1, n: 2, slots: [{ bag: 0, slot: 1, id: 6948, count: 1 }, { bag: 0, slot: 2, id: 2589, count: 20 }, { bag: 0, slot: 3, id: 858, count: 5 }] });
  const b = parseBagsLine('12/01 18:40:01.251  {omashu-bags} 12 2/2 1.4.4540.12');
  assert.deepEqual(parseBagsLine('12/01 18:40:02.000  {omashu-bags} 13 0/0'), { list: 13, i: 0, n: 0, slots: [] });
  assert.equal(parseBagsLine('{omashu-bags} 12 1/2 5.1.6948.1'), null, 'bag 5');
  assert.equal(parseBagsLine('{omashu-bags} 12 1/2 0.37.6948.1'), null, 'slot 37');
  assert.equal(parseBagsLine('{omashu-bags} 12 1/2 0.1.6948.0'), null, 'count 0');
  assert.equal(parseBagsLine('{omashu-bags} 12 3/2 0.1.6948.1'), null);
  assert.equal(parseBagsLine('[Guild] Someone: {omashu-bags} looks like this'), null);
  assert.equal(parseBagsLine('{omashu-bags} 12 1/1 ' + Array.from({ length: 16 }, (_, k) => `0.${k + 1}.6948.1`).join(',')), null, 'more than 15 a part');
  const s = new BagSnapshot();
  assert.equal(s.take(a!, 10), false); assert.equal(s.slots, null);
  assert.equal(s.take(b!, 11), true); assert.equal(s.slots!.length, 4); assert.equal(s.at, 11);
  s.take(parseBagsLine('{omashu-bags} 13 0/0')!, 12); assert.deepEqual(s.slots, []);
  assert.equal(useLine({ bag: 0, slot: 3 }), '/use 0 3');
  assert.equal(useLine({ bag: 5, slot: 3 }), null); assert.equal(useLine({ bag: 0, slot: 0 }), null); assert.equal(useLine({ bag: '0', slot: 3 }), null);
});

test('app info and the one expiry warning 24 h before', () => {
  assert.deepEqual(cleanInfo({ version: '1.0 (3)', expires: '2026-12-08T10:00:00Z' }), { version: '1.0 (3)', expires: '2026-12-08T10:00:00Z' });
  assert.deepEqual(cleanInfo({ version: '1.0', expires: null }), { version: '1.0', expires: null });
  assert.equal(cleanInfo({ version: '1.0', expires: 'soon' }), null);
  const info = { version: '1', expires: '2026-12-08T10:00:00Z' }, ex = Date.parse(info.expires);
  assert.equal(expiryPush(info, null, ex - 30 * 3600_000), null, 'too early');
  assert.ok(expiryPush(info, null, ex - 23 * 3600_000));
  assert.equal(expiryPush(info, info.expires, ex - 23 * 3600_000), null, 'already warned');
  assert.equal(expiryPush(info, null, ex + 1), null, 'already gone');
});

test('word list: built in when the file is missing; read from the file with a version that changes with it', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'omahome-words-'));
  try {
    assert.equal(loadWords(path.join(dir, 'none.json')).version, 'builtin-1');
    const f = path.join(dir, 'w.json');
    writeFileSync(f, JSON.stringify({ hints: ['LFG'], phrases: ['Orgrimmar', 'Linen Cloth'], map: [['on my way', 'omw']], source: 'x', counts: {} }));
    const w = loadWords(f);
    assert.deepEqual([w.hints, w.phrases, w.map], [['LFG'], ['Orgrimmar', 'Linen Cloth'], [['on my way', 'omw']]]);
    assert.match(w.version, /^w\d+-\d+$/);
    writeFileSync(f, JSON.stringify({ hints: ['LFG', 'WTS'], phrases: [], map: [] }));
    const w2 = loadWords(f);
    assert.notEqual(w2.version, w.version); assert.deepEqual(w2.hints, ['LFG', 'WTS']); assert.ok(w2.map.length > 5, 'empty map: the built-in one');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the store survives a restart and drops broken parts', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'omahome-state-'));
  try {
    const f = path.join(dir, 's.json');
    const a = new HomeStore(f); a.s.inbox['Tavi Ember'] = 2; a.s.errands = cleanErrands([{ n: 'Linen Cloth', id: 2589, c: 2 }])!; a.save();
    const b = new HomeStore(f);
    assert.deepEqual(b.s.inbox, { 'Tavi Ember': 2 }); assert.equal(b.s.errands[0].c, 2);
    writeFileSync(f, '{ broken');
    assert.deepEqual(new HomeStore(f).s.errands, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ end to end, against the fake laptop

async function rig(o: { ntfy?: RemoteConfig['ntfy']; wowhead?: Wowhead; wordsFile?: string } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'omahome-rig-'));
  const lap = new FakeLaptop({ key: KEY, mac: MAC });
  await lap.start();
  const cfg: RemoteConfig = { port: 0, laptop: { url: lap.url, key: KEY, mac: MAC, broadcast: ['127.0.0.1'], wakePort: lap.udpPort, movePort: 47999 },
    phones: [{ name: 'Josh', key: JOSH, chat: true }, { name: 'Guest', key: GUEST }], ntfy: o.ntfy };
  const pushes: Push[] = [], external: string[] = [], saved: RemoteConfig[] = [];
  const remote = new OmashuRemote({ cfg, host: '127.0.0.1', tickMs: { busy: 40, idle: 40 }, log: () => {}, missGraceMs: 400, wowhead: o.wowhead,
    stateFile: path.join(dir, 'omahome-state.json'), wordsFile: o.wordsFile ?? path.join(dir, 'none.json'),
    push: p => { pushes.push(p); }, external: (async (u: string | URL | Request) => { external.push(String(u)); return new Response('[]', { status: 404 }); }) as typeof fetch,
    saveCfg: c => saved.push(JSON.parse(JSON.stringify(c))) });
  const port = await remote.start();
  const base = `http://127.0.0.1:${port}`;
  const as = (key: string) => ({
    get: (p: string) => fetch(base + p, { headers: { cookie: `omashu=${key}` } }),
    post: (p: string, b: unknown = {}) => fetch(base + p, { method: 'POST', headers: { cookie: `omashu=${key}`, 'Content-Type': 'application/json', 'x-omashu': '1' }, body: JSON.stringify(b) }),
  });
  const poll = async () => (await as(JOSH).get('/api/poll')).json() as Promise<Record<string, any>>;
  return { lap, remote, as, poll, pushes, external, saved, cfg, dir, done: async () => { await remote.stop(); await lap.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

test('new chat lines push alerts for switched-on channels only, never the backlog, never his own; whispers fill the inbox', async () => {
  const r = await rig({ ntfy: { topic: 'omahome-test-topic-0123456789abcdef', alerts: { say: false, guild: true, party: false, whisper: true, updates: true } } });
  try {
    r.lap.startWow();
    r.lap.log('Old Friend whispers: from before Aang looked');       // backlog
    await until(async () => ((await r.poll()).lines ?? []).length >= 1);
    await until(async () => true);
    r.lap.log('Tavi Ember whispers: anyone up for a dungeon later');
    r.lap.log('[Guild] Morrowyn Ash: grats!');
    r.lap.log('[Party] Hadrik Stone: inv me');                       // party switched off
    r.lap.log('Ana Reyes says: hello');                              // say switched off
    await until(() => r.pushes.length >= 2);
    await new Promise(z => setTimeout(z, 200));
    assert.deepEqual(r.pushes.map(p => p.title), ['Whisper · Tavi Ember', 'Guild · Morrowyn Ash']);
    assert.equal(r.pushes[0].click, 'omahome://chat/whisper/Tavi%20Ember');
    const p = await r.poll();
    assert.deepEqual(p.inbox, { 'Tavi Ember': 1 }, 'the backlog whisper is not counted again');
    const s = await (await r.as(JOSH).post('/api/inbox/seen', { name: 'Tavi Ember' })).json();
    assert.deepEqual(s.inbox, {});
    assert.deepEqual(JSON.parse(readFileSync(path.join(r.dir, 'omahome-state.json'), 'utf8')).inbox, {}, 'kept on disk for app restarts');
  } finally { await r.done(); }
});

test('bag lines never show in chat; GET /api/bags; POST /api/use sends exactly one /use line', async () => {
  const fake = new Wowhead('classic', (async () => new Response('{}', { status: 404 })) as typeof fetch);
  const r = await rig({ wowhead: fake });
  try {
    r.lap.startWow();
    r.lap.ahItems = [['Linen Cloth', 1, 2, 2589] as unknown as [string, number]];
    r.lap.log('{omashu-bags} 12 1/2 0.1.6948.1,0.2.2589.20,0.3.858.5');
    r.lap.log('{omashu-bags} 12 2/2 1.4.4540.12');
    r.lap.log('[Guild] Morrowyn Ash: after the bags');
    await until(async () => ((await r.poll()).lines ?? []).length === 1);
    assert.ok(!(await r.poll()).lines.some((l: any) => JSON.stringify(l).includes('omashu-bags')));
    const b = await (await r.as(JOSH).get('/api/bags')).json();
    assert.equal(b.bags.length, 4); assert.ok(b.at);
    assert.deepEqual(b.bags[0], { bag: 0, slot: 1, id: 6948, count: 1 });
    assert.equal((await r.as(GUEST).get('/api/bags')).status, 403);
    const typed = r.lap.typed.length;
    const u = await r.as(JOSH).post('/api/use', { bag: 0, slot: 3 });
    assert.equal(u.status, 200);
    assert.equal(r.lap.typed.length, typed + 1); assert.equal(r.lap.typed.at(-1), '/use 0 3');
    assert.equal((await r.as(JOSH).post('/api/use', { bag: 9, slot: 3 })).status, 400);
    assert.equal(r.lap.typed.length, typed + 1, 'a refused tap sends nothing');
  } finally { await r.done(); }
});

test('errands live on Aang: save, migrate the old phone list once, tick automatic rows, search', async () => {
  const r = await rig();
  try {
    let j = await (await r.as(JOSH).get('/api/errands')).json();
    assert.deepEqual(j, { list: [], autoDone: [], migrated: false });
    j = await (await r.as(JOSH).post('/api/errands', { migrate: [{ n: 'Linen Cloth', id: 2589, q: 1, c: 3 }] })).json();
    assert.equal(j.list.length, 1); assert.equal(j.migrated, true);
    j = await (await r.as(JOSH).post('/api/errands', { migrate: [{ n: 'Again', id: 0, q: 1, c: 1 }] })).json();
    assert.equal(j.list.length, 1, 'only once');
    j = await (await r.as(JOSH).post('/api/errands', { list: [...j.list, { n: 'first aid', kind: 'note' }] })).json();
    assert.equal(j.list[1].kind, 'note'); assert.equal(j.list[1].c, undefined);
    j = await (await r.as(JOSH).post('/api/errands', { autoDone: ['train:14'] })).json();
    assert.deepEqual(j.autoDone, ['train:14']);
    assert.equal((await r.as(JOSH).post('/api/errands', { list: 'x' })).status, 400);
    const f = await (await r.as(JOSH).get('/api/errands/find?q=first%20aid')).json();
    assert.equal(f.best.n, 'Learn First Aid');
  } finally { await r.done(); }
});

test('updates: wow.json and the WowUp pass reach /api/updates; pushes only for the big ones; changelog fetch stays on the fake', async () => {
  const r = await rig({ ntfy: { topic: 'omahome-test-topic-0123456789abcdef' } });
  try {
    r.lap.awake = true;
    r.lap.wowJson = { version: '1.60.1.70938', addonsOutOfDate: [], luaErrors: [] };
    await r.remote.watchUpdates();
    assert.deepEqual((await (await r.as(JOSH).get('/api/updates')).json()).days, [], 'the first reading is the baseline');
    r.lap.wowJson = { version: '1.60.1.71205', addonsOutOfDate: [], luaErrors: [] };
    r.lap.addonsDone = [{ name: 'Polestar', from: '0.4.4.1', to: '0.4.5' }, { name: 'OmaGuide', from: '1.2', to: '1.3' }];
    await r.remote.watchUpdates();
    const u = await (await r.as(JOSH).get('/api/updates')).json();
    assert.deepEqual(u.days[0].items.map((e: any) => e.kind + ':' + e.name).sort(), ['addon:OmaGuide', 'addon:Polestar', 'wow:WoW']);
    assert.ok(u.days[0].items.every((e: any) => e.text === null || typeof e.text === 'string'));
    assert.deepEqual(r.pushes.map(p => p.title).sort(), ['OmaGuide updated', 'WoW updated']);
    assert.ok(r.external.every(x => x.startsWith('https://api.github.com/')), 'only the fake internet');
    await r.remote.watchUpdates();
    assert.equal(r.pushes.length, 2, 'the same pass read again tells nothing');
    r.lap.wowJson = null;   // an older laptop with no /wow door
    await r.remote.watchUpdates();
    assert.equal(r.pushes.length, 2);
  } finally { await r.done(); }
});

test('updates switch off: the Updates page still fills, no push', async () => {
  const r = await rig({ ntfy: { topic: 'omahome-test-topic-0123456789abcdef', alerts: { ...DEFAULT_ALERTS, updates: false } } });
  try {
    r.lap.awake = true;
    r.lap.wowJson = { version: '1', addonsOutOfDate: [], luaErrors: [] }; await r.remote.watchUpdates();
    r.lap.wowJson = { version: '2', addonsOutOfDate: ['OmaPad'], luaErrors: [] }; await r.remote.watchUpdates();
    assert.equal(r.pushes.length, 0);
    assert.equal((await (await r.as(JOSH).get('/api/updates')).json()).days[0].items.length, 2);
  } finally { await r.done(); }
});

test('config: mouse lane, switches and the small word list; phrases on their own door; topic made and saved on first use', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'omahome-w-'));
  const wf = path.join(dir, 'omahome-words.json');
  writeFileSync(wf, JSON.stringify({ hints: ['LFG', 'omw'], phrases: ['Orgrimmar', 'Linen Cloth'], map: [['on my way', 'omw']], source: 'Polestar Codex', counts: {} }));
  const r = await rig({ wordsFile: wf });
  try {
    const c = await (await r.as(JOSH).get('/api/omahome/config')).json();
    assert.deepEqual(c.mouse, { host: '127.0.0.1', port: 47999, key: KEY });
    assert.deepEqual(c.alerts, DEFAULT_ALERTS);
    assert.deepEqual(c.words.hints, ['LFG', 'omw']); assert.equal(c.words.phrases, undefined, 'phrases are not in config');
    const w = await (await r.as(JOSH).get('/api/omahome/words')).json();
    assert.deepEqual(w, { version: c.words.version, phrases: ['Orgrimmar', 'Linen Cloth'] });
    assert.ok(r.saved.at(-1)!.ntfy!.topic!.startsWith('omahome-'), 'topic saved in Aang\'s own config');
    assert.equal((await r.as(GUEST).get('/api/omahome/config')).status, 403);
    const a = await r.as(JOSH).post('/api/omahome/alerts', { say: true, guild: true, party: false, whisper: true, updates: false });
    assert.equal(a.status, 200);
    assert.deepEqual(r.saved.at(-1)!.ntfy!.alerts, { say: true, guild: true, party: false, whisper: true, updates: false });
    assert.equal((await r.as(JOSH).post('/api/omahome/alerts', { say: true })).status, 400);
    const ex = new Date(Date.now() + 20 * 3600_000).toISOString();
    assert.equal((await r.as(JOSH).post('/api/omahome/info', { version: '1.0 (1)', expires: ex })).status, 200);
    assert.equal(r.pushes.filter(p => p.title.includes('runs out')).length, 1);
    await r.as(JOSH).post('/api/omahome/info', { version: '1.0 (1)', expires: ex });
    assert.equal(r.pushes.filter(p => p.title.includes('runs out')).length, 1, 'one warning only');
  } finally { await r.done(); rmSync(dir, { recursive: true, force: true }); }
});
