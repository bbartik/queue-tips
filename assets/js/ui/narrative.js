// Turns a simulation result into numbered takeaways. Every sentence is
// computed from the result; nothing here is canned per preset.

import { fmtBytes, fmtUs } from './charts.js';

export function takeaways(res) {
  const d = res.derived, c = d.c, s = res.summary, C = res.counters;
  const out = [];
  const N = c.senders, U = c.uplinks;
  const inLeaf1 = N * c.hostGbps, upCap = U * c.uplinkGbps;
  const burstUs = (c.burstKB * 1024) / d.hostBpus;

  // 1. where the queue forms
  const ratio1 = inLeaf1 / upCap, ratio2 = Math.min(inLeaf1, upCap) / c.rxGbps;
  let where = `<b>${N} × ${c.hostGbps}G = ${inLeaf1}G</b> of burst converges on <b>one ${c.rxGbps}G port</b> (${ratio2.toFixed(1)}:1 at Leaf2's egress).`;
  if (ratio1 > 1.01) where += ` Leaf1's ${U}×${c.uplinkGbps}G uplinks are oversubscribed ${ratio1.toFixed(1)}:1 too, so a second queue forms there first.`;
  else where += ` Leaf1's ${U}×${c.uplinkGbps}G uplinks keep up (${ratio1.toFixed(2)}:1), so the spines pass it straight through.`;
  where += ` Each sender's burst lasts only <b>${fmtUs(burstUs)}</b> at line rate, so this is a microburst: a 1-second interface counter would average it away.`;
  out.push(where);

  // 2. peak + latency
  const hot = C.slice(0, 3).reduce((a, x) => (x.peak > a.peak ? x : a), C[0]);
  if (hot.peak > 4 * c.mtu) out.push(`Deepest queue: <b>${hot.label}</b> at <b>${fmtBytes(hot.peak)}</b> per port (t = ${fmtUs(hot.peakT)}). At line rate that is <b>${fmtUs(hot.peakDelayUs)}</b> of queueing delay. That's ${(hot.peakDelayUs / d.baseRttUs).toFixed(0)}× the fabric's base RTT of ${fmtUs(d.baseRttUs)}.`);

  // 3. drops
  if (s.droppedBurst > 0) {
    const ds = C.filter((x) => x.dropB > 0).map((x) => {
      const plat = x.sw === 'spine' ? d.spineP : d.leafP;
      let why;
      if (x.dropHeadroom > 0) why = res.issues.some((i) => i.kind === 'pfc-mismatch') ? 'PFC headroom overflow: the PAUSE went to a priority the upstream hop isn\'t using for this traffic, so nothing stopped' : 'PFC headroom overflow: the PAUSE took longer to land than the headroom could absorb';
      else if (plat.arch === 'voq') why = 'VOQ limit / HBM exhausted';
      else why = `dynamic threshold: with α = ${c.alpha}, one queue can take at most α/(1+α) = ${(100 * c.alpha / (1 + c.alpha)).toFixed(0)}% of the free buffer`;
      return `${x.label} dropped <b>${fmtBytes(x.dropB)}</b> (${x.dropPkts.toLocaleString()} pkts): ${why}`;
    });
    out.push(`<b>${s.dropPct.toFixed(1)}% of the burst was dropped.</b> ${ds.join('. ')}. Every dropped byte is a retransmit: an RTO for TCP, go-back-N for RoCE.`);
  } else if (hot.peak > 4 * c.mtu) {
    const plat = d.leafP;
    out.push(`<b>Zero drops.</b> ${c.pfc ? 'PFC held the burst back instead of dropping it.' : plat.arch === 'voq' ? `The ${plat.label.replace('Arista ', '')}'s ${fmtBytes(plat.bufferBytes)} of HBM swallowed it. The cost is latency, not loss.` : 'The shared pool had enough free space this time.'}`);
  }

  // 4. buffer architecture
  if (d.leafP.arch === 'shared') {
    const free = d.leafP.bufferBytes * (c.reachPct / 100) * (1 - c.bgPct / 100);
    out.push(`Shallow shared buffer: ${fmtBytes(d.leafP.bufferBytes)} on the chip, ${c.bgPct}% already used by other ports, so <b>${fmtBytes(free)}</b> is free. DT caps one hot queue near <b>${fmtBytes(free * c.alpha / (1 + c.alpha))}</b>. Raising α buys burst absorption by letting one port starve the others.`);
  } else {
    out.push(`Deep VOQ: the burst queues at Leaf2's <b>ingress</b> VOQs. The first ${fmtBytes(d.leafP.ocbBytes)} sits in on-chip SRAM, the rest spills to HBM. The per-VOQ limit (${c.voqLimitMB} MB ≈ ${fmtUs((c.voqLimitMB * 2 ** 20) / d.rxBpus)} at ${c.rxGbps}G) is the real ceiling, not the ${fmtBytes(d.leafP.bufferBytes)} on the datasheet.`);
  }

  // 5. ECN
  if (c.ecn) {
    const marked = C.reduce((a, x) => a + x.marked, 0);
    if (marked === 0) out.push(`ECN marked nothing: ${res.issues.find((i) => i.kind.startsWith('ecn'))?.text || 'queues never crossed the minimum threshold.'}`);
    else if (burstUs < 2 * d.baseRttUs) out.push(`ECN marked ${Math.round(marked / c.mtu).toLocaleString()} packets, but each burst finishes in ${fmtUs(burstUs)}, under 2× the ${fmtUs(d.baseRttUs)} RTT. <b>The marks arrive after the sender is done.</b> ECN controls standing queues, not microbursts.`);
    else out.push(`ECN marked ${Math.round(marked / c.mtu).toLocaleString()} packets and senders slowed to <b>${(s.minMult * 100).toFixed(0)}%</b> of line rate${c.senderReact ? '' : ' (reaction disabled: marks had no effect)'}. Bursts last ${(burstUs / d.baseRttUs).toFixed(1)} RTTs, long enough for the feedback loop to bite.`);
    if (s.marksLostAtDecap > 0) out.push(`<b>${Math.round(s.marksLostAtDecap / c.mtu).toLocaleString()} CE marks were lost at decapsulation</b>: without RFC 6040 propagation, Leaf2 throws the outer header away along with the congestion signal.`);
  }

  // 6. PFC
  if (c.pfc) {
    const sigs = Object.values(res.pfc).filter((p) => p.xoffs > 0);
    if (sigs.length) {
      out.push(`PFC fired on ${sigs.length} link group${sigs.length > 1 ? 's' : ''}: ${sigs.map((p) => `${p.label} (${fmtUs(p.pausedUs)} paused)`).join('; ')}. Congestion spread backwards hop by hop, all the way to the senders.`);
      if (c.victim && s.victimGoodputPct != null) {
        out.push(s.victimGoodputPct < 98
          ? `<b>The victim flow got ${s.victimGoodputPct.toFixed(0)}% of its ${c.victimGbps}G</b>, even though its receiver R2 was idle. It shares priority ${c.losslessTc} on the spine links, so every PAUSE meant for the burst stopped it too. That's head-of-line blocking${c.victimSameClass ? '. Move it to another class and watch it recover' : ''}.`
          : `The victim flow kept ${s.victimGoodputPct.toFixed(0)}% of its rate: ${c.victimSameClass ? 'pauses were too short to matter' : 'it rides a different priority, so PFC never paused it'}.`);
      }
      out.push(`Headroom check: at ${c.uplinkGbps}G with ${c.cableM} m of fiber, a PAUSE needs ~${fmtUs(d.pfcDelayFab)} to land, so headroom should be ≥ <b>${fmtBytes(d.headroomNeededFab)}</b> per port/priority. You configured ${c.headroomKB} KB${c.headroomKB * 1024 < d.headroomNeededFab ? ' <span style="color:#f08788">(too small)</span>' : ''}.`);
    }
  } else if (c.victim && s.victimGoodputPct != null && s.victimGoodputPct > 98) {
    out.push(`The victim flow was untouched (${s.victimGoodputPct.toFixed(0)}%). With no PFC, a congested egress queue only hurts traffic headed to that port. Output queueing and VOQs both prevent head-of-line blocking.`);
  }
  return out;
}
