// .ics (iCalendar) import and recurring-event expansion.
//
// Event shape used by the app:
//   { id, uid, title, location, allDay, start, end, rrule?, exdates?, recurrenceId?, source }
//   Timed events store start/end as epoch milliseconds; all-day events store 'YYYY-MM-DD'
//   strings (end is exclusive, as in iCalendar).
//
// Supported: DTSTART/DTEND/DURATION, all-day dates, UTC times, TZID times (IANA and common
// Windows zone names), RRULE with FREQ DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL,
// BYDAY, BYMONTHDAY, BYMONTH, EXDATE and moved occurrences (RECURRENCE-ID).
// Not supported: BYSETPOS, hourly/minutely rules, RDATE, alarms, attendees.

const DAY = 86400000;
const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const WINDOWS_TZ = {
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver', 'US Mountain Standard Time': 'America/Phoenix',
  'Pacific Standard Time': 'America/Los_Angeles', 'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu', 'Atlantic Standard Time': 'America/Halifax',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Bucharest', 'FLE Standard Time': 'Europe/Helsinki',
  'Russian Standard Time': 'Europe/Moscow', 'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai', 'Singapore Standard Time': 'Asia/Singapore',
  'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul',
  'AUS Eastern Standard Time': 'Australia/Sydney', 'New Zealand Standard Time': 'Pacific/Auckland',
  'Arabian Standard Time': 'Asia/Dubai', 'South Africa Standard Time': 'Africa/Johannesburg',
  'E. South America Standard Time': 'America/Sao_Paulo', UTC: 'UTC',
};

/* ---------- date helpers (local time) ---------- */

export const pad = (n) => String(n).padStart(2, '0');
export const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function parseLocalDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export const toDate = (v) => (typeof v === 'number' ? new Date(v) : parseLocalDate(v));
export const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addDaysStr = (s, n) => dateStr(addDays(parseLocalDate(s), n));
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();

/* ---------- time zones ---------- */

function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function cleanZone(raw) {
  const tz = raw.replace(/^"|"$/g, '').trim();
  if (WINDOWS_TZ[tz]) return WINDOWS_TZ[tz];
  if (validZone(tz)) return tz;
  const m = tz.match(/([A-Za-z]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/); // e.g. /mozilla.org/.../Europe/Paris
  return m && validZone(m[1]) ? m[1] : null;
}

function zoneOffset(ts, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ts));
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - ts;
}

function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let ts = wall;
  for (let i = 0; i < 3; i++) ts = wall - zoneOffset(ts, tz);
  return ts;
}

/* ---------- parsing ---------- */

function parseLine(line) {
  let inQuote = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ':' && !inQuote) { colon = i; break; }
  }
  if (colon < 0) return null;
  const [name, ...rawParams] = line.slice(0, colon).split(';');
  const params = {};
  for (const p of rawParams) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

const unescapeText = (v) => v.replace(/\\[nN]/g, '\n').replace(/\\([,;\\])/g, '$1').trim();

export function parseDateTime(params, value) {
  const v = value.trim();
  if (params.VALUE === 'DATE' || /^\d{8}$/.test(v)) {
    return { allDay: true, value: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((x) => Number(x || 0));
  if (m[7]) return { allDay: false, value: Date.UTC(y, mo - 1, d, h, mi, s) };
  const tz = params.TZID && cleanZone(params.TZID);
  if (tz) return { allDay: false, value: zonedToUtc(y, mo, d, h, mi, s, tz) };
  return { allDay: false, value: new Date(y, mo - 1, d, h, mi, s).getTime() }; // floating time
}

function parseDuration(v) {
  const m = v.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m) return 0;
  const [, sign, w, d, h, mi, s] = m;
  const ms = ((+w || 0) * 7 * DAY) + ((+d || 0) * DAY) + ((+h || 0) * 3600e3) + ((+mi || 0) * 60e3) + ((+s || 0) * 1e3);
  return sign === '-' ? -ms : ms;
}

export function parseRRule(str) {
  const r = {};
  for (const part of str.split(';')) {
    const [k, v] = part.split('=');
    if (!v) continue;
    switch (k.toUpperCase()) {
      case 'FREQ': r.freq = v.toUpperCase(); break;
      case 'INTERVAL': r.interval = Math.max(1, parseInt(v, 10) || 1); break;
      case 'COUNT': r.count = parseInt(v, 10) || undefined; break;
      case 'UNTIL': {
        const p = parseDateTime({}, v);
        if (p) r.until = p.allDay ? addDays(parseLocalDate(p.value), 1).getTime() - 1 : p.value;
        break;
      }
      case 'BYDAY':
        r.byday = v.split(',').map((x) => {
          const mm = x.trim().toUpperCase().match(/^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/);
          return mm ? { n: mm[1] ? parseInt(mm[1], 10) : 0, wd: WD[mm[2]] } : null;
        }).filter(Boolean);
        break;
      case 'BYMONTHDAY': r.bymonthday = v.split(',').map(Number).filter((n) => n && Math.abs(n) <= 31); break;
      case 'BYMONTH': r.bymonth = v.split(',').map(Number).filter((n) => n >= 1 && n <= 12); break;
      case 'WKST': r.wkst = WD[v.toUpperCase()]; break;
      default: break;
    }
  }
  return ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq) ? r : null;
}

