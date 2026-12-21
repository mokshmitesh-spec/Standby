import { settings, saveSettings, data, saveEvents, saveTasks, uid } from './store.js';
import {
  start, screenWidgets, stacks, pageIndex, hooks, toast, $, modal, tickVisible, secondHooks, minuteHooks,
  state as coreState, wantWakeLock, releaseWakeLock, lockStatus,
} from './core.js';
import { STYLES, FONTS, use12h } from './clocks.js';
import { parseICSAll, dateStr, parseLocalDate, pad, addDays } from './ics.js';
import {
  loadPhotoIds, listThumbs, addPhoto, deletePhoto, clearPhotos, shrinkImage, photoState,
} from './db.js';
import {
  ClockWidget, MonthWidget, TasksWidget, Slideshow, DateWidget, UpcomingWidget, WeatherWidget, StocksWidget, esc,
} from './widgets.js';
import { Stack } from './stack.js';
import { linkState, onLinks, refreshLinks, addLink, removeLink, setLinkOn, validLink } from './links.js';
import { weather, onWeather, refreshWeather, searchCities } from './weather.js';
import { sheetIn, sheetOut, publishCssSpring } from './motion.js';
import { sunTimes } from './sun.js';
import { icon, tile, group, row, toggle, segmented, picker, swatches, slider, navBar } from './ui.js';

const root = document.documentElement;

// Pick black or white text for the accent colour (WCAG relative luminance), like iOS does for prominent buttons.
function accentParts(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return { fill: `rgba(${r}, ${g}, ${b}, .18)`, on: lum > 0.28 ? '#000' : '#fff' };
}

export function applyTheme() {
  const a = accentParts(settings.accentColor);
  root.style.setProperty('--accent-fill', a.fill);
  root.style.setProperty('--on-accent', a.on);
  root.style.setProperty('--clock-color', settings.clockColor);
  root.style.setProperty('--accent', settings.accentColor);
  root.style.setProperty('--clock-font', (FONTS[settings.font] || FONTS.system)[1]);
  root.style.setProperty('--brightness-dim', String(1 - settings.brightness / 100));
}

/* ================= Pages and Smart Stacks ================= */
// Page 1: two stacks side by side. Page 2: photos. Page 3: full-screen clocks (also a stack).

const stackLeft = new Stack($('#stack-left'), 'left', [
  { id: 'analog', label: 'Analog clock', make: (el) => new ClockWidget(el, 'analog') },
  { id: 'date', label: 'Date', make: (el) => new DateWidget(el) },
  { id: 'stocks', label: 'Stocks', make: (el) => new StocksWidget(el) },
  { id: 'analog2', label: 'Analog clock 2', make: (el) => new ClockWidget(el, 'analog2') },
]);
const stackRight = new Stack($('#stack-right'), 'right', [
  { id: 'tasks', label: 'Tasks', make: (el) => new TasksWidget(el) },
  { id: 'month', label: 'Calendar', make: (el) => new MonthWidget(el, { selectable: true, pick: false }) },
  { id: 'weather', label: 'Weather', make: (el) => new WeatherWidget(el) },
  { id: 'upcoming', label: 'Upcoming events', make: (el) => new UpcomingWidget(el) },
]);
function clockItems() {
  const items = [
    { id: 'bubble', label: 'Bubble clock', make: (el) => new ClockWidget(el, 'bubble') },
    { id: 'standard', label: 'Standard clock', make: (el) => new ClockWidget(el, 'standard') },
  ];
  if (settings.moreClocks) for (const [id, label] of STYLES) items.push({ id, label, make: (el) => new ClockWidget(el, id) });
  return items;
}
const stackClocks = new Stack($('#stack-clocks'), 'clocks', clockItems());
Object.assign(stacks, { left: stackLeft, right: stackRight, clocks: stackClocks });

const W = {
  get tasks() { return stackRight.item('tasks'); },
  get month() { return stackRight.item('month'); },
  photos: new Slideshow($('#w-photos')),
};

screenWidgets.home = () => [stackLeft.cur(), stackRight.cur()];
screenWidgets.photos = () => [W.photos];
screenWidgets.clocks = () => [stackClocks.cur()];

export function refreshAll() {
  [stackLeft, stackRight, stackClocks].forEach((st) => st.refresh());
  W.photos.refresh();
}

// Weather: fetch when stale, and redraw the cards that show it when it arrives.
onWeather(() => {
  stackRight.item('weather')?.refresh();
  stackClocks.refresh();
});
minuteHooks.push(() => { refreshWeather(); refreshLinks(); });
hooks.onVisible.push(() => { refreshWeather(); refreshLinks(); });
onLinks(() => {
  if ($('#connSheet') && !$('#linkSheet')) $('#connSheet').outerHTML = connectionsHTML();
});

/* ================= Sheets ================= */

