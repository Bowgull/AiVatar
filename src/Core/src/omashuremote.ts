// The phone fire remote for Omashu (his couch laptop), served by Aang on the Mac (omashu PLAN Phase 13, MAC.md M3).
// Approved mockups: mockups/omashu/remote/02-fire-remote-live.html (the fire) and 06-wow-chat.html (WoW chat).
//
// Phones on the home Wi-Fi open a page here; only this process talks to the laptop. The laptop's side is the contract in
// the omashu repo (reports/phone-remote-contract.md), faked in test/fakes/omashulaptop.ts:
//   GET /state ("dark": the fire is out; no answer = asleep or off the network), POST /wake (screen on, campfire
//   back), POST /power (the fire out: the laptop goes dark, it does not sleep), GET /chat?after=, POST /chat/send, all
//   with X-Omashu-Key. When /wake gets no answer, a Wake-on-LAN packet goes from here instead. Item, quest and spell tooltips are looked up on Wowhead from here.
//
// Who may use it: a home (private LAN) address AND a paired phone (a key in omashu-remote.json, set as a cookie by
// opening its /pair/<key> link once). The fire is for every paired phone; WoW chat only for phones with "chat": true
// (Joshua's). Chat history is this WoW session only: it is dropped when WoW closes.
import http from 'node:http';
import dgram from 'node:dgram';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { buildLine, CATALOG, CATALOG_FILE, cleanFavourites, isHomeAddress, magicPacket, macBytes, parseBagsLine, parseChatLine, parseGuildLine, parseMeLine, parseRanksLine, type LiveMe, tooltipLines, useLine, type ChatLine, type GuildMember, type SendAsk, type TipLine } from './omashu.ts';
import { writeFileAtomic } from './atomic.ts';
import { addonEntries, alertsOf, BagSnapshot, byDay, ChatAlerts, cleanAlerts, cleanErrands, cleanExplain, cleanInfo, cleanWowState, ensureTopic, explainAsk, expiryPush, FOREGROUND_MS, fetchChangelog, findErrands, HomeStore, loadCodex, loadWords, migrateErrands, postNtfy, readVoice, updateKey, updatePush, wowDiff, WhisperInbox, type NtfyCfg, type Push, type UpdateEntry, type WowState } from './omahome.ts';
import { GOLD_IDS, goldView, PRICE_URL, readPrices, tickList, type GoldView, type PriceFile } from './omagold.ts';
import { makeBook, spike, PRICE_IDS, TREE, DESC, PATH, TALENT_PAD, ICONS, type BookView, type PriceDay } from './omashubook.ts';

export const REMOTE_PORT = 47880;
const ASSETS = path.join(import.meta.dirname, '..', 'assets', 'omashu');

export interface PhoneEntry { name: string; key: string; chat?: boolean; /** Emote favourites (commands), set from the phone. */ favourites?: string[] }
export interface RemoteConfig {
  enabled?: boolean;
  port?: number;
  /** The laptop, from omashu's handoff/laptop.md (never committed). */
  laptop: { url: string; key: string; mac?: string; broadcast?: string[]; wakePort?: number; /** The trackpad's fast lane (UDP), default 47801. */ movePort?: number };
  phones: PhoneEntry[];
  /** Wowhead's data set for WoW Forever: "classic" (default), "" for retail, or another of its paths. */
  wowhead?: string;
  /** OmaHome's pushes (CONTRACT.md): the ntfy topic (made on first use) and the five alert switches. */
  ntfy?: NtfyCfg;
  /** OmaHome's Updates page: add-on name -> GitHub owner/repo for its changelog (our Oma add-ons are known already). */
  updates?: { sources?: Record<string, string> };
}

/** The settings file, or null when the remote is not set up. Phones without a key get one (and the file is saved). */
export function loadRemoteConfig(file: string): RemoteConfig | null {
  if (!existsSync(file)) return null;
  let cfg: RemoteConfig;
  try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { console.error(`omashu remote: ${file} is not valid JSON: ${(e as Error).message}`); return null; }
  if (!cfg || typeof cfg !== 'object' || !cfg.laptop || typeof cfg.laptop.url !== 'string') { console.error(`omashu remote: ${file} has no laptop.url`); return null; }
  if (!Array.isArray(cfg.phones)) cfg.phones = [];
  let changed = false;
  for (const p of cfg.phones) if (typeof p.key !== 'string' || p.key.length < 20) { p.key = randomBytes(24).toString('base64url'); changed = true; }
  if (changed) writeFileAtomic(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  return cfg;
}

// ------------------------------------------------------------------ the laptop

type Fetch = typeof fetch;
/** Where the phone sends trackpad moves (UDP). Run on the Mac, that is the laptop in the settings. Run on the laptop
 *  itself (2026-12-11), the settings say 127.0.0.1, which on the phone is the phone: then it is the address the phone
 *  reached this server on, the laptop's home Wi-Fi address. */
export function mouseHost(laptopUrl: string, localAddress: string | undefined): string {
  let h = ''; try { h = new URL(laptopUrl).hostname.replace(/^\[|\]$/g, ''); } catch { /* no address */ }
  if (h === 'localhost' || h === '::1' || /^127\./.test(h)) return String(localAddress ?? '').replace(/^::ffff:/i, '') || h;
  return h;
}

export interface MouseAsk { dx?: number; dy?: number; w?: number; b?: 'l' | 'r'; d?: boolean; park?: boolean }
/** A trackpad message from the phone, or null when it isn't one: finite numbers in range, known buttons only. */
export function cleanMouse(v: unknown): MouseAsk | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>, m: MouseAsk = {};
  for (const k of ['dx', 'dy'] as const) if (o[k] !== undefined) { const n = Number(o[k]); if (!Number.isFinite(n) || Math.abs(n) > 4000) return null; m[k] = Math.round(n * 100) / 100; }
  if (o.w !== undefined) { const n = Number(o.w); if (!Number.isInteger(n) || Math.abs(n) > 20) return null; if (n) m.w = n; }
  if (o.b !== undefined) { if (o.b !== 'l' && o.b !== 'r' || typeof o.d !== 'boolean') return null; m.b = o.b; m.d = o.d; }
  if (o.park === true) m.park = true;
  return Object.keys(m).length ? m : null;
}
export type AhWindow = 'improved' | 'game' | null;
export type AhItem = [string, number, number, number];
/** One typing step from the phone: letters to add, and/or a key (back = n backspaces). */
export interface TypeMsg { t?: string; k?: 'tab' | 'enter' | 'back'; n?: number }
/** null = not a valid typing step. */
export function typeMsg(b: unknown): TypeMsg | null {
  if (!b || typeof b !== 'object') return null;
  const { t, k, n } = b as Record<string, unknown>;
  const m: TypeMsg = {};
  if (t !== undefined) { if (typeof t !== 'string' || !t || t.length > 60 || /[\x00-\x1f|]/.test(t)) return null; m.t = t; }
  if (k !== undefined) { if (k !== 'tab' && k !== 'enter' && k !== 'back') return null; m.k = k; }
  if (m.k === 'back') { if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 60) return null; m.n = n; }
  return m.t || m.k ? m : null;
}
export interface ChatBatch { session: string | null; seq: number; ah?: boolean; win?: AhWindow; typing?: boolean; lines: { seq: number; raw: string; cls?: string }[] }

