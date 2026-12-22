/* GLOAMWILD: world generation.
   Fully deterministic across machines and chunk order: integer hashes plus + - * / and Math.sqrt/floor only
   (all exactly specified by IEEE-754). No Math.sin/cos/pow/hypot. Safe inside a worker; no DOM use. */
(() => {
  'use strict';
  const GW = window.GW = window.GW || {};
  const CHUNK = GW.CHUNK = 16, HEIGHT = GW.H = 96, SEA = GW.SEA = 30;
  const AREA = CHUNK * CHUNK;

  const MEADOW = 0, GLOW = 1, CORAL = 2, EMBER = 3, FROST = 4;
  const BIOMES = [
    { key: 'jade_meadow', name: 'Jade Meadow', fog: [0.6, 0.85, 0.84], grass: [1, 1, 1],
      monsters: ['gloamling', 'lantern_widow', 'screechwing'], animals: ['mossback', 'puffalo', 'glimmerhop', 'skyray'] },
    { key: 'glowcap_forest', name: 'Glowcap Forest', fog: [0.4, 0.53, 0.72], grass: [0.72, 0.84, 1.15],
      monsters: ['thornmaw', 'mirewisp', 'gloamling', 'lantern_widow'], animals: ['lumifox', 'glimmerhop', 'driftjelly'] },
    { key: 'coral_grove', name: 'Coral Grove', fog: [0.93, 0.68, 0.76], grass: [1.75, 0.72, 1.25],
      monsters: ['lantern_widow', 'mirewisp', 'gloamling'], animals: ['driftjelly', 'skyray', 'lumifox', 'puffalo'] },
    { key: 'ember_dunes', name: 'Ember Dunes', fog: [0.96, 0.67, 0.47], grass: [1.75, 0.92, 0.55],
      monsters: ['shardback', 'screechwing', 'thornmaw'], animals: ['dunestrider', 'skyray', 'glimmerhop'] },
    { key: 'frost_spires', name: 'Frost Spires', fog: [0.73, 0.85, 0.98], grass: [0.95, 1.05, 1.35],
      monsters: ['shardback', 'screechwing', 'gloamling'], animals: ['crystalhart', 'puffalo', 'lumifox'] },
  ];

  // ---------------------------------------------------------------- maths
  const floor = Math.floor, sqrt = Math.sqrt, abs = Math.abs, min = Math.min, max = Math.max;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const step = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  /** Unit vector for a turn 0..1. Polynomial sine, so every engine agrees bit for bit. */
  function sinTurn(t) {
    t -= floor(t);
    const sign = t > 0.5 ? -1 : 1; if (t > 0.5) t -= 0.5;
    if (t > 0.25) t = 0.5 - t;
    const x = t * 6.283185307179586, q = x * x;
    return sign * x * (1 - q / 6 * (1 - q / 20 * (1 - q / 42 * (1 - q / 72))));
  }
  const dirOf = (t) => [sinTurn(t + 0.25), sinTurn(t)];

  GW.createWorldGen = (seedIn) => {
    const B = GW.B;
    const seed = (Number(seedIn) || 0) | 0;

    // -------------------------------------------------------------- hashing and noise
    function hash(x, y, salt) {
      let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul((seed + salt * 7919) | 0, 0x9e3779b1 | 0);
      h = Math.imul(h ^ (h >>> 15), 0x85ebca77 | 0);
      h = Math.imul(h ^ (h >>> 13), 0xc2b2ae3d | 0);
      return (h ^ (h >>> 16)) >>> 0;
    }
    const rnd = (x, y, salt) => hash(x, y, salt) / 4294967296;
    const rnd3 = (x, y, z, salt) => hash((x + Math.imul(y, 1013)) | 0, (z + Math.imul(y, 7177)) | 0, salt) / 4294967296;
    function rng(x, z, salt) {
      let s = hash(x, z, salt);
      return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const perm = new Uint8Array(512);
    for (let i = 0; i < 256; i++) perm[i] = i;
    for (let i = 255; i > 0; i--) { const j = hash(i, 77, 1) % (i + 1), t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
    for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
    const D = 0.7071067811865476;
    const GX = [1, -1, 0, 0, D, -D, D, -D], GY = [0, 0, 1, -1, D, D, -D, -D];
    /** 2D gradient noise, roughly -1..1. */
    function n2(x, y) {
      const xi = floor(x), yi = floor(y), fx = x - xi, fy = y - yi, X = xi & 255, Y = yi & 255;
      const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
      const a = perm[perm[X] + Y] & 7, b = perm[perm[X + 1] + Y] & 7, c = perm[perm[X] + Y + 1] & 7, d = perm[perm[X + 1] + Y + 1] & 7;
      const na = GX[a] * fx + GY[a] * fy, nb = GX[b] * (fx - 1) + GY[b] * fy;
      const nc = GX[c] * fx + GY[c] * (fy - 1), nd = GX[d] * (fx - 1) + GY[d] * (fy - 1);
      return 1.5 * lerp(lerp(na, nb, u), lerp(nc, nd, u), v);
    }
    const G3 = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 1, 1, 0, -1, 1, 0, 0, -1, 1, 0, -1, -1];
    const dot3 = (h, x, y, z) => { const g = (h & 15) * 3; return G3[g] * x + G3[g + 1] * y + G3[g + 2] * z; };
    function n3(x, y, z) {
      const xi = floor(x), yi = floor(y), zi = floor(z), fx = x - xi, fy = y - yi, fz = z - zi, X = xi & 255, Y = yi & 255, Z = zi & 255;
      const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
      const A = perm[X] + Y, AA = perm[A] + Z, AB = perm[A + 1] + Z, E = perm[X + 1] + Y, BA = perm[E] + Z, BB = perm[E + 1] + Z;
      return lerp(
        lerp(lerp(dot3(perm[AA], fx, fy, fz), dot3(perm[BA], fx - 1, fy, fz), u), lerp(dot3(perm[AB], fx, fy - 1, fz), dot3(perm[BB], fx - 1, fy - 1, fz), u), v),
        lerp(lerp(dot3(perm[AA + 1], fx, fy, fz - 1), dot3(perm[BA + 1], fx - 1, fy, fz - 1), u), lerp(dot3(perm[AB + 1], fx, fy - 1, fz - 1), dot3(perm[BB + 1], fx - 1, fy - 1, fz - 1), u), v), w);
    }
    /** Small memo so features shared by neighbouring chunks are only worked out once. */
    function memo(fn) {
      const cache = new Map();
      return (a, b) => {
        const k = (a + 50000) * 100003 + (b + 50000);
        let v = cache.get(k);
        if (v === undefined) { if (cache.size > 30000) cache.clear(); v = fn(a, b); cache.set(k, v); }
        return v;
      };
    }

    // -------------------------------------------------------------- landmarks
    // Every world guarantees one lair per elite biome and the altar, spread around the starting meadow.
    const turn = rnd(3, 9, 2), order = hash(5, 5, 3) % 6;
    const ELITE = [[EMBER, 'cinderhulk'], [FROST, 'frostwail'], [GLOW, 'thornqueen']];
    const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    const place = (t, r) => { const d = dirOf(t); return [Math.round(d[0] * r), Math.round(d[1] * r)]; };
    const anchors = [{ x: 0, z: 0, biome: MEADOW, flat: 0, blend: 0, clear: 0, y: 0, kind: 'spawn' }];
    for (let i = 0; i < 3; i++) {
      const [x, z] = place(turn + i / 3 + (rnd(i, 1, 4) - 0.5) * 0.06, 212 + rnd(i, 2, 4) * 60), e = ELITE[PERMS[order][i]];
      anchors.push({ x, z, biome: e[0], species: e[1], flat: 22, blend: 50, clear: 27, y: 0, kind: 'lair' });
    }
    {
      const [x, z] = place(turn + 1 / 6 + (hash(1, 1, 5) % 3) / 3, 350 + rnd(1, 2, 5) * 45);
      anchors.push({ x, z, biome: CORAL, flat: 30, blend: 62, clear: 36, y: 0, kind: 'altar' });
    }
    const altarA = anchors[4];
    const distTo = (a, x, z) => sqrt((x - a.x) * (x - a.x) + (z - a.z) * (z - a.z));

    // The Menagerie sits beside the starting meadow. Local axes: u runs away from spawn, v runs sideways.
    // u -3..-1 terrace, 0..7 shop pavilion, 8 front wall with the door, 9..29 hall interior, 30 back wall; |v| <= 11.
    const MF = [[1, 0], [0, 1], [-1, 0], [0, -1]][hash(4, 4, 6) % 4], SHOP_AT = 29;
    const shop = { y: 0 };
    const shopU = (x, z) => x * MF[0] + z * MF[1] - SHOP_AT, shopV = (x, z) => z * MF[0] - x * MF[1];
    const shopXZ = (u, v) => [MF[0] * (u + SHOP_AT) - MF[1] * v, MF[1] * (u + SHOP_AT) + MF[0] * v];
    function shopDist(x, z) { // distance outside the building's footprint, 0 within
      const u = shopU(x, z), v = abs(shopV(x, z)), du = max(-3 - u, u - 31, 0), dv = max(v - 12, 0);
      return sqrt(du * du + dv * dv);
    }

    /** True when (x,z) is inside a landmark's reserved ground plus padding. The spawn is exempt. */
    function reserved(x, z, pad) {
      if (shopDist(x, z) < pad + 3) return true;
      for (let i = 1; i < 5; i++) if (distTo(anchors[i], x, z) < anchors[i].clear + pad) return true;
      return false;
    }

    // -------------------------------------------------------------- biome map
    const SITE = 170, BLEND = 40, BONUS = 48;
    const site = memo((gx, gz) => {
      const x = (gx + 0.12 + rnd(gx, gz, 10) * 0.76) * SITE, z = (gz + 0.12 + rnd(gx, gz, 11) * 0.76) * SITE;
      for (const a of anchors) if (distTo(a, x, z) < 135) return null; // landmark regions own their surroundings
      return { x, z, b: hash(gx, gz, 12) % 5 };
    });

    const out = { h: 0, b: 0, water: false, fade: 1 };
    const siteD = new Float64Array(16), siteB = new Uint8Array(16), weight = new Float64Array(5);

    function biomeHeight(b, x, z, wild) {
      switch (b) {
        case MEADOW: { // rolling downs broken by sudden grassy bluffs
          const bluff = step(0.2, 0.34, n2(x / 105 + 40, z / 105)) * 10 * wild;
          return 36 + 4.5 * n2(x / 78, z / 78 + 9) + 1.8 * n2(x / 30, z / 30) + bluff;
        }
        case GLOW: { // hummocks and damp hollows
          const hollow = step(0.22, 0.5, n2(x / 48, z / 48 + 70)) * 5 * wild;
          return 36.5 + 5 * n2(x / 66 + 13, z / 66) + 2.4 * abs(n2(x / 27, z / 27)) - hollow;
        }
        case CORAL: { // broad reef-like terraces
          const t = (38 + (11 * n2(x / 92 + 21, z / 92) + 3 * n2(x / 40, z / 40)) * (0.35 + 0.65 * wild)) / 5, k = floor(t);
          return (k + step(0.5, 0.95, t - k)) * 5;
        }
        case EMBER: { // wind-combed dunes under flat-topped mesas
          const p = (x * 0.8 + z * 0.6) / 27 + 1.7 * n2(x / 62, z / 62), f = p - floor(p);
          const crest = f < 0.72 ? step(0, 0.72, f) : 1 - step(0.72, 1, f);
          const mesa = (step(0.3, 0.37, n2(x / 88 + 60, z / 88)) * 11 + step(0.45, 0.5, n2(x / 88 + 60, z / 88)) * 8) * wild;
          return 35.5 + 4 * n2(x / 115, z / 115 + 31) + crest * (4.5 + 3.5 * n2(x / 80, z / 80)) + mesa;
        }
        default: { // knife ridges
          const r = 1 - min(1, abs(n2(x / 72 + 11, z / 72)) * 1.9), mass = 0.35 + 0.65 * step(-0.25, 0.35, n2(x / 130, z / 130 + 5));
          return 39 + 5 * n2(x / 85, z / 85) + (r * r * 34 * mass + 3 * abs(n2(x / 19, z / 19))) * (0.08 + 0.92 * wild);
        }
      }
    }

    /** Fills `out` for one column: h = y of the top solid ground block, b = biome index. */
    function column(x, z) {
      const wx = x + 20 * n2(x / 64, z / 64 + 200) + 5 * n2(x / 19, z / 19), wz = z + 20 * n2(x / 64 + 300, z / 64) + 5 * n2(x / 19 + 50, z / 19);
      let n = 0, best = 1e9, bi = 0, fade = 1, flatA = null, flatT = 0;
      for (const a of anchors) {
        const d = distTo(a, wx, wz) - BONUS;
        siteD[n] = d; siteB[n++] = a.biome;
        if (d < best) { best = d; bi = a.biome; }
        const real = distTo(a, x, z);
        if (real < 110) {
          fade = min(fade, a.kind === 'spawn' ? step(35, 90, real) : step(a.blend, 108, real));
          if (a.flat && real < a.blend) { flatA = a; flatT = 1 - step(a.flat, a.blend, real); }
        }
      }
      const shopGap = shopDist(x, z);
      if (shopGap < 60) fade = min(fade, step(16, 60, shopGap));
      const gx = floor(wx / SITE), gz = floor(wz / SITE);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const s = site(gx + i, gz + j);
        if (!s) continue;
        const d = sqrt((wx - s.x) * (wx - s.x) + (wz - s.z) * (wz - s.z));
        siteD[n] = d; siteB[n++] = s.b;
        if (d < best) { best = d; bi = s.b; }
      }
      weight.fill(0);
      let total = 0;
      for (let i = 0; i < n; i++) {
        const w = 1 - (siteD[i] - best) / BLEND;
        if (w > 0) { weight[siteB[i]] += w * w; total += w * w; }
      }
      let h = 0;
      for (let b = 0; b < 5; b++) if (weight[b] > 0) h += biomeHeight(b, x, z, fade) * weight[b] / total;
      h += 3.5 * n2(x / 260, z / 260 + 90) * fade;
      // Lakes, then rivers that wind between regions.
      const lake = step(0.3, 0.46, n2(x / 135 + 7, z / 135)) * fade;
      if (lake > 0) h = lerp(h, 23 + 2.5 * n2(x / 24, z / 24), lake);
      const course = abs(n2(x / 230 + 0.12 * n2(x / 50, z / 50), z / 230 + 500)), river = (1 - step(0.018, 0.085, course)) * fade;
      if (river > 0) h = lerp(h, min(h, 26.5), river);
      if (fade < 1 && !flatA) h = lerp(max(h, 32.6 + 0.5 * n2(x / 20, z / 20)), h, fade);
      if (flatA) h = lerp(h, flatA.y + 0.5, flatT);
      if (shop.y && shopGap < 18) h = lerp(h, shop.y + 0.5, 1 - step(2, 18, shopGap));
      if (h > 74) h = 74 + (h - 74) * 0.35;
      out.h = clamp(floor(h), 14, 80); out.b = bi; out.fade = fade;
      return out;
    }
    for (let i = 1; i < 5; i++) { const a = anchors[i]; a.y = 0; const f = a.flat; a.flat = 0; a.y = clamp(column(a.x, a.z).h, 34, 42); a.flat = f; }

    { const [x, z] = shopXZ(4, 0); shop.y = clamp(column(x, z).h, 34, 40); }

    const heightOf = memo((x, z) => column(x, z).h);

    // -------------------------------------------------------------- caves
    // Sampled on a coarse 4-block lattice and interpolated, for speed and smooth walkable walls.
    const fieldA = (x, y, z) => n3(x / 42, y / 25, z / 42);
    const fieldB = (x, y, z) => n3(x / 42 + 91.3, y / 25 + 17.7, z / 42 + 45.1);
    const fieldC = (x, y, z) => n3(x / 48 + 31.7, y / 23 + 63.1, z / 48 + 12.9);
    const mouth = (x, z) => n2(x / 44 + 120, z / 44) > 0.02; // where tunnels may break the surface
    const crystalZone = (x, z) => n2(x / 105, z / 105 + 340);
    const guarded = (x, z) => reserved(x, z, 4) || x * x + z * z < 900;
    function carves(a, b, c, y, h, isMouth, zone, guard) {
      const depth = h - y;
      if (depth < (guard ? 9 : isMouth ? 0 : 6)) return false;
      if (a * a + b * b < (depth < 5 ? 0.0125 : 0.0145)) return true;
      return y < 27 && depth > 8 && c > (zone > 0.1 ? 0.27 : 0.42);
    }
    function sample(field, x, y, z) {
      const x0 = floor(x / 4) * 4, y0 = floor(y / 4) * 4, z0 = floor(z / 4) * 4, u = (x - x0) / 4, v = (y - y0) / 4, w = (z - z0) / 4;
      const f = (j, k) => lerp(field(x0, j, k), field(x0 + 4, j, k), u);
      return lerp(lerp(f(y0, z0), f(y0 + 4, z0), v), lerp(f(y0, z0 + 4), f(y0 + 4, z0 + 4), v), w);
    }
    /** Is the ground right under a feature eaten by a cave mouth? */
    function hollowTop(x, z, h) {
      if (guarded(x, z) || !mouth(x, z)) return false;
      for (let y = h; y > h - 3; y--) { const a = sample(fieldA, x, y, z), b = sample(fieldB, x, y, z); if (a * a + b * b < 0.02) return true; }
      return false;
    }

    // -------------------------------------------------------------- feature placement (pure functions of grid cell)
    const TREE = 7, BIG = 44, RUIN = 92, ISLE = 104;
    const level = (x, z, h, r, tol) => abs(heightOf(x + r, z) - h) <= tol && abs(heightOf(x - r, z) - h) <= tol
      && abs(heightOf(x, z + r) - h) <= tol && abs(heightOf(x, z - r) - h) <= tol;

    const ruinAt = memo((gx, gz) => {
      if (rnd(gx, gz, 30) > 0.72) return null;
      const x = floor((gx + 0.15 + rnd(gx, gz, 31) * 0.7) * RUIN), z = floor((gz + 0.15 + rnd(gx, gz, 32) * 0.7) * RUIN);
      if (reserved(x, z, 14) || x * x + z * z < 2500) return null;
      const h = heightOf(x, z);
      if (h < SEA + 2 || !level(x, z, h, 5, 3) || hollowTop(x, z, h)) return null;
      return { x, z, h, b: column(x, z).b };
    });
    function nearRuin(x, z, r) {
      const gx = floor(x / RUIN), gz = floor(z / RUIN);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const u = ruinAt(gx + i, gz + j);
        if (u && (u.x - x) * (u.x - x) + (u.z - z) * (u.z - z) < r * r) return true;
      }
      return false;
    }
    const BIG_SPACE = { ancient: 9, giantcap: 6, giantcoral: 6, arch: 15, hoodoo: 9, spires: 11, waystone: 4 };
    const bigAt = memo((gx, gz) => {
      const x = floor((gx + 0.14 + rnd(gx, gz, 40) * 0.72) * BIG), z = floor((gz + 0.14 + rnd(gx, gz, 41) * 0.72) * BIG);
      if (reserved(x, z, 16) || x * x + z * z < 1300 || nearRuin(x, z, 24)) return null;
      const c = column(x, z), h = c.h, b = c.b, r = rnd(gx, gz, 42);
      if (h < SEA + 2) return null;
      let type = null;
      if (r > 0.9) type = 'waystone';
      else if (b === MEADOW) { if (r < 0.34) type = 'ancient'; } else if (b === GLOW) { if (r < 0.86) type = 'giantcap'; } else if (b === CORAL) { if (r < 0.7) type = 'giantcoral'; }
      else if (b === EMBER) type = r < 0.55 ? 'arch' : r < 0.82 ? 'hoodoo' : null;
      else if (r < 0.75) type = 'spires';
      if (!type || (type !== 'arch' && type !== 'spires' && type !== 'hoodoo' && (hollowTop(x, z, h) || !level(x, z, h, 2, 3)))) return null;
      return { x, z, h, b, type };
    });
    function nearBig(x, z) {
      const gx = floor(x / BIG), gz = floor(z / BIG);
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const u = bigAt(gx + i, gz + j);
        if (u) { const r = BIG_SPACE[u.type]; if ((u.x - x) * (u.x - x) + (u.z - z) * (u.z - z) < r * r) return true; }
      }
      return false;
    }
    // Trees as nature intended; treeAt() below then clears the ones standing on the Menagerie path.
    const wildTree = memo((gx, gz) => {
      const x = gx * TREE + 1 + hash(gx, gz, 20) % 5, z = gz * TREE + 1 + hash(gx, gz, 21) % 5, r = rnd(gx, gz, 22);
      if (r > 0.75 || reserved(x, z, 5)) return null;
      const c = column(x, z), h = c.h, b = c.b;
      if (h < SEA + 1 || h > 68) return null;
      const grove = n2(x / 42 + 33, z / 42), home = x * x + z * z < 2300;
      const density = b === MEADOW ? (home ? 0.42 : grove > 0.05 ? 0.6 : 0.09) : b === GLOW ? 0.62 : b === CORAL ? (grove > -0.15 ? 0.52 : 0.12) : b === EMBER ? (grove > 0.1 ? 0.2 : 0.05) : (grove > -0.2 ? 0.42 : 0.1);
      if (r > density || !level(x, z, h, 1, 2) || hollowTop(x, z, h) || nearRuin(x, z, 11) || nearBig(x, z)) return null;
      return { x, z, h, b };
    });
    const treeAt = (gx, gz) => {
      const t = wildTree(gx, gz);
      return t && t.x * t.x + t.z * t.z < 4900 && pathDist(t.x, t.z) < 3.2 ? null : t;
    };
    let pathEnds = null;
    /** Distance to the lit path that runs from the spawn point to the shop terrace. */
    function pathDist(x, z) {
      if (!pathEnds) { const s = spawn(), e = shopXZ(-3, 0); pathEnds = [floor(s[0]), floor(s[2]), e[0], e[1]]; }
      const [ax, az, bx, bz] = pathEnds, dx = bx - ax, dz = bz - az, t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
      return sqrt((x - ax - dx * t) * (x - ax - dx * t) + (z - az - dz * t) * (z - az - dz * t));
    }
    const isleAt = memo((gx, gz) => {
      if (rnd(gx, gz, 50) > 0.55) return null;
      const x = floor((gx + 0.22 + rnd(gx, gz, 51) * 0.56) * ISLE), z = floor((gz + 0.22 + rnd(gx, gz, 52) * 0.56) * ISLE);
      if (reserved(x, z, 26) || x * x + z * z < 1600) return null;
      const c = column(x, z);
      if (c.b === FROST || c.h > 52) return null;
      const R = 8.5 + rnd(gx, gz, 53) * 5, y = 74 + hash(gx, gz, 54) % 6, u = dirOf(rnd(gx, gz, 55));
      const isle = { x, z, y, R, u, gx, gz, b: c.b, falls: [] };
      // Two neighbouring streams of water pour off the rim.
      for (const s of [0, 1]) for (let k = 0; k < 24; k++) {
        const fx = Math.round(x + u[0] * k - u[1] * s), fz = Math.round(z + u[1] * k + u[0] * s);
        if (isleRadius(isle, fx, fz) >= 1) { isle.falls.push([fx, fz]); break; }
      }
      return isle;
    });
    /** Normalised distance from an island's centre; < 1 is land. */
    function isleRadius(s, x, z) {
      const d = sqrt((x - s.x) * (x - s.x) + (z - s.z) * (z - s.z));
      return d / (s.R * (1 + 0.24 * n2(x / 7.3 + s.gx * 3.1, z / 7.3)));
    }
    const isleTop = (s, x, z, d) => s.y + floor(0.5 + 2 * (1 - d * d) * (0.6 + 0.5 * n2(x / 8, z / 8)));

    // -------------------------------------------------------------- writing into the current chunk
    let data = null, X0 = 0, Z0 = 0;
    const isSoft = new Uint8Array(256); // blocks that features may grow through
    for (const k of ['AIR', 'FERN', 'BLUEBELL', 'EMBERBLOOM', 'GLOWSHROOM', 'BERRYBUSH', 'REEDS', 'VINE', 'FROSTBELL', 'CORALFAN', 'WISPGRASS']) isSoft[B[k]] = 1;
    const isLeaf = new Uint8Array(256);
    for (const k of ['LEAVES', 'CORAL_LEAVES', 'VIOLET_LEAVES', 'EMBER_LEAVES', 'FROSTLEAVES', 'VINE']) isLeaf[B[k]] = 1;
    function put(x, y, z, id) { // force
      x -= X0; z -= Z0;
      if (x >= 0 && x < 16 && z >= 0 && z < 16 && y > 0 && y < HEIGHT) data[x + z * 16 + y * AREA] = id;
    }
    function grow(x, y, z, id) { // into air or foliage only
      x -= X0; z -= Z0;
      if (x < 0 || x > 15 || z < 0 || z > 15 || y < 1 || y >= HEIGHT) return;
      const i = x + z * 16 + y * AREA, cur = data[i];
      if (isSoft[cur] || (isLeaf[cur] && !isLeaf[id])) data[i] = id;
    }
    /** Ragged ellipsoid. `pick(x,y,z)` or a constant id. */
    function blob(cx, cy, cz, rx, ry, id, ragged = 0.35, write = grow) {
      const x0 = max(X0, Math.ceil(cx - rx)), x1 = min(X0 + 15, floor(cx + rx)), z0 = max(Z0, Math.ceil(cz - rx)), z1 = min(Z0 + 15, floor(cz + rx));
      if (x0 > x1 || z0 > z1) return;
      for (let y = Math.ceil(cy - ry); y <= cy + ry; y++) {
        const ey = (y - cy) * (y - cy) / (ry * ry);
        for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
          const e = ey + ((x - cx) * (x - cx) + (z - cz) * (z - cz)) / (rx * rx);
          if (e <= 1 && (e < 1 - ragged || rnd3(x, y, z, 60) > (e - 1 + ragged) / ragged * 0.75)) write(x, y, z, id);
        }
      }
    }
    /** Tapered limb between two points. */
    function limb(x0, y0, z0, x1, y1, z1, r0, r1, id, write = grow) {
      const n = Math.ceil(max(abs(x1 - x0), abs(y1 - y0), abs(z1 - z0)) * 1.6) || 1;
      for (let i = 0; i <= n; i++) {
        const t = i / n, r = lerp(r0, r1, t), x = lerp(x0, x1, t), y = lerp(y0, y1, t), z = lerp(z0, z1, t);
        if (r < 0.75) write(Math.round(x), Math.round(y), Math.round(z), id); else blob(x, y, z, r, r, id, 0, write);
      }
    }

    // -------------------------------------------------------------- flora
    function meadowTree(x, h, z, r, leaf, size) {
      const tall = 4 + floor(r() * 3 + size), bx = (r() - 0.5) * 2.4, bz = (r() - 0.5) * 2.4;
      limb(x, h + 1, z, x + bx * 0.3, h + tall * 0.6, z + bz * 0.3, 0.5, 0.5, B.LOG); limb(x + bx * 0.3, h + tall * 0.6, z + bz * 0.3, x + bx, h + tall, z + bz, 0.5, 0.5, B.LOG);
      blob(x + bx, h + tall + 0.6, z + bz, 2.7 + size * 0.5, 2, leaf);
      const n = 2 + floor(r() * 2);
      for (let i = 0; i < n; i++) {
        const d = dirOf(r()), l = 1.8 + r(), y = h + tall - 1 + r() * 1.6;
        limb(x + bx * 0.5, h + tall - 2, z + bz * 0.5, x + bx + d[0] * l, y, z + bz + d[1] * l, 0.5, 0.5, B.LOG); blob(x + bx + d[0] * l, y + 0.4, z + bz + d[1] * l, 2.1, 1.4, leaf);
      }
    }
    function ancientTree(x, h, z, r) {
      const tall = 11 + floor(r() * 3), leaf = r() < 0.4 ? B.VIOLET_LEAVES : B.LEAVES, spin = r();
      limb(x, h - 1, z, x, h + tall, z, 2, 1.1, B.LOG);
      for (let i = 0; i < 5; i++) { const d = dirOf(spin + i / 5); limb(x + d[0], h + 2, z + d[1], x + d[0] * 4.4, h - 1, z + d[1] * 4.4, 0.9, 0.5, B.LOG); }
      blob(x, h + tall + 1.5, z, 5, 2.8, leaf);
      for (let i = 0; i < 6; i++) {
        const d = dirOf(spin + 0.08 + i / 6 + r() * 0.05), l = 5 + r() * 2, y = h + tall - 3 + (i % 3) * 1.6;
        limb(x, h + tall - 5 + (i % 3), z, x + d[0] * l, y, z + d[1] * l, 1, 0.5, B.LOG); blob(x + d[0] * l, y + 1, z + d[1] * l, 3.6, 2, leaf);
        const vx = Math.round(x + d[0] * (l + 1)), vz = Math.round(z + d[1] * (l + 1));
        for (let k = 1; k < 3 + floor(r() * 4); k++) grow(vx, floor(y) - k, vz, B.VINE);
      }
    }
    function glowcap(x, h, z, r, giant) {
      const cap = r() < 0.3 ? B.ROSECAP : B.GLOWCAP;
      const tall = giant ? 11 + r() * 8 : 3 + r() * 4, R = giant ? 5.5 + r() * 3 : 1.7 + r() * 1.3, dome = giant ? R * 0.62 : R * 0.8;
      const d = dirOf(r()), lean = giant ? 1 + r() * 2.5 : r() * 1.2;
      let tx = x, tz = z, ty = h;
      for (let i = 0, n = Math.ceil(tall); i <= n; i++) {
        const t = i / n; tx = x + d[0] * lean * t * t; tz = z + d[1] * lean * t * t; ty = h + (giant ? 0 : 1) + i;
        if (giant) blob(tx, ty, tz, lerp(2, 1.3, t), 1, B.GLOWCAP_STEM, 0); else grow(Math.round(tx), ty, Math.round(tz), B.GLOWCAP_STEM);
      }
      tx = Math.round(tx); tz = Math.round(tz);
      const reach = Math.ceil(R);
      for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
        const q = sqrt(i * i + j * j);
        if (q > R) continue;
        for (let k = 0; k <= dome; k++) {
          const e = q * q / (R * R) + k * k / (dome * dome);
          if (e > 1) continue;
          if (giant) { const ir = R - 1.5, id = dome - 1.4; if (q * q / (ir * ir) + k * k / (id * id) < 1) continue; }
          grow(tx + i, ty + k, tz + j, cap);
        }
        if (giant && q > R - 1.1) {
          grow(tx + i, ty - 1, tz + j, cap);
          if (rnd(tx + i, tz + j, 61) < 0.14) for (let k = 2; k < 4 + hash(tx + i, tz + j, 62) % 4; k++) grow(tx + i, ty - k, tz + j, B.VINE);
        }
      }
      if (giant) { // a ledge of young caps on the stem
        const s = dirOf(r()), y = h + 3 + floor(r() * 4), other = cap === B.GLOWCAP ? B.ROSECAP : B.GLOWCAP;
        blob(x + s[0] * 2.4, y, z + s[1] * 2.4, 2, 0.7, other, 0); blob(x - s[0] * 2, y + 3, z - s[1] * 2, 1.7, 0.7, other, 0);
      }
    }
    function coralTree(x, h, z, r, k) {
      const violet = r() < 0.42, a = violet ? B.VIOLET_LEAVES : B.CORAL_LEAVES, b = violet ? B.CORAL_LEAVES : B.VIOLET_LEAVES;
      const trunk = (2.5 + r() * 2) * k, spin = r(), n = 3 + floor(r() * 2) + (k > 1.3 ? 1 : 0), r0 = k > 1.3 ? 1.3 : 0.5;
      limb(x, h, z, x, h + trunk, z, r0, r0, B.CORALWOOD);
      for (let i = 0; i < n; i++) { // branches sweep out, then up
        const d = dirOf(spin + i / n + (r() - 0.5) * 0.1), l = (1.6 + r() * 1.3) * k, up = (2 + r() * 2.4) * k;
        const mx = x + d[0] * l, mz = z + d[1] * l, my = h + trunk + up * 0.35, ex = mx + d[0] * l * 0.45, ez = mz + d[1] * l * 0.45, ey = my + up;
        limb(x, h + trunk - 0.5, z, mx, my, mz, r0 * 0.8, 0.5, B.CORALWOOD); limb(mx, my, mz, ex, ey, ez, 0.5, 0.5, B.CORALWOOD);
        blob(ex, ey + 0.6, ez, 1.9 * (0.5 + k * 0.5), 1.1 * k, i % 3 === 2 ? b : a, 0.3);
        if (k > 1.3) blob(mx, my + 1, mz, 2, 1, b, 0.4);
      }
      blob(x, h + trunk + 1.6 * k, z, 1.6 * k, 1, a, 0.4);
    }
    function frostTree(x, h, z, r) {
      const tall = 7 + floor(r() * 6), wide = 2.2 + r() * 1.3;
      limb(x, h + 1, z, x, h + tall, z, 0.5, 0.5, B.FROSTLOG);
      for (let y = 2; y <= tall + 1; y++) {
        const t = (y - 2) / tall, tier = (y - 2) % 3; // three-block skirts that flare at the bottom
        const R = max(0.6, (1 - t) * wide * (1.15 - tier * 0.32) + 0.35);
        for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) if (i * i + j * j <= R * R) grow(x + i, h + y, z + j, B.FROSTLEAVES);
      }
      grow(x, h + tall + 2, z, B.FROSTLEAVES);
    }
    function emberTree(x, h, z, r) {
      const tall = 3 + r() * 2.5, d = dirOf(r()), kx = x + d[0] * 1.6, kz = z + d[1] * 1.6;
      limb(x, h, z, kx, h + tall, kz, 0.5, 0.5, B.CHARLOG);
      const n = 2 + floor(r() * 2), spin = r();
      for (let i = 0; i < n; i++) {
        const e = dirOf(spin + i / n), l = 1.6 + r() * 1.6, y = h + tall + 1.5 + i;
        limb(kx, h + tall, kz, kx + e[0] * l, y, kz + e[1] * l, 0.5, 0.5, B.CHARLOG); blob(kx + e[0] * l, y + 0.5, kz + e[1] * l, 2.5, 0.8, B.EMBER_LEAVES, 0.3);
      }
    }

    // -------------------------------------------------------------- landforms and structures
    function arch(f, r) {
      const u = dirOf(r()), R = 8 + r() * 5, tube = 1.9 + r() * 1.1, reach = Math.ceil(R + tube + 1), y0 = f.h;
      const x0 = max(X0, f.x - reach), x1 = min(X0 + 15, f.x + reach), z0 = max(Z0, f.z - reach), z1 = min(Z0 + 15, f.z + reach);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const dx = x - f.x, dz = z - f.z, a = dx * u[0] + dz * u[1], v = dz * u[0] - dx * u[1];
        if (abs(v) > tube * 1.5) continue;
        const wob = 1 + 0.3 * n2(x / 5, z / 5);
        for (let y = y0 - 9; y <= min(94, y0 + reach); y++) {
          const w = y - y0, ring = w > 0 ? sqrt(a * a + w * w * 0.86) - R : abs(a) - R, t = tube * wob * (w > 0 ? 1 : 1 - w * 0.09);
          if (ring * ring + v * v < t * t) grow(x, y, z, B.EMBERROCK);
        }
      }
    }
    function hoodoos(f, r) {
      const n = 3 + floor(r() * 3), spin = r();
      for (let i = 0; i < n; i++) {
        const d = dirOf(spin + i / n), l = i ? 3 + r() * 4 : 0, x = Math.round(f.x + d[0] * l), z = Math.round(f.z + d[1] * l), tall = 6 + floor(r() * 9);
        for (let k = -7; k <= tall; k++) {
          const R = k < 0 ? 2 : k > tall - 2 ? 2.3 : 1.7 - 0.8 * (k / tall) + (k % 4 === 0 ? 0.5 : 0);
          blob(x, f.h + k, z, R, 0.6, B.EMBERROCK, 0);
        }
      }
    }
    function spires(f, r) {
      const n = 4 + floor(r() * 4), spin = r();
      for (let i = 0; i < n; i++) {
        const d = dirOf(spin + i / n + r() * 0.08), l = i ? 4 + r() * 4 : 0, x = f.x + d[0] * l, z = f.z + d[1] * l;
        const tall = min(92 - f.h, (i ? 9 + r() * 9 : 19 + r() * 8)), R = i ? 1.5 + r() : 2.9 + r() * 0.8, lx = d[0] * (i ? 2.5 : 1), lz = d[1] * (i ? 2.5 : 1);
        for (let k = -8; k <= tall; k++) {
          const t = max(0, k / tall), rad = R * (1 - t) + 0.45, cx = x + lx * t * t, cz = z + lz * t * t;
          const id = t > 0.86 ? B.CRYSTAL : t < 0.22 ? B.STONE : (k + i) % 7 === 0 ? B.SKYSTONE : B.ICE;
          if (rad < 0.8) grow(Math.round(cx), f.h + k, Math.round(cz), id); else blob(cx, f.h + k, cz, rad, 0.6, id, 0);
        }
      }
    }
    function waystone(f) {
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) for (let k = -4; k <= 0; k++) put(f.x + i, f.h + k, f.z + j, B.RUINSTONE);
      for (let k = 1; k <= 6; k++) put(f.x, f.h + k, f.z, k === 2 || k === 5 ? B.RUNESTONE : B.RUINSTONE);
      for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { put(f.x + i, f.h + 1, f.z + j, B.RUINSTONE); put(f.x + i, f.h + 6, f.z + j, B.RUINSTONE); }
      put(f.x, f.h + 7, f.z, B.CRYSTAL);
    }
    function ruin(f) {
      const door = hash(f.x, f.z, 70) % 4;
      for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) {
        const q = sqrt(i * i + j * j), x = f.x + i, z = f.z + j;
        if (q > 6) continue;
        for (let k = 1; k <= 7; k++) put(x, f.h + k, z, B.AIR);
        for (let k = -6; k < 0; k++) grow(x, f.h + k, z, B.RUINSTONE);
        put(x, f.h, z, q < 1.5 ? B.RUNESTONE : rnd(x, z, 71) < 0.24 ? B.MOSS : B.RUINSTONE);
        const gate = door === 0 ? i > 3 && abs(j) < 2 : door === 1 ? i < -3 && abs(j) < 2 : door === 2 ? j > 3 && abs(i) < 2 : j < -3 && abs(i) < 2;
        if (q > 4.7 && q <= 5.7 && !gate) { // tumbled ring wall, highest on one side
          const high = clamp(floor(2.6 + 3.4 * n2(x / 4.7 + 9, z / 4.7) + rnd(x, z, 72)), 0, 6);
          for (let k = 1; k <= high; k++) put(x, f.h + k, z, rnd3(x, k, z, 73) < 0.1 ? B.RUNESTONE : B.RUINSTONE);
        }
      }
      for (const [i, j] of [[3, 3], [-3, 3], [3, -3], [-3, -3]]) {
        const high = 1 + hash(f.x + i, f.z + j, 74) % 6;
        for (let k = 1; k <= high; k++) put(f.x + i, f.h + k, f.z + j, B.RUINSTONE);
        if (high > 3) put(f.x + i, f.h + high + 1, f.z + j, B.RUNESTONE);
      }
      put(f.x, f.h + 1, f.z, B.CHEST);
    }
    function island(s) {
      const reach = Math.ceil(s.R * 1.3) + 1, u = s.u;
      if (s.x + reach < X0 || s.x - reach > X0 + 15 || s.z + reach < Z0 || s.z - reach > Z0 + 15) return;
      for (let z = max(Z0, s.z - reach); z <= min(Z0 + 15, s.z + reach); z++) for (let x = max(X0, s.x - reach); x <= min(X0 + 15, s.x + reach); x++) {
        const d = isleRadius(s, x, z);
        if (d >= 1) continue;
        const dx = x - s.x, dz = z - s.z, a = dx * u[0] + dz * u[1], v = dz * u[0] - dx * u[1];
        const stream = (a > -0.5 && v > -0.8 && v < 1.6) || dx * dx + dz * dz < 6.5;
        const top = stream ? s.y : isleTop(s, x, z, d), bottom = s.y - floor(1 + (1 - d * d) * s.R * (0.75 + 0.5 * n2(x / 5, z / 5)));
        for (let y = bottom; y <= top; y++) {
          const k = top - y;
          put(x, y, z, k === 0 ? (stream ? B.WATER : B.GRASS) : k < 3 && y > bottom ? (stream ? B.CLAY : B.DIRT) : rnd3(x, y, z, 80) < 0.035 ? B.SUNBRASS_ORE : B.SKYSTONE);
        }
        const p = rnd(x, z, 81);
        if (d > 0.62 && p < 0.24) for (let k = 1; k < 3 + hash(x, z, 82) % 6; k++) grow(x, bottom - k, z, B.VINE);
        else if (d < 0.5 && p < 0.16) for (let k = 1; k < 2 + hash(x, z, 82) % 3; k++) grow(x, bottom - k, z, B.CRYSTAL);
        if (!stream && p > 0.72) put(x, top + 1, z, p > 0.97 ? B.BERRYBUSH : p > 0.9 ? B.BLUEBELL : p > 0.82 ? B.FERN : B.WISPGRASS);
      }
      const r = rng(s.gx, s.gz, 83), leaf = [B.CORAL_LEAVES, B.VIOLET_LEAVES, B.LEAVES][hash(s.gx, s.gz, 84) % 3];
      for (const side of [1, -1]) {
        const x = Math.round(s.x - u[1] * side * s.R * 0.5), z = Math.round(s.z + u[0] * side * s.R * 0.5), d = isleRadius(s, x, z);
        if (d < 0.8) meadowTree(x, isleTop(s, x, z, d), z, r, leaf, 0);
      }
      const cx = Math.round(s.x - u[0] * s.R * 0.5), cz = Math.round(s.z - u[1] * s.R * 0.5), d = isleRadius(s, cx, cz);
      if (d < 0.8) {
        const y = isleTop(s, cx, cz, d);
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { put(cx + i, y, cz + j, B.RUINSTONE); for (let k = 1; k < 4; k++) put(cx + i, y + k, cz + j, B.AIR); }
        put(cx, y + 1, cz, B.CHEST);
        put(cx - Math.round(u[1]) * 2, y, cz + Math.round(u[0]) * 2, B.RUNESTONE);
      }
    }
    function islandFalls(s) {
      for (const [x, z] of s.falls) {
        const lx = x - X0, lz = z - Z0;
        if (lx < 0 || lx > 15 || lz < 0 || lz > 15) continue;
        for (let y = s.y; y > 1; y--) { const i = lx + lz * 16 + y * AREA; if (!isSoft[data[i]]) break; data[i] = B.WATER; }
      }
    }
    function lair(a) {
      const F = a.y, r = rng(a.x, a.z, 90), spin = r();
      const floorA = a.biome === EMBER ? B.EMBERROCK : a.biome === FROST ? B.ICE : B.MOSS, floorB = a.biome === FROST ? B.SNOW : a.biome === EMBER ? B.DEEPSTONE : B.GRASS;
      for (let z = Z0; z < Z0 + 16; z++) for (let x = X0; x < X0 + 16; x++) {
        const q = distTo(a, x, z);
        if (q > 16.5) continue;
        put(x, F, z, (q > 14.6 && q < 15.6) || q < 1.6 || (q > 7 && q < 7.9) ? B.RUNESTONE : n2(x / 5, z / 5) > 0.05 ? floorA : floorB);
        for (let y = F + 1; y < F + 14; y++) put(x, y, z, B.AIR);
      }
      for (let i = 0; i < 9; i++) { // a ring of claws leaning over the arena, with wide gaps to walk through
        const d = dirOf(spin + i / 9), x = a.x + d[0] * 19, z = a.z + d[1] * 19, tall = 8 + r() * 5, mx = a.x + d[0] * 20, mz = a.z + d[1] * 20, ex = a.x + d[0] * 15.5, ez = a.z + d[1] * 15.5;
        const body = a.biome === EMBER ? B.EMBERROCK : a.biome === FROST ? B.ICE : B.LOG, tip = a.biome === EMBER ? B.MAGMA : a.biome === FROST ? B.CRYSTAL : B.ROSECAP;
        limb(x, F - 3, z, mx, F + tall * 0.6, mz, 2, 1.4, body); limb(mx, F + tall * 0.6, mz, ex, F + tall, ez, 1.3, 0.5, body);
        if (a.biome === EMBER) { put(Math.round(mx), F + floor(tall * 0.6) + 1, Math.round(mz), B.CHARLOG); put(Math.round(ex), Math.round(F + tall) + 1, Math.round(ez), B.LANTERN); } else put(Math.round(ex), Math.round(F + tall) + 1, Math.round(ez), tip);
        if (a.biome === GLOW) { blob(mx, F + tall * 0.6 + 1, mz, 2.4, 1.2, B.VIOLET_LEAVES, 0.4); for (let k = 1; k < 5; k++) grow(Math.round(ex), Math.round(F + tall) - k, Math.round(ez), B.VINE); }
      }
    }
    function altarGround(a) {
      const F = a.y;
      for (let z = Z0; z < Z0 + 16; z++) for (let x = X0; x < X0 + 16; x++) {
        const q = distTo(a, x, z);
        if (q > 27) continue;
        for (let y = F + 1; y < F + 20; y++) put(x, y, z, B.AIR);
        const dx = abs(x - a.x), dz = abs(z - a.z), ray = min(dx, dz) < 1 || abs(dx - dz) < 1; // eight rays of a stone sun
        let id = 0;
        if (q < 6.5) id = B.RUINSTONE; else if (q < 7.6) id = B.RUNESTONE; else if (q < 21.5 && ray) id = q > 19 ? B.RUNESTONE : B.RUINSTONE; else if (q > 21.5 && q < 23.2) id = B.RUINSTONE; else if (q > 12.4 && q < 13.6) id = B.SKYSTONE;
        if (id) put(x, F, z, id);
        if (q < 3.3) put(x, F + 1, z, q > 2.6 && dx === dz ? B.RUNESTONE : B.RUINSTONE);
      }
      for (let i = 0; i < 8; i++) { // broken colonnade
        const d = dirOf(i / 8 + 1 / 16), x = Math.round(a.x + d[0] * 25), z = Math.round(a.z + d[1] * 25), tall = i % 2 ? 11 : 4 + hash(i, 3, 91) % 5;
        for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
          for (let y = -3; y <= tall; y++) if (y < 2 || (i % 2 && y > tall - 2) || j * k === 0) put(x + j, F + y, z + k, B.RUINSTONE);
        }
        put(x, F + (i % 2 ? tall + 1 : tall), z, i % 2 ? B.CRYSTAL : B.RUNESTONE);
      }
      put(a.x, F + 2, a.z, B.ALTAR);
    }

    function menageriePath() {
      if (X0 > 70 || X0 < -86 || Z0 > 70 || Z0 < -86) return;
      for (let z = Z0; z < Z0 + 16; z++) for (let x = X0; x < X0 + 16; x++) {
        const wobble = rnd(x, z, 94), q = pathDist(x, z);
        if (q > 1.8 || (q > 1.2 && wobble < 0.45) || shopU(x, z) >= -3) continue;
        const h = heightOf(x, z);
        put(x, h, z, wobble > 0.8 ? B.MOSS : B.RUINSTONE); put(x, h + 1, z, B.AIR); put(x, h + 2, z, B.AIR);
      }
      const [ax, az, bx, bz] = pathEnds, len = sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az)), dx = (bx - ax) / len, dz = (bz - az) / len;
      for (let k = 4, side = 1; k < len; k += 6, side = -side) { // lantern posts on alternating sides
        const x = Math.round(ax + dx * k - dz * side * 2.7), z = Math.round(az + dz * k + dx * side * 2.7), h = heightOf(x, z);
        put(x, h + 1, z, B.RUINSTONE); put(x, h + 2, z, B.LANTERN);
      }
    }
    function menagerie() {
      const F = shop.y;
      if (shopDist(X0 + 7.5, Z0 + 7.5) > 14) return;
      for (let z = Z0; z < Z0 + 16; z++) for (let x = X0; x < X0 + 16; x++) {
        const u = shopU(x, z), v = shopV(x, z), av = abs(v);
        if (u < -3 || u > 31 || av > 12) continue;
        const set = (k, id) => put(x, F + k, z, id);
        for (let k = 1; k < 18; k++) set(k, B.AIR);
        if (u < 0) { if (av <= 6) set(0, B.RUINSTONE); continue; }
        if (u < 8) { // open-fronted shop pavilion under a stepped, glowing canopy
          if (av > 7) continue;
          set(0, B.HALL_FLOOR);
          const post = (u === 0 || u === 4) && av === 6;
          if (post) for (let k = 1; k < 5; k++) set(k, B.HALL_WALL);
          if (av === 6 && !post && u > 4) { set(1, B.HALL_WALL); set(2, B.HALL_GLASS); set(3, B.HALL_GLASS); set(4, B.HALL_WALL); }
          set(5, u === 0 || av === 7 || u === 4 ? B.HALL_WALL : B.PLANKS);
          if (av <= 5 && u > 0) set(6, av === 5 || u === 1 ? B.HALL_WALL : B.CRYSTAL_BRICK);
          if (av <= 2 && u > 2) set(7, av === 2 || u === 3 ? B.HALL_WALL : B.CRYSTAL_BRICK);
          if (u === 0 && av === 6) set(6, B.LANTERN);
          if (u === 1 && v >= 3 && v <= 5) set(1, B.SHOP_COUNTER);
          if (u === 5 && av >= 3 && av <= 5) { set(1, av === 4 ? B.HALL_WALL : B.CLAY); set(2, av === 4 ? B.LANTERN : v > 0 ? B.EMBERBLOOM : B.FROSTBELL); }
          if (u === 2 && v === -4) { set(1, B.MOSS); set(2, B.CORALFAN); }
          if (u === 3 && av === 4) set(4, B.LANTERN);
          continue;
        }
        if (u > 30 || av > 11) continue;
        // The hall. Floor is two deep so nothing can be dug out from inside.
        set(-1, B.HALL_FLOOR); set(0, B.HALL_FLOOR);
        const w = abs(u - 19), wallU = u === 8 || u === 30, wallV = av === 11;
        if (wallU || wallV) {
          const along = wallU ? av : w, corner = wallU && wallV, rib = corner || along === 10 || along === 5;
          for (let k = 1; k <= 10; k++) set(k, rib || k === 1 || k === 10 || (k === 6 && !(u === 8 && av < 5)) ? B.HALL_WALL : B.HALL_GLASS);
          if (u === 8 && av <= 2) for (let k = 1; k <= 4; k++) set(k, av === 2 || k === 4 ? B.HALL_WALL : B.GLASS_DOOR);
          if (corner) { set(11, B.HALL_WALL); set(12, B.CRYSTAL_BRICK); }
          continue;
        }
        set(10, av === 5 || w === 5 ? B.HALL_WALL : B.HALL_GLASS);
        if (av < 5 && w < 5) { set(10, av === 4 || w === 4 ? B.HALL_WALL : B.AIR); if (av < 4 && w < 4) set(10, B.HALL_GLASS); }
        if (av === 5 && w === 5) set(9, B.LANTERN);
        if (av === 10 && w === 10) { set(1, B.HALL_WALL); set(2, B.LANTERN); }
        const p = rnd(x, z, 95);
        if (u >= 22 && u <= 26 && v >= -7 && v <= -3) set(0, B.WATER);
        else if (av >= 6 && av <= 9 && ((u >= 11 && u <= 15) || (v > 0 && u >= 23 && u <= 27))) { // planting beds
          set(0, v > 0 ? B.GRASS : B.MOSS);
          if (p < 0.6) set(1, p < 0.12 ? B.BLUEBELL : p < 0.24 ? B.CORALFAN : p < 0.36 ? B.FERN : p < 0.46 ? B.GLOWSHROOM : B.WISPGRASS);
        }
      }
    }

    // -------------------------------------------------------------- chunk generation
    const W = 18, H = new Int16Array(W * W), BI = new Uint8Array(W * W);
    const LY = 22, latA = new Float64Array(25 * LY), latB = new Float64Array(25 * LY), latC = new Float64Array(25 * LY);

    function generate(cx, cz) {
      data = new Uint8Array(AREA * HEIGHT); X0 = cx * 16; Z0 = cz * 16;
      const x0 = X0, z0 = Z0, chunk = data;
      let top = 0;
      for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
        const c = column(x0 + i - 1, z0 + j - 1);
        H[i + j * W] = c.h; BI[i + j * W] = c.b; if (c.h > top) top = c.h;
      }
      const layers = min(LY, floor(top / 4) + 2);
      for (let k = 0; k < layers; k++) for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) {
        const q = i + j * 5 + k * 25, x = x0 + i * 4, y = k * 4, z = z0 + j * 4;
        latA[q] = fieldA(x, y, z); latB[q] = fieldB(x, y, z); latC[q] = y < 32 ? fieldC(x, y, z) : -1;
      }

      // Ground, water and caves ------------------------------------------------
      for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
        const m = lx + 1 + (lz + 1) * W, h = H[m], b = BI[m], x = x0 + lx, z = z0 + lz;
        const low = min(H[m - 1], H[m + 1], H[m - W], H[m + W]), cliff = h - low, ci = lx + lz * 16;
        const patch = n2(x / 17 + 70, z / 17), deepTop = 17 + 4 * n2(x / 31, z / 31 + 44);
        let skin = B.GRASS, soil = B.DIRT, soilDepth = 3;
        if (b === EMBER) { skin = soil = B.EMBERSAND; soilDepth = 3; if (cliff > 2) skin = soil = B.EMBERROCK; }
        else if (b === FROST) { skin = cliff <= 3 ? B.SNOW : patch > 0.1 ? B.ICE : B.STONE; soil = B.STONE; }
        else if (b === GLOW && patch > -0.05) skin = B.MOSS;
        if (h <= SEA + (patch > 0 ? 1 : 0) && b !== FROST) { skin = soil = b === EMBER ? B.EMBERSAND : h < SEA - 1 && patch < -0.12 ? B.CLAY : B.SAND; }
        else if (h < SEA) skin = soil = patch < 0 ? B.CLAY : B.SAND;
        else if (cliff > 3 && b !== EMBER && b !== FROST) { soil = B.STONE; }
        for (let y = 0; y <= h; y++) {
          const d = h - y;
          chunk[ci + y * AREA] = y === 0 || (y === 1 && rnd(x, z, 92) < 0.5) ? B.BEDROCK : d === 0 ? skin : d <= soilDepth ? soil : b === EMBER && y > 20 + patch * 4 ? B.EMBERROCK : y < deepTop ? B.DEEPSTONE : B.STONE;
        }
        for (let y = h + 1; y <= SEA; y++) chunk[ci + y * AREA] = b === FROST && y === SEA && n2(x / 21, z / 21 + 8) > -0.2 ? B.ICE : B.WATER;

        // Never cut open the side of a lake: stay below the bed of any wet neighbour.
        let limit = h < SEA ? h - 4 : 999;
        if (low < SEA) limit = min(limit, low - 2);
        const isMouth = mouth(x, z) && h > SEA, zone = crystalZone(x, z), guard = guarded(x, z);
        const i0 = lx >> 2, j0 = lz >> 2, u = (lx & 3) / 4, w = (lz & 3) / 4;
        const at = (lat, k, v) => {
          const q = i0 + j0 * 5 + k * 25;
          const f0 = lerp(lerp(lat[q], lat[q + 1], u), lerp(lat[q + 25], lat[q + 26], u), v), f1 = lerp(lerp(lat[q + 5], lat[q + 6], u), lerp(lat[q + 30], lat[q + 31], u), v);
          return lerp(f0, f1, w);
        };
        for (let y = 2; y <= h; y++) {
          if (y > limit && y <= SEA + 1) continue;
          const k = y >> 2, v = (y & 3) / 4;
          if (carves(at(latA, k, v), at(latB, k, v), y < 28 ? at(latC, k, v) : -1, y, h, isMouth, zone, guard)) chunk[ci + y * AREA] = y <= 5 ? B.MAGMA : B.AIR;
        }
      }

      // Ore veins --------------------------------------------------------------
      // Each vein stays inside its own chunk, so no neighbour ever needs to know about it.
      const r = rng(cx, cz, 100);
      const veins = (count, id, lo, hi, size) => {
        for (let n = 0; n < count; n++) {
          let x = floor(r() * 16), y = floor(lo + r() * (hi - lo)), z = floor(r() * 16);
          for (let k = 0; k < size; k++) {
            const i = x + z * 16 + y * AREA, cur = chunk[i];
            if (cur === B.STONE || cur === B.DEEPSTONE || cur === B.EMBERROCK) chunk[i] = id;
            const dir = floor(r() * 6);
            if (dir === 0) x = min(15, x + 1); else if (dir === 1) x = max(0, x - 1); else if (dir === 2) z = min(15, z + 1); else if (dir === 3) z = max(0, z - 1); else if (dir === 4) y++; else y = max(2, y - 1);
          }
        }
      };
      veins(11, B.COALROOT_ORE, 10, min(70, top), 8);
      veins(7, B.SUNBRASS_ORE, 6, 38, 6);
      veins(4, B.VOIDGLASS_ORE, 3, 19, 5);

      // Cave dressing ---------------------------------------------------------
      for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
        const x = x0 + lx, z = z0 + lz, h = H[lx + 1 + (lz + 1) * W], ci = lx + lz * 16, zone = crystalZone(x, z), mossy = n2(x / 13, z / 13 + 21) > 0.18;
        for (let y = 3; y < h - 4; y++) {
          const i = ci + y * AREA;
          if (chunk[i] !== B.AIR) continue;
          const below = chunk[i - AREA], above = chunk[i + AREA], p = rnd3(x, y, z, 101);
          if (below !== B.AIR && below !== B.MAGMA && below !== B.CRYSTAL && !isSoft[below]) {
            if (zone > 0.1 && y < 28 && p < 0.06) { for (let k = 0; k < 1 + hash(x, z, 102) % 4 && chunk[i + k * AREA] === B.AIR; k++) chunk[i + k * AREA] = B.CRYSTAL; }
            else { if (mossy) chunk[i - AREA] = B.MOSS; if (p > (mossy ? 0.93 : 0.985)) chunk[i] = B.GLOWSHROOM; }
          } else if (above !== B.AIR && above !== B.CRYSTAL && !isSoft[above]) {
            if (zone > 0.1 && y < 28 && p < 0.045) { for (let k = 0; k < 1 + hash(x, z, 103) % 4 && chunk[i - k * AREA] === B.AIR; k++) chunk[i - k * AREA] = B.CRYSTAL; }
            else if (mossy && p > 0.94) { for (let k = 0; k < 1 + hash(x, z, 104) % 3 && chunk[i - k * AREA] === B.AIR; k++) chunk[i - k * AREA] = B.VINE; }
          }
        }
      }

      // Features, always visited in world grid order -----------------------------
      const each = (cell, margin, get, fn) => {
        for (let gz = floor((z0 - margin) / cell); gz <= floor((z0 + 15 + margin) / cell); gz++) {
          for (let gx = floor((x0 - margin) / cell); gx <= floor((x0 + 15 + margin) / cell); gx++) { const f = get(gx, gz); if (f) fn(f, gx, gz); }
        }
      };
      each(BIG, 20, bigAt, (f, gx, gz) => {
        const q = rng(gx, gz, 110);
        if (f.type === 'ancient') ancientTree(f.x, f.h, f.z, q); else if (f.type === 'giantcap') glowcap(f.x, f.h, f.z, q, true); else if (f.type === 'giantcoral') coralTree(f.x, f.h, f.z, q, 1.8);
        else if (f.type === 'arch') arch(f, q); else if (f.type === 'hoodoo') hoodoos(f, q); else if (f.type === 'spires') spires(f, q); else waystone(f);
      });
      each(TREE, 10, treeAt, (f, gx, gz) => {
        const q = rng(gx, gz, 111);
        if (f.b === MEADOW) { const p = q(); meadowTree(f.x, f.h, f.z, q, p < 0.72 ? B.LEAVES : p < 0.9 ? B.VIOLET_LEAVES : B.CORAL_LEAVES, q() * 1.4); }
        else if (f.b === GLOW) glowcap(f.x, f.h, f.z, q, false); else if (f.b === CORAL) coralTree(f.x, f.h, f.z, q, 1); else if (f.b === EMBER) emberTree(f.x, f.h, f.z, q); else frostTree(f.x, f.h, f.z, q);
      });
      each(RUIN, 8, ruinAt, ruin);

      // Small plants ------------------------------------------------------------
      for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
        const m = lx + 1 + (lz + 1) * W, h = H[m], b = BI[m], i = lx + lz * 16 + (h + 1) * AREA;
        if (h < SEA || chunk[i] !== B.AIR) continue;
        const ground = chunk[i - AREA], x = x0 + lx, z = z0 + lz, p = rnd(x, z, 120), field = n2(x / 23 + 5, z / 23);
        let id = 0;
        if (h <= SEA + 1 && b !== FROST && (ground === B.SAND || ground === B.EMBERSAND || ground === B.GRASS || ground === B.MOSS) && min(H[m - 1], H[m + 1], H[m - W], H[m + W]) < SEA) { if (p < 0.38) id = B.REEDS; }
        else if (ground === B.GRASS || ground === B.MOSS) {
          if (b === MEADOW) id = p < 0.012 ? B.BERRYBUSH : p < (field > 0.2 ? 0.2 : 0.025) ? B.BLUEBELL : p < 0.3 ? B.WISPGRASS : p < 0.35 ? B.FERN : 0;
          else if (b === GLOW) id = p < 0.05 ? B.GLOWSHROOM : p < 0.17 ? B.FERN : p < 0.21 ? B.WISPGRASS : p < 0.218 ? B.BERRYBUSH : 0;
          else if (b === CORAL) id = p < 0.018 ? B.BERRYBUSH : p < (field > 0.1 ? 0.2 : 0.06) ? B.CORALFAN : p < 0.28 ? B.WISPGRASS : p < 0.3 ? B.BLUEBELL : 0;
        } else if (ground === B.EMBERSAND) id = p < (field > 0.22 ? 0.07 : 0.007) ? B.EMBERBLOOM : 0;
        else if (ground === B.SNOW) id = p < (field > 0.2 ? 0.06 : 0.008) ? B.FROSTBELL : 0;
        if (id) chunk[i] = id;
      }
      each(ISLE, 22, isleAt, island);
      for (let i = 1; i < 5; i++) {
        const a = anchors[i];
        if (a.x + 31 < x0 || a.x - 31 > x0 + 15 || a.z + 31 < z0 || a.z - 31 > z0 + 15) continue;
        if (a.kind === 'lair') lair(a); else altarGround(a);
      }
      menageriePath(); menagerie();
      each(ISLE, 22, isleAt, islandFalls);
      data = null;
      return chunk;
    }

    // -------------------------------------------------------------- spawn point
    let spawnPos = null;
    function spawn() {
      if (spawnPos) return spawnPos.slice();
      const trees = [];
      for (let gz = -9; gz <= 9; gz++) for (let gx = -9; gx <= 9; gx++) { const t = wildTree(gx, gz); if (t) trees.push(t); }
      const shopFront = shopXZ(-1, 4);
      let best = null, bestScore = -1e9;
      for (let z = -34; z <= 34; z += 2) for (let x = -34; x <= 34; x += 2) {
        const h = heightOf(x, z), q = x * x + z * z;
        if (h < SEA + 2 || q > 1156 || column(x, z).b !== MEADOW || !level(x, z, h, 1, 1) || !level(x, z, h, 3, 2) || hollowTop(x, z, h)) continue;
        const walk = sqrt((x - shopFront[0]) * (x - shopFront[0]) + (z - shopFront[1]) * (z - shopFront[1]));
        if (walk < 25 || walk > 38) continue;
        let close = 1e9, count = 0;
        for (const t of trees) { const d = (t.x - x) * (t.x - x) + (t.z - z) * (t.z - z); if (d < close) close = d; if (d < 300) count++; }
        const score = min(count, 7) * 10 - (close < 30 ? 60 : 0) - (close > 120 ? 25 : 0) - sqrt(q) * 0.4;
        if (score > bestScore) { bestScore = score; best = [x + 0.5, h + 1, z + 0.5]; }
      }
      spawnPos = best || [0.5, heightOf(0, 0) + 1, 0.5];
      return spawnPos.slice();
    }

    // -------------------------------------------------------------- treasure
    const COMMON = [['coalroot', 3, 8], ['light_bolt', 8, 20], ['berry', 3, 8], ['honeyfruit', 1, 3], ['roast_meat', 1, 3], ['lantern', 2, 4], ['feather', 2, 5], ['hide', 1, 4], ['glow_stew', 1, 2]];
    const FINE = [['sunbrass', 2, 6], ['crystal_shard', 2, 6], ['silk', 2, 4], ['emberbomb', 2, 5], ['gloam_essence', 2, 4], ['venom', 1, 3]];
    const GRAND = [['voidglass', 1, 3], ['glider', 1, 1], ['grapple', 1, 1], ['chitin', 2, 4], ['sunbow', 1, 1], ['hearth_totem', 1, 1], ['sunbrass_blade', 1, 1]];
    function chestLoot(x, y, z) {
      const r = rng(floor(x) + Math.imul(floor(y), 4099), floor(z), 130), loot = new Map();
      const take = (pool, n) => {
        for (let i = 0; i < n; i++) { const [key, lo, hi] = pool[floor(r() * pool.length)]; if (!loot.has(key)) loot.set(key, lo + floor(r() * (hi - lo + 1))); }
      };
      const sky = y > 66;
      take(COMMON, 3 + floor(r() * 2)); take(FINE, sky ? 3 : 1 + floor(r() * 2)); if (sky || r() < 0.22) take(GRAND, 1);
      if (r() < 0.88) loot.set('glint', 5 + floor(r() * 16));
      return [...loot];
    }

    return {
      seed,
      generate,
      /** y of the top solid ground block (features excluded); below GW.SEA means water covers it. */
      heightAt: (x, z) => column(floor(x), floor(z)).h,
      biomeAt: (x, z) => BIOMES[column(floor(x), floor(z)).b],
      spawn,
      /** Integer position of the ALTAR block itself. */
      altar: () => [altarA.x, altarA.y + 2, altarA.z],
      /** Feet position at the centre of each elite arena. */
      lairs: () => anchors.slice(1, 4).map((a) => ({ species: a.species, pos: [a.x + 0.5, a.y + 1, a.z + 0.5] })),
      chestLoot,
      /** The creature shop: middle counter block, nine door cells, inclusive interior air box, and where to stand. */
      menagerie: () => {
        const F = shop.y, at = (u, k, v) => { const [x, z] = shopXZ(u, v); return [x + 0, F + k, z + 0]; }, door = [];
        for (let k = 1; k <= 3; k++) for (let v = -1; v <= 1; v++) door.push(at(8, k, v));
        const a = at(9, 1, -10), b = at(29, 9, 10), front = at(-1, 1, 4);
        return {
          counter: at(1, 1, 4), door,
          hall: { min: [min(a[0], b[0]), a[1], min(a[2], b[2])], max: [max(a[0], b[0]), b[1], max(a[2], b[2])] },
          front: [front[0] + 0.5, front[1], front[2] + 0.5],
        };
      },
    };
  };
})();
