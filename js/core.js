import { settings, saveSettingsSoon } from './store.js';
import { run, SPRING, popIn, popOut } from './motion.js';

const $ = (sel, root = document) => root.querySelector(sel);
const body = document.body;
const stage = $('#stage');
const track = $('#track');
const SCREENS = ['home', 'photos', 'clocks'];
export const stacks = {}; // name -> Stack (registered by main.js)
export const pageIndex = () => current;

/* ================= Screens ================= */

const screenWidgets = {}; // filled in by later stages: name -> () => [widget, ...]
let current = Math.min(Math.max(settings.page | 0, 0), SCREENS.length - 1);

const viewport = $('#viewport');
let trackX = 0;          // where the track rests, in px (0 = first screen)
let trackAnim = null;    // the spring currently moving the track, if any
const pageW = () => viewport.offsetWidth;

function setTrack(x) {
  trackX = x;
  track.style.transform = `translate3d(${x}px, 0, 0)`;
}
// While a spring is running, the real position lives in the compositor; read it back.
function liveTrackX() {
  return trackAnim ? new DOMMatrix(getComputedStyle(track).transform).m41 : trackX;
}
function stopTrack() {
  if (!trackAnim) return false;
  const x = liveTrackX();
  trackAnim.cancel();
  trackAnim = null;
  setTrack(x);
  return true;
}
function settleTrack(to, velocity = 0) {
  const from = liveTrackX();
  trackAnim?.cancel();
  trackAnim = null;
  if (Math.abs(from - to) < 0.5) return setTrack(to);
  trackAnim = run(track, (p) => ({ transform: `translate3d(${p}px, 0, 0)` }), SPRING.page,
    { from, to, velocity, commit: () => { trackAnim = null; setTrack(to); } });
}

let firstGo = true;
function go(index, { velocity = 0 } = {}) {
  index = Math.max(0, Math.min(SCREENS.length - 1, index));
  current = index;
  $('#dots').innerHTML = SCREENS.map((_, i) => `<i class="${i === index ? 'on' : ''}"></i>`).join('');
  settings.page = index;
  saveSettingsSoon();
  const to = -index * pageW();
  if (firstGo) { firstGo = false; setTrack(to); } else settleTrack(to, velocity);
  tickVisible(new Date(), true);
}

// Neighbouring screens get fresh data when a drag starts, so nothing stale slides into view.
function tickNeighbours() {
  const now = new Date();
  for (const i of [current - 1, current + 1]) {
    for (const w of (screenWidgets[SCREENS[i]]?.() || [])) w?.tick?.(now);
  }
}

window.addEventListener('resize', () => { stopTrack(); setTrack(-current * pageW()); });

function visibleWidgets() {
  return (screenWidgets[SCREENS[current]]?.() || []).filter(Boolean);
}

function tickVisible(now, force = false) {
  for (const w of visibleWidgets()) w.tick?.(now, force);
}

/* ================= Toasts & notices ================= */

let toastTimer;
export function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  const wasShown = el.classList.contains('show');
  el.classList.add('show');
  if (!wasShown) popIn(el, SPRING.snappy, { y: -14, base: 'translateX(-50%)' });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    popOut(el, { y: -8, base: 'translateX(-50%)', commit: () => el.classList.remove('show') });
  }, ms);
}

let noticeTimer;
function setNotice(msg) {
  const el = $('#notice');
  clearTimeout(noticeTimer);
  if (!msg) {
    el.classList.remove('show', 'has');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.add('show', 'has');
  // Stay up for 20 s, then only reappear while the buttons are showing (tap the screen).
  noticeTimer = setTimeout(() => el.classList.remove('show'), 20000);
}

/* ================= Wake lock ================= */

const lock = { sentinel: null, wanted: true, status: 'Not requested yet', lastTry: 0, retryOnRelease: true };

export function lockStatus() { return lock.status; }

export async function requestWakeLock() {
  if (!lock.wanted || document.visibilityState !== 'visible' || lock.sentinel) return;
  lock.lastTry = Date.now();
  if (!('wakeLock' in navigator)) {
    lock.status = 'This browser can’t keep the screen on (needs iOS 16.4 or later).';
    setNotice('Can’t keep the screen on: this iOS version doesn’t support it. Update iOS, or set Auto-Lock to Never in Settings › Display & Brightness.');
    return;
  }
  try {
    const s = await navigator.wakeLock.request('screen');
    lock.sentinel = s;
    lock.status = 'Keeping the screen on.';
    setNotice('');
    s.addEventListener('release', () => {
      lock.sentinel = null;
      if (!lock.wanted) return;
      lock.status = 'The system released the screen lock.';
      // iOS can drop the lock on its own (for example when Low Power Mode turns on). Try once more.
      if (document.visibilityState === 'visible') setTimeout(requestWakeLock, 3000);
    });
  } catch (err) {
    lock.sentinel = null;
    lock.status = `Couldn’t keep the screen on (${err.name}).`;
    setNotice('Couldn’t keep the screen on. If Low Power Mode is on, turn it off (or plug in). Tap the screen to try again.');
  }
}

export async function releaseWakeLock() {
  lock.wanted = false;
  const s = lock.sentinel;
  lock.sentinel = null;
  lock.status = 'Sleeping: the phone is allowed to auto-lock.';
  try { await s?.release(); } catch { /* already released */ }
}

export function wantWakeLock() {
  lock.wanted = true;
  requestWakeLock();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    hooks.onVisible.forEach((f) => f());
    requestWakeLock();
    tickVisible(new Date(), true);
  }
});