const scrim = $('#scrim');
let afterClose = null;
let closing = false;
export function openModal(html, onClose = null) {
  const wasOpen = !modal.hidden && !closing;
  const prevClose = afterClose;
  modal.getAnimations?.({ subtree: true }).forEach((a) => a.cancel());
  scrim.getAnimations?.().forEach((a) => a.cancel());
  closing = false;
  modal.innerHTML = html;
  modal.hidden = false;
  scrim.hidden = false;
  afterClose = onClose;
  prevClose?.(); // a sheet that was open (Settings) is being replaced: let it clean up
  if (!wasOpen) sheetIn(scrim, modal.firstElementChild);
}
export function closeModal() {
  if (modal.hidden || closing) return;
  closing = true;
  sheetOut(scrim, modal.firstElementChild, () => {
    if (!closing) return; // reopened while closing
    closing = false;
    modal.hidden = true;
    scrim.hidden = true;
    modal.innerHTML = '';
    const f = afterClose;
    afterClose = null;
    f?.();
  });
}
hooks.onAction.close = closeModal;
modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeModal(); });

/* ================= Calendar: pick a day, add/edit events, import ================= */

let pickTimer;

// Browsing to another month returns to this month after 30 s with no further taps.
function holdMonthView() {
  clearTimeout(pickTimer);
  pickTimer = setTimeout(() => {
    W.month.offset = 0;
    W.month.refresh();
  }, 30000);
}
for (const [act, dir] of [['month-prev', -1], ['month-next', 1]]) {
  hooks.onAction[act] = () => {
    W.month.offset += dir;
    W.month.refresh();
    holdMonthView();
  };
}

const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function eventForm(ev) {
  const now = new Date();
  let date = dateStr(now);
  let startT = `${pad((now.getHours() + 1) % 24)}:00`;
  let endT = `${pad((now.getHours() + 2) % 24)}:00`;
  let allDay = false;
  if (ev) {
    allDay = ev.allDay;
    if (allDay) date = ev.start;
    else {
      const s = new Date(ev.start), e = new Date(ev.end);
      date = dateStr(s); startT = hm(s); endT = hm(e);
    }
  }
  const note = [ev?.rrule && 'Repeating event from an imported calendar. Changes apply to every occurrence.',
    ev?.source === 'ics' && 'Importing the same file again replaces your changes.'].filter(Boolean).join(' ');
  return `<form class="sheet" id="eventForm" autocomplete="off">
    ${navBar(ev ? 'Edit Event' : 'New Event',
      '<button type="button" class="btn plain" data-act="close">Cancel</button>',
      '<button type="submit" class="btn plain bold">Save</button>')}
    ${group('', row({ label: '', control: '' }).replace(/<span class="rl"><\/span>/, `<input type="text" name="title" maxlength="200" required placeholder="Title" value="${esc(ev?.title || '')}">`))}
    ${group('', [
      row({ label: 'All-day', control: `<label class="switch"><input type="checkbox" name="allDay" ${allDay ? 'checked' : ''}><span></span></label>` }),
      row({ label: 'Date', control: `<input type="date" name="date" required value="${date}">` }),
      row({ label: 'Starts', cls: 'timed', control: `<input type="time" name="start" value="${startT}">` }),
      row({ label: 'Ends', cls: 'timed', control: `<input type="time" name="end" value="${endT}">` }),
    ].join(''), note)}
    ${ev ? group('', row({ label: 'Delete Event', cls: 'destructive tap', act: 'delete-event', data: `data-id="${esc(ev.id)}"` })) : ''}
  </form>`;
}

function openEvent(ev) {
  openModal(eventForm(ev));
  const form = $('#eventForm');
  form.allDay.addEventListener('change', () => { form.querySelectorAll('.timed').forEach((r) => { r.hidden = form.allDay.checked; }); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = form.title.value.trim();
    if (!title || !form.date.value) return;
    const next = { ...(ev || { id: uid(), source: 'manual' }), title, allDay: form.allDay.checked };
    if (next.allDay) {
      // Keep the length of multi-day all-day events.
      const span = ev?.allDay ? Math.max(1, Math.round((parseLocalDate(ev.end) - parseLocalDate(ev.start)) / 86400000)) : 1;
      next.start = form.date.value;
      next.end = dateStr(addDays(parseLocalDate(form.date.value), span));
    } else {
      const [sh, sm] = (form.start.value || '09:00').split(':').map(Number);
      const [eh, em] = (form.end.value || form.start.value || '10:00').split(':').map(Number);
      const s = parseLocalDate(form.date.value); s.setHours(sh, sm);
      const e2 = parseLocalDate(form.date.value); e2.setHours(eh, em);
      if (e2 < s) e2.setDate(e2.getDate() + 1); // ends after midnight
      next.start = +s;
      next.end = +e2;
    }
    if (ev) data.events[data.events.findIndex((x) => x.id === ev.id)] = next;
    else data.events.push(next);
    if (!saveEvents()) toast('Couldn’t save: the phone’s storage for this app is full.');
    closeModal();
    refreshAll();
  });
  if (!ev) form.title.focus();
}

hooks.onAction['add-event'] = () => openEvent(null);
hooks.onAction['edit-event'] = (el) => {
  const ev = data.events.find((x) => x.id === el.dataset.id);
  if (ev?.source?.startsWith('link:')) return toast('This comes from a calendar link. Change it in the original calendar.', 3500);
  if (ev) openEvent(ev);
};
hooks.onAction['delete-event'] = (el) => {
  const ev = data.events.find((x) => x.id === el.dataset.id);
  if (!ev || !confirm(`Delete “${ev.title}”${ev.rrule ? ' and all its repeats' : ''}?`)) return;
  data.events = data.events.filter((x) => x.id !== ev.id);
  saveEvents();
  closeModal();
  refreshAll();
};

