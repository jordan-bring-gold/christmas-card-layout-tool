/* ==========================================================================
   SECTION 00 — CORE: units, DOM helpers, events, toasts, tooltips, modals
   ========================================================================== */
'use strict';

const PT_PER_IN = 72;
const PT_PER_CM = 72 / 2.54;
const TWIPS_PER_PT = 20;
const EMU_PER_PT = 12700;
const PX_PER_PT = 96 / 72;
const TEST_MODE = /[?&]test\b/.test(location.search);

/* ---------- unit conversions (geometry is stored in points) ---------- */
const Units = {
  ptPer(u) { return u === 'cm' ? PT_PER_CM : PT_PER_IN; },
  toUnit(pt, u) { return pt / Units.ptPer(u); },
  fromUnit(v, u) { return v * Units.ptPer(u); },
  label(u) { return u === 'cm' ? 'cm' : 'in'; },
  fmt(pt, u, digits) {
    const d = digits == null ? (u === 'cm' ? 2 : 3) : digits;
    return +Units.toUnit(pt, u).toFixed(d) + '';
  },
  fmtL(pt, u) { return Units.fmt(pt, u, 2) + ' ' + Units.label(u); },
  ptToTwips(pt) { return Math.round(pt * TWIPS_PER_PT); },
  ptToEmu(pt) { return Math.round(pt * EMU_PER_PT); },
  inToPt(i) { return i * PT_PER_IN; },
};

/* ---------- small helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round = (v, d = 3) => { const f = 10 ** d; return Math.round(v * f) / f; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const deepClone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));
const uid = (p = 'i') => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
const deg2rad = d => d * Math.PI / 180;
function hashStr(s) { // FNV-1a 32bit -> base36
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
function debounce(fn, ms) {
  let t = null;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
  d.flush = (...a) => { if (t) { clearTimeout(t); t = null; fn(...a); } };
  d.cancel = () => { clearTimeout(t); t = null; };
  d.pending = () => !!t;
  return d;
}
function escXml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]))
    // strip characters that are illegal in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
}
const escHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function hexToRgb(hex) {
  let h = String(hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16) || 0;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgba(hex, a) { const c = hexToRgb(hex); return `rgba(${c.r},${c.g},${c.b},${a})`; }
function hex6(hex) { const c = hexToRgb(hex); return ((1 << 24) | (c.r << 16) | (c.g << 8) | c.b).toString(16).slice(1).toUpperCase(); }
function safeFileName(s) { return String(s).replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Untitled'; }
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ---------- element builder ---------- */
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k in e && typeof v !== 'string') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

/* ---------- event bus ---------- */
const Bus = {
  m: new Map(),
  on(ev, fn) { if (!this.m.has(ev)) this.m.set(ev, new Set()); this.m.get(ev).add(fn); return () => this.m.get(ev).delete(fn); },
  emit(ev, ...a) { const s = this.m.get(ev); if (s) for (const fn of [...s]) { try { fn(...a); } catch (e) { console.error(ev, e); } } },
};

/* ---------- toasts ---------- */
function toast(msg, kind = '', ms = 3500) {
  const t = el('div', { class: 'toast ' + kind });
  if (toast.muted) return t;   // the self-test silences toasts while it runs
  if (typeof msg === 'string') t.textContent = msg; else t.append(msg);
  $('#toasts').append(t);
  setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 320); }, ms);
  return t;
}

/* ---------- tooltips: any element with data-tip ---------- */
const Tip = {
  timer: 0, cur: null,
  init() {
    const tip = $('#tip');
    document.addEventListener('pointerover', e => {
      const t = e.target.closest && e.target.closest('[data-tip]');
      if (t === this.cur) return;
      this.cur = t; clearTimeout(this.timer); tip.hidden = true;
      if (!t) return;
      this.timer = setTimeout(() => {
        if (this.cur !== t || !document.contains(t)) return;
        tip.textContent = t.getAttribute('data-tip');
        tip.hidden = false;
        const r = t.getBoundingClientRect();
        const tw = tip.offsetWidth, th = tip.offsetHeight;
        let x = r.left + r.width / 2 - tw / 2, y = r.bottom + 6;
        if (y + th > innerHeight - 4) y = r.top - th - 6;
        tip.style.left = clamp(x, 4, innerWidth - tw - 4) + 'px';
        tip.style.top = clamp(y, 4, innerHeight - th - 4) + 'px';
      }, 450);
    });
    document.addEventListener('pointerdown', () => { clearTimeout(this.timer); tip.hidden = true; }, true);
  },
};

