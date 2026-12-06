// queue-tips fluid engine
// ---------------------------------------------------------------------------
// A deterministic, time-stepped FLUID model. Traffic is a continuous flow of
// bytes, not individual packets; each queue integrates
//
//     dq/dt = arrivals(t) - service(t) - drops(t)
//
// with a fixed step dt (tens of nanoseconds). Packet counts shown in the UI
// are bytes / MTU. We chose a fluid model over a packet-level event simulator
// because every number it produces can be traced to one of the equations in
// the "Model" section of the page. It is a teaching model, not a switch
// emulator: no per-packet scheduling jitter, no ECMP hash collisions, no
// cell-level buffer granularity, links have no propagation delay for data
// (propagation is used for RTT and PFC reaction only).
//
// Topology (aggregated):
//
//   N burst hosts ─┐                         ┌─► R   (burst receiver, stage L2R)
//   victim host  ──┴► LEAF1 ═[U uplinks]═► U SPINES ═[U links]═► LEAF2 ┤
//                     stage L1U              stage SPD                  └─► R2  (victim receiver, stage L2V)
//
// ECMP is assumed perfect, so the U parallel paths are one aggregated stage
// whose per-port depth = total / U.

import { PLATFORMS } from './platforms.js';
import { classify } from './qos.js';

export const MB = 2 ** 20;
export const KB = 2 ** 10;
const VXLAN_OVERHEAD = 50;   // outer Eth 14 + IPv4 20 + UDP 8 + VXLAN 8
const WIRE_OVERHEAD = 20;    // preamble 8 + IFG 12
const PFC_PROCESSING_US = 1; // teaching assumption: time for a port to act on a PAUSE
const FIBER_NS_PER_M = 5;

export const DEFAULTS = {
  // traffic
  senders: 16,          // fan-in
  burstKB: 1024,        // per-sender burst
  jitterUs: 2,          // senders start uniformly within [0, jitter]
  hostGbps: 100,
  rxGbps: 100,
  victim: true,
  victimGbps: 10,
  victimSameClass: true,
  // fabric
  uplinks: 4,           // = number of spines
  uplinkGbps: 100,
  mtu: 9214,
  cableM: 30,
  // buffers
  leafPlatform: '7050CX3-32S',
  spinePlatform: '7050CX3-32S',
  alpha: 1,             // DT factor (shared-buffer chips)
  bgPct: 35,            // background buffer occupancy from other ports, % of pool
  reachPct: 100,        // % of the pool one port's queue can draw from (TH slicing)
  voqLimitMB: 500,
  // ECN
  ecn: false,
  ecnMinKB: 256,
  ecnMaxKB: 512,
  ecnMaxProb: 100,
  senderReact: true,
  // PFC
  pfc: false,
  losslessTc: 3,
  xoffKB: 100,
  headroomKB: 64,
  // QoS / VXLAN
  dscp: 26,
  tunnelMode: 'uniform',
  pipeOuterDscp: 0,
  ecnPropagation: true,
};

const STAGES = ['L1U', 'SPD', 'L2R', 'L2V'];