const icsInput = $('#icsInput');
hooks.onAction['import-ics'] = () => { icsInput.value = ''; icsInput.click(); };
icsInput.addEventListener('change', async () => {
  const file = icsInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const { events: incoming, todos } = parseICSAll(text);
    if (!incoming.length && !todos.length) {
      toast('No events or tasks found in that file.');
      return;
    }
    const key = (e) => (e.uid ? `${e.uid}|${e.recurrenceId ?? ''}` : `${e.title}|${e.start}`);
    const keys = new Set(incoming.map(key));
    const before = data.events.length;
    data.events = data.events.filter((e) => e.source !== 'ics' || !keys.has(key(e)));
    const replaced = before - data.events.length;
    data.events.push(...incoming);
    // To-dos: the same UID updates the task you imported earlier instead of duplicating it.
    const tuids = new Set(todos.map((t) => t.uid).filter(Boolean));
    const tBefore = data.tasks.length;
    data.tasks = data.tasks.filter((t) => t.source !== 'ics' || !tuids.has(t.uid));
    const tReplaced = tBefore - data.tasks.length;
    data.tasks.push(...todos);
    if (!saveEvents() || !saveTasks()) {
      toast('That file is too big to store on this phone.');
      return;
    }
    refreshAll();
    const parts = [];
    if (incoming.length) parts.push(`${incoming.length} event${incoming.length === 1 ? '' : 's'}`);
    if (todos.length) parts.push(`${todos.length} task${todos.length === 1 ? '' : 's'}`);
    toast(`Imported ${parts.join(' and ')}${replaced + tReplaced ? ` (${replaced + tReplaced} updated)` : ''}.`, 3500);
  } catch (err) {
    console.error(err);
    toast('Couldn’t read that file. Is it an .ics calendar?');
  }
});

/* ================= Tasks ================= */

function taskForm(t) {
  return `<form class="sheet" id="taskForm" autocomplete="off">
    ${navBar(t ? 'Edit Task' : 'New Task',
      '<button type="button" class="btn plain" data-act="close">Cancel</button>',
      '<button type="submit" class="btn plain bold">Save</button>')}
    ${group('', row({}).replace(/<span class="rl"><\/span>/, `<input type="text" name="title" maxlength="200" required placeholder="Title" value="${esc(t?.title || '')}">`))}
    ${group('', [
      row({ label: 'Due date', control: `<input type="date" name="due" value="${t?.due || ''}">` }),
      row({ label: 'Time', control: `<input type="time" name="time" value="${t?.time || ''}">` }),
    ].join(''), 'Leave the time empty for “by end of day”. Leave both empty for no deadline.')}
    ${t ? group('', row({ label: 'Delete Task', cls: 'destructive tap', act: 'delete-task', data: `data-id="${esc(t.id)}"` })) : ''}
  </form>`;
}

function openTask(t) {
  openModal(taskForm(t));
  const form = $('#taskForm');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = form.title.value.trim();
    if (!title) return;
    const due = form.due.value || null;
    const next = { ...(t || { id: uid(), created: Date.now(), done: false }), title, due, time: due ? form.time.value || null : null };
    if (t) data.tasks[data.tasks.findIndex((x) => x.id === t.id)] = next;
    else data.tasks.push(next);
    if (!saveTasks()) toast('Couldn’t save: storage is full.');
    closeModal();
    refreshAll();
  });
  if (!t) form.title.focus();
}

hooks.onAction['add-task'] = () => openTask(null);
hooks.onAction['edit-task'] = (el) => {
  const t = data.tasks.find((x) => x.id === el.dataset.id);
  if (t) openTask(t);
};
hooks.onAction['toggle-task'] = (el) => {
  const t = data.tasks.find((x) => x.id === el.dataset.id);
  if (!t) return;
  t.done = !t.done;
  t.doneAt = t.done ? Date.now() : null;
  saveTasks();
  if (W.tasks) W.tasks.motion = { flip: true, pop: t.id };
  refreshAll();
};
hooks.onAction['delete-task'] = (el) => {
  const t = data.tasks.find((x) => x.id === el.dataset.id);
  if (!t || !confirm(`Delete “${t.title}”?`)) return;
  data.tasks = data.tasks.filter((x) => x.id !== t.id);
  saveTasks();
  closeModal();
  refreshAll();
};
hooks.onAction['clear-done'] = () => {
  const n = data.tasks.filter((t) => t.done).length;
  if (!n) return toast('No finished tasks to clear.');
  if (!confirm(`Remove ${n} finished task${n === 1 ? '' : 's'}?`)) return;
  data.tasks = data.tasks.filter((t) => !t.done);
  saveTasks();
  refreshAll();
};

/* ================= Burn-in protection ================= */
// Every 2 minutes: fade out, nudge everything ~4 px, fade back in.
// Every 5 minutes: same fade, but a bigger layout move (up to 14 px) and a slight size change.

const stage = $('#stage');
const burn = { shift: { x: 0, y: 0 }, layout: { x: 0, y: 0, s: 1 }, step: 0, lastShift: Date.now(), lastLayout: Date.now() };