export class Laptop {
  private cfg: RemoteConfig['laptop'];
  private fetchFn: Fetch;
  constructor(cfg: RemoteConfig['laptop'], fetchFn: Fetch = fetch) { this.cfg = cfg; this.fetchFn = fetchFn; }
  private async call(p: string, init: RequestInit = {}, ms = 1500): Promise<Response | null> {
    try {
      return await this.fetchFn(this.cfg.url.replace(/\/$/, '') + p, {
        ...init, headers: { 'X-Omashu-Key': this.cfg.key, ...(init.headers as Record<string, string> ?? {}) }, signal: AbortSignal.timeout(ms),
      });
    } catch { return null; }
  }
  /** Null: no answer, so asleep (or off the network). Dark: awake, but the fire is out (no picture, no game). */
  async state(): Promise<{ game: 'zelda' | 'wow' | null; dark: boolean } | null> {
    const r = await this.call('/state');
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null) as { game?: unknown; dark?: unknown } | null;
    if (!j) return null;
    return { game: j.game === 'zelda' || j.game === 'wow' ? j.game : null, dark: j.dark === true };
  }
  /** Screen on, campfire back. 'busy' when it is mid-close (409); 'down' when it did not answer (or an older laptop). */
  async wake(): Promise<'ok' | 'busy' | 'down'> {
    const r = await this.call('/wake', { method: 'POST' }, 2500);
    return !r ? 'down' : r.ok ? 'ok' : r.status === 409 ? 'busy' : 'down';
  }
  async power(): Promise<'ok' | 'busy' | 'down'> {
    const r = await this.call('/power', { method: 'POST' }, 4000);
    return !r ? 'down' : r.ok ? 'ok' : r.status === 409 ? 'busy' : 'down';
  }
  async chat(after: number): Promise<ChatBatch | null> {
    const r = await this.call(`/chat?after=${Math.max(0, after | 0)}`);
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null) as ChatBatch | null;
    if (!j || !Array.isArray(j.lines)) return null;
    return { session: typeof j.session === 'string' ? j.session : null, seq: Number(j.seq) || 0, ah: j.ah === true, win: j.win === 'improved' || j.win === 'game' ? j.win : null, typing: j.typing === true, lines: j.lines.filter(l => l && typeof l.raw === 'string' && Number.isFinite(l.seq)) };
  }
  /** Auction search (sheet omashu/remote/14): the laptop types it into aux's search box, only if that box is on screen. */
  async ahSearch(text: string): Promise<{ ok: boolean; why?: string }> {
    const r = await this.call('/ah/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }, 5000);
    if (!r) return { ok: false, why: 'asleep' };
    const j = await r.json().catch(() => ({})) as { ok?: boolean; why?: string };
    return r.ok && j.ok !== false ? { ok: true } : { ok: false, why: String(j.why ?? r.status) };
  }
  /** Typing into any WoW text box (sheet omashu/remote/24): letters, Tab, Enter or backspaces, only while a game box has the keyboard. */
  async type(m: TypeMsg): Promise<{ ok: boolean; why?: string }> {
    const r = await this.call('/type', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) }, 3000);
    if (!r) return { ok: false, why: 'asleep' };
    const j = await r.json().catch(() => ({})) as { ok?: boolean; why?: string };
    return r.ok && j.ok !== false ? { ok: true } : { ok: false, why: String(j.why ?? r.status) };
  }
  /** The phone's Switch window button: ImprovedForever's auction window <-> the game's own (one key on the laptop). */
  async ahSwap(): Promise<{ ok: boolean; why?: string }> {
    const r = await this.call('/ah/swap', { method: 'POST' }, 3000);
    if (!r) return { ok: false, why: 'asleep' };
    const j = await r.json().catch(() => ({})) as { ok?: boolean; why?: string };
    return r.ok && j.ok !== false ? { ok: true } : { ok: false, why: String(j.why ?? r.status) };
  }
  /** Add-on updates (sheet 34): start WowUp's hidden pass on the laptop; WoW keeps running, the files go live at his next reload. */
  // ---- music (sheet 35 v3): go-librespot on the laptop, through Couch Mode's /music doors. Short timeouts: the phone
  // keeps its own picture moving and only needs the truth every second.
  async music(): Promise<{ up: boolean; bal: number; at: number; status?: unknown } | null> {
    const r = await this.call('/music', {}, 1200);
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null) as { up?: unknown; bal?: unknown; at?: unknown; status?: unknown } | null;
    if (!j) return null;
    return { up: j.up === true, bal: typeof j.bal === 'number' ? j.bal : 50, at: typeof j.at === 'number' ? j.at : 0, status: j.status };
  }
  async musicDo(ask: { do: string; pos?: number }): Promise<{ ok: boolean; why?: string }> {
    const r = await this.call('/music/do', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ask) }, 2500);
    if (!r) return { ok: false, why: 'asleep' };
    const j = await r.json().catch(() => ({})) as { ok?: boolean; why?: string };
    return r.ok && j.ok !== false ? { ok: true } : { ok: false, why: String(j.why ?? r.status) };
  }
  async musicBal(bal: number, drag: boolean): Promise<{ ok: boolean; why?: string }> {
    const r = await this.call('/music/bal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bal, drag }) }, 1500);
    if (!r) return { ok: false, why: 'asleep' };
    return { ok: r.ok };
  }
  async addonsUpdate(): Promise<{ ok: boolean; why?: string }> {
    const r = await this.call('/addons/update', { method: 'POST' }, 4000);
    if (!r) return { ok: false, why: 'asleep' };
    const j = await r.json().catch(() => ({})) as { ok?: boolean; why?: string };
    return r.ok && j.ok !== false ? { ok: true } : { ok: false, why: String(j.why ?? r.status) };
  }
  /** What that pass did: still running?, and each add-on it updated [name, from, to] (short, clean strings only). */
  async addons(): Promise<{ running: boolean; done: { name: string; from: string; to: string }[] } | null> {
    const r = await this.call('/addons', {}, 4000);
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null) as { running?: unknown; done?: unknown } | null;
    if (!j) return null;
    const ok = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 60 && !/[\x00-\x1f<>]/.test(v);
    const done = (Array.isArray(j.done) ? j.done : []).filter((d): d is { name: string; from: string; to: string } =>
      !!d && ok((d as { name?: unknown }).name) && ok((d as { from?: unknown }).from) && ok((d as { to?: unknown }).to)).slice(0, 60)
      .map(d => ({ name: d.name, from: d.from, to: d.to }));
    return { running: j.running === true, done };
  }
  /** Auctionable item names for the phone's suggestions (sheet omashu/remote/15): [name, quality, weight] from aux's own list
   *  (weight: +2 seen for sale, +1 trade good/consumable/reagent). */
  /** The auction list's prices (sheet 22): each asked item's last 14 days from Improved's saved file,
   *  [day, lowest, market, listed] in copper. Only clean numbers pass. */
  async ahPrices(ids: number[]): Promise<{ at: string | null; items: Record<string, [number, number, number, number][]> } | null> {
    const r = await this.call(`/ah/prices?ids=${ids.join(',')}`, {}, 8000);
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null) as { at?: unknown; items?: Record<string, unknown> } | null;
    if (!j || typeof j.items !== 'object' || !j.items) return null;
    const items: Record<string, [number, number, number, number][]> = {};
    for (const [k, v] of Object.entries(j.items)) {
      if (!/^\d{1,7}$/.test(k) || !Array.isArray(v)) continue;
      const days = v.filter((d): d is [number, number, number, number] => Array.isArray(d) && d.length === 4 && d.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)).slice(-14);
      if (days.length) items[k] = days;
    }
    return { at: typeof j.at === 'string' ? j.at : null, items };
  }
  /** [name, quality, weight, item id]: the id (from 2026-11-27) gives the suggestion its picture; 0 when the laptop is older. */
  async ahItems(): Promise<{ at: string | null; items: AhItem[] } | null> {
    const r = await this.call('/ah/items', {}, 8000);
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null) as { at?: unknown; items?: unknown } | null;
    if (!j || !Array.isArray(j.items)) return null;
    const items = (j.items as unknown[]).filter((x): x is [string, number, number?] => Array.isArray(x) && typeof x[0] === 'string' && x[0].length <= 100 && Number.isInteger(x[1]))
      .slice(0, 30000).map(x => [x[0], Math.max(0, Math.min(7, x[1])), Math.max(0, Math.min(3, Number(x[2]) || 0)), Number.isInteger(x[3]) && (x[3] as number) > 0 && (x[3] as number) < 1e7 ? x[3] as number : 0] as AhItem);
    return { at: typeof j.at === 'string' ? j.at : null, items };
  }
  /** The laptop's WoW watcher file (C:\\Omashu\\state\\wow.json) through Couch Mode's GET /wow; null when it has no such door yet. */
  async wow(): Promise<WowState | null> {
    const r = await this.call('/wow', {}, 3000);
    if (!r?.ok) return null;
    return cleanWowState(await r.json().catch(() => null));
  }
  /** The Paladin Book's data (sheet omashu/remote/18): OmaBook's save as of the last reload or logout, with aux's prices
   *  for the given items. book is null until a character has saved with OmaBook. */
  async book(ids: number[]): Promise<{ at: string | null; book: unknown; prices: Record<string, number> } | null> {
    const r = await this.call(`/book?ids=${ids.filter(i => Number.isInteger(i) && i > 0).slice(0, 80).join(',')}`, {}, 8000);
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null) as { at?: unknown; book?: unknown; prices?: unknown } | null;
    if (!j) return null;
    const prices: Record<string, number> = {};
    if (j.prices && typeof j.prices === 'object') for (const [k, v] of Object.entries(j.prices)) if (/^\d{1,7}$/.test(k) && typeof v === 'number' && v > 0) prices[k] = v;
    return { at: typeof j.at === 'string' ? j.at : null, book: j.book && typeof j.book === 'object' ? j.book : null, prices };
  }
/** One packet for the trackpad's fast lane (sheet 21, 2026-11-27): 36 bytes, "OMV1" | session | number | x | y |
   *  the first 8 bytes of HMAC-SHA256 (the laptop key) over the rest. x, y: how far the finger has moved the pointer in
   *  all since the pad opened, so a lost or late packet loses nothing (the laptop ignores older numbers). */
  static movePacket(key: string, sess: number, n: number, x: number, y: number): Buffer {
    const b = Buffer.alloc(36);
    b.write('OMV1', 0, 'ascii'); b.writeUInt32LE(sess >>> 0, 4); b.writeUInt32LE(n >>> 0, 8); b.writeDoubleLE(x, 12); b.writeDoubleLE(y, 20);
    createHmac('sha256', key).update(b.subarray(0, 28)).digest().copy(b, 28, 0, 8);
    return b;
  }
  private udp: dgram.Socket | null = null;
  /** Fire and forget: no answer, never waits (the laptop's own loop isn't involved). */
  move(sess: number, n: number, x: number, y: number): void {
    try {
      if (!this.udp) { this.udp = dgram.createSocket('udp4'); this.udp.on('error', () => { this.udp?.close(); this.udp = null; }); this.udp.unref(); }
      this.udp.send(Laptop.movePacket(this.cfg.key, sess, n, x, y), this.cfg.movePort ?? 47801, new URL(this.cfg.url).hostname);
    } catch { /* the next move tries again */ }
  }
  /** The phone's trackpad (sheet omashu/remote/19): one message of moves (pixels), a wheel turn, a button press or
   *  release, or park. The laptop acts only while WoW is playing and in front. ms is the round trip. */
  async mouse(m: MouseAsk): Promise<{ ok: boolean; why?: string; ms: number }> {
    const t0 = performance.now();
    const r = await this.call('/mouse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) }, 1500);
    const ms = Math.round(performance.now() - t0);
    if (!r) return { ok: false, why: 'asleep', ms };
    const j = await r.json().catch(() => ({})) as { ok?: boolean; why?: string };
    return r.ok && j.ok !== false ? { ok: true, ms } : { ok: false, why: String(j.why ?? r.status), ms };
  }
  async send(line: string): Promise<{ ok: boolean; why?: string }> {
    const r = await this.call('/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ line }) }, 5000);
    if (!r) return { ok: false, why: 'asleep' };
    const j = await r.json().catch(() => ({})) as { ok?: boolean; why?: string };
    return r.ok && j.ok !== false ? { ok: true } : { ok: false, why: String(j.why ?? r.status) };
  }
}

/** Wake-on-LAN: the magic packet to each address (the LAN broadcast and the laptop's own IP), UDP port 9. */
export function sendWake(mac: string, targets: string[], port = 9): Promise<void> {
  const pkt = magicPacket(mac);
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.once('error', e => { s.close(); reject(e); });
    s.bind(0, () => {
      s.setBroadcast(true);
      let left = targets.length;
      if (!left) { s.close(); resolve(); return; }
      for (const t of targets) s.send(pkt, port, t, () => { if (--left === 0) { s.close(); resolve(); } });
    });
  });
}

