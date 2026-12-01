// OmaHome's pixel pieces for talking and sending, ported from the approved sheets:
//  - the vintage red condenser mic (70-bumi/d-mic-styles, pick 1) and the flame ring round it (70-bumi/flame-ring.html:
//    the campfire's own fire, 12 little candle flames, taller on top, glow and sparks; height follows the voice);
//  - the sent states (70-bumi/sent-tick.html): an ember while sending, a gold tick, a burnt-out flame and a retry arrow.
// Drawing only; the rules live in omatalk.js. A plain script: it sets FlameRing on the page.
(function (root) {
  'use strict';
  // ---- the campfire's helpers, unchanged (fire.js) ----
  var hash = function (x, y) { var h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  var BAND = [[122, 36, 16], [200, 64, 28], [240, 122, 44], [255, 184, 74], [255, 233, 160], [255, 251, 230]];
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  var pnoise = function (x, y, p) {
    p = p || 24; var xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    var x0 = ((xi % p) + p) % p, x1 = (x0 + 1) % p; var a = hash(x0, yi), b = hash(x1, yi), c = hash(x0, yi + 1), d = hash(x1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  // ---- the mic, vintage red condenser (approved 2026-12-01) ----
  var VR = ["........oooooooo........", ".......oHLLLLLLgo.......", "......oHLLLLLLLLgo......", "......oLdLdLdLdLgo......", "......oHLLLLLLLLgo......", "..ooo.oLdLdLdLdLgo.ooo..", "..oCo.oHLLLLLLLLgo.oCo..", "..oCo.oLdLdLdLdggo.oCo..", "..oCoobBbbbbbbbbbcooCo..", "..oCo.oPRRRRRRRRro.oCo..", "..oCo.oPRRRRRRRrro.oCo..", "..oCo.oPRRRBBRRrro.oCo..", "..oCo.oPRRRccRRrro.oCo..", "..oCo.oPRRRRRRRrro.oCo..", "..oCo.orRRRRRRrrro.oCo..", "..oCo.oooooooooooo.oCo..", "..oCCCCCCCCCCCCCCCCcco..", "...ooooooooCCoooooooo...", "..........oCco..........", "..........oCco..........", "......ooooCCccoooo......", ".....oCCCCCCCCCCcco.....", ".....oooooooooooooo....."];
  var VC = { o: '#241509', H: '#ffffff', L: '#dedad2', g: '#9a948a', d: '#4a443e', B: '#fbf7ef', b: '#cfc8bc', c: '#8a8478', P: '#e8705c', R: '#b3342a', r: '#741d17', C: '#d6d1c8' };
  function pix(rows, C, px) {
    var o = '';
    rows.forEach(function (r, y) { var x = 0; while (x < r.length) { var ch = r[x]; if (ch === '.') { x++; continue; } var w = 1; while (x + w < r.length && r[x + w] === ch) w++; o += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="1" fill="' + C[ch] + '"/>'; x += w; } });
    return '<svg viewBox="0 0 ' + rows[0].length + ' ' + rows.length + '" width="' + px * rows[0].length + '" height="' + px * rows.length + '" shape-rendering="crispEdges" aria-hidden="true">' + o + '</svg>';
  }
  function micSvg(px) { return pix(VR, VC, px || 4); }

  // ---- the ring: 80x80 scene pixels at 3x = 240 CSS px; the button (108 CSS + its rings = 120) sits in the middle ----
  var N = 80, CC = N / 2, R0 = 20, FLN = 12;
  function ring(canvas, o) {
    o = o || {};
    var ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = false;
    var img = ctx.createImageData(N, N), buf = new Uint32Array(img.data.buffer);
    var PAL = BAND.map(function (c) { return ((255 << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0; });
    var BIDX = new Map(PAL.map(function (c, i) { return [c, i]; }));
    var doc = canvas.ownerDocument;
    var GL = (function () {
      var g = doc.createElement('canvas'); g.width = N; g.height = N; var c = g.getContext('2d'), im = c.createImageData(N, N);
      for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) {
        var d = Math.hypot(x + .5 - CC, y + .5 - CC); var v = Math.max(0, 1 - Math.abs(d - R0 - 3) / 7); v = v * v;
        v += (BAYER[(y & 3) * 4 + (x & 3)] / 16 - .5) * .08; v = Math.round(Math.max(0, v) * 6) / 6; var i = (y * N + x) * 4;
        im.data[i] = 255; im.data[i + 1] = 138; im.data[i + 2] = 58; im.data[i + 3] = Math.round(v * 150);
      }
      c.putImageData(im, 0, 0); return g;
    })();
    var FB = doc.createElement('canvas'); FB.width = N; FB.height = N;
    var sparks = [], env = 0, target = 0, raf = 0, last = 0, t0 = 0, on = false, slowAcc = 0;
    var reduce = function () { try { return root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
    function frame(now) {
      if (!on) return;
      var dt = Math.min(.1, (now - last) / 1000); last = now; var t = (now - t0) / 1000;
      // Low Power Mode or a slow phone: draw every other frame (30 fps); motion is scaled by frame time either way
      if (o.half) { slowAcc += dt; if (slowAcc < 1 / 31) { raf = root.requestAnimationFrame(frame); return; } dt = slowAcc; slowAcc = 0; }
      var prev = env; env += (target - env) * (1 - Math.exp(-dt / (target > env ? .05 : .30))); if (!isFinite(env)) env = 0;
      var still = reduce();
      var lv = .38 + .62 * env + (still ? 0 : .04 * Math.sin(t * .6 * 2 * Math.PI / 6));   // idle floor + slow breath
      var tt = still ? 0 : t;                                                                 // reduced motion: no flicker, only height and glow
      buf.fill(0);
      for (var k = 0; k < FLN; k++) {
        var a = k / FLN * 2 * Math.PI, ph = k * 1.7, top = .75 + .25 * (-Math.cos(a)),
          fh = (6 + 12 * lv) * top * (.8 + .4 * pnoise(k * 3.1, tt * 1.3, 64)), fw = 3 + 2 * lv,
          rb = R0 + 2.5 + Math.max(0, -Math.cos(a)) * fh * .85,
          bx = Math.round(CC + Math.sin(a) * rb), by = Math.round(CC - Math.cos(a) * rb);
        var sway = (pnoise(k * 5.3, tt * 1.1, 64) - .5) * 1.6;
        for (var yy = -Math.ceil(fh) - 1; yy <= 1; yy++) for (var xx = -6; xx <= 6; xx++) {
          var x = bx + xx, y = by + yy; if (x < 0 || y < 0 || x >= N || y >= N) continue;
          var h = -yy / fh; if (h < -.15 || h > 1.1) continue;
          var w = fw * (h < .25 ? (.7 + h * 1.2) : Math.pow(Math.max(.05, (1 - h)), .8) * 1.1);
          var dx = (xx - sway * h * h) / Math.max(.3, w);
          var heat = 1.02 - dx * dx * 1.1 - h * .6 + (pnoise(xx * .7 + k * 11, yy * .5 + tt * 4.2 + ph, 64) - .5) * .55 * (.4 + h);
          if (h < 0) heat -= .6;
          var b = heat > .95 ? 5 : heat > .78 ? 4 : heat > .58 ? 3 : heat > .4 ? 2 : heat > .22 ? 1 : heat > .1 ? 0 : -1;
          if (b >= 0) { var i = y * N + x; var cur = buf[i]; if (!cur || b > BIDX.get(cur)) buf[i] = PAL[b]; }
        }
      }
      ctx.clearRect(0, 0, N, N);
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = Math.min(1, .15 + .35 * lv); ctx.drawImage(GL, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      FB.getContext('2d').putImageData(img, 0, 0); ctx.drawImage(FB, 0, 0);
      if (!still && target - prev > .25 && sparks.length < 12) for (var s = 0; s < 3; s++) { var sa = -Math.PI / 2 + (Math.random() - .5) * 1.6; sparks.push({ x: CC + Math.cos(sa) * (R0 + 4), y: CC + Math.sin(sa) * (R0 + 4), vx: Math.cos(sa) * 6, vy: Math.sin(sa) * 10 - 6, life: 1 }); }
      for (var q = sparks.length - 1; q >= 0; q--) {
        var sp = sparks[q]; sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.vy -= 4 * dt; sp.life -= dt * .9; if (sp.life <= 0 || sp.y < 0) { sparks.splice(q, 1); continue; }
        ctx.globalAlpha = Math.min(1, sp.life * 1.4); ctx.fillStyle = sp.life > .6 ? '#ffe9a0' : sp.life > .3 ? '#ffb24a' : '#e8602c'; ctx.fillRect(Math.round(sp.x), Math.round(sp.y), 1, 1);
      }
      ctx.globalAlpha = 1;
      raf = root.requestAnimationFrame(frame);
    }
    return {
      start: function () { if (on) return; on = true; env = 0; target = 0; sparks.length = 0; last = t0 = root.performance.now(); raf = root.requestAnimationFrame(frame); },
      stop: function () { on = false; root.cancelAnimationFrame(raf); ctx.clearRect(0, 0, N, N); },
      level: function (v) { target = Math.max(0, Math.min(1, Number(v) || 0)); },
      get on() { return on; }, get env() { return env; },
    };
  }

  // ---- the sent states (sent-tick.html), each a tiny canvas drawn at 2x ----
  var P = ['#7a2410', '#c8401c', '#f07a2c', '#ffb84a', '#ffe9a0', '#fffbe6'];
  var TICK = ["........oo", ".......oGo", "......oGGo", "o....oGGo.", "oGo.oGGo..", "oGGoGGo...", ".oGGGo....", "..oGo.....", "...o......"];
  var RL = ["....ooooo.o.", "..oo.....ooo", ".o......oooo", ".o..........", "o...........", "o...........", "o...........", "o..........o", ".o........o.", ".o........o.", "..oo....oo..", "....oooo...."];
  var OUT = ["..s....", "...s...", "..s....", ".......", "...g...", "..gdg..", ".gdddg.", "gdd.ddg", "gd...dg", ".ggggg."];
  function cv(doc, w, h, cls) { var c = doc.createElement('canvas'); c.width = w; c.height = h; c.className = cls; c.style.width = w * 2 + 'px'; c.style.height = h * 2 + 'px'; c.style.imageRendering = 'pixelated'; return c; }
  function draw(c, rows, C) { var g = c.getContext('2d'); g.clearRect(0, 0, 99, 99); rows.forEach(function (r, y) { r.split('').forEach(function (ch, x) { if (ch !== '.') { g.fillStyle = C[ch]; g.fillRect(x, y, 1, 1); } }); }); return c; }
  function ember(g, t) {
    g.clearRect(0, 0, 9, 12);
    for (var y = 0; y < 10; y++) for (var x = 0; x < 7; x++) {
      var dx = (x - 3 + Math.sin(t * .7 + y * .6) * .6 * (1 - y / 10)) / 3.2, h = (9 - y) / 10;
      var heat = 1.05 - dx * dx * 1.4 - h * 1.15 + Math.sin(t * 1.3 + x * 2.1 + y * 1.7) * .12; if (y >= 8) heat += .15; if (heat <= .05) continue;
      g.fillStyle = P[Math.min(5, Math.floor(heat * 5.2))]; g.fillRect(x, y, 1, 1);
    }
  }
  var embers = new Set(), timer = 0, tk = 0;
  function tickEmbers() {
    tk++;
    var still = false; try { still = root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    embers.forEach(function (c) { if (!c.isConnected) { embers.delete(c); return; } ember(c.getContext('2d'), still ? 0 : tk); });
    if (!embers.size) { root.clearInterval(timer); timer = 0; }
  }
  var icons = {
    sending: function (doc) { var c = cv(doc, 7, 10, 'st st-ember'); ember(c.getContext('2d'), 0); embers.add(c); if (!timer) timer = root.setInterval(tickEmbers, 110); return c; },
    sent: function (doc, pop) { var c = draw(cv(doc, 10, 9, 'st st-tick' + (pop ? ' pop' : '')), TICK, { o: '#3a1f06', G: '#ffd36b' }); return c; },
    retry: function (doc) { return draw(cv(doc, 12, 12, 'st st-retry'), RL, { o: '#d8c8a6' }); },
    out: function (doc) { return draw(cv(doc, 7, 10, 'st st-out'), OUT, { s: '#6b6258', g: '#8a8076', d: '#4a443e' }); },
  };
  root.FlameRing = { micSvg: micSvg, ring: ring, icons: icons, N: N };
})(typeof window !== 'undefined' ? window : globalThis);
