// Motion system: one spring model for every animation in the app.
//
// Apple describes springs with two numbers (SwiftUI `.spring(response:dampingFraction:)`):
//   response : how long one "bounce cycle" would take, in seconds. Smaller = snappier.
//   damping  : 1 = no overshoot (critically damped). Below 1 it overshoots and wobbles.
//
// How it runs: I solve the spring equation for position over time, sample it, and give
// the samples to the Web Animations API as keyframes with a linear easing. The browser
// then plays them on the GPU compositor, so only `transform` and `opacity` change and
// the main thread can be busy without making the animation stutter.

const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
/** True when iOS "Reduce Motion" is on. Checked on every animation, so toggling it works live. */
export const reduced = () => mq.matches;

export const SPRING = {
  smooth: { response: 0.5, damping: 1 },       // sheets and menus: glides in, never bounces
  snappy: { response: 0.4, damping: 0.86 },    // widgets, rows, toasts: a hint of life
  bouncy: { response: 0.55, damping: 0.7 },    // alerts arriving: friendly overshoot
  page: { response: 0.4, damping: 1 },         // swipe between screens: critically damped, no wobble
};

// Position of a damped spring as displacement from its resting point.
//   x0 = starting displacement, v0 = starting velocity (units per second).
function displacement({ response, damping }, x0, v0) {
  const w = (2 * Math.PI) / response;            // natural frequency
  const z = Math.min(damping, 1);                // (over-damped springs aren't needed)
  if (z >= 1) return (t) => (x0 + (v0 + w * x0) * t) * Math.exp(-w * t);
  const wd = w * Math.sqrt(1 - z * z);           // damped frequency
  const b = (v0 + z * w * x0) / wd;
  return (t) => Math.exp(-z * w * t) * (x0 * Math.cos(wd * t) + b * Math.sin(wd * t));
}

const STEP = 1 / 90; // sample rate; the compositor interpolates between samples

/** Samples a spring from `from` to `to`. Returns { values, ms }. */
export function sample(cfg, from = 0, to = 1, velocity = 0) {
  const x = displacement(cfg, from - to, velocity);
  const w = (2 * Math.PI) / cfg.response;
  const scale = Math.max(Math.abs(from - to), Math.abs(velocity) / w, 1e-6);
  const values = [];
  let lastLoud = 0;
  const max = 240;
  for (let i = 0; i <= max; i++) {
    const t = i * STEP;
    const d = x(t);
    values.push(to + d);
    if (Math.abs(d) > 0.002 * scale) lastLoud = i;
  }
  const n = Math.max(2, Math.min(max, lastLoud + 2));
  const out = values.slice(0, n);
  out[n - 1] = to; // end exactly on target
  return { values: out, ms: (n - 1) * STEP * 1000 };
}

/**
 * Plays a spring on `el`. `frame(p)` turns the spring's position into a keyframe,
 * for example p => ({ transform: `translateY(${p}px)` }). Returns the Animation.
 * With Reduce Motion on, the spring is replaced by a short, non-bouncing ease.
 */
export function run(el, frame, cfg = SPRING.smooth, { from = 0, to = 1, velocity = 0, commit } = {}) {
  const c = reduced() ? { response: 0.2, damping: 1 } : cfg;
  const v = reduced() ? 0 : velocity;
  const { values, ms } = sample(c, from, to, v);
  const anim = el.animate(values.map(frame), { duration: ms, easing: 'linear', fill: 'both' });
  anim.finished
    .then(() => { commit?.(); anim.cancel(); })
    .catch(() => {}); // cancelled by a newer animation
  return anim;
}

const clamp01 = (p) => Math.min(1, Math.max(0, p));

/** Pop in (toast, alert card): fades up from slightly small and low. */
export function popIn(el, cfg = SPRING.snappy, { y = 14, scale = 0.94, base = '' } = {}) {
  if (reduced()) return run(el, (p) => ({ opacity: clamp01(p) }), cfg);
  return run(el, (p) => ({ opacity: clamp01(p * 1.4), transform: `${base} translateY(${(1 - p) * y}px) scale(${scale + (1 - scale) * p})` }), cfg);
}

export function popOut(el, { y = -8, base = '', commit } = {}) {
  return run(el, (p) => ({ opacity: clamp01(1 - p), transform: `${base} translateY(${p * y}px) scale(${1 - 0.03 * p})` }), { response: 0.25, damping: 1 }, { commit });
}

/** Presents a sheet: slides up and fades in; the dark scrim fades with it. */
export function sheetIn(scrim, sheet) {
  run(scrim, (p) => ({ opacity: clamp01(p) }), SPRING.smooth);
  if (reduced()) return run(sheet, (p) => ({ opacity: clamp01(p) }), SPRING.smooth);
  return run(sheet, (p) => ({ opacity: clamp01(p * 2), transform: `translateY(${(1 - p) * 70}px) scale(${0.96 + 0.04 * p})` }), SPRING.smooth);
}

export function sheetOut(scrim, sheet, commit) {
  const fast = { response: 0.3, damping: 1 };
  run(scrim, (p) => ({ opacity: clamp01(1 - p) }), fast);
  if (reduced()) return run(sheet, (p) => ({ opacity: clamp01(1 - p) }), fast, { commit });
  return run(sheet, (p) => ({ opacity: clamp01(1 - p * 1.2), transform: `translateY(${p * 60}px) scale(${1 - 0.03 * p})` }), fast, { commit });
}

/**
 * CSS can't solve springs, but it accepts `linear(...)` easing from Safari 17.2. I publish the
 * "snappy" spring as --spring so plain CSS transitions (switch knob, segmented thumb) match
 * the JS springs. Older iOS keeps the cubic-bezier fallback from app.css.
 */
export function publishCssSpring() {
  if (!(window.CSS && CSS.supports('transition-timing-function', 'linear(0, 1)'))) return;
  const { values, ms } = sample(SPRING.snappy, 0, 1, 0);
  const pts = values.filter((_, i) => i % 2 === 0 || i === values.length - 1).map((v) => +v.toFixed(4));
  const root = document.documentElement.style;
  root.setProperty('--spring', `linear(${pts.join(', ')})`);
  root.setProperty('--spring-dur', `${Math.round(ms)}ms`);
}
