import { settings, saveSettingsSoon } from './store.js';
import { run, SPRING } from './motion.js';

// A Smart Stack, like the one on the iPhone Home Screen and in StandBy: a column of widgets
// of which one fills the frame. Dragging up or down moves the whole column with your finger
// (rubber-banding at the ends) and releases onto the nearest widget on a spring.
// Each stack remembers which widget it was left on.
export class Stack {
  constructor(el, name, items) {
    this.el = el;
    this.name = name;
    el.dataset.stack = name;
    el.classList.add('stack');
    this.y = 0;
    this.anim = null;
    this.index = 0;
    this.setItems(items);
    window.addEventListener('resize', () => { this.stop(); this.place(); });
  }

  /** items: [{ id, label, make(host) -> widget }]. Builds one full-size slot per widget. */
  setItems(items) {
    this.anim?.cancel();
    this.anim = null;
    this.el.innerHTML = '<div class="stack-track"></div><div class="stack-dots chrome" aria-hidden="true"></div>';
    this.track = this.el.firstChild;
    this.dotsEl = this.el.lastChild;
    this.entries = items.map((it) => {
      const slot = document.createElement('div');
      slot.className = 'stack-item';
      const host = document.createElement('div');
      host.className = 'widget';
      slot.appendChild(host);
      this.track.appendChild(slot);
      return { id: it.id, label: it.label, widget: it.make(host) };
    });
    const saved = settings.stacks?.[this.name] | 0;
    this.index = Math.min(Math.max(saved, 0), this.entries.length - 1);
    this.place();
    this.paintDots();
    this.cur()?.tick?.(new Date(), true);
  }

  get h() { return this.el.offsetHeight; }
  cur() { return this.entries[this.index]?.widget; }
  item(id) { return this.entries.find((e) => e.id === id)?.widget; }
  widgets() { return this.entries.map((e) => e.widget); }

  set(y) {
    this.y = y;
    this.track.style.transform = `translate3d(0, ${y}px, 0)`;
  }
  place() { this.set(-this.index * this.h); }
  measure() { return new DOMMatrix(getComputedStyle(this.track).transform).m42; }
  // While a spring runs, the true position lives on the compositor; read it back.
  live() { return this.anim ? new DOMMatrix(getComputedStyle(this.track).transform).m42 : this.y; }
  stop() {
    if (!this.anim) return false;
    const y = this.live();
    this.anim.cancel();
    this.anim = null;
    this.set(y);
    return true;
  }
  /** Catch a stack that is still moving. Returns true if it was moving. */
  grab() { return this.stop(); }

  // Neighbouring widgets get fresh data when a drag starts, so nothing stale slides into view.
  prepare() {
    const now = new Date();
    for (const i of [this.index - 1, this.index + 1]) this.entries[i]?.widget.tick?.(now);
  }

  rubber(y) {
    const d = this.h;
    const min = -(this.entries.length - 1) * d;
    const band = (over) => (1 - 1 / ((over * 0.55) / d + 1)) * d; // Apple's rubber-band formula
    if (y > 0) return band(y);
    if (y < min) return min - band(min - y);
    return y;
  }
  drag(dy, base) { this.set(this.rubber(base + dy)); }

  /** Finger lifted. velocity is px/s (negative = moving up). */
  release(velocity = 0) {
    const H = this.h || 1;
    let target = Math.abs(velocity) > 450 ? this.index + (velocity < 0 ? 1 : -1) : Math.round(-this.y / H);
    target = Math.max(this.index - 1, Math.min(this.index + 1, target)); // one widget per swipe
    this.go(target, velocity);
  }
  step(dir) {
    this.prepare();
    this.go(this.index + dir);
  }

  go(i, velocity = 0) {
    i = Math.max(0, Math.min(this.entries.length - 1, i));
    this.index = i;
    settings.stacks = { ...settings.stacks, [this.name]: i };
    saveSettingsSoon();
    this.paintDots();
    this.cur()?.tick?.(new Date());
    const to = -i * this.h;
    const from = this.live();
    this.anim?.cancel();
    this.anim = null;
    if (Math.abs(from - to) < 0.5) return this.set(to);
    this.anim = run(this.track, (p) => ({ transform: `translate3d(0, ${p}px, 0)` }), SPRING.page,
      { from, to, velocity, commit: () => { this.anim = null; this.set(to); } });
  }

  paintDots() {
    this.dotsEl.innerHTML = this.entries.map((_, i) => `<i class="${i === this.index ? 'on' : ''}"></i>`).join('');
    this.dotsEl.hidden = this.entries.length < 2;
  }

  refresh() { this.widgets().forEach((w) => w.refresh?.()); }
}
