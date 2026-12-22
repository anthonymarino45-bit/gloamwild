// Gloamwild engine: chunk storage, light propagation, meshing and the WebGL2 renderer.
(() => {
  'use strict';
  const GW = window.GW = window.GW || {};
  const S = 16, H = 128, AREA = S * S, VOL = AREA * H;

  // ------------------------------------------------------------------ matrices
  const M4 = GW.M4 = {
    create: () => { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
    mul(o, a, b) {
      for (let c = 0; c < 4; c++) {
        const x = b[c * 4], y = b[c * 4 + 1], z = b[c * 4 + 2], w = b[c * 4 + 3];
        for (let r = 0; r < 4; r++) T16[c * 4 + r] = a[r] * x + a[4 + r] * y + a[8 + r] * z + a[12 + r] * w;
      }
      o.set(T16); return o;
    },
    perspective(o, fov, asp, n, f) {
      const t = 1 / Math.tan(fov / 2); o.fill(0);
      o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = 2 * f * n / (n - f); return o;
    },
    ortho(o, r, t, n, f) { o.fill(0); o[0] = 1 / r; o[5] = 1 / t; o[10] = -2 / (f - n); o[14] = -(f + n) / (f - n); o[15] = 1; return o; },
    // View matrix from the eye position and a right/up/back basis.
    view(o, e, r, u, b) {
      o[0] = r[0]; o[4] = r[1]; o[8] = r[2]; o[1] = u[0]; o[5] = u[1]; o[9] = u[2]; o[2] = b[0]; o[6] = b[1]; o[10] = b[2];
      o[3] = o[7] = o[11] = 0; o[15] = 1;
      o[12] = -(r[0] * e[0] + r[1] * e[1] + r[2] * e[2]); o[13] = -(u[0] * e[0] + u[1] * e[1] + u[2] * e[2]); o[14] = -(b[0] * e[0] + b[1] * e[1] + b[2] * e[2]);
      return o;
    },
    // Translation * rotY * rotX * rotZ * scale
    trs(o, x, y, z, ry, rx, rz, sx, sy, sz) {
      const a = Math.cos(ry), b = Math.sin(ry), c = Math.cos(rx), d = Math.sin(rx), e = Math.cos(rz), f = Math.sin(rz);
      o[0] = (a * e + b * d * f) * sx; o[1] = c * f * sx; o[2] = (-b * e + a * d * f) * sx; o[3] = 0;
      o[4] = (-a * f + b * d * e) * sy; o[5] = c * e * sy; o[6] = (b * f + a * d * e) * sy; o[7] = 0;
      o[8] = b * c * sz; o[9] = -d * sz; o[10] = a * c * sz; o[11] = 0;
      o[12] = x; o[13] = y; o[14] = z; o[15] = 1; return o;
    },
  };
  const T16 = new Float32Array(16);

  // ------------------------------------------------------------------ world
  const chunks = new Map();
  const key = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);
  let OPAQUE, BLOCKS, CLEAR, ATTEN, EMIT, KIND; // per-id lookup tables
  let edits = new Map();
  let workers = [], epoch = 0, pending = new Set(), nextWorker = 0, gen = null;
  const arrived = [];

  function buildTables() {
    OPAQUE = new Uint8Array(256); BLOCKS = new Uint8Array(256); CLEAR = new Uint8Array(256); ATTEN = new Uint8Array(256).fill(1); EMIT = new Uint8Array(256); KIND = new Uint8Array(256);
    for (const b of GW.blocks) {
      if (!b) continue;
      OPAQUE[b.id] = b.opaque ? 1 : 0; BLOCKS[b.id] = b.opaque || b.dense ? 1 : 0; // slabs and stairs stop light like full blocks
      EMIT[b.id] = b.light | 0;
      KIND[b.id] = { none: 0, cube: 1, cross: 2, liquid: 3, shape: 4 }[b.kind];
      const leaf = b.kind === 'cube' && !b.opaque && b.sound === 'leaf';
      CLEAR[b.id] = !b.opaque && !b.dense && !leaf && b.kind !== 'liquid' ? 1 : 0;
      ATTEN[b.id] = leaf || b.kind === 'liquid' ? 2 : 1;
    }
  }

  const getChunk = (cx, cz) => chunks.get(key(cx, cz));
  let lastC = null; // small cache: most lookups hit the same chunk repeatedly
  function chunkAt(x, z) {
    const cx = x >> 4, cz = z >> 4;
    if (lastC && lastC.cx === cx && lastC.cz === cz) return lastC;
    const c = chunks.get(key(cx, cz));
    if (c) lastC = c;
    return c;
  }

  // Light: high nibble sky, low nibble block. Flood fill through linked neighbour chunks.
  const qc = [], qi = [], ql = [];
  function markDirty(c, i) {
    c.dirty = true;
    const x = i & 15, z = (i >> 4) & 15;
    if (x === 0 && c.n[1]) c.n[1].dirty = true; else if (x === 15 && c.n[0]) c.n[0].dirty = true;
    if (z === 0 && c.n[3]) c.n[3].dirty = true; else if (z === 15 && c.n[2]) c.n[2].dirty = true;
  }
  let nbC, nbI;
  function step(c, i, d) { // d: 0 +x, 1 -x, 2 +z, 3 -z, 4 up, 5 down
    nbC = c;
    switch (d) {
      case 0: if ((i & 15) === 15) { nbC = c.n[0]; nbI = i - 15; } else nbI = i + 1; break;
      case 1: if ((i & 15) === 0) { nbC = c.n[1]; nbI = i + 15; } else nbI = i - 1; break;
      case 2: if (((i >> 4) & 15) === 15) { nbC = c.n[2]; nbI = i - 240; } else nbI = i + 16; break;
      case 3: if (((i >> 4) & 15) === 0) { nbC = c.n[3]; nbI = i + 240; } else nbI = i - 16; break;
      case 4: nbI = i + AREA; if (nbI >= VOL) return false; break;
      default: nbI = i - AREA; if (nbI < 0) return false;
    }
    return !!nbC;
  }
  function spread(sh) {
    for (let h = 0; h < qi.length; h++) {
      const c = qc[h], i = qi[h], L = (c.light[i] >> sh) & 15;
      if (L < 2) continue;
      for (let d = 0; d < 6; d++) {
        if (!step(c, i, d)) continue;
        const id = nbC.data[nbI];
        if (BLOCKS[id]) continue;
        const nl = sh && d === 5 && L === 15 && CLEAR[id] ? 15 : L - ATTEN[id];
        const v = nbC.light[nbI];
        if (((v >> sh) & 15) < nl) {
          nbC.light[nbI] = (v & ~(15 << sh)) | (nl << sh);
          markDirty(nbC, nbI);
          qc.push(nbC); qi.push(nbI);
        }
      }
    }
    qc.length = qi.length = 0;
  }
  function unspread(sh, c0, i0) {
    const L0 = (c0.light[i0] >> sh) & 15;
    c0.light[i0] &= ~(15 << sh); markDirty(c0, i0);
    const rc = [c0], ri = [i0]; ql.length = 0; ql.push(L0);
    for (let h = 0; h < ri.length; h++) {
      const c = rc[h], i = ri[h], L = ql[h];
      for (let d = 0; d < 6; d++) {
        if (!step(c, i, d)) continue;
        const v = (nbC.light[nbI] >> sh) & 15;
        if (!v) continue;
        if (v < L || (sh && d === 5 && L === 15 && v === 15)) {
          nbC.light[nbI] &= ~(15 << sh); markDirty(nbC, nbI);
          rc.push(nbC); ri.push(nbI); ql.push(v);
          const e = sh ? 0 : EMIT[nbC.data[nbI]];
          if (e) { nbC.light[nbI] |= e; qc.push(nbC); qi.push(nbI); }
        } else { qc.push(nbC); qi.push(nbI); }
      }
    }
  }

  function initLight(c) {
    const { data, light, tops } = c;
    let maxY = 0;
    for (let col = 0; col < AREA; col++) {
      let y = H - 1;
      while (y >= 0 && CLEAR[data[col + y * AREA]]) { light[col + y * AREA] = 240; y--; }
      tops[col] = y + 1;
      let m = H - 1; while (m > 0 && !data[col + m * AREA]) m--;
      if (m > maxY) maxY = m;
    }
    c.maxY = maxY;
    const topAt = (x, z) => {
      let o = c;
      if (x < 0) { o = c.n[1]; x = 15; } else if (x > 15) { o = c.n[0]; x = 0; } else if (z < 0) { o = c.n[3]; z = 15; } else if (z > 15) { o = c.n[2]; z = 0; }
      return o ? o.tops[x + z * 16] : 0;
    };
    for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
      const col = x + z * 16, t = tops[col];
      const hi = Math.min(H - 1, Math.max(t, topAt(x - 1, z), topAt(x + 1, z), topAt(x, z - 1), topAt(x, z + 1)));
      for (let y = t; y <= hi; y++) { qc.push(c); qi.push(col + y * AREA); }
    }
    pushEdges(c, 4); spread(4);
    for (let i = 0; i < VOL; i++) { const e = EMIT[data[i]]; if (e) { light[i] |= e; qc.push(c); qi.push(i); } }
    pushEdges(c, 0); spread(0);
  }
  function pushEdges(c, sh) {
    for (let d = 0; d < 4; d++) {
      const o = c.n[d]; if (!o) continue;
      for (let y = 0; y < H; y++) for (let k = 0; k < S; k++) {
        const i = (d === 0 ? k * 16 : d === 1 ? 15 + k * 16 : d === 2 ? k : 240 + k) + y * AREA;
        if (((o.light[i] >> sh) & 15) > 1) { qc.push(o); qi.push(i); }
      }
    }
  }

  function addChunk(cx, cz, data) {
    const k = key(cx, cz);
    if (chunks.has(k)) return;
    const e = edits.get(k);
    if (e) for (const [i, id] of e) data[i] = id;
    const c = { cx, cz, data, light: new Uint8Array(VOL), tops: new Uint8Array(AREA), n: [getChunk(cx + 1, cz), getChunk(cx - 1, cz), getChunk(cx, cz + 1), getChunk(cx, cz - 1)],
      dirty: true, maxY: 0, mesh: null, water: null, count: 0, wcount: 0, born: 0 };
    chunks.set(k, c);
    for (let d = 0; d < 4; d++) if (c.n[d]) { c.n[d].n[d ^ 1] = c; c.n[d].dirty = true; }
    initLight(c);
  }
  function dropChunk(c) {
    for (let d = 0; d < 4; d++) if (c.n[d]) c.n[d].n[d ^ 1] = undefined;
    freeMesh(c); chunks.delete(key(c.cx, c.cz)); if (lastC === c) lastC = null;
  }

  const joins = (b, id) => !!OPAQUE[id] || GW.blocks[id].link === b.link;
  const world = GW.world = {
    chunks,
    reset(seed, version = 2) {
      for (const c of [...chunks.values()]) dropChunk(c);
      edits = new Map(); pending.clear(); arrived.length = 0; epoch++;
      if (!OPAQUE) buildTables();
      gen = GW.worldgen = GW.createWorldGen(seed, version);
      if (!workers.length && location.protocol !== 'file:') {
        try {
          for (let i = 0; i < 2; i++) {
            const w = new Worker('worker.js?v=7');
            w.onmessage = (e) => { if (e.data.epoch === epoch) arrived.push(e.data); };
            w.onerror = (e) => { console.warn('World worker unavailable, generating on the main thread.', e.message); workers.forEach((v) => v.terminate()); workers = []; pending.clear(); };
            workers.push(w);
          }
        } catch { workers = []; }
      }
      for (const w of workers) w.postMessage({ seed, version, epoch });
    },
    get(x, y, z) {
      if (y < 0) return GW.B.BEDROCK; if (y >= H) return 0;
      const c = chunkAt(x, z); return c ? c.data[(x & 15) + (z & 15) * 16 + y * AREA] : 0;
    },
    solid(x, y, z) {
      if (y >= H) return false; if (y < 0) return true;
      const c = chunkAt(x, z); if (!c) return true;
      return GW.blocks[c.data[(x & 15) + (z & 15) * 16 + y * AREA]].solid;
    },
    // Collision boxes of a shaped block, in eighths. Joined pieces depend on their neighbours.
    boxes(id, x, y, z) {
      const b = GW.blocks[id]; if (!b.forms) return b.boxes;
      return b.forms[(joins(b, world.get(x, y, z - 1)) ? 1 : 0) | (joins(b, world.get(x + 1, y, z)) ? 2 : 0) | (joins(b, world.get(x, y, z + 1)) ? 4 : 0) | (joins(b, world.get(x - 1, y, z)) ? 8 : 0)];
    },
    // Does this box of space touch anything solid?
    hits(x0, y0, z0, x1, y1, z1) {
      for (let y = Math.floor(y0) - 1; y <= Math.floor(y1 - .001); y++) for (let z = Math.floor(z0); z <= Math.floor(z1 - .001); z++) for (let x = Math.floor(x0); x <= Math.floor(x1 - .001); x++) {
        const low = y < Math.floor(y0), id = world.get(x, y, z);
        if (KIND[id] !== 4) { if (!low && world.solid(x, y, z)) return true; continue; }
        const b = GW.blocks[id]; if (b.ghost || (low && !b.tall)) continue;
        for (const q of world.boxes(id, x, y, z)) if (x + q[0] / 8 < x1 && x + q[3] / 8 > x0 && y + q[1] / 8 < y1 && y + (b.tall ? 1.8 : q[4] / 8) > y0 && z + q[2] / 8 < z1 && z + q[5] / 8 > z0) return true;
      }
      return false;
    },
    // Creatures think in whole blocks, and treat the space above a fence as fence.
    wall(x, y, z) { return world.solid(x, y, z) || !!GW.blocks[world.get(x, y - 1, z)].tall; },
    loaded: (x, z) => !!chunkAt(Math.floor(x), Math.floor(z)),
    raw(x, y, z) {
      if (y >= H) return 240; if (y < 0) return 0;
      const c = chunkAt(x, z); return c ? c.light[(x & 15) + (z & 15) * 16 + y * AREA] : 240;
    },
    blockLight: (x, y, z) => world.raw(Math.floor(x), Math.floor(y), Math.floor(z)) & 15,
    skyLight: (x, y, z) => world.raw(Math.floor(x), Math.floor(y), Math.floor(z)) >> 4,
    light(x, y, z) {
      const v = world.raw(Math.floor(x), Math.floor(y), Math.floor(z));
      const s = (v >> 4) / 15, b = (v & 15) / 15;
      return Math.min(1.15, Math.max(s * s * sky.level, b * b * 1.05, 0.035) + 0.02);
    },
    surfaceY(x, z) {
      x = Math.floor(x); z = Math.floor(z);
      for (let y = H - 1; y > 0; y--) { const b = GW.blocks[world.get(x, y, z)]; if (b.solid && b.sound !== 'leaf') return y + 1; }
      return 1;
    },
    set(x, y, z, id, silent) {
      if (y < 1 || y > H - 2) return false; // the mesh format stores heights up to 127
      const k = key(x >> 4, z >> 4), i = (x & 15) + (z & 15) * 16 + y * AREA;
      let e = edits.get(k); if (!e) edits.set(k, e = new Map());
      e.set(i, id);
      if (!silent && world.onEdit) world.onEdit(x, y, z, id);
      const c = chunkAt(x, z); if (!c) return false;
      const old = c.data[i]; if (old === id) return false;
      c.data[i] = id; if (y > c.maxY) c.maxY = y;
      markDirty(c, i);
      // Diagonal neighbours share corner shading.
      const bx = x & 15, bz = z & 15;
      if ((bx === 0 || bx === 15) && (bz === 0 || bz === 15)) { const o = getChunk((x >> 4) + (bx ? 1 : -1), (z >> 4) + (bz ? 1 : -1)); if (o) o.dirty = true; }
      for (const sh of [4, 0]) {
        unspread(sh, c, i);
        if (!sh && EMIT[id]) { c.light[i] |= EMIT[id]; }
        if (sh && y === H - 1 && CLEAR[id]) c.light[i] |= 240;
        qc.push(c); qi.push(i);
        for (let d = 0; d < 6; d++) if (step(c, i, d)) { qc.push(nbC); qi.push(nbI); }
        spread(sh);
      }
      c.urgent = true;
      for (const o of c.n) if (o && o.dirty) o.urgent = true;
      return true;
    },
    // Voxel traversal (Amanatides and Woo).
    raycast(ox, oy, oz, dx, dy, dz, max, liquids) {
      let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
      const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
      const tdx = Math.abs(1 / dx), tdy = Math.abs(1 / dy), tdz = Math.abs(1 / dz);
      let tx = dx ? (sx > 0 ? x + 1 - ox : ox - x) * tdx : Infinity, ty = dy ? (sy > 0 ? y + 1 - oy : oy - y) * tdy : Infinity, tz = dz ? (sz > 0 ? z + 1 - oz : oz - z) * tdz : Infinity;
      let nx = 0, ny = 0, nz = 0, t = 0;
      while (t <= max) {
        const id = world.get(x, y, z), kd = KIND[id];
        if (kd === 4) {
          let hit = null;
          for (const q of world.boxes(id, x, y, z)) {
            let a = 0, b = max, ax = -1;
            for (let k = 0; k < 3; k++) {
              const o = k === 0 ? ox - x : k === 1 ? oy - y : oz - z, d = k === 0 ? dx : k === 1 ? dy : dz; let lo = (q[k] / 8 - o) / d, hi = (q[k + 3] / 8 - o) / d;
              if (!d) { if (o < q[k] / 8 || o > q[k + 3] / 8) b = -1; continue; }
              if (lo > hi) { const s = lo; lo = hi; hi = s; } if (lo > a) { a = lo; ax = k; } if (hi < b) b = hi;
            }
            if (a <= b && (!hit || a < hit.dist)) hit = { x, y, z, nx: ax === 0 ? -sx : 0, ny: ax === 1 ? -sy : 0, nz: ax === 2 ? -sz : 0, dist: a, id };
          }
          if (hit) return hit;
        } else if (id && (kd !== 3 || liquids)) return { x, y, z, nx, ny, nz, dist: t, id };
        if (tx < ty && tx < tz) { x += sx; t = tx; tx += tdx; nx = -sx; ny = nz = 0; }
        else if (ty < tz) { y += sy; t = ty; ty += tdy; ny = -sy; nx = nz = 0; }
        else { z += sz; t = tz; tz += tdz; nz = -sz; nx = ny = 0; }
      }
      return null;
    },
    exportEdits() {
      const out = [];
      for (const [k, m] of edits) { const f = []; for (const [i, id] of m) f.push(i, id); out.push([Math.floor(k / 65536) - 32768, (k % 65536) - 32768, f]); }
      return out;
    },
    importEdits(list) {
      for (const [cx, cz, f] of list || []) {
        const m = new Map(); for (let i = 0; i + 1 < f.length; i += 2) if (f[i] >= 0 && f[i] < VOL && GW.blocks[f[i + 1]]) m.set(f[i], f[i + 1]);
        edits.set(key(cx, cz), m);
      }
    },
    // Request, receive and mesh chunks near (px,pz) inside a time budget in ms.
    stream(px, pz, dist, budget) {
      const t0 = performance.now(), cx = Math.floor(px) >> 4, cz = Math.floor(pz) >> 4, R = dist + 1;
      if (spiralR !== R) buildSpiral(R);
      while (arrived.length && performance.now() - t0 < budget) {
        const a = arrived.shift(); pending.delete(key(a.cx, a.cz));
        if (Math.max(Math.abs(a.cx - cx), Math.abs(a.cz - cz)) <= R + 2) addChunk(a.cx, a.cz, a.data);
      }
      for (const [dx, dz] of spiral) {
        const x = cx + dx, z = cz + dz, k = key(x, z);
        if (chunks.has(k) || pending.has(k)) continue;
        if (workers.length) {
          if (pending.size >= 10) break;
          pending.add(k); workers[nextWorker++ % workers.length].postMessage({ cx: x, cz: z, epoch });
        } else { if (performance.now() - t0 > budget) break; addChunk(x, z, gen.generate(x, z)); }
      }
      let urgent = 0;
      for (const [dx, dz] of spiral) {
        const c = chunks.get(key(cx + dx, cz + dz));
        if (!c || !c.dirty) continue;
        if (!c.urgent && performance.now() - t0 > budget) continue;
        if (!ready(c)) continue;
        if (c.urgent && ++urgent > 6) break;
        meshChunk(c);
      }
      if ((sweep = (sweep + 1) % 60) === 0) for (const c of [...chunks.values()]) if (Math.max(Math.abs(c.cx - cx), Math.abs(c.cz - cz)) > R + 3) dropChunk(c);
    },
    // Share of the chunks within r of the point that are drawn already.
    readiness(px, pz, r) {
      const cx = Math.floor(px) >> 4, cz = Math.floor(pz) >> 4; let n = 0, k = 0;
      for (let z = -r; z <= r; z++) for (let x = -r; x <= r; x++) { k++; const c = getChunk(cx + x, cz + z); if (c && c.born) n++; }
      return n / k;
    },
  };
  let sweep = 0, spiral = [], spiralR = -1;
  function buildSpiral(R) {
    spiral = []; spiralR = R;
    for (let z = -R; z <= R; z++) for (let x = -R; x <= R; x++) if (x * x + z * z <= (R + .5) * (R + .5)) spiral.push([x, z]);
    spiral.sort((a, b) => a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1]);
  }
  function ready(c) {
    if (!c.n[0] || !c.n[1] || !c.n[2] || !c.n[3]) return false;
    return !!(c.n[0].n[2] && c.n[0].n[3] && c.n[1].n[2] && c.n[1].n[3]);
  }

  // ------------------------------------------------------------------ meshing
  const FACES = [
    { n: [1, 0, 0], c: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { n: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { n: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { n: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { n: [0, 0, -1], c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
  ];
  const PX = 18, PZ = 18, PA = PX * PZ;
  const pid = new Uint8Array(PA * (H + 2)), plt = new Uint8Array(PA * (H + 2));
  const off = (x, y, z) => x + z * PX + y * PA;
  for (const f of FACES) {
    f.o = off(...f.n);
    f.s = f.c.map((c) => {
      const ax = [0, 1, 2].filter((a) => !f.n[a]), v = [f.n.slice(), f.n.slice(), f.n.slice()];
      v[0][ax[0]] = c[ax[0]] ? 1 : -1; v[1][ax[1]] = c[ax[1]] ? 1 : -1;
      v[2][ax[0]] = v[0][ax[0]]; v[2][ax[1]] = v[1][ax[1]];
      return v.map((q) => off(...q));
    });
  }
  let sbuf = new Uint8Array(1 << 20), wbuf = new Uint8Array(1 << 18);
  const UVC = [128, 136, 8, 0]; // corner -> uv in eighths of a tile: u in the low nibble, v in the high (v grows downward)
  const vAO = [0, 0, 0, 0], vS = [0, 0, 0, 0], vB = [0, 0, 0, 0];

  function padCopy(c) {
    pid.fill(0); plt.fill(240);
    for (let i = 0; i < PA; i++) { pid[i] = GW.B.BEDROCK; plt[i] = 0; }
    for (let z = -1; z <= 16; z++) {
      let row = z < 0 ? c.n[3] : z > 15 ? c.n[2] : c;
      for (let part = 0; part < 3; part++) {
        const o = part === 0 ? row.n[1] : part === 2 ? row.n[0] : row;
        const x0 = part === 0 ? 15 : 0, len = part === 1 ? 16 : 1, dx = part === 0 ? 0 : part === 1 ? 1 : 17;
        const base = x0 + ((z + 16) & 15) * 16;
        for (let y = 0; y < H; y++) {
          const s = base + y * AREA, d = dx + (z + 1) * PX + (y + 1) * PA;
          if (len === 1) { pid[d] = o.data[s]; plt[d] = o.light[s]; }
          else for (let k = 0; k < 16; k++) { pid[d + k] = o.data[s + k]; plt[d + k] = o.light[s + k]; }
        }
      }
    }
  }

  // Slabs and stairs hold no light of their own, so borrow a little from around them for shading.
  function lendLight() {
    for (let p = PA + PX + 1; p < plt.length - PA - PX - 1; p++) {
      const id = pid[p]; if (!BLOCKS[id] || OPAQUE[id]) continue; let s = 0, b = 0;
      for (const o of [1, -1, PX, -PX, PA, -PA]) if (!BLOCKS[pid[p + o]]) { s = Math.max(s, plt[p + o] >> 4); b = Math.max(b, plt[p + o] & 15); }
      plt[p] = Math.max(0, s - 1) << 4 | Math.max(0, b - 1);
    }
  }

  // Shaped blocks: any number of boxes, each face cropped from the tile where it sits.
  function meshShape(b, p, x, y, z, sn) {
    const tg = GW.tileGlow; let list = b.boxes;
    if (b.forms) list = b.forms[(joins(b, pid[p - PX]) ? 1 : 0) | (joins(b, pid[p + 1]) ? 2 : 0) | (joins(b, pid[p + PX]) ? 4 : 0) | (joins(b, pid[p - 1]) ? 8 : 0)];
    for (const q of list) for (let f = 0; f < 6; f++) {
      const F = FACES[f], ax = F.n[0] ? 0 : F.n[1] ? 1 : 2, pos = F.n[ax] > 0, edge = pos ? q[ax + 3] === 8 : q[ax] === 0, nb = p + F.o;
      if (edge && OPAQUE[pid[nb]]) continue;
      const t = q[6] || b.tiles, layer = t[f === 2 ? 0 : f === 3 ? 2 : 1], glow = Math.round(Math.min(1, tg[layer] || 0) * 63);
      const l = plt[(edge || (b.dense && ax === 1)) && !OPAQUE[pid[nb]] ? nb : p], sk = (l >> 4) * 17, bl = Math.max(l & 15, b.light) * 17;
      const [c0, c1, , c3] = F.c, ua = c0[0] !== c1[0] ? 0 : 2, va = c0[1] !== c3[1] ? 1 : c0[0] !== c3[0] ? 0 : 2;
      for (let k = 0; k < 4; k++) {
        const c = F.c[k], v = [c[0] ? q[3] : q[0], c[1] ? q[4] : q[1], c[2] ? q[5] : q[2]];
        let tu = c0[ua] ? 8 - v[ua] : v[ua], tv = c3[va] ? 8 - v[va] : v[va];
        if (ax === 1 && b.rot) { tu = v[0]; tv = v[2]; for (let r = 0; r < b.rot; r++) [tu, tv] = [tv, 8 - tu]; }
        const Y = y * 8 + v[1];
        sbuf[sn++] = x * 8 + v[0]; sbuf[sn++] = Y >> 2; sbuf[sn++] = z * 8 + v[2]; sbuf[sn++] = f | (Y & 3) << 6;
        sbuf[sn++] = layer; sbuf[sn++] = tu | tv << 4; sbuf[sn++] = sk; sbuf[sn++] = bl;
        sbuf[sn++] = 230; sbuf[sn++] = 230; sbuf[sn++] = 230; sbuf[sn++] = (ax === 1 ? 3 : v[1] ? 3 : 2) | glow << 2;
      }
    }
    return sn;
  }

  const tintCache = new Map();
  function tintFor(c) { // biome tint at the corners of a chunk, blended across it
    const at = (x, z) => {
      const k = key(x, z); let v = tintCache.get(k);
      if (!v) { if (tintCache.size > 4000) tintCache.clear(); v = gen.biomeAt(x * 16, z * 16).grass || [1, 1, 1]; tintCache.set(k, v); }
      return v;
    };
    return [at(c.cx, c.cz), at(c.cx + 1, c.cz), at(c.cx, c.cz + 1), at(c.cx + 1, c.cz + 1)];
  }

  function meshChunk(c) {
    padCopy(c); lendLight();
    c.dirty = false; c.urgent = false;
    const B = GW.B, tg = GW.tileGlow, tint = tintFor(c);
    let sn = 0, wn = 0;
    const top = Math.min(H - 1, c.maxY + 1);
    for (let y = 0; y <= top; y++) for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
      const p = (x + 1) + (z + 1) * PX + (y + 1) * PA, id = pid[p];
      if (!id) continue;
      const b = GW.blocks[id], kd = KIND[id];
      if (sn + 4096 > sbuf.length) { const n = new Uint8Array(sbuf.length * 2); n.set(sbuf); sbuf = n; }
      if (wn + 4096 > wbuf.length) { const n = new Uint8Array(wbuf.length * 2); n.set(wbuf); wbuf = n; }
      let tr = 230, tgn = 230, tb = 230;
      if (id === B.GRASS || id === B.FERN || id === B.LEAVES || id === B.MOSS) {
        const u = (x + .5) / 16, v = (z + .5) / 16;
        const m = (k) => Math.min(255, 230 * ((tint[0][k] * (1 - u) + tint[1][k] * u) * (1 - v) + (tint[2][k] * (1 - u) + tint[3][k] * u) * v));
        tr = m(0); tgn = m(1); tb = m(2);
      }
      if (kd === 2) {
        const l = plt[p], sk = (l >> 4) * 17, bl = Math.max(l & 15, b.light) * 17, layer = b.tiles[0], glow = Math.round(Math.min(1, tg[layer] || 0) * 63);
        const h = ((x + c.cx * 16) * 7349 ^ (z + c.cz * 16) * 9151) >>> 0, jx = (h % 3) - 1, jz = ((h >> 4) % 3) - 1;
        const q = [[1, 1, 7, 7], [7, 7, 1, 1], [1, 7, 7, 1], [7, 1, 1, 7]];
        for (const [x0, z0, x1, z1] of q) for (let k = 0; k < 4; k++) {
          const e = k === 1 || k === 2, up = k > 1;
          sbuf[sn++] = Math.max(0, x * 8 + (e ? x1 : x0) + jx); sbuf[sn++] = (y + (up ? 1 : 0)) * 2; sbuf[sn++] = Math.max(0, z * 8 + (e ? z1 : z0) + jz); sbuf[sn++] = 2 | (up ? 8 : 0);
          sbuf[sn++] = layer; sbuf[sn++] = UVC[k]; sbuf[sn++] = sk; sbuf[sn++] = bl;
          sbuf[sn++] = tr; sbuf[sn++] = tgn; sbuf[sn++] = tb; sbuf[sn++] = (up ? 3 : 1) | (glow << 2);
        }
        continue;
      }
      if (kd === 4) { sn = meshShape(b, p, x, y, z, sn); continue; }
      const liquid = kd === 3, water = liquid && id === B.WATER, leaf = b.sound === 'leaf' && !b.opaque;
      const surf = liquid && KIND[pid[p + PA]] !== 3;
      for (let f = 0; f < 6; f++) {
        const F = FACES[f], q = p + F.o, nid = pid[q];
        if (OPAQUE[nid] && !(surf && f === 2)) continue;
        if (liquid ? KIND[nid] === 3 : nid === id && !leaf) continue;
        const layer = b.front === f ? b.frontTile : b.tiles[f === 2 ? 0 : f === 3 ? 2 : 1], glow = Math.round(Math.min(1, tg[layer] || 0) * 63);
        for (let k = 0; k < 4; k++) {
          const s = F.s[k], a = pid[p + s[0]], d = pid[p + s[1]], e = pid[p + s[2]], oa = OPAQUE[a], od = OPAQUE[d], oe = OPAQUE[e];
          let ls = plt[q] >> 4, lb = plt[q] & 15, n = 1;
          if (!oa) { ls += plt[p + s[0]] >> 4; lb += plt[p + s[0]] & 15; n++; }
          if (!od) { ls += plt[p + s[1]] >> 4; lb += plt[p + s[1]] & 15; n++; }
          if (!oe && !(oa && od)) { ls += plt[p + s[2]] >> 4; lb += plt[p + s[2]] & 15; n++; }
          vS[k] = ls * 17 / n; vB[k] = Math.max(lb / n, b.light) * 17;
          vAO[k] = liquid ? 3 : oa && od ? 0 : 3 - oa - od - oe;
        }
        const flip = vAO[0] + vAO[2] < vAO[1] + vAO[3] ? 1 : 0;
        const flags = f | (leaf ? 8 : 0) | (liquid ? 16 : 0);
        for (let r = 0; r < 4; r++) {
          const k = (r + flip) & 3, co = F.c[k], buf = water ? wbuf : sbuf; let n = water ? wn : sn;
          buf[n++] = (x + co[0]) * 8; buf[n++] = (y + co[1]) * 2; buf[n++] = (z + co[2]) * 8; buf[n++] = flags | (surf && co[1] ? 32 : 0);
          buf[n++] = layer; buf[n++] = UVC[k]; buf[n++] = vS[k]; buf[n++] = vB[k];
          buf[n++] = tr; buf[n++] = tgn; buf[n++] = tb; buf[n++] = vAO[k] | (glow << 2);
          if (water) wn = n; else sn = n;
        }
      }
    }
    c.mesh = upload(c.mesh, sbuf, sn); c.count = sn / 48 * 6;
    c.water = upload(c.water, wbuf, wn); c.wcount = wn / 48 * 6;
    if (!c.born) c.born = performance.now();
  }

  // ------------------------------------------------------------------ renderer
  let gl, canvas, P = {}, quadIdx, quadCap = 0, tileTex, boxVao, boxBuf, partVao, partBuf, emptyVao, shadowFbo, shadowTex, hdr = null, msaa = 4, W = 0, Hh = 0;
  const SH = 2048;
  const quality = { shadows: true, scale: 1, msaa: true };
  function upload(m, buf, n) {
    if (!n) { if (m) { gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); } return null; }
    const quads = n / 48;
    if (quads > quadCap) growIndex(quads);
    if (!m) {
      m = { vao: gl.createVertexArray(), vbo: gl.createBuffer() };
      gl.bindVertexArray(m.vao); gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
      for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribIPointer(i, 4, gl.UNSIGNED_BYTE, 12, i * 4); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx);
      gl.bindVertexArray(null);
    } else gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buf.subarray(0, n), gl.DYNAMIC_DRAW);
    return m;
  }
  function growIndex(q) {
    quadCap = Math.max(q, quadCap * 2, 16384);
    const a = new Uint32Array(quadCap * 6);
    for (let i = 0; i < quadCap; i++) a.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    gl.bindVertexArray(null); // the same buffer object stays attached to every chunk VAO
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, a, gl.STATIC_DRAW);
  }
  function freeMesh(c) { for (const m of [c.mesh, c.water]) if (m) { gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); } c.mesh = c.water = null; }

  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray; precision highp sampler2DShadow;
