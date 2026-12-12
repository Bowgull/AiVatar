// What the phone shows first, and which key of the bar glows (OmaHome one app, mockups 83 and 84, approved 2026-12-12).
// Opening the app: the page that fits what he is doing in WoW. Already on a page: it stays, and the key of the page that
// fits glows, with one exception: the auction house opens Mouse by itself (never while he types or talks).
// Pure: remote.html uses it, the tests run it. A plain script (no modules): it sets OmaMoment on the page.
(function (root) {
  'use strict';
  // s: {chat: WoW is up, ah, typing: a WoW box has the cursor, unread: whispers, point: a talent to take, level, town}
  // seen: the level whose talent card he was already shown
  function first(s, seen) {
    if (!s.chat) return 'now';
    if (s.ah || s.typing) return 'mouse';
    if (s.unread > 0) return 'whisper';
    if (s.point && s.level !== seen) return 'level';
    if (s.town) return 'now';
    return 'chat';
  }
  function create() { return { was: null, glow: {} }; }
  // one look at the game; page: 'now' | 'chat' | 'gold' | 'pad'; busy: he is typing or talking. Returns a page to open, or null.
  function step(m, s, page, busy) {
    var w = m.was, go = null, g = m.glow; m.was = s;
    if (!s.chat) { m.glow = {}; return null; }
    if (w && w.chat) {
      if (s.ah && !w.ah && page !== 'pad') { if (busy) g.pad = true; else go = 'pad'; }
      if (s.typing && !w.typing) g.pad = true;
      if (s.unread > w.unread) g.chat = true;
      if (s.town && s.town !== w.town || s.point && s.level !== w.level) g.now = true;
    }
    if (!s.ah && !s.typing) delete g.pad;
    if (!s.unread) delete g.chat;
    if (!s.town && !s.point) delete g.now;
    delete g[go || page];
    return go;
  }
  root.OmaMoment = { create: create, first: first, step: step };
})(typeof window !== 'undefined' ? window : globalThis);