// ------------------------------------------------------------------ Wowhead

export interface Tip { name: string; kind: 'item' | 'quest' | 'spell'; q?: number; icon?: string; lines: TipLine[] }
const TYPE: Record<number, Tip['kind']> = { 3: 'item', 5: 'quest', 6: 'spell' };
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15';

/** Looks things up on Wowhead's public tooltip data: by id when the chat log kept link codes, by name when it did not. */
export class Wowhead {
  private cache = new Map<string, Tip | null>();
  private flavor: string;
  private fetchFn: Fetch;
  private hosts: { tip: string; search: string };
  constructor(flavor = 'classic', fetchFn: Fetch = fetch, hosts = { tip: 'https://nether.wowhead.com', search: 'https://www.wowhead.com' }) {
    this.flavor = flavor; this.fetchFn = fetchFn; this.hosts = hosts;
  }
  private get dir() { return this.flavor ? '/' + this.flavor.replace(/[^a-z0-9-]/gi, '') : ''; }
  private async json(url: string): Promise<unknown> {
    try {
      const r = await this.fetchFn(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  }
  async byId(kind: Tip['kind'], id: number): Promise<Tip | null> {
    const k = `${kind}:${id}`;
    if (this.cache.has(k)) return this.cache.get(k)!;
    const j = await this.json(`${this.hosts.tip}${this.dir}/tooltip/${kind}/${id}?locale=0`) as { name?: string; quality?: number; icon?: string; tooltip?: string } | null;
    const tip = j && typeof j.name === 'string' && typeof j.tooltip === 'string'
      ? { name: j.name, kind, ...(typeof j.quality === 'number' ? { q: j.quality } : {}), ...(typeof j.icon === 'string' && /^[a-z0-9_]{3,64}$/.test(j.icon) ? { icon: j.icon } : {}),
        // Classic's own tooltips show no item level; Wowhead adds one
        lines: tooltipLines(j.tooltip).filter(l => !(this.flavor === 'classic' && /^Item Level \d+$/.test(l.l))) } : null;
    if (tip || j) this.remember(k, tip);   // a network failure is not remembered, so it is tried again
    return tip;
  }
  async byName(name: string, want?: Tip['kind']): Promise<Tip | null> {
    const k = `name:${want ?? ''}:${name.toLowerCase()}`;
    if (this.cache.has(k)) return this.cache.get(k)!;
    const j = await this.json(`${this.hosts.search}${this.dir}/search/suggestions-template?q=${encodeURIComponent(name)}`) as { results?: { type: number; id: number; name: string }[] } | null;
    const same = (j?.results ?? []).filter(r => TYPE[r.type] && (!want || TYPE[r.type] === want) && String(r.name).toLowerCase() === name.toLowerCase());
    same.sort((a, b) => [3, 5, 6].indexOf(a.type) - [3, 5, 6].indexOf(b.type));
    const tip = same[0] ? await this.byId(TYPE[same[0].type], same[0].id) : null;
    if (tip || j) this.remember(k, tip);
    return tip;
  }
  private remember(k: string, v: Tip | null) { this.cache.set(k, v); while (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value!); }
}

// ------------------------------------------------------------------ the zone he is in

/** The zone a raw chat line says he is in: General and LocalDefense are per zone, so their tag carries it
 *  ("[1. General - Tirisfal Glades] ...", and WoW's own "Changed Channel: [1. General - Brill]"). Null when it doesn't. */
export function zoneFromRaw(raw: string): string | null {
  const b = String(raw ?? '').replace(/\|Hchannel:[^|]*\|h/g, '').replace(/\|h/g, '');
  const m = /^(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\s+)?(?:(?:Changed|Joined) Channel: )?\[\d{1,2}\. (?:General|LocalDefense) - ([^\]]{2,60})\]/.exec(b);
  return m ? m[1].trim() : null;
}
/** A Polestar quest the phone asks for (sheet 27, "Add to Polestar"): {omq: id}, an id 1..999999, nothing else. */
export function omqLine(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).length !== 1 || typeof o.omq !== 'number' || !Number.isInteger(o.omq) || o.omq < 1 || o.omq > 999999) return null;
  return `/omq ${o.omq}`;
}

/** A map of ranks sent in parts (skills, talents): swapped in only once every part of one list arrived. */
class RanksSnapshot {
  ranks: Record<string, number> | null = null;
  private parts: { list: number; n: number; got: (Record<string, number> | undefined)[] } | null = null;
  take(p: { list: number; i: number; n: number; ranks: Record<string, number> }): boolean {
    if (p.n === 0) { this.ranks = {}; this.parts = null; return true; }
    if (!this.parts || this.parts.list !== p.list || this.parts.n !== p.n) this.parts = { list: p.list, n: p.n, got: new Array(p.n) };
    this.parts.got[p.i - 1] = p.ranks;
    let have = 0; for (let k = 0; k < p.n; k++) if (this.parts.got[k]) have++;
    if (have < p.n) return false;
    this.ranks = Object.assign({}, ...this.parts.got); this.parts = null;
    return true;
  }
  clear() { this.ranks = null; this.parts = null; }
}
const CITIES = new Set(['Orgrimmar', 'Undercity', 'Thunder Bluff', 'Silvermoon City', 'Shattrath City']);
const PRICES_FRESH_MS = 3600_000, PRICES_RETRY_MS = 300_000;
/** A sale can reach his bags a moment after he closes the auction house. */
const AH_GRACE_MS = 10_000;

// ------------------------------------------------------------------ the service

export type Fire = 'out' | 'waking' | 'lit' | 'sleeping';
const MISS_GRACE_MS = 30_000;   // 30 s with no answer before WoW counts as gone (a loading screen can take a while)
const WAKE_GIVE_UP_MS = 120_000;
const SLEEP_GIVE_UP_MS = 150_000;   // Couch Mode waits up to 90 s for Zelda to close, then forces it
const KEEP_LINES = 2000;
const CHAT_BATCH = 500;    // the most lines the laptop's /chat answers with at once

export interface RemoteOpts {
  cfg: RemoteConfig;
  fetch?: Fetch;
  wowhead?: Wowhead;
  wake?: (mac: string, targets: string[], port: number) => Promise<void>;
  log?: (s: string) => void;
  now?: () => number;
  /** Fast polling for tests. */
  tickMs?: { busy: number; idle: number };
  /** How long WoW may go unanswered before it counts as gone (MISS_GRACE_MS; tests shorten it). */
  missGraceMs?: number;
  host?: string;
  /** Where item icons not shipped with the book come from (tests point it at a fake). */
  iconHost?: string;
  /** Saves the settings file after a phone changes its favourites (core.ts writes omashu-remote.json). */
  saveCfg?: (cfg: RemoteConfig) => void;
  /** OmaHome (2026-12-01): where Aang keeps the inbox, errands and updates (omahome-state.json), and the word list. */
  stateFile?: string | null;
  wordsFile?: string;
  /** A push to the phone. Default: ntfy.sh with the topic from the settings. Tests pass their own. */
  push?: (p: Push) => Promise<boolean> | boolean | void;
  /** The internet for pushes and changelogs (tests pass a fake; default fetch). */
  external?: Fetch;
  /** Polestar Codex's quests and places for the errands search (omahome-codex.json); missing = that group is absent. */
  codexFile?: string;
  /** "Explain this" on an update card: one Claude turn (core.ts: the quick model), null when it could not answer.
   *  Left out, the button answers that nobody is there to explain. Tests pass a stub; nothing real is ever called. */
  explain?: (prompt: string, system: string, facts: string) => Promise<string | null>;
  /** His voice guide (default ~/.claude/skills/job-hunt/references/voice.md), read when a tap asks. */
  voiceFile?: string;
}

export class OmashuRemote {
  readonly laptop: Laptop;
  private readonly wowhead: Wowhead;
  private server: http.Server | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  port = 0;

