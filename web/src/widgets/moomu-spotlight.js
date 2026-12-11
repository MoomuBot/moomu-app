// Spotlight, Moomu's alert with a number tile. One alert at a time from
// Moomu's queue: it says when each is on screen (its sound plays then) and
// when it is fully gone (the next one comes then). What plays, the minimums,
// the time on screen, sounds and images are on the dashboard's Events tab;
// this code only draws. Names and messages come already checked against the
// channel's blocked words, and they only ever go in as text.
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
  function calm() { return get('calm', false) === true || reduced.matches; }
  function pace() { return 100 / Math.min(200, Math.max(50, num('speed', 100))); }
  var EASE = {
    smooth: { in: 'cubic-bezier(.16, 1, .3, 1)', out: 'cubic-bezier(.5, 0, .75, 0)' },
    springy: { in: 'cubic-bezier(.34, 1.56, .64, 1)', out: 'cubic-bezier(.36, 0, .66, -.56)' },
    snappy: { in: 'cubic-bezier(.7, 0, .2, 1)', out: 'cubic-bezier(.7, 0, .84, 0)' }
  };
  function ease() { return EASE[get('easing', 'smooth')] || EASE.smooth; }

  var THEMES = {
    ink: { panel: '#121316', ink: '#f4f4f2', accent: '#3a5fd9' },
    paper: { panel: '#f7f5f0', ink: '#16161a', accent: '#2f56d6' },
    midnight: { panel: '#0c1430', ink: '#eef2ff', accent: '#7d9bff' },
    ember: { panel: '#1c100b', ink: '#fff3ec', accent: '#ff6b2c' },
    forest: { panel: '#0d1a13', ink: '#effaf3', accent: '#3ecf74' },
    mono: { panel: '#ffffff', ink: '#000000', accent: '#000000' }
  };
  // Tile colors by event and by platform.
  var EVENT_HUE = {
    follow: '#2fae66', subscriber: '#3a5fd9', giftedSub: '#d9457b', communityGift: '#d9457b',
    cheer: '#e89a12', tip: '#14958f', raid: '#e8642c', charity: '#d93d48', hypeTrain: '#d4a80d'
  };
  var PLATFORM_HUE = { twitch: '#9146ff', kick: '#53fc18', youtube: '#ff0033' };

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
  function alpha(hex, a) {
    var x = rgb(hex);
    return x ? 'rgba(' + x.join(', ') + ', ' + a + ')' : hex;
  }
  function light(hex) {
    var x = rgb(hex);
    if (!x) return false;
    var l = x.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.4;
  }
  function colors() {
    var t = get('theme', 'ink');
    var c = THEMES[t] || (t === 'custom'
      ? { panel: get('panelColor', '#121316'), ink: get('textColor', '#f4f4f2'), accent: get('accentColor', '#3a5fd9') }
      : THEMES.ink);
    return c;
  }
  function tileHue(e, c) {
    var how = get('tileColor', 'event');
    if (how === 'event' && EVENT_HUE[e.kind]) return EVENT_HUE[e.kind];
    if (how === 'platform' && PLATFORM_HUE[e.platform]) return PLATFORM_HUE[e.platform];
    return c.accent;
  }

  /** The colors, fonts and sizes every alert uses, set on the stage so a change shows at once. */
  function restyle() {
    var c = colors();
    var s = stage.style;
    var op = Math.min(100, Math.max(0, num('opacity', 96))) / 100;
    s.setProperty('--panel', alpha(c.panel, op));
    s.setProperty('--ink', c.ink);
    s.setProperty('--ink2', mix(c.ink, c.panel, 0.22));
    s.setProperty('--muted', mix(c.ink, c.panel, 0.42));
    s.setProperty('--bubble', alpha(c.ink, light(c.panel) ? 0.06 : 0.08));
    s.setProperty('--line', alpha(c.ink, 0.14));
    s.setProperty('--r', num('radius', 20) + 'px');
    s.setProperty('--ns', num('nameSize', 56) + 'px');
    s.setProperty('--nw', String(get('nameWeight', '800')));
    s.setProperty('--lines', String(Math.round(num('messageLines', 3))));
    s.setProperty('--title', font(get('titleFont', 'Bricolage Grotesque')));
    s.setProperty('--body', font(get('bodyFont', 'Instrument Sans')));
    var sh = get('shadow', 'soft');
    s.setProperty('--shadow', sh === 'none' ? '0 0 0 transparent' : sh === 'deep' ? '0 28px 72px rgba(0, 0, 0, .5)' : '0 16px 40px rgba(0, 0, 0, .3)');
    place();
  }
  function font(name) {
    return '"' + String(name).replace(/["\\<>;{}]/g, '') + '", system-ui, sans-serif';
  }

  // Fonts load once each, and an alert waits for them (at most a moment) so
  // nothing is measured in a fallback font.
  var fonts = {};
  function loadFont(name) {
    name = String(name || '').replace(/[^\w \-]/g, '').trim();
    if (!name) return Promise.resolve();
    if (!fonts[name]) {
      fonts[name] = new Promise(function (ok) {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'https://fonts.googleapis.com/css?family=' + encodeURIComponent(name).replace(/%20/g, '+') + ':400,500,600,700,800&display=block';
        link.onerror = ok;
        link.onload = function () {
          if (!document.fonts || !document.fonts.load) return ok();
          Promise.all(['400', '700', '800'].map(function (w) { return document.fonts.load(w + ' 40px "' + name + '"'); })).then(ok, ok);
        };
        document.head.appendChild(link);
        setTimeout(ok, 2500);
      });
    }
    return fonts[name];
  }
  function fontsReady() {
    return Promise.race([
      Promise.all([loadFont(get('titleFont', 'Bricolage Grotesque')), loadFont(get('bodyFont', 'Instrument Sans'))]),
      new Promise(function (ok) { setTimeout(ok, 1500); })
    ]);
  }

  /* ---------- Where it sits ---------- */

  var POS = { top: 'flex-start', middle: 'center', bottom: 'flex-end', left: 'flex-start', center: 'center', right: 'flex-end' };
  function scale() {
    var k = Math.min(innerWidth / 1920, innerHeight / 1080) || 1;
    return k * Math.min(200, Math.max(50, num('size', 100))) / 100;
  }
  function place() {
    var p = String(get('position', 'top-center')).split('-');
    var v = POS[p[0]] ? p[0] : 'top';
    var h = POS[p[1]] ? p[1] : 'center';
    var k = scale();
    var m = Math.max(0, num('margin', 64)) * Math.min(innerWidth / 1920, innerHeight / 1080 || 1);
    stage.style.alignItems = POS[v];
    stage.style.justifyContent = POS[h];
    stage.style.padding = m + 'px';
    var widest = Math.max(240, (innerWidth - 2 * m) / k);
    stage.style.setProperty('--maxw', Math.min(num('width', 760), widest) + 'px');
    var box = stage.firstElementChild;
    if (box) {
      box.style.transform = 'scale(' + k + ')';
      box.style.transformOrigin = (v === 'middle' ? 'center' : v) + ' ' + h;
    }
    return { v: v, h: h };
  }
  addEventListener('resize', function () { place(); if (cur) fitName(cur); });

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

  /* ---------- Icons (drawn for Moomu) ---------- */

  var ICON = {
    heart: '<path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z"/>',
    star: '<path d="m12 3.2 2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.6 6.7 19.6l1.2-6L3.4 9.5l6-.7Z"/>',
    crown: '<path d="m3.5 8 4.4 4 4.1-6.5 4.1 6.5 4.4-4-1.7 10.5H5.2Z"/>',
    gift: '<path d="M4 10h16v3H4zM5.5 13h13v7.5h-13zM12 10v10.5M12 10c-1.6-3.6-5.8-4.4-6-2 .1 1.7 3.4 2 6 2Zm0 0c1.6-3.6 5.8-4.4 6-2-.1 1.7-3.4 2-6 2Z"/>',
    gem: '<path d="M7 4h10l4 5.5L12 20 3 9.5Z M3 9.5h18 M9.5 4 8 9.5l4 10.5 4-10.5L14.5 4"/>',
    coin: '<circle cx="12" cy="12" r="8.5"/><path d="M15 9.2c-.6-.9-1.7-1.4-3-1.4-1.8 0-3 .9-3 2.2 0 3 6 1.6 6 4.4 0 1.3-1.3 2.2-3 2.2-1.4 0-2.6-.6-3.2-1.6M12 6v1.8M12 16.6v1.6"/>',
    people: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.2 19.5c.6-3.3 3-5 5.8-5s5.2 1.7 5.8 5"/><circle cx="16.5" cy="9" r="2.6"/><path d="M15.6 14.6c2.5-.3 4.6 1.2 5.2 4.4"/>',
    hand: '<path d="M12 19.5s-6-3.7-6-8.2a3.4 3.4 0 0 1 6-2.2 3.4 3.4 0 0 1 6 2.2c0 4.5-6 8.2-6 8.2Z"/><path d="M3 15.5c2.5 0 3.5 1.5 6 1.5M21 15.5c-2.5 0-3.5 1.5-6 1.5"/>',
    bolt: '<path d="M13.5 2.8 5 13.6h6.2l-1 7.6 8.6-10.9h-6.3Z"/>',
    spark: '<path d="M12 3.5 13.9 10l6.6 2-6.6 2L12 20.5 10.1 14l-6.6-2 6.6-2Z"/>'
  };
  function icon(name, filled) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="' + (filled ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="' +
      (filled ? '0' : '1.9') + '" stroke-linecap="round" stroke-linejoin="round">' + (ICON[name] || ICON.spark) + '</svg>';
  }
  var FILLED = { heart: 1, star: 1, crown: 1, bolt: 1, spark: 1 };
  // Small marks for where an event came from, simple shapes in the
  // platform's color.
  var MARK = {
    twitch: '<path fill="#9146ff" d="M5.2 2.5 3 7v13h4.8v2.6h2.7l2.6-2.6h3.9L21 15V2.5Zm1.7 1.8h12.3v9.8l-2.9 2.9h-4.4l-2.6 2.6v-2.6H6.9Z"/><path fill="#9146ff" d="M11 7.2h1.8v5.2H11zm4.9 0h1.8v5.2h-1.8z"/>',
    youtube: '<path fill="#ff0033" fill-rule="evenodd" d="M4 5.6c3-.6 13-.6 16 0 1.4.3 2 1.4 2.2 2.7.3 2.4.3 5 0 7.4-.2 1.3-.8 2.4-2.2 2.7-3 .6-13 .6-16 0-1.4-.3-2-1.4-2.2-2.7a29 29 0 0 1 0-7.4C2 7 2.6 5.9 4 5.6Zm6 3v6.8l5.8-3.4Z"/>',
    kick: '<rect width="24" height="24" rx="5" fill="#0b0e0f"/><path fill="#53fc18" d="M6 5h4v4.2h1.5V7.6H13V6h4v4.2h-1.6v1.6h-1.5v.4h1.5v1.6h1.6V18h-4v-1.6h-1.5v-1.6H10V19H6Z"/>'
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
    var c = colors();
    var layout = { card: 1, tower: 1, banner: 1, bare: 1 }[get('layout', 'card')] ? get('layout', 'card') : 'card';
    var tileMode = get('tile', 'always');
    var img = get('imageMode', 'tile');
    var image = view.imageUrl && img !== 'off' ? String(view.imageUrl) : '';
    var showTile = tileMode === 'always' || (tileMode === 'amounts' && (s.amount !== null || (image && img === 'tile')));
    var tileHasAmount = showTile && s.amount !== null && !(image && img === 'tile');

    var box = el('div', 'place');
    if (image && img === 'above') {
      var pic = el('img', 'pic');
      pic.alt = '';
      pic.src = image;
      box.appendChild(pic);
    }
    var spot = el('div', 'spot ' + layout + (s.big ? ' big' : '') + (showTile ? '' : ' notile'));
    var edge = get('border', 'hairline');
    if (edge === 'hairline' || edge === 'bar') spot.classList.add(edge);
    var hue = tileHue(e, c);
    spot.style.setProperty('--tile', hue);
    spot.style.setProperty('--tile-ink', light(hue) ? '#111' : '#fff');
    var clip = el('div', 'clip');
    spot.appendChild(clip);

    var tile = null, numEl = null;
    if (showTile) {
      tile = el('div', 'tile');
      if (image && img === 'tile') {
        tile.classList.add('has-img');
        var ti = el('img');
        ti.alt = '';
        ti.src = image;
        tile.appendChild(ti);
      } else if (s.amount !== null) {
        numEl = el('div', 'num', s.text);
        tile.appendChild(numEl);
        tile.appendChild(el('div', 'unit', s.unit));
      } else {
        tile.innerHTML = icon(s.icon, FILLED[s.icon]);
      }
      tile.appendChild(el('div', 'ring'));
      spot.appendChild(tile);
    }

    var body = el('div', 'body');
    var parts = [];
    if (get('showLabel', true) !== false && s.label) {
      var kick = el('div', 'kicker ' + (get('labelCase', 'upper') === 'normal' ? 'normal' : 'upper'));
      if (get('platformMark', true) !== false && MARK[e.platform]) {
        var mk = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        mk.setAttribute('viewBox', '0 0 24 24');
        mk.setAttribute('aria-hidden', 'true');
        mk.innerHTML = MARK[e.platform];
        kick.appendChild(mk);
      }
      kick.appendChild(el('span', '', s.label));
      parts.push(kick);
    }
    var name = el('div', 'name', s.name || view.name || 'Someone');
    parts.push(name);
    var words = lineOf(s, e, tileHasAmount);
    if (words) parts.push(el('div', 'line', words));
    var msgStyle = get('messageStyle', 'bubble');
    var message = msgStyle === 'off' ? '' : messageOf(e, view);
    if (message) parts.push(el('div', 'msg ' + msgStyle, message));
    // A banner keeps the name and its words on one line.
    var row = layout === 'banner' ? el('div', 'row') : null;
    parts.forEach(function (p) {
      if (row && (p === name || p.className === 'line')) {
        if (!row.parentNode) body.appendChild(row);
        row.appendChild(p);
      } else body.appendChild(p);
    });
    spot.appendChild(body);
    spot.appendChild(el('div', 'fx'));
    box.appendChild(spot);
    return { id: a.id, a: a, s: s, box: box, spot: spot, tile: tile, num: numEl, name: name, parts: parts, anims: [], timers: [] };
  }

  /** Shrink a long name to fit beside the tile, down to 60% of its size, then cut it with an ellipsis. */
  function fitName(x) {
    var n = x.name;
    n.style.fontSize = '';
    var full = parseFloat(getComputedStyle(n).fontSize) || 56;
    var size = full;
    while (n.scrollWidth > n.clientWidth + 1 && size > full * 0.6) {
      size -= 2;
      n.style.fontSize = size + 'px';
    }
    if (x.num) {
      x.num.style.fontSize = '';
      var ns = parseFloat(getComputedStyle(x.num).fontSize) || 68;
      while (x.num.scrollWidth > 240 && ns > 30) {
        ns -= 2;
        x.num.style.fontSize = ns + 'px';
      }
    }
  }

  /* ---------- Motion ---------- */

  function run(node, frames, ms, easing, delay) {
    if (!node || !node.animate) return Promise.resolve();
    var an = node.animate(frames, { duration: Math.max(1, ms), easing: easing || 'linear', delay: delay || 0, fill: 'both' });
    if (cur && node.isConnected) cur.anims.push(an);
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

  /** How far the panel is clipped to show only the tile (for Unfold and Fold). */
  function tileClip(x) {
    var r = num('radius', 20) + 'px';
    if (!x.tile) return 'inset(0 50% 0 50% round ' + r + ')';
    var W = x.spot.offsetWidth, H = x.spot.offsetHeight;
    var t = x.tile;
    var l = t.offsetLeft - 4, top = t.offsetTop - 4;
    var right = Math.max(0, W - (t.offsetLeft + t.offsetWidth) - 4);
    var bottom = Math.max(0, H - (t.offsetTop + t.offsetHeight) - 4);
    return 'inset(' + Math.max(0, top) + 'px ' + right + 'px ' + bottom + 'px ' + Math.max(0, l) + 'px round ' + r + ')';
  }
  function side(where) { return where.h === 'right' ? 1 : where.h === 'left' ? -1 : 0; }

  function enter(x) {
    var k = pace();
    var e = ease();
    var where = place();
    var spot = x.spot;
    var dur = 620 * k;
    var full = 'inset(0 0 0 0 round ' + num('radius', 20) + 'px)';
    if (calm()) {
      return run(x.box, [{ opacity: 0 }, { opacity: 1 }], 360, 'ease-out');
    }
    var how = get('animIn', 'unfold');
    var p;
    var dx = side(where) || -1;
    switch (how) {
      case 'unfold':
        if (x.tile) run(x.tile, [{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.08)', opacity: 1, offset: 0.6 }, { transform: 'none', opacity: 1 }], 420 * k, EASE.smooth.in);
        p = run(spot, [{ clipPath: tileClip(x) }, { clipPath: tileClip(x), offset: 0.35 }, { clipPath: full }], dur * 1.25, e.in);
        break;
      case 'rise':
        p = run(spot, [{ opacity: 0, transform: 'translateY(56px)', filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], dur, e.in);
        break;
      case 'drop':
        p = run(spot, [{ opacity: 0, transform: 'translateY(-120px)' }, { opacity: 1, transform: 'translateY(10px)', offset: 0.62 }, { transform: 'translateY(-3px)', offset: 0.82 }, { opacity: 1, transform: 'none' }], dur * 1.2, 'cubic-bezier(.3, .7, .4, 1)');
        break;
      case 'slide':
        p = run(spot, [{ opacity: 0, transform: 'translateX(' + (dx * 160) + 'px)' }, { opacity: 1, transform: 'none' }], dur, e.in);
        break;
      case 'pop':
        p = run(spot, [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'scale(1.04)', offset: 0.65 }, { opacity: 1, transform: 'none' }], dur * 0.9, e.in);
        break;
      case 'flip':
        p = run(spot, [{ opacity: 0, transform: 'perspective(1000px) rotateX(-85deg)', transformOrigin: '50% 0' }, { opacity: 1, transform: 'perspective(1000px) rotateX(0)', transformOrigin: '50% 0' }], dur * 1.1, e.in);
        break;
      case 'zoom':
        p = run(spot, [{ opacity: 0, transform: 'scale(1.35)', filter: 'blur(14px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], dur, e.in);
        break;
      case 'swing':
        p = run(spot, [{ opacity: 0, transform: 'rotate(' + (-8 * dx) + 'deg) translateY(40px)', transformOrigin: (dx < 0 ? '0' : '100%') + ' 100%' },
          { opacity: 1, transform: 'rotate(' + (2 * dx) + 'deg)', offset: 0.65, transformOrigin: (dx < 0 ? '0' : '100%') + ' 100%' },
          { opacity: 1, transform: 'none', transformOrigin: (dx < 0 ? '0' : '100%') + ' 100%' }], dur * 1.2, 'cubic-bezier(.3, .7, .4, 1)');
        break;
      default:
        p = run(spot, [{ opacity: 0 }, { opacity: 1 }], dur * 0.8, 'ease-out');
    }
    words(x, how === 'unfold' ? dur * 0.45 : dur * 0.25);
    return p;
  }

  function words(x, start) {
    var how = get('textIn', 'lines');
    if (how === 'together') return;
    var k = pace();
    var e = ease().in;
    x.parts.forEach(function (p, i) {
      if (how === 'letters' && p === x.name) {
        var text = p.textContent;
        p.textContent = '';
        Array.from(text).forEach(function (ch, j) {
          var s = el('span', 'ch', ch);
          p.appendChild(s);
          run(s, [{ opacity: 0, transform: 'translateY(.4em) scale(.9)' }, { opacity: 1, transform: 'none' }], 380 * k, e, start + (60 + j * 28) * k);
        });
        return;
      }
      if (how === 'blur') {
        run(p, [{ opacity: 0, filter: 'blur(10px)' }, { opacity: 1, filter: 'blur(0)' }], 520 * k, 'ease-out', start + i * 80 * k);
      } else {
        run(p, [{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], 460 * k, e, start + i * 70 * k);
      }
    });
  }

  function leave(x, quick) {
    var k = pace() * (quick ? 0.5 : 1);
    var e = ease();
    var spot = x.spot;
    var dur = 440 * k;
    var where = place();
    if (calm()) return run(x.box, [{ opacity: 1 }, { opacity: 0 }], quick ? 160 : 320, 'ease-in');
    var dx = side(where) || 1;
    switch (get('animOut', 'fold')) {
      case 'fold':
        x.parts.forEach(function (p) { run(p, [{ opacity: 1 }, { opacity: 0 }], 160 * k, 'ease-in'); });
        return run(spot, [{ clipPath: 'inset(0 0 0 0 round ' + num('radius', 20) + 'px)' }, { clipPath: tileClip(x), offset: 0.6 }, { clipPath: tileClip(x), opacity: 1, transform: 'none', offset: 0.75 }, { clipPath: tileClip(x), opacity: 0, transform: 'scale(.6)' }], dur * 1.6, e.out);
      case 'sink':
        return run(spot, [{ opacity: 1, transform: 'none', filter: 'blur(0)' }, { opacity: 0, transform: 'translateY(48px)', filter: 'blur(6px)' }], dur, e.out);
      case 'lift':
        return run(spot, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-64px)' }], dur, e.out);
      case 'slide':
        return run(spot, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(' + (dx * 180) + 'px)' }], dur, e.out);
      case 'shrink':
        return run(spot, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.82)' }], dur, e.out);
      case 'flip':
        return run(spot, [{ opacity: 1, transform: 'perspective(1000px) rotateX(0)', transformOrigin: '50% 0' }, { opacity: 0, transform: 'perspective(1000px) rotateX(80deg)', transformOrigin: '50% 0' }], dur * 1.1, e.out);
      case 'zoom':
        return run(spot, [{ opacity: 1, transform: 'none', filter: 'blur(0)' }, { opacity: 0, transform: 'scale(1.2)', filter: 'blur(12px)' }], dur, e.out);
      default:
        return run(spot, [{ opacity: 1 }, { opacity: 0 }], dur, 'ease-in');
    }
  }

  /** The amount climbs to its value, then the tile gives a small press. */
  function countUp(x, delay) {
    if (!x.num || x.s.amount === null) return delay;
    var target = Number(x.s.amount);
    var final = x.s.text;
    if (calm() || get('countUp', true) === false || !(target > 1)) return delay;
    var e = x.a.event || {};
    var isMoney = e.kind === 'tip' || e.kind === 'charity';
    var len = Math.min(1400, 700 + Math.log10(target + 1) * 160) * pace();
    var fmt = function (v) { return isMoney ? money(Math.round(v * (target % 1 ? 100 : 1)) / (target % 1 ? 100 : 1), e.currency) : count(v); };
    x.num.textContent = fmt(0);
    later(x, function () {
      var t0 = performance.now();
      var step = function (now) {
        var t = Math.min(1, (now - t0) / len);
        var v = target * (1 - Math.pow(1 - t, 3));
        x.num.textContent = t >= 1 ? final : fmt(v);
        if (t < 1) x.raf = requestAnimationFrame(step);
        else run(x.tile, [{ transform: 'none' }, { transform: 'scale(1.1)' }, { transform: 'none' }], 320 * pace(), EASE.springy.in);
      };
      x.raf = requestAnimationFrame(step);
    }, delay);
    return delay + len;
  }

  function flourish(x, at) {
    if (calm()) return;
    var what = get('effect', 'ring');
    if (x.s.big) {
      var b = get('bigEffect', 'confetti');
      if (b !== 'same') what = b;
    }
    if (what === 'none') return;
    later(x, function () {
      if (what === 'ring') ring(x);
      else if (what === 'shimmer') shimmer(x);
      else if (what === 'sparkles') sparkles(x);
      else if (what === 'confetti') confetti(x);
    }, at);
  }
  function ring(x) {
    var r = x.tile && x.tile.querySelector('.ring');
    if (!r) return shimmer(x);
    run(r, [{ opacity: 0.9, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.35)' }], 900 * pace(), 'cubic-bezier(.2, .7, .3, 1)');
    run(r, [{ opacity: 0.6, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.6)' }], 1100 * pace(), 'cubic-bezier(.2, .7, .3, 1)', 180 * pace());
  }
  function shimmer(x) {
    var clip = x.spot.querySelector('.clip');
    var sh = el('div', 'shine');
    clip.appendChild(sh);
    run(sh, [{ transform: 'translateX(-120%) skewX(-12deg)' }, { transform: 'translateX(' + (x.spot.offsetWidth * 1.1) + 'px) skewX(-12deg)' }], 1100 * pace(), 'cubic-bezier(.4, 0, .2, 1)')
      .then(function () { sh.remove(); });
  }
  function origin(x) {
    var t = x.tile;
    if (!t) return { x: x.spot.offsetWidth / 2, y: x.spot.offsetHeight / 2 };
    return { x: t.offsetLeft + t.offsetWidth / 2, y: t.offsetTop + t.offsetHeight / 2 };
  }
  function palette(x) {
    var c = colors();
    var hue = x.spot.style.getPropertyValue('--tile') || c.accent;
    return [hue, c.accent, c.ink, mix(hue, '#ffffff', 0.45), '#ffd166'];
  }
  function sparkles(x) {
    var fx = x.spot.querySelector('.fx');
    var o = origin(x);
    var cols = palette(x);
    for (var i = 0; i < 9; i++) {
      var s = el('div', 'spark');
      s.innerHTML = icon('spark', true);
      s.style.color = cols[i % cols.length];
      fx.appendChild(s);
      var ang = (i / 9) * Math.PI * 2 + Math.random() * 0.4;
      var dist = 90 + Math.random() * 70;
      var px = o.x + Math.cos(ang) * dist - 11, py = o.y + Math.sin(ang) * dist - 11;
      (function (node) {
        run(node, [{ transform: 'translate(' + (o.x - 11) + 'px,' + (o.y - 11) + 'px) scale(0)', opacity: 1 },
          { transform: 'translate(' + px + 'px,' + py + 'px) scale(1.1) rotate(40deg)', opacity: 1, offset: 0.55 },
          { transform: 'translate(' + px + 'px,' + (py + 10) + 'px) scale(0) rotate(90deg)', opacity: 0 }], (800 + Math.random() * 300) * pace(), 'ease-out', i * 30)
          .then(function () { node.remove(); });
      })(s);
    }
  }
  function confetti(x) {
    var fx = x.spot.querySelector('.fx');
    var o = origin(x);
    var cols = palette(x);
    for (var i = 0; i < 42; i++) {
      var b = el('div', 'bit');
      b.style.background = cols[i % cols.length];
      if (i % 3 === 0) { b.style.width = '8px'; b.style.height = '8px'; b.style.borderRadius = '50%'; }
      fx.appendChild(b);
      var ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.5;
      var v = 220 + Math.random() * 260;
      var mx = o.x + Math.cos(ang) * v, my = o.y + Math.sin(ang) * v;
      var spin = (Math.random() * 720 - 360) | 0;
      (function (node) {
        run(node, [{ transform: 'translate(' + o.x + 'px,' + o.y + 'px) rotate(0)', opacity: 1 },
          { transform: 'translate(' + mx + 'px,' + my + 'px) rotate(' + spin / 2 + 'deg)', opacity: 1, offset: 0.45 },
          { transform: 'translate(' + (mx + (Math.random() - 0.5) * 80) + 'px,' + (my + 260) + 'px) rotate(' + spin + 'deg)', opacity: 0 }],
        (1300 + Math.random() * 600) * pace(), 'cubic-bezier(.2, .6, .4, 1)', Math.random() * 120)
          .then(function () { node.remove(); });
      })(b);
    }
  }

  /* ---------- The queue ---------- */

  function next() {
    if (cur || !queue.length) return;
    show(queue.shift());
  }

  function show(a) {
    var x = build(a);
    cur = x;
    x.box.style.visibility = 'hidden';
    stage.innerHTML = '';
    stage.appendChild(x.box);
    place();
    fontsReady().then(function () {
      if (cur !== x) return;
      fitName(x);
      x.box.style.visibility = '';
      if (moomu) moomu.shown(x.id);
      intro(x);
      var hold = Math.max(1500, Number((a.view || {}).durationMs) || 5000);
      later(x, function () { finish(x, false); }, hold);
    });
  }

  /** The way in, with the count and the flourish. Also replays when the motion settings change. */
  function intro(x) {
    enter(x);
    var landed = countUp(x, (get('animIn', 'unfold') === 'unfold' ? 380 : 260) * pace());
    flourish(x, landed);
  }

  function finish(x, quick) {
    if (x.leaving) return;
    x.leaving = true;
    stopMotion(x);
    if (x.num) x.num.textContent = x.s.text;
    leave(x, quick).then(function () {
      if (x.box.parentNode) x.box.parentNode.removeChild(x.box);
      if (cur === x) cur = null;
      if (moomu) moomu.done(x.id);
      setTimeout(next, quick ? 0 : 180);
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
      restyle();
      if (!cur || cur.leaving) return;
      var x = cur;
      stopMotion(x);
      var again = build(x.a);
      again.timers = x.timers;
      again.shownAt = x.shownAt;
      stage.innerHTML = '';
      stage.appendChild(again.box);
      cur = again;
      place();
      var hold = Math.max(1500, Number((x.a.view || {}).durationMs) || 5000);
      fontsReady().then(function () {
        if (cur !== again) return;
        fitName(again);
        if (JSON.stringify(motionOf()) !== before) intro(again);
        later(again, function () { finish(again, false); }, hold);
      });
    });
  }
  function motionOf() {
    return ['animIn', 'textIn', 'speed', 'easing', 'countUp', 'effect', 'bigEffect', 'calm'].map(function (k) { return F[k]; });
  }

  F = (moomu && moomu.fields) || {};
  restyle();
  fontsReady();
})();
