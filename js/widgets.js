import { data, settings } from './store.js';
import { occurrencesBetween, startOfDay, addDays, dateStr, parseLocalDate } from './ics.js';
import { Clock, timeParts, fmtDate, fmtShortDate, use12h } from './clocks.js';
import { photoState, getPhoto } from './db.js';
import { run, SPRING, reduced } from './motion.js';
import { weather, weatherNow, weatherOn, describe } from './weather.js';
import { stocks, stocksOn, parseTickers } from './stocks.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const timeFmts = {};
export const fmtTime = (d) => {
  const h12 = use12h();
  return (timeFmts[h12] ||= new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', hour12: h12 })).format(d);
};

function firstDayOfWeek() {
  try {
    const loc = new Intl.Locale(navigator.language);
    const info = loc.getWeekInfo?.() || loc.weekInfo;
    if (info?.firstDay) return info.firstDay % 7; // 7 = Sunday
  } catch { /* fall through */ }
  return 0;
}
const FIRST_DAY = firstDayOfWeek();

/* ---------- Clock widget (follows the chosen style, or fixed analog) ---------- */
export class ClockWidget {
  constructor(el, fixedStyle = null) {
    this.fixed = fixedStyle;
    this.clock = new Clock(el);
    this.refresh();
  }
  refresh(animate = false) {
    this.clock.setStyle(this.fixed || settings.clockStyle, animate);
    this.clock.redraw(); // picks up a changed 12/24-hour setting; same text is a no-op
  }
  tick(now, force) { this.clock.tick(now, force); }
}

/* ---------- Month grid ---------- */
export class MonthWidget {
  constructor(el, { selectable = false, pick = selectable } = {}) {
    this.el = el;
    this.selectable = selectable;
    this.pick = pick;
    this.selected = null; // 'YYYY-MM-DD' or null for today
    this.offset = 0;      // months away from the current month (calendar screen only)
    this.key = '';
  }
  refresh() { this.key = ''; this.tick(new Date()); }
  tick(now) {
    const key = `${dateStr(now)}|${data.version}|${this.selected}|${this.offset}`;
    if (key === this.key) return;
    this.key = key;
    const base = new Date(now.getFullYear(), now.getMonth() + this.offset, 1);
    const y = base.getFullYear(), m = base.getMonth();
    const cur = this.offset === 0;
    const first = new Date(y, m, 1);
    const next = new Date(y, m + 1, 1);
    const dim = new Date(y, m + 1, 0).getDate();
    const has = new Set();
    for (const o of occurrencesBetween(data.events, first, next)) {
      let d = startOfDay(o.start < first ? first : o.start);
      const end = o.end > o.start ? o.end : new Date(+o.start + 1);
      while (d < end && d < next) { has.add(d.getDate()); d = addDays(d, 1); }
    }
    const wdFmt = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
    let html = '';
    for (let i = 0; i < 7; i++) html += `<div class="wd">${wdFmt.format(new Date(2026, 1, 1 + ((FIRST_DAY + i) % 7)))}</div>`; // Feb 1 2026 is a Sunday
    const lead = (first.getDay() - FIRST_DAY + 7) % 7;
    for (let i = 0; i < lead; i++) html += '<div></div>';
    for (let d = 1; d <= dim; d++) {
      const ds = dateStr(new Date(y, m, d));
      const cls = ['day'];
      if (cur && d === now.getDate()) cls.push('today');
      else if (this.offset < 0 || (cur && d < now.getDate())) cls.push('past');
      if (has.has(d)) cls.push('has');
      if (this.selected === ds) cls.push('sel');
      const act = this.pick ? ` data-act="pick-day" data-date="${ds}"` : '';
      html += `<div class="${cls.join(' ')}"${act}><span>${d}</span></div>`;
    }
    const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: y !== now.getFullYear() ? 'numeric' : undefined }).format(base);
    const nav = this.selectable
      ? '<span class="mnav chrome"><button type="button" class="btn small" data-act="month-prev" aria-label="Previous month"><svg class="ic" aria-hidden="true"><use href="#i-chevron-left"/></svg></button><button type="button" class="btn small" data-act="month-next" aria-label="Next month"><svg class="ic" aria-hidden="true"><use href="#i-chevron-right"/></svg></button></span>' : '';
    this.el.innerHTML = `<div class="month"><div class="mh"><h2>${esc(monthName)}</h2>${nav}</div><div class="grid">${html}</div></div>`;
  }
}

