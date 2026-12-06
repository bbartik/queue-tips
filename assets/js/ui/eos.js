// EOS config + show-command renderers.
// Tags:  verified  = command syntax / output strings match the cited EOS manual or Arista guide
//        illustrative = values come from the model; column layout abridged
// We never invent a command name. Where we are unsure of a knob, we say so in a comment.

import { fmtBytes, fmtUs } from './charts.js';

const PORTS = { '7050CX3-32S': 32, '7060DX5-64S': 64, '7280CR3-32P4': 36, '7280SR3-48YC8': 56 };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

function block(cmd, tag, note, body, src) {
  const pill = tag === 'verified' ? '<span class="pill verified">verified syntax</span>' : '<span class="pill illus">illustrative output</span>';
  const srcLink = src ? ` · <a href="${src.url}" target="_blank" rel="noopener">${esc(src.title)}</a>` : '';
  return `<div class="cmd"><div class="meta">${pill}<span>${note}${srcLink}</span></div><pre class="term">${cmd ? `<span class="p">${esc(cmd)}</span>\n` : ''}${body}</pre></div>`;
}

function names(res) {
  const c = res.derived.c;
  const lp = PORTS[c.leafPlatform] || 32;
  const up = Array.from({ length: c.uplinks }, (_, j) => `Ethernet${lp - c.uplinks + 1 + j}/1`);
  return { up, host: (i) => `Ethernet${i + 1}/1`, nHostShown: Math.min(c.senders, 4), victim: `Ethernet${Math.min(c.senders + 1, lp - c.uplinks)}/1` };
}

// emulate LANZ polling on Jericho: one sample of the most congested queue every 800 us
function polledPeak(res, si) {
  const S = res.samples; const offset = 137; let best = 0;
  for (let tp = offset; tp <= res.endT; tp += 800) {
    let lo = 0, hi = S.t.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S.t[m] < tp) lo = m; else hi = m; }
    best = Math.max(best, S.q[si][lo] || 0);
  }
  return best;
}

function lanz(res, si, sw, intf) {
  const c = res.derived.c; const plat = sw === 'spine' ? res.derived.spineP : res.derived.leafP;
  const ctr = res.counters[si]; const tc = res.stages[si].tc.b;
  if (ctr.peak < 4 * c.mtu) return block(`${sw}# show queue-monitor length`, 'illustrative', 'LANZ (`queue-monitor length`): no congestion event above threshold on this switch.', '<span class="c">! no entries</span>');
  if (plat.arch === 'voq') {
    const polled = polledPeak(res, si);
    const body = [
      'Type: P = Polling, E = End, S = Start, U = Update',
      `${pad('Type', 5)} ${pad('Time', 19)} ${pad('Intf(TC)', 14)} ${lpad('Queue Length', 13)} ${lpad('Duration', 10)} ${pad(' Ingress', 10)}`,
      `${pad('', 5)} ${pad('', 19)} ${pad('', 14)} ${lpad('(bytes)', 13)} ${lpad('(usecs)', 10)} ${pad(' Port-set', 10)}`,
      `${'-'.repeat(5)} ${'-'.repeat(19)} ${'-'.repeat(14)} ${'-'.repeat(13)} ${'-'.repeat(10)} ${'-'.repeat(10)}`,
      `${pad('P', 5)} ${pad('0:00:01.48712 ago', 19)} ${pad(`${intf.replace('Ethernet', 'Et')}(${tc})`, 14)} <span class="hl">${lpad(Math.round(polled), 13)}</span> ${lpad(Math.round(ctr.congDur), 10)} ${pad(' Et1-24', 10)}`,
    ].join('\n');
    const miss = ctr.peak > 0 ? (100 * (1 - polled / ctr.peak)) : 0;
    const note = `Jericho LANZ defaults to polling mode: one sample of the most congested queue every 800 µs. True peak in the model: <b>${fmtBytes(ctr.peak)}</b>; what polling saw: <b>${fmtBytes(polled)}</b>${miss > 15 ? ` (<span style="color:#f6c65b">missed ${miss.toFixed(0)}% of the peak</span>). Use <code>queue-monitor length notifying</code> for microbursts` : ''}.`;
    return block(`${sw}# show queue-monitor length`, 'illustrative', note, body, { title: 'EOS manual: LANZ', url: 'https://www.arista.com/en/um-eos/eos-latency-analyzer-lanz' });
  }
  const seg = plat.cellBytes;
  const len = seg ? Math.round(ctr.peak / seg) : Math.round(ctr.peak);
  const body = [
    `Report generated at 2026-12-06 13:07:41`,
    `${pad('Type', 5)} ${pad('Time', 19)} ${pad('Interface', 12)} ${lpad('Queue length', 13)} ${lpad('Duration', 10)} ${lpad('Time of max', 12)}`,
    `${pad('', 5)} ${pad('', 19)} ${pad('', 12)} ${lpad(seg ? `(segments)` : '(bytes)', 13)} ${lpad('(usecs)', 10)} ${lpad('(usecs)', 12)}`,
    `${'-'.repeat(5)} ${'-'.repeat(19)} ${'-'.repeat(12)} ${'-'.repeat(13)} ${'-'.repeat(10)} ${'-'.repeat(12)}`,
    `${pad('E', 5)} ${pad('0:00:01.48712 ago', 19)} ${pad(intf.replace('Ethernet', 'Et'), 12)} <span class="hl">${lpad(len, 13)}</span> ${lpad(Math.round(ctr.congDur), 10)} ${lpad(Math.round(ctr.peakT - (ctr.congStart || 0)), 12)}`,
  ].join('\n');
  const note = seg ? `Trident3 LANZ counts ${seg}-byte segments: ${len.toLocaleString()} × ${seg} B = ${fmtBytes(len * seg)} peak (${fmtUs(ctr.peakDelayUs)} of queueing at line rate).` : `Peak ${fmtBytes(ctr.peak)}.`;
  return block(`${sw}# show queue-monitor length all`, 'illustrative', note, body, { title: 'EOS manual: LANZ', url: 'https://www.arista.com/en/um-eos/eos-latency-analyzer-lanz' });
}