uniform mat4 uVP; uniform mat4 uSVP; uniform vec3 uEye; uniform float uTime;
uniform vec3 uSun, uSunCol, uAmb, uZen, uHor, uFogC; uniform float uFog, uNight, uCave, uLamp, uWet, uShadowOn, uEclipse, uAlien;
`;
  const SKY = `
vec3 skyBase(vec3 d){
  float h=clamp(d.y,-.15,1.);
  vec3 c=mix(uHor,uZen,pow(smoothstep(-.12,.75,h),.7));
  float s=max(dot(d,uSun),0.);
  c+=uSunCol*(pow(s,6.)*.10+pow(s,40.)*.16)*(1.-uNight*.7);
  return c;
}
vec3 fogColor(vec3 d){ vec3 c=mix(skyBase(normalize(vec3(d.x,abs(d.y)*.35+.02,d.z))),uFogC,.22*(1.-uNight)); c=mix(c,vec3(.010,.010,.022),uCave); return mix(c,vec3(.01,.10,.15)*(1.-uNight*.7),uWet); }
float fogAmt(float dist){ float f=smoothstep(uFog*.45,uFog,dist); f=max(f,uCave*.6*smoothstep(8.,60.,dist)); return max(f,uWet*(1.-exp(-dist*.09))); }`;
  const LIT = `
