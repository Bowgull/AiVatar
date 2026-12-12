// A look at the fire remote in a browser without the real laptop: the fake laptop (awake, WoW up, people chatting)
// and the remote on 127.0.0.1:47880. Tooltips use the real Wowhead. Not a test (node --test only runs *.test.ts).
//   node --no-warnings test/omashu-dev.ts      then open the printed link at phone size
// The OmaHome e2e runs (test/e2e-omahome, the omahome repo's Simulator test) also set:
//   OMAHOME_CODEX / OMAHOME_WORDS   the word files ('' = none; CI has no real files), CHAT_MS (0 = no chatter),
//   DEV_CONTROL=<port>              a test-only door on 127.0.0.1 to the fake laptop: GET /state (what it was sent),
//                                   POST /set {ah, win, typing, wow}, POST /say {line, cls} (a chat line as WoW would log it)
import { FakeLaptop } from './fakes/omashulaptop.ts';
import { OmashuRemote } from '../src/omashuremote.ts';
import os from 'node:os';
import path from 'node:path';

const MAC = '02:00:5e:10:20:30', KEY = 'dev-laptop-key-0123456789abcdef', PHONE = 'dev-phone-key-0123456789abcdef';
const lap = new FakeLaptop({ key: KEY, mac: MAC });
await lap.start();
if (process.argv.includes('--asleep')) lap.awake = false; else lap.startWow();
lap.closeMs = Number(process.env.CLOSE_MS ?? 20);
// the Paladin Book (sheet 18): Bunji as OmaBook would save him (--allset: nothing to do)
const allset = process.argv.includes('--allset');
lap.bookSave = { class: 'PALADIN', name: 'Bunji', level: 8, money: 32000, xp: 410, xpMax: 1000, zone: 'Duskwood', at: Math.floor(Date.now() / 1000) - 360,
  unspent: allset ? 0 : 1, talents: {},
  skills: { 'Two-Handed Maces': 115 }, spells: ['Devotion Aura', 'Blessing of Might', 'Seal of Righteousness', 'Judgement', 'Holy Strike', 'Holy Light', 'Hammer of Justice', 'Seal of the Crusader', 'Divine Protection'], fresh: allset ? [] : ['Hammer of Justice'],
  train: allset ? [] : [{ name: 'Lay on Hands', lvl: 10, rank: 1, cost: 300 }, { name: 'Seal of Fury', lvl: 10, rank: 1, cost: 300 }, { name: 'Seal of Righteousness', lvl: 10, rank: 2, cost: 300 }, { name: 'Devotion Aura', lvl: 10, rank: 2, cost: 300 }], weapon: { id: 7230, dps: 19.71, sub: 5 }, done: allset ? { 1806: true, 78093: true } : {},
  bags: allset ? { 4542: 14, 1205: 18, 1710: 5, 3241: 3 } : { 5480: 8, 1179: 12, 3241: 1 },
  cu: { rich: false, max: 50000, list: allset ? [] : [{ id: 2264, name: 'Mantle of Thieves', slot: 'Shoulder', price: 11000, pct: 64 }, { id: 15562, name: "Brutish Breastplate", slot: 'Chest', price: 4500, pct: 31 }, { id: 6380, name: 'Inscribed Buckler', slot: 'Off Hand', price: 2200, pct: 12 }] } };