function pfcCounters(sw, rows) {
  const body = [`${pad('Port', 16)} ${lpad('RxPfc', 10)} ${lpad('TxPfc', 10)}`, `${'-'.repeat(16)} ${'-'.repeat(10)} ${'-'.repeat(10)}`]
    .concat(rows.map(([p, rx, tx]) => `${pad(p.replace('Ethernet', 'Et'), 16)} ${lpad(rx, 10)} ${tx > 0 ? `<span class="hl">${lpad(tx, 10)}</span>` : lpad(tx, 10)}`)).join('\n');
  return block(`${sw}# show priority-flow-control interfaces counters`, 'illustrative', 'Header from the Arista RoCE deployment guide; frame counts estimated as XOFF + XON + quanta refreshes.', body, { title: 'Arista RoCE Deployment Guide', url: 'https://www.arista.com/assets/data/pdf/Broadcom-RoCE-Deployment-Guide.pdf' });
}

function discards(sw, rows, arch) {
  if (arch === 'voq') {
    const tot = rows.reduce((a, r) => a + r[1], 0);
    return block(null, 'illustrative', 'VOQ platforms drop at the <b>ingress</b> VOQ, not at the egress port, so egress OutDiscards stays clean. Look at per-queue/VOQ drop counters on the ingress chip.', `<span class="c">! model: ${tot.toLocaleString()} packets dropped in VOQs toward ${rows.map((r) => r[0]).join(', ')}</span>`);
  }
  const body = [`${pad('Port', 16)} ${lpad('InDiscards', 12)} ${lpad('OutDiscards', 12)}`, `${'-'.repeat(16)} ${'-'.repeat(12)} ${'-'.repeat(12)}`]
    .concat(rows.map(([p, out]) => `${pad(p.replace('Ethernet', 'Et'), 16)} ${lpad(0, 12)} ${out > 0 ? `<span class="bad">${lpad(out.toLocaleString(), 12)}</span>` : lpad(0, 12)}`)).join('\n');
  return block(`${sw}# show interfaces counters discards`, 'illustrative', 'Shared-buffer chips tail-drop at the egress queue, so congestion drops show up as OutDiscards on the congested port.', body);
}

