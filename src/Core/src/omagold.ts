// OmaHome's Gold page (mockup omashu/remote/85, approved 2026-12-12): what to pick, skin and flip, and the list that
// ticks itself. Pure: prices, bags and skills in, rows out. Nothing here buys, sells or posts.
//
// Prices: the auxForever companion's hourly file for US PvP Horde. One row per item, in copper:
// [market today, lowest, usual, listed, days seen]; "usual" is the middle of the past days (aux's own core/history.lua).
import type { Errand } from './omahome.ts';

export const PRICE_URL = 'https://raw.githubusercontent.com/TylerHampton/aux-forever-companion/data/us/pvp-horde.json';
/** The auction house keeps 5% of a sale. */
export const CUT = 0.95;

export interface Price { today: number; low: number; usual: number; listed: number; days: number }
export interface PriceFile { at: number; items: Map<number, Price> }
export function readPrices(j: unknown): PriceFile | null {
  const o = j as { v?: unknown; u?: unknown; i?: unknown } | null;
  if (!o || o.v !== 1 || typeof o.u !== 'number' || !o.i || typeof o.i !== 'object') return null;
  const items = new Map<number, Price>();
  for (const [k, r] of Object.entries(o.i)) {
    if (!/^\d{1,7}$/.test(k) || !Array.isArray(r) || r.length < 5 || !r.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)) continue;
    items.set(+k, { today: r[0], low: r[1], usual: r[2], listed: r[3], days: r[4] });
  }
  return items.size ? { at: o.u * 1000, items } : null;
}

