// OmaHome's "Say it" (omahome PLAN.md "Voice: when he doesn't know how to say a word", 2026-12-01): long-press a word
// in chat, or a name in errands or bags, and the phone says it aloud (the page's own speechSynthesis, which WKWebView
// has) with a simple sound-it-out spelling. The iPhone's voice is a guess for fantasy names, so "how it's usually
// said" shows only for a word the word list gives a source for; everything else gets the spelling with no label.
// The rules, without the drawing:
//  - press(): a hold of 500 ms that moved less than 10 px; a scroll or a lift before then is a normal touch;
//  - words(): the words in a line, and where each starts (the page finds the one under the finger);
//  - soundOut(): "Orgrimmar" -> "or-grim-mar", "Undercity" -> "un-der-ci-ty"; a plain rule of thumb, never a claim;
//  - info(): the word, its spelling, and whether a source stands behind it;
//  - say(): one utterance, any earlier one cut off.
// A plain script (no modules): it sets OmaSay on the page; the tests load it the same way.
(function (root) {
  'use strict';
  var HOLD_MS = 500, SLOP_PX = 10;

  /** A long press. o: { ms, slop, onFire(x, y), setTimeout, clearTimeout }. up() says whether it fired. */
  function press(o) {
    o = o || {};
    var ms = o.ms || HOLD_MS, slop = o.slop || SLOP_PX;
    var st = o.setTimeout || root.setTimeout.bind(root), ct = o.clearTimeout || root.clearTimeout.bind(root);
    var t = null, x0 = 0, y0 = 0, fired = false;
    var stop = function () { if (t !== null) { ct(t); t = null; } };
    return {
      down: function (x, y) { stop(); fired = false; x0 = x; y0 = y; t = st(function () { t = null; fired = true; if (o.onFire) o.onFire(x0, y0); }, ms); },
      move: function (x, y) { if (t !== null && Math.hypot(x - x0, y - y0) > slop) stop(); },
      up: function () { stop(); var f = fired; fired = false; return f; },
      cancel: function () { stop(); fired = false; },
      get waiting() { return t !== null; },
    };
  }

  var WORD = /[A-Za-z0-9À-ɏ]+(?:['’-][A-Za-zÀ-ɏ]+)*/g;
  /** The words in a line: [{w, i}] with i the index where each starts. */
  function words(text) {
    var out = [], s = String(text || ''), m;
    WORD.lastIndex = 0;
    while ((m = WORD.exec(s))) out.push({ w: m[0], i: m.index });
    return out;
  }
  /** The word at a character index, or null (a space, a comma). */
  function wordAt(text, idx) {
    var ws = words(text);
    for (var k = 0; k < ws.length; k++) if (idx >= ws[k].i && idx < ws[k].i + ws[k].w.length) return ws[k].w;
    return null;
  }

  // ---- sound it out: vowel groups make syllables; consonants between them split the usual school way ----
  var VOW = 'aeiou';
  var DIGRAPH = ['ch', 'sh', 'th', 'ph', 'wh', 'ck', 'gh', 'qu'];
  var ONSET = ['bl', 'br', 'cl', 'cr', 'dr', 'fl', 'fr', 'gl', 'gr', 'pl', 'pr', 'sc', 'sk', 'sl', 'sm', 'sn', 'sp', 'st', 'sw', 'tr', 'tw', 'thr', 'str', 'spr', 'scr', 'shr'];
  function units(w) {
    var u = [], i = 0;
    while (i < w.length) {
      var c = w[i], two = w.slice(i, i + 2);
      var isV = VOW.indexOf(c) >= 0 || (c === 'y' && i > 0 && VOW.indexOf(w[i - 1]) < 0 && (i + 1 >= w.length || VOW.indexOf(w[i + 1]) < 0));
      if (isV) { var j = i + 1; while (j < w.length && VOW.indexOf(w[j]) >= 0) j++; u.push({ s: w.slice(i, j), v: true }); i = j; continue; }
      if (DIGRAPH.indexOf(two) >= 0) { u.push({ s: two, v: false }); i += 2; continue; }
      u.push({ s: c, v: false }); i++;
    }
    // a silent e at the end ("Mulgore", "Silverpine") belongs to the syllable before it
    var n = u.length, vs = u.filter(function (x) { return x.v; }).length;
    if (n >= 3 && vs >= 2 && u[n - 1].s === 'e' && !u[n - 2].v) { u[n - 2] = { s: u[n - 2].s + 'e', v: false }; u.pop(); }
    // and so does the e of a plural "-es" after one consonant ("Glades", "Shades")
    else if (n >= 4 && vs >= 2 && u[n - 1].s === 's' && u[n - 2].s === 'e' && !u[n - 3].v && u[n - 3].s.length === 1 && 'szx'.indexOf(u[n - 3].s) < 0) { u[n - 3] = { s: u[n - 3].s + 'es', v: false }; u.splice(n - 2, 2); }
    return u;
  }
  function oneWord(raw) {
    var w = String(raw || '').toLowerCase().replace(/[^a-z']/g, '');
    if (w.length < 4) return w;
    var u = units(w.replace(/'/g, '')), vi = [];
    u.forEach(function (x, k) { if (x.v) vi.push(k); });
    if (vi.length < 2) return w;
    var cuts = [];   // a cut before unit k
    for (var p = 0; p + 1 < vi.length; p++) {
      var a = vi[p], b = vi[p + 1], k = b - a - 1;
      if (k === 0) cuts.push(b);
      else if (k === 1) cuts.push(u[a + 1].s === 'x' ? b : a + 1);           // ta-ble, but tax-i
      else {
        var c3 = u.slice(b - 3, b).map(function (x) { return x.s; }).join(''), c2 = u.slice(b - 2, b).map(function (x) { return x.s; }).join('');
        if (k >= 3 && ONSET.indexOf(c3) >= 0) cuts.push(b - 3);
        else if (k >= 3 && ONSET.indexOf(c2) >= 0) cuts.push(b - 2);            // or-grim
        else cuts.push(b - 1);                                                   // un-der, grim-mar, storm-wind
      }
    }
    var out = [], from = 0;
    cuts.concat([u.length]).forEach(function (c) { out.push(u.slice(from, c).map(function (x) { return x.s; }).join('')); from = c; });
    return out.filter(Boolean).join('-');
  }
  /** "Orgrimmar" -> "or-grim-mar"; several words stay several ("Tirisfal Glades" -> "ti-ris-fal glades"). */
  function soundOut(text) { return String(text || '').trim().split(/\s+/).map(oneWord).filter(Boolean).join(' '); }

  /** sourced: [[word, spelling]] from the word list (only entries it names a source for). */
  function info(word, sourced) {
    var w = String(word || '').trim();
    if (!w) return null;
    var lw = w.toLowerCase();
    for (var k = 0; k < (sourced || []).length; k++) {
      var e = sourced[k];
      if (e && typeof e[0] === 'string' && e[0].toLowerCase() === lw && typeof e[1] === 'string' && e[1]) return { word: w, spelling: e[1], sourced: true };
    }
    return { word: w, spelling: soundOut(w), sourced: false };
  }

  /** Says it once (anything still being said stops first). False when the page has no voice. */
  function say(word, win) {
    win = win || root;
    var synth = win && win.speechSynthesis, U = win && win.SpeechSynthesisUtterance;
    if (!synth || !U || !word) return false;
    try { synth.cancel(); var u = new U(String(word)); u.lang = 'en-US'; u.rate = 0.9; synth.speak(u); return true; } catch (e) { return false; }
  }

  root.OmaSay = { HOLD_MS: HOLD_MS, SLOP_PX: SLOP_PX, press: press, words: words, wordAt: wordAt, soundOut: soundOut, info: info, say: say };
})(typeof window !== 'undefined' ? window : globalThis);