function placeStage() {
  const { shift, layout } = burn;
  stage.style.transform = `translate(${layout.x + shift.x}px, ${layout.y + shift.y}px) scale(${layout.s})`;
}
function nextShift() {
  burn.step = (burn.step + 3) % 8; // walks all 8 compass points without repeating soon
  const a = (burn.step * Math.PI) / 4;
  return { x: Math.round(Math.cos(a) * 4), y: Math.round(Math.sin(a) * 4) };
}
function nextLayout() {
  const old = burn.layout;
  let n;
  do {
    n = { x: Math.round(Math.random() * 28 - 14), y: Math.round(Math.random() * 16 - 8), s: [1, 0.985, 0.97][Math.floor(Math.random() * 3)] };
  } while (Math.hypot(n.x - old.x, n.y - old.y) < 6);
  return n;
}
function fadeMove(update) {
  stage.classList.add('shift-fade');
  setTimeout(() => {
    update();
    placeStage();
    stage.classList.remove('shift-fade');
  }, 850);
}
secondHooks.push((now) => {
  if (sleep.state === 'asleep') return;
  const t = +now;
  if (t - burn.lastLayout >= 5 * 60e3) {
    burn.lastLayout = burn.lastShift = t;
    fadeMove(() => { burn.layout = nextLayout(); burn.shift = nextShift(); });
  } else if (t - burn.lastShift >= 2 * 60e3) {
    burn.lastShift = t;
    fadeMove(() => { burn.shift = nextShift(); });
  }
});

/* ================= Night mode ================= */

