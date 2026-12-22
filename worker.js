// Generates chunks off the main thread. Falls back to the main thread if workers are unavailable.
self.window = self;
importScripts('blocks.js?v=6', 'worldgen.js?v=6');
let gen = null;
let epoch = 0;
onmessage = (e) => {
  const m = e.data;
  if (m.seed !== undefined) { gen = self.GW.createWorldGen(m.seed, m.version); epoch = m.epoch; return; }
  if (!gen || m.epoch !== epoch) return;
  const data = gen.generate(m.cx, m.cz);
  postMessage({ cx: m.cx, cz: m.cz, epoch, data }, [data.buffer]);
};
