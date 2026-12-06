# queue-tips — architecture plan

> A static, GitHub Pages–hosted, talk-style site for teaching buffers and flow
> behavior in data center fabrics. Every scenario is a "slide" you can play with.

## 1. Goals and non-goals

**Goals**

- Teach *why* a queue forms, where it forms, and what each knob (buffer
  architecture, ECN, PFC, DSCP/TC mapping, tunnel QoS mode) changes, in µs and bytes.
- Be **transparent**: every number on screen traces to one equation on the page
  and one datasheet citation. No hidden magic constants; assumptions are labeled.
- Zero build step, zero backend. Clone it, open `index.html` with any static server, done.
- Each scenario is self-contained and shareable by URL (state lives in the hash).

**Non-goals**

- Not a switch emulator. No per-packet scheduling, no cell-level buffer accounting,
  no ASIC pipeline modeling. If a result depends on those, the scenario says so.
- No vendor ranking. Platforms are there to give realistic buffer sizes, not to pick winners.

## 2. Repository layout

```
queue-tips/
├── index.html                      # the "talk": title slide, agenda, scenario list
├── architecture.html               # this plan, rendered for the site
├── sources.html                    # every datasheet / RFC / EOS manual citation
├── scenarios/
│   └── 01-evpn-microburst/
│       └── index.html              # Scenario 1 page (narrative + lab)
├── assets/
│   ├── css/qt.css                  # one stylesheet, dark "slide" theme
│   └── js/
│       ├── engine/                 # PURE modules, no DOM — run in browser, worker, and Node
│       │   ├── platforms.js        # buffer figures + source keys
│       │   ├── qos.js              # DSCP→TC, uniform/pipe, RFC 6040 ECN rules
│       │   ├── fluid.js            # the time-stepped fluid simulator
│       │   └── worker.js           # runs simulate() off the main thread
│       ├── ui/                     # DOM-only modules, scenario-agnostic
│       │   ├── charts.js           # canvas line chart + event-lane chart (no deps)
│       │   ├── topology.js         # SVG topology, gauges, packet particles, PAUSE overlays
│       │   ├── eos.js              # EOS config + show-command renderers
│       │   └── narrative.js        # turns a result into plain-language takeaways
│       └── scenarios/
│           └── s01.js              # Scenario 1 wiring: controls, presets ("acts"), playback
├── tests/engine.test.mjs           # node --test, physics sanity checks
├── ARCHITECTURE.md / SOURCES.md / README.md
└── .nojekyll
```

**Rule:** `engine/` never touches the DOM, `ui/` never does physics. A scenario
module is glue: it maps controls → engine config → UI.

## 3. The teaching model

### Why fluid, not event-driven

A packet-level discrete-event simulator is more "real", but its output is hard to
explain from the stage: why did *that* packet drop? A fluid model treats traffic
as a continuous flow and integrates each queue:

```
dq/dt = arrivals(t) − service(t) − drops(t)
```

At dt ≈ 10–250 ns, it reproduces the shape that matters for microbursts (fill
slope = oversubscription, drain slope = egress rate, plateau = admission limit)
and every curve can be derived on a whiteboard. Packet counts are `bytes / MTU`.

The engine is still built so an event-driven engine can be dropped in later with
the same `simulate(config) → result` contract (see §6).

### Stages

Scenario 1 aggregates the fabric into four egress stages:

| Stage | Where | Ports | Who shares it |
|---|---|---|---|
| `L1U` | Leaf1 → spines | U uplinks (ECMP, assumed perfect) | burst + victim |
| `SPD` | Spines → Leaf2 | U (one per spine) | burst + victim |
| `L2R` | Leaf2 → receiver R | 1 | burst |
| `L2V` | Leaf2 → victim receiver R2 | 1 | victim |

### Admission (who gets dropped)

- **Shallow shared buffer (Trident/Tomahawk):** dynamic threshold.
  A queue may grow while `depth < α · (pool − background − used)`. With one hot
  queue it settles at `α/(1+α) · free`. α = 1 → half of what's free.