const toMinutes = (s) => {
  const [h, m] = String(s).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
export function isNight(now = new Date()) {
  if (settings.nightMode === 'on') return true;
  if (settings.nightMode === 'off') return false;
  const m = now.getHours() * 60 + now.getMinutes();
  const s = toMinutes(settings.nightStart), e = toMinutes(settings.nightEnd);
  if (s === e) return false;
  return s < e ? m >= s && m < e : m >= s || m < e;
}
function applyNight(now = new Date()) {
  document.body.classList.toggle('night', isNight(now));
}
minuteHooks.push(applyNight);

/* ================= Sleep timer ================= */

const fadeEl = $('#sleepFade');
const sleep = { deadline: 0, state: 'awake' }; // awake | fading | asleep

function restartSleep() {
  sleep.deadline = settings.sleepMinutes ? Date.now() + settings.sleepMinutes * 60e3 : 0;
  fadeEl.style.opacity = '0';
  if (sleep.state === 'asleep') {
    coreState.paused = false;
    wantWakeLock();
    tickVisible(new Date(), true);
  }
  sleep.state = 'awake';
}
secondHooks.push((now) => {
  if (!sleep.deadline) return;
  const left = sleep.deadline - now;
  if (left <= 0) {
    if (sleep.state !== 'asleep') {
      sleep.state = 'asleep';
      fadeEl.style.opacity = '1';
      coreState.paused = true;
      releaseWakeLock(); // the phone can now auto-lock on its normal schedule
    }
  } else if (left <= 60e3) {
    sleep.state = 'fading';
    fadeEl.style.opacity = (1 - left / 60e3).toFixed(3);
  }
});
// Any touch (including one during the fade) restarts the timer; so does coming back to the app.
hooks.onTouch.push(restartSleep);
hooks.onVisible.push(restartSleep);

/* ================= Settings (long press) ================= */

const SWATCHES = ['#e6e6e6', '#f3e2c4', '#ff9f0a', '#ff453a', '#ff375f', '#bf5af2', '#5e5ce6', '#64d2ff', '#30d158', '#ffd60a'];
const INTERVALS = [[10, '10 seconds'], [30, '30 seconds'], [60, '1 minute'], [300, '5 minutes'], [900, '15 minutes']];
let thumbUrls = [];

function settingsHTML() {
  const s = settings;
  const imported = data.events.filter((e) => e.source === 'ics').length + data.tasks.filter((t) => t.source === 'ics').length;
  const styles = STYLES.map(([v, l]) => [v, l]);
  const fonts = Object.entries(FONTS).map(([k, [label]]) => [k, label]);
  return `<div class="sheet settings" id="settingsSheet" role="dialog" aria-label="Settings">
    ${navBar('Settings', '', '<button type="button" class="btn plain bold" data-act="close">Done</button>')}
    <div class="groups">
      ${group('Appearance', [
        row({ tile: tile('sparkle', '#ff9f0a'), label: 'Accent', control: swatches('accentColor', SWATCHES, s.accentColor) }),
        row({ tile: tile('clock', '#636366'), label: 'More clock styles', control: toggle('moreClocks', s.moreClocks) }),
        row({ tile: tile('list', '#8e8e93'), label: 'Font', control: picker('font', fonts, s.font) }),
        row({ tile: tile('timer', '#ff9f0a'), label: 'Time format', control: picker('hourMode', [['auto', 'Automatic'], ['12', '12-hour'], ['24', '24-hour']], s.hourMode) }),
        row({ tile: tile('sunrise', '#ff9f0a'), label: 'Solar clock', control: picker('solarMode', [['fixed', '6 AM – 6 PM'], ['location', 'My location']], s.solarMode) }),
        row({ tile: tile('sun', '#0a84ff'), label: 'Numerals', control: swatches('clockColor', SWATCHES, s.clockColor) }),
      ].join(''), 'The accent colour is used for dates, today, buttons and highlights across the whole app. <span id="locStatus"></span>')}
      ${group('Sleep timer', row({ cls: 'block', label: segmented('sleepMinutes', [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '60 min'], [0, 'Off']], s.sleepMinutes) }),
        'After this long without a touch, the screen fades to black over the last minute, then the phone is allowed to auto-lock. Touch the screen to restart it.')}
      ${group('Night mode', [
        row({ cls: 'block', label: segmented('nightMode', [['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']], s.nightMode) }),
        row({ tile: tile('moon', '#5e5ce6'), label: 'From', control: `<input type="time" data-key="nightStart" value="${s.nightStart}">` }),
        row({ tile: tile('sunrise', '#ff9f0a'), label: 'To', control: `<input type="time" data-key="nightEnd" value="${s.nightEnd}">` }),
      ].join(''), '<span id="nightStatus"></span>')}
      ${group('Brightness', row({ cls: 'block', label: `<span style="display:flex;align-items:center;gap:12px">${icon('sun', 'sm')}${slider('brightness', 10, 100, 5, s.brightness)}<output id="brOut" style="min-width:3.2em;text-align:right;color:var(--label2)">${s.brightness}%</output></span>` }),
        'Dims the app with a black layer. Lower the phone’s own brightness too for the darkest screen.')}
      ${group('Photos', [
        row({ tile: tile('photo', '#30d158'), label: 'Change every', control: picker('photoInterval', INTERVALS, s.photoInterval) }),
        row({ label: 'Add Photos…', cls: 'accent tap', act: 'add-photos' }),
        photoState.ids.length ? row({ label: 'Remove All Photos', cls: 'destructive tap', act: 'clear-photos' }) : '',
        '<div class="thumbs" id="thumbs"></div>',
      ].join(''))}
      ${group('Weather', row({ tile: tile('sun', '#0a84ff'), label: 'City', control: esc(s.city ? s.city.name : 'Choose…') + icon('chevron-right', 'sm'), cls: 'tap', act: 'pick-city' }),
        'Temperatures are in °F, from Open-Meteo (no account or key). Only the city you pick is sent.')}
      ${group('Stocks', row({ tile: tile('list', '#30d158'), label: 'Tickers', control: `<input type="text" data-key="tickers" value="${esc(s.tickers)}" placeholder="AAPL, MSFT" autocapitalize="characters" autocomplete="off" spellcheck="false">` }),
        'Up to 8 symbols. Prices need a secure server connection that isn’t set up yet, so none are shown.')}
      ${group('Connections', row({ tile: tile('link', '#5e5ce6'), label: 'Connections', control: icon('chevron-right', 'sm'), cls: 'tap', act: 'open-connections' }),
        'Turn each source on or off and see what can really connect.')}
      ${group('Calendar', [
        row({ tile: tile('plus', '#ff453a'), label: 'Add Event', cls: 'tap', act: 'add-event' }),
        row({ tile: tile('import', '#ff453a'), label: 'Import .ics File', cls: 'tap', act: 'import-ics' }),
        imported ? row({ label: `Remove ${imported} Imported`, cls: 'destructive tap', act: 'clear-imported' }) : '',
      ].join(''), 'Imports are a one-time copy. Import the file again to pick up changes.')}
      ${group('Status', row({ cls: 'block', label: '<span id="lockStatus" class="sub" style="margin:0"></span>' }))}
    </div>
  </div>`;
}

function updateStatus() {
  const n = $('#nightStatus');
  if (n) n.textContent = isNight() ? 'Night mode is on now (dim red).' : 'Night mode is off right now.';
  const loc = $('#locStatus');
  if (loc) {
    const t = settings.solarMode === 'location' && settings.loc ? sunTimes(new Date(), settings.loc.lat, settings.loc.lon) : null;
    const f = (h) => new Date(2000, 0, 1, Math.floor(h), Math.round((h % 1) * 60)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: use12h() });
    loc.textContent = t ? `Today: sunrise ${f(t.sunrise)}, sunset ${f(t.sunset)}. Your location stays on this phone.` : '';
  }
  const l = $('#lockStatus');
  if (l) l.textContent = `Screen: ${lockStatus()} Photos: ${photoState.ids.length}. Events: ${data.events.length}. Tasks: ${data.tasks.length}.`;
}

async function renderThumbs() {
  const box = $('#thumbs');
  if (!box) return;
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls = [];
  const thumbs = (await listThumbs().catch(() => [])).sort((a, b) => (a.id < b.id ? -1 : 1));
  box.innerHTML = thumbs.map((t) => {
    const url = URL.createObjectURL(new Blob([t.buf], { type: t.type }));
    thumbUrls.push(url);
    return `<figure><img src="${url}" alt=""><button type="button" data-act="delete-photo" data-id="${esc(t.id)}" aria-label="Remove photo"><svg class="ic" aria-hidden="true"><use href="#i-xmark"/></svg></button></figure>`;
  }).join('') || '<p class="hint">No photos yet.</p>';
  updateStatus();
}

function openSettings() {
  openModal(settingsHTML(), () => {
    thumbUrls.forEach((u) => URL.revokeObjectURL(u));
    thumbUrls = [];
  });
  updateStatus();
  renderThumbs();
}
hooks.onLongPress = () => openPanel();

/* ================= Long-press panel =================
   One clean panel on a dimmed background, with a close button. It lists only what applies to the
   screen you are on: task buttons on Tasks, event buttons on Calendar and Upcoming events. */

