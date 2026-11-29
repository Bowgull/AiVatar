// The Paladin Book's rules (sheet omashu/remote/18 v5): what Now shows for a given OmaBook save, and that its tables
// hold together. Pure: no laptop, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { profNudges, spike, nearest, PROF_TRAINERS, MAX_NUDGES, type PriceDay } from '../src/omashubook.ts';
import { makeBook, nextTalent, road, coin, rotation, detours, drops, swaps, learnErrands, ICONS, FETCHED_ICONS, DETOURS, PATH, TREE, LADDER, FOOD, WATER, POTION, SPELLS, type BookSave } from '../src/omashubook.ts';

// the Horde book (2026-11-27): Icy Veins' order at 23, holding the Moonsilver Blade, the Bandarion and Redemption chains done
const at23 = { Deflection: 5, 'Sanctified Judgement': 3, 'Improved Judgement': 2, 'Seal of Command': 1, 'Pursuit of Justice': 2, Conviction: 1 };   // the path through level 23
const stocked = { 4542: 10, 1205: 10, 1710: 5, 2871: 5 };   // a sword: sharpening stones
const base = (o: Partial<BookSave> = {}): BookSave => ({ class: 'PALADIN', name: 'Bunji', level: 23, xp: 410, xpMax: 1000, zone: 'Duskwood', unspent: 0, talents: { ...at23 }, bags: { ...stocked }, skills: { 'Two-Handed Maces': 115, 'Two-Handed Swords': 100 }, weapon: { id: 268484, dps: 21.03, sub: 8 }, done: { 95803: true, 94441: true }, faction: 'Horde', ...o });

test('the tables hold together: every path talent is in the tree with room for its ranks, every icon ships', () => {
  const total: Record<string, number> = {};
  for (const [n, , r] of PATH) { assert.ok(TREE.find(t => t.name === n), n); total[n] = (total[n] ?? 0) + r; }
  for (const [n, r] of Object.entries(total)) assert.ok(r <= TREE.find(t => t.name === n)!.max, `${n} ${r}`);
  assert.equal(PATH.reduce((s, p) => s + p[2], 0), 51, 'one point a level from 10 to 60');
  // weapon icons come from Wowhead at run time (omashuremote's /book/icons fallback); the rest ship
  const fetched = new Set(FETCHED_ICONS);
  for (const i of ICONS) if (!fetched.has(i)) assert.ok(existsSync(path.join(import.meta.dirname, '..', 'assets', 'omashu', 'book', 'icons', `${i}.jpg`)), i);
  for (const list of [FOOD, WATER, POTION]) assert.equal(new Set(list.map(w => w.id)).size, list.length);
  for (let i = 1; i < LADDER.length; i++) assert.ok(LADDER[i].dps > LADDER[i - 1].dps && LADDER[i].lvl >= LADDER[i - 1].lvl);
});

test('not a paladin, or nothing saved: no book', () => {
  assert.equal(makeBook(null), null);
  assert.equal(makeBook({ class: 'WARLOCK', level: 30 }), null);
  assert.ok(makeBook({ class: 'PALADIN', level: 1, faction: 'Horde' }), 'the Horde paladin has his book (2026-11-27)');
});

test('all done: no cards, nothing to restock, the stocked list', () => {
  const b = makeBook(base())!;
  assert.deepEqual(b.cards, []);
  assert.deepEqual(b.restock, []);
  assert.match(b.fine, /10 Moist Cornbread, 10 Melon Juice, 5 Greater Healing Potion, 5 Heavy Sharpening Stone/);
  assert.equal(b.spec, 'Retribution'); assert.equal(b.xpPct, 41); assert.equal(b.bracket, '20-40');
});

test('talent point: the next point of the leveling path, with its rank', () => {
  const b = makeBook(base({ unspent: 1, talents: { ...at23, 'Sanctified Judgement': 0 } }))!;
  assert.equal(b.cards[0].t, 'Spend your talent point');
  assert.equal(b.cards[0].d, 'Sanctified Judgement, rank 1 of 3');
  assert.equal(nextTalent({}, 10)?.name, 'Deflection', 'parry first');
  assert.equal(nextTalent(at23, 23), null, 'all taken');
  assert.equal(makeBook(base({ unspent: 2 }))!.cards[0].t, 'Spend your 2 talent points');
});

test('training: the trainer list split into new spells (with plain lines) and upgrades, total cost', () => {
  const b = makeBook(base({ level: 10, spells: ['Judgement', 'Holy Light', 'Seal of Righteousness'],
    train: [{ name: 'Lay on Hands', lvl: 10, rank: 1, cost: 300 }, { name: 'Seal of Fury', lvl: 10, rank: 1, cost: 300 }, { name: 'Seal of Righteousness', lvl: 10, rank: 2, cost: 300 }, { name: 'Holy Light', lvl: 14, rank: 3, cost: 2000 }] }))!;
  assert.deepEqual(b.train!.fresh.map(f => f.name), ['Lay on Hands', 'Seal of Fury']);
  assert.equal(b.train!.fresh[0].use, "Panic button when you're about to die."); assert.ok(b.train!.fresh[1].skip, 'tank seal: skip for now');
  assert.deepEqual(b.train!.ups.map(u => u.name + ' ' + u.rank), ['Seal of Righteousness 2'], 'only what you can learn now');
  assert.equal(b.train!.cost, 900);
  assert.equal(makeBook(base())!.train, null, 'nothing to train: no card');
});

