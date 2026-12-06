// Runs the simulator off the main thread so sliders stay responsive.
import { simulate } from './fluid.js';
self.onmessage = (e) => {
  const { id, cfg } = e.data;
  try { self.postMessage({ id, r: simulate(cfg) }); }
  catch (err) { self.postMessage({ id, error: String(err && err.stack || err) }); }
};