/** What he gathers: the skill each needs (omashu/gold/gold-plan-2026-12-12.md) and the zones it grows in, his own zone first when it is one. */
export interface Gather { id: number; name: string; skill: number; zones: string[] }
export const HERBS: Gather[] = [
  { id: 2447, name: 'Peacebloom', skill: 1, zones: ['Durotar', 'Tirisfal Glades', 'Mulgore'] },
  { id: 765, name: 'Silverleaf', skill: 1, zones: ['Durotar', 'Tirisfal Glades', 'Mulgore'] },
  { id: 2449, name: 'Earthroot', skill: 15, zones: ['Durotar', 'Tirisfal Glades', 'Mulgore'] },
  { id: 785, name: 'Mageroyal', skill: 50, zones: ['The Barrens', 'Silverpine Forest'] },
  { id: 2450, name: 'Briarthorn', skill: 70, zones: ['The Barrens', 'Silverpine Forest', 'Ashenvale'] },
  { id: 2453, name: 'Bruiseweed', skill: 100, zones: ['Hillsbrad Foothills', 'Stonetalon Mountains', 'Ashenvale', 'Thousand Needles'] },
  { id: 3355, name: 'Wild Steelbloom', skill: 115, zones: ['Stranglethorn Vale', 'Arathi Highlands', 'Thousand Needles', 'Stonetalon Mountains'] },
  { id: 3369, name: 'Grave Moss', skill: 120, zones: ['Desolace', 'Arathi Highlands', 'Alterac Mountains', 'Duskwood'] },
  { id: 3356, name: 'Kingsblood', skill: 125, zones: ['Stranglethorn Vale', 'Arathi Highlands', 'Hillsbrad Foothills', 'Thousand Needles', 'Desolace'] },
  { id: 3357, name: 'Liferoot', skill: 150, zones: ['Stranglethorn Vale', 'Hillsbrad Foothills', 'Arathi Highlands', 'Desolace'] },
  { id: 3818, name: 'Fadeleaf', skill: 160, zones: ['Stranglethorn Vale', 'Arathi Highlands', 'Alterac Mountains', 'Swamp of Sorrows'] },
  { id: 3821, name: 'Goldthorn', skill: 170, zones: ['Stranglethorn Vale', 'Arathi Highlands', 'Alterac Mountains', 'Swamp of Sorrows'] },
  { id: 3358, name: "Khadgar's Whisker", skill: 185, zones: ['Stranglethorn Vale', 'Arathi Highlands', 'Alterac Mountains', 'Swamp of Sorrows'] },
  { id: 3819, name: 'Wintersbite', skill: 195, zones: ['Alterac Mountains'] },
  { id: 4625, name: 'Firebloom', skill: 205, zones: ['Tanaris', 'Badlands', 'Searing Gorge', 'Blasted Lands'] },
  { id: 8836, name: "Arthas' Tears", skill: 220, zones: ['Western Plaguelands', 'Eastern Plaguelands', 'Felwood'] },
  { id: 8838, name: 'Sungrass', skill: 230, zones: ['Feralas', 'The Hinterlands', "Un'Goro Crater", 'Felwood'] },
  { id: 8839, name: 'Blindweed', skill: 235, zones: ['Swamp of Sorrows', "Un'Goro Crater"] },
  { id: 8846, name: 'Gromsblood', skill: 250, zones: ['Desolace', 'Felwood', 'Blasted Lands'] },
  { id: 13464, name: 'Golden Sansam', skill: 260, zones: ["Un'Goro Crater", 'Felwood', 'Azshara', 'Feralas'] },
  { id: 13463, name: 'Dreamfoil', skill: 270, zones: ["Un'Goro Crater", 'Felwood', 'Azshara', 'Western Plaguelands'] },
  { id: 13465, name: 'Mountain Silversage', skill: 280, zones: ['Winterspring', "Un'Goro Crater", 'Felwood', 'Azshara'] },
  { id: 13467, name: 'Icecap', skill: 290, zones: ['Winterspring'] },
];
/** Skins: the skill a beast of that size takes (5 times its level). */
export const SKINS: Gather[] = [
  { id: 2318, name: 'Light Leather', skill: 1, zones: ['The Barrens', 'Silverpine Forest'] },
  { id: 2319, name: 'Medium Leather', skill: 100, zones: ['Hillsbrad Foothills', 'Ashenvale', 'Thousand Needles'] },
  { id: 4232, name: 'Medium Hide', skill: 100, zones: ['Hillsbrad Foothills', 'Ashenvale', 'Thousand Needles'] },
  { id: 4234, name: 'Heavy Leather', skill: 150, zones: ['Stranglethorn Vale', 'Desolace', 'Arathi Highlands', 'Swamp of Sorrows'] },
  { id: 4235, name: 'Heavy Hide', skill: 150, zones: ['Stranglethorn Vale', 'Desolace', 'Arathi Highlands', 'Swamp of Sorrows'] },
  { id: 4304, name: 'Thick Leather', skill: 200, zones: ['Feralas', 'Tanaris', 'The Hinterlands'] },
  { id: 8169, name: 'Thick Hide', skill: 200, zones: ['Feralas', 'Tanaris', 'The Hinterlands'] },
  { id: 8170, name: 'Rugged Leather', skill: 250, zones: ["Un'Goro Crater", 'Winterspring', 'Felwood'] },
  { id: 8171, name: 'Rugged Hide', skill: 250, zones: ["Un'Goro Crater", 'Winterspring', 'Felwood'] },
];
/** What he may flip: plain materials the raids don't move (flip-like-a-trader-2026-12-12.md). lot: the most to buy at once. */
export const FLIPS: { id: number; name: string; lot: number }[] = [
  ...([[2589, 'Linen Cloth'], [2592, 'Wool Cloth'], [4306, 'Silk Cloth'], [4338, 'Mageweave Cloth'], [2318, 'Light Leather'], [2319, 'Medium Leather'], [4234, 'Heavy Leather'], [4304, 'Thick Leather'],
    [2770, 'Copper Ore'], [2771, 'Tin Ore'], [2772, 'Iron Ore'], [3858, 'Mithril Ore'], [2840, 'Copper Bar'], [3576, 'Tin Bar'], [2841, 'Bronze Bar'], [3575, 'Iron Bar'], [3859, 'Steel Bar'], [3860, 'Mithril Bar'],
    [2836, 'Coarse Stone'], [2838, 'Heavy Stone'], [7912, 'Solid Stone']] as [number, string][]).map(([id, name]) => ({ id, name, lot: 20 })),
  ...([[2775, 'Silver Ore'], [2776, 'Gold Ore'], [7911, 'Truesilver Ore'], [2842, 'Silver Bar'], [3577, 'Gold Bar'], [6037, 'Truesilver Bar'], [774, 'Malachite'], [818, 'Tigerseye'], [1210, 'Shadowgem'], [1206, 'Moss Agate'],
    [1705, 'Lesser Moonstone'], [1529, 'Jade'], [3864, 'Citrine'], [7909, 'Aquamarine'], [7910, 'Star Ruby']] as [number, string][]).map(([id, name]) => ({ id, name, lot: 10 })),
];
export const GOLD_IDS = new Set<number>([...HERBS, ...SKINS, ...FLIPS].map(x => x.id));