export function renderConfig(res) {
  const c = res.derived.c;
  const lines = [];
  lines.push('<span class="c">! leaf1 / leaf2 (spines identical minus the Vxlan1 interface)</span>');
  lines.push('queue-monitor length');
  if (res.derived.leafP.arch === 'voq') lines.push('queue-monitor length notifying   <span class="c">! catch sub-800us bursts on Jericho</span>');
  lines.push('!');
  if (c.pfc || c.ecn) {
    lines.push('qos profile fabric');
    lines.push('   qos trust dscp');
    if (c.pfc) { lines.push('   priority-flow-control on'); lines.push(`   priority-flow-control priority ${c.losslessTc} no-drop`); }
    lines.push(`   tx-queue ${c.losslessTc}`);
    lines.push('      no priority');
    if (c.ecn) lines.push(`      random-detect ecn minimum-threshold ${c.ecnMinKB} kbytes maximum-threshold ${c.ecnMaxKB} kbytes max-mark-probability ${c.ecnMaxProb}`);
    lines.push('!');
    lines.push('interface Ethernet1/1');
    lines.push('   service-profile fabric');
    lines.push('!');
  } else lines.push('<span class="c">! no PFC / ECN configured: every queue is lossy tail-drop</span>\n!');
  lines.push('interface Vxlan1');
  if (c.tunnelMode === 'uniform') {
    lines.push('   vxlan qos dscp propagation encapsulation');
    lines.push('   vxlan qos dscp to traffic-class decapsulation');
  } else {
    lines.push(`   <span class="c">! "pipe" in this model: outer DSCP = ${c.pipeOuterDscp}, Leaf2 classifies on the inner DSCP.</span>`);
    lines.push('   <span class="c">! EOS has no knob literally named "pipe". Without dscp propagation, bridged</span>');
    lines.push('   <span class="c">! encap derives the outer DSCP from the TC (Arista TOI). A remark policy can force a value.</span>');
  }
  lines.push(`   <span class="c">! ECN propagation (RFC 6040): ${c.ecnPropagation ? 'ENABLED' : 'DISABLED'} in this model. Knob name varies by EOS train; verify with "show vxlan qos".</span>`);
  const cfg = block(null, 'verified', 'Syntax as in Arista\'s AI fabric deployment guide and the EOS VXLAN DSCP mapping page. Values from your controls.', lines.join('\n'), { title: 'Arista AI Network Fabric Deployment Guide', url: 'https://arista.com/assets/data/pdf/AI-Network-Fabric_Deployment_Guide.pdf' });
  const ecnCount = c.ecn ? block(null, 'verified', 'Optional: count ECN-marked packets per egress tx-queue (syntax from the same guide).', [`hardware counter feature ecn out`, `!`, `interface Ethernet1/1`, `   uc-tx-queue ${c.losslessTc}`, `      random-detect ecn count`].join('\n'), { title: 'Arista AI Network Fabric Deployment Guide', url: 'https://arista.com/assets/data/pdf/AI-Network-Fabric_Deployment_Guide.pdf' }) : '';
  let vq;
  if (c.tunnelMode === 'uniform') {
    vq = block('leaf1# show vxlan qos', 'verified', 'Output strings from the EOS manual. The ECN line reflects the model setting.', [
      `VXLAN ECN Propagation is ${c.ecnPropagation ? 'Enabled' : 'Disabled'}.`,
      'Outer header DSCP is derived from Inner DSCP.',
      'Traffic Class is derived from Outer DSCP.'].join('\n'), { title: 'EOS manual: VXLAN DSCP Mapping', url: 'https://www.arista.com/en/um-eos/eos-vxlan-dscp-mapping' });
  } else vq = '';
  return cfg + ecnCount + vq;
}

export function renderSwitch(res, which) {
  const c = res.derived.c; const n = names(res); const pf = res.pfc;
  const C = res.counters;
  const pk = (b) => Math.round(b / c.mtu);
  let out = '';
  if (which === 'leaf1') {
    out += lanz(res, 0, 'leaf1', n.up[0]);
    if (c.pfc) {
      const rows = [];
      for (let i = 0; i < n.nHostShown; i++) rows.push([n.host(i), 0, pf.hostB.frames]);
      if (c.victim) rows.push([n.victim, 0, pf.hostV.frames]);
      n.up.forEach((p) => rows.push([p, pf.L1U.frames, 0]));
      out += pfcCounters('leaf1', rows);
    }
    out += discards('leaf1', n.up.map((p) => [p, pk((C[0].dropB + C[0].dropV) / c.uplinks)]), res.derived.leafP.arch);
  } else if (which === 'spine1') {
    out += lanz(res, 1, 'spine1', 'Ethernet2/1');
    if (c.pfc) out += pfcCounters('spine1', [['Ethernet1/1', 0, pf.L1U.frames], ['Ethernet2/1', pf.SPD.frames, 0]]);
    out += discards('spine1', [['Ethernet2/1', pk((C[1].dropB + C[1].dropV) / c.uplinks)]], res.derived.spineP.arch);
  } else {
    out += lanz(res, 2, 'leaf2', 'Ethernet1/1');
    if (c.pfc) out += pfcCounters('leaf2', n.up.map((p) => [p, 0, pf.SPD.frames]).concat([['Ethernet1/1', 0, 0]]));
    out += discards('leaf2', [['Ethernet1/1', pk(C[2].dropB)], ['Ethernet2/1', pk(C[3].dropV)]], res.derived.leafP.arch);
    if (c.ecn) {
      const tot = C.reduce((a, x) => a + x.markedPkts, 0);
      out += block(null, 'illustrative', 'ECN marks per hop in the model (needs <code>random-detect ecn count</code> for the switch to count them).', C.slice(0, 3).map((x) => `${pad(x.label, 18)} CE-marked ${lpad(x.markedPkts.toLocaleString(), 9)} pkts${x.notEctWouldMark > 0 ? `   <span class="bad">would have marked ${pk(x.notEctWouldMark).toLocaleString()} but outer header is Not-ECT</span>` : ''}`).join('\n') + `\n<span class="c">! total ${tot.toLocaleString()} · CE lost at decap: ${pk(res.summary.marksLostAtDecap).toLocaleString()}</span>`);
    }
  }
  return out;
}
