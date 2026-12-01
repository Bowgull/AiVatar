// A fake Omashu laptop: Couch Mode's side of the phone remote, exactly as the contract in the omashu repo
// (reports/phone-remote-contract.md) says, so the remote can be built and tested without touching the real laptop.
// It sleeps (no answer at all) until a Wake-on-LAN packet for its MAC address reaches its UDP port.
//
// Run on its own for a look in a browser: node --no-warnings test/omashu-dev.ts
import http from 'node:http';
import dgram from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { freeCommand } from '../../src/omashu.ts';

const EMOTE_CMDS: string[] = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '..', 'assets', 'omashu', 'emotes.json'), 'utf8'))
  .pages.flatMap((p: { emotes: [string, string][] }) => p.emotes.map(e => e[1]));

/** The contract's allow-list, copied as text (not imported) so a drift between the two sides fails a test. */
const ALLOW = [
  String.raw`^/(s|g|p) (?!/)[^|\r\n\x00-\x1f]{1,255}$`,
  String.raw`^/[1-9] (?!/)[^|\r\n\x00-\x1f]{1,255}$`,
  String.raw`^/w [^\s/|\\]{2,24} [^\s/|\\]{2,24} (?!/)[^|\r\n\x00-\x1f]{1,255}$`,
  String.raw`^/(invite|friend|ignore|who) [^\s/|\\]{2,24}( [^\s/|\\]{2,24})?$`,
  String.raw`^/roll$`,
  String.raw`^/reload$`,
  String.raw`^/omq [1-9]\d{0,5}$`,   // Add to Polestar (sheet 27): Couch Mode's own allow-list needs this line too
  String.raw`^/cu rich (on|off)$`,
  String.raw`^/cu max ([1-9]\d{0,3}g( [1-9]\d?s)?|[1-9]\d?s)$`,
  // the emotes: the same emotes.json Couch Mode reads (mockup 10)
  String.raw`^/(` + EMOTE_CMDS.join('|') + String.raw`)( [^\s/|\\]{2,24}( [^\s/|\\]{2,24})?)?$`,
].map(s => new RegExp(s));

export interface FakeOpts { key: string; mac: string; me?: string; wakeDelayMs?: number; host?: string }

export class FakeLaptop {
  awake = false;
  swaps = 0;
  addonUpdates = 0;
  addonsRunning = false;
  musicUp = true; musicBal = 50; musicDone: unknown[] = [];
  musicStatus: unknown = { device_name: 'Omashu', paused: false, stopped: false, track: { name: 'Marrakesh', artist_names: ['re os'], album_name: 'Marrakesh', album_cover_url: 'https://i.scdn.co/image/ab67616d00001e02f06f2ede8bd703940402eb4e', position: 162474, duration: 185581 } };
  addonsDone: unknown[] = [];
  /** C:\\Omashu\\state\\wow.json as Couch Mode's GET /wow would serve it; null = no such door (404). */
  wowJson: unknown = null;
  /** Awake but the fire is out: no picture, no game, campfire closed. */
  dark = false;
  wakePosts = 0;
  /** An older laptop: no /wake, and /power sleeps it. */
  old = false;
  game: 'zelda' | 'wow' | null = null;
  session: string | null = null;
  lines: { seq: number; raw: string; cls?: string }[] = [];
  seq = 0;
  /** What Couch Mode typed into WoW. */
  typed: string[] = [];
  /** aux's search box on screen (the auction house open), and what Couch Mode typed into it. */
  ah = false;
  pricesAsked = '';
  win: 'improved' | 'game' | null = null;
  typing = false;
  typed: unknown[] = [];
  searched: string[] = [];
  /** aux's item list as Couch Mode serves it. */
  ahItems: [string, number][] = [['Tin Ore', 1], ['Tin Bar', 1], ['Copper Ore', 1], ['Thunderfury', 5]];
  /** OmaBook's newest save as Couch Mode's GET /book serves it (null until a character saved), aux's prices, and the ids asked. */
  bookSave: unknown = null;
  bookPrices: Record<string, number> = {};
  /** /ah/prices' days per item ([day, lowest, market, listed]); null = the fixed answer the remote tests expect */
  ahHistory: Record<string, [number, number, number, number][]> | null = null;
  bookIds: string[] = [];
  /** What the trackpad sent, in order. */
  mouse: Record<string, unknown>[] = [];
  powerPosts = 0;
  /** How long a game takes to close after /power (the real WoW took ~40 s on 2026-11-11). While it closes, Couch Mode
   *  answers /wake and /power with 409 busy (couch.ps1: one thing at a time) and /state still says lit. */
  closeMs = 20;
  closing = false;
  /** The real /chat/send answers about 1.5 s late (it closes WoW's controller chat box first). */
  sendDelayMs = 0;
  /** A slow /state (a busy laptop), and how many /state asks were open at once at most. */
  stateDelayMs = 0;
  stateOpen = 0;
  stateOpenMax = 0;
  wakePackets = 0;
  port = 0;
  udpPort = 0;
  private http: http.Server | null = null;
  private udp: dgram.Socket | null = null;
  private o: FakeOpts;
  constructor(o: FakeOpts) { this.o = o; }

