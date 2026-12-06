// SVG topology: switches, links, per-egress-queue gauges, packet particles
// whose density follows link utilization, CE-marked particles, drop flashes
// and PAUSE overlays. build() once per simulation, frame() every animation tick.

import { fmtBytes, fmtUs } from './charts.js';

const NS = 'http://www.w3.org/2000/svg';
const C = {
  L1U: '#338ced', SPD: '#e76624', L2R: '#00a888', L2V: '#9887ef',
  burst: '#d9d9d9', victim: '#9887ef', marked: '#fbb315', pause: '#f18a59', drop: '#dc3c3d',
  link: '#3a3a3a', sw: '#222', swRing: 'rgba(255,255,255,.16)', ink: '#efefef', ink2: '#9c9c9c',
};
const MAX_DOTS = 9;

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
const txt = (parent, x, y, s, attrs = {}) => { const t = el('text', { x, y, fill: C.ink2, 'font-size': 12, 'font-family': 'IBM Plex Mono, monospace', ...attrs }, parent); t.textContent = s; return t; };

export class Topology {
  constructor(svg) { this.svg = svg; svg.setAttribute('viewBox', '0 0 1000 450'); }

  build(res) {
    const svg = this.svg; svg.innerHTML = '';
    const d = res.derived, c = d.c;
    this.res = res; this.c = c;
    const U = c.uplinks, N = c.senders;
    const gLinks = el('g', {}, svg), gDots = el('g', {}, svg), gNodes = el('g', {}, svg), gGauge = el('g', {}, svg), gOver = el('g', {}, svg);
    this.links = [];

    const L1 = { x: 250, y: 236 }, L2 = { x: 750, y: 236 };
    const spW = U > 4 ? 64 : 92;
    const spX = (j) => (U === 1 ? 500 : 340 + (320 * j) / (U - 1));
    const shown = Math.min(N, 8);
    const hX = (i) => (shown === 1 ? 220 : 50 + (300 * i) / (shown - 1));
    const R = { x: 700, y: 392 }, R2 = { x: 850, y: 392 }, V = { x: 420, y: 392 };

    const addLink = (a, b, kind, idx) => {
      const line = el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: C.link, 'stroke-width': 2.5, 'stroke-linecap': 'round' }, gLinks);
      const dots = Array.from({ length: MAX_DOTS }, () => el('circle', { r: 3.2, fill: C.burst, opacity: 0 }, gDots));
      const L = { a, b, kind, idx, line, dots };
      this.links.push(L); return L;
    };
    // links
    for (let i = 0; i < shown; i++) addLink({ x: hX(i), y: 372 }, { x: L1.x - 50 + (100 * i) / Math.max(1, shown - 1), y: L1.y + 22 }, 'host');
    if (c.victim) addLink({ x: V.x, y: 372 }, { x: L1.x + 64, y: L1.y + 22 }, 'vhost');
    for (let j = 0; j < U; j++) {
      addLink({ x: L1.x - 40 + (80 * j) / Math.max(1, U - 1), y: L1.y - 22 }, { x: spX(j) - 10, y: 92 }, 'up', j);
      addLink({ x: spX(j) + 10, y: 92 }, { x: L2.x - 40 + (80 * j) / Math.max(1, U - 1), y: L2.y - 22 }, 'down', j);
    }
    addLink({ x: L2.x - 30, y: L2.y + 22 }, { x: R.x, y: 372 }, 'rx');
    if (c.victim) addLink({ x: L2.x + 40, y: L2.y + 22 }, { x: R2.x, y: 372 }, 'vrx');

    // nodes
    const box = (cx, cy, w, h, label, sub, tc) => {
      el('rect', { x: cx - w / 2, y: cy - h / 2, width: w, height: h, rx: 8, fill: C.sw, stroke: C.swRing }, gNodes);
      txt(gNodes, cx, cy + (sub ? -1 : 4.5), label, { 'text-anchor': 'middle', fill: C.ink, 'font-size': 13.5, 'font-weight': 600 });
      if (sub) txt(gNodes, cx, cy + 14, sub, { 'text-anchor': 'middle', 'font-size': 10 });
      if (tc) {
        const bad = tc.bad;
        const g = el('g', {}, gNodes);
        const tw = tc.text.length * 6.8 + 12;
        el('rect', { x: cx + w / 2 - tw + 4, y: cy - h / 2 - 11, width: tw, height: 18, rx: 5, fill: bad ? '#3a1818' : '#1d2a1f', stroke: bad ? C.drop : (tc.ll ? '#0aac23' : C.swRing) }, g);
        txt(g, cx + w / 2 - tw / 2 + 4, cy - h / 2 + 2, tc.text, { 'text-anchor': 'middle', 'font-size': 11, fill: bad ? '#f08788' : C.ink });
      }
    };
    const tcs = d.burstQ.tc;
    const ll = (tc) => c.pfc && tc === c.losslessTc;
    const mismatch = c.pfc && (ll(tcs.leaf1) !== ll(tcs.spine) || ll(tcs.spine) !== ll(tcs.leaf2));
    const tag = (tc) => ({ text: `TC${tc}${ll(tc) ? ' no-drop' : ''}`, ll: ll(tc), bad: mismatch && !ll(tc) });
    box(L1.x, L1.y, 150, 48, 'leaf1', d.leafP.label.replace('Arista ', ''), tag(tcs.leaf1));
    box(L2.x, L2.y, 150, 48, 'leaf2', d.leafP.label.replace('Arista ', ''), tag(tcs.leaf2));
    for (let j = 0; j < U; j++) box(spX(j), 70, spW, 40, `spine${j + 1}`, null, j === U - 1 ? tag(tcs.spine) : null);
    txt(gNodes, spX(0) - spW / 2, 106, d.spineP.label.replace('Arista ', ''), { 'font-size': 10 });
    const host = (x, y, label, color) => {
      el('rect', { x: x - 15, y: y - 18, width: 30, height: 36, rx: 5, fill: '#1c1c1c', stroke: color || C.swRing }, gNodes);
      for (let k = 0; k < 3; k++) el('line', { x1: x - 9, x2: x + 9, y1: y - 9 + k * 7, y2: y - 9 + k * 7, stroke: '#444', 'stroke-width': 2 }, gNodes);
      txt(gNodes, x, y + 32, label, { 'text-anchor': 'middle', 'font-size': 11, fill: color ? color : C.ink2 });
    };
    for (let i = 0; i < shown; i++) host(hX(i), 390, i === 0 ? 'H1' : i === shown - 1 ? `H${N}` : '');
    txt(gNodes, 200, 440, `${N} senders × ${fmtBytes(c.burstKB * 1024)} @ ${c.hostGbps}G${N > 8 ? ' (8 drawn)' : ''}`, { 'text-anchor': 'middle', 'font-size': 11.5, fill: C.ink });
    if (c.victim) host(V.x, 390, `V ${c.victimGbps}G`, C.victim);
    host(R.x, 390, `R ${c.rxGbps}G`, C.L2R);
    if (c.victim) host(R2.x, 390, 'R2', C.victim);
    txt(gNodes, 500, 20, `outer DSCP ${d.burstQ.outerDscp} · inner DSCP ${d.burstQ.innerDscp} · ${c.tunnelMode} · ${c.uplinks}×${c.uplinkGbps}G ECMP`, { 'text-anchor': 'middle', 'font-size': 11.5 });

    // gauges
    const peak = Math.max(...res.counters.map((x) => x.peak), 1);
    this.scale = peak * 1.15;
    this.gauges = {};
    const gauge = (id, x, y, h, label, left = false) => {
      const g = el('g', {}, gGauge);
      el('rect', { x, y, width: 18, height: h, rx: 4, fill: '#121212', stroke: C.swRing }, g);
      const fill = el('rect', { x: x + 2, y: y + h - 2, width: 14, height: 0, rx: 2, fill: C[id] }, g);
      const lim = el('line', { x1: x - 5, x2: x + 23, y1: y, y2: y, stroke: C.ink, 'stroke-width': 1.5, 'stroke-dasharray': '3 2', opacity: 0 }, g);
      const flash = el('rect', { x: x - 3, y: y - 3, width: 24, height: h + 6, rx: 6, fill: 'none', stroke: C.drop, 'stroke-width': 2.5, opacity: 0 }, g);
      const tx = left ? x - 8 : x + 26, an = left ? 'end' : 'start';
      const val = txt(g, tx, y + h - 2, '', { 'font-size': 11.5, fill: C.ink, 'text-anchor': an });
      const val2 = txt(g, tx, y + h - 17, '', { 'font-size': 11, 'text-anchor': an });
      txt(g, tx, y + 10, label, { 'font-size': 11, fill: C[id], 'text-anchor': an });
      const dropT = txt(g, tx, y + 25, '', { 'font-size': 11, fill: '#f08788', 'text-anchor': an });
      this.gauges[id] = { x, y, h, fill, lim, flash, val, val2, dropT };
    };
    gauge('L1U', 150, 110, 92, 'leaf1 → spine', true);
    gauge('SPD', 836, 110, 92, 'spine → leaf2');
    gauge('L2R', 668, 290, 70, 'leaf2 → R', true);
    if (c.victim) gauge('L2V', 892, 290, 70, 'leaf2 → R2');

    // PAUSE labels
    this.pauseTags = {};
    const ptag = (key, x, y, s) => {
      const g = el('g', { opacity: 0 }, gOver);
      el('rect', { x: x - 4, y: y - 13, width: s.length * 7 + 8, height: 18, rx: 4, fill: '#3b2015', stroke: C.pause }, g);
      txt(g, x, y, s, { fill: C.pause, 'font-size': 11, 'font-weight': 600 });
      this.pauseTags[key] = g;
    };
    ptag('hostB', 60, 318, `PAUSE P${c.losslessTc} → hosts`);
    ptag('hostV', 380, 342, 'PAUSE → V');
    ptag('L1U', 200, 182, `PAUSE P${c.losslessTc} spine→leaf1`);
    ptag('SPD', 640, 182, `PAUSE P${c.losslessTc} leaf2→spine`);
    this.phase = 0;
  }

  frame(i, dtWall = 16) {
    const res = this.res; if (!res) return;
    const S = res.samples, c = this.c;
    i = Math.min(i, S.t.length - 1);
    this.phase = (this.phase + dtWall / 1400) % 1;
    const N = c.senders, U = c.uplinks;
    const util = (gbps, cap) => Math.min(1, Math.max(0, gbps / cap));
    for (const L of this.links) {
      let u = 0, fv = 0, fm = 0, paused = false;
      if (L.kind === 'host') { u = util(S.offB[i] / N, c.hostGbps); paused = !!S.pause.hostB[i]; }
      else if (L.kind === 'vhost') { u = util(S.offV[i], c.hostGbps); fv = 1; paused = !!S.pause.hostV[i]; }
      else if (L.kind === 'up' || L.kind === 'down') {
        const si = L.kind === 'up' ? 0 : 1; const tot = S.outB[si][i] + S.outV[si][i];
        u = util(tot / U, c.uplinkGbps); fv = tot > 0 ? S.outV[si][i] / tot : 0; fm = S.mkFrac[si][i];
        paused = !!(L.kind === 'up' ? S.pause.L1U[i] : S.pause.SPD[i]);
      } else if (L.kind === 'rx') { u = util(S.outB[2][i], c.rxGbps); fm = S.mkFrac[2][i]; }
      else if (L.kind === 'vrx') { u = util(S.outV[3][i], c.rxGbps); fv = 1; }
      L.line.setAttribute('stroke', paused ? C.pause : u > 0.97 ? '#5a5a5a' : C.link);
      L.line.setAttribute('stroke-dasharray', paused ? '6 5' : '');
      const n = u > 0.002 ? Math.max(1, Math.round(u * MAX_DOTS)) : 0;
      const nv = Math.round(n * fv), nm = Math.round(n * fm);
      for (let j = 0; j < MAX_DOTS; j++) {
        const dot = L.dots[j];
        if (j >= n) { dot.setAttribute('opacity', 0); continue; }
        const p = (this.phase + j / n) % 1;
        dot.setAttribute('cx', L.a.x + (L.b.x - L.a.x) * p);
        dot.setAttribute('cy', L.a.y + (L.b.y - L.a.y) * p);
        dot.setAttribute('fill', j < nv ? C.victim : j >= n - nm ? C.marked : C.burst);
        dot.setAttribute('opacity', 0.95);
      }
    }
    const ids = ['L1U', 'SPD', 'L2R', 'L2V'];
    ids.forEach((id, si) => {
      const g = this.gauges[id]; if (!g) return;
      const q = S.q[si][i];
      const hh = Math.min(1, q / this.scale) * (g.h - 4);
      g.fill.setAttribute('y', g.y + g.h - 2 - hh); g.fill.setAttribute('height', Math.max(0, hh));
      const lim = S.lim[si][i];
      if (lim != null && lim < this.scale) { const ly = g.y + g.h - 2 - (lim / this.scale) * (g.h - 4); g.lim.setAttribute('y1', ly); g.lim.setAttribute('y2', ly); g.lim.setAttribute('opacity', 0.9); }
      else g.lim.setAttribute('opacity', 0);
      const cap = res.stages[si].capBpus / res.stages[si].ports;
      g.val.textContent = fmtBytes(q);
      g.val2.textContent = q > 1 ? fmtUs(q / cap) + ' delay' : '';
      // drops up to now
      let dsum = 0; for (let k = 0; k <= i; k++) dsum += S.drops[si][k];
      g.dropT.textContent = dsum > 0 ? `✕ ${Math.round(dsum / c.mtu).toLocaleString()} pkts dropped` : '';
      g.flash.setAttribute('opacity', S.drops[si][i] > 0 ? 1 : 0);
    });
    for (const key in this.pauseTags) this.pauseTags[key].setAttribute('opacity', S.pause[key][i] ? 1 : 0);
  }
}