test('pad v4: the seal sits beside Judgement on RT; Command replaces Righteousness; the swap seal only with Unsealed Wrath', () => {
  const lv8 = makeBook(base({ level: 8, talents: {}, spells: ['Seal of Righteousness', 'Judgement', 'Holy Strike', 'Holy Light', 'Hammer of Justice', 'Divine Protection'] }))!;
  assert.match(lv8.steps.find(s => s[4] === 'Judgement')![5], /Seal stays/);
  assert.ok(lv8.steps.some(s => s[4] === 'Hammer of Justice' && s[1] === 'RT' && s[2] === 'U'), 'the stun starts the attack: RT');
  assert.ok(lv8.steps.some(s => s[4] === 'Divine Protection' && s[1] === 'LT' && s[2] === 'A'));
  const seals = (b: ReturnType<typeof makeBook>) => b!.steps.filter(s => s[1] === 'RT' && (s[2] === 'Y' || s[2] === 'R')).map(s => s[4] + '@' + s[2]);
  const lv20 = makeBook(base({ level: 20, talents: {}, spells: ['Seal of Righteousness', 'Judgement', 'Holy Strike', 'Holy Light', 'Exorcism'] }))!;
  assert.deepEqual(seals(lv20), ['Seal of Righteousness@Y'], 'a seal before the talent');
  assert.equal(lv20.steps.find(s => s[4] === 'Holy Light')![2], 'X', 'Holy Light on X until Flash of Light');
  const lv22 = makeBook(base({ level: 22, spells: ['Seal of Righteousness', 'Seal of Command', 'Judgement', 'Holy Strike', 'Holy Light', 'Flash of Light'] }))!;
  assert.deepEqual(seals(lv22), ['Seal of Command@Y'], 'no swap seal before Unsealed Wrath');
  assert.equal(lv22.steps.find(s => s[4] === 'Holy Light')![2], 'Y');
  const lv44 = makeBook(base({ level: 44, talents: { ...at23, 'Unsealed Wrath': 1 }, spells: ['Seal of Righteousness', 'Seal of Command', 'Hammer of Wrath', 'Judgement'] }))!;
  assert.deepEqual(seals(lv44), ['Seal of Command@Y', 'Seal of Righteousness@R'], 'the swap seal from 40');
  const hw = lv44.steps.find(s => s[4] === 'Hammer of Wrath')!; assert.equal(hw[0], 'RT'); assert.equal(hw[2], 'D');
});

test('fight: only spells you know (no Hammer of Justice before you have it), new ones flagged', () => {
  const b = makeBook(base({ level: 6, talents: {}, spells: ['Seal of Righteousness', 'Judgement', 'Holy Strike', 'Holy Light', 'Seal of the Crusader', 'Devotion Aura'], fresh: ['Holy Strike'] }))!;
  assert.deepEqual(b.steps.map(s => s[4]), ['Seal of Righteousness', 'Judgement', 'Holy Strike', 'Holy Light']);
  assert.deepEqual(b.prep.map(s => s[4]), ['Devotion Aura']);
  const nc = b.cards.find(c => c.t === 'New: Holy Strike')!; assert.ok(nc && /RT \+ B/.test(nc.d) && nc.tab === 'fight', 'a new spell is taught on Now');
  assert.deepEqual(b.fresh, ['Holy Strike']); assert.equal(b.crusader, true);
});

test('weapon: the best open rung that beats what you hold; the Moonsilver Blade until its quest is done', () => {
  const b = makeBook(base({ weapon: { id: 270018, dps: 20.44, sub: 5 } }))!;
  assert.equal(b.cards[0].t, 'Moonsilver Blade is waiting');
  assert.equal(b.cards[0].tab, undefined, 'no Gear tab to open (2026-11-27)');
  assert.ok(!('ladder' in b) && !('gearNote' in b), 'the Gear tab is gone');
  assert.ok(!makeBook(base({ weapon: { id: 270018, dps: 20.44, sub: 5 }, done: { 95803: true, 94441: true, 95126: true } }))!.cards.some(c => /Moonsilver/.test(c.t)), 'quest done');
  assert.ok(makeBook(base({ weapon: { id: 270018, dps: 20.44, sub: 5 }, done: { 95803: true, 94441: true, 95036: true } }))!.cards.some(c => /Moonsilver/.test(c.t)), '95036 (A Moon-Kissed Blade) gives no blade: the reward quest is 95126');
  assert.equal(LADDER.find(r => r.name === 'Moonsilver Blade')!.quest, 95126);
});