const MODAL_ACTIONS = new Set(['add-task', 'add-event', 'pick-city', 'open-settings']);

function panelContext() {
  const page = pageIndex();
  const mk = (icn, color, label, run) => ({ icn, color, label, run });
  if (page === 1) return { title: 'Photos', items: [mk('photo', '#30d158', 'Add Photos…', 'add-photos')] };
  if (page === 2) return { title: 'Clocks', items: [] };
  const right = stackRight.entries[stackRight.index]?.id;
  if (right === 'tasks') {
    return { title: 'Tasks', items: [
      mk('plus', '#ff9f0a', 'New Task', 'add-task'),
      mk('check-circle', '#8e8e93', 'Clear Completed', 'clear-done'),
      mk('import', '#ff453a', 'Import .ics File', 'import-ics'),
    ] };
  }
  if (right === 'month') {
    return { title: 'Calendar', items: [
      mk('plus', '#ff453a', 'New Event', 'add-event'),
      mk('chevron-left', '#8e8e93', 'Previous Month', 'month-prev'),
      mk('chevron-right', '#8e8e93', 'Next Month', 'month-next'),
      mk('import', '#ff453a', 'Import .ics File', 'import-ics'),
    ] };
  }
  if (right === 'upcoming') {
    return { title: 'Events', items: [
      mk('plus', '#ff453a', 'New Event', 'add-event'),
      mk('import', '#ff453a', 'Import .ics File', 'import-ics'),
    ] };
  }
  if (right === 'weather') return { title: 'Weather', items: [mk('sun', '#0a84ff', 'Change City…', 'pick-city')] };
  return { title: 'Options', items: [] };
}

function openPanel() {
  const { title, items } = panelContext();
  const rows = items.map((it) => row({
    tile: tile(it.icn, it.color), label: esc(it.label), control: `<span class="chev">${icon('chevron-right', 'sm')}</span>`,
    cls: 'tap', act: 'panel', data: `data-run="${it.run}"`,
  })).join('');
  openModal(`<div class="sheet panel" id="panelSheet" role="dialog" aria-label="${esc(title)} actions">
    ${navBar(title, '', '<button type="button" class="closebtn" data-act="close" aria-label="Close">' + icon('xmark') + '</button>')}
    <div class="groups">
      ${rows ? group('', rows) : ''}
      ${group('', row({ tile: tile('gear', '#8e8e93'), label: 'Settings', control: `<span class="chev">${icon('chevron-right', 'sm')}</span>`, cls: 'tap', act: 'open-settings' }))}
    </div></div>`);
}
hooks.onAction.panel = (el) => {
  const run = el.dataset.run;
  // Buttons that open another sheet just replace this one. The rest close it first; a file picker
  // must be opened right here, inside the tap, or iOS blocks it.
  if (!MODAL_ACTIONS.has(run)) closeModal();
  hooks.onAction[run]?.(el);
};

// Location is asked for once, only when you choose "My location", and only used to compute
// sunrise and sunset on the phone. It is never sent anywhere.
function requestLocation() {
  const fallback = (msg) => {
    settings.solarMode = 'fixed';
    saveSettings();
    const sel = $('select[data-key="solarMode"]');
    if (sel) sel.value = 'fixed';
    refreshAll();
    updateStatus();
    toast(msg, 5000);
  };
  if (!navigator.geolocation) return fallback('This browser can’t share a location. Using fixed hours.');
  toast('Asking for your location…', 8000);
  navigator.geolocation.getCurrentPosition((pos) => {
    settings.loc = { lat: +pos.coords.latitude.toFixed(2), lon: +pos.coords.longitude.toFixed(2) };
    saveSettings();
    refreshAll();
    updateStatus();
    toast('The solar clock now follows your real sunrise and sunset.', 3500);
  }, (err) => {
    fallback(err.code === 1
      ? 'Location is turned off for Nightstand. Allow it in Settings › Privacy › Location Services. Using fixed hours.'
      : 'Couldn’t find your location. Using fixed hours.');
  }, { timeout: 15000, maximumAge: 86400e3 });
}

function setSetting(key, raw) {
  if (key.startsWith('link.')) {
    setLinkOn(key.slice(5), !!raw);
    if (raw) refreshLinks(true);
    return;
  }
  if (key.startsWith('conn.')) {
    settings.conn = { ...settings.conn, [key.slice(5)]: !!raw };
    saveSettings();
    refreshAll();
    if (key === 'conn.weather' && raw) refreshWeather(true);
    return;
  }
  settings[key] = ['sleepMinutes', 'brightness', 'photoInterval'].includes(key) ? Number(raw) : raw;
  saveSettings();
  switch (key) {
    case 'sleepMinutes': restartSleep(); break;
    case 'nightStart': case 'nightEnd': applyNight(); updateStatus(); break;
    case 'brightness': applyTheme(); $('#brOut').textContent = `${settings.brightness}%`; break;
    case 'clockStyle': refreshAll(); break;
    case 'moreClocks': stackClocks.setItems(clockItems()); break;
    case 'tickers': stackLeft.item('stocks')?.refresh(); break;
    case 'proxy': refreshLinks(true); break;
    case 'clockColor': case 'accentColor': case 'font': applyTheme(); break;
    case 'hourMode': refreshAll(); break;
    case 'nightMode': applyNight(); updateStatus(); break;
    case 'solarMode':
      if (raw === 'location' && !settings.loc) requestLocation();
      refreshAll();
      updateStatus();
      break;
    default: break;
  }
}