let seq = 0;
const newId = () => 'ics' + Date.now().toString(36) + (seq++).toString(36);

function toEvent(raw) {
  const get = (k) => raw[k]?.[0];
  const dtstart = get('DTSTART');
  if (!dtstart) return null;
  if (get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED') return null;
  const st = parseDateTime(dtstart.params, dtstart.value);
  if (!st) return null;
  let end = null;
  const dtend = get('DTEND');
  if (dtend) end = parseDateTime(dtend.params, dtend.value)?.value ?? null;
  if (end == null && get('DURATION')) {
    const ms = parseDuration(get('DURATION').value);
    end = st.allDay ? addDaysStr(st.value, Math.max(1, Math.round(ms / DAY))) : st.value + ms;
  }
  if (end == null) end = st.allDay ? addDaysStr(st.value, 1) : st.value;
  if (st.allDay && typeof end !== 'string') end = addDaysStr(st.value, 1);
  if (!st.allDay && typeof end !== 'number') end = st.value;

  const ev = {
    id: newId(),
    uid: get('UID')?.value.trim() || null,
    title: unescapeText(get('SUMMARY')?.value || '') || '(No title)',
    location: get('LOCATION') ? unescapeText(get('LOCATION').value) : '',
    allDay: st.allDay,
    start: st.value,
    end,
    source: 'ics',
  };
  if (get('RRULE')) {
    const rule = parseRRule(get('RRULE').value);
    if (rule) ev.rrule = rule;
  }
  const ex = (raw.EXDATE || []).flatMap((p) => p.value.split(',').map((v) => parseDateTime(p.params, v)?.value)).filter((v) => v != null);
  if (ex.length) ev.exdates = ex;
  const rid = get('RECURRENCE-ID');
  if (rid) ev.recurrenceId = parseDateTime(rid.params, rid.value)?.value ?? null;
  return ev;
}

export function parseICSAll(text) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const raws = [];
  const todoRaws = [];
  const stack = [];
  let cur = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      stack.push(p.value.trim().toUpperCase());
      if (stack.at(-1) === 'VEVENT' || stack.at(-1) === 'VTODO') cur = {};
    } else if (p.name === 'END') {
      const done = stack.pop();
      if (done === 'VEVENT' && cur) { raws.push(cur); cur = null; }
      if (done === 'VTODO' && cur) { todoRaws.push(cur); cur = null; }
    } else if (cur && (stack.at(-1) === 'VEVENT' || stack.at(-1) === 'VTODO')) {
      (cur[p.name] ||= []).push(p);
    }
  }
  const events = raws.map(toEvent).filter(Boolean);
  // A moved/changed single occurrence replaces that date in its series.
  for (const ov of events.filter((e) => e.recurrenceId != null && e.uid)) {
    const master = events.find((e) => e.uid === ov.uid && e.rrule && e.recurrenceId == null);
    if (master) (master.exdates ||= []).push(ov.recurrenceId);
  }
  return { events, todos: todoRaws.map(toTodo).filter(Boolean) };
}

export const parseICS = (text) => parseICSAll(text).events;