uniform sampler2DShadow uShadow;
float shade(vec3 w,vec3 n,float ndl){
  if(uShadowOn<.5) return 1.;
  vec4 s=uSVP*vec4(w+n*.09,1.); vec3 q=s.xyz*.5+.5;
  if(q.x<.01||q.x>.99||q.y<.01||q.y>.99||q.z>1.) return 1.;
  float r=0.; const float t=1./2048.;
  q.z-=.0007;
  r+=texture(uShadow,q+vec3(-.7*t,-.7*t,0)); r+=texture(uShadow,q+vec3(.7*t,-.7*t,0)); r+=texture(uShadow,q+vec3(-.7*t,.7*t,0)); r+=texture(uShadow,q+vec3(.7*t,.7*t,0));
  float e=max(abs(q.x-.5),abs(q.y-.5))*2.;
  return mix(r*.25,1.,smoothstep(.85,.98,e));
}
vec3 lighting(vec3 w,vec3 n,float sky,float blk){
  float ndl=max(dot(n,uSun),0.);
  sky=clamp(sky,0.,1.); blk=clamp(blk,0.,1.); float s=sky*sky; // multisampled edges can extrapolate slightly out of range
  float hemi=.72+.28*n.y+.06*n.x;
  vec3 l=uAmb*s*hemi;
  l+=uSunCol*ndl*smoothstep(.55,.95,sky)*shade(w,n,ndl);
  float flick=1.+.05*sin(uTime*7.3+w.x*.7)+.03*sin(uTime*12.1+w.z);
  l+=vec3(1.25,.72,.34)*pow(blk,2.2)*1.5*flick;
  float d=distance(w,uEye); l+=vec3(1.2,.74,.38)*uLamp*pow(max(0.,1.-d/13.),2.)*(.5+.5*max(dot(n,normalize(uEye-w)),0.));
  return l+vec3(.013,.013,.022);
}`;
  const CHUNK_VS = HEAD + `