test('weapon skill: three levels before the rung that needs it', () => {
  // 2026-11-28: Corpsemaker (29) is a two-hand axe, so 26 asks for axes; polearms wait for the Harpoon (35) at 32
  assert.ok(!makeBook(base({ level: 25 }))!.cards.some(c => /Two-Handed Axes/.test(c.t)));
  const b = makeBook(base({ level: 26, talents: {} }))!;
  assert.ok(b.cards.some(c => c.t === 'Learn Two-Handed Axes soon'), JSON.stringify(b.cards));
  assert.ok(!makeBook(base({ level: 26, skills: { 'Two-Handed Axes': 1 } }))!.cards.some(c => /Two-Handed Axes/.test(c.t)));
  assert.ok(makeBook(base({ level: 32, talents: {}, skills: { 'Two-Handed Axes': 1, 'Two-Handed Swords': 1 }, weapon: { id: 6687, dps: 28.95, sub: 1 } }))!.cards.some(c => c.t === 'Learn Polearms soon'));
  assert.ok(!makeBook(base({ level: 13 }))!.cards.some(c => /Two-Handed Axes/.test(c.t)), 'no nag for an axe weaker than what he holds');
});

test('Cheap Upgrades: only +60% or more, two at most', () => {
  const b = makeBook(base({ cu: { list: [{ name: 'Ringed Chestguard', slot: 'Chest', price: 11000, pct: 64 }, { name: 'Meh Boots', slot: 'Feet', pct: 40 }] } }))!;
  const c = b.cards.filter(c => c.tone === 'green');
  assert.equal(c.length, 1);
  assert.equal(c[0].t, 'Upgrade: Ringed Chestguard'); assert.equal(c[0].d, 'Cheap Upgrades: chest +64% · AH 1g 10s'); assert.equal(c[0].go, '+64%');
});

test('restock: low items for your level, with auction prices; the cheaper potion when the better one costs far more', () => {
  const b = makeBook(base({ weapon: { id: 270018, dps: 20.44, sub: 5 }, bags: { 4542: 10, 1179: 12, 3241: 1 } }), { 929: 1800, 1710: 15000, 3241: 900 })!;   // a mace: weightstones
  const water = b.restock.find(r => r.slot.startsWith('Water'))!;
  assert.equal(water.slot, 'Water · upgrade'); assert.equal(water.t, 'Melon Juice ×10'); assert.match(water.d, /^You carry Ice Cold Milk\. 835 mana/); assert.deepEqual(water.price, ['vendor']);
  const pot = b.restock.find(r => r.slot.startsWith('Potion'))!;
  assert.equal(pot.t, 'Healing Potion ×5'); assert.deepEqual(pot.price, ['AH 18s', '90s total']); assert.match(pot.d, /^Greater heals 63% more but costs 8×: not yet$/);
  const stone = b.restock.find(r => r.slot.startsWith('Weapon'))!;
  assert.equal(stone.slot, 'Weapon · you have 1'); assert.equal(stone.t, 'Heavy Weightstone ×5'); assert.deepEqual(stone.price, ['AH 9s', '45s total']);
  assert.ok(!b.restock.some(r => r.slot.startsWith('Food')), 'food is fine');
});

test('restock: a sharp weapon wants sharpening stones; First Aid adds bandages you can make', () => {
  const b = makeBook(base({ level: 36, weapon: { id: 274601, dps: 35.74, sub: 6 }, skills: { Polearms: 180, 'First Aid': 110 }, bags: {} }))!;
  assert.ok(b.restock.some(r => r.t === 'Dense Sharpening Stone ×5'));
  const band = b.restock.find(r => r.slot.startsWith('Bandage'))!;
  assert.equal(band.t, 'Silk Bandage ×10'); assert.deepEqual(band.price, ['you make it']);
});

test('coins read like the game', () => {
  assert.equal(coin(11000), '1g 10s'); assert.equal(coin(1800), '18s'); assert.equal(coin(9), '9c'); assert.equal(coin(20000), '2g');
});

test('Upgrades tab: Cheap Upgrades\' mode, budget and list pass through, bad entries dropped', () => {
  const b = makeBook(base({ cu: { rich: true, max: 50000, list: [{ id: 2264, name: 'Mantle of Thieves', slot: 'Shoulder', price: 11000, pct: 64.4 }, { name: 'no id' }, { id: -1, name: 'bad' }] } }))!;
  assert.equal(b.cu.rich, true); assert.equal(b.cu.max, 50000);
  assert.deepEqual(b.cu.list, [{ id: 2264, name: 'Mantle of Thieves', slot: 'Shoulder', price: 11000, pct: 64 }]);
  assert.equal(b.cards.find(c => c.tone === 'green')!.item, 2264, 'the remote can give the card its real icon');
  assert.deepEqual(makeBook(base())!.cu, { rich: false, max: null, list: [] });
});

// ---------------------------------------------------------------- audit fixes, 2026-11-26 (live save: Bunji, level 8)

test('1. train: a first rank of a spell you know is never listed; the same name and rank only once', () => {
  const b = makeBook(base({ level: 8, spells: ['Judgement', 'Holy Light'], train: [{ name: 'Judgement', lvl: 4, rank: 0, cost: 100, id: 10321 }] }))!;
  assert.equal(b.train, null, 'live: Judgement listed while known');
  const c = makeBook(base({ level: 10, spells: ['Holy Light'], train: [{ name: 'Holy Light', lvl: 6, rank: 1, cost: 100 }, { name: 'Lay on Hands', lvl: 10, rank: 1, cost: 300 }, { name: 'Lay on Hands', lvl: 10, rank: 1, cost: 300 }, { name: 'Holy Light', lvl: 6, rank: 2, cost: 100 }] }))!;
  assert.deepEqual(c.train!.fresh.map(f => f.name), ['Lay on Hands']);
  assert.deepEqual(c.train!.ups.map(u => u.name + ' ' + u.rank), ['Holy Light 2']);
  assert.equal(c.train!.cost, 400, 'what is listed is what is paid');
});