/* ---------- modal dialogs ---------- */
const Modal = {
  stack: [],
  open({ title, body, buttons = [], onClose, width, cls }) {
    const back = $('#modalBack');
    back.hidden = false;
    const m = el('div', { class: 'modal ' + (cls || ''), role: 'dialog' });
    if (width) m.style.width = `min(${width}px, 94vw)`;
    const close = (v) => {
      if (!m.isConnected) return;
      m.remove();
      this.stack = this.stack.filter(x => x !== m);
      if (!this.stack.length) back.hidden = true;
      else this.stack[this.stack.length - 1].hidden = false;
      onClose && onClose(v);
    };
    m._close = close;
    const hdr = el('header', null, el('span', { text: title }), el('button', { class: 'x', text: '×', onclick: () => close(null), 'data-tip': 'Close (Esc)' }));
    const mb = el('div', { class: 'mbody' });
    if (typeof body === 'string') mb.innerHTML = body; else if (body) mb.append(body);
    const ft = el('footer');
    for (const b of buttons) {
      const btn = el('button', { class: 'btn ' + (b.cls || ''), text: b.label, 'data-tip': b.tip || null });
      btn.onclick = async () => {
        if (b.onClick) { const r = await b.onClick(btn, m); if (r === false) return; }
        close(b.value !== undefined ? b.value : b.label);
      };
      ft.append(btn);
    }
    m.append(hdr, mb);
    if (buttons.length) m.append(ft);
    for (const s of this.stack) s.hidden = true;
    back.append(m);
    this.stack.push(m);
    const f = m.querySelector('input,select,textarea,button.primary');
    if (f) setTimeout(() => f.focus(), 30);
    return { el: m, body: mb, footer: ft, close };
  },
  closeTop() { const m = this.stack[this.stack.length - 1]; if (m) m._close(null); },
  isOpen() { return this.stack.length > 0; },
  confirm(title, text, okLabel = 'OK', danger = false) {
    return new Promise(res => {
      this.open({
        title, body: el('div', { html: text }),
        buttons: [{ label: 'Cancel', value: false }, { label: okLabel, cls: danger ? 'primary' : 'green', value: true }],
        onClose: v => res(v === true),
      });
    });
  },
  prompt(title, label, value = '') {
    return new Promise(res => {
      const inp = el('input', { type: 'text', value, style: { width: '100%' } });
      const d = this.open({
        title, body: el('div', { class: 'col' }, el('label', { text: label }), inp),
        buttons: [{ label: 'Cancel', value: null }, { label: 'OK', cls: 'green', onClick: () => { d.close(inp.value); return false; } }],
        onClose: v => res(v == null ? null : String(v)),
      });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') d.close(inp.value); });
      setTimeout(() => { inp.focus(); inp.select(); }, 40);
    });
  },
  choice(title, html, choices) {
    return new Promise(res => {
      this.open({ title, body: el('div', { html }), buttons: choices.map(c => ({ label: c.label, cls: c.cls, value: c.value, tip: c.tip })), onClose: v => res(v) });
    });
  },
};

/* ---------- context / dropdown menus ---------- */
const Menu = {
  cur: null,
  open(x, y, entries) {
    this.close();
    const m = el('div', { class: 'menu', role: 'menu' });
    for (const e of entries) {
      if (!e) continue;
      if (e === '-') { m.append(el('hr')); continue; }
      const b = el('button', { disabled: !!e.disabled, class: e.cls || '', 'data-tip': e.tip || null },
        el('span', { text: e.label }), e.key ? el('span', { class: 'k', text: e.key }) : null);
      b.onclick = ev => { ev.stopPropagation(); this.close(); e.action && e.action(); };
      m.append(b);
    }
    document.body.append(m);
    const w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = clamp(x, 4, innerWidth - w - 4) + 'px';
    m.style.top = clamp(y, 4, innerHeight - h - 4) + 'px';
    this.cur = m;
    setTimeout(() => {
      const off = ev => { if (!m.contains(ev.target)) { this.close(); } };
      m._off = off;
      document.addEventListener('pointerdown', off, true);
    }, 0);
    return m;
  },
  close() {
    if (this.cur) {
      document.removeEventListener('pointerdown', this.cur._off, true);
      this.cur.remove(); this.cur = null;
    }
  },
};

/* ---------- canvas factory (works in window and worker) ---------- */
function mkCanvas(w, h) {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  return new OffscreenCanvas(w, h);
}

/* ---------- text measuring for captions (shared by screen, print, export) ---------- */
const TextMeasure = {
  ctx: null,
  font(c, sizePt) {
    return `${c.italic ? 'italic ' : ''}${c.bold ? 'bold ' : ''}${sizePt}px "${c.font}", "Segoe UI", Arial, sans-serif`;
  },
  width(str, c) {
    if (!this.ctx) this.ctx = new OffscreenCanvas(4, 4).getContext('2d');
    this.ctx.font = this.font(c, 100);
    return this.ctx.measureText(str).width * c.size / 100;
  },
  /** wrap text into lines that fit maxW (pt) */
  wrap(text, c, maxW) {
    const out = [];
    const limit = Math.max(4, maxW * 0.97);
    for (const para of String(text || '').split(/\r?\n/)) {
      if (!para.length) { out.push(''); continue; }
      const words = para.split(/(\s+)/);
      let line = '';
      for (const w of words) {
        if (!w.length) continue;
        const test = line + w;
        if (this.width(test.replace(/\s+$/, ''), c) <= limit || !line.trim().length) {
          // a single over-long word: break it by characters
          if (!line.trim().length && this.width(w, c) > limit && !/^\s+$/.test(w)) {
            let chunk = line;
            for (const ch of w) {
              if (this.width(chunk + ch, c) > limit && chunk.trim().length) { out.push(chunk.replace(/\s+$/, '')); chunk = ''; }
              chunk += ch;
            }
            line = chunk;
          } else line = test;
        } else {
          out.push(line.replace(/\s+$/, ''));
          line = /^\s+$/.test(w) ? '' : w;
        }
      }
      out.push(line.replace(/\s+$/, ''));
    }
    return out;
  },
};