/* ---------- Agenda (today, or a picked day) ---------- */
export class AgendaWidget {
  constructor(el, { editable = false } = {}) {
    this.el = el;
    this.editable = editable;
    this.day = null; // 'YYYY-MM-DD' or null for today
    this.key = '';
  }
  refresh() { this.key = ''; this.tick(new Date()); }
  tick(now) {
    const day = this.day ? parseLocalDate(this.day) : startOfDay(now);
    const minute = Math.floor(now / 60000);
    const key = `${dateStr(day)}|${minute}|${data.version}`;
    if (key === this.key) return;
    const dayChanged = this.shownDay && this.shownDay !== dateStr(day);
    this.shownDay = dateStr(day);
    this.key = key;
    const dayEnd = addDays(day, 1);
    const occ = occurrencesBetween(data.events, day, dayEnd);
    const isToday = !this.day || this.day === dateStr(now);
    const wd = new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(day);
    const mon = new Intl.DateTimeFormat(undefined, { month: 'short' }).format(day);
    const head = `<div class="hd"><div class="w">${esc(wd)}${isToday ? '' : ` · ${esc(mon)}`}</div><div class="n">${day.getDate()}</div></div>`;
    const items = occ.map((o) => {
      let when;
      if (o.allDay) when = 'All day';
      else if (o.start < day && o.end > dayEnd) when = 'All day';
      else if (o.start < day) when = `Until ${fmtTime(o.end)}`;
      else if (o.end > dayEnd) when = `${fmtTime(o.start)} →`;
      else if (+o.end === +o.start) when = fmtTime(o.start);
      else when = `${fmtTime(o.start)} – ${fmtTime(o.end)}`;
      const past = isToday && !o.allDay && o.end <= now && +o.end !== +o.start;
      const act = this.editable ? ` data-act="edit-event" data-id="${esc(o.ev.id)}"` : '';
      const loc = o.ev.location ? ` · ${esc(o.ev.location)}` : '';
      return `<li class="${past ? 'past' : ''}"${act}><span class="bar"></span><div><div class="t">${esc(o.ev.title)}</div><div class="tm">${when}${loc}</div></div></li>`;
    }).join('');
    const empty = `<li class="empty-msg">No events${isToday ? ' today' : ''}.${data.events.length ? '' : '<small>Tap the screen, then “+ Event” or “Import .ics”.</small>'}</li>`;
    this.el.innerHTML = `<div class="agenda">${head}<ul>${items || empty}</ul></div>`;
    if (dayChanged && !reduced()) run(this.el.firstElementChild, (p) => ({ opacity: Math.min(1, p * 1.5), transform: `translateY(${(1 - p) * 8}px)` }), SPRING.snappy);
  }
}

/* ---------- Tasks ---------- */
export function taskDue(t) {
  if (!t.due) return null;
  const d = parseLocalDate(t.due);
  if (t.time) {
    const [h, m] = t.time.split(':').map(Number);
    d.setHours(h, m);
  } else {
    d.setHours(23, 59, 59);
  }
  return d;
}

export function sortTasks(tasks) {
  return [...tasks].sort((a, b) => {
    if (!!a.done !== !!b.done) return a.done ? 1 : -1;
    if (a.done) return (b.doneAt || 0) - (a.doneAt || 0);
    const da = taskDue(a), db = taskDue(b);
    if (da && db && +da !== +db) return da - db;
    if (!!da !== !!db) return da ? -1 : 1;
    return (a.created || 0) - (b.created || 0);
  });
}