modal.addEventListener('click', (e) => {
  const b = e.target.closest('.seg button, .swatches button');
  if (!b || !$('#settingsSheet')) return;
  const grp = b.parentElement;
  setSetting(grp.dataset.key, b.dataset.v);
  if (grp.classList.contains('seg')) grp.style.setProperty('--i', [...grp.querySelectorAll('button')].indexOf(b));
  grp.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
});
modal.addEventListener('input', (e) => {
  const key = e.target.dataset?.key;
  if (!key || !$('#settingsSheet, #connSheet')) return;
  if (e.target.type === 'range') {
    const t = e.target;
    t.style.setProperty('--pct', ((t.value - t.min) / (t.max - t.min)) * 100 + '%');
  }
  setSetting(key, e.target.type === 'checkbox' ? e.target.checked : e.target.value);
  if (e.target.type === 'color') e.target.closest('.swatches').querySelectorAll('button').forEach((x) => x.classList.remove('on'));
});

hooks.onAction['clear-imported'] = () => {
  const n = data.events.filter((e) => e.source === 'ics').length + data.tasks.filter((t) => t.source === 'ics').length;
  if (!confirm(`Remove all ${n} imported events and tasks? Items you added by hand stay.`)) return;
  data.events = data.events.filter((e) => e.source !== 'ics');
  data.tasks = data.tasks.filter((t) => t.source !== 'ics');
  saveEvents();
  saveTasks();
  refreshAll();
  openSettings();
};

/* ---------- Photos ---------- */

const photoInput = $('#photoInput');
hooks.onAction['add-photos'] = () => { photoInput.value = ''; photoInput.click(); };
let photoSeq = 0;
photoInput.addEventListener('change', async () => {
  const files = [...(photoInput.files || [])];
  if (!files.length) return;
  let added = 0, failed = 0;
  for (const [i, file] of files.entries()) {
    toast(`Adding photo ${i + 1} of ${files.length}…`, 15000);
    try {
      const full = await shrinkImage(file, 2400, 0.85);
      const thumb = await shrinkImage(file, 320, 0.7);
      const id = Date.now().toString(36) + String(photoSeq++).padStart(4, '0');
      await addPhoto({ id, ...full, added: Date.now() }, { id, ...thumb });
      added++;
    } catch (err) {
      console.error(err);
      failed++;
      if (err?.name === 'QuotaExceededError') {
        toast('The phone’s storage for this app is full. Remove some photos first.', 5000);
        break;
      }
    }
  }
  toast(`Added ${added} photo${added === 1 ? '' : 's'}${failed ? `, ${failed} couldn’t be read` : ''}.`, 3500);
  renderThumbs();
});
hooks.onAction['delete-photo'] = async (el) => {
  await deletePhoto(el.dataset.id);
  renderThumbs();
};
hooks.onAction['clear-photos'] = async () => {
  if (!photoState.ids.length || !confirm(`Remove all ${photoState.ids.length} photos from this app? (They stay in your Photos library.)`)) return;
  await clearPhotos();
  renderThumbs();
};

/* ================= City picker and Connections ================= */

hooks.onAction['open-settings'] = () => openSettings();

let cityResults = [];
hooks.onAction['pick-city'] = () => {
  openModal(`<div class="sheet" id="citySheet" role="dialog" aria-label="City">
    ${navBar('City', '<button type="button" class="btn plain" data-act="open-settings">Back</button>', '<button type="button" class="btn plain bold" data-act="close">Done</button>')}
    <div class="groups">
      ${group('', row({ cls: 'block', label: '<input type="search" id="cityQ" placeholder="Search for a city" autocomplete="off" autocapitalize="words" spellcheck="false">' }), 'Type at least 2 letters. The search text is sent to Open-Meteo’s free city lookup.')}
      <div id="cityResults"></div>
    </div></div>`);
  setTimeout(() => $('#cityQ')?.focus(), 450);
};
let citySeq = 0;
let cityTimer;
modal.addEventListener('input', (e) => {
  if (e.target.id !== 'cityQ') return;
  clearTimeout(cityTimer);
  const q = e.target.value.trim();
  const box = $('#cityResults');
  if (q.length < 2) { box.innerHTML = ''; return; }
  cityTimer = setTimeout(async () => {
    const mine = ++citySeq;
    try {
      const res = await searchCities(q);
      if (mine !== citySeq || !$('#cityResults')) return;
      cityResults = res;
      $('#cityResults').innerHTML = res.length
        ? group('Results', res.map((c, i) => row({ label: esc(c.name), control: esc([c.admin, c.country].filter(Boolean).join(', ')), cls: 'tap', act: 'choose-city', data: `data-i="${i}"` })).join(''))
        : '<p class="gf" style="padding:0 16px">No matching city.</p>';
    } catch {
      if (mine === citySeq && $('#cityResults')) $('#cityResults').innerHTML = '<p class="gf" style="padding:0 16px">Couldn’t search. Check your connection.</p>';
    }
  }, 350);
});
hooks.onAction['choose-city'] = (el) => {
  const c = cityResults[Number(el.dataset.i)];
  if (!c) return;
  settings.city = { name: c.name, admin: c.admin, lat: +c.lat.toFixed(2), lon: +c.lon.toFixed(2) };
  saveSettings();
  refreshWeather(true);
  stackRight.item('weather')?.refresh();
  toast(`Weather: ${c.name}`, 1800);
  openSettings();
};