test('2. New cards: real lines for Purify and friends; an unknown spell makes no claim about the pad or Fight', () => {
  const b = makeBook(base({ level: 8, fresh: ['Purify', 'Hammer of Justice', 'Some Odd Spell'] }))!;
  assert.match(b.cards.find(c => c.t === 'New: Purify')!.d, /poison and a disease.*set 2, LT \+ B$/);
  assert.equal(b.cards.find(c => c.t === 'New: Some Odd Spell')!.d, 'In your spellbook.');
  assert.ok(!b.cards.some(c => /in Fight/.test(c.d)));
  for (const n of ['Purify', 'Redemption', 'Blessing of Salvation', 'Frost Resistance Aura', 'Fire Resistance Aura', 'Blessing of Light', 'Blessing of Sacrifice',
    'Greater Blessing of Might', 'Greater Blessing of Wisdom', 'Greater Blessing of Light', 'Greater Blessing of Salvation', 'Greater Blessing of Kings']) {
    assert.ok(SPELLS[n]?.what && (SPELLS[n].use || SPELLS[n].skip) && SPELLS[n].pad, n);
  }
  assert.equal(SPELLS['Redemption'].pad, 'set 2, D-right'); assert.equal(SPELLS['Blessing of Salvation'].pad, 'In your spellbook');
});

test('3. spellbook folders are not spells: no card, no train row, nothing in fresh', () => {
  const b = makeBook(base({ level: 8, spells: ['Auras', 'Blessings', 'Seals', 'Holy Light'], fresh: ['Auras', 'Seals', 'Purify'], train: [{ name: 'Blessings', lvl: 4, rank: 0 }] }))!;
  assert.deepEqual(b.fresh, ['Purify']);
  assert.ok(!b.cards.some(c => /Auras|Seals|Blessings/.test(c.t)));
  assert.equal(b.train, null);
});

test('4. Cheap Upgrades: slot numbers in plain words, one row per item (its cheapest), one card per slot', () => {
  const list = [{ id: 4564, name: 'Spiked Club of the Wolf', pct: 253.8, price: 610, slot: 16 }, { id: 4564, name: 'Spiked Club of Spirit', pct: 252.4, price: 614, slot: 16 },
    { id: 4564, name: 'Spiked Club of Spirit', pct: 252.4, price: 610, slot: 16 }, { id: 3192, name: 'Short Bastard Sword of Holy Wrath', pct: 229.7, price: 490, slot: 16 },
    { id: 2264, name: 'Mantle of Thieves', pct: 70, price: 1100, slot: 3 }];
  const b = makeBook(base({ cu: { list } }))!;
  const c = b.cards.filter(c => c.tone === 'green');
  assert.deepEqual(c.map(c => c.d), ['Cheap Upgrades: main hand +254% · AH 6s', 'Cheap Upgrades: shoulder +70% · AH 11s']);
  assert.deepEqual(b.cu.list.map(u => `${u.name} ${u.slot} ${u.price}`), ['Spiked Club of the Wolf Main hand 610', 'Spiked Club of Spirit Main hand 610',
    'Short Bastard Sword of Holy Wrath Main hand 490', 'Mantle of Thieves Shoulder 1100']);
});

test('5. food: the cheese line counts, and "you have" counts every food you can eat at your level', () => {
  const b = makeBook(base({ level: 8, bags: { 2070: 10 } }))!;
  const food = b.restock.find(r => r.slot.startsWith('Food'))!;
  assert.equal(food.slot, 'Food · upgrade'); assert.match(food.d, /^You carry Darnassian Bleu\./);
  const c = makeBook(base({ level: 8, bags: { 4541: 2, 2070: 1, 422: 9 } }))!;
  assert.equal(c.restock.find(r => r.slot.startsWith('Food'))!.slot, 'Food · you have 3', 'Dwarven Mild (15) is not usable at 8');
  assert.match(makeBook(base({ level: 15, bags: { ...stocked, 4542: 0, 422: 6 } }))!.fine, /6 Dwarven Mild/);
});

test('6. Hammer of Justice: after Holy Strike until Seal of Command, then before Judgement', () => {
  const pre = rotation(new Set(['Seal of Righteousness', 'Judgement', 'Holy Strike', 'Hammer of Justice']), {}).steps.map(s => s[4]);
  assert.deepEqual(pre, ['Seal of Righteousness', 'Judgement', 'Holy Strike', 'Hammer of Justice']);
  const cmd = rotation(new Set(['Judgement', 'Holy Strike', 'Hammer of Justice']), { 'Seal of Command': 1 }).steps;
  assert.deepEqual(cmd.map(s => s[4]).slice(0, 4), ['Seal of Command', 'Hammer of Justice', 'Judgement', 'Holy Strike']);
  assert.match(cmd[1][5], /twice the damage/);
});

