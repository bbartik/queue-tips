// Dependency-free canvas charts: a line chart (one y-axis, always) and an
// event-lane chart. Both draw the static plot once onto a base canvas and the
// cursor/crosshair onto an overlay canvas, so scrubbing never re-plots.

const INK2 = '#9c9c9c', GRID = '#303030', AXIS = '#474747', SURF = '#191919';
const FONT = '11px "IBM Plex Mono", ui-monospace, monospace';

export function niceStep(range, target = 5) {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}
export const fmtBytes = (b) => {
  if (b == null || !isFinite(b)) return '—';
  const a = Math.abs(b);
  if (a >= 2 ** 30) return (b / 2 ** 30).toFixed(2) + ' GB';
  if (a >= 2 ** 20) return (b / 2 ** 20).toFixed(a >= 10 * 2 ** 20 ? 1 : 2) + ' MB';
  if (a >= 2 ** 10) return (b / 2 ** 10).toFixed(a >= 100 * 2 ** 10 ? 0 : 1) + ' KB';
  return Math.round(b) + ' B';
};
export const fmtUs = (us) => {
  if (us == null || !isFinite(us)) return '—';
  if (us >= 10000) return (us / 1000).toFixed(1) + ' ms';
  if (us >= 1000) return (us / 1000).toFixed(2) + ' ms';
  if (us >= 100) return us.toFixed(0) + ' µs';
  if (us >= 10) return us.toFixed(1) + ' µs';
  return us.toFixed(2) + ' µs';
};

function setupCanvas(cv, w, h) {
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  cv.style.height = h + 'px';
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

class Base {
  constructor(wrap, opts) {
    this.wrap = wrap; this.opts = opts;
    this.base = document.createElement('canvas');
    this.over = document.createElement('canvas');
    this.over.style.position = 'absolute'; this.over.style.inset = '0';
    this.tip = document.createElement('div'); this.tip.className = 'tip';
    wrap.append(this.base, this.over, this.tip);
    this.m = { l: opts.marginLeft ?? 66, r: 14, t: 10, b: 28 };
    this.cursor = 0;
    new ResizeObserver(() => this.render()).observe(wrap);
    this.over.addEventListener('mousemove', (e) => this.hover(e));
    this.over.addEventListener('mouseleave', () => { this.tip.style.display = 'none'; this.hoverIdx = null; this.drawOverlay(); });
    this.over.addEventListener('click', (e) => { const i = this.idxAt(e); if (i != null && this.opts.onSeek) this.opts.onSeek(i); });
  }
  get W() { return this.wrap.clientWidth; }
  get H() { return this.opts.height || 240; }
  x(t) { const { l, r } = this.m; const t1 = this.t[this.t.length - 1] || 1; return l + (t / t1) * (this.W - l - r); }
  idxAt(e) {
    if (!this.t || !this.t.length) return null;
    const rect = this.over.getBoundingClientRect();
    const px = e.clientX - rect.left; const { l, r } = this.m;
    const frac = Math.min(1, Math.max(0, (px - l) / (this.W - l - r)));
    const target = frac * this.t[this.t.length - 1];
    let lo = 0, hi = this.t.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (this.t[mid] < target) lo = mid; else hi = mid; }
    return target - this.t[lo] < this.t[hi] - target ? lo : hi;
  }
  xAxis(ctx) {
    const { l, r, t, b } = this.m, H = this.H, W = this.W;
    const t1 = this.t[this.t.length - 1] || 1;
    const step = niceStep(t1, Math.max(3, Math.floor((W - l - r) / 90)));
    ctx.fillStyle = INK2; ctx.font = FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let v = 0; v <= t1 + 1e-9; v += step) {
      const px = this.x(v);
      ctx.fillText(v >= 1000 && step >= 1000 ? (v / 1000) + ' ms' : Math.round(v) + ' µs', px, H - b + 8);
    }
    ctx.strokeStyle = AXIS; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(l, H - b + .5); ctx.lineTo(W - r, H - b + .5); ctx.stroke();
  }
  setCursor(i) { this.cursor = i; this.drawOverlay(); }
  drawCursorLine(ctx) {
    if (!this.t || !this.t.length) return;
    const { t, b } = this.m;
    const px = Math.round(this.x(this.t[Math.min(this.cursor, this.t.length - 1)])) + .5;
    ctx.strokeStyle = 'rgba(239,239,239,.55)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(px, t); ctx.lineTo(px, this.H - b); ctx.stroke(); ctx.setLineDash([]);
    if (this.hoverIdx != null) {
      const hx = Math.round(this.x(this.t[this.hoverIdx])) + .5;
      ctx.strokeStyle = 'rgba(239,239,239,.25)';
      ctx.beginPath(); ctx.moveTo(hx, t); ctx.lineTo(hx, this.H - b); ctx.stroke();
    }
  }
}

