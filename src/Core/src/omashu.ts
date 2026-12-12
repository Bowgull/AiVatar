// The phone fire remote for Omashu (his couch laptop), the parts with no network in them: so they are tested for free.
// The service around them is omashuremote.ts; the page is assets/omashu/remote.html. The laptop side (Couch Mode) is
// described in the omashu repo, reports/phone-remote-contract.md, and faked in test/fakes/omashulaptop.ts.

import { readFileSync } from 'node:fs';
import path from 'node:path';

// ------------------------------------------------------------------ waking the laptop

/** "AA:BB:CC:DD:EE:FF", "aa-bb-..." or "aabbccddeeff" -> 6 bytes, or null when it is not a MAC address. */
export function macBytes(mac: string): Buffer | null {
  const hex = String(mac ?? '').replace(/[:\-.\s]/g, '');
  return /^[0-9a-fA-F]{12}$/.test(hex) ? Buffer.from(hex, 'hex') : null;
}

/** The Wake-on-LAN magic packet: six 0xFF, then the MAC address sixteen times (102 bytes). */
export function magicPacket(mac: string): Buffer {
  const m = macBytes(mac);
  if (!m) throw new Error('not a MAC address');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => m)]);
}

// ------------------------------------------------------------------ who may use it

/** Home Wi-Fi only: loopback and the private LAN ranges. Tailscale (100.64/10) and anything public are refused. */
export function isHomeAddress(raw: string): boolean {
  const ip = String(raw ?? '').replace(/^::ffff:/i, '');
  if (ip === '::1') return true;
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return /^fe[89ab][0-9a-f]:/i.test(ip) || /^f[cd][0-9a-f]{2}:/i.test(ip);   // link-local, unique local
}

// ------------------------------------------------------------------ reading WoW's chat log

export type LinkKind = 'item' | 'quest' | 'spell' | 'unknown';
export type Seg = { s: string } | { link: LinkKind; name: string; id?: number; q?: number };
export type ChatKind = 'say' | 'yell' | 'whisper' | 'whisper-out' | 'guild' | 'officer' | 'party' | 'raid' | 'channel' | 'system';
export interface ChatLine {
  seq: number;
  /** "7:41", as the mockup shows it. */
  t: string;
  kind: ChatKind;
  /** Numbered channels: the number and the name ("General", "Trade", "LookingForGroup"). */
  chan?: { num: number; name: string };
  /** The full name as WoW wrote it (may carry "-Realm"), for whispers and the name menu. */
  who?: string;
  /** The speaker's class token (WARLOCK, MAGE...), when the laptop knew it: the phone colours the name by it. */
  cls?: string;
  text: Seg[];
}

const QUALITY: Record<string, number> = { '9d9d9d': 0, 'ffffff': 1, '1eff00': 2, '0070dd': 3, 'a335ee': 4, 'ff8000': 5, 'e6cc80': 6, '00ccff': 7 };

/** A message's text: link codes become links, bare [Names] become links to look up by name, other codes are dropped. */
export function segments(text: string): Seg[] {
  // player links become plain names; textures, atlas icons and colours that wrap no link go away
  let s = text.replace(/\|Hplayer:[^|]*\|h\[?([^\]|]*)\]?\|h/g, '$1').replace(/\|T[^|]*\|t/g, '').replace(/\|A[^|]*\|a/g, '');
  const out: Seg[] = [];
  const re = /(?:\|c[fF]{2}([0-9a-fA-F]{6}))?\|H(item|quest|spell|enchant|trade|talent|achievement):(\d+)[^|]*\|h\[([^\]]{1,120})\]\|h(?:\|r)?|\[([^\][|]{2,80})\]/g;
  let last = 0;
  const push = (t: string) => {
    const clean = t.replace(/\|c[0-9a-fA-F]{8}/g, '').replace(/\|r/g, '');
    if (!clean) return;
    const prev = out[out.length - 1];
    if (prev && 's' in prev) prev.s += clean; else out.push({ s: clean });
  };
  for (const m of s.matchAll(re)) {
    push(s.slice(last, m.index));
    last = m.index! + m[0].length;
    if (m[2]) {
      const k = m[2] === 'item' || m[2] === 'quest' ? m[2] : m[2] === 'achievement' ? 'unknown' : 'spell';
      const q = m[1] ? QUALITY[m[1].toLowerCase()] : undefined;
      out.push({ link: k as LinkKind, name: m[4], id: Number(m[3]), ...(q !== undefined && k === 'item' ? { q } : {}) });
    } else out.push({ link: 'unknown', name: m[5] });
  }
  push(s.slice(last));
  return out;
}