lap.bookPrices = { 929: 1800, 1710: 15000, 3241: 900 };
// --ah: the auction house is open in game with Improved's window up (the Mouse page shows the pad under the search and
// the window lever); --ah-game: the same with the game's own window up
if (process.argv.includes('--ah') || process.argv.includes('--ah-game')) {
  lap.ah = true;
  lap.win = process.argv.includes('--ah-game') ? 'game' : 'improved';
  lap.ahItems = [['Linen Cloth', 1, 3, 2589], ['Linen Bandage', 1, 2, 1251], ['Bolt of Linen Cloth', 1, 2, 2996], ['Heavy Linen Bandage', 1, 1, 2581], ['Linen Bag', 2, 1, 4238], ['Copper Ore', 1, 3, 2770]] as unknown as [string, number][];
  const d = Math.floor(Date.now() / 86400000);
  lap.ahHistory = { 2589: [[d - 1, 32, 31, 400], [d, 31, 31, 380]], 1251: [[d - 1, 11, 10, 20], [d, 10, 10, 14]], 2996: [[d, 70, 69, 8]], 2581: [[d, 20, 20, 31]], 4238: [[d - 1, 199, 199, 4], [d, 197, 199, 3]] };
}   // e.g. CLOSE_MS=6000: a slow close like the real WoW's
// the Gold page's hourly prices (one day of the real file, 2026-12-12)
const PRICES = { v: 1, u: Math.floor(Date.now() / 1000), i: JSON.parse(process.env.DEV_PRICES || '{"3369":[1777,1200,2364,3233,12],"3357":[1200,1000,1100,500,12],"3356":[700,600,900,500,12],"4234":[900,800,1000,900,12],"4304":[1400,1300,1200,700,12],"7909":[1120,1050,1400,620,12],"2592":[310,300,395,2100,12],"4306":[500,480,610,1900,12]}') };
const remote = new OmashuRemote({
  cfg: { port: Number(process.env.PORT ?? 47880), laptop: { url: lap.url, key: KEY, mac: MAC, broadcast: ['127.0.0.1'], wakePort: lap.udpPort }, phones: [{ name: 'Josh', key: PHONE, chat: true }] },
  host: '127.0.0.1',
  // OmaHome: pushes are only printed, the internet for changelogs is a fake, and Aang's state lives in a throwaway file
  // OmaGuide's release notes come from this fake GitHub, so its card has notes and an Explain key
  push: p => { console.log(`[push] ${p.title}: ${p.body}`); },
  external: (async (u: string | URL | Request) => String(u).includes('horde.json') ? new Response(JSON.stringify(PRICES)) : String(u).includes('oma-suite') ? new Response(JSON.stringify([{ tag_name: 'OmaGuide-1.3', body: 'Fixed guide tabs forgetting their step after a reload. Dungeon pick-up guides now include follow-up quests.' }]), { status: 200 }) : new Response('[]', { status: 404 })) as typeof fetch,
  // "Explain this": a canned answer after a short wait; the dev page never calls Claude
  explain: async () => { await new Promise(r => setTimeout(r, 1200)); return 'Your guide tabs remember where you were after a reload now, and dungeon guides also point you at the follow-up quests. Nothing to do on your end.'; },
  codexFile: process.env.OMAHOME_CODEX ?? path.join(os.homedir(), 'Library', 'Application Support', 'Aang', 'omahome-codex.json'),
  stateFile: process.env.OMAHOME_STATE ?? path.join(os.tmpdir(), `omahome-dev-${process.pid}.json`),
  wordsFile: process.env.OMAHOME_WORDS ?? path.join(os.homedir(), 'Library', 'Application Support', 'Aang', 'omahome-words.json'),
});
const port = await remote.start();
console.log(`fire remote: http://127.0.0.1:${port}/pair/${PHONE}`);
const say = [
  '[1. General - Elwynn Forest] Thornwick Vale: anyone know where the tomb weed is',
  '[Guild] Morrowyn Ash: grats on 11!',
  '[2. Trade - City] Bellacoin: WTS |cff1eff00|Hitem:2289::::::::12:::::::|h[Scroll of Strength II]|h|r 2g',
  '[Guild] Hadrik Stone: who wants to run |cffffff00|Hquest:2040:22|h[Underground Assault]|h|r later',
  'Morrowyn Ash whispers: you around for a dungeon?',
  '[Party] Hadrik Stone: inv me',
  'Bujuju Banton has earned the achievement [Level 11]!',
  '[Guild] Bujuju Banton: thanks all',
  'Hadrik Stone whispers: bring a mage too if you can',
  '[4. LookingForGroup] Ana Reyes: LF2M Deadmines, need heals',
  'To Hadrik Stone: yeah once I hit 18',
  'Hadrik Stone whispers: perfect, got a spare |cff1eff00|Hitem:2289::::::::12:::::::|h[Scroll of Strength II]|h|r if you want it',
];
// the speakers' classes, as the strip carries them (sheet 30's crests and name colours)
const CLS: Record<string, string> = { 'Thornwick Vale': 'ROGUE', 'Morrowyn Ash': 'MAGE', Bellacoin: 'ROGUE', 'Hadrik Stone': 'WARRIOR', 'Bujuju Banton': 'WARLOCK', 'Ana Reyes': 'SHAMAN' };
const clsOf = (l: string) => Object.keys(CLS).find(n => l.includes(n + ':') || l.startsWith(n + ' whispers'));
const say1 = (l: string) => { const n = clsOf(l); lap.log(l, new Date(), n ? CLS[n] : undefined); };
let i = 0;
for (; i < 12; i++) say1(say[i]);
// the guild list, as OmashuChatLog sends it (sheet 11)
const GUILD = ['Morrowyn Ash|14|MAGE|Silverpine Forest', 'Hadrik Stone|12|WARRIOR|Undercity', 'Thornwick Vale|9|ROGUE|Tirisfal Glades', 'Ana Reyes|8|SHAMAN|Durotar', 'Bujuju Banton|7|WARLOCK|Tirisfal Glades'];
GUILD.forEach((g, k) => lap.log(`{omashu-guild} 1 ${k + 1}/${GUILD.length} ${g}`));
const CHAT_MS = Number(process.env.CHAT_MS ?? 8000);
if (CHAT_MS > 0) setInterval(() => { if (lap.game === 'wow') say1(say[i++ % say.length]); }, CHAT_MS);
// OmaHome: a bag snapshot as OmaChat sends it, and an update pass (wow.json bumped, two add-ons)
lap.log('{omashu-bags} 3 1/2 0.1.6948.1,0.2.2589.20,0.3.858.5,0.4.4540.12,0.5.159.8');
lap.log('{omashu-bags} 3 2/2 1.1.2287.6,1.2.765.14,1.3.2447.9');
// what OmaChat sends live (2026-12-12): Bunji, level 31, the point for Reverence not spent yet
lap.log('{omashu-me} Bunji|PALADIN|31|6200|10000|310500|1|0|Desolace|Shadowprey Village');
lap.log('{omashu-skills} 1 1/1 Herbalism=174;Skinning=199');
lap.wowJson = { version: '1.60.1.71139', addonsOutOfDate: [], luaErrors: [] };
setTimeout(() => { lap.wowJson = { version: '1.60.1.71205', updatedFrom: '1.60.1.71139', addonsOutOfDate: [], luaErrors: [] };
  lap.addonsDone = [{ name: 'Polestar', from: '0.4.4.1', to: '0.4.5' }, { name: 'OmaGuide', from: '1.2', to: '1.3' }]; void remote.watchUpdates(); }, 3000);