test('7. Forsaken class quests: each chain done by its last quest or the spell it gives; mounts by spell', () => {
  const at = (o: Partial<BookSave>) => makeBook(base({ level: 60, weapon: { id: 279260, dps: 61.52, sub: 1 }, done: {}, ...o }))!.cards.find(c => c.t.startsWith('Class quest'))?.t;
  assert.equal(at({}), 'Class quest: Bandarion Keep: the Forsaken paladins (a mace, a shield)');
  assert.equal(at({ done: { 99152: true } }), 'Class quest: Bandarion Keep: the Forsaken paladins (a mace, a shield)', 'the start only');
  assert.equal(at({ done: { 95803: true } }), 'Class quest: A Lesson in Divinity (Redemption): Danitha Morr, Bandarion Keep');
  assert.equal(at({ done: { 95803: true }, spells: ['Redemption'] }), "Class quest: A Paladin's Steed (Warhorse): Garen Largo, Undercity");
  assert.equal(at({ done: { 95803: true, 94441: true } }), "Class quest: A Paladin's Steed (Warhorse): Garen Largo, Undercity", 'chain end');
  assert.equal(at({ done: { 95803: true }, spells: ['Redemption', 'Summon Warhorse'] }), 'Class quest: Justice and Retribution (Charger): Danitha Morr');
  assert.equal(at({ done: { 95803: true }, spells: ['Redemption', 'Summon Charger'] }), undefined);
  assert.equal(makeBook(base({ level: 30, done: [] }))!.cards.find(c => c.t.startsWith('Class quest'))!.t, 'Class quest: Bandarion Keep: the Forsaken paladins (a mace, a shield)', 'done as an empty Lua list');
});

test('8. Hammerbone waits for Wailing Caverns, 20', () => {
  const lo = { level: 19, talents: {}, weapon: { id: 5579, dps: 2.6, sub: 5 }, skills: { 'Two-Handed Maces': 90, 'Two-Handed Axes': 1 } };
  assert.ok(!makeBook(base(lo))!.cards.some(c => /Hammerbone/.test(c.t)));
  assert.ok(makeBook(base({ ...lo, level: 20, done: { 95803: true, 94441: true, 95126: true } }))!.cards.some(c => c.t === 'Hammerbone is waiting'));
});

test('9. Seal of Command: new ranks at 30, 40, 50 and 60', () => assert.match(SPELLS['Seal of Command'].use!, /30, 40, 50 and 60/));

test('10. before a fight: the aura on LT+RT+B; Kings takes Might\'s D-up button once you know it', () => {
  const b = makeBook(base({ level: 20, spells: ['Devotion Aura', 'Blessing of Might', 'Blessing of Kings'] }))!;
  assert.deepEqual(b.prep.map(p => p[4]), ['Devotion Aura', 'Blessing of Kings']);
  assert.equal(b.prep[0][0] + b.prep[0][2], 'LTRTB'); assert.equal(b.prep[1][0] + b.prep[1][2], 'D-upU');
  assert.deepEqual(makeBook(base({ level: 20, spells: ['Blessing of Might'] }))!.prep.map(p => p[4]), ['Blessing of Might']);
});

test('11. a malformed save never breaks the page', () => {
  const bad = { spells: 'Judgement', fresh: { a: 1 }, train: 5, done: 'x', cu: { list: 'nope' } } as unknown as Partial<BookSave>;
  const b = makeBook(base(bad))!;
  assert.ok(b); assert.deepEqual(b.fresh, []); assert.equal(b.train, null); assert.deepEqual(b.cu.list, []);
  assert.ok(makeBook(base({ train: [null, 'x', { name: 3 }] as never, cu: { list: [null, 7] as never } })));
});

test('the road (sheet 25): one point a level from his next point; off the path moves it, never breaks it', () => {
  const r0 = road({});
  assert.deepEqual(r0.road.slice(0, 2), [{ lvl: 10, name: 'Deflection', rank: 1 }, { lvl: 11, name: 'Deflection', rank: 2 }]);
  assert.equal(r0.road.length, 51, '10 to 60'); assert.equal(r0.capstone, 40); assert.deepEqual(r0.off, []);
  assert.deepEqual(road(at23).road[0], { lvl: 24, name: 'Conviction', rank: 2 }, 'level 23 on the path: Conviction 2 next, at 24');
  // Benediction 2 instead of Deflection: finish Benediction to 5 in Deflection's place, capstone still 40
  const b = road({ Benediction: 2 });
  assert.deepEqual(b.road.slice(0, 3).map(p => p.name + ' ' + p.rank + ' @' + p.lvl), ['Benediction 3 @12', 'Benediction 4 @13', 'Benediction 5 @14']);
  assert.ok(!b.road.some(p => p.name === 'Deflection'), 'no Deflection after the swap');
  assert.equal(b.capstone, 40); assert.equal(b.off[0].name, 'Benediction'); assert.match(b.off[0].note, /Finish it to 5\. Unsealed Wrath still lands at 40/);
  // two points somewhere else: the whole road moves two levels, and says so
  const o = road({ Deflection: 5, 'Divine Strength': 2 });
  assert.equal(o.road[0].lvl, 17); assert.equal(o.capstone, 42);
  assert.equal(o.off[0].name, 'Divine Strength'); assert.match(o.off[0].note, /Unsealed Wrath moves to 42/);
  // the road never runs past 60
  assert.ok(o.road.every(p => p.lvl <= 60));
  // tier gates hold on the path: no point comes before its row opens (5 points in that tree per row)
  const per: Record<string, number> = {};
  for (const p of r0.road) { const t = TREE.find(x => x.name === p.name)!; assert.ok((per[t.tree] ?? 0) >= 5 * (t.tier - 1), `${p.name} at ${p.lvl}`); per[t.tree] = (per[t.tree] ?? 0) + 1; }
});