const PREFIX: Record<string, ChatKind> = {
  guild: 'guild', officer: 'officer', party: 'party', 'party leader': 'party', instance: 'party', 'instance leader': 'party',
  raid: 'raid', 'raid leader': 'raid', 'raid warning': 'raid',
};
// WoW: Forever names are two words ("Gideon Byrne"); one-word names (and "-Realm") still read.
const NAME = String.raw`\[?([^\s:\[\]|]{2,48}(?: [^\s:\[\]|]{2,48})?)\]?`;

/** One line of WoWChatLog.txt -> a chat line, or null for a blank one. Anything not recognised is a system line. */
export function parseChatLine(raw: string, seq: number): ChatLine | null {
  const line = String(raw ?? '').replace(/[\r\n]+$/, '');
  if (!line.trim()) return null;
  const head = line.match(/^(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\s+(\d{1,2}):(\d{2}):\d{2}(?:\.\d+)?\s+(.*)$/);
  const body = head ? head[5] : line;
  const t = head ? `${(Number(head[3]) % 12) || 12}:${head[4]}` : '';
  // player links first, so names are plain from here on
  const b = body.replace(/\|Hplayer:([^:|]*)[^|]*\|h\[?[^\]|]*\]?\|h/g, '$1');
  let m: RegExpMatchArray | null;
  if ((m = b.match(new RegExp(String.raw`^\[(\d{1,2})\. ([^\]]+?)(?: - [^\]]*)?\] ${NAME}: (.*)$`))))
    return { seq, t, kind: 'channel', chan: { num: Number(m[1]), name: m[2] }, who: m[3], text: segments(m[4]) };
  // a numbered channel with no speaker: the game's own LocalDefense lines ("[3. LocalDefense - Tirisfal Glades] The
  // Bulwark is under attack!"), so the phone files them under Defense (sheet 28, 2026-11-27)
  if ((m = b.match(/^\[(\d{1,2})\. ([^\]]+?)(?: - [^\]]*)?\] (.+)$/)))
    return { seq, t, kind: 'channel', chan: { num: Number(m[1]), name: m[2] }, text: segments(m[3]) };
  if ((m = b.match(new RegExp(String.raw`^\[([A-Za-z ]+)\] ${NAME}: (.*)$`))) && PREFIX[m[1].toLowerCase()])
    return { seq, t, kind: PREFIX[m[1].toLowerCase()], who: m[2], text: segments(m[3]) };
  if ((m = b.match(new RegExp(String.raw`^${NAME} whispers: (.*)$`)))) return { seq, t, kind: 'whisper', who: m[1], text: segments(m[2]) };
  if ((m = b.match(new RegExp(String.raw`^To ${NAME}: (.*)$`)))) return { seq, t, kind: 'whisper-out', who: m[1], text: segments(m[2]) };
  if ((m = b.match(new RegExp(String.raw`^${NAME} (says|yells): (.*)$`)))) return { seq, t, kind: m[2] === 'says' ? 'say' : 'yell', who: m[1], text: segments(m[3]) };
  return { seq, t, kind: 'system', text: segments(b) };
}

// ------------------------------------------------------------------ sending: only what he approved

/** What the phone may ask for. Each becomes exactly one chat command; nothing else can be built. */
export type SendAsk =
  | { to: 'say' | 'guild' | 'party'; text: string }
  | { to: 'channel'; num: number; text: string }
  | { to: 'whisper'; name: string; text: string }
  | { act: 'invite' | 'friend' | 'ignore' | 'who'; name: string }
  | { act: Emote; name?: string }
  | { act: 'roll' }
  | { act: 'reload' }    // the phone's Reload tile: WoW's interface reloads (Joshua 2026-11-11)
  | { cmd: string }      // his own /command, typed in any chat (sheet 31, Joshua 2026-11-27): see freeCommand
  // Cheap Upgrades' own two settings, from the Upgrades tab (sheet 17b A, Joshua 2026-11-26): rich mode, and the max
  // price per item in copper (sent as gold and silver, the way the add-on reads it)
  | { cu: 'rich'; on: boolean }
  | { cu: 'max'; copper: number };

/** Copper as Cheap Upgrades' /cu max reads it: "5g", "1g 50s", "50s" (copper dropped; at least 1s, at most 1000g). */
export function cuMoney(copper: number): string | null {
  if (!Number.isInteger(copper) || copper < 100 || copper > 10_000_000) return null;
  const g = Math.floor(copper / 10000), s = Math.floor(copper / 100) % 100;
  return g ? `${g}g${s ? ` ${s}s` : ''}` : `${s}s`;
}

