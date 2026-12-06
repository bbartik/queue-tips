// Scenario 1 — 100G microburst across an EVPN-VXLAN fabric.
// Glue only: controls -> engine config -> worker -> charts/topology/EOS/narrative.

import { DEFAULTS, derive, simulate } from '../engine/fluid.js';
import { PLATFORMS } from '../engine/platforms.js';
import { dscpToTc } from '../engine/qos.js';
import { LineChart, LaneChart, fmtBytes, fmtUs } from '../ui/charts.js';
import { Topology } from '../ui/topology.js';
import { renderConfig, renderSwitch } from '../ui/eos.js';
import { takeaways } from '../ui/narrative.js';

const COL = { L1U: '#338ced', SPD: '#e76624', L2R: '#00a888', L2V: '#9887ef', warn: '#fbb315', serious: '#f18a59', crit: '#dc3c3d', ink2: '#9c9c9c' };

// ---------------------------------------------------------------- presets
export const ACTS = [
  { id: 'a1', n: 'Act 1', title: 'Shallow buffer, incast drops', cfg: {} },
  { id: 'a2', n: 'Act 2', title: 'Deep VOQ absorbs it (latency bill)', cfg: { leafPlatform: '7280CR3-32P4', spinePlatform: '7280CR3-32P4' } },
  { id: 'a3', n: 'Act 3', title: 'ECN: too slow for a microburst', cfg: { senders: 64, burstKB: 256, ecn: true } },
  { id: 'a4', n: 'Act 4', title: 'ECN works when bursts outlive the RTT', cfg: { ecn: true } },
  { id: 'a5', n: 'Act 5', title: 'PFC: lossless, and the victim pays', cfg: { pfc: true } },
  { id: 'a6', n: 'Act 6', title: 'Pipe mode: the spine sees DSCP 0', cfg: { pfc: true, tunnelMode: 'pipe', pipeOuterDscp: 0 } },
  { id: 'a7', n: 'Act 7', title: 'ECN propagation off: the underlay goes blind', cfg: { ecn: true, ecnPropagation: false } },
];

