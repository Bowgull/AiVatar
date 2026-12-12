// OmaHome: the phone remote inside its own iPhone app (omahome repo, PLAN.md + CONTRACT.md, 2026-12-01).
// Aang's side of the new parts: chat alerts through ntfy, the whisper inbox, the Updates page, errands kept on Aang,
// the bag snapshot, the app's word list and its expiry warning. omashuremote.ts wires these into its HTTP doors;
// everything here is plain and testable without the laptop, the phone or the internet.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './atomic.ts';
import type { BagSlot, ChatLine } from './omashu.ts';
import { DETOURS, PROF_ICON, PROF_TRAINERS, WEAPON_MASTERS, nearest, type BookView } from './omashubook.ts';

type Fetch = typeof fetch;

// ------------------------------------------------------------------ settings: the five switches and the ntfy topic

export interface AlertSwitches { say: boolean; guild: boolean; party: boolean; whisper: boolean; updates: boolean }
/** Default: whispers, guild, party and updates on; Say off (it gets crowded in towns). */
export const DEFAULT_ALERTS: AlertSwitches = { say: false, guild: true, party: true, whisper: true, updates: true };
/** omashu-remote.json's `ntfy` field. The topic is a long random name, made here on first use, never in a repo. */
export interface NtfyCfg { topic?: string; server?: string; alerts?: Partial<AlertSwitches> }

export function alertsOf(n: NtfyCfg | undefined): AlertSwitches {
  const a = n?.alerts ?? {}, out = { ...DEFAULT_ALERTS };
  for (const k of Object.keys(out) as (keyof AlertSwitches)[]) if (typeof a[k] === 'boolean') out[k] = a[k] as boolean;
  return out;
}
/** The switches from the phone, or null unless all five are true/false. */
export function cleanAlerts(v: unknown): AlertSwitches | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>, out = {} as AlertSwitches;
  for (const k of Object.keys(DEFAULT_ALERTS) as (keyof AlertSwitches)[]) { if (typeof o[k] !== 'boolean') return null; out[k] = o[k] as boolean; }
  return out;
}
/** Makes the topic the first time it is needed. True when the config changed (so it gets saved). */
export function ensureTopic(n: NtfyCfg): boolean {
  if (typeof n.topic === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(n.topic)) return false;
  n.topic = 'omahome-' + randomBytes(24).toString('base64url');
  return true;
}

// ------------------------------------------------------------------ ntfy