function dueLabel(t, now) {
  const due = taskDue(t);
  if (!due) return { text: 'No due date', overdue: false };
  const today = startOfDay(now);
  const dayDiff = Math.round((startOfDay(due) - today) / 86400000);
  const time = t.time ? fmtTime(due) : '';
  let day;
  if (dayDiff === 0) day = 'Today';
  else if (dayDiff === 1) day = 'Tomorrow';
  else if (dayDiff === -1) day = 'Yesterday';
  else if (dayDiff > 1 && dayDiff < 7) day = new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(due);
  else day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: due.getFullYear() !== now.getFullYear() ? 'numeric' : undefined }).format(due);
  const overdue = !t.done && due < now;
  const text = [day, time].filter(Boolean).join(', ');
  return { text: overdue ? `Overdue · ${text}` : text, overdue };
}

export class TasksWidget {
  // Rows glide to their new place (FLIP: measure before, render, then animate the difference),
  // and the check circle pops with a little overshoot.
  animate(motion, before) {
    this.el.querySelectorAll('li[data-id]').forEach((li) => {
      const was = before.get(li.dataset.id);
      if (was === undefined) return;
      const dy = was - li.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) run(li, (p) => ({ transform: `translateY(${p}px)` }), SPRING.snappy, { from: dy, to: 0 });
    });
    const chk = this.el.querySelector(`li[data-id="${CSS.escape(motion.pop || '')}"] .chk`);
    if (chk) run(chk, (p) => ({ transform: `scale(${p})` }), { response: 0.45, damping: 0.55 }, { from: 0.6, to: 1 });
  }

  constructor(el, { compact = false } = {}) {
    this.el = el;
    this.compact = compact;
    this.key = '';
  }
  refresh() { this.key = ''; this.tick(new Date()); }
  tick(now) {
    const key = `${Math.floor(now / 60000)}|${data.version}`;
    if (key === this.key) return;
    this.key = key;
    const motion = this.motion;
    this.motion = null;
    const before = new Map();
    if (motion?.flip) this.el.querySelectorAll('li[data-id]').forEach((li) => before.set(li.dataset.id, li.getBoundingClientRect().top));
    let list = sortTasks(data.tasks);
    if (this.compact) list = list.filter((t) => !t.done);
    const left = data.tasks.filter((t) => !t.done).length;
    const rows = list.map((t) => {
      const { text, overdue } = dueLabel(t, now);
      return `<li data-id="${esc(t.id)}" class="${t.done ? 'done' : ''} ${overdue ? 'overdue' : ''}">
        <button type="button" class="chk" data-act="toggle-task" data-id="${esc(t.id)}" aria-label="${t.done ? 'Mark not done' : 'Mark done'}"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></button>
        <div class="tx" data-act="edit-task" data-id="${esc(t.id)}"><div class="t">${esc(t.title)}</div><div class="due">${esc(text)}</div></div></li>`;
    }).join('');
    const empty = `<li class="empty-msg">${data.tasks.length ? 'All done.' : 'No tasks yet.<small>Tap the screen, then “+ Task”.</small>'}</li>`;
    this.el.innerHTML = `<div class="tasks"><div class="cnt"><b>${left}</b><span>${left === 1 ? 'Task' : 'Tasks'} left</span></div><div class="list-col"><ul>${rows || empty}</ul></div></div>`;
    if (motion && !reduced()) this.animate(motion, before);
  }
}

/* ---------- Date card: red weekday, blue month, big number (like Apple's Calendar date widget) ---------- */
export class DateWidget {
  constructor(el) { this.el = el; this.key = ''; }
  refresh() { this.key = ''; this.tick(new Date()); }
  tick(now) {
    const key = dateStr(now);
    if (key === this.key) return;
    this.key = key;
    const wd = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(now);
    const mo = new Intl.DateTimeFormat(undefined, { month: 'short' }).format(now);
    this.el.innerHTML = `<div class="datecard"><div class="top"><span class="wd">${esc(wd)}</span> <span class="mo">${esc(mo)}</span></div><div class="n">${now.getDate()}</div></div>`;
  }
}

