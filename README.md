# queue-tips

**Buffers & flow behavior in data center fabrics, as an interactive, NANOG-style talk.**

Live site: https://bbartik.github.io/queue-tips/

Every scenario is a slide you can play with: an animated leaf-spine topology
with live queue gauges, controls for buffer architecture / ECN / PFC / DSCP→TC
/ uniform vs pipe, queue-depth charts in microseconds, drop/ECN/PFC counters,
and the EOS config and show output you'd see on the box.

## Scenarios

| # | Scenario | Status |
|---|---|---|
| 1 | [The 100G microburst across EVPN-VXLAN](scenarios/01-evpn-microburst/) | live |
| 2–7 | Speed mismatch, incast at scale, ECMP collisions, PFC storms, noisy class, deep-buffer latency | planned |

## How it works

- **Fluid model**, `dq/dt = in − out − drops`, time-stepped at 10–250 ns.
  Pure ES modules in `assets/js/engine/`, run in a Web Worker in the browser
  and under Node for tests.
- **Buffer figures from datasheets.** See [`sources.html`](sources.html) and
  [`assets/js/engine/platforms.js`](assets/js/engine/platforms.js).
- **No build, no dependencies.** Charts are hand-rolled canvas, topology is SVG.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full plan and roadmap.

## Run locally

```bash
python3 -m http.server 8000     # then open http://localhost:8000
node --test tests/engine.test.mjs
```

(ES modules and workers need HTTP, so `file://` won't work.)

## Disclaimer

A teaching model, not a switch emulator. EOS output blocks are tagged
*verified syntax* or *illustrative output*. Arista and EOS are trademarks of
Arista Networks; this project is independent.