function connectionsHTML() {
  const c = settings.conn || {};
  const status = (t) => `<span>${t}</span>`;
  return `<div class="sheet" id="connSheet" role="dialog" aria-label="Connections">
    ${navBar('Connections', '<button type="button" class="btn plain" data-act="open-settings">Back</button>', '<button type="button" class="btn plain bold" data-act="close">Done</button>')}
    <div class="groups">
      ${group('Working now', [
        row({ tile: tile('sun', '#0a84ff'), label: 'Weather', control: toggle('conn.weather', c.weather !== false) }),
        row({ tile: tile('calendar', '#ff453a'), label: 'Calendar file (.ics)', control: status('Manual import') }),
      ].join(''), 'Weather comes from Open-Meteo and needs no account or key. Calendars are copied in by importing a file; they don’t update by themselves.')}
      ${group('Calendar links (update by themselves)', [
        ...(settings.links || []).map((l) => {
          const st = linkState[l.id] || {};
          const when = st.at ? new Date(st.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: use12h() }) : '';
          const text = !l.on ? 'Off'
            : st.status === 'ok' ? `${st.count} events · ${when}`
            : st.status === 'blocked' ? 'Blocked: needs a relay'
            : st.status === 'error' ? 'Couldn’t load'
            : 'Loading…';
          return row({ label: `${esc(l.name)}<span class="sub" style="display:block;margin:0">${esc(text)}</span>`,
            control: `<button type="button" class="btn plain" data-act="remove-link" data-id="${esc(l.id)}" aria-label="Remove ${esc(l.name)}">${icon('trash', 'sm')}</button>${toggle('link.' + l.id, l.on)}` });
        }),
        row({ tile: tile('plus', '#0a84ff'), label: 'Add Calendar Link…', cls: 'accent tap', act: 'add-link' }),
        row({ tile: tile('link', '#8e8e93'), label: 'Relay address', control: `<input type="text" data-key="proxy" value="${esc(settings.proxy || '')}" placeholder="Only if a link is blocked" autocapitalize="none" autocomplete="off" spellcheck="false">` }),
      ].join(''), 'Paste a published calendar address (iCloud “Public Calendar”, Deadline Flow, Google’s secret iCal address). It is re-read about every 15 minutes while the app is open. Addresses stay on this phone. Anyone who has a link can read that calendar, so keep them private. Apple’s links can’t be read by a web page directly and need a relay address.')}
      ${group('Needs a server (not set up yet)', [
        row({ tile: tile('list', '#30d158'), label: 'Stocks', control: toggle('conn.stocks', c.stocks !== false) }),
      ].join(''), 'Prices need a secret key that must never sit in this app’s code, so they need a small server function. Until then no prices are shown. Deadline Flow’s sign-in tasks aren’t connected either, but its calendar link above works.')}
      ${group('Can’t connect', row({ tile: tile('bell', '#8e8e93'), label: 'Apple Reminders', control: status('Not possible') }),
        'Web apps can’t read Reminders. An iPhone Shortcut can read them, but it would have to pass them to this app through a server or a file, which isn’t built.')}
    </div></div>`;
}
hooks.onAction['open-connections'] = () => { openModal(connectionsHTML()); refreshLinks(); };

hooks.onAction['add-link'] = () => {
  openModal(`<div class="sheet" id="linkSheet" role="dialog" aria-label="Add calendar link">
    ${navBar('Calendar Link', '<button type="button" class="btn plain" data-act="open-connections">Cancel</button>', '<button type="button" class="btn plain bold" data-act="save-link">Add</button>')}
    <div class="groups">
      ${group('Name', row({ label: '<input type="text" id="linkName" placeholder="Personal" autocomplete="off">' }))}
      ${group('Address', row({ label: '<input type="text" id="linkUrl" placeholder="webcal://… or https://…" autocapitalize="none" autocomplete="off" spellcheck="false">' }),
        'On your Mac: Calendar › hover the calendar › broadcast icon › Public Calendar › Copy Link. Copy it there, then paste it here (Universal Clipboard works between your Mac and iPhone).')}
    </div></div>`);
};
hooks.onAction['save-link'] = () => {
  const name = $('#linkName').value;
  const url = $('#linkUrl').value;
  if (!validLink(url)) return toast('That doesn’t look like a calendar address.', 3000);
  addLink(name, url);
  openModal(connectionsHTML());
  refreshLinks(true);
};
hooks.onAction['remove-link'] = (el) => {
  const l = (settings.links || []).find((x) => x.id === el.dataset.id);
  if (!l || !confirm(`Remove “${l.name}” and its events from this app? The calendar itself isn’t changed.`)) return;
  removeLink(l.id);
  refreshAll();
  openModal(connectionsHTML());
};

/* ================= Start ================= */

publishCssSpring();
applyTheme();
refreshWeather();
refreshLinks();
applyNight();
restartSleep();
placeStage();
loadPhotoIds().catch((err) => console.warn('Photos unavailable', err));
navigator.storage?.persist?.().catch(() => {});
start();
