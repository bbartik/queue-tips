// DSCP -> traffic-class classification across a VXLAN tunnel.
//
// Model terms follow RFC 2983 (uniform vs pipe) and RFC 6040 (ECN tunnelling).
// EOS default DSCP->TC map is DSCP >> 3 (0-7 -> TC0, 24-31 -> TC3, 40-47 -> TC5 ...).
//
//  uniform: encap copies inner DSCP to outer; decap derives TC from the OUTER DSCP
//           (EOS: `vxlan qos dscp propagation encapsulation` +
//                 `vxlan qos dscp to traffic-class decapsulation`).
//  pipe:    encap writes a VTEP-chosen outer DSCP; decap derives TC from the INNER
//           DSCP. The underlay can be told anything, the tenant marking survives.

export const dscpToTc = (dscp) => (dscp >> 3) & 7;

export const DSCP_NAMES = {
  0: 'BE (0)', 8: 'CS1 (8)', 10: 'AF11 (10)', 18: 'AF21 (18)', 24: 'CS3 (24)',
  26: 'AF31 (26)', 34: 'AF41 (34)', 46: 'EF (46)', 48: 'CS6 (48)',
};

/**
 * @param {object} o
 * @param {number} o.dscp          inner (host) DSCP
 * @param {'uniform'|'pipe'} o.tunnelMode
 * @param {number} o.pipeOuterDscp outer DSCP written by the VTEP in pipe mode
 * @param {boolean} o.ecnPropagation RFC 6040 behaviour on/off
 * @param {boolean} o.ect          host marks packets ECN-capable
 */
export function classify(o) {
  const inner = o.dscp;
  const outer = o.tunnelMode === 'uniform' ? inner : o.pipeOuterDscp;
  const tc = {
    leaf1: dscpToTc(inner),                                   // host-facing port, trust dscp
    spine: dscpToTc(outer),                                   // underlay sees only the outer header
    leaf2: dscpToTc(o.tunnelMode === 'uniform' ? outer : inner),
  };
  return {
    innerDscp: inner,
    outerDscp: outer,
    tc,
    // Outer header is ECN-capable only if the VTEP copies ECT on encap.
    // Without propagation the outer ECN field is 00 (Not-ECT), so the
    // underlay cannot mark it, and any CE set there is lost on decap.
    outerEct: !!(o.ect && o.ecnPropagation),
    innerEct: !!o.ect,
    ceSurvivesDecap: !!o.ecnPropagation,
  };
}