test('detours (sheet 27): the nearest and the biggest two-hander in reach, with the gain over his weapon', () => {
  const d = detours(7, 1.84, new Set(), 'Tirisfal Glades');
  assert.deepEqual(d.map(x => x.id), [99156, 5730], 'level 7: Rear Guard Patrol (nearest), Hidden Enemies (biggest)');
  assert.equal(d[0].gain, 4.8); assert.equal(d[1].gain, 8.8);
  assert.equal(d[0].here, true, 'Deathguard Linnea is in his zone'); assert.equal(d[1].here, false);
  assert.deepEqual(detours(7, 1.84, new Set([99156]), '').map(x => x.id), [99, 5730], 'a done quest never shows');
  assert.equal(detours(7, 0, new Set(), '')[0].gain, undefined, 'no gain without his weapon\'s DPS');
  assert.deepEqual(detours(35, 21, new Set(), '').map(x => x.id), [1383, 93128], 'past 30: the 30-60 list');
  assert.deepEqual(detours(30, 21, new Set(), '').map(x => x.id), [98823, 1089], 'one two-hander in reach: the nearest armor fills in');
  assert.ok(!detours(34, 21, new Set(), '').some(x => x.id === 98823), 'outgrown two levels past it');
  const late = detours(16, 30, new Set(), '');
  assert.ok(late.every(x => !x.dps) && late.length === 2, 'no two-hander beats a 30 DPS weapon: the nearest armor or XP quests instead');
  assert.ok(late.every(x => x.min <= 16));
  assert.deepEqual(detours(60, 70, new Set(DETOURS.map(x => x.id)), ''), [], 'all done: nothing');
  for (const x of DETOURS) { assert.ok(Number.isInteger(x.id) && x.id > 0 && x.id <= 999999, x.name); assert.ok(x.min <= x.lvl, x.name); assert.ok(x.dps || x.stats || x.xp, x.name); }
  assert.ok(!DETOURS.some(x => x.id === 95126 || x.id === 95140), 'the Lumina class chain is Polestar\'s');
});

test('detours and profession switches reach the book', () => {
  const b = makeBook(base({ level: 7, weapon: { id: 1, dps: 1.84, sub: 5 }, zone: 'Tirisfal Glades', done: {} }))!;
  assert.deepEqual(b.detours.map(x => x.id), [99156, 5730]);
  assert.deepEqual(b.weapon, { dps: 1.84, word: 'mace' });
  assert.deepEqual(b.swaps, []);
  assert.deepEqual(swaps(50, { Skinning: 200 }).map(s => s.to), ['Alchemy'], 'Skinning -> Alchemy at 50 (2026-11-28)');
  assert.deepEqual(swaps(60, { Skinning: 200, Herbalism: 250 }).map(s => s.to), ['Alchemy'], 'Herbalism stays for good');
  assert.deepEqual(swaps(60, { Alchemy: 1 }), [], 'gone once learned');
  assert.deepEqual(swaps(49, {}), []);
  assert.deepEqual(makeBook(base({ bags: { 858: 3 } }))!.bags, { 858: 3 }, 'bag counts for his own errands');
});

