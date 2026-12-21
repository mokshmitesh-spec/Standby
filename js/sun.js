// Sunrise and sunset from latitude/longitude, computed on the phone (no network).
// This is the standard "Almanac for Computers" algorithm, accurate to within a few minutes.
// Returns local clock hours as decimals (7.25 = 7:15), or null when the sun doesn't rise or
// set that day (polar summer or winter).

const RAD = Math.PI / 180;
const norm = (x, n) => ((x % n) + n) % n;

function eventUT(dayOfYear, lat, lon, rising) {
  const lngHour = lon / 15;
  const t = dayOfYear + ((rising ? 6 : 18) - lngHour) / 24;
  const M = 0.9856 * t - 3.289;                                   // sun's mean anomaly
  const L = norm(M + 1.916 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 282.634, 360); // true longitude
  let RA = norm(Math.atan(0.91764 * Math.tan(L * RAD)) / RAD, 360);   // right ascension
  RA += Math.floor(L / 90) * 90 - Math.floor(RA / 90) * 90;           // same quadrant as L
  RA /= 15;
  const sinDec = 0.39782 * Math.sin(L * RAD);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(90.833 * RAD) - sinDec * Math.sin(lat * RAD)) / (cosDec * Math.cos(lat * RAD));
  if (cosH > 1 || cosH < -1) return null;                              // sun never rises / never sets
  const H = (rising ? 360 - Math.acos(cosH) / RAD : Math.acos(cosH) / RAD) / 15;
  const T = H + RA - 0.06571 * t - 6.622;
  return norm(T - lngHour, 24);                                        // UTC hours
}

const cache = new Map();

export function sunTimes(date, lat, lon) {
  const y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
  const key = `${y}-${m}-${d}|${lat}|${lon}`;
  if (cache.has(key)) return cache.get(key);
  const day = Math.round((Date.UTC(y, m, d) - Date.UTC(y, 0, 0)) / 864e5);
  const toLocal = (ut) => {
    const dt = new Date(Date.UTC(y, m, d) + ut * 3600e3);
    return dt.getHours() + dt.getMinutes() / 60;
  };
  const up = eventUT(day, lat, lon, true);
  const down = eventUT(day, lat, lon, false);
  const res = up == null || down == null ? null : { sunrise: toLocal(up), sunset: toLocal(down) };
  cache.set(key, res);
  return res;
}