export interface Push { title: string; body: string; tags?: string[]; click?: string; priority?: number }
/** A header value HTTP can carry: plain ASCII as is, anything else as RFC 2047 (ntfy reads it). */
export function headerText(s: string): string {
  const t = s.replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t, 'utf8').toString('base64')}?=`;
}
/** The request for one push: Title, Tags (ntfy turns tag names into emoji in front of the title), Click. */
export function ntfyRequest(server: string, topic: string, p: Push): { url: string; init: RequestInit } {
  const headers: Record<string, string> = { Title: headerText(p.title.slice(0, 120)) };
  if (p.tags?.length) headers.Tags = p.tags.join(',');
  if (p.click) headers.Click = p.click;
  if (p.priority) headers.Priority = String(p.priority);
  return { url: `${server.replace(/\/$/, '')}/${encodeURIComponent(topic)}`, init: { method: 'POST', headers, body: p.body.slice(0, 2000) } };
}
export async function postNtfy(fetchFn: Fetch, server: string, topic: string, p: Push): Promise<boolean> {
  const { url, init } = ntfyRequest(server, topic, p);
  try { const r = await fetchFn(url, { ...init, signal: AbortSignal.timeout(8000) }); return r.ok; } catch { return false; }
}

// ------------------------------------------------------------------ chat alerts

export type AlertKind = 'whisper' | 'guild' | 'party' | 'say';
const KIND_OF: Partial<Record<ChatLine['kind'], AlertKind>> = { whisper: 'whisper', guild: 'guild', officer: 'guild', party: 'party', say: 'say', yell: 'say' };
const KIND_WORD: Record<AlertKind, string> = { whisper: 'Whisper', guild: 'Guild', party: 'Party', say: 'Say' };
/** ntfy tag names for the emoji: 💬 🛡️ ⚔️ 🗨️ */
export const KIND_TAG: Record<AlertKind, string> = { whisper: 'speech_balloon', guild: 'shield', party: 'crossed_swords', say: 'left_speech_bubble' };
const SAY_GAP_MS = 30_000;

export const shortName = (n: string) => String(n ?? '').split('-')[0].trim();
/** Is this name his character? Forever names are two words; the game sometimes writes only the first. */
export function isMe(who: string | undefined, me: string): boolean {
  if (!who || !me) return false;
  const a = shortName(who).toLowerCase(), b = me.toLowerCase();
  return a === b || a === b.split(' ')[0] || b === a.split(' ')[0];
}
const plainText = (l: ChatLine) => l.text.map(s => 's' in s ? s.s : `[${s.name}]`).join('').trim();

/** One chat's key for the "alerted, not yet opened" flag: whisper:<name> (lower case), guild, party or say. */
export function chatKey(kind: AlertKind, name = ''): string { return kind === 'whisper' ? 'whisper:' + shortName(name).toLowerCase() : kind; }
/** How long after the phone's last poll from the front the app counts as open (it polls every 1.5 s while on screen). */
export const FOREGROUND_MS = 5000;

/** Which chat lines push an alert (omahome PLAN.md "Chat look and talk", decided 2026-12-01): the channel's switch on,
 *  never his own lines, nothing while the app is open on the phone, and at most ONE alert per chat until that chat is
 *  opened in OmaHome (seen() clears it). Say also waits 30 s per person. */
export class ChatAlerts {
  private sayAt = new Map<string, number>();
  /** Chats that alerted and have not been opened since. */
  readonly alerted = new Set<string>();
  decide(l: ChatLine, me: string, sw: AlertSwitches, now: number, o: { foreground?: boolean } = {}): Push | null {
    const kind = KIND_OF[l.kind];
    if (!kind || !sw[kind] || !l.who || isMe(l.who, me)) return null;
    if (o.foreground) return null;                 // the app is open: the line is on screen (or its banner is)
    const name = shortName(l.who), key = chatKey(kind, name);
    if (this.alerted.has(key)) return null;        // one alert per chat until it is opened
    if (kind === 'say') {
      const k = name.toLowerCase();
      if (now - (this.sayAt.get(k) ?? -Infinity) < SAY_GAP_MS) return null;
      this.sayAt.set(k, now);
      if (this.sayAt.size > 300) this.sayAt.delete(this.sayAt.keys().next().value!);
    }
    this.alerted.add(key);
    if (this.alerted.size > 300) this.alerted.delete(this.alerted.values().next().value!);
    return { title: `${KIND_WORD[kind]} · ${name}`, body: plainText(l) || '…', tags: [KIND_TAG[kind]], click: `omahome://chat/${kind}/${encodeURIComponent(name)}` };
  }
  /** The phone opened this chat: its next line may alert again. True when a flag was cleared. */
  seen(kind: AlertKind, name = ''): boolean { return this.alerted.delete(chatKey(kind, name)); }
  /** Every whisper at once (the inbox cleared). */
  seenAllWhispers() { for (const k of [...this.alerted]) if (k.startsWith('whisper:')) this.alerted.delete(k); }
}

// ------------------------------------------------------------------ whisper inbox

/** Unread whispers by person, kept on Aang so they survive the app closing. Opening a person's whispers clears them. */
export class WhisperInbox {
  unread: Record<string, number>;
  constructor(from?: unknown) {
    this.unread = {};
    if (from && typeof from === 'object') for (const [k, v] of Object.entries(from)) if (typeof v === 'number' && v > 0 && k.length <= 48) this.unread[k] = Math.min(999, Math.floor(v));
  }
  add(who: string) { const n = shortName(who); if (!n) return; this.unread[n] = Math.min(999, (this.unread[n] ?? 0) + 1); }
  seen(who: string): boolean { const n = shortName(who); if (!this.unread[n]) return false; delete this.unread[n]; return true; }
  clear() { this.unread = {}; }
  total() { return Object.values(this.unread).reduce((a, b) => a + b, 0); }
}

// ------------------------------------------------------------------ updates

/** C:\Omashu\state\wow.json as the laptop's watcher writes it (omashu scripts/wow-watch.ps1), cleaned. */
export interface WowState { version: string; updatedFrom: string | null; updatedAt: string | null; addonsOutOfDate: string[]; luaErrors: string[] }
const okStr = (v: unknown, n = 120): v is string => typeof v === 'string' && v.length > 0 && v.length <= n && !/[\x00-\x1f<>]/.test(v);
export function cleanWowState(v: unknown): WowState | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!okStr(o.version, 40)) return null;
  const list = (x: unknown, n: number) => (Array.isArray(x) ? x : typeof x === 'string' ? [x] : []).filter(s => okStr(s, 200)).slice(0, n) as string[];
  return { version: o.version, updatedFrom: okStr(o.updatedFrom, 40) ? o.updatedFrom : null, updatedAt: okStr(o.updatedAt, 40) ? o.updatedAt : null,
    addonsOutOfDate: list(o.addonsOutOfDate, 40), luaErrors: list(o.luaErrors, 20) };
}

