import { run, SPRING, reduced } from './motion.js';
import { settings } from './store.js';
import { sunTimes } from './sun.js';
import { tempText } from './weather.js';

// Six clock faces. Each one builds its DOM once and then only updates text/transforms.

export const STYLES = [
  ['digital', 'Digital'], ['analog', 'Analog'], ['flip', 'Flip'],
  ['bold', 'Big numbers'], ['minimal', 'Minimal'], ['solar', 'Solar'],
];

// Fonts that ship with iOS, so nothing is downloaded and everything works offline.
export const FONTS = {
  system: ['SF Pro', '-apple-system, system-ui, "Helvetica Neue", sans-serif'],
  rounded: ['SF Rounded', 'ui-rounded, "SF Pro Rounded", -apple-system, system-ui, sans-serif'],
  serif: ['New York', 'ui-serif, "New York", Georgia, serif'],
  mono: ['SF Mono', 'ui-monospace, "SF Mono", Menlo, monospace'],
  avenir: ['Avenir Next', '"Avenir Next", Avenir, "Helvetica Neue", sans-serif'],
  futura: ['Futura', 'Futura, "Trebuchet MS", sans-serif'],
  didot: ['Didot', 'Didot, "Bodoni 72", "Times New Roman", serif'],
  typewriter: ['American Typewriter', '"American Typewriter", "Courier New", monospace'],
};

// 12- or 24-hour clock follows the phone's region format.
const ro = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions();
const AUTO_12H = ro.hour12 ?? /h1[12]/.test(ro.hourCycle || '');
/** 12-hour or 24-hour: the setting wins; "auto" follows the phone's region format. */
export const use12h = () => (settings.hourMode === '12' ? true : settings.hourMode === '24' ? false : AUTO_12H);

export function timeParts(d) {
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  if (!use12h()) return { h: String(h).padStart(2, '0'), m, ap: '' };
  const ap = h < 12 ? 'AM' : 'PM';
  h = h % 12 || 12;
  return { h: String(h), m, ap };
}

const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const shortDateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const fmtDate = (d) => dateFmt.format(d);
export const fmtShortDate = (d) => shortDateFmt.format(d);

const TEMPLATES = {
  digital: () => `<div class="c-digital"><div class="c-time tnum"><span class="h" data-roll></span><span class="colon">:</span><span class="m" data-roll></span><span class="ap"></span></div><div class="c-date"></div></div>`,
  analog: () => {
    let ticks = '';
    for (let i = 0; i < 60; i++) {
      const major = i % 5 === 0;
      ticks += `<line class="tick${major ? ' major' : ''}" x1="0" y1="${major ? -88 : -91}" x2="0" y2="-96" transform="rotate(${i * 6})"/>`;
    }
    let nums = '';
    for (let n = 1; n <= 12; n++) {
      const a = (n * 30 * Math.PI) / 180;
      nums += `<text class="num" x="${(Math.sin(a) * 74).toFixed(1)}" y="${(-Math.cos(a) * 74).toFixed(1)}">${n}</text>`;
    }
    return `<div class="c-analog"><svg viewBox="-100 -100 200 200" aria-label="Analog clock">${ticks}${nums}
      <line class="hand h" x1="0" y1="8" x2="0" y2="-46" stroke-width="6"/>
      <line class="hand m" x1="0" y1="10" x2="0" y2="-70" stroke-width="4"/>
      <line class="hand s" x1="0" y1="16" x2="0" y2="-84" stroke-width="1.6"/>
      <circle class="hub" r="3.6"/></svg></div>`;
  },
  // A second analog face: no numerals, bold hour bars, thick rounded hands, a thin accent second hand.
  analog2: () => {
    let marks = '';
    for (let i = 0; i < 60; i++) {
      marks += i % 5 === 0
        ? `<line class="tick major" x1="0" y1="-80" x2="0" y2="-95" transform="rotate(${i * 6})"/>`
        : `<circle class="dot" cx="0" cy="-94" r="1" transform="rotate(${i * 6})"/>`;
    }
    return `<div class="c-analog v2"><svg viewBox="-100 -100 200 200" aria-label="Analog clock">${marks}
      <line class="hand h" x1="0" y1="12" x2="0" y2="-52" stroke-width="7.5"/>
      <line class="hand m" x1="0" y1="14" x2="0" y2="-78" stroke-width="5"/>
      <line class="hand s" x1="0" y1="24" x2="0" y2="-88" stroke-width="1.8"/>
      <circle class="hub" r="4.6"/><circle class="hub2" r="1.7"/></svg></div>`;
  },
  // Huge rounded numerals in two overlapping blues with white colon dots.
  bubble: () => '<div class="c-bubble"></div>',
  // Clean standard type: time, short day and date, and the temperature under it.
  standard: () => '<div class="c-std"><div class="tw"><span class="t tnum" data-roll></span><span class="ap"></span></div><div class="d"></div><div class="tmp"></div></div>',
  flip: () => {
    const card = (k) => `<div class="flip-card" data-k="${k}"><div class="half top"><span></span></div><div class="half bottom"><span></span></div><div class="flap top"><span></span></div><div class="flap bottom"><span></span></div>${k === 'h' ? '<div class="flip-ap"></div>' : ''}</div>`;
    return `<div class="c-flip">${card('h')}${card('m')}</div>`;
  },
  bold: () => `<div class="c-bold tnum"><span class="h" data-roll></span><span class="m" data-roll></span></div>`,
  minimal: () => `<div class="c-min"><div class="t tnum" data-roll></div><div class="d"></div></div>`,
  solar: () => `<div class="c-solar"><div class="horizon"></div><div class="glow"></div><div class="txt"><div class="c-time tnum"><span class="h" data-roll></span>:<span class="m" data-roll></span><span class="ap"></span></div><div class="c-date"></div></div></div>`,
};