export function derive(cfg) {
  const c = { ...DEFAULTS, ...cfg };
  const leafP = PLATFORMS[c.leafPlatform];
  const spineP = PLATFORMS[c.spinePlatform];
  const hostEff = c.mtu / (c.mtu + WIRE_OVERHEAD);
  const fabEff = c.mtu / (c.mtu + WIRE_OVERHEAD + VXLAN_OVERHEAD);
  const bpus = (gbps, eff) => gbps * 125 * eff;          // inner-frame bytes per µs
  const cableUs = (c.cableM * FIBER_NS_PER_M) / 1000;
  const ser = (gbps) => (c.mtu + WIRE_OVERHEAD) * 8 / (gbps * 1000); // µs per MTU
  const oneWay = (leafP.latencyNs * 2 + spineP.latencyNs) / 1000
    + 4 * cableUs + ser(c.hostGbps) + 2 * ser(c.uplinkGbps) + ser(c.rxGbps);
  const burstQ = classify({ dscp: c.dscp, tunnelMode: c.tunnelMode, pipeOuterDscp: c.pipeOuterDscp, ecnPropagation: c.ecnPropagation, ect: true });
  const vDscp = c.victimSameClass ? c.dscp : 0;
  const victimQ = classify({ dscp: vDscp, tunnelMode: c.tunnelMode, pipeOuterDscp: c.tunnelMode === 'pipe' ? c.pipeOuterDscp : vDscp, ecnPropagation: c.ecnPropagation, ect: true });
  // PFC reaction delay on a link: wire + processing + the frame already being serialized
  const pfcDelay = (gbps) => cableUs + PFC_PROCESSING_US + ser(gbps);
  const headroomNeeded = (gbps) => {
    const rate = gbps * 125; // bytes/µs line rate
    return Math.round(2 * cableUs * rate + PFC_PROCESSING_US * rate + 2 * (c.mtu + WIRE_OVERHEAD));
  };
  return {
    c, leafP, spineP, hostEff, fabEff,
    hostBpus: bpus(c.hostGbps, hostEff),
    upBpus: bpus(c.uplinkGbps, fabEff),
    rxBpus: bpus(c.rxGbps, hostEff),
    victimBpus: Math.min(bpus(c.victimGbps, hostEff), bpus(c.hostGbps, hostEff)),
    cableUs, baseRttUs: 2 * oneWay, oneWayUs: oneWay,
    burstQ, victimQ,
    pfcDelayHost: pfcDelay(c.hostGbps), pfcDelayFab: pfcDelay(c.uplinkGbps),
    headroomNeededHost: headroomNeeded(c.hostGbps), headroomNeededFab: headroomNeeded(c.uplinkGbps),
    totalBurstBytes: c.senders * c.burstKB * KB,
    pfcProcessingUs: PFC_PROCESSING_US,
  };
}