/**
 * The emotes: assets/omashu/emotes.json, the one list (mockup omashu/remote/10, approved 2026-11-09). The phone draws
 * it, this file allows only what is in it, and Couch Mode reads the same file before typing anything into WoW.
 * Each command is a word in lower case (yes, golfclap, pick); /roll is its own command.
 */
export interface EmoteCatalog { pages: { name: string; key?: string; icon?: string; hidden?: boolean; emotes: [label: string, cmd: string, icon?: string, voice?: number, moves?: number][] }[]; favourites: string[] }
export const CATALOG_FILE = path.join(import.meta.dirname, '..', 'assets', 'omashu', 'emotes.json');
export const CATALOG: EmoteCatalog = JSON.parse(readFileSync(CATALOG_FILE, 'utf8'));
export const EMOTES: readonly string[] = CATALOG.pages.flatMap(p => p.emotes.map(e => e[1])).filter(c => /^[a-z]{2,15}$/.test(c));
export type Emote = string;
/** A phone's favourites: up to 12 known commands (or roll), no repeats. Null when the list is not acceptable. */
export function cleanFavourites(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > 12) return null;
  const out: string[] = [];
  for (const c of v) { if (typeof c !== 'string' || !(c === 'roll' || EMOTES.includes(c)) || out.includes(c)) return null; out.push(c); }
  return out;
}

/** One member of the online guild list (phone sheet 11). */
export interface GuildMember { name: string; level: number; cls: string; zone: string }
/**
 * A guild-list line from the WoW add-on (OmashuChatLog): "{omashu-guild} <list> <i>/<n> Name|level|CLASS|zone",
 * or "<list> 0/0" for nobody. null for any other line.
 */
export function parseGuildLine(raw: string): { list: number; i: number; n: number; m?: GuildMember } | null {
  const x = String(raw ?? '').match(/\{omashu-guild\} (\d{1,5}) (\d{1,4})\/(\d{1,4})(?: ([^|]{1,48})\|(\d{1,3})\|([A-Z]{0,20})\|([^|\r\n]{0,80}))?\s*$/);
  if (!x) return null;
  const list = Number(x[1]), i = Number(x[2]), n = Number(x[3]);
  if (n === 0) return i === 0 ? { list, i, n } : null;
  if (!x[4] || i < 1 || i > n) return null;
  return { list, i, n, m: { name: x[4], level: Number(x[5]), cls: x[6], zone: x[7].trim() } };
}

/** One filled bag slot from OmaChat's bag snapshot (OmaHome, 2026-12-01). bag 0-4, slot 1-36. */
export interface BagSlot { bag: number; slot: number; id: number; count: number }
/**
 * A bag-snapshot line from OmaChat, riding the chat strip like the guild list:
 * "{omashu-bags} <list> <i>/<n> <bag>.<slot>.<itemId>.<count>,..." (at most 15 entries a part), or "<list> 0/0" for
 * empty bags. null for any other line, or one with a value out of range.
 */
export function parseBagsLine(raw: string): { list: number; i: number; n: number; slots: BagSlot[] } | null {
  const x = String(raw ?? '').match(/\{omashu-bags\} (\d{1,4}) (\d{1,3})\/(\d{1,3})(?: ([\d.,]{7,400}))?\s*$/);
  if (!x) return null;
  const list = Number(x[1]), i = Number(x[2]), n = Number(x[3]);
  if (list < 1 || list > 9999) return null;
  if (n === 0) return i === 0 && !x[4] ? { list, i, n, slots: [] } : null;
  if (!x[4] || i < 1 || i > n) return null;
  const parts = x[4].split(',');
  if (parts.length > 15) return null;
  const slots: BagSlot[] = [];
  for (const p of parts) {
    const m = /^(\d)\.(\d{1,2})\.(\d{1,6})\.(\d{1,4})$/.exec(p);
    if (!m) return null;
    const s = { bag: +m[1], slot: +m[2], id: +m[3], count: +m[4] };
    if (s.bag > 4 || s.slot < 1 || s.slot > 36 || s.id < 1 || s.count < 1) return null;
    slots.push(s);
  }
  return { list, i, n, slots };
}