// 2026-11-28 (reports/Undead Ret paladin leveling gear.md, Joshua: "Do all of it")
test('ladder: Corpsemaker is a two-hand axe (not a polearm); the Greataxe is a detour with its skill', () => {
  assert.equal(LADDER.find(r => r.name === 'Corpsemaker')!.skill, 'Two-Handed Axes');
  assert.equal(DETOURS.find(d => d.reward === 'Forsaken Greataxe')!.skill, 'Two-Handed Axes');
});
test('learn errands: each missing weapon skill once due, with trainer and cost; none once learned or outgrown', () => {
  const sk = { Maces: 1, 'Two-Handed Maces': 1 };
  const at10 = learnErrands(10, sk, 7.2, new Set());
  assert.deepEqual(at10.map(l => l.skill), ['Two-Handed Swords'], 'swords from 10 (before Old Fire-Eye)');
  assert.match(at10[0].where, /Archibald/); assert.equal(at10[0].cost, 1000);
  assert.deepEqual(learnErrands(12, sk, 7.2, new Set()).map(l => l.skill), ['Two-Handed Swords', 'Two-Handed Axes'], 'axes from 12');
  assert.deepEqual(learnErrands(12, { ...sk, 'Two-Handed Swords': 1, 'Two-Handed Axes': 1 }, 7.2, new Set()).map(l => l.skill), [], 'learned: gone');
  assert.ok(!learnErrands(33, sk, 70, new Set()).length, 'nothing that needs it would be an upgrade: no errand');
  assert.ok(learnErrands(32, { ...sk, 'Two-Handed Swords': 1, 'Two-Handed Axes': 1 }, 30, new Set()).some(l => l.skill === 'Polearms'), 'polearms from 32, for the Harpoon');
  assert.ok(learnErrands(40, { ...sk, 'Two-Handed Swords': 1, 'Two-Handed Axes': 1, Polearms: 1 }, 30, new Set()).some(l => l.skill === 'Plate Mail'), 'plate at 40');
  assert.ok(!learnErrands(40, { ...sk, 'Two-Handed Swords': 1, 'Two-Handed Axes': 1, Polearms: 1, 'Plate Mail': 1 }, 30, new Set()).some(l => l.skill === 'Plate Mail'), 'plate learned: gone');
});
test('detours: a weapon he cannot use yet says which skill to learn first, and where', () => {
  const d = detours(13, 7.2, new Set(), 'Tirisfal Glades', { Maces: 1, 'Two-Handed Maces': 1 });
  const axe = d.find(x => x.skill === 'Two-Handed Axes');
  assert.equal(axe?.learn, 'Learn Two-Handed Axes first (Orgrimmar)', JSON.stringify(axe));
  const known = detours(13, 7.2, new Set(), 'Tirisfal Glades', { 'Two-Handed Axes': 1 });
  assert.ok(known.every(x => !x.learn), 'skill known: no line');
  assert.ok(detours(13, 7.2, new Set(), '', {}).every(x => !x.learn), 'skills not read yet: no line');
});
test('detours: 25% better to be worth the trip; an outgrown quest in the log is offered to drop (Joshua 2026-11-28)', () => {
  const ids = (l: { id: number }[]) => l.map(x => x.id);
  assert.ok(!ids(detours(10, 10, new Set(), '', {})).includes(99), 'Logsplitter 10.8 vs 10: x1.08, hidden');
  assert.ok(ids(detours(10, 10, new Set(), '', {})).includes(5730), 'Axe of Orgrimmar 16.1 vs 10: x1.6, shown');
  assert.deepEqual(drops([99, 5730], 12, new Set()).map(d => d.id), [99], 'with a 12 DPS mace only Arugal\'s Folly is outgrown');
  assert.deepEqual(drops([99], 12, new Set([99])), [], 'done: nothing to drop');
  assert.deepEqual(drops([99], 0, new Set()), [], 'weapon unknown: never offer to drop');
  assert.deepEqual(drops(undefined, 12, new Set()), [], 'no log read');
});

// ---- professions and gold (2026-11-28; omashu reports/WoW Forever professions for Ret leveling.md, "Twelve phone cards")
const days = (markets: number[], listed = 314): PriceDay[] => markets.map((m, k) => [20779 + k, m, m, listed]);
const lich = days([3200, 3300, 3400, 3500, 3400, 3600, 3300, 5400]);
const durotar = (o: Partial<BookSave> = {}) => base({ level: 10, zone: 'Durotar', weapon: { id: 1194, dps: 7.4, sub: 5 }, bags: { 2447: 14, 249399: 3, 117: 5 },
  skills: { Herbalism: 57, Skinning: 73, 'First Aid': 1, Cooking: 1 }, caps: { Herbalism: 75, Skinning: 75, 'First Aid': 75, Cooking: 75 }, ...o });

test('level 10 in Durotar: Skinning wall, then the Frilled Lichen spike, then Longjaw, in that order', () => {
  const b = makeBook(durotar(), { 4592: 17 }, { 249399: lich })!;
  assert.deepEqual(b.nudges.map(n => n.kind), ['wall', 'sell', 'eat']);
  const [wall, sell, eat] = b.nudges;
  assert.equal(wall.t, 'Train Journeyman Skinning'); assert.equal(wall.cost, 500);
  assert.match(wall.d, /Skinning 73\/75 · Thuwd/);
  assert.deepEqual(wall.guide.places!.map(p => p.who), ['Thuwd', 'Dranh', 'Rand Rhobart'], 'nearest first: Orgrimmar and the Barrens before Tirisfal');
  assert.equal(sell.t, 'Sell Frilled Lichen'); assert.equal(sell.cost, 5400 * 3); assert.match(sell.d, /54s each, usually 34s · you have 3/);
  assert.equal(sell.guide.history!.listed, 314);
  assert.equal(eat.item, 4592); assert.match(eat.d, /17c on the AH/);
});

test('rank wall: off without a cap, off below cap - 5, off before the level, "capped" at the cap, never past the plan', () => {
  const kinds = (o: Partial<BookSave>) => makeBook(durotar({ bags: { 4592: 5 }, ...o }))!.nudges.filter(n => n.kind === 'wall');
  assert.equal(kinds({ caps: undefined }).length, 0, 'no maxRank saved yet: say nothing');
  assert.equal(kinds({ skills: { Skinning: 69 } }).length, 0);
  assert.equal(kinds({ level: 9 }).length, 0, 'Journeyman needs level 10');
  const at = kinds({ skills: { Herbalism: 75 } })[0];
  assert.match(at.d, /Herbalism 75\/75: capped · Mishiki/, "Sen'jin is in Durotar: Mishiki first");
  assert.match(at.guide.lead, /capped/);
  assert.equal(kinds({ level: 35, skills: { Skinning: 222 }, caps: { Skinning: 225 } }).length, 0, 'Skinning only goes to Expert: it is unlearned at 50');
  assert.equal(kinds({ level: 35, skills: { Herbalism: 222 }, caps: { Herbalism: 225 } })[0].cost, 50000);
});

