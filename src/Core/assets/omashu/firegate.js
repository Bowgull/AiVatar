// Who may touch the campfire (2026-11-29). Joshua was using the WoW home's Mouse page; a tap on the thin dark edge
// beside the pad closed the home, the fire was sitting right under the pad, and his next touch there put the fire out:
// WoW closed and the TV went dark. The fire's rules here, so a touch meant for the pad never reaches it:
//  - for a few seconds after the WoW home closes, the fire does not take a touch (the thumb is still "on the pad");
//  - only the finger that touched the fire can put it out, and only by lifting off: when iPhone takes a touch away
//    (pointercancel: a system swipe, a notification, a call) nothing happens;
//  - the home stays up when one answer from Aang says WoW's chat is gone; it closes on the second in a row.
// Pure: remote.html uses it, the tests run it. A plain script (no modules): it sets FireGate on the page.
(function (root) {
  'use strict';
  var QUIET_MS = 3000;     // after the home closes, the fire ignores touches this long
  var OFF_POLLS = 2;       // answers in a row that say WoW's chat is off before the home closes
  function create() { return { closedAt: -Infinity, pid: null, off: 0 }; }
  // the home just closed (any reason: a tap on the dim, the grip, WoW going away)
  function homeClosed(g, now) { g.closedAt = now; g.pid = null; }
  // a finger comes down on the fire: may it take hold? (never while the home is up, nor just after it closed)
  function touch(g, now, homeOpen, pid) {
    if (homeOpen || now - g.closedAt < QUIET_MS) return false;
    g.pid = pid; return true;
  }
  // a finger leaves: 'act' (light it or put it out), 'drop' (let go, nothing happens) or 'ignore' (not the fire's finger)
  function lift(g, pid, kind) {
    if (g.pid === null || pid !== g.pid) return 'ignore';
    g.pid = null;
    return kind === 'up' ? 'act' : 'drop';
  }
  // one answer from Aang: does the phone treat WoW's chat as gone? A single 'off' while it was on is a blip.
  function chatOff(g, said, was) {
    if (said || !was) { g.off = 0; return !said; }
    return ++g.off >= OFF_POLLS;
  }
  root.FireGate = { QUIET_MS: QUIET_MS, OFF_POLLS: OFF_POLLS, create: create, homeClosed: homeClosed, touch: touch, lift: lift, chatOff: chatOff };
})(typeof window !== 'undefined' ? window : globalThis);
