// Stocks. Every free quote service needs an API key, and a key placed in a web page is visible
// to anyone who opens the page. So prices have to come through a small server function that holds
// the key (planned: a Base44 backend function, see README). Until that is connected there are no
// prices, and the widget says so instead of showing made-up numbers.
import { settings } from './store.js';

export const stocks = {
  provider: null,   // set when the server function is connected
  quotes: null,     // { AAPL: { price, change, pct }, ... }
  updated: null,    // Date.now() of the last successful fetch
};

export const stocksOn = () => settings.conn?.stocks !== false;

/** "aapl, msft" → ["AAPL", "MSFT"] (letters, digits, dot and dash only; at most 8). */
export function parseTickers(raw) {
  const seen = new Set();
  for (const t of String(raw || '').toUpperCase().split(/[\s,;]+/)) {
    if (/^[A-Z0-9.\-]{1,8}$/.test(t)) seen.add(t);
  }
  return [...seen].slice(0, 8);
}
