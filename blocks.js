/* GLOAMWILD: blocks, items, recipes, painted tiles and icons.
   Safe to importScripts() in a worker: only makeTiles() and itemIcon() touch the DOM. */
(() => {
  'use strict';
  const GW = window.GW = window.GW || {};
  const TS = 32; // tile size in pixels

  // ---------------------------------------------------------------- helpers
  const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
  const asRGB = (c) => (typeof c === 'string' ? hex(c) : c);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const smooth = (t) => t * t * (3 - 2 * t);
  const mod = (v, n) => ((v % n) + n) % n;

  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function lattice(x, y, seed) {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  /** Colour ramp through evenly spaced stops. */
  function ramp(stops, t) {
    const p = clamp(t, 0, 1) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(p));
    return mix(asRGB(stops[i]), asRGB(stops[i + 1]), p - i);
  }

  // ---------------------------------------------------------------- tile painter
  // A tiny software brush. Everything wraps around the tile edges by default, so all tiles repeat seamlessly.
  class Painter {
    constructor(seed) {
      this.rgb = new Float32Array(TS * TS * 3);
      this.alpha = new Uint8Array(TS * TS).fill(1);
      this.seed = seed;
      this.rand = rng(seed * 7919 + 13);
      this.wrap = true;
    }
    range(a, b) { return a + (b - a) * this.rand(); }
    pick(list) { return list[Math.floor(this.rand() * list.length)]; }
    clear() { this.alpha.fill(0); return this; }

    /** Tileable value noise; `cells` = whole number of lattice cells across the tile. */
    noise(x, y, cellsX, cellsY = cellsX, salt = 0) {
      const u = (x / TS) * cellsX, v = (y / TS) * cellsY;
      const x0 = Math.floor(u), y0 = Math.floor(v);
      const fx = smooth(u - x0), fy = smooth(v - y0), s = this.seed * 31 + salt;
      const at = (i, j) => lattice(mod(i, cellsX), mod(j, cellsY), s);
      const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    }
    fbm(x, y, cells, salt = 0) {
      return this.noise(x, y, cells, cells, salt) * 0.6 + this.noise(x, y, cells * 2, cells * 2, salt + 1) * 0.28
        + this.noise(x, y, cells * 4, cells * 4, salt + 2) * 0.12;
    }
    fill(fn) {
      for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
        const c = asRGB(typeof fn === 'function' ? fn(x, y) : fn), i = (y * TS + x) * 3;
        this.rgb[i] = c[0]; this.rgb[i + 1] = c[1]; this.rgb[i + 2] = c[2];
        this.alpha[y * TS + x] = 1;
      }
      return this;
    }
    px(x, y, colour, a = 1) {
      x = Math.floor(x); y = Math.floor(y);
      if (this.wrap) { x = mod(x, TS); y = mod(y, TS); } else if (x < 0 || y < 0 || x >= TS || y >= TS) return;
      const p = y * TS + x, i = p * 3, c = asRGB(colour);
      if (!this.alpha[p]) { if (a < 0.45) return; a = 1; this.alpha[p] = 1; }
      this.rgb[i] += (c[0] - this.rgb[i]) * a;
      this.rgb[i + 1] += (c[1] - this.rgb[i + 1]) * a;
      this.rgb[i + 2] += (c[2] - this.rgb[i + 2]) * a;
    }
    /** Anti-aliased ellipse. soft=0 crisp .. 1 airbrushed. */
    blob(cx, cy, rx, ry, colour, a = 1, soft = 0) {
      const c = asRGB(colour), ex = Math.ceil(rx + 1), ey = Math.ceil(ry + 1);
      for (let y = Math.floor(cy) - ey; y <= Math.floor(cy) + ey; y++) {
        for (let x = Math.floor(cx) - ex; x <= Math.floor(cx) + ex; x++) {
          const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry, d = Math.sqrt(dx * dx + dy * dy);
          const crisp = clamp((1 - d) * Math.min(rx, ry) + 0.5, 0, 1);
          const cover = soft ? crisp * (1 - soft + soft * Math.max(0, 1 - d)) : crisp;
          if (cover > 0.02) this.px(x, y, c, cover * a);
        }
      }
      return this;
    }
    /** Tapering brush stroke from A to B, colour shifting along its length. */
    stroke(x0, y0, x1, y1, w0, w1, c0, c1 = c0, a = 1, bend = 0) {
      const from = asRGB(c0), to = asRGB(c1), len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const nx = -(y1 - y0) / len, ny = (x1 - x0) / len, steps = Math.ceil(len * 1.6);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps, b = Math.sin(t * Math.PI) * bend, r = Math.max(0.42, (w0 + (w1 - w0) * t) / 2);
        this.blob(x0 + (x1 - x0) * t + nx * b, y0 + (y1 - y0) * t + ny * b, r, r, mix(from, to, t), a);
      }
      return this;
    }
    hole(cx, cy, r) {
      for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) < r) this.alpha[mod(y, TS) * TS + mod(x, TS)] = 0;
      }
    }
    /** Toroidal Voronoi: calls fn(x, y, edgeDistance, cellIndex, dx, dy) for every pixel. */
    cells(points, fn) {
      const wrapDelta = (d) => (d > TS / 2 ? d - TS : d < -TS / 2 ? d + TS : d);
      for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
        let d1 = 1e9, d2 = 1e9, id = 0, bx = 0, by = 0;
        for (let i = 0; i < points.length; i++) {
          const dx = wrapDelta(x + 0.5 - points[i][0]), dy = wrapDelta(y + 0.5 - points[i][1]);
          const d = Math.hypot(dx, dy);
          if (d < d1) { d2 = d1; d1 = d; id = i; bx = dx; by = dy; } else if (d < d2) d2 = d;
        }
        fn(x, y, d2 - d1, id, bx, by);
      }
      return this;
    }
    scatter(n) {
      // Best-candidate points give evenly spread, natural looking cells.
      const pts = [];
      for (let i = 0; i < n; i++) {
        let best = null, bestD = -1;
        for (let k = 0; k < 8; k++) {
          const p = [this.rand() * TS, this.rand() * TS];
          let d = 1e9;
          for (const q of pts) {
            const dx = Math.abs(p[0] - q[0]), dy = Math.abs(p[1] - q[1]);
            d = Math.min(d, Math.hypot(Math.min(dx, TS - dx), Math.min(dy, TS - dy)));
          }
          if (d > bestD) { bestD = d; best = p; }
        }
        pts.push(best);
      }
      return pts;
    }
    toCanvas() {
      const cv = document.createElement('canvas');
      cv.width = cv.height = TS;
      const ctx = cv.getContext('2d'), img = ctx.createImageData(TS, TS);
      for (let p = 0; p < TS * TS; p++) {
        for (let k = 0; k < 3; k++) img.data[p * 4 + k] = Math.round(clamp(this.rgb[p * 3 + k], 0, 255));
        img.data[p * 4 + 3] = this.alpha[p] ? 255 : 0;
      }
      ctx.putImageData(img, 0, 0);
      return cv;
    }
  }

  // ---------------------------------------------------------------- shared painting recipes
  const paintFacets = (p, count, colours, seam, light = 26, seamWidth = 0.9) => {
    const pts = p.scatter(count), tone = pts.map(() => p.rand());
    p.cells(pts, (x, y, edge, id, dx, dy) => {
      let c = ramp(colours, tone[id] * 0.65 + p.fbm(x, y, 3) * 0.35);
      const l = (-dx * 0.55 - dy * 0.85) / 7 * light;
      c = [c[0] + l, c[1] + l, c[2] + l * 1.1];
      if (edge < seamWidth) c = mix(c, asRGB(seam), 0.75);
      else if (edge < seamWidth + 1.1 && dx + dy < 0) c = mix(c, [255, 255, 255], 0.14);
      p.rgb.set(c, (y * TS + x) * 3);
    });
  };
  const paintStone = (p) => {
    paintFacets(p, 8, ['#606a92', '#7280a6', '#8291b0'], '#4a5078', 17, 0.7);
    for (let i = 0; i < 9; i++) p.stroke(p.range(0, 32), p.range(0, 32), p.range(0, 32), p.range(0, 32), 1, 0.6, '#9aabc6', '#7280a6', 0.13, 3);
    for (let i = 0; i < 5; i++) p.blob(p.range(0, 32), p.range(0, 32), p.range(1, 2.6), p.range(0.8, 1.6), '#6fb5a8', 0.4, 0.5);
  };
  const paintDeep = (p) => {
    paintFacets(p, 9, ['#2a2750', '#363263', '#443d76'], '#1b1838', 15, 0.8);
    for (let i = 0; i < 4; i++) p.stroke(p.range(0, 32), p.range(0, 32), p.range(0, 32), p.range(0, 32), 0.9, 0.6, '#7a4a94', '#443d76', 0.3, 4);
  };
  const paintDirt = (p) => {
    p.fill((x, y) => ramp(['#5d3a4c', '#744a55', '#8c5f5e'], p.fbm(x, y, 3) * 1.15 - 0.05));
    for (let i = 0; i < 16; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.stroke(x, y, x + p.range(3, 8), y + p.range(-2, 2), 1.5, 0.7, '#9b6c65', '#7d5058', 0.45, 1); }
    for (let i = 0; i < 7; i++) {
      const x = p.range(0, 32), y = p.range(0, 32), r = p.range(1, 2);
      p.blob(x, y + 0.6, r * 1.3, r, '#4a2c40', 0.8); p.blob(x, y, r * 1.2, r * 0.85, '#c29a7d', 0.9); p.blob(x - 0.4, y - 0.4, r * 0.5, r * 0.4, '#e6c5a0', 0.8);
    }
  };
  const paintRipples = (p, stops, waves, glint) => {
    p.fill((x, y) => {
      const bend = p.noise(x, y, 2) * 7 + p.noise(x, y, 4, 4, 5) * 2;
      const w = (Math.sin(((y * waves) / TS + bend / 9) * Math.PI * 2) + 1) / 2;
      return ramp(stops, w * w * 0.7 + p.fbm(x, y, 4, 9) * 0.35);
    });
    for (let i = 0; i < 12; i++) p.px(p.range(0, 32), p.range(0, 32), glint, 0.75);
  };
  const paintBark = (p, stops, light, spots) => {
    p.fill((x, y) => ramp(stops, p.noise(x, y, 8, 2) * 0.65 + p.noise(x, y, 16, 3, 4) * 0.35));
    for (let i = 0; i < 9; i++) {
      const x = i * 3.6 + p.range(-1, 1), y = p.range(0, 32), l = p.range(9, 20), b = p.range(-2, 2);
      p.stroke(x, y, x + p.range(-1, 1), y + l, 1.8, 0.7, stops[0], stops[0], 0.75, b);
      p.stroke(x + 1.3, y, x + 1.3, y + l * 0.8, 0.9, 0.5, light, light, 0.5, b);
    }
    if (spots) for (let i = 0; i < 5; i++) p.blob(p.range(0, 32), p.range(0, 32), p.range(1, 2.2), p.range(0.8, 1.5), spots, 0.65, 0.3);
  };
  const paintRings = (p, bark, a, b) => {
    p.fill((x, y) => {
      const dx = x - 15.5, dy = y - 15.5, ang = Math.atan2(dy, dx);
      const d = Math.hypot(dx, dy) + Math.sin(ang * 3 + 1) * 0.8 + Math.sin(ang * 5) * 0.4;
      if (Math.max(Math.abs(dx), Math.abs(dy)) > 13.6 + Math.sin(ang * 9) * 0.6) return ramp([bark, a], p.noise(x, y, 8) * 0.3);
      return mix(asRGB(a), asRGB(b), (Math.sin(d * 1.55) + 1) / 2 * 0.75 + d / 80);
    });
    p.stroke(16, 16, 23, 10, 0.8, 0.5, bark, a, 0.6); p.stroke(15, 17, 9, 24, 0.8, 0.5, bark, a, 0.6);
  };
  const paintLeaves = (p, dark, mid, light, tip, shape = 'round') => {
    p.fill((x, y) => ramp([dark, mid], p.fbm(x, y, 4) * 0.8));
    const holes = p.scatter(11);
    for (const [x, y] of holes) p.hole(x, y, p.range(1.4, 2.6));
    for (let i = 0; i < 46; i++) {
      const x = p.range(0, 32), y = p.range(0, 32), t = i / 46, c = ramp([dark, mid, light], t), a = p.range(0.4, 2.7);
      if (shape === 'needle') {
        for (let k = -1; k <= 1; k++) p.stroke(x, y, x + Math.cos(a + k * 0.5) * 4.5, y + Math.sin(a + k * 0.5) * 4.5, 1.2, 0.5, c, light, 0.9);
      } else if (shape === 'fan') {
        for (let k = -2; k <= 2; k++) p.stroke(x, y, x + Math.sin(k * 0.45) * 4, y - Math.cos(k * 0.45) * 4, 1, 1.4, c, mix(asRGB(c), asRGB(light), 0.5), 0.9);
      } else {
        const l = p.range(2.5, 4);
        p.stroke(x, y, x + Math.cos(a) * l, y + Math.sin(a) * l, 2.7, 0.7, c, mix(asRGB(c), asRGB(light), 0.45), 0.95);
      }
    }
    for (let i = 0; i < 9; i++) p.blob(p.range(0, 32), p.range(0, 32), 0.8, 0.8, tip, 0.9);
    for (let i = 0; i < 7; i++) p.hole(holes[i][0], holes[i][1], 1.6);
  };
  const paintCapTop = (p, dark, mid, light, spot) => {
    p.fill((x, y) => ramp([dark, mid, light], p.fbm(x, y, 2) * 1.1 - 0.05));
    for (let i = 0; i < 10; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.stroke(x, y, x + p.range(5, 11), y + p.range(-4, 4), 1.4, 0.6, light, mid, 0.3, 2); }
    p.scatter(7).forEach(([x, y], i) => {
      const r = 1.2 + (i % 3) * 0.75;
      p.blob(x, y, r + 2, r + 1.8, light, 0.55, 0.8); p.blob(x, y, r, r * 0.9, spot, 1); p.blob(x - r * 0.3, y - r * 0.3, r * 0.4, r * 0.35, '#ffffff', 0.8);
    });
  };
  const paintGills = (p, dark, light) => p.fill((x, y) => {
    const w = (Math.sin((x / TS) * Math.PI * 16 + Math.sin((y / TS) * Math.PI * 2) * 1.2) + 1) / 2;
    return ramp([dark, light], w * 0.8 + p.noise(x, y, 4) * 0.25);
  });
  const paintRuin = (p) => {
    p.fill((x, y) => ramp(['#8d8399', '#a99bab', '#c4b4b8'], p.fbm(x, y, 3) * 1.1));
    // Two interlocking slabs with a carved wave between them.
    for (let x = 0; x < 32; x++) {
      const y = 15.5 + Math.sin((x / TS) * Math.PI * 2) * 2.5;
      p.px(x, y, '#5f5674', 0.9); p.px(x, y + 1, '#d9cac6', 0.6); p.px(x, 31, '#5f5674', 0.8); p.px(x, 0, '#d9cac6', 0.5);
    }
    for (let y = 0; y < 15; y++) { p.px(6, y, '#5f5674', 0.75); p.px(7, y, '#d9cac6', 0.4); }
    for (let y = 17; y < 31; y++) { p.px(22, y, '#5f5674', 0.75); p.px(23, y, '#d9cac6', 0.4); }
    for (let i = 0; i < 7; i++) p.blob(p.range(0, 32), p.range(0, 32), p.range(1.4, 3.4), p.range(0.8, 1.6), p.pick(['#5da88e', '#7cc2a0']), 0.55, 0.5);
  };
  const paintBoards = (p) => {
    const tones = [0.2, 0.75, 0.45];
    p.fill((x, y) => {
      const wob = Math.sin((x / TS) * Math.PI * 2) * 1.1, b = mod(Math.floor((y + wob) / 10.67), 3);
      const grain = Math.sin((y + wob) * 1.9 + p.noise(x, y, 4, 4) * 5) * 0.12;
      const inBoard = mod(y + wob, 10.67);
      const c = ramp(['#a8655a', '#c98668', '#dfa57c'], tones[b] + grain + p.noise(x, y, 2, 8, 3) * 0.2);
      if (inBoard < 1) return '#6a3a48';
      return inBoard < 2.1 ? mix(c, [255, 228, 190], 0.35) : c;
    });
    for (const [x, y] of [[5, 6], [21, 17], [11, 27]]) { p.blob(x, y, 1.5, 1.5, '#6a3a48'); p.blob(x - 0.2, y - 0.3, 0.9, 0.9, '#f0c48e'); }
  };
  const oreOn = (base, dark, mid, light, veins) => (p) => {
    base(p);
    for (let i = 0; i < veins; i++) {
      let x = p.range(2, 30), y = p.range(2, 30), a = p.range(0, 6.28);
      for (let k = 0; k < 3; k++) {
        const nx = x + Math.cos(a) * p.range(4, 7), ny = y + Math.sin(a) * p.range(4, 7);
        p.stroke(x, y, nx, ny, 3.8 - k * 0.7, 3 - k * 0.7, dark); p.stroke(x, y, nx, ny, 2.3 - k * 0.4, 1.7 - k * 0.4, mid, mid);
        p.stroke(x - 0.4, y - 0.6, nx - 0.4, ny - 0.6, 0.9, 0.6, light, mid, 0.9);
        x = nx; y = ny; a += p.range(-1, 1);
      }
    }
  };
  const abs2 = (v) => Math.abs(v - 15.5);
  const star = (p, x, y, c) => { p.px(x, y, '#ffffff'); for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) p.px(x + i, y + j, c, 0.8); };
  const plant = (fn) => (p) => { p.clear(); p.wrap = false; fn(p); };

  // ---------------------------------------------------------------- tiles
  const tileDefs = [];
  const T = GW.tileIndex = {};
  function tile(name, glow, paint) { T[name] = tileDefs.length; tileDefs.push({ name, glow, paint }); }

  tile('grass_top', 0, (p) => {
    p.fill((x, y) => ramp(['#2a8f76', '#3dad87', '#58c79a'], p.fbm(x, y, 3) * 1.1));
    for (let i = 0; i < 74; i++) {
      const x = p.range(0, 32), y = p.range(0, 32), t = i / 74, h = p.range(3.5, 7), lean = p.range(-2.2, 2.2);
      p.stroke(x, y, x + lean, y - h, 1.7, 0.5, ramp(['#23806c', '#3aa884'], t), ramp(['#3aa884', '#8aeebd'], t * p.range(0.6, 1)), 0.75, lean * 0.4);
    }
    for (let i = 0; i < 4; i++) p.blob(p.range(0, 32), p.range(0, 32), 0.8, 0.8, '#d8f7b4', 0.85);
  });
  tile('grass_side', 0, (p) => {
    paintDirt(p);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 32; x++) p.px(x, y, ramp(['#58c79a', '#2f9c7c'], y / 6 + p.noise(x, y, 8) * 0.3));
    for (let i = 0; i < 34; i++) { // a fringe of blades hanging over the edge
      const x = (i * 32) / 34, l = p.range(5, 13), lean = p.range(-1.6, 1.6);
      for (let k = 2; k < l; k++) p.blob(x + (lean * k) / l, k, Math.max(0.5, 1.2 * (1 - k / l)), 0.7, ramp(['#66d6a4', '#2f9c7c', '#1d6d62'], k / l + (i % 3) * 0.1));
    }
  });
  tile('dirt', 0, paintDirt);
  tile('stone', 0, paintStone);
  tile('deepstone', 0, paintDeep);
  tile('sand', 0, (p) => paintRipples(p, ['#d8bb9a', '#ecd6b2', '#fbeed0'], 4, '#ffffff'));
  tile('embersand', 0, (p) => paintRipples(p, ['#c0623f', '#df8750', '#f7b272'], 3, '#ffe4a0'));
  tile('emberrock', 0, (p) => {
    p.fill((x, y) => {
      const band = y + Math.sin((x / TS) * Math.PI * 2) * 1.6 + p.noise(x, y, 4) * 2.4;
      return ramp(['#8a3548', '#b54f49', '#d97a52', '#a8434a', '#8a3548'], mod(band, 32) / 32 + (p.noise(x, y, 2, 16, 3) - 0.5) * 0.22);
    });
    for (const y of [7, 15, 24]) for (let x = 0; x < 32; x++) { const yy = y + Math.sin((x / TS) * Math.PI * 2 + y) * 1.5; p.px(x, yy, '#6d2740', 0.6); p.px(x, yy + 1, '#f3a06c', 0.45); }
  });
  tile('snow', 0, (p) => {
    p.fill((x, y) => ramp(['#c3cff0', '#e2eafb', '#fbfdff'], p.fbm(x, y, 2) * 1.5 - 0.12));
    for (let i = 0; i < 7; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.stroke(x, y, x + p.range(8, 15), y + p.range(-1, 1), 1.7, 0.7, '#b4bfe8', '#e2eafb', 0.35, 2); }
    for (let i = 0; i < 4; i++) star(p, p.range(0, 32), p.range(0, 32), '#d6f3ff');
  });
  tile('snow_side', 0, (p) => {
    paintStone(p);
    for (let x = 0; x < 32; x++) {
      const l = 8 + Math.sin((x / TS) * Math.PI * 4) * 2.4 + Math.sin((x / TS) * Math.PI * 10 + 1) * 1.6;
      for (let y = 0; y < l; y++) p.px(x, y, ramp(['#ffffff', '#dce6fb', '#a9b7e4'], y / l));
    }
  });
  tile('ice', 0.12, (p) => {
    p.fill((x, y) => ramp(['#58b4dc', '#86d3ec', '#b6edf5'], p.fbm(x, y, 2) * 1.2));
    for (let i = 0; i < 5; i++) {
      const x = p.range(0, 32), y = p.range(0, 32), a = p.range(0.4, 1.1);
      p.stroke(x, y, x + Math.cos(a) * 17, y + Math.sin(a) * 17, 1.3, 0.5, '#f4feff', '#b6edf5', 0.75, 2);
      p.stroke(x + 5, y + 5, x + 12, y + 2, 0.8, 0.5, '#e4fbff', '#b6edf5', 0.6);
    }
  });
  tile('clay', 0, (p) => {
    p.fill((x, y) => ramp(['#8d78ae', '#a992c2', '#c5afd4'], (Math.sin((y / TS) * Math.PI * 4 + p.noise(x, y, 2) * 6) + 1) * 0.38 + p.fbm(x, y, 4, 3) * 0.25));
    for (let i = 0; i < 6; i++) p.blob(p.range(0, 32), p.range(0, 32), 2.4, 1, '#d9c6e2', 0.5, 0.4);
  });
  tile('water', 0.06, (p) => {
    p.fill((x, y) => ramp(['#1b7f9f', '#259db0', '#3bbcc0'], p.fbm(x, y, 2) * 1.15));
    p.cells(p.scatter(8), (x, y, edge) => { if (edge < 1.7) p.px(x, y, '#a5f2e4', 0.5 * (1 - edge / 1.7)); });
  });
  tile('magma', 1, (p) => {
    p.cells(p.scatter(8), (x, y, edge, id) => {
      const heat = clamp(1 - edge / 6.5, 0, 1);
      p.rgb.set(ramp(['#4a1630', '#8c2230', '#ee5a24', '#ffb23c', '#fff0a0'], heat * heat * 0.95 + (id % 3) * 0.04 + p.noise(x, y, 6) * 0.08), (y * TS + x) * 3);
    });
  });
  tile('log', 0, (p) => paintBark(p, ['#4b2f4c', '#6f4658', '#8d6062'], '#b98a76', '#5eb79a'));
  tile('log_top', 0, (p) => paintRings(p, '#5a3950', '#d9a27a', '#b87762'));
  tile('leaves', 0, (p) => paintLeaves(p, '#17695f', '#2c9b78', '#6ddf9f', '#c9f7a8'));
  tile('coral_leaves', 0.08, (p) => paintLeaves(p, '#b23a62', '#ec6b74', '#ffab92', '#fff0c8', 'fan'));
  tile('violet_leaves', 0.08, (p) => paintLeaves(p, '#54308f', '#8451c6', '#c391f2', '#ffd6fa', 'fan'));
  tile('ember_leaves', 0.1, (p) => paintLeaves(p, '#8f2c30', '#dc5b2e', '#ffae4a', '#fff09a'));
  tile('frostleaves', 0.08, (p) => paintLeaves(p, '#3f69ab', '#6da6d6', '#c4ecfa', '#ffffff', 'needle'));
  tile('stem', 0.1, (p) => {
    p.fill((x, y) => ramp(['#b9b2c9', '#dcd4da', '#f8efdf'], p.noise(x, y, 8, 1) * 0.7 + p.noise(x, y, 16, 2, 4) * 0.35));
    for (let i = 0; i < 9; i++) { const x = i * 3.6; p.stroke(x, p.range(0, 32), x + p.range(-1, 1), p.range(32, 50), 0.9, 0.5, '#8f8ab4', '#c4bbd0', 0.45, 1); }
    for (let i = 0; i < 6; i++) p.blob(p.range(0, 32), p.range(0, 32), 0.9, 1.3, '#6ce6d6', 0.75);
  });
  tile('stem_top', 0.1, (p) => paintRings(p, '#b9b2c9', '#f8efdf', '#cfc6d8'));
  tile('glowcap', 0.9, (p) => paintCapTop(p, '#0c6d86', '#17a0a6', '#40d6c4', '#d2fff0'));
  tile('glowcap_gills', 0.8, (p) => paintGills(p, '#148a98', '#9ff8e2'));
  tile('rosecap', 0.9, (p) => paintCapTop(p, '#7a2690', '#bb3fae', '#f277c4', '#ffe6f4'));
  tile('rosecap_gills', 0.8, (p) => paintGills(p, '#8f319f', '#ffb4e4'));
  tile('frostlog', 0, (p) => paintBark(p, ['#5c6796', '#93a3c8', '#ccd9ec'], '#f2fbff', '#8ce4f0'));
  tile('frostlog_top', 0, (p) => paintRings(p, '#6a76a6', '#dfe8f5', '#a3b4d8'));
  tile('coralwood', 0, (p) => paintBark(p, ['#a34468', '#d2707c', '#eb9c8f'], '#ffd0b0', '#fff0d8'));
  tile('coralwood_top', 0, (p) => paintRings(p, '#a34468', '#ffd3b6', '#e58d86'));
  tile('charlog', 0.35, (p) => {
    paintBark(p, ['#1f1830', '#352640', '#4d3448'], '#6b4a58');
    for (let i = 0; i < 4; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.stroke(x, y, x + p.range(-2, 2), y + p.range(5, 10), 1.3, 0.5, '#ff9a3c', '#c8402c', 0.95, 1.5); }
  });
  tile('charlog_top', 0.2, (p) => paintRings(p, '#251c36', '#8a4a40', '#43303f'));
  tile('planks', 0, paintBoards);
  tile('stonebrick', 0, (p) => {
    // Fitted hexagonal stones rather than rows of bricks.
    const pts = [[8, 8], [24, 8], [0, 24], [16, 24]], tone = [0.2, 0.8, 0.6, 0.35];
    p.cells(pts, (x, y, edge, id, dx, dy) => {
      let c = ramp(['#67739b', '#8795b6', '#a3b0c8'], tone[id] * 0.6 + p.fbm(x, y, 4) * 0.4);
      const l = (-dx - dy * 1.5) * 1.7; c = [c[0] + l, c[1] + l, c[2] + l];
      if (edge < 1.5) c = asRGB('#444a72'); else if (edge < 3.2 && dx + dy < 0) c = mix(c, [235, 245, 255], 0.35);
      p.rgb.set(c, (y * TS + x) * 3);
    });
  });
  tile('glass', 0.25, (p) => {
    p.clear();
    for (let i = 0; i < 32; i++) for (const e of [0, 31]) { p.px(i, e, i % 8 < 4 ? '#e7c069' : '#c79848'); p.px(e, i, i % 8 < 4 ? '#e7c069' : '#c79848'); }
    p.wrap = false;
    for (const [x, y] of [[1, 1], [30, 1], [1, 30], [30, 30]]) p.blob(x + 0.5, y + 0.5, 2.6, 2.6, '#f7dc92');
    p.stroke(6, 14, 14, 6, 1.6, 1, '#e8ffff', '#b6f0f4'); p.stroke(7, 19, 19, 7, 1, 1, '#c9f7fa'); p.stroke(20, 27, 27, 20, 1.4, 1, '#d8fbff');
  });
  tile('lantern', 1, (p) => {
    p.fill((x, y) => ramp(['#fffbd8', '#ffdf86', '#ffae48', '#e9742e'], Math.hypot(x - 15.5, y - 16) / 19));
    p.wrap = false;
    p.stroke(16, 24, 16, 8, 7, 1, '#ffffff', '#fff3b0', 0.8, 1.5);
    for (const x of [1, 10.5, 21.5, 31]) p.stroke(x, 0, x, 32, 1.9, 1.9, '#6d4636', '#54334a', 1, x === 10.5 ? 2.5 : x === 21.5 ? -2.5 : 0);
    for (const y of [1.2, 30.8]) { p.stroke(0, y, 32, y, 3.4, 3.4, '#5f3c42'); p.stroke(0, y - 0.6, 32, y - 0.6, 1, 1, '#d8a456'); }
  });
  tile('lantern_top', 0.3, (p) => {
    p.fill('#5f3c42'); p.wrap = false;
    p.blob(16, 16, 13, 13, '#8a5a48'); p.blob(16, 16, 10, 10, '#d8a456'); p.blob(16, 16, 7, 7, '#5f3c42'); p.blob(16, 16, 5, 5, '#ffd774');
    for (const [x, y] of [[3, 3], [29, 3], [3, 29], [29, 29]]) p.blob(x, y, 1.6, 1.6, '#d8a456');
  });
  tile('workbench_top', 0, (p) => {
    paintBoards(p); p.wrap = false;
    for (let i = 0; i < 32; i++) for (const e of [0, 1, 30, 31]) { p.px(i, e, '#3f7f80'); p.px(e, i, '#3f7f80'); }
    p.blob(11, 12, 5.6, 5.6, '#7a4350'); p.blob(11, 12, 4.6, 4.6, '#d9a27a'); p.stroke(11, 12, 14.5, 9.5, 1, 0.6, '#5b2f46'); p.stroke(11, 12, 9, 8.6, 1, 0.6, '#5b2f46');
    p.stroke(17, 26, 27, 14, 2.2, 2.2, '#5b2f46', '#7b4a52'); p.stroke(24, 11, 29, 17, 3.4, 2.4, '#f0c45c', '#b9803c');
  });
  tile('workbench_side', 0, (p) => {
    paintBoards(p); p.wrap = false;
    for (let i = 0; i < 32; i++) { for (let k = 0; k < 5; k++) p.px(i, k, k === 4 ? '#275a63' : '#4b9490'); for (const e of [0, 1, 30, 31]) p.px(e, i, '#6a3a48'); }
    for (const y of [9, 20]) {
      for (let x = 5; x < 27; x++) for (let k = 0; k < 9; k++) p.px(x, y + k, k === 0 || k === 8 || x === 5 || x === 26 ? '#5b2f46' : ramp(['#e2ad83', '#b97161'], k / 9));
      p.blob(16, y + 4.5, 2.4, 1.6, '#5b2f46'); p.blob(16, y + 4, 1.9, 1.2, '#f7d06a');
    }
  });
  const chestShell = (p) => {
    p.fill((x, y) => ramp(['#1f5a68', '#2f7f86', '#49a49c'], 1 - y / 40 + (p.noise(x, y, 3, 10) - 0.6) * 0.4)); p.wrap = false;
    for (const x of [2, 29]) { p.stroke(x, 0, x, 32, 4, 4, '#a8703a'); p.stroke(x - 0.7, 0, x - 0.7, 32, 1.2, 1.2, '#f4cb70'); }
  };
  tile('chest_side', 0, (p) => {
    chestShell(p);
    for (const y of [1.5, 30.5]) { p.stroke(0, y, 32, y, 3, 3, '#a8703a'); p.stroke(0, y - 0.5, 32, y - 0.5, 1, 1, '#f4cb70'); }
    p.stroke(4, 12, 28, 12, 1.6, 1.6, '#143d4c');
    p.blob(16, 14, 5, 5.4, '#8a5530'); p.blob(16, 13.6, 4.2, 4.6, '#f0c262'); p.blob(16, 12.8, 1.4, 1.4, '#4a2438'); p.stroke(16, 13, 16, 16.4, 1.2, 1.2, '#4a2438');
    p.stroke(7, 25, 12, 21, 1, 0.6, '#8ce0cf', '#49a49c'); p.stroke(25, 25, 20, 21, 1, 0.6, '#8ce0cf', '#49a49c');
  });
  tile('chest_top', 0, (p) => { chestShell(p); p.blob(16, 16, 7, 7, '#a8703a'); p.blob(16, 16, 5.8, 5.8, '#256672'); p.blob(18, 15, 4, 4, '#f4cb70'); p.blob(19.6, 14.2, 3.5, 3.5, '#256672'); });
  tile('bed_top', 0, (p) => {
    p.fill((x, y) => ((Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? ramp(['#6b4bb0', '#8a68cc'], p.noise(x, y, 4)) : ramp(['#4d3990', '#6650ac'], p.noise(x, y, 4)))); p.wrap = false;
    for (let i = 0; i <= 32; i += 8) { for (let k = 0; k < 32; k += 3) { p.px(i, k, '#d9c4f4', 0.8); p.px(k, i, '#d9c4f4', 0.8); } }
    p.blob(16, 6, 13, 5, '#5c4a86'); p.blob(16, 5, 12.4, 4.6, '#fbeedd'); p.blob(13, 4, 7, 2, '#ffffff', 0.7);
    p.blob(17, 21, 5.4, 5.4, '#ffe08a'); p.blob(19.4, 19.6, 4.6, 4.6, '#5b439c');
  });
  tile('bed_side', 0, (p) => {
    p.fill((x, y) => (y < 14 ? ramp(['#8a68cc', '#503b94'], y / 14) : ramp(['#b7785f', '#7a4752'], (y - 14) / 20 + p.noise(x, y, 2, 8) * 0.2)));
    for (let x = 0; x < 32; x++) { p.px(x, 14, '#3a285c'); p.px(x, 13 - (x % 4 < 2 ? 1 : 0), '#ffe08a'); }
  });
  tile('totem_side', 0.95, (p) => {
    paintBark(p, ['#5b3550', '#87545a', '#aa7566'], '#d9a27a'); p.wrap = false;
    for (const y of [1.5, 30.5]) { p.stroke(0, y, 32, y, 3.2, 3.2, '#3b2348'); p.stroke(0, y, 32, y, 1, 1, '#f0c262'); }
    p.blob(16, 15, 11, 10, '#3b2348'); p.stroke(16, 25, 16, 5, 13, 2, '#ff8a34', '#ffd45e'); p.stroke(16, 24, 16, 11, 7, 1.5, '#fff2b0', '#ffe27c');
    p.blob(12.5, 17, 1.3, 1.8, '#5b2036'); p.blob(19.5, 17, 1.3, 1.8, '#5b2036'); p.stroke(13.5, 21, 18.5, 21, 1, 1, '#5b2036', '#5b2036', 1, 1.2);
  });
  tile('totem_top', 1, (p) => { p.fill((x, y) => ramp(['#fff6c4', '#ffc04c', '#f0702c', '#4a2a4c', '#5b3550'], Math.hypot(x - 15.5, y - 15.5) / 17)); });
  tile('sunbrass_ore', 0.4, (p) => { oreOn(paintStone, '#6b4038', '#d99a34', '#ffeb9a', 4)(p); for (let i = 0; i < 4; i++) star(p, p.range(0, 32), p.range(0, 32), '#ffe27c'); });
  tile('voidglass_ore', 0.55, (p) => {
    paintDeep(p);
    p.scatter(5).forEach(([x, y], i) => {
      const a = p.range(-0.5, 0.5), l = 4 + (i % 3) * 1.4, dx = Math.sin(a) * l, dy = -Math.cos(a) * l;
      p.stroke(x - dx, y - dy, x + dx, y + dy, 5.6, 1.6, '#120a26'); p.stroke(x - dx, y - dy, x + dx, y + dy, 3.8, 0.7, '#4b1c8c', '#7a3fd0');
      p.stroke(x - dx * 0.8 - 0.9, y - dy * 0.8, x + dx * 0.9, y + dy * 0.9, 1.1, 0.5, '#c08cff', '#f2dcff'); p.stroke(x + 1, y + 1, x - dx + 1.4, y - dy, 1, 0.6, '#2a1160');
    });
  });
  tile('coalroot_ore', 0.15, (p) => { oreOn(paintStone, '#20182f', '#3c2b40', '#7b5a63', 5)(p); for (let i = 0; i < 7; i++) p.blob(p.range(0, 32), p.range(0, 32), 0.8, 0.8, '#ff8d4a', 0.9); });
  tile('crystal', 0.85, (p) => {
    const pts = p.scatter(7), tone = pts.map(() => p.rand());
    p.cells(pts, (x, y, edge, id, dx, dy) => {
      const side = dx * 0.9 - dy * 0.5 > 0 ? 0.22 : 0;
      let c = ramp(['#4a48c8', '#5f8cf0', '#7fd8f6', '#c2a8ff'], tone[id] * 0.75 + side - dy * 0.018);
      if (edge < 0.9) c = mix(c, [240, 250, 255], 0.75);
      p.rgb.set(c, (y * TS + x) * 3);
    });
    star(p, 9, 7, '#e6f6ff'); star(p, 23, 20, '#e6f6ff');
  });
  tile('crystal_brick', 0.5, (p) => p.fill((x, y) => {
    const u = mod(x + y, 16), v = mod(x - y, 16), e = Math.min(u, v, 16 - u, 16 - v);
    if (e < 1) return '#3a3d92';
    const base = ramp(['#5b72dc', '#86c4f2', '#d6e8ff'], (u < 8 ? 0.45 : 0.05) + (v < 8 ? 0 : 0.35) + p.noise(x, y, 4) * 0.15);
    return e < 2.2 ? mix(base, [235, 248, 255], 0.35) : base;
  }));
  tile('moss', 0.08, (p) => {
    p.fill((x, y) => ramp(['#1b5a5c', '#2b7f70', '#469c7c'], p.fbm(x, y, 4)));
    for (let i = 0; i < 40; i++) { const x = p.range(0, 32), y = p.range(0, 32), r = p.range(1, 2.4); p.blob(x, y + 0.7, r, r * 0.8, '#17504f', 0.6); p.blob(x, y, r, r * 0.8, ramp(['#2f8a74', '#7ccb8e'], i / 40), 0.85); }
    for (let i = 0; i < 6; i++) p.px(p.range(0, 32), p.range(0, 32), '#b8ffe0');
  });
  tile('skystone', 0, (p) => {
    paintFacets(p, 7, ['#a8b6e2', '#c6cdf0', '#e6e0f7'], '#8b8fcb', 13, 0.6);
    for (let i = 0; i < 5; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.stroke(x, y, x + 10, y + p.range(-3, 3), 1.5, 0.6, '#ffe5f0', '#c6cdf0', 0.5, 2); }
  });
  tile('ruinstone', 0, paintRuin);
  tile('runestone', 1, (p) => {
    p.fill((x, y) => ramp(['#4c4a70', '#625f88', '#77739b'], p.fbm(x, y, 3) * 1.1)); p.wrap = false;
    for (let i = 0; i < 32; i++) for (const e of [0, 31]) { p.px(i, e, '#37345a'); p.px(e, i, '#37345a'); }
    const glyph = (w, c, a) => { // An eclipsed eye: two arcs, a pupil and three rays.
      p.stroke(6, 18, 26, 18, w, w, c, c, a, -7); p.stroke(6, 18, 26, 18, w, w, c, c, a, 6); p.blob(16, 18, w + 0.7, w + 0.7, c, a);
      p.stroke(16, 8, 16, 4, w, w * 0.6, c, c, a); p.stroke(9, 10, 7, 6, w, w * 0.6, c, c, a); p.stroke(23, 10, 25, 6, w, w * 0.6, c, c, a);
    };
    glyph(3.2, '#2f8f9c', 0.4); glyph(1.3, '#a4fff0', 1);
  });
  tile('altar_top', 1, (p) => {
    p.fill((x, y) => ramp(['#241a42', '#352659', '#453070'], p.fbm(x, y, 3))); p.wrap = false;
    for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283; p.stroke(16 + Math.cos(a) * 9, 16 + Math.sin(a) * 9, 16 + Math.cos(a) * (i % 2 ? 12.5 : 15), 16 + Math.sin(a) * (i % 2 ? 12.5 : 15), 2, 0.6, '#ffcf5c', '#ff8b3a'); }
    p.blob(16, 16, 9, 9, '#ffcf5c'); p.blob(16, 16, 7.8, 7.8, '#fff4c2'); p.blob(17, 16.6, 7.3, 7.3, '#120a24');
    for (const a of [0.5, 2.6, 4.7]) p.blob(16 + Math.cos(a) * 3.6, 16 + Math.sin(a) * 3.6, 1.4, 1.4, '#ff6f8c');
  });
  tile('altar_side', 0.9, (p) => {
    p.fill((x, y) => ramp(['#241a42', '#352659', '#4a3478'], p.fbm(x, y, 3) + (16 - y) / 60)); p.wrap = false;
    for (const y of [2, 29.5]) { p.stroke(0, y, 32, y, 3, 3, '#8a5a34'); p.stroke(0, y - 0.6, 32, y - 0.6, 1, 1, '#ffd774'); }
    for (const x of [6, 16, 26]) { p.stroke(x, 25, x, 8, 3.4, 1.6, '#17102e'); p.stroke(x, 23, x, 10, 1.4, 0.7, '#ff7d5a', '#ffe08a'); }
  });
  tile('bedrock', 0.05, (p) => p.fill((x, y) => {
    const s = Math.sin((x / TS) * Math.PI * 4 + p.noise(x, y, 3) * 7) + Math.sin((y / TS) * Math.PI * 4 + p.noise(x, y, 3, 3, 4) * 7);
    return ramp(['#0d0a1c', '#1c1536', '#34265a'], (s + 2) / 4);
  }));

  // Plants -----------------------------------------------------------
  const stem = (p, x, y, tx, ty, c0, c1, bend = 1) => p.stroke(x, y, tx, ty, 1.8, 0.9, c0, c1, 1, bend);
  tile('fern', 0, plant((p) => {
    for (const [tx, ty, b] of [[4, 12, -3], [28, 11, 3], [10, 4, -2], [22, 3, 2], [16, 1, 0]]) {
      stem(p, 16, 32, tx, ty, '#1d6b5e', '#58c790', b);
      for (let k = 3; k < 11; k++) {
        const t = k / 11, bx = 16 + (tx - 16) * t, by = 32 + (ty - 32) * t, l = 4.6 * (1 - t) + 1;
        p.stroke(bx, by, bx - l, by - l * 0.35, 1.1, 0.6, '#2c9676', '#83e2a4'); p.stroke(bx, by, bx + l, by - l * 0.35, 1.1, 0.6, '#227a68', '#63cf98');
      }
    }
  }));
  tile('wispgrass', 0, plant((p) => {
    for (let i = 0; i < 17; i++) { const x = 3 + i * 1.65, l = p.range(12, 25), lean = p.range(-6, 6); p.stroke(x, 32, x + lean, 32 - l, 1.9, 0.6, '#23806c', p.pick(['#7fe6b4', '#4fc396', '#b4f3b0']), 1, lean * 0.3); }
    for (const [x, y] of [[8, 9], [19, 5], [26, 12]]) { p.stroke(x + 1, 30, x, y, 1, 0.8, '#3aa884', '#c8f0b0'); p.blob(x, y, 1.4, 2.4, '#f4ffd8'); }
  }));
  tile('bluebell', 0.35, plant((p) => {
    for (const [x, tx, ty] of [[14, 8, 9], [17, 23, 7], [16, 16, 3]]) {
      stem(p, x, 32, tx, ty, '#1f7a66', '#5bc796', 2);
      for (let k = 0; k < 3; k++) { const y = ty + 1 + k * 5.4, s = k % 2 ? 2.6 : -2.6; p.stroke(tx + s * 0.4, y, tx + s, y + 3.4, 1.6, 4, '#4a62e6', '#8fb0ff'); p.px(tx + s, y + 5, '#fff3b0'); }
    }
    p.stroke(15, 32, 5, 23, 2.4, 0.6, '#1f7a66', '#58c790', 1, 2); p.stroke(17, 32, 28, 22, 2.4, 0.6, '#1f7a66', '#58c790', 1, -2);
  }));
  tile('emberbloom', 0.7, plant((p) => {
    stem(p, 16, 32, 15, 13, '#5b2b3c', '#a8504a', 1.5); p.stroke(16, 28, 6, 21, 2.2, 0.7, '#7a3444', '#c8644c'); p.stroke(16, 26, 27, 20, 2.2, 0.7, '#7a3444', '#c8644c');
    for (let i = 0; i < 9; i++) { const a = -Math.PI + (i / 8) * Math.PI; p.stroke(15, 14, 15 + Math.cos(a) * 9.5, 13 + Math.sin(a) * 11, 3.6, 1, '#e4482c', i % 2 ? '#ffb23c' : '#ff7a34'); }
    p.blob(15, 13, 3.2, 2.8, '#fff0a0'); for (const [x, y] of [[4, 6], [26, 4], [22, 1]]) p.blob(x, y, 0.8, 0.8, '#ffd774');
  }));
  tile('glowshroom', 1, plant((p) => {
    for (const [x, y, r] of [[8, 19, 5], [24, 21, 4.4], [16, 10, 7.4]]) {
      p.stroke(x, 32, x, y, 3, 2.2, '#a8a2c4', '#f4ead8');
      for (let yy = 0; yy < r * 0.95; yy++) { // domed cap, flat underneath
        const half = r * Math.sqrt(1 - (yy / r) ** 2);
        for (let xx = -half; xx <= half; xx++) p.px(x + xx, y - yy, ramp(['#0d7488', '#1fb0b0', '#5cead0'], yy / r + 0.1 - xx / r * 0.25));
      }
      for (let xx = -r + 1; xx < r; xx += 2) p.px(x + xx, y + 1, '#9ff8e2');
      p.blob(x - r * 0.35, y - r * 0.42, 1.1, 1, '#f0fff8'); p.blob(x + r * 0.35, y - r * 0.3, 0.9, 0.8, '#e0fff4');
    }
    for (const [x, y] of [[4, 8], [28, 11], [25, 5]]) p.px(x, y, '#aef7e4');
  }));
  tile('berrybush', 0.15, plant((p) => {
    p.stroke(16, 32, 16, 20, 3, 2, '#5b3950', '#7c5060');
    for (let i = 0; i < 50; i++) { const a = p.range(0, 6.28), r = Math.sqrt(p.rand()) * 12, x = 16 + Math.cos(a) * r * 1.1, y = 19 + Math.sin(a) * r * 0.85; p.stroke(x, y, x + p.range(-3, 3), y - p.range(1, 3), 3, 1, ramp(['#1b6a60', '#3fae82'], i / 50), ramp(['#2c8f74', '#86dfa4'], i / 50)); }
    for (const [x, y] of [[8, 17], [14, 12], [22, 14], [25, 22], [17, 22], [10, 25]]) { p.blob(x, y, 2.4, 2.4, '#8a1f58'); p.blob(x, y - 0.2, 1.9, 1.9, '#ef4680'); p.px(x - 1, y - 1, '#ffd6e2'); }
  }));
  tile('reeds', 0, plant((p) => {
    for (const [x, y, b] of [[5, 6, 1], [11, 2, -1], [17, 7, 1], [22, 1, -1], [27, 9, 1]]) { p.stroke(x, 32, x + b, y, 2.2, 1.3, '#2b7a6c', '#8cd4a0'); p.stroke(x + b, y + 7, x + b, y, 3, 2.2, '#7a4a78', '#c48ac0'); p.stroke(x, 24, x + b * 6, 15, 1.7, 0.6, '#2f8a74', '#9fe0a8'); }
  }));
  tile('vine', 0.25, (p) => {
    p.clear();
    for (const [x, b] of [[7, 2.5], [17, -2.5], [26, 2]]) {
      for (let y = 0; y < 32; y++) p.blob(x + Math.sin((y / TS) * Math.PI * 2) * b, y + 0.5, 0.9, 0.9, ramp(['#23766a', '#3aa884'], p.noise(x, y, 4)));
      for (let y = 2; y < 32; y += 5) { const sx = x + Math.sin((y / TS) * Math.PI * 2) * b, d = (y / 5) % 2 < 1 ? 1 : -1; p.stroke(sx, y, sx + d * 3.6, y + 2, 2.6, 0.8, '#2f9c7c', '#8aeebd'); }
      p.blob(x + b * 0.7, 11 + x * 0.4, 1.4, 1.8, '#ffc0e8');
    }
  });
  tile('frostbell', 0.85, plant((p) => {
    for (const [tx, ty, b] of [[7, 13, -3], [25, 11, 3], [16, 5, 1]]) {
      stem(p, 16, 32, tx, ty, '#5470ac', '#a6d2ee', b);
      for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.283 + 0.5; p.stroke(tx, ty, tx + Math.cos(a) * 4.6, ty + Math.sin(a) * 4.6, 2.2, 0.7, '#8ecbf4', '#f4fdff'); }
      p.blob(tx, ty, 1.3, 1.3, '#fff7c4');
    }
  }));
  tile('coralfan', 0.3, plant((p) => {
    for (let i = -4; i <= 4; i++) {
      const a = i * 0.27, l = 23 - Math.abs(i) * 1.4, tx = 16 + Math.sin(a) * l * 0.68, ty = 31 - Math.cos(a) * l;
      p.stroke(16, 32, tx, ty, 2.3, 1.4, '#a3305f', '#ff8f8a', 1, i * 0.4); p.stroke((16 + tx) / 2, (31 + ty) / 2, tx + 2.4, ty + 4, 1.4, 1, '#d6556f', '#ffb8a0'); p.blob(tx, ty, 1.4, 1.4, '#ffe6c8');
    }
  }));

  // The Menagerie ----------------------------------------------------
  tile('hall_floor', 0, (p) => {
    // Inlaid star medallions, one per block, joined by brass thread.
    p.fill((x, y) => {
      const dx = abs2(x), dy = abs2(y), star8 = Math.min(Math.max(dx, dy), (dx + dy) * 0.72);
      if (star8 < 4) return ramp(['#f8e2b0', '#d9a860'], star8 / 4);
      if (star8 < 5) return '#7a4a50';
      if (star8 < 10) return ramp(['#3e8f90', '#2b6d7c'], (dx > dy ? 0.7 : 0.15) + p.noise(x, y, 4) * 0.3);
      if (star8 < 11) return '#e2b566';
      return ramp(['#d8cbd6', '#efe3df'], p.fbm(x, y, 3));
    });
    for (let i = 0; i < 32; i++) { p.px(i, 0, '#a592b4', 0.8); p.px(0, i, '#a592b4', 0.8); }
  });
  tile('hall_wall', 0.15, (p) => {
    p.fill((x, y) => ramp(['#2a2760', '#383479', '#4a4590'], p.fbm(x, y, 2) * 0.8 + (1 - abs2(x) / 16) * 0.25));
    for (let y = 0; y < 32; y++) { // a brass vine climbing lacquered timber
      const sx = 16 + Math.sin((y / TS) * Math.PI * 2) * 5;
      p.blob(sx, y + 0.5, 1.1, 1.1, '#b9803c'); p.px(sx - 0.6, y, '#ffe08a');
    }
    for (const [y, d] of [[4, 1], [12, -1], [20, 1], [28, -1]]) { const sx = 16 + Math.sin((y / TS) * Math.PI * 2) * 5; p.stroke(sx, y, sx + d * 6, y - 4, 3.4, 0.8, '#d99a44', '#ffe08a'); p.blob(sx - d * 3, y + 1, 1.3, 1.3, '#f47ab0'); }
    for (const x of [0, 31]) for (let y = 0; y < 32; y++) p.px(x, y, '#1a1744', 0.8);
  });
  const paneFrame = (p, c0, c1) => { for (let i = 0; i < 32; i++) for (const e of [0, 31]) { p.px(i, e, i % 6 < 3 ? c0 : c1); p.px(e, i, i % 6 < 3 ? c0 : c1); } p.wrap = false; };
  tile('hall_glass', 0.2, (p) => {
    p.clear(); p.wrap = false;
    for (const [x, y, i, j] of [[0, 0, 1, 1], [31, 0, -1, 1], [0, 31, 1, -1], [31, 31, -1, -1]]) for (let k = 0; k < 2; k++) { p.px(x + i * k, y, '#f0c878'); p.px(x, y + j * k, '#f0c878'); }
    p.stroke(8, 13, 13, 8, 1, 1, '#eaffff'); p.stroke(22, 26, 26, 22, 1, 1, '#d8f4ff');
  });
  tile('glass_door', 0.35, (p) => {
    p.clear(); paneFrame(p, '#f7d58a', '#c9924a');
    for (const [x, y, i, j] of [[1, 1, 1, 1], [30, 1, -1, 1], [1, 30, 1, -1], [30, 30, -1, -1]]) { p.stroke(x, y + j * 7, x + i * 7, y, 1.1, 1.1, '#e2ac58', '#ffe6a8', 1, i * j * 1.6); p.blob(x + i * 1.5, y + j * 1.5, 1.2, 1.2, '#ff8fc0'); }
    p.stroke(9, 18, 18, 9, 1, 1, '#eaffff'); p.stroke(15, 22, 22, 15, 1, 1, '#c8f0ff');
  });
  tile('glass_door_open', 0.35, (p) => { p.clear(); for (let y = 0; y < 32; y++) for (const x of [0, 31]) p.px(x, y, y % 6 < 3 ? '#f7d58a' : '#c9924a'); });
  tile('counter_top', 0, (p) => {
    paintBoards(p); p.wrap = false;
    p.stroke(0, 16, 32, 16, 19, 19, '#7a3f8e'); p.stroke(0, 16, 32, 16, 15, 15, '#a259b4'); for (let x = 2; x < 32; x += 5) { p.blob(x, 7.4, 1.1, 1.1, '#ffd774'); p.blob(x, 24.6, 1.1, 1.1, '#ffd774'); }
    p.blob(16, 16, 5.2, 5.2, '#d99a34'); p.blob(16, 16, 4, 4, '#ffe08a'); p.blob(15, 15, 1.5, 1.5, '#ffffff');
  });
  tile('counter_side', 0.25, (p) => {
    p.fill((x, y) => ramp(['#4b9490', '#2f7078', '#255863'], y / 34 + p.noise(x, y, 8, 2) * 0.2)); p.wrap = false;
    for (let i = 0; i < 4; i++) p.blob(4 + i * 8, 4, 4.3, 6, i % 2 ? '#ffe9c0' : '#ec6b84'); // scalloped awning cloth
    p.stroke(0, 1, 32, 1, 3, 3, '#a8703a'); p.stroke(0, 30.6, 32, 30.6, 3, 3, '#a8703a'); p.stroke(0, 30, 32, 30, 1, 1, '#f4cb70');
    p.blob(16, 20, 5, 6.4, '#1c4450'); p.blob(16, 20, 4, 5.4, '#ffe9c0'); p.blob(14.6, 18, 1, 1, '#ec6b84'); p.blob(17.8, 21, 1.2, 1.2, '#7a58d8'); p.blob(15, 23, 0.9, 0.9, '#2fa89c');
  });

  // World version 2: strange lands ------------------------------------
  const setRGB = (p, x, y, c) => p.rgb.set(asRGB(c), (y * TS + x) * 3);
  /** A neon line with a soft halo. */
  const neon = (p, pts, halo, core, w = 1.3) => {
    for (const [width, colour, a] of [[w + 3.4, halo, 0.35], [w + 1.2, halo, 0.8], [w, core, 1]]) for (let i = 1; i < pts.length; i++) p.stroke(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], width, width, colour, colour, a);
  };
  const paintPlate = (p) => p.cells([[8, 8], [24, 8], [0, 24], [16, 24]], (x, y, edge, id, dx, dy) => {
    const l = (-dx - dy * 1.4) * 1.1 + p.noise(x, y, 8) * 7;
    let c = ramp(['#1b2140', '#262e52', '#303a63'], [0.2, 0.7, 0.5, 0.35][id] + p.fbm(x, y, 3) * 0.3); c = [c[0] + l, c[1] + l, c[2] + l];
    setRGB(p, x, y, edge < 1.2 ? '#0d1024' : edge < 2.4 && dx + dy < 0 ? mix(c, [140, 170, 230], 0.35) : c);
  });
  tile('circuit_plate', 0, paintPlate);
  const traceTile = (halo, core) => (p) => {
    paintPlate(p);
    neon(p, [[0, 16], [9, 16], [14, 10], [22, 10], [26, 16], [32, 16]], halo, core); neon(p, [[16, 0], [16, 5], [16, 10]], halo, core); neon(p, [[9, 16], [16, 25], [16, 32]], halo, core);
    for (const [x, y] of [[16, 10], [9, 16], [24, 24]]) { p.blob(x, y, 2.7, 2.7, halo); p.blob(x, y, 1.5, 1.5, '#ffffff'); } neon(p, [[24, 24], [26, 16]], halo, core, 0.9);
  };
  tile('trace_cyan', 1, traceTile('#1398c4', '#8ffcff')); tile('trace_magenta', 1, traceTile('#c0209a', '#ffa0f0'));
  tile('data_panel', 0.95, (p) => {
    p.fill((x, y) => ramp(['#10142c', '#1a2144'], p.noise(x, y, 4))); p.wrap = false;
    for (let i = 0; i < 32; i++) for (const e of [0, 31]) { p.px(i, e, '#3a4674'); p.px(e, i, '#3a4674'); }
    for (let row = 0; row < 6; row++) { // stacked readouts, each a different pulse
      let x = 3; const y = 3 + row * 4.7, c = p.pick(['#5ff4ff', '#ff7ae4', '#8affb0', '#5ff4ff']);
      while (x < 28) { const l = p.range(1, 6); if (p.rand() < 0.72) for (let k = 0; k < l && x + k < 29; k++) { p.px(x + k, y, c); p.px(x + k, y + 1, c, 0.6); } x += l + 1.5; }
    }
  });
  tile('alloy', 0, (p) => {
    p.fill((x, y) => ramp(['#7f8fae', '#a4b4cc', '#c8d6e4'], p.noise(x, y, 2, 12) * 0.6 + (1 - y / 32) * 0.35));
    for (const e of [0, 16]) for (let i = 0; i < 32; i++) { p.px(i, e, '#4b5878'); p.px(i, e + 1, '#e4eef6', 0.6); } for (let i = 0; i < 16; i++) { p.px(10, i, '#4b5878'); p.px(24, i + 16, '#4b5878'); }
    for (const [x, y] of [[4, 5], [16, 5], [28, 5], [4, 21], [18, 21], [29, 21]]) p.blob(x, y, 1, 1, '#55668a');
  });
  tile('rustsoil', 0, (p) => {
    p.fill((x, y) => ramp(['#74382f', '#9a5038', '#b96b45'], p.fbm(x, y, 3) * 1.15));
    for (let i = 0; i < 10; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.stroke(x, y, x + p.range(5, 12), y + p.range(-2, 3), 1.6, 0.6, '#5c2b30', '#9a5038', 0.5, 2); }
    for (let i = 0; i < 9; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.blob(x, y, 1.3, 0.9, '#5d6b80'); p.px(x, y - 1, '#b8c6d4'); }
  });
  const paintHull = (p, striped) => {
    p.fill((x, y) => ramp(['#8e98a8', '#b3bcc6', '#d3d8da'], p.fbm(x, y, 2) * 0.8 + (16 - y) / 90));
    for (const [x0, y0, x1, y1] of [[0, 0, 32, 0], [0, 19, 32, 19], [12, 0, 12, 19], [23, 19, 23, 32], [0, 0, 0, 19]]) { p.stroke(x0, y0, x1, y1, 1.1, 1.1, '#4d566a'); p.stroke(x0 + 1, y0 + 1, x1 + 1, y1 + 1, 0.8, 0.8, '#eef2f0', '#eef2f0', 0.5); }
    if (!striped) return;
    p.stroke(0, 23.5, 32, 23.5, 3, 3, '#e08838'); for (let x = 2; x < 34; x += 6) p.stroke(x, 25, x + 2, 22, 1.5, 1.5, '#4d3a40');
  };
  tile('hull_plate', 0, (p) => paintHull(p, false));
  tile('hull_rust', 0, (p) => {
    paintHull(p, true);
    for (let i = 0; i < 9; i++) { const x = p.range(0, 32), y = p.range(0, 32), l = p.range(5, 14); p.blob(x, y, p.range(2, 5), p.range(1.5, 3.4), '#9c4a30', 0.9, 0.2); p.stroke(x, y, x + p.range(-1, 1), y + l, 2.4, 0.7, '#8a3c2c', '#c07048', 0.7); p.blob(x, y, 1.4, 1, '#43222c'); }
  });
  tile('reactor', 1, (p) => {
    p.fill((x, y) => { const d = Math.hypot(x - 15.5, y - 15.5), a = Math.atan2(y - 15.5, x - 15.5); return ramp(['#ffffff', '#b8fff0', '#38e8c8', '#128a98', '#123a58'], d / 19 + Math.sin(a * 6 + d * 0.7) * 0.07); }); p.wrap = false;
    for (const e of [1, 30.5]) { p.stroke(0, e, 32, e, 3, 3, '#3a4664'); p.stroke(e, 0, e, 32, 3, 3, '#3a4664'); } for (const [x, y] of [[2, 2], [30, 2], [2, 30], [30, 30]]) p.blob(x, y, 2, 2, '#e08838');
  });
  tile('hull_light', 1, (p) => { p.fill('#59657e'); p.wrap = false; p.stroke(5, 16, 27, 16, 15, 15, '#3c465e'); p.stroke(6, 16, 26, 16, 10, 10, '#ffd9a0'); p.stroke(7, 16, 25, 16, 6, 6, '#fffbe8'); for (let x = 9; x < 26; x += 5) p.stroke(x, 10, x, 22, 1, 1, '#8c7a78'); });
  tile('prism_top', 0.05, (p) => {
    const hues = ['#c78fb4', '#9d8fd0', '#83b2d0', '#8accb4', '#cfbf8c'];
    p.fill((x, y) => { const d = Math.max(Math.abs(x - 15.5), Math.abs((x - 15.5) * 0.5 + (y - 15.5) * 0.866), Math.abs((x - 15.5) * 0.5 - (y - 15.5) * 0.866)); return d > 13.4 ? ramp(['#7a73b0', '#928dc4'], p.noise(x, y, 8)) : d > 12 ? '#d6d2ea' : ramp(hues, (d / 12 + p.noise(x, y, 2) * 0.6) % 1); });
  });
  tile('prism_side', 0.15, (p) => {
    const hues = ['#b8a4ee', '#8fc0f0', '#a4ead8', '#f6e4b4', '#f4b4d8', '#b8a4ee'];
    p.fill((x, y) => { const f = Math.floor(x / 8), c = ramp(hues, mod(y / 32 + f * 0.27 + p.noise(x, y, 4) * 0.16, 1)), k = x % 8; return k < 1 ? mix(c, [80, 70, 150], 0.55) : k < 2.4 ? mix(c, [255, 255, 255], 0.55) : mix(c, [70, 80, 160], k > 6 ? 0.25 : 0.08); });
  });
  tile('prism_crystal', 0.32, (p) => {
    const pts = p.scatter(8), hues = ['#e0589c', '#7a5ce6', '#3ca6de', '#4cd0a0', '#dcb450'];
    p.cells(pts, (x, y, edge, id, dx, dy) => setRGB(p, x, y, edge < 0.9 ? '#e6dcf6' : mix(asRGB(hues[id % 5]), dx - dy > 0 ? [255, 255, 255] : [60, 36, 150], dx - dy > 0 ? 0.18 : 0.25)));
  });
  const starField = (p, n) => { for (let i = 0; i < n; i++) p.px(p.range(0, 32), p.range(0, 32), p.pick(['#ffffff', '#c8b0ff', '#8cd8ff', '#ffc0ec'])); star(p, 7, 9, '#a890ff'); star(p, 22, 23, '#80c8ff'); };
  const paintVoid = (p) => { p.fill((x, y) => ramp(['#110a24', '#22133f', '#3d1f62', '#1b1036'], p.fbm(x, y, 2) * 1.3 - 0.15)); for (let i = 0; i < 3; i++) p.stroke(p.range(0, 32), p.range(0, 32), p.range(0, 32), p.range(0, 32), 1, 0.6, '#7a40b0', '#3d1f62', 0.6, 3); };
  tile('voidstone', 0.8, (p) => { paintVoid(p); starField(p, 15); });
  tile('voidturf_top', 0.45, (p) => { p.fill((x, y) => ramp(['#3a1c60', '#54298a', '#7440aa'], p.fbm(x, y, 4))); for (let i = 0; i < 44; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.stroke(x, y, x + p.range(-3, 3), y - p.range(2, 5), 1.7, 0.6, '#4a2480', p.pick(['#a868e0', '#8850c8', '#d49cff']), 0.8); } for (let i = 0; i < 6; i++) p.px(p.range(0, 32), p.range(0, 32), '#ffe0ff'); });
  tile('voidturf_side', 0.6, (p) => { paintVoid(p); starField(p, 8); for (let x = 0; x < 32; x++) { const l = 4 + p.noise(x, 0, 8) * 7; for (let y = 0; y < l; y++) p.px(x, y, ramp(['#8a50c4', '#4c2580'], y / l)); } });
  tile('void_strand', 0.9, (p) => { p.clear(); for (const [x, b] of [[8, 2.6], [17, -2], [25, 2.2]]) for (let y = 0; y < 32; y++) { const sx = x + Math.sin((y / TS) * Math.PI * 2) * b; p.blob(sx, y + 0.5, 0.9, 0.9, y % 8 < 5 ? '#6a38a8' : '#a470e8'); if (y % 8 === 6) { p.blob(sx, y, 1.9, 1.9, '#c8a0ff'); p.px(sx, y, '#ffffff'); } } });
  tile('lumen_moss', 0.5, (p) => {
    p.fill((x, y) => ramp(['#123f52', '#1a5f66', '#2a8474'], p.fbm(x, y, 4) * 1.1));
    for (let i = 0; i < 26; i++) { const x = p.range(0, 32), y = p.range(0, 32), r = p.range(1.2, 2.8); p.blob(x, y + 0.6, r, r * 0.8, '#0f3448', 0.6); p.blob(x, y, r, r * 0.75, ramp(['#1f6f70', '#3ba686'], i / 26), 0.85); }
    for (let i = 0; i < 9; i++) { const x = p.range(0, 32), y = p.range(0, 32); p.blob(x, y, 1.7, 1.7, '#3cc8a0', 0.4, 0.7); p.px(x, y, '#d4ffb0'); }
  });
  tile('lumen_silt', 0.75, (p) => p.fill((x, y) => { const w = (Math.sin((x / TS) * Math.PI * 4 + p.noise(x, y, 3) * 6) + Math.sin((y / TS) * Math.PI * 4 + p.noise(x, y, 3, 3, 8) * 6) + 2) / 4; return ramp(['#0f5a6c', '#1b9a94', '#5ce8b4', '#d8ffc0'], w * w * 1.15); }));
  tile('tube_side', 0.55, (p) => {
    p.fill((x, y) => { const k = (x % 16) / 16, l = Math.sin(k * Math.PI); return ramp(['#3a2c78', '#6450b8', '#9c8ae8'], l * 0.85 + p.noise(x, y, 4) * 0.2); });
    for (const y of [2, 13, 24]) for (let x = 0; x < 32; x++) { p.px(x, y, '#2a1f5c'); p.px(x, y + 1, '#c0b0ff', 0.7); } for (const [x, y] of [[8, 8], [24, 8], [8, 19], [24, 19], [8, 29], [24, 29]]) { p.blob(x, y, 2.6, 2.6, '#38c8c0', 0.8); p.blob(x, y, 1.3, 1.3, '#d8fff0'); }
  });
  tile('tube_top', 0.7, (p) => { p.fill('#4a3a94'); for (const [x, y] of [[8, 8], [24, 8], [8, 24], [24, 24]]) { p.blob(x, y, 7.4, 7.4, '#9c8ae8'); p.blob(x, y, 5.4, 5.4, '#2a1f5c'); p.blob(x, y, 3.4, 3.4, '#38c8c0'); p.blob(x, y, 1.6, 1.6, '#e0fff4'); } });
  tile('pod_bulb', 0.95, (p) => {
    p.fill((x, y) => ramp(['#e8ffb0', '#a4f078', '#4cc88c', '#1f8480'], Math.hypot(((x + 16) % 32) - 15.5, y - 15.5) / 20 + p.noise(x, y, 4) * 0.15));
    for (let i = 0; i < 6; i++) p.stroke(i * 5.4, 0, i * 5.4 + 1, 32, 1, 0.8, '#1f8480', '#2fa088', 0.6, i % 2 ? 2 : -2); for (let i = 0; i < 8; i++) p.blob(p.range(0, 32), p.range(0, 32), 1.2, 1.2, '#fbffd8');
  });
  tile('bubble', 0.8, (p) => {
    p.clear(); p.wrap = false;
    for (let i = 0; i < 90; i++) { const a = (i / 90) * 6.283; p.blob(16 + Math.cos(a) * 14, 16 + Math.sin(a) * 14, 1, 1, ramp(['#8cf8ff', '#ffb0f0', '#fff4a0', '#8cf8ff'], i / 90)); }
    p.stroke(8, 13, 14, 7, 2.2, 1.2, '#ffffff', '#ffffff', 1, 1.5); p.blob(22, 23, 1.6, 1.1, '#d8ffff');
  });
  tile('lumen_reed', 1, plant((p) => { for (const [x, y, b] of [[6, 9, -2], [12, 3, 1], [19, 6, -1], [26, 11, 2]]) { p.stroke(x, 32, x + b, y + 3, 2, 1.2, '#1f6f70', '#48c49c', 1, b); p.blob(x + b, y + 1, 2.7, 3.6, '#6ce8a0'); p.blob(x + b, y, 1.4, 2, '#f4ffd0'); } }));
  const strata = (stops, line) => (p) => {
    p.fill((x, y) => ramp(stops, p.noise(x, y, 2, 14) * 0.6 + p.fbm(x, y, 3, 5) * 0.45));
    for (const y of [4, 12, 19, 27]) for (let x = 0; x < 32; x++) { const yy = y + Math.sin((x / TS) * Math.PI * 2 + y) * 1.3 + p.noise(x, y, 5) * 1.5; p.px(x, yy, line, 0.55); p.px(x, yy + 1, '#ffffff', 0.13); }
  };
  tile('strata_rose', 0, strata(['#a84a5c', '#c9666c', '#e08a82'], '#7c3050')); tile('strata_ochre', 0, strata(['#c07c38', '#dc9c4c', '#f2bd6c'], '#935030'));
  tile('strata_cream', 0, strata(['#dcc09c', '#efdcb8', '#fbf0d8'], '#b88e74')); tile('strata_plum', 0, strata(['#5e3a6e', '#7a5088', '#9870a4'], '#40264e'));
  tile('canyon_agave', 0.2, plant((p) => { for (let i = 0; i < 11; i++) { const a = -Math.PI + (i / 10) * Math.PI; p.stroke(16, 31, 16 + Math.cos(a) * 13, 30 + Math.sin(a) * 15, 3.4, 0.7, '#2f7f80', i % 2 ? '#8fd8b8' : '#62b8a4'); } p.stroke(16, 26, 17, 5, 1.8, 1.2, '#a8604c', '#e08a5c'); for (let y = 3; y < 13; y += 3) { p.blob(14.6, y + 1, 1.8, 1.3, '#ffd25c'); p.blob(19, y, 1.8, 1.3, '#ff9450'); } }));
  tile('blossom_leaves', 0.15, (p) => paintLeaves(p, '#c886a8', '#f2bcd0', '#ffe6ea', '#fffbe0'));
  tile('blossom_log', 0, (p) => paintBark(p, ['#6e5f6c', '#a08e92', '#cfc0b8'], '#f2e8da', '#7cc0a0')); tile('blossom_log_top', 0, (p) => paintRings(p, '#7a6a76', '#f4dfd0', '#d8b0a8'));
  tile('blossom_strand', 0.35, (p) => { p.clear(); for (const [x, b] of [[5, 1.5], [12, -2], [20, 2], [27, -1.5]]) for (let y = 0; y < 32; y++) { const sx = x + Math.sin((y / TS) * Math.PI * 2) * b; p.blob(sx, y + 0.5, 0.8, 0.8, '#a4c890'); if (y % 4 === (x % 3)) { p.blob(sx - 1.2, y, 1.7, 1.4, '#ffd4e2'); p.blob(sx + 1.3, y + 1.4, 1.5, 1.3, '#f8a8c8'); } } });
  tile('petalcup', 0.3, plant((p) => { for (const [x, tx, ty] of [[14, 7, 16], [17, 24, 14], [16, 15, 7]]) { p.stroke(x, 32, tx, ty, 1.6, 1.2, '#3f8f5c', '#8cd080', 1, 1); for (let i = -2; i <= 2; i++) p.stroke(tx, ty + 1, tx + i * 2.4, ty - 5 + Math.abs(i), 2.8, 1.2, '#f088b4', i % 2 ? '#ffd8e6' : '#fff4ee'); p.blob(tx, ty - 1, 1.3, 1.3, '#ffe27c'); } }));
  tile('white_sand', 0, (p) => { paintRipples(p, ['#b3a4a2', '#cdbfb8', '#ddd2c8'], 2, '#a8dcd4'); p.blob(9, 22, 1.7, 1.2, '#ffb8a8'); p.px(9, 21, '#ffffff'); });
  tile('palm_log', 0, (p) => { p.fill((x, y) => ramp(['#8a6248', '#b08860', '#d4b084'], p.noise(x, y, 8, 4) * 0.7 + ((y % 8) / 8) * 0.3)); for (let y = 0; y < 32; y += 8) for (let x = 0; x < 32; x++) { const yy = y + Math.abs((x % 11) - 5) * 0.5; p.px(x, yy, '#5c3e3c'); p.px(x, yy + 1, '#ecd0a0', 0.55); } });
  tile('palm_leaves', 0, (p) => paintLeaves(p, '#1c7c60', '#46b46c', '#aee880', '#f4ffb4', 'fan'));
  tile('shellflower', 0.25, plant((p) => { for (const [x, y, r] of [[9, 25, 5.5], [23, 26, 4.6], [16, 16, 6.6]]) { p.stroke(x, 32, x, y, 2, 1.4, '#2f9088', '#7cd8b8'); for (let i = -3; i <= 3; i++) p.stroke(x, y + 1, x + Math.sin(i * 0.42) * r, y - Math.cos(i * 0.42) * r, 1.4, 2.2, '#f49c84', i % 2 ? '#fff0e0' : '#ffc4b0'); p.blob(x, y, 1.6, 1.4, '#ffffff'); } }));
  tile('fibergrass', 1, plant((p) => { for (let i = 0; i < 11; i++) { const x = 5 + i * 2.1, tx = x + p.range(-6, 6), y = p.range(5, 18), c = p.pick(['#5ff4ff', '#ff7ae4', '#8affb0']); p.stroke(x, 32, tx, y, 1.1, 0.8, '#26305c', '#4a5a9c', 1, 1.5); p.blob(tx, y, 1.3, 1.3, c); p.px(tx, y, '#ffffff'); } }));
  tile('rustbrush', 0, plant((p) => { for (let i = 0; i < 15; i++) { const x = p.range(12, 20), tx = p.range(2, 30), y = p.range(8, 22); p.stroke(x, 32, tx, y, 1.6, 0.6, '#5c2f38', p.pick(['#c87848', '#9a5a48', '#e0a060']), 1, 1.5); } for (const [x, y] of [[7, 12], [17, 8], [25, 14]]) p.blob(x, y, 1.6, 1.3, '#7cc0b0'); }));
  tile('prism_sprig', 0.9, plant((p) => { for (const [x, tx, ty, w, a, b] of [[12, 7, 14, 4, '#a48cff', '#e4dcff'], [20, 26, 12, 4, '#6cd8ff', '#e0faff'], [16, 16, 4, 5.4, '#ff8fd0', '#ffe8f6']]) { p.stroke(x, 32, tx, ty, w, 0.8, a, b); p.stroke(x - 0.8, 30, tx - 0.4, ty + 4, 1, 0.6, '#ffffff'); } }));

  // Homestead: cooking, furniture and joinery ---------------------------
  tile('furnace_front', 0.9, (p) => {
    paintDeep(p); p.wrap = false;
    for (let y = 9; y < 29; y++) for (let x = 5; x < 27; x++) {
      const dx = (x - 15.5) / 10.5, dy = y < 18 ? (18 - y) / 9 : 0, d = dx * dx + dy * dy;
      if (d > 1) continue;
      const heat = (y - 9) / 20 + p.noise(x, y, 8) * 0.35 - Math.abs(dx) * 0.35;
      p.px(x, y, d > 0.74 || y > 27 ? '#3a3450' : heat < 0.42 ? '#170f22' : ramp(['#6a1f2c', '#e0562a', '#ffb347', '#fff0b0'], (heat - 0.42) * 1.9));
    }
    for (const x of [10, 16, 22]) p.stroke(x, 19, x, 28, 1.3, 1.3, '#241c34');
    p.stroke(4, 5, 28, 5, 2, 2, '#c98a3c', '#f4cb70');
  });
  tile('furnace_top', 0.3, (p) => { paintDeep(p); p.wrap = false; p.blob(16, 16, 9, 9, '#3a3450'); p.blob(16, 16, 7, 7, '#170f22'); p.blob(16, 17, 4, 3.4, '#b8402a'); p.blob(16, 17, 2, 1.7, '#ffb347'); });
  const paintDoor = (p, upper) => {
    p.fill((x, y) => ramp(['#8a4f4c', '#b9785c', '#d69a70'], (Math.floor(x / 8) % 2) * 0.3 + p.noise(x, y, 8, 2) * 0.5 + 0.1)); p.wrap = false;
    for (let i = 0; i < 32; i++) { for (const e of [0, 1, 30, 31]) p.px(e, i, '#5d3348'); for (const e of upper ? [0, 1, 2] : [29, 30, 31]) p.px(i, e, '#5d3348'); for (const x of [8, 16, 24]) p.px(x, i, '#7a4450', 0.7); }
  };
  tile('door_upper', 0.2, (p) => {
    paintDoor(p, true); p.blob(16, 14, 8.6, 8.6, '#5d3348'); p.blob(16, 14, 7, 7, '#ffd68a'); p.blob(16, 14, 5.4, 5.4, '#ffe9b4');
    p.stroke(16, 6, 16, 22, 1.4, 1.4, '#5d3348'); p.stroke(8, 14, 24, 14, 1.4, 1.4, '#5d3348');
  });
  tile('door_lower', 0, (p) => {
    paintDoor(p, false); p.stroke(3, 24, 29, 24, 3, 3, '#a8703a'); p.stroke(3, 23.5, 29, 23.5, 1, 1, '#f4cb70');
    p.blob(26, 5, 2.6, 2.6, '#7a4a28'); p.blob(26, 4.6, 1.9, 1.9, '#f4cb70');
  });
  tile('trapdoor', 0, (p) => {
    paintBoards(p); p.wrap = false;
    for (let i = 0; i < 32; i++) for (const e of [0, 1, 2, 29, 30, 31]) { p.px(i, e, '#5d3348'); p.px(e, i, '#5d3348'); }
    p.stroke(4, 4, 28, 28, 2.6, 2.6, '#7a4450'); p.stroke(28, 4, 4, 28, 2.6, 2.6, '#7a4450'); p.blob(16, 16, 4, 4, '#a8703a'); p.blob(16, 16, 2.4, 2.4, '#f4cb70');
  });
  tile('ladder', 0, (p) => {
    p.clear(); p.wrap = false;
    for (const x of [6, 26]) { p.stroke(x, -1, x, 33, 4.6, 4.6, '#7a4450'); p.stroke(x - 0.6, -1, x - 0.6, 33, 2.2, 2.2, '#c98668'); }
    for (const y of [4, 12, 20, 28]) { p.stroke(4, y, 28, y, 3.6, 3.6, '#6a3a48'); p.stroke(4, y - 0.6, 28, y - 0.6, 1.8, 1.8, '#e0a67e'); }
  });
  tile('claybrick', 0, (p) => p.fill((x, y) => {
    const row = Math.floor(y / 8), u = mod(x + (row % 2) * 8, 16), v = y % 8, id = row * 3 + Math.floor(mod(x + (row % 2) * 8, 32) / 16);
    return v < 1.2 || u < 1.2 ? '#6c4a68' : ramp(['#a8586c', '#c47480', '#dd9a94'], (id * 0.37) % 1 * 0.5 + p.noise(x, y, 8) * 0.4 + (v < 2.4 ? 0.25 : 0));
  }));
  tile('bookshelf', 0, (p) => {
    paintBoards(p); p.wrap = false;
    for (const top of [3, 18]) {
      for (let y = top; y < top + 12; y++) for (let x = 2; x < 30; x++) p.px(x, y, '#2c1a34');
      let x = 2, i = top;
      while (x < 29) { const w = 2 + (i * 7 + x) % 3, h = 8 + (i * 5 + x * 3) % 4, c = ['#4b9490', '#d9596c', '#e7b04c', '#7a5cc0', '#5fae74', '#c98ad0'][(x + i) % 6]; for (let a = 0; a < w && x + a < 30; a++) for (let y = top + 12 - h; y < top + 12; y++) p.px(x + a, y, a === w - 1 ? mix(asRGB(c), [20, 10, 40], 0.4) : y === top + 14 - h ? '#fff0c0' : c); x += w; i++; }
    }
  });
  tile('quilt', 0, (p) => {
    p.fill((x, y) => ((Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? ramp(['#6b4bb0', '#8a68cc'], p.noise(x, y, 4)) : ramp(['#4d3990', '#6650ac'], p.noise(x, y, 4))));
    for (let i = 0; i < 32; i += 8) for (let k = 0; k < 32; k += 3) { p.px(i, k, '#d9c4f4', 0.8); p.px(k, i, '#d9c4f4', 0.8); }
    p.blob(16, 16, 4.6, 4.6, '#ffe08a'); p.blob(18, 15, 3.8, 3.8, '#5b439c');
  });
  tile('linen', 0, (p) => p.fill((x, y) => ramp(['#d8c6cc', '#efe2da', '#fbf3e6'], p.noise(x, y, 4) * 0.8 + ((x + y) % 4 ? 0.2 : 0))));
  const paintRug = (p, a, b, c) => { p.fill((x, y) => { const d = Math.abs(x - 15.5) + Math.abs(y - 15.5), e = Math.min(x, y, 31 - x, 31 - y); return e < 1 ? c : e < 3 ? b : e < 4 ? c : Math.floor(d / 4) % 3 === 0 ? c : Math.floor(d / 4) % 2 ? a : b; }); };
  tile('rug_jade', 0, (p) => paintRug(p, '#2f7f78', '#1f5a68', '#f0d090'));
  tile('rug_ember', 0, (p) => paintRug(p, '#c4504a', '#83304c', '#ffc078'));

  let tileCache = null;
  GW.makeTiles = () => {
    if (!tileCache) tileCache = tileDefs.map((def, i) => { const p = new Painter(i + 3); def.paint(p); return p.toCanvas(); });
    return tileCache;
  };
  GW.tileGlow = tileDefs.map((d) => d.glow);

  // ---------------------------------------------------------------- blocks
  const B = GW.B = {};
  const blocks = GW.blocks = [];
  const NEVER = Infinity;
  function block(key, name, o) {
    const id = blocks.length, t = Array.isArray(o.tiles) ? o.tiles : [o.tiles, o.tiles, o.tiles];
    const kind = o.kind || 'cube';
    B[key] = id;
    blocks.push({
      id, key, name, kind,
      solid: (kind === 'cube' || kind === 'shape') && !o.passable, opaque: kind === 'cube' && !o.seeThrough,
      ...o.more,
      light: o.light || 0, hard: o.hard, tool: o.tool || null, tier: o.tier || 0,
      drop: o.drop === undefined ? [key.toLowerCase(), 1] : o.drop,
      ...(o.extra ? { extraDrop: o.extra } : {}),
      tiles: t.map((n) => (n ? T[n] : 0)), sound: o.sound || 'stone', glow: o.glow || 0,
      ...(o.interact ? { interact: o.interact } : {}),
      desc: o.desc || '', color: o.color || '#8fa0c0',
    });
  }
  const pick = { tool: 'pick', sound: 'stone' }, axe = { tool: 'axe', sound: 'wood' }, shovel = { tool: 'shovel', sound: 'dirt' };
  const leaf = { hard: 0.3, sound: 'leaf', seeThrough: true }, cross = { kind: 'cross', hard: 0.08, sound: 'leaf' };

  block('AIR', 'Air', { kind: 'none', hard: NEVER, drop: null, tiles: [null, null, null] });
  block('GRASS', 'Jade Turf', { ...shovel, hard: 0.7, drop: ['dirt', 1], extra: ['wispgrass', 1, 0.12], tiles: ['grass_top', 'grass_side', 'dirt'], color: '#3dad87', desc: 'Soft turf that drinks the twilight.' });
  block('DIRT', 'Loam', { ...shovel, hard: 0.6, tiles: 'dirt', color: '#744a55', desc: 'Plum-dark soil. Good for a hurried wall.' });
  block('STONE', 'Duskstone', { ...pick, hard: 3.5, tier: 1, tiles: 'stone', color: '#7280a6', desc: 'Slate-blue rock, the bones of the hills.' });
  block('DEEPSTONE', 'Deepstone', { ...pick, hard: 5, tier: 1, tiles: 'deepstone', color: '#363263', desc: 'Heavy indigo rock from far below.' });
  block('SAND', 'Pale Sand', { ...shovel, hard: 0.55, sound: 'sand', tiles: 'sand', color: '#ecd6b2', desc: 'Fine sand. A furnace melts it into glass.' });
  block('EMBERSAND', 'Embersand', { ...shovel, hard: 0.55, sound: 'sand', tiles: 'embersand', color: '#df8750', desc: 'Still warm from an older sun.' });
  block('SNOW', 'Hushsnow', { ...shovel, hard: 0.5, sound: 'sand', tiles: ['snow', 'snow_side', 'stone'], color: '#e2eafb', desc: 'Snow so soft it swallows footsteps.' });
  block('ICE', 'Singing Ice', { ...pick, hard: 1.6, sound: 'glass', tiles: 'ice', color: '#86d3ec', desc: 'It hums if you put an ear to it.' });
  block('CLAY', 'Lilac Clay', { ...shovel, hard: 0.7, tiles: 'clay', color: '#a992c2', desc: 'Smooth lakebed clay. Fires into brick in a furnace.' });
  block('WATER', 'Water', { kind: 'liquid', hard: NEVER, drop: null, tiles: 'water', color: '#259db0' });
  block('MAGMA', 'Magma', { kind: 'liquid', hard: NEVER, drop: null, light: 15, glow: 1, tiles: 'magma', color: '#ee5a24' });
  block('LOG', 'Duskwood Log', { ...axe, hard: 1.2, tiles: ['log_top', 'log', 'log_top'], color: '#6f4658', desc: 'Sturdy violet-barked timber.' });
  block('LEAVES', 'Jade Leaves', { ...leaf, extra: ['stick', 1, 0.2], tiles: 'leaves', color: '#2c9b78', desc: 'Rustling jade foliage.' });
  block('CORAL_LEAVES', 'Coral Leaves', { ...leaf, extra: ['berry', 1, 0.1], tiles: 'coral_leaves', color: '#ec6b74', desc: 'Fan-shaped leaves the colour of sunrise.' });
  block('GLOWCAP_STEM', 'Glowcap Stem', { ...axe, hard: 1, tiles: ['stem_top', 'stem', 'stem_top'], color: '#dcd4da', desc: 'Fibrous and surprisingly strong.' });
  block('GLOWCAP', 'Teal Glowcap', { ...axe, hard: 0.6, sound: 'leaf', light: 9, glow: 0.8, extra: ['glowshroom', 1, 0.15], tiles: ['glowcap', 'glowcap', 'glowcap_gills'], color: '#17a0a6', desc: 'A living lamp. Lights a room on its own.' });
  block('FROSTLOG', 'Frostwood Log', { ...axe, hard: 1.2, tiles: ['frostlog_top', 'frostlog', 'frostlog_top'], color: '#93a3c8', desc: 'Pale timber that never quite thaws.' });
  block('FROSTLEAVES', 'Frost Needles', { ...leaf, extra: ['stick', 1, 0.2], tiles: 'frostleaves', color: '#6da6d6', desc: 'Needles rimed with ice.' });
  block('PLANKS', 'Planks', { ...axe, hard: 1, tiles: 'planks', color: '#c98668', desc: 'Pegged boards for a warm home.' });
  block('STONEBRICK', 'Fitted Stone', { ...pick, hard: 4, tier: 1, tiles: 'stonebrick', color: '#8795b6', desc: 'Six-sided stones, no mortar needed.' });
  block('GLASS', 'Gilded Glass', { hard: 0.4, sound: 'glass', seeThrough: true, tiles: 'glass', color: '#d8fbff', desc: 'Clear panes in a thin brass frame.' });
  block('LANTERN', 'Lantern', { hard: 0.3, sound: 'glass', light: 15, glow: 1, tiles: ['lantern_top', 'lantern', 'lantern_top'], color: '#ffc860', desc: 'Bright light keeps the Gloam from taking shape.' });
  block('WORKBENCH', 'Workbench', { ...axe, hard: 1.2, interact: 'craft', tiles: ['workbench_top', 'workbench_side', 'planks'], color: '#4b9490', desc: 'Place it, then interact to craft better gear.' });
  block('CHEST', 'Keepsake Chest', { ...axe, hard: 1.2, interact: 'chest', tiles: ['chest_top', 'chest_side', 'planks'], color: '#2f7f86', desc: 'Stores eighteen stacks.' });
  block('BEDROLL', 'Bedroll', { hard: 0.5, sound: 'leaf', interact: 'bed', tiles: ['bed_top', 'bed_side', 'planks'], color: '#6b4bb0', desc: 'Sleep through the night and wake here if you fall.' });
  block('HEARTH_TOTEM', 'Hearth Totem', { ...axe, hard: 1.5, interact: 'totem', light: 14, glow: 1, tiles: ['totem_top', 'totem_side', 'log_top'], color: '#ff9d3c', desc: 'Its small brave flame wards off monsters nearby.' });
  block('SUNBRASS_ORE', 'Sunbrass Vein', { ...pick, hard: 5.6, tier: 2, drop: ['sunbrass', 1], glow: 0.3, tiles: 'sunbrass_ore', color: '#d99a34' });
  block('VOIDGLASS_ORE', 'Voidglass Seam', { ...pick, hard: 9, tier: 3, drop: ['voidglass', 1], glow: 0.4, tiles: 'voidglass_ore', sound: 'glass', color: '#7a3fd0' });
  block('COALROOT_ORE', 'Coalroot', { ...pick, hard: 3.8, tier: 1, drop: ['coalroot', 1], extra: ['coalroot', 1, 0.5], tiles: 'coalroot_ore', color: '#3c2b40' });
  block('CRYSTAL', 'Dreamcrystal', { ...pick, hard: 3, tier: 1, light: 8, glow: 0.8, drop: ['crystal_shard', 2], extra: ['crystal_shard', 1, 0.4], sound: 'glass', tiles: 'crystal', color: '#7fd8f6', desc: 'Glows with borrowed starlight.' });
  block('CRYSTAL_BRICK', 'Crystal Lattice', { ...pick, hard: 3, tier: 1, light: 4, glow: 0.4, sound: 'glass', tiles: 'crystal_brick', color: '#86c4f2', desc: 'Cut crystal that holds a faint glow.' });
  block('MOSS', 'Velvet Moss', { ...shovel, hard: 0.5, sound: 'leaf', tiles: 'moss', color: '#2b7f70', desc: 'Deep, springy and damp.' });
  block('SKYSTONE', 'Skystone', { ...pick, hard: 3, tier: 1, tiles: 'skystone', color: '#c6cdf0', desc: 'Lighter than it has any right to be.' });
  block('FERN', 'Lacefern', { ...cross, tiles: 'fern', color: '#58c790', desc: 'Feathery fronds.' });
  block('BLUEBELL', 'Duskbell', { ...cross, glow: 0.2, tiles: 'bluebell', color: '#6a86f4', desc: 'Rings at dusk, if you are quiet.' });
  block('EMBERBLOOM', 'Emberbloom', { ...cross, light: 4, glow: 0.6, tiles: 'emberbloom', color: '#ff7a34', desc: 'A flower that smoulders. Volatile in bombs.' });
  block('GLOWSHROOM', 'Glowshroom', { ...cross, light: 6, glow: 1, tiles: 'glowshroom', color: '#54e4cc', desc: 'Edible once stewed or sweetened.' });
  block('BERRYBUSH', 'Berry Bush', { ...cross, hard: 0.2, drop: ['berry', 2], extra: ['berrybush', 1, 0.3], tiles: 'berrybush', color: '#ef4680', desc: 'Heavy with tart pink berries.' });
  block('REEDS', 'Plume Reeds', { ...cross, tiles: 'reeds', color: '#8cd4a0', desc: 'Grows where the water is calm.' });
  block('ALTAR', 'Eclipse Altar', { hard: NEVER, drop: null, light: 11, glow: 1, interact: 'altar', tiles: ['altar_top', 'altar_side', 'bedrock'], color: '#ffcf5c' });
  block('RUINSTONE', 'Ruinstone', { ...pick, hard: 4, tier: 1, tiles: 'ruinstone', color: '#a99bab', desc: 'Carved by people who loved the sun.' });
  block('RUNESTONE', 'Runestone', { ...pick, hard: 4.5, tier: 1, light: 7, glow: 0.9, tiles: 'runestone', color: '#7ff0e0', desc: 'The eye still watches the sky.' });
  block('BEDROCK', 'Worldroot', { hard: NEVER, drop: null, tiles: 'bedrock', color: '#1c1536' });
  // Extras beyond the spec.
  block('VIOLET_LEAVES', 'Violet Leaves', { ...leaf, extra: ['berry', 1, 0.1], tiles: 'violet_leaves', color: '#8451c6', desc: 'Twilight caught in a leaf.' });
  block('CORALWOOD', 'Coralwood Log', { ...axe, hard: 1.2, tiles: ['coralwood_top', 'coralwood', 'coralwood_top'], color: '#d2707c', desc: 'Rosy branching timber.' });
  block('CHARLOG', 'Cinderwood Log', { ...axe, hard: 1.2, light: 2, glow: 0.3, extra: ['coalroot', 1, 0.2], tiles: ['charlog_top', 'charlog', 'charlog_top'], color: '#352640', desc: 'Burnt outside, ember-warm within.' });
  block('EMBER_LEAVES', 'Ember Leaves', { ...leaf, extra: ['stick', 1, 0.25], tiles: 'ember_leaves', color: '#dc5b2e', desc: 'Leaves that crackle in the wind.' });
  block('ROSECAP', 'Rose Glowcap', { ...axe, hard: 0.6, sound: 'leaf', light: 9, glow: 0.8, extra: ['glowshroom', 1, 0.15], tiles: ['rosecap', 'rosecap', 'rosecap_gills'], color: '#bb3fae', desc: 'The rarer, rosier glowcap.' });
  block('EMBERROCK', 'Emberrock', { ...pick, hard: 3.2, tier: 1, tiles: 'emberrock', color: '#b54f49', desc: 'Banded desert rock, wind-carved into arches.' });
  block('VINE', 'Blossom Vine', { ...cross, tiles: 'vine', color: '#3aa884', desc: 'Trails from the undersides of islands.' });
  block('FROSTBELL', 'Frostbell', { ...cross, light: 5, glow: 0.8, tiles: 'frostbell', color: '#a6dcf8', desc: 'A star that decided to be a flower.' });
  block('CORALFAN', 'Coralfan', { ...cross, glow: 0.2, tiles: 'coralfan', color: '#ff8f8a', desc: 'A sea memory growing on dry land.' });
  block('WISPGRASS', 'Wispgrass', { ...cross, hard: 0.05, tiles: 'wispgrass', color: '#7fe6b4', desc: 'Silver-tipped grass that leans toward moonlight.' });

  // The Menagerie. Unbreakable, never carried, so none of these have an item form.
  const fixture = { hard: NEVER, drop: null };
  block('SHOP_COUNTER', 'Menagerie Counter', { ...fixture, sound: 'wood', interact: 'shop', tiles: ['counter_top', 'counter_side', 'planks'], color: '#4b9490' });
  block('GLASS_DOOR', 'Glass Door', { ...fixture, sound: 'glass', seeThrough: true, interact: 'door', tiles: 'glass_door', color: '#f7d58a' });
  block('GLASS_DOOR_OPEN', 'Open Glass Door', { ...fixture, sound: 'glass', seeThrough: true, passable: true, interact: 'door', tiles: 'glass_door_open', color: '#f7d58a' });
  block('HALL_GLASS', 'Hall Glass', { ...fixture, sound: 'glass', seeThrough: true, tiles: 'hall_glass', color: '#d8f4ff' });
  block('HALL_FLOOR', 'Hall Floor', { ...fixture, tiles: 'hall_floor', color: '#2b6d7c' });
  block('HALL_WALL', 'Hall Timber', { ...fixture, sound: 'wood', tiles: 'hall_wall', color: '#383479' });

  // World version 2. Always append here: saved worlds store block ids.
  const ore = (key, n, more) => ({ drop: [key, n], ...(more ? { extra: more } : {}) });
  block('CIRCUIT_PLATE', 'Circuit Plate', { ...pick, hard: 3.2, tier: 1, tiles: 'circuit_plate', color: '#262e52', desc: 'Dark hexagonal plating. Nobody remembers laying it.' });
  block('TRACE_CYAN', 'Cyan Trace', { ...pick, hard: 3, tier: 1, light: 7, glow: 0.9, sound: 'glass', tiles: 'trace_cyan', color: '#5ff4ff', desc: 'A line of light still carrying a message.' });
  block('TRACE_MAGENTA', 'Magenta Trace', { ...pick, hard: 3, tier: 1, light: 7, glow: 0.9, sound: 'glass', tiles: 'trace_magenta', color: '#ff7ae4', desc: 'The reply, perhaps.' });
  block('DATA_PANEL', 'Data Panel', { ...pick, hard: 4, tier: 2, light: 5, glow: 0.8, sound: 'glass', ...ore('circuit_chip', 1), tiles: ['circuit_plate', 'data_panel', 'circuit_plate'], color: '#5ff4ff' });
  block('ALLOY', 'Pale Alloy', { ...pick, hard: 4, tier: 2, tiles: 'alloy', color: '#a4b4cc', desc: 'Light, cool and quietly perfect.' });
  block('RUST_SOIL', 'Rust Soil', { ...shovel, hard: 0.7, tiles: 'rustsoil', color: '#9a5038', desc: 'More starship than dirt, by weight.' });
  block('HULL_PLATE', 'Hull Plate', { ...pick, hard: 4.4, tier: 2, tiles: 'hull_plate', color: '#b3bcc6', desc: 'It crossed the dark between suns.' });
  block('HULL_RUST', 'Rusted Hull', { ...pick, hard: 3.4, tier: 1, extra: ['circuit_chip', 1, 0.08], tiles: 'hull_rust', color: '#9c5a42', desc: 'Scorched, scarred, still standing.' });
  block('REACTOR', 'Reactor Core', { ...pick, hard: 8, tier: 3, light: 15, glow: 1, sound: 'glass', ...ore('energy_cell', 6), tiles: 'reactor', color: '#38e8c8' });
  block('HULL_LIGHT', 'Hull Light', { ...pick, hard: 1.5, tier: 0, light: 13, glow: 1, sound: 'glass', tiles: ['hull_light', 'hull_light', 'hull_light'], color: '#ffd9a0', desc: 'Still on, after all this time.' });
  block('PRISMSTONE', 'Prismstone', { ...pick, hard: 3, tier: 1, sound: 'glass', tiles: ['prism_top', 'prism_side', 'prism_top'], color: '#c4b4f0', desc: 'Every face shows a different morning.' });
  block('PRISM_CRYSTAL', 'Prism Crystal', { ...pick, hard: 3.4, tier: 2, light: 9, glow: 0.9, sound: 'glass', ...ore('prism_dust', 2), tiles: 'prism_crystal', color: '#ff8fd0' });
  block('VOIDSTONE', 'Starfleck Stone', { ...pick, hard: 4, tier: 1, tiles: 'voidstone', glow: 0.1, color: '#3d1f62', desc: 'The night sky, if it were heavy.' });
  block('VOIDTURF', 'Umbral Turf', { ...shovel, hard: 0.7, tiles: ['voidturf_top', 'voidturf_side', 'voidstone'], color: '#7440aa', desc: 'Grows toward the dark.' });
  block('VOID_STRAND', 'Void Strand', { ...cross, hard: 0.15, light: 3, glow: 0.6, ...ore('void_silk', 1), tiles: 'void_strand', color: '#b080ff' });
  block('LUMEN_MOSS', 'Lumen Moss', { ...shovel, hard: 0.6, sound: 'leaf', tiles: 'lumen_moss', glow: 0.15, color: '#1f6f70', desc: 'Your footprints glow for a moment.' });
  block('LUMEN_SILT', 'Lumen Silt', { ...shovel, hard: 0.6, light: 8, glow: 0.7, sound: 'sand', tiles: 'lumen_silt', color: '#5ce8b4', desc: 'Lights the pools from below.' });
  block('TUBE_PLANT', 'Tubewood', { ...axe, hard: 1.1, light: 3, glow: 0.3, tiles: ['tube_top', 'tube_side', 'tube_top'], color: '#6450b8', desc: 'Hollow, ribbed and faintly humming.' });
  block('POD_BULB', 'Lumen Pod', { ...axe, hard: 0.7, light: 11, glow: 0.9, sound: 'leaf', ...ore('lumen_gel', 1, ['lumen_gel', 1, 0.3]), tiles: 'pod_bulb', color: '#a4f078' });
  block('BUBBLE', 'Drift Bubble', { hard: 0.05, light: 5, glow: 0.7, sound: 'glass', seeThrough: true, drop: null, extra: ['lumen_gel', 1, 0.12], tiles: 'bubble', color: '#8cf8ff' });
  block('LUMEN_REED', 'Lumen Reed', { ...cross, light: 5, glow: 0.8, tiles: 'lumen_reed', color: '#6ce8a0', desc: 'A candle that waters itself.' });
  for (const [k, n, c, d] of [['ROSE', 'Rose', '#c9666c', 'Laid down in a warm red century.'], ['OCHRE', 'Ochre', '#dc9c4c', 'Old riverbed, baked gold.'], ['CREAM', 'Cream', '#efdcb8', 'Pressed from a million small shells.'], ['PLUM', 'Plum', '#7a5088', 'Ash from a mountain no longer there.']]) block(`STRATA_${k}`, `${n} Strata`, { ...pick, hard: 2.8, tier: 1, tiles: `strata_${k.toLowerCase()}`, color: c, desc: d });
  block('CANYON_AGAVE', 'Torch Agave', { ...cross, tiles: 'canyon_agave', color: '#ffb450', desc: 'Flowers once, spectacularly.' });
  block('BLOSSOM_LEAVES', 'Blossom Canopy', { ...leaf, extra: ['stick', 1, 0.15], tiles: 'blossom_leaves', color: '#f2bcd0', desc: 'It is always late spring under here.' });
  block('BLOSSOM_LOG', 'Blossomwood Log', { ...axe, hard: 1.2, tiles: ['blossom_log_top', 'blossom_log', 'blossom_log_top'], color: '#a08e92', desc: 'Silver bark, patient timber.' });
  block('BLOSSOM_STRAND', 'Blossom Strand', { ...cross, tiles: 'blossom_strand', color: '#ffd4e2', desc: 'A curtain of petals.' });
  block('PETALCUP', 'Petalcup', { ...cross, tiles: 'petalcup', color: '#f088b4', desc: 'Holds exactly one sip of dew.' });
  block('WHITE_SAND', 'Shell Sand', { ...shovel, hard: 0.55, sound: 'sand', tiles: 'white_sand', color: '#f3ebdf', desc: 'Squeaks underfoot.' });
  block('PALM_LOG', 'Palmwood Log', { ...axe, hard: 1.1, tiles: ['log_top', 'palm_log', 'log_top'], color: '#b08860', desc: 'Bends rather than breaks.' });
  block('PALM_LEAVES', 'Palm Fronds', { ...leaf, extra: ['berry', 1, 0.1], tiles: 'palm_leaves', color: '#46b46c', desc: 'Shade, thatch or fan.' });
  block('SHELLFLOWER', 'Shellflower', { ...cross, tiles: 'shellflower', color: '#ffc4b0', desc: 'Opens with the tide.' });
  block('FIBERGRASS', 'Fibergrass', { ...cross, light: 4, glow: 0.8, tiles: 'fibergrass', color: '#5ff4ff', desc: 'Each blade ends in a pinprick of light.' });
  block('RUSTBRUSH', 'Rustbrush', { ...cross, tiles: 'rustbrush', color: '#c87848', desc: 'Dry, wiry and very stubborn.' });
  block('PRISM_SPRIG', 'Prism Sprig', { ...cross, light: 5, glow: 0.8, sound: 'glass', tiles: 'prism_sprig', color: '#ff8fd0', desc: 'A crystal pretending to be a flower.' });

  // Homestead pieces. Shapes are boxes in eighths of a block: x0,y0,z0,x1,y1,z1 and optionally their own [top, side, bottom] tiles.
  // Every facing piece is drawn for direction 0 (-z) and turned from there: 1 is +x, 2 is +z, 3 is -x.
  const FACE_OF = [5, 0, 4, 1], first = blocks.length;
  const spin = (list, d) => list.map(([a, b, c, e, f, g, t]) => { for (let i = 0; i < d; i++) [a, c, e, g] = [8 - g, a, 8 - c, e]; return [a, b, c, e, f, g, t]; });
  const tri = (t, s = t, u = t) => [T[t], T[s], T[u]];
  const PLACE = GW.place = {}; // item key -> how it is set down
  const shape = (key, name, o, boxes, more = {}) => block(key, name, { ...o, kind: 'shape', more: { boxes, variant: true, ...more } });
  /** Four turned copies of one shape; returns their ids. */
  const turned = (key, name, o, boxes, more = () => ({})) => [0, 1, 2, 3].map((d) => { shape(`${key}_${d}`, name, o, spin(boxes, d), { rot: d, ...more(d) }); return blocks.length - 1; });
  const goods = []; // items made from these blocks, added below
  const good = (key, name, id, place, desc, color, icon) => { PLACE[key] = place; goods.push([key, name, id, desc, color, icon]); };

  const oven = [0, 1, 2, 3].map((d) => { block(`FURNACE_${d}`, 'Furnace', { ...pick, hard: 3.5, tier: 1, light: 7, glow: 0.4, interact: 'furnace', drop: ['furnace', 1], tiles: ['furnace_top', 'deepstone', 'deepstone'], color: '#e0562a', more: { variant: true, front: FACE_OF[(d + 2) % 4], frontTile: T.furnace_front } }); return blocks.length - 1; });
  good('furnace', 'Furnace', oven[0], { how: 'turn', ids: oven }, 'Cooks food and fires clay and glass. It always keeps an ember.', '#e0562a');

  const WOOD = tri('planks'), LINEN = tri('linen'), bedO = { hard: 0.5, sound: 'wood', interact: 'bed', drop: ['bedroll', 1], tiles: ['quilt', 'bed_side', 'planks'], color: '#6b4bb0' };
  const bedAt = blocks.length, STEP = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const foot = turned('BED_FOOT', 'Bed', bedO, [[0, 1, 0, 8, 4, 7], [0, 0, 7, 8, 5, 8, WOOD]], (d) => ({ pair: [STEP[d][0], 0, STEP[d][1], bedAt + 4 + d] }));
  const head = turned('BED_HEAD', 'Bed', bedO, [[0, 1, 1, 8, 4, 8], [0, 0, 0, 8, 7, 1, WOOD], [1, 4, 1, 7, 5, 4, LINEN]], (d) => ({ pair: [-STEP[d][0], 0, -STEP[d][1], bedAt + d] }));
  PLACE.bedroll = { how: 'bed', ids: foot, heads: head };

  // Doors: each half in each direction, shut then open.
  const doorAt = blocks.length, doorO = { ...axe, hard: 1.2, interact: 'swing', drop: ['door', 1], color: '#b9785c' };
  for (const [half, tile, up] of [['LOWER', 'door_lower', 1], ['UPPER', 'door_upper', -1]]) for (const open of [0, 1]) {
    turned(`DOOR_${half}_${open ? 'OPEN' : 'SHUT'}`, 'Duskwood Door', { ...doorO, passable: !!open, tiles: ['planks', tile, 'planks'] }, open ? [[0, 0, 0, 1, 8, 8]] : [[0, 0, 7, 8, 8, 8]],
      (d) => { const me = doorAt + (up > 0 ? 0 : 8) + open * 4 + d; return { swing: me + (open ? -4 : 4), pair: [0, up, 0, me + up * 8] }; });
  }
  good('door', 'Duskwood Door', doorAt, { how: 'door', ids: [0, 1, 2, 3].map((d) => doorAt + d), tops: [0, 1, 2, 3].map((d) => doorAt + 8 + d) }, 'Two blocks tall. Keeps the night outside.', '#b9785c', [[doorAt, 0, 0, 0], [doorAt + 8, 0, 1, 0]]);

  const trapAt = blocks.length, trapO = { ...axe, hard: 1, interact: 'swing', drop: ['trapdoor', 1], tiles: 'trapdoor', color: '#b9785c' };
  const trap = turned('TRAPDOOR_SHUT', 'Trapdoor', trapO, [[0, 7, 0, 8, 8, 8]], (d) => ({ swing: trapAt + 4 + d }));
  turned('TRAPDOOR_OPEN', 'Trapdoor', { ...trapO, passable: true }, [[0, 0, 0, 8, 8, 1]], (d) => ({ swing: trapAt + d, climb: true }));
  good('trapdoor', 'Trapdoor', trap[0], { how: 'turn', ids: trap }, 'A hatch for floors, lofts and ladder shafts.', '#b9785c');

  const gateAt = blocks.length, gateO = { ...axe, hard: 1.1, interact: 'swing', drop: ['fence_gate', 1], tiles: 'planks', color: '#c98668' };
  const posts = [[0, 0, 3, 1, 8, 5], [7, 0, 3, 8, 8, 5]];
  for (const open of [0, 1]) for (const d of [0, 1]) shape(`GATE_${open ? 'OPEN' : 'SHUT'}_${d}`, 'Fence Gate', { ...gateO, passable: !!open }, spin(open ? [...posts, [0, 1, 5, 1, 3, 8], [0, 5, 5, 1, 7, 8], [7, 1, 5, 8, 3, 8], [7, 5, 5, 8, 7, 8]] : [...posts, [1, 1, 3, 7, 3, 5], [1, 5, 3, 7, 7, 5], [3, 3, 3, 5, 5, 5]], d), { swing: gateAt + (1 - open) * 2 + d, link: 'fence', tall: !open });
  good('fence_gate', 'Fence Gate', gateAt, { how: 'turn', ids: [gateAt, gateAt + 1, gateAt, gateAt + 1] }, 'Lets you through and keeps the puffalo in.', '#c98668');

  const rungs = turned('LADDER', 'Ladder', { ...axe, hard: 0.5, passable: true, drop: ['ladder', 1], tiles: 'ladder', color: '#c98668' }, [[0, 0, 0, 8, 8, 1]], () => ({ climb: true, ghost: true }));
  good('ladder', 'Ladder', rungs[0], { how: 'wall', ids: rungs }, 'Hold forward or jump to climb. Crouch to hang on.', '#c98668');

  // Pieces that reach out to their neighbours: one form for each of the sixteen ways to join (bits: -z, +x, +z, -x).
  const joined = (post, arms, alone) => Array.from({ length: 16 }, (_, m) => (m || !alone ? [post, ...[0, 1, 2, 3].flatMap((d) => (m >> d & 1 ? spin(arms, d) : []))] : alone));
  const link = (key, name, o, group, forms, tall) => { shape(key.toUpperCase(), name, { ...o, drop: [key, 1] }, forms[0], { forms, link: group, tall }); return blocks.length - 1; };
  good('fence', 'Duskwood Fence', link('fence', 'Duskwood Fence', { ...axe, hard: 1.1, tiles: 'planks' }, 'fence', joined([3, 0, 3, 5, 8, 5], [[3, 1, 0, 5, 3, 3], [3, 5, 0, 5, 7, 3]]), true), { how: 'plain' }, 'Too tall to hop. Joins up by itself.', '#c98668');
  good('stone_wall', 'Fitted Stone Wall', link('stone_wall', 'Fitted Stone Wall', { ...pick, hard: 3.5, tier: 1, tiles: 'stonebrick' }, 'wall', joined([2, 0, 2, 6, 8, 6], [[2, 0, 0, 6, 6, 2]]), true), { how: 'plain' }, 'A low wall for gardens and ramparts.', '#8795b6');
  good('glass_pane', 'Glass Pane', link('glass_pane', 'Glass Pane', { hard: 0.3, sound: 'glass', tiles: 'glass' }, 'pane', joined([3, 0, 3, 5, 8, 5], [[3, 0, 0, 5, 8, 3]], [[0, 0, 3, 8, 8, 5]])), { how: 'plain' }, 'A slim window that joins its neighbours.', '#d8fbff');

  block('CLAYBRICK', 'Clay Brick', { ...pick, hard: 3.4, tier: 1, tiles: 'claybrick', color: '#c47480', desc: 'Lakebed clay, fired hard in a furnace.' });
  block('BOOKSHELF', 'Bookshelf', { ...axe, hard: 1.2, tiles: ['planks', 'bookshelf', 'planks'], color: '#b9785c', desc: 'Most of the stories are about the sun.' });
  for (const [mat, name, o] of [['planks', 'Duskwood', { ...axe, hard: 1 }], ['stonebrick', 'Fitted Stone', { ...pick, hard: 3.5, tier: 1 }], ['claybrick', 'Clay Brick', { ...pick, hard: 3, tier: 1 }]]) {
    const c = blocks[B[mat.toUpperCase()]].color, K = mat.toUpperCase(), base = blocks.length;
    shape(`${K}_SLAB`, `${name} Slab`, { ...o, drop: [`${mat}_slab`, 1], tiles: mat }, [[0, 0, 0, 8, 4, 8]], { dense: true });
    shape(`${K}_SLAB_TOP`, `${name} Slab`, { ...o, drop: [`${mat}_slab`, 1], tiles: mat }, [[0, 4, 0, 8, 8, 8]], { dense: true });
    good(`${mat}_slab`, `${name} Slab`, base, { how: 'slab', ids: [base, base + 1], full: B[K] }, 'Half a block. Two of them make a whole one.', c);
    const st = turned(`${K}_STAIRS`, `${name} Stairs`, { ...o, drop: [`${mat}_stairs`, 1], tiles: mat }, [[0, 0, 0, 8, 4, 8], [0, 4, 0, 8, 8, 4]], () => ({ dense: true }));
    good(`${mat}_stairs`, `${name} Stairs`, st[0], { how: 'turn', ids: st }, 'Walk straight up. No jumping needed.', c);
  }
  shape('TABLE', 'Table', { ...axe, hard: 1, drop: ['table', 1], tiles: 'planks' }, [[0, 7, 0, 8, 8, 8], [3, 1, 3, 5, 7, 5], [2, 0, 2, 6, 1, 6]]);
  good('table', 'Table', blocks.length - 1, { how: 'plain' }, 'Every house needs one.', '#c98668');
  const seat = turned('CHAIR', 'Chair', { ...axe, hard: 0.8, drop: ['chair', 1], tiles: 'planks' }, [[1, 3, 1, 7, 4, 7, tri('quilt', 'planks')], [1, 4, 1, 7, 8, 2], [1, 0, 1, 2, 3, 2], [6, 0, 1, 7, 3, 2], [1, 0, 6, 2, 3, 7], [6, 0, 6, 7, 3, 7]]);
  good('chair', 'Chair', seat[0], { how: 'turn', ids: seat }, 'Rest your boots.', '#c98668');
  for (const [k, n, c] of [['rug_jade', 'Jade Rug', '#2f7f78'], ['rug_ember', 'Ember Rug', '#c4504a']]) { shape(k.toUpperCase(), n, { hard: 0.3, sound: 'leaf', passable: true, drop: [k, 1], tiles: k }, [[0, 0, 0, 8, 1, 8]], { ghost: true }); good(k, n, blocks.length - 1, { how: 'plain' }, 'Soft underfoot.', c); }
  for (let i = first; i < blocks.length; i++) if (blocks[i].drop) blocks[i].item = blocks[i].drop[0];

  // ---------------------------------------------------------------- items
  const items = GW.items = {};
  const item = (key, name, type, color, desc, extra = {}) => { items[key] = { key, name, desc, type, stack: 64, color, ...extra }; };
  // Blocks that never drop themselves (liquids, ores, unbreakables) have no item form.
  const noItem = new Set(['AIR', 'WATER', 'MAGMA', 'ALTAR', 'BEDROCK', 'SUNBRASS_ORE', 'VOIDGLASS_ORE', 'COALROOT_ORE',
    'SHOP_COUNTER', 'GLASS_DOOR', 'GLASS_DOOR_OPEN', 'HALL_GLASS', 'HALL_FLOOR', 'HALL_WALL',
    'DATA_PANEL', 'REACTOR', 'PRISM_CRYSTAL', 'VOID_STRAND', 'POD_BULB', 'BUBBLE']);
  for (const b of blocks) if (!noItem.has(b.key) && !b.variant) item(b.key.toLowerCase(), b.name, 'block', b.color, b.desc, { block: b.id });

  for (const [key, name, id, desc, color, icon] of goods) item(key, name, 'block', color, desc, { block: id, ...(icon ? { icon } : {}) });
  Object.assign(items.bedroll, { name: 'Bed', desc: 'Two blocks long. Sleep through the night and wake here if you fall.', block: foot[0], icon: [[foot[0], 0, 0, 1], [head[0], 0, 0, 0]] });

  item('stick', 'Stick', 'material', '#b97161', 'The start of every tool.');
  item('coalroot', 'Coalroot', 'material', '#5a3c50', 'A smouldering root. Fuels lanterns and cooking.');
  item('sunbrass', 'Sunbrass', 'material', '#f0b840', 'Metal that remembers daylight.');
  item('voidglass', 'Voidglass', 'material', '#8a4ce0', 'Sharper than any metal, darker than any night.');
  item('crystal_shard', 'Crystal Shard', 'material', '#7fd8f6', 'Holds a charge of starlight.');
  item('hide', 'Hide', 'material', '#c08a64', 'Tough, warm and useful.');
  item('feather', 'Feather', 'material', '#a8e0ec', 'Light enough to make you light.');
  item('silk', 'Lantern Silk', 'material', '#f0e4ff', 'Spun by lantern widows. Stronger than rope.');
  item('venom', 'Venom', 'material', '#a4e04c', 'Handle with care, or throw at someone.');
  item('gloam_essence', 'Gloam Essence', 'material', '#7a58d8', 'A bottled scrap of night.');
  item('chitin', 'Chitin Plate', 'material', '#4c88a0', 'Shardback shell. Turns blades aside.');
  item('ember_core', 'Ember Core', 'material', '#ff7430', 'Torn from the Cinderhulk. Shape it at a workbench.', { stack: 8 });
  item('frost_core', 'Frost Core', 'material', '#8ce4ff', 'Taken from the Frostwail. Shape it at a workbench.', { stack: 8 });
  item('bloom_core', 'Bloom Core', 'material', '#f46ab4', 'Cut from the Thornqueen. Shape it at a workbench.', { stack: 8 });
  item('heartshard', 'Heartshard', 'special', '#ffcf5c', 'A piece of the sun. The Eclipse Altar needs three.', { stack: 8 });
  item('berry', 'Tartberry', 'food', '#ef4680', 'A small sweet-sour bite.', { food: 8, heal: 2 });
  item('raw_meat', 'Raw Meat', 'food', '#e4707c', 'Edible in an emergency. Better roasted in a furnace.', { food: 9, heal: 0 });
  item('roast_meat', 'Roast Meat', 'food', '#c8743c', 'Crackling and hot. A proper meal.', { food: 34, heal: 12 });
  item('glow_stew', 'Glow Stew', 'food', '#54e4cc', 'Warms you from the inside, visibly.', { food: 45, heal: 32, stack: 16 });
  item('baked_mushroom', 'Baked Glowshroom', 'food', '#e8b060', 'Crisp outside, glowing inside.', { food: 20, heal: 8 });
  item('berry_tart', 'Tartberry Tart', 'food', '#e0507c', 'Worth crossing a biome for.', { food: 40, heal: 24, stack: 16 });
  item('honeyfruit', 'Honeyfruit', 'food', '#ffb84c', 'Wild creatures cannot resist it. Offer one to make a friend.', { food: 18, heal: 14 });

  const TIERS = [ // key, name, tier, speed, blade damage, colour, material
    ['wood', 'Duskwood', 1, 2.5, 10, '#c98668', 'planks'],
    ['stone', 'Duskstone', 2, 4, 15, '#8795b6', 'stone'],
    ['sunbrass', 'Sunbrass', 3, 6.4, 22, '#f0b840', 'sunbrass'],
    ['voidglass', 'Voidglass', 4, 10, 32, '#8a4ce0', 'voidglass'],
  ];
  const TOOL_INFO = { // label, description, damage factor, cooldown
    pick: ['Pick', 'Breaks stone and ore.', 0.6, 0.5], axe: ['Axe', 'Fells trees. Hits hard but slow.', 0.95, 0.85],
    shovel: ['Shovel', 'Moves soil, sand and snow.', 0.45, 0.5],
  };
  for (const [k, name, tier, speed, damage, color] of TIERS) {
    for (const tool of ['pick', 'axe', 'shovel']) {
      const [label, desc, factor, cooldown] = TOOL_INFO[tool];
      item(`${k}_${tool}`, `${name} ${label}`, 'tool', color, desc, { stack: 1, tool, tier, speed, damage: Math.round(damage * factor), cooldown });
    }
    item(`${k}_blade`, `${name} Blade`, 'weapon', color, 'Quick and keen.', { stack: 1, tool: 'blade', tier, damage, cooldown: 0.42 });
  }
  item('sunbow', 'Sunbow', 'weapon', '#ffcf5c', 'Looses bolts of light. Needs light bolts.', { stack: 1, tier: 3, damage: 24, cooldown: 0.6, ranged: true, ammo: 'light_bolt' });
  item('light_bolt', 'Light Bolt', 'material', '#fff0a0', 'Ammunition for the sunbow.', { stack: 99 });
  item('glider', 'Wispwing Glider', 'gear', '#7fe0d0', 'Hold jump in the air to glide.', { stack: 1, slot: 'charm' });
  item('grapple', 'Silkhook Grapple', 'special', '#e0b050', 'Fires a silk line and pulls you to where it lands.', { stack: 1, cooldown: 0.8 });
  item('emberbomb', 'Emberbomb', 'special', '#ff7430', 'Throw it. Then do not stand near it.', { stack: 32, damage: 40, cooldown: 0.7 });
  item('sunbrass_armor', 'Sunbrass Armor', 'gear', '#f0b840', 'Blocks 30% of damage.', { stack: 1, armor: 0.3, slot: 'armor' });
  item('voidglass_armor', 'Voidglass Armor', 'gear', '#8a4ce0', 'Blocks 50% of damage.', { stack: 1, armor: 0.5, slot: 'armor' });
  item('wyrm_crown', 'Wyrm Crown', 'special', '#ff9ad0', 'Proof that the sun rose again because of you.', { stack: 1 });

  // Gear from the strange lands.
  item('circuit_chip', 'Circuit Chip', 'material', '#5ff4ff', 'It is still thinking about something.');
  item('prism_dust', 'Prism Dust', 'material', '#ffb0e4', 'Ground light. Do not sneeze.');
  item('void_silk', 'Void Silk', 'material', '#a470e8', 'Thread spun from the space between things.');
  item('lumen_gel', 'Lumen Gel', 'material', '#a4f078', 'Glows brighter when shaken.');
  item('energy_cell', 'Energy Cell', 'material', '#38e8c8', 'Ammunition for the plasma caster.', { stack: 99 });
  item('jetpack', 'Starling Jetpack', 'gear', '#ff9a4c', 'Hold jump in the air to fly, uses stamina.', { stack: 1, slot: 'charm' });
  item('nano_armor', 'Nanoweave Armor', 'gear', '#5ce0e8', 'Blocks 60% of damage.', { stack: 1, armor: 0.6, slot: 'armor' });
  item('arc_blade', 'Arc Blade', 'weapon', '#8ffcff', 'A captive bolt of lightning. Very fast.', { stack: 1, tool: 'blade', tier: 5, damage: 30, cooldown: 0.3 });
  item('arc_pick', 'Arc Pick', 'tool', '#8ffcff', 'Stone parts before it touches.', { stack: 1, tool: 'pick', tier: 5, speed: 15, damage: 20, cooldown: 0.4 });
  item('plasma_caster', 'Plasma Caster', 'weapon', '#ff7ae4', 'Rapid bolts of plasma. Needs energy cells.', { stack: 1, tier: 5, damage: 24, cooldown: 0.22, ranged: true, ammo: 'energy_cell' });

  item('glint', 'Glint', 'material', '#ffc25c', 'A warm little gem. The Menagerie trades in these.', { stack: 999 });
  // Eggs come only from creatures. Shell colours: light, mid, dark, marking, marking accent.
  const EGGS = {
    mossback: ['Mossback', ['#b4d89a', '#5f9c74', '#2c5a50'], '#8a5a4c', '#f2a8c8'],
    lumifox: ['Lumifox', ['#dffcff', '#6cc8dc', '#2f5ca0'], '#ffffff', '#ffe28a'],
    puffalo: ['Puffalo', ['#fff4e6', '#e4c0b0', '#a4768a'], '#ffffff', '#b98a96'],
    skyray: ['Skyray', ['#d8ecff', '#6c98ec', '#3c3f9c'], '#f4fbff', '#ffc8e4'],
    glimmerhop: ['Glimmerhop', ['#fff6b8', '#f0b858', '#b06a48'], '#ffffff', '#6ce6d0'],
    dunestrider: ['Dunestrider', ['#ffdca0', '#e08c4c', '#94434a'], '#7a3444', '#ffe9b8'],
    crystalhart: ['Crystalhart', ['#ffffff', '#b4d0f4', '#6a74c4'], '#8ce8ff', '#ffffff'],
    driftjelly: ['Driftjelly', ['#ffe0f6', '#d888dc', '#6c4cb4'], '#ffd0f0', '#a4fff0'],
    gloamling: ['Gloamling', ['#7c66c0', '#3a2a70', '#160f34'], '#c8a4ff', '#ff6c9c'],
    thornmaw: ['Thornmaw', ['#b8d85c', '#4f8440', '#233f34'], '#e8486c', '#fff0c0'],
    lantern_widow: ['Lantern Widow', ['#6c4460', '#38203f', '#180d24'], '#ffb03c', '#fff0a4'],
    shardback: ['Shardback', ['#a4dce0', '#47809c', '#203a60'], '#d8fbff', '#7c6cf0'],
    mirewisp: ['Mirewisp', ['#d4ffc8', '#4cb898', '#1c5458'], '#eaffdc', '#b8ff6c'],
    hoverling: ['Hoverling', ['#e8f4ff', '#8cb4d8', '#40588c'], '#5ff4ff', '#ff9a4c'],
    prismback: ['Prismback', ['#fff0fa', '#d0b8f4', '#7c78c8'], '#8ce8ff', '#ff9cd4'],
    petalwing: ['Petalwing', ['#fffaf0', '#f8c0d4', '#b8709c'], '#fff4f8', '#ffd86c'],
    tidestrider: ['Tidestrider', ['#d8fff4', '#4cc4c4', '#1f6c94'], '#ffffff', '#ffb49c'],
    arcsentry: ['Arcsentry', ['#8494c0', '#343e6c', '#141a38'], '#5ff4ff', '#ff5cb8'],
    nullshade: ['Nullshade', ['#5c3890', '#24123f', '#0a0518'], '#d8b0ff', '#ffffff'],
    sporehulk: ['Sporehulk', ['#c8e890', '#5c9c6c', '#28484c'], '#b46cd8', '#f4ffb8'],
    prism_stalker: ['Prism Stalker', ['#e8c8ff', '#8868d0', '#3c2c7c'], '#7cf4e4', '#ff7cc0'],
    screechwing: ['Screechwing', ['#f08c84', '#a03458', '#46183c'], '#2a1030', '#ffd070'],
  };
  for (const k in EGGS) item(`egg_${k}`, `${EGGS[k][0]} Egg`, 'special', EGGS[k][1][1], `Set it down gently and a ${EGGS[k][0].toLowerCase()} will hatch.`, { stack: 16, egg: k });

  // What the Menagerie pays, in glints. Anything sellable but unlisted is worth 1.
  const VALUES = {
    log: 4, coralwood: 4, frostlog: 4, charlog: 5, glowcap_stem: 4, glowcap: 2, rosecap: 3, glass: 3, lantern: 2, workbench: 4, chest: 6, bedroll: 8, hearth_totem: 34,
    crystal: 30, crystal_brick: 4, skystone: 2, runestone: 12, ruinstone: 2, emberbloom: 3, frostbell: 3, glowshroom: 2, bluebell: 2, coralfan: 2,
    coalroot: 3, sunbrass: 10, voidglass: 32, crystal_shard: 8, hide: 6, feather: 5, silk: 9, venom: 9, gloam_essence: 14, chitin: 11,
    baked_mushroom: 3, berry_tart: 7, claybrick: 1, bookshelf: 5, berry: 1, raw_meat: 4, roast_meat: 6, glow_stew: 8, honeyfruit: 3,
    stone_pick: 4, stone_axe: 4, stone_shovel: 2, stone_blade: 3, wood_pick: 3, wood_axe: 3, wood_shovel: 2, wood_blade: 2,
    sunbrass_pick: 30, sunbrass_axe: 30, sunbrass_shovel: 11, sunbrass_blade: 20, voidglass_pick: 100, voidglass_axe: 100, voidglass_shovel: 70, voidglass_blade: 100,
    sunbow: 48, light_bolt: 1, glider: 40, grapple: 62, emberbomb: 3, sunbrass_armor: 95, voidglass_armor: 310,
    circuit_plate: 2, trace_cyan: 4, trace_magenta: 4, alloy: 4, hull_plate: 4, hull_rust: 2, hull_light: 5, prismstone: 2, voidstone: 2, lumen_silt: 2, lumen_reed: 2, tube_plant: 4, blossom_log: 4, palm_log: 4, petalcup: 2, shellflower: 2, fibergrass: 2, prism_sprig: 3, canyon_agave: 2,
    circuit_chip: 18, prism_dust: 12, void_silk: 16, lumen_gel: 10, energy_cell: 2, jetpack: 260, nano_armor: 620, arc_blade: 270, arc_pick: 270, plasma_caster: 230,
  };
  const PRICELESS = new Set(['glint', 'heartshard', 'ember_core', 'frost_core', 'bloom_core', 'wyrm_crown']);
  for (const k in items) if (!PRICELESS.has(k) && !items[k].egg) items[k].value = VALUES[k] || 1;

  // ---------------------------------------------------------------- recipes
  const recipes = GW.recipes = [];
  const hand = (out, n, ...ins) => recipes.push({ out: [out, n], in: ins, bench: false });
  const bench = (out, n, ...ins) => recipes.push({ out: [out, n], in: ins, bench: true });
  const fire = (out, n, secs, ...ins) => recipes.push({ out: [out, n], in: ins, bench: false, furnace: true, secs });
  for (const log of ['log', 'glowcap_stem', 'coralwood', 'frostlog', 'charlog', 'tube_plant', 'blossom_log', 'palm_log']) hand('planks', 4, [log, 1]);
  hand('stick', 4, ['planks', 2]);
  hand('workbench', 1, ['planks', 4]);
  hand('honeyfruit', 2, ['berry', 3], ['glowshroom', 1]);
  hand('lantern', 2, ['coalroot', 1], ['stick', 1]);
  hand('lantern', 1, ['glowshroom', 2], ['stick', 1]);
  for (const [k, , , , , , mat] of TIERS) {
    const isVoid = k === 'voidglass', grip = isVoid ? [['sunbrass', 1], ['stick', 2]] : [['stick', 2]];
    bench(`${k}_pick`, 1, [mat, 3], ...grip);
    bench(`${k}_blade`, 1, [mat, isVoid ? 3 : 2], ...(isVoid ? grip : [['stick', 1]]));
    bench(`${k}_axe`, 1, [mat, 3], ...grip);
    bench(`${k}_shovel`, 1, [mat, isVoid ? 2 : 1], ...grip);
  }
  bench('chest', 1, ['planks', 6]);
  bench('bedroll', 1, ['hide', 2], ['planks', 3]);
  bench('bedroll', 1, ['fern', 6], ['planks', 3]);
  bench('furnace', 1, ['stone', 8]);
  // All cooking and firing happens in a furnace. The last ingredient is the fuel.
  fire('roast_meat', 3, 8, ['raw_meat', 3], ['coalroot', 1]);
  fire('roast_meat', 1, 4, ['raw_meat', 1], ['stick', 2]);
  fire('baked_mushroom', 2, 4, ['glowshroom', 2], ['stick', 2]);
  fire('glow_stew', 1, 6, ['glowshroom', 2], ['berry', 2], ['stick', 2]);
  fire('berry_tart', 1, 7, ['berry', 5], ['wispgrass', 2], ['stick', 2]);
  fire('claybrick', 4, 6, ['clay', 4], ['coalroot', 1]);
  // Joinery
  bench('door', 1, ['planks', 6]);
  bench('trapdoor', 2, ['planks', 4]);
  bench('ladder', 4, ['stick', 7]);
  bench('fence', 3, ['planks', 2], ['stick', 2]);
  bench('fence_gate', 1, ['planks', 2], ['stick', 4]);
  bench('stone_wall', 6, ['stonebrick', 6]);
  for (const m of ['planks', 'stonebrick', 'claybrick']) { bench(`${m}_stairs`, 6, [m, 6]); bench(`${m}_slab`, 6, [m, 3]); }
  bench('glass_pane', 8, ['glass', 4]);
  bench('table', 1, ['planks', 3], ['stick', 2]);
  bench('chair', 1, ['planks', 2], ['stick', 2]);
  bench('bookshelf', 1, ['planks', 6], ['hide', 1]);
  bench('rug_jade', 2, ['fern', 3]);
  bench('rug_ember', 2, ['hide', 1], ['emberbloom', 1]);
  bench('hearth_totem', 1, ['stonebrick', 4], ['sunbrass', 2], ['coalroot', 2]);
  bench('sunbow', 1, ['sunbrass', 3], ['stick', 3], ['silk', 2]);
  bench('light_bolt', 12, ['crystal_shard', 1], ['stick', 1]);
  bench('light_bolt', 8, ['feather', 1], ['stick', 1], ['coalroot', 1]);
  bench('light_bolt', 16, ['gloam_essence', 1], ['stick', 2]);
  bench('glider', 1, ['feather', 5], ['hide', 2], ['stick', 4]);
  bench('grapple', 1, ['sunbrass', 3], ['silk', 3], ['crystal_shard', 1]);
  bench('emberbomb', 3, ['coalroot', 2], ['embersand', 2]);
  bench('emberbomb', 4, ['coalroot', 2], ['emberbloom', 1]);
  bench('emberbomb', 4, ['coalroot', 1], ['venom', 1], ['sand', 1]);
  bench('sunbrass_armor', 1, ['sunbrass', 8], ['hide', 3]);
  bench('voidglass_armor', 1, ['voidglass', 6], ['chitin', 3], ['sunbrass_armor', 1]);
  bench('heartshard', 1, ['ember_core', 1]);
  bench('heartshard', 1, ['frost_core', 1]);
  bench('heartshard', 1, ['bloom_core', 1]);
  // Each of these needs finds from at least two of the strange lands.
  bench('energy_cell', 12, ['circuit_chip', 1], ['lumen_gel', 1]);
  bench('energy_cell', 12, ['prism_dust', 1], ['lumen_gel', 1]);
  bench('arc_blade', 1, ['voidglass_blade', 1], ['circuit_chip', 4], ['prism_dust', 5]);
  bench('arc_pick', 1, ['voidglass_pick', 1], ['circuit_chip', 4], ['prism_dust', 5]);
  bench('plasma_caster', 1, ['sunbrass', 4], ['circuit_chip', 5], ['lumen_gel', 5]);
  bench('jetpack', 1, ['glider', 1], ['circuit_chip', 5], ['void_silk', 5], ['lumen_gel', 3]);
  bench('nano_armor', 1, ['voidglass_armor', 1], ['circuit_chip', 6], ['void_silk', 6], ['prism_dust', 4]);
  bench('stonebrick', 4, ['stone', 4]);
  fire('glass', 4, 6, ['sand', 4], ['coalroot', 1]);
  bench('crystal', 1, ['crystal_shard', 4]);
  bench('crystal_brick', 4, ['crystal_shard', 2], ['stone', 2]);
  bench('runestone', 1, ['ruinstone', 1], ['crystal_shard', 1]);
  bench('grass', 1, ['dirt', 1], ['wispgrass', 1]);
  bench('berrybush', 1, ['berry', 4], ['leaves', 1]);

  // ---------------------------------------------------------------- icons
  const INK = '#1d1533';
  /** Small vector kit working in a 48x48 space. A fill array is [x0,y0,x1,y1, ...gradient stops]. */
  function kit(ctx) {
    const paint = (f) => {
      if (!Array.isArray(f)) return f;
      const g = ctx.createLinearGradient(f[0], f[1], f[2], f[3]), n = f.length - 4;
      for (let i = 0; i < n; i++) g.addColorStop(n === 1 ? 0 : i / (n - 1), f[4 + i]);
      return g;
    };
    const k = {
      ctx,
      fill(d, f) { ctx.fillStyle = paint(f); ctx.fill(new Path2D(d)); return k; },
      line(d, c, w) { ctx.strokeStyle = paint(c); ctx.lineWidth = w; ctx.lineCap = ctx.lineJoin = 'round'; ctx.stroke(new Path2D(d)); return k; },
      /** Filled shape with an ink outline. */
      shape(d, f, w = 2.6) { return k.line(d, INK, w * 1.6).fill(d, f); },
      dot(x, y, r, f, ink = false) { const d = `M${x - r} ${y}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`; return ink ? k.shape(d, f) : k.fill(d, f); },
      glow(x, y, r, c) {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `${c}cc`); g.addColorStop(1, `${c}00`);
        ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2); return k;
      },
      spark(x, y, r, c = '#ffffff') { return k.fill(`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`, c); },
    };
    return k;
  }
  const METAL = { // light, mid, dark, glint
    wood: ['#f0bd8a', '#c98668', '#8a5050', '#fff0cc'], stone: ['#c0cde2', '#8795b6', '#525a86', '#f0f8ff'],
    sunbrass: ['#fff0a4', '#f0b43c', '#ab6630', '#ffffff'], voidglass: ['#c79cff', '#6c30c0', '#28104e', '#f6e6ff'],
  };
  const HANDLE = { wood: ['#8d5a5c', '#5b3850'], stone: ['#a86c5e', '#6a4152'], sunbrass: ['#4b9490', '#235a66'], voidglass: ['#54407e', '#251b46'] };
  const handle = (k, tier, d) => {
    k.line(d, INK, 7.6).line(d, HANDLE[tier][0], 4.4).line(d, HANDLE[tier][1], 1.4);
    if (tier === 'sunbrass' || tier === 'voidglass') k.dot(8, 40, 3, METAL[tier][1], true);
  };
  const edge = (tier) => [10, 6, 40, 34, METAL[tier][0], METAL[tier][1], METAL[tier][2]];
  const TOOL_ART = {
    pick(k, t) {
      handle(k, t, 'M8 40L31 17');
      k.shape('M12 9Q28 3 38 10Q45 20 39 36Q37 24 31 18Q24 11 12 9Z', edge(t)).line('M17 9Q29 7 36 13Q41 20 39 29', METAL[t][3], 1.3);
      k.shape('M28 14L34 20L31 23L25 17Z', HANDLE[t][0], 1.4);
    },
    axe(k, t) {
      handle(k, t, 'M9 41L34 12');
      k.shape('M27 14Q21 7 26 4Q38 5 43 14Q46 25 39 31Q37 25 32 20Z', edge(t)).line('M29 6Q38 8 41 16Q43 23 40 28', METAL[t][3], 1.5);
      k.dot(31.5, 15.5, 1.8, HANDLE[t][1]);
    },
    shovel(k, t) {
      handle(k, t, 'M8 40L28 20');
      k.shape('M23 18Q24 8 40 6Q42 7 42 8Q40 24 30 25Z', edge(t)).line('M28 20L38 10', METAL[t][2], 1.6).line('M27 14Q31 10 37 8.5', METAL[t][3], 1.4);
    },
    blade(k, t) {
      const forms = { // Each tier has its own silhouette.
        wood: 'M15 29Q15 17 38 6Q42 5 42 9Q32 32 20 33Z', stone: 'M15 28L20 19L25 18L29 11L42 5L39 19L31 23L29 28L20 33Z',
        sunbrass: 'M14 28Q30 24 34 5Q46 16 34 28Q27 34 20 34Z', voidglass: 'M14 27L24 10L28 14L43 4L36 21L40 24L21 34Z',
      };
      if (t === 'voidglass') k.glow(28, 18, 18, '#9a50ff');
      handle(k, t, 'M8 40L17 31');
      k.shape(forms[t], edge(t)); k.line(t === 'sunbrass' ? 'M20 31Q34 26 38 14' : 'M19 29L37 10', METAL[t][3], 1.4);
      k.shape('M10 26Q17 27 22 38L19 40Q15 32 8 29Z', METAL[t === 'wood' ? 'stone' : t][1], 1.8);
    },
  };
  const cuirass = (k, m) => {
    k.shape('M10 10L18 6Q24 12 30 6L38 10L43 20L36 23L35 40Q24 46 13 40L12 23L5 20Z', [10, 6, 38, 44, m[0], m[1], m[2]]);
    k.line('M12 22Q24 30 36 22M14 31Q24 37 34 31', m[2], 1.8).line('M13 12L18 9', m[3], 1.8);
  };
  const ART = {
    stick(k) { k.line('M9 40Q22 28 37 9M24 25L34 24', INK, 7).line('M9 40Q22 28 37 9M24 25L34 24', '#a8695c', 4).line('M11 36Q22 26 34 11', '#e0a67e', 1.3); },
    coalroot(k) { k.glow(24, 28, 20, '#ff6a2c'); k.shape('M22 6Q28 12 26 18Q38 18 40 28Q38 42 24 42Q9 41 9 28Q12 18 20 18Q18 12 22 6Z', [12, 12, 36, 42, '#745068', '#3c2840', '#1f1630']); k.line('M16 27L22 31L19 37M28 23L33 29L29 36', '#ff8d3c', 2.2).line('M16 27L22 31M28 23L33 29', '#ffe08a', 0.9); },
    sunbrass(k) { k.glow(24, 24, 22, '#ffc040'); k.shape('M7 32L14 17L35 13L42 27L34 38L13 40Z', edge('sunbrass')); k.fill('M14 17L35 13L30 24L17 27Z', '#fff2b0').line('M17 27L30 24L34 38M17 27L13 40M30 24L42 27', '#b9743a', 1.3).spark(34, 14, 6); },
    voidglass(k) { k.glow(24, 24, 23, '#8a3cff'); k.shape('M22 3L33 14L30 42L20 45L11 26Z', [12, 5, 34, 44, '#a86cf4', '#4a1c90', '#170a30']); k.fill('M22 3L24 24L11 26Z', '#d8b4ff88').line('M22 3L24 24L20 45M24 24L33 14', '#e6ccff', 1.2).shape('M34 26L41 32L38 43L32 39Z', '#6c30c0', 1.6).spark(17, 20, 4); },
    crystal_shard(k) { k.glow(24, 24, 22, '#70d0ff'); k.shape('M27 4L36 13L23 42L15 34Z', [16, 5, 34, 42, '#e6fbff', '#78c8f8', '#5a58d0']); k.fill('M27 4L29 16L15 34Z', '#ffffff88').shape('M13 14L18 20L13 33L8 26Z', '#a8a0ff', 1.6).spark(36, 32, 5, '#d8f6ff'); },
    hide(k) { k.shape('M12 7L19 11H29L36 7L41 15L35 20L36 30L42 38L34 42L28 37H20L14 42L6 38L12 30L13 20L7 15Z', [10, 8, 38, 42, '#e0ae80', '#b87a58', '#7c4a4c']); k.line('M24 14V34M18 18Q24 22 30 18M18 29Q24 33 30 29', '#8f5850', 1.5); },
    feather(k) { k.shape('M9 40Q8 22 21 12Q32 3 41 6Q43 18 34 29Q25 38 14 36Z', [10, 38, 40, 8, '#3c84b4', '#7cd8e4', '#f2fff6']); k.line('M7 43Q18 28 36 11', '#f8ffff', 1.8).line('M20 28L13 27M26 22L18 19M25 24L33 26M19 30L26 34', '#3a7ca8', 1.2).dot(35, 12, 2.6, '#ffb8d8'); },
    silk(k) { k.shape('M14 9H34L31 15V33L34 39H14L17 33V15Z', '#8a5a68'); k.shape('M13 15Q24 11 35 15Q38 24 35 33Q24 37 13 33Q10 24 13 15Z', [12, 14, 36, 34, '#ffffff', '#e4d2ff', '#a890d8']); k.line('M13 19Q24 15 36 20M12 24Q24 20 36 25M13 29Q24 25 35 30', '#b49ce0', 1.3).line('M34 31Q43 34 38 43', '#f0e4ff', 1.8); },
    venom(k) { k.glow(24, 28, 19, '#a4f040'); k.shape('M19 7H29V16Q40 21 39 32Q37 43 24 43Q11 43 9 32Q8 21 19 16Z', '#c8e8ec'); k.fill('M11 28Q18 24 24 28T37 27Q39 40 24 41Q10 40 11 28Z', [12, 26, 36, 42, '#d6ff6c', '#6cb030']).shape('M17 4H31V9H17Z', '#a86c5e', 1.6).dot(19, 34, 2, '#f2ffb8').dot(28, 32, 1.4, '#f2ffb8').line('M15 22Q12 26 13 32', '#ffffff', 1.8); },
    gloam_essence(k) { k.glow(24, 24, 23, '#7a48ff'); k.shape('M24 4Q27 14 36 19Q44 30 34 39Q24 46 14 39Q4 29 15 19Q19 14 18 9Q22 11 24 4Z', [12, 8, 36, 44, '#c4a0ff', '#6440c0', '#241458']); k.line('M16 31Q16 22 24 23Q31 25 28 31Q24 35 22 30', '#e4d0ff', 2).spark(33, 13, 4, '#d8c0ff'); },
    chitin(k) { k.shape('M24 5Q41 10 41 26Q36 41 24 44Q12 41 7 26Q7 10 24 5Z', [10, 8, 38, 42, '#9adce0', '#3f7c98', '#1f3a62']); k.line('M24 7V42M9 22Q17 19 24 24Q31 19 39 22M12 33Q18 29 24 33Q30 29 36 33', '#1f3a62', 1.8).line('M13 17Q16 11 21 10', '#e4ffff', 2); },
    ember_core(k) { k.glow(24, 24, 24, '#ff6020'); k.dot(24, 24, 15, [12, 10, 36, 38, '#ffd060', '#f05020', '#701830'], true).line('M14 17L22 22L20 34M22 22L33 17M26 21L34 29', '#fff0a0', 2).dot(23, 22, 3.6, '#ffffff'); },
    frost_core(k) { k.glow(24, 24, 24, '#70d8ff'); k.shape('M24 6L31 13L40 14L38 24L40 34L31 35L24 42L17 35L8 34L10 24L8 14L17 13Z', [10, 8, 38, 40, '#f4ffff', '#80d0f4', '#4060b8']); k.line('M24 13V35M14.5 18.5L33.5 29.5M33.5 18.5L14.5 29.5', '#ffffff', 2).dot(24, 24, 3.4, '#e0ffff'); },
    bloom_core(k) {
      k.glow(24, 24, 24, '#ff60b8');
      for (let i = 0; i < 6; i++) { k.ctx.save(); k.ctx.translate(24, 24); k.ctx.rotate((i * Math.PI) / 3); k.shape('M0 -4Q-9 -12 0 -19Q9 -12 0 -4Z', i % 2 ? '#e0489c' : '#ff86c0', 1.8); k.ctx.restore(); }
      k.dot(24, 24, 6.4, '#ffe08a', true).dot(22.5, 22.5, 2.4, '#ffffff');
    },
    heartshard(k) { k.glow(24, 24, 24, '#ffb830'); k.shape('M24 43L8 26Q5 13 15 9Q21 8 24 15L29 7Q41 7 42 18Q41 28 33 34L29 30Z', [8, 8, 40, 42, '#fff4b8', '#ffb83c', '#e84c50']); k.fill('M24 15L20 27L9 24Q7 13 15 10Q21 9 24 15Z', '#ffffff66').line('M24 15L20 27L24 43M20 27L36 21', '#fff8d8', 1.5).spark(34, 13, 6); },
    berry(k) {
      k.line('M24 6Q20 13 16 20M24 6Q29 13 32 19', INK, 5).line('M24 6Q20 13 16 20M24 6Q29 13 32 19', '#58c790', 2.4); k.shape('M24 8Q33 1 40 8Q32 14 24 8Z', '#3fae82', 1.8);
      for (const [x, y, r] of [[15, 27, 8.4], [33, 27, 8.4], [24, 35, 8.4]]) k.dot(x, y, r, [x - 6, y - 6, x + 6, y + 8, '#ff86ac', '#d42c70', '#841850'], true).dot(x - 2.6, y - 2.8, 2, '#ffe4ec');
    },
    raw_meat(k) { k.line('M31 31L41 41', INK, 9).line('M31 31L41 41', '#fff0dc', 5.4); k.shape('M9 14Q18 3 31 10Q42 20 34 32Q24 40 13 31Q4 24 9 14Z', [8, 8, 36, 36, '#ffa4a0', '#e05c70', '#9c2c54']); k.fill('M13 17Q19 9 27 14Q31 21 25 26Q17 27 13 17Z', '#ffd0c4').line('M15 28Q24 34 32 26', '#ffc8bc', 1.8); },
    roast_meat(k) { k.line('M14 7Q11 4 14 1M23 5Q20 2 23 0', '#ffffff99', 1.6); k.line('M31 31L41 41', INK, 9).line('M31 31L41 41', '#fff0dc', 5.4); k.shape('M9 16Q18 6 31 12Q42 21 34 33Q24 41 13 33Q4 26 9 16Z', [8, 10, 36, 38, '#f4b45c', '#b8602c', '#6a2c30']); k.line('M14 19L25 30M20 15L31 26M12 26L19 33', '#6a2c30', 2.2).line('M13 17Q19 11 26 13', '#ffe0a0', 2.2); },
    glow_stew(k) { k.glow(24, 20, 20, '#40f0d0'); k.shape('M5 21H43Q42 37 31 41H17Q6 37 5 21Z', [6, 22, 42, 40, '#a86cb8', '#6a408c', '#38245c']); k.shape('M5 21Q24 12 43 21Q24 30 5 21Z', [8, 16, 40, 26, '#c8fff0', '#34c8b8'], 1.8); k.dot(18, 20, 3, '#ff80a8').dot(29, 22, 2.4, '#ffffff').dot(25, 18, 2, '#118a98').line('M16 10Q13 6 17 2M29 10Q26 6 30 2', '#b8fff0', 2).line('M12 31Q24 36 36 31', '#c898dc', 1.6); },
    baked_mushroom(k) { k.glow(24, 24, 20, '#ffb040'); k.shape('M18 24H30L33 42H15Z', [14, 24, 34, 42, '#fff0d0', '#d8a878']); k.shape('M6 25Q8 7 24 7Q40 7 42 25Q24 31 6 25Z', [8, 8, 40, 30, '#ffd890', '#d8843c', '#8c4430']); k.dot(17, 17, 3, '#7ff0d8').dot(29, 14, 2.4, '#7ff0d8').dot(33, 21, 2, '#7ff0d8'); },
    berry_tart(k) { k.shape('M5 24H43L37 40H11Z', [6, 24, 42, 40, '#f4c880', '#c07a44']); k.shape('M4 24Q24 8 44 24Q24 33 4 24Z', [6, 12, 42, 30, '#ff7ca4', '#b02458'], 2); k.line('M12 22L33 27M20 17L39 23M36 18L14 27M28 15L8 23', '#ffdc98', 2.4).dot(24, 14, 3.4, '#ff86ac', true); },
    honeyfruit(k) { k.glow(24, 26, 21, '#ffb030'); k.shape('M24 12Q41 10 40 27Q37 42 24 43Q11 42 8 27Q7 10 24 12Z', [10, 12, 38, 42, '#fff09c', '#ffb23c', '#d8602c']); k.shape('M23 13Q22 5 33 4Q34 11 25 14Z', '#48b88a', 1.8); k.fill('M12 23Q18 18 24 23T36 22L37 18Q30 10 24 14Q14 10 11 18Z', '#fff6c8bb').dot(17, 32, 2, '#fff6c8').dot(28, 35, 1.6, '#fff6c8').dot(31, 28, 1.5, '#fff6c8'); },
    sunbow(k) { k.glow(25, 23, 22, '#ffc848'); k.line('M11 7L40 37', '#fff8d0', 1.6); k.shape('M8 5Q33 1 43 40L38 41Q37 27 29 19Q21 11 7 10Z', edge('sunbrass')); k.shape('M27 13L36 21L31 26L23 18Z', '#3f8f8c', 1.8).dot(30, 19, 2.4, '#fff4b0').spark(10, 8, 5).spark(39, 39, 5); },
    light_bolt(k) { k.glow(32, 16, 16, '#fff070'); k.line('M9 39L31 17', INK, 5.6).line('M9 39L31 17', '#f8d470', 2.8); k.shape('M42 5L38 21L31 23L25 17L27 10Z', [26, 6, 40, 22, '#ffffff', '#ffe868', '#f09c38'], 2); k.shape('M6 33L14 31L17 34L15 42L11 38Z', '#7cd8e4', 1.7); },
    glider(k) { k.shape('M4 26Q11 8 24 9Q37 8 44 26Q34 21 24 28Q14 21 4 26Z', [4, 8, 44, 28, '#a4f4dc', '#3ca8b0', '#6c58c0']); k.line('M24 9V28M24 10Q14 14 12 23M24 10Q34 14 36 23', '#eafff8', 1.5); k.line('M15 24L24 40L33 24M19 35H29', INK, 4.6).line('M15 24L24 40L33 24M19 35H29', '#d89a64', 2.2); },
    grapple(k) { k.line('M8 41Q4 30 14 30Q24 32 20 23', '#8a70b8', 4).line('M8 41Q4 30 14 30Q24 32 20 23', '#f4eaff', 1.8); k.line('M20 26L31 15', INK, 8).line('M20 26L31 15', '#b9743a', 4.6); k.shape('M29 11L42 5L36 18Z', edge('sunbrass'), 1.8); k.line('M31 15Q19 10 17 18M32 16Q38 27 30 30', INK, 6.4).line('M31 15Q19 10 17 18M32 16Q38 27 30 30', '#f4c04c', 3.2); k.dot(31, 16, 3, '#7fe8f0', true); },
    emberbomb(k) { k.glow(24, 26, 22, '#ff5a20'); k.dot(23, 28, 14, [12, 14, 34, 42, '#6a4468', '#36213e', '#1a1026'], true); k.line('M13 24Q20 29 17 38M29 16Q25 25 35 31', '#ff8a34', 2.6).line('M13 24Q20 29 17 38M29 16Q25 25 35 31', '#fff0a0', 1); k.line('M29 15Q32 7 38 9', INK, 5).line('M29 15Q32 7 38 9', '#d89a64', 2.4).spark(39, 9, 8, '#ffb040').spark(39, 9, 4); },
    sunbrass_armor(k) {
      cuirass(k, METAL.sunbrass); k.dot(24, 21, 4.6, '#fff6c4', true);
      for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4, c = Math.cos(a), s = Math.sin(a); k.line(`M${24 + c * 6} ${21 + s * 6}L${24 + c * 9} ${21 + s * 9}`, '#fff6c4', 1.5); }
    },
    voidglass_armor(k) { k.glow(24, 24, 24, '#8a3cff'); k.shape('M9 12L5 3L16 8ZM39 12L43 3L32 8Z', '#8a4ce0', 1.6); cuirass(k, METAL.voidglass); k.shape('M24 15L29 22L24 31L19 22Z', '#e8ccff', 1.6); },
    circuit_chip(k) { k.glow(24, 24, 22, '#30d8ff'); k.line('M8 16H40M8 24H40M8 32H40M16 8V40M24 8V40M32 8V40', INK, 5).line('M8 16H40M8 24H40M8 32H40M16 8V40M24 8V40M32 8V40', '#f0c060', 2.4); k.shape('M13 11H35L37 13V35L35 37H13L11 35V13Z', [12, 12, 36, 36, '#4a5a98', '#262e58', '#141a38']); k.shape('M19 18H29V30H19Z', [19, 18, 29, 30, '#d8ffff', '#38d0f0'], 0.9).line('M14 14H18V18M34 34H30V30M14 34V28H19M34 14V20H29', '#ff7ae4', 1.5); },
    prism_dust(k) { k.glow(24, 28, 22, '#ff90dc'); k.shape('M5 38Q12 34 17 26Q21 17 26 19Q30 20 33 28Q37 35 43 38Q34 43 24 43Q12 43 5 38Z', [8, 20, 40, 42, '#ffe8f8', '#c8a0ff', '#6cc8f4']); k.shape('M16 32L20 28L23 33L19 37Z', '#8cffd8', 0.8).shape('M28 30L33 32L30 37L26 35Z', '#ff9cd4', 0.8).spark(24, 11, 6).spark(12, 18, 4, '#c8b0ff').spark(37, 17, 5, '#a0f0ff').spark(31, 6, 3, '#ffd0ec'); },
    void_silk(k) { k.glow(24, 24, 23, '#8840e0'); k.shape('M9 15Q24 4 39 15Q44 24 39 33Q24 44 9 33Q4 24 9 15Z', [8, 8, 40, 40, '#8c58d0', '#3c1c70', '#160a30']); k.line('M9 18Q24 8 39 18M7 24Q24 15 41 24M9 30Q24 22 39 30M14 35Q24 30 34 35', '#c8a0ff', 1.5).line('M38 32Q46 36 40 45', '#c8a0ff', 2).dot(18, 17, 1, '#ffffff').dot(30, 27, 1, '#ffffff').dot(17, 31, 0.9, '#8cd8ff').spark(31, 14, 4); },
    lumen_gel(k) { k.glow(24, 26, 23, '#90f060'); k.shape('M24 5Q28 14 36 21Q43 31 36 39Q30 44 24 44Q18 44 12 39Q5 31 12 21Q20 14 24 5Z', [12, 8, 36, 44, '#f4ffc8', '#94e868', '#2a9880']); k.dot(19, 32, 4, '#d8ffb0').dot(29, 29, 2.6, '#f4ffd8').dot(27, 37, 1.8, '#d8ffb0').line('M15 26Q18 19 22 16', '#ffffff', 2.4); },
    energy_cell(k) { k.glow(24, 25, 23, '#30f0d0'); k.shape('M19 4H29V10H19Z', '#c8d4e4', 1.8).shape('M13 9H35V41L32 44H16L13 41Z', [13, 9, 35, 44, '#7888b0', '#3c4870', '#1c2444']); k.shape('M17 15H31V37H17Z', [17, 15, 31, 37, '#e8fff8', '#48f0d0', '#129098'], 1).fill('M26 17L19 27H24L21 35L29 24H24Z', '#ffffff').line('M14 12H34M14 40H34', '#ff9a4c', 2); },
    jetpack(k) { k.glow(15, 41, 11, '#ff8030').glow(33, 41, 11, '#ff8030'); k.fill('M10 35H20L15 47ZM28 35H38L33 47Z', [10, 35, 10, 47, '#fff4b0', '#ff7a30']); for (const x of [15, 33]) k.shape(`M${x - 7} 14Q${x} 0 ${x + 7} 14V31L${x + 4} 36H${x - 4}L${x - 7} 31Z`, [x - 7, 6, x + 7, 34, '#f4f8fc', '#a8b8d0', '#56648c']).line(`M${x - 6} 26H${x + 6}`, '#ff9a4c', 3).line(`M${x - 3} 12V22`, '#ffffff', 1.8); k.shape('M20 14H28V29H20Z', [20, 14, 28, 29, '#5a6c9c', '#2c3660'], 1.8).dot(24, 21, 2.8, '#5ff4ff'); },
    nano_armor(k) { k.glow(24, 24, 24, '#30d8f0'); cuirass(k, ['#dcfcff', '#4c90b8', '#1c2c5c', '#ffffff']); k.line('M24 14V21L17 25V36M24 21L31 25V36M12 16L17 25M36 16L31 25', '#7cf8ff', 1.6).shape('M24 16L29 21L24 26L19 21Z', '#ff7ae4', 1.2).dot(24, 21, 1.6, '#ffffff'); },
    arc_blade(k) { k.glow(29, 18, 21, '#30d0ff'); k.line('M7 41L16 32', INK, 8).line('M7 41L16 32', '#46548c', 4.6); k.shape('M14 30L37 5L43 4L42 11L18 34Z', [16, 32, 42, 5, '#38b8f0', '#b0ffff', '#ffffff'], 2); k.line('M18 30L24 26L25 21L31 18L32 13L39 8', '#ffffff', 1.7).shape('M9 25L15 26L22 33L23 39L17 34L14 31Z', [9, 25, 23, 39, '#ff9ae8', '#b83c98'], 1.8).dot(7, 41, 2.6, '#5ff4ff', true); },
    arc_pick(k) { k.glow(32, 16, 20, '#30d0ff'); k.line('M8 41L31 17', INK, 7.8).line('M8 41L31 17', '#46548c', 4.6).line('M12 37L17 32M20 29L25 24', '#ff7ae4', 1.8); k.shape('M9 11Q20 5 30 9L39 18Q43 28 37 39Q36 29 30 21L27 18Q19 12 9 11Z', [10, 8, 40, 36, '#ffffff', '#7cf0ff', '#2c88d0'], 2.2); k.line('M16 9L22 11L26 9L31 14L36 15L36 22L39 27', '#ffffff', 1.4).shape('M25 13L35 23L31 26L22 17Z', '#2c3660', 1.4).dot(28.5, 19.5, 2.2, '#ff7ae4'); },
    plasma_caster(k) { k.glow(36, 15, 16, '#ff50d8'); k.shape('M12 26L20 24L22 40L14 42Z', '#46548c'); k.shape('M5 17L26 11L39 11L42 14V20L38 23L25 24L8 29Z', [6, 10, 40, 28, '#e8f0fa', '#94a4c8', '#46548c']); k.shape('M19 15L34 13V19L21 21Z', [19, 14, 34, 20, '#ffffff', '#ff8cec', '#b82c98'], 1).line('M24 14V20M29 13.5V19.5', '#ffffff', 1.2).dot(42, 17, 3, '#ffd0f8').line('M8 20L15 18', '#5ff4ff', 2); },
    glint(k) {
      k.glow(24, 24, 24, '#ffb040'); k.shape('M17 6H31L42 17V31L31 42H17L6 31V17Z', [8, 8, 40, 40, '#fff2b4', '#ffb844', '#d0603c']);
      k.fill('M17 6H31L28 15H20ZM6 17L17 6L20 15L15 20Z', '#ffffff77').fill('M42 31L31 42L28 33L33 28ZM31 42H17L20 33H28Z', '#a83c4455').shape('M20 15H28L33 20V28L28 33H20L15 28V20Z', [16, 16, 32, 32, '#fffbe0', '#ffd468', '#f09040'], 0.9).spark(24, 24, 7).spark(37, 10, 5);
    },
    wyrm_crown(k) { k.glow(24, 24, 24, '#ff70c0'); k.shape('M7 37Q3 20 10 8Q13 18 18 22Q18 11 24 4Q30 11 30 22Q35 18 38 8Q45 20 41 37Q24 43 7 37Z', [8, 6, 40, 40, '#ffe8a0', '#e09850', '#702858']); k.line('M9 32Q24 38 39 32', '#fff0b8', 2).dot(24, 26, 4, '#ff5c9c', true).dot(13, 28, 2.4, '#8ce4ff', true).dot(35, 28, 2.4, '#8affc0', true).spark(24, 25, 3); },
  };

  // Eggs share a shell; each creature has its own markings, painted inside the shell's outline.
  const SHELL = 'M24 4Q36 6 40 25Q42 43 24 44Q6 43 8 25Q12 6 24 4Z';
  const EGG_MARKS = {
    mossback(k, a, b) { k.fill('M4 4H44V18Q38 26 33 19Q28 28 23 20Q17 29 13 20Q9 25 4 19Z', '#4f9c6c').fill('M16 30L23 27L29 31L27 38L18 38Z', a).line('M9 33L14 35M34 34L40 31', a, 2.4).dot(17, 14, 2.6, b).dot(30, 12, 2, b); },
    lumifox(k, a, b) { k.fill('M4 46V33Q12 26 17 34Q21 25 26 33Q32 24 36 33Q40 28 44 32V46Z', a).line('M17 13Q22 9 25 14T33 13M15 21Q21 17 25 22T35 20', a, 1.8).spark(24, 27, 6, b); },
    puffalo(k, a, b) { for (const [x, y, r] of [[13, 19, 6], [23, 14, 7], [34, 20, 6], [15, 32, 7], [26, 29, 7.6], [36, 33, 5]]) k.dot(x, y + 1.6, r, b).dot(x, y, r, a); k.line('M20 13Q23 10 26 13M22 28Q26 25 29 29', b, 1.6); },
    skyray(k, a, b) { k.fill('M5 28Q15 14 24 25Q33 14 43 28Q33 26 24 38Q15 26 5 28Z', a).line('M24 34V44', a, 2.4).dot(18, 25, 1.6, '#3c3f9c').dot(30, 25, 1.6, '#3c3f9c').dot(16, 13, 1.8, b).dot(25, 10, 1.4, b).dot(33, 15, 1.8, b); },
    glimmerhop(k, a, b) { for (const [x, y, r] of [[15, 16, 4], [29, 13, 3.4], [35, 25, 4], [21, 27, 4.6], [13, 33, 3], [30, 36, 3.6]]) k.dot(x, y, r, b).dot(x, y, r * 0.5, a); k.spark(24, 18, 4); },
    dunestrider(k, a, b) { k.line('M4 17Q14 11 24 17T44 16M4 25Q14 19 24 25T44 24M4 33Q14 27 24 33T44 32', a, 3).line('M4 21Q14 15 24 21T44 20M4 29Q14 23 24 29T44 28', b, 1.4); },
    crystalhart(k, a, b) { k.line('M24 40V24M24 30L15 22V13M15 22L9 20M24 27L33 20V11M33 20L39 19', a, 3).line('M24 40V24M24 30L15 22V13M24 27L33 20V11', b, 1).spark(24, 15, 5, a); },
    driftjelly(k, a, b) { k.fill('M11 24Q12 10 24 10Q36 10 37 24Q33 21 30 24Q27 21 24 24Q21 21 18 24Q15 21 11 24Z', a).line('M16 26Q13 32 17 40M24 26Q21 34 25 42M32 26Q35 32 31 40', b, 2).dot(20, 17, 1.8, b).dot(28, 16, 1.4, b); },
    gloamling(k, a, b) { k.fill('M4 46V32Q10 26 14 33Q18 24 24 32Q30 23 34 32Q39 27 44 33V46Z', '#0d0824').fill('M12 20L21 23L14 26ZM36 20L27 23L34 26Z', b).line('M20 11Q24 7 27 11Q29 15 24 15', a, 1.8); },
    thornmaw(k, a, b) { k.fill('M5 24H43Q34 38 24 38Q14 38 5 24Z', a).fill('M9 24L12 31L15 24ZM17 24L20 32L23 24ZM25 24L28 32L31 24ZM33 24L36 31L39 24Z', b).line('M14 17L17 12M23 14L24 8M32 17L31 11', '#e4f0a0', 2.4); },
    lantern_widow(k, a, b) { k.glow(24, 27, 14, a); k.fill('M24 17L32 26L24 37L16 26Z', a).fill('M24 21L28 26L24 32L20 26Z', b).line('M16 26Q8 22 7 13M16 28Q8 30 9 40M32 26Q40 22 41 13M32 28Q40 30 39 40', '#a4748c', 1.8).dot(20, 12, 1.4, '#ff5c5c').dot(28, 12, 1.4, '#ff5c5c'); },
    shardback(k, a, b) { k.shape('M9 26L14 11L20 23L25 6L30 22L37 13L40 28Z', [10, 8, 38, 30, a, b], 1.2).line('M9 33Q24 27 40 33M12 39Q24 34 37 39', '#203a60', 2); },
    mirewisp(k, a, b) { k.glow(24, 25, 16, b); k.line('M24 40Q10 36 14 24Q19 13 30 18Q36 25 28 30Q20 32 22 25', a, 3).dot(14, 13, 1.8, b).dot(35, 14, 1.5, b).dot(37, 33, 2, b); },
    hoverling(k, a, b) { k.shape('M6 24Q24 16 42 24V31Q24 24 6 31Z', '#40588c', 1).dot(15, 25, 2.2, a).dot(24, 23.4, 2.6, a).dot(33, 25, 2.2, a).line('M17 13Q24 9 31 13', b, 2.4).line('M14 37H20M22 39H26M28 37H34', b, 2.4); },
    prismback(k, a, b) { k.fill('M8 34L14 18L20 34ZM28 34L34 18L40 34Z', a).fill('M16 34L24 9L32 34Z', b).fill('M24 9L32 34H25Z', '#ffffff77').line('M6 36Q24 31 42 36', '#7c78c8', 2.4).spark(24, 21, 4); },
    petalwing(k, a, b) { for (const [x, y] of [[-8, -7], [8, -7], [-6, 6], [6, 6]]) k.fill(`M24 24Q${24 + x * 2} ${24 + y * 0.6} ${24 + x * 1.3} ${24 + y * 1.8}Q${24 + x * 0.3} ${24 + y * 1.9} 24 24Z`, a); k.line('M24 17V33', '#b8709c', 2.4).dot(17, 16, 1.8, b).dot(31, 16, 1.8, b).dot(19, 32, 1.5, b).dot(29, 32, 1.5, b); },
    tidestrider(k, a, b) { k.fill('M4 46V30Q10 23 16 29Q18 21 26 27Q32 20 36 28Q40 25 44 29V46Z', '#1f6c94').line('M5 30Q10 23 16 29Q18 21 26 27Q32 20 36 28Q40 25 43 29', a, 2.4).line('M9 38Q16 33 23 38T38 38', a, 1.6).dot(18, 15, 2.6, b).dot(28, 12, 2, b).dot(33, 18, 1.5, b); },
    arcsentry(k, a, b) { k.line('M24 4V14M24 34V44M8 24H15M33 24H41M13 13L18 18M35 13L30 18', a, 1.8).dot(24, 24, 9, '#0c1028').line('M15 24A9 9 0 0 1 33 24', a, 2).dot(24, 24, 4.6, b).dot(24, 24, 2, '#ffffff').line('M13 35H18V39M35 35H30V39', a, 1.6); },
    nullshade(k, a, b) { k.glow(24, 24, 15, '#a050ff'); k.dot(24, 24, 9.4, '#000000').line('M12 29Q9 15 24 12Q38 13 37 24M36 20Q39 33 24 36Q14 36 11 28', a, 2).dot(15, 12, 0.9, b).dot(35, 13, 1, b).dot(12, 35, 1, b).dot(35, 36, 0.9, b).dot(26, 40, 0.8, b); },
    sporehulk(k, a, b) { k.fill('M8 24Q9 12 20 14Q28 5 35 14Q42 17 41 25Q24 20 8 24Z', a).dot(17, 18, 2.2, b).dot(27, 14, 2.6, b).dot(35, 20, 1.8, b).line('M14 26V33M21 25V37M28 25V34M35 26V32', '#28484c', 2.2).dot(17, 39, 1.4, b).dot(31, 38, 1.6, b); },
    prism_stalker(k, a, b) { k.fill('M4 32L15 10L19 24L26 6L30 24L38 13L44 34L24 40Z', '#3c2c7c').fill('M15 10L19 24L12 30ZM26 6L30 24L22 28ZM38 13L40 29L32 28Z', a).fill('M14 32L22 34L15 36ZM34 32L26 34L33 36Z', b); },
    screechwing(k, a, b) { k.fill('M24 21L8 12Q9 22 5 30L14 28L17 35L24 29L31 35L34 28L43 30Q39 22 40 12Z', a).dot(20, 25, 1.9, b).dot(28, 25, 1.9, b).line('M20 12L24 8L28 12M20 39L24 36L28 39', b, 1.8); },
  };
  function drawEgg(k, species) {
    const [, shell, a, b] = EGGS[species], ctx = k.ctx;
    k.glow(24, 24, 24, shell[1]); k.shape(SHELL, [12, 6, 36, 44, shell[0], shell[1], shell[2]]);
    ctx.save(); ctx.clip(new Path2D(SHELL));
    EGG_MARKS[species](k, a, b);
    k.line('M41 18Q43 40 24 43Q14 43 9 37', '#1d153344', 5); ctx.restore(); // rounded shade under the belly
    k.line('M14 18Q16 10 21 8', '#ffffffbb', 2.4);
  }

  function drawBlockIcon(ctx, b) {
    const tiles = GW.makeTiles();
    ctx.imageSmoothingEnabled = false;
    if (b.kind === 'cross') { ctx.drawImage(tiles[b.tiles[1]], 2, 2, 44, 44); return; }
    const face = (t, m, shade) => {
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.drawImage(tiles[t], 0, 0, TS, TS);
      ctx.globalCompositeOperation = 'source-atop'; ctx.fillStyle = shade; ctx.fillRect(0, 0, TS, TS); ctx.globalCompositeOperation = 'source-over';
    };
    const w = 20 / TS, h = 10 / TS, v = 23 / TS;
    face(b.front === 4 ? b.frontTile : b.tiles[1], [w, h, 0, v, 4, 13], 'rgba(28,18,70,.16)');
    face(b.tiles[1], [w, -h, 0, v, 24, 23], 'rgba(20,10,60,.4)');
    face(b.tiles[0], [w, h, -w, h, 24, 3], 'rgba(255,250,220,.1)');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Shaped blocks: every box drawn in the same three-quarter view, back to front, scaled to fit. */
  function drawShapeIcon(ctx, parts) {
    const tiles = GW.makeTiles(), list = [];
    for (const [id, ox, oy, oz] of parts) for (const q of blocks[id].boxes) list.push({ q: q.map((v, i) => (i < 6 ? v + [ox, oy, oz][i % 3] * 8 : v)), o: [ox * 8, oy * 8, oz * 8], t: q[6] || blocks[id].tiles });
    const px = (x, z) => (x - z) * 2.5, py = (x, y, z) => (x + z) * 1.25 - y * 2.9;
    let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
    for (const { q } of list) for (const x of [q[0], q[3]]) for (const y of [q[1], q[4]]) for (const z of [q[2], q[5]]) { a = Math.min(a, px(x, z)); c = Math.max(c, px(x, z)); b = Math.min(b, py(x, y, z)); d = Math.max(d, py(x, y, z)); }
    const s = Math.min(44 / (c - a), 44 / (d - b), 1.25), X = 24 - (a + c) / 2 * s, Y = 24 - (b + d) / 2 * s;
    ctx.imageSmoothingEnabled = false;
    list.sort((m, n) => m.q[0] + m.q[1] + m.q[2] + m.q[3] + m.q[4] + m.q[5] - (n.q[0] + n.q[1] + n.q[2] + n.q[3] + n.q[4] + n.q[5]));
    const face = (t, u, v, du, dv, at, ux, uy, vx, vy, shade) => { // one eighth of a block is four pixels of tile
      ctx.setTransform(ux * s, uy * s, vx * s, vy * s, X + px(at[0], at[2]) * s, Y + py(...at) * s);
      ctx.drawImage(tiles[t], u * 4, v * 4, du * 4, dv * 4, 0, 0, du, dv);
      ctx.globalCompositeOperation = 'source-atop'; ctx.fillStyle = shade; ctx.fillRect(0, 0, du, dv); ctx.globalCompositeOperation = 'source-over';
    };
    for (const { q: [x0, y0, z0, x1, y1, z1], o, t } of list) {
      face(t[1], x0 - o[0], 8 - (y1 - o[1]), x1 - x0, y1 - y0, [x0, y1, z1], 2.5, 1.25, 0, 2.9, 'rgba(28,18,70,.16)');
      face(t[1], 8 - (z1 - o[2]), 8 - (y1 - o[1]), z1 - z0, y1 - y0, [x1, y1, z1], 2.5, -1.25, 0, 2.9, 'rgba(20,10,60,.4)');
      face(t[0], x0 - o[0], z0 - o[2], x1 - x0, z1 - z0, [x0, y1, z0], 2.5, 1.25, -2.5, 1.25, 'rgba(255,250,220,.1)');
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  const icons = new Map();
  GW.itemIcon = (key) => {
    let cv = icons.get(key);
    if (cv) return cv;
    cv = document.createElement('canvas');
    cv.width = cv.height = 48;
    const ctx = cv.getContext('2d'), it = items[key];
    if (it && it.type === 'block' && blocks[it.block].kind === 'shape') drawShapeIcon(ctx, it.icon || [[it.block, 0, 0, 0]]);
    else if (it && it.type === 'block') drawBlockIcon(ctx, blocks[it.block]);
    else {
      const k = kit(ctx), m = /^(wood|stone|sunbrass|voidglass)_(pick|axe|shovel|blade)$/.exec(key);
      if (m) TOOL_ART[m[2]](k, m[1]);
      else if (it && it.egg) drawEgg(k, it.egg);
      else if (ART[key]) ART[key](k);
      else k.dot(24, 24, 12, it ? it.color : '#8fa0c0', true);
    }
    icons.set(key, cv);
    return cv;
  };
})();