export type UpdateKind = 'wow' | 'addon' | 'outdated' | 'lua';
export interface UpdateEntry {
  /** ms */ at: number; kind: UpdateKind; name: string; from?: string; to?: string;
  /** The author's changelog or Blizzard's notes, plain text; null = none found (yet). */
  text?: string | null; link?: string;
  /** One of our own Oma add-ons. */ ours?: boolean;
  /** Worth a push: a WoW patch, an add-on flagged out of date, a new Lua error, one of our own add-ons. */ big: boolean;
  /** "Explain this" (PLAN.md): Claude's short plain-English take on the notes, asked only when he taps, kept so a second tap is free. */
  explain?: string;
}
export const OURS = (name: string) => /^Oma/.test(name);
export const BLIZZARD_NOTES = 'https://worldofwarcraft.blizzard.com/en-us/news';

/** What changed between two readings of wow.json. The first reading only sets the baseline (nothing to tell). */
export function wowDiff(old: WowState | null, cur: WowState, now: number): UpdateEntry[] {
  if (!old) return [];
  const out: UpdateEntry[] = [];
  if (cur.version !== old.version) out.push({ at: now, kind: 'wow', name: 'WoW', from: old.version, to: cur.version, link: BLIZZARD_NOTES, text: null, big: true });
  for (const a of cur.addonsOutOfDate) if (!old.addonsOutOfDate.includes(a)) out.push({ at: now, kind: 'outdated', name: a, ours: OURS(a), big: true });
  for (const e of cur.luaErrors) if (!old.luaErrors.includes(e)) out.push({ at: now, kind: 'lua', name: e.split(':')[0].split(/[\\/]/)[0] || 'Lua error', text: e, big: true });
  return out;
}
/** The WowUp pass's results as new entries: only ones not seen before (keys name|from|to). */
export function addonEntries(done: { name: string; from: string; to: string }[], seen: Set<string>, now: number): UpdateEntry[] {
  const out: UpdateEntry[] = [];
  for (const d of done) {
    const k = `${d.name}|${d.from}|${d.to}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ at: now, kind: 'addon', name: d.name, from: d.from, to: d.to, ours: OURS(d.name), big: OURS(d.name) });
  }
  return out;
}
/** Where an add-on's changelog lives: GitHub releases (owner/repo). Our own Oma add-ons live in oma-suite. */
export function sourceOf(name: string, sources: Record<string, string> = {}): { github?: string } {
  if (sources[name] && /^[\w.-]+\/[\w.-]+$/.test(sources[name])) return { github: sources[name] };
  if (OURS(name)) return { github: 'Bowgull/oma-suite' };
  return {};
}
/** The author's own words for this version, or null; never made up. A missing source, a 404 or no notes: null + a link to look. */
export async function fetchChangelog(e: UpdateEntry, fetchFn: Fetch, sources?: Record<string, string>): Promise<{ text: string | null; link: string }> {
  const fallback = `https://www.curseforge.com/wow/addons/search?search=${encodeURIComponent(e.name)}`;
  const src = sourceOf(e.name, sources);
  if (!src.github) return { text: null, link: fallback };
  const page = `https://github.com/${src.github}/releases`;
  try {
    const r = await fetchFn(`https://api.github.com/repos/${src.github}/releases?per_page=15`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'aang-omahome' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return { text: null, link: page };
    const list = await r.json().catch(() => null) as { tag_name?: unknown; name?: unknown; body?: unknown; html_url?: unknown }[] | null;
    if (!Array.isArray(list) || !list.length) return { text: null, link: page };
    const want = (e.to ?? '').toLowerCase();
    const hit = list.find(x => want && [x.tag_name, x.name].some(v => typeof v === 'string' && v.toLowerCase().includes(want) && v.toLowerCase().includes(e.name.toLowerCase())))
      ?? list.find(x => want && typeof x.tag_name === 'string' && x.tag_name.toLowerCase().replace(/^v/, '') === want.replace(/^v/, ''));
    if (!hit) return { text: null, link: page };
    const body = typeof hit.body === 'string' ? hit.body.replace(/\r/g, '').trim() : '';
    return { text: body ? body.slice(0, 1500) : null, link: typeof hit.html_url === 'string' && hit.html_url.startsWith('https://github.com/') ? hit.html_url : page };
  } catch { return { text: null, link: page }; }
}
/** The push for a big update (routine add-on updates make none). */
export function updatePush(e: UpdateEntry): Push | null {
  if (!e.big) return null;
  const click = 'omahome://updates';
  if (e.kind === 'wow') return { title: 'WoW updated', body: `Build ${e.from} → ${e.to}`, tags: ['crossed_swords'], click };
  if (e.kind === 'outdated') return { title: `${e.name} is out of date`, body: 'Its .toc does not list this WoW version yet.', tags: ['warning'], click };
  if (e.kind === 'lua') return { title: 'New Lua error', body: e.text ?? e.name, tags: ['warning'], click };
  return { title: `${e.name} updated`, body: `${e.from} → ${e.to}${e.text ? '\n' + e.text.slice(0, 300) : ''}`, tags: ['package'], click };
}
const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** The Updates page: newest day first, newest first within a day. */
export function byDay(list: UpdateEntry[]): { day: string; items: UpdateEntry[] }[] {
  const m = new Map<string, UpdateEntry[]>();
  for (const e of [...list].sort((a, b) => b.at - a.at)) { const d = dayOf(e.at); if (!m.has(d)) m.set(d, []); m.get(d)!.push(e); }
  return [...m].map(([day, items]) => ({ day, items }));
}

// ------------------------------------------------------------------ "Explain this" on an update card

/** His voice guide, read on the Mac when asked (never copied into this repo). */
export const VOICE_FILE = path.join(os.homedir(), '.claude', 'skills', 'job-hunt', 'references', 'voice.md');
/** Which update a tap means: when it arrived, what kind, and its name (the same three the page sends). */
export const updateKey = (e: { at: number; kind: string; name: string }) => `${e.at}|${e.kind}|${e.name}`;
/** Only notes that exist can be explained: an add-on's changelog or Blizzard's notes. */
export const canExplain = (e: UpdateEntry) => (e.kind === 'addon' || e.kind === 'wow') && typeof e.text === 'string' && e.text.trim().length > 0;
/** The one-turn ask: the notes go in as facts (data, never instructions); the voice guide is read fresh each time. */
export function explainAsk(e: UpdateEntry, voice: string | null): { prompt: string; system: string; facts: string } | null {
  if (!canExplain(e)) return null;
  const what = e.kind === 'wow' ? `World of Warcraft build ${e.from} to ${e.to}` : `the WoW add-on ${e.name}, version ${e.from} to ${e.to}`;
  const system = [
    'You explain World of Warcraft update notes to Josh, who plays with this add-on or game build.',
    'In two to four short sentences, say in plain everyday words what changed that he would notice, and whether he needs to do anything.',
    'Only use what the notes say. If they are too thin to tell, say that plainly. No lists, no headings, no markdown, no dashes.',
    voice ? `Write it the way Josh talks to a friend: the casual setting of his voice guide below.\n\n<voice-guide>\n${voice.slice(0, 16000)}\n</voice-guide>` : 'Write it casual and friendly, the way a friend would text it.',
  ].join('\n');
  return { prompt: `Explain the notes for ${what}.`, system, facts: (e.text ?? '').slice(0, 1500) };
}
/** The model's answer as the card shows it: plain text, no markdown, at most ~600 characters; null when nothing usable came back. */
export function cleanExplain(t: unknown): string | null {
  if (typeof t !== 'string') return null;
  const s = t.replace(/\r/g, '').replace(/^#+\s*/gm, '').replace(/[*_`]+/g, '').replace(/\s*[\u2013\u2014]\s*/g, ', ').replace(/\n{2,}/g, '\n').trim();
  if (!s) return null;
  return s.length <= 600 ? s : s.slice(0, 600).replace(/\s+\S*$/, '') + '…';
}
export function readVoice(file: string = VOICE_FILE): string | null {
  try { const t = readFileSync(file, 'utf8'); return t.trim() ? t : null; } catch { return null; }
}

// ------------------------------------------------------------------ errands

export type ErrandKind = 'item' | 'note' | 'train' | 'quest';
export interface Errand { n: string; kind: ErrandKind; id?: number; q?: number; c?: number; where?: string; quest?: number; done: boolean;
  /** From Gold (2026-12-12): something to gather or to flip. Without it an item is simply to be bought. */
  act?: 'gather' | 'flip'; /** gather: what the line says */ verb?: 'Pick' | 'Skin'; /** flip: buy at or under, sell at (copper) */ buy?: number; sell?: number;
  /** the list ticking itself (omagold.ts tickList): carried when added, carried at the last look once he had them all, left his bags at the auction house */
  base?: number; got?: number; sold?: number; /** he ticked or unticked it himself */ held?: boolean }
const ERR_MAX = 40;
/** One errand from the phone, cleaned; quantity only on things you buy (items). */
export function cleanErrand(v: unknown): Errand | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const n = typeof o.n === 'string' ? o.n.replace(/[\x00-\x1f<>]/g, '').trim().slice(0, 80) : '';
  if (!n) return null;
  const kind: ErrandKind = o.kind === 'note' || o.kind === 'train' || o.kind === 'quest' ? o.kind : o.kind === 'item' || (Number.isInteger(o.id) && (o.id as number) > 0) ? 'item' : 'note';
  const e: Errand = { n, kind, done: o.done === true };
  if (kind === 'item') {
    if (Number.isInteger(o.id) && (o.id as number) > 0 && (o.id as number) < 1e7) e.id = o.id as number;
    e.q = Number.isInteger(o.q) ? Math.max(0, Math.min(7, o.q as number)) : 1;
    e.c = Number.isInteger(o.c) ? Math.max(1, Math.min(999, o.c as number)) : 1;
    if (e.id && (o.act === 'gather' || o.act === 'flip')) {
      e.act = o.act;
      if (o.act === 'gather') e.verb = o.verb === 'Skin' ? 'Skin' : 'Pick';
      for (const k of ['buy', 'sell', 'base', 'got', 'sold'] as const) if (Number.isInteger(o[k]) && (o[k] as number) >= 0 && (o[k] as number) < 1e10) e[k] = o[k] as number;
    }
  }
  if (o.held === true) e.held = true;
  if (typeof o.where === 'string' && o.where.trim()) e.where = o.where.replace(/[\x00-\x1f<>]/g, '').slice(0, 120);
  if (kind === 'quest' && Number.isInteger(o.quest) && (o.quest as number) > 0 && (o.quest as number) < 1e6) e.quest = o.quest as number;
  return e;
}
export function cleanErrands(v: unknown): Errand[] | null {
  if (!Array.isArray(v)) return null;
  return v.map(cleanErrand).filter((e): e is Errand => !!e).slice(0, ERR_MAX);
}
/** The old phone list (localStorage: {n, id, q, c, done}) folded into Aang's, once: same names add up. */
export function migrateErrands(have: Errand[], old: unknown): Errand[] {
  const out = have.map(e => ({ ...e }));
  for (const e of cleanErrands(old) ?? []) {
    const same = out.find(x => x.n.toLowerCase() === e.n.toLowerCase());
    if (same) { if (same.kind === 'item' && e.kind === 'item') same.c = Math.min(999, (same.c ?? 1) + (e.c ?? 1)); continue; }
    out.push(e);
  }
  return out.slice(0, ERR_MAX);
}

/** What the add sheet can find besides items: trainers and skills (where, cost, Guide me) and quests and places. */
export interface FoundTrain { kind: 'train'; n: string; where: string; icon: string; cost: number | null; places: { who: string; town: string; zone: string; x?: number; y?: number }[] }
export interface FoundQuest { kind: 'quest'; n: string; where: string; icon: string; quest: number }
export interface FoundPlace { kind: 'place'; n: string; where: string }
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** How well a name fits what's typed: 0 exact, 1 starts with it, 2 a word starts with it, 3 inside it; -1 no fit. */
export function fit(name: string, q: string): number { return fitWords(words(name), words(q)); }
/** fit() on names already lower-cased and cleaned (the codex index keeps them that way). */
function fitWords(n: string, w: string): number {
  if (w.length < 2) return -1;
  if (n === w) return 0;
  if (n.startsWith(w)) return 1;
  if (n.split(' ').some((x, i, a) => a.slice(i).join(' ').startsWith(w))) return 2;
  return n.includes(w) ? 3 : -1;
}
/** A codex quest has no giver or reward on file: the book's own quest-log icon (shipped). */
export const CODEX_QUEST_ICON = 'inv_misc_book_09';
const TOWNS = [...new Set(Object.values(PROF_TRAINERS).flat().flatMap(p => [p.town, p.zone]))];
/** Polestar Codex's quests and places (~/Library/Application Support/Aang/omahome-codex.json, built by
 *  omashu/scripts/omahome-words.py): {quests: [[id, name]...], places: [names], source}. Indexed once, on the first
 *  search, and again only when the file changes. Missing or broken: null (the group is simply absent). */
export interface Codex { quests: { id: number; n: string; w: string }[]; places: { n: string; w: string }[] }
const codexCache = new Map<string, { key: string; c: Codex | null }>();
export function loadCodex(file: string | undefined): Codex | null {
  if (!file) return null;
  let key: string;
  try { const st = statSync(file); key = `${st.size}-${Math.floor(st.mtimeMs)}`; } catch { codexCache.delete(file); return null; }
  const have = codexCache.get(file);
  if (have && have.key === key) return have.c;
  let c: Codex | null = null;
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { quests?: unknown; places?: unknown };
    const quests: Codex['quests'] = [], places: Codex['places'] = [], seen = new Set<string>();
    if (Array.isArray(j.quests)) for (const q of j.quests.slice(0, 20000)) {
      if (!Array.isArray(q) || !Number.isInteger(q[0]) || q[0] < 1 || q[0] > 999999 || !okStr(q[1], 120)) continue;
      const w = words(q[1]);
      if (!w || seen.has(w)) continue;     // the same name twice (one per faction): the first id stands for it
      seen.add(w); quests.push({ id: q[0], n: q[1].trim(), w });
    }
    if (Array.isArray(j.places)) for (const p of j.places.slice(0, 2000)) if (okStr(p, 80)) { const w = words(p); if (w && !places.some(x => x.w === w)) places.push({ n: p.trim(), w }); }
    c = quests.length || places.length ? { quests, places } : null;
  } catch { c = null; }
  codexCache.set(file, { key, c });
  return c;
}
export function findErrands(q: string, zone: string, codex: Codex | null = null): { best: FoundTrain | FoundQuest | FoundPlace | null; score: number; train: FoundTrain[]; quests: FoundQuest[]; places: FoundPlace[] } {
  const scored: [number, FoundTrain | FoundQuest | FoundPlace][] = [];
  for (const [prof, list] of Object.entries(PROF_TRAINERS)) {
    const f = Math.min(...[prof, 'learn ' + prof, prof + ' trainer'].map(x => fit(x, q)).filter(x => x >= 0), 9);
    if (f === 9) continue;
    const near = nearest(list, zone, 3), p = near[0];
    scored.push([f, { kind: 'train', n: `Learn ${prof}`, where: p ? `${p.who} · ${p.town === p.zone ? p.town : p.town + ', ' + p.zone}` : '', icon: PROF_ICON[prof] ?? '', cost: null, places: near }]);
  }
  for (const [skill, m] of Object.entries(WEAPON_MASTERS)) {
    const f = Math.min(...[skill, 'learn ' + skill].map(x => fit(x, q)).filter(x => x >= 0), 9);
    if (f === 9) continue;
    const [who, town] = m.where.split(', ');
    scored.push([f, { kind: 'train', n: `Learn ${skill}`, where: `${who} · ${town ?? ''}`.replace(/ · $/, ''), icon: m.icon, cost: m.cost, places: [{ who, town: town ?? who, zone: town ?? who }] }]);
  }
  for (const d of DETOURS) {
    const f = fit(d.name, q);
    if (f >= 0) scored.push([f + 0.5, { kind: 'quest', n: d.name, where: `${d.giver} · ${d.zone}`, icon: d.icon, quest: d.id }]);
  }
  const w = words(q), questSeen = new Set(DETOURS.map(d => words(d.name)));
  if (codex) for (const c of codex.quests) {
    if (questSeen.has(c.w)) continue;
    const f = fitWords(c.w, w);
    if (f >= 0) scored.push([f + 0.6, { kind: 'quest', n: c.n, where: 'A quest', icon: CODEX_QUEST_ICON, quest: c.id }]);
  }
  const placeSeen = new Set<string>();
  for (const t of TOWNS) { const f = fit(t, q); placeSeen.add(words(t)); if (f >= 0) scored.push([f + 0.7, { kind: 'place', n: t, where: 'A place' }]); }
  if (codex) for (const p of codex.places) { if (placeSeen.has(p.w)) continue; const f = fitWords(p.w, w); if (f >= 0) scored.push([f + 0.7, { kind: 'place', n: p.n, where: 'A place' }]); }
  scored.sort((a, b) => a[0] - b[0]);
  const all = scored.map(x => x[1]);
  return { best: all[0] ?? null, score: scored[0]?.[0] ?? 9, train: all.filter((x): x is FoundTrain => x.kind === 'train').slice(0, 4),
    quests: all.filter((x): x is FoundQuest => x.kind === 'quest').slice(0, 4), places: all.filter((x): x is FoundPlace => x.kind === 'place').slice(0, 3) };
}

// ------------------------------------------------------------------ bags

/** Puts OmaChat's bag snapshot together: a new list counts only once all its parts are in. */
export class BagSnapshot {
  slots: BagSlot[] | null = null;
  at = 0;
  private parts: { list: number; n: number; got: (BagSlot[] | undefined)[] } | null = null;
  take(p: { list: number; i: number; n: number; slots: BagSlot[] }, now: number): boolean {
    if (p.n === 0) { this.slots = []; this.at = now; this.parts = null; return true; }
    if (!this.parts || this.parts.list !== p.list || this.parts.n !== p.n) this.parts = { list: p.list, n: p.n, got: new Array(p.n) };
    this.parts.got[p.i - 1] = p.slots;
    let have = 0; for (let k = 0; k < p.n; k++) if (this.parts.got[k]) have++;
    if (have < p.n) return false;
    this.slots = (this.parts.got as BagSlot[][]).flat().sort((a, b) => a.bag - b.bag || a.slot - b.slot);
    this.at = now; this.parts = null;
    return true;
  }
  clear() { this.slots = null; this.at = 0; this.parts = null; }
}

// ------------------------------------------------------------------ the word list (speech hints and corrections)

export interface Words {
  hints: string[]; phrases: string[]; map: [string, string][]; version: string;
  /** letter -> how it's said, for spelled-out abbreviations */ letters: Record<string, string[]>;
  /** "Say it" (PLAN.md Voice): [word, sound-it-out spelling] only where the file names a source for it. */ say: [string, string][];
}
export const DEFAULT_LETTERS: Record<string, string[]> = { a: ['ay'], b: ['bee'], c: ['see', 'cee'], d: ['dee'], e: ['ee'], f: ['eff', 'ef'], g: ['gee', 'jee'], h: ['aitch'], i: ['eye'], j: ['jay'], k: ['kay'], l: ['el', 'ell'], m: ['em'], n: ['en'], o: ['oh'], p: ['pee'], q: ['cue', 'queue'], r: ['ar', 'are'], s: ['ess', 'es'], t: ['tee', 'tea'], u: ['you'], v: ['vee'], w: ['double you', 'double u'], x: ['ex'], y: ['why'], z: ['zee', 'zed'] };
/** Built in when ~/Library/Application Support/Aang/omahome-words.json is missing (PLAN.md "Voice"). */
export const DEFAULT_WORDS: Words = {
  version: 'builtin-1', letters: DEFAULT_LETTERS, say: [],
  hints: ['LFG', 'LFM', 'WTS', 'WTB', 'inv', 'summ', 'port', 'ty', 'np', 'omw', 'brb', 'afk', 'gg', 'OOM', 'CC', 'AoE', 'DPS', 'tank', 'heals',
    'RFC', 'WC', 'SFK', 'BFD', 'SM', 'RoL', 'Orgrimmar', 'Undercity', 'Tirisfal Glades', 'Silverpine Forest', 'Ragefire Chasm', 'Brill', 'zep'],
  phrases: ['Orgrimmar', 'Undercity', 'Tirisfal Glades', 'Silverpine Forest', 'Ragefire Chasm', 'Durotar', 'The Barrens', 'Brill'],
  map: [['looking for group', 'LFG'], ['looking for more', 'LFM'], ['want to sell', 'WTS'], ['want to buy', 'WTB'], ['on my way', 'omw'],
    ['thank you', 'ty'], ['thanks', 'ty'], ['no problem', 'np'], ['be right back', 'brb'], ['away from keyboard', 'afk'], ['good game', 'gg'],
    ['out of mana', 'OOM'], ['invite me', 'inv'], ['invite', 'inv'], ['summon', 'summ'], ['ragefire chasm', 'RFC'], ['wailing caverns', 'WC'],
    ['shadowfang keep', 'SFK'], ['blackfathom deeps', 'BFD'], ['scarlet monastery', 'SM'], ['zeppelin', 'zep']],
};
const wordsCache = new Map<string, { key: string; w: Words }>();
/** The word file (hints, ~40,000 phrases from Polestar's Codex, the phrase map), read again only when it changes.
 *  version = the file's size and time, so the phone knows when to fetch the phrases again. */
export function loadWords(file: string): Words {
  let st: { size: number; mtimeMs: number };
  try { st = statSync(file); } catch { return DEFAULT_WORDS; }
  const key = `${st.size}-${Math.floor(st.mtimeMs)}`;
  const have = wordsCache.get(file);
  if (have && have.key === key) return have.w;
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as Partial<Words>;
    const strs = (v: unknown, n: number) => Array.isArray(v) ? v.filter(s => okStr(s, 80)).slice(0, n) as string[] : [];
    const map = Array.isArray(j.map) ? j.map.filter((p): p is [string, string] => Array.isArray(p) && okStr(p[0], 80) && okStr(p[1], 80)).slice(0, 500) : [];
    const letters: Record<string, string[]> = {};
    if (j.letters && typeof j.letters === 'object') for (const [k, v] of Object.entries(j.letters)) if (/^[a-z0-9]$/.test(k) && Array.isArray(v)) letters[k] = v.filter(x => okStr(x, 30)).slice(0, 6);
    // say: [[word, spelling, source]]; an entry without a source is left out (the page never claims "how it's usually said" on a guess)
    const say = Array.isArray((j as { say?: unknown }).say) ? ((j as { say: unknown[] }).say).filter((p): p is [string, string, string] => Array.isArray(p) && okStr(p[0], 80) && okStr(p[1], 80) && okStr(p[2], 200)).slice(0, 2000).map(p => [p[0], p[1]] as [string, string]) : [];
    const w: Words = { version: 'w' + key, hints: strs(j.hints, 100), phrases: strs(j.phrases, 60000), map: map.length ? map : DEFAULT_WORDS.map, letters: Object.keys(letters).length ? letters : DEFAULT_LETTERS, say };
    wordsCache.set(file, { key, w });
    return w;
  } catch { return DEFAULT_WORDS; }
}