export class LineChart extends Base {
  setData({ t, series, refs = [], bands = [], yMax = null, yFormat = fmtBytes }) {
    this.t = t; this.series = series; this.refs = refs; this.bands = bands; this.yFmt = yFormat; this.yMaxFixed = yMax;
    this.render();
  }
  y(v) { const { t, b } = this.m; return this.H - b - (v / this.ymax) * (this.H - b - t); }
  render() {
    if (!this.t) return;
    const W = this.W, H = this.H; if (W <= 0) return;
    const ctx = setupCanvas(this.base, W, H); setupCanvas(this.over, W, H);
    const { l, r, t, b } = this.m;
    let mx = 0;
    for (const s of this.series) for (const v of s.values) if (v != null && v > mx) mx = v;
    for (const rf of this.refs) if (rf.y != null && rf.y > mx && rf.y < mx * 3) mx = rf.y;
    this.ymax = this.yMaxFixed ?? (mx > 0 ? mx * 1.12 : 1);
    ctx.clearRect(0, 0, W, H);
    // grid + y ticks
    let step = niceStep(this.ymax, 4);
    if (this.yFmt === fmtBytes) { const u = this.ymax >= 2 ** 21 ? 2 ** 20 : 2 ** 10; step = niceStep(this.ymax / u, 4) * u; }
    ctx.font = FONT; ctx.fillStyle = INK2; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = 0; v <= this.ymax + 1e-9; v += step) {
      const py = Math.round(this.y(v)) + .5;
      ctx.strokeStyle = GRID; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(l, py); ctx.lineTo(W - r, py); ctx.stroke();
      ctx.fillText(this.yFmt(v), l - 8, py);
    }
    // bands (e.g. ECN min..max)
    for (const bd of this.bands) {
      if (bd.y0 > this.ymax) continue;
      const y0 = this.y(Math.min(bd.y1, this.ymax)), y1 = this.y(bd.y0);
      ctx.fillStyle = bd.color; ctx.fillRect(l, y0, W - l - r, y1 - y0);
      ctx.fillStyle = bd.ink || INK2; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(bd.label, l + 6, y0 - 2);
    }
    // horizontal refs
    for (const rf of this.refs) {
      if (rf.y == null || rf.y > this.ymax) continue;
      const py = Math.round(this.y(rf.y)) + .5;
      ctx.strokeStyle = rf.color; ctx.lineWidth = 1; ctx.setLineDash(rf.dash || [5, 4]);
      ctx.beginPath(); ctx.moveTo(l, py); ctx.lineTo(W - r, py); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = rf.ink || rf.color; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
      ctx.fillText(rf.label, W - r - 4, py - 3);
    }
    this.xAxis(ctx);
    // series
    for (const s of this.series) {
      ctx.strokeStyle = s.color; ctx.lineWidth = s.width ?? 2; ctx.setLineDash(s.dash || []);
      ctx.lineJoin = 'round';
      ctx.beginPath(); let pen = false;
      for (let i = 0; i < this.t.length; i++) {
        const v = s.values[i];
        if (v == null) { pen = false; continue; }
        const px = this.x(this.t[i]), py = this.y(Math.min(v, this.ymax));
        if (!pen) { ctx.moveTo(px, py); pen = true; } else ctx.lineTo(px, py);
      }
      ctx.stroke(); ctx.setLineDash([]);
    }
    this.drawOverlay();
  }
  drawOverlay() {
    if (!this.t) return;
    const ctx = this.over.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, this.W, this.H);
    this.drawCursorLine(ctx);
    const i = Math.min(this.cursor, this.t.length - 1);
    for (const s of this.series) {
      if (s.noDot) continue;
      const v = s.values[i]; if (v == null) continue;
      const px = this.x(this.t[i]), py = this.y(Math.min(v, this.ymax));
      ctx.fillStyle = s.color; ctx.strokeStyle = SURF; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }
  hover(e) {
    const i = this.idxAt(e); if (i == null) return;
    this.hoverIdx = i; this.drawOverlay();
    const rows = this.series.map((s) => `<div class="r"><span><i class="swatch" style="background:${s.color}"></i> ${s.name}</span><span>${this.yFmt(s.values[i])}</span></div>`).join('');
    const limRows = (this.opts.tipExtra ? this.opts.tipExtra(i) : '');
    this.tip.innerHTML = `<div style="color:#9c9c9c;margin-bottom:4px">t = ${fmtUs(this.t[i])}</div>${rows}${limRows}`;
    this.tip.style.display = 'block';
    const rect = this.over.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const tw = this.tip.offsetWidth;
    this.tip.style.left = (px + 16 + tw > this.W ? px - tw - 16 : px + 16) + 'px';
    this.tip.style.top = Math.max(0, e.clientY - rect.top - 30) + 'px';
  }
}