layout(location=0) in uvec4 a; layout(location=1) in uvec4 b; layout(location=2) in uvec4 c;
uniform vec3 uOff; uniform float uRise;
out vec3 vW; out vec3 vUV; out vec2 vL; out vec3 vT; out float vAO; out float vG; flat out int vN; flat out int vLiq;
void main(){
  vec3 p=vec3(float(a.x)/8.,float(a.y)/2.+float(a.w>>6)*.125,float(a.z)/8.)+uOff;
  uint f=a.w; vN=int(f&7u); vLiq=int((f>>4)&1u);
  if((f&8u)!=0u){ float t=uTime*1.4; p.x+=sin(t+p.x*.6+p.z*.4+p.y*.3)*.045; p.z+=cos(t*.8+p.z*.7+p.y*.4)*.045; }
  if((f&32u)!=0u) p.y-=.13+.05*sin(uTime*1.3+p.x*.8+p.z*.6);
  p.y-=uRise;
  vW=p; vUV=vec3(float(b.y&15u)/8.,float(b.y>>4)/8.,float(b.x));
  vL=vec2(b.zw)/255.; vT=vec3(c.xyz)/230.; vAO=float(c.w&3u)/3.; vG=float(c.w>>2)/63.;
  gl_Position=uVP*vec4(p,1.);
}`;
  const NORMALS = `const vec3 NN[6]=vec3[6](vec3(1,0,0),vec3(-1,0,0),vec3(0,1,0),vec3(0,-1,0),vec3(0,0,1),vec3(0,0,-1));`;
  const SRC = {
    chunk: [CHUNK_VS, HEAD + SKY + LIT + NORMALS + `