/** What OmaChat says about him while he plays (2026-12-12): level, xp, gold, talent points to spend, where he is. */
export interface LiveMe { name: string; cls: string; level: number; xp: number; xpMax: number; money: number; unspent: number; /** in a city or an inn */ rest: boolean; zone: string; sub: string }
/** "{omashu-me} Name|CLASS|level|xp|xpMax|copper|points to spend|0 or 1|zone|subzone"; null for any other line. */
export function parseMeLine(raw: string): LiveMe | null {
  const x = String(raw ?? '').match(/\{omashu-me\} ([^|]{1,48})\|([A-Z]{4,12})\|(\d{1,3})\|(\d{1,10})\|(\d{1,10})\|(\d{1,12})\|(\d{1,2})\|([01])\|([^|\r\n]{0,60})\|([^|\r\n]{0,60})\s*$/);
  return x ? { name: x[1], cls: x[2], level: +x[3], xp: +x[4], xpMax: +x[5], money: +x[6], unspent: +x[7], rest: x[8] === '1', zone: x[9].trim(), sub: x[10].trim() } : null;
}
/** "{omashu-skills} <list> <i>/<n> Name=rank;Name=rank" and the same for {omashu-talents}: a map in parts; null for any other line. */
export function parseRanksLine(raw: string): { what: 'skills' | 'talents'; list: number; i: number; n: number; ranks: Record<string, number> } | null {
  const x = String(raw ?? '').match(/\{omashu-(skills|talents)\} (\d{1,4}) (\d{1,2})\/(\d{1,2})(?: ([^|\r\n]{3,280}))?\s*$/);
  if (!x) return null;
  const list = +x[2], i = +x[3], n = +x[4], ranks: Record<string, number> = {};
  if (n === 0) return i === 0 && !x[5] ? { what: x[1] as 'skills', list, i, n, ranks } : null;
  if (!x[5] || i < 1 || i > n) return null;
  for (const p of x[5].split(';')) { const m = /^([^=]{2,60})=(\d{1,3})$/.exec(p.trim()); if (!m) return null; ranks[m[1]] = +m[2]; }
  return { what: x[1] as 'skills', list, i, n, ranks };
}

/** "/use <bag> <slot>" for one tap on the phone's Bags page, or null when the slot is out of range. */
export function useLine(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { bag, slot } = v as { bag?: unknown; slot?: unknown };
  if (!Number.isInteger(bag) || !Number.isInteger(slot) || (bag as number) < 0 || (bag as number) > 4 || (slot as number) < 1 || (slot as number) > 36) return null;
  return `/use ${bag} ${slot}`;
}

/** The allow-list, word for word the one in the contract (Couch Mode checks the same lines again before typing). */
const TEXT = String.raw`(?![\s/])[^|\r\n\x00-\x1f]{1,255}`;   // no slash, and no space before one: "/s  /run x" would run
/** One word of a name. WoW: Forever names are two words, and WoW reads the first two words of "/w" as the name. */
const WORD = String.raw`[^\s/|\\]{2,24}`;
const NAME2 = `${WORD} ${WORD}`, NAME12 = `${WORD}( ${WORD})?`;
export const ALLOWED: RegExp[] = [
  new RegExp(String.raw`^/(s|g|p) ${TEXT}$`),
  new RegExp(String.raw`^/[1-9] ${TEXT}$`),
  new RegExp(String.raw`^/w ${NAME2} ${TEXT}$`),
  new RegExp(String.raw`^/(invite|friend|ignore|who) ${NAME12}$`),
  /^\/roll$/,
  /^\/reload$/,
  /^\/cu rich (on|off)$/,
  /^\/cu max ([1-9]\d{0,3}g( [1-9]\d?s)?|[1-9]\d?s)$/,
  new RegExp(String.raw`^/(${EMOTES.join('|')})( ${NAME12})?$`),
];
/**
 * His own /commands (sheet 31, Joshua 2026-11-27: "anything but a few"). Any one command, letters and digits, with
 * plain text after it, except the few that can do real damage from one line: running code, the console, clicking any
 * button by name, leaving or disbanding the guild, logging out. WoW reads commands in any case, so the check does too.
 * No " /" anywhere after the command: "/w Name /run x" would switch to the whisper on the space and run the rest.
 */
export const CMD_BLOCK: readonly string[] = ['run', 'script', 'dump', 'tinspect', 'console', 'click', 'camp', 'logout', 'quit', 'exit',
  'gquit', 'guildquit', 'gdisband', 'guilddisband', 'lua', 'wowlua'];