  fire: Fire = 'out';
  game: 'zelda' | 'wow' | null = null;
  private since = 0;          // when 'waking' or 'sleeping' began
  private misses = 0;         // answers in a row the laptop did not give while WoW was running
  private missSince = 0;      // when the first of those went unanswered
  private lookedAt = 0;       // the last time a phone asked
  private session: string | null = null;
  private after = 0;
  private primed = false;     // the first batch of a session is backlog: shown, never buzzed
  lines: ChatLine[] = [];
  whispers = 0;
  /** aux's search box is on screen in WoW (the auction house is open): the phone shows its Auction tab. */
  ah = false;
  /** Which auction window is on the TV, for the trackpad's lever (sheet 21): ImprovedForever's or the game's own. */
  ahWin: AhWindow = null;
  typing = false;
  private padAt = -Infinity;
  private tally = { asks: 0, slowMs: 0 };
  /** aux's auctionable items, fetched from the laptop while at the auction house (at most every 5 minutes). */
  items: { at: string | null; items: AhItem[] } | null = null;
  /** item id -> Wowhead icon name, for the suggestions' pictures */
  private itemIcons = new Map<number, string | null>();
  /** 'item123' -> Wowhead icon name, for links in chat (sheet 30) */
  private linkIcons = new Map<string, string | null>();
  private itemsAskedAt = 0;
  /** The Paladin Book (sheet 18): made from the newest OmaBook save while WoW runs; null when that save isn't a paladin. */
  book: BookView | null = null;
  private bookAskedAt = 0;
  /** What the book was made from, so a live level, talent or bag change makes it again without asking the laptop. */
  private bookRaw: { save: Record<string, unknown> | null; prices: Record<string, number>; hist: Record<string, PriceDay[]>; names: Record<string, string> } | null = null;
  /** Live from OmaChat while he plays (2026-12-12); null until it speaks (or with an older OmaChat). */
  live: LiveMe | null = null;
  private readonly ranks: Record<'skills' | 'talents', RanksSnapshot> = { skills: new RanksSnapshot(), talents: new RanksSnapshot() };
  /** The hourly price file for Gold. */
  private prices: PriceFile | null = null;
  private pricesAskedAt = -Infinity;
  private pricesAsk: Promise<void> | null = null;
  /** Goes up whenever the list changes, so every phone page knows to read it again. */
  private listRev = 1;
  private ahAt = -Infinity;
  private bookRev = 1;
  private bookSig = '';
  /** Who in the guild is online (sheet 11): the last complete list from the add-on; null until one arrives. */
  guild: GuildMember[] | null = null;
  private guildParts: { list: number; n: number; got: (GuildMember | undefined)[] } | null = null;
  /** The zone the chat last said he is in. */
  private chatZone: string | null = null;
  private tickRunning: Promise<void> | null = null;
  private tickAgain = false;  // asked for a look while one was running: one more right after it
  private ticked = false;     // the first look has finished: until then /api/poll knows nothing true

  /** OmaHome: what Aang keeps for the app, chat alerts, the whisper inbox and the bag snapshot. */
  readonly home: HomeStore;
  private readonly chatAlerts = new ChatAlerts();
  /** When a chat phone last polled with the app on screen (?fg=1): no alerts while it's open. */
  private phoneFrontAt = -Infinity;
  inbox: WhisperInbox;
  readonly bags = new BagSnapshot();
  private updatesAskedAt = -Infinity;
  private bagNames = new Map<number, string | null>();
  /** "Explain this" asks still running, by update: a second tap waits on the first instead of asking again. */
  private explaining = new Map<string, Promise<string | null>>();

  private o: RemoteOpts;
  constructor(o: RemoteOpts) {
    this.o = o;
    this.home = new HomeStore(o.stateFile ?? null);
    this.inbox = new WhisperInbox(this.home.s.inbox);
    this.home.s.inbox = this.inbox.unread;
    this.laptop = new Laptop(o.cfg.laptop, o.fetch);
    this.wowhead = o.wowhead ?? new Wowhead(o.cfg.wowhead ?? 'classic');
  }
  private now() { return this.o.now?.() ?? Date.now(); }
  private log(s: string) { (this.o.log ?? console.log)(`omashu remote: ${s}`); }