export interface GatherRow { id: number; n: string; today: number; usual: number; where: string; c: number; net: number }
export interface FlipRow { id: number; n: string; today: number; usual: number; buy: number; sell: number; c: number }
export interface GoldView { /** when the prices are from (ms) */ at: number | null; money: number | null; goal: { n: string; need: number } | null; pick: GatherRow[]; skin: GatherRow[]; flip: FlipRow[] }

const DIP_MIN = 0.15, DIP_MAX = 0.30, LISTED_MIN = 100, DAYS_MIN = 5;
/** A flip worth making: 15 to 30% under its usual price, a busy item, a price seen on enough days. Deeper than 30% is
 *  a price that has moved, not a dip. Never more than a fifth of his gold in one item. */
export function flips(file: PriceFile, money: number | null, n = 3): FlipRow[] {
  const out: (FlipRow & { gain: number; busy: boolean })[] = [];
  for (const f of FLIPS) {
    const p = file.items.get(f.id);
    if (!p || !p.today || !p.usual || p.listed < LISTED_MIN || p.days < DAYS_MIN) continue;
    const dip = 1 - p.today / p.usual, each = p.usual * CUT - p.today;
    if (dip < DIP_MIN || dip > DIP_MAX || each <= 0) continue;
    const c = Math.min(f.lot, money === null ? f.lot : Math.floor(money / 5 / p.today));
    if (c < 1) continue;
    out.push({ id: f.id, n: f.name, today: p.today, usual: p.usual, buy: p.today, sell: p.usual, c, gain: each * c, busy: p.listed >= 500 });
  }
  return out.sort((a, b) => Number(b.busy) - Number(a.busy) || b.gain - a.gain).slice(0, n).map(({ gain: _g, busy: _b, ...r }) => r);
}
function gathers(list: Gather[], skill: number | undefined, file: PriceFile, zone: string, n: number): GatherRow[] {
  if (typeof skill !== 'number') return [];
  return list.filter(g => g.skill <= skill && (file.items.get(g.id)?.today ?? 0) > 0)
    .map(g => { const p = file.items.get(g.id)!; return { id: g.id, n: g.name, today: p.today, usual: p.usual, where: g.zones.includes(zone) ? zone : g.zones[0], c: 20, net: Math.round(p.today * 20 * CUT) }; })
    .sort((a, b) => b.today - a.today).slice(0, n);
}
export const DUAL_SPEC = 500_000;
export function goldView(o: { file: PriceFile | null; money: number | null; skills: Record<string, number>; zone: string; level: number }): GoldView {
  const goal = o.level <= 40 || (o.money !== null && o.money < DUAL_SPEC) ? { n: 'Dual spec', need: DUAL_SPEC } : null;
  if (!o.file) return { at: null, money: o.money, goal, pick: [], skin: [], flip: [] };
  return { at: o.file.at, money: o.money, goal, pick: gathers(HERBS, o.skills.Herbalism, o.file, o.zone, 3), skin: gathers(SKINS, o.skills.Skinning, o.file, o.zone, 1), flip: flips(o.file, o.money) };
}

// ------------------------------------------------------------------ the list ticks itself
/**
 * One look at his bags against his list (Joshua 2026-12-12: "by itself when the game shows it"). Returns the new list,
 * or null when nothing changed.
 *   buy     done once he carries that many
 *   gather  "Pick 20": turns into "Sell 20" once he carries them, done once that many left his bags at the auction house
 *   flip    the same, counting only what he bought on top of what he already had
 * A line he ticked or unticked himself is never touched again (held).
 */
export function tickList(list: Errand[], bags: Record<number, number>, atAh: boolean): Errand[] | null {
  let changed = false;
  const out = list.map(e => {
    if (e.kind !== 'item' || !e.id || e.done || e.held) return e;
    const have = bags[e.id] ?? 0, c = e.c ?? 1, n = { ...e };
    if (!e.act) { if (have >= c) { n.done = true; changed = true; } return n; }
    if (e.act === 'flip' && e.base === undefined) { n.base = have; changed = true; return n; }
    if (e.got === undefined) { if (have >= (e.base ?? 0) + c) { n.got = have; n.sold = 0; changed = true; } return n; }
    if (have === e.got) return e;
    if (atAh && have < e.got) n.sold = (e.sold ?? 0) + (e.got - have);
    n.got = have; changed = true;
    if ((n.sold ?? 0) >= c) n.done = true;
    return n;
  });
  return changed ? out : null;
}