/* ================= Show/hide buttons ================= */

let uiTimer;
let uiWasVisible = false;
function pokeUI() {
  body.classList.add('ui');
  clearTimeout(uiTimer);
  uiTimer = setTimeout(() => body.classList.remove('ui'), 5000);
}

/* ================= Gestures ================= */

export const hooks = { onTouch: [], onVisible: [], onVertical: null, onLongPress: null, onAction: {} };
let gesture = null;
let lastX = 0;
let suppressClicksUntil = 0;
const modal = $('#modal');
const modalOpen = () => !modal.hidden;

document.addEventListener('pointerdown', () => {
  uiWasVisible = body.classList.contains('ui');
  pokeUI();
  hooks.onTouch.forEach((f) => f());
  if (lock.wanted && !lock.sentinel && Date.now() - lock.lastTry > 3000) requestWakeLock();
}, true);

// Rubber band: past the first/last screen the page resists, like iOS scroll views (Apple's formula).
function rubber(x) {
  const min = -(SCREENS.length - 1) * pageW();
  const d = pageW();
  const band = (over) => (1 - 1 / ((over * 0.55) / d + 1)) * d;
  if (x > 0) return band(x);
  if (x < min) return min - band(min - x);
  return x;
}

function fingerVelocity(samples) {
  const last = samples.at(-1);
  const first = samples.find((p) => last.t - p.t <= 100) || samples[0];
  const dt = last.t - first.t;
  return dt < 8 ? 0 : ((last.x - first.x) / dt) * 1000; // px per second
}

$('#app').addEventListener('pointerdown', (e) => {
  if (modalOpen() || !e.isPrimary) return;
  if (gesture) { // the last touch never reported its end (an iOS interruption): finish it cleanly
    const old = gesture;
    gesture = null;
    clearTimeout(old.timer);
    settleTrack(-current * pageW());
    old.stack?.go(old.stack.index);
  }
  const grabbed = stopTrack(); // catching a moving page with your finger
  const stack = stacks[e.target.closest?.('[data-stack]')?.dataset.stack];
  const stackGrabbed = !!stack?.grab();
  lastX = e.clientX;
  gesture = {
    id: e.pointerId, x: e.clientX, y: e.clientY, axis: null, moved: false, long: false, trackGrabbed: grabbed, stackGrabbed, stack,
    base: trackX, stackBase: stack ? stack.y : 0, ysamples: [{ t: e.timeStamp, x: e.clientY }],
    samples: [{ t: e.timeStamp, x: e.clientX }],
    timer: setTimeout(() => {
      if (gesture && !gesture.moved) {
        gesture.long = true;
        suppressClicksUntil = Date.now() + 700;
        hooks.onLongPress?.();
      }
    }, 600),
  };
});

$('#app').addEventListener('pointermove', (e) => {
  const g = gesture;
  if (!g || e.pointerId !== g.id) return;
  const dx = e.clientX - g.x;
  const dy = e.clientY - g.y;
  if (!g.axis && Math.hypot(dx, dy) > 10) {
    g.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    g.moved = true;
    clearTimeout(g.timer);
    if (g.axis === 'x') tickNeighbours();
    else g.stack?.prepare();
  }
  if (g.axis === 'y' && g.stack) {
    g.stack.drag(dy, g.stackBase);
    g.ysamples.push({ t: e.timeStamp, x: e.clientY });
    if (g.ysamples.length > 12) g.ysamples.shift();
  }
  if (g.axis === 'x') {
    setTrack(rubber(g.base + dx));
    g.samples.push({ t: e.timeStamp, x: e.clientX });
    if (g.samples.length > 12) g.samples.shift();
  }
});