export class LaneChart extends Base {
  constructor(wrap, opts) { super(wrap, { marginLeft: 150, ...opts }); }
  setData({ t, lanes }) { this.t = t; this.lanes = lanes; this.render(); }
  get H() { return this.m.t + this.m.b + (this.lanes ? this.lanes.length : 4) * 26; }
  render() {
    if (!this.t) return;
    const W = this.W, H = this.H; if (W <= 0) return;
    const ctx = setupCanvas(this.base, W, H); setupCanvas(this.over, W, H);
    const { l, r, t } = this.m;
    ctx.clearRect(0, 0, W, H);
    this.lanes.forEach((ln, li) => {
      const y0 = t + li * 26;
      ctx.fillStyle = '#202020'; ctx.fillRect(l, y0 + 4, W - l - r, 18);
      ctx.fillStyle = INK2; ctx.font = FONT; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(ln.label, l - 10, y0 + 13);
      const mx = ln.kind === 'mag' ? Math.max(...ln.values, 1e-9) : 1;
      for (let i = 0; i < this.t.length - 1; i++) {
        const v = ln.values[i]; if (!v) continue;
        const x0 = this.x(this.t[i]), x1 = Math.max(x0 + 1, this.x(this.t[i + 1]));
        ctx.globalAlpha = ln.kind === 'mag' ? 0.25 + 0.75 * (v / mx) : 0.9;
        ctx.fillStyle = ln.color; ctx.fillRect(x0, y0 + 4, x1 - x0 + .5, 18);
      }
      ctx.globalAlpha = 1;
    });
    this.xAxis(ctx);
    this.drawOverlay();
  }
  drawOverlay() {
    if (!this.t) return;
    const ctx = this.over.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, this.W, this.H);
    this.drawCursorLine(ctx);
  }
  hover(e) {
    const i = this.idxAt(e); if (i == null) return;
    this.hoverIdx = i; this.drawOverlay();
    const rows = this.lanes.map((ln) => `<div class="r"><span><i class="swatch" style="background:${ln.color}"></i> ${ln.label}</span><span>${ln.fmt ? ln.fmt(ln.values[i]) : (ln.values[i] ? 'yes' : '—')}</span></div>`).join('');
    this.tip.innerHTML = `<div style="color:#9c9c9c;margin-bottom:4px">t = ${fmtUs(this.t[i])}</div>${rows}`;
    this.tip.style.display = 'block';
    const rect = this.over.getBoundingClientRect(); const px = e.clientX - rect.left; const tw = this.tip.offsetWidth;
    this.tip.style.left = (px + 16 + tw > this.W ? px - tw - 16 : px + 16) + 'px';
    this.tip.style.top = Math.max(0, e.clientY - rect.top - 30) + 'px';
  }
}
