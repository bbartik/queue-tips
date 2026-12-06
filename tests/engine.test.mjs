import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate, MB } from '../assets/js/engine/fluid.js';
import { classify } from '../assets/js/engine/qos.js';

test('bytes are conserved: delivered + dropped = offered burst', () => {
  const r = simulate({});
  const { deliveredBurst, droppedBurst, totalBurstBytes } = r.summary;
  assert.ok(Math.abs(deliveredBurst + droppedBurst - totalBurstBytes) / totalBurstBytes < 1e-3);
});

test('shallow shared buffer plateaus at alpha/(1+alpha) of free buffer', () => {
  const r = simulate({ alpha: 1, bgPct: 35 });
  const free = 32 * MB * 0.65;
  const l2r = r.counters.find((c) => c.id === 'L2R');
  assert.ok(Math.abs(l2r.peak - free / 2) / (free / 2) < 0.02, `peak ${l2r.peak} vs ${free / 2}`);
  assert.ok(l2r.dropB > 0);
});

test('deep VOQ absorbs the default burst with no drops', () => {
  const r = simulate({ leafPlatform: '7280CR3-32P4', spinePlatform: '7280CR3-32P4' });
  assert.equal(r.summary.droppedBurst, 0);
});

test('PFC with adequate headroom: no drops, upstream pauses, victim suffers', () => {
  const r = simulate({ pfc: true });
  assert.equal(r.summary.droppedBurst, 0);
  assert.ok(r.pfc.SPD.xoffs > 0 && r.pfc.L1U.xoffs > 0);
  assert.ok(r.summary.victimGoodputPct < 95);
});

test('pipe mode with outer DSCP 0 breaks PFC and is flagged', () => {
  const r = simulate({ pfc: true, tunnelMode: 'pipe', pipeOuterDscp: 0 });
  assert.ok(r.issues.some((i) => i.kind === 'pfc-mismatch'));
  assert.ok(r.summary.droppedBurst > 0);
});

test('ECN marks with propagation off never reach the sender from underlay hops', () => {
  const q = classify({ dscp: 26, tunnelMode: 'uniform', pipeOuterDscp: 0, ecnPropagation: false, ect: true });
  assert.equal(q.outerEct, false);
  const r = simulate({ ecn: true, ecnPropagation: false });
  const l1u = r.counters.find((c) => c.id === 'L1U');
  assert.equal(l1u.marked, 0);
  assert.ok(l1u.notEctWouldMark > 0);
});

test('ECN reaction lowers the peak queue for long bursts', () => {
  const a = simulate({}).counters.find((c) => c.id === 'L2R').peak;
  const b = simulate({ ecn: true }).counters.find((c) => c.id === 'L2R').peak;
  assert.ok(b < a * 0.8);
});