// Solar colours through the day: [hour, sun core, sun edge, horizon].
const SOLAR = [
  [0, '#3b2f8f', '#1a1452', '#0c0a2e'],
  [5, '#6a3fa3', '#2c1a60', '#1a1042'],
  [6.5, '#ff8a4c', '#c2410c', '#4a1d3a'],
  [9, '#ffd27a', '#e58e0b', '#3a2c10'],
  [12, '#fff0c0', '#f2b31f', '#3a3315'],
  [16, '#ffc26b', '#ef6c16', '#3b2412'],
  [18, '#ff7a59', '#be185d', '#3a1030'],
  [19.5, '#8b5cf6', '#4c1d95', '#1a0f3a'],
  [24, '#3b2f8f', '#1a1452', '#0c0a2e'],
];
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function mix(a, b, t) {
  const A = hex(a), B = hex(b);
  return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(',')})`;
}
export function solarColors(hours) {
  let i = 0;
  while (i < SOLAR.length - 2 && SOLAR[i + 1][0] <= hours) i++;
  const [h0, ...c0] = SOLAR[i];
  const [h1, ...c1] = SOLAR[i + 1];
  const t = (hours - h0) / (h1 - h0);
  return c0.map((c, k) => mix(c, c1[k], t));
}

// ---- Rolling digits -------------------------------------------------------------------------
// Each digit sits in a window one line tall. Behind it is a two-row strip: [old, new].
// Changing a digit slides the strip up by one row on the "snappy" spring, so the old digit
// leaves upward while the new one arrives from below (only a transform animates). Any change
// works the same way, including wraps like 59 → 00.
class Digit {
  constructor(ch) {
    this.el = document.createElement('span');
    this.el.className = 'dg';
    this.el.innerHTML = '<span class="dg-sp">8</span><span class="dg-strip"><span></span><span></span></span>';
    this.strip = this.el.lastChild;
    this.ch = ch;
    this.rest();
  }
  rest() {
    this.strip.children[0].textContent = this.ch;
    this.strip.children[1].textContent = '';
    this.strip.style.transform = 'none';
  }
  to(ch) {
    if (ch === this.ch) return;
    const old = this.ch;
    this.ch = ch;
    this.anim?.cancel();
    this.strip.children[0].textContent = old;
    this.strip.children[1].textContent = ch;
    this.anim = run(this.strip, (p) => ({ transform: `translateY(calc(${-p} * var(--rh, 1) * 1em))` }),
      SPRING.snappy, { from: 0, to: 1, commit: () => this.rest() });
  }
}

class Plain {
  constructor(ch) { this.el = document.createElement('span'); this.el.textContent = ch; }
  to(ch) { this.el.textContent = ch; }
}

class Roll {
  constructor(el) { this.el = el; this.text = null; this.cols = []; }
  set(text, animate) {
    if (text === this.text) return;
    const prev = this.text;
    this.text = text;
    if (!animate || prev === null || reduced() || prev.length !== text.length) return this.build(text);
    [...text].forEach((ch, i) => {
      const was = prev[i];
      if (ch === was) return;
      // A digit can only roll if it stays a digit; letters (AM → PM) just swap.
      if (/\d/.test(ch) && this.cols[i] instanceof Digit) this.cols[i].to(ch);
      else this.build(text);
    });
  }
  build(text) {
    this.cols.forEach((c) => c.anim?.cancel());
    this.el.textContent = '';
    this.cols = [...text].map((ch) => (/\d/.test(ch) ? new Digit(ch) : new Plain(ch)));
    this.cols.forEach((c) => this.el.appendChild(c.el));
  }
}

// Solar colours and the sun's path are written for a 6 AM sunrise and 6 PM sunset. With "My location"
// the real day is stretched or squeezed onto that same 6-18 range, so everything else just works.
export function solarHours(now) {
  const hours = now.getHours() + now.getMinutes() / 60;
  const t = settings.solarMode === 'location' && settings.loc ? sunTimes(now, settings.loc.lat, settings.loc.lon) : null;
  if (!t) return hours;
  const { sunrise: sr, sunset: ss } = t;
  if (hours >= sr && hours < ss) return 6 + (12 * (hours - sr)) / (ss - sr);
  const nightLen = 24 - (ss - sr);
  const since = hours >= ss ? hours - ss : hours + 24 - ss;
  return (18 + (12 * since) / nightLen) % 24;
}

export class Clock {
  constructor(el) {
    this.el = el;
    this.style = null;
    this.face = null;
  }

  // Swapping style crossfades the old face into the new one (opacity + a tiny scale).
  redraw() { this.lastMinute = null; this.tick(new Date(), true); }

  setStyle(style, animate = false) {
    if (!TEMPLATES[style]) style = 'digital';
    if (style === this.style) return;
    this.style = style;
    this.el.classList.add('clock');
    const old = this.face;
    const face = document.createElement('div');
    face.className = 'face';
    face.innerHTML = TEMPLATES[style]();
    this.el.appendChild(face);
    this.face = face;
    this.lastMinute = null;
    this.tick(new Date(), true);
    if (old && animate) {
      run(old, (p) => ({ opacity: Math.max(0, 1 - p * 1.3) }), SPRING.smooth, { commit: () => old.remove() });
      run(face, (p) => ({ opacity: Math.min(1, p * 1.3), transform: reduced() ? 'none' : `scale(${0.97 + 0.03 * p})` }), SPRING.smooth);
    } else {
      old?.remove();
    }
  }

  set(sel, text, animate = false) {
    const n = this.face.querySelector(sel);
    if (!n) return;
    if (n.hasAttribute('data-roll')) (n._roll ||= new Roll(n)).set(text, animate);
    else if (n.textContent !== text) n.textContent = text;
  }

  tick(now, force = false) {
    if (this.style === 'analog' || this.style === 'analog2') return this.tickAnalog(now);
    const key = now.getHours() * 60 + now.getMinutes();
    if (!force && key === this.lastMinute) return;
    const first = this.lastMinute === null;
    this.lastMinute = key;
    const animate = !first && !force;
    const { h, m, ap } = timeParts(now);
    switch (this.style) {
      case 'digital':
      case 'solar':
        this.set('.h', h, animate); this.set('.m', m, animate); this.set('.ap', ap); this.set('.c-date', fmtDate(now));
        if (this.style === 'solar') this.paintSolar(now);
        break;
      case 'bold':
        this.set('.h', h, animate); this.set('.m', m, animate);
        break;
      case 'minimal':
        this.set('.t', `${h}:${m}${ap ? ' ' + ap.toLowerCase() : ''}`, animate);
        this.set('.d', fmtDate(now));
        break;
      case 'bubble':
        this.bubble(h, m, animate);
        break;
      case 'standard':
        this.set('.t', `${h}:${m}`, animate);
        this.set('.ap', ap);
        this.set('.d', fmtShortDate(now));
        this.set('.tmp', tempText());
        break;
      case 'flip':
        this.flip('h', h, !animate);
        this.flip('m', m, !animate);
        this.set('.flip-ap', ap);
        break;
    }
  }

  // Bubble clock: each digit is its own span so a changed digit can pop on a spring.
  bubble(h, m, animate) {
    const root = this.face.querySelector('.c-bubble');
    const digits = [...h, ...m];
    if (root._n !== digits.length) {
      root._n = digits.length;
      root.innerHTML = digits.map((d, i) => `<span class="bd c${i % 2}">${d}</span>`
        + (i === h.length - 1 ? '<span class="bcolon"><i></i><i></i></span>' : '')).join('');
      return;
    }
    const spans = root.querySelectorAll('.bd');
    digits.forEach((d, i) => {
      if (spans[i].textContent === d) return;
      spans[i].textContent = d;
      if (animate && !reduced()) {
        run(spans[i], (p) => ({ transform: `scale(${p})`, opacity: Math.min(1, 0.4 + p * 0.6) }), { response: 0.5, damping: 0.62 }, { from: 0.82, to: 1 });
      }
    });
  }

  tickAnalog(now) {
    const s = now.getSeconds();
    const m = now.getMinutes() + s / 60;
    const h = (now.getHours() % 12) + m / 60;
    const rot = (sel, deg) => this.face.querySelector(sel)?.setAttribute('transform', `rotate(${deg.toFixed(2)})`);
    rot('.hand.h', h * 30);
    rot('.hand.m', m * 6);
    rot('.hand.s', s * 6);
  }

  flip(k, value, instant) {
    const card = this.face.querySelector(`.flip-card[data-k="${k}"]`);
    if (!card) return;
    const [top, bottom, flapTop, flapBottom] = card.querySelectorAll('span');
    const old = top.textContent;
    if (instant || reduced() || !old || old === value) {
      top.textContent = bottom.textContent = value;
      return;
    }
    // Top half shows the new value under a flap with the old one; the flap falls and reveals it.
    top.textContent = value;
    flapTop.textContent = old;
    flapBottom.textContent = value;
    bottom.textContent = old;
    card.classList.remove('flipping');
    void card.offsetWidth;
    card.classList.add('flipping');
    clearTimeout(card._t);
    card._t = setTimeout(() => {
      bottom.textContent = value;
      card.classList.remove('flipping');
    }, 600);
  }

  paintSolar(now) {
    const hours = solarHours(now);
    const [sun1, sun2, sky] = solarColors(hours);
    const root = this.face.querySelector('.c-solar');
    root.style.setProperty('--sun1', sun1);
    root.style.setProperty('--sun2', sun2);
    root.style.setProperty('--sky', sky);
    // Day arc: 6 AM–6 PM by default, or your real sunrise/sunset when "My location" is on.
    const day = hours >= 6 && hours < 18;
    const p = day ? (hours - 6) / 12 : ((hours + 6) % 24) / 12;
    const x = 12 + 76 * p;
    const y = day ? 82 - 40 * Math.sin(Math.PI * p) : 92 - 12 * Math.sin(Math.PI * p);
    const glow = root.querySelector('.glow');
    // Moved with transform (not left/top) so it stays on the compositor. The glow is 110cqh wide.
    glow.style.transform = `translate(calc(${x}cqw - 55cqh), calc(${y}cqh - 55cqh))`;
    glow.style.opacity = day ? '0.7' : '0.45';
  }
}