// ---------------------------------------------------------------- state
let cfg = { ...DEFAULTS };
let res = null;
let idx = 0, playing = false, speed = 1, lastTs = performance.now();
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---------------------------------------------------------------- worker
let worker = null, reqId = 0;
try {
  worker = new Worker(new URL('../engine/worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => { if (e.data.id !== reqId) return; if (e.data.error) { console.error(e.data.error); setBusy(false); return; } onResult(e.data.r); };
  worker.onerror = () => { worker = null; };
} catch { worker = null; }

let debounce = null;
function run() {
  clearTimeout(debounce);
  setBusy(true);
  debounce = setTimeout(() => {
    reqId++;
    if (worker) worker.postMessage({ id: reqId, cfg });
    else onResult(simulate(cfg));
  }, 90);
}
const setBusy = (b) => { $('#busy').textContent = b ? 'simulating…' : ''; };

// ---------------------------------------------------------------- controls
const fmt = {
  senders: (v) => `${v}`, burstKB: (v) => fmtBytes(v * 1024), jitterUs: (v) => `${v} µs`,
  victimGbps: (v) => `${v}G`, uplinks: (v) => `${v} × spine`, cableM: (v) => `${v} m`,
  alpha: (v) => (v < 1 ? `1/${Math.round(1 / v)}` : `${v}`), bgPct: (v) => `${v}%`, reachPct: (v) => `${v}%`,
  voqLimitMB: (v) => `${v} MB`, ecnMinKB: (v) => `${v} KB`, ecnMaxKB: (v) => `${v} KB`, ecnMaxProb: (v) => `${v}%`,
  xoffKB: (v) => `${v} KB`, headroomKB: (v) => `${v} KB`,
};
const LOG = { burstKB: [16, 16384] };
const ALPHAS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8];

function toSlider(k, v) {
  if (LOG[k]) { const [a, b] = LOG[k]; return Math.round((100 * Math.log(v / a)) / Math.log(b / a)); }
  if (k === 'alpha') return ALPHAS.indexOf(ALPHAS.reduce((p, x) => (Math.abs(x - v) < Math.abs(p - v) ? x : p)));
  return v;
}
function fromSlider(k, s) {
  if (LOG[k]) { const [a, b] = LOG[k]; const raw = a * (b / a) ** (s / 100); return raw >= 1024 ? Math.round(raw / 64) * 64 : Math.round(raw / 8) * 8 || a; }
  if (k === 'alpha') return ALPHAS[s];
  return Number(s);
}

function syncControls() {
  for (const inp of $$('[data-k]')) {
    const k = inp.dataset.k; const v = cfg[k];
    if (inp.classList.contains('seg')) { for (const b of $$('button', inp)) b.classList.toggle('on', String(b.dataset.v) === String(v)); continue; }
    if (inp.type === 'checkbox') inp.checked = !!v;
    else if (inp.type === 'range') inp.value = toSlider(k, v);
    else inp.value = v;
    const o = $(`output[data-for="${k}"]`); if (o) o.textContent = fmt[k] ? fmt[k](v) : v;
  }
  const arch = PLATFORMS[cfg.leafPlatform].arch;
  for (const b of $$('#arch button')) b.classList.toggle('on', b.dataset.v === arch);
  $('#ctl-voq').style.display = arch === 'voq' || PLATFORMS[cfg.spinePlatform].arch === 'voq' ? '' : 'none';
  $('#ctl-dt').style.display = arch === 'shared' || PLATFORMS[cfg.spinePlatform].arch === 'shared' ? '' : 'none';
  $('#ctl-reach').style.display = cfg.leafPlatform === '7060DX5-64S' || cfg.spinePlatform === '7060DX5-64S' ? '' : 'none';
  $('#ctl-pipe').style.display = cfg.tunnelMode === 'pipe' ? '' : 'none';
  $('#ctl-victim').style.opacity = cfg.victim ? 1 : 0.45;
  // derived TC path
  const d = derive(cfg); const t = d.burstQ.tc;
  const ll = (tc) => cfg.pfc && tc === cfg.losslessTc;
  const mismatch = cfg.pfc && (ll(t.leaf1) !== ll(t.spine) || ll(t.spine) !== ll(t.leaf2));
  const hop = (name, tc, dscp) => `<span class="hop ${ll(tc) ? 'll' : mismatch ? 'bad' : ''}">${name} · DSCP ${dscp} → TC${tc}</span>`;
  $('#tcpath').innerHTML = `${hop('leaf1', t.leaf1, d.burstQ.innerDscp)} → ${hop('spine', t.spine, d.burstQ.outerDscp)} → ${hop('leaf2', t.leaf2, cfg.tunnelMode === 'uniform' ? d.burstQ.outerDscp : d.burstQ.innerDscp)}`;
  // platform sanity warnings
  const warns = [];
  const lp = PLATFORMS[cfg.leafPlatform], sp = PLATFORMS[cfg.spinePlatform];
  if (cfg.uplinkGbps > lp.maxPortGbps) warns.push(`${lp.label} has no ${cfg.uplinkGbps}G ports (max ${lp.maxPortGbps}G).`);
  if (cfg.uplinkGbps > sp.maxPortGbps) warns.push(`${sp.label} has no ${cfg.uplinkGbps}G ports (max ${sp.maxPortGbps}G).`);
  if (Math.max(cfg.hostGbps, cfg.rxGbps) > lp.maxPortGbps) warns.push(`${lp.label} tops out at ${lp.maxPortGbps}G host ports.`);
  if (cfg.ecnMinKB >= cfg.ecnMaxKB) warns.push('ECN minimum must be below maximum.');
  $('#platwarn').innerHTML = warns.map((w) => `<div class="warnbox">⚠ ${w} The model will still run it.</div>`).join('');
  $('#hr-need').textContent = `needs ≥ ${fmtBytes(d.headroomNeededFab)} at ${cfg.uplinkGbps}G / ${cfg.cableM} m`;
  $('#rtt').textContent = fmtUs(d.baseRttUs);
  $('#ecn-tc').textContent = cfg.losslessTc;
}

function bindControls() {
  for (const inp of $$('[data-k]')) {
    const k = inp.dataset.k;
    if (inp.classList.contains('seg')) {
      for (const b of $$('button', inp)) b.addEventListener('click', () => { const v = b.dataset.v; cfg[k] = isNaN(Number(v)) ? v : Number(v); changed(); });
      continue;
    }
    inp.addEventListener('input', () => {
      let v;
      if (inp.type === 'checkbox') v = inp.checked;
      else if (inp.type === 'range') v = fromSlider(k, inp.value);
      else v = inp.dataset.num !== undefined ? Number(inp.value) : inp.value;
      cfg[k] = v;
      if (k === 'ecnMinKB' && cfg.ecnMaxKB <= v) cfg.ecnMaxKB = v + 64;
      changed(true);
    });
  }
  for (const b of $$('#arch button')) b.addEventListener('click', () => {
    if (b.dataset.v === 'voq') { cfg.leafPlatform = '7280CR3-32P4'; cfg.spinePlatform = '7280CR3-32P4'; }
    else { cfg.leafPlatform = '7050CX3-32S'; cfg.spinePlatform = '7050CX3-32S'; }
    changed();
  });
}

function changed(fromInput = false) {
  for (const b of $$('.preset')) b.classList.remove('on');
  syncControls(); writeHash(); run();
}

function applyAct(a) {
  cfg = { ...DEFAULTS, ...a.cfg };
  syncControls(); writeHash(); run();
  for (const b of $$('.preset')) b.classList.toggle('on', b.dataset.id === a.id);
  playing = true; idx = 0; $('#play').textContent = '❚❚';
}

// ---------------------------------------------------------------- URL state
function writeHash() {
  const p = new URLSearchParams();
  for (const k in DEFAULTS) if (cfg[k] !== DEFAULTS[k]) p.set(k, cfg[k]);
  history.replaceState(null, '', p.toString() ? '#' + p.toString() : location.pathname);
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  for (const [k, v] of p) {
    if (!(k in DEFAULTS)) continue;
    const def = DEFAULTS[k];
    cfg[k] = typeof def === 'boolean' ? v === 'true' : typeof def === 'number' ? Number(v) : v;
  }
}

// ---------------------------------------------------------------- results
let qChart, tChart, lanes, topo;
function onResult(r) {
  setBusy(false);
  res = r;
  const S = r.samples;
  idx = Math.min(idx, S.t.length - 1);
  topo.build(r);

  const peakAll = Math.max(...r.counters.slice(0, 3).map((x) => x.peak));
  const series = [
    { name: 'leaf1 → spine (per uplink)', color: COL.L1U, values: S.q[0] },
    { name: 'spine → leaf2 (per port)', color: COL.SPD, values: S.q[1] },
    { name: 'leaf2 → R', color: COL.L2R, values: S.q[2] },
  ];
  const lim = S.lim[2]; const limMax = Math.max(...lim.filter((x) => x != null), 0);
  if (limMax > 0 && limMax < Math.max(peakAll, 1) * 2.5) series.push({ name: 'leaf2 → R admission limit', color: COL.L2R, values: lim, dash: [5, 4], width: 1.5, noDot: true });
  const bands = cfg.ecn ? [{ y0: cfg.ecnMinKB * 1024, y1: cfg.ecnMaxKB * 1024, color: 'rgba(251,179,21,.10)', label: `ECN marking ${cfg.ecnMinKB}–${cfg.ecnMaxKB} KB`, ink: '#f6c65b' }] : [];
  qChart.setData({ t: S.t, series, bands });
  $('#qlegend').innerHTML = series.map((s) => `<span><i class="swatch" style="background:${s.dash ? 'transparent' : s.color};${s.dash ? `border:1.5px dashed ${s.color}` : ''}"></i>${s.name}</span>`).join('');

  const offPeak = Math.max(...S.offB);
  const rxTop = Math.max(cfg.rxGbps, ...S.rxB, ...S.rxV) * 1.35;
  const clipped = offPeak > rxTop;
  const ts = [
    { name: 'burst delivered to R', color: COL.L2R, values: S.rxB },
    { name: clipped ? `burst offered by hosts (peaks ${Math.round(offPeak)}G, clipped)` : 'burst offered by hosts', color: COL.ink2, values: S.offB, dash: [4, 4], width: 1.5, noDot: true },
  ];
  if (cfg.victim) ts.push({ name: 'victim delivered to R2', color: COL.L2V, values: S.rxV });
  tChart.setData({ t: S.t, series: ts, yMax: clipped ? rxTop : null, yFormat: (v) => (v == null ? '—' : v >= 100 ? v.toFixed(0) + 'G' : v.toFixed(1) + 'G') });
  $('#tlegend').innerHTML = ts.map((s) => `<span><i class="swatch" style="background:${s.dash ? 'transparent' : s.color};${s.dash ? `border:1.5px dashed ${s.color}` : ''}"></i>${s.name}</span>`).join('');

  const L = [];
  const pk = (b) => `${Math.round(b / cfg.mtu).toLocaleString()} pkts`;
  if (cfg.pfc) {
    L.push({ label: 'PAUSE leaf1→hosts', color: COL.serious, values: S.pause.hostB });
    if (cfg.victim) L.push({ label: 'PAUSE leaf1→victim', color: COL.serious, values: S.pause.hostV });
    L.push({ label: 'PAUSE spine→leaf1', color: COL.serious, values: S.pause.L1U });
    L.push({ label: 'PAUSE leaf2→spine', color: COL.serious, values: S.pause.SPD });
  }
  ['leaf1 uplink', 'spine→leaf2', 'leaf2→R'].forEach((n, si) => { if (r.counters[si].dropB + r.counters[si].dropV > 0) L.push({ label: `drops ${n}`, color: COL.crit, kind: 'mag', values: S.drops[si], fmt: pk }); });
  if (cfg.ecn) ['leaf1 uplink', 'spine→leaf2', 'leaf2→R'].forEach((n, si) => { if (r.counters[si].marked > 0) L.push({ label: `ECN CE ${n}`, color: COL.warn, kind: 'mag', values: S.marks[si], fmt: pk }); });
  if (cfg.ecn && cfg.senderReact) L.push({ label: 'sender rate < 100%', color: COL.L1U, kind: 'mag', values: S.mult.map((m) => (m < 0.999 ? 1 - m + 0.05 : 0)), fmt: (v) => (v ? `${Math.round((1.05 - v) * 100)}%` : '100%') });
  if (!L.length) L.push({ label: 'no drops / pauses / marks', color: COL.ink2, values: S.t.map(() => 0) });
  lanes.setData({ t: S.t, lanes: L });

  $('#tk').innerHTML = takeaways(r).map((x) => `<li>${x}</li>`).join('');
  $('#issues').innerHTML = r.issues.map((i) => `<div class="callout crit issue"><b>Configuration problem.</b> ${i.text}</div>`).join('');
  renderEos();
  $('#scrub').max = S.t.length - 1;
  renderCounters();
}

let eosTab = 'leaf2';
function renderEos() {
  if (!res) return;
  for (const b of $$('.eos .tab')) b.classList.toggle('on', b.dataset.tab === eosTab);
  $('#eos-body').innerHTML = eosTab === 'config' ? renderConfig(res) : renderSwitch(res, eosTab);
}

function renderCounters() {
  if (!res) return;
  const S = res.samples, i = Math.round(idx), c = cfg;
  const card = (sw, title, si) => {
    const x = res.counters[si];
    let dropsNow = 0; for (let k = 0; k <= i; k++) dropsNow += S.drops[si][k];
    let mkNow = 0; for (let k = 0; k <= i; k++) mkNow += S.marks[si][k];
    return `<div class="ctr"><div class="h"><i class="swatch" style="background:${sw}"></i>${title}</div>
      <div class="big">${fmtBytes(S.q[si][i])} <small>now</small></div>
      <dl><dt>peak / port</dt><dd>${fmtBytes(x.peak)}</dd><dt>peak delay</dt><dd>${fmtUs(x.peakDelayUs)}</dd>
      <dt>drops</dt><dd class="${dropsNow > 0 ? 'crit' : ''}">${Math.round(dropsNow / c.mtu).toLocaleString()} pkts</dd>
      ${c.ecn ? `<dt>ECN CE</dt><dd class="${mkNow > 0 ? 'warn' : ''}">${Math.round(mkNow / c.mtu).toLocaleString()} pkts</dd>` : ''}</dl></div>`;
  };
  const s = res.summary;
  const pfcTot = Object.values(res.pfc).reduce((a, p) => a + p.xoffs, 0);
  const pausedMax = Math.max(...Object.values(res.pfc).map((p) => p.pausedUs));
  let h = card(COL.L1U, 'leaf1 → spine', 0) + card(COL.SPD, 'spine → leaf2', 1) + card(COL.L2R, 'leaf2 → R', 2);
  h += `<div class="ctr"><div class="h">burst outcome</div><div class="big">${fmtUs(s.burstCompletionUs)} <small>to finish</small></div>
    <dl><dt>ideal (no loss)</dt><dd>${fmtUs(s.idealCompletionUs)}</dd><dt>dropped</dt><dd class="${s.droppedBurst > 0 ? 'crit' : ''}">${s.dropPct.toFixed(1)}%</dd><dt>base RTT</dt><dd>${fmtUs(res.derived.baseRttUs)}</dd></dl></div>`;
  h += `<div class="ctr"><div class="h">PFC</div><div class="big">${c.pfc ? pfcTot : '—'} <small>${c.pfc ? 'XOFF events' : 'disabled'}</small></div>
    <dl><dt>longest pause</dt><dd class="${pausedMax > 0 ? 'serious' : ''}">${c.pfc ? fmtUs(pausedMax) : '—'}</dd><dt>headroom drops</dt><dd class="${res.counters.some((x) => x.dropHeadroom > 0) ? 'crit' : ''}">${Math.round(res.counters.reduce((a, x) => a + x.dropHeadroom, 0) / c.mtu).toLocaleString()} pkts</dd></dl></div>`;
  if (c.victim) h += `<div class="ctr"><div class="h"><i class="swatch" style="background:${COL.L2V}"></i>victim flow (${c.victimGbps}G)</div><div class="big">${s.victimGoodputPct == null ? '—' : s.victimGoodputPct.toFixed(0) + '%'} <small>goodput</small></div>
    <dl><dt>class</dt><dd>${c.victimSameClass ? 'same as burst' : 'best effort'}</dd><dt>now</dt><dd>${S.rxV[i].toFixed(1)}G</dd></dl></div>`;
  $('#counters').innerHTML = h;
  $('#clock').textContent = `t = ${fmtUs(S.t[i])}`;
  $('#scrub').value = i;
}

// ---------------------------------------------------------------- playback loop
function seek(i) { idx = i; qChart.setCursor(i); tChart.setCursor(i); lanes.setCursor(i); renderCounters(); }
function tick(ts) {
  const dtw = Math.min(100, ts - lastTs); lastTs = ts;
  if (res) {
    const S = res.samples;
    if (playing) {
      const usPerSec = (res.endT / 10) * speed;  // whole run ≈ 10 s at 1×
      const tNow = S.t[Math.round(idx)] + (usPerSec * dtw) / 1000;
      let j = Math.round(idx);
      while (j < S.t.length - 1 && S.t[j] < tNow) j++;
      if (j >= S.t.length - 1) { j = S.t.length - 1; playing = false; $('#play').textContent = '▶'; }
      if (j !== Math.round(idx)) seek(j); else idx = j;
    }
    topo.frame(Math.round(idx), playing ? dtw : dtw * 0.35);
  }
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- init
export function init() {
  readHash();
  $('#acts').innerHTML = ACTS.map((a) => `<button class="preset" data-id="${a.id}"><b>${a.n}</b>${a.title}</button>`).join('');
  for (const b of $$('.preset')) b.addEventListener('click', () => applyAct(ACTS.find((a) => a.id === b.dataset.id)));
  for (const a of $$('[data-act]')) a.addEventListener('click', (e) => { e.preventDefault(); applyAct(ACTS.find((x) => x.id === a.dataset.act)); $('#lab').scrollIntoView(); });
  // platform selects
  const opts = Object.entries(PLATFORMS).map(([k, p]) => `<option value="${k}">${p.label} · ${fmtBytes(p.bufferBytes)} ${p.arch === 'voq' ? 'VOQ' : 'shared'}</option>`).join('');
  $('[data-k=leafPlatform]').innerHTML = opts; $('[data-k=spinePlatform]').innerHTML = opts;
  $('[data-k=dscp]').innerHTML = [0, 10, 18, 24, 26, 34, 46, 48].map((v) => `<option value="${v}">DSCP ${v} → TC${dscpToTc(v)}</option>`).join('');
  $('[data-k=pipeOuterDscp]').innerHTML = [0, 8, 24, 26, 46].map((v) => `<option value="${v}">${v} → TC${dscpToTc(v)}</option>`).join('');
  $('[data-k=losslessTc]').innerHTML = [0, 1, 2, 3, 4, 5, 6].map((v) => `<option value="${v}">TC${v} / priority ${v}</option>`).join('');

  topo = new Topology($('#topo'));
  qChart = new LineChart($('#qchart'), { height: 300, onSeek: seek });
  tChart = new LineChart($('#tchart'), { height: 200, onSeek: seek });
  lanes = new LaneChart($('#lanes'), { onSeek: seek });

  $('#play').addEventListener('click', () => { if (!res) return; if (!playing && Math.round(idx) >= res.samples.t.length - 1) idx = 0; playing = !playing; $('#play').textContent = playing ? '❚❚' : '▶'; });
  $('#restart').addEventListener('click', () => { seek(0); playing = true; $('#play').textContent = '❚❚'; });
  for (const b of $$('.speed')) b.addEventListener('click', () => { speed = Number(b.dataset.s); for (const x of $$('.speed')) x.classList.toggle('on', x === b); });
  $('#scrub').addEventListener('input', (e) => { playing = false; $('#play').textContent = '▶'; seek(Number(e.target.value)); });
  for (const b of $$('.eos .tab')) b.addEventListener('click', () => { eosTab = b.dataset.tab; renderEos(); });
  document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) { e.preventDefault(); $('#play').click(); } });

  bindControls(); syncControls();
  if (!location.hash) for (const b of $$('.preset')) b.classList.toggle('on', b.dataset.id === 'a1');
  playing = true; $('#play').textContent = '❚❚';
  run();
  requestAnimationFrame(tick);
}