function endGesture(e, cancelled) {
  const g = gesture;
  if (!g || e.pointerId !== g.id) return;
  gesture = null;
  clearTimeout(g.timer);
  if (g.long) return;
  if (g.moved) suppressClicksUntil = Date.now() + 350;
  if (g.axis === 'x') {
    if (cancelled) return go(current);
    const v = fingerVelocity(g.samples);
    const W = pageW();
    // A quick flick pages on speed alone (like iOS); a slow drag pages only past the halfway point.
    let target = Math.abs(v) > 450 ? current + (v < 0 ? 1 : -1) : Math.round(-trackX / W);
    target = Math.max(current - 1, Math.min(current + 1, target));
    go(target, { velocity: v });
  } else if (g.axis === 'y') {
    g.stack?.release(cancelled ? 0 : fingerVelocity(g.ysamples));
  } else {
    // A tap caught a page or stack mid-flight: let it finish.
    if (g.trackGrabbed) settleTrack(-current * pageW());
    if (g.stackGrabbed) g.stack.go(g.stack.index);
  }
}
// Safety net: whatever happens during a swipe, a moment later everything must be resting exactly on a page.
let snapTimer;
export function snapCheck(delay = 1200) {
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => {
    if (gesture) return;
    const stalled = (a) => a && a.playState !== 'running';
    if (stalled(trackAnim)) { trackAnim.cancel(); trackAnim = null; }
    const real = new DOMMatrix(getComputedStyle(track).transform).m41; // measure the screen, not our bookkeeping
    if (!trackAnim && Math.abs(real + current * pageW()) > 0.5) setTrack(-current * pageW());
    for (const st of Object.values(stacks)) {
      if (stalled(st.anim)) { st.anim.cancel(); st.anim = null; }
      if (!st.anim && Math.abs(st.measure() + st.index * st.h) > 0.5) st.place();
    }
  }, delay);
}
const endAndSnap = (e, c) => { endGesture(e, c); snapCheck(); };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') snapCheck(0); });
window.addEventListener('pageshow', () => snapCheck(0));
$('#app').addEventListener('pointerup', (e) => endAndSnap(e, false));
$('#app').addEventListener('pointercancel', (e) => endAndSnap(e, true));
document.addEventListener('contextmenu', (e) => e.preventDefault());

// Taps on [data-act] elements. Outside a sheet, the first tap only reveals the buttons.
document.addEventListener('click', (e) => {
  if (Date.now() < suppressClicksUntil) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  hooks.onAction[el.dataset.act]?.(el, e);
}, true);

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, select, textarea')) return;
  if (modalOpen()) {
    if (e.key === 'Escape') hooks.onAction.close?.();
    return;
  }
  if (e.key === 'ArrowRight') go(current + 1);
  else if (e.key === 'ArrowLeft') go(current - 1);
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    // Arrow keys (for testing on a computer) move the stack under the pointer, else the first one.
    const els = [...document.querySelectorAll('.screen')[current].querySelectorAll('[data-stack]')];
    const el = els.find((n) => { const r = n.getBoundingClientRect(); return lastX >= r.left && lastX <= r.right; }) || els[0];
    stacks[el?.dataset.stack]?.step(e.key === 'ArrowUp' ? 1 : -1);
  }
  else if (e.key === 's') hooks.onLongPress?.();
});

/* ================= Clock loop ================= */

export const state = { paused: false }; // true while asleep: stop redrawing to save battery
export const minuteHooks = [];
export const secondHooks = [];
let lastMinute = -1;
function loop() {
  if (document.visibilityState === 'visible') {
    const now = new Date();
    secondHooks.forEach((f) => f(now));
    if (now.getMinutes() !== lastMinute) {
      lastMinute = now.getMinutes();
      minuteHooks.forEach((f) => f(now));
    }
    if (!state.paused) tickVisible(now);
  }
  setTimeout(loop, 1000 - (Date.now() % 1000) + 10);
}

/* ================= Start ================= */

export function start() {
  go(current);
  pokeUI();
  requestWakeLock();
  loop();
  // Skipped on a local test server (cache-first would hide edits) unless the URL has ?sw.
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !location.search.includes('sw');
  if (!local && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW failed', err));
}

export { screenWidgets, go, SCREENS, modal, $, tickVisible };