// the e2e runs' door to the fake laptop (DEV_CONTROL=<port>): never on in a normal dev run, only ever on 127.0.0.1
if (process.env.DEV_CONTROL) {
  const http = await import('node:http');
  const body = (req: import('node:http').IncomingMessage) => new Promise<Record<string, unknown>>(r => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
  const ctl = http.createServer(async (req, res) => {
    const j = (v: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(v));
    if (req.method === 'GET' && req.url === '/state') { j({ typed: lap.typed, swaps: lap.swaps, searched: lap.searched, mouse: lap.mouse.length, ah: lap.ah, win: lap.win, typing: lap.typing, game: lap.game }); return; }
    if (req.method === 'POST' && req.url === '/set') {
      const b = await body(req);
      if (typeof b.ah === 'boolean') lap.ah = b.ah;
      if (b.win === 'improved' || b.win === 'game' || b.win === null) lap.win = b.win;
      if (typeof b.typing === 'boolean') lap.typing = b.typing;
      if (b.wow === true) lap.startWow(); else if (b.wow === false) lap.stopWow();
      j({ ok: true }); return;
    }
    if (req.method === 'POST' && req.url === '/say') {
      const b = await body(req);
      for (const l of Array.isArray(b.lines) ? b.lines : [b.line]) if (typeof l === 'string') lap.log(l, new Date(), typeof b.cls === 'string' ? b.cls : clsOf(l) ? CLS[clsOf(l)!] : undefined);
      j({ ok: true, seq: lap.seq }); return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(r => ctl.listen(Number(process.env.DEV_CONTROL), '127.0.0.1', () => r()));
  console.log(`dev control: http://127.0.0.1:${process.env.DEV_CONTROL}`);
}
