// OmaHome's correction step (omahome PLAN.md "Voice", 2026-12-01): what the iPhone heard, turned into what he means
// in WoW chat. In this order:
//  1. letter names inside a run of 2+ letters become letters ("el eff gee" -> "l f g"); a lone "you" or "see" in a
//     normal sentence stays ("see you later" is left alone: a run needs at least one sure letter);
//  2. runs of 2-5 single letters/digits are looked up in the map ("l f g" -> LFG), else joined in capitals ("x y z" -> XYZ);
//  3. the phrase map, whole words, any case, longest phrase first ("looking for group" -> LFG);
//  4. WoW's own words and the names in chat: the exact spelling when it's said right ("linen cloth" -> Linen Cloth),
//     then by sound (Double Metaphone) and spelling when it's close ("tavvy ember" -> Tavi Ember, "org rim are" -> Orgrimmar).
// Plain English words are never touched, and nothing is ever shortened unless the map says so. The raw text is kept for undo.
// A plain script (no modules): it sets OmaCorrect on the page; the tests load it the same way.
(function (root) {
  'use strict';
  // everyday words that are never "fixed" into a WoW word, and letter names that are also words
  var COMMON = ('a about above after again all also am an and any are around as at away back bad be because been before being best ' +
    'better big bit both but buy by call came can cant come could day did do does dont done down each even every few find first for ' +
    'from get give go going gone good got great had has have he hello help her here hey hi him his home how i if im in into is it its ' +
    'just keep kill know last later left let like little long look lot make man many may me more most much must my need new next ' +
    'nice no not now of off oh ok okay old on one only or other our out over own people please put quest quick ready real really ' +
    'right run said same say see sell send she should so some soon sorry still stop sure take tell than thank thanks that the their ' +
    'them then there these they thing think this those time to today too try two up us use very wait want was way we well went were ' +
    'what when where which while who why will with work would yeah yes yet you your yours three four five six seven eight nine ten ' +
    'twenty guys guy man pls plz lol cool fine ill hes shes thats whats').split(' ');
  var COMMON_SET = {}; COMMON.forEach(function (w) { COMMON_SET[w] = true; });
  var AMBIGUOUS = { you: 1, see: 1, why: 1, are: 1, tea: 1, oh: 1, eye: 1, bee: 1, queue: 1, ex: 1, ay: 1, cue: 1, i: 1, a: 1, es: 1, el: 0 };

  // ---------- Double Metaphone (condensed): a primary and an alternate sound key ----------
  function isV(c) { return c === 'A' || c === 'E' || c === 'I' || c === 'O' || c === 'U' || c === 'Y'; }
  function doubleMetaphone(word) {
    var w = String(word || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!w) return ['', ''];
    var p = '', a = '', i = 0, n = w.length;
    var at = function (k) { return k >= 0 && k < n ? w.charAt(k) : ''; };
    var sub = function (k, len) { return w.substr(k, len); };
    var add = function (x, y) { p += x; a += (y === undefined ? x : y); };
    if (/^(GN|KN|PN|WR|PS)/.test(w)) i = 1;
    if (w.charAt(0) === 'X') { add('S'); i = 1; }
    else if (sub(0, 2) === 'WH') { add('A'); i = 2; }
    while (i < n) {
      var c = w.charAt(i);
      if (c === at(i - 1) && c !== 'C') { i++; continue; }
      switch (c) {
        case 'A': case 'E': case 'I': case 'O': case 'U': case 'Y': if (i === 0) add('A'); i++; break;
        case 'B': add('P'); i++; break;
        case 'C':
          if (sub(i, 2) === 'CH') { add('X', 'K'); i += 2; }
          else if (/^C[IEY]/.test(sub(i, 2))) { add('S'); i += 2; }
          else if (sub(i, 2) === 'CK' || sub(i, 2) === 'CC' || sub(i, 2) === 'CQ') { add('K'); i += 2; }
          else { add('K'); i++; }
          break;
        case 'D': if (sub(i, 2) === 'DG' && /[IEY]/.test(at(i + 2))) { add('J'); i += 3; } else { add('T'); i += (at(i + 1) === 'T' ? 2 : 1); } break;
        case 'F': add('F'); i++; break;
        case 'G':
          if (at(i + 1) === 'H') { if (i > 0 && !isV(at(i - 1))) { add('K'); } else if (i === 0) { add('K'); } i += 2; }
          else if (at(i + 1) === 'N') { if (i === 0) add('N'); else add('KN', 'N'); i += 2; }
          else if (/[IEY]/.test(at(i + 1))) { add('J', 'K'); i += 2; }
          else { add('K'); i++; }
          break;
        case 'H': if (isV(at(i + 1)) && (i === 0 || isV(at(i - 1)))) add('H'); i++; break;
        case 'J': add('J', 'H'); i++; break;
        case 'K': add('K'); i++; break;
        case 'L': add('L'); i++; break;
        case 'M': add('M'); i += (sub(i, 2) === 'MB' && i + 2 === n) ? 2 : 1; break;
        case 'N': add('N'); i++; break;
        case 'P': if (at(i + 1) === 'H') { add('F'); i += 2; } else { add('P'); i++; } break;
        case 'Q': add('K'); i++; break;
        case 'R': add('R'); i++; break;
        case 'S':
          if (sub(i, 2) === 'SH' || /^SI[OA]/.test(sub(i, 3))) { add('X', 'S'); i += 2; }
          else if (sub(i, 3) === 'SCH') { add('SK'); i += 3; }
          else if (/^SC[IEY]/.test(sub(i, 3))) { add('S'); i += 3; }
          else { add('S'); i++; }
          break;
        case 'T':
          if (/^TI[OA]/.test(sub(i, 3))) { add('X'); i += 3; }
          else if (sub(i, 2) === 'TH') { add('0', 'T'); i += 2; }
          else if (sub(i, 3) === 'TCH') { i++; }
          else { add('T'); i++; }
          break;
        case 'V': add('F'); i++; break;
        case 'W': if (isV(at(i + 1))) add('W', 'F'); i++; break;
        case 'X': add('KS'); i++; break;
        case 'Z': add('S'); i++; break;
        default: i++;
      }
    }
    var squeeze = function (s) { return s.replace(/(.)\1+/g, '$1'); };
    return [squeeze(p), squeeze(a)];
  }

  function editDistance(s, t) {
    var m = s.length, n = t.length, d = [], i, j;
    for (i = 0; i <= n; i++) d[i] = i;
    for (i = 1; i <= m; i++) {
      var prev = d[0]; d[0] = i;
      for (j = 1; j <= n; j++) { var tmp = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (s.charAt(i - 1) === t.charAt(j - 1) ? 0 : 1)); prev = tmp; }
    }
    return d[n];
  }
  var bare = function (s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ''); };
  var escapeRe = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };

  // ---------- the corrector, made from the word list (Aang's /api/omahome/config + /api/omahome/words) ----------
  function create(words) {
    words = words || {};
    var map = (words.map || []).filter(function (p) { return p && p[0] && p[1]; });
    var mapBy = {}; map.forEach(function (p) { mapBy[p[0].toLowerCase().replace(/\s+/g, ' ').trim()] = p[1]; });
    // letter names -> letter; multi-word names ("double you") first
    var names = [];
    var letters = words.letters || {};
    Object.keys(letters).forEach(function (k) { (letters[k] || []).forEach(function (sp) { names.push([String(sp).toLowerCase().trim().split(/\s+/), k]); }); });
    names.sort(function (x, y) { return y[0].length - x[0].length; });
    // the phrase map as one regex: longest first, whole words, any case
    var phraseRe = null, phraseTo = {};
    var multi = map.filter(function (p) { return !/^([a-z0-9] )+[a-z0-9]$/i.test(p[0].trim()); });
    multi.sort(function (x, y) { return y[0].length - x[0].length; });
    if (multi.length) {
      multi.forEach(function (p) { phraseTo[p[0].toLowerCase().trim()] = p[1]; });
      phraseRe = new RegExp('(^|[^A-Za-z0-9\'])(' + multi.map(function (p) { return escapeRe(p[0].trim()).replace(/\s+/g, '\\s+'); }).join('|') + ')(?=$|[^A-Za-z0-9\'])', 'gi');
    }
    var lex = null;           // built on first use (40,000 phrases): exact by lower-case, and by sound
    var extra = [];
    function addLex(s) {
      var t = String(s || '').trim(); if (t.length < 3) return;
      var wc = t.split(/\s+/).length; if (wc > 4) return;
      var low = t.toLowerCase().replace(/\s+/g, ' ');
      if (!lex.exact[low] && !COMMON_SET[low]) lex.exact[low] = t;
      if (bare(t).length < 4) return;
      var k = doubleMetaphone(t);
      [k[0], k[1]].forEach(function (key) { if (key.length < 3) return; (lex.sound[key] = lex.sound[key] || []).push(t); });
    }
    function build() {
      if (lex) return lex;
      lex = { exact: {}, sound: {} };
      (words.hints || []).forEach(addLex);
      (words.phrases || []).forEach(addLex);
      extra.forEach(addLex);
      return lex;
    }
    function soundFor(win, prefer, namesOnly) {
      var b = bare(win); if (b.length < 4) return null;
      var k = doubleMetaphone(win), best = null, bestD = 1e9;
      var tryList = function (list) {
        (list || []).forEach(function (cand) {
          var d = editDistance(b, bare(cand)) / Math.max(b.length, bare(cand).length);
          if (d <= 0.4 && d < bestD) { bestD = d; best = cand; }
        });
      };
      // the names in chat right now win over the word list
      var wc = win.split(' ').length;
      var pk = prefer.filter(function (nm) { if (nm.split(' ').length !== wc) return false; var q = doubleMetaphone(nm); return q[0] === k[0] || q[0] === k[1] || q[1] === k[0]; });
      tryList(pk);
      if (best) return best;
      if (namesOnly) return null;
      var keep = bestD; bestD = 0.3;
      tryList(lex.sound[k[0]]); if (!best && k[1] !== k[0]) tryList(lex.sound[k[1]]);
      if (!best) bestD = keep;
      return best;
    }

    // step 1 + 2: spelled-out letters
    function spell(text, changes) {
      var tok = text.split(/\s+/).filter(Boolean), out = [], i = 0;
      // what each token could be as a letter: [letter, tokens used, sure?]
      var asLetter = function (k) {
        var t = tok[k].toLowerCase().replace(/\.$/, '');
        if (/^[a-z0-9]$/.test(t)) return [t, 1, !AMBIGUOUS[t] || /^[0-9]$/.test(t) || tok[k] === tok[k].toUpperCase() && /[A-Z]/.test(tok[k])];
        for (var q = 0; q < names.length; q++) {
          var nm = names[q][0], ok = true;
          for (var z = 0; z < nm.length; z++) if ((tok[k + z] || '').toLowerCase().replace(/[.,!?]$/, '') !== nm[z]) { ok = false; break; }
          if (ok) return [names[q][1], nm.length, !AMBIGUOUS[nm.join(' ')]];
        }
        return null;
      };
      while (i < tok.length) {
        var run = [], k = i, sure = false;
        for (;;) { var l = k < tok.length ? asLetter(k) : null; if (!l) break; run.push(l); if (l[2]) sure = true; k += l[1]; }
        if (run.length >= 2 && run.length <= 5 && sure) {
          var spaced = run.map(function (r) { return r[0]; }).join(' ');
          var said = tok.slice(i, k).join(' ');
          var to = mapBy[spaced] || spaced.replace(/ /g, '').toUpperCase();
          changes.push([said, to]); out.push(to); i = k;
        } else { out.push(tok[i]); i++; }
      }
      return out.join(' ');
    }
    function phrases(text, changes) {
      if (!phraseRe) return text;
      return text.replace(phraseRe, function (m, pre, ph) { var to = phraseTo[ph.toLowerCase().replace(/\s+/g, ' ')]; if (!to) return m; changes.push([ph, to]); return pre + to; });
    }
    function lexicon(text, changes, chatNames) {
      build();
      var prefer = (chatNames || []).filter(function (s) { return s && s.length >= 3; });
      var tok = text.split(' '), out = [], i = 0;
      var low = {}; prefer.forEach(function (nm) { low[nm.toLowerCase()] = nm; });
      var locked = function (t) { return !t || /[A-Z]{2,}/.test(t) || /^\d/.test(t); };   // already fixed by the map (LFG) or a number
      while (i < tok.length) {
        var done = false;
        for (var len = Math.min(4, tok.length - i); len >= 1 && !done; len--) {
          var parts = tok.slice(i, i + len);
          if (parts.some(locked)) continue;
          var tail = (parts[len - 1].match(/[.,!?]+$/) || [''])[0];
          var win = parts.join(' ').replace(/[.,!?]+$/, ''), wl = win.toLowerCase();
          var allCommon = wl.split(' ').every(function (w) { return COMMON_SET[w.replace(/'/g, '')]; });
          if (allCommon) continue;
          // by sound: a name in chat for any window; the word list only for 2-3 words that start with, and are mostly, non-everyday words
          var ws = wl.split(' '), rare = ws.filter(function (w) { return !COMMON_SET[w.replace(/'/g, '')]; }).length;
          var soundOk = len <= 3 && (len === 1 ? 'names' : !COMMON_SET[ws[0]] && rare * 2 >= len ? 'all' : 'names');
          var hit = low[wl] || lex.exact[wl] || (soundOk ? soundFor(win, prefer, soundOk === 'names') : null);
          if (hit && hit !== win) { changes.push([win, hit]); out.push(hit + tail); i += len; done = true; }
          else if (hit) { out.push(parts.join(' ')); i += len; done = true; }
        }
        if (!done) { out.push(tok[i]); i++; }
      }
      return out.join(' ');
    }
    return {
      /** Teach it more words (chat names are passed per call instead). */
      add: function (list) { (list || []).forEach(function (s) { if (lex) addLex(s); else extra.push(s); }); },
      /** Build the sound index now (called when the page is idle, so the first hold never waits on it). */
      warm: function () { build(); },
      correct: function (raw, o) {
        var changes = [], t = String(raw || '').replace(/\s+/g, ' ').trim();
        if (!t) return { text: '', raw: String(raw || ''), changes: changes };
        t = spell(t, changes);
        t = phrases(t, changes);
        t = lexicon(t, changes, o && o.names);
        return { text: t, raw: String(raw), changes: changes };
      },
    };
  }

  /** "buy 20 linen" -> {qty: 20, q: 'linen'}; "learn first aid" stays a search. Talk to add (errands). */
  function errandWords(text) {
    var t = String(text || '').trim().replace(/[.!?]+$/, '');
    var m = /^(?:buy|get|grab|pick up|need)\s+(\d{1,3})\s+(?:x\s+)?(.+)$/i.exec(t);
    if (m) return { qty: Math.max(1, Math.min(999, +m[1])), q: m[2].trim(), buy: true };
    m = /^(?:buy|get|grab|pick up)\s+(.+)$/i.exec(t);
    if (m) return { qty: 1, q: m[1].trim(), buy: true };
    m = /^(\d{1,3})\s+(?:x\s+)?(.+)$/.exec(t);
    if (m) return { qty: Math.max(1, Math.min(999, +m[1])), q: m[2].trim(), buy: true };
    return { qty: 1, q: t, buy: false };
  }

  root.OmaCorrect = { create: create, doubleMetaphone: doubleMetaphone, editDistance: editDistance, errandWords: errandWords, COMMON: COMMON };
})(typeof window !== 'undefined' ? window : globalThis);
