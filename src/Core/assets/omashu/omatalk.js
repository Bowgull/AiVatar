// OmaHome's hold-to-talk (mockups omashu/remote/70-bumi f-talk-quiet/loud/cancel, c-chat-listening; CONTRACT.md OmaSpeech)
// and the sent tick (70-bumi/sent-tick.html). The rules, without the drawing:
//  - touch down: prepare() (warms the mic), then start(); every partial shows live; every level feeds the flame ring;
//  - slide left past the cancel spot: the words are struck through and letting go sends nothing (cancel());
//  - let go anywhere else: stop() -> the correction step -> one send to the open channel;
//  - the line's state by its time: sending (ember) -> sent (gold tick, small pop) or failed (ash, retry arrow; tap to retry).
// A plain script (no modules): it sets OmaTalk on the page; the tests drive it with a fake OmaSpeech.
(function (root) {
  'use strict';
  /** Raw dBFS -> 0..1: -50..-12 with a ^0.7 curve (CONTRACT.md). */
  function level(db) { var v = (Number(db) + 50) / 38; if (!(v > 0)) return 0; return Math.pow(Math.min(1, v), 0.7); }
  /** Rises in ~50 ms, settles over ~300 ms. */
  function envelope() {
    var env = 0;
    return { get v() { return env; }, step: function (target, dt) { env += (target - env) * (1 - Math.exp(-dt / (target > env ? 0.05 : 0.30))); if (!isFinite(env)) env = 0; return env; } };
  }
  /** /api/send's answer -> the line's state: only a real ok is a tick; anything else (refused, busy, asleep, offline) is ash. */
  function sentState(ans) { return ans && ans.ok === true && (!ans.j || ans.j.ok !== false) ? 'sent' : 'failed'; }
  var CANCEL_DX = 96;   // px left of where the finger came down: onto the red cancel spot

  /**
   * One hold. o: { speech (OmaSpeech), correct(text) -> {text, raw}, send(text) -> Promise, onPartial(text),
   * onLevel(0..1), onArm(bool), onEnd({state:'said'|'cancelled'|'empty'|'failed', text, raw, ms}) }.
   */
  function hold(o) {
    var st = 'idle', x0 = 0, armed = false, subs = [], last = '', t0 = 0;
    var off = function () { subs.forEach(function (h) { try { h && h.remove && h.remove(); } catch (e) {} }); subs = []; };
    var listen = function (ev, fn) { try { var h = o.speech.addListener(ev, fn); if (h && h.then) h.then(function (x) { subs.push(x); }); else subs.push(h); } catch (e) {} };
    var self = {
      get state() { return st; }, get armed() { return armed; }, get text() { return last; },
      down: async function (x) {
        if (st !== 'idle' || !o.speech) return false;
        st = 'preparing'; x0 = x; armed = false; last = ''; t0 = Date.now();
        listen('partial', function (e) { if (st !== 'listening') return; last = String((e && e.text) || ''); o.onPartial && o.onPartial(last); });
        listen('level', function (e) { if (st === 'listening') o.onLevel && o.onLevel(level(e && e.db)); });
        listen('ended', function () { if (st === 'listening') self.up(); });
        try { await o.speech.prepare(); if (st !== 'preparing') return false; await o.speech.start(); }
        catch (e) { off(); st = 'idle'; o.onEnd && o.onEnd({ state: 'failed', text: '', raw: '', why: 'mic' }); return false; }
        if (st !== 'preparing') return false;
        st = 'listening'; return true;
      },
      move: function (x) {
        if (st !== 'listening' && st !== 'preparing') return armed;
        var a = x <= x0 - CANCEL_DX;
        if (a !== armed) { armed = a; o.onArm && o.onArm(armed); }
        return armed;
      },
      up: async function () {
        if (st === 'preparing') { st = 'cancelling'; try { await o.speech.cancel(); } catch (e) {} off(); st = 'idle'; o.onEnd && o.onEnd({ state: 'empty', text: '', raw: '' }); return; }
        if (st !== 'listening') return;
        if (armed) {
          st = 'cancelling'; try { await o.speech.cancel(); } catch (e) {}
          off(); st = 'idle'; o.onEnd && o.onEnd({ state: 'cancelled', text: last, raw: last }); return;
        }
        st = 'stopping';
        var r = null; try { r = await o.speech.stop(); } catch (e) { r = null; }
        off();
        var said = String((r && r.text) || last || '').trim();
        if (!said) { st = 'idle'; o.onEnd && o.onEnd({ state: 'empty', text: '', raw: '' }); return; }
        var fixed = o.correct ? o.correct(said) : { text: said, raw: said };
        st = 'idle';
        o.onEnd && o.onEnd({ state: 'said', text: fixed.text, raw: said, ms: r && r.ms, fixed: fixed });
        if (o.send) await o.send(fixed.text, said);
      },
      cancel: async function () { if (st === 'idle') return; st = 'cancelling'; try { await o.speech.cancel(); } catch (e) {} off(); st = 'idle'; },
    };
    return self;
  }
  root.OmaTalk = { level: level, envelope: envelope, sentState: sentState, hold: hold, CANCEL_DX: CANCEL_DX };
})(typeof window !== 'undefined' ? window : globalThis);
