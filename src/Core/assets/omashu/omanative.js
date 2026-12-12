// OmaHome's bridge (omahome CONTRACT.md, 2026-12-01): when the page runs inside the OmaHome app it uses the app's
// plugins; in Safari everything stays as it was. One place that knows about window.Capacitor, so remote.html asks
// "is there a keyboard height / haptics / speech / fast mouse" and never touches the plugins itself.
// A plain script (no modules): it sets OmaNative on the page; the tests give it a fake Capacitor.
(function (root) {
  'use strict';
  // Each buzz as steps, so they can be told apart with eyes closed (PLAN.md feature 2): a light tap on keys, two soft taps
  // for a whisper, a bright success for a sale, a firm knock for a mouse click and the lightest tick for each step of the wheel.
  var PATTERNS = {
    tap: [['impact', 'LIGHT']],
    whisper: [['impact', 'LIGHT'], ['wait', 110], ['impact', 'LIGHT']],
    click: [['impact', 'MEDIUM']],
    scroll: [['selection']],
    sale: [['notification', 'SUCCESS'], ['wait', 140], ['impact', 'MEDIUM']],
    send: [['impact', 'MEDIUM']],
    error: [['notification', 'ERROR']],
  };
  var VIBRATE = { tap: 8, whisper: [20, 90, 20], click: 10, scroll: 4, sale: [30, 60, 90], send: 12, error: [40, 60, 40] };

  function create(win) {
    win = win || root;
    var cap = win.Capacitor;
    var native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
    var P = native && cap.Plugins ? cap.Plugins : {};
    var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var api = {
      native: native,
      speech: native && P.OmaSpeech ? P.OmaSpeech : null,
      mouse: native && P.OmaMouse ? P.OmaMouse : null,
      app: native && P.OmaApp ? P.OmaApp : null,
      keyboardHeight: 0,
      /** One of PATTERNS. Never throws, never waits on the caller. */
      buzz: function (kind) {
        var steps = PATTERNS[kind] || PATTERNS.tap, H = P.Haptics;
        if (native && H) {
          (async function () {
            for (var i = 0; i < steps.length; i++) {
              var s = steps[i];
              try {
                if (s[0] === 'wait') await wait(s[1]);
                else if (s[0] === 'selection') { if (H.selectionChanged) await H.selectionChanged(); }
                else if (s[0] === 'impact') await H.impact({ style: s[1] });
                else if (s[0] === 'notification') await H.notification({ type: s[1] });
              } catch (e) { /* a missing haptic is never an error */ }
            }
          })();
          return steps;
        }
        try { if (win.navigator && win.navigator.vibrate) win.navigator.vibrate(VIBRATE[kind] || 8); } catch (e) {}
        return null;
      },
      /** The keyboard (app only): the web view never moves (resize none, no scroll); cb(height) on show and cb(0) on hide. */
      keyboard: function (cb) {
        var K = P.Keyboard;
        if (!native || !K) return false;
        try { K.setResizeMode && K.setResizeMode({ mode: 'none' }); } catch (e) {}
        try { K.setScroll && K.setScroll({ isDisabled: true }); } catch (e) {}
        try { K.setAccessoryBarVisible && K.setAccessoryBarVisible({ isVisible: false }); } catch (e) {}
        K.addListener('keyboardWillShow', function (info) { api.keyboardHeight = Math.max(0, Math.round((info && info.keyboardHeight) || 0)); cb(api.keyboardHeight); });
        K.addListener('keyboardWillHide', function () { api.keyboardHeight = 0; cb(0); });
        return true;
      },
      /** The fast mouse lane: configured once from Aang's config; false means use /api/mv. */
      mouseReady: false,
      configureMouse: async function (m) {
        if (!api.mouse || !m || !m.host || !m.key) return false;
        try { await api.mouse.configure({ host: m.host, port: m.port, key: m.key }); const st = await api.mouse.status(); api.mouseReady = !!(st && st.ok); }
        catch (e) { api.mouseReady = false; }
        return api.mouseReady;
      },
      move: function (s, n, x, y) {
        if (!api.mouseReady) return false;
        try { var r = api.mouse.move({ s: s, n: n, x: x, y: y }); if (r && r.catch) r.catch(function () { api.mouseReady = false; }); return true; }
        catch (e) { api.mouseReady = false; return false; }
      },
      /** The lock-screen card: on while WoW runs. Only told when it changes. */
      liveOn: null,
      live: function (on) {
        on = !!on;
        if (!api.app || api.liveOn === on) return;
        api.liveOn = on;
        try { var r = api.app.live({ on: on }); if (r && r.catch) r.catch(function () { api.liveOn = null; }); } catch (e) { api.liveOn = null; }
      },
      /** open {path} and resume from the app: deep links, notification taps, coming back to the front. */
      onApp: function (onOpen, onResume) {
        if (!api.app) return false;
        api.app.addListener('open', function (e) { onOpen(parsePath(e && e.path)); });
        api.app.addListener('resume', function () { onResume(); });
        return true;
      },
    };
    return api;
  }
  /** "talk" | "chat/<kind>/<name>" -> {talk} | {chat:{kind,name}} | null */
  function parsePath(p) {
    p = String(p || '').replace(/^omahome:\/\//, '').replace(/^\/+/, '');
    if (p === 'talk') return { talk: true };
    if (p === 'updates') return { updates: true };
    var m = /^chat\/(whisper|guild|party|say)(?:\/(.+))?$/.exec(p);
    if (!m) return null;
    var name = m[2] ? (function () { try { return decodeURIComponent(m[2]); } catch (e) { return m[2]; } })() : '';
    if (m[1] === 'whisper' && !name) return null;
    return { chat: { kind: m[1], name: name } };
  }
  /** The conversation a chat path opens, in wowchat.js's ids: w:<name>, guild, party, say (Everything goes to Say). */
  function convoOf(c) { return c.kind === 'whisper' ? 'w:' + c.name : c.kind === 'say' ? 'all' : c.kind; }

  root.OmaNative = { create: create, parsePath: parsePath, convoOf: convoOf, PATTERNS: PATTERNS };
})(typeof window !== 'undefined' ? window : globalThis);
