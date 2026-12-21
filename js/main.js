import { settings, saveSettings, data, saveEvents, saveTasks, uid } from './store.js';
import {
  start, screenWidgets, hooks, toast, $, modal, tickVisible, secondHooks, minuteHooks,
  state as coreState, wantWakeLock, releaseWakeLock, lockStatus,
} from './core.js';
import { STYLES, FONTS, use12h } from './clocks.js';
import { parseICSAll, dateStr, parseLocalDate, pad, addDays } from './ics.js';
import {
  loadPhotoIds, listThumbs, addPhoto, deletePhoto, clearPhotos, shrinkImage, photoState,
} from './db.js';
import {
  ClockWidget, MonthWidget, AgendaWidget, TasksWidget, Slideshow, createWidget, SPLIT_TYPES, esc,
} from './widgets.js';
import { sheetIn, sheetOut, publishCssSpring } from './motion.js';
import { sunTimes } from './sun.js';
import { icon, tile, group, row, segmented, picker, swatches, slider, navBar } from './ui.js';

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

/* ================= Widgets on each screen ================= */

const W = {
  clock: new ClockWidget($('#w-clock')),
  month: new MonthWidget($('#w-month'), { selectable: true }),
  agenda: new AgendaWidget($('#w-agenda'), { editable: true }),
  tasks: new TasksWidget($('#w-tasks')),
  photos: new Slideshow($('#w-photos')),
  left: null,
  right: null,
};
export function mountSplit() {
  W.left = createWidget($('#w-left'), settings.splitLeft);
  W.right = createWidget($('#w-right'), settings.splitRight);
}
mountSplit();

screenWidgets.clock = () => [W.clock];
screenWidgets.calendar = () => [W.month, W.agenda];
screenWidgets.tasks = () => [W.tasks];
screenWidgets.photos = () => [W.photos];
screenWidgets.split = () => [W.left, W.right];

export function refreshAll() {
  Object.values(W).forEach((w) => w?.refresh?.());
}

/* ================= Swipe up/down = next style ================= */

function cycle(list, value, dir) {
  const i = list.indexOf(value);
  return list[(i + dir + list.length) % list.length];
}

hooks.onVertical = (screen, dir, x) => {
  if (screen === 'clock') {
    settings.clockStyle = cycle(STYLES.map((s) => s[0]), settings.clockStyle, dir);
    saveSettings();
    W.clock.refresh(true);
    if (W.left instanceof ClockWidget) W.left.refresh(true);
    if (W.right instanceof ClockWidget) W.right.refresh(true);
    toast(STYLES.find((s) => s[0] === settings.clockStyle)[1], 1200);
  } else if (screen === 'split') {
    const box = $('#w-right').getBoundingClientRect();
    const side = x >= box.left - 10 ? 'Right' : 'Left';
    const key = 'split' + side;
    settings[key] = cycle(SPLIT_TYPES.map((t) => t[0]), settings[key], dir);
    saveSettings();
    W[side.toLowerCase()] = createWidget($('#w-' + side.toLowerCase()), settings[key]);
    W[side.toLowerCase()].tick(new Date(), true);
    toast(SPLIT_TYPES.find((t) => t[0] === settings[key])[1], 1200);
  }
};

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
hooks.onAction['pick-day'] = (el) => {
  const ds = el.dataset.date;
  const today = dateStr(new Date());
  W.month.selected = ds === today ? null : ds;
  W.agenda.day = W.month.selected;
  W.month.refresh();
  W.agenda.refresh();
  holdMonthView();
};

// Browsing to another month or day returns to today after 30 s with no further taps.
function holdMonthView() {
  clearTimeout(pickTimer);
  pickTimer = setTimeout(() => {
    W.month.selected = W.agenda.day = null;
    W.month.offset = 0;
    W.month.refresh();
    W.agenda.refresh();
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
  let date = W.agenda.day || dateStr(now);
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
  for (const w of [W.tasks, W.left, W.right]) if (w instanceof TasksWidget) w.motion = { flip: true, pop: t.id };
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
        row({ tile: tile('clock', '#636366'), label: 'Clock style', control: picker('clockStyle', styles, s.clockStyle) }),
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
      ${group('Split view', [
        row({ tile: tile('split', '#64d2ff'), label: 'Left', control: picker('splitLeft', SPLIT_TYPES, s.splitLeft) }),
        row({ tile: tile('split', '#64d2ff'), label: 'Right', control: picker('splitRight', SPLIT_TYPES, s.splitRight) }),
      ].join(''), 'You can also swipe up or down on either half.')}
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
hooks.onLongPress = openSettings;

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
  settings[key] = ['sleepMinutes', 'brightness', 'photoInterval'].includes(key) ? Number(raw) : raw;
  saveSettings();
  switch (key) {
    case 'sleepMinutes': restartSleep(); break;
    case 'nightStart': case 'nightEnd': applyNight(); updateStatus(); break;
    case 'brightness': applyTheme(); $('#brOut').textContent = `${settings.brightness}%`; break;
    case 'clockStyle': refreshAll(); break;
    case 'splitLeft': case 'splitRight': mountSplit(); break;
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
  if (!key || !$('#settingsSheet')) return;
  if (e.target.type === 'range') {
    const t = e.target;
    t.style.setProperty('--pct', ((t.value - t.min) / (t.max - t.min)) * 100 + '%');
  }
  setSetting(key, e.target.value);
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

/* ================= Start ================= */

publishCssSpring();
applyTheme();
applyNight();
restartSleep();
placeStage();
loadPhotoIds().catch((err) => console.warn('Photos unavailable', err));
navigator.storage?.persist?.().catch(() => {});
start();