in vec3 vW; in vec3 vUV; in vec2 vL; in vec3 vT; in float vAO; in float vG; flat in int vN; flat in int vLiq;
uniform sampler2DArray uTiles; out vec4 o;
void main(){
  vec3 uv=vUV; if(vLiq==1){ uv.xy+=vec2(sin(uTime*.4+vW.z*.5),cos(uTime*.3+vW.x*.5))*.12; }
  vec4 t=texture(uTiles,uv); if(t.a<.5) discard;
  vec3 alb=pow(max(t.rgb,0.),vec3(2.2))*vT*vT; vec3 n=NN[vN];
  float ao=mix(.38,1.,clamp(vAO,0.,1.));
  vec3 c=alb*lighting(vW,n,vL.x,vL.y)*ao;
  float br=max(t.r,max(t.g,t.b)); float pulse=.85+.15*sin(uTime*1.7+vW.x*.9+vW.z*.7);
  c+=alb*vG*smoothstep(.35,.8,br)*1.7*pulse;
  vec3 d=vW-uEye; float dist=length(d);
  c=mix(c,fogColor(d/dist),fogAmt(dist)); o=vec4(c,1.);
}`],
    water: [CHUNK_VS, HEAD + SKY + LIT + NORMALS + `
in vec3 vW; in vec3 vUV; in vec2 vL; in vec3 vT; in float vAO; in float vG; flat in int vN; flat in int vLiq; out vec4 o;
float w(vec2 p){ return sin(p.x*1.3+uTime*1.1)+sin(p.y*1.7-uTime*.9)+.6*sin((p.x+p.y)*2.3+uTime*1.6)+.4*sin((p.x-p.y)*3.9-uTime*2.1); }
void main(){
  vec3 n=NN[vN]; vec3 d=vW-uEye; float dist=length(d); d/=dist;
  if(vN==2){ float e=.08; float h=w(vW.xz); n=normalize(vec3((h-w(vW.xz+vec2(e,0)))*.55,1.,(h-w(vW.xz+vec2(0,e)))*.55)); if(!gl_FrontFacing) n=-n; }
  float fr=pow(clamp(1.-dot(n,-d),0.,1.),4.); vec3 r=reflect(d,n); r.y=abs(r.y);
  vec3 deep=vec3(.012,.16,.19);
  vec3 c=deep*lighting(vW,n,vL.x,vL.y)*1.6;
  vec3 sk=skyBase(r)*vL.x*vL.x*(1.-uCave);
  c=mix(c,sk,clamp(fr*.85+.08,0.,1.));
  c+=uSunCol*pow(max(dot(r,uSun),0.),220.)*3.*vL.x;
  float sp=smoothstep(2.35,2.7,w(vW.xz*1.6)); c+=sp*.16*(uAmb+uSunCol*.3)*vL.x;
  c=mix(c,fogColor(d),fogAmt(dist)); o=vec4(c,mix(.72,.95,max(fr,smoothstep(20.,70.,dist))));
}`],
    depth: [CHUNK_VS, `#version 300 es
precision highp float; precision highp sampler2DArray; in vec3 vUV; uniform sampler2DArray uTiles; void main(){ if(texture(uTiles,vUV).a<.5) discard; }`],
    box: [HEAD + `
layout(location=0) in vec3 p; layout(location=1) in vec3 nn; layout(location=2) in vec2 uv; layout(location=3) in mat4 m; layout(location=7) in vec4 col; layout(location=8) in vec4 ex;
out vec3 vW; out vec3 vN; out vec3 vC; out vec3 vE; out vec3 vUV; out vec3 vP;
void main(){ vec4 w=m*vec4(p,1.); vW=w.xyz; vN=normalize(mat3(m)*(nn/vec3(dot(m[0].xyz,m[0].xyz),dot(m[1].xyz,m[1].xyz),dot(m[2].xyz,m[2].xyz))));
  vC=col.rgb; vE=vec3(col.a,ex.x,ex.y); vUV=vec3(uv,abs(nn.y)>.5?ex.z:ex.w); vP=p; gl_Position=uVP*w; }`, HEAD + SKY + LIT + `
in vec3 vW; in vec3 vN; in vec3 vC; in vec3 vE; in vec3 vUV; in vec3 vP; uniform sampler2DArray uTiles; out vec4 o;
void main(){
  vec3 alb=vC; if(vUV.z>=0.){ vec4 t=texture(uTiles,vUV); if(t.a<.5) discard; alb*=pow(t.rgb,vec3(2.2)); }
  vec3 n=normalize(vN); vec3 d=vW-uEye; float dist=length(d); d/=dist;
  float sun=max(dot(n,uSun),0.);
  vec3 warm=mix(vec3(1.),vec3(.72,.78,1.15),uNight*(1.-min(1.,vE.y*1.4)));
  vec3 l=vE.y*warm*(.62+.22*n.y+.42*sun*shade(vW,n,sun));
  l+=vec3(1.2,.74,.38)*uLamp*pow(max(0.,1.-dist/13.),2.)*.7;
  float rim=pow(clamp(1.-dot(n,-d),0.,1.),3.); l+=rim*.10*vE.y;
  vec3 c=alb*l*(.9+.2*vP.y); c=mix(c,alb*2.6,clamp(vE.x,0.,1.)); c+=alb*max(vE.x-1.,0.)*2.;
  c=mix(c,vec3(1.6,.55,.45),vE.z*.75);
  c=mix(c,fogColor(d),fogAmt(dist)*(1.-.5*min(1.,vE.x))); o=vec4(c,1.);
}`],
    part: [HEAD + `
layout(location=0) in vec4 a; layout(location=1) in vec4 b; uniform vec3 uR,uU; out vec2 q; out vec4 c; out float dist;
void main(){ vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; q=k; c=b; vec3 w=a.xyz+(uR*k.x+uU*k.y)*a.w; dist=distance(w,uEye); gl_Position=uVP*vec4(w,1.); }`, HEAD + SKY + `
in vec2 q; in vec4 c; in float dist; out vec4 o;
void main(){ float g=c.a; float r=length(q); float m=max(abs(q.x),abs(q.y));
  float a=g>.5?pow(max(0.,1.-r),1.8):step(m,.85); if(a<.01) discard;
  float f=1.-fogAmt(dist); o=g>.5?vec4(c.rgb*a*f*2.2,0.):vec4(c.rgb,1.)*a*f; }`],
    sky: [`#version 300 es
