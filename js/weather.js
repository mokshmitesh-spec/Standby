// Weather from Open-Meteo (open-meteo.com): free, no account and no API key, so there is
// nothing secret in this app. Only the city you pick is sent. The last good reading is
// kept on the phone and always shown with the time it was fetched. If it gets too old it
// is hidden rather than shown as if it were current.
import { settings } from './store.js';

const KEY = 'nightstand.weather.v1';
const FRESH_MS = 15 * 60e3;   // refetch after 15 minutes
const STALE_MS = 3 * 3600e3;  // after 3 hours the reading is no longer shown as "now"

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
}

export const weather = { data: load(), status: 'idle', busy: false };
const listeners = [];
export const onWeather = (f) => listeners.push(f);
const notify = () => listeners.forEach((f) => f());

const cityKey = (c) => `${c.lat},${c.lon}`;
export const weatherOn = () => settings.conn?.weather !== false;

/** The current reading for the chosen city, or null if there is none worth showing. */
export function weatherNow() {
  const c = settings.city;
  const d = weather.data;
  if (!weatherOn() || !c || !d || d.key !== cityKey(c)) return null;
  if (Date.now() - d.at > STALE_MS) return null;
  return d;
}
export const tempText = () => {
  const d = weatherNow();
  return d ? `${d.temp}°` : '';
};

// WMO weather codes → words and one of my own icons (see the sprite in index.html).
export function describe(code, isDay = 1) {
  const moon = !isDay;
  if (code === 0) return moon ? ['Clear', 'moon'] : ['Sunny', 'sun'];
  if (code === 1) return moon ? ['Mostly clear', 'moon'] : ['Mostly sunny', 'w-partly'];
  if (code === 2) return ['Partly cloudy', 'w-partly'];
  if (code === 3) return ['Cloudy', 'w-cloud'];
  if (code === 45 || code === 48) return ['Fog', 'w-fog'];
  if (code >= 51 && code <= 57) return ['Drizzle', 'w-rain'];
  if (code >= 61 && code <= 67) return ['Rain', 'w-rain'];
  if (code >= 71 && code <= 77) return ['Snow', 'w-snow'];
  if (code >= 80 && code <= 82) return ['Showers', 'w-rain'];
  if (code === 85 || code === 86) return ['Snow showers', 'w-snow'];
  if (code === 95) return ['Thunderstorms', 'w-bolt'];
  if (code === 96 || code === 99) return ['Thunderstorms, hail', 'w-bolt'];
  return ['Unknown', 'w-cloud'];
}

async function getJSON(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** City search for the picker. Returns [{ name, admin, country, lat, lon }]. */
export async function searchCities(q) {
  const j = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
  return (j.results || []).map((r) => ({
    name: r.name, admin: r.admin1 || '', country: r.country_code || r.country || '', lat: r.latitude, lon: r.longitude,
  }));
}

export async function refreshWeather(force = false) {
  const c = settings.city;
  if (!c || !weatherOn() || weather.busy) return;
  const d = weather.data;
  if (!force && d && d.key === cityKey(c) && Date.now() - d.at < FRESH_MS) return;
  if (!navigator.onLine) { weather.status = 'offline'; return notify(); }
  weather.busy = true;
  try {
    const j = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lon}`
      + '&current=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min'
      + '&temperature_unit=fahrenheit&timezone=auto&forecast_days=1');
    weather.data = {
      key: cityKey(c), at: Date.now(),
      temp: Math.round(j.current.temperature_2m), code: j.current.weather_code, day: j.current.is_day,
      hi: Math.round(j.daily.temperature_2m_max[0]), lo: Math.round(j.daily.temperature_2m_min[0]),
    };
    try { localStorage.setItem(KEY, JSON.stringify(weather.data)); } catch { /* storage full: keep in memory */ }
    weather.status = 'ok';
  } catch (err) {
    console.warn('Weather failed', err);
    weather.status = 'error';
  } finally {
    weather.busy = false;
    notify();
  }
}