test('sell now: 1.5x the 7-day middle price, 50 listed, 7 scan days; never a "hold for raids" herb', () => {
  assert.ok(spike(lich));
  assert.equal(spike(lich.slice(-6)), null, 'fewer than 7 scan days: off');
  assert.equal(spike(days([3200, 3300, 3400, 3500, 3400, 3600, 3300, 5000])), null, '5000 < 1.5 x 3400');
  assert.equal(spike(days([3200, 3300, 3400, 3500, 3400, 3600, 3300, 5400], 49)), null, 'too few listed');
  const b = makeBook(durotar({ bags: { 13468: 2, 4592: 5 } }), {}, { 13468: lich })!;
  assert.ok(!b.nudges.some(n => n.kind === 'sell'), 'Black Lotus is held for the raids');
});

test('eat for XP: off while he carries food of his band, the band moves with his level', () => {
  assert.ok(!makeBook(durotar({ bags: { 4592: 4 } }))!.nudges.some(n => n.kind === 'eat'));
  assert.ok(!makeBook(durotar({ bags: { 2681: 4 } }))!.nudges.some(n => n.kind === 'eat'), 'his own Roasted Boar Meat counts at 10');
  const e = makeBook(durotar({ level: 26, bags: { 4592: 4 }, caps: {} }))!.nudges.find(n => n.kind === 'eat')!;
  assert.equal(e.item, 8364, 'at 25 the Longjaw is a band behind: Mithril Head Trout');
});

test('level-up buy: two levels from its level; weightstone for a mace, sharpening stone for an axe', () => {
  const at = (level: number, sub: number) => makeBook(durotar({ level, weapon: { id: 1, dps: 9, sub }, bags: { 4592: 5 }, caps: {} }))!.nudges.find(n => n.kind === 'buy');
  const mace = at(15, 5)!;
  assert.equal(mace.t, 'Level 15: 4 Forceful Medium kits');
  assert.ok(mace.guide.items!.some(i => i.name === 'Heavy Weightstone'));
  assert.ok(at(16, 1)!.guide.items!.some(i => i.name === 'Heavy Sharpening Stone'));
  assert.equal(at(17, 5), undefined, 'gone after two levels');
  assert.equal(at(14, 5), undefined);
  assert.equal(at(20, 5)!.t, 'Level 20: Elixir of Ogre Strength');
});

test('Cooking and First Aid: the book at 125, the recipe for 10 points, Triage only from 35', () => {
  const nu = (o: Partial<BookSave>) => makeBook(durotar({ bags: { 4592: 5 }, caps: {}, level: 21, ...o }))!.nudges;
  const book = nu({ skills: { 'First Aid': 128 } }).find(n => n.kind === 'book')!;
  assert.equal(book.cost, 10000); assert.equal(book.guide.places![0].who, "Balai Lok'Wein");
  assert.equal(nu({ skills: { 'First Aid': 128 }, caps: { 'First Aid': 225 } }).find(n => n.kind === 'book'), undefined, 'already read');
  assert.equal(nu({ skills: { Cooking: 52 } }).find(n => n.kind === 'recipe')!.t, 'Learn Longjaw Mud Snapper');
  assert.equal(nu({ skills: { Cooking: 61 } }).find(n => n.kind === 'recipe'), undefined, 'ten points on: he has it');
  assert.equal(nu({ skills: { 'First Aid': 225 }, caps: { 'First Aid': 225 } }).find(n => n.kind === 'quest'), undefined, 'Triage needs level 35');
  assert.equal(nu({ level: 35, skills: { 'First Aid': 225 }, caps: { 'First Aid': 225 } }).find(n => n.kind === 'quest')!.t, 'Do Triage');
  const fa = nu({ skills: { 'First Aid': 41 } }).find(n => n.kind === 'recipe')!;
  assert.equal(fa.guide.places![0].who, 'Rawrk', 'a trainer recipe: the nearest First Aid trainer');
});

test('never more than 3 nudges, in the report\'s order', () => {
  const n = profNudges({ level: 20, zone: 'Durotar', skills: { Herbalism: 148, Skinning: 150, 'First Aid': 128, Cooking: 52 }, caps: { Herbalism: 150, Skinning: 150 },
    bags: { 249399: 3 }, weaponSub: 5, price: () => null, history: { 249399: lich } });
  assert.equal(MAX_NUDGES, 3);
  assert.deepEqual(n.map(x => x.kind), ['wall', 'wall', 'sell'], 'eat, buy, book and recipe all qualify but wait');
  const m = profNudges({ level: 20, zone: 'Durotar', skills: { 'First Aid': 128, Cooking: 52 }, caps: {}, bags: {}, weaponSub: 5, price: () => null, history: {} });
  assert.deepEqual(m.map(x => x.kind), ['buy', 'eat', 'book']);
});

test('nearest trainer: his zone, then next door, then his continent', () => {
  assert.deepEqual(nearest(PROF_TRAINERS.Herbalism, 'Tirisfal Glades').map(t => t.who), ['Faruza', 'Martha Alliestar', 'Jandi']);
  assert.deepEqual(nearest(PROF_TRAINERS.Herbalism, 'The Barrens', 2).map(t => t.who), ['Jandi', 'Mishiki']);
  assert.equal(nearest(PROF_TRAINERS.Herbalism, '').length, 3, 'no zone read: table order');
});