/* ---------- Upcoming events: the next two weeks, grouped by day ---------- */
export class UpcomingWidget {
  constructor(el, { editable = true } = {}) { this.el = el; this.editable = editable; this.key = ''; }
  refresh() { this.key = ''; this.tick(new Date()); }
  tick(now) {
    const key = `${Math.floor(now / 60000)}|${data.version}`;
    if (key === this.key) return;
    this.key = key;
    const today = startOfDay(now);
    const occ = occurrencesBetween(data.events, today, addDays(today, 14))
      .filter((o) => o.allDay || o.end > now || +o.end === +o.start && o.start >= now)
      .sort((a, b) => a.start - b.start);
    const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    let html = '';
    let lastDay = '';
    for (const o of occ) {
      const d = startOfDay(o.start < today ? today : o.start);
      const ds = dateStr(d);
      if (ds !== lastDay) {
        lastDay = ds;
        const diff = Math.round((d - today) / 86400000);
        html += `<li class="dh">${diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : esc(dayFmt.format(d))}</li>`;
      }
      const when = o.allDay ? 'All day' : fmtTime(o.start);
      const act = this.editable ? ` data-act="edit-event" data-id="${esc(o.ev.id)}"` : '';
      html += `<li${act}><span class="bar"></span><div><div class="t">${esc(o.ev.title)}</div><div class="tm">${when}</div></div></li>`;
    }
    const empty = `<li class="empty-msg">Nothing coming up in the next two weeks.${data.events.length ? '' : '<small>Tap the screen, then “Event” or “Import”.</small>'}</li>`;
    this.el.innerHTML = `<div class="agenda upc"><div class="hd"><div class="w">Upcoming</div></div><ul>${html || empty}</ul></div>`;
  }
}

/* ---------- Weather: city, big temperature, condition, high/low (like Apple's Weather widget) ---------- */
export class WeatherWidget {
  constructor(el) { this.el = el; this.key = ''; }
  refresh() { this.key = ''; this.tick(new Date()); }
  tick(now) {
    const d = weatherNow();
    const key = `${settings.city?.name}|${d?.at}|${weather.status}|${weatherOn()}|${Math.floor(now / 60000)}`;
    if (key === this.key) return;
    this.key = key;
    const c = settings.city;
    let html;
    if (!weatherOn()) {
      html = '<div class="empty-msg">Weather is switched off.<small>Turn it on in Settings › Connections.</small></div>';
    } else if (!c) {
      html = '<div class="empty-msg">No city yet.<small>Settings › Weather › City.</small></div>';
    } else if (!d) {
      html = `<div class="wx"><div class="city">${esc(c.name)}</div><div class="empty-msg">${weather.status === 'error' || weather.status === 'offline'
        ? 'Couldn’t load the weather. It will try again.' : 'Loading…'}</div></div>`;
    } else {
      const [text, ic] = describe(d.code, d.day);
      const ageMin = Math.floor((+now - d.at) / 60000);
      const upd = ageMin > 30 ? `<div class="upd">Last updated ${esc(fmtTime(new Date(d.at)))}</div>` : '';
      html = `<div class="wx"><div class="city"><svg class="ic sm" aria-hidden="true"><use href="#i-location"/></svg>${esc(c.name)}</div>
        <div class="temp">${d.temp}°</div>
        <div class="cond"><svg class="ic" aria-hidden="true"><use href="#i-${ic}"/></svg>${esc(text)}</div>
        <div class="hl">H:${d.hi}°  L:${d.lo}°</div>${upd}</div>`;
    }
    this.el.innerHTML = html;
  }
}

