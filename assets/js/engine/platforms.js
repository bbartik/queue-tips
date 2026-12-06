// Platform buffer figures. Every number here is from a vendor datasheet or
// architecture white paper; `src` keys resolve in SOURCES (bottom of file).
// Anything that is a teaching assumption rather than a published figure is
// flagged in `assumptions` so the UI can say so.

export const PLATFORMS = {
  '7050CX3-32S': {
    label: 'Arista 7050CX3-32S',
    silicon: 'Broadcom Trident3 (X7)',
    arch: 'shared',               // output-queued, dynamically shared buffer
    bufferBytes: 32 * 2 ** 20,    // 32 MB fully shared across all ports
    latencyNs: 800,               // "latency from 800ns"
    cellBytes: 256,               // LANZ reports Trident3 queue length in 256-byte segments
    maxPortGbps: 100,             // 32x100G QSFP100
    src: ['7050x3-ds', '7050x3-wp', 'lanz'],
    notes: 'One 32 MB pool shared by every port. Admission per queue is a dynamic threshold (DT) on free buffer.',
  },
  '7060DX5-64S': {
    label: 'Arista 7060DX5-64S',
    silicon: 'Broadcom Tomahawk4',
    arch: 'shared',
    bufferBytes: 114 * 2 ** 20,   // 114 MB shared
    latencyNs: 825,               // cut-through, "as low as 825ns"
    cellBytes: null,              // LANZ segment size for TH4 not in the docs we cite; UI shows bytes
    maxPortGbps: 400,
    src: ['7060x5-ds'],
    assumptions: ['Tomahawk-family silicon partitions its buffer across pipes/ITMs (original Tomahawk: 4 cores x 4 MB, not loanable). The model lets one port reach the "reachable pool" fraction you set; it does not know TH4\'s exact split.'],
    notes: 'Large shared pool, but Tomahawk-class chips slice the pool, so one hot port cannot use all of it.',
  },
  '7280CR3-32P4': {
    label: 'Arista 7280CR3-32P4',
    silicon: 'Broadcom Jericho2',
    arch: 'voq',                  // ingress virtual output queues, credit-scheduled
    bufferBytes: 8 * 2 ** 30,     // 8 GB HBM2 packet buffer
    ocbBytes: 32 * 2 ** 20,       // 32 MB on-chip buffer (Jericho2)
    voqLimitBytes: 500 * 2 ** 20, // per-VOQ limit, 500 MB (WP table: 40 ms @100G, 10 ms @400G)
    latencyNs: 3800,              // "from 3.8 us"
    cellBytes: 1,                 // LANZ on Jericho reports bytes
    maxPortGbps: 400,             // 32x100G + 4x400G
    src: ['7280r3-ds', '7280r3-wp', 'lanz'],
    notes: 'Uncongested traffic stays on-chip; congested VOQs spill to HBM. Egress grants credits, so the egress port never sees a queue.',
  },
  '7280SR3-48YC8': {
    label: 'Arista 7280SR3-48YC8',
    silicon: 'Broadcom Jericho2',
    arch: 'voq',
    bufferBytes: 4 * 2 ** 30,     // 4 GB
    ocbBytes: 32 * 2 ** 20,
    voqLimitBytes: 500 * 2 ** 20,
    latencyNs: 3800,
    cellBytes: 1,
    maxPortGbps: 100,             // 48x25G + 8x100G
    src: ['7280r3-ds', '7280r3-wp', 'lanz'],
    notes: '25G leaf with 100G uplinks; same VOQ model, half the HBM of the 32P4.',
  },
};

export const SOURCES = {
  '7050x3-ds': { title: 'Arista 7050X3 Series datasheet', url: 'https://www.arista.com/en/products/7050x3-series-network-switch-datasheet', claim: '32 MB packet buffer fully shared across all ports; latency 800 ns' },
  '7050x3-wp': { title: 'Arista 7050X3 Switch Architecture white paper', url: 'https://www.arista.com/assets/data/pdf/Whitepapers/7050X3_Architecture_WP.pdf', claim: 'Fully shared 32 MB buffer with dynamic buffer management' },
  '7060x5-ds': { title: 'Arista 7060X5 Series datasheet', url: 'https://www.arista.com/assets/data/pdf/Datasheets/7060X5-Datasheet.pdf', claim: '114 MB shared packet buffer; latency as low as 825 ns' },
  '7280r3-ds': { title: 'Arista 7280R3 Series datasheet', url: 'https://www.arista.com/assets/data/pdf/Datasheets/7280R3-Data-Sheet.pdf', claim: '7280CR3-32P4: 8 GB packet buffer; 7280SR3-48YC8: 4 GB; latency from 3.8 us' },
  '7280r3-wp': { title: 'Arista 7280R3 Switch Architecture white paper', url: 'https://www.arista.com/assets/data/pdf/Whitepapers/7280R3-Platform-Architecture-WP.pdf', claim: '32 MB on-chip buffer (Jericho2), 8 GB HBM2 per packet processor; per-VOQ limit 500 MB (40 ms @100G)' },
  'lanz': { title: 'EOS User Manual: Latency Analyzer (LANZ)', url: 'https://www.arista.com/en/um-eos/eos-latency-analyzer-lanz', claim: 'Trident3 reports queue length in 256-byte segments; Jericho reports bytes; Jericho polling mode reports every 800 us' },
  'vxlan-qos': { title: 'EOS User Manual: VXLAN DSCP Mapping', url: 'https://www.arista.com/en/um-eos/eos-vxlan-dscp-mapping', claim: 'vxlan qos dscp propagation encapsulation; vxlan qos dscp to traffic-class decapsulation; show vxlan qos' },
  'vxlan-toi': { title: 'Arista TOI: VXLAN DSCP/ECN propagation', url: 'https://www.arista.com/en/support/toi/author/149-harish', claim: 'Default bridged encap: outer DSCP derived from TC, ECN bits set to zero' },
  'ai-guide': { title: 'Arista AI Network Fabric Deployment Guide', url: 'https://arista.com/assets/data/pdf/AI-Network-Fabric_Deployment_Guide.pdf', claim: 'qos profile with priority-flow-control priority 3 no-drop and random-detect ecn thresholds' },
  'roce-guide': { title: 'Arista/Broadcom RoCE Deployment Guide', url: 'https://www.arista.com/assets/data/pdf/Broadcom-RoCE-Deployment-Guide.pdf', claim: 'show priority-flow-control interfaces ... counters (Port RxPfc TxPfc); PFC watchdog' },
  'th-cores': { title: 'UCSC buffer notes: Arista 7060CX (Tomahawk)', url: 'https://people.ucsc.edu/~warner/Bufs/7060CX.html', claim: 'Tomahawk has four cores each with its own 4 MB buffer pool; buffers cannot be loaned between cores' },
  'rfc6040': { title: 'RFC 6040: Tunnelling of Explicit Congestion Notification', url: 'https://www.rfc-editor.org/rfc/rfc6040', claim: 'Decapsulation copies CE from the outer header into the inner header' },
  'rfc2983': { title: 'RFC 2983: Differentiated Services and Tunnels', url: 'https://www.rfc-editor.org/rfc/rfc2983', claim: 'Uniform vs pipe models for DSCP across tunnels' },
};