const FREE = /^\/([A-Za-z][A-Za-z0-9]{0,31})(?: (?![\s/])[^|\r\n\x00-\x1f]{1,250})?$/u;
export function freeCommand(line: string): boolean {
  if (typeof line !== 'string' || line.length > 255) return false;
  const m = FREE.exec(line);
  if (!m || /\s\//u.test(line)) return false;
  return !CMD_BLOCK.includes(m[1].toLowerCase());
}
export const allowed = (line: string) => typeof line === 'string' && line.length <= 255 && (ALLOWED.some(r => r.test(line)) || freeCommand(line));

/** Dictation and typing tidied: one line, no control characters, outer spaces gone. */
export const tidy = (text: string) => String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').replace(/\s{2,}/g, ' ').trim();

/** The chat command for an ask, or null when it is not one he approved (or the text could not be sent as is). */
export function buildLine(a: SendAsk): string | null {
  if (!a || typeof a !== 'object') return null;
  if ('cmd' in a) { const line = typeof a.cmd === 'string' ? tidy(a.cmd) : ''; return allowed(line) ? line : null; }
  if ('cu' in a) {
    const line = a.cu === 'rich' && typeof a.on === 'boolean' ? `/cu rich ${a.on ? 'on' : 'off'}` : a.cu === 'max' ? (cuMoney(a.copper) ? `/cu max ${cuMoney(a.copper)}` : null) : null;
    return line && allowed(line) ? line : null;
  }
  // a whisper name is exactly two words: WoW takes the first two words as the name, so "Bujuju" alone would whisper
  // "Bujuju <first word>" the rest; the other commands take one or two
  const emote = 'act' in a && EMOTES.includes(a.act);
  // a name is checked whenever one is needed or given (an emote may go without one)
  const name = 'name' in a ? a.name : undefined;
  const needs = 'to' in a ? a.to === 'whisper' : !emote && a.act !== 'roll' && a.act !== 'reload';
  if ((needs || name !== undefined) && !new RegExp(`^(${'to' in a ? NAME2 : NAME12})$`).test(String(name ?? ''))) return null;
  let line: string;
  if ('act' in a) {
    if (a.act === 'roll') { if (name !== undefined) return null; line = '/roll'; }
    else if (a.act === 'reload') { if (name !== undefined) return null; line = '/reload'; }
    else if (emote) line = name !== undefined ? `/${a.act} ${name}` : `/${a.act}`;
    else if (['invite', 'friend', 'ignore', 'who'].includes(a.act)) line = `/${a.act} ${name}`;
    else return null;
  } else {
    const text = tidy(a.text);
    if (a.to === 'say' || a.to === 'guild' || a.to === 'party') line = `/${a.to[0]} ${text}`;
    else if (a.to === 'channel' && Number.isInteger(a.num) && a.num >= 1 && a.num <= 9) line = `/${a.num} ${text}`;
    else if (a.to === 'whisper') line = `/w ${a.name} ${text}`;
    else return null;
  }
  return allowed(line) ? line : null;
}

// ------------------------------------------------------------------ tooltips

export interface TipLine { l: string; r?: string; c?: string }

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (all, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? all);

/**
 * Wowhead's tooltip HTML -> plain lines with a colour each (q0..q7 quality, "q" gold), and a right-hand part where the
 * game shows two columns ("Hands ... Cloth"). Nothing of the HTML reaches the phone: it only ever gets text.
 */
export function tooltipLines(html: string): TipLine[] {
  const s = String(html ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  const out: TipLine[] = [];
  const stack: (string | null)[] = [];          // the class of each open span/b/a, innermost last
  let l = '', r: string | null = null, c: string | undefined;
  const flush = () => {
    const ll = decode(l).replace(/\s+/g, ' ').trim(), rr = r === null ? '' : decode(r).replace(/\s+/g, ' ').trim();
    if ((ll || rr) && out.length < 40) out.push({ l: ll, ...(rr ? { r: rr } : {}), ...(c ? { c } : {}) });
    l = ''; r = null; c = undefined;
  };
  for (const m of s.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi)) {
    if (m[4] !== undefined) {
      if (!m[4].trim() && !(r ?? l)) continue;
      const inner = [...stack].reverse().find(x => x) ?? undefined;
      if (!(l + (r ?? '')).trim() && m[4].trim() && inner?.startsWith('q')) c = inner;
      const coin = { moneygold: 'g', moneysilver: 's', moneycopper: 'c' }[stack[stack.length - 1] ?? ''] ?? '';
      if (r !== null) r += m[4] + coin; else l += m[4] + coin;
      continue;
    }
    const close = m[1] === '/', tag = m[2].toLowerCase();
    if (tag === 'br' || tag === 'tr' && close || tag === 'table' || tag === 'div' && close) { flush(); continue; }
    if (tag === 'th' && !close) { r = ''; continue; }
    if (tag === 'span' || tag === 'b' || tag === 'a') {
      if (close) stack.pop(); else stack.push(/class="(q\d?|money(?:gold|silver|copper))"/i.exec(m[3])?.[1] ?? null);
    }
  }
  flush();
  return out;
}
