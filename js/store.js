// Settings, events and tasks live in localStorage on the device. Photos live in IndexedDB (db.js).
const KEYS = { settings: 'nightstand.settings.v1', events: 'nightstand.events.v1', tasks: 'nightstand.tasks.v1' };

export const DEFAULTS = {
  page: 0,                   // 0 home (two stacks) | 1 photos | 2 clocks
  stacks: { left: 0, right: 0, clocks: 0 }, // which widget each stack was left on
  city: null,                // { name, admin, lat, lon } for weather
  tickers: '',               // stocks, e.g. "AAPL, MSFT"
  moreClocks: false,         // add the older clock styles to the clock page
  links: [],                 // calendar links: [{ id, name, url, on }] (kept on this phone only)
  proxy: '',                 // optional relay address for links that block web pages
  conn: { weather: true, stocks: true }, // Connections: which sources are switched on
  sleepMinutes: 30,          // 15 | 30 | 45 | 60 | 0 (off)
  nightStart: '22:00',
  nightEnd: '07:00',
  brightness: 100,           // percent; a black overlay dims the rest
  clockStyle: 'digital',
  clockColor: '#e6e6e6',
  accentColor: '#ff9f0a',
  font: 'system',
  photoInterval: 30,         // seconds per photo
  splitLeft: 'analog',
  splitRight: 'agenda',
  hourMode: 'auto',          // auto (follow the phone) | 12 | 24
  nightMode: 'auto',         // auto (night hours) | on | off
  solarMode: 'fixed',        // fixed (6 AM-6 PM) | location (real sunrise/sunset)
  loc: null,                 // { lat, lon } rounded to ~1 km, stored only on this phone
};

function load(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.error('Could not save', key, err);
    return false;
  }
}

export const settings = { ...DEFAULTS, ...load(KEYS.settings, {}) };
export const data = { events: load(KEYS.events, []), tasks: load(KEYS.tasks, []), version: 0 };

export const saveSettings = () => save(KEYS.settings, settings);
// Writing to storage can stall a frame, so swipes save a moment after they settle.
let saveTimer;
export function saveSettingsSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 500);
}
export function saveEvents() { data.version++; return save(KEYS.events, data.events); }
export function saveTasks() { data.version++; return save(KEYS.tasks, data.tasks); }

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