  async start(): Promise<void> {
    const host = this.o.host ?? '127.0.0.1';
    this.http = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>(r => this.http!.listen(0, host, () => r()));
    this.port = (this.http.address() as { port: number }).port;
    this.udp = dgram.createSocket('udp4');
    this.udp.on('message', m => this.packet(m));
    await new Promise<void>(r => this.udp!.bind(0, host, () => r()));
    this.udpPort = this.udp.address().port;
  }
  async stop(): Promise<void> {
    this.udp?.close();
    this.http?.closeAllConnections();
    await new Promise<void>(r => this.http ? this.http.close(() => r()) : r());
  }
  get url() { return `http://127.0.0.1:${this.port}`; }

  private packet(m: Buffer) {
    const mac = Buffer.from(this.o.mac.replace(/[:-]/g, ''), 'hex');
    const good = m.length === 102 && m.subarray(0, 6).every(b => b === 0xff) && Array.from({ length: 16 }, (_, i) => m.subarray(6 + i * 6, 12 + i * 6).equals(mac)).every(Boolean);
    if (!good) return;
    this.wakePackets++;
    setTimeout(() => { this.awake = true; }, this.o.wakeDelayMs ?? 0);
  }

  // ---------- the game, for tests and the dev page ----------
  startWow() { this.awake = true; this.game = 'wow'; this.session = randomBytes(4).toString('hex'); this.lines = []; this.seq = 0; }
  stopWow() { this.game = null; this.session = null; this.lines = []; this.seq = 0; }
  /** A line as Couch Mode serves it (WoWChatLog.txt's format, link codes kept, "MM/DD" with leading zeros). */
  log(body: string, at = new Date(), cls?: string) {
    if (!this.session) return;
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    this.lines.push({ seq: ++this.seq, raw: `${p(at.getMonth() + 1)}/${p(at.getDate())} ${p(at.getHours())}:${p(at.getMinutes())}:${p(at.getSeconds())}.${p(at.getMilliseconds(), 3)}  ${body}` , ...(cls ? { cls } : {}) });
    if (this.lines.length > 1000) this.lines.shift();
  }
  /** What WoW would echo into the log after a line is typed. */
  private echo(line: string) {
    const me = this.o.me ?? 'Josh', m = line.match(/^\/(\S+)\s?(.*)$/)!;
    const [cmd, rest] = [m[1], m[2]];
    if (cmd === 's') this.log(`${me} says: ${rest}`);
    else if (cmd === 'g') this.log(`[Guild] ${me}: ${rest}`);
    else if (cmd === 'p') this.log(`[Party] ${me}: ${rest}`);
    else if (/^\d$/.test(cmd)) this.log(`[${cmd}. ${cmd === '1' ? 'General - Elwynn Forest' : cmd === '2' ? 'Trade - City' : 'LookingForGroup'}] ${me}: ${rest}`);
    else if (cmd === 'w') { const [a, b, ...t] = rest.split(' '); this.log(`To ${a} ${b}: ${t.join(' ')}`); }
    else if (cmd === 'who') this.log(`${rest}: Level 13 Human Mage - Elwynn Forest`);
    else if (cmd === 'roll') this.log(`${me} rolls ${1 + Math.floor(Math.random() * 100)} (1-100)`);
    else if (cmd === 'invite') this.log(`You have invited ${rest} to join your group.`);
    else if (cmd === 'friend') this.log(`${rest} added to friends.`);
    else if (cmd === 'ignore') this.log(`${rest} is now being ignored.`);
    else if (cmd === 'omq') this.log(`Polestar: quest ${rest} opened in a new guide tab.`);   // OmaGuide's /omq (sheet 27)
    else this.log(rest ? `You ${cmd} at ${rest}.` : `You ${cmd}.`);           // an emote, roughly as WoW words it
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    // Asleep: nothing answers, as with the real laptop.
    if (!this.awake) { req.socket.destroy(); return; }
    if (req.headers['x-omashu-key'] !== this.o.key) { res.writeHead(403).end(); return; }
    const url = new URL(req.url ?? '/', 'http://x');
    const j = (code: number, v: unknown) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(v));
    if (req.method === 'GET' && url.pathname === '/state') {
      this.stateOpenMax = Math.max(this.stateOpenMax, ++this.stateOpen);
      setTimeout(() => { this.stateOpen--; j(200, { up: this.game !== null, mode: this.game ? 'hide' : 'show', n: 1, game: this.game, ...(this.old ? {} : { dark: this.dark }) }); }, this.stateDelayMs);
      return;
    }
    if (req.method === 'POST' && (url.pathname === '/power' || url.pathname === '/wake') && this.closing) { res.writeHead(409).end('busy'); return; }
    if (req.method === 'POST' && url.pathname === '/power') {
      this.powerPosts++;
      res.writeHead(200).end('ok');
      this.closing = true;
      setTimeout(() => { this.closing = false; this.stopWow(); if (this.old) this.awake = false; else this.dark = true; }, this.closeMs);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/wake' && !this.old) {
      this.wakePosts++;
      res.writeHead(200).end('ok');
      setTimeout(() => { this.dark = false; }, this.o.wakeDelayMs ?? 20);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/chat') {
      if (!this.session) { j(200, { session: null, seq: 0, lines: [] }); return; }
      const after = Number(url.searchParams.get('after')) || 0;
      j(200, { session: this.session, seq: this.seq, ah: this.ah, win: this.win, typing: this.typing, lines: this.lines.filter(l => l.seq > after).slice(0, 500) });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/chat/send') {
      let b = '';
      req.on('data', d => { b += d; });
      req.on('end', () => {
        let line = '';
        try { line = String(JSON.parse(b).line ?? ''); } catch { /* refused below */ }
        if (line.length > 255 || !(ALLOW.some(r => r.test(line)) || freeCommand(line))) { j(400, { ok: false, why: 'refused' }); return; }   // his own commands (sheet 31), as Couch Mode
        if (this.game !== 'wow') { j(409, { ok: false, why: 'not-in-wow' }); return; }
        this.typed.push(line);
        this.echo(line);
        setTimeout(() => j(200, { ok: true }), this.sendDelayMs);
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/book') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(x => /^\d{1,7}$/.test(x)).slice(0, 80);
      this.bookIds = ids;
      const prices = Object.fromEntries(Object.entries(this.bookPrices).filter(([k]) => ids.includes(k)));
      j(200, { at: this.bookSave ? '2026-11-26T20:00:00.000Z' : null, book: this.bookSave, prices });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/mouse') {
      let b = '';
      req.on('data', d => { b += d; });
      req.on('end', () => {
        let m: Record<string, unknown> = {};
        try { m = JSON.parse(b); } catch { j(400, { ok: false, why: 'refused' }); return; }
        if (this.game !== 'wow') { j(409, { ok: false, why: 'not-in-wow' }); return; }
        this.mouse.push(m);
        j(200, { ok: true, us: 10 });
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/ah/items') { j(200, { at: '2026-11-11T00:00:00.000Z', items: this.ahItems }); return; }
    if (req.method === 'GET' && url.pathname === '/ah/prices') { this.pricesAsked = url.searchParams.get('ids') ?? ''; if (this.ahHistory) { const want = this.pricesAsked.split(','); j(200, { at: '2026-11-28T00:00:00.000Z', items: Object.fromEntries(Object.entries(this.ahHistory).filter(([k]) => want.includes(k))) }); return; } j(200, { at: '2026-11-27T00:00:00.000Z', items: { 2770: [[20783, 93, 99, 11618], [20784, 78, 213, 3638]], 2771: [[20784, -5, 'x', 1]] } }); return; }
    if (req.method === 'POST' && url.pathname === '/type') {
      let b = '';
      req.on('data', d => { b += d; });
      req.on('end', () => {
        if (!this.typing) { j(409, { ok: false, why: 'no-box' }); return; }
        try { this.typed.push(JSON.parse(b)); } catch { j(400, { ok: false, why: 'refused' }); return; }
        j(200, { ok: true });
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/music') { j(200, this.musicUp ? { up: true, bal: this.musicBal, at: 1, status: this.musicStatus } : { up: false, bal: this.musicBal, at: 1 }); return; }
    if (req.method === 'POST' && (url.pathname === '/music/do' || url.pathname === '/music/bal')) {
      let b = ''; req.on('data', d => { b += d; });
      req.on('end', () => {
        const v = JSON.parse(b || '{}');
        if (url.pathname === '/music/bal') { this.musicBal = v.bal; j(200, { ok: true, bal: v.bal }); return; }
        this.musicDone.push(v); const st = this.musicStatus as { paused?: boolean } | null;
        if (st && (v.do === 'play' || v.do === 'pause')) st.paused = v.do === 'pause';
        j(this.musicUp ? 200 : 409, this.musicUp ? { ok: true } : { ok: false, why: 'asleep' });
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/addons/update') {
      if (this.addonsRunning) { j(409, { ok: false, why: 'busy' }); return; }
      this.addonUpdates++; this.addonsRunning = true; j(200, { ok: true }); return;
    }
    if (req.method === 'GET' && url.pathname === '/wow') { if (this.wowJson === null) { res.writeHead(404).end(); return; } j(200, this.wowJson); return; }   // OmaHome's Updates: the watcher file
    if (req.method === 'GET' && url.pathname === '/addons') { j(200, { running: this.addonsRunning, asked: null, done: this.addonsDone }); return; }
    if (req.method === 'POST' && url.pathname === '/ah/swap') {
      if (this.game !== 'wow') { j(409, { ok: false, why: 'not-in-wow' }); return; }
      if (!this.ah) { j(409, { ok: false, why: 'no-ah' }); return; }
      this.swaps++; j(200, { ok: true }); return;
    }
    if (req.method === 'POST' && url.pathname === '/ah/search') {
      let b = '';
      req.on('data', d => { b += d; });
      req.on('end', () => {
        let text = '';
        try { text = String(JSON.parse(b).text ?? ''); } catch { /* refused below */ }
        if (!text || text.length > 60 || /[\x00-\x1f|\\]/.test(text)) { j(400, { ok: false, why: 'refused' }); return; }
        if (this.game !== 'wow') { j(409, { ok: false, why: 'not-in-wow' }); return; }
        if (!this.ah) { j(409, { ok: false, why: 'no-ah' }); return; }
        this.searched.push(text);
        j(200, { ok: true });
      });
      return;
    }
    res.writeHead(404).end();
  }
}