out vec2 q; void main(){ q=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.); gl_Position=vec4(q,1.,1.); }`, HEAD + SKY + `
in vec2 q; uniform vec3 uR,uU,uB; uniform vec2 uTan; out vec4 o;
float h2(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float s=0.,a=.5; for(int i=0;i<5;i++){ s+=a*vn(p); p=p*2.03+7.1; a*=.5; } return s; }
void main(){
  vec3 d=normalize(uR*q.x*uTan.x+uU*q.y*uTan.y-uB);
  if(uWet>.5||uCave>.99){ o=vec4(fogColor(d),1.); return; }
  vec3 c=skyBase(d);
  // stars
  vec3 ad=abs(d); vec2 sp=ad.y>ad.x&&ad.y>ad.z?d.xz/ad.y:ad.x>ad.z?d.yz/ad.x+9.:d.xy/ad.z+21.;
  vec2 g=sp*70.; vec2 id=floor(g); float r=h2(id); vec2 fp=fract(g)-.5-(vec2(h2(id+3.),h2(id+7.))-.5)*.7;
  c+=max(uNight,uAlien*.4)*smoothstep(.93,1.,r)*smoothstep(.16,.0,length(fp))*(.6+.4*sin(uTime*(1.+r*3.)+r*90.))*mix(vec3(.7,.85,1.),vec3(1.,.75,.9),h2(id+1.))*2.*smoothstep(-.05,.25,d.y);
  // the Gloam: ribbons of violet and jade light
  if(d.y>.03&&uNight>.02){ vec2 p=d.xz/(d.y+.22); float n=fbm(p*.8+vec2(uTime*.02,0.)); float band=pow(max(0.,1.-abs(sin(p.x*1.1+n*5.+uTime*.05))*1.25),2.);
    c+=uNight*band*smoothstep(.03,.4,d.y)*smoothstep(1.,.5,d.y)*mix(vec3(.05,.42,.38),vec3(.46,.10,.52),vn(p*1.4+uTime*.05))*.65; }
  // sun by day, moon by night: a disc with a bite taken out of it
  vec3 s=uSun; vec3 sx=normalize(cross(s,vec3(0.,.3,1.))), sy=cross(sx,s); vec2 u=vec2(dot(d,sx),dot(d,sy));
  if(dot(d,s)>0.){ float R=.062; float disc=smoothstep(R,R-.004,length(u)); float bite=smoothstep(R*.94,R*.94-.004,length(u-vec2(R*(1.05-uEclipse*1.05),R*.35*(1.-uEclipse))));
    float cor=pow(max(0.,1.-length(u)/(R*3.4)),3.); vec3 sc=mix(vec3(3.4,2.3,1.2),vec3(1.1,1.25,1.7),uNight);
    c+=sc*cor*(.35+uEclipse*.7); c=mix(c,sc,disc*(1.-bite)); c=mix(c,vec3(.02,.008,.03),disc*bite*.9); }
  // a ringed world that hangs over the strange regions
  if(uAlien>.01){ vec3 pc=normalize(vec3(-.55,.42,-.72)), px=normalize(cross(pc,vec3(.25,1.,.1))), py=cross(px,pc); vec2 v=vec2(dot(d,px),dot(d,py)); float R=.17, l=length(v);
    if(dot(d,pc)>0.){ vec3 n=vec3(v/R,sqrt(max(0.,1.-l*l/(R*R)))); float li=.12+.88*smoothstep(-.25,.8,dot(n,normalize(vec3(.75,.45,.35))));
      float bands=fbm(vec2(v.y*34.+fbm(v*16.)*2.2,2.)); vec3 pcol=mix(vec3(.46,.22,.62),vec3(.98,.62,.58),bands)*li+vec3(.2,.55,.75)*pow(1.-n.z,3.)*li;
      float disc=smoothstep(R,R-.003,l); vec2 rv=vec2(v.x*.94+v.y*.34,(v.y*.94-v.x*.34)*4.2); float rl=length(rv); float ring=smoothstep(.215,.23,rl)*smoothstep(.36,.345,rl)*(.45+.55*vn(vec2(rl*150.,1.)));
      bool front=rv.y<0.; float al=uAlien*smoothstep(-.02,.12,d.y)*mix(.8,1.,uNight), br=mix(1.,.42,uNight); vec3 rc=vec3(.95,.82,.74)*br;
      if(!front) c=mix(c,rc,ring*.7*al); c=mix(c,pcol*br,disc*al); if(front) c=mix(c,rc,ring*.8*al); } }
  // clouds
  if(d.y>.02){ vec2 p=d.xz/(d.y+.09)*.75+uTime*.006; float n=fbm(p*1.6); float a=smoothstep(.5,.78,n)*smoothstep(.02,.22,d.y); float lit=smoothstep(.9,.45,fbm(p*1.6+uSun.xz*.12));
    vec3 cl=mix(uHor*.8+uAmb*.25,uSunCol*.45+uAmb*.8+uHor*.3,lit); c=mix(c,cl,a*.75*(1.-uNight*.45)); }
  if(d.y<0.) c=mix(c,fogColor(d),smoothstep(0.,-.12,d.y));
  o=vec4(mix(c,vec3(.010,.010,.022),uCave),1.);
}`],
    down: [null, `#version 300 es
precision highp float; in vec2 q; uniform sampler2D uT; uniform vec2 uPx; uniform float uFirst; out vec4 o;
void main(){ vec2 u=q*.5+.5; vec3 c=texture(uT,u+uPx*vec2(-1,-1)).rgb+texture(uT,u+uPx*vec2(1,-1)).rgb+texture(uT,u+uPx*vec2(-1,1)).rgb+texture(uT,u+uPx*vec2(1,1)).rgb; c*=.25;
  if(uFirst>.5){ c=min(c,vec3(12.)); float b=max(c.r,max(c.g,c.b)); c*=smoothstep(1.25,2.6,b); } o=vec4(c,1.); }`],
    up: [null, `#version 300 es
precision highp float; in vec2 q; uniform sampler2D uT; uniform vec2 uPx; out vec4 o;
void main(){ vec2 u=q*.5+.5; vec3 c=texture(uT,u).rgb*4.; for(int i=0;i<4;i++){ vec2 k=vec2(i&1,i>>1)*2.-1.; c+=texture(uT,u+uPx*k).rgb*2.; }
  c+=texture(uT,u+uPx*vec2(2,0)).rgb+texture(uT,u-uPx*vec2(2,0)).rgb+texture(uT,u+uPx*vec2(0,2)).rgb+texture(uT,u-uPx*vec2(0,2)).rgb; o=vec4(c/16.,1.); }`],
    post: [null, `#version 300 es
