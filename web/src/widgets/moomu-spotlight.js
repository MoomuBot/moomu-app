// Spotlight, Moomu's full-canvas alert. Each alert takes the whole Browser
// Source: a field of color, the name stretched to fill the width, and what
// happened lined up with it. One alert at a time from Moomu's queue: it says
// when each is on screen (its sound plays then) and when it is fully gone
// (the next one comes then). What plays, the minimums, the time on screen,
// sounds and images are on the dashboard's Events tab; this code only draws.
// Names and messages come already checked against the channel's blocked
// words, and they only ever go in as text.
(function () {
  'use strict';

  var api = window.Moomu || window.Sylva;
  var moomu = api && typeof api.on === 'function' ? api : null;
  var stage = document.getElementById('stage');
  var F = {};
  var queue = [];
  var cur = null;
  var seen = {};
  var reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /* ---------- Settings ---------- */

  function get(k, d) {
    var v = F[k];
    return v === undefined || v === null || v === '' ? d : v;
  }
  function num(k, d) {
    var n = Number(get(k, d));
    return isFinite(n) ? n : d;
  }
  function on(k, d) { var v = get(k, d); return v === true || v === 'true'; }
  function calm() { return on('calm', false) || reduced.matches; }
  function pace() { return 100 / Math.min(200, Math.max(50, num('speed', 100))); }
  var EASE = {
    smooth: { in: 'cubic-bezier(.16, 1, .3, 1)', out: 'cubic-bezier(.7, 0, .84, 0)' },
    snappy: { in: 'cubic-bezier(.85, 0, .15, 1)', out: 'cubic-bezier(.85, 0, .15, 1)' },
    springy: { in: 'cubic-bezier(.34, 1.4, .64, 1)', out: 'cubic-bezier(.36, 0, .66, -.4)' }
  };
  function ease() { return EASE[get('easing', 'smooth')] || EASE.smooth; }
  /** One pixel of a 1080-high canvas, so the alert looks the same at any size. */
  function unit() { return (innerHeight || 1080) / 1080; }

  /* ---------- Colors ---------- */

  var THEMES = {
    ink: { bg: '#0e0f12', ink: '#f5f5f3', accent: '#3a5fd9' },
    paper: { bg: '#f6f5f1', ink: '#111214', accent: '#2f56d6' },
    signal: { bg: '#2f56d6', ink: '#ffffff', accent: '#0e0f12' }
  };
  // A color for each kind of event, deep enough for white words.
  var EVENT_BG = {
    follow: '#14613b', subscriber: '#2f56d6', giftedSub: '#a3214f', communityGift: '#a3214f',
    cheer: '#8a4b00', tip: '#0b6b66', raid: '#b13a12', charity: '#9e1b2b', hypeTrain: '#7a5a00'
  };
  var PLATFORM_BG = { twitch: '#6a2fd6', kick: '#0b0e0f', youtube: '#c4001f' };
  var PLATFORM_ACCENT = { kick: '#53fc18' };

  function rgb(hex) {
    var h = String(hex || '').trim().replace('#', '');
    if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/(.)/g, '$1$1');
    if (!/^[0-9a-f]{6}$/i.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function mix(a, b, t) {
    var x = rgb(a), y = rgb(b);
    if (!x || !y) return a;
    return 'rgb(' + x.map(function (v, i) { return Math.round(v + (y[i] - v) * t); }).join(', ') + ')';
  }
  function light(hex) {
    var x = rgb(hex);
    if (!x) return false;
    var l = x.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.32;
  }
  /** The colors for one event. */
  function colorsFor(e) {
    var t = get('theme', 'ink');
    if (t === 'custom') return { bg: get('panelColor', '#0e0f12'), ink: get('inkColor', '#f5f5f3'), accent: get('accentColor', '#3a5fd9') };
    var bg = t === 'event' ? EVENT_BG[e.kind] : t === 'platform' ? PLATFORM_BG[e.platform] : null;
    if (bg) {
      var dark = !light(bg);
      return { bg: bg, ink: dark ? '#ffffff' : '#0e0f12', accent: (t === 'platform' && PLATFORM_ACCENT[e.platform]) || (dark ? '#ffffff' : '#0e0f12') };
    }
    return THEMES[t] || THEMES.ink;
  }
  function paint(node, c) {
    var s = node.style;
    s.setProperty('--bg', c.bg);
    s.setProperty('--ink', c.ink);
    s.setProperty('--muted', mix(c.ink, c.bg, 0.34));
    s.setProperty('--accent', c.accent);
  }

  function font(name) {
    return '"' + String(name).replace(/["\\<>;{}]/g, '') + '", "Helvetica Neue", Helvetica, sans-serif';
  }
  /** Fonts with a width axis: the name gets wider or narrower to fill the line. */
  var WIDTH_AXIS = {
    Archivo: [62, 125], Anybody: [50, 150], 'Bricolage Grotesque': [75, 100], 'Encode Sans': [75, 125],
    'Big Shoulders Display': [100, 100], 'Instrument Sans': [75, 100], 'Hubot Sans': [75, 125], 'Mona Sans': [75, 125]
  };
  function axisOf(name) { var a = WIDTH_AXIS[name]; return a && a[0] < a[1] ? a : null; }
  function cleanFont(name) { return String(name || '').replace(/[^\w \-]/g, '').trim(); }

  // Fonts load once each, and an alert waits for them (at most a moment) so
  // nothing is measured in a fallback font.
  var fonts = {};
  function loadFont(name) {
    name = cleanFont(name);
    if (!name) return Promise.resolve();
    if (!fonts[name]) {
      fonts[name] = new Promise(function (ok) {
        var fam = encodeURIComponent(name).replace(/%20/g, '+');
        var axis = axisOf(name);
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = axis
          ? 'https://fonts.googleapis.com/css2?family=' + fam + ':wdth,wght@' + axis[0] + '..' + axis[1] + ',400..900&display=block'
          : 'https://fonts.googleapis.com/css?family=' + fam + ':400,500,600,700,800,900&display=block';
        link.onerror = ok;
        link.onload = function () {
          if (!document.fonts || !document.fonts.load) return ok();
          Promise.all(['400', '600', '800'].map(function (w) { return document.fonts.load(w + ' 40px "' + name + '"'); })).then(ok, ok);
        };
        document.head.appendChild(link);
        setTimeout(ok, 2500);
      });
    }
    return fonts[name];
  }
  function fontsReady() {
    return Promise.race([
      Promise.all([loadFont(get('nameFont', 'Archivo')), loadFont(get('bodyFont', 'Archivo'))]),
      new Promise(function (ok) { setTimeout(ok, 1500); })
    ]);
  }

  /* ---------- Words ---------- */

  function money(n, cur) {
    var digits = Math.round(n) === n ? 0 : 2;
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur || 'USD', minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(n);
    } catch (x) {
      return n.toFixed(digits) + ' ' + (cur || '');
    }
  }
  function count(n) {
    if (n >= 1000000) return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
    return new Intl.NumberFormat().format(Math.round(n));
  }
  function plural(n, one, many) { return n === 1 ? one : many; }

  /** What happened, from the event: the parts of the alert before the streamer's own words. */
  function story(e, view) {
    var k = e.kind;
    var p = e.platform;
    var raw = String(e.rawType || '');
    var n = Number(e.amount);
    var has = isFinite(n) && n > 0;
    var cur = String(e.currency || '').toLowerCase();
    var s = { label: view.label || '', icon: 'spark', amount: null, text: '', unit: '', words: '', short: '', long: '', hue: k };
    var amt = function (text, unit) { s.amount = n; s.text = text; s.unit = unit; };
    switch (k) {
      case 'follow':
        s.icon = 'heart'; s.key = 'textFollow';
        s.short = s.long = p === 'youtube' ? 'subscribed' : 'just followed';
        break;
      case 'subscriber': {
        s.key = 'textSub'; s.icon = 'star';
        var tier = String(e.tier || '');
        var months = has ? n : 1;
        if (p === 'youtube') {
          s.label = months > 1 ? 'Member milestone' : 'New member';
          s.long = months > 1 ? 'has been a member for ' + months + ' months' : 'just became a member';
          s.short = months > 1 ? 'member milestone' : 'just became a member';
        } else if (tier === 'prime') {
          s.icon = 'crown';
          s.label = months > 1 ? 'Prime resub' : 'Prime sub';
          s.long = months > 1 ? 'resubscribed with Prime for ' + months + ' months' : 'subscribed with Prime';
          s.short = months > 1 ? 'resubscribed with Prime' : 'subscribed with Prime';
        } else {
          var t = tier === '2000' ? 'Tier 2 ' : tier === '3000' ? 'Tier 3 ' : '';
          s.label = months > 1 ? t + 'Resub' : t ? t + 'sub' : s.label || 'New subscriber';
          s.long = months > 1 ? 'resubscribed for ' + months + ' months' : 'just subscribed';
          s.short = months > 1 ? 'resubscribed' : 'just subscribed';
        }
        s.months = months;
        if (months > 1) amt(count(months), plural(months, 'month', 'months'));
        break;
      }
      case 'giftedSub':
        s.icon = 'gift'; s.label = s.label || 'Gift sub';
        s.short = s.long = 'got a gift sub' + (e.sender ? ' from ' + String(e.sender).slice(0, 40) : '');
        break;
      case 'communityGift': {
        s.key = 'textGift'; s.icon = 'gift';
        var g = has ? n : 1;
        var yt = p === 'youtube';
        var what = yt ? plural(g, 'membership', 'memberships') : plural(g, 'sub', 'subs');
        s.label = g >= num('bigGift', 10) ? (yt ? 'Membership bomb' : 'Gift bomb') : yt ? 'Gifted memberships' : s.label || 'Gifted subs';
        s.long = 'gifted ' + count(g) + ' ' + what + (yt ? '' : ' to the community');
        s.short = yt ? 'gifted memberships' : 'gifted to the community';
        amt(count(g), yt ? 'gifted' : plural(g, 'gift sub', 'gift subs'));
        break;
      }
      case 'cheer': {
        s.key = 'textCheer'; s.icon = 'gem';
        var unit = cur === 'kicks' ? 'KICKs' : cur === 'jewels' ? 'Jewels' : plural(n, 'bit', 'bits');
        if (cur === 'kicks') s.label = 'KICKs';
        else if (cur === 'jewels') s.label = 'Jewels';
        s.long = (cur ? 'sent ' : 'cheered ') + count(n) + ' ' + unit;
        s.short = cur ? 'sent ' + unit : 'cheered';
        if (has) amt(count(n), unit);
        s.big = has && n >= num('bigBits', 1000);
        break;
      }
      case 'tip': {
        s.key = 'textTip'; s.icon = 'coin';
        var m = has ? money(n, e.currency) : '';
        if (p === 'youtube') {
          var sticker = /sticker/i.test(raw);
          s.label = sticker ? 'Super Sticker' : 'Super Chat';
          s.long = 'sent a ' + s.label + (m ? ' of ' + m : '');
          s.short = 'sent a ' + s.label;
        } else {
          s.long = m ? 'tipped ' + m : 'sent a tip';
          s.short = 'sent a tip';
        }
        if (has) amt(m, p === 'youtube' ? s.label : 'tip');
        s.big = has && n >= num('bigTip', 25);
        break;
      }
      case 'charity': {
        s.key = 'textCharity'; s.icon = 'hand';
        var cm = has ? money(n, e.currency) : '';
        var who = e.raw && typeof e.raw.charity_name === 'string' ? e.raw.charity_name.trim().slice(0, 60) : '';
        s.charity = who || 'charity';
        s.long = 'donated ' + (cm ? cm + ' ' : '') + 'to ' + s.charity;
        s.short = 'donated to ' + s.charity;
        if (has) amt(cm, 'donated');
        s.big = has && n >= num('bigTip', 25);
        break;
      }
      case 'raid': {
        s.key = 'textRaid'; s.icon = 'people';
        s.long = has ? 'is raiding with ' + count(n) + ' ' + plural(n, 'viewer', 'viewers') : 'is raiding';
        s.short = 'is raiding the channel';
        if (has) amt(count(n), plural(n, 'viewer', 'viewers'));
        s.big = has && n >= num('bigRaid', 50);
        break;
      }
      case 'hypeTrain': {
        s.key = 'textHype'; s.icon = 'bolt';
        var lvl = has ? n : 1;
        s.label = s.label || 'Hype train';
        s.name = 'All aboard';
        s.long = 'Level ' + lvl + ' and climbing';
        s.short = 'the whole chat is on it';
        amt(String(lvl), 'level');
        s.big = lvl >= 2;
        break;
      }
      default:
        s.short = s.long = view.detail || '';
    }
    if (k === 'communityGift') s.big = has && n >= num('bigGift', 10);
    return s;
  }

  /** The line under the name: the streamer's words when they wrote some, else Moomu's. */
  function lineOf(s, e, withAmount) {
    var own = s.key ? String(get(s.key, '')).trim() : '';
    if (own) {
      var a = s.amount !== null ? s.text : '';
      return own.slice(0, 80)
        .replace(/\{amount\}/g, a)
        .replace(/\{months\}/g, String(s.months || ''))
        .replace(/\{charity\}/g, s.charity || 'charity');
    }
    return withAmount ? s.short : s.long;
  }

  function messageOf(e, view) {
    var m = String(view.message || '').replace(/\s+/g, ' ').trim();
    // Twitch puts the cheer itself (Cheer100) in the message: leave it out.
    if (e.kind === 'cheer' && e.platform !== 'kick' && e.platform !== 'youtube') {
      m = m.split(' ').filter(function (w) { return !/^[a-z]+\d+$/i.test(w); }).join(' ');
    }
    var max = Math.max(30, num('messageChars', 140));
    return m.length > max ? m.slice(0, max - 1).trim() + '\u2026' : m;
  }


  /* ---------- Platform marks (one color, drawn for Moomu) ---------- */

  var MARK = {
    twitch: '<path fill="currentColor" d="M5.2 2.5 3 7v13h4.8v2.6h2.7l2.6-2.6h3.9L21 15V2.5Zm1.7 1.8h12.3v9.8l-2.9 2.9h-4.4l-2.6 2.6v-2.6H6.9Z"/><path fill="currentColor" d="M11 7.2h1.8v5.2H11zm4.9 0h1.8v5.2h-1.8z"/>',
    youtube: '<path fill="currentColor" fill-rule="evenodd" d="M4 5.6c3-.6 13-.6 16 0 1.4.3 2 1.4 2.2 2.7.3 2.4.3 5 0 7.4-.2 1.3-.8 2.4-2.2 2.7-3 .6-13 .6-16 0-1.4-.3-2-1.4-2.2-2.7a29 29 0 0 1 0-7.4C2 7 2.6 5.9 4 5.6Zm6 3v6.8l5.8-3.4Z"/>',
    kick: '<path fill="currentColor" d="M4 3h5v5.5h2V6.4h2V4.3h5v5.3h-2v2.1h-2v.6h2v2.1h2V20h-5v-2.1h-2v-2.1H9V21H4Z"/>'
  };

  /* ---------- Building one alert ---------- */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function build(a) {
    var e = a.event || {};
    var view = a.view || {};
    var s = story(e, view);
    var c = colorsFor(e);
    var u = unit();
    var center = get('align', 'left') === 'center';
    var imgMode = get('imageMode', 'side');
    var image = view.imageUrl && imgMode !== 'off' ? String(view.imageUrl) : '';
    var withAmount = s.amount !== null;
    var nameText = s.name || view.name || 'Someone';

    var root = el('div', 'sl' + (center ? ' center' : '') + (get('nameCase', 'upper') === 'upper' ? ' upper' : '') +
      (image ? ' ' + (imgMode === 'backdrop' ? 'backdrop' : 'side') : ''));
    paint(root, c);
    var st = root.style;
    var pad = Math.max(0, num('margin', 96)) * u;
    var sideW = image && imgMode !== 'backdrop' ? Math.round(innerWidth * 0.36) : 0;
    st.setProperty('--u', u + 'px');
    st.setProperty('--pad', pad + 'px');
    st.setProperty('--padr', (pad + sideW) + 'px');
    st.setProperty('--side', sideW + 'px');
    st.setProperty('--ts', String(Math.min(160, Math.max(60, num('typeSize', 100))) / 100));
    st.setProperty('--op', String(Math.min(100, Math.max(40, num('opacity', 100))) / 100));
    st.setProperty('--nw', String(get('nameWeight', '800')));
    st.setProperty('--lines', String(Math.round(Math.min(4, Math.max(1, num('messageLines', 2))))));
    st.setProperty('--title', font(get('nameFont', 'Archivo')));
    st.setProperty('--body', font(get('bodyFont', 'Archivo')));

    // The color field, cut in strips so the shutter can move them.
    var bg = el('div', 'bg');
    var n = get('animIn', 'shutter') === 'shutter' || get('animOut', 'shutter') === 'shutter'
      ? Math.round(Math.min(16, Math.max(2, num('strips', 6)))) : 1;
    var strips = [];
    for (var i = 0; i < n; i++) {
      var sp = el('div', 'strip');
      sp.style.top = (100 * i / n) + '%';
      sp.style.height = 'calc(' + (100 / n) + '% + 1px)';
      bg.appendChild(sp);
      strips.push(sp);
    }
    root.appendChild(bg);

    var media = null;
    if (image) {
      media = el('div', 'media');
      var pic = el('img');
      pic.alt = '';
      pic.src = image;
      media.appendChild(pic);
      root.appendChild(media);
    }

    var echo = null;
    var back = get('backdrop', 'plain');
    if (back === 'echo' || back === 'still') {
      echo = el('div', 'echo');
      var size = 200 * u;
      var rows = Math.ceil(innerHeight / size) + 1;
      var word = get('nameCase', 'upper') === 'upper' ? nameText.toUpperCase() : nameText;
      for (var r = 0; r < rows; r++) {
        var row = el('div', '', new Array(13).join(word + ' · '));
        row.style.fontSize = size + 'px';
        row.style.top = (r * size * 1.02 - size * 0.3) + 'px';
        echo.appendChild(row);
      }
      root.appendChild(echo);
    }

    var sweep = el('div', 'sweep');
    sweep.style.opacity = '0';
    root.appendChild(sweep);

    var body = el('div', 'body');
    var parts = [];
    var kick = null, amt = null;
    if (on('showLabel', true) && (s.label || withAmount)) {
      kick = el('div', 'kicker');
      var what = el('div', 'what');
      if (on('platformMark', true) && MARK[e.platform]) {
        var mk = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        mk.setAttribute('viewBox', '0 0 24 24');
        mk.setAttribute('aria-hidden', 'true');
        mk.setAttribute('class', 'mark');
        mk.innerHTML = MARK[e.platform];
        what.appendChild(mk);
      }
      what.appendChild(el('span', '', s.label || ''));
      kick.appendChild(what);
      if (withAmount) {
        amt = el('div', 'amt', s.text + (s.unit ? ' ' + s.unit : ''));
        kick.appendChild(amt);
      }
      body.appendChild(kick);
      parts.push(kick);
    }
    var name = el('div', 'name');
    name.dataset.text = nameText;
    rowsOf(name, [nameText]);
    body.appendChild(name);
    var words = lineOf(s, e, withAmount && !!kick);
    var line = null;
    if (words) { line = el('div', 'line', words); body.appendChild(line); parts.push(line); }
    var style = get('messageStyle', 'plain');
    var message = style === 'off' ? '' : messageOf(e, view);
    if (message) {
      var msg = el('div', 'msg', style === 'quoted' ? '“' + message + '”' : message);
      body.appendChild(msg);
      parts.push(msg);
    }
    root.appendChild(body);

    var timer = null;
    if (on('timer', true)) { timer = el('div', 'timer'); timer.style.transform = 'scaleX(0)'; root.appendChild(timer); }

    return {
      id: a.id, a: a, s: s, box: root, strips: strips, media: media, echo: echo, sweep: sweep, body: body,
      kicker: kick, amt: amt, name: name, parts: parts, timer: timer, anims: [], timers: []
    };
  }

  /** The name as one or more rows of letters, each letter in its own box for the motion. */
  function rowsOf(name, rows) {
    name.textContent = '';
    rows.forEach(function (t) {
      var row = el('div', 'nrow');
      (Array.from ? Array.from(t) : t.split('')).forEach(function (ch) {
        var clip = el('span', 'clip');
        clip.appendChild(el('span', 'ch', ch));
        row.appendChild(clip);
      });
      name.appendChild(row);
    });
    return Array.prototype.slice.call(name.children);
  }

  /** Where a long name splits in two: at a space, _ or -, or where small letters meet capitals or numbers, nearest the middle. */
  function splitName(t) {
    var chars = Array.from ? Array.from(t) : t.split('');
    if (chars.length < 12) return null;
    var best = -1, mid = chars.length / 2;
    for (var i = 3; i < chars.length - 3; i++) {
      var a = chars[i - 1], b = chars[i];
      var at = /[\s_\-.]/.test(b) || (/[a-z]/.test(a) && /[A-Z0-9]/.test(b)) || (/[0-9]/.test(a) && /[A-Za-z]/.test(b));
      if (at && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
    }
    if (best < 0 || Math.abs(best - mid) > chars.length * 0.3) return null;
    var first = chars.slice(0, best).join('').replace(/[\s_\-.]+$/, '');
    var second = chars.slice(best).join('').replace(/^[\s_\-.]+/, '');
    return first && second ? [first, second] : null;
  }

  /**
   * Fit the name to the full width of the words: as tall as the setting
   * allows, then wider or narrower on the font's width axis, then spaced
   * out or made smaller, so every row runs edge to edge. A long name that
   * would come out small goes on two rows instead.
   */
  function fitName(x) {
    var nm = x.name;
    var axis = axisOf(cleanFont(get('nameFont', 'Archivo')));
    var width = x.body.clientWidth;
    var rest = 0;
    x.parts.forEach(function (p) {
      var cs = getComputedStyle(p);
      rest += p.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
    });
    var room = Math.max(80 * unit(), innerHeight - 2 * num('margin', 96) * unit() - rest);
    var tall = Math.min(innerHeight * Math.min(70, Math.max(25, num('nameMax', 50))) / 100, room);

    var size = 0;
    var style = function (row, wd, ls) {
      row.style.fontVariationSettings = axis ? '"wdth" ' + wd : '';
      row.style.fontStretch = axis ? wd + '%' : '';
      row.style.letterSpacing = ls + 'em';
      row.style.marginRight = -ls + 'em';
      row.dataset.ls = ls;
    };
    // How wide a row looks: the letters, without the space after the last one.
    var wide = function (row) { return row.offsetWidth - Number(row.dataset.ls || 0) * size; };
    // The widest-fitting width axis for one row at the size set.
    var axisFit = function (row) {
      var ls = -0.02;
      if (!axis) { style(row, 100, ls); return 100; }
      var lo = axis[0], hi = axis[1];
      for (var i = 0; i < 10; i++) {
        var wd = (lo + hi) / 2;
        style(row, wd, ls);
        if (wide(row) > width) hi = wd; else lo = wd;
      }
      style(row, lo, ls);
      return lo;
    };
    var setSize = function (v) { size = v; nm.style.fontSize = v + 'px'; };
    var fitRows = function (rows, start, most) {
      setSize(start);
      var wds = rows.map(axisFit);
      var ratio = function () { return Math.max.apply(null, rows.map(function (r) { return wide(r) / width; })); };
      // Too wide even at the narrowest: smaller, for every row alike.
      for (var k = 0; k < 4; k++) {
        var over = ratio();
        if (over <= 1.001) break;
        setSize(size / over);
        wds = rows.map(axisFit);
      }
      // Short of the edge even at the widest: taller, while there is room.
      for (var g = 0; g < 3; g++) {
        var under = ratio();
        if (under >= 0.995 || size >= most - 1) break;
        setSize(Math.min(most, size / under));
        wds = rows.map(axisFit);
      }
      // Still short: more space between the letters.
      rows.forEach(function (r, i) {
        var n = (Array.from ? Array.from(r.textContent) : r.textContent.split('')).length;
        var w = wide(r);
        if (w >= width - 1 || n < 2) return;
        var ls = Math.min(0.35, -0.02 + (width - w) / size / (n - 1));
        style(r, wds[i], ls);
        if (wide(r) > width) style(r, wds[i], -0.02);
      });
      return size;
    };

    var full = tall / 0.86;
    var most = Math.max(full, room / 0.86);
    var rows = rowsOf(nm, [nm.dataset.text]);
    fitRows(rows, full, most);
    var two = size < full * 0.55 ? splitName(nm.dataset.text) : null;
    if (two) {
      rows = rowsOf(nm, two);
      fitRows(rows, full / 2, full / 2);
    }
    x.fit = { size: size, rows: rows.length };
  }

  /* ---------- Motion ---------- */

  function run(x, node, frames, ms, easing, delay) {
    if (!node || !node.animate) return Promise.resolve();
    var an = node.animate(frames, { duration: Math.max(1, ms), easing: easing || 'linear', delay: delay || 0, fill: 'both' });
    x.anims.push(an);
    return an.finished.then(function () {}, function () {});
  }
  function later(x, fn, ms) {
    var t = setTimeout(fn, ms);
    x.timers.push(t);
    return t;
  }
  function stopMotion(x) {
    x.timers.forEach(clearTimeout);
    x.timers = [];
    x.anims.forEach(function (an) { try { an.cancel(); } catch (err) { /* gone */ } });
    x.anims = [];
    if (x.raf) cancelAnimationFrame(x.raf);
    x.raf = 0;
  }

  var FRAME_IN = {
    wipe: [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }],
    split: [{ clipPath: 'inset(0 50% 0 50%)' }, { clipPath: 'inset(0 0% 0 0%)' }],
    iris: [{ clipPath: 'circle(0% at 50% 50%)' }, { clipPath: 'circle(75% at 50% 50%)' }],
    rise: [{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }],
    drop: [{ transform: 'translateY(-100%)' }, { transform: 'translateY(0)' }],
    fade: [{ opacity: 0 }, { opacity: 1 }]
  };
  var FRAME_OUT = {
    wipe: [{ clipPath: 'inset(0 0 0 0)' }, { clipPath: 'inset(0 0 0 100%)' }],
    split: [{ clipPath: 'inset(0 0% 0 0%)' }, { clipPath: 'inset(0 50% 0 50%)' }],
    iris: [{ clipPath: 'circle(75% at 50% 50%)' }, { clipPath: 'circle(0% at 50% 50%)' }],
    sink: [{ transform: 'translateY(0)' }, { transform: 'translateY(100%)' }],
    lift: [{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }],
    fade: [{ opacity: 1 }, { opacity: 0 }]
  };

  /** The way in: the color field first, then the words. Says when the words have landed. */
  function enter(x) {
    var k = pace();
    var ez = ease();
    if (calm()) {
      run(x, x.box, FRAME_IN.fade, 420 * k, 'ease-out');
      return 300 * k;
    }
    var how = get('animIn', 'shutter');
    var frame = 0;
    if (how === 'shutter') {
      x.strips.forEach(function (sp, i) {
        var from = i % 2 ? '101%' : '-101%';
        run(x, sp, [{ transform: 'translateX(' + from + ')' }, { transform: 'translateX(0)' }], 560 * k, ez.in, i * 50 * k);
      });
      frame = (380 + x.strips.length * 50) * k;
      if (x.media) run(x, x.media, [{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 0% 0)' }], 600 * k, ez.in, 200 * k);
      if (x.echo) run(x, x.echo, [{ opacity: 0 }, { opacity: 0.07 }], 500 * k, 'ease-out', frame);
    } else if (FRAME_IN[how]) {
      run(x, x.box, FRAME_IN[how], (how === 'fade' ? 420 : 640) * k, how === 'fade' ? 'ease-out' : ez.in);
      frame = (how === 'fade' ? 200 : 380) * k;
    }
    return words(x, frame);
  }

  /** The name and the words around it. */
  function words(x, at) {
    var k = pace();
    var ez = ease();
    var how = get('nameIn', 'stretch');
    var chars = Array.prototype.slice.call(x.name.querySelectorAll('.ch'));
    var nameMs = 700 * k;
    if (how === 'stretch') {
      run(x, x.name, [
        { transform: 'scaleX(.18)', opacity: 0, filter: 'blur(' + 8 * unit() + 'px)' },
        { opacity: 1, offset: 0.35 },
        { transform: 'scaleX(1)', opacity: 1, filter: 'blur(0)' }
      ], nameMs, 'cubic-bezier(.16, 1, .3, 1)', at);
    } else if (how === 'rise') {
      var step = Math.min(45, 420 / Math.max(1, chars.length)) * k;
      chars.forEach(function (c, i) {
        run(x, c, [{ transform: 'translateY(105%)' }, { transform: 'translateY(0)' }], 560 * k, ez.in, at + i * step);
      });
      nameMs = 560 * k + chars.length * step;
    } else if (how === 'slam') {
      run(x, x.name, [
        { transform: 'scale(1.5)', opacity: 0, filter: 'blur(' + 18 * unit() + 'px)' },
        { transform: 'scale(1)', opacity: 1, filter: 'blur(0)' }
      ], 460 * k, 'cubic-bezier(.2, .9, .25, 1)', at);
      nameMs = 460 * k;
    } else if (how === 'type') {
      var each = Math.min(70, 700 / Math.max(1, chars.length)) * k;
      chars.forEach(function (c, i) {
        run(x, c, [{ opacity: 0 }, { opacity: 0, offset: 0.99 }, { opacity: 1 }], each * (i + 1), 'linear', at);
      });
      nameMs = each * chars.length;
    } else {
      run(x, x.name, [{ opacity: 0 }, { opacity: 1 }], 500 * k, 'ease-out', at);
      nameMs = 500 * k;
    }
    x.parts.forEach(function (p, i) {
      var delay = p === x.kicker ? at : at + nameMs * 0.45 + i * 70 * k;
      run(x, p, [
        { transform: 'translateY(' + 30 * unit() + 'px)', opacity: 0 },
        { transform: 'translateY(0)', opacity: 1 }
      ], 520 * k, 'cubic-bezier(.16, 1, .3, 1)', delay);
    });
    return at + nameMs;
  }

  /** The way out: the words go first, then the color field. */
  function leave(x, quick) {
    var k = quick ? 0.5 : pace();
    var ez = ease();
    var how = calm() ? 'fade' : get('animOut', 'shutter');
    if (how === 'cut') return Promise.resolve();
    if (how === 'shutter') {
      run(x, x.body, [{ opacity: 1 }, { opacity: 0 }], 220 * k, 'ease-in');
      if (x.echo) run(x, x.echo, [{ opacity: 0.07 }, { opacity: 0 }], 220 * k, 'ease-in');
      if (x.timer) run(x, x.timer, [{ opacity: 1 }, { opacity: 0 }], 180 * k, 'ease-in');
      if (x.media) run(x, x.media, [{ clipPath: 'inset(0 0 0 0)' }, { clipPath: 'inset(100% 0 0 0)' }], 420 * k, ez.out, 80 * k);
      var last = Promise.resolve();
      x.strips.forEach(function (sp, i) {
        var to = i % 2 ? '-101%' : '101%';
        last = run(x, sp, [{ transform: 'translateX(0)' }, { transform: 'translateX(' + to + ')' }], 480 * k, ez.out, 120 * k + i * 45 * k);
      });
      return last;
    }
    var frames = FRAME_OUT[how] || FRAME_OUT.fade;
    run(x, x.body, [{ opacity: 1 }, { opacity: 0 }], 200 * k, 'ease-in');
    return run(x, x.box, frames, (how === 'fade' ? 380 : 560) * k, how === 'fade' ? 'ease-in' : ez.out, 120 * k);
  }

  /** The amount counts up from zero, when it is a plain number. */
  function countUp(x, at) {
    if (!x.amt || !on('countUp', true) || calm()) return;
    var target = x.s.text;
    var m = /^(\D*)([\d,. ]+)(\D*)$/.exec(target);
    var n = Number(x.s.amount);
    if (!m || !isFinite(n) || n < 2) return;
    var whole = Math.round(n) === n;
    var fmt = function (v) {
      if (!whole) return target;
      return m[1] + new Intl.NumberFormat().format(Math.round(v)) + m[3];
    };
    var unitText = x.s.unit ? ' ' + x.s.unit : '';
    if (!whole) return;
    x.amt.textContent = fmt(0) + unitText;
    later(x, function () {
      var start = performance.now();
      var ms = Math.min(1400, 500 + Math.log10(n + 1) * 260) * pace();
      var tick = function (now) {
        var t = Math.min(1, (now - start) / ms);
        x.amt.textContent = (t >= 1 ? target : fmt(n * (1 - Math.pow(1 - t, 3)))) + unitText;
        x.raf = t < 1 ? requestAnimationFrame(tick) : 0;
      };
      x.raf = requestAnimationFrame(tick);
    }, at);
  }

  /** Extra motion for big moments, once the words have landed. */
  function bigMoment(x, at) {
    if (!x.s.big || calm()) return;
    var how = get('bigEffect', 'sweep');
    var k = pace();
    if (how === 'sweep') {
      run(x, x.sweep, [
        { transform: 'translateX(-110%) skewX(-12deg)', opacity: 1 },
        { transform: 'translateX(' + (innerWidth / (innerWidth * 0.34) * 100 + 20) + '%) skewX(-12deg)', opacity: 1 }
      ], 900 * k, 'cubic-bezier(.65, 0, .35, 1)', at);
    } else if (how === 'invert') {
      run(x, x.box, [
        { filter: 'invert(0)' }, { filter: 'invert(1)', offset: 0.15 }, { filter: 'invert(1)', offset: 0.7 }, { filter: 'invert(0)' }
      ], 900 * k, 'steps(1, end)', at);
    } else if (how === 'pulse') {
      run(x, x.name, [
        { transform: 'scale(1)' }, { transform: 'scale(1.045)', offset: 0.2 }, { transform: 'scale(1)', offset: 0.45 },
        { transform: 'scale(1.03)', offset: 0.65 }, { transform: 'scale(1)' }
      ], 1000 * k, 'ease-in-out', at);
    }
  }

  function drift(x) {
    if (!x.echo || get('backdrop', 'plain') !== 'echo' || calm()) return;
    Array.prototype.forEach.call(x.echo.children, function (row, i) {
      var w = row.scrollWidth / 12;
      var a = i % 2 ? -w : 0, b = i % 2 ? 0 : -w;
      var an = row.animate([{ transform: 'translateX(' + a + 'px)' }, { transform: 'translateX(' + b + 'px)' }],
        { duration: 9000 + i * 1300, iterations: Infinity, easing: 'linear' });
      x.anims.push(an);
    });
  }

  /* ---------- The queue ---------- */

  function next() {
    if (cur || !queue.length) return;
    show(queue.shift());
  }

  function holdOf(a) { return Math.max(1500, Number((a.view || {}).durationMs) || 5000); }

  function show(a) {
    var x = build(a);
    cur = x;
    x.box.style.visibility = 'hidden';
    stage.innerHTML = '';
    stage.appendChild(x.box);
    fontsReady().then(function () {
      if (cur !== x) return;
      fitName(x);
      x.box.style.visibility = '';
      x.shownAt = Date.now();
      if (moomu) moomu.shown(x.id);
      intro(x, 0);
      later(x, function () { finish(x, false); }, holdOf(a));
    });
  }

  /** Everything that plays once the alert is up. Also replays when the motion settings change. */
  function intro(x, elapsed) {
    var landed = enter(x);
    countUp(x, landed - 300 * pace());
    bigMoment(x, landed);
    drift(x);
    if (x.timer) {
      var total = holdOf(x.a);
      var left = Math.max(1, total - elapsed);
      run(x, x.timer, [{ transform: 'scaleX(' + left / total + ')' }, { transform: 'scaleX(0)' }], left, 'linear');
    }
  }

  function finish(x, quick) {
    if (x.leaving) return;
    x.leaving = true;
    stopMotion(x);
    if (x.amt) x.amt.textContent = x.s.text + (x.s.unit ? ' ' + x.s.unit : '');
    leave(x, quick).then(function () {
      if (x.box.parentNode) x.box.parentNode.removeChild(x.box);
      if (cur === x) cur = null;
      if (moomu) moomu.done(x.id);
      setTimeout(next, quick ? 0 : 120);
    });
  }

  addEventListener('resize', function () {
    if (!cur || cur.leaving) return;
    rebuild(false);
  });

  /** The alert on screen again with the settings as they are now. */
  function rebuild(replay) {
    var x = cur;
    stopMotion(x);
    var again = build(x.a);
    again.shownAt = x.shownAt || Date.now();
    stage.innerHTML = '';
    stage.appendChild(again.box);
    cur = again;
    var elapsed = Date.now() - again.shownAt;
    fontsReady().then(function () {
      if (cur !== again) return;
      fitName(again);
      if (replay) intro(again, elapsed);
      else drift(again);
      if (!replay && again.timer) run(again, again.timer, [{ transform: 'scaleX(' + Math.max(0, 1 - elapsed / holdOf(again.a)) + ')' }, { transform: 'scaleX(0)' }], Math.max(1, holdOf(again.a) - elapsed), 'linear');
      later(again, function () { finish(again, false); }, Math.max(300, holdOf(again.a) - elapsed));
    });
  }

  if (moomu) {
    moomu.paced = true;
    moomu.on('alert', function (a) {
      if (!a || seen[a.id]) return;
      seen[a.id] = true;
      queue.push(a);
      next();
    });
    // Skipped: off the screen quickly, and on to the next.
    moomu.on('stop', function (m) {
      var id = m && m.id;
      if (cur && cur.id === id) { finish(cur, true); return; }
      var i = queue.findIndex(function (a) { return a.id === id; });
      if (i >= 0) { queue.splice(i, 1); moomu.done(id); }
    });
    // New settings from the dashboard: the alert on screen takes them in
    // place, and plays its way in again when the motion changed.
    moomu.on('fields', function (f) {
      var before = JSON.stringify(motionOf());
      F = f || {};
      fontsReady();
      if (!cur || cur.leaving) return;
      rebuild(JSON.stringify(motionOf()) !== before);
    });
  }
  function motionOf() {
    return ['animIn', 'nameIn', 'speed', 'easing', 'strips', 'countUp', 'bigEffect', 'backdrop', 'calm'].map(function (k) { return F[k]; });
  }

  F = (moomu && moomu.fields) || {};
  fontsReady();
})();
