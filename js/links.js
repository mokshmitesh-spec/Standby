// Calendar links: a published calendar address (.ics) that StandBy re-reads on its own, so the
// calendar stays up to date without importing files. Works for iCloud "Public Calendar" links and
// any other .ics address (Deadline Flow, Google's secret iCal address, and so on).
//
// The addresses live only in this phone's storage. They are never part of the app's code.
// Many servers (Apple's, for one) don't let web pages read them directly. For those, set a
// relay address (a tiny function you run yourself, see tools/calendar-proxy/README.md). The relay
// only fetches calendar addresses; nothing else passes through it.
import { settings, saveSettings, data, saveEvents, uid } from './store.js';
import { parseICSAll } from './ics.js';

const FRESH_MS = 15 * 60e3;
export const linkState = {}; // id -> { status: 'ok'|'blocked'|'error'|'off', at, count, msg }
const listeners = [];
export const onLinks = (f) => listeners.push(f);
const notify = () => listeners.forEach((f) => f());

export const normalize = (u) => String(u).trim().replace(/^webcal:\/\//i, 'https://');
export const validLink = (u) => /^(https?|webcal):\/\/[^\s]+$/i.test(String(u).trim());
const tag = (id) => `link:${id}`;

export function addLink(name, url) {
  const link = { id: uid(), name: name.trim() || 'Calendar', url: normalize(url), on: true };
  settings.links = [...(settings.links || []), link];
  saveSettings();
  return link;
}
export function removeLink(id) {
  settings.links = (settings.links || []).filter((l) => l.id !== id);
  data.events = data.events.filter((e) => e.source !== tag(id));
  delete linkState[id];
  saveSettings();
  saveEvents();
}
export function setLinkOn(id, on) {
  const l = (settings.links || []).find((x) => x.id === id);
  if (!l) return;
  l.on = on;
  saveSettings();
  if (!on) {
    data.events = data.events.filter((e) => e.source !== tag(id)); // switched off: its events go away
    saveEvents();
  }
}

async function get(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, { cache: 'no-store', signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}

async function readCalendar(url) {
  let direct;
  try {
    return await get(url);                       // works when the server allows web pages to read it
  } catch (err) {
    direct = err;
  }
  const proxy = (settings.proxy || '').trim().replace(/\/+$/, '');
  if (!proxy) {
    const e = new Error('blocked');
    e.blocked = true;
    e.cause = direct;
    throw e;
  }
  return get(`${proxy}/?u=${encodeURIComponent(url)}`);
}

let busy = false;
export async function refreshLinks(force = false) {
  if (busy || !navigator.onLine) return;
  busy = true;
  let changed = false;
  try {
    for (const l of settings.links || []) {
      if (!l.on) { linkState[l.id] = { status: 'off' }; continue; }
      const st = linkState[l.id];
      if (!force && st?.status === 'ok' && Date.now() - st.at < FRESH_MS) continue;
      try {
        const text = await readCalendar(l.url);
        if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('not a calendar');
        const { events } = parseICSAll(text);
        events.forEach((e) => { e.source = tag(l.id); });
        data.events = data.events.filter((e) => e.source !== tag(l.id)).concat(events);
        linkState[l.id] = { status: 'ok', at: Date.now(), count: events.length };
        changed = true;
      } catch (err) {
        linkState[l.id] = err.blocked
          ? { status: 'blocked', at: st?.at }
          : { status: 'error', at: st?.at, msg: String(err.message || err) };
        console.warn('Calendar link failed', l.name, err.message);
      }
    }
  } finally {
    busy = false;
    if (changed) saveEvents();
    notify();
  }
}