precision highp float; in vec2 q; uniform sampler2D uT,uBl; uniform float uTime,uHurt,uWet; out vec4 o;
vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
void main(){ vec2 u=q*.5+.5; if(uWet>.5) u+=vec2(sin(u.y*18.+uTime*2.),cos(u.x*16.+uTime*1.7))*.0025;
  vec3 c=texture(uT,u).rgb+texture(uBl,u).rgb*.75; c=aces(c*.74); float l=dot(c,vec3(.3,.6,.1)); c=mix(vec3(l),c,1.14);
  c=pow(c,vec3(1./2.2)); float v=dot(q,q); c*=1.-v*.13; c=mix(c,vec3(.75,.08,.12),uHurt*smoothstep(.35,1.6,v)*.7);
  c+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/255.; o=vec4(c,1.); }`],
  };
  for (const k of ['down', 'up', 'post']) SRC[k][0] = SRC.sky[0];

  function program(name, vs, fs) {
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(name + ' shader: ' + gl.getShaderInfoLog(sh));
      gl.attachShader(p, sh);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(name + ' link: ' + gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }

  function tex(w, h, internal, format, type, filter) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  function target(w, h) {
    const t = tex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, w, h };
  }
  function makeTargets() {
    if (hdr) { for (const x of [hdr.res, ...hdr.bloom]) { gl.deleteTexture(x.t); gl.deleteFramebuffer(x.f); } gl.deleteFramebuffer(hdr.f); gl.deleteRenderbuffer(hdr.c); gl.deleteRenderbuffer(hdr.d); }
    const s = quality.msaa ? msaa : 0, f = gl.createFramebuffer(), c = gl.createRenderbuffer(), d = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, c); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, s, gl.RGBA16F, W, Hh);
    gl.bindRenderbuffer(gl.RENDERBUFFER, d); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, s, gl.DEPTH_COMPONENT24, W, Hh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d);
    const bloom = []; let w = W, h = Hh;
    for (let i = 0; i < 5; i++) { w = Math.max(2, w >> 1); h = Math.max(2, h >> 1); bloom.push(target(w, h)); }
    hdr = { f, c, d, res: target(W, Hh), bloom };
  }
  function resize() {
    const r = Math.min(devicePixelRatio || 1, 1.5) * quality.scale;
    const w = Math.max(2, Math.round(canvas.clientWidth * r)), h = Math.max(2, Math.round(canvas.clientHeight * r));
    if (w === W && h === Hh && hdr) return;
    W = canvas.width = w; Hh = canvas.height = h; makeTargets();
  }

  function initGL(cv) {
    canvas = cv;
    gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This game needs WebGL 2, which this browser does not offer.');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('This graphics driver cannot draw high-range colour.');
    const sm = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES); msaa = sm && sm.length ? Math.min(4, sm[0]) : 0;
    for (const k in SRC) P[k] = program(k, SRC[k][0], SRC[k][1]);
    quadIdx = gl.createBuffer(); growIndex(16384); emptyVao = gl.createVertexArray();
    // tiles
    const tiles = GW.makeTiles(); tileTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tileTex); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 6, gl.RGBA8, 32, 32, tiles.length);
    tiles.forEach((t, i) => { if (t) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 32, 32, 1, gl.RGBA, gl.UNSIGNED_BYTE, t); });
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, 3);
    // boxes
    const v = [];
    FACES.forEach((f) => { const q = f.c.map((c, k) => [c[0] - .5, c[1] - .5, c[2] - .5, ...f.n, UVC[k] & 1, UVC[k] >> 1]); for (const i of [0, 1, 2, 0, 2, 3]) v.push(...q[i]); });
    boxVao = gl.createVertexArray(); gl.bindVertexArray(boxVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    [[0, 3, 0], [1, 3, 12], [2, 2, 24]].forEach(([i, n, o]) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 32, o); });
    boxBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, boxBuf);
    for (let i = 3; i < 9; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 96, (i - 3) * 16); gl.vertexAttribDivisor(i, 1); }
    partVao = gl.createVertexArray(); gl.bindVertexArray(partVao); partBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
    // shadow map
    shadowTex = tex(SH, SH, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    shadowFbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTex, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    buildTables(); resize();
  }

  // Queued boxes: world boxes first, then view-model boxes in their own buffer.
  let boxes = new Float32Array(24 * 4096), nBox = 0, hand = new Float32Array(24 * 512), nHand = 0, toHand = false;
  function pushBox(m, r, g, b, em, light, flash, lt, ls) {
    let a, i;
    if (toHand) { if (nHand >= 512) return; a = hand; i = nHand++ * 24; }
    else {
      if (nBox * 24 >= boxes.length) { const n = new Float32Array(boxes.length * 2); n.set(boxes); boxes = n; }
      a = boxes; i = nBox++ * 24;
    }
    for (let k = 0; k < 16; k++) a[i + k] = m[k];
    a[i + 16] = r; a[i + 17] = g; a[i + 18] = b; a[i + 19] = em; a[i + 20] = light; a[i + 21] = flash; a[i + 22] = lt; a[i + 23] = ls;
  }

  // Particles in a flat pool: x y z vx vy vz life maxLife size r g b glow gravity
  const PMAX = 2600, PS = 14, parts = new Float32Array(PMAX * PS), pdraw = new Float32Array(PMAX * 8); let np = 0;
  let shakeAmt = 0;
  const MT = new Float32Array(16);

  const sky = GW.sky = { level: 1, sun: [0, 1, 0], eclipse: 0 };
  const lerp = (a, b, t) => a + (b - a) * t, mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const sm = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
  // Sky colours from the clock.
  sky.update = (t, fog, tint, alien = 0) => {
    const a = t * Math.PI * 2, y = Math.sin(a), day = sm(-.12, .28, y), dusk = Math.exp(-Math.pow(y / .22, 2));
    const night = 1 - sm(-.2, .1, y);
    const ecl = sky.eclipse;
    const up = y > -.06, s = up ? [Math.cos(a), Math.max(y, .02), .38] : [-Math.cos(a), Math.max(-y, .05), .38], l = Math.hypot(...s);
    sky.sun = s.map((v) => v / l);
    const strength = up ? sm(-.05, .22, y) : sm(.06, .3, -y);
    sky.sunCol = up ? mix3([1.9, .75, .38], [2.05, 1.82, 1.45], sm(.05, .5, y)).map((v) => v * strength * (1 - ecl * .85)) : [.16, .20, .36].map((v) => v * strength);
    sky.amb = mix3([.075, .085, .17], [.62, .78, .92], day).map((v, i) => (v + dusk * [.16, .06, .10][i]) * (1 - ecl * .6));
    sky.zen = mix3([.012, .012, .045], [.13, .38, .72], day).map((v, i) => (v + dusk * [.10, .02, .12][i]) * (1 - ecl * .8));
    sky.hor = mix3([.045, .035, .10], [.55, .80, .86], day).map((v, i) => (v * (1 - dusk * .35) + dusk * [.85, .30, .22][i]) * (1 - ecl * .75) + ecl * [.10, .01, .06][i]);
    sky.fog = fog.map((v, i) => v * sky.amb[i] * 1.1);
    if (tint) { const lum = lerp(.07, 1, day) * (1 - ecl * .7), k = tint[3]; sky.zen = mix3(sky.zen, [tint[0] * .55 * lum, tint[1] * .55 * lum, tint[2] * .55 * lum], k); sky.hor = mix3(sky.hor, tint.slice(0, 3).map((v) => v * lum), k * (1 - dusk * .5)); }
    sky.alien = alien; sky.night = night; sky.level = lerp(.20, 1, day) * (1 - ecl * .5);
  };

  const cam = { pos: [0, 0, 0], r: [1, 0, 0], u: [0, 1, 0], b: [0, 0, 1], v: M4.create(), p: M4.create(), vp: M4.create() };
  const svp = M4.create(), sv = M4.create(), sp = M4.create(), planes = new Float32Array(24);
  function common(pr, vp) {
    const u = pr.u; gl.useProgram(pr.p);
    gl.uniformMatrix4fv(u.uVP, false, vp); if (u.uSVP) gl.uniformMatrix4fv(u.uSVP, false, svp);
    gl.uniform3fv(u.uEye || null, cam.pos); gl.uniform1f(u.uTime || null, GW.time.elapsed % 3600);
    const f3 = [['uSun', sky.sun], ['uSunCol', sky.sunCol], ['uAmb', sky.amb], ['uZen', sky.zen], ['uHor', sky.hor], ['uFogC', sky.fog]];
    for (const [k, v] of f3) if (u[k]) gl.uniform3fv(u[k], v);
    const f1 = [['uFog', R.fogDist], ['uNight', sky.night], ['uCave', R.cave], ['uLamp', R.lamp], ['uWet', R.wet ? 1 : 0], ['uShadowOn', quality.shadows ? 1 : 0], ['uEclipse', sky.eclipse], ['uAlien', sky.alien || 0]];
    for (const [k, v] of f1) if (u[k]) gl.uniform1f(u[k], v);
    if (u.uTiles) gl.uniform1i(u.uTiles, 0); if (u.uShadow) gl.uniform1i(u.uShadow, 1);
  }
  function visible(c) {
    const x = c.cx * 16, z = c.cz * 16, h = c.maxY + 2;
    for (let i = 0; i < 24; i += 4) {
      const a = planes[i], b = planes[i + 1], d = planes[i + 2];
      if (a * (a > 0 ? x + 16 : x) + b * (b > 0 ? h : 0) + d * (d > 0 ? z + 16 : z) + planes[i + 3] < 0) return false;
    }
    return true;
  }
  const drawList = [];
  function drawChunks(pr, list, water) {
    for (const c of list) {
      const m = water ? c.water : c.mesh; if (!m) continue;
      const age = (performance.now() - c.born) / 700, rise = age < 1 ? Math.pow(1 - age, 3) * 14 : 0;
      gl.uniform3f(pr.u.uOff, c.cx * 16, 0, c.cz * 16); gl.uniform1f(pr.u.uRise, rise);
      gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, water ? c.wcount : c.count, gl.UNSIGNED_INT, 0);
    }
  }
  function drawBoxes(arr, n) {
    if (!n) return;
    gl.bindVertexArray(boxVao); gl.bindBuffer(gl.ARRAY_BUFFER, boxBuf);
    gl.bufferData(gl.ARRAY_BUFFER, arr.subarray(0, n * 24), gl.STREAM_DRAW); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, n);
  }
  function full(pr, to, w, h) { gl.bindFramebuffer(gl.FRAMEBUFFER, to); gl.viewport(0, 0, w, h); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); }

  const R = GW.R = {
    quality, fogDist: 100, cave: 0, lamp: 0, wet: false, hurt: 0, cam,
    init: initGL,
    box(m, r, g, b, em = 0, light = 1, flash = 0) { pushBox(m, r, g, b, em, light, flash, -1, -1); },
    blockBox(m, id, light = 1, em = 0, own) { const t = own || GW.blocks[id].tiles; pushBox(m, 1, 1, 1, em, light, 0, t[0], t[1]); },
    beginHand() { toHand = true; }, endHand() { toHand = false; },
    particle(p) {
      if (np >= PMAX) return; const i = np++ * PS;
      parts[i] = p.x; parts[i + 1] = p.y; parts[i + 2] = p.z; parts[i + 3] = p.vx || 0; parts[i + 4] = p.vy || 0; parts[i + 5] = p.vz || 0;
      parts[i + 6] = parts[i + 7] = p.life || 1; parts[i + 8] = p.size || .1; parts[i + 9] = p.r; parts[i + 10] = p.g; parts[i + 11] = p.b; parts[i + 12] = p.glow || 0; parts[i + 13] = p.gravity || 0;
    },
    burst(x, y, z, n, o) {
      const s = o.speed || 3;
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.283, u = Math.random() * 2 - 1, q = Math.sqrt(1 - u * u), v = s * (.4 + Math.random() * .6);
        R.particle({ x, y, z, vx: Math.cos(a) * q * v, vy: u * v + s * .3, vz: Math.sin(a) * q * v, life: (o.life || .8) * (.6 + Math.random() * .6), size: (o.size || .1) * (.6 + Math.random() * .7), r: o.r, g: o.g, b: o.b, glow: o.glow || 0, gravity: o.gravity ?? 9 });
      }
    },
    shake(a) { GW.Pad && GW.Pad.rumble(a); shakeAmt = Math.min(1, Math.max(shakeAmt, a)); },
    beam(ax, ay, az, bx, by, bz, w, r, g, b) {
      const dx = bx - ax, dy = by - ay, dz = bz - az, l = Math.hypot(dx, dy, dz) || .001;
      M4.trs(MT, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, Math.atan2(dx, dz), -Math.asin(dy / l), GW.time.elapsed * 3 % 6.28, w, w, l);
      pushBox(MT, r, g, b, 1.6, 1, 0, -1, -1);
    },
    project(x, y, z) {
      const m = cam.vp, w = m[3] * x + m[7] * y + m[11] * z + m[15]; if (w < .1) return null;
      const px = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w, py = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      if (Math.abs(px) > 1.1 || Math.abs(py) > 1.1) return null;
      return [(px * .5 + .5) * canvas.clientWidth, (.5 - py * .5) * canvas.clientHeight];
    },
    // Build camera axes before queueing the view model.
    setCamera(pos, yaw, pitch, roll, fov) {
      resize();
      const s = shakeAmt * shakeAmt * .35, n = () => (Math.random() - .5) * s;
      cam.pos[0] = pos[0] + n(); cam.pos[1] = pos[1] + n(); cam.pos[2] = pos[2] + n();
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp2 = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
      const r = [cy, 0, -sy], u = [sy * sp2, cp, cy * sp2]; cam.b = [sy * cp, -sp2, cy * cp];
      cam.r = r.map((v, i) => v * cr + u[i] * sr); cam.u = u.map((v, i) => v * cr - r[i] * sr);
      cam.fov = fov; M4.view(cam.v, cam.pos, cam.r, cam.u, cam.b); M4.perspective(cam.p, fov, W / Hh, .06, 900); M4.mul(cam.vp, cam.p, cam.v);
    },
    // Camera space -> world space, for the view model.
    camToWorld(o, m) { const c = MT; for (let i = 0; i < 3; i++) { c[i] = cam.r[i]; c[4 + i] = cam.u[i]; c[8 + i] = cam.b[i]; c[12 + i] = cam.pos[i]; } c[3] = c[7] = c[11] = 0; c[15] = 1; return M4.mul(o, c, m); },
    render(dt) {
      shakeAmt = Math.max(0, shakeAmt - dt * 1.8);
      const m = cam.vp;
      for (let i = 0; i < 6; i++) { const r = i >> 1, s = i & 1 ? -1 : 1; for (let k = 0; k < 4; k++) planes[i * 4 + k] = m[k * 4 + 3] + s * m[k * 4 + r]; }
      drawList.length = 0; const max = R.fogDist + 24;
      for (const c of chunks.values()) if (c.born) { c.d = Math.hypot(c.cx * 16 + 8 - cam.pos[0], c.cz * 16 + 8 - cam.pos[2]); if (c.d < max && visible(c)) drawList.push(c); }
      drawList.sort((a, b) => a.d - b.d);
      gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(true); gl.depthFunc(gl.LEQUAL);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tileTex);
      if (quality.shadows && R.cave < .98) shadowPass();
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, shadowTex); gl.activeTexture(gl.TEXTURE0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, hdr.f); gl.viewport(0, 0, W, Hh); gl.clear(gl.DEPTH_BUFFER_BIT);
      // The view model goes first, in its own slice of the depth range, so it never clips into walls.
      common(P.box, cam.vp); gl.depthRange(0, .02); drawBoxes(hand, nHand); gl.depthRange(.02, 1);
      drawBoxes(boxes, nBox);
      common(P.chunk, cam.vp); drawChunks(P.chunk, drawList, false);
      gl.disable(gl.CULL_FACE);
      common(P.sky, cam.vp); let u = P.sky.u; const th = Math.tan(cam.fov / 2);
      gl.uniform3fv(u.uR, cam.r); gl.uniform3fv(u.uU, cam.u); gl.uniform3fv(u.uB, cam.b); gl.uniform2f(u.uTan, th * W / Hh, th);
      gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      drawList.reverse(); common(P.water, cam.vp); drawChunks(P.water, drawList, true);
      drawParticles(dt);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.depthRange(0, 1);

      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, hdr.f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, hdr.res.f);
      gl.blitFramebuffer(0, 0, W, Hh, 0, 0, W, Hh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.useProgram(P.down.p); gl.uniform1i(P.down.u.uT, 0); let src = hdr.res;
      hdr.bloom.forEach((b, i) => { gl.bindTexture(gl.TEXTURE_2D, src.t); gl.uniform2f(P.down.u.uPx, .75 / src.w, .75 / src.h); gl.uniform1f(P.down.u.uFirst, i ? 0 : 1); full(P.down, b.f, b.w, b.h); src = b; });
      gl.useProgram(P.up.p); gl.uniform1i(P.up.u.uT, 0); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = hdr.bloom.length - 1; i > 0; i--) { const s = hdr.bloom[i], d = hdr.bloom[i - 1]; gl.bindTexture(gl.TEXTURE_2D, s.t); gl.uniform2f(P.up.u.uPx, 1 / s.w, 1 / s.h); full(P.up, d.f, d.w, d.h); }
      gl.disable(gl.BLEND);
      gl.useProgram(P.post.p); u = P.post.u; gl.uniform1i(u.uT, 0); gl.uniform1i(u.uBl, 1); gl.uniform1f(u.uTime, GW.time.elapsed % 1000); gl.uniform1f(u.uHurt, R.hurt); gl.uniform1f(u.uWet, R.wet ? 1 : 0);
      gl.bindTexture(gl.TEXTURE_2D, hdr.res.t); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, hdr.bloom[0].t); gl.activeTexture(gl.TEXTURE0);
      full(P.post, null, W, Hh);
      R.stats = { chunks: drawList.length, boxes: nBox, parts: np };
      nBox = nHand = 0;
    },
    clearParticles() { np = 0; },
  };

  function shadowPass() {
    const rad = 52, s = sky.sun, b = s, r0 = [b[2], 0, -b[0]], l = Math.hypot(r0[0], r0[2]) || 1, r = [r0[0] / l, 0, r0[2] / l];
    const u = [b[1] * r[2], b[2] * r[0] - b[0] * r[2], -b[1] * r[0]];
    // Snap to whole shadow texels so edges do not crawl as the player moves.
    const c = [cam.pos[0] - cam.b[0] * 26, Math.min(70, cam.pos[1]), cam.pos[2] - cam.b[2] * 26], texel = rad * 2 / SH;
    const dr = c[0] * r[0] + c[2] * r[2], du = c[0] * u[0] + c[1] * u[1] + c[2] * u[2], sr = Math.round(dr / texel) * texel - dr, su = Math.round(du / texel) * texel - du;
    const e = c.map((v, i) => v + b[i] * 110 + r[i] * sr + u[i] * su);
    M4.view(sv, e, r, u, b); M4.ortho(sp, rad, rad, 1, 240); M4.mul(svp, sp, sv);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo); gl.viewport(0, 0, SH, SH); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3); gl.disable(gl.CULL_FACE);
    common(P.depth, svp);
    for (const k of chunks.values()) {
      if (!k.mesh) continue;
      const x = k.cx * 16 + 8 - c[0], z = k.cz * 16 + 8 - c[2]; if (x * x + z * z > 95 * 95) continue;
      const pr = x * r[0] + z * r[2]; if (Math.abs(pr) > rad + 12) continue;
      gl.uniform3f(P.depth.u.uOff, k.cx * 16, 0, k.cz * 16); gl.uniform1f(P.depth.u.uRise, 0);
      gl.bindVertexArray(k.mesh.vao); gl.drawElements(gl.TRIANGLES, k.count, gl.UNSIGNED_INT, 0);
    }
    common(P.box, svp); gl.uniform1f(P.box.u.uShadowOn, 0); drawBoxes(boxes, nBox);
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.enable(gl.CULL_FACE);
  }

  function drawParticles(dt) {
    let n = 0; const dq = pdraw;
    for (let i = 0; i < np; i++) {
      const o = i * PS; parts[o + 6] -= dt;
      if (parts[o + 6] <= 0) { np--; parts.copyWithin(o, np * PS, np * PS + PS); i--; continue; }
      parts[o + 4] -= parts[o + 13] * dt;
      parts[o] += parts[o + 3] * dt; parts[o + 1] += parts[o + 4] * dt; parts[o + 2] += parts[o + 5] * dt;
      if (parts[o + 13] > 0 && world.solid(Math.floor(parts[o]), Math.floor(parts[o + 1]), Math.floor(parts[o + 2]))) { parts[o + 1] -= parts[o + 4] * dt; parts[o + 3] *= .5; parts[o + 4] *= -.25; parts[o + 5] *= .5; }
      const f = parts[o + 6] / parts[o + 7], glow = parts[o + 12], li = glow > .5 ? Math.min(1, f * 2) : world.light(parts[o], parts[o + 1], parts[o + 2]) * .9, q = n++ * 8;
      dq[q] = parts[o]; dq[q + 1] = parts[o + 1]; dq[q + 2] = parts[o + 2]; dq[q + 3] = parts[o + 8] * (glow > .5 ? 1.4 : .5 + f * .5);
      dq[q + 4] = parts[o + 9] * li; dq[q + 5] = parts[o + 10] * li; dq[q + 6] = parts[o + 11] * li; dq[q + 7] = glow > .5 ? 1 : 0;
    }
    if (!n) return;
    common(P.part, cam.vp); gl.uniform3fv(P.part.u.uR, cam.r); gl.uniform3fv(P.part.u.uU, cam.u);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.bindVertexArray(partVao); gl.bindBuffer(gl.ARRAY_BUFFER, partBuf); gl.bufferData(gl.ARRAY_BUFFER, dq.subarray(0, n * 8), gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); gl.depthMask(true);
  }
})();
