// Small builders for iOS-style controls. Each returns an HTML string.
// Apple pattern: "inset grouped" lists. A small uppercase header, rounded rows
// separated by hairlines, and an optional footnote underneath.
import { esc } from './widgets.js';

// Icons are my own drawings (see the <symbol> sprite in index.html), not SF Symbols.
export const icon = (name, cls = '') =>
  `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// Settings-app style coloured square with a white glyph.
export const tile = (name, color) => `<span class="tile" style="--tile:${color}">${icon(name)}</span>`;

export const group = (header, rows, footer = '') => `
  <section class="group">
    ${header ? `<h3 class="gh">${esc(header)}</h3>` : ''}
    <div class="list">${rows}</div>
    ${footer ? `<p class="gf">${footer}</p>` : ''}
  </section>`;

// A list row: optional icon tile, a label, and whatever control goes on the right.
export const row = ({ tile: t = '', label = '', control = '', id = '', act = '', data = '', cls = '' }) => `
  <div class="row ${t ? 'has-tile' : ''} ${cls}" ${id ? `id="${id}"` : ''} ${act ? `data-act="${act}"` : ''} ${data}>
    ${t}<span class="rl">${label}</span>${control ? `<span class="rc">${control}</span>` : ''}
  </div>`;

export const toggle = (key, on) =>
  `<label class="switch"><input type="checkbox" data-key="${key}" ${on ? 'checked' : ''}><span></span></label>`;

export const segmented = (key, options, current) =>
  `<div class="seg" role="radiogroup" data-key="${key}" style="--n:${options.length};--i:${Math.max(0, options.findIndex(([v]) => String(v) === String(current)))}"><i class="seg-thumb"></i>${options.map(([v, l]) =>
    `<button type="button" role="radio" aria-checked="${String(current) === String(v)}" data-v="${v}" class="${String(current) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;

// Pull-down menu look: the value in grey with an up/down chevron. The real <select>
// sits invisibly on top, so iOS shows its own native picker.
export const picker = (key, options, current) =>
  `<span class="pick"><select data-key="${key}" aria-label="${esc(key)}">${options.map(([v, l]) =>
    `<option value="${esc(v)}" ${String(current) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${icon('chevron-updown', 'sm')}</span>`;

export const swatches = (key, colors, current) =>
  `<div class="swatches" data-key="${key}">${colors.map((c) =>
    `<button type="button" data-v="${c}" style="--c:${c}" class="${String(current).toLowerCase() === c ? 'on' : ''}" aria-label="Colour ${c}"></button>`).join('')}
    <label class="custom" title="Custom colour"><input type="color" data-key="${key}" value="${current}"></label></div>`;

export const slider = (key, min, max, step, value) =>
  `<input type="range" class="slider" min="${min}" max="${max}" step="${step}" data-key="${key}" value="${value}" style="--pct:${((value - min) / (max - min)) * 100}%">`;

// Sheet navigation bar: [left action]  Title  [right action]
export const navBar = (title, left = '', right = '') =>
  `<header class="nav"><div class="nl">${left}</div><h2>${esc(title)}</h2><div class="nr">${right}</div></header>`;