  async start(): Promise<number> {
    this.server = http.createServer((req, res) => { void this.handle(req, res).catch(e => { this.log(`error: ${(e as Error).message}`); if (!res.headersSent) res.writeHead(500).end(); }); });
    await new Promise<void>((resolve, reject) => { this.server!.once('error', reject); this.server!.listen(this.o.cfg.port ?? REMOTE_PORT, this.o.host ?? '0.0.0.0', () => resolve()); });
    const a = this.server.address();
    this.port = typeof a === 'object' && a ? a.port : 0;
    this.schedule(0);
    return this.port;
  }
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.tickRunning;
    await new Promise<void>(r => this.server ? this.server.close(() => r()) : r());
    this.server?.closeAllConnections?.();
  }

  // ---------- watching the laptop ----------
  private schedule(ms: number) {
    if (this.stopped) return;
    // 2026-11-26: a send, wake or sleep during a look used to start a second one beside it, and both counted the same blip
    if (this.tickRunning) { this.tickAgain = true; return; }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.tickRunning = this.tick().finally(() => {
        this.tickRunning = null; this.ticked = true;
        const again = this.tickAgain; this.tickAgain = false;
        this.schedule(again ? 0 : this.pace());
      });
    }, ms);
  }
  private pace(): number {
    const t = this.o.tickMs ?? { busy: 2000, idle: 10_000 };
    const busy = this.game === 'wow' || this.fire === 'waking' || this.fire === 'sleeping' || this.now() - this.lookedAt < 20_000;
    // the mouse pad is in use: look more often, so the type slot (sheet 24) rises soon after a WoW box is clicked
    if (this.game === 'wow' && this.now() - this.padAt < 30_000) return Math.min(t.busy, 700);
    return busy ? t.busy : t.idle;
  }

  /** One look at the laptop: is it up, what game, and any new chat. */
  async tick(): Promise<void> {
    const t0 = performance.now(), st = await this.laptop.state(), now = this.now();
    this.tally.slowMs = Math.max(this.tally.slowMs, Math.round(performance.now() - t0));
    // A laptop in a loading screen or a busy moment can miss answers. While WoW was running, ride that out (keep the
    // game, the chat and the book as they were) instead of tearing the phone's book and chat down. 2026-11-26: counted
    // in time, not misses (three misses was ~10 s, shorter than a long loading screen).
    if (st === null && this.game === 'wow' && this.fire === 'lit') {
      if (!this.misses++) this.missSince = now;
      if (now - this.missSince < (this.o.missGraceMs ?? MISS_GRACE_MS)) return;
      this.log(`the laptop stopped answering (${this.misses} misses): fire out`); this.misses = 0;
    }
    if (st !== null && this.misses) { this.log(`the laptop missed ${this.misses} answers in a row, then came back`); this.misses = 0; }
    const up = st !== null && !st.dark;       // lit: it answers and is not dark
    if (this.fire === 'waking') { if (up) this.fire = 'lit'; else if (now - this.since > WAKE_GIVE_UP_MS) { this.fire = 'out'; this.log('woke nothing: the laptop stayed dark or did not answer'); } }
    else if (this.fire === 'sleeping') { if (!up) this.fire = 'out'; else if (now - this.since > SLEEP_GIVE_UP_MS) this.fire = 'lit'; }
    else this.fire = up ? 'lit' : 'out';
    this.game = st?.game ?? null;
    if (st !== null && now - this.updatesAskedAt > 120_000) { this.updatesAskedAt = now; await this.watchUpdates(); }
    this.checkExpiry();
    if (this.game === 'wow') await this.follow();
    else { this.keepLast(true); this.forget(); this.book = null; this.bookRaw = null; this.bookAskedAt = 0; }
  }

  // ---------- OmaHome: pushes, updates, the app's expiry ----------
  /** One push to his phone (ntfy). Nothing goes out without a topic; the topic is made when the app first asks. */
  push(p: Push): void {
    if (this.o.push) { void Promise.resolve(this.o.push(p)).catch(() => {}); return; }
    const n = this.o.cfg.ntfy;
    if (!n?.topic) return;
    void postNtfy(this.o.external ?? fetch, n.server ?? 'https://ntfy.sh', n.topic, p).then(ok => { if (!ok) this.log(`push not delivered: ${p.title}`); });
  }
  private saveCfg() { try { this.o.saveCfg?.(this.o.cfg); } catch (e) { this.log(`settings not saved: ${(e as Error).message}`); } }
  /** wow.json and the WowUp pass, into the Updates page. Pushes only for the big ones, and only with the switch on. */
  async watchUpdates(): Promise<void> {
    const now = this.now(), H = this.home.s, fresh: UpdateEntry[] = [];
    const w = await this.laptop.wow();
    if (w) { fresh.push(...wowDiff(H.wow, w, now)); H.wow = w; }
    const a = await this.laptop.addons();
    if (a && !a.running) { const seen = new Set(H.addonSeen); fresh.push(...addonEntries(a.done, seen, now)); H.addonSeen = [...seen].slice(-500); }
    if (!fresh.length) { if (w) this.home.save(); return; }
    for (const e of fresh) if (e.kind === 'addon') { const c = await fetchChangelog(e, this.o.external ?? fetch, this.o.cfg.updates?.sources); e.text = c.text; e.link = c.link; }
    H.updates.push(...fresh); this.home.prune(now); this.home.save();
    const on = alertsOf(this.o.cfg.ntfy).updates;
    for (const e of fresh) { const p = on ? updatePush(e) : null; if (p) this.push(p); }
    this.log(`updates: ${fresh.map(e => e.kind + ' ' + e.name).join(', ')}`);
  }
  private checkExpiry() {
    const p = expiryPush(this.home.s.info, this.home.s.warnedFor, this.now());
    if (!p) return;
    this.home.s.warnedFor = this.home.s.info!.expires; this.home.save();
    this.push(p);
  }
  /** The Now page's one line: what was updated today. */
  updatesToday(): { wow: boolean; addons: number } {
    const d = new Date(this.now()); d.setHours(0, 0, 0, 0);
    const today = this.home.s.updates.filter(e => e.at >= d.getTime());
    return { wow: today.some(e => e.kind === 'wow'), addons: new Set(today.filter(e => e.kind === 'addon').map(e => e.name)).size };
  }
  /** "Explain this" (PLAN.md): Claude's short take on one update's notes, asked once and kept on the entry. */
  async explainUpdate(at: number, kind: string, name: string): Promise<{ ok: true; text: string } | { ok: false; why: 'unknown' | 'no-notes' | 'no-claude' | 'failed' }> {
    const e = this.home.s.updates.find(x => x.at === at && x.kind === kind && x.name === name);
    if (!e) return { ok: false, why: 'unknown' };
    if (e.explain) return { ok: true, text: e.explain };
    const voice = readVoice(this.o.voiceFile), ask = explainAsk(e, voice);
    if (!ask) return { ok: false, why: 'no-notes' };
    if (!this.o.explain) return { ok: false, why: 'no-claude' };
    const key = updateKey(e);
    let run = this.explaining.get(key);
    if (!run) {
      run = this.o.explain(ask.prompt, ask.system, ask.facts).then(cleanExplain, () => null).finally(() => this.explaining.delete(key));
      this.explaining.set(key, run);
    }
    const text = await run;
    if (!text) return { ok: false, why: 'failed' };
    e.explain = text; this.home.save();
    this.log(`explained ${kind} ${name}`);
    return { ok: true, text };
  }
  /** The bag snapshot for the Bags page: names from the auction list, else Wowhead (cached). */
  async bagView(): Promise<{ at: string | null; bags: { bag: number; slot: number; id: number; count: number; name?: string }[] }> {
    const live = this.bags.slots, slots = live ?? this.home.s.last.bags, at = live ? this.bags.at : this.home.s.last.bagsAt;
    if (!slots) return { at: null, bags: [] };
    const byId = new Map((this.items?.items ?? []).filter(x => x[3]).map(x => [x[3], x[0]]));
    let asked = 0;
    const out = [];
    for (const s of slots) {
      let name = byId.get(s.id) ?? this.bagNames.get(s.id);
      if (name === undefined && asked++ < 12) { const t = await this.wowhead.byId('item', s.id); name = t?.name ?? null; this.bagNames.set(s.id, name); if (t?.icon) this.itemIcons.set(s.id, t.icon); }
      out.push(name ? { ...s, name } : { ...s });
    }
    return { at: new Date(at).toISOString(), bags: out };
  }

  private forget() { this.bags.clear(); this.live = null; this.ranks.skills.clear(); this.ranks.talents.clear(); this.ah = false; this.ahWin = null; this.typing = false; this.session = null; this.after = 0; this.lines = []; this.whispers = 0; this.primed = false; this.guild = null; this.guildParts = null; this.chatZone = null; }
  /** The zone he is in: what the chat last said, else the book's (as of his last reload). '' when neither knows. */
  /** For the play diary (the laptop's phone server writes it once a minute): where he is and how the phone is used since
   *  the last call. No chat, no names. */
  diary(): { game: string | null; zone: string; ah: boolean; open: boolean; mouse: boolean; asks: number; slowMs: number } {
    const t = this.tally, now = this.now(); this.tally = { asks: 0, slowMs: 0 };
    return { game: this.game, zone: this.game === 'wow' ? this.zone() : '', ah: this.ah, open: t.asks > 0, mouse: now - this.padAt < 60_000, asks: t.asks, slowMs: t.slowMs };
  }
  zone(): string { return this.live?.zone || this.chatZone || this.book?.zone || ''; }
  /** The town he is in (a city, or the inn's town), else null. */
  town(): string | null {
    const z = this.zone();
    if (CITIES.has(z)) return z;
    return this.live?.rest ? this.live.sub || z : null;
  }
  /** His bags as counts: live, else the last ones seen. */
  private bagCounts(): Record<number, number> {
    const out: Record<number, number> = {};
    for (const b of this.bags.slots ?? this.home.s.last.bags ?? []) out[b.id] = (out[b.id] ?? 0) + b.count;
    return out;
  }
  /** The book again from the same save, with what OmaChat says now on top. */
  private makeTheBook(): void {
    const r = this.bookRaw, me = this.live?.cls === 'PALADIN' ? this.live : null;
    if (!r && !me) return;
    const save = r?.save ?? null, same = !me || !save || String(save.name ?? '') === me.name;
    const raw: Record<string, unknown> | null = me ? { class: 'PALADIN', ...(same ? save ?? {} : {}), name: me.name, level: me.level, xp: me.xp, xpMax: me.xpMax, money: me.money, unspent: me.unspent, zone: me.zone,
      ...(this.ranks.talents.ranks ? { talents: this.ranks.talents.ranks } : {}),
      skills: { ...((same ? save?.skills : null) as Record<string, number> | null ?? {}), ...(this.ranks.skills.ranks ?? {}) },
      ...(this.bags.slots ? { bags: this.bagCounts() } : {}) } : save;
    if (this.live && !me) { this.book = null; return; }      // another class is on: Bunji's book waits
    const book = makeBook(raw, r?.prices ?? {}, r?.hist ?? {}, r?.names ?? {});
    if (book && this.book && book.cu.list.length) for (const u of book.cu.list) { const o = this.book.cu.list.find(x => x.id === u.id); if (o) Object.assign(u, { icon: o.icon, q: o.q, lvl: o.lvl }); }
    if (!book) return;
    this.book = book;
    // the phone reads the whole book again only when something it draws from it changed (never for a kill's xp)
    const sig = JSON.stringify([book.name, book.level, book.at, book.ranks, book.next, book.train, book.spec]);
    if (sig !== this.bookSig) { this.bookSig = sig; this.bookRev++; }
  }
  /** What to show of him while WoW is closed: the last things seen. Saved at most once a minute, and when WoW closes. */
  private lastSavedAt = -Infinity;
  private keepLast(now = false): void {
    if (!this.book || !now && this.now() - this.lastSavedAt < 60_000) return;
    this.lastSavedAt = this.now();
    const L = this.home.s.last;
    L.book = this.book;
    if (this.live) L.money = this.live.money;
    if (this.ranks.skills.ranks) L.skills = this.ranks.skills.ranks;
    if (this.bags.slots) { L.bags = this.bags.slots; L.bagsAt = this.bags.at; }
    this.home.save();
  }
  /** His list against his bags (Joshua 2026-12-12: lines tick themselves when the game shows it). Bunji only. */
  private tickTheList(): void {
    if (!this.bags.slots || this.live?.cls !== 'PALADIN') return;
    const next = tickList(this.home.s.errands, this.bagCounts(), this.ah || this.now() - this.ahAt < AH_GRACE_MS);
    if (!next) return;
    this.home.s.errands = next; this.listRev++; this.home.save();
  }
  /** The price file, asked for at most once an hour; an old one stays until a new one arrives. */
  private async freshPrices(): Promise<void> {
    const age = this.now() - this.pricesAskedAt;
    if (age < (this.prices ? PRICES_FRESH_MS : PRICES_RETRY_MS)) return this.pricesAsk ?? undefined;
    this.pricesAskedAt = this.now();
    this.pricesAsk = (async () => {
      try {
        const r = await (this.o.external ?? fetch)(PRICE_URL, { signal: AbortSignal.timeout(15_000) });
        const f = r.ok ? readPrices(await r.json()) : null;
        if (f) this.prices = f; else this.log('gold: the price file could not be read');
      } catch (e) { this.log(`gold: no prices: ${(e as Error).message}`); }
      this.pricesAsk = null;
    })();
    return this.pricesAsk;
  }
  async gold(): Promise<GoldView> {
    await this.freshPrices();
    const L = this.home.s.last, b = this.book ?? L.book;
    return goldView({ file: this.prices, money: this.live?.money ?? L.money, skills: this.ranks.skills.ranks ?? L.skills, zone: this.zone() || b?.zone || '', level: this.live?.level ?? b?.level ?? 0 });
  }

  private async follow(): Promise<void> {
    // the book's save only changes on a reload, logout, level-up or bag change, so once a minute is plenty
    if (this.now() - this.bookAskedAt > 60_000) {
      this.bookAskedAt = this.now();
      const bk = await this.laptop.book(PRICE_IDS);
      if (bk) {
        // sell now (2026-11-28): Improved Forever's price days for what is in his bags, and the names of the spiking ones
        const bagIds = Object.keys((bk.book as { bags?: Record<string, unknown> } | null)?.bags ?? {}).filter(k => /^\d{1,7}$/.test(k)).slice(0, 60).map(Number);
        const hist = bagIds.length ? await this.laptop.ahPrices(bagIds) : null;
        const names: Record<string, string> = {};
        for (const [id, days] of Object.entries(hist?.items ?? {})) if (spike(days)) { const t = await this.wowhead.byId('item', +id); if (t) names[id] = t.name; }
        const raw = bk.book as Record<string, unknown> | null;
        // 2026-11-26: WoW rewrites the save at /reload and the laptop can answer "no book" meanwhile; keep the one we
        // have until WoW closes (tick drops it) or another character's save arrives
        if (raw || !this.bookRaw) {
          const other = !!raw && !!this.book && String(raw.name ?? 'Paladin') !== this.book.name && !this.live;
          this.bookRaw = { save: raw, prices: bk.prices, hist: hist?.items ?? {}, names };
          if (other) this.book = null;
          this.makeTheBook();
        }
        const book = this.book;
        // Cheap Upgrades' items: their icon, quality and level from Wowhead (cached), for the Upgrades tab
        for (const u of book?.cu.list ?? []) {
          const t = await this.wowhead.byId('item', u.id);
          if (!t) continue;
          if (t.icon) u.icon = t.icon;
          if (typeof t.q === 'number') u.q = t.q;
          const lv = t.lines.map(l => /^Requires Level (\d+)$/.exec(l.l)?.[1]).find(Boolean);
          if (lv) u.lvl = Number(lv);
        }
        for (const c of book?.cards ?? []) { const u = c.item && book!.cu.list.find(x => x.id === c.item); if (u && u.icon) c.icon = u.icon; }
      }
    }
    const from = this.after;
    let b = await this.laptop.chat(from);
    if (!b) return;
    this.ah = !!b.ah;
    if (this.ah) this.ahAt = this.now();
    this.ahWin = this.ah ? b.win ?? null : null;
    this.typing = !!b.typing;
    if (this.ah && this.now() - this.itemsAskedAt > 300_000) { this.itemsAskedAt = this.now(); const it = await this.laptop.ahItems(); if (it && it.items.length) this.items = it; }
    if (b.session !== this.session) {
      this.forget();
      this.session = b.session;
      if (!b.session) return;
      if (from > 0) { const all = await this.laptop.chat(0); if (!all || all.session !== b.session) return; b = all; }
    }
    // 2026-11-26: the laptop sends at most 500 lines a batch and keeps up to 1000, so a new session (or Aang just
    // started) takes more than one: after moves only to the last line received, and full batches are followed up
    let moved = false;
    for (let n = 1; ; n++) {
      for (const l of b.lines) {
        if (l.seq <= this.after) continue;
        this.after = l.seq;
        const gl = parseGuildLine(l.raw);
        if (gl) { this.takeGuild(gl); continue; }      // the guild list: never shown as chat
        const bl = parseBagsLine(l.raw);
        if (bl) { if (this.bags.take(bl, this.now())) moved = true; continue; }   // the bag snapshot (OmaHome): never shown as chat either
        const me = parseMeLine(l.raw);                           // level, gold, where he is (2026-12-12)
        if (me) { if (this.live && this.live.name !== me.name) { this.bags.clear(); this.ranks.skills.clear(); this.ranks.talents.clear(); } this.live = me; moved = true; continue; }
        const rk = parseRanksLine(l.raw);
        if (rk) { if (this.ranks[rk.what].take(rk)) moved = true; continue; }
        const c = parseChatLine(l.raw, l.seq);
        if (!c) continue;
        // the speaker's class, sent by the laptop since chat strip v2 (2026-11-11): the phone colours the name by it
        if (c.who && typeof l.cls === 'string' && /^[A-Z]{4,12}$/.test(l.cls)) c.cls = l.cls;
        this.lines.push(c);
        if (c.kind === 'whisper') this.whispers++;    // counted on the coin; never buzzed (2026-11-27)
        // OmaHome: new lines only (never the backlog): the inbox, and a push when that channel's switch is on
        if (this.primed) {
          if (c.kind === 'whisper' && c.who) { this.inbox.add(c.who); this.home.save(); }
          const p = this.chatAlerts.decide(c, this.book?.name ?? '', alertsOf(this.o.cfg.ntfy), this.now(), { foreground: this.now() - this.phoneFrontAt < FOREGROUND_MS });
          if (p) this.push(p);
        }
        const z = zoneFromRaw(l.raw);
        if (z) this.chatZone = z;
      }
      if (b.lines.length < CHAT_BATCH || n >= 4) break;
      const more = await this.laptop.chat(this.after);
      if (!more || more.session !== this.session) break;
      b = more;
    }
    if (this.lines.length > KEEP_LINES) this.lines.splice(0, this.lines.length - KEEP_LINES);
    this.primed = true;
    if (moved) { this.makeTheBook(); this.tickTheList(); }
    this.keepLast();
  }

  private takeGuild(g: { list: number; i: number; n: number; m?: GuildMember }) {
    if (g.n === 0) { this.guild = []; this.guildParts = null; return; }
    if (!this.guildParts || this.guildParts.list !== g.list || this.guildParts.n !== g.n) this.guildParts = { list: g.list, n: g.n, got: new Array(g.n) };
    this.guildParts.got[g.i - 1] = g.m;
    let have = 0; for (let k = 0; k < g.n; k++) if (this.guildParts.got[k]) have++;     // (every() skips the holes of a new Array)
    if (have === g.n) { this.guild = this.guildParts.got as GuildMember[]; this.guildParts = null; }
  }

  // ---------- what the phone can do ----------
  async wake(): Promise<Fire> {
    if (this.fire === 'lit' || this.fire === 'waking') return this.fire;
    // Going out (a game still closing, ~40 s for WoW): a touch now never lights it again. 2026-11-11: a touch during
    // WoW's close got 409 busy, was taken for "asleep", showed the fire lit, and the next touch after the close lit it.
    if (this.fire === 'sleeping') return this.fire;
    // dark (awake): the laptop relights itself; asleep or off the network: the magic packet below
    const r = await this.laptop.wake();
    if (r === 'ok') { this.fire = 'waking'; this.since = this.now(); this.schedule(this.pace()); return this.fire; }
    if (r === 'busy') return this.fire;          // awake and in the middle of something: it is not asleep
    const l = this.o.cfg.laptop;
    if (!l.mac || !macBytes(l.mac)) { this.log('wake: no laptop MAC address in omashu-remote.json'); return this.fire; }
    const host = (() => { try { return new URL(l.url).hostname; } catch { return ''; } })();
    const targets = [...new Set([...(l.broadcast ?? []), ...(/^\d+\.\d+\.\d+\.\d+$/.test(host) ? [host] : [])])];
    try { await (this.o.wake ?? sendWake)(l.mac, targets, l.wakePort ?? 9); }
    catch (e) { this.log(`wake: ${(e as Error).message}`); return this.fire; }
    this.fire = 'waking'; this.since = this.now();
    this.schedule(this.pace());
    return this.fire;
  }
  async sleep(): Promise<Fire> {
    if (this.fire === 'out' || this.fire === 'sleeping') return this.fire;
    const r = await this.laptop.power();
    if (r === 'down') this.fire = 'out';
    else if (r === 'ok') { this.fire = 'sleeping'; this.since = this.now(); }
    this.schedule(this.pace());
    return this.fire;
  }

  private icons = new Map<string, Buffer>();
  private async iconFromWowhead(name: string): Promise<Buffer | null> {
    const have = this.icons.get(name);
    if (have) return have;
    try {
      const r = await (this.o.fetch ?? fetch)(`${this.o.iconHost ?? 'https://wow.zamimg.com'}/images/wow/icons/large/${name}.jpg`, { signal: AbortSignal.timeout(6000) });
      if (!r.ok || !/^image\/jpe?g/.test(r.headers.get('content-type') ?? '')) return null;
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length > 200_000) return null;
      this.icons.set(name, b);
      while (this.icons.size > 400) this.icons.delete(this.icons.keys().next().value!);
      return b;
    } catch { return null; }
  }

  // ---------- HTTP ----------
  private phoneOf(req: http.IncomingMessage, pairKey?: string): PhoneEntry | null {
    const key = pairKey ?? /(?:^|;\s*)omashu=([A-Za-z0-9_-]{20,64})/.exec(req.headers.cookie ?? '')?.[1];
    if (!key) return null;
    const kb = Buffer.from(key);
    return this.o.cfg.phones.find(p => { const pb = Buffer.from(p.key); return pb.length === kb.length && timingSafeEqual(pb, kb); }) ?? null;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Home Wi-Fi only: Tailscale and the internet never get in, paired or not.
    if (!isHomeAddress(req.socket.remoteAddress ?? '')) { res.writeHead(403).end(); return; }
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    // The home-screen icon: iOS fetches it without the cookie, so it needs no pairing (still home Wi-Fi only).
    if (req.method === 'GET' && (p === '/fire-icon-180.png' || p === '/apple-touch-icon.png')) {
      send(res, 200, readFileSync(path.join(ASSETS, 'fire-icon-180.png')), 'image/png', { 'Cache-Control': 'max-age=86400' });
      return;
    }
    const pair = /^\/pair\/([A-Za-z0-9_-]{20,64})$/.exec(p)?.[1];
    const phone = this.phoneOf(req, pair);
    if (!phone) { send(res, 401, 'This phone is not paired with the fire remote.', 'text/plain; charset=utf-8'); return; }
    this.lookedAt = this.now();
    this.tally.asks++;

    if (req.method === 'GET' && (p === '/' || pair)) {
      const head: Record<string, string> = pair ? { 'Set-Cookie': `omashu=${pair}; Path=/; Max-Age=315360000; HttpOnly; SameSite=Strict` } : {};
      send(res, 200, readFileSync(path.join(ASSETS, 'remote.html')), 'text/html; charset=utf-8', {
        ...head,
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https://i.scdn.co; connect-src 'self'; frame-ancestors 'none'",
      });
      return;
    }
    if (req.method === 'GET' && p === '/emotes.json') { send(res, 200, readFileSync(CATALOG_FILE), 'application/json'); return; }
    if (req.method === 'GET' && p === '/api/favourites') { json(res, 200, { favourites: phone.favourites ?? CATALOG.favourites }); return; }
    if (req.method === 'GET' && ['/forest.js', '/wowchat.js', '/firegate.js', '/omanative.js', '/omacorrect.js', '/omatalk.js', '/flamering.js', '/omasay.js', '/omamoment.js', '/gameicons.js'].includes(p)) { send(res, 200, readFileSync(path.join(ASSETS, p.slice(1))), 'text/javascript; charset=utf-8'); return; }

    if (req.method === 'GET' && p === '/api/poll') {
      // 2026-11-26: before the first look (Aang just restarted) game:null would make the phone wipe chat and close the book
      if (!this.ticked) { json(res, 503, { ok: false, why: 'starting' }); return; }
      const chat = !!phone.chat && this.game === 'wow';
      if (phone.chat && url.searchParams.get('fg') === '1') this.phoneFrontAt = this.now();
      const after = Number(url.searchParams.get('after')) || 0;
      const s = url.searchParams.get('session');
      const lines = !chat ? [] : (s && s === this.session ? this.lines.filter(l => l.seq > after) : this.lines).slice(-500);
      const B = this.book ?? (chat ? null : this.home.s.last.book);
      const book = B ? { level: B.level, rev: B === this.book ? this.bookRev : 0, xp: B.xpPct, cls: 'PALADIN', train: B.train ? B.train.fresh.length + B.train.ups.length : 0, point: this.live?.unspent ? B.next : null } : null;
      // his phone also gets the home while WoW is closed: the list, the last bags and the last book (2026-12-12)
      const mine = phone.chat ? { mine: true, upd: this.updatesToday(), bagsAt: (chat ? this.bags.at : this.home.s.last.bagsAt) || null, listRev: this.listRev, book } : {};
      json(res, 200, { fire: this.fire, game: this.game, chat, ...mine, ...(chat ? { inbox: this.inbox.unread, session: this.session, whispers: this.whispers, lines, guild: this.guild, ah: this.ah, ahWin: this.ahWin, typing: this.typing, zone: this.zone() || null, town: this.town(), money: this.live?.money ?? null } : {}) });
      return;
    }
    // a suggestion's picture (sheet 21): only items on the laptop's list, the icon from Wowhead's store, kept in memory
    const itemPic = /^\/api\/item\/(\d{1,7})\.jpg$/.exec(p)?.[1];
    if (req.method === 'GET' && itemPic) {
      if (!phone.chat) { res.writeHead(403).end(); return; }
      const id = Number(itemPic);
      // the auction list's items, or an item on a profession nudge or its guide (2026-11-28)
      const onNudge = this.book?.nudges.some(n => n.item === id || n.guide.items?.some(i => i.id === id));
      const inBags = GOLD_IDS.has(id) || (this.bags.slots ?? this.home.s.last.bags)?.some(s => s.id === id) || this.home.s.errands.some(e => e.id === id);
      if (!this.items?.items.some(x => x[3] === id) && !onNudge && !inBags) { res.writeHead(404).end(); return; }
      let name = this.itemIcons.get(id);
      if (name === undefined) { const t = await this.wowhead.byId('item', id); name = t?.icon ?? null; this.itemIcons.set(id, name); if (this.itemIcons.size > 2000) this.itemIcons.delete(this.itemIcons.keys().next().value!); }
      const img = name ? await this.iconFromWowhead(name) : null;
      if (img) send(res, 200, img, 'image/jpeg', { 'Cache-Control': 'max-age=604800' }); else res.writeHead(404).end();
      return;
    }
    // a link's picture in chat (sheet 30): only an item or spell someone linked in the lines held here, its icon from Wowhead
    const linkPic = /^\/api\/link\/(item|spell)\/(\d{1,7})\.jpg$/.exec(p);
    if (req.method === 'GET' && linkPic) {
      if (!phone.chat) { res.writeHead(403).end(); return; }
      const kind = linkPic[1] as 'item' | 'spell', id = Number(linkPic[2]);
      if (!this.lines.some(l => l.text.some(g => 'link' in g && g.link === kind && g.id === id))) { res.writeHead(404).end(); return; }
      const key = kind + id;
      let name = this.linkIcons.get(key);
      if (name === undefined) { const t = await this.wowhead.byId(kind, id); name = t?.icon ?? null; this.linkIcons.set(key, name); if (this.linkIcons.size > 2000) this.linkIcons.delete(this.linkIcons.keys().next().value!); }
      const img = name ? await this.iconFromWowhead(name) : null;
      if (img) send(res, 200, img, 'image/jpeg', { 'Cache-Control': 'max-age=604800' }); else res.writeHead(404).end();
      return;
    }
    if (req.method === 'GET' && p === '/api/addons') {   // sheet 34: the Update key's result
      if (!phone.chat) { json(res, 403, { ok: false }); return; }
      const a = await this.laptop.addons();
      json(res, a ? 200 : 503, a ?? { ok: false, why: 'asleep' });
      return;
    }
    if (req.method === 'GET' && p === '/api/prices') {   // sheet 22: up to 30 item ids
      if (!phone.chat) { json(res, 403, { ok: false }); return; }
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(x => /^\d{1,7}$/.test(x)).slice(0, 30).map(Number);
      if (!ids.length) { json(res, 400, { ok: false, why: 'refused' }); return; }
      const pr = await this.laptop.ahPrices(ids);
      json(res, pr ? 200 : 409, pr ?? { ok: false, why: 'asleep' });
      return;
    }
    if (req.method === 'GET' && p === '/api/items') {
      if (!phone.chat) { json(res, 403, { ok: false }); return; }
      // the errand search (sheet 27) can ask before he has been to the auction house: fetch the list once a minute at most
      if (!this.items && this.game === 'wow' && this.now() - this.itemsAskedAt > 60_000) { this.itemsAskedAt = this.now(); const it = await this.laptop.ahItems(); if (it && it.items.length) this.items = it; }
      json(res, 200, this.items ?? { at: null, items: [] });
      return;
    }
    if (req.method === 'GET' && p === '/api/book') {
      if (!phone.chat) { json(res, 403, { ok: false }); return; }
      const B = this.book ?? (this.game === 'wow' ? null : this.home.s.last.book);
      json(res, B ? 200 : 404, B ? { ...B, tree: TREE, desc: DESC, path: PATH, pad: TALENT_PAD } : { ok: false });
      return;
    }
    const icon = /^\/book\/icons\/([a-z0-9_]{3,64})\.jpg$/.exec(p)?.[1];
    if (req.method === 'GET' && icon) {
      const f = path.join(ASSETS, 'book', 'icons', `${icon}.jpg`);
      if (existsSync(f)) { send(res, 200, readFileSync(f), 'image/jpeg', { 'Cache-Control': 'max-age=86400' }); return; }
      // an item from Cheap Upgrades' list: its icon from Wowhead's icon store, kept in memory
      // or one of the book's own icons not shipped yet (the Horde weapons, 2026-11-27)
      const img = this.book?.cu.list.some(u => u.icon === icon) || ICONS.includes(icon) ? await this.iconFromWowhead(icon) : null;
      if (img) send(res, 200, img, 'image/jpeg', { 'Cache-Control': 'max-age=86400' }); else res.writeHead(404).end();
      return;
    }
    if (req.method === 'GET' && p === '/api/lookup') {
      if (!phone.chat) { json(res, 403, { ok: false }); return; }
      const kind = url.searchParams.get('kind'), id = Number(url.searchParams.get('id')), name = (url.searchParams.get('name') ?? '').slice(0, 120);
      const k = kind === 'item' || kind === 'quest' || kind === 'spell' ? kind : undefined;
      const tip = k && Number.isInteger(id) && id > 0 ? await this.wowhead.byId(k, id) : name ? await this.wowhead.byName(name, k) : null;
      json(res, tip ? 200 : 404, tip ?? { ok: false });
      return;
    }

    // ---- OmaHome (CONTRACT.md): his phone only
    if (req.method === 'GET' && p.startsWith('/api/omahome/') || req.method === 'GET' && ['/api/updates', '/api/errands', '/api/errands/find', '/api/bags', '/api/gold'].includes(p)) {
      if (!phone.chat) { json(res, 403, { ok: false }); return; }
      if (p === '/api/omahome/config') {
        const n = this.o.cfg.ntfy ??= {};
        if (ensureTopic(n)) this.saveCfg();
        const l = this.o.cfg.laptop, w = loadWords(this.o.wordsFile ?? '');
        const host = mouseHost(l.url, req.socket.localAddress);
        json(res, 200, { mouse: { host, port: l.movePort ?? 47801, key: l.key }, alerts: alertsOf(n), words: { version: w.version, hints: w.hints, map: w.map, letters: w.letters, say: w.say } });
        return;
      }
      if (p === '/api/omahome/words') { const w = loadWords(this.o.wordsFile ?? ''); json(res, 200, { version: w.version, phrases: w.phrases }); return; }
      if (p === '/api/updates') { json(res, 200, { days: byDay(this.home.s.updates), wow: this.home.s.wow }); return; }
      if (p === '/api/errands') { json(res, 200, { list: this.home.s.errands, autoDone: this.home.s.autoDone, migrated: this.home.s.errandsMigrated, rev: this.listRev }); return; }
      if (p === '/api/errands/find') { json(res, 200, findErrands((url.searchParams.get('q') ?? '').slice(0, 60), this.zone(), loadCodex(this.o.codexFile))); return; }
      if (p === '/api/bags') { json(res, 200, await this.bagView()); return; }
      if (p === '/api/gold') { json(res, 200, await this.gold()); return; }
      res.writeHead(404).end(); return;
    }
    // ---- music: every paired phone (Lindz's too), not only the chat ones (sheet 35 v3). The laptop's player status, cleaned to what the phone draws.
    if (req.method === 'GET' && p === '/api/music') {
      const m = await this.laptop.music();
      if (!m) { json(res, 200, { laptop: false }); return; }
      json(res, 200, { laptop: true, ...cleanMusic(m) });
      return;
    }
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    // A page elsewhere cannot post here: SameSite=Strict keeps the cookie off cross-site requests, and this header
    // cannot be set by a plain form.
    if (req.headers['x-omashu'] !== '1') { res.writeHead(403).end(); return; }
    if (p === '/api/wake' || p === '/api/sleep') {
      const was = this.fire, fire = p === '/api/wake' ? await this.wake() : await this.sleep();
      this.log(`${phone.name} ${p === '/api/wake' ? 'lights' : 'puts out'} the fire: ${was} -> ${fire}`);
      json(res, 200, { fire });
      return;
    }
    if (p === '/api/favourites') {
      const favs = cleanFavourites((await body(req) as { favourites?: unknown } | null)?.favourites);
      if (!favs) { json(res, 400, { ok: false }); return; }
      phone.favourites = favs;
      try { this.o.saveCfg?.(this.o.cfg); } catch (e) { this.log(`favourites not saved: ${(e as Error).message}`); }
      json(res, 200, { ok: true, favourites: favs });
      return;
    }
    if (p === '/api/music/do') {
      const b = await body(req) as { do?: unknown; pos?: unknown } | null;
      const d = typeof b?.do === 'string' && ['play', 'pause', 'next', 'prev', 'seek'].includes(b.do) ? b.do : null;
      const pos = typeof b?.pos === 'number' && Number.isFinite(b.pos) && b.pos >= 0 && b.pos < 6 * 3600_000 ? Math.round(b.pos) : undefined;
      if (!d || (d === 'seek' && pos === undefined)) { json(res, 400, { ok: false, why: 'refused' }); return; }
      const r = await this.laptop.musicDo(d === 'seek' ? { do: d, pos } : { do: d });
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (p === '/api/music/bal') {
      const b = await body(req) as { bal?: unknown; drag?: unknown } | null;
      const bal = typeof b?.bal === 'number' && Number.isFinite(b.bal) ? Math.max(0, Math.min(100, b.bal)) : null;
      if (bal === null) { json(res, 400, { ok: false, why: 'refused' }); return; }
      const r = await this.laptop.musicBal(Math.round(bal * 10) / 10, b?.drag === true);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (!phone.chat) { json(res, 403, { ok: false }); return; }
    if (p === '/api/seen') { this.whispers = 0; json(res, 200, { ok: true }); return; }
    if (p === '/api/inbox/seen') {   // one person's whispers opened (or all of them)
      const b = await body(req) as { name?: unknown; all?: unknown } | null;
      if (b?.all === true) { this.inbox.clear(); this.chatAlerts.seenAllWhispers(); } else if (typeof b?.name === 'string' && b.name.length <= 48) { this.inbox.seen(b.name); this.chatAlerts.seen('whisper', b.name); } else { json(res, 400, { ok: false }); return; }
      this.home.s.inbox = this.inbox.unread; this.home.save();
      json(res, 200, { ok: true, inbox: this.inbox.unread });
      return;
    }
    if (p === '/api/chat/seen') {   // a chat opened on the phone: its next line may alert again (one alert per chat)
      const b = await body(req) as { kind?: unknown; name?: unknown } | null;
      const kind = b?.kind, name = typeof b?.name === 'string' && b.name.length <= 48 ? b.name : '';
      if (kind !== 'whisper' && kind !== 'guild' && kind !== 'party' && kind !== 'say' || kind === 'whisper' && !name) { json(res, 400, { ok: false }); return; }
      this.chatAlerts.seen(kind, name);
      json(res, 200, { ok: true });
      return;
    }
    if (p === '/api/updates/explain') {   // "Explain this": only on his tap, once per update (the answer is kept)
      const b = await body(req) as { at?: unknown; kind?: unknown; name?: unknown } | null;
      if (!b || typeof b.at !== 'number' || typeof b.kind !== 'string' || typeof b.name !== 'string' || b.name.length > 200) { json(res, 400, { ok: false, why: 'refused' }); return; }
      const r = await this.explainUpdate(b.at, b.kind, b.name);
      json(res, r.ok ? 200 : r.why === 'unknown' ? 404 : r.why === 'no-notes' ? 409 : 503, r);
      return;
    }
    if (p === '/api/omahome/alerts') {
      const a = cleanAlerts(await body(req));
      if (!a) { json(res, 400, { ok: false, why: 'refused' }); return; }
      const n = this.o.cfg.ntfy ??= {}; ensureTopic(n); n.alerts = a; this.saveCfg();
      json(res, 200, { ok: true, alerts: a });
      return;
    }
    if (p === '/api/omahome/info') {
      const i = cleanInfo(await body(req));
      if (!i) { json(res, 400, { ok: false, why: 'refused' }); return; }
      this.home.s.info = i; this.home.save(); this.checkExpiry();
      json(res, 200, { ok: true });
      return;
    }
    if (p === '/api/errands') {
      const b = await body(req) as { list?: unknown; migrate?: unknown; autoDone?: unknown } | null;
      const H = this.home.s;
      if (b && 'migrate' in b) {   // the phone's old list (browser storage), folded in once
        if (!H.errandsMigrated) { H.errands = migrateErrands(H.errands, b.migrate); H.errandsMigrated = true; }
      } else if (b && Array.isArray(b.autoDone)) {
        H.autoDone = b.autoDone.filter((k): k is string => typeof k === 'string' && k.length <= 80).slice(-60);
      } else {
        const list = cleanErrands(b?.list);
        if (!list) { json(res, 400, { ok: false, why: 'refused' }); return; }
        // how far a line has got is counted here: a phone's older copy never turns it back
        H.errands = list.map(e => { const o = e.act ? H.errands.find(x => x.id === e.id && x.act === e.act && x.c === e.c) : undefined; return o ? { ...e, base: o.base, got: o.got, sold: o.sold } : e; });
        this.tickTheList();
      }
      this.listRev++;
      this.home.save();
      json(res, 200, { ok: true, rev: this.listRev, list: H.errands, autoDone: H.autoDone, migrated: H.errandsMigrated });
      return;
    }
    if (p === '/api/use') {   // the Bags page: one /use per tap, through the same path as chat
      const line = useLine(await body(req));
      if (!line) { json(res, 400, { ok: false, why: 'refused' }); return; }
      if (this.game !== 'wow') { json(res, 409, { ok: false, why: 'not-in-wow' }); return; }
      const r = await this.laptop.send(line);
      this.log(`${phone.name} uses bag item: ${line} -> ${r.ok ? 'ok' : r.why}`);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (p === '/api/addons') {   // sheet 34: the Update key (held 0.5 s on the phone)
      const r = await this.laptop.addonsUpdate();
      this.log(`${phone.name} asks for add-on updates: ${r.ok ? 'started' : r.why}`);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (p === '/api/ah') {
      const b = await body(req) as { text?: unknown; swap?: unknown } | null;
      if (b?.swap === true) {
        if (this.game !== 'wow') { json(res, 409, { ok: false, why: 'not-in-wow' }); return; }
        const r = await this.laptop.ahSwap();
        json(res, r.ok ? 200 : 409, r);
        return;
      }
      const t = b?.text;
      const text = typeof t === 'string' ? t.trim() : '';
      if (!text || text.length > 60 || /[\x00-\x1f|\\]/.test(text)) { json(res, 400, { ok: false, why: 'refused' }); return; }
      if (this.game !== 'wow') { json(res, 409, { ok: false, why: 'not-in-wow' }); return; }
      const r = await this.laptop.ahSearch(text);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (p === '/api/type') {   // typing into a WoW text box (sheet 24): mail, trade, bank
      const m = typeMsg(await body(req));
      if (!m) { json(res, 400, { ok: false, why: 'refused' }); return; }
      if (this.game !== 'wow') { json(res, 409, { ok: false, why: 'not-in-wow' }); return; }
      const r = await this.laptop.type(m);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (p === '/api/mv') {   // the trackpad's fast lane: {s, n, x, y}, straight on to the laptop as one UDP packet
      const b = await body(req) as { s?: unknown; n?: unknown; x?: unknown; y?: unknown } | null;
      const ok = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
      const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e7;
      if (!b || !ok(b.s) || !ok(b.n) || !num(b.x) || !num(b.y)) { json(res, 400, { ok: false, why: 'refused' }); return; }
      if (this.game !== 'wow') { json(res, 409, { ok: false, why: 'not-in-wow' }); return; }
      this.laptop.move(b.s as number, b.n as number, b.x as number, b.y as number);
      res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end();
      return;
    }
    if (p === '/api/mouse' || p === '/api/mv') this.padAt = this.now();
    if (p === '/api/mouse') {
      const m = cleanMouse(await body(req));
      if (!m) { json(res, 400, { ok: false, why: 'refused' }); return; }
      if (this.game !== 'wow') { json(res, 409, { ok: false, why: 'not-in-wow' }); return; }
      const r = await this.laptop.mouse(m);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (p === '/api/send') {
      const ask = await body(req) as SendAsk | null;
      // "Add to Polestar" (sheet 27): /omq <quest id>, typed like any chat line; Couch Mode's allow-list still decides
      const line = ask && typeof ask === 'object' && 'omq' in ask ? omqLine(ask) : ask ? buildLine(ask) : null;
      if (!line) { json(res, 400, { ok: false, why: 'refused' }); return; }
      if (this.game !== 'wow') { json(res, 409, { ok: false, why: 'not-in-wow' }); return; }
      const r = await this.laptop.send(line);
      json(res, r.ok ? 200 : 409, r);
      if (r.ok) this.schedule(300);   // the echo shows up sooner
      return;
    }
    res.writeHead(404).end();
  }
}

/** What the phone draws from go-librespot's /status: only plain, checked fields; cover only from Spotify's image host. */
export function cleanMusic(m: { up: boolean; bal: number; at: number; status?: unknown }) {
  const st = (m.status && typeof m.status === 'object' ? m.status : {}) as Record<string, unknown>;
  const t = (st.track && typeof st.track === 'object' ? st.track : null) as Record<string, unknown> | null;
  const str = (v: unknown, n = 200) => typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, '').slice(0, n) : '';
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  const cover = str(t?.album_cover_url, 300);
  return {
    up: m.up, bal: m.bal, at: m.at,
    playing: m.up && st.stopped !== true && st.paused !== true && !!t,
    device: str(st.device_name, 60) || 'Omashu',
    track: t ? {
      name: str(t.name), artists: Array.isArray(t.artist_names) ? t.artist_names.map(a => str(a, 80)).filter(Boolean).slice(0, 4) : [],
      album: str(t.album_name), cover: /^https:\/\/i\.scdn\.co\/image\/[0-9a-f]{20,64}$/.test(cover) ? cover : '',
      pos: num(t.position), dur: num(t.duration),
    } : null,
  };
}

function send(res: http.ServerResponse, code: number, data: string | Buffer, type: string, extra: Record<string, string> = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra }).end(data);
}
const json = (res: http.ServerResponse, code: number, v: unknown) => send(res, code, JSON.stringify(v), 'application/json');
function body(req: http.IncomingMessage): Promise<unknown> {
  return new Promise(resolve => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 4000) { req.destroy(); resolve(null); } });
    req.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}