/* ---------- Stocks: tickers you choose. No prices unless a real data source is connected. ---------- */
export class StocksWidget {
  constructor(el) { this.el = el; this.key = ''; }
  refresh() { this.key = ''; this.tick(new Date()); }
  tick(now) {
    const list = parseTickers(settings.tickers);
    const key = `${list.join()}|${stocks.updated}|${stocksOn()}|${!!stocks.provider}`;
    if (key === this.key) return;
    this.key = key;
    let html;
    if (!stocksOn()) {
      html = '<div class="empty-msg">Stocks are switched off.<small>Turn them on in Settings › Connections.</small></div>';
    } else if (!list.length) {
      html = '<div class="empty-msg">No tickers yet.<small>Settings › Stocks › Tickers.</small></div>';
    } else if (!stocks.provider || !stocks.quotes) {
      html = `<div class="stk"><div class="hd"><div class="w">Stocks</div></div><ul>${list.map((t) => `<li><b>${esc(t)}</b><span>—</span></li>`).join('')}</ul>
        <p class="note">No prices: a secure data connection isn’t set up yet (Settings › Connections).</p></div>`;
    } else {
      const rows = list.map((t) => {
        const q = stocks.quotes[t];
        if (!q) return `<li><b>${esc(t)}</b><span>—</span></li>`;
        const up = q.change >= 0;
        return `<li><b>${esc(t)}</b><span class="pr">${q.price.toFixed(2)}</span><span class="chg ${up ? 'up' : 'down'}">${up ? '+' : ''}${q.pct.toFixed(2)}%</span></li>`;
      }).join('');
      html = `<div class="stk"><div class="hd"><div class="w">Stocks</div></div><ul>${rows}</ul><p class="note">Prices updated ${esc(fmtTime(new Date(stocks.updated)))}</p></div>`;
    }
    this.el.innerHTML = html;
  }
}

/* ---------- Photo slideshow ---------- */
export class Slideshow {
  constructor(el, { clock = true } = {}) {
    this.el = el;
    el.classList.add('w-photos');
    el.innerHTML = `<img class="ph" alt=""><img class="ph" alt="">
      <div class="ph-empty empty-msg"><div>No photos yet.</div><small>Long-press anywhere › Settings › Photos › Add photos.</small></div>
      ${clock ? '<div class="ph-clock"><div class="t tnum"></div><div class="d"></div></div>' : ''}`;
    this.imgs = [...el.querySelectorAll('img')];
    this.urls = [null, null];
    this.front = 0;
    this.index = -1;
    this.shownAt = 0;
    this.ver = -1;
    this.minute = -1;
  }
  refresh() { this.ver = -1; this.tick(new Date()); }
  async next() {
    const ids = photoState.ids;
    this.el.classList.toggle('empty', ids.length === 0);
    if (!ids.length) {
      this.imgs.forEach((i) => i.classList.remove('on'));
      return;
    }
    this.index = (this.index + 1) % ids.length;
    const rec = await getPhoto(ids[this.index]).catch(() => null);
    if (!rec) return;
    const back = 1 - this.front;
    const img = this.imgs[back];
    if (this.urls[back]) URL.revokeObjectURL(this.urls[back]);
    this.urls[back] = URL.createObjectURL(new Blob([rec.buf], { type: rec.type || 'image/jpeg' }));
    await new Promise((res) => { img.onload = img.onerror = res; img.src = this.urls[back]; });
    img.classList.add('on');
    this.imgs[this.front].classList.remove('on');
    this.front = back;
  }
  tick(now) {
    if (this.ver !== photoState.ver) {
      this.ver = photoState.ver;
      this.index = -1;
      this.shownAt = +now;
      this.next();
    } else if (now - this.shownAt >= settings.photoInterval * 1000) {
      this.shownAt = +now;
      this.next();
    }
    const clock = this.el.querySelector('.ph-clock');
    if (clock && now.getMinutes() !== this.minute) {
      this.minute = now.getMinutes();
      const { h, m, ap } = timeParts(now);
      clock.querySelector('.t').textContent = `${h}:${m}${use12h() ? ' ' + ap : ''}`;
      clock.querySelector('.d').textContent = fmtDate(now);
    }
  }
}

/* ---------- Split view ---------- */
export const SPLIT_TYPES = [
  ['clock', 'Clock'], ['analog', 'Analog clock'], ['month', 'Calendar'],
  ['agenda', 'Today’s events'], ['tasks', 'Tasks'], ['photos', 'Photos'],
];

export function createWidget(el, type) {
  el.innerHTML = '';
  el.className = 'widget';
  switch (type) {
    case 'analog': return new ClockWidget(el, 'analog');
    case 'month': return new MonthWidget(el);
    case 'agenda': return new AgendaWidget(el);
    case 'tasks': return new TasksWidget(el, { compact: true });
    case 'photos': return new Slideshow(el, { clock: false });
    default: return new ClockWidget(el);
  }
}