/** Run the simulation. Returns samples for charts/animation plus counters. */
export function simulate(cfg) {
  const d = derive(cfg);
  const { c, leafP, spineP } = d;
  const N = c.senders, U = c.uplinks;

  // ---- stage descriptors -------------------------------------------------
  const st = [
    { id: 'L1U', label: 'Leaf1 → Spines', sw: 'leaf1', plat: leafP, ports: U, cap: d.upBpus * U, tc: { b: d.burstQ.tc.leaf1, v: d.victimQ.tc.leaf1 }, ect: { b: d.burstQ.outerEct, v: d.victimQ.outerEct } },
    { id: 'SPD', label: 'Spines → Leaf2', sw: 'spine', plat: spineP, ports: U, cap: d.upBpus * U, tc: { b: d.burstQ.tc.spine, v: d.victimQ.tc.spine }, ect: { b: d.burstQ.outerEct, v: d.victimQ.outerEct } },
    { id: 'L2R', label: 'Leaf2 → R', sw: 'leaf2', plat: leafP, ports: 1, cap: d.rxBpus, tc: { b: d.burstQ.tc.leaf2, v: d.victimQ.tc.leaf2 }, ect: { b: true, v: true } },
    { id: 'L2V', label: 'Leaf2 → R2', sw: 'leaf2', plat: leafP, ports: 1, cap: d.rxBpus, tc: { b: d.burstQ.tc.leaf2, v: d.victimQ.tc.leaf2 }, ect: { b: true, v: true } },
  ];
  const isLossless = (tc) => c.pfc && tc === c.losslessTc;
  const isEcnQ = (tc) => c.ecn && tc === c.losslessTc;   // ECN configured on the RoCE/no-drop tx-queue

  // pool reachable by one switch's queues (bytes)
  const pool = (p) => p.arch === 'voq' ? p.bufferBytes + p.ocbBytes : p.bufferBytes * (c.reachPct / 100);
  const bg = (p) => pool(p) * (c.bgPct / 100);

  // ---- time base -----------------------------------------------------------
  const estUs = d.totalBurstBytes / Math.min(d.rxBpus, d.upBpus * U, d.hostBpus * N) + c.jitterUs + 4 * d.baseRttUs + 20;
  const dt = Math.min(0.25, Math.max(0.01, (estUs * 2) / 120000));
  const maxSteps = 400000;
  const pfcStepsHost = Math.max(1, Math.round(d.pfcDelayHost / dt));
  const pfcStepsFab = Math.max(1, Math.round(d.pfcDelayFab / dt));
  const sampleEvery = Math.max(1, Math.round((estUs * 1.6) / dt / 1600));

  // ---- state ----------------------------------------------------------------
  const q = STAGES.map(() => ({ b: 0, v: 0 }));    // queued bytes per class
  const mk = STAGES.map(() => ({ b: 0, v: 0 }));   // CE-marked bytes inside each queue
  const starts = Array.from({ length: N }, (_, i) => (N > 1 ? (c.jitterUs * i) / (N - 1) : 0));
  const remaining = new Float64Array(N).fill(c.burstKB * KB);
  let mult = 1;                                     // sender rate multiplier (ECN reaction)

  // PFC signals: desired state history so that the effect lands `delay` steps later
  const sig = {
    hostB: { hist: [], cur: 0, delay: pfcStepsHost, xoffs: 0, pausedUs: 0, label: 'Leaf1 → burst hosts' },
    hostV: { hist: [], cur: 0, delay: pfcStepsHost, xoffs: 0, pausedUs: 0, label: 'Leaf1 → victim host' },
    L1U: { hist: [], cur: 0, delay: pfcStepsFab, xoffs: 0, pausedUs: 0, label: 'Spines → Leaf1' },
    SPD: { hist: [], cur: 0, delay: pfcStepsFab, xoffs: 0, pausedUs: 0, label: 'Leaf2 → Spines' },
  };
  const eff = (s, k) => (k - s.delay >= 0 ? s.hist[k - s.delay] : 0);
  const XOFF = c.xoffKB * KB, XON = XOFF * 0.5, HEAD = c.headroomKB * KB;

  // counters
  const ctr = STAGES.map((id) => ({ id, dropB: 0, dropV: 0, dropHeadroom: 0, marked: 0, notEctWouldMark: 0, peak: 0, peakT: 0, peakDelayUs: 0, congStart: null, congDur: 0 }));
  let delivered = { b: 0, v: 0 }, deliveredMarked = 0, marksLostAtDecap = 0;
  let offered = { b: 0, v: 0 };
  let burstDoneT = null, lastByteT = 0;
  const events = [];
  const firstDrop = {};

  // DCTCP-style window accounting
  let winStart = 0, winDel = 0, winMark = 0;
  const W = Math.max(d.baseRttUs, 2);

  // samples
  const S = { t: [], q: STAGES.map(() => []), qTc: STAGES.map(() => []), lim: STAGES.map(() => []), ocb: [], rxB: [], rxV: [], offB: [], offV: [], drops: STAGES.map(() => []), marks: STAGES.map(() => []), outB: STAGES.map(() => []), outV: STAGES.map(() => []), mkFrac: STAGES.map(() => []), pause: { hostB: [], hostV: [], L1U: [], SPD: [] }, mult: [] };
  const zacc = () => ({ rxB: 0, rxV: 0, offB: 0, offV: 0, drops: [0, 0, 0, 0], marks: [0, 0, 0, 0], outB: [0, 0, 0, 0], outV: [0, 0, 0, 0], outM: [0, 0, 0, 0] });
  let acc = zacc();

  const tcOcc = (si, tc) => (st[si].tc.b === tc ? q[si].b : 0) + (st[si].tc.v === tc ? q[si].v : 0);

  let k = 0;
  for (; k < maxSteps; k++) {
    const t = k * dt;

    // ---- 1. hosts transmit ----------------------------------------------
    const pB = eff(sig.hostB, k), pV = eff(sig.hostV, k);
    let inB = 0;
    if (!pB) {
      const per = d.hostBpus * mult * dt;
      for (let i = 0; i < N; i++) {
        if (t >= starts[i] && remaining[i] > 0) { const x = Math.min(remaining[i], per); remaining[i] -= x; inB += x; }
      }
    }
    const inV = c.victim && !pV ? d.victimBpus * dt : 0;
    offered.b += inB; offered.v += inV; acc.offB += inB; acc.offV += inV;

    // ---- 2. stages in order ------------------------------------------------
    // arrivals per stage, per class, plus marked portion of arrivals
    let arr = { b: inB, v: inV }, arrMk = { b: 0, v: 0 };
    let outL2 = null;
    for (let si = 0; si < 4; si++) {
      const s = st[si];
      if (si === 2) { arr = { b: outL2.b, v: 0 }; arrMk = { b: outL2.mb, v: 0 }; }
      if (si === 3) { arr = { b: 0, v: outL2.v }; arrMk = { b: 0, v: outL2.mv }; }
      const Q = q[si], M = mk[si];

      // ECN marking on enqueue (depth at start of step, per port)
      for (const cls of ['b', 'v']) {
        const a = arr[cls]; if (a <= 0) continue;
        const tc = s.tc[cls];
        if (!isEcnQ(tc)) continue;
        const depth = tcOcc(si, tc) / s.ports;
        const lo = c.ecnMinKB * KB, hi = c.ecnMaxKB * KB;
        const p = depth <= lo ? 0 : depth >= hi ? 1 : (c.ecnMaxProb / 100) * (depth - lo) / (hi - lo);
        if (p <= 0) continue;
        const unmarked = a - arrMk[cls];
        if (s.ect[cls]) { const m = unmarked * p; arrMk[cls] += m; ctr[si].marked += m; acc.marks[si] += m; }
        else ctr[si].notEctWouldMark += unmarked * p;
      }

      // service: per-TC pause, max-min fair between TCs, FIFO-proportional within a TC
      const pausedTc = (tc) => {
        if (!isLossless(tc)) return false;
        if (si === 0) return !!eff(sig.L1U, k);
        if (si === 1) return !!eff(sig.SPD, k);
        return false; // receivers never pause in this scenario
      };
      const dem = { b: pausedTc(s.tc.b) ? 0 : Q.b + arr.b, v: pausedTc(s.tc.v) ? 0 : Q.v + arr.v };
      const cap = s.cap * dt;
      const out = { b: 0, v: 0 };
      if (s.tc.b === s.tc.v) {
        const D = dem.b + dem.v, served = Math.min(cap, D);
        if (D > 0) { out.b = served * dem.b / D; out.v = served * dem.v / D; }
      } else {
        const half = cap / 2;
        out.b = Math.min(dem.b, half); out.v = Math.min(dem.v, half);
        let left = cap - out.b - out.v;
        if (left > 0) { const xb = Math.min(dem.b - out.b, left); out.b += xb; left -= xb; out.v += Math.min(dem.v - out.v, left); }
      }
      const outMk = { b: 0, v: 0 };
      for (const cls of ['b', 'v']) {
        const tot = Q[cls] + arr[cls];
        outMk[cls] = tot > 0 ? out[cls] * (M[cls] + arrMk[cls]) / tot : 0;
        Q[cls] = tot - out[cls];
        M[cls] = Math.max(0, M[cls] + arrMk[cls] - outMk[cls]);
      }

      // admission / drops, per TC queue
      const swUsed = () => {
        if (s.sw === 'leaf1') return q[0].b + q[0].v;
        if (s.sw === 'spine') return (q[1].b + q[1].v) / U;
        return q[2].b + q[2].v + q[3].b + q[3].v;
      };
      const tcs = s.tc.b === s.tc.v ? [s.tc.b] : [s.tc.b, s.tc.v];
      for (const tc of tcs) {
        const classes = ['b', 'v'].filter((x) => s.tc[x] === tc && (Q[x] > 0 || arr[x] > 0));
        if (!classes.length) continue;
        const occ = classes.reduce((a, x) => a + Q[x], 0);
        const arrTot = classes.reduce((a, x) => a + arr[x], 0);
        const free = Math.max(0, pool(s.plat) - bg(s.plat) - swUsed());   // per switch
        const perPort = occ / s.ports;
        const excess = { b: 0, v: 0 };
        let headroomDrop = false;
        const spread = (amt) => { for (const x of classes) excess[x] += amt * (arrTot > 0 ? arr[x] / arrTot : Q[x] / occ); };
        if (isLossless(tc)) {
          // Lossless: no egress tail-drop. Each ingress port-PG may hold XOFF + headroom;
          // bytes beyond that mean the PAUSE arrived too late (headroom overflow).
          const cap1 = XOFF + HEAD;
          if (si === 0) {
            if (s.tc.b === tc) excess.b += Math.max(0, Q.b - N * cap1);
            if (s.tc.v === tc) excess.v += Math.max(0, Q.v - cap1);
          } else if (si === 1) spread(Math.max(0, occ - U * cap1));
          else {
            const tot = tcOcc(2, tc) + tcOcc(3, tc);
            if (tot > 0) spread(Math.max(0, tot - U * cap1) * (occ / tot));
          }
          headroomDrop = excess.b + excess.v > 0;
          if (free <= 0) spread(Math.min(arrTot, -(pool(s.plat) - bg(s.plat) - swUsed())));
          s._lim = null;
        } else if (s.plat.arch === 'voq') {
          const lim = Math.min(c.voqLimitMB * MB, perPort + free);
          spread(Math.max(0, perPort - lim) * s.ports);
          s._limTc = s._limTc || {}; s._limTc[tc] = lim;
        } else {
          // Dynamic threshold (DT): a queue may grow while depth < alpha * free buffer.
          // DT gates admission; it never evicts what is already queued.
          const lim = c.alpha * free;
          const over = Math.max(0, perPort - lim) * s.ports;
          spread(Math.min(arrTot, over));
          s._limTc = s._limTc || {}; s._limTc[tc] = lim;
        }
        const tot = excess.b + excess.v;
        if (tot > 1e-9) {
          for (const x of classes) {
            const dx = Math.min(Q[x], excess[x]);
            if (dx <= 0) continue;
            const mfrac = Q[x] > 0 ? M[x] / Q[x] : 0;
            Q[x] -= dx; M[x] = Math.max(0, M[x] - dx * mfrac);
            if (x === 'b') ctr[si].dropB += dx; else ctr[si].dropV += dx;
            if (headroomDrop) ctr[si].dropHeadroom += dx;
            acc.drops[si] += dx;
          }
          if (!firstDrop[s.id]) { firstDrop[s.id] = t; events.push({ t, type: 'drop', stage: s.id, text: `${s.label}: first drop${headroomDrop ? ' (PFC headroom overflow)' : ''}` }); }
        }
      }
      const charted = si === 3 ? s.tc.v : s.tc.b;
      s._lim = isLossless(charted) ? null : (s._limTc && s._limTc[charted] !== undefined ? s._limTc[charted] : null);

      acc.outB[si] += out.b; acc.outV[si] += out.v; acc.outM[si] += outMk.b + outMk.v;
      // hand-off to next stage
      if (si === 0) { arr = { b: out.b, v: out.v }; arrMk = { b: outMk.b, v: outMk.v }; }
      else if (si === 1) {
        // decap at leaf2 ingress: CE in the outer header is copied inward only with RFC 6040 propagation
        let mb = outMk.b, mv = outMk.v;
        if (!d.burstQ.ceSurvivesDecap) { marksLostAtDecap += mb + mv; mb = 0; mv = 0; }
        outL2 = { b: out.b, v: out.v, mb, mv };
      } else if (si === 2) {
        delivered.b += out.b; deliveredMarked += outMk.b; acc.rxB += out.b; winDel += out.b; winMark += outMk.b;
        if (out.b > 0) lastByteT = t;
      } else { delivered.v += out.v; acc.rxV += out.v; }

      // peaks
      const perPort = (Q.b + Q.v) / s.ports;
      if (perPort > ctr[si].peak) { ctr[si].peak = perPort; ctr[si].peakT = t; ctr[si].peakDelayUs = (Q.b + Q.v) / s.cap; }
      const congested = perPort > 4 * c.mtu;
      if (congested && ctr[si].congStart === null) ctr[si].congStart = t;
      if (congested) ctr[si].congDur += dt;
    }

    // ---- 3. PFC: compute desired pause states (with hysteresis) --------------
    if (c.pfc) {
      const upd = (s, occ, name) => {
        const prev = s.cur;
        if (!prev && occ > XOFF) { s.cur = 1; s.xoffs++; events.push({ t, type: 'pfc', sig: name, text: `PFC XOFF: ${s.label}` }); }
        else if (prev && occ < XON) { s.cur = 0; }
        s.hist.push(s.cur);
      };
      const ltc = c.losslessTc;
      upd(sig.hostB, st[0].tc.b === ltc ? q[0].b / N : 0, 'hostB');
      upd(sig.hostV, st[0].tc.v === ltc ? q[0].v : 0, 'hostV');
      upd(sig.L1U, tcOcc(1, ltc) / U, 'L1U');
      upd(sig.SPD, (tcOcc(2, ltc) + tcOcc(3, ltc)) / U, 'SPD');
      for (const key in sig) if (eff(sig[key], k)) sig[key].pausedUs += dt;
    } else { for (const key in sig) sig[key].hist.push(0); }

    // ---- 4. sender reaction (DCTCP-like, once per base RTT) ------------------
    if (t - winStart >= W) {
      if (c.ecn && c.senderReact && winDel > 0) {
        const F = winMark / winDel;
        if (F > 0) mult = Math.max(0.05, mult * (1 - F / 2));
        else mult = Math.min(1, mult + 1 / 16);
      } else if (mult < 1) mult = Math.min(1, mult + 1 / 16);
      winStart = t; winDel = 0; winMark = 0;
    }

    // ---- 5. samples ----------------------------------------------------------
    if (k % sampleEvery === 0) {
      const span = sampleEvery * dt; // µs
      S.t.push(t);
      for (let si = 0; si < 4; si++) {
        S.q[si].push((q[si].b + q[si].v) / st[si].ports);
        S.qTc[si].push((si === 3 ? q[si].v : q[si].b) / st[si].ports);
        S.lim[si].push(st[si]._lim ?? null);
        S.drops[si].push(acc.drops[si]); S.marks[si].push(acc.marks[si]);
        S.outB[si].push((acc.outB[si] / span) * 0.008); S.outV[si].push((acc.outV[si] / span) * 0.008);
        S.mkFrac[si].push(acc.outB[si] + acc.outV[si] > 0 ? acc.outM[si] / (acc.outB[si] + acc.outV[si]) : 0);
      }
      const l2 = q[2].b;
      S.ocb.push(leafP.arch === 'voq' ? Math.min(l2, leafP.ocbBytes) : null);
      const g = (bytes) => (bytes / span) * 0.008; // bytes/µs -> Gbps
      S.rxB.push(g(acc.rxB)); S.rxV.push(g(acc.rxV)); S.offB.push(g(acc.offB)); S.offV.push(g(acc.offV));
      for (const key in sig) S.pause[key].push(eff(sig[key], k));
      S.mult.push(mult);
      acc = zacc();
    }

    // ---- 6. termination ------------------------------------------------------
    const sendersDone = remaining.every((r) => r <= 0);
    const burstInFlight = q[0].b + q[1].b + q[2].b;
    if (sendersDone && burstInFlight < 1 && burstDoneT === null) burstDoneT = t;
    if (burstDoneT !== null && t > burstDoneT * 1.12 + 10) break;
  }

  const endT = k * dt;
  const pk = c.mtu; // bytes per packet for display
  const counters = ctr.map((x, i) => ({
    ...x,
    label: st[i].label,
    sw: st[i].sw,
    dropPkts: Math.round((x.dropB + x.dropV) / pk),
    markedPkts: Math.round(x.marked / pk),
    lossless: { b: isLossless(st[i].tc.b), v: isLossless(st[i].tc.v) },
    tc: st[i].tc,
  }));
  const pfc = {};
  for (const key in sig) {
    const s = sig[key];
    const gbps = key.startsWith('host') ? c.hostGbps : c.uplinkGbps;
    const refreshUs = (65535 * 512) / (gbps * 1000) / 2; // max pause quanta, refreshed at half-life
    pfc[key] = { label: s.label, xoffs: s.xoffs, pausedUs: s.pausedUs, frames: s.xoffs ? s.xoffs * 2 + Math.floor(s.pausedUs / refreshUs) : 0 };
  }
  const totalDrop = counters.reduce((a, x) => a + x.dropB, 0);
  const victimDrop = counters.reduce((a, x) => a + x.dropV, 0);
  const victimExpected = c.victim ? d.victimBpus * endT : 0;

  // classification problems worth calling out
  const issues = [];
  const tcs = d.burstQ.tc;
  if (c.pfc) {
    const ll = (tc) => tc === c.losslessTc;
    if (ll(tcs.leaf1) !== ll(tcs.spine) || ll(tcs.spine) !== ll(tcs.leaf2)) issues.push({ kind: 'pfc-mismatch', text: `Burst is TC${tcs.leaf1} on Leaf1, TC${tcs.spine} on the spines and TC${tcs.leaf2} on Leaf2. Only TC${c.losslessTc} is no-drop, so a PAUSE for priority ${c.losslessTc} doesn't stop a hop that carries the burst in a different TC.` });
  }
  if (c.ecn && !d.burstQ.ceSurvivesDecap) issues.push({ kind: 'ecn-decap', text: 'ECN propagation is off: the outer header is Not-ECT, so the underlay can\'t mark it. Only Leaf2\'s egress (inner header) can mark.' });
  if (c.ecn && tcs.leaf2 !== c.losslessTc && tcs.leaf1 !== c.losslessTc && tcs.spine !== c.losslessTc) issues.push({ kind: 'ecn-queue', text: `ECN is configured on tx-queue ${c.losslessTc}, but the burst never lands in TC${c.losslessTc}.` });

  return {
    issues,
    derived: d,
    stages: st.map(({ id, label, sw, ports, cap, tc }) => ({ id, label, sw, ports, capBpus: cap, tc })),
    dt, endT, samples: S, counters, pfc, events: events.slice(0, 400),
    summary: {
      totalBurstBytes: d.totalBurstBytes,
      deliveredBurst: delivered.b,
      droppedBurst: totalDrop,
      dropPct: (100 * totalDrop) / d.totalBurstBytes,
      burstCompletionUs: burstDoneT ?? endT,
      idealCompletionUs: d.totalBurstBytes / Math.min(d.rxBpus, d.upBpus * U, d.hostBpus * N) + c.jitterUs,
      victimDelivered: delivered.v,
      victimDropped: victimDrop,
      victimGoodputPct: victimExpected > 0 ? (100 * delivered.v) / victimExpected : null,
      markedDelivered: deliveredMarked,
      marksLostAtDecap,
      minMult: Math.min(...S.mult),
      firstDrop,
    },
  };
}