- **Deep VOQ (Jericho2):** per-VOQ limit (default 500 MB per the 7280R3 white
  paper) bounded by free HBM. Uncongested traffic stays in the 32 MB on-chip buffer.
- **Lossless TC (PFC no-drop):** no egress tail-drop. Each ingress port/priority
  may hold `XOFF + headroom`; past that, the PAUSE arrived too late → headroom overflow drop.

### ECN

Marking is linear between `min` and `max` per-port depth, up to `max-mark-probability`,
and 100% above `max`. It applies only to the configured tx-queue (the no-drop TC,
like Arista's AI/RoCE deployment guide), and only if the header being marked is ECT:
underlay hops mark the **outer** header, so they need RFC 6040 propagation.
Senders optionally react once per base RTT (DCTCP-style: `rate ×= 1 − F/2`).

### PFC

Per-hop pause with hysteresis (XON = XOFF/2) and a reaction delay
`cable + processing (1 µs, assumption) + one MTU in flight`. Pauses propagate
hop by hop, so congestion spreads to upstream links and HOL-blocks any flow in
the same priority, which is what the **victim flow** exists to show.

### QoS across the tunnel

`qos.js` implements uniform vs pipe (RFC 2983) and ECN tunnelling (RFC 6040),
using the EOS default map `TC = DSCP >> 3`. The TC each hop assigns decides
whether that hop is lossless and ECN-enabled for the burst, so a wrong
outer-DSCP choice visibly breaks PFC/ECN.

## 4. UI architecture

- **Simulate once, play back many times.** Any control change posts the config
  to a Web Worker; the full trace comes back (≈1–2k samples). Animation, charts,
  counters, and EOS output all read the same trace at a cursor time. Scrubbing is free.
- **Charts:** hand-rolled canvas (no dependencies), one y-axis per chart,
  crosshair + tooltip, click to seek. Series colors are fixed per entity
  (Leaf1 uplinks, spines, Leaf2 egress) and validated for color-vision deficiency.
- **Topology:** SVG. Gauges per egress queue on a shared scale, particles whose
  density follows link utilization, CE-marked particles in amber, drops as red
  bursts, PAUSE overlays on links.
- **EOS panel:** generated config and show-command output for each switch. Each
  block is tagged *verified syntax* (matches the cited EOS manual or deployment guide) or
  *illustrative output* (format abridged, values from the model).
- **State in the URL hash**, so "look at this" is a link.

## 5. Scenario roadmap

| # | Scenario | New mechanics |
|---|---|---|
| 1 | **100G microburst across an EVPN-VXLAN fabric** (this release) | DT vs VOQ, ECN, PFC, DSCP/TC, uniform vs pipe |
| 2 | Speed mismatch: 400G spine → 100G host | serialization, burst stretching, cut-through vs store-and-forward |
| 3 | Incast at scale (AI all-to-all / storage) | many-to-one fan-in sweep, buffer per port vs fan-in curve |
| 4 | ECMP collisions and elephants | per-flow hashing, spine queues, DLB/flowlet |
| 5 | PFC storms and the watchdog | stuck queues, watchdog drop/forward recovery |
| 6 | Multi-tenant: one noisy TC | DWRR scheduling, strict priority, starvation |
| 7 | Deep buffers and latency budgets | bufferbloat, when 40 ms of buffer hurts |

Each new mechanic lands in `engine/` behind config flags, with a test, before
any scenario uses it.

## 6. Engine contract

```js
simulate(config) → {
  derived,            // RTT, efficiencies, headroom math, classification
  stages, dt, endT,
  samples: { t[], q[stage][], lim[stage][], rxB[], rxV[], outB/outV/mkFrac[stage][], pause{}, mult[] },
  counters[stage], pfc{signal}, events[], issues[], summary
}
```

## 7. Testing and deployment

- `node --test tests/engine.test.mjs` runs physics sanity checks (conservation of bytes, DT
  plateau = α/(1+α)·free, deep buffer has no drops, PFC = zero congestion drops
  when headroom suffices, pipe-mode mismatch is detected).
- GitHub Pages serves the repository root from `main` (`.nojekyll` so `assets/` is served as-is).