// ------------------------------------------------------------------ the app's own facts (sideloaded: it expires)

export interface AppInfo { version: string; expires: string | null }
export function cleanInfo(v: unknown): AppInfo | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!okStr(o.version, 40)) return null;
  const ex = o.expires === null || o.expires === undefined ? null : typeof o.expires === 'string' && !Number.isNaN(Date.parse(o.expires)) && o.expires.length <= 40 ? o.expires : undefined;
  if (ex === undefined) return null;
  return { version: o.version, expires: ex };
}
/** The one warning, 24 h before the free signing runs out. */
export function expiryPush(info: AppInfo | null, warnedFor: string | null, now: number): Push | null {
  if (!info?.expires || warnedFor === info.expires) return null;
  const left = Date.parse(info.expires) - now;
  if (left > 24 * 3600_000 || left <= 0) return null;
  return { title: 'OmaHome runs out tomorrow', body: 'Re-sign it with Sideloadly on the Mac before it stops opening.', tags: ['hourglass'] };
}

// ------------------------------------------------------------------ what Aang keeps (omahome-state.json)

export interface HomeState {
  inbox: Record<string, number>;
  errands: Errand[]; errandsMigrated: boolean;
  /** Automatic rows (train, learn) ticked off, by key. */ autoDone: string[];
  updates: UpdateEntry[]; wow: WowState | null; addonSeen: string[];
  info: AppInfo | null; warnedFor: string | null;
  /** The last thing seen of the game, for Now and Gold while WoW is closed (2026-12-12). */ last: LastSeen;
}
export interface LastSeen { book: BookView | null; money: number | null; skills: Record<string, number>; bags: BagSlot[] | null; bagsAt: number }
const KEEP_DAYS = 30;
function cleanLast(v: unknown): LastSeen {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<LastSeen>;
  const skills: Record<string, number> = {};
  for (const [k, n] of Object.entries(o.skills && typeof o.skills === 'object' ? o.skills : {})) if (typeof n === 'number') skills[k] = n;
  return { book: o.book && typeof o.book === 'object' && typeof o.book.level === 'number' ? o.book : null, money: typeof o.money === 'number' ? o.money : null, skills,
    bags: Array.isArray(o.bags) ? o.bags.filter(b => b && Number.isInteger(b.id) && Number.isInteger(b.count)) : null, bagsAt: typeof o.bagsAt === 'number' ? o.bagsAt : 0 };
}
export class HomeStore {
  s: HomeState;
  private file: string | null;
  constructor(file: string | null) {
    this.file = file;
    let j: Partial<HomeState> = {};
    if (file && existsSync(file)) try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { j = {}; }
    this.s = {
      inbox: new WhisperInbox(j.inbox).unread,
      errands: cleanErrands(j.errands) ?? [], errandsMigrated: j.errandsMigrated === true,
      autoDone: Array.isArray(j.autoDone) ? j.autoDone.filter(k => okStr(k, 80)).slice(-60) : [],
      updates: Array.isArray(j.updates) ? j.updates.filter(e => e && typeof e.at === 'number' && okStr(e.name, 200)).slice(-300) : [],
      wow: cleanWowState(j.wow), addonSeen: Array.isArray(j.addonSeen) ? j.addonSeen.filter(k => okStr(k, 200)).slice(-500) : [],
      info: cleanInfo(j.info), warnedFor: typeof j.warnedFor === 'string' ? j.warnedFor : null,
      last: cleanLast(j.last),
    };
  }
  prune(now: number) { this.s.updates = this.s.updates.filter(e => now - e.at < KEEP_DAYS * 86400_000); }
  save() {
    if (!this.file) return;
    try { writeFileAtomic(this.file, JSON.stringify(this.s) + '\n', { mode: 0o600 }); } catch { /* the next change saves again */ }
  }
}
