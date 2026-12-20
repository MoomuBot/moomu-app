// Moomu's redeems overlay. Shows one channel point redemption at a time:
// the reward's icon, who redeemed it, the reward and what it cost, and the
// viewer's message. A message read aloud is shown as it is read, each word
// lighting up as the voice reaches it. Moomu sends the view: the icon, the
// colours, how long it stays and the speech.
(function () {
  'use strict';
  var api = window.Moomu;
  if (!api || typeof api.on !== 'function') return;
  api.paced = true;

  var byId = function (id) { return document.getElementById(id); };
  var stage = byId('stage');
  var card = byId('card');
  var glyph = byId('glyph');
  var nameEl = byId('name');
  var rewardEl = byId('reward');
  var costEl = byId('cost');
  var platEl = byId('plat');
  var msgEl = byId('msg');
  var fillEl = byId('fill');

  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var IN_MS = reduce ? 200 : 560;
  var OUT_MS = reduce ? 200 : 300;
  // The page gives up on an alert 38 seconds after it shows.
  var MAX_MS = 83000;
  var PLATFORMS = { twitch: 'Twitch', kick: 'Kick', moomu: 'Test' };
  document.documentElement.style.setProperty('--in', IN_MS + 'ms');
  document.documentElement.style.setProperty('--out', OUT_MS + 'ms');

  // Moomu's fonts, from Moomu itself. Nothing waits on them for long.
  var fontsReady = (function () {
    var site = api.site;
    if (!site || !window.FontFace || !document.fonts) return Promise.resolve();
    var list = [
      ['Moomu Headline', 'stack-sans-headline-600.woff2', '600'],
      ['Moomu Text', 'stack-sans-text-400.woff2', '400'],
      ['Moomu Text', 'stack-sans-text-500.woff2', '500'],
      ['Moomu Mono', 'geist-mono-wght.woff2', '100 900']
    ];
    var loads = list.map(function (f) {
      var face = new FontFace(f[0], 'url(' + site + '/fonts/' + f[1] + ')', { weight: f[2] });
      document.fonts.add(face);
      return face.load().catch(function () {});
    });
    return Promise.race([Promise.all(loads), new Promise(function (ok) { setTimeout(ok, 2500); })]);
  })();

  // Only accept solid colours. Pick readable text automatically and leave
  // the original palette intact for channels using the default background.
  var rgb = function (hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  var lum = function (c) {
    var f = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  var paint = function (view) {
    var style = view.card || {};
    var hex = /^#[0-9a-f]{6}$/i.test(view.accent) ? view.accent : '#3a5fd9';
    var bg = /^#[0-9a-f]{6}$/i.test(style.background) ? style.background.toLowerCase() : '#111214';
    var radius = Number.isFinite(style.radius) ? Math.max(0, Math.min(24, style.radius)) : 8;
    var c = rgb(hex);
    var root = document.documentElement.style;
    card.dataset.font = style.font === 'serif' || style.font === 'mono' ? style.font : 'moomu';
    root.setProperty('--radius', radius / 16 + 'em');
    root.setProperty('--plate', bg);
    root.setProperty('--accent', hex);
    root.setProperty('--on-accent', lum(c) > 0.35 ? '#0b0b0c' : '#ffffff');
    var mix = lum(c) > 0.35 ? c : c.map(function (v) { return Math.round(v + (255 - v) * 0.4); });
    root.setProperty('--read', 'rgb(' + mix.join(',') + ')');
    ['--ink', '--muted', '--dim', '--line'].forEach(function (key) { root.removeProperty(key); });
    if (bg === '#111214') return;

    var plate = rgb(bg);
    var surface = lum(plate) + 0.05;
    var light = surface > 0.229;
    var ink = light ? 0 : 255;
    // Blend toward black or white until secondary text and the progress
    // line are legible, even with a mid-tone card or matching accent.
    var tone = function (base, start, ratio) {
      for (var percent = start; percent < 100; percent += 5) {
        var result = base.map(function (v) { return Math.round(v + (ink - v) * percent / 100); });
        var value = lum(result) + 0.05;
        if (Math.max(surface, value) / Math.min(surface, value) >= ratio) return 'rgb(' + result.join(',') + ')';
      }
      return 'var(--ink)';
    };
    root.setProperty('--ink', light ? '#000000' : '#ffffff');
    root.setProperty('--muted', tone(plate, 65, 4.5));
    root.setProperty('--dim', tone(plate, 50, 4.5));
    root.setProperty('--line', light ? 'rgba(0,0,0,0.14)' : 'rgba(255,255,255,0.16)');
    root.setProperty('--read', tone(c, 0, 3));
  };

  // Grow the card to fill the canvas, then make a long message smaller
  // until the card fits, and only then the whole card.
  var fit = function () {
    var W = window.innerWidth;
    var H = window.innerHeight;
    if (!W || !H) return;
    var solo = card.classList.contains('solo');
    var base = Math.min(W * 0.94 / (solo ? 16 : 30), H * 0.94 / (solo ? 12 : 5.5));
    stage.style.fontSize = base + 'px';
    var steps = [1, 0.88, 0.76, 0.66, 0.58];
    for (var i = 0; i < steps.length; i++) {
      card.style.setProperty('--msg', String(steps[i]));
      if (card.offsetHeight <= H * 0.94) return;
    }
    stage.style.fontSize = (base * H * 0.94 / card.offsetHeight) + 'px';
  };
  window.addEventListener('resize', fit);

  var current = null;
  var later = function (cur, fn, ms) { cur.timers.push(setTimeout(fn, Math.max(0, ms))); };
  var clear = function (cur) { cur.timers.forEach(clearTimeout); cur.timers = []; };

  var words = function (text) {
    msgEl.textContent = '';
    var list = [];
    var at = 0;
    String(text).split(/(\s+)/).forEach(function (part) {
      if (!part) return;
      if (/^\s+$/.test(part)) {
        msgEl.appendChild(document.createTextNode(' '));
      } else {
        var w = document.createElement('span');
        w.className = 'w';
        w.textContent = part;
        msgEl.appendChild(w);
        list.push({ el: w, start: at, len: part.length });
      }
      at += part.length;
    });
    return { list: list, length: at };
  };

  var leaveAt = function (cur, ms) {
    clearTimeout(cur.leave);
    cur.until = Math.min(ms, MAX_MS);
    cur.leave = setTimeout(function () { leave(cur, false); }, cur.until - (Date.now() - cur.shownAt));
    cur.timers.push(cur.leave);
  };

  // The voice started: light each word as it is reached.
  var readAlong = function (cur) {
    if (current !== cur || !cur.reading || cur.read) return;
    cur.read = true;
    card.classList.add('reading');
    var v = cur.view;
    var lead = Math.max(0, Number(v.ttsLead) || 0);
    var total = lead + cur.text.length || 1;
    var ms = Math.max(800, Number(v.ttsMs) || cur.text.length * 65);
    cur.text.list.forEach(function (w) {
      later(cur, function () { w.el.classList.add('said'); }, ms * (lead + w.start + w.len * 0.4) / total);
    });
    fillEl.style.transition = 'transform ' + ms + 'ms linear';
    requestAnimationFrame(function () { fillEl.style.transform = 'scaleX(1)'; });
    // Stay until the reading is done, whatever the sound before it took.
    leaveAt(cur, Math.max(cur.until, Date.now() - cur.shownAt + ms + 900));
  };

  var leave = function (cur, stopped) {
    if (current !== cur || cur.leaving) return;
    cur.leaving = true;
    card.classList.remove('in');
    card.classList.add('out');
    later(cur, function () {
      clear(cur);
      card.className = 'card';
      if (current === cur) current = null;
      if (!stopped) api.done(cur.id);
    }, OUT_MS);
  };

  var show = function (id, view) {
    if (current) { clear(current); current = null; }
    var v = view || {};
    var cur = { id: id, view: v, timers: [], shownAt: 0, until: 0 };
    current = cur;
    fontsReady.then(function () {
      if (current !== cur) return;
      paint(v);
      glyph.innerHTML = v.iconSvg || '';
      nameEl.textContent = v.name || 'Someone';
      rewardEl.textContent = v.reward || 'Channel points';
      costEl.textContent = v.cost ? v.cost + ' points' : '';
      platEl.textContent = PLATFORMS[v.platform] || '';
      platEl.className = 'plat ' + (PLATFORMS[v.platform] ? v.platform : '');
      var solo = !!v.iconOnly;
      var message = !solo && v.message ? String(v.message) : '';
      cur.text = message ? words(message) : { list: [], length: 0 };
      cur.reading = !!(message && (v.tts || v.speechLinked));
      fillEl.style.transition = 'none';
      fillEl.style.transform = 'scaleX(0)';
      card.className = 'card' + (solo ? ' solo' : '') + (message ? '' : ' bare');
      fit();
      void card.offsetWidth;
      card.classList.add('in');
      cur.shownAt = Date.now();
      // The sound plays as the card lands.
      later(cur, function () { api.shown(id); }, IN_MS * 0.5);
      leaveAt(cur, Math.max(Number(v.durationMs) || 6000, IN_MS + 1500));
      if (cur.reading && !v.speechLinked) {
        // Older sources have no shared playback clock.
        // The page reads after the sound ends, or after 6 seconds of it.
        var lead = (v.sound ? 6000 : 400) + (Number(v.ttsDelayMs) || 0);
        later(cur, function () { readAlong(cur); }, IN_MS * 0.5 + lead + 1500);
      }
    });
  };

  api.on('alert', function (a) { show(a.id, a.view); });
  // A dashboard preview can be restyled without interrupting its voice
  // clock or restarting the entrance. Live alerts arrive fully styled.
  api.on('fields', function (fields) {
    if (!current) return;
    current.view.accent = fields.accent;
    current.view.card = fields.card;
    paint(current.view);
    fit();
  });
  api.on('speaking', function (s) { if (current && current.id === s.id) readAlong(current); });
  api.on('stop', function (s) { if (current && current.id === s.id) leave(current, true); });
})();