// To-dos (VTODO) become Tasks: title, due date/time, and done state.
function toTodo(raw) {
  const get = (k) => raw[k]?.[0];
  const status = get('STATUS')?.value.trim().toUpperCase();
  if (status === 'CANCELLED') return null;
  const title = unescapeText(get('SUMMARY')?.value || '');
  if (!title) return null;
  const dt = get('DUE') || get('DTSTART');
  let due = null;
  let time = null;
  if (dt) {
    const p = parseDateTime(dt.params, dt.value);
    if (p?.allDay) due = p.value;
    else if (p) {
      const d = new Date(p.value);
      due = dateStr(d);
      time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  }
  const done = status === 'COMPLETED' || get('PERCENT-COMPLETE')?.value.trim() === '100' || !!get('COMPLETED');
  return {
    id: newId(), uid: get('UID')?.value.trim() || null, title, due, time, done,
    doneAt: done ? Date.now() : null, created: Date.now(), source: 'ics',
  };
}

/* ---------- recurrence ---------- */

function monthDays(y, m, r, s) {
  const dim = daysInMonth(y, m);
  let days = [];
  if (r.bymonthday?.length) {
    days = r.bymonthday.map((d) => (d < 0 ? dim + 1 + d : d)).filter((d) => d >= 1 && d <= dim);
  } else if (r.byday?.length) {
    for (const b of r.byday) {
      const all = [];
      for (let d = 1; d <= dim; d++) if (new Date(y, m, d).getDay() === b.wd) all.push(d);
      if (!b.n) days.push(...all);
      else {
        const pick = b.n > 0 ? all[b.n - 1] : all[all.length + b.n];
        if (pick) days.push(pick);
      }
    }
  } else if (s.getDate() <= dim) {
    days = [s.getDate()];
  }
  return [...new Set(days)].sort((a, b) => a - b);
}

// Yields occurrence start times in order, beginning with the series start.
function* candidates(s, r) {
  const iv = r.interval || 1;
  const at = (y, m, d) => new Date(y, m, d, s.getHours(), s.getMinutes(), s.getSeconds());
  const Y = s.getFullYear(), M = s.getMonth(), D = s.getDate();
  if (r.freq === 'DAILY') {
    for (let i = 0; i < 200000; i += iv) {
      const d = at(Y, M, D + i);
      if (r.byday?.length && !r.byday.some((b) => b.wd === d.getDay())) continue;
      if (r.bymonth?.length && !r.bymonth.includes(d.getMonth() + 1)) continue;
      yield d;
    }
  } else if (r.freq === 'WEEKLY') {
    const wkst = r.wkst ?? 1;
    const offs = [...new Set((r.byday?.length ? r.byday.map((b) => b.wd) : [s.getDay()]))]
      .map((wd) => (wd - wkst + 7) % 7).sort((a, b) => a - b);
    const weekStart = D - ((s.getDay() - wkst + 7) % 7);
    for (let w = 0; w < 30000; w += iv) {
      for (const o of offs) {
        const d = at(Y, M, weekStart + w * 7 + o);
        if (d >= s) yield d;
      }
    }
  } else if (r.freq === 'MONTHLY') {
    for (let k = 0; k < 12000; k += iv) {
      const y = new Date(Y, M + k, 1).getFullYear();
      const m = new Date(Y, M + k, 1).getMonth();
      if (r.bymonth?.length && !r.bymonth.includes(m + 1)) continue;
      for (const d of monthDays(y, m, r, s)) {
        const c = at(y, m, d);
        if (c >= s) yield c;
      }
    }
  } else if (r.freq === 'YEARLY') {
    const months = r.bymonth?.length ? [...r.bymonth].sort((a, b) => a - b).map((x) => x - 1) : [M];
    for (let k = 0; k < 1000; k += iv) {
      for (const m of months) {
        const days = r.byday?.length || r.bymonthday?.length ? monthDays(Y + k, m, r, s)
          : (D <= daysInMonth(Y + k, m) ? [D] : []);
        for (const d of days) {
          const c = at(Y + k, m, d);
          if (c >= s) yield c;
        }
      }
    }
  }
}

// All occurrences of one event that overlap [rangeStart, rangeEnd).
export function occurrences(ev, rangeStart, rangeEnd) {
  const s = toDate(ev.start);
  const e = toDate(ev.end ?? ev.start);
  if (Number.isNaN(+s)) return [];
  const days = ev.allDay ? Math.max(1, Math.round((startOfDay(e) - startOfDay(s)) / DAY)) : 0;
  const dur = Math.max(0, e - s);
  const out = [];
  const add = (st) => {
    const en = ev.allDay ? addDays(st, days) : new Date(+st + dur);
    const overlaps = st < rangeEnd && (en > rangeStart || (+en === +st && st >= rangeStart));
    if (overlaps) out.push({ ev, start: st, end: en, allDay: !!ev.allDay });
  };
  if (!ev.rrule) {
    add(s);
    return out;
  }
  const r = ev.rrule;
  const ex = new Set((ev.exdates || []).map((x) => +toDate(x)));
  // Start early enough to catch long events that began before the range.
  const lookback = ev.allDay ? days * DAY : dur;
  let n = 0;
  for (const c of candidates(s, r)) {
    if (r.until != null && +c > r.until) break;
    if (r.count && ++n > r.count) break;
    if (c >= rangeEnd) break;
    if (+c + lookback + DAY < +rangeStart) continue;
    if (!ex.has(+c)) add(c);
  }
  return out;
}

export function occurrencesBetween(events, a, b) {
  return events.flatMap((ev) => occurrences(ev, a, b))
    .sort((x, y) => (y.allDay - x.allDay) || (x.start - y.start) || x.ev.title.localeCompare(y.ev.title));
}
