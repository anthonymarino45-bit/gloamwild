// Gloamwild creatures: animals, monsters, elites and Vorrakai, the Eclipse Wyrm.
// Everything is original and built from boxes that are posed procedurally every frame.
// Model space: feet at the origin, Y up, facing -Z (yaw 0), +X is the creature's right.
//
// Co-op: the host simulates; snapshot()/applySnapshot() mirror everything to guests, whose
// creatures are puppets that are only interpolated and animated (see "networking" below).
(() => {
  'use strict';
  const GW = window.GW = window.GW || {};

  // ------------------------------------------------------------------ maths
  const PI = Math.PI, TAU = PI * 2;
  const { sin, cos, sqrt, abs, min, max, floor, atan2, exp, hypot } = Math;
  const rnd = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
  const irnd = (a, b) => floor(rnd(a, b + 1));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const damp = (rate, dt) => 1 - exp(-rate * dt);
  const wrap = (a) => { a = (a + PI) % TAU; if (a < 0) a += TAU; return a - PI; };
  const yawTo = (dx, dz) => atan2(-dx, -dz);
  const chance = (perSecond, dt) => Math.random() < perSecond * dt;
  const round2 = (v) => Math.round(v * 100) / 100;
  const HASH = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const s = sin(i * 127.1 + 11.7) * 43758.5453; HASH[i] = s - floor(s); }

  // ------------------------------------------------- matrix stack + box pen
  const stack = [];
  for (let i = 0; i < 24; i++) { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; stack.push(m); }
  let depth = 0, cur = stack[0];
  const out = new Float32Array(16); out[15] = 1;
  let R = null;
  // Pen state for the creature being drawn: light, hurt flash, dissolve, tint and running box index.
  let penLight = 1, penFlash = 0, penGone = 0, penTint = 1, penIndex = 0;

  function identity() {
    depth = 0; cur = stack[0]; cur.fill(0); cur[0] = cur[5] = cur[10] = cur[15] = 1;
  }
  function push() { const n = stack[++depth]; n.set(cur); cur = n; }
  function pop() { cur = stack[--depth]; }
  function T(x, y, z) {
    const m = cur;
    m[12] += m[0] * x + m[4] * y + m[8] * z;
    m[13] += m[1] * x + m[5] * y + m[9] * z;
    m[14] += m[2] * x + m[6] * y + m[10] * z;
  }
  function SC(x, y, z) {
    const m = cur;
    m[0] *= x; m[1] *= x; m[2] *= x; m[4] *= y; m[5] *= y; m[6] *= y; m[8] *= z; m[9] *= z; m[10] *= z;
  }
  // Positive RX tips the nose (-Z) up and swings a hanging leg forward.
  function RX(a) {
    const m = cur, c = cos(a), s = sin(a);
    for (let i = 0; i < 3; i++) { const p = m[4 + i], q = m[8 + i]; m[4 + i] = p * c + q * s; m[8 + i] = q * c - p * s; }
  }
  // Positive RY turns left, matching the game's yaw.
  function RY(a) {
    const m = cur, c = cos(a), s = sin(a);
    for (let i = 0; i < 3; i++) { const p = m[i], q = m[8 + i]; m[i] = p * c - q * s; m[8 + i] = p * s + q * c; }
  }
  // Positive RZ lifts the +X side.
  function RZ(a) {
    const m = cur, c = cos(a), s = sin(a);
    for (let i = 0; i < 3; i++) { const p = m[i], q = m[4 + i]; m[i] = p * c + q * s; m[4 + i] = q * c - p * s; }
  }
  /** Box centred at x,y,z in the current space. */
  function B(x, y, z, w, h, d, col, e = 0) {
    const m = cur, o = out, hv = HASH[penIndex++ & 255];
    if (penGone > 0) {
      const k = (hv * 0.7 + 0.3 - penGone) * 4;
      if (k <= 0) return;
      if (k < 1) { w *= k; h *= k; d *= k; y += (1 - k) * 0.5; }
    }
    o[0] = m[0] * w; o[1] = m[1] * w; o[2] = m[2] * w;
    o[4] = m[4] * h; o[5] = m[5] * h; o[6] = m[6] * h;
    o[8] = m[8] * d; o[9] = m[9] * d; o[10] = m[10] * d;
    o[12] = m[0] * x + m[4] * y + m[8] * z + m[12];
    o[13] = m[1] * x + m[5] * y + m[9] * z + m[13];
    o[14] = m[2] * x + m[6] * y + m[10] * z + m[14];
    const v = (0.92 + hv * 0.16) * penTint;
    R.box(o, col[0] * v, col[1] * v, col[2] * v, e, penLight, penFlash);
  }
  /** Box rotated about its own centre. */
  function BR(x, y, z, rx, ry, rz, w, h, d, col, e = 0) {
    push(); T(x, y, z);
    if (ry) RY(ry); if (rx) RX(rx); if (rz) RZ(rz);
    B(0, 0, 0, w, h, d, col, e); pop();
  }
  /** World-space limb between two points (used for IK legs). */
  function bone(ax, ay, az, bx, by, bz, w, h, col, e = 0) {
    let zx = bx - ax, zy = by - ay, zz = bz - az;
    const len = hypot(zx, zy, zz) || 0.001;
    zx /= len; zy /= len; zz /= len;
    let xx = zz, xz = -zx;
    const xl = hypot(xx, xz);
    if (xl < 0.001) { xx = 1; xz = 0; } else { xx /= xl; xz /= xl; }
    const yx = zy * xz, yy = zz * xx - zx * xz, yz = -zy * xx;
    push();
    const m = cur;
    m[0] = xx; m[1] = 0; m[2] = xz; m[4] = yx; m[5] = yy; m[6] = yz; m[8] = zx; m[9] = zy; m[10] = zz;
    m[12] = (ax + bx) / 2; m[13] = (ay + by) / 2; m[14] = (az + bz) / 2;
    B(0, 0, 0, w, h, len, col, e);
    pop();
  }

  // ---------------------------------------------------------------- palette
  const K = {
    shell: [0.30, 0.26, 0.16], shell2: [0.42, 0.34, 0.19], moss: [0.20, 0.46, 0.22], moss2: [0.30, 0.60, 0.30],
    skin: [0.36, 0.44, 0.30], skinLt: [0.50, 0.56, 0.38], nail: [0.74, 0.70, 0.54], amber: [1.0, 0.68, 0.22],
    coral: [0.96, 0.42, 0.38], violet: [0.62, 0.38, 0.92], cyan: [0.30, 0.95, 0.95], aqua: [0.36, 1.0, 0.78],
    stem: [0.78, 0.80, 0.66], ink: [0.05, 0.05, 0.09], white: [0.96, 0.97, 0.94],
    foxA: [0.17, 0.19, 0.42], foxB: [0.27, 0.27, 0.56], foxC: [0.88, 0.84, 0.82],
    woolA: [0.80, 0.70, 0.90], woolB: [0.92, 0.84, 0.95], woolC: [0.66, 0.55, 0.82], face: [0.38, 0.28, 0.38], horn: [0.95, 0.66, 0.52],
    rayTop: [0.08, 0.30, 0.42], rayTop2: [0.12, 0.42, 0.54], rayBelly: [0.72, 0.86, 0.88],
    frogA: [0.16, 0.50, 0.40], frogB: [0.26, 0.66, 0.46], frogBelly: [0.80, 0.86, 0.58], lampA: [1.0, 0.82, 0.32],
    birdA: [0.74, 0.34, 0.20], birdB: [0.88, 0.54, 0.26], birdC: [0.12, 0.44, 0.48], birdLeg: [0.80, 0.62, 0.36], beak: [0.22, 0.17, 0.20],
    hartA: [0.76, 0.58, 0.58], hartB: [0.90, 0.80, 0.78], hartC: [0.44, 0.31, 0.38], crysP: [0.98, 0.52, 0.86], crysB: [0.50, 0.80, 1.0],
    jelA: [0.40, 0.52, 0.98], jelB: [0.70, 0.46, 0.98], jelC: [0.52, 0.96, 0.96],
    gloA: [0.07, 0.05, 0.14], gloB: [0.14, 0.09, 0.26], gloC: [0.30, 0.18, 0.50], moon: [0.86, 0.90, 1.0], stone: [0.34, 0.33, 0.42],
    vine: [0.14, 0.34, 0.16], vine2: [0.22, 0.48, 0.20], thorn: [0.72, 0.62, 0.42], gum: [0.62, 0.10, 0.22], petal: [0.94, 0.36, 0.52], petal2: [0.98, 0.64, 0.62],
    widA: [0.09, 0.07, 0.10], widB: [0.20, 0.12, 0.17], widC: [0.40, 0.18, 0.16], lamp: [1.0, 0.62, 0.20], silk: [0.86, 0.88, 0.94],
    shaA: [0.20, 0.23, 0.32], shaB: [0.30, 0.35, 0.46], shaC: [0.44, 0.92, 0.88], shaD: [0.60, 0.48, 0.42],
    mirA: [0.13, 0.25, 0.20], mirB: [0.22, 0.38, 0.26], mirC: [0.62, 1.0, 0.36], bone: [0.80, 0.80, 0.66],
    batA: [0.20, 0.10, 0.18], batB: [0.40, 0.14, 0.26], batC: [0.66, 0.26, 0.32], red: [1.0, 0.26, 0.20],
    basA: [0.13, 0.11, 0.12], basB: [0.22, 0.18, 0.18], basC: [0.32, 0.25, 0.23], lava: [1.0, 0.42, 0.08], lavaHot: [1.0, 0.80, 0.32],
    iceA: [0.52, 0.74, 0.90], iceB: [0.76, 0.90, 0.98], iceC: [0.26, 0.42, 0.66], iceGlow: [0.50, 0.92, 1.0],
    quA: [0.18, 0.28, 0.16], quB: [0.32, 0.24, 0.18], quC: [0.52, 0.12, 0.34], pollen: [1.0, 0.88, 0.40],
    wyA: [0.06, 0.05, 0.11], wyB: [0.13, 0.10, 0.22], wyC: [0.26, 0.17, 0.36], gold: [1.0, 0.72, 0.26], corona: [1.0, 0.90, 0.66], heart: [1.0, 0.28, 0.46],
    leather: [0.42, 0.23, 0.15], cloth: [0.18, 0.48, 0.52],
    pearl: [0.84, 0.87, 0.92], pearl2: [0.58, 0.64, 0.76], fin: [0.44, 0.72, 0.96], fin2: [0.72, 0.56, 0.98],
    slugA: [0.50, 0.40, 0.58], slugB: [0.62, 0.50, 0.68], slugC: [0.86, 0.72, 0.80], crys1: [0.22, 0.22, 0.48], crys2: [0.34, 0.32, 0.62],
    fuzzA: [0.74, 0.60, 0.50], fuzzB: [0.95, 0.88, 0.78], blush: [0.98, 0.50, 0.62], eyeP: [0.42, 0.20, 0.50],
    tideA: [0.14, 0.36, 0.50], tideB: [0.20, 0.50, 0.60], tideC: [0.95, 0.62, 0.36], tideD: [0.82, 0.88, 0.80],
    metA: [0.34, 0.37, 0.44], metB: [0.60, 0.64, 0.70], metC: [0.16, 0.17, 0.22],
    voidA: [0.05, 0.03, 0.10], voidB: [0.12, 0.07, 0.22], voidC: [0.68, 0.40, 1.0],
    mudA: [0.20, 0.27, 0.22], mudB: [0.30, 0.38, 0.28], belly: [0.52, 0.72, 0.42], spore: [0.52, 1.0, 0.62], capA: [0.44, 0.30, 0.66],
    glsA: [0.24, 0.26, 0.48], glsB: [0.36, 0.44, 0.70], glsC: [0.62, 0.74, 0.96],
  };
  const COLORS = Object.values(K), COLOR_INDEX = new Map(COLORS.map((c, i) => [c, i]));

  // ---------------------------------------------------------------- species
  const species = {
    mossback: { name: 'Mossback', price: 90, hp: 90, hw: 1.15, h: 2.0, speed: 0.9, run: 1.8, stride: 1.6, mass: 5, swim: true, tameable: true, rideable: true, tameChance: 0.35, seat: 2.1, pack: [1, 2], voice: ['moo', 0.55], drops: [['hide', 2, 1], ['chitin', 1, 0.6]], lore: 'A walking hillside. Gardens root in the soil of its shell, and it halves any blow meant for its rider.' },
    lumifox: { name: 'Lumifox', price: 70, hp: 40, hw: 0.35, h: 0.9, speed: 1.7, run: 6.4, stride: 3.4, mass: 1, tameable: true, tameChance: 0.4, pack: [1, 2], voice: ['chirp', 0.8], drops: [['hide', 1, 1]], lore: 'Its plume burns without heat. Befriend one and it will hunt the Gloam at your side.' },
    puffalo: { name: 'Puffalo', price: 35, hp: 36, hw: 0.7, h: 1.3, speed: 1.1, run: 3.2, stride: 2, mass: 1.4, gravity: 0.32, pack: [2, 4], voice: ['moo', 1.25], drops: [['hide', 2, 1], ['raw_meat', 2, 1]], lore: 'Half wool, half sky. A fright makes it swell up and drift away like a dandelion seed.' },
    skyray: { name: 'Skyray', price: 140, hp: 60, hw: 1.2, h: 0.7, speed: 3.6, run: 6, stride: 1, mass: 2, fly: true, tameable: true, rideable: true, tameChance: 0.35, seat: 0.5, pack: [1, 2], voice: ['chirp', 0.45], drops: [['hide', 1, 1], ['silk', 2, 0.7]], lore: 'Swims the high air in slow loops. The scent of honeyfruit will bring one spiralling down to you.' },
    glimmerhop: { name: 'Glimmerhop', price: 20, hp: 10, hw: 0.28, h: 0.5, speed: 2.6, run: 4.2, stride: 2, mass: 0.6, swim: true, pack: [2, 4], voice: null, drops: [['raw_meat', 1, 0.7]], lore: 'Keeps a lantern in its throat and lights it to sing. Whole marshes blink in chorus.' },
    dunestrider: { name: 'Dunestrider', price: 80, hp: 45, hw: 0.5, h: 2.2, speed: 1.9, run: 8, stride: 1.5, mass: 1.6, tameable: true, rideable: true, tameChance: 0.35, seat: 1.72, pack: [1, 3], voice: ['chirp', 0.5], drops: [['feather', 3, 1], ['raw_meat', 1, 1]], lore: 'All leg and opinion. Nothing on the ground outruns it.' },
    crystalhart: { name: 'Crystalhart', price: 110, hp: 40, hw: 0.5, h: 1.9, speed: 1.3, run: 8.4, stride: 1.9, mass: 1.6, pack: [1, 3], voice: ['crystal', 0.7], drops: [['crystal_shard', 2, 1], ['raw_meat', 2, 1], ['hide', 1, 1]], lore: 'Sheds and regrows its singing antlers each moon. It will be gone in three leaps.' },
    driftjelly: { name: 'Driftjelly', price: 45, hp: 12, hw: 0.45, h: 1.3, speed: 0.6, run: 1.2, stride: 1, mass: 0.4, fly: true, pack: [2, 5], voice: null, drops: [['gloam_essence', 1, 0.6]], lore: 'Rises from still water at night to graze on moonlight.' },
    hoverling: { name: 'Hoverling', price: 60, hp: 22, hw: 0.3, h: 0.6, speed: 2.2, run: 5.5, stride: 1, mass: 0.5, fly: true, tameable: true, tameChance: 0.4, pack: [1, 2], voice: ['chirp', 1.7], drops: [['circuit_chip', 1, 0.5]], lore: 'Nobody built it. It hatched, it hums, and it would very much like to know what you are holding.' },
    prismback: { name: 'Prismback', price: 75, hp: 40, hw: 0.55, h: 1.15, speed: 0.45, run: 1, stride: 2.4, mass: 3, swim: true, pack: [1, 2], voice: ['crystal', 0.5], drops: [['crystal_shard', 2, 1]], lore: 'Adds one step to its shell each year. Walk beside it patiently and it may leave you an old one.' },
    petalwing: { name: 'Petalwing', price: 130, hp: 45, hw: 0.7, h: 0.8, speed: 2.2, run: 5, stride: 1, mass: 1.4, fly: true, tameable: true, rideable: true, tameChance: 0.35, seat: 0.55, pack: [1, 2], voice: ['chirp', 0.38], drops: [['silk', 2, 1]], lore: 'Spring leaves on its back. It never hurries, and it lands more softly than anything else alive.' },
    tidestrider: { name: 'Tidestrider', price: 110, hp: 60, hw: 0.6, h: 1.9, speed: 1.3, run: 5, stride: 1.5, mass: 2, swim: true, skim: true, tameable: true, rideable: true, tameChance: 0.35, seat: 1.5, pack: [1, 3], voice: ['moo', 1.6], drops: [['hide', 2, 1], ['raw_meat', 2, 1]], lore: 'Grazes the lagoon floor without ever getting its knees wet. On open water nothing can keep up.' },

    gloamling: { name: 'Gloamling', price: 30, hostile: true, hp: 14, hw: 0.3, h: 0.75, speed: 5.6, stride: 4, mass: 0.7, swim: true, pack: [3, 5], voice: ['hiss', 1.5], drops: [['gloam_essence', 1, 0.8]], lore: 'A scrap of night with borrowed eyes. It cannot move while you are looking at it. It is never alone.' },
    thornmaw: { name: 'Thornmaw', price: 60, hostile: true, hp: 30, hw: 0.65, h: 1.9, speed: 0, stride: 1, mass: 99, rooted: true, pack: [1, 1], voice: null, drops: [['venom', 1, 1], ['berry', 2, 0.6]], lore: 'The prettiest flowers in the glade. Count the petals: a real patch does not breathe.' },
    lantern_widow: { name: 'Lantern Widow', price: 100, hostile: true, hp: 32, hw: 0.75, h: 1.7, speed: 3.3, stride: 1, mass: 1.6, swim: true, pack: [1, 1], voice: ['hiss', 0.7], drops: [['silk', 2, 1], ['venom', 1, 0.6]], lore: 'That warm light between the trees is not a cottage. When the lamp flares, a web is coming.' },
    shardback: { name: 'Shardback', price: 90, hostile: true, hp: 35, hw: 0.72, h: 1.2, speed: 2.2, stride: 2.4, mass: 3, swim: true, pack: [1, 1], voice: ['growl', 1.1], drops: [['chitin', 2, 1], ['crystal_shard', 1, 0.6]], lore: 'Rolls in a perfectly straight line and never looks where it is going. Stand in front of a wall, then do not.' },
    mirewisp: { name: 'Mirewisp', price: 120, hostile: true, hp: 20, hw: 0.4, h: 1.5, speed: 1.6, stride: 1, mass: 0.7, fly: true, pack: [1, 2], voice: ['zap', 0.5], drops: [['gloam_essence', 1, 1], ['venom', 1, 0.4]], lore: 'Flickers from place to place, lobbing bog-fire. Its orbs are slow enough to swat straight back.' },
    screechwing: { name: 'Screechwing', price: 55, hostile: true, hp: 16, hw: 0.45, h: 0.7, speed: 6, stride: 1, mass: 0.6, fly: true, pack: [1, 3], voice: ['screech', 1.4], drops: [['hide', 1, 0.7], ['gloam_essence', 1, 0.5]], lore: 'Four wings, no manners. It shrieks, hangs for a heartbeat, then dives at where you were standing.' },
    arcsentry: { name: 'Arcsentry', price: 140, hostile: true, scifi: true, hp: 34, hw: 0.6, h: 2.0, speed: 2, stride: 1, mass: 3, pack: [1, 1], voice: ['robot', 0.9], drops: [['circuit_chip', 2, 1]], lore: 'Still guarding a door that rusted away long ago. When its line stops following you, move. Its back was never armoured.' },
    nullshade: { name: 'Nullshade', price: 150, hostile: true, scifi: true, hp: 28, hw: 0.45, h: 1.8, speed: 2.7, stride: 1, mass: 1.4, fly: true, pack: [1, 1], voice: ['hiss', 0.4], drops: [['void_silk', 2, 1]], lore: 'A fold in the air with a night sky inside. Put a wall between you and it, and it forgets how to hold you.' },
    sporehulk: { name: 'Sporehulk', price: 95, hostile: true, scifi: true, hp: 48, hw: 0.75, h: 1.7, speed: 1.9, stride: 1.8, mass: 5, swim: true, pack: [1, 2], voice: ['growl', 0.7], drops: [['lumen_gel', 2, 1]], lore: 'It holds its breath, and then it does not. The glow is lovely. Leave anyway.' },
    prism_stalker: { name: 'Prism Stalker', price: 145, hostile: true, scifi: true, hp: 26, hw: 0.45, h: 1.15, speed: 4.2, stride: 1.9, mass: 1.2, swim: true, pack: [1, 1], voice: null, drops: [['prism_dust', 2, 1]], lore: 'Look for the glints that move against the wind. It shows itself once, and always cuts twice.' },

    cinderhulk: { name: 'Cinderhulk', hostile: true, elite: true, hp: 300, hw: 1.35, h: 4.2, speed: 2.7, stride: 0.75, mass: 30, voice: ['growl', 0.5], drops: [['ember_core', 1, 1], ['coalroot', 6, 1], ['sunbrass', 3, 1]], lore: 'A furnace that learned to walk. Leap its shockwaves; when it stoops, spent, strike the glowing core.' },
    frostwail: { name: 'Frostwail', hostile: true, elite: true, hp: 240, hw: 0.85, h: 3.0, speed: 3.4, stride: 1, mass: 14, fly: true, noclip: true, voice: ['screech', 0.5], drops: [['frost_core', 1, 1], ['crystal_shard', 6, 1]], lore: 'The last breath of someone the winter kept. Watch the ground for its icicles, and never stand in front of its mouth.' },
    thornqueen: { name: 'Thornqueen', hostile: true, elite: true, hp: 280, hw: 1.1, h: 5.0, speed: 0, stride: 1, mass: 99, rooted: true, voice: ['growl', 0.7], drops: [['bloom_core', 1, 1], ['venom', 4, 1], ['honeyfruit', 3, 1]], lore: 'Every root in the forest is one of her fingers. Only when she blooms can she truly be hurt.' },
    vorrakai: { name: 'Vorrakai, the Eclipse Wyrm', hostile: true, boss: true, hp: 900, hw: 1.5, h: 2.4, speed: 13, stride: 1, mass: 99, fly: true, noclip: true, voice: null, drops: [], lore: 'It has eaten eleven suns. Three hearts burn along its body, and it must come down to earth sometimes.' },
  };
  const KEYS = Object.keys(species);
  KEYS.forEach((key, i) => { const s = species[key]; s.key = key; s.index = i; s.hostile = !!s.hostile; s.eyeH = s.h * 0.8; });
  const SENTRY_EYE = 1.73;                               // muzzle height of an Arcsentry
  const ORB_SPECIES = {
    orb: { key: 'mire_orb', name: 'Bog-fire Orb', hostile: true, hp: 1, projectile: true, lore: '' },
    rock: { key: 'magma_rock', name: 'Magma Rock', hostile: true, hp: 1, projectile: true, lore: '' },
    bolt: { key: 'arc_bolt', name: 'Arc Bolt', hostile: true, hp: 1, projectile: true, lore: '' },
    web: { key: 'web_shot', name: 'Web', hostile: true, hp: 1, projectile: true, lore: '' },
  };
  // Wire indices for states and types (order is part of the network format).
  const STATES = ['idle', 'wind', 'strike', 'buried', 'rumble', 'up', 'rear', 'lunge', 'spit', 'pounce', 'curl', 'roll', 'stun', 'tired', 'fade', 'screech', 'dive', 'slam', 'throw', 'spent', 'rain', 'inhale', 'breath', 'sweep', 'roots', 'call', 'bloom', 'sink', 'rise', 'intro', 'orbit', 'line', 'coil', 'down', 'perch', 'charge', 'meteor', 'shift', 'depart', 'aim', 'recoil', 'pull', 'pulse', 'inflate', 'vent', 'reveal', 'slash'];
  const PTYPES = ['orb', 'rock', 'web', 'bolt'], HTYPES = ['ring', 'web', 'mark', 'ice', 'met', 'spike', 'spore'];

  // ------------------------------------------------------------ module state
  const list = [];
  const index = new Map();                 // id -> creature
  const bestiary = new Set();
  const defeated = new Set();
  const projectiles = [];
  const hazards = [];
  const MAX_PROJECTILES = 48, MAX_HAZARDS = 96;
  let W = null;
  // Every player this frame is a "view". Creature code works against the *focused* view (F and the
  // px/py/pz/P/alive/heldKey shorthands), which is chosen per creature before it thinks.
  const views = [], viewById = new Map();
  let targets = views;                     // who attacks can hit right now: the players, or a loyal monster's foe
  let L = null, F = null, P = null;        // local view, focused view, focused player object
  let px = 0, py = 0, pz = 0, alive = true, heldKey = null;
  let night = 0, clock = 0, realClock = 0;
  let spawnT = 1, tickT = 0, idCounter = 1;
  const lastRay = { creature: null, part: null, at: -1 };
  const isGuest = () => !!(GW.Net && GW.Net.mode === 'guest');
  const isHost = () => !!(GW.Net && GW.Net.mode === 'host');

  function readFrame() {
    W = GW.world; R = GW.R;
    const me = GW.player;
    if (!W || !me) return false;
    night = GW.time ? GW.time.night || 0 : 0;
    const src = Array.isArray(GW.players) && GW.players.length ? GW.players : null, n = src ? src.length : 1;
    views.length = 0; L = null;
    for (let i = 0; i < n; i++) {
      const p = src ? src[i] : me;
      if (!p || !p.pos) continue;
      const id = p.id === undefined || p.id === null ? (p === me ? 'local' : 'p' + i) : p.id;
      let v = viewById.get(id);
      if (!v) { v = { id, slowT: 0, beamCd: 0, coilCd: 0 }; viewById.set(id, v); }
      v.p = p; v.bit = 1 << i; v.x = p.pos[0]; v.y = p.pos[1]; v.z = p.pos[2]; v.alive = !p.dead; v.mount = null;
      const yaw = p.yaw || 0, pitch = p.pitch || 0, cp = cos(pitch);
      v.lx = -sin(yaw) * cp; v.ly = sin(pitch); v.lz = -cos(yaw) * cp;
      if (p === me) { L = v; const held = GW.Inv && GW.Inv.held ? GW.Inv.held() : null; v.held = held ? held.key : null; } else v.held = p.held || null;
      views.push(v);
    }
    if (!L) { L = { id: 'local', p: me, x: me.pos[0], y: me.pos[1], z: me.pos[2], alive: !me.dead, slowT: 0, beamCd: 0, coilCd: 0, bit: 1 << 30, lx: 0, ly: 0, lz: -1, held: null, mount: null }; if (!views.length) views.push(L); }
    focusOn(L);
    return true;
  }
  function focusOn(v) { F = v; P = v.p; px = v.x; py = v.y; pz = v.z; alive = v.alive; heldKey = v.held; }
  /** Picks which player this creature cares about: its owner, else the nearest living one (sticky). */
  function chooseFocus(c) {
    let best = null, bd = 1e12, near = 1e12;
    const lured = c.sp.tameable && !c.tamed;
    for (let i = 0; i < views.length; i++) {
      const v = views[i], flat = hypot(v.x - c.x, v.z - c.z);
      if (flat < near) near = flat;
      let d = flat + abs(v.y - c.y) * 0.3;
      if (v === c.target) d *= 0.75;
      if (lured && v.held === 'honeyfruit' && flat < 44) d *= 0.1;
      if (!v.alive) d += 1e5;
      if (d < bd) { bd = d; best = v; }
    }
    c.ownerHere = false;
    if (c.tamed) for (let i = 0; i < views.length; i++) if (owns(views[i], c)) { best = views[i]; c.ownerHere = true; break; }
    c.near = near; c.target = best; focusOn(best);
    c.dist = hypot(px - c.x, pz - c.z);
  }
  const owns = (v, c) => (c.ownerId === null ? v === L : v.id === c.ownerId);
  const viewOf = (player) => { if (player) for (const v of views) if (v.p === player || v.id === player.id) return v; return L; };
  function nearestPlayer(x, z) { let d = 1e9; for (const v of views) d = min(d, hypot(v.x - x, v.z - z)); return d; }

  // --------------------------------------------------------- effects (networked)
  // Discrete effects go through these wrappers so the host can queue them for guests. Continuous
  // particles are not sent: ambient() recreates them on every machine from the creature's state.
  let fxQueue = [];
  const queueFx = (e) => { if (isHost() && fxQueue.length < 90) fxQueue.push(e); };
  function sfxLocal(name, x, y, z, vol, pitch) { const A = GW.Audio; if (A && A.sfx) A.sfx(name, { x, y, z, vol, pitch }); }
  function sfx(name, x, y, z, vol = 1, pitch = 1) { sfxLocal(name, x, y, z, vol, pitch); if (isHost()) queueFx(['s', name, round2(x), round2(y), round2(z), round2(vol), round2(pitch)]); }
  const say = (c, name, vol, pitch) => sfx(name, c.x, c.y + c.h * 0.6, c.z, vol, pitch);
  function spark(x, y, z, vx, vy, vz, life, size, col, glow = 1, gravity = 0) {
    const r = GW.R; if (r) r.particle({ x, y, z, vx, vy, vz, life, size, r: col[0], g: col[1], b: col[2], glow, gravity });
  }
  function burstLocal(x, y, z, n, col, speed, size, life, glow, gravity) {
    const r = GW.R; if (r) r.burst(x, y, z, n, { r: col[0], g: col[1], b: col[2], speed, size, life, glow, gravity });
  }
  function burst(x, y, z, n, col, speed = 3, size = 0.12, life = 0.7, glow = 1, gravity = 6) {
    burstLocal(x, y, z, n, col, speed, size, life, glow, gravity);
    if (isHost()) queueFx(['b', round2(x), round2(y), round2(z), n, COLOR_INDEX.get(col) || 0, speed, size, life, glow, gravity]);
  }
  function quakeLocal(x, z, amount) { const r = GW.R; if (r && L) { const k = 1 - hypot(x - L.x, z - L.z) / 40; if (k > 0) r.shake(amount * k); } }
  function quake(x, z, amount) { quakeLocal(x, z, amount); queueFx(['q', round2(x), round2(z), amount]); }
  function toastLocal(t) { const g = GW.game; if (g && g.toast) g.toast(t); }
  /** Message for everyone, or only for the player behind `view`. */
  function toast(t, view) {
    if (!view || view === L) toastLocal(t);
    if (view !== L || !view) queueFx(view ? ['t', t, view.id] : ['t', t]);
  }
  /** A crackling line between two points (drawn with sparks, sent to guests as one effect). */
  function arcLocal(ax, ay, az, bx, by, bz, col) {
    for (let i = 0; i <= 12; i++) { const k = i / 12, j = i % 12 ? 0.14 : 0; spark(lerp(ax, bx, k) + rnd(-j, j), lerp(ay, by, k) + rnd(-j, j), lerp(az, bz, k) + rnd(-j, j), 0, 0, 0, 0.22, 0.1, i & 1 ? col : K.white, 1, 0); }
  }
  function arc(ax, ay, az, bx, by, bz, col) { arcLocal(ax, ay, az, bx, by, bz, col); queueFx(['l', round2(ax), round2(ay), round2(az), round2(bx), round2(by), round2(bz), COLOR_INDEX.get(col) || 0]); }
  const ceiling = () => GW.H || 128;                     // world height in blocks
  /** Drops an item, skipping keys the game does not define. */
  function dropItem(key, x, y, z, n) { if (GW.game && GW.game.giveDrop && (!GW.items || GW.items[key])) GW.game.giveDrop(x, y, z, key, n); }
  const isLiquid = (id) => id === GW.B.WATER || id === GW.B.MAGMA;

  // ---------------------------------------------------------- world queries
  function collides(x, y, z, hw, h) {
    const e = 0.0005;
    const x0 = floor(x - hw + e), x1 = floor(x + hw - e), z0 = floor(z - hw + e), z1 = floor(z + hw - e);
    const y0 = floor(y + e), y1 = floor(y + h - e);
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) for (let k = z0; k <= z1; k++) if (W.solid(i, j, k)) return true;
    return false;
  }
  /** Y of the ground top near y, searching a little up and then down. */
  function groundNear(x, y, z, up = 2, reach = 5) {
    const ix = floor(x), iz = floor(z), end = floor(y - reach);
    let j = floor(y + up);
    while (j > end && W.solid(ix, j, iz)) j--;       // start in open air
    if (j <= end) return floor(y);
    for (; j >= end; j--) if (W.solid(ix, j, iz)) return j + 1;
    return y - reach;
  }
  function surface(x, z) { return W.surfaceY(floor(x), floor(z)); }
  /** Line of sight from a player's eyes. */
  function clearSight(v, x, y, z) {
    const ey = v.y + 1.62, dx = x - v.x, dy = y - ey, dz = z - v.z, d = hypot(dx, dy, dz);
    if (d < 1) return true;
    const hit = W.raycast(v.x, ey, v.z, dx / d, dy / d, dz / d, d);
    return !hit || hit.dist > d - 0.6;
  }
  /** Creature lies inside a player's view cone. */
  function inView(v, c, cosine) {
    const dx = c.x - v.x, dy = c.y + c.h * 0.5 - (v.y + 1.62), dz = c.z - v.z, d = hypot(dx, dy, dz) || 1;
    return (dx * v.lx + dy * v.ly + dz * v.lz) / d > cosine;
  }
  /** Finds open standing room at or near y, or returns null. */
  function standingY(x, y, z, hw, h, span = 6) {
    for (let d = 0; d <= span; d++) {
      for (let s = d ? -1 : 1; s <= 1; s += 2) {
        const yy = floor(y) + d * s;
        if (yy < 1) continue;
        if (!collides(x, yy, z, hw, h) && collides(x, yy - 1, z, hw, 0.9)) return yy;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- totems
  // Hearth totems ward monsters. The world has no totem index, so a small rolling scan around each
  // player in turn keeps one (~700 block reads per player per frame). If the engine provides
  // GW.world.totems as [[x,y,z],...], that is used instead.
  let totems = [], totemsNext = [], scanI = 0, scanX = 0, scanY = 0, scanZ = 0, scanWho = 0;
  const SCAN_R = 32, SCAN_V = 20, SCAN_W = SCAN_R * 2 + 1, SCAN_H = SCAN_V * 2 + 1;
  function scanTotems() {
    if (Array.isArray(W.totems)) { totems = W.totems; return; }
    const id = GW.B.HEARTH_TOTEM;
    if (id === undefined) return;
    if (scanI === 0) {
      if (scanWho >= views.length) { scanWho = 0; }
      if (scanWho === 0) totemsNext = [];
      const v = views[scanWho]; scanX = floor(v.x); scanY = floor(v.y); scanZ = floor(v.z);
    }
    const total = SCAN_W * SCAN_W * SCAN_H, stop = min(total, scanI + 700 * views.length);
    for (; scanI < stop; scanI++) {
      const layer = floor(scanI / SCAN_H);
      const x = scanX - SCAN_R + layer % SCAN_W, z = scanZ - SCAN_R + floor(layer / SCAN_W), y = scanY - SCAN_V + scanI % SCAN_H;
      if (W.get(x, y, z) === id) totemsNext.push([x, y, z]);
    }
    if (scanI >= total) { scanI = 0; if (++scanWho >= views.length) { totems = totemsNext; scanWho = 0; } }
  }
  function totemNear(x, y, z, r = 14) {
    for (let i = 0; i < totems.length; i++) {
      const t = totems[i], dx = t[0] + 0.5 - x, dy = t[1] - y, dz = t[2] + 0.5 - z;
      if (dx * dx + dy * dy + dz * dz < r * r) return t;
    }
    return null;
  }

  // ------------------------------------------------------------ player harm
  function hurtView(v, dmg, x, y, z, cause) {
    if (!v.alive || v.p.dead) return false;
    if (v.mount && v.mount.key === 'mossback') { dmg *= 0.5; v.mount.hurt = 0.15; }
    v.p.hurt(Math.round(dmg), [x, y, z], cause);
    return true;
  }
  function within(v, x, y, z, r, below, above) {
    const dx = v.x - x, dz = v.z - z;
    return dx * dx + dz * dz < (r + 0.3) * (r + 0.3) && v.y < y + above && v.y + 1.8 > y - below;
  }
  /** Hurts every living player inside a cylinder; optional shove outward and up. Returns hits. */
  function hitAll(x, y, z, r, below, above, dmg, cause, kOut = 0, kUp = 0) {
    let n = 0;
    for (let i = 0; i < targets.length; i++) {
      const v = targets[i];
      if (!v.alive || !within(v, x, y, z, r, below, above) || !hurtView(v, dmg, x, y, z, cause)) continue;
      n++;
      if (kUp && v.p.knock) { const d = hypot(v.x - x, v.z - z) || 1; v.p.knock((v.x - x) / d * kOut, kUp, (v.z - z) / d * kOut); }
    }
    return n;
  }
  /** Webs and frost: movement code reads player.slowT (seconds left). Remote players forward it. */
  function slowView(v, seconds) {
    if (!v.foe && v.slowT < seconds - 0.12) v.p.slowT = max(v.p.slowT || 0, seconds);
    v.slowT = max(v.slowT, seconds);
  }
  function tickSlow(v, dt) {
    v.slowT = max(0, v.slowT - dt); v.beamCd -= dt; v.coilCd -= dt;
    if (v.slowT > 0 && chance(10, dt)) spark(v.x + rnd(-0.4, 0.4), v.y + rnd(0, 0.6), v.z + rnd(-0.4, 0.4), 0, 0.2, 0, 0.6, 0.07, K.silk, 0.3, 0);
  }

  // ------------------------------------------------------ creature lifecycle
  function make(key, x, y, z, opts) {
    const o = opts || {}, sp = o.sp || species[key], id = o.id || idCounter++;
    const c = {
      id, key, sp, name: o.name || sp.name, x, y, z, vx: 0, vy: 0, vz: 0,
      yaw: o.yaw !== undefined ? o.yaw : rnd(TAU), hp: sp.hp, maxHp: sp.hp, hw: sp.hw, h: sp.h,
      tamed: !!o.tamed, ownerId: o.ownerId === undefined ? null : o.ownerId, riderId: null, dead: false, seatY: sp.seat || 0, scaleN: 1,
      // motion
      onGround: false, inWater: false, hitWall: false, mx: 0, my: 0, mz: 0, wantYaw: null, turn: 6, gs: sp.gravity || 1,
      stuck: 0, avoidT: 0, avoidA: 0, side: id & 1 ? 1 : -1, lookT: rnd(0.2), noAvoid: false, knockT: 0, stepOff: 0,
      // brain
      st: 'idle', stT: 0, cd: rnd(0.5, 2), cd2: rnd(2, 4), wT: 0, wAng: rnd(TAU), wGo: false, scare: 0, sit: !!o.sit, hitMask: 0, fired: false, count: 0,
      dist: 99, near: 99, target: null, ownerHere: false, tx: x, ty: y, tz: z, hx: x, hy: y, hz: z, awake: false, cave: !!o.cave, summoned: !!o.summoned, owner: null, foe: null,
      fadeT: rnd(1, 9), noDrops: false, seen: false, seenT: 0, voiceT: rnd(4, 16), exposed: false, tries: 0,
      // animation
      t: HASH[id & 255] * 100, walk: rnd(TAU), gait: 0, headYaw: 0, headPitch: 0, blinkT: rnd(1, 5), eye: 1, squash: 1, squashV: 0, tail: 0, tailV: 0, lastYaw: 0, bob: 0, sitK: 0,
      hurt: 0, deadT: 0, light: -1, lightTo: 1, lightT: 0, act: 0, puff: 0, open: 0, tint: 0.92 + HASH[(id * 7) & 255] * 0.16, glow: 0, croakT: rnd(1, 5), tameGlow: 0, bank: 0,
      legs: null, seg: null, lastHit: null, ridden: -1, boss: false,
      // networking
      puppet: false, buf: null, bufN: 0, actTo: 0, puffTo: 0, pose: null, mark: 0,
      // menagerie: captives, eggs, growth; `view` lets a loyal monster aim at this creature as if it were a player
      captive: !!o.captive, isEgg: false, scale: 1, eggT: rnd(35, 45), showT: 0, showCd: rnd(0, 3), view: null, loyalT: 0, shedT: rnd(50, 150), pitchAim: 0, onWater: false,
    };
    c.lastYaw = c.yaw;
    if (c.tamed && !o.name) c.name = petName(key);
    if (o.hp) c.hp = min(o.hp, c.maxHp);
    if (key === 'thornmaw') { c.st = 'buried'; c.h = 0.45; }
    if (o.scale && o.scale < 1) resize(c, o.scale);
    if (RIGS[key]) initLegs(c);
    return c;
  }
  const PET_NAMES = {
    mossback: ['Bramble', 'Old Fern', 'Hillock', 'Pebblemoss', 'Grandmoss'], lumifox: ['Ember', 'Wick', 'Juniper', 'Starling', 'Vesper'],
    skyray: ['Zephyr', 'Halcyon', 'Drift', 'Cirrus', 'Selene'], dunestrider: ['Sprocket', 'Saffron', 'Gale', 'Tumble', 'Sirocco'],
    hoverling: ['Pip', 'Dot', 'Blink', 'Tinker', 'Ohm'], petalwing: ['Peony', 'Lull', 'Sakura', 'Dapple', 'Hush'], tidestrider: ['Eddy', 'Marlow', 'Ripple', 'Undine', 'Shoal'],
  };
  const ANY_NAMES = ['Nib', 'Pocket', 'Thimble', 'Marrow', 'Sorrel', 'Quill', 'Biscuit', 'Umber', 'Tansy', 'Moth', 'Clove', 'Fidget'];
  const petName = (key) => { const n = PET_NAMES[key] || ANY_NAMES; return n[floor(rnd(n.length))]; };
  function resize(c, scale) {
    c.scale = scale; c.hw = c.sp.hw * scale; c.h = c.sp.h * scale; c.seatY = (c.sp.seat || 0) * scale;
    if (c.key === 'thornmaw' && c.st === 'buried') c.h = 0.45 * scale;
  }

  function enlist(c) { list.push(c); index.set(c.id, c); return c; }
  function spawn(key, x, y, z, opts) {
    if (!species[key]) return null;
    if (key === 'vorrakai') return summonBoss(x, y, z);
    const c = enlist(make(key, x, y, z, opts));
    if (c.sp.elite) rescale(c);
    return c;
  }
  /** Elites and the boss gain 60% max health per extra player; the health fraction is kept. */
  function rescale(c) {
    const n = max(1, views.length || (GW.players ? GW.players.length : 1));
    if (n === c.scaleN && c.maxHp > 0) return;
    const f = c.hp / c.maxHp; c.scaleN = n; c.maxHp = Math.round(c.sp.hp * (1 + 0.6 * (n - 1))); c.hp = f * c.maxHp;
  }
  function removeAt(i) {
    const c = list[i];
    unseat(c); index.delete(c.id);
    list[i].removed = true;                           // others may still hold it as a target
    list[i] = list[list.length - 1]; list.pop();
  }
  function unseat(c) { c.riderId = null; c.pose = null; if (GW.player && GW.player.riding === c) GW.player.riding = null; }
  const byId = (id) => index.get(id) || null;
  function kill(c) {
    if (c.dead) return;
    c.dead = true; c.deadT = 0; c.hp = 0; c.act = 0; c.exposed = false;
    if (c.boss) return;
    unseat(c);
    say(c, 'death', c.sp.elite ? 1 : 0.6, clamp(1.5 - c.h * 0.2, 0.5, 1.5));
    burst(c.x, c.y + c.h * 0.5, c.z, c.sp.elite ? 40 : 10, DUST[c.key], c.sp.elite ? 6 : 3);
    if (!c.noDrops && GW.game && GW.game.giveDrop) {
      for (const d of c.sp.drops) if (Math.random() < d[2]) dropItem(d[0], c.x, c.y + min(1, c.h * 0.5), c.z, d[1] > 1 && !c.sp.elite ? irnd(1, d[1]) : d[1]);
    }
    if (c.key === 'sporehulk' && !c.noDrops) { hazard('spore', c, c.x, c.y, c.z, 2.2, 4, 4, 'glowing spores'); say(c, 'splash', 0.8, 0.7); burst(c.x, c.y + 1, c.z, 30, K.spore, 7, 0.14, 1, 1, 2); } // pops
    if (c.sp.elite) {
      defeated.add(c.key);
      quake(c.x, c.z, 1); say(c, 'explode', 1, 0.6);
      dismissSummons(c);
      toast(c.name + ' has fallen!');
      if (GW.game && GW.game.sprinkleSave) GW.game.sprinkleSave();
    }
  }
  /** Removes everything a fight created (null = every owner). */
  function dismissSummons(owner) {
    for (const s of list) if (s.summoned && !s.dead && (!owner || s.owner === owner)) { s.noDrops = true; kill(s); }
    clearShots(owner ? owner.id : 0);
    queueFx(['c', owner ? owner.id : 0]);
  }
  function clearShots(ownerId) {
    for (const p of projectiles) if (p.on && (!ownerId || p.ownerId === ownerId)) p.on = false;
    for (const h of hazards) if (h.on && (!ownerId || h.ownerId === ownerId)) h.on = false;
  }
  // -------------------------------------------------------------- menagerie
  // Bought creatures live in the viewing hall as captives and lay eggs. An egg placed inside the hall
  // hatches another captive; placed anywhere else it hatches a companion for whoever placed it.
  const CAPTIVE_MAX = 24, COMPANION_MAX = 12, EGGS_PER_PARENT = 2, EGGS_IN_HALL = 16, HATCH_TIME = 8, GROW_TIME = 120, BABY = 0.45;
  const isKeepable = (key) => !!species[key] && !species[key].elite && !species[key].boss;
  const isFoe = (o) => o.sp.hostile && !o.tamed && !o.captive && !o.isEgg && !o.dead;
  let hallCache = null, hallGen = null;
  /** Interior of the viewing hall as continuous bounds, or null when the world has none. */
  function hall() {
    const gen = GW.worldgen;
    if (!gen || !gen.menagerie) return null;
    if (hallGen !== gen) {
      hallGen = gen; hallCache = null;
      const m = gen.menagerie(), h = m && m.hall;
      if (h) hallCache = { x0: min(h.min[0], h.max[0]), y0: min(h.min[1], h.max[1]), z0: min(h.min[2], h.max[2]), x1: max(h.min[0], h.max[0]) + 1, y1: max(h.min[1], h.max[1]) + 1, z1: max(h.min[2], h.max[2]) + 1 };
    }
    return hallCache;
  }
  function inHall(x, y, z) { const h = hall(); return !!h && x >= h.x0 && x < h.x1 && z >= h.z0 && z < h.z1 && y >= h.y0 - 0.6 && y < h.y1; }
  function captiveCount() { let n = 0; for (const c of list) if (c.captive && !c.isEgg) n++; return n; }
  function companionCount(ownerId) { let n = 0; for (const c of list) if (c.tamed && !c.dead && c.ownerId === ownerId) n++; return n; }

  /** Buys a creature into the hall. Null when full, not for sale, or no free spot (hall not loaded). */
  function addCaptive(key, ownerId) {
    const h = hall();
    if (!h || !isKeepable(key) || captiveCount() + incubating(true) >= CAPTIVE_MAX || !(W = GW.world)) return null;
    const sp = species[key], m = sp.hw + 0.05;
    const place = (x, z) => {
      const y = sp.fly ? min(h.y1 - sp.h - 0.1, h.y0 + (h.y1 - h.y0) * 0.45) : h.y0;
      if (!W.loaded(floor(x), floor(z)) || collides(x, y, z, sp.hw, sp.h)) return null;
      const c = spawn(key, x, y, z, { captive: true, ownerId: ownerId === undefined ? null : ownerId });
      sfx('tame', x, y, z, 0.7, 1.1); burst(x, y + sp.h * 0.5, z, 16, DUST[key], 3, 0.12, 0.9, 1, 0);
      return c;
    };
    for (let i = 0; i < 30; i++) { const c = place(rnd(h.x0 + m, h.x1 - m), rnd(h.z0 + m, h.z1 - m)); if (c) return c; }
    for (let x = h.x0 + m; x <= h.x1 - m; x += 0.5) for (let z = h.z0 + m; z <= h.z1 - m; z += 0.5) { const c = place(x, z); if (c) return c; }
    return null;
  }

  const eggSpecs = {};
  function eggSpec(key) {
    return eggSpecs[key] || (eggSpecs[key] = { key: 'egg', name: species[key].name + ' egg', hostile: false, elite: false, boss: false, hp: 1, hw: 0.24, h: 0.55, speed: 0, stride: 0, mass: 1, rooted: true, eyeH: 0.3, voice: null, drops: [], lore: '' });
  }
  function makeEgg(key, x, y, z, id) {
    const c = make('egg', x, y, z, { sp: eggSpec(key), id });
    c.isEgg = true; c.eggOf = key; c.placed = false; c.hatchT = 0; c.parentId = 0; c.rock = 0; c.onGround = true;
    return c;
  }
  /** Placed eggs that will become captives (inside) or this owner's companions. */
  function incubating(inside, ownerId) {
    let n = 0;
    for (const e of list) if (e.isEgg && e.placed && inHall(e.x, e.y, e.z) === inside && (inside || e.ownerId === ownerId)) n++;
    return n;
  }
  function placeEgg(key, x, y, z, player) {
    if (typeof key === 'string' && key.startsWith('egg_')) key = key.slice(4);
    if (!isKeepable(key) || isGuest() || !readFrame()) return null;
    const v = viewOf(player), inside = inHall(x, y, z), owner = v.p.id === undefined ? null : v.p.id;
    if (inside ? captiveCount() + incubating(true) >= CAPTIVE_MAX : companionCount(owner) + incubating(false, owner) >= COMPANION_MAX) return null;
    const e = enlist(makeEgg(key, x, y, z));
    e.placed = true; e.hatchT = HATCH_TIME; e.ownerId = owner; e.squashV = -3;
    sfx('place_leaf', x, y, z, 0.7, 1.2); burst(x, y + 0.3, z, 6, DUST[key], 1.5, 0.07, 0.5, 0.8, 0);
    return e;
  }
  function takeEgg(e) {
    if (!isGuest()) {
      sfx('pickup', e.x, e.y, e.z, 0.8, 1.1); burst(e.x, e.y + 0.3, e.z, 8, DUST[e.eggOf], 2, 0.08, 0.5, 1, 0);
      const i = list.indexOf(e); if (i >= 0) removeAt(i);
    }
    return { give: 'egg_' + e.eggOf };
  }
  function layEgg(c) {
    let mine = 0, all = 0;
    for (const e of list) if (e.isEgg && !e.placed) { all++; if (e.parentId === c.id) mine++; }
    if (mine >= EGGS_PER_PARENT || all >= EGGS_IN_HALL) return false;
    const h = hall(); if (!h) return false;
    for (let i = 0; i < 8; i++) {
      const a = rnd(TAU), r = c.hw + rnd(0.3, 0.9), x = clamp(c.x + cos(a) * r, h.x0 + 0.3, h.x1 - 0.3), z = clamp(c.z + sin(a) * r, h.z0 + 0.3, h.z1 - 0.3);
      const y = max(h.y0, groundNear(x, c.y + 0.1, z, 0, 14));
      if (collides(x, y, z, 0.24, 0.55) || list.some((e) => e.isEgg && hypot(e.x - x, e.z - z) < 0.6)) continue;
      const e = enlist(makeEgg(c.key, x, y, z));
      e.parentId = c.id; e.ownerId = c.ownerId; e.squash = 0.7; e.squashV = 4; c.squashV = 4;
      say(c, 'chirp', 0.5, 0.7); burst(x, y + 0.3, z, 10, DUST[c.key], 2, 0.09, 0.8, 1, 0);
      return true;
    }
    return false;
  }
  /** Wobble and cracking shared by host and guest. rock is the current sway amplitude. */
  function eggLooks(e, dt) {
    e.t += dt; e.hurt = 0;
    const near = e.placed ? 1 - e.hatchT / HATCH_TIME : 0;
    e.rock = e.placed ? 0.08 + near * 0.32 : 0.05 * max(0, sin(e.t * 0.7) - 0.4);
    e.squashV += ((1 - e.squash) * 180 - e.squashV * 12) * dt; e.squash = clamp(e.squash + e.squashV * dt, 0.6, 1.35);
    if (e.placed) { e.hatchT = max(0, e.hatchT - dt); if (chance(3 + near * 14, dt)) spark(e.x + rnd(-0.25, 0.25), e.y + rnd(0.1, 0.5), e.z + rnd(-0.25, 0.25), 0, rnd(0.4, 1), 0, 0.7, 0.06, DUST[e.eggOf], 1, 0); }
  }
  function updateEgg(e, dt) {
    const before = e.hatchT;
    eggLooks(e, dt);
    if (!W.solid(floor(e.x), floor(e.y - 0.05), floor(e.z)) && e.y > 1) { e.y -= 5 * dt; if (W.solid(floor(e.x), floor(e.y), floor(e.z))) e.y = floor(e.y) + 1; }
    if (!e.placed) return;
    if ((before > 4 && e.hatchT <= 4) || (before > 2 && e.hatchT <= 2)) { sfx('break_glass', e.x, e.y, e.z, 0.35, 1.6); e.squashV = 5; }
    if (e.hatchT <= 0) hatch(e);
  }
  function hatch(e) {
    const key = e.eggOf, sp = species[key], captive = inHall(e.x, e.y, e.z), hw = sp.hw * BABY, h = sp.h * BABY;
    if (collides(e.x, e.y, e.z, hw, h) && standingY(e.x, e.y, e.z, hw, h, 3) === null) { e.hatchT = 1; return; } // no room yet
    const y = collides(e.x, e.y, e.z, hw, h) ? standingY(e.x, e.y, e.z, hw, h, 3) : e.y;
    const c = spawn(key, e.x, y + (sp.fly ? 0.3 : 0), e.z, captive ? { captive: true, scale: BABY, ownerId: e.ownerId } : { tamed: true, scale: BABY, ownerId: e.ownerId });
    if (captive) c.eggT = rnd(100, 180);
    if (key === 'thornmaw') toState(c, 'up');
    c.squash = 0.65; c.squashV = 6; c.tameGlow = 2;
    burst(e.x, e.y + 0.3, e.z, 26, DUST[key], 4, 0.13, 1, 1, 3); burst(e.x, e.y + 0.3, e.z, 10, K.white, 3, 0.1, 0.7, 0.3, 9);
    sfx('crystal', e.x, e.y, e.z, 0.7, 1.3); sfx('tame', e.x, e.y, e.z, 0.7, 1.3); sfx('chirp', e.x, e.y, e.z, 0.7, 1.7);
    if (!captive) { const v = views.find((w) => owns(w, c)); if (v) toast('A baby ' + sp.name + ' hatched: say hello to ' + c.name, v); }
    const i = list.indexOf(e); if (i >= 0) removeAt(i);
  }
  /** Babies grow to full size, waiting (or shuffling over) when there is no room. */
  function grow(c, dt) {
    const s = min(1, c.scale + (1 - BABY) / GROW_TIME * dt), hw = c.sp.hw * s, h = c.sp.h * s;
    if (!collides(c.x, c.y, c.z, hw, h)) { resize(c, s); return; }
    for (let i = 0; i < 4; i++) {
      const x = c.x + (i === 0 ? 0.03 : i === 1 ? -0.03 : 0), z = c.z + (i === 2 ? 0.03 : i === 3 ? -0.03 : 0);
      if (!collides(x, c.y, z, hw, h)) { c.x = x; c.z = z; resize(c, s); return; }
    }
  }

  function keepInHall(c) {
    const h = hall(); if (!h) return;
    const x = clamp(c.x, h.x0 + c.hw, h.x1 - c.hw), z = clamp(c.z, h.z0 + c.hw, h.z1 - c.hw), y = clamp(c.y, h.y0, max(h.y0, h.y1 - c.h));
    if (x !== c.x) { c.x = x; c.vx = 0; c.wT = 0; } if (z !== c.z) { c.z = z; c.vz = 0; c.wT = 0; } if (y !== c.y) { c.y = y; c.vy = 0; }
  }
  /** Peaceful exhibit behaviour: amble about, look at visitors, show off now and then. */
  function captiveThink(c, dt) {
    const h = hall(); if (!h) { halt(c); return; }
    const key = c.key, sp = c.sp;
    if (key === 'thornmaw') { if (c.st !== 'up') toState(c, 'up'); } else if (c.st !== 'idle') toState(c, 'idle');
    c.scare = 0; c.noAvoid = false; c.exposed = false;
    if (c.scale >= 1 && (c.eggT -= dt) <= 0) c.eggT = layEgg(c) ? rnd(100, 180) : 15;
    if (key === 'gloamling') { if ((c.seenT -= dt) <= 0) { c.seenT = 0.15; c.seen = false; for (const v of views) if (v.alive && hypot(v.x - c.x, v.z - c.z) < 12 && inView(v, c, 0.93)) c.seen = true; } }
    // Stroll between points in the hall.
    c.wT -= dt;
    const dx = c.tx - c.x, dz = c.tz - c.z, d = hypot(dx, dz);
    if (c.wT <= 0 || (c.wGo && d < 0.5) || (c.hitWall && c.wT < 6)) {
      c.wGo = sp.fly || Math.random() < 0.65; c.wT = c.wGo ? rnd(6, 10) : rnd(2, 6);
      const m = c.hw + 0.4; c.tx = rnd(h.x0 + m, h.x1 - m); c.tz = rnd(h.z0 + m, h.z1 - m); c.ty = rnd(h.y0 + 0.5, max(h.y0 + 0.6, h.y1 - c.h - 0.6));
    }
    const pace = min(sp.fly ? 2.4 : 2, sp.speed);
    if (c.wGo && !c.seen && c.showT <= 0 && d > 0.3) steer(c, dx, dz, pace); else { halt(c); if (c.near < 9 && !c.seen) facePlayer(c); }
    if (sp.fly) c.my = clamp((c.ty + sin(c.t * 1.3) * 0.25 - c.y) * 0.9, -1.4, 1.4);
    if ((key === 'puffalo' || key === 'glimmerhop') && (c.onGround || c.inWater)) {
      if (hypot(c.mx, c.mz) > 0.2 && (c.cd -= dt) <= 0) { c.vy = key === 'puffalo' ? 2.6 : 4; c.onGround = false; c.squashV = 4; c.cd = rnd(0.3, 0.9); c.vx = c.mx; c.vz = c.mz; } else halt(c);
    }
    // Tricks for visitors.
    c.showCd -= dt; c.showT = max(0, c.showT - dt);
    if (c.showCd <= 0 && c.near < 8) { c.showCd = rnd(6, 14); c.showT = 1.8; if (sp.voice) say(c, sp.voice[0], 0.4, sp.voice[1] * 1.15); if (c.onGround && (key === 'crystalhart' || key === 'dunestrider' || key === 'lumifox' || key === 'gloamling' || key === 'tidestrider')) { c.vy = 5; c.onGround = false; c.squashV = 5; } if (key === 'mossback') c.squashV = 5; if (key === 'glimmerhop') c.croakT = 0; }
    const e = sin(clamp(c.showT / 1.8, 0, 1) * PI);
    c.puff = key === 'puffalo' || key === 'prismback' || key === 'sporehulk' ? e : 0;
    c.act = key === 'thornmaw' ? e * -0.7 : key === 'lantern_widow' ? e * 0.8 : key === 'shardback' ? min(1, e * 1.4) : key === 'mirewisp' || key === 'screechwing' || key === 'nullshade' || key === 'hoverling' || key === 'prism_stalker' ? e : key === 'arcsentry' ? sin(c.t * 0.9) * 0.8 : key === 'gloamling' ? e * 0.15 : 0;
  }

  /** Nearest enemy worth a companion's attention, measured from its owner (the focused player). */
  function findFoe(c) {
    let best = 14, foe = null;
    for (const o of list) {
      if (!isFoe(o) || o.st === 'buried' || (o.sp.elite && !o.awake) || (o.boss && o.st !== 'down')) continue;
      const d = hypot(o.x - px, o.z - pz) + abs(o.y - c.y) * 0.5;
      if (d < best) { best = d; foe = o; }
    }
    return foe;
  }
  /** Wraps a creature as a player-like target, nudged toward the attacker so big bodies are reachable. */
  function foeView(o, ax, az) {
    let v = o.view;
    if (!v) {
      v = o.view = { id: 'foe' + o.id, foe: true, bit: 1, slowT: 0, beamCd: 0, coilCd: 0, lx: 0, ly: 0, lz: 0, held: null, mount: null, p: null };
      v.p = {
        dead: false, vel: [0, 0, 0], pitch: 0, yaw: 0,
        hurt(dmg, from) { damage(o, dmg, o.x - from[0], o.z - from[2], { part: 'body', knock: 0.5, pet: true }); },
        knock(x, y, z) { if (o.sp.mass < 5) { o.vx += x * 0.5; o.vy += y * 0.5; o.vz += z * 0.5; o.knockT = 0.25; } },
      };
    }
    const dx = ax - o.x, dz = az - o.z, d = hypot(dx, dz) || 1, k = min(max(0, o.hw - 0.3), d) / d;
    v.x = o.x + dx * k; v.y = o.y; v.z = o.z + dz * k; v.alive = !o.dead; v.p.dead = o.dead; v.p.vel[0] = o.vx; v.p.vel[2] = o.vz;
    return v;
  }
  function foeAt(x, y, z, r) {
    for (const o of list) if (isFoe(o) && hypot(o.x - x, o.z - z) < o.hw + r && y > o.y - 0.4 && y < o.y + o.h + 0.4) return foeView(o, x, z);
    return null;
  }
  const soloTarget = [null];
  /** A hatched monster: follows its owner and turns its normal attacks on the owner's enemies. */
  function loyalThink(c, dt) {
    let foe = c.foe;
    if (foe && (foe.dead || foe.removed || !isFoe(foe) || hypot(foe.x - px, foe.z - pz) > 20)) foe = c.foe = null;
    if (!foe && c.ownerHere && !c.sit && (c.loyalT -= dt) <= 0) { c.loyalT = 0.4; foe = c.foe = findFoe(c); }
    if (foe && !c.sit && c.ownerHere) {
      const v = foeView(foe, c.x, c.z);
      focusOn(v); c.dist = hypot(px - c.x, pz - c.z);
      if (c.key === 'thornmaw') {                       // tunnels to within reach, then erupts as usual
        if (c.st === 'up' && c.dist > 4.4 && c.stT > 1.2 && burrowTo(c, px, py, pz, 1.8)) { toState(c, 'buried'); c.cd2 = 0; }
      }
      soloTarget[0] = v; targets = soloTarget;
      think[c.key](c, dt);
      targets = views;
      return;
    }
    const rest = c.key === 'thornmaw' ? 'up' : 'idle';
    if (c.st !== rest) toState(c, rest);
    const ease = damp(6, dt); c.act -= c.act * ease; c.puff -= c.puff * ease; c.seen = false; c.exposed = false; c.noAvoid = false; c.gs = 1;
    const follow = c.ownerHere && !c.sit;
    if (c.key === 'thornmaw') { halt(c); facePlayer(c); if (follow && c.dist > 8 && c.stT > 1.5 && burrowTo(c, px, py, pz, 3)) toState(c, 'up'); return; }
    if (follow && c.dist > 3.5 + c.hw) steer(c, px - c.x, pz - c.z, min(7, 1 + c.dist * 0.7)); else if (c.sit || c.ownerHere) halt(c); else wander(c, dt, 1);
    if (c.sp.fly) {
      const lift = c.key === 'screechwing' ? 2.4 : 0.8, base = follow ? py : groundNear(c.x, c.y, c.z, 0, 8);
      c.my = clamp((base + lift + sin(c.t * 1.7 + c.id) * 0.3 - c.y) * 1.6, -5, 5);
    }
  }
  function burrowTo(c, x, y, z, r) {
    for (let i = 0; i < 6; i++) {
      const a = rnd(TAU), gx = x + cos(a) * r, gz = z + sin(a) * r, gy = W.loaded(floor(gx), floor(gz)) ? standingY(gx, y, gz, c.sp.hw * c.scale, c.sp.h * c.scale) : null;
      if (gy === null) continue;
      burst(c.x, c.y + 0.2, c.z, 10, K.vine2, 3, 0.12, 0.6, 0.1, 9);
      c.x = gx; c.y = gy; c.z = gz; c.open = 0;
      burst(gx, gy + 0.2, gz, 10, K.vine2, 3, 0.12, 0.6, 0.1, 9);
      return true;
    }
    c.stT = 0;
    return false;
  }
  /** Glints for a hostile felled by a player. */
  function bounty(c, v) {
    if (!c.sp.hostile || !GW.game || !GW.game.giveDrop) return;
    if (c.boss) GW.game.giveDrop(v.x, v.y + 1.2, v.z, 'glint', 250);
    else GW.game.giveDrop(c.x, c.y + min(1, c.h * 0.5), c.z, 'glint', c.sp.elite ? 60 : clamp(Math.round(c.sp.hp / 8) + irnd(0, 1), 2, 6));
  }

  // Colour of the motes each species dissolves into.
  const DUST = {
    mossback: K.moss2, lumifox: K.cyan, puffalo: K.woolB, skyray: K.jelC, glimmerhop: K.lampA, dunestrider: K.birdB, crystalhart: K.crysP, driftjelly: K.jelB,
    gloamling: K.gloC, thornmaw: K.petal, lantern_widow: K.lamp, shardback: K.shaC, mirewisp: K.mirC, screechwing: K.batC,
    hoverling: K.cyan, prismback: K.crysP, petalwing: K.petal2, tidestrider: K.aqua, arcsentry: K.cyan, nullshade: K.voidC, sporehulk: K.spore, prism_stalker: K.crysB,
    cinderhulk: K.lava, frostwail: K.iceGlow, thornqueen: K.petal2, vorrakai: K.gold,
  };

  // ---------------------------------------------------------------- physics
  /** Moves along one axis with snapping and one-block step-up. axis 0 = x, 2 = z. */
  function slide(c, axis, d) {
    if (!d) return;
    const nx = axis === 0 ? c.x + d : c.x, nz = axis === 2 ? c.z + d : c.z;
    if (!collides(nx, c.y, nz, c.hw, c.h)) { c.x = nx; c.z = nz; return; }
    if ((c.onGround || c.inWater) && !c.sp.fly) {
      const up = floor(c.y + 1.001);                   // top of the next block level
      if (up - c.y <= 1.001 && !collides(c.x, up, c.z, c.hw, c.h) && !collides(nx, up, nz, c.hw, c.h)) {
        c.stepOff = clamp(c.stepOff - (up - c.y), -1.2, 0);
        c.y = up; c.x = nx; c.z = nz;
        return;
      }
    }
    const e = 0.002;
    if (axis === 0) {
      const edge = d > 0 ? floor(nx + c.hw) - c.hw - e : floor(nx - c.hw) + 1 + c.hw + e;
      if (abs(edge - c.x) < abs(d) && !collides(edge, c.y, c.z, c.hw, c.h)) c.x = edge;
      c.vx = 0;
    } else {
      const edge = d > 0 ? floor(nz + c.hw) - c.hw - e : floor(nz - c.hw) + 1 + c.hw + e;
      if (abs(edge - c.z) < abs(d) && !collides(c.x, c.y, edge, c.hw, c.h)) c.z = edge;
      c.vz = 0;
    }
    c.hitWall = true;
  }
  function moveBody(c, dt) {
    c.hitWall = false;
    if (c.sp.noclip) { c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt; return; }
    const big = max(abs(c.vx), abs(c.vy), abs(c.vz)) * dt;
    const steps = clamp(Math.ceil(big / 0.45), 1, 10), h = dt / steps, fallV = c.vy;
    for (let i = 0; i < steps; i++) {
      slide(c, 0, c.vx * h);
      slide(c, 2, c.vz * h);
      const dy = c.vy * h, ny = c.y + dy;
      if (!collides(c.x, ny, c.z, c.hw, c.h)) { c.y = ny; if (dy) c.onGround = false; } else {
        if (dy <= 0) {
          const top = floor(ny + 0.0005) + 1;
          if (top <= c.y + 0.01 && !collides(c.x, top, c.z, c.hw, c.h)) c.y = top;
          if (!c.onGround && fallV < -4) c.squashV -= min(5, -fallV * 0.45);
          c.onGround = true;
        }
        c.vy = 0;
      }
    }
    // Pushed inside terrain (a placed block, a restore into changed ground): drift up and out.
    if (collides(c.x, c.y + 0.02, c.z, c.hw * 0.8, c.h * 0.5)) { c.y += min(1, 6 * dt); c.vy = 0; }
  }
  function physics(c, dt) {
    const sp = c.sp;
    c.knockT = max(0, c.knockT - dt);
    if (c.view && c.view.slowT > 0) { c.view.slowT -= dt; c.mx *= 0.4; c.mz *= 0.4; }
    if (sp.fly) {
      const k = damp(c.knockT > 0 ? 1.5 : 3.2, dt);
      c.vx += (c.mx - c.vx) * k; c.vy += (c.my - c.vy) * k; c.vz += (c.mz - c.vz) * k;
      moveBody(c, dt);
    } else {
      const feet = W.get(floor(c.x), floor(c.y + 0.1), floor(c.z));
      c.onWater = sp.skim ? skim(c) : false;
      c.inWater = !c.onWater && isLiquid(feet);
      const k = damp(c.knockT > 0 ? 1.2 : c.onGround || c.inWater ? 11 : 2.5, dt);
      const drag = c.inWater ? (sp.swim ? 0.8 : 0.55) : 1;
      c.vx += (c.mx * drag - c.vx) * k; c.vz += (c.mz * drag - c.vz) * k;
      if (c.inWater) {
        const deep = isLiquid(W.get(floor(c.x), floor(c.y + c.h * 0.55), floor(c.z)));
        c.vy += ((deep ? 2.6 : -0.7) - c.vy) * damp(5, dt);
        if (feet === GW.B.MAGMA && !c.tamed && !c.captive && !c.dead && !c.puppet && c.key !== 'cinderhulk') { c.hp -= 8 * dt; if (chance(12, dt)) spark(c.x, c.y + 0.5, c.z, 0, 2, 0, 0.6, 0.15, K.lava); if (c.hp <= 0) { c.noDrops = true; kill(c); } }
      } else if (!c.onWater) c.vy = max(-38, c.vy - 22 * c.gs * dt);
      const wantsMove = c.mx * c.mx + c.mz * c.mz > 0.2;
      moveBody(c, dt);
      if (c.hitWall && wantsMove && !c.noAvoid) {
        c.stuck += dt;
        if (c.stuck > 0.08 && (c.onGround || c.inWater) && sp.speed) { c.vy = max(c.vy, c.inWater ? 5 : 6.8 * sqrt(c.gs)); c.onGround = false; }
        if (c.stuck > 0.55) { c.stuck = 0; if (Math.random() < 0.4) c.side = -c.side; c.avoidA = c.side * rnd(1.0, 1.8); c.avoidT = rnd(0.6, 1.2); }
      } else c.stuck = max(0, c.stuck - dt * 0.5);
      c.avoidT = max(0, c.avoidT - dt);
      if (wantsMove && !c.noAvoid && (c.lookT -= dt) <= 0) { c.lookT = 0.18; lookAhead(c); }
    }
    if (c.y < -6 && !c.captive) { if (c.tamed) { c.y = surface(c.x, c.z); c.vy = 0; } else { c.noDrops = true; c.dead = true; c.deadT = 99; } }
    c.stepOff += (0 - c.stepOff) * damp(12, dt);
  }
  /** Holds a water-walker on the surface. True while the water carries it. */
  function skim(c) {
    const x = floor(c.x), z = floor(c.z); let j = floor(c.y - 0.06);
    if (W.get(x, j, z) !== GW.B.WATER) return false;
    for (let i = 0; i < 5 && W.get(x, j + 1, z) === GW.B.WATER; i++) j++;
    const top = j + 0.9;
    if (c.vy > 0.5 || c.y > top + 0.12) return false;    // jumping, or still falling toward it
    if (c.y < top - 0.35) { c.vy = 0.5; c.y += 0.06; } else { c.y = top; c.vy = 0; }
    c.onGround = true;
    return true;
  }
  /** Turns walkers away from magma, long drops and (for non-swimmers) water. */
  function lookAhead(c) {
    const l = hypot(c.mx, c.mz), reach = c.hw + 0.9, ix = floor(c.x + c.mx / l * reach), iz = floor(c.z + c.mz / l * reach);
    const limit = c.sp.hostile ? 7 : 4;
    let bad = false;
    for (let j = floor(c.y), n = 0; ; j--, n++) {
      if (n > limit) { bad = c.onGround; break; }
      const id = W.get(ix, j, iz);
      if (id === GW.B.MAGMA) { bad = c.key !== 'cinderhulk'; break; }
      if (id === GW.B.WATER) { bad = !c.sp.swim && !c.inWater && !c.tamed; break; }
      if (W.solid(ix, j, iz)) break;
    }
    if (bad) { c.avoidA = c.side * 2.3; c.avoidT = 0.7; if (Math.random() < 0.25) c.side = -c.side; c.vx *= 0.3; c.vz *= 0.3; }
  }
  /** Ask the body to walk in direction (dx,dz). */
  function steer(c, dx, dz, speed) {
    const l = hypot(dx, dz);
    if (l < 0.001) { c.mx = c.mz = 0; return; }
    dx /= l; dz /= l;
    if (c.avoidT > 0) { const s = sin(c.avoidA), k = cos(c.avoidA), nx = dx * k - dz * s; dz = dx * s + dz * k; dx = nx; }
    c.mx = dx * speed; c.mz = dz * speed; c.wantYaw = yawTo(dx, dz);
  }
  const halt = (c) => { c.mx = c.mz = 0; };
  const toState = (c, st) => { c.st = st; c.stT = 0; c.hitMask = 0; c.fired = false; };
  const facePlayer = (c) => { c.wantYaw = yawTo(px - c.x, pz - c.z); };

  // ------------------------------------------------------------ animal minds
  function wander(c, dt, speed) {
    if ((c.wT -= dt) <= 0) {
      c.wGo = Math.random() < 0.6;
      c.wT = c.wGo ? rnd(2, 6) : rnd(1.5, 5);
      if (c.wGo) c.wAng += rnd(-1.6, 1.6);
    }
    if (c.wGo) steer(c, -sin(c.wAng), -cos(c.wAng), speed); else halt(c);
  }
  /** Shared animal reactions. Returns true when it has decided the movement. */
  function animalBasics(c, dt) {
    const dx = px - c.x, dz = pz - c.z;
    c.scare = max(0, c.scare - dt);
    if (c.scare > 0) { steer(c, -dx + sin(c.id * 7) * 2, -dz + cos(c.id * 7) * 2, c.sp.run); return true; }
    if (c.tamed) {
      if (c.sit) { halt(c); return true; }
      if (c.ownerHere && c.dist > 7 && c.dist < 45 && !F.mount) { steer(c, dx, dz, min(c.sp.run, c.sp.speed + c.dist * 0.35)); return true; }
      return false;
    }
    if (c.sp.tameable && heldKey === 'honeyfruit' && c.dist < 14 && alive) {
      if (c.dist > c.hw + 1.7) steer(c, dx, dz, c.sp.speed * 1.4); else { halt(c); facePlayer(c); }
      return true;
    }
    return false;
  }
  const think = {
    mossback(c, dt) { if (!animalBasics(c, dt)) wander(c, dt, c.sp.speed); },
    dunestrider(c, dt) { if (!animalBasics(c, dt)) wander(c, dt, c.sp.speed); },

    lumifox(c, dt) {
      if (!c.tamed) {
        // Shy but curious: keeps its distance unless you carry a treat.
        if (animalBasics(c, dt)) return;
        if (c.dist < 5 && alive) { steer(c, c.x - px, c.z - pz, 4); return; }
        wander(c, dt, c.sp.speed);
        return;
      }
      if (c.sit) { halt(c); return; }
      if (!c.ownerHere) { wander(c, dt, 1); return; }
      c.cd -= dt;
      let foe = c.foe;
      if (foe && (foe.dead || foe.removed || hypot(foe.x - px, foe.z - pz) > 18)) foe = c.foe = null;
      if (!foe && (c.cd2 -= dt) <= 0) {
        c.cd2 = 0.4;
        foe = c.foe = findFoe(c);
      }
      if (foe) {
        const dx = foe.x - c.x, dz = foe.z - c.z, d = hypot(dx, dz), reach = foe.hw + 1.3;
        if (d > reach * 0.8) steer(c, dx, dz, c.sp.run); else { halt(c); c.wantYaw = yawTo(dx, dz); }
        if (d < reach + 0.8 && c.cd <= 0 && c.onGround) { c.vy = 6.2; c.onGround = false; c.vx += dx / (d || 1) * 3; c.vz += dz / (d || 1) * 3; c.cd = 1.1; c.act = 1; say(c, 'chirp', 0.6, 1.4); }
        if (c.act > 0 && d < reach + 0.3 && c.cd < 0.95 && foe.y < c.y + 3) {
          c.act = 0; damage(foe, 6 * (0.5 + 0.5 * c.scale), dx, dz, { knock: 0.6, part: 'body', pet: true });
          burst(foe.x, foe.y + foe.h * 0.5, foe.z, 6, K.cyan, 3, 0.09, 0.5);
        }
        return;
      }
      if (c.dist > 3.2) steer(c, px - c.x, pz - c.z, min(c.sp.run + 1.5, 1.5 + c.dist * 0.8)); else halt(c);
    },

    puffalo(c, dt) {
      if (!c.tamed && c.scare <= 0 && c.dist < 2.4 && alive && P.vel && hypot(P.vel[0], P.vel[2]) > 4.5) c.scare = 3;
      c.puff += ((c.scare > 0 ? 1 : 0) - c.puff) * damp(c.scare > 0 ? 9 : 2, dt);
      c.gs = lerp(0.32, 0.12, c.puff);
      if (!animalBasics(c, dt)) wander(c, dt, c.sp.speed);
      // Only moves by hopping; each hop hangs in the air.
      if (hypot(c.mx, c.mz) > 0.2 && c.onGround && (c.cd -= dt) <= 0) { c.vy = 3.3 + c.puff * 0.8; c.onGround = false; c.squashV = 3; c.cd = rnd(0.1, 0.35); }
      if (c.onGround) { c.mx *= 0.15; c.mz *= 0.15; }
    },

    glimmerhop(c, dt) {
      if (!c.tamed && c.dist < 3 && alive && c.scare <= 0) c.scare = 1.5;
      if (!animalBasics(c, dt)) wander(c, dt, c.sp.speed);
      if (c.onGround || c.inWater) {
        if (hypot(c.mx, c.mz) > 0.2 && (c.cd -= dt) <= 0) { c.vy = c.scare > 0 ? 6.2 : 4.8; c.onGround = false; c.squashV = 5; c.cd = c.scare > 0 ? 0.12 : rnd(0.4, 1.1); c.vx = c.mx; c.vz = c.mz; } else if (c.onGround) halt(c);
      }
    },

    crystalhart(c, dt) {
      if (!c.tamed && c.dist < 9 && alive && c.scare <= 0) { c.scare = rnd(2.5, 4); if (c.dist < 8) say(c, 'crystal', 0.4, 1.2); }
      if (!animalBasics(c, dt)) wander(c, dt, c.sp.speed);
      if (c.scare > 0 && c.onGround && hypot(c.vx, c.vz) > 3) { c.vy = 7.4; c.onGround = false; }
      c.gs = c.scare > 0 ? 0.62 : 1;
    },

    skyray(c, dt) {
      c.scare = max(0, c.scare - dt);
      const lure = !c.tamed && heldKey === 'honeyfruit' && c.dist < 44 && alive, mine = c.tamed && c.ownerHere;
      if (c.sit) { halt(c); c.my = (groundNear(c.x, c.y, c.z, 0, 8) + 0.6 - c.y) * 1.2; } else if (lure || (mine && c.dist > 9 && c.dist < 80)) {
        const d = c.dist, ang = c.t * 0.5, rad = lure ? (d < 5 ? 0 : min(6, d * 0.4)) : 4;
        const gx = px + cos(ang) * rad - c.x, gz = pz + sin(ang) * rad - c.z;
        if (d > 2.6) steer(c, gx, gz, min(c.sp.run, hypot(gx, gz) * 0.8 + 0.4)); else { halt(c); facePlayer(c); }
        c.my = clamp((py + (d < 10 ? 0.6 : 5) - c.y) * 0.9, -4, 4);
      } else if (mine && c.dist <= 9) { halt(c); c.my = (py + 0.9 - c.y) * 0.7; } else {
        // Wide slow loops, always turning the same way.
        c.wAng += c.side * dt * 0.22;
        steer(c, -sin(c.wAng), -cos(c.wAng), c.scare > 0 ? c.sp.run : c.sp.speed);
        if ((c.wT -= dt) <= 0) { c.wT = 0.6; c.ty = min(ceiling() - 10, surface(c.x + c.vx * 2, c.z + c.vz * 2) + 13 + sin(c.id) * 4); }
        c.my = clamp((c.ty + sin(c.t * 0.4) * 2 + (c.scare > 0 ? 8 : 0) - c.y) * 0.5, -2.5, 3.5);
      }
      if (c.hitWall) c.my = 3.5;
    },

    driftjelly(c, dt) {
      c.scare = max(0, c.scare - dt);
      if (c.tamed) {
        if (c.sit || !c.ownerHere || c.dist < 3.5 || c.dist > 45) halt(c); else steer(c, px - c.x, pz - c.z, min(4.5, c.dist * 0.6));
        c.my = clamp(((c.ownerHere && !c.sit ? py + 1.6 : groundNear(c.x, c.y, c.z, 0, 8) + 1.2) - c.y) * 0.8, -3, 3) + sin(c.t * 2.2) * 0.35;
        return;
      }
      if ((c.wT -= dt) <= 0) { c.wT = rnd(3, 7); c.wAng = rnd(TAU); if (W.get(floor(c.x), floor(c.hy) - 1, floor(c.z)) !== GW.B.WATER) c.wAng = yawTo(c.hx - c.x, c.hz - c.z); }
      steer(c, -sin(c.wAng), -cos(c.wAng), c.scare > 0 ? 1.6 : c.sp.speed);
      c.my = clamp((c.hy + 2 + sin(c.t * 0.3 + c.id) * 1.2 - c.y) * 0.5, -0.7, 0.7) + max(0, sin(c.t * 2.2)) * 0.7 - 0.25;
      if (night < 0.2 && c.near > 12) { c.noDrops = true; kill(c); }
    },

    // ---------------------------------------------------------- strange fauna
    hoverling(c, dt) {
      c.scare = max(0, c.scare - dt); c.cd -= dt; c.act = max(0, c.act - dt * 3);
      const hover = (y) => { c.my = clamp((y + sin(c.t * 1.9 + c.id) * 0.18 - c.y) * 2.2, -4, 4); if (c.hitWall) c.my = 2.5; };
      if (c.scare > 0) { steer(c, c.x - px, c.z - pz, c.sp.run); hover(py + 3); return; }
      if (c.sit) { halt(c); hover(groundNear(c.x, c.y, c.z, 0, 8) + 0.5); return; }
      let foe = c.foe;
      if (foe && (foe.dead || foe.removed || !isFoe(foe) || !c.tamed || !c.ownerHere || hypot(foe.x - px, foe.z - pz) > 16)) foe = c.foe = null;
      if (!foe && c.tamed && c.ownerHere && (c.cd2 -= dt) <= 0) { c.cd2 = 0.4; foe = c.foe = findFoe(c); }
      if (foe) {                                        // weak static zaps, from a safe distance
        const dx = foe.x - c.x, dz = foe.z - c.z, d = hypot(dx, dz), hy = foe.y + foe.h * 0.5;
        if (d > 4.5) steer(c, dx, dz, c.sp.run); else steer(c, -dz * c.side - dx * 0.3, dx * c.side - dz * 0.3, 1.6);
        c.wantYaw = yawTo(dx, dz); hover(max(foe.y + 1.4, py + 0.8));
        if (d < 6.5 && c.cd <= 0) {
          c.cd = 1.5; c.act = 1; say(c, 'zap', 0.35, 1.8);
          arc(c.x, c.y + 0.3 * c.scale, c.z, foe.x, hy, foe.z, K.cyan);
          damage(foe, 2.5 * (0.5 + 0.5 * c.scale), dx, dz, { knock: 0.25, part: 'body', pet: true });
        }
        return;
      }
      if (alive && (c.tamed ? c.ownerHere : c.dist < 15)) { // hovers at your shoulder, watching
        const a = c.t * 0.35 + c.id * 2, gx = px + cos(a) * 2.2 - c.x, gz = pz + sin(a) * 2.2 - c.z, d = hypot(gx, gz);
        if (d > 0.4) steer(c, gx, gz, min(c.sp.run + 1.5, d * 1.3)); else halt(c);
        facePlayer(c); hover(py + 1.5);
      } else { wander(c, dt, c.sp.speed * 0.6); hover(groundNear(c.x, c.y, c.z, 0, 8) + 1.3); }
    },

    prismback(c, dt) {
      c.scare = max(0, c.scare - dt);
      if (!c.tamed && c.scare <= 0 && c.dist < 2.6 && alive && P.vel && hypot(P.vel[0], P.vel[2]) > 4.5) c.scare = 2.5;
      c.puff += ((c.scare > 0 ? 1 : 0) - c.puff) * damp(7, dt);
      if ((c.shedT -= dt) <= 0) {                       // an old crystal works loose
        c.shedT = c.near < 40 ? rnd(120, 240) : 10;
        if (c.near < 40) { dropItem('crystal_shard', c.x, c.y + 0.8, c.z, 1); say(c, 'crystal', 0.5, 1.5); burst(c.x, c.y + 1, c.z, 8, K.crysP, 2.5, 0.08, 0.7, 1, 4); }
      }
      if (c.scare > 0 || c.sit) { halt(c); return; }    // pulls into its shell
      if (!animalBasics(c, dt)) wander(c, dt, c.sp.speed);
    },

    petalwing(c, dt) {
      c.scare = max(0, c.scare - dt);
      const lure = !c.tamed && heldKey === 'honeyfruit' && c.dist < 32 && alive, mine = c.tamed && c.ownerHere;
      if (c.sit) { halt(c); c.my = clamp((groundNear(c.x, c.y, c.z, 0, 8) + 0.15 - c.y) * 1.5, -3, 3); return; }
      if (lure || (mine && c.dist > 6 && c.dist < 80)) {
        if (c.dist > 2.6) steer(c, px - c.x, pz - c.z, min(c.sp.run, c.dist * 0.7)); else { halt(c); facePlayer(c); }
        c.my = clamp((py + (c.dist < 8 ? 0.7 : 3) - c.y) * 1.1, -4, 4);
      } else if (mine) { halt(c); c.my = (py + 0.7 - c.y) * 0.8; } else {
        // Drifts from flower to flower, dipping and rising.
        if ((c.wT -= dt) <= 0) { c.wT = rnd(2, 5); c.wAng += rnd(-1.4, 1.4); c.ty = rnd(1.4, 5.5); }
        steer(c, -sin(c.wAng), -cos(c.wAng), c.scare > 0 ? c.sp.run : c.sp.speed);
        c.my = clamp((groundNear(c.x, c.y, c.z, 0, 14) + c.ty + (c.scare > 0 ? 6 : 0) - c.y) * 0.8, -2, 3);
      }
      c.my += sin(c.t * 5) * 0.4;
      if (c.hitWall) c.my = 3;
    },

    tidestrider(c, dt) {
      if (animalBasics(c, dt)) return;
      wander(c, dt, c.sp.speed);
      if (c.onWater && c.wGo) {                         // grazers prefer to stay out on the lagoon
        const x = floor(c.x - sin(c.wAng) * 2.5), z = floor(c.z - cos(c.wAng) * 2.5);
        if (W.get(x, floor(c.y - 0.3), z) !== GW.B.WATER) c.wAng += c.side * 2.5 * dt;
      }
    },

    arcsentry(c, dt) {
      c.cd -= dt; c.scare = max(0, c.scare - dt); c.turn = 2.6;
      const dx = px - c.x, dz = pz - c.z;
      if ((c.seenT -= dt) <= 0) {                       // seen = inside the searchlight (or already tracked) with a clear line
        c.seenT = 0.12;
        const off = abs(wrap(yawTo(dx, dz) - c.yaw - (c.st === 'idle' && c.scare <= 0 ? c.act : 0)));
        c.seen = alive && c.dist < 26 && (F.foe || off < (c.scare > 0 ? 1.6 : 0.4) || c.dist < 3) && clearSight(F, c.x, c.y + SENTRY_EYE * c.scale, c.z);
        if (c.seen) { if (c.scare <= 0) { say(c, 'robot', 0.8, 1.2); c.cd = max(c.cd, 0.5); } c.scare = 6; }
      }
      if (!alive) c.scare = 0;
      if (c.st === 'idle') {
        c.puff = 0;
        if (c.scare > 0) {
          c.act -= c.act * damp(8, dt);
          if (c.dist > 13) steer(c, dx, dz, c.sp.speed); else if (c.dist < 6) steer(c, -dx, -dz, c.sp.speed * 0.8); else steer(c, -dz * c.side, dx * c.side, 1);
          facePlayer(c);
          if (c.cd <= 0 && c.seen && c.dist < 24 && abs(wrap(c.wantYaw - c.yaw)) < 0.5) { toState(c, 'aim'); say(c, 'beam_charge', 0.8, 1.1); say(c, 'warn', 0.5, 1.7); }
        } else { c.act += (sin(c.t * 0.9) * 0.9 - c.act) * damp(5, dt); wander(c, dt, 0.9); }
      } else if (c.st === 'aim') {                      // the shot always follows the visible line: this yaw and pitch
        halt(c); c.act = clamp(c.stT, 0, 1);
        const my = c.y + SENTRY_EYE * c.scale;
        if (c.stT < 0.7) { c.turn = 7; facePlayer(c); c.pitchAim = clamp(atan2(py + 1 - my, max(0.6, c.dist)), -1.2, 1.2); } else c.wantYaw = null;
        c.puff = 2 + c.pitchAim;
        if (!alive) toState(c, 'idle');
        else if (c.stT >= 1) {
          const cp = cos(c.pitchAim), fx = -sin(c.yaw) * cp, fz = -cos(c.yaw) * cp, fy = sin(c.pitchAim), s = 0.6 * c.scale;
          shoot('bolt', c, c.x + fx * s, my + fy * s, c.z + fz * s, fx, fy, fz, 30, 12, 0.3);
          say(c, 'plasma', 0.8, 0.9); say(c, 'zap', 0.7, 0.7); c.vx = -fx * 3; c.vz = -fz * 3; c.knockT = 0.15;
          toState(c, 'recoil'); c.cd = rnd(1.8, 3); c.side = -c.side;
        }
      } else { halt(c); c.puff = 0; c.act = max(0, 1 - c.stT * 2); if (c.stT > 0.6) toState(c, 'idle'); }
    },

    nullshade(c, dt) {
      c.cd -= dt; c.exposed = c.st === 'tired';
      const base = groundNear(c.x, c.y, c.z, 0, 8);
      c.my = clamp((base + 0.45 + sin(c.t * 1.2) * 0.2 - c.y) * 2, -3, 3);
      if (!alive || c.dist > 32) { c.act = max(0, c.act - dt); if (c.st !== 'idle') toState(c, 'idle'); wander(c, dt, 1); return; }
      const dx = px - c.x, dz = pz - c.z;
      if (c.st === 'idle') {
        c.act = max(0, c.act - dt * 2);
        if (c.dist > 9) steer(c, dx, dz, c.sp.speed); else steer(c, -dz * c.side - dx * 0.2, dx * c.side - dz * 0.2, 1.4);
        if (c.cd <= 0 && c.dist < 12 && clearSight(F, c.x, c.y + 1, c.z)) { toState(c, 'pull'); c.cd2 = 0; c.count = 0; say(c, 'portal', 0.8, 0.6); say(c, 'warn', 0.5, 0.5); }
      } else if (c.st === 'pull') {
        halt(c); c.act = clamp(c.stT / 0.6, 0, 1);
        if (c.stT > 0.6 && (c.cd2 -= dt) <= 0) {
          c.cd2 = 0.2; let held = 0;
          for (const v of targets) {                    // anything solid between you and it breaks the pull
            const vx = c.x - v.x, vz = c.z - v.z, d = hypot(vx, vz);
            if (!v.alive || d > 14 || !clearSight(v, c.x, c.y + 1, c.z)) continue;
            held++; if (d > 1.4 && v.p.knock) { const k = 5 * min(1, (d - 1.2) / 2); v.p.knock(vx / d * k, 0, vz / d * k); }
          }
          c.count = held ? 0 : c.count + 1;
        }
        if (c.count >= 3) { toState(c, 'tired'); say(c, 'zap', 0.5, 0.5); } else if (c.stT > 2.8 || (c.stT > 1 && c.dist < 2.2)) { toState(c, 'pulse'); say(c, 'warn', 0.9, 0.7); }
      } else if (c.st === 'pulse') {                    // folds tight, then snaps open
        halt(c); c.act = 1 - smooth(c.stT / 0.7) * 0.9;
        if (c.stT > 0.75) {
          hitAll(c.x, c.y, c.z, 3.4, 1.5, 2.6, 13, 'a Nullshade', 8, 5);
          burst(c.x, c.y + 1, c.z, 34, K.voidC, 9, 0.13, 0.6, 1, 0); burst(c.x, c.y + 1, c.z, 12, K.white, 7, 0.08, 0.6, 1, 0);
          say(c, 'explode', 0.6, 0.7); quake(c.x, c.z, 0.4); toState(c, 'tired');
        }
      } else { halt(c); c.act = max(0, c.act - dt * 2); if (c.stT > 1.7) { toState(c, 'idle'); c.cd = rnd(2, 3.5); c.side = -c.side; } }
      facePlayer(c);
    },

    sporehulk(c, dt) {
      c.cd -= dt;
      const dx = px - c.x, dz = pz - c.z;
      if (c.st === 'idle') {
        c.puff = max(0, c.puff - dt * 2);
        if (!alive || c.dist > 28) { wander(c, dt, 1); return; }
        if (c.dist > 2.2) steer(c, dx, dz, c.sp.speed); else { halt(c); facePlayer(c); }
        if (c.dist < 3.6 && c.cd <= 0 && abs(py - c.y) < 2.5) { toState(c, 'inflate'); say(c, 'growl', 0.9, 0.6); say(c, 'warn', 0.6, 0.6); }
      } else if (c.st === 'inflate') {
        halt(c); facePlayer(c); c.puff = smooth(c.stT / 1.1);
        if (c.stT > 1.2) {
          toState(c, 'vent'); c.squashV = -5;
          hazard('spore', c, c.x, c.y, c.z, 3.1, 7, 4, 'glowing spores');
          say(c, 'hiss', 1, 0.5); say(c, 'splash', 0.6, 0.6); burst(c.x, c.y + 1, c.z, 34, K.spore, 6, 0.14, 1.1, 1, 1);
        }
      } else { halt(c); c.puff = max(0, 1 - c.stT * 4); if (c.stT > 1) { toState(c, 'idle'); c.cd = rnd(4.5, 6.5); } }
    },

    prism_stalker(c, dt) {
      c.cd -= dt; c.exposed = c.st === 'tired';
      const dx = px - c.x, dz = pz - c.z;
      if (c.st === 'idle') {                            // unseen, circling
        c.act = max(0, c.act - dt * 4);
        if (!alive || c.dist > 30) { wander(c, dt, 1.6); return; }
        const pullIn = clamp((c.dist - 6.5) * 0.35, -1, 1);
        steer(c, -dz * c.side + dx * pullIn, dx * c.side + dz * pullIn, c.dist > 14 ? c.sp.speed * 1.2 : c.sp.speed);
        if (c.hitWall) c.side = -c.side;
        if (c.cd <= 0 && c.dist < 9 && c.onGround && abs(py - c.y) < 3 && clearSight(F, c.x, c.y + 0.9, c.z)) { toState(c, 'reveal'); say(c, 'crystal', 1, 1.3); say(c, 'warn', 0.6, 1.4); }
      } else if (c.st === 'reveal') {
        halt(c); facePlayer(c); c.turn = 9; c.act = smooth(c.stT / 0.5);
        if (c.stT > 0.7) { toState(c, 'slash'); c.count = 0; this.stalkerLeap(c, clamp(c.dist * 2.4, 6, 14), 4.4); }
      } else if (c.st === 'slash') {
        halt(c); c.act = -sin(clamp((c.count ? c.stT - 0.55 : c.stT) / 0.4, 0, 1) * PI);
        if (!c.count && c.stT > 0.55) { c.count = 1; c.fired = false; this.stalkerLeap(c, clamp(c.dist * 2.4, 3, 8), 2.6); }
        const w = c.count ? c.stT - 0.55 : c.stT;
        if (!c.fired && w > 0.1 && w < 0.45 && hitAll(c.x - sin(c.yaw) * 0.5, c.y, c.z - cos(c.yaw) * 0.5, 1.15, 0.8, 1.7, 8, 'a Prism Stalker')) { c.fired = true; say(c, 'hit', 0.8, 1.2); }
        if (c.stT > 1.1) toState(c, 'tired');
      } else { halt(c); c.turn = 6; c.act = 0; if (c.stT > 1.4) { toState(c, 'idle'); c.cd = rnd(2, 3.5); if (Math.random() < 0.5) c.side = -c.side; } }
    },
    stalkerLeap(c, speed, up) {
      const d = c.dist || 1; c.vx = (px - c.x) / d * speed; c.vz = (pz - c.z) / d * speed; c.vy = up; c.onGround = false; c.knockT = 0.4; c.yaw = yawTo(px - c.x, pz - c.z); say(c, 'swing', 0.9, 1.4);
    },

    // ---------------------------------------------------------- monsters
    gloamling(c, dt) {
      c.cd -= dt;
      if (c.st === 'strike') c.seen = false;
      else if ((c.seenT -= dt) <= 0) {
        // Anybody's gaze will do.
        c.seenT = 0.12; c.seen = false;
        for (const v of targets) if (v.alive && hypot(v.x - c.x, v.z - c.z) < 26 && inView(v, c, 0.74) && clearSight(v, c.x, c.y + 0.5, c.z)) { c.seen = true; break; }
      }
      if (c.seen) { halt(c); if (c.onGround) c.vx = c.vz = 0; c.stT -= dt; return; }
      if (!alive || c.dist > 34) { wander(c, dt, 2); return; }
      if (c.st === 'idle') {
        // Spread around the player, then close in.
        const a = c.id * 2.4, r = c.dist > 4 ? 2.2 : 0;
        steer(c, px + cos(a) * r - c.x, pz + sin(a) * r - c.z, c.sp.speed);
        if (c.dist < 1.7 && abs(py - c.y) < 1.8) { halt(c); facePlayer(c); if (c.cd <= 0) { toState(c, 'wind'); say(c, 'hiss', 0.7, 1.6); } }
      } else if (c.st === 'wind') {
        halt(c); facePlayer(c); c.act = clamp(c.stT / 0.55, 0, 1);
        if (c.dist > 3) { toState(c, 'idle'); c.act = 0; } else if (c.stT > 0.55) { toState(c, 'strike'); const d = c.dist || 1; c.vx = (px - c.x) / d * 6; c.vz = (pz - c.z) / d * 6; c.vy = 3; c.onGround = false; c.knockT = 0.2; }
      } else {
        halt(c); c.act = max(0, 1 - c.stT * 4);
        if (!c.fired && hitAll(c.x, c.y, c.z, 0.9, 1.4, 1.6, 6, 'a Gloamling')) { c.fired = true; say(c, 'hit', 0.6, 1.4); }
        if (c.stT > 0.35) { toState(c, 'idle'); c.cd = rnd(0.7, 1.4); c.act = 0; }
      }
    },

    thornmaw(c, dt) {
      halt(c);
      if (c.st === 'buried') {
        c.cd2 -= dt;
        if (alive && c.dist < 4 && abs(py - c.y) < 3 && c.cd2 <= 0) { toState(c, 'rumble'); say(c, 'warn', 0.8, 0.8); }
      } else if (c.st === 'rumble') {
        if (c.stT > 0.7) {
          toState(c, 'up'); c.squashV = 7; c.cd = 0.9; say(c, 'growl', 0.9, 1.2); quake(c.x, c.z, 0.35);
          burst(c.x, c.y + 0.3, c.z, 22, K.vine2, 6, 0.14, 0.7, 0.1, 9);
          hitAll(c.x, c.y, c.z, 2.6, 0.5, 1.4, 12, 'a Thornmaw', 5, 5);
        }
      } else if (c.st === 'up') {
        facePlayer(c); c.cd -= dt;
        c.act += (0 - c.act) * damp(8, dt);
        if (alive && c.dist < 4.6 && c.cd <= 0) { toState(c, 'rear'); say(c, 'hiss', 0.7, 0.8); } else if (c.dist > 9 && c.stT > 3) { toState(c, 'buried'); c.cd2 = 1.5; }
      } else if (c.st === 'rear') {                     // telegraph: leans back, jaws wide
        if (c.stT < 0.4) facePlayer(c);
        c.act = -smooth(c.stT / 0.4) * 0.8;
        if (c.stT > 0.62) toState(c, 'lunge');
      } else {
        c.act = c.stT < 0.16 ? lerp(-0.8, 1, c.stT / 0.16) : max(0, 1 - max(0, c.stT - 0.3) * 3);
        if (c.stT > 0.1 && c.stT < 0.32) {
          const fx = -sin(c.yaw), fz = -cos(c.yaw);
          for (const v of targets) {
            if (!v.alive || c.hitMask & v.bit) continue;
            const dx = v.x - c.x, dz = v.z - c.z, along = dx * fx + dz * fz;
            if (along > -0.4 && along < 4 && abs(dx * fz - dz * fx) < 0.95 && abs(v.y - c.y) < 2) { c.hitMask |= v.bit; hurtView(v, 10, c.x, c.y, c.z, 'a Thornmaw'); say(c, 'hit', 0.8, 0.8); }
          }
        }
        if (c.stT > 0.7) { toState(c, 'up'); c.stT = 1; c.cd = rnd(0.7, 1.3); }
      }
    },

    lantern_widow(c, dt) {
      c.cd -= dt; c.cd2 -= dt;
      const dx = px - c.x, dz = pz - c.z;
      if (!alive || c.dist > 30) { c.act = 0; if (c.st !== 'idle') toState(c, 'idle'); wander(c, dt, 1.2); return; }
      if (c.st === 'idle') {
        c.act = max(0, c.act - dt * 4);
        const stuckPrey = F.slowT > 0.3;
        if (stuckPrey || c.dist < 4) { if (c.dist > 1.9) steer(c, dx, dz, stuckPrey ? 4.6 : c.sp.speed); else { halt(c); facePlayer(c); } } else if (c.dist > 11) steer(c, dx, dz, c.sp.speed);
        else { steer(c, -dz * c.side + dx * 0.15, dx * c.side + dz * 0.15, 1.6); facePlayer(c); }
        if (c.dist < 3.4 && c.cd <= 0) { toState(c, 'rear'); say(c, 'hiss', 0.9, 0.8); } else if (c.dist > 4 && c.dist < 14 && c.cd2 <= 0 && clearSight(F, c.x, c.y + 1.4, c.z)) { toState(c, 'spit'); say(c, 'warn', 0.7, 1.3); }
      } else if (c.st === 'spit') {
        halt(c); facePlayer(c);
        if (c.stT > 0.65) {
          lob('web', c, c.x - sin(c.yaw) * 1.1, c.y + 1.3, c.z - cos(c.yaw) * 1.1, px, py + 0.8, pz, 14, 9, 5, 0.6);
          say(c, 'bow', 0.6, 0.6); toState(c, 'idle'); c.cd2 = rnd(4, 6.5); c.side = -c.side;
        }
      } else if (c.st === 'rear') {
        halt(c); if (c.stT < 0.4) facePlayer(c);
        c.act = smooth(c.stT / 0.45);
        if (c.stT > 0.6) { toState(c, 'pounce'); c.vx = -sin(c.yaw) * 8; c.vz = -cos(c.yaw) * 8; c.vy = 3; c.onGround = false; c.knockT = 0.3; }
      } else {
        halt(c); c.act = max(0, 1 - c.stT * 3);
        if (!c.fired && hitAll(c.x, c.y, c.z, 1.4, 0.8, 2, 11, 'a Lantern Widow')) { c.fired = true; say(c, 'hit', 0.8, 0.9); }
        if (c.stT > 0.5) { toState(c, 'idle'); c.cd = rnd(1.2, 2); }
      }
    },

    shardback(c, dt) {
      c.cd -= dt; c.noAvoid = c.st === 'roll'; c.exposed = c.st === 'stun';
      const dx = px - c.x, dz = pz - c.z;
      if (c.st === 'idle') {
        c.act = max(0, c.act - dt * 4);
        if (!alive || c.dist > 30) { wander(c, dt, 1.2); return; }
        if (c.dist > 9 || c.cd > 0) { if (c.dist > 3) steer(c, dx, dz, c.sp.speed); else steer(c, -dx, -dz, c.sp.speed); } else { halt(c); facePlayer(c); }
        if (c.dist < 15 && c.cd <= 0 && abs(py - c.y) < 3 && clearSight(F, c.x, c.y + 0.8, c.z)) { toState(c, 'curl'); say(c, 'warn', 0.9, 0.7); }
      } else if (c.st === 'curl') {
        halt(c); c.act = smooth(c.stT / 0.35);
        if (c.stT < 0.65) { facePlayer(c); c.tx = dx / (c.dist || 1); c.tz = dz / (c.dist || 1); }
        if (c.stT > 0.9) { toState(c, 'roll'); say(c, 'growl', 0.8, 1.4); }
      } else if (c.st === 'roll') {
        const sp = min(14, 5 + c.stT * 26);
        c.act = 1; c.mx = c.tx * sp; c.mz = c.tz * sp; c.wantYaw = yawTo(c.tx, c.tz);
        if (c.onGround) { c.vx = c.mx; c.vz = c.mz; }
        for (const v of targets) if (v.alive && !(c.hitMask & v.bit) && within(v, c.x, c.y, c.z, 1.05, 0.5, 1.2)) { c.hitMask |= v.bit; hurtView(v, 14, c.x, c.y, c.z, 'a Shardback'); if (v.p.knock) v.p.knock(c.tx * 8, 5, c.tz * 8); }
        if (c.hitWall && c.stT > 0.08) {
          toState(c, 'stun'); halt(c); c.vx = -c.tx * 4; c.vz = -c.tz * 4; c.vy = 5; c.onGround = false; c.knockT = 0.3;
          say(c, 'crystal', 1, 0.6); say(c, 'explode', 0.4, 1.4); quake(c.x, c.z, 0.5); burst(c.x + c.tx, c.y + 0.7, c.z + c.tz, 16, K.shaC, 5);
        } else if (c.stT > 1.7) toState(c, 'tired');
      } else if (c.st === 'stun') {
        halt(c); c.act = max(0, 1 - c.stT * 3);
        if (c.stT > 3.4) { toState(c, 'idle'); c.cd = rnd(1.2, 2); }
      } else { halt(c); c.act = max(0, 1 - c.stT * 2); if (c.stT > 1.2) { toState(c, 'idle'); c.cd = rnd(1.2, 2.2); } }
    },

    mirewisp(c, dt) {
      c.cd -= dt; c.cd2 -= dt;
      c.my = clamp((groundNear(c.x, c.y, c.z, 0, 6) + 0.9 + sin(c.t * 1.7) * 0.25 - c.y) * 2, -3, 3);
      if (!alive || c.dist > 30) { c.puff = 0; c.act = 0; if (c.st !== 'idle') toState(c, 'idle'); wander(c, dt, 1); return; }
      if (c.st === 'idle') {
        c.puff = max(0, c.puff - dt * 5); c.act = max(0, c.act - dt * 3);
        const a = c.t * 0.5 + c.id;
        if (c.dist > 13) steer(c, px - c.x, pz - c.z, 2.6); else steer(c, cos(a), sin(a), 0.8);
        if (c.cd2 <= 0) { toState(c, 'fade'); say(c, 'zap', 0.4, 0.6); } else if (c.cd <= 0 && c.dist < 16 && clearSight(F, c.x, c.y + 1, c.z)) { toState(c, 'wind'); say(c, 'warn', 0.5, 1.6); }
      } else if (c.st === 'wind') {
        halt(c); c.act = clamp(c.stT / 0.6, 0, 1);
        if (c.stT > 0.65) { lob('orb', c, c.x - sin(c.yaw) * 0.6, c.y + 1.7, c.z - cos(c.yaw) * 0.6, px, py + 1, pz, 7.5, 7, 9, 0.45); say(c, 'zap', 0.6, 0.9); toState(c, 'idle'); c.cd = rnd(2, 3); }
      } else {                                          // shimmer out, then in
        halt(c); c.puff = clamp(c.stT / 0.35, 0, 1);
        if (c.stT > 0.38) {
          burst(c.x, c.y + 0.8, c.z, 10, K.mirC, 2.5, 0.09, 0.6, 1, 0);
          for (let i = 0; i < 8; i++) {
            const a = rnd(TAU), r = rnd(5, 9), x = px + cos(a) * r, z = pz + sin(a) * r;
            if (!W.loaded(floor(x), floor(z))) continue;
            const y = standingY(x, py, z, c.hw, c.h + 0.5);
            if (y === null) continue;
            c.x = x; c.y = y + 0.6; c.z = z; c.vx = c.vy = c.vz = 0; break;
          }
          burst(c.x, c.y + 0.8, c.z, 10, K.mirC, 2.5, 0.09, 0.6, 1, 0);
          toState(c, 'idle'); c.cd2 = rnd(3.5, 5.5); c.cd = max(c.cd, 0.5);
        }
      }
      facePlayer(c);
    },

    screechwing(c, dt) {
      c.cd -= dt;
      if (!alive || c.dist > 40) { if (c.st !== 'idle') toState(c, 'idle'); c.act = 0; c.wAng += dt * 0.7 * c.side; steer(c, -sin(c.wAng), -cos(c.wAng), 4); c.my = clamp(c.hy + 4 - c.y, -2, 2); return; }
      if (c.st === 'idle') {
        c.act = max(0, c.act - dt * 3);
        c.wAng += dt * 0.9 * c.side;
        steer(c, px + cos(c.wAng) * 7 - c.x, pz + sin(c.wAng) * 7 - c.z, c.sp.speed); c.my = clamp((py + 5.5 + sin(c.t * 2) - c.y) * 1.5, -5, 5);
        if (c.hitWall) { c.side = -c.side; c.wAng += c.side; }
        if (c.cd <= 0 && c.dist < 13 && clearSight(F, c.x, c.y, c.z)) { toState(c, 'screech'); say(c, 'screech', 0.9, 1.3); }
      } else if (c.st === 'screech') {
        halt(c); c.my = 0.6; facePlayer(c); c.act = clamp(c.stT / 0.3, 0, 1);
        if (c.stT < 0.5) { c.tx = px; c.ty = py + 0.9; c.tz = pz; }
        if (c.stT > 0.7) {
          const dx = c.tx - c.x, dy = c.ty - c.y, dz = c.tz - c.z, d = hypot(dx, dy, dz) || 1;
          c.tx = dx / d * 16; c.ty = dy / d * 16; c.tz = dz / d * 16; c.cd2 = d / 16 + 0.18; toState(c, 'dive'); say(c, 'swing', 0.8, 0.7);
        }
      } else {
        c.mx = c.vx = c.tx; c.my = c.vy = c.ty; c.mz = c.vz = c.tz; c.wantYaw = yawTo(c.tx, c.tz);
        if (!c.fired && hitAll(c.x, c.y, c.z, 0.9, 0.4, 0.9, 9, 'a Screechwing')) c.fired = true;
        if (c.stT > c.cd2 || c.hitWall || c.fired) { toState(c, 'idle'); c.vy = 5; c.cd = rnd(2, 3.6); }
      }
    },

    // ------------------------------------------------------------ elites
    cinderhulk(c, dt) {
      c.cd -= dt; c.cd2 -= dt;
      if (!eliteAwake(c, dt)) return;
      const angry = c.hp < c.maxHp * 0.5, dx = px - c.x, dz = pz - c.z;
      if (c.st === 'idle') {
        c.act = max(0, c.act - dt * 3);
        if (c.dist > 3.2) steer(c, dx, dz, angry ? 3.4 : c.sp.speed); else { halt(c); facePlayer(c); }
        if (c.dist < 7 && c.cd <= 0) { toState(c, 'slam'); say(c, 'warn', 1, 0.6); c.count = angry ? 2 : 1; } else if (c.dist > 6.5 && c.cd2 <= 0) { toState(c, 'throw'); say(c, 'warn', 0.9, 0.9); c.count = angry ? 5 : 3; }
      } else if (c.st === 'slam') {                     // fists rise, then crash down
        halt(c); if (c.stT < 0.7) facePlayer(c);
        c.act = c.stT < 0.9 ? smooth(c.stT / 0.7) : max(-0.3, 1 - (c.stT - 0.9) * 13);
        if (!c.fired && c.stT > 1.0) {
          c.fired = true;
          const fx = c.x - sin(c.yaw) * 2.1, fz = c.z - cos(c.yaw) * 2.1;
          hitAll(fx, c.y, fz, 2.1, 1, 2.2, 20, 'the Cinderhulk');
          hazard('ring', c, fx, c.y, fz, 13, 0, 14, 'a Cinderhulk shockwave');
          say(c, 'explode', 1, 0.7); quake(c.x, c.z, 1); burst(fx, c.y + 0.2, fz, 30, K.lava, 8, 0.18, 0.8, 1, 10);
        }
        if (c.stT > 1.45) { if (--c.count > 0) { toState(c, 'slam'); c.stT = 0.15; say(c, 'warn', 1, 0.7); } else { toState(c, 'spent'); say(c, 'growl', 0.8, 0.4); } }
      } else if (c.st === 'spent') {                    // stooped, chest open: hit the core
        halt(c); c.act = -0.3;
        if (c.stT > 3) { toState(c, 'idle'); c.cd = rnd(1.8, 3); c.cd2 = max(c.cd2, 1.2); }
      } else {
        halt(c); facePlayer(c);
        c.act = c.count > 0 ? smooth((c.stT - 0.15) / 0.6) * 0.95 : 0;
        if (c.stT > 0.9) {
          c.stT = 0.3;
          const lead = 0.35 + c.dist * 0.012, vel = P.vel;
          lob('rock', c, c.x - sin(c.yaw) * 1.4, c.y + 4.3, c.z - cos(c.yaw) * 1.4, px + (vel ? vel[0] : 0) * lead, py + 0.3, pz + (vel ? vel[2] : 0) * lead, 15, 16, 13, 0.55);
          say(c, 'swing', 1, 0.5);
          if (--c.count <= 0) { toState(c, 'idle'); c.cd2 = rnd(4, 6); c.cd = max(c.cd, 0.6); }
        }
      }
      c.exposed = c.st === 'spent';
    },

    frostwail(c, dt) {
      c.cd -= dt;
      const ground = groundNear(c.x, c.y, c.z, 3, 12), dx = px - c.x, dz = pz - c.z;
      c.my = (ground + 1.1 + sin(c.t * 1.3) * 0.3 - c.y) * 1.6;
      if (!eliteAwake(c, dt)) return;
      const angry = c.hp < c.maxHp * 0.5;
      if (c.st === 'idle') {
        c.act = max(0, c.act - dt * 3);
        // Circles at mid range like a slow storm.
        const d = c.dist || 1, radial = clamp((d - 7.5) * 0.5, -1, 1);
        steer(c, dx / d * radial - dz / d * c.side * 0.8, dz / d * radial + dx / d * c.side * 0.8, c.sp.speed); facePlayer(c);
        if (c.cd <= 0 && c.dist < 18) {
          if (c.count++ % 2 === 0) { toState(c, 'rain'); say(c, 'screech', 1, 0.5); } else { toState(c, 'inhale'); say(c, 'warn', 1, 1); }
          c.cd2 = 0.4;
        }
      } else if (c.st === 'rain') {
        halt(c); facePlayer(c); c.act = min(1, c.stT * 2); c.my = (ground + 4 - c.y) * 1.5;
        if (c.stT > 0.6 && (c.cd2 -= dt) <= 0 && c.stT < 3.4) {
          c.cd2 = angry ? 0.2 : 0.3;
          for (const v of views) {                      // everyone in the arena gets their own weather
            if (!v.alive || hypot(v.x - c.hx, v.z - c.hz) > 32) continue;
            const a = rnd(TAU), r = Math.random() < 0.4 ? 0 : rnd(1.5, 6), x = v.x + cos(a) * r, z = v.z + sin(a) * r;
            hazard('ice', c, x, groundNear(x, v.y, z, 3, 8), z, 1.25, 1.05, 12, 'a falling icicle');
          }
        }
        if (c.stT > 4) { toState(c, 'idle'); c.cd = rnd(1.4, 2.4); }
      } else if (c.st === 'inhale') {
        c.act = min(1, c.stT * 2);
        if (c.dist > 5) steer(c, dx, dz, 5); else halt(c);
        facePlayer(c); c.my = (py + 0.6 - c.y) * 1.8;
        if (c.stT > 1.1) { toState(c, 'breath'); c.cd2 = 0.15; say(c, 'hiss', 1, 0.5); }
      } else if (c.st === 'breath') {                   // turns slowly: strafe around it
        halt(c); facePlayer(c); c.turn = 0.75; c.act = 1; c.my = (py + 0.4 - c.y) * 1.8;
        if ((c.cd2 -= dt) <= 0) {
          c.cd2 = 0.4;
          for (const v of views) {
            const vx = v.x - c.x, vz = v.z - c.z;
            if (v.alive && hypot(vx, vz) < 8 && abs(wrap(yawTo(vx, vz) - c.yaw)) < 0.42 && abs(v.y - c.y) < 3.5) { hurtView(v, 7, c.x, c.y + 1, c.z, 'Frostwail\'s breath'); slowView(v, 1.2); }
          }
        }
        if (c.stT > 2.4) { c.turn = 6; toState(c, 'spent'); say(c, 'moo', 0.5, 0.4); }
      } else {                                          // sinks low, exhausted
        halt(c); c.my = (ground + 0.15 - c.y) * 2; c.act = max(0, c.act - dt * 2);
        if (c.stT > 3.2) { toState(c, 'idle'); c.cd = rnd(0.8, 1.6); c.side = -c.side; }
      }
      c.exposed = c.st === 'spent';
    },

    thornqueen(c, dt) {
      halt(c); c.cd -= dt;
      if (c.st !== 'sink' && c.st !== 'rise') c.puff = max(0, c.puff - dt * 2);
      if (!eliteAwake(c, dt)) return;
      const angry = c.hp < c.maxHp * 0.5;
      if (c.st === 'idle') {
        facePlayer(c); c.act = max(0, c.act - dt * 3);
        if (c.cd <= 0) {
          if (c.count >= 3) { c.count = 0; toState(c, 'bloom'); say(c, 'crystal', 1, 0.5); toast('The Thornqueen blooms. Strike now!'); } else if (c.dist > 15) { toState(c, 'sink'); say(c, 'growl', 0.8, 0.6); } else {
            c.count++;
            if (c.dist < 4.2) { toState(c, 'sweep'); say(c, 'warn', 1, 0.8); } else if (c.count === 2 && summonCount(c) < 2) { toState(c, 'call'); say(c, 'roar', 0.8, 1.3); } else { toState(c, 'roots'); say(c, 'warn', 1, 0.7); }
          }
        }
      } else if (c.st === 'sweep') {                    // arms wind back, then a wide low scythe
        if (c.stT < 0.6) facePlayer(c);
        c.act = c.stT < 0.75 ? smooth(c.stT / 0.6) : max(-1, 1 - (c.stT - 0.75) * 10);
        if (!c.fired && c.stT > 0.85) { c.fired = true; say(c, 'swing', 1, 0.5); hitAll(c.x, c.y, c.z, 4.3, 1, 1.1, 14, 'the Thornqueen', 7, 6); }
        if (c.stT > 1.3) { toState(c, 'idle'); c.cd = rnd(0.8, 1.4); }
      } else if (c.st === 'roots') {                    // plunges her hands down; spikes race along the ground
        c.act = smooth(c.stT / 0.5); if (c.stT < 0.35) facePlayer(c);
        if (!c.fired && c.stT > 0.45) {
          c.fired = true;
          const lanes = angry ? 2 : 0, base = yawTo(px - c.x, pz - c.z);
          for (let l = -lanes / 2; l <= lanes / 2; l++) for (let i = 0; i < 11; i++) {
            const a = base + l * 0.42, r = 2.4 + i * 1.45, x = c.x - sin(a) * r, z = c.z - cos(a) * r;
            hazard('spike', c, x, groundNear(x, c.y, z, 3, 6), z, 0.95, 0.75 + i * 0.075, 14, 'the Thornqueen\'s roots');
          }
          quake(c.x, c.z, 0.3);
        }
        if (c.stT > 1.7) { toState(c, 'idle'); c.cd = angry ? 0.5 : rnd(1, 1.8); }
      } else if (c.st === 'call') {
        c.act = smooth(c.stT / 0.5);
        if (!c.fired && c.stT > 0.8) {
          c.fired = true;
          for (let i = 0; i < 2; i++) {
            const a = rnd(TAU), r = rnd(4.5, 7), x = floor(px + cos(a) * r) + 0.5, z = floor(pz + sin(a) * r) + 0.5, y = standingY(x, py, z, 0.65, 1.9);
            if (y === null || hypot(x - c.x, z - c.z) < 3) continue;
            const s = spawn('thornmaw', x, y, z, { summoned: true }); s.owner = c; s.cd2 = 0.6; burst(x, y + 0.2, z, 12, K.vine2, 4);
          }
        }
        if (c.stT > 1.4) { toState(c, 'idle'); c.cd = rnd(1, 1.6); }
      } else if (c.st === 'bloom') {
        c.act = max(0, c.act - dt * 2);
        if (c.stT > 5.5) { toState(c, 'idle'); c.cd = 0.9; }
      } else if (c.st === 'sink') {                     // travels underground to stay in range
        c.puff = smooth(c.stT / 0.9);
        if (c.stT > 1) {
          for (let i = 0; i < 10; i++) {
            const a = rnd(TAU), r = rnd(5.5, 8), x = px + cos(a) * r, z = pz + sin(a) * r;
            if (hypot(x - c.hx, z - c.hz) > 22) continue;
            const y = standingY(x, py, z, 0.9, 4.5); if (y === null) continue;
            c.x = x; c.y = y; c.z = z; break;
          }
          toState(c, 'rise'); say(c, 'warn', 1, 0.6);
        }
      } else {
        c.puff = 1 - smooth((c.stT - 0.5) / 0.5); facePlayer(c);
        if (c.stT > 1.05) { toState(c, 'idle'); c.cd = 0.7; c.puff = 0; }
      }
      c.exposed = c.st === 'bloom';
    },
  };
  function summonCount(owner) { let n = 0; for (const s of list) if (s.owner === owner && !s.dead) n++; return n; }
  function foxBlink(c) {
    for (let i = 0; i < 6; i++) {
      const a = (P.yaw || 0) + PI + rnd(-1, 1), r = rnd(2, 3.5), x = px - sin(a) * r, z = pz - cos(a) * r;
      const y = W.loaded(floor(x), floor(z)) ? standingY(x, py, z, c.hw, c.h) : null;
      if (y === null) continue;
      burst(c.x, c.y + 0.5, c.z, 8, K.cyan, 2, 0.08, 0.6, 1, 0);
      c.x = x; c.y = y; c.z = z; c.vx = c.vy = c.vz = 0; c.foe = null;
      burst(x, y + 0.5, z, 12, K.cyan, 2, 0.08, 0.6, 1, 0);
      return true;
    }
    return false;
  }
  /** Sleep/wake/leash logic shared by elites. Returns true while fighting. */
  function eliteAwake(c, dt) {
    let fromHome = 1e9;                                 // closest living player to the arena centre
    for (const v of views) if (v.alive) fromHome = min(fromHome, hypot(v.x - c.hx, v.z - c.hz));
    if (!c.awake) {
      c.act = max(0, c.act - dt); c.exposed = false;
      const hx = c.hx - c.x, hz = c.hz - c.z;
      if (hypot(hx, hz) > 1.5 && c.sp.speed) steer(c, hx, hz, c.sp.speed); else halt(c);
      if (c.hp < c.maxHp) c.hp = min(c.maxHp, c.hp + c.maxHp * 0.2 * dt);
      if (alive && fromHome < 20 && c.dist < 20 && abs(py - c.y) < 14) {
        c.awake = true; toState(c, 'idle'); c.cd = 1.6; c.cd2 = 3; c.count = 0;
        say(c, 'roar', 1, 0.8); quake(c.x, c.z, 0.6); toast(c.name + ' awakens!');
      }
      return false;
    }
    if (fromHome > 32) {
      c.awake = false; toState(c, 'idle'); c.exposed = false; c.noAvoid = false; c.turn = 6; dismissSummons(c);
      return false;
    }
    return true;
  }

  // ------------------------------------------------- projectiles and hazards
  let shotCounter = 1;
  function getSlot(pool, cap) {
    for (let i = 0; i < pool.length; i++) if (!pool[i].on) return pool[i];
    if (pool.length >= cap) return null;
    const o = { on: false }; pool.push(o); return o;
  }
  function initShot(p, id, type, owner, x, y, z, size) {
    p.on = true; p.id = id; p.type = type; p.owner = owner; p.ownerId = owner ? owner.id : 0; p.x = x; p.y = y; p.z = z; p.size = size; p.t = 0; p.back = false;
    // Creature-shaped fields so raycast()/hit() can hand it out like any target.
    p.sp = ORB_SPECIES[type]; p.key = p.sp.key; p.name = p.sp.name; p.isProjectile = true;
    p.loyal = !!(owner && owner.tamed);
    p.dead = false; p.tamed = false; p.hp = p.maxHp = 1; p.hw = size; p.h = size;
  }
  /** Ballistic throw that lands on the target. */
  function lob(type, owner, x, y, z, tx, ty, tz, speed, gravity, dmg, size) {
    const p = getSlot(projectiles, MAX_PROJECTILES);
    if (!p) return null;
    const dx = tx - x, dy = ty - y, dz = tz - z, time = max(0.55, hypot(dx, dz) / speed);
    initShot(p, shotCounter++, type, owner, x, y, z, size);
    p.g = gravity; p.vx = dx / time; p.vz = dz / time; p.vy = dy / time + 0.5 * gravity * time; p.life = time + 3; p.dmg = dmg;
    if (type === 'rock') hazard('mark', owner, tx, groundNear(tx, ty + 0.5, tz, 2, 8), tz, 1.7, time, 0, '');
    return p;
  }
  /** Straight, fast shot along a unit direction. */
  function shoot(type, owner, x, y, z, dx, dy, dz, speed, dmg, size) {
    const p = getSlot(projectiles, MAX_PROJECTILES);
    if (!p) return null;
    initShot(p, shotCounter++, type, owner, x, y, z, size);
    p.g = 0; p.vx = dx * speed; p.vy = dy * speed; p.vz = dz * speed; p.life = 1.2; p.dmg = dmg;
    return p;
  }
  function reflect(p, v) {
    const o = p.owner;
    p.back = true; p.life = 3; p.g = 0; p.by = v;
    let dx = v.lx, dy = v.ly, dz = v.lz;
    if (o && !o.dead) { dx = o.x - p.x; dy = o.y + o.h * 0.5 - p.y; dz = o.z - p.z; }
    const d = hypot(dx, dy, dz) || 1;
    p.vx = dx / d * 17; p.vy = dy / d * 17; p.vz = dz / d * 17;
    sfx('crit', p.x, p.y, p.z, 0.8, 1.3); burst(p.x, p.y, p.z, 10, p.type === 'orb' ? K.mirC : K.lava, 4, 0.1, 0.5);
  }
  const shotColor = (p) => (p.type === 'orb' ? K.mirC : p.type === 'rock' ? K.lava : p.type === 'bolt' ? K.cyan : K.silk);
  function shotTrail(p, dt) { if (chance(28, dt)) spark(p.x, p.y, p.z, rnd(-0.4, 0.4), rnd(-0.4, 0.4), rnd(-0.4, 0.4), 0.5, p.size * 0.25, shotColor(p), p.type === 'web' ? 0.2 : 1, 0); }
  function updateProjectiles(dt) {
    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i], n = p.type === 'bolt' ? max(1, Math.ceil(dt * 30 / 0.4)) : 1; // quick shots move in short steps
      for (let k = 0; k < n && p.on; k++) flyShot(p, dt / n);
    }
  }
  function flyShot(p, dt) {
      p.t += dt; p.life -= dt;
      if (p.life <= 0) { p.on = false; return; }
      if (p.back && p.owner && !p.owner.dead) {          // returned shots home in
        const o = p.owner, dx = o.x - p.x, dy = o.y + o.h * 0.5 - p.y, dz = o.z - p.z, d = hypot(dx, dy, dz) || 1, k = damp(8, dt);
        p.vx += (dx / d * 17 - p.vx) * k; p.vy += (dy / d * 17 - p.vy) * k; p.vz += (dz / d * 17 - p.vz) * k;
        if (d < o.hw + 0.8) { p.on = false; popShot(p); damage(o, p.type === 'rock' ? 24 : 15, dx, dz, { part: 'body' }); if (o.dead) bounty(o, p.by || L); return; }
      }
      p.vy -= p.g * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      shotTrail(p, dt);
      if (!p.back) {
        const r = p.size * 0.5 + 0.35;
        let struck = null;
        if (p.loyal) struck = foeAt(p.x, p.y, p.z, p.size * 0.5 + 0.2);
        else for (const v of views) if (v.alive && (v.x - p.x) ** 2 + (v.z - p.z) ** 2 < r * r && p.y > v.y - 0.2 && p.y < v.y + 2) { struck = v; break; }
        if (struck) { landShot(p, struck); return; }
      }
      if (p.y < -4 || !W.loaded(floor(p.x), floor(p.z))) { p.on = false; return; }
      if ((p.t > 0.08 || p.type === 'bolt') && W.solid(floor(p.x), floor(p.y), floor(p.z))) landShot(p, null);
  }
  function popShot(p) {
    burst(p.x, p.y, p.z, 14, shotColor(p), 5, 0.12, 0.6, p.type === 'web' ? 0.2 : 1);
    sfx(p.type === 'rock' ? 'explode' : 'zap', p.x, p.y, p.z, 0.5, p.type === 'rock' ? 1.2 : 0.7);
  }
  function landShot(p, struck) {
    p.on = false; popShot(p);
    if (p.back) return;
    if (p.type === 'web') {
      if (struck) { hurtView(struck, p.dmg, p.x, p.y, p.z, 'a Lantern Widow'); slowView(struck, 3); }
      hazard('web', p.owner, p.x, groundNear(p.x, p.y + 0.4, p.z, 1, 4), p.z, 1.6, 6, 0, '');
      return;
    }
    const r = p.type === 'rock' ? 1.4 : 0.8, cause = p.type === 'rock' ? 'the Cinderhulk\'s magma' : p.type === 'bolt' ? 'an Arcsentry' : 'a Mirewisp';
    if (p.type === 'bolt') { if (struck) { hurtView(struck, p.dmg, p.x, p.y, p.z, cause); if (struck.p.knock) struck.p.knock(p.vx * 0.12, 2, p.vz * 0.12); } return; }
    if (p.loyal) { if (struck) hurtView(struck, p.dmg, p.x, p.y, p.z, cause); return; }
    for (const v of views) if (v === struck || (v.alive && within(v, p.x, p.y, p.z, r, 1, 1.2))) hurtView(v, p.dmg, p.x, p.y, p.z, cause);
    if (p.type === 'rock') quake(p.x, p.z, 0.35);
  }
  function hazard(type, owner, x, y, z, r, fuse, dmg, cause) {
    const h = getSlot(hazards, MAX_HAZARDS);
    if (!h) return null;
    h.on = true; h.id = shotCounter++; h.sent = false; h.type = type; h.ownerId = owner ? owner.id : 0; h.loyal = !!(owner && owner.tamed); h.x = x; h.y = y; h.z = z; h.r = r; h.fuse = fuse; h.t = 0; h.dmg = dmg; h.cause = cause; h.mask = 0; h.done = false; h.next = 0.7; h.spin = (h.id * 1.7) % TAU;
    return h;
  }
  const hazardLife = (h) => (h.type === 'ring' ? h.r / 9 : h.type === 'web' || h.type === 'mark' || h.type === 'spore' ? h.fuse : h.fuse + 0.5);
  function updateHazards(dt) {
    for (let i = 0; i < hazards.length; i++) {
      const h = hazards[i];
      if (!h.on) continue;
      h.t += dt;
      if (h.type === 'ring') {
        const rad = h.t * 9;
        for (const v of views) {                        // caught if your feet are on the ground as it passes
          if (!v.alive || h.mask & v.bit) continue;
          const d = hypot(v.x - h.x, v.z - h.z);
          if (abs(d - rad) >= 0.65 || abs(v.y - h.y) >= 4 || v.y - groundNear(v.x, v.y + 0.2, v.z, 0, 3) >= 0.55) continue;
          h.mask |= v.bit; hurtView(v, h.dmg, h.x, h.y, h.z, h.cause); if (v.p.knock) v.p.knock((v.x - h.x) / (d || 1) * 5, 6, (v.z - h.z) / (d || 1) * 5);
        }
      } else if (h.type === 'web') {
        if (h.loyal) { const v = foeAt(h.x, h.y, h.z, h.r); if (v) slowView(v, 0.3); } else for (const v of views) if (v.alive && within(v, h.x, h.y, h.z, h.r, 0.3, 0.6)) slowView(v, 0.3);
      } else if (h.type === 'spore') {                  // lingering cloud: bites every 0.8 s while you stay
        sporeMotes(h, dt);
        if (h.t >= h.next && h.t < h.fuse - 0.3) {
          h.next += 0.8;
          if (h.loyal) { for (const o of list) if (isFoe(o) && hypot(o.x - h.x, o.z - h.z) < h.r + o.hw && abs(o.y - h.y) < 2.5) damage(o, h.dmg, 0, 0, { part: 'body', pet: true }); } else for (const v of views) if (within(v, h.x, h.y, h.z, h.r - 0.3, 0.5, 2.2)) hurtView(v, h.dmg, h.x, h.y, h.z, h.cause);
        }
      } else if (h.type !== 'mark' && !h.done && h.t >= h.fuse) { // ice, meteor, spike: marker, then impact
        h.done = true;
        const met = h.type === 'met';
        burst(h.x, h.y + 0.3, h.z, met ? 22 : 8, h.type === 'ice' ? K.iceB : met ? K.gold : K.vine2, met ? 7 : 4, 0.13, 0.6, h.type === 'spike' ? 0.1 : 1, 9);
        if (met) { sfx('explode', h.x, h.y, h.z, 0.7, 0.9); quake(h.x, h.z, 0.5); } else sfx(h.type === 'ice' ? 'crystal' : 'break_wood', h.x, h.y, h.z, 0.45, 1);
        hitAll(h.x, h.y, h.z, h.r - 0.15, 0.6, h.type === 'spike' ? 1.5 : 2.5, h.dmg, h.cause);
      }
      if (h.t > hazardLife(h)) h.on = false;
    }
  }

  function sporeMotes(h, dt) { if (chance(14, dt)) { const a = rnd(TAU), r = sqrt(Math.random()) * h.r; spark(h.x + cos(a) * r, h.y + rnd(0.1, 1.6), h.z + sin(a) * r, rnd(-0.2, 0.2), 0.35, rnd(-0.2, 0.2), 1.5, 0.09, K.spore, 1, 0); } }

  // ------------------------------------------------- planted legs (IK): widow, sentry
  // Feet are pinned in world space; a foot steps when its rest spot has drifted too far.
  const LEG_ANG = [0.5, 1.1, 1.85, 2.55], home = [0, 0];
  const RIGS = { lantern_widow: { n: 8, reach: 1.65, lift: 0.45 }, arcsentry: { n: 3, reach: 1.0, lift: 0.35 } };
  function legHome(c, i, o) {
    const rig = RIGS[c.key], s = i & 1 ? 1 : -1, a = rig.n === 3 ? c.yaw + PI / 3 + i * TAU / 3 : c.yaw - s * LEG_ANG[i >> 1], r = rig.reach * c.scale;
    o[0] = c.x - sin(a) * r + c.vx * 0.12; o[1] = c.z - cos(a) * r + c.vz * 0.12;
  }
  function initLegs(c) {
    c.legs = [];
    for (let i = 0; i < RIGS[c.key].n; i++) { legHome(c, i, home); c.legs.push({ x: home[0], y: c.y, z: home[1], fx: home[0], fy: c.y, fz: home[1], tx: home[0], ty: c.y, tz: home[1], t: 1 }); }
  }
  function updateLegs(c, dt) {
    const N = c.legs.length, lift = RIGS[c.key].lift;
    let movingA = 0, movingB = 0;
    for (let i = 0; i < N; i++) if (c.legs[i].t < 1) { if (((i >> 1) + (i & 1)) & 1) movingB++; else movingA++; }
    const reach = c.scale;
    const pace = 1 / clamp(0.24 - hypot(c.vx, c.vz) * 0.02, 0.1, 0.24);
    for (let i = 0; i < N; i++) {
      const l = c.legs[i], groupB = ((i >> 1) + (i & 1)) & 1;
      if (l.t < 1) {
        l.t = min(1, l.t + dt * pace);
        const k = smooth(l.t);
        l.x = lerp(l.fx, l.tx, k); l.z = lerp(l.fz, l.tz, k); l.y = lerp(l.fy, l.ty, k) + sin(l.t * PI) * lift * reach;
        continue;
      }
      legHome(c, i, home);
      const d = hypot(home[0] - l.x, home[1] - l.z), dy = abs(c.y - l.y);
      if (d > 6) { l.x = home[0]; l.z = home[1]; l.y = c.y; } else if (((d > 0.55 * reach || dy > 1.6) && !(N === 3 ? movingA + movingB : groupB ? movingA : movingB)) || d > 1.3 * reach) {
        l.fx = l.x; l.fy = l.y; l.fz = l.z; l.tx = home[0]; l.tz = home[1]; l.t = 0;
        l.ty = clamp(groundNear(l.tx, c.y, l.tz, 1.6, 2.5), c.y - 1.8, c.y + 1.6);
        if (groupB) movingB++; else movingA++;
      }
    }
  }

  // -------------------------------------------------------- Vorrakai, the boss
  const SEGS = 24, SEG_GAP = 1.45, HEARTS = [6, 12, 18];
  const isHeart = (i) => i === 6 || i === 12 || i === 18;
  function makeBoss(x, y, z, id) {
    const c = make('vorrakai', x, y, z, { yaw: 0, id });
    c.boss = true; c.awake = true;
    c.seg = new Float32Array(SEGS * 3); c.segG = new Float32Array(SEGS);
    for (let i = 0; i < SEGS; i++) { c.seg[i * 3] = x; c.seg[i * 3 + 1] = y - 2 - i * SEG_GAP; c.seg[i * 3 + 2] = z; c.segG[i] = y; }
    c.dx = 0; c.dy = 1; c.dz = 0; c.fly = 9; c.phase = 1; c.moves = 0; c.crash = false; c.st = 'intro'; c.leave = 0; c.guard = 0; c.pa = 0;
    c.beam = false; c.ox = c.oy = c.oz = c.bx = c.by = c.bz = 0; c.halo = 0; c.popped = 0; c.finale = false; c.gone = false; c.pitch = 1;
    return c;
  }
  function summonBoss(x, y, z) {
    if (Creatures.boss) return Creatures.boss;
    if (!readFrame() || isGuest()) return null;
    const c = enlist(makeBoss(x, y + 1, z));
    c.hx = x; c.hy = y; c.hz = z; rescale(c); Creatures.boss = c; bestiary.add('vorrakai');
    sfx('boss_roar', x, y, z, 1, 1); quake(x, z, 1.5); burst(x, y + 1, z, 50, K.gold, 9, 0.2, 1.4);
    return c;
  }
  /** Turns the head toward a point with a limited rate. Returns distance. */
  function aim(c, x, y, z, rate, dt) {
    const dx = x - c.x, dy = y - c.y, dz = z - c.z, d = hypot(dx, dy, dz) || 1, k = damp(rate, dt);
    c.dx += (dx / d - c.dx) * k; c.dy += (dy / d - c.dy) * k; c.dz += (dz / d - c.dz) * k;
    const l = hypot(c.dx, c.dy, c.dz);
    if (l < 0.01) { c.dx = 0; c.dy = 0.2; c.dz = 0.98; } else { c.dx /= l; c.dy /= l; c.dz /= l; }
    return d;
  }
  /** Flies toward a point; the limited turn rate makes the body draw sweeping curves. */
  function flyTo(c, x, y, z, speed, agility, dt) {
    const d = aim(c, x, y, z, agility, dt);
    c.fly += (speed - c.fly) * damp(3, dt);
    c.x += c.dx * c.fly * dt; c.y += c.dy * c.fly * dt; c.z += c.dz * c.fly * dt;
    return d;
  }
  const bossRange = (v, c) => v.alive && hypot(v.x - c.hx, v.z - c.hz) < 120;
  /** The wyrm hunts one player per move, then picks again. */
  function bossTarget(c, repick) {
    let t = c.target;
    if (repick || !t || !views.includes(t) || !bossRange(t, c)) {
      let n = 0; t = null;
      for (const v of views) if (bossRange(v, c) && Math.random() < 1 / ++n) t = v;
      c.target = t;
    }
    focusOn(t || views[0]);
    if (!t) alive = false;
  }
  function bossNext(c) {
    bossTarget(c, true);
    // After a few attacks it always comes down, stunned.
    if (c.moves >= (c.phase === 1 ? 2 : 3)) { c.moves = 0; c.crash = true; toState(c, 'line'); return; }
    c.moves++; c.crash = false;
    if (c.phase === 1) toState(c, 'line');
    else if (c.phase === 2) toState(c, c.moves % 2 ? 'perch' : 'line');
    else toState(c, c.moves % 3 === 1 ? 'meteor' : Math.random() < 0.5 ? 'perch' : 'line');
  }
  function afterMove(c, wait) { toState(c, 'orbit'); c.cd = c.phase === 3 ? wait * 0.65 : wait; c.act = 0; c.wAng = atan2(c.z - pz, c.x - px); }
  function thinkBoss(c, dt) {
    const s = c.seg;
    bossTarget(c, false);
    c.stT += dt; c.t += dt; c.hurt = max(0, c.hurt - dt); c.guard = max(0, c.guard - dt); c.halo = min(1, c.halo + dt * 0.4);
    c.beam = false; c.dist = hypot(px - c.x, pz - c.z);
    if (c.dead) { bossDeath(c, dt); chain(c, dt, false); return; }
    // The fight ends if nobody living remains near the altar.
    if (!alive) c.leave += dt; else c.leave = max(0, c.leave - dt);
    if (c.leave > 3 && c.st !== 'depart') { toState(c, 'depart'); dismissSummons(null); toast('Vorrakai returns to the dark.'); }
    const ground = max(surface(c.x, c.z), 2), base = max(c.hy, surface(px, pz) - 4), cx = lerp(c.hx, px, 0.7), cz = lerp(c.hz, pz, 0.7), fast = c.phase === 3 ? 1.2 : 1;
    let down = false;
    switch (c.st) {
      case 'intro':
        c.wAng += dt * 1.6; flyTo(c, c.hx + cos(c.wAng) * 7, c.hy + 26, c.hz + sin(c.wAng) * 7, 13, 3, dt);
        if (c.stT > 3.2) { toState(c, 'orbit'); c.cd = 2.5; }
        break;
      case 'orbit': {
        c.wAng += dt * 0.55 * fast;
        const r = 21 + sin(c.t * 0.31) * 5;
        flyTo(c, cx + cos(c.wAng) * r, base + 13 + sin(c.t * 0.8) * 5, cz + sin(c.wAng) * r, 14 * fast, 1.9, dt);
        if (c.y < ground + 4) c.dy += dt * 4;
        if ((c.cd -= dt) <= 0) bossNext(c);
        break;
      }
      case 'line': {                                    // swing out to charging distance
        c.wAng += dt * 0.3;
        const d = flyTo(c, px + cos(c.wAng) * 24, base + 13, pz + sin(c.wAng) * 24, 17 * fast, 2.8, dt);
        if (d < 5 || c.stT > 3) { toState(c, 'coil'); sfx('boss_roar', c.x, c.y, c.z, 0.8, 1.3); sfx('warn', px, py, pz, 1, 0.8); }
        break;
      }
      case 'coil': {                                    // hangs in the air staring: the telegraph
        const wind = c.phase === 3 ? 0.8 : 1;
        aim(c, px, py + 0.8, pz, 7, dt); c.fly = max(1, c.fly - dt * 30); c.x += c.dx * c.fly * dt * 0.3; c.y += dt * 0.8; c.z += c.dz * c.fly * dt * 0.3;
        if (c.stT < wind - 0.25) { c.tx = px; c.ty = py + 0.8; c.tz = pz; }
        c.act = clamp(c.stT / wind, 0, 1);
        if (c.stT > wind) {
          const dx = c.tx - c.x, dy = c.ty - c.y, dz = c.tz - c.z, d = hypot(dx, dy, dz) || 1;
          c.dx = dx / d; c.dy = dy / d; c.dz = dz / d; c.fly = 27 * fast; toState(c, 'dive'); c.cd2 = d / c.fly; sfx('swing', c.x, c.y, c.z, 1, 0.4);
        }
        break;
      }
      case 'dive':
        c.act = 1;
        c.x += c.dx * c.fly * dt; c.y += c.dy * c.fly * dt; c.z += c.dz * c.fly * dt;
        if (c.y < ground + 1.3) { c.y = lerp(c.y, ground + 1.3, damp(20, dt)); if (c.dy < 0) { c.dy = 0; const l = hypot(c.dx, c.dz) || 1; c.dx /= l; c.dz /= l; quake(c.x, c.z, 0.6); burst(c.x, ground + 0.3, c.z, 24, K.wyC, 8, 0.2, 0.8, 0.3, 9); } }
        for (const v of views) if (v.alive && !(c.hitMask & v.bit) && within(v, c.x, c.y, c.z, 2, 2, 2.2)) { c.hitMask |= v.bit; v.coilCd = 1.2; hurtView(v, 18, c.x, c.y, c.z, 'Vorrakai'); if (v.p.knock) v.p.knock(c.dx * 10, 7, c.dz * 10); }
        if (c.crash && c.stT > c.cd2 + 0.12) {
          toState(c, 'down'); quake(c.x, c.z, 1.6); sfx('explode', c.x, c.y, c.z, 1, 0.5); burst(c.x, ground + 0.5, c.z, 50, K.gold, 10, 0.2, 1.1, 0.8, 9); toast('Vorrakai is stunned. Strike its hearts!');
        } else if (c.stT > c.cd2 + 0.55) { c.dy = 0.6; afterMove(c, 2.2); }
        break;
      case 'down': {                                    // stunned on the ground: melee time
        down = true; c.act = max(0, c.act - dt * 2);
        c.fly = max(0, c.fly - dt * 40); const l = hypot(c.dx, c.dz) || 1; c.dx /= l; c.dz /= l; c.dy = 0;
        c.x += c.dx * c.fly * dt; c.z += c.dz * c.fly * dt; c.y += (ground + 0.9 - c.y) * damp(9, dt);
        if (c.stT > 6.5) { c.dy = 0.8; c.fly = 6; sfx('boss_roar', c.x, c.y, c.z, 0.7, 1.1); afterMove(c, 3); }
        break;
      }
      case 'perch': {                                   // moves to a firing spot
        if (!c.fired) { c.fired = true; c.pa = atan2(c.z - pz, c.x - px); }
        const d = flyTo(c, px + cos(c.pa) * 19, base + 10, pz + sin(c.pa) * 19, 17 * fast, 3.2, dt);
        if (d < 4 || c.stT > 3.5) { toState(c, 'charge'); c.tz = hypot(px - c.x, pz - c.z); c.tx = atan2(pz - c.z, px - c.x); c.ty = py + 0.6; c.side = Math.random() < 0.5 ? 1 : -1; sfx('warn', px, py, pz, 1, 0.5); sfx('boss_roar', c.x, c.y, c.z, 0.7, 0.8); }
        break;
      }
      case 'charge': case 'sweep': {                    // eclipse beam: thin aim line, then the sweep
        const firing = c.st === 'sweep', len = c.phase === 3 ? 2.1 : 2.7, k = firing ? c.stT / len : 0;
        const a = c.tx + c.side * lerp(-1, 1, k), r = max(8, c.tz), gx = c.x + cos(a) * r, gz = c.z + sin(a) * r;
        c.fly = 2; aim(c, gx, c.ty, gz, 9, dt); c.y += sin(c.t * 2) * dt * 0.4; c.act = firing ? 1 : c.stT / 1.3;
        const ox = c.x + c.dx * 2.4, oy = c.y + c.dy * 2.4, oz = c.z + c.dz * 2.4;
        let dx = gx - ox, dy = c.ty - 0.5 - oy, dz = gz - oz; const d = hypot(dx, dy, dz) || 1; dx /= d; dy /= d; dz /= d;
        const hit = W.raycast(ox, oy, oz, dx, dy, dz, d + 14), reach = hit ? hit.dist : d + 14;
        c.ox = ox; c.oy = oy; c.oz = oz; c.bx = ox + dx * reach; c.by = oy + dy * reach; c.bz = oz + dz * reach; c.beam = true;
        if (!firing) { if (c.stT > 1.3) { toState(c, 'sweep'); sfx('zap', c.x, c.y, c.z, 1, 0.3); } break; }
        for (const v of views) {
          if (!v.alive || v.beamCd > 0) continue;
          const vy = v.y + 0.9, along = clamp((v.x - ox) * dx + (vy - oy) * dy + (v.z - oz) * dz, 0, reach);
          const ex = v.x - ox - dx * along, ey = vy - oy - dy * along, ez = v.z - oz - dz * along;
          if (ex * ex + ez * ez < 1.1 && abs(ey) < 1.5) { v.beamCd = 0.7; hurtView(v, 14, c.bx, c.by, c.bz, 'the eclipse beam'); }
        }
        if (c.stT > len) afterMove(c, 2);
        break;
      }
      case 'meteor':
        c.wAng += dt * 0.8; flyTo(c, cx + cos(c.wAng) * 14, base + 20, cz + sin(c.wAng) * 14, 15, 2.4, dt); c.act = 0.7;
        if (!c.fired) { c.fired = true; sfx('boss_roar', c.x, c.y, c.z, 1, 0.7); sfx('warn', px, py, pz, 1, 1.1); c.cd2 = 0.7; c.count = 0; }
        if ((c.cd2 -= dt) <= 0 && c.stT < 5) {
          c.cd2 = 0.26; c.count++;
          for (const v of views) {
            if (!bossRange(v, c)) continue;
            const a = rnd(TAU), r = c.count % 3 === 0 ? 0 : rnd(2.5, 11), x = v.x + cos(a) * r, z = v.z + sin(a) * r;
            hazard('met', c, x, groundNear(x, v.y, z, 4, 10), z, 2.2, 1.35, 14, 'a falling star');
          }
          if (c.count % 6 === 0) rainGloamling(c);
        }
        if (c.stT > 6.2) afterMove(c, 1.5);
        break;
      case 'shift':                                     // phase change: untouchable, blazing
        flyTo(c, c.hx + cos(c.t * 2) * 6, base + 17, c.hz + sin(c.t * 2) * 6, 12, 3, dt); c.act = 1;
        if (c.stT > 2.8) { toState(c, 'orbit'); c.cd = 1; c.moves = 0; }
        break;
      case 'depart':
        flyTo(c, c.x + c.dx * 10, c.y + 40, c.z + c.dz * 10, 26, 2, dt);
        if (c.stT > 5) { c.gone = true; Creatures.boss = null; }
        break;
    }
    if (c.st !== 'depart') c.y = clamp(c.y, ground + 0.6, ceiling() + 30);
    chain(c, dt, down);
    // Brushing against the flying body hurts a little.
    if (!down && c.st !== 'intro' && c.st !== 'depart') for (const v of views) {
      if (!v.alive || v.coilCd > 0) continue;
      for (let i = 1; i < SEGS; i++) { const j = i * 3; if (within(v, s[j], s[j + 1], s[j + 2], 1, 1, 1)) { v.coilCd = 1.2; hurtView(v, 7, s[j], s[j + 1], s[j + 2], 'Vorrakai\'s coils'); break; } }
    }
    c.exposed = down; c.yaw = yawTo(c.dx, c.dz); c.pitch = Math.asin(clamp(c.dy, -1, 1));
  }
  function rainGloamling(c) {
    let n = 0; for (const o of list) if (o.key === 'gloamling' && !o.dead && isFoe(o)) n++;
    if (n >= 4 + views.length) return;
    const a = rnd(TAU), x = px + cos(a) * 9, z = pz + sin(a) * 9;
    if (!W.loaded(floor(x), floor(z))) return;
    spawn('gloamling', x, max(surface(x, z), py) + 9, z, { summoned: true }).owner = c;
  }
  /** Body follows the head like a rope; on the ground every link settles onto the terrain. */
  function chain(c, dt, down) {
    const s = c.seg;
    let ax = c.x, ay = c.y, az = c.z;
    for (let i = 0; i < SEGS; i++) {
      const j = i * 3, gap = i ? SEG_GAP : 1.7;
      if (down) {
        if (((i + floor(c.t * 60)) & 15) === 0 || c.stT < 0.05) c.segG[i] = surface(s[j], s[j + 2]);
        s[j + 1] += (c.segG[i] + 0.75 + sin(c.t * 1.6 + i) * 0.06 - s[j + 1]) * damp(5, dt);
      } else if (!c.dead) s[j + 1] += sin(c.t * 3 - i * 0.55) * dt * 0.9; // swimming ripple
      const dx = s[j] - ax, dy = s[j + 1] - ay, dz = s[j + 2] - az, d = hypot(dx, dy, dz) || 0.001;
      s[j] = ax + dx / d * gap; s[j + 1] = ay + dy / d * gap; s[j + 2] = az + dz / d * gap;
      ax = s[j]; ay = s[j + 1]; az = s[j + 2];
    }
  }
  function bossDamage(c, dmg, part) {
    if (c.guard > 0 || c.st === 'intro' || c.st === 'depart') return 0;
    let d = dmg * (part === 'heart' ? 1.8 : c.st === 'down' ? 1 : 0.65);
    const floorHp = c.phase === 1 ? c.maxHp * 0.66 : c.phase === 2 ? c.maxHp * 0.33 : 0;
    if (c.hp - d > floorHp) { c.hp -= d; return d; }
    d = c.hp - floorHp; c.hp = floorHp;                  // a phase can never be skipped
    if (c.phase === 3) { kill(c); c.popped = 0; dismissSummons(null); sfx('boss_roar', c.x, c.y, c.z, 1, 0.6); quake(c.x, c.z, 2); } else {
      c.phase++; c.guard = 2.8; toState(c, 'shift'); sfx('boss_roar', c.x, c.y, c.z, 1, 0.9); quake(c.x, c.z, 1.5);
      toast(c.phase === 2 ? 'The eclipse deepens...' : 'The stars begin to fall!');
    }
    return max(1, d);
  }
  function bossDeath(c, dt) {
    const s = c.seg;
    c.deadT += dt;
    if (c.deadT < 6.2) {                                // climbs, writhing, while its body bursts from the tail up
      flyTo(c, c.hx + cos(c.t * 2.4) * 5, max(c.hy, surface(c.x, c.z)) + 15, c.hz + sin(c.t * 2.4) * 5, 11, 4, dt);
      const pops = floor(clamp((c.deadT - 1.4) / 4.4, 0, 1) * SEGS);
      while (c.popped < pops) {
        const i = (SEGS - 1 - c.popped++) * 3;
        burst(s[i], s[i + 1], s[i + 2], 22, c.popped & 1 ? K.gold : K.violet, 9, 0.24, 1.5, 1, 1); sfx('explode', s[i], s[i + 1], s[i + 2], 0.45, 0.8 + c.popped * 0.05); quake(s[i], s[i + 2], 0.5);
      }
    } else if (!c.finale) {
      c.finale = true; c.popped = SEGS;
      for (let i = 0; i < 4; i++) burst(c.x, c.y, c.z, 60, i & 1 ? K.corona : K.gold, 8 + i * 5, 0.32, 2.4, 1, 0.5);
      sfx('explode', c.x, c.y, c.z, 1, 0.35); quake(c.x, c.z, 2.5);
      if (GW.game && GW.game.giveDrop) for (const v of views) { GW.game.giveDrop(v.x - 1, v.y + 1.5, v.z + 1, 'gloam_essence', 8); }
    } else if (c.deadT > 8) {
      c.gone = true; Creatures.boss = null;
      if (GW.game && GW.game.bossDefeated) GW.game.bossDefeated();
    }
    c.yaw = yawTo(c.dx, c.dz); c.pitch = Math.asin(clamp(c.dy, -1, 1));
  }

  // ------------------------------------------------------------------ damage
  /** Applies damage with per-species armour and weak points. Returns the damage actually dealt. */
  function damage(c, dmg, dx, dz, opts) {
    if (c.dead || c.captive || c.tamed || c.isEgg) return 0;
    const o = opts || {};
    let crit = !!o.crit, dealt = dmg, blocked = false;
    const part = o.part || (lastRay.creature === c && clock - lastRay.at < 0.15 ? lastRay.part : null);
    if (c.boss) { crit = crit || part === 'heart'; dealt = bossDamage(c, dmg, part); blocked = dealt === 0; } else {
      switch (c.key) {
        case 'shardback': if (c.st === 'roll' || c.st === 'curl') { if (o.pet) dealt *= 0.35; else { dealt = 0; blocked = true; } } else if (c.st === 'stun') { dealt *= 2; crit = true; } else if (c.st !== 'tired') dealt *= 0.6; break;
        case 'cinderhulk': if (c.exposed) { dealt *= part === 'core' ? 2.2 : 1.2; crit = crit || part === 'core'; } else dealt *= part === 'core' ? 1.3 : 0.75; break;
        case 'frostwail': if (c.exposed) { dealt *= 1.6; crit = true; } break;
        case 'thornqueen': if (c.exposed) { dealt *= 1.8; crit = true; } else if (c.puff > 0.5) { dealt = 0; blocked = true; } else dealt *= 0.5; break;
        case 'arcsentry': {                             // plated front, open vents behind
          const l2 = hypot(dx || 0, dz || 0), behind = l2 > 0.001 && (dx * -sin(c.yaw) + dz * -cos(c.yaw)) / l2 > 0.45;
          if (behind) { dealt *= 2; crit = true; } else dealt *= 0.65; c.scare = 6; break;
        }
        case 'nullshade': case 'prism_stalker': if (c.exposed) { dealt *= 1.4; crit = true; } break;
        case 'prismback': if (c.puff > 0.6) dealt *= 0.3; c.scare = 3; break;
        case 'thornmaw': if (c.st === 'buried' && c.cd2 <= 0) { toState(c, 'rumble'); say(c, 'warn', 0.8, 0.8); } break;
      }
      c.hp -= dealt;
      const l = hypot(dx || 0, dz || 0);
      if (!blocked && l > 0.001 && !c.sp.rooted) {
        const k = 6.5 / max(1, c.sp.mass) * (o.knock === undefined ? 1 : o.knock);
        c.vx += dx / l * k; c.vz += dz / l * k;
        if (!c.sp.elite) { if (!c.sp.fly && c.onGround) { c.vy = max(c.vy, min(4.5, k)); c.onGround = false; } c.knockT = 0.22; }
      }
      if (!c.sp.hostile) { c.scare = rnd(5, 8); c.sit = false; }
      if (c.key === 'mirewisp' && c.st === 'idle') c.cd2 = min(c.cd2, 0.25);
      if (c.sp.elite && !c.awake && !blocked && views.some((v) => v.alive && hypot(v.x - c.hx, v.z - c.hz) < 32)) { c.awake = true; toState(c, 'idle'); c.cd = 1; c.cd2 = 2; c.count = 0; }
    }
    c.lastHit = { dmg: Math.round(dealt), crit, blocked };
    if (blocked) { say(c, 'crystal', 0.5, 1.6); burst(c.x, c.y + c.h * 0.6, c.z, 4, K.white, 3, 0.07, 0.3); return 0; }
    c.hurt = 0.2; c.squashV -= 2.2; c.blinkT = 0.05;
    if (!c.boss && c.hp <= 0) kill(c);
    return dealt;
  }
  /** opts: {part, crit, knock, player}. On a guest this only plays the local flinch; the host decides. */
  function hit(c, dmg, dx, dz, opts) {
    if (!c || c.dead || !readFrame()) return 0;
    if (isGuest()) { if (c.tamed || c.captive || c.isEgg || c.isProjectile) return 0; c.hurt = 0.2; c.squashV -= 2.2; return dmg; }
    const v = viewOf(opts && opts.player);
    if (c.isProjectile) { if (c.on && !c.back) reflect(c, v); return 0; }
    if (c.tamed || c.captive || c.isEgg) { c.squashV -= 1.5; return 0; } // companions, captives and eggs cannot be hurt
    if (!c.boss) c.target = v;
    if (v !== L && !(opts && opts.part)) {              // find the weak point a remote player was aiming at
      const r = raycast(v.x, v.y + 1.62, v.z, v.lx, v.ly, v.lz, 90);
      opts = Object.assign({}, opts, { part: r && r.creature === c ? r.part : 'body' });
    }
    const dealt = damage(c, dmg, dx, dz, opts);
    if (c.dead) bounty(c, v);
    // Herd-mates react to a struck friend.
    if (!c.sp.hostile) for (const o of list) if (o !== c && o.key === c.key && !o.tamed && !o.captive && abs(o.x - c.x) + abs(o.z - c.z) < 12) o.scare = max(o.scare, 3);
    return dealt;
  }
  /** Returns true if one held item was consumed, 'ride', 'handled', {give: itemKey} (an egg) or false. On a guest: a prediction only. */
  function interact(c, held, player) {
    if (!c || c.dead || c.isProjectile || !readFrame()) return false;
    if (c.isEgg) return takeEgg(c);
    if (c.captive) { if (!isGuest()) c.showCd = 0; return 'handled'; } // poke: it shows off
    if (!c.sp.tameable && !c.tamed) return false;
    const v = viewOf(player), feeding = held === 'honeyfruit' && !c.tamed, healing = c.tamed && (held === 'honeyfruit' || held === 'berry') && c.hp < c.maxHp;
    const taken = c.riderId !== null && c.riderId !== v.id;
    if (isGuest()) return feeding || healing ? true : !c.tamed || taken ? false : c.sp.rideable && c.scale > 0.75 ? 'ride' : 'handled';
    if (feeding) {
      say(c, 'eat', 0.8, 1);
      c.scare = 0; c.tries++;                           // never takes more than five fruit
      if (Math.random() < c.sp.tameChance || c.tries >= 5) {
        c.tamed = true; c.ownerId = v.p.id === undefined ? null : v.p.id; c.name = petName(c.key); c.hp = c.maxHp; c.tameGlow = 2.5; c.squashV = 4;
        say(c, 'tame', 1, 1); heartMotes(c); queueFx(['h', c.id]);
        toast(c.name + ' the ' + c.sp.name + ' trusts you now', v);
        if (GW.game && GW.game.sprinkleSave) GW.game.sprinkleSave();
      } else burst(c.x, c.y + c.h, c.z, 6, K.amber, 1.5, 0.08, 0.7, 0.8, 0);
      return true;
    }
    if (!c.tamed) return false;
    if (healing) { c.hp = min(c.maxHp, c.hp + 25); burst(c.x, c.y + c.h, c.z, 6, K.coral, 1.5, 0.08, 0.7, 0.8, 0); say(c, 'eat', 0.8, 1.1); return true; }
    if (c.sp.rideable && c.scale > 0.75) {
      if (taken) { toast(c.name + ' already has a rider', v); return 'handled'; }
      c.sit = false;                                    // the caller sets riderId / player.riding
      return 'ride';
    }
    c.sit = !c.sit; say(c, 'chirp', 0.6, c.sit ? 0.8 : 1.1); toast(c.name + (c.sit ? ' will wait here' : ' is following again'), v);
    return 'handled';
  }
  /** Motes that rise in a heart outline facing the local player. */
  function heartMotes(c) {
    const yaw = L ? L.p.yaw || 0 : 0, rx = cos(yaw), rz = -sin(yaw);
    for (let i = 0; i < 16; i++) {
      const a = i / 16 * TAU, hx = 0.45 * sin(a) ** 3, hy = 0.028 * (13 * cos(a) - 5 * cos(2 * a) - 2 * cos(3 * a) - cos(4 * a));
      spark(c.x + rx * hx, c.y + c.h + 0.5 + hy, c.z + rz * hx, rx * hx, 0.7 + hy * 0.8, rz * hx, 1.6, 0.13, i & 1 ? K.coral : K.amber, 1, 0);
    }
  }

  // ----------------------------------------------------------------- riding
  /** Drives a mount locally (host, solo, or the riding guest's own puppet). */
  function rideControl(c, dt, input) {
    if (!c || c.dead || !readFrame()) return;
    dt = min(dt, 0.05);
    if (!W.loaded(floor(c.x), floor(c.z))) return;
    const f = input.fwd || 0, s = input.strafe || 0, l = max(1, hypot(f, s)), yaw = input.yaw || 0, sy = sin(yaw), cy = cos(yaw);
    const dx = (-sy * f + cy * s) / l, dz = (-cy * f - sy * s) / l, moving = abs(f) + abs(s) > 0.01;
    c.noAvoid = true; c.sit = false; c.scare = 0; c.wantYaw = moving || c.sp.fly ? yaw - (f < 0 ? 0 : s / l * 0.5) : null;
    if (c.sp.fly) {
      const moth = c.key === 'petalwing', sp = moth ? (input.sprint ? 11 : 7) : input.sprint ? 17 : 10, pitch = P.pitch || 0, climb = f > 0 ? sin(pitch) : f < 0 ? -sin(pitch) * 0.4 : 0, flat = 1 - abs(climb) * 0.35;
      c.mx = dx * sp * flat; c.mz = dz * sp * flat; c.my = climb * sp * (moth ? 0.7 : 0.9) + (input.jump ? (moth ? 4 : 6) : moth ? -0.7 : moving ? 0 : -0.25); // a petalwing always glides gently down
      if (c.y > ceiling() + 26) c.my = min(c.my, 0);
      c.turn = 4;
    } else {
      const strider = c.key === 'dunestrider', tide = c.key === 'tidestrider', sp = (strider ? (input.sprint ? 15.5 : 10) : tide ? (c.onWater ? (input.sprint ? 15 : 10) : (input.sprint ? 8 : 5.4)) : (input.sprint ? 6.2 : 4.6)) * (f < 0 ? 0.5 : 1);
      c.mx = dx * sp; c.mz = dz * sp; c.turn = strider ? 9 : tide ? 6 : 4;
      c.gs = strider && c.vy < 0 && input.jump ? 0.35 : 1;         // the strider can flutter down
      if (input.jump && (c.onGround || c.inWater)) { c.vy = strider ? 10.5 : tide ? 8.4 : 7.2; c.onGround = false; c.squashV = 3; say(c, 'jump', 0.5, 0.8); }
    }
    physics(c, dt);
    c.dist = c.near = 0; ambient(c, dt); animate(c, dt);
    c.noAvoid = false; c.ridden = clock;
  }
  /** World position for the rider's feet. */
  function seat(c, o) {
    o = o || [0, 0, 0];
    const back = c.sp.fly ? 0 : 0.12;
    o[0] = c.x + sin(c.yaw) * back; o[1] = c.y + c.stepOff + c.seatY + c.bob * c.scale; o[2] = c.z + cos(c.yaw) * back;
    return o;
  }
  /** Host: position reported by the remote rider. Eased in update() so the mount moves smoothly. */
  function setPose(c, x, y, z, yaw) {
    if (!c || c.dead || !isFinite(x + y + z + yaw)) return;
    if (!c.pose) c.pose = { x, y, z, yaw };
    c.pose.x = x; c.pose.y = y; c.pose.z = z; c.pose.yaw = yaw;
    if (hypot(x - c.x, y - c.y, z - c.z) > 12) { c.x = x; c.y = y; c.z = z; c.yaw = yaw; }
  }
  function followPose(c, dt) {
    if (c.pose) {
      const k = damp(16, dt), ox = c.x, oy = c.y, oz = c.z, b = damp(12, dt);
      c.x += (c.pose.x - c.x) * k; c.y += (c.pose.y - c.y) * k; c.z += (c.pose.z - c.z) * k; c.yaw = wrap(c.yaw + wrap(c.pose.yaw - c.yaw) * k);
      c.vx += ((c.x - ox) / dt - c.vx) * b; c.vy += ((c.y - oy) / dt - c.vy) * b; c.vz += ((c.z - oz) / dt - c.vz) * b;
      c.onGround = c.sp.fly ? false : W.solid(floor(c.x), floor(c.y - 0.2), floor(c.z));
    } else { c.vx = c.vz = 0; }
    c.wantYaw = null; c.stepOff = 0;
  }
  const dismount = (c) => { if (c) { unseat(c); c.vx *= 0.3; c.vz *= 0.3; } };

  // ------------------------------------------------------------- animation
  /** State-driven looks and continuous particles. Runs identically on host and guests. */
  function ambient(c, dt) {
    const near = c.near < 60;
    switch (c.key) {
      case 'puffalo': if (c.puff > 0.8 && chance(6, dt)) spark(c.x + rnd(-1, 1), c.y + rnd(0.2, 1.4), c.z + rnd(-1, 1), rnd(-0.4, 0.4), 0.4, rnd(-0.4, 0.4), 1.4, 0.09, K.woolB, 0.3, 0); break;
      case 'glimmerhop':                                // the throat lantern swells with each croak
        if ((c.croakT -= dt) <= 0) { c.croakT = rnd(1.6, 5); c.glow = 1; if (c.near < 22) sfxLocal('chirp', c.x, c.y, c.z, 0.25, 0.55); }
        c.glow = max(0, c.glow - dt * 0.9); break;
      case 'crystalhart': if (!c.onGround && hypot(c.vx, c.vz) > 4 && chance(18, dt)) spark(c.x, c.y + 1.9, c.z, rnd(-0.5, 0.5), 0.5, rnd(-0.5, 0.5), 0.9, 0.08, Math.random() < 0.5 ? K.crysP : K.crysB, 1, 1); break;
      case 'skyray': { const v = hypot(c.vx, c.vz); if (v > 1.5 && chance(9 + v * 2, dt)) { const s = Math.random() < 0.5 ? 1 : -1; spark(c.x + cos(c.yaw) * s * 1.9, c.y + 0.3, c.z - sin(c.yaw) * s * 1.9, 0, -0.1, 0, 1.5, 0.09, Math.random() < 0.5 ? K.cyan : K.violet, 1, 0); } break; }
      case 'driftjelly': if (near && chance(2.5, dt)) spark(c.x + rnd(-0.4, 0.4), c.y, c.z + rnd(-0.4, 0.4), 0, -0.3, 0, 1.6, 0.06, K.jelC, 1, 0); break;
      case 'gloamling': c.glow += ((c.seen ? 1 : 0) - c.glow) * damp(10, dt); break;
      case 'hoverling': c.glow += ((c.tamed ? 1 : 0) - c.glow) * damp(3, dt); if (near && chance(5, dt)) spark(c.x + rnd(-0.1, 0.1), c.y + 0.05, c.z + rnd(-0.1, 0.1), 0, -0.8, 0, 0.5, 0.05, K.cyan, 1, 0); break;
      case 'prismback': if (near && chance(7, dt)) { const a = rnd(TAU); spark(c.x + cos(a) * 0.4, c.y + rnd(0.3, 1.2), c.z + sin(a) * 0.4, cos(a) * 1.6, 0.8, sin(a) * 1.6, 0.8, 0.07, [K.crysP, K.crysB, K.jelC, K.pollen, K.coral][floor(rnd(5))], 1, 0); } break;
      case 'petalwing': if (near && chance(2.5 + hypot(c.vx, c.vz) * 0.8, dt)) spark(c.x + rnd(-1.1, 1.1), c.y + 0.4, c.z + rnd(-1.1, 1.1), rnd(-0.4, 0.4), -0.4, rnd(-0.4, 0.4), 2.2, 0.1, Math.random() < 0.5 ? K.petal2 : K.petal, 0.35, 0.3); break;
      case 'tidestrider': if (near && hypot(c.vx, c.vz) > 2.5 && W.get(floor(c.x), floor(c.y - 0.2), floor(c.z)) === GW.B.WATER && chance(6 + hypot(c.vx, c.vz) * 3, dt)) spark(c.x + rnd(-0.5, 0.5), c.y + 0.1, c.z + rnd(-0.5, 0.5), -c.vx * 0.2 + rnd(-1, 1), rnd(1.5, 3), -c.vz * 0.2 + rnd(-1, 1), 0.6, 0.1, K.jelC, 0.4, 8); break;
      case 'arcsentry':
        if (c.st === 'aim' && c.puff < 0.4) c.puff = c.puffTo || c.puff; // guests: jump straight to the sent pitch
        if (c.st === 'aim' && chance(30 * c.act, dt)) { const a = rnd(TAU); spark(c.x - sin(c.yaw) * 0.9 + cos(a) * 0.5, c.y + (SENTRY_EYE + sin(a) * 0.5) * c.scale, c.z - cos(c.yaw) * 0.9 + sin(a) * 0.5, -cos(a) * 1.8, -sin(a) * 1.8, -sin(a) * 1.8, 0.28, 0.07, K.cyan, 1, 0); }
        if (near && chance(3, dt)) spark(c.x + sin(c.yaw) * 0.5, c.y + 1.4 * c.scale, c.z + cos(c.yaw) * 0.5, sin(c.yaw), 0.5, cos(c.yaw), 0.7, 0.06, K.lava, 1, 0);
        break;
      case 'nullshade':
        if (c.st === 'pull' && c.stT > 0.4) for (let i = 0; i < 2; i++) if (chance(40, dt)) { const a = rnd(TAU), r = rnd(3, 8); spark(c.x + cos(a) * r, c.y + rnd(0.2, 2), c.z + sin(a) * r, -cos(a) * r * 1.5, 0, -sin(a) * r * 1.5, 0.6, 0.09, i ? K.voidC : K.white, 1, 0); }
        if (near && chance(4, dt)) spark(c.x + rnd(-0.3, 0.3), c.y + rnd(0.2, 1.6), c.z + rnd(-0.3, 0.3), 0, 0.3, 0, 0.9, 0.05, K.voidC, 1, 0);
        break;
      case 'sporehulk': if (near && chance(3 + c.puff * 26, dt)) { const a = rnd(TAU); spark(c.x + cos(a) * 0.7, c.y + rnd(0.6, 1.6), c.z + sin(a) * 0.7, cos(a) * 0.4, 0.5, sin(a) * 0.4, 1.2, 0.08, K.spore, 1, 0); } break;
      case 'prism_stalker': {                           // visibility: shimmer while stalking, solid before it strikes
        const show = c.captive ? 1 - c.act * 0.9 : c.tamed || c.dead || c.st === 'reveal' || c.st === 'slash' || c.st === 'tired' ? 1 : c.hurt > 0 ? 0.6 : 0.04;
        c.glow += (show - c.glow) * damp(c.st === 'reveal' ? 9 : 4, dt);
        if (near && c.glow < 0.5 && chance(4, dt)) spark(c.x + rnd(-0.4, 0.4), c.y + rnd(0.3, 1.2), c.z + rnd(-0.4, 0.4), 0, 0.1, 0, 0.35, 0.11, [K.white, K.crysP, K.crysB][floor(rnd(3))], 1, 0);
        break;
      }
      case 'thornmaw': {
        const up = c.st !== 'buried' && c.st !== 'rumble'; c.h = (up ? c.sp.h : 0.45) * c.scale;
        c.open = clamp(c.open + (up ? 6 : -3) * dt, 0, 1);
        if (c.st === 'rumble' && chance(40, dt)) spark(c.x + rnd(-2, 2), c.y + 0.1, c.z + rnd(-2, 2), 0, rnd(1, 3), 0, 0.5, 0.12, Math.random() < 0.5 ? K.vine2 : K.shell, 0, 8);
        break;
      }
      case 'lantern_widow': c.glow = c.st === 'spit' ? clamp(c.stT / 0.6, 0, 1) : max(0, c.glow - dt * 2); break;
      case 'shardback':
        if (c.st === 'curl' && chance(30, dt)) spark(c.x + sin(c.yaw) * 0.6, c.y + 0.1, c.z + cos(c.yaw) * 0.6, sin(c.yaw) * 3, 1.5, cos(c.yaw) * 3, 0.5, 0.12, K.shaC, 0.6, 6);
        if (c.st === 'roll' && chance(25, dt)) spark(c.x, c.y + 0.1, c.z, rnd(-1, 1), rnd(1, 2), rnd(-1, 1), 0.5, 0.13, K.shaD, 0, 7);
        break;
      case 'mirewisp': if (near && chance(5, dt)) spark(c.x + rnd(-0.3, 0.3), c.y + rnd(0, 0.6), c.z + rnd(-0.3, 0.3), 0, -0.4, 0, 0.9, 0.07, K.mirC, 1, 0); break;
      case 'cinderhulk':
        c.open += ((c.exposed ? 1 : 0) - c.open) * damp(6, dt);
        if (chance(8, dt)) spark(c.x + rnd(-1, 1), c.y + rnd(1, 4), c.z + rnd(-1, 1), rnd(-0.3, 0.3), 1.2, rnd(-0.3, 0.3), 1.2, 0.08, K.lava, 1, -1);
        if (c.exposed && chance(16, dt)) spark(c.x, c.y + 2.2, c.z, rnd(-1.5, 1.5), 1, rnd(-1.5, 1.5), 0.7, 0.1, K.lavaHot, 1, 0);
        break;
      case 'frostwail':
        c.open += ((c.st === 'breath' ? 1 : c.st === 'inhale' ? smooth(c.stT) : 0) - c.open) * damp(7, dt);
        if (chance(14, dt)) spark(c.x + rnd(-0.8, 0.8), c.y + rnd(0, 2.5), c.z + rnd(-0.8, 0.8), 0, -0.6, 0, 1.2, 0.07, K.iceB, 0.7, 0);
        if (c.st === 'inhale' && chance(45, dt)) { const a = c.yaw + rnd(-0.6, 0.6), r = rnd(2, 5); spark(c.x - sin(a) * r, c.y + 2, c.z - cos(a) * r, sin(a) * r * 1.6, 0, cos(a) * r * 1.6, 0.6, 0.08, K.iceGlow, 1, 0); }
        if (c.st === 'breath') for (let i = 0; i < 2; i++) if (chance(50, dt)) { const a = c.yaw + rnd(-0.38, 0.38), s = rnd(8, 11); spark(c.x - sin(c.yaw) * 0.7, c.y + 2.1, c.z - cos(c.yaw) * 0.7, -sin(a) * s, rnd(-3, -0.5), -cos(a) * s, 0.75, rnd(0.12, 0.3), K.iceB, 0.8, 0); }
        break;
      case 'thornqueen':
        c.open += ((c.exposed ? 1 : 0) - c.open) * damp(4, dt);
        if (chance(5, dt)) spark(c.x + rnd(-2, 2), c.y + rnd(1, 5), c.z + rnd(-2, 2), rnd(-0.3, 0.3), 0.3, rnd(-0.3, 0.3), 2, 0.08, c.exposed ? K.pollen : K.petal, 0.8, 0);
        if (c.exposed && chance(30, dt)) { const a = rnd(TAU); spark(c.x + cos(a), c.y + 4, c.z + sin(a), cos(a) * 1.5, 1, sin(a) * 1.5, 1.6, 0.1, K.pollen, 1, 1); }
        if ((c.st === 'sink' || c.st === 'rise') && chance(40, dt)) spark(c.x + rnd(-1.4, 1.4), c.y + 0.1, c.z + rnd(-1.4, 1.4), 0, 3, 0, 0.6, 0.16, K.shell, 0, 9);
        break;
      case 'vorrakai': {
        const s = c.seg;
        if (c.dead) { if (c.deadT < 6.2 && chance(30, dt)) spark(c.x, c.y, c.z, rnd(-6, 6), rnd(-6, 6), rnd(-6, 6), 1, 0.2, K.corona, 1, 0); break; }
        if (chance(20, dt)) { const i = floor(rnd(SEGS)) * 3; spark(s[i], s[i + 1], s[i + 2], rnd(-0.5, 0.5), rnd(-0.5, 0.2), rnd(-0.5, 0.5), 1.6, 0.13, Math.random() < 0.4 ? K.gold : K.violet, 1, 0); }
        if (c.st === 'down' && chance(16, dt)) { const i = HEARTS[floor(rnd(3))] * 3; spark(s[i], s[i + 1] + 1, s[i + 2], rnd(-2, 2), rnd(1, 3), rnd(-2, 2), 0.9, 0.14, K.heart, 1, 2); }
        if (c.st === 'shift' && chance(40, dt)) { const i = floor(rnd(SEGS)) * 3; spark(s[i], s[i + 1], s[i + 2], rnd(-3, 3), rnd(0, 4), rnd(-3, 3), 1.1, 0.18, K.gold, 1, 0); }
        if (c.beam && c.st === 'sweep') { quakeLocal(c.x, c.z, 0.12); if (chance(60, dt)) spark(c.bx, c.by + 0.2, c.bz, rnd(-3, 3), rnd(2, 6), rnd(-3, 3), 0.7, 0.16, K.gold, 1, 8); }
        break;
      }
    }
  }
  function animate(c, dt) {
    const v = hypot(c.vx, c.vz);
    c.t += dt; c.hurt = max(0, c.hurt - dt); c.tameGlow = max(0, c.tameGlow - dt);
    c.gait += (min(1, v / (c.sp.speed || 1)) - c.gait) * damp(8, dt);
    c.walk += v * c.sp.stride * dt * (c.sp.fly ? 0.3 : 1) + (c.sp.fly ? dt * 2.4 : 0);
    if (c.walk > 6000) c.walk -= TAU * 900;
    if (c.wantYaw !== null) c.yaw += clamp(wrap(c.wantYaw - c.yaw), -c.turn * dt, c.turn * dt);
    c.yaw = wrap(c.yaw);
    // Tail and bank follow through on turns.
    const spin = clamp(wrap(c.yaw - c.lastYaw) / max(dt, 0.001), -8, 8); c.lastYaw = c.yaw;
    c.tailV += (-c.tail * 60 - c.tailV * 7 - spin * 1.6 * 4) * dt; c.tail = clamp(c.tail + c.tailV * dt, -1.1, 1.1);
    c.bank += (clamp(spin * 0.35, -0.6, 0.6) - c.bank) * damp(3, dt);
    // Squash spring.
    c.squashV += ((1 - c.squash) * 180 - c.squashV * 14) * dt; c.squash = clamp(c.squash + c.squashV * dt, 0.6, 1.35);
    if ((c.blinkT -= dt) < -0.14) c.blinkT = Math.random() < 0.2 ? 0.15 : rnd(1.8, 6);
    c.eye = c.blinkT < 0 ? 0.12 : 1;
    c.sitK += ((c.sit ? 1 : 0) - c.sitK) * damp(7, dt);
    // Head follows the player when close, else looks about.
    let wy = sin(c.t * 0.5 + c.id) * 0.35, wp = 0;
    if (c.dist < 11 && c.riderId === null) {
      const rel = wrap(yawTo(px - c.x, pz - c.z) - c.yaw);
      if (abs(rel) < 2) { wy = clamp(rel, -0.95, 0.95); wp = clamp(atan2(py + 1.5 - (c.y + c.sp.eyeH), max(0.5, c.dist)), -0.6, 0.6); }
    }
    const k = damp(6, dt); c.headYaw += (wy - c.headYaw) * k; c.headPitch += (wp - c.headPitch) * k;
    c.bob = abs(sin(c.walk)) * 0.05 * c.gait;
    if (c.legs) updateLegs(c, dt);
    // Idle calls are made locally on every machine, so they are never networked.
    if (c.sp.voice && (c.voiceT -= dt) < 0) { c.voiceT = rnd(7, 22); if (c.near < 26) sfxLocal(c.sp.voice[0], c.x, c.y + c.h * 0.6, c.z, 0.35, c.sp.voice[1] * rnd(0.9, 1.1)); }
  }

  // --------------------------------------------------------------- spawning
  const monstersNow = [], animalsNow = [];
  function filterKeys(src, hostile, o) {
    o.length = 0;
    if (src) for (const k of src) { const s = species[k]; if (s && s.hostile === hostile && !s.elite && !s.boss) o.push(k); }
    return o;
  }
  // Machines and stranger things keep their own hours: in these places they hunt by day as well.
  const STRANGE = new Set(['circuit_flats', 'skyfall_wreck', 'prism_wastes', 'the_shatter', 'lumen_mire']);
  const strangeAt = (x, z) => { const g = GW.worldgen, b = g && g.biomeAt && g.biomeAt(floor(x), floor(z)); return !!b && STRANGE.has(b.key); };
  const firstDay = () => !!GW.time && GW.time.day === 0;
  let homeGen = null, homePos = null;
  function nearHome(x, z) {
    const g = GW.worldgen;
    if (homeGen !== g) { homeGen = g; homePos = g && g.spawn ? g.spawn() : null; }
    return !!homePos && hypot(x - homePos[0], z - homePos[2]) < 120;
  }
  function naturalSpawns(dt) {
    if ((spawnT -= dt) > 0) return;
    spawnT = 0.7 / views.length;
    const gen = GW.worldgen;
    if (!gen || !gen.biomeAt) return;
    // Each attempt looks around one player; the budget grows a little with a party that has spread out.
    focusOn(views[floor(rnd(views.length))]);
    let animals = 0, monsters = 0, animalsAll = 0, monstersAll = 0;
    for (const c of list) {
      if (c.dead || c.tamed || c.captive || c.isEgg || c.sp.elite || c.sp.boss || c.summoned) continue;
      const close = hypot(c.x - px, c.z - pz) < 72;
      if (c.sp.hostile) { monstersAll++; if (close) monsters++; } else { animalsAll++; if (close) animals++; }
    }
    const extra = views.length - 1;
    if (animals < 14 && animalsAll < 14 + extra * 8) trySpawnAnimal(gen, 14 - animals);
    if (Creatures.boss || monstersAll >= 12 + extra * 7) return;
    const buried = W.skyLight(floor(px), floor(py + 1), floor(pz)) <= 3 && surface(px, pz) - py > 5;
    const byDay = !buried && night <= 0.45;
    let cap = buried ? 9 : byDay ? (strangeAt(px, pz) ? 6 : 0) : 12;
    if (firstDay()) cap = min(cap, 5 - (monstersAll - monsters)); // a gentle first night
    if (monsters < cap) trySpawnMonster(gen, buried, cap - monsters, byDay);
  }
  function trySpawnAnimal(gen, room) {
    const a = rnd(TAU), r = rnd(24, 52), x = floor(px + cos(a) * r), z = floor(pz + sin(a) * r);
    if (!W.loaded(x, z)) return;
    const y = surface(x, z);
    if (W.get(x, y - 1, z) === GW.B.WATER || W.get(x, y, z) === GW.B.WATER) {
      const b = gen.biomeAt(x, z);
      if (b && b.animals && b.animals.includes('tidestrider') && countKey('tidestrider') < 4 && Math.random() < 0.6) {
        let top = y - 1; while (W.get(x, top + 1, z) === GW.B.WATER && top < y + 40) top++;
        group('tidestrider', x, top + 1, z, min(room, irnd(1, 3)), true);
        return;
      }
      if (night > 0.5 && countKey('driftjelly') < 6) {
        let top = y; while (W.get(x, top, z) === GW.B.WATER && top < y + 40) top++;
        group('driftjelly', x, top + 0.5, z, min(room, irnd(2, 4)), true);
      }
      return;
    }
    const biome = gen.biomeAt(x, z), keys = filterKeys(biome && biome.animals, false, animalsNow);
    const key = Math.random() < 0.1 ? 'skyray' : keys.length ? keys[floor(rnd(keys.length))] : null;
    if (!key || key === 'driftjelly') return;
    if (key === 'skyray') { if (countKey(key) < 3) group(key, x, min(ceiling() - 14, y + 14), z, 1, true); return; }
    if (countKey(key) < 6) group(key, x, y, z, min(room, irnd(species[key].pack[0], species[key].pack[1])), false);
  }
  function countKey(key) { let n = 0; for (const c of list) if (c.key === key && !c.dead && !c.tamed && !c.captive && hypot(c.x - px, c.z - pz) < 80) n++; return n; }
  function trySpawnMonster(gen, underground, room, byDay) {
    const a = rnd(TAU), r = underground ? rnd(21, 34) : rnd(24, 48), x = floor(px + cos(a) * r), z = floor(pz + sin(a) * r);
    if (!W.loaded(x, z)) return;
    let y;
    if (underground) {
      y = standingY(x + 0.5, py + rnd(-6, 6), z + 0.5, 0.45, 1.9, 10);
      if (y === null || W.skyLight(x, y, z) > 2) return;
    } else {
      y = surface(x, z);
      if (isLiquid(W.get(x, y - 1, z)) || isLiquid(W.get(x, y, z))) return;
    }
    const biome = gen.biomeAt(x, z), strange = !!biome && STRANGE.has(biome.key);
    if (byDay && !strange) return;
    // These lands glow by themselves, so only strong lamplight keeps things away there.
    if (W.blockLight(x, y, z) >= (strange ? 10 : 6) || (!strange && W.light(x, y, z) > 0.62) || totemNear(x, y, z, 18)) return;
    const keys = filterKeys(biome && biome.monsters, true, monstersNow);
    if (underground && !keys.includes('screechwing')) keys.push('screechwing');
    const gentle = firstDay() && nearHome(x, z);
    for (let i = keys.length - 1; i >= 0; i--) if ((byDay && !species[keys[i]].scifi) || (gentle && (keys[i] === 'lantern_widow' || keys[i] === 'shardback'))) keys.splice(i, 1);
    if (!keys.length) return;
    const key = keys[floor(rnd(keys.length))], air = key === 'screechwing' && !underground;
    if (countKey(key) >= (key === 'gloamling' ? 7 : 4)) return;
    group(key, x, air ? y + 5 : y, z, min(room, irnd(species[key].pack[0], species[key].pack[1])), air, underground);
  }
  function group(key, x, y, z, n, air, cave) {
    const sp = species[key];
    for (let i = 0; i < n; i++) {
      const gx = x + 0.5 + (i ? rnd(-3, 3) : 0), gz = z + 0.5 + (i ? rnd(-3, 3) : 0);
      if (!W.loaded(floor(gx), floor(gz)) || nearestPlayer(gx, gz) < 20.5) continue;
      if (air) { if (!collides(gx, y, gz, sp.hw, sp.h)) spawn(key, gx, y + rnd(0, 0.9), gz); continue; }
      const yy = standingY(gx, y, gz, sp.hw, sp.h, 4);
      if (yy !== null && !isLiquid(W.get(floor(gx), yy, floor(gz)))) spawn(key, gx, yy, gz, cave ? { cave: true } : undefined);
    }
  }
  let lairCache = null, lairGen = null;
  function eliteSpawns() {
    const gen = GW.worldgen;
    if (!gen || !gen.lairs) return;
    if (lairGen !== gen) { lairGen = gen; lairCache = gen.lairs() || []; }
    for (const l of lairCache) {
      const sp = species[l.species];
      if (!sp || defeated.has(l.species)) continue;
      const x = floor(l.pos[0]) + 0.5, y = l.pos[1], z = floor(l.pos[2]) + 0.5;
      if (nearestPlayer(x, z) > 50 || !W.loaded(floor(x), floor(z)) || list.some((c) => c.key === l.species)) continue;
      const yy = standingY(x, y, z, sp.hw, sp.h, 10);
      spawn(l.species, x, yy === null ? surface(x, z) : yy, z);
    }
  }
  function discover() {
    for (const c of list) if (!c.dead && !c.isEgg && !bestiary.has(c.key) && c.st !== 'buried' && hypot(c.x - L.x, c.z - L.z) < 22 && inView(L, c, 0.7) && clearSight(L, c.x, c.y + c.h * 0.7, c.z)) { bestiary.add(c.key); toastLocal('Discovered: ' + c.sp.name); }
  }
  /** Runs twice a second on the host: despawning, daylight, discovery. */
  function housekeeping() {
    discover(); eliteSpawns();
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (c.dead || c.captive || c.isEgg) continue;
      if (c.boss) { rescale(c); continue; }
      if (c.tamed) { if (c.riderId !== null && c.riderId !== L.id && !views.some((v) => v.id === c.riderId)) dismount(c); continue; }
      if (c.sp.elite) { rescale(c); if (nearestPlayer(c.hx, c.hz) > 75) removeAt(i); continue; }
      const near = nearestPlayer(c.x, c.z);
      if (near > (c.sp.hostile ? 72 : 88) || (near > 48 && !W.loaded(floor(c.x), floor(c.z)))) { removeAt(i); continue; }
      if (c.sp.hostile && !c.summoned && night < 0.15 && !c.cave && !(c.sp.scifi && strangeAt(c.x, c.z)) && W.skyLight(floor(c.x), floor(c.y + 1), floor(c.z)) > 9 && (c.fadeT -= 0.5) <= 0) { c.noDrops = true; kill(c); } // dawn unravels the Gloam
    }
  }

  // ------------------------------------------------------------ frame update
  const deathTime = (c) => (c.sp.elite ? 2.8 : 1.45);
  function updateDead(c, dt) {
    c.deadT += dt; c.hurt = max(0, c.hurt - dt); c.t += dt;
    if (c.deadT > 0.4 && chance(c.sp.elite ? 70 : 26, dt)) spark(c.x + rnd(-c.hw, c.hw), c.y + rnd(0, c.h * 0.6), c.z + rnd(-c.hw, c.hw), rnd(-0.6, 0.6), rnd(0.8, 2.4), rnd(-0.6, 0.6), 1.1, 0.11, DUST[c.key], 1, 0);
    return c.deadT > deathTime(c);
  }
  function assignRiders() {
    const mine = GW.player.riding;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (mine === c) c.riderId = L.id; else if (c.riderId === L.id && !c.puppet) c.riderId = null;
      if (c.riderId !== null) for (const v of views) if (v.id === c.riderId) v.mount = c;
    }
  }
  function update(dt) {
    if (!(dt > 0) || !readFrame()) return;
    realClock += min(dt, 0.5); dt = min(dt, 0.05); clock += dt;
    assignRiders();
    if (isGuest()) { updateGuest(dt); return; }
    scanTotems();
    naturalSpawns(dt);
    if ((tickT -= dt) <= 0) { tickT = 0.5; housekeeping(); }
    for (const v of views) tickSlow(v, dt);

    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (c.boss) { thinkBoss(c, dt); ambient(c, dt); if (c.gone) removeAt(i); continue; }
      if (c.isEgg) { if (W.loaded(floor(c.x), floor(c.z))) updateEgg(c, dt); continue; }
      if (c.dead) {
        if (updateDead(c, dt)) { removeAt(i); continue; }
        c.mx = c.mz = 0; c.my = -2; if (!c.sp.noclip && c.key !== 'thornqueen' && W.loaded(floor(c.x), floor(c.z))) physics(c, dt);
        continue;
      }
      chooseFocus(c);
      if (c.riderId !== null) {                         // ridden: the rider moves it
        if (c.riderId !== L.id) { followPose(c, dt); ambient(c, dt); animate(c, dt); } else if (clock - c.ridden > 0.1) { c.wantYaw = null; animate(c, dt); }
        continue;
      }
      if (!W.loaded(floor(c.x), floor(c.z))) {          // never simulate in missing terrain
        if (c.tamed && !c.sp.rideable && !c.sit && alive && c.ownerHere) foxBlink(c);
        continue;
      }
      c.stT += dt; c.wantYaw = null;
      if (c.scale < 1) grow(c, dt);
      if (c.captive) { captiveThink(c, dt); physics(c, dt); keepInHall(c); ambient(c, dt); animate(c, dt); continue; }
      if (c.tamed && !c.sp.rideable && !c.sit && c.ownerHere && c.dist > 25 && alive) foxBlink(c);
      const ward = c.sp.hostile && !c.tamed && !c.sp.elite && totems.length ? totemNear(c.x, c.y, c.z) : null;
      if (ward) {                                       // hearth totem: driven off, and it stings
        if (c.st !== 'idle' && c.st !== 'buried') toState(c, c.key === 'thornmaw' ? 'buried' : 'idle');
        c.act = c.puff = 0; c.noAvoid = c.exposed = c.seen = false;
        steer(c, c.x - ward[0], c.z - ward[2], c.sp.rooted ? 0 : max(3, c.sp.speed)); c.my = 1;
        if (chance(1, dt)) { burst(c.x, c.y + c.h * 0.5, c.z, 4, K.amber, 2, 0.08, 0.5); damage(c, 3, c.x - ward[0], c.z - ward[2], { part: 'body' }); }
      } else if (c.tamed && c.sp.hostile) loyalThink(c, dt); else think[c.key](c, dt);
      if (c.dead) continue;
      if (c.key !== 'thornqueen') physics(c, dt);
      ambient(c, dt); animate(c, dt);
    }
    focusOn(L);
    separate(dt);
    updateProjectiles(dt);
    updateHazards(dt);
  }
  /** Soft push so packs do not stack inside each other. */
  function separate(dt) {
    for (let i = 0; i < list.length; i++) {
      const a = list[i]; if (a.dead || a.boss || a.isEgg || a.sp.rooted || a.riderId !== null) continue;
      for (let j = 0; j < list.length; j++) {
        const b = list[j]; if (b === a || b.dead || b.boss || b.isEgg) continue;
        const r = (a.hw + b.hw) * 0.9, dx = a.x - b.x, dz = a.z - b.z;
        if (dx > r || dx < -r || dz > r || dz < -r || abs(b.y - a.y) > 1.5) continue;
        const d = hypot(dx, dz) || 0.01; if (d > r) continue;
        const f = (r - d) / d * 50 * dt * min(1, b.sp.mass / a.sp.mass);
        a.vx += (dx || 0.01) * f; a.vz += dz * f;
      }
    }
  }

  // -------------------------------------------------------------- networking
  // Snapshot: {t: host clock, c: creature rows, m: names/owners/riders/max hp, b: boss, p: shots,
  // h: ground markers (new ones, everything about once a second), e: eggs, f: queued effects}.
  // Creature row: [id, species, x, y, z, yaw, hp, state, act, flags, puff?]
  const FL = { ground: 1, tamed: 2, sit: 4, awake: 8, exposed: 16, dead: 32, seen: 64, hurt: 128, captive: 256 };
  const DELAY = 0.12, SAMPLES = 5, FIELDS = 6;          // t, x, y, z, yaw, pitch
  let snapCount = 0, lastSnap = -1, clockOffset = null;
  function snapshot() {
    const s = { t: Math.round(realClock * 1000) / 1000, c: [], m: [], b: 0, p: [], h: [], e: [], f: fxQueue };
    fxQueue = [];
    const full = snapCount++ % 12 === 0;
    for (const c of list) {
      if (c.boss) { s.b = bossRow(c); continue; }
      if (c.isEgg) { s.e.push([c.id, species[c.eggOf].index, round2(c.x), round2(c.y), round2(c.z), c.placed ? round2(c.hatchT) : -1, c.ownerId]); continue; }
      const flags = (c.onGround && FL.ground) | (c.tamed && FL.tamed) | (c.sit && FL.sit) | (c.awake && FL.awake) | (c.exposed && FL.exposed) | (c.dead && FL.dead) | (c.seen && FL.seen) | (c.hurt > 0.08 && FL.hurt) | (c.captive && FL.captive);
      const row = [c.id, c.sp.index, round2(c.x), round2(c.y), round2(c.z), round2(c.yaw), Math.ceil(c.hp), STATES.indexOf(c.st), round2(c.act), flags];
      if (c.puff > 0.01) row.push(round2(c.puff));
      s.c.push(row);
      if (c.tamed || c.riderId !== null || c.scale < 1 || c.maxHp !== c.sp.hp) s.m.push([c.id, c.name, c.ownerId, c.riderId, c.maxHp, round2(c.scale)]);
    }
    for (const p of projectiles) if (p.on) s.p.push([p.id, PTYPES.indexOf(p.type), round2(p.x), round2(p.y), round2(p.z), round2(p.vx), round2(p.vy), round2(p.vz), p.g, p.size, p.back ? 1 : 0, p.ownerId, p.loyal ? 1 : 0]);
    for (const h of hazards) if (h.on && (full || !h.sent)) { h.sent = true; s.h.push([h.id, HTYPES.indexOf(h.type), round2(h.x), round2(h.y), round2(h.z), h.r, round2(h.fuse), round2(h.t), h.ownerId]); }
    return s;
  }
  function bossRow(c) {
    const b = { i: c.id, x: round2(c.x), y: round2(c.y), z: round2(c.z), w: round2(c.yaw), q: round2(c.pitch), h: Math.ceil(c.hp), m: c.maxHp, s: STATES.indexOf(c.st), a: round2(c.act), p: c.phase, o: c.popped, f: (c.dead ? 1 : 0) | (c.finale ? 2 : 0) | (c.hurt > 0.08 ? 4 : 0) };
    if (c.dead) b.d = round2(c.deadT);
    if (c.beam) b.r = [c.ox, c.oy, c.oz, c.bx, c.by, c.bz].map(round2);
    if (c.st === 'coil') b.g = [c.tx, c.ty, c.tz].map(round2);
    if (c.st === 'down') b.v = Array.from(c.seg, (v) => Math.round(v * 10) / 10); // exact lie of the body for melee
    return b;
  }
  function addSample(c, t, x, y, z, yaw, pitch) {
    if (!c.buf) c.buf = new Float64Array(SAMPLES * FIELDS);
    const b = c.buf;
    if (c.bufN === SAMPLES) { b.copyWithin(0, FIELDS); c.bufN--; }
    const o = c.bufN++ * FIELDS;
    b[o] = t; b[o + 1] = x; b[o + 2] = y; b[o + 3] = z; b[o + 4] = yaw; b[o + 5] = pitch;
  }
  function applySnapshot(s) {
    if (!s || !s.c || !readFrame()) return;
    if (s.t < lastSnap && lastSnap - s.t < 5) return;    // late packet
    if (s.t < lastSnap) clockOffset = null;              // host restarted
    lastSnap = s.t;
    const off = realClock - s.t;
    if (clockOffset === null || abs(off - clockOffset) > 0.6) clockOffset = off; else clockOffset += (off - clockOffset) * 0.08;
    const mark = ++snapCount;
    for (const r of s.c) {
      const key = KEYS[r[1]]; if (!key) continue;
      let c = index.get(r[0]);
      if (c && (c.key !== key || !c.puppet)) { removeAt(list.indexOf(c)); c = null; }
      const flags = r[9];
      if (!c) {
        if (flags & FL.dead) continue;
        c = enlist(make(key, r[2], r[3], r[4], { id: r[0], yaw: r[5] })); c.puppet = true; c.bufN = 0; c.act = r[8];
        if (key === 'thornmaw' && STATES[r[7]] !== 'buried') c.open = 1;
      }
      c.mark = mark;
      addSample(c, s.t, r[2], r[3], r[4], r[5], 0);
      c.hp = r[6]; c.actTo = r[8]; c.puffTo = r[10] || 0;
      const st = STATES[r[7]] || 'idle'; if (st !== c.st) toState(c, st);
      if (!isMine(c)) c.onGround = !!(flags & FL.ground);
      c.tamed = !!(flags & FL.tamed); c.sit = !!(flags & FL.sit); c.awake = !!(flags & FL.awake); c.exposed = !!(flags & FL.exposed); c.seen = !!(flags & FL.seen); c.captive = !!(flags & FL.captive);
      if (flags & FL.hurt && c.hurt <= 0) { c.hurt = 0.2; c.squashV -= 2.2; }
      if (flags & FL.dead && !c.dead) { c.dead = true; c.deadT = 0; c.hp = 0; unseat(c); }
      if (!(s.m || []).some((m) => m[0] === c.id)) { c.riderId = null; c.maxHp = c.sp.hp; if (c.scale !== 1) resize(c, 1); }
    }
    for (const r of s.e || []) {
      let c = index.get(r[0]);
      if (c && !(c.isEgg && c.puppet)) { removeAt(list.indexOf(c)); c = null; }
      if (!c) { if (!KEYS[r[1]]) continue; c = enlist(makeEgg(KEYS[r[1]], r[2], r[3], r[4], r[0])); c.puppet = true; }
      c.mark = mark; c.x = r[2]; c.y = r[3]; c.z = r[4]; c.placed = r[5] >= 0; c.hatchT = max(0, r[5]); c.ownerId = r[6];
    }
    for (const m of s.m || []) { const c = index.get(m[0]); if (c) { c.name = m[1]; c.ownerId = m[2]; c.riderId = m[3]; c.maxHp = m[4]; if (m[5] !== c.scale) resize(c, m[5] || 1); } }
    applyBoss(s.b, s.t, mark);
    for (let i = list.length - 1; i >= 0; i--) { const c = list[i]; if (c.mark !== mark && !(c.puppet && c.dead && !c.boss)) { if (c.boss) Creatures.boss = null; removeAt(i); } }
    // Shots are flown locally between snapshots; unseen ones have landed.
    for (const p of projectiles) p.keep = false;
    for (const r of s.p || []) {
      let p = projectiles.find((q) => q.on && q.id === r[0]);
      if (!p) { p = getSlot(projectiles, MAX_PROJECTILES); if (!p) continue; initShot(p, r[0], PTYPES[r[1]] || 'orb', index.get(r[11]) || null, r[2], r[3], r[4], r[9]); p.ownerId = r[11]; }
      p.keep = true; p.x = r[2]; p.y = r[3]; p.z = r[4]; p.vx = r[5]; p.vy = r[6]; p.vz = r[7]; p.g = r[8]; p.back = !!r[10]; p.loyal = !!r[12];
    }
    for (const p of projectiles) if (!p.keep) p.on = false;
    for (const r of s.h || []) {
      if (hazards.some((q) => q.on && q.id === r[0])) continue;
      const h = getSlot(hazards, MAX_HAZARDS); if (!h) break;
      h.on = true; h.id = r[0]; h.type = HTYPES[r[1]] || 'mark'; h.x = r[2]; h.y = r[3]; h.z = r[4]; h.r = r[5]; h.fuse = r[6]; h.t = r[7]; h.ownerId = r[8]; h.dmg = 0; h.mask = 0; h.done = false; h.spin = (h.id * 1.7) % TAU;
    }
    for (const e of s.f || []) playFx(e);
  }
  function playFx(e) {
    switch (e[0]) {
      case 's': sfxLocal(e[1], e[2], e[3], e[4], e[5], e[6]); break;
      case 'b': burstLocal(e[1], e[2], e[3], e[4], COLORS[e[5]] || K.white, e[6], e[7], e[8], e[9], e[10]); break;
      case 'q': quakeLocal(e[1], e[2], e[3]); break;
      case 't': if (e[2] === undefined || e[2] === L.id) toastLocal(e[1]); break;
      case 'c': clearShots(e[1]); break;
      case 'l': arcLocal(e[1], e[2], e[3], e[4], e[5], e[6], COLORS[e[7]] || K.cyan); break;
      case 'h': { const c = index.get(e[1]); if (c) { c.tameGlow = 2.5; heartMotes(c); } break; }
    }
  }
  function applyBoss(b, t, mark) {
    if (!b) return;
    let c = index.get(b.i);
    if (c && !c.boss) { removeAt(list.indexOf(c)); c = null; }
    if (!c) { c = enlist(makeBoss(b.x, b.y, b.z, b.i)); c.puppet = true; Creatures.boss = c; bestiary.add('vorrakai'); }
    c.mark = mark; addSample(c, t, b.x, b.y, b.z, b.w, b.q);
    c.hp = b.h; c.maxHp = b.m; c.actTo = b.a; c.phase = b.p; c.popped = b.o; c.finale = !!(b.f & 2);
    const st = STATES[b.s] || 'orbit'; if (st !== c.st) toState(c, st);
    if (b.f & 4 && c.hurt <= 0) c.hurt = 0.2;
    if (b.f & 1) { if (!c.dead) c.dead = true; c.deadT = b.d || 0; }
    c.exposed = st === 'down'; c.beam = !!b.r;
    if (b.r) { c.ox = b.r[0]; c.oy = b.r[1]; c.oz = b.r[2]; c.beamTo = b.r; if (!c.beamOn) { c.bx = b.r[3]; c.by = b.r[4]; c.bz = b.r[5]; } }
    c.beamOn = c.beam;
    if (b.g) { c.tx = b.g[0]; c.ty = b.g[1]; c.tz = b.g[2]; }
    if (b.v) { c.segTo = b.v; } else c.segTo = null;
  }
  const isMine = (c) => GW.player.riding === c || (L && c.riderId === L.id);
  /** Moves a puppet along its sample buffer, DELAY seconds behind the host. */
  function interpolate(c, dt) {
    const b = c.buf, n = c.bufN; if (!n) return;
    const rt = realClock - (clockOffset || 0) - DELAY, last = (n - 1) * FIELDS;
    let i = n - 1; while (i > 0 && b[i * FIELDS] > rt) i--;
    const p = i * FIELDS, q = min(i + 1, n - 1) * FIELDS, span = b[q] - b[p];
    let k = span > 0 ? clamp((rt - b[p]) / span, 0, 1) : 0;
    const ex = b[q + 1] - b[p + 1], ey = b[q + 2] - b[p + 2], ez = b[q + 3] - b[p + 3];
    if (span > 0 && hypot(ex, ey, ez) / span > 60) k = k > 0.5 ? 1 : 0; // a blink, not a dash
    const ox = c.x, oy = c.y, oz = c.z;
    if (p === last && n > 1 && rt > b[last] && rt - b[last] < 0.15) {   // starved: coast briefly
      const o = last - FIELDS, h = b[last] - b[o] || 1, a = (rt - b[last]) / h; let vx = (b[last + 1] - b[o + 1]) * a, vy = (b[last + 2] - b[o + 2]) * a, vz = (b[last + 3] - b[o + 3]) * a;
      if (hypot(vx, vy, vz) > 3) vx = vy = vz = 0;
      c.x = b[last + 1] + vx; c.y = b[last + 2] + (c.sp.fly ? vy : 0); c.z = b[last + 3] + vz;
    } else { c.x = b[p + 1] + ex * k; c.y = b[p + 2] + ey * k; c.z = b[p + 3] + ez * k; }
    c.yaw = wrap(b[p + 4] + wrap(b[q + 4] - b[p + 4]) * k); c.pitchNow = lerp(b[p + 5], b[q + 5], k);
    const s = damp(14, dt), jump = hypot(c.x - ox, c.z - oz) > 3;
    if (jump) c.vx = c.vy = c.vz = 0; else { c.vx += ((c.x - ox) / dt - c.vx) * s; c.vy += ((c.y - oy) / dt - c.vy) * s; c.vz += ((c.z - oz) / dt - c.vz) * s; }
  }
  function updateGuest(dt) {
    L.slowT = max(L.slowT, L.p.slowT || 0); tickSlow(L, dt);
    if ((tickT -= dt) <= 0) { tickT = 0.5; discover(); }
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      c.stT += dt;
      if (c.boss) { updateBossPuppet(c, dt); continue; }
      if (c.isEgg) { eggLooks(c, dt); continue; }
      if (c.dead) { if (updateDead(c, dt)) removeAt(i); continue; }
      chooseFocus(c);
      if (isMine(c)) { if (clock - c.ridden > 0.1) { c.wantYaw = null; animate(c, dt); } continue; }
      interpolate(c, dt);
      const k = damp(20, dt); c.act += (c.actTo - c.act) * k; c.puff += (c.puffTo - c.puff) * k;
      c.wantYaw = null; c.stepOff = 0;
      ambient(c, dt); animate(c, dt);
    }
    focusOn(L);
    for (const p of projectiles) if (p.on) { p.t += dt; p.vy -= p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; shotTrail(p, dt); }
    for (const h of hazards) if (h.on) { if (h.type === 'spore') sporeMotes(h, dt); if ((h.t += dt) > hazardLife(h)) h.on = false; }
  }
  function updateBossPuppet(c, dt) {
    c.t += dt; c.hurt = max(0, c.hurt - dt); c.halo = min(1, c.halo + dt * 0.4); if (c.dead) c.deadT += dt;
    interpolate(c, dt);
    c.act += (c.actTo - c.act) * damp(20, dt); c.pitch = c.pitchNow || 0;
    c.dist = hypot(L.x - c.x, L.z - c.z);
    if (c.beam && c.beamTo) { const k = damp(14, dt); c.bx += (c.beamTo[3] - c.bx) * k; c.by += (c.beamTo[4] - c.by) * k; c.bz += (c.beamTo[5] - c.bz) * k; }
    if (c.segTo) { const k = damp(8, dt), s = c.seg; for (let j = 0; j < s.length; j++) s[j] += (c.segTo[j] - s[j]) * k; } else chain(c, dt, false);
    ambient(c, dt);
  }

  // ----------------------------------------------------------------- models
  /** Two-part leg. Pivot at the hip; ang swings it, knee bends the shin. */
  function leg(x, y, z, ang, knee, up, lo, w, colA, colB, foot, colF) {
    push(); T(x, y, z); RX(ang);
    B(0, -up / 2, 0, w * 1.25, up * 1.05, w * 1.35, colA);
    T(0, -up, 0); RX(knee);
    B(0, -lo / 2, 0, w, lo, w, colB);
    if (foot) B(0, -lo + foot * 0.35, -foot * 0.35, w * 1.3, foot * 0.7, foot * 1.6, colF);
    pop();
  }
  /** Pair of eyes with lids: iris glows, pupil faces out. */
  function eyes(c, x, y, z, s, col, e, pupil = true) {
    const h = s * c.eye;
    for (let i = -1; i <= 1; i += 2) { B(i * x, y, z, s * 0.6, h, s, col, e); if (pupil) B(i * (x + s * 0.2), y, z - s * 0.12, s * 0.3, h * 0.6, s * 0.5, K.ink); }
  }

  const models = {
    mossback(c) {
      const w = c.walk, g = c.gait, br = sin(c.t * 1.1) * 0.02, sway = sin(w) * 0.035 * g;
      for (let i = 0; i < 4; i++) {
        const sx = i & 1 ? 1 : -1, fr = i < 2, ph = (i === 0 || i === 3) ? 0 : PI;
        push(); T(sx * 0.82, 0.72 + max(0, cos(w + ph)) * 0.1 * g, fr ? -0.85 : 0.9); RX(sin(w + ph) * 0.42 * g);
        B(0, -0.28, 0, 0.5, 0.72, 0.54, K.skin); B(0, -0.6, -0.04, 0.58, 0.22, 0.64, K.skinLt);
        B(-0.16, -0.66, -0.38, 0.13, 0.1, 0.1, K.nail); B(0.16, -0.66, -0.38, 0.13, 0.1, 0.1, K.nail);
        pop();
      }
      push(); T(0, 0.02 + br, 0); RZ(sway);
      B(0, 0.72, 0, 1.75, 0.34, 2.3, K.skinLt);                                      // plastron
      B(0, 0.95, 0, 2.3, 0.3, 2.75, K.shell); B(0, 1.2, 0, 2.05, 0.3, 2.45, K.shell2); B(0, 1.44, 0, 1.6, 0.26, 1.95, K.shell);
      for (let i = 0; i < 6; i++) { const sx = i & 1 ? 1 : -1, z = -0.85 + (i >> 1) * 0.85; BR(sx * 0.98, 1.2, z, 0, 0, sx * -0.6, 0.12, 0.42, 0.6, K.shell2); B(sx * 1.16, 0.93, z + 0.2, 0.14, 0.2, 0.36, K.nail); }
      B(0, 1.6, 0, 1.4, 0.12, 1.75, K.moss); B(0.35, 1.36, 0.72, 0.9, 0.14, 0.7, K.moss2); B(-0.55, 1.34, -0.7, 0.7, 0.12, 0.8, K.moss2); // turf
      for (let i = 0; i < 7; i++) {                                                  // garden sways out of step
        const a = i * 2.4, r = 0.3 + (i % 3) * 0.18, s = sin(c.t * 1.3 + i) * 0.12 - c.tail * 0.2, h = 0.3 + HASH[i] * 0.24;
        push(); T(cos(a) * r, 1.64, sin(a) * r * 1.3); RZ(s); B(0, h / 2, 0, 0.05, h, 0.05, K.moss2);
        if (i % 3 === 2) BR(0, h * 0.7, 0, 0, a, 0, 0.32, 0.05, 0.09, K.moss2); else { B(0, h, 0, 0.17, 0.07, 0.17, i % 3 ? K.violet : K.coral, 0.15); B(0, h + 0.04, 0, 0.07, 0.07, 0.07, K.amber, 0.6); }
        pop();
      }
      const gl = 0.75 + sin(c.t * 1.7) * 0.2;                                        // glowing mushrooms
      for (let i = 0; i < 4; i++) { const x = i & 1 ? (i > 1 ? 0.36 : -0.68) : i ? -0.2 : 0.62, z = i & 1 ? (i > 1 ? 0.98 : 0.55) : i ? -0.95 : -0.62, h = 0.28 + HASH[i + 40] * 0.18, y = 1.4; B(x, y + h / 2, z, 0.1, h, 0.1, K.stem); B(x, y + h, z, 0.34, 0.12, 0.34, K.aqua, gl); B(x, y + h + 0.09, z, 0.2, 0.09, 0.2, K.cyan, gl); }
      if (c.tamed) { B(0, 1.72, 0.1, 0.8, 0.1, 0.8, K.cloth); B(0, 1.8, 0.1, 0.6, 0.1, 0.6, K.leather); }
      push(); T(0, 0.85, 1.4); RX(0.35); RY(c.tail * 0.6); B(0, 0, 0.18, 0.26, 0.2, 0.5, K.skin); B(0, -0.02, 0.5, 0.15, 0.13, 0.3, K.skinLt); pop();
      pop();
      push(); T(0, 1.0 + br, -1.25); RY(c.headYaw * 0.7); RX(c.headPitch * 0.6 + sin(w * 0.5) * 0.04 * g);
      B(0, 0.02, -0.2, 0.44, 0.42, 0.6, K.skin); T(0, 0.12, -0.68);
      B(0, 0, 0, 0.62, 0.5, 0.6, K.skinLt); B(0, -0.12, -0.34, 0.5, 0.26, 0.22, K.skinLt); B(0, 0.02, -0.4, 0.34, 0.1, 0.16, K.nail); B(0, 0.28, 0.02, 0.66, 0.12, 0.5, K.moss);
      B(0, -0.32, -0.15, 0.26, 0.24, 0.12, K.moss2); B(0.1, -0.44, -0.12, 0.09, 0.16, 0.09, K.moss2); eyes(c, 0.3, 0.08, -0.18, 0.15, K.amber, 0.7); pop();
    },

    lumifox(c) {
      const w = c.walk * 1.1, g = min(1, c.gait), run = clamp((hypot(c.vx, c.vz) - 3) / 3, 0, 1), sit = c.sitK, air = c.onGround ? 0 : 1;
      push(); T(0, sin(w * 2) * 0.03 * g - sit * 0.05, 0); RX(sit * 0.45 + run * sin(w) * 0.1 + air * clamp(c.vy * 0.06, -0.4, 0.4));
      for (let i = 0; i < 4; i++) {
        const fr = i < 2, sx = i & 1 ? 1 : -1, ph = run > 0.5 ? (fr ? 0 : PI * 0.8) + sx * 0.25 : (i === 0 || i === 3 ? 0 : PI), a = sin(w + ph) * (0.55 + run * 0.4) * g;
        leg(sx * 0.14, 0.42, fr ? -0.26 : 0.28, fr ? a - sit * 0.45 : a + sit * 1.1 - air * 0.5, fr ? -max(0, cos(w + ph)) * 0.5 * g : -0.25 - sit * 1.2, 0.2, 0.22, 0.085, K.foxA, K.ink, 0.09, K.cyan);
      }
      B(0, 0.5, 0.02, 0.32, 0.3, 0.74, K.foxA); B(0, 0.6, 0, 0.26, 0.16, 0.64, K.foxB); B(0, 0.44, -0.26, 0.29, 0.28, 0.26, K.foxC); B(0, 0.52, -0.38, 0.22, 0.24, 0.1, K.foxC);
      for (let i = 0; i < 3; i++) for (let s = -1; s <= 1; s += 2) BR(s * 0.165, 0.53, -0.1 + i * 0.17, 0.5, 0, 0, 0.02, 0.17, 0.045, K.cyan, 0.7 + sin(c.t * 3 - i) * 0.3); // flank runes
      push(); T(0, 0.68, -0.4); RY(c.headYaw); RX(c.headPitch - sit * 0.4 - run * 0.12);
      B(0, 0.06, -0.02, 0.32, 0.27, 0.28, K.foxA); B(0, -0.01, -0.2, 0.16, 0.13, 0.2, K.foxC); B(0, 0.04, -0.3, 0.06, 0.05, 0.05, K.ink); B(0.13, -0.02, -0.12, 0.08, 0.14, 0.1, K.foxC); B(-0.13, -0.02, -0.12, 0.08, 0.14, 0.1, K.foxC); B(0, 0.17, -0.13, 0.04, 0.07, 0.07, K.cyan, 0.9);
      for (let s = -1; s <= 1; s += 2) { push(); T(s * 0.12, 0.18, 0.04); RZ(-s * (0.2 + sin(c.t * 2.3 + s) * 0.04)); RX(-run * 0.6); B(0, 0.12, 0, 0.12, 0.26, 0.07, K.foxB); B(0, 0.12, -0.04, 0.06, 0.18, 0.02, K.cyan, 0.8); B(0, 0.27, 0, 0.06, 0.1, 0.05, K.ink); pop(); }
      eyes(c, 0.13, 0.08, -0.14, 0.075, K.aqua, 1, false); pop();
      // Plume tail: each link lags behind the last.
      push(); T(0, 0.56, 0.38); RX(0.35 + sit * 0.3 - run * 0.25);
      for (let i = 0; i < 7; i++) { const f = i / 6, s = 0.13 + sin(f * PI * 0.85) * 0.25; RY(c.tail * 0.32 + sin(c.t * 2.2 - i * 0.6) * 0.11); RX(0.1 - i * 0.03 + sin(c.t * 1.7 - i * 0.5) * 0.05); B(0, 0, 0.09, s, s, 0.2, i < 2 ? K.foxB : i < 4 ? K.jelA : i < 6 ? K.cyan : K.white, i < 2 ? 0.1 : 0.45 + f * 0.6); if (i > 1) B(0, s * 0.5, 0.09, s * 0.4, 0.09, 0.12, K.violet, 0.8); T(0, 0, 0.17); }
      pop(); pop();
    },

    puffalo(c) {
      const p = 1 + c.puff * 0.55 + sin(c.t * 1.6) * 0.02, air = c.onGround ? 0 : 1, cy = 0.75 + c.puff * 0.25;
      for (let i = 0; i < 4; i++) { const sx = i & 1 ? 1 : -1, fr = i < 2, a = air ? (fr ? 0.5 : -0.5) + sin(c.t * 5 + i) * 0.15 : 0; push(); T(sx * 0.26, 0.36 + c.puff * 0.1, fr ? -0.26 : 0.28); RX(a); B(0, -0.17, 0, 0.16, 0.36, 0.17, K.face); B(0, -0.32, -0.01, 0.19, 0.08, 0.21, K.horn); pop(); }
      push(); T(0, cy, 0.02); SC(p, p, p); B(0, 0, 0, 0.98, 0.84, 1.1, K.woolA);
      for (let i = 0; i < 22; i++) {                                                  // wool tufts on a sphere
        const y = 1 - (i + 0.5) / 22 * 1.75, r = sqrt(max(0, 1 - y * y)), a = i * 2.39996, j = 1 + sin(c.t * 2 + i) * 0.02 + c.puff * 0.08;
        if (sin(a) * r < -0.72 && y < 0.5) continue;
        BR(cos(a) * r * 0.5 * j, y * 0.44 * j, sin(a) * r * 0.56 * j, a, i, 0, 0.36, 0.34, 0.36, i % 3 === 0 ? K.woolC : i % 3 === 1 ? K.woolB : K.woolA, 0.04);
      }
      pop();
      push(); T(0, cy - 0.02, -0.58 * p); RY(c.headYaw * 0.6); RX(c.headPitch * 0.5 + (c.onGround && c.gait < 0.2 ? -0.25 + sin(c.t * 3) * 0.06 : 0));
      B(0, 0, -0.08, 0.42, 0.42, 0.3, K.face); B(0, -0.12, -0.27, 0.3, 0.2, 0.14, K.horn); B(-0.07, -0.1, -0.345, 0.05, 0.05, 0.02, K.face); B(0.07, -0.1, -0.345, 0.05, 0.05, 0.02, K.face); B(0, 0.24, -0.06, 0.4, 0.2, 0.28, K.woolB); B(0, 0.33, -0.12, 0.22, 0.14, 0.2, K.woolA);
      for (let s = -1; s <= 1; s += 2) { BR(s * 0.3, 0.16, -0.04, 0, 0, s * 0.4, 0.2, 0.1, 0.1, K.horn); BR(s * 0.41, 0.27, -0.06, 0, 0, s * 1.2, 0.16, 0.08, 0.08, K.horn); B(s * 0.43, 0.37, -0.1, 0.06, 0.1, 0.06, K.white, 0.2); BR(s * 0.29, 0.02, 0, 0, 0, -s * (0.4 + c.puff * 0.6), 0.18, 0.08, 0.05, K.face); }
      const s = 0.1 + c.puff * 0.05; for (let i = -1; i <= 1; i += 2) { B(i * 0.15, 0.04, -0.235, s, s * c.eye, 0.02, K.white, 0.2); B(i * 0.15, 0.03, -0.248, s * 0.6, s * 0.7 * c.eye, 0.02, K.ink); } pop();
    },

    skyray(c) {
      const glide = c.sit ? 0.3 : 1, pitch = clamp(c.vy * 0.05, -0.4, 0.4);
      push(); T(0, 0.35 + sin(c.t * 1.9) * 0.08, 0); RX(pitch); RZ(c.bank);
      B(0, 0, 0, 0.9, 0.3, 1.8, K.rayTop); B(0, 0.14, 0.05, 0.6, 0.16, 1.5, K.rayTop2); B(0, -0.13, 0, 0.75, 0.12, 1.5, K.rayBelly, 0.1); B(0, 0.24, 0.1, 0.12, 0.09, 1.1, K.cyan, 0.75);
      B(0, -0.02, -0.98, 0.7, 0.2, 0.3, K.rayTop2); B(0, -0.05, -1.13, 0.46, 0.08, 0.06, K.ink);
      for (let s = -1; s <= 1; s += 2) {
        push(); T(s * 0.3, -0.05, -1.05); RY(s * 0.2); RX(-0.15 + sin(c.t * 1.4 + s) * 0.12); B(0, 0, -0.22, 0.1, 0.18, 0.45, K.rayTop); B(0, 0, -0.45, 0.07, 0.13, 0.12, K.cyan, 0.9); pop();
        push(); T(s * 0.42, 0, 0);                                                    // wing: five links, wave travels outward
        for (let i = 0; i < 5; i++) {
          const f = i / 4, len = 0.5, ch = 1.45 - f * 1.05; RZ(s * sin(c.t * 1.9 - i * 0.55) * (0.1 + f * 0.13) * glide); T(s * len / 2, 0, f * 0.16);
          B(0, 0, 0, len * 1.04, 0.17 - f * 0.1, ch, i & 1 ? K.rayTop2 : K.rayTop); B(0, -0.07 + f * 0.03, 0, len, 0.04, ch * 0.85, K.rayBelly, 0.15); B(0, 0.08 - f * 0.05, -ch * 0.2 + f * 0.1, 0.13, 0.05, 0.13, i & 1 ? K.violet : K.cyan, 1); B(0, 0.01, ch * 0.5, len, 0.04, 0.09, K.cyan, 0.65);
          T(s * len / 2, 0, 0);
        }
        pop();
        B(s * 0.37, 0.09, -0.85, 0.12, 0.13 * c.eye, 0.16, K.lampA, 1); B(s * 0.44, 0.09, -0.87, 0.03, 0.08 * c.eye, 0.08, K.ink);
      }
      push(); T(0, 0.02, 0.9);
      for (let i = 0; i < 8; i++) { RY(c.tail * 0.18 + sin(c.t * 1.6 - i * 0.5) * 0.08); RX(sin(c.t * 1.9 - i * 0.45) * 0.07 - pitch * 0.1); const s = 0.16 - i * 0.015; B(0, 0, 0.18, s, s, 0.38, i & 1 ? K.rayTop2 : K.rayTop, i * 0.05); if (i === 5 || i === 7) B(0, 0, 0.2, 0.4 - (i - 5) * 0.08, 0.03, 0.22, K.cyan, 1); T(0, 0, 0.35); }
      pop();
      if (c.tamed) { B(0, 0.27, 0.05, 0.62, 0.08, 0.62, K.cloth); B(0, 0.33, 0.33, 0.5, 0.14, 0.1, K.leather); }
      pop();
    },

    glimmerhop(c) {
      const air = c.onGround ? 0 : 1, th = c.glow, sw = sin(min(1, th) * PI) * 0.6 + (th > 0 ? 0.25 : 0);
      const coat = c.id % 3 === 0 ? K.frogB : c.id % 3 === 1 ? K.frogA : K.birdC;
      push(); T(0, 0.16 + sin(c.t * 4) * 0.01, 0); RX(air * clamp(c.vy * 0.09, -0.5, 0.6) + 0.12);
      B(0, 0.05, 0.02, 0.4, 0.22, 0.46, coat); B(0, 0.15, 0.08, 0.3, 0.08, 0.32, K.frogB); B(0, -0.03, -0.02, 0.36, 0.1, 0.42, K.frogBelly); B(0, 0.12, -0.2, 0.36, 0.14, 0.16, coat); B(0, 0.04, -0.26, 0.34, 0.025, 0.08, K.ink);
      for (let i = 0; i < 4; i++) B((i & 1 ? 1 : -1) * 0.1, 0.2, 0.02 + (i >> 1) * 0.14, 0.06, 0.03, 0.06, K.lampA, 0.55);
      B(0, -0.02, -0.24 - sw * 0.05, 0.22 + sw * 0.28, 0.14 + sw * 0.24, 0.12 + sw * 0.26, K.lampA, 0.45 + sw * 0.8); B(0, -0.02, -0.26 - sw * 0.1, 0.12 + sw * 0.18, 0.08 + sw * 0.14, 0.12 + sw * 0.24, K.white, 0.5 + sw);
      for (let s = -1; s <= 1; s += 2) {
        B(s * 0.14, 0.24, -0.14, 0.14, 0.14, 0.14, coat); B(s * 0.18, 0.25, -0.16, 0.08, 0.1 * c.eye, 0.12, K.amber, 0.8); B(s * 0.215, 0.25, -0.16, 0.02, 0.04 * c.eye, 0.08, K.ink);
        push(); T(s * 0.19, 0, 0.16); RX(-0.9 + air * -0.9); B(s * 0.03, 0, -0.1, 0.11, 0.12, 0.28, coat); T(s * 0.03, 0, -0.2); RX(2.2 - air * 1.7); B(0, 0, -0.13, 0.07, 0.07, 0.28, K.frogB); B(0, -0.03, -0.29, 0.15, 0.04, 0.12, K.frogBelly); pop();
        push(); T(s * 0.17, 0, -0.14); RX(air * 0.8); B(0, -0.08, 0, 0.07, 0.18, 0.07, K.frogB); B(s * 0.02, -0.16, -0.04, 0.12, 0.03, 0.12, K.frogBelly); pop();
      }
      pop();
    },

    dunestrider(c) {
      const w = c.walk, g = c.gait, fast = clamp(hypot(c.vx, c.vz) / 10, 0, 1), air = c.onGround ? 0 : 1, bob = abs(sin(w)) * 0.07 * g;
      push(); T(0, bob, 0);
      for (let s = -1; s <= 1; s += 2) {                                              // three-part stilts
        const ph = s > 0 ? 0 : PI, a = sin(w + ph) * (0.5 + fast * 0.35) * g + air * 0.4, bend = max(0, cos(w + ph)) * (0.6 + fast * 0.6) * g + air * 0.7;
        push(); T(s * 0.2, 1.22, 0.05); RX(a + 0.35); B(0, -0.17, 0, 0.21, 0.42, 0.27, K.birdA); T(0, -0.36, 0); RX(-0.65 - bend); B(0, -0.24, 0, 0.09, 0.5, 0.09, K.birdLeg); B(0, -0.02, 0, 0.12, 0.12, 0.12, K.birdC); T(0, -0.48, 0); RX(0.42 + bend * 0.8 - a * 0.5); B(0, -0.17, 0, 0.075, 0.38, 0.075, K.birdLeg);
        B(0, -0.36, -0.1, 0.07, 0.05, 0.3, K.beak); BR(0.07, -0.36, -0.08, 0, -0.5, 0, 0.05, 0.05, 0.2, K.beak); BR(-0.07, -0.36, -0.08, 0, 0.5, 0, 0.05, 0.05, 0.2, K.beak); pop();
      }
      push(); T(0, 1.38, 0); RX(-0.05 - fast * 0.12); B(0, 0, 0, 0.56, 0.5, 0.86, K.birdA); B(0, -0.12, -0.12, 0.46, 0.36, 0.7, K.birdB); B(0, 0.2, 0.08, 0.42, 0.14, 0.7, K.birdC);
      for (let s = -1; s <= 1; s += 2) { push(); T(s * 0.29, 0.12, -0.2); RZ(s * (0.1 + air * 0.9 * (0.7 + sin(c.t * 18) * 0.4) + fast * 0.15)); for (let i = 0; i < 3; i++) B(s * 0.05, -0.12 - i * 0.02, 0.12 + i * 0.22, 0.09, 0.34 - i * 0.05, 0.3, i === 0 ? K.birdC : i === 1 ? K.birdB : K.birdA); B(s * 0.1, -0.24, 0.3, 0.03, 0.06, 0.5, K.amber, 0.35); pop(); }
      for (let i = -2; i <= 2; i++) { push(); T(0, 0.12, 0.4); RY(i * 0.24 + c.tail * 0.5); RX(0.5 + sin(c.t * 2 + i) * 0.06 - fast * 0.3 - abs(i) * 0.06); B(0, 0, 0.27, 0.13, 0.05, 0.56, i & 1 ? K.birdC : K.birdB); B(0, 0.01, 0.55, 0.13, 0.06, 0.12, K.amber, 0.6); pop(); }
      if (c.tamed) { B(0, 0.29, 0.05, 0.5, 0.08, 0.5, K.cloth); B(0, 0.34, 0.05, 0.36, 0.08, 0.4, K.leather); B(0, -0.02, 0.05, 0.6, 0.6, 0.1, K.leather); }
      // S-neck counters the body bob so the head stays level.
      push(); T(0, 0.12, -0.38); RY(c.headYaw * 0.35); RX(-0.5 - fast * 0.4); B(0, 0.16, 0, 0.21, 0.42, 0.22, K.birdA); T(0, 0.34, 0); RX(0.55 + sin(w * 2) * 0.08 * g); B(0, 0.17, 0, 0.15, 0.4, 0.15, K.birdB); B(0, 0.05, 0, 0.18, 0.07, 0.18, K.birdC); T(0, 0.36, 0); RX(fast * 0.4 - bob); RY(c.headYaw * 0.6); RX(c.headPitch * 0.6);
      B(0, 0.08, -0.05, 0.23, 0.22, 0.29, K.birdA); B(0, 0.04, -0.28, 0.12, 0.1, 0.22, K.beak); B(0, -0.01, -0.42, 0.07, 0.12, 0.09, K.beak); B(0, 0.13, -0.16, 0.24, 0.05, 0.1, K.birdC); eyes(c, 0.11, 0.1, -0.09, 0.09, K.amber, 0.7);
      for (let i = 0; i < 3; i++) BR(0, 0.24 + i * 0.03, 0.02 + i * 0.08, -0.5 - i * 0.35 + sin(c.t * 3 - i) * 0.07 - fast * 0.4, 0, 0, 0.05, 0.27, 0.07, i === 1 ? K.amber : K.birdC, i === 1 ? 0.5 : 0);
      pop(); pop(); pop();
    },

    crystalhart(c) {
      const w = c.walk, g = c.gait, air = c.onGround ? 0 : 1, graze = c.gait < 0.1 && c.dist > 12 ? smooth(sin(c.t * 0.35 + c.id) * 2) : 0;
      push(); T(0, 1.05, 0); RX(air * clamp(c.vy * 0.055, -0.38, 0.42)); T(0, -1.05, 0);
      for (let i = 0; i < 4; i++) { const fr = i < 2, sx = i & 1 ? 1 : -1, ph = i === 0 || i === 3 ? 0 : PI, a = air ? (fr ? 0.75 : -0.85) * (c.vy > 0 ? 1 : 0.5) : sin(w + ph) * 0.5 * g; leg(sx * 0.17, 0.98, fr ? -0.4 : 0.42, a + (fr ? 0 : 0.12), air ? (fr ? -1.1 : -0.2) : -max(0, cos(w + ph)) * 0.6 * g - (fr ? 0 : 0.2), 0.46, 0.48, 0.1, K.hartA, K.hartC, 0.1, K.crysB); }
      B(0, 1.14, 0, 0.42, 0.44, 1.05, K.hartA); B(0, 1.02, -0.02, 0.38, 0.26, 0.92, K.hartB); B(0, 1.12, -0.42, 0.44, 0.46, 0.3, K.hartA); B(0, 1.28, 0.42, 0.36, 0.2, 0.26, K.hartA); B(0, 1.05, -0.58, 0.3, 0.34, 0.12, K.hartB);
      for (let i = 0; i < 8; i++) B((i & 1 ? 1 : -1) * 0.215, 1.18 + (i % 3) * 0.06, -0.15 + (i >> 1) * 0.17, 0.02, 0.06, 0.06, i % 3 ? K.crysP : K.crysB, 0.7);
      push(); T(0, 1.26, 0.55); RX(0.6 + sin(c.t * 5) * 0.08); RY(c.tail); B(0, 0, 0.09, 0.14, 0.1, 0.22, K.white, 0.15); pop();
      push(); T(0, 1.26, -0.5); RY(c.headYaw * 0.4); RX(-0.45 - graze * 1.5); B(0, 0.2, 0, 0.22, 0.5, 0.26, K.hartA); B(0, 0.16, -0.12, 0.16, 0.42, 0.08, K.hartB); T(0, 0.44, 0); RX(0.45 + graze * 0.7 + c.headPitch * 0.5); RY(c.headYaw * 0.6);
      B(0, 0.06, -0.06, 0.24, 0.24, 0.3, K.hartA); B(0, 0.01, -0.28, 0.15, 0.15, 0.24, K.hartB); B(0, 0.03, -0.41, 0.1, 0.07, 0.04, K.hartC); B(0, 0.14, -0.2, 0.05, 0.09, 0.05, K.crysB, 0.8); eyes(c, 0.115, 0.08, -0.12, 0.08, K.crysP, 0.8);
      const hum = 0.7 + sin(c.t * 2.1) * 0.25;
      for (let s = -1; s <= 1; s += 2) {                                               // branching crystal antlers
        BR(s * 0.17, 0.12, 0.06, 0, s * 0.3, s * (-0.35 + sin(c.t * 1.9 + s) * 0.1), 0.2, 0.09, 0.05, K.hartA);
        push(); T(s * 0.08, 0.18, 0); RZ(-s * 0.55); RX(-0.25); B(0, 0.15, 0, 0.07, 0.34, 0.07, K.crysP, hum); BR(0, 0.2, -0.1, 0.9, 0, 0, 0.05, 0.22, 0.05, K.crysB, hum);
        T(0, 0.3, 0); RZ(s * 0.4); RX(-0.2); B(0, 0.17, 0, 0.06, 0.38, 0.06, K.crysP, hum); BR(s * 0.09, 0.12, 0, 0, 0, -s * 0.9, 0.05, 0.26, 0.05, K.crysB, hum); BR(0, 0.2, -0.1, 0.9, 0, 0, 0.045, 0.24, 0.045, K.crysP, hum);
        T(0, 0.34, 0); RZ(s * 0.35); B(0, 0.12, 0, 0.05, 0.3, 0.05, K.crysB, hum + 0.2); BR(s * 0.07, 0.05, 0, 0, 0, -s * 0.8, 0.04, 0.2, 0.04, K.white, hum); BR(0, 0.08, 0.08, -0.8, 0, 0, 0.04, 0.2, 0.04, K.crysP, hum); pop();
      }
      pop(); pop();
    },

    driftjelly(c) {
      const p = sin(c.t * 2.2), wide = 1 - p * 0.13, tall = 1 + p * 0.14;
      push(); T(0, 0.75, 0); SC(wide, tall, wide);
      B(0, 0.42, 0, 0.36, 0.12, 0.36, K.jelC, 0.75); B(0, 0.32, 0, 0.62, 0.14, 0.62, K.jelB, 0.55); B(0, 0.18, 0, 0.82, 0.18, 0.82, K.jelA, 0.5); B(0, 0.05, 0, 0.9, 0.1, 0.9, K.jelB, 0.6); B(0, -0.02, 0, 0.3, 0.16, 0.3, K.white, 1);
      for (let i = 0; i < 8; i++) { const a = i * PI / 4; B(cos(a) * 0.46, -0.02, sin(a) * 0.46, 0.13, 0.08, 0.13, i & 1 ? K.jelC : K.coral, 0.95); if (i & 1) B(cos(a) * 0.36, 0.25, sin(a) * 0.36, 0.1, 0.1, 0.1, K.jelC, 1); }
      pop();
      for (let i = 0; i < 6; i++) { const a = i * PI / 3 + 0.3; push(); T(cos(a) * 0.26 * wide, 0.72, sin(a) * 0.26 * wide); for (let k = 0; k < 4; k++) { RX(sin(c.t * 1.8 - k * 0.8 + i) * 0.22); RZ(cos(c.t * 1.5 - k * 0.8 + i) * 0.22); B(0, -0.12, 0, 0.07 - k * 0.012, 0.26, 0.07 - k * 0.012, k & 1 ? K.jelC : K.jelA, 0.55 + k * 0.14); T(0, -0.24, 0); } pop(); }
    },

    gloamling(c) {
      const f = c.glow, w = c.walk * 1.4, g = c.gait * (1 - f), a = c.act, jit = (1 - f) * 0.02, body = f > 0.5 ? K.stone : K.gloA, e = f > 0.5 ? 0.12 : 0.03;
      push(); T(sin(c.t * 31) * jit, 0.02 - a * 0.1, cos(c.t * 27) * jit); RX(-g * 0.35 + a * 0.35);
      for (let i = 0; i < 4; i++) { const sx = i & 1 ? 1 : -1, fr = i < 2, ph = i === 0 || i === 3 ? 0 : PI; push(); T(sx * 0.16, 0.34, fr ? -0.12 : 0.12); RZ(sx * 0.35); RX(sin(w + ph) * 0.9 * g + (fr ? a * 1.6 : 0)); B(0, -0.13, 0, 0.055, 0.3, 0.055, body); T(0, -0.26, 0); RZ(-sx * 0.55); B(0, -0.05, 0, 0.04, 0.16, 0.04, K.gloB); B(0, -0.12, -0.04, 0.09, 0.03, 0.12, K.gloC, 0.3); pop(); }
      B(0, 0.4, 0, 0.38 + a * 0.08, 0.36, 0.36, body, e); B(0, 0.27, 0.02, 0.28, 0.14, 0.28, K.gloB, e); B(0, 0.6, 0.02, 0.28, 0.14, 0.26, K.gloB, e); B(0, 0.7, 0.05, 0.18, 0.12, 0.17, body, e);
      push(); T(0, 0.75, 0.06); for (let i = 0; i < 4; i++) { RX(-0.45 + sin(c.t * 4 - i) * 0.14 * (1 - f) + f * 0.3); RZ(c.tail * 0.4 + sin(c.t * 3 - i) * 0.12 * (1 - f)); B(0, 0.05, 0, 0.13 - i * 0.028, 0.13, 0.12 - i * 0.026, i > 2 ? K.violet : K.gloC, 0.1 + i * 0.22); T(0, 0.1, 0); } pop(); // smoke wisp
      const es = (0.13 + a * 0.06) * (f > 0.5 ? 0.35 : c.eye); for (let s = -1; s <= 1; s += 2) { B(s * 0.095, 0.45, -0.19, 0.13 + a * 0.03, es, 0.03, a > 0.2 ? K.coral : K.moon, 1.1); if (f < 0.5) B(s * 0.095 + c.headYaw * -0.03, 0.45, -0.208, 0.035, es * 0.7, 0.01, K.ink); }
      if (a > 0.05) { B(0, 0.31, -0.19, 0.22, 0.12 * a, 0.03, K.violet, 0.6); for (let i = 0; i < 4; i++) B(-0.08 + i * 0.053, 0.31 + (i & 1 ? 0.03 : -0.03) * a, -0.205, 0.03, 0.05 * a, 0.02, K.white, 0.4); }
      pop();
    },

    thornmaw(c) {
      const up = c.open, sh = c.st === 'rumble' ? sin(c.t * 60) * 0.05 : 0, breathe = sin(c.t * 1.4) * 0.03;
      for (let i = 0; i < 9; i++) {                                                    // the innocent flower patch
        const a = i * 2.4, r = 0.25 + (i % 4) * 0.22 + up * 0.35, h = 0.22 + HASH[i + 9] * 0.2 + breathe; push(); T(cos(a) * r + sh, 0, sin(a) * r); RZ(-cos(a) * up * 0.8 + sin(c.t * 1.1 + i) * 0.06); RX(sin(a) * up * 0.8); B(0, h / 2, 0, 0.04, h, 0.04, K.vine2);
        B(0, h, 0, 0.2, 0.05, 0.09, i % 3 ? K.petal : K.violet, 0.2); B(0, h, 0, 0.09, 0.055, 0.2, i % 3 ? K.petal2 : K.violet, 0.2); B(0, h + 0.03, 0, 0.07, 0.06, 0.07, K.pollen, 0.8); if (i & 1) BR(0.07, h * 0.4, 0, 0, a, 0.5, 0.16, 0.03, 0.07, K.vine2); pop();
      }
      if (up < 0.02) return;
      const lean = c.act; push(); SC(up, up, up);
      for (let i = 0; i < 5; i++) { push(); RY(i * TAU / 5); T(0, 0.08, -0.35); RX(0.1); B(0, 0, -0.3, 0.2, 0.12, 0.8, K.vine); B(0, 0.1, -0.35, 0.06, 0.16, 0.06, K.thorn); B(0, 0.02, -0.72, 0.13, 0.08, 0.2, K.vine2); pop(); }
      for (let i = 0; i < 5; i++) { RX(-lean * 0.24 + sin(c.t * 2 - i * 0.6) * 0.04); RZ(sin(c.t * 1.6 - i * 0.5) * 0.05); const s = 0.42 - i * 0.035, len = 0.26 + max(0, lean) * 0.3; B(0, len / 2, 0, s, len * 1.12, s, i & 1 ? K.vine : K.vine2); B(s * 0.55, len / 2, 0, 0.14, 0.06, 0.06, K.thorn); B(-s * 0.55, len * 0.3, 0, 0.14, 0.06, 0.06, K.thorn); T(0, len, 0); }
      RX(-0.1 + lean * 0.75); const jaw = 0.35 + (lean < 0 ? -lean * 0.6 : 0) - max(0, lean) * 0.3 + sin(c.t * 3) * 0.05; // maw keeps facing forward as the stalk bends
      for (let k = 0; k < 2; k++) { push(); T(0, 0.12, 0.12); RX(k ? -jaw : jaw); const y = k ? -0.1 : 0.12; B(0, y, -0.34, 0.66, 0.2, 0.74, K.vine2); B(0, y + (k ? 0.09 : -0.09), -0.34, 0.54, 0.05, 0.62, K.gum, 0.35); for (let i = 0; i < 5; i++) B(-0.24 + i * 0.12, y + (k ? 0.17 : -0.17), -0.68 + abs(i - 2) * 0.05, 0.05, 0.18, 0.05, K.thorn); for (let s = -1; s <= 1; s += 2) B(s * 0.29, y + (k ? 0.15 : -0.15), -0.34, 0.05, 0.14, 0.05, K.thorn); if (!k) { B(0.17, y + 0.12, -0.36, 0.09, 0.06, 0.12, K.pollen, 1); B(-0.17, y + 0.12, -0.36, 0.09, 0.06, 0.12, K.pollen, 1); } pop(); }
      for (let i = 0; i < 7; i++) { push(); T(0, 0.1, 0.14); RZ(i * TAU / 7); RX(-0.35 + sin(c.t * 2 + i) * 0.05); B(0, 0.42, 0, 0.3, 0.5, 0.06, i & 1 ? K.petal : K.petal2, 0.18); B(0, 0.62, -0.01, 0.12, 0.14, 0.05, K.gum, 0.3); pop(); }
      pop();
    },

    lantern_widow(c) {
      const by = 1.25 + sin(c.t * 1.8) * 0.05 + c.act * 0.35 - (c.dead ? smooth(c.deadT / 0.4) * 0.9 : 0), lampE = 0.85 + sin(c.t * 7) * 0.08 + c.glow * 0.8;
      push(); T(0, by, 0); RX(c.act * 0.6);
      B(0, 0, -0.12, 0.5, 0.32, 0.6, K.widA); B(0, 0.13, -0.1, 0.34, 0.12, 0.42, K.widB);
      push(); T(0, 0.1, 0.28); RX(-0.3 + sin(c.t * 1.3) * 0.05); RY(c.tail * 0.3); B(0, 0.1, 0.42, 0.72, 0.56, 0.85, K.widA); B(0, 0.36, 0.42, 0.46, 0.14, 0.62, K.widB); B(0, 0.08, 0.88, 0.4, 0.34, 0.16, K.widB); for (let i = 0; i < 3; i++) { B(0, 0.44, 0.2 + i * 0.2, 0.3 - i * 0.07, 0.03, 0.07, K.lamp, 0.65); B(0.37, 0.12, 0.2 + i * 0.22, 0.02, 0.16, 0.07, K.widC, 0.3); B(-0.37, 0.12, 0.2 + i * 0.22, 0.02, 0.16, 0.07, K.widC, 0.3); } pop();
      push(); T(0, -0.02, -0.44); RY(c.headYaw * 0.4); RX(c.headPitch * 0.3); B(0, 0, -0.1, 0.36, 0.28, 0.26, K.widB); for (let i = 0; i < 6; i++) B((i & 1 ? 1 : -1) * (0.05 + (i >> 1) * 0.055), 0.08 + (i >> 1) * 0.02, -0.235 + (i >> 1) * 0.02, 0.055, 0.055 * c.eye, 0.03, K.red, 1);
      for (let s = -1; s <= 1; s += 2) BR(s * 0.1, -0.18, -0.2, 0.25 + c.act * 0.7, 0, s * 0.12, 0.07, 0.24, 0.07, K.bone);
      T(0, 0.12, -0.05); let bend = 0; for (let i = 0; i < 4; i++) { const r = i ? -0.42 : -0.1; bend += r; RX(r); B(0, 0.11, 0, 0.045, 0.24, 0.045, K.widC); T(0, 0.22, 0); } // lure stalk arcs forward
      RX(-bend - c.act * 0.6); RZ(sin(c.t * 2.1) * 0.12); B(0, -0.12, 0, 0.03, 0.18, 0.03, K.widC); B(0, -0.32, 0, 0.17, 0.22, 0.17, K.lamp, lampE); B(0, -0.32, 0, 0.1, 0.27, 0.1, K.white, lampE); B(0, -0.2, 0, 0.23, 0.04, 0.23, K.widA); B(0, -0.45, 0, 0.21, 0.04, 0.21, K.widA); pop();
      pop();
    },

    shardback(c) {
      const ball = c.act, w = c.walk, g = c.gait * (1 - ball), stun = c.st === 'stun', sh = c.st === 'curl' ? sin(c.t * 50) * 0.03 : 0, glow = 0.55 + sin(c.t * 2) * 0.15 + (c.st === 'curl' ? 0.5 : 0);
      if (ball > 0.5) {
        push(); T(sh, 0.62, 0); RX(c.st === 'roll' ? -c.stT * 17 : -ball * 0.8);
        for (let i = 0; i < 8; i++) { push(); RX(i * PI / 4); B(0, 0.42, 0, 0.86 - (i & 1) * 0.1, 0.24, 0.46, i & 1 ? K.shaA : K.shaB); B(0, 0.56, 0, 0.2, 0.26, 0.2, K.shaC, glow); B(0.3, 0.5, 0.05, 0.12, 0.2, 0.12, K.crysB, glow); B(-0.3, 0.5, -0.05, 0.12, 0.2, 0.12, K.crysB, glow); pop(); }
        B(0, 0, 0, 0.8, 0.66, 0.66, K.shaA); B(0, 0, 0, 0.94, 0.3, 0.3, K.shaD); pop(); return;
      }
      push(); T(0, 0.05 + sin(w * 2) * 0.02 * g, 0); if (stun) { RZ(sin(c.t * 9) * 0.05); RX(sin(c.t * 7) * 0.04); }
      for (let i = 0; i < 6; i++) { const sx = i & 1 ? 1 : -1, ph = ((i >> 1) + (i & 1)) & 1 ? 0 : PI; push(); T(sx * 0.42, 0.36, -0.42 + (i >> 1) * 0.42); RZ(sx * (stun ? 0.4 : 0.15)); RX(sin(w + ph) * 0.5 * g); B(0, -0.15, 0, 0.16, 0.34, 0.18, K.shaD); B(0, -0.32, -0.04, 0.19, 0.08, 0.24, K.shaA); pop(); }
      B(0, 0.42, 0, 0.8, 0.28, 1.25, K.shaD);
      for (let i = 0; i < 4; i++) {                                                    // overlapping plates that flex
        const z = -0.45 + i * 0.32, h = i === 0 ? 0.66 : i === 1 ? 0.78 : i === 2 ? 0.74 : 0.58, wd = i === 0 ? 0.92 : i === 1 ? 1.12 : i === 2 ? 1.06 : 0.8; push(); T(0, h, z); RX(0.12 - i * 0.09 + sin(c.t * 1.6 + i) * 0.02); B(0, 0, 0, wd, 0.34, 0.4, i & 1 ? K.shaA : K.shaB); B(0, 0.18, 0, wd * 0.66, 0.1, 0.36, K.shaB); B(0, -0.12, 0.19, wd * 1.04, 0.1, 0.06, K.shaD);
        BR(0, 0.36, 0, 0.35, 0, 0, 0.15, 0.42 - i * 0.05, 0.15, K.shaC, glow); BR(wd * 0.3, 0.26, 0.02, 0.3, 0, -0.45, 0.11, 0.3, 0.11, K.crysB, glow); BR(-wd * 0.3, 0.26, -0.03, 0.3, 0, 0.45, 0.11, 0.28, 0.11, K.crysB, glow); pop();
      }
      push(); T(0, 0.42, -0.72); RY(c.headYaw * 0.6 + (stun ? sin(c.t * 5) * 0.3 : 0)); RX(stun ? -0.35 : c.headPitch * 0.3); B(0, 0, -0.1, 0.44, 0.32, 0.36, K.shaD); B(0, 0.14, -0.1, 0.5, 0.12, 0.4, K.shaA); B(0, -0.06, -0.33, 0.28, 0.17, 0.16, K.shaD); BR(0, 0.22, -0.26, -0.5, 0, 0, 0.09, 0.26, 0.09, K.shaC, glow);
      eyes(c, 0.2, 0.03, -0.2, 0.09, stun ? K.white : K.amber, 0.9); if (stun) for (let i = 0; i < 4; i++) { const a = c.t * 4 + i * PI / 2; B(cos(a) * 0.42, 0.5, sin(a) * 0.42 - 0.1, 0.09, 0.09, 0.09, K.pollen, 1); } pop();
      push(); T(0, 0.42, 0.62); RY(c.tail * 0.6); B(0, 0, 0.14, 0.3, 0.2, 0.32, K.shaA); B(0, 0.02, 0.36, 0.16, 0.13, 0.2, K.shaC, glow); pop(); pop();
    },

    mirewisp(c) {
      const fade = 1 - c.puff, a = c.act, e = 0.7 + sin(c.t * 5) * 0.15; if (fade < 0.03) return;
      push(); T(0, 0.35, 0); SC(fade, 2 - fade, fade); RX(-0.1 - clamp(hypot(c.vx, c.vz) * 0.06, 0, 0.3));
      for (let i = 0; i < 7; i++) { const an = i * TAU / 7; push(); T(cos(an) * 0.16, 0.72, sin(an) * 0.16); RZ(cos(an) * 0.35); RX(-sin(an) * 0.35); for (let k = 0; k < 4; k++) { RX(sin(c.t * 2.2 - k * 0.8 + i) * 0.15); RZ(cos(c.t * 1.9 - k * 0.7 + i * 2) * 0.15); B(0, -0.13, 0, 0.17 - k * 0.032, 0.29, 0.06, k & 1 ? K.mirB : K.mirA, k === 3 ? 0.4 : 0); T(0, -0.26, 0); } pop(); } // trailing reeds
      B(0, 0.62, 0, 0.24, 0.3, 0.24, K.mirC, e); B(0, 0.62, 0, 0.13, 0.36, 0.13, K.white, e);
      push(); T(0, 0.98, 0); RY(c.headYaw * 0.3); RX(c.headPitch * 0.4 + sin(c.t * 1.4) * 0.05); B(0, 0.04, -0.02, 0.36, 0.34, 0.3, K.bone); B(0, -0.16, -0.06, 0.24, 0.14, 0.2, K.bone); B(0, 0.24, 0.03, 0.42, 0.12, 0.38, K.mirA); B(0, 0.1, 0.17, 0.44, 0.4, 0.1, K.mirB);
      for (let s = -1; s <= 1; s += 2) { B(s * 0.095, 0.03, -0.175, 0.12, 0.13, 0.02, K.ink); B(s * 0.095, 0.03, -0.19, 0.06, 0.07 * c.eye, 0.02, K.mirC, 1.2); BR(s * 0.2, 0.42, 0.05, 0.3, 0, -s * 0.5 + sin(c.t * 2 + s) * 0.08, 0.05, 0.42, 0.05, K.mirB); B(s * 0.31, 0.62, 0.11, 0.09, 0.14, 0.09, K.shell2); push(); T(s * 0.26, -0.3, 0); RZ(s * (0.5 + a * 0.6)); RX(0.5 + a * 1.6 + sin(c.t * 2 + s) * 0.15); B(0, -0.18, 0, 0.06, 0.4, 0.06, K.mirB); T(0, -0.36, 0); RX(0.5); B(0, -0.12, 0, 0.05, 0.28, 0.05, K.mirB); B(0, -0.27, 0, 0.13, 0.08, 0.1, K.bone); pop(); }
      B(0, -0.17, -0.165, 0.12, 0.03, 0.02, K.ink); if (a > 0.02) B(0, 0.75, -0.1, 0.42 * a, 0.42 * a, 0.42 * a, K.mirC, 1.2); pop();
      for (let i = 0; i < 3; i++) { const an = c.t * 2 + i * TAU / 3; B(cos(an) * 0.55, 0.6 + sin(c.t * 3 + i) * 0.15, sin(an) * 0.55, 0.09, 0.09, 0.09, K.mirC, 1); }
      pop();
    },

    screechwing(c) {
      const dive = c.st === 'dive', sc = c.st === 'screech', fl = dive ? -0.75 : sin(c.t * (sc ? 26 : 15)) * 0.7;
      push(); T(0, 0.32 - (dive ? 0 : sin(c.t * 15) * 0.05), 0); RX(dive ? -0.75 : sc ? 0.5 : 0.15); RZ(c.bank * 1.2 + (dive ? c.stT * 12 : 0));
      B(0, 0, 0, 0.32, 0.3, 0.5, K.batA); B(0, 0.1, 0.02, 0.24, 0.16, 0.42, K.batB); B(0, -0.1, -0.05, 0.24, 0.14, 0.34, K.batC); for (let i = 0; i < 4; i++) B(0, 0.2, -0.12 + i * 0.12, 0.05, 0.12, 0.06, K.red, 0.5);
      push(); T(0, 0.06, -0.3); RY(c.headYaw * 0.4); B(0, 0.02, -0.06, 0.28, 0.25, 0.24, K.batA); B(0, 0, -0.24, 0.1, 0.09, 0.24, K.bone); B(0, 0.01, -0.4, 0.055, 0.055, 0.16, K.bone); BR(0, -0.09 - c.act * 0.04, -0.2, -c.act * 0.55, 0, 0, 0.09, 0.05, 0.26, K.bone); if (c.act > 0.1) B(0, -0.03, -0.16, 0.12, 0.08 * c.act, 0.1, K.red, 1);
      eyes(c, 0.13, 0.05, -0.12, 0.09 + c.act * 0.04, K.red, 1.1, false); for (let s = -1; s <= 1; s += 2) { BR(s * 0.11, 0.24, 0.02, -0.45, 0, -s * 0.3, 0.09, 0.32, 0.06, K.batB); BR(s * 0.05, 0.2, 0.02, -0.6, 0, -s * 0.1, 0.05, 0.2, 0.05, K.batC); } pop();
      for (let s = -1; s <= 1; s += 2) for (let k = 0; k < 2; k++) {                   // two pairs of wings beating out of phase
        push(); T(s * 0.14, 0.08 - k * 0.04, k ? 0.16 : -0.1); RY(s * (k ? -0.5 : 0.1)); RZ(s * (k ? -fl * 0.8 + 0.1 : fl)); const l = k ? 0.34 : 0.46;
        B(s * l / 2, 0, 0, l, 0.05, 0.09, K.batB); B(s * l / 2, -0.01, 0.15, l, 0.025, 0.28, K.batC, 0.12); T(s * l, 0, 0); RZ(s * fl * 0.6); B(s * l / 2, 0, 0.01, l, 0.04, 0.07, K.batB); B(s * l * 0.42, -0.01, 0.12, l * 0.84, 0.02, 0.22, K.batC, 0.12); B(s * l, 0, -0.04, 0.08, 0.05, 0.12, K.bone); pop();
      }
      push(); T(0, 0, 0.26); for (let i = 0; i < 3; i++) { RX(sin(c.t * 6 - i) * 0.15); RY(c.tail * 0.3); B(0, 0, 0.1, 0.08 - i * 0.015, 0.06, 0.22, K.batA); T(0, 0, 0.2); } B(0, 0, 0.05, 0.22, 0.03, 0.14, K.red, 0.4); pop(); pop();
    },

    cinderhulk(c) {
      const w = c.walk, g = c.gait, a = c.act, sleep = c.awake ? 0 : 1, stoop = c.open, e = c.awake ? 0.95 + sin(c.t * 4) * 0.15 : 0.3 + sin(c.t) * 0.12, br = sin(c.t * 1.5) * 0.04, sag = stoop * 0.25 + sleep * 0.4;
      for (let s = -1; s <= 1; s += 2) { const ph = s > 0 ? 0 : PI; push(); T(s * 0.72, 1.35 - sag + max(0, cos(w + ph)) * 0.18 * g, 0.1); RX(sin(w + ph) * 0.45 * g); B(0, -0.3 + sag * 0.3, 0, 0.72, 0.8, 0.78, K.basB); B(0, -0.3, -0.38, 0.3, 0.5, 0.05, K.lava, e); B(0, -0.95 + sag * 0.9, -0.02, 0.86, 0.66, 0.95, K.basA); B(0.22, -1.2 + sag, -0.48, 0.28, 0.24, 0.2, K.basC); B(-0.22, -1.2 + sag, -0.48, 0.28, 0.24, 0.2, K.basC); pop(); }
      push(); T(0, 1.5 - stoop * 0.35 - sleep * 0.5 + br, 0.1); RX(-stoop * 0.4 - sleep * 0.4 + max(0, a) * 0.22 + min(0, a) * 0.5); RZ(sin(w) * 0.06 * g); B(0, 0.1, 0, 1.3, 0.6, 0.95, K.basA); B(0, 0.12, -0.46, 0.9, 0.12, 0.06, K.lava, e);
      T(0, 0.4, 0); B(0, 0.62, 0, 2.1, 1.15, 1.3, K.basB); B(0, 1.15, 0.12, 2.4, 0.5, 1.25, K.basA); B(0, 0.98, 0.66, 1.7, 0.9, 0.3, K.basC); B(0.72, 0.45, -0.62, 0.55, 0.75, 0.2, K.basC); B(-0.72, 0.45, -0.62, 0.55, 0.75, 0.2, K.basC);
      const cs = 0.5 + stoop * 0.34 + sin(c.t * 6) * 0.04; BR(0, 0.55, -0.64 - stoop * 0.1, 0, 0, PI / 4, cs, cs, 0.24, K.lava, e + 0.2); BR(0, 0.55, -0.72 - stoop * 0.12, 0, 0, c.t, cs * 0.55, cs * 0.55, 0.2, K.lavaHot, e + 0.4); // core
      for (let i = 0; i < 5; i++) { B(-0.8 + i * 0.4, 1.0 - (i & 1) * 0.12, -0.655, 0.07, 0.34, 0.05, K.lava, e); BR(-0.75 + i * 0.37, 1.55 + (i & 1) * 0.12, 0.42, 0.4, 0, (i - 2) * -0.15, 0.24, 0.6, 0.24, i & 1 ? K.basC : K.basA); B(-0.75 + i * 0.37, 1.8 + (i & 1) * 0.14, 0.55, 0.12, 0.24, 0.12, K.lavaHot, e); }
      push(); T(0, 1.3, -0.62); RY(c.headYaw * 0.6); RX(c.headPitch * 0.4 + sleep * -0.3); B(0, 0.12, -0.12, 0.7, 0.55, 0.55, K.basC); B(0, 0.38, -0.12, 0.8, 0.16, 0.64, K.basA); B(0, -0.12, -0.26, 0.56, 0.22, 0.36, K.basA); B(0, -0.01, -0.42, 0.44, 0.06, 0.05, K.lava, e); for (let s = -1; s <= 1; s += 2) { B(s * 0.18, 0.18, -0.41, 0.17, 0.1 * (sleep ? 0.15 : c.eye), 0.04, K.lavaHot, 1.3); BR(s * 0.42, 0.42, -0.05, 0.3, 0, -s * 0.5, 0.18, 0.42, 0.18, K.basB); } pop();
      for (let s = -1; s <= 1; s += 2) {                                               // both fists for a slam, right hand for a throw
        const raise = c.st === 'throw' ? (s > 0 ? max(0, a) : 0) : max(0, a), swing = sin(w + (s > 0 ? PI : 0)) * 0.4 * g; push(); T(s * 1.3, 1.1, 0); RX(raise * 2.7 + swing + (a < 0 ? 0.9 : 0.12)); RZ(s * (0.14 - raise * 0.1)); B(0, 0.02, 0, 0.75, 0.72, 0.8, K.basC); B(0, 0.42, 0, 0.3, 0.3, 0.3, K.lava, e * 0.8); B(0, -0.6, 0, 0.52, 0.8, 0.56, K.basB); B(s * 0.27, -0.6, 0, 0.05, 0.55, 0.2, K.lava, e); T(0, -1, 0); RX(0.35 + raise * 0.3); B(0, -0.12, 0, 0.42, 0.3, 0.42, K.lava, e); B(0, -0.58, 0, 0.82, 0.86, 0.86, K.basA); B(0, -0.98, -0.06, 0.9, 0.34, 0.96, K.basC); B(0, -0.72, -0.44, 0.62, 0.1, 0.05, K.lava, e + raise * 0.4); if (c.st === 'throw' && s > 0 && a > 0.2) { B(0, -1.42, 0, 0.9 * a, 0.8 * a, 0.9 * a, K.basB); B(0, -1.42, 0, 0.95 * a, 0.2, 0.95 * a, K.lava, 1); } pop();
      }
      pop();
    },

    frostwail(c) {
      const a = c.act, op = c.open, low = c.exposed ? 1 : 0, e = c.awake ? 0.8 + sin(c.t * 3) * 0.15 : 0.35; push(); T(0, 0.1, 0); RX(-clamp(hypot(c.vx, c.vz) * 0.05, 0, 0.25) - low * 0.35);
      for (let r = 0; r < 3; r++) for (let i = 0; i < 7; i++) { const an = i * TAU / 7 + r * 0.45 + sin(c.t * 0.7) * 0.2, rad = 0.62 - r * 0.13; push(); T(cos(an) * rad, 0.75 + r * 0.48, sin(an) * rad); RY(-an); RZ(0.22 + sin(c.t * 2 + i + r * 2) * 0.09); B(0, -0.15, 0, 0.09, 0.78 - r * 0.1, 0.3, (i + r) % 3 === 0 ? K.iceB : (i + r) % 3 === 1 ? K.iceA : K.iceC, 0.12); if (r === 0) B(0, -0.62, 0, 0.05, 0.26, 0.12, K.iceGlow, 0.6); pop(); } // tattered ice robe
      B(0, 1.1, 0, 0.3, 1.2, 0.3, K.iceC, 0.3); B(0, 1.95, 0, 0.8, 0.42, 0.46, K.iceA); B(0, 1.75, -0.18, 0.34, 0.36, 0.2, K.iceGlow, e);
      for (let s = -1; s <= 1; s += 2) { for (let i = 0; i < 3; i++) BR(s * (0.42 + i * 0.13), 2.2 + i * 0.03, 0.06, 0, 0, -s * (0.35 + i * 0.3), 0.12, 0.5 - i * 0.07, 0.14, i & 1 ? K.iceA : K.iceB, 0.2); push(); T(s * 0.5, 2.0, 0); RZ(s * (0.35 + a * 1.1 + sin(c.t * 1.3 + s) * 0.08)); RX(0.35 + op * 0.9 + a * 0.5); B(0, -0.32, 0, 0.14, 0.66, 0.15, K.iceA); T(0, -0.62, 0); RX(0.5 - a * 0.3); RZ(s * -0.3 * (1 - a)); B(0, -0.32, 0, 0.11, 0.66, 0.11, K.iceC); T(0, -0.66, 0); for (let i = -1; i <= 1; i++) BR(i * 0.07, -0.2, 0, 0.2, 0, i * 0.2, 0.05, 0.44, 0.05, K.iceB, 0.45); pop(); }
      push(); T(0, 2.28, -0.05); RY(c.headYaw * 0.4); RX(c.headPitch * 0.4 + op * 0.12 - low * 0.35); B(0, 0.2, 0.04, 0.46, 0.5, 0.42, K.iceC); B(0, 0.24, -0.16, 0.42, 0.5, 0.1, K.iceB, 0.1); B(0, 0.08 - op * 0.1, -0.215, 0.2, 0.07 + op * 0.24, 0.03, op > 0.2 ? K.iceGlow : K.ink, op); BR(0, -0.12 - op * 0.12, -0.13, 0, 0, PI / 4, 0.18, 0.18, 0.09, K.iceA);
      for (let s = -1; s <= 1; s += 2) { BR(s * 0.11, 0.3, -0.215, 0, 0, s * 0.35, 0.13, 0.08 * c.eye, 0.03, K.iceGlow, 1.3); B(s * 0.13, 0.16, -0.215, 0.03, 0.2, 0.02, K.iceGlow, 0.5); }
      for (let i = 0; i < 7; i++) { const an = (i - 3) * 0.38; BR(sin(an) * 0.26, 0.54 + cos(an) * 0.1, 0.02, 0.12, 0, -an * 0.9, 0.08, 0.36 + (i === 3 ? 0.3 : (i & 1) * 0.14), 0.09, i & 1 ? K.iceB : K.iceGlow, 0.5); } pop();
      for (let i = 0; i < 5; i++) { const an = c.t * 1.2 + i * TAU / 5; BR(cos(an) * 1.15, 1.4 + sin(c.t * 1.7 + i * 2) * 0.35, sin(an) * 1.15, 0.4, an, c.t, 0.12, 0.34, 0.12, K.iceB, 0.5); } pop();
    },

    thornqueen(c) {
      const o = c.open, a = c.act, sink = c.puff; if (sink > 0.98) return;
      push(); T(0, -sink * 5, 0);
      for (let i = 0; i < 9; i++) { push(); RY(i * TAU / 9); T(0, 0.55, -0.5); RX(-0.35 + sin(c.t * 1.2 + i) * 0.04); B(0, 0, -0.35, 0.3, 0.3, 1.1, i & 1 ? K.quB : K.quA); B(0, 0.22, -0.4, 0.08, 0.26, 0.08, K.thorn); T(0, 0, -0.85); RX(0.28); B(0, -0.05, -0.35, 0.2, 0.2, 0.8, K.quB); pop(); } // root skirt
      for (let i = 0; i < 4; i++) { const s = 1.25 - i * 0.22; BR(0, 0.6 + i * 0.45, 0, 0, i * 0.5 + sin(c.t * 0.6) * 0.05, 0, s, 0.52, s, i & 1 ? K.quB : K.quA); if (i < 3) for (let k = 0; k < 4; k++) { const an = k * PI / 2 + i; B(cos(an) * s * 0.56, 0.62 + i * 0.45, sin(an) * s * 0.56, 0.12, 0.2, 0.12, K.petal, 0.35); } }
      T(0, 2.35, 0); RX(sin(c.t * 0.9) * 0.03 - (c.st === 'roots' ? a * 0.35 : 0)); RZ(sin(c.t * 0.7) * 0.04); RY(c.st === 'sweep' ? a * 0.9 : 0);
      B(0, 0.35, 0, 0.62, 0.8, 0.46, K.quA); B(0, 0.72, 0, 0.9, 0.36, 0.5, K.vine2); B(0, 0.5, -0.24, 0.3, 0.34, 0.1, o > 0.3 ? K.pollen : K.quC, 0.3 + o);
      for (let i = 0; i < 10; i++) { const inner = i & 1; push(); T(0, 0.92, 0.12); RY(i * TAU / 10 + 0.31); RX(-(0.12 + o * (inner ? 0.75 : 1.15)) + sin(c.t * 1.5 + i) * 0.03); T(0, 0, -0.42 - o * 0.1); B(0, 0.5, 0, 0.42, 0.95 - inner * 0.2, 0.08, inner ? K.petal2 : K.petal, 0.15 + o * 0.4); B(0, 0.98 - inner * 0.18, -0.01, 0.24, 0.28, 0.07, K.quC, 0.2 + o * 0.4); B(0, 0.45, 0.05, 0.08, 0.7, 0.03, K.pollen, 0.25 + o * 0.6); pop(); } // great petals: a collar when shut, a bloom when open
      for (let s = -1; s <= 1; s += 2) { const sweep = c.st === 'sweep', down = c.st === 'roots', call = c.st === 'call'; push(); T(s * 0.5, 0.78, 0); RZ(s * (0.5 + (call ? a * 1.6 : 0) + (sweep ? abs(a) * 0.8 : 0) + o * 0.5 + sin(c.t * 1.1 + s) * 0.06)); RX(0.25 + (down ? a * 0.9 : 0)); B(0, -0.4, 0, 0.2, 0.85, 0.22, K.quA); B(s * 0.13, -0.35, 0, 0.16, 0.07, 0.07, K.thorn); B(0, -0.62, -0.13, 0.07, 0.07, 0.18, K.thorn); T(0, -0.8, 0); RX(0.55 - (down ? a * 0.5 : 0)); B(0, -0.42, 0, 0.16, 0.88, 0.17, K.vine2); B(s * 0.12, -0.3, 0, 0.16, 0.06, 0.06, K.thorn); T(0, -0.85, 0); for (let i = -1; i <= 1; i++) BR(i * 0.11, -0.25, -0.03, 0.25, 0, i * 0.28, 0.07, 0.56, 0.08, K.thorn); pop(); }
      push(); T(0, 1.05 + 0.25, -0.12); RY(c.headYaw * 0.5); RX(c.headPitch * 0.4); B(0, 0.28, 0, 0.42, 0.52, 0.4, K.quA); B(0, 0.28, -0.18, 0.36, 0.46, 0.1, K.bone); B(0, 0.1, -0.235, 0.18, 0.04, 0.02, K.quC, 0.5); B(0, 0.46, -0.235, 0.08, 0.1, 0.03, K.petal, 0.9); for (let s = -1; s <= 1; s += 2) { BR(s * 0.1, 0.32, -0.235, 0, 0, s * 0.3, 0.12, 0.07 * c.eye, 0.03, K.pollen, 1.3); B(s * 0.12, 0.2, -0.235, 0.025, 0.12, 0.02, K.quC, 0.4); }
      for (let i = 0; i < 7; i++) { const an = (i - 3) * 0.4; BR(sin(an) * 0.24, 0.62 + cos(an) * 0.08, 0, 0.1, 0, -an, 0.07, 0.34 + (i & 1 ? 0 : 0.2), 0.07, i & 1 ? K.thorn : K.quC, i & 1 ? 0 : 0.35); } pop();
      pop();
    },

    hoverling(c) {
      const v = clamp(hypot(c.vx, c.vz) * 0.08, 0, 0.4), f = sin(c.t * 7) * 0.35, e = 0.8 + sin(c.t * 3) * 0.12 + c.act * 0.5, lit = c.tamed ? 1.3 : 0.8, look = c.headYaw * 0.06, lookY = c.headPitch * 0.05;
      push(); T(0, 0.3 + sin(c.t * 2.3) * 0.02, 0); RX(-v); RZ(-c.bank * 0.6);
      B(0, 0, 0, 0.36, 0.3, 0.32, K.pearl); B(0, 0, 0.01, 0.42, 0.2, 0.28, K.pearl2); B(0, 0.02, 0.02, 0.27, 0.37, 0.26, K.pearl); B(0, 0.02, 0.15, 0.24, 0.22, 0.1, K.pearl2); B(0, 0.19, 0.02, 0.12, 0.04, 0.16, K.cyan, lit); // shell
      B(0, 0.01, -0.165, 0.25, 0.25, 0.03, K.ink); B(look, 0.01 + lookY, -0.182, 0.18, 0.18 * c.eye, 0.02, K.cyan, e); B(look * 1.3, 0.01 + lookY * 1.3, -0.194, 0.085, 0.1 * c.eye, 0.02, K.ink); B(look + 0.05, 0.06 + lookY, -0.205, 0.04, 0.04 * c.eye, 0.01, K.white, 1); // the one eye
      B(0, 0.15 - (1 - c.eye) * 0.08, -0.17, 0.27, 0.05, 0.05, K.pearl2);
      for (let s = -1; s <= 1; s += 2) {
        push(); T(s * 0.19, 0.02, 0.02); RZ(s * (0.15 + f)); RY(-s * 0.25); for (let i = 0; i < 3; i++) { B(s * 0.075, 0, 0.02 * i, 0.16, 0.025, 0.2 - i * 0.045, i & 1 ? K.fin2 : K.fin, 0.15 + i * 0.25); T(s * 0.14, 0, 0.02); RZ(s * f * 0.6); } pop(); // soft side fins
        push(); T(s * 0.09, 0.19, -0.02); RZ(-s * 0.35 + c.tail * 0.3); RX(0.3 + sin(c.t * 4 + s) * 0.08); B(0, 0.07, 0, 0.022, 0.15, 0.022, K.pearl2); B(0, 0.16, 0, 0.055, 0.055, 0.055, K.cyan, e); pop();
      }
      push(); T(0, 0.02, 0.19); RY(c.tail * 0.8 + sin(c.t * 5) * 0.2); B(0, 0.02, 0.09, 0.03, 0.16, 0.2, K.fin, 0.2); B(0, 0.04, 0.2, 0.025, 0.24, 0.12, K.fin2, 0.5); pop();
      push(); T(0, -0.19, 0); RY(c.t * 6); for (let i = 0; i < 4; i++) { RY(PI / 2); B(0.1, 0, 0, 0.1, 0.025, 0.06, K.cyan, lit); } B(0, 0.01, 0, 0.1, 0.05, 0.1, K.pearl2); pop();
      pop();
    },

    prismback(c) {
      const hide = c.puff, out1 = 1 - hide * 0.75, g = c.gait, cols = [K.crysP, K.crysB, K.jelC, K.pollen, K.coral, K.violet];
      for (let i = 0; i < 6; i++) { const z = (-0.55 + i * 0.24) * out1, w = 0.44 - abs(i - 2.2) * 0.05, y = 0.1 + max(0, sin(c.walk * 2 - i * 0.9)) * 0.04 * g; B(0, y, z, w, 0.2 - i * 0.008, 0.27, i & 1 ? K.slugA : K.slugB); B(0, 0.03, z, w + 0.1, 0.05, 0.24, K.slugC, 0.12); } // rippling foot
      push(); T(0, 0.2, -0.55 * out1); RY(c.headYaw * 0.5 * out1); RX(0.2 - c.headPitch * 0.3);
      const nk = 0.34 * out1 + 0.03; B(0, nk / 2, -0.05, 0.24, nk, 0.22, K.slugB); B(0, nk, -0.13, 0.28, 0.2 * out1 + 0.03, 0.28, K.slugA); B(0, nk - 0.06, -0.27, 0.18, 0.05, 0.04, K.slugC);
      for (let s = -1; s <= 1; s += 2) { push(); T(s * 0.09, nk + 0.08, -0.16); RZ(-s * (0.25 + sin(c.t * 1.3 + s) * 0.1)); RX(-0.15 + sin(c.t * 1.7) * 0.06); const st = 0.3 * out1 + 0.02; B(0, st / 2, 0, 0.05, st, 0.05, K.slugB); B(0, st, 0, 0.12, 0.12, 0.12, K.white, 0.25); B(0, st, -0.055, 0.06, 0.08 * c.eye, 0.03, K.ink); pop(); B(s * 0.12, nk - 0.03, -0.27, 0.03, 0.03, 0.12 * out1 + 0.01, K.slugC, 0.3); } pop();
      push(); T(0, 0.2 - hide * 0.14, 0.12); RX(sin(c.walk * 2) * 0.02 * g);                 // the stepped shell winds upward
      for (let i = 0; i < 6; i++) {
        const w = 0.86 - i * 0.125, y = 0.08 + i * 0.15, col = cols[i], e = 0.12 + max(0, sin(c.t * 1.8 - i * 0.9)) ** 3 * 0.8;
        push(); T(sin(i * 0.8) * 0.03, y, i * 0.02); RY(i * 0.26); B(0, 0, 0, w, 0.16, w, i & 1 ? K.crys2 : K.crys1, 0.05); B(0, 0.07, 0, w * 0.92, 0.04, w * 1.03, col, e); B(0, 0.07, 0, w * 1.03, 0.04, w * 0.92, col, e);
        if (i < 4) BR(w * 0.5, 0.02, 0, 0, 0.785, -0.6, 0.12, 0.2, 0.12, col, e); pop();
      }
      BR(0, 1.02, 0.12, 0.15, c.t * 0.5, 0, 0.13, 0.26, 0.13, K.white, 0.7); pop();
    },

    petalwing(c) {
      const sit = c.sitK, fl = sin(c.t * (c.riderId !== null ? 5 : 6.5)) * (1 - sit * 0.85), up = 0.25 + fl * 0.6 + sit * 0.8, v = clamp(hypot(c.vx, c.vz) * 0.03, 0, 0.3);
      push(); T(0, 0.36 - fl * 0.05, 0); RX(-v * 0.5); RZ(-c.bank * 0.7);
      B(0, 0, -0.1, 0.44, 0.38, 0.5, K.fuzzA); B(0, 0.08, -0.12, 0.52, 0.2, 0.42, K.fuzzB); B(0, 0.16, -0.36, 0.46, 0.2, 0.14, K.fuzzB); B(0, -0.12, -0.1, 0.3, 0.14, 0.4, K.fuzzB); // thorax and ruff
      push(); T(0, -0.02, 0.14); for (let i = 0; i < 4; i++) { RX(-0.1 + sin(c.t * 2 - i) * 0.05); RY(c.tail * 0.25); B(0, 0, 0.13, 0.36 - i * 0.06, 0.32 - i * 0.055, 0.26, i & 1 ? K.fuzzB : K.fuzzA); B(0, 0.15 - i * 0.03, 0.13, 0.2 - i * 0.03, 0.05, 0.12, K.pollen, 0.45); T(0, 0, 0.22); } pop();
      push(); T(0, 0.06, -0.42); RY(c.headYaw * 0.5); RX(c.headPitch * 0.4); B(0, 0, -0.13, 0.34, 0.3, 0.28, K.fuzzB); B(0, -0.09, -0.29, 0.14, 0.08, 0.08, K.horn); eyes(c, 0.16, 0.03, -0.19, 0.17, K.eyeP, 0.5);
      for (let s = -1; s <= 1; s += 2) { push(); T(s * 0.09, 0.14, -0.16); RZ(-s * 0.45); RX(-0.4 + sin(c.t * 2.6 + s) * 0.12); for (let i = 0; i < 3; i++) { B(0, 0.08, 0, 0.03, 0.18, 0.03, K.petal2); B(0, 0.09, 0, 0.17 - i * 0.045, 0.03, 0.04, K.petal2, 0.2); T(0, 0.15, 0); RX(-0.25); } B(0, 0.02, 0, 0.07, 0.07, 0.07, K.pollen, 0.9); pop(); } pop();
      for (let s = -1; s <= 1; s += 2) {
        push(); T(s * 0.2, 0.12, -0.14); RZ(s * up);
        for (let i = 0; i < 3; i++) { push(); RY(s * (0.5 - i * 0.42)); B(s * 0.62, 0, 0, 1.1, 0.045, 0.42, i & 1 ? K.petal2 : K.petal, 0.12); B(s * 1.16, 0.005, 0, 0.3, 0.04, 0.3, K.petal2, 0.2); B(s * 0.55, 0.03, 0, 0.85, 0.025, 0.08, K.blush, 0.3); B(s * 1.0, 0.03, 0, 0.13, 0.03, 0.13, K.pollen, 0.8); pop(); } // three overlapping petals
        pop();
        push(); T(s * 0.18, 0.02, 0.1); RZ(s * (up * 0.8 - 0.1)); for (let i = 0; i < 2; i++) { push(); RY(s * (-0.65 - i * 0.45)); B(s * 0.42, 0, 0, 0.72, 0.04, 0.36, i ? K.blush : K.petal2, 0.12); B(s * 0.72, 0.02, 0, 0.12, 0.03, 0.12, K.crysB, 0.8); pop(); } pop();
        for (let i = 0; i < 3; i++) BR(s * 0.14, -0.24, -0.26 + i * 0.17, 0.3 + sin(c.t * 3 + i) * 0.1, 0, s * 0.35, 0.05, 0.2, 0.05, K.horn);
      }
      if (c.tamed) { B(0, 0.24, -0.02, 0.4, 0.06, 0.34, K.cloth); B(0, 0.22, -0.02, 0.56, 0.05, 0.12, K.leather); }
      pop();
    },

    tidestrider(c) {
      const w = c.walk, g = c.gait, graze = c.dist > 8 && c.riderId === null && !c.captive ? smooth(sin(c.t * 0.32 + c.id) * 2 - 0.7) * (1 - g) : 0, sit = c.sitK;
      push(); T(0, c.bob - sit * 0.55 + sin(c.t * 1.2) * 0.015, 0); RZ(sin(w) * 0.03 * g);
      for (let i = 0; i < 4; i++) { const s = i & 1 ? 1 : -1, fr = i < 2, ph = i === 0 || i === 3 ? 0 : PI, a = sin(w + ph) * 0.5 * g; leg(s * 0.28, 1.05, fr ? -0.42 : 0.42, a - sit * 1.1, max(0, -cos(w + ph)) * 0.7 * g + sit * 2, 0.5, 0.52, 0.13, K.tideA, K.tideB, 0, K.tideC); push(); T(s * 0.28, 1.05, fr ? -0.42 : 0.42); RX(a - sit * 1.1); T(0, -0.5, 0); RX(max(0, -cos(w + ph)) * 0.7 * g + sit * 2); B(0, -0.52, -0.05, 0.36, 0.05, 0.44, K.tideC, 0.25); B(0, -0.5, -0.24, 0.24, 0.05, 0.14, K.tideC, 0.25); pop(); } // broad skimming pads
      B(0, 1.2, 0, 0.68, 0.5, 1.2, K.tideA); B(0, 1.28, 0.02, 0.56, 0.5, 1.02, K.tideB); B(0, 0.98, 0, 0.5, 0.16, 1.0, K.tideD); B(0, 1.2, -0.6, 0.48, 0.42, 0.22, K.tideA);
      for (let s = -1; s <= 1; s += 2) for (let i = 0; i < 4; i++) B(s * 0.345, 1.24 - (i & 1) * 0.12, -0.42 + i * 0.27, 0.02, 0.09, 0.13, K.aqua, 0.5 + sin(c.t * 2 - i) * 0.25);
      push(); T(0, 1.32, -0.6); let bend = 0; const n = 6;
      for (let i = 0; i < n; i++) { const r = lerp(i < 2 ? -0.5 : 0.2, i < 3 ? -0.75 : -0.12, graze) + (i === 0 ? -0.1 : 0) + sin(c.t * 1.1 - i * 0.5) * 0.02; bend += r; RX(r); RY(c.headYaw * 0.12 * (1 - graze)); const s = 0.28 - i * 0.025; B(0, 0.14, 0, s, 0.32, s, i & 1 ? K.tideB : K.tideA); B(0, 0.14, s * 0.52, 0.04, 0.2, 0.13, K.fin2, 0.35); B(0, 0.14, -s * 0.5, s * 0.6, 0.26, 0.03, K.tideD); T(0, 0.27, 0); }
      RX(-bend - graze * 0.7); RY(c.headYaw * 0.4); RX(c.headPitch * 0.4 * (1 - graze)); B(0, 0.06, -0.12, 0.25, 0.24, 0.36, K.tideA); B(0, 0.0, -0.38, 0.22, 0.13, 0.22, K.tideD); B(0, -0.06, -0.36, 0.24, 0.05, 0.22, K.tideC); eyes(c, 0.125, 0.09, -0.2, 0.1, K.amber, 0.7);
      for (let s = -1; s <= 1; s += 2) { push(); T(s * 0.13, 0.14, 0.02); RZ(-s * 0.9); RX(-0.4 + sin(c.t * 2 + s) * 0.1); for (let i = 0; i < 3; i++) BR(0, 0.12, i * 0.05, i * -0.5, 0, 0, 0.03, 0.26 - i * 0.04, 0.09, i & 1 ? K.fin : K.fin2, 0.4); pop(); } pop(); // frilled ears
      for (let i = 0; i < 4; i++) BR(0, 1.6 - i * 0.02, 0.2 + i * 0.12, 0.5, 0, 0, 0.04, 0.26 - i * 0.03, 0.14, i & 1 ? K.fin : K.fin2, 0.3);
      push(); T(0, 1.25, 0.6); for (let i = 0; i < 4; i++) { RX(0.12); RY(c.tail * 0.3 + sin(c.t * 1.5 - i) * 0.1); B(0, 0, 0.13, 0.22 - i * 0.04, 0.2 - i * 0.035, 0.28, i & 1 ? K.tideB : K.tideA); T(0, 0, 0.24); } B(0, 0, 0.12, 0.5, 0.04, 0.26, K.fin2, 0.4); pop();
      if (c.tamed) { B(0, 1.55, -0.12, 0.5, 0.07, 0.5, K.cloth); B(0, 1.6, -0.12, 0.34, 0.09, 0.38, K.leather); B(0, 1.25, -0.12, 0.72, 0.52, 0.08, K.leather); }
      pop();
    },

    arcsentry(c) {
      const aim = c.st === 'aim', charge = aim ? c.act : c.st === 'recoil' ? c.act * 0.6 : 0, lock = aim && c.stT > 0.7, alert = aim || c.st === 'recoil' || c.scare > 0, pitch = aim && c.puff > 0.4 ? c.puff - 2 : c.dead ? -0.5 : -0.12, sweep = c.st === 'idle' && !c.dead ? c.act : 0, die = c.dead ? smooth(c.deadT / 0.5) * 0.7 : 0;
      const kick = c.st === 'recoil' ? max(0, 1 - c.stT * 4) * 0.14 : 0, warm = lock ? K.white : alert ? K.red : K.amber;
      push(); T(0, 1.3 + sin(c.t * 1.7) * 0.02 - die, 0);
      B(0, 0, 0, 0.62, 0.26, 0.62, K.metA); B(0, 0.02, 0, 0.76, 0.14, 0.44, K.metB); B(0, 0.02, 0, 0.44, 0.14, 0.76, K.metB); B(0, -0.17, 0, 0.32, 0.12, 0.32, K.metC); B(0, -0.24, 0, 0.16, 0.06, 0.16, K.cyan, 0.9);
      B(0, 0.05, 0.36, 0.4, 0.34, 0.12, K.metC); for (let i = 0; i < 3; i++) B(0, -0.05 + i * 0.1, 0.43, 0.3, 0.05, 0.03, K.lava, 1 + sin(c.t * 5 + i) * 0.2); // exposed heat vents: the weak spot
      push(); T(0, 0.17, 0); RY(sweep); B(0, 0.04, 0, 0.26, 0.12, 0.26, K.metC); T(0, 0.26, 0); RX(pitch); T(0, 0, kick);
      B(0, 0, 0, 0.46, 0.34, 0.42, K.metA); B(0, 0.1, -0.02, 0.54, 0.16, 0.36, K.metB); B(0, 0.21, 0.05, 0.3, 0.07, 0.3, K.metC); B(0, 0, -0.24, 0.32, 0.26, 0.08, K.metC); B(0, 0, -0.3, 0.2, 0.2, 0.05, warm, 1.1 + charge * 0.6); B(0, 0, -0.33, 0.09, 0.09, 0.03, lock ? K.red : K.white, 1.3);
      for (let i = 0; i < 4; i++) { push(); RZ(i * PI / 2 + 0.785 + charge * 3); B(0, 0.2 - charge * 0.05, -0.32 - charge * 0.12, 0.07, 0.06, 0.24, K.metB); B(0, 0.2 - charge * 0.05, -0.46 - charge * 0.12, 0.05, 0.05, 0.05, warm, 0.6 + charge); pop(); } // focusing prongs
      for (let s = -1; s <= 1; s += 2) { B(s * 0.29, 0, 0.02, 0.07, 0.2, 0.26, K.metC); B(s * 0.33, 0, 0.02, 0.02, 0.06, 0.18, K.cyan, 0.8); BR(s * 0.17, 0.36, 0.12, 0.35, 0, -s * 0.2, 0.025, 0.34, 0.025, K.metC); B(s * 0.2, 0.52, 0.18, 0.05, 0.05, 0.05, warm, 0.5 + max(0, sin(c.t * 6 + s)) * 0.6); }
      pop(); pop();
    },

    nullshade(c) {
      const a = c.act, tight = c.st === 'pulse' ? 1 - a : 0, r = 0.35 + a * 0.16 - tight * 0.16, e = 0.5 + a * 0.6 + tight, t = c.t;
      push(); T(0, 0.05 + sin(t * 1.4) * 0.03, 0); RX(-clamp(hypot(c.vx, c.vz) * 0.05, 0, 0.25)); if (c.st === 'tired') RZ(sin(t * 8) * 0.06);
      for (let i = 0; i < 8; i++) {                                                     // a cloak folded round nothing
        const an = i * TAU / 8; if (i > 4) continue;       // open at the front
         push(); RY(-an); T(r, 0, 0); RZ(0.12 + a * 0.35 + sin(t * 1.8 + i) * 0.05);
        B(0, 0.95, 0, 0.05, 0.75, 0.2, i & 1 ? K.voidA : K.voidB); B(0.012, 0.95, 0.09, 0.05, 0.7, 0.02, K.voidC, e); T(0, 0.58, 0); for (let k = 0; k < 3; k++) { RZ(0.1 + sin(t * 2.4 - k + i) * 0.14); B(0, -0.1, 0, 0.045, 0.24, 0.17 - k * 0.045, k & 1 ? K.voidB : K.voidA, k * 0.1); T(0, -0.2, 0); } pop();
      }
      for (let i = 0; i < 14; i++) { const h = HASH[i * 5 + 3], q = HASH[i * 7 + 11], an = i * 2.4 + t * (0.3 + h * 0.4), rr = q * r * 0.8, s = 0.035 + h * 0.035; B(cos(an) * rr, 0.55 + ((h * 3 + t * 0.12) % 1) * 0.8, sin(an) * rr, s, s, s, i % 3 ? K.white : i % 2 ? K.voidC : K.crysB, 0.7 + max(0, sin(t * 3 + i * 2)) * 0.8); } // stars inside
      push(); T(0, 1.5 + a * 0.08, -0.03); RY(c.headYaw * 0.4); RX(c.headPitch * 0.4);
      for (let i = 0; i < 6; i++) { push(); RZ(i * TAU / 6 + t * 0.4); B(0, 0.2, 0, 0.21, 0.07, 0.16, i & 1 ? K.voidA : K.voidB); B(0, 0.24, -0.02, 0.12, 0.03, 0.17, K.voidC, e); pop(); } // a face that is only a ring
      B(0, 0, 0.05, 0.3, 0.3, 0.04, K.ink); B(0, 0, -0.02, 0.09 + tight * 0.12, (0.14 + tight * 0.1) * c.eye, 0.05, c.st === 'pulse' ? K.white : K.voidC, 1.3); pop();
      for (let s = -1; s <= 1; s += 2) { push(); T(s * (r + 0.1), 1.18, 0); RZ(s * (0.35 + a * 0.9)); RX(0.2 + a * 1.1 + sin(t * 1.6 + s) * 0.1); B(0, -0.2, 0, 0.08, 0.4, 0.08, K.voidB); T(0, -0.4, 0); RX(0.5); B(0, -0.18, 0, 0.06, 0.36, 0.06, K.voidA); for (let k = -1; k <= 1; k++) BR(k * 0.05, -0.43, -0.02, 0.2, 0, k * 0.3, 0.025, 0.2, 0.025, K.voidC, 0.7); pop(); }
      if (a > 0.05) for (let i = 0; i < 9; i++) { const an = i * TAU / 9 - t * 3, rr = 0.7 + a * 0.5 - tight * 0.7; BR(cos(an) * rr, 0.95 + sin(an * 2 + t) * 0.18, sin(an) * rr, 0, -an, 0.5, 0.05, 0.09, 0.26 * a + 0.03, i & 1 ? K.voidC : K.crysB, 1.1); }
      pop();
    },

    sporehulk(c) {
      const p = c.puff, w = c.walk, g = c.gait * (1 - p), br = sin(c.t * 1.5) * 0.02, sh = c.st === 'inflate' ? sin(c.t * 55) * 0.02 * p : 0, W2 = 1 + p * 0.42 + br, e = 0.4 + p * 0.9 + sin(c.t * 2.2) * 0.12;
      push(); T(sh, abs(sin(w)) * 0.05 * g, 0); RZ(sin(w) * 0.07 * g);
      for (let s = -1; s <= 1; s += 2) { push(); T(s * 0.32, 0.5, 0.05); RX(sin(w + (s > 0 ? PI : 0)) * 0.55 * g); B(0, -0.2, 0, 0.32, 0.42, 0.36, K.mudA); B(0, -0.44, -0.07, 0.38, 0.12, 0.5, K.mudB); for (let k = -1; k <= 1; k++) B(k * 0.11, -0.45, -0.34, 0.08, 0.09, 0.09, K.bone); pop(); }
      push(); T(0, 0.92, 0); SC(W2, 1 + p * 0.28, W2);
      B(0, 0, 0, 0.98, 0.74, 0.84, K.mudA); B(0, 0.06, 0, 0.82, 0.9, 0.7, K.mudB); B(0, 0, 0, 0.8, 0.64, 0.98, K.mudB); B(0, -0.12, -0.42, 0.6, 0.42, 0.2, K.belly, 0.15 + p * 0.6); for (let i = 0; i < 3; i++) B(0, -0.24 + i * 0.13, -0.53, 0.44 - i * 0.05, 0.03, 0.02, K.mudA);
      for (let i = 0; i < 8; i++) { const an = i * 2.4, y = 0.05 + (i % 4) * 0.12, s = 0.17 + HASH[i + 40] * 0.1 + p * 0.07; B(cos(an) * 0.44, y, 0.12 + abs(sin(an)) * 0.36, s, s, s, i % 3 ? K.spore : K.aqua, e); } // glowing sacs
      pop();
      for (let i = 0; i < 4; i++) { push(); T(-0.3 + i * 0.2, 1.32 + p * 0.22 + (i & 1) * 0.05, 0.14 + (i & 1) * 0.14); RZ(-0.3 + i * 0.2 + sin(c.t * 1.4 + i) * 0.05); const h = 0.16 + (i % 3) * 0.07; B(0, h / 2, 0, 0.07, h, 0.07, K.stem); B(0, h, 0, 0.26, 0.07, 0.26, K.capA, 0.2); B(0, h + 0.05, 0, 0.17, 0.06, 0.17, K.capA, 0.35); B(0, h - 0.04, 0, 0.19, 0.03, 0.19, K.spore, e); pop(); } // back mushrooms
      push(); T(0, 1.05 + p * 0.1, -0.44 - p * 0.18); RY(c.headYaw * 0.4); RX(c.headPitch * 0.25 - p * 0.4); B(0, 0.03, -0.12, 0.5, 0.34, 0.32, K.mudA); B(0, 0.2, -0.1, 0.54, 0.09, 0.36, K.mudB); B(0, -0.14 - p * 0.05, -0.14, 0.44, 0.12, 0.34, K.mudB); for (let i = 0; i < 4; i++) B(-0.15 + i * 0.1, -0.06, -0.3, 0.05, 0.1, 0.05, K.bone); eyes(c, 0.17, 0.08, -0.27, 0.1, K.spore, 1.1); pop();
      for (let s = -1; s <= 1; s += 2) { push(); T(s * (0.52 + p * 0.22), 1.16, -0.04); RZ(s * (0.18 + p * 0.75)); RX(sin(w + (s > 0 ? 0 : PI)) * 0.5 * g + 0.15); B(0, -0.22, 0, 0.26, 0.5, 0.28, K.mudB); T(0, -0.46, 0); RX(0.35); B(0, -0.2, 0, 0.34, 0.44, 0.34, K.mudA); B(s * 0.12, -0.14, -0.1, 0.16, 0.16, 0.16, K.spore, e); for (let k = -1; k <= 1; k++) B(k * 0.11, -0.44, -0.08, 0.08, 0.12, 0.13, K.bone); pop(); }
      pop();
    },

    prism_stalker(c) {
      const vis = c.glow, w = c.walk, g = c.gait, cr = max(0, c.act), sl = max(0, -c.act), hue = [K.crysP, K.crysB, K.jelC, K.pollen];
      if (vis < 0.98) penGone = max(penGone, 0.87 * (1 - vis));                           // cloaked: only a few refracting facets remain
      const e = vis < 0.5 ? 0.6 : 0.1;
      push(); T(0, 0.72 - cr * 0.24 + c.bob, 0); RX(cr * 0.18 - sl * 0.3);
      B(0, 0, -0.18, 0.36, 0.34, 0.5, K.glsA, e * 0.5); B(0, 0.02, 0.2, 0.28, 0.27, 0.46, K.glsB, e * 0.5); B(0, -0.13, -0.18, 0.24, 0.12, 0.44, K.glsC, 0.2);
      for (let i = 0; i < 6; i++) BR(0, 0.22 - i * 0.012, -0.36 + i * 0.16, 0.6, 0, 0, 0.09, 0.26 - abs(i - 2) * 0.03, 0.1, hue[i & 3], 0.5 + sin(c.t * 4 - i) * 0.3); // prism spine
      for (let s = -1; s <= 1; s += 2) { BR(s * 0.19, 0.04, -0.14, 0, 0, s * 0.3, 0.05, 0.26, 0.34, K.glsC, 0.3); BR(s * 0.16, 0.03, 0.22, 0, 0, s * 0.25, 0.04, 0.2, 0.28, hue[s + 1], 0.4); }
      for (let i = 0; i < 4; i++) { const s = i & 1 ? 1 : -1, fr = i < 2, ph = i === 0 || i === 3 ? 0 : PI, len = 0.72 - cr * 0.24; push(); T(s * 0.17, -0.04, fr ? -0.28 : 0.32); RZ(s * 0.12); RX(sin(w + ph) * 0.7 * g + (fr ? -sl * 0.5 : sl * 0.7) + (fr ? 0.25 : -0.35)); B(0, -len * 0.24, 0, 0.11, len * 0.5, 0.13, K.glsA, 0.1); T(0, -len * 0.47, 0); RX(fr ? -0.4 : 0.65); B(0, -len * 0.24, 0, 0.07, len * 0.5, 0.08, K.glsB, 0.2); B(0, -len * 0.47, -0.05, 0.09, 0.05, 0.17, K.glsC, 0.3); pop(); }
      for (let s = -1; s <= 1; s += 2) { push(); T(s * 0.2, 0.12, -0.4); RY(-s * (0.35 - sl * 0.7)); RX(-0.7 - cr * 0.9 + sl * 2.1); B(0, 0.02, -0.16, 0.08, 0.09, 0.34, K.glsA, 0.15); T(0, 0, -0.32); RX(1.5 - cr * 0.5 - sl * 0.9); B(0, 0, -0.26, 0.05, 0.15, 0.56, K.glsC, 0.6); B(0, -0.05, -0.3, 0.025, 0.07, 0.62, K.white, 1.1); BR(0, 0, -0.58, 0.35, 0, 0, 0.035, 0.08, 0.16, K.crysP, 1); pop(); } // folding scythes
      push(); T(0, 0.12, -0.44); RY(c.headYaw * 0.6); RX(c.headPitch * 0.4 - cr * 0.18); B(0, 0.04, -0.15, 0.24, 0.2, 0.34, K.glsB, e * 0.5); B(0, -0.01, -0.36, 0.14, 0.11, 0.18, K.glsC, 0.2); eyes(c, 0.115, 0.07, -0.22, 0.09, K.crysP, 1.3, false); for (let i = 0; i < 3; i++) BR((i - 1) * 0.09, 0.2, 0.0, 0.8, 0, -(i - 1) * 0.35, 0.05, 0.3 - abs(i - 1) * 0.08, 0.06, hue[i], 0.7); pop();
      push(); T(0, 0.04, 0.42); for (let i = 0; i < 6; i++) { RX((i ? 0.12 : -0.35) - cr * 0.12); RY(c.tail * 0.35 + sin(c.t * 2 - i * 0.7) * 0.13); B(0, 0, 0.1, 0.13 - i * 0.017, 0.12 - i * 0.016, 0.22, i & 1 ? K.glsA : K.glsB, 0.15); T(0, 0, 0.18); } BR(0, 0, 0.12, 0, 0, 0.785, 0.15, 0.15, 0.24, K.crysB, 0.9); pop();
      pop();
    },

  };

  // Egg shell, pattern and glow colours, taken from each parent.
  const EGG_COLORS = {
    mossback: [K.shell2, K.moss2, K.aqua], lumifox: [K.foxB, K.foxC, K.cyan], puffalo: [K.woolB, K.woolC, K.horn], skyray: [K.rayTop2, K.rayBelly, K.cyan],
    glimmerhop: [K.frogB, K.frogBelly, K.lampA], dunestrider: [K.birdB, K.birdC, K.amber], crystalhart: [K.hartB, K.hartA, K.crysP], driftjelly: [K.jelA, K.jelB, K.jelC],
    gloamling: [K.gloB, K.gloC, K.moon], thornmaw: [K.vine2, K.petal, K.pollen], lantern_widow: [K.widB, K.widC, K.lamp], shardback: [K.shaB, K.shaD, K.shaC], mirewisp: [K.mirB, K.bone, K.mirC], screechwing: [K.batB, K.batC, K.red],
    hoverling: [K.pearl, K.fin, K.cyan], prismback: [K.crys2, K.crysB, K.crysP], petalwing: [K.fuzzB, K.petal, K.pollen], tidestrider: [K.tideB, K.tideC, K.aqua],
    arcsentry: [K.metB, K.metC, K.cyan], nullshade: [K.voidA, K.voidB, K.voidC], sporehulk: [K.mudB, K.capA, K.spore], prism_stalker: [K.glsB, K.glsC, K.crysP],
  };
  const EGG_TIERS = [[0.045, 0.24, 0.09], [0.14, 0.36, 0.11], [0.255, 0.4, 0.13], [0.375, 0.34, 0.12], [0.475, 0.23, 0.09], [0.535, 0.12, 0.05]]; // height, width, thickness
  models.egg = (c) => {
    const col = EGG_COLORS[c.eggOf], ripe = c.placed ? 1 - c.hatchT / HATCH_TIME : 0, beat = c.placed ? 9 + ripe * 14 : 5, glow = 0.45 + sin(c.t * (2 + ripe * 8)) * 0.2 + ripe * 0.5;
    push(); RZ(sin(c.t * beat) * c.rock); RX(cos(c.t * beat * 0.8) * c.rock * 0.6);
    for (let i = 0; i < 6; i++) { const e = EGG_TIERS[i]; B(0, e[0], 0, e[1], e[2], e[1], i === 3 ? col[1] : col[0], 0.08 + ripe * 0.15); B(0, e[0], 0, e[1] * 0.72, e[2] * 0.98, e[1] * 1.14, i === 3 ? col[1] : col[0], 0.08 + ripe * 0.15); }
    for (let i = 0; i < 9; i++) {                       // spots wound round the shell
      const a = i * 2.4 + c.id, y = 0.1 + i * 0.045, w = 0.19 - abs(y - 0.25) * 0.22;
      BR(cos(a) * w, y, sin(a) * w, 0, -a, 0, 0.05, 0.05 + (i % 3) * 0.018, 0.07, i % 3 ? col[2] : col[1], i % 3 ? glow : 0.1);
    }
    if (c.placed && c.hatchT < 4) for (let i = 0; i < (c.hatchT < 2 ? 8 : 4); i++) { const a = i * 0.785; BR(cos(a) * 0.2, 0.33 + (i & 1 ? 0.03 : -0.03), sin(a) * 0.2, i & 1 ? 0.7 : -0.7, -a, 0, 0.03, 0.03, 0.17, K.white, 0.9 + ripe * 0.5); } // zigzag crack, light inside
    pop();
  };

  function drawWidowLegs(c) {
    const cy = cos(c.yaw), sy = sin(c.yaw), z1 = c.scale, by = c.y + (1.25 + sin(c.t * 1.8) * 0.05 + c.act * 0.35) * z1, dieK = c.dead ? smooth(c.deadT / 0.5) : 0;
    for (let i = 0; i < 8; i++) {
      const l = c.legs[i], s = i & 1 ? 1 : -1, zi = (-0.32 + (i >> 1) * 0.2) * z1, hx = c.x + cy * s * 0.24 * z1 + sy * zi, hz = c.z - sy * s * 0.24 * z1 + cy * zi, hy = by - dieK * 0.8;
      let fx = l.x, fy = l.y, fz = l.z;
      if (i < 2 && c.act > 0) { fx = lerp(fx, c.x + (cy * s * 0.5 - sy * 1.5) * z1, c.act); fy = lerp(fy, by + 1.1 * z1, c.act); fz = lerp(fz, c.z - (cy * 1.5 + sy * s * 0.5) * z1, c.act); }
      if (dieK) { fx = lerp(fx, c.x + (hx - c.x) * 1.6, dieK); fz = lerp(fz, c.z + (hz - c.z) * 1.6, dieK); fy = lerp(fy, c.y + 0.9, dieK); }
      let dx = fx - hx, dy = fy - hy, dz = fz - hz, d = hypot(dx, dy, dz) || 0.01; dx /= d; dy /= d; dz /= d;
      const A = 1.3 * z1, Bn = 1.6 * z1; d = clamp(d, 0.35 * z1, A + Bn - 0.02 * z1);
      const k = (A * A - Bn * Bn + d * d) / (2 * d), hgt = sqrt(max(0, A * A - k * k));
      let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy; const ul = hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
      const kx = hx + dx * k + ux * hgt, ky = hy + dy * k + uy * hgt, kz = hz + dz * k + uz * hgt, ex = hx + dx * d, ey = hy + dy * d, ez = hz + dz * d;
      bone(hx, hy, hz, kx, ky, kz, 0.12 * z1, 0.12 * z1, K.widB); bone(kx, ky, kz, ex, ey, ez, 0.075 * z1, 0.075 * z1, K.widA);
      bone(lerp(kx, ex, 0.3), lerp(ky, ey, 0.3), lerp(kz, ez, 0.3), lerp(kx, ex, 0.42), lerp(ky, ey, 0.42), lerp(kz, ez, 0.42), 0.1 * z1, 0.1 * z1, K.lamp, 0.4);
    }
  }

  function drawBoss(c) {
    const s = c.seg, dead = c.dead, e = 0.75 + sin(c.t * 3) * 0.2 + c.act * 0.35, down = c.st === 'down' && !dead;
    penFlash = clamp(c.hurt / 0.2, 0, 1) * 0.7 + (c.st === 'shift' && !dead ? 0.25 + sin(c.t * 20) * 0.15 : 0); penTint = 1; penGone = 0;
    const visible = dead ? SEGS - c.popped : SEGS;
    let ax = c.x, ay = c.y, az = c.z;
    for (let i = 0; i < visible; i++) {
      const j = i * 3, x = s[j], y = s[j + 1], z = s[j + 2], dx = ax - x, dy = ay - y, dz = az - z, d = hypot(dx, dy, dz) || 1, heart = isHeart(i);
      const f = i / (SEGS - 1), k = (i < 3 ? 0.82 + i * 0.09 : 1.06 - f * 0.68), wob = dead ? sin(c.deadT * 30 + i) * 0.12 : 0;
      penIndex = i * 11; if ((i & 3) === 0) penLight = max(0.22, W.light(floor(x), floor(y + 1), floor(z)));
      push(); T(x + wob, y, z); RY(yawTo(dx, dz)); RX(Math.asin(clamp(dy / d, -1, 1))); SC(k, k, 1);
      B(0, 0, 0, 1.5, 1.3, 1.36, i & 1 ? K.wyA : K.wyB); B(0, 0.62, 0, 1.0, 0.3, 1.2, K.wyC); B(0, -0.62, 0, 1.1, 0.22, 1.1, K.wyC, 0.06); B(0, 0.12, 0.62, 1.62, 1.0, 0.12, K.gold, heart ? 1 : 0.35);
      BR(0, 1.0, 0.1, 0.6, 0, 0, 0.16, 0.85, 0.34, i % 3 ? K.wyC : K.gold, i % 3 ? 0.1 : e * 0.7);
      for (let q = -1; q <= 1; q += 2) { push(); T(q * 0.78, 0.05, 0); RZ(q * (0.2 + sin(c.t * 3 - i * 0.55) * 0.35)); RY(q * -0.5); B(q * 0.42, 0, 0, 0.85, 0.06, 0.42, K.wyC, 0.05); B(q * 0.82, 0, 0, 0.12, 0.08, 0.36, K.violet, e * 0.8); pop(); }
      if (heart) { const p = 1 + sin(c.t * (down ? 9 : 4) - i) * 0.12 + (down ? 0.18 : 0); BR(0, 0.55, 0, c.t, c.t * 0.7, 0, 0.95 * p, 0.95 * p, 0.95 * p, K.heart, 1.25); for (let q = -1; q <= 1; q += 2) B(q * 0.76, 0, 0, 0.22, 0.75 * p, 0.75 * p, K.heart, 1.2); B(0, 1.12, 0, 0.3, 0.2, 0.3, K.white, 1.2); }
      pop(); ax = x; ay = y; az = z;
    }
    if (dead && c.finale) return;
    // Head.
    penIndex = 0; penLight = max(0.25, W.light(floor(c.x), floor(c.y + 1), floor(c.z)));
    push(); T(c.x, c.y, c.z); RY(c.yaw); RX(c.pitch); if (down) RZ(sin(c.t * 2) * 0.12);
    B(0, 0.05, 0.1, 1.5, 1.1, 1.5, K.wyA); B(0, 0.55, 0, 1.2, 0.36, 1.5, K.wyB); B(0, 0.28, -1.0, 1.05, 0.55, 1.1, K.wyB); B(0, 0.34, -1.75, 0.8, 0.42, 0.6, K.wyC); B(0, 0.6, -1.1, 0.24, 0.14, 1.3, K.gold, 0.6);
    const jaw = 0.12 + c.act * 0.5 + (down ? 0.2 : 0) + sin(c.t * 2) * 0.03; push(); T(0, -0.2, -0.4); RX(-jaw); B(0, -0.14, -0.75, 0.92, 0.26, 1.5, K.wyA); B(0, 0.01, -0.8, 0.66, 0.06, 1.2, K.violet, 0.5); for (let i = 0; i < 4; i++) for (let q = -1; q <= 1; q += 2) B(q * 0.4, 0.1, -0.4 - i * 0.32, 0.08, 0.28, 0.09, K.bone); pop();
    for (let i = 0; i < 4; i++) for (let q = -1; q <= 1; q += 2) B(q * 0.44, -0.1, -0.8 - i * 0.34, 0.09, 0.32 - i * 0.03, 0.1, K.bone); if (c.act > 0.1) B(0, 0, -1.1, 0.5 * c.act, 0.4 * c.act, 0.9, K.corona, 1.3);
    for (let q = -1; q <= 1; q += 2) {
      BR(q * 0.62, 0.42, -0.62, 0, q * 0.2, q * -0.25, 0.14, (down ? 0.08 : 0.24) * (dead ? 0.4 : 1), 0.44, K.corona, 1.4); B(q * 0.68, 0.7, -0.6, 0.16, 0.14, 0.7, K.wyC);
      push(); T(q * 0.58, 0.6, 0.5); RY(q * 0.35); RX(-0.45); for (let i = 0; i < 4; i++) { B(0, 0, 0.26, 0.3 - i * 0.06, 0.3 - i * 0.06, 0.6, i === 3 ? K.gold : K.wyC, i === 3 ? 1 : 0.05); T(0, 0, 0.5); RX(0.24); } pop(); // swept horns
      push(); T(q * 0.6, -0.1, -1.6); for (let i = 0; i < 4; i++) { RY(q * 0.3 + sin(c.t * 2.4 - i * 0.7 + q) * 0.2); RX(0.1); B(0, 0, 0.26, 0.07, 0.07, 0.55, K.violet, 0.5 + i * 0.15); T(0, 0, 0.5); } pop(); // whiskers
    }
    // Black-sun halo behind the crown: a dark disc, a burning rim and turning flares.
    const h = c.halo * (dead ? max(0.1, 1 - c.deadT / 6) + sin(c.deadT * 25) * 0.08 : down ? 0.6 : 1); push(); T(0, 1.1, 0.95); SC(h, h, h);
    for (let i = 0; i < 4; i++) BR(0, 0, 0.02 * i, 0, 0, i * PI / 4, 1.1, 2.62, 0.1, K.ink); RZ(c.t * 0.5);
    for (let i = 0; i < 16; i++) { push(); RZ(i * PI / 8); B(0, 1.42, 0, 0.58, 0.11, 0.16, K.corona, 1.4); const l = 0.3 + (i & 1 ? 0.5 : 0.12) + sin(c.t * 4 + i * 1.7) * 0.12; B(0, 1.5 + l / 2, 0, 0.12, l, 0.1, i & 1 ? K.gold : K.lava, 1.2); pop(); }
    pop(); pop();
    if (c.beam && !dead) {
      if (c.st === 'sweep') { R.beam(c.ox, c.oy, c.oz, c.bx, c.by, c.bz, 1.3, 1, 0.55, 0.15); R.beam(c.ox, c.oy, c.oz, c.bx, c.by, c.bz, 0.55, 1, 0.95, 0.8); } else R.beam(c.ox, c.oy, c.oz, c.bx, c.by, c.bz, 0.1 + 0.05 * sin(c.t * 30), 1, 0.4, 0.3);
    } else if (c.st === 'coil' && !dead) R.beam(c.x, c.y, c.z, c.tx, c.ty - 0.6, c.tz, 0.1, 1, 0.3, 0.4);
    if (dead) for (let i = 0; i < 5; i++) { const a = i * 1.26 + c.t, l = 4 + c.deadT * 2.5; R.beam(c.x, c.y, c.z, c.x + cos(a) * l, c.y + sin(a * 1.7) * l, c.z + sin(a) * l, 0.12 + c.deadT * 0.06, 1, 0.85, 0.5); }
  }

  /** Flat ring of tiles around a danger spot. */
  /** Two-bone limb in world space, knee pushed upward. */
  function ikLimb(hx, hy, hz, fx, fy, fz, A, Bn, w1, w2, colA, colB, colJ) {
    let dx = fx - hx, dy = fy - hy, dz = fz - hz, d = hypot(dx, dy, dz) || 0.01; dx /= d; dy /= d; dz /= d; d = clamp(d, abs(A - Bn) + 0.02, A + Bn - 0.02);
    const k = (A * A - Bn * Bn + d * d) / (2 * d), hgt = sqrt(max(0, A * A - k * k));
    let ox = fx - hx, oz = fz - hz; const ol = hypot(ox, oz) || 1; ox /= ol; oz /= ol;
    let ux = ox * 0.6 - dx * (ox * 0.6 * dx + dy + oz * 0.6 * dz), uy = 1 - dy * (ox * 0.6 * dx + dy + oz * 0.6 * dz), uz = oz * 0.6 - dz * (ox * 0.6 * dx + dy + oz * 0.6 * dz); const ul = hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
    const kx = hx + dx * k + ux * hgt, ky = hy + dy * k + uy * hgt, kz = hz + dz * k + uz * hgt, ex = hx + dx * d, ey = hy + dy * d, ez = hz + dz * d;
    bone(hx, hy, hz, kx, ky, kz, w1, w1, colA); bone(kx, ky, kz, ex, ey, ez, w2, w2, colB); B(kx, ky, kz, w1 * 1.35, w1 * 1.35, w1 * 1.35, colJ, 0.5); B(ex, ey + w2 * 0.4, ez, w2 * 2.4, w2 * 0.8, w2 * 2.4, colA);
  }
  /** Sentry extras that live in world space: legs, searchlight pool, aiming line. */
  function drawSentry(c) {
    const s = c.scale, die = c.dead ? smooth(c.deadT / 0.5) * 0.7 : 0, by = c.y + c.stepOff + (1.24 - die) * s;
    for (let i = 0; i < 3; i++) { const l = c.legs[i], a = c.yaw + PI / 3 + i * TAU / 3, out1 = die * 0.8; ikLimb(c.x - sin(a) * 0.32 * s, by, c.z - cos(a) * 0.32 * s, l.x - sin(a) * out1, l.y, l.z - cos(a) * out1, 0.85 * s, 1.1 * s, 0.13 * s, 0.085 * s, K.metB, K.metA, K.cyan); }
    if (c.dead) return;
    const ey = c.y + SENTRY_EYE * s;
    if (c.st === 'aim' && c.puff > 0.4) {                // thin and warm while it tracks, thick and white once locked
      const p = c.puff - 2, cp = cos(p), fx = -sin(c.yaw) * cp, fy = sin(p), fz = -cos(c.yaw) * cp, lock = c.stT > 0.7, ox = c.x + fx * 0.5 * s, oy = ey + fy * 0.5 * s, oz = c.z + fz * 0.5 * s;
      const h = W.raycast(ox, oy, oz, fx, fy, fz, 34), len = h ? h.dist : 34;
      if (lock) R.beam(ox, oy, oz, ox + fx * len, oy + fy * len, oz + fz * len, 0.05, 1, 0.95, 1); else R.beam(ox, oy, oz, ox + fx * len, oy + fy * len, oz + fz * len, 0.022 + c.act * 0.025, 1, 0.3, 0.25);
    } else if (c.st === 'idle' && !c.captive) {          // pool of light where the lamp is pointing
      const a = c.yaw + c.act, hot = c.scare > 0 || c.seen, d = 5.5, x = c.x - sin(a) * d, z = c.z - cos(a) * d, y = groundNear(x, c.y + 0.6, z, 1, 5);
      groundRing(x, y, z, 1.5, hot ? K.red : K.amber, c.t * 0.5, 0.8); groundRing(x, y, z, 0.8, hot ? K.red : K.amber, -c.t * 0.5, 0.45);
    }
  }
  function groundRing(x, y, z, r, col, spin, e) {
    const n = r > 1.8 ? 14 : 10;
    for (let i = 0; i < n; i++) { const a = spin + i * TAU / n; BR(x + cos(a) * r, y + 0.05, z + sin(a) * r, 0, -a, 0, 0.12, 0.06, r * 3.6 / n, col, e); }
  }
  function drawShot(p) {
    if (p.type === 'bolt') {
      const v = hypot(p.vx, p.vy, p.vz) || 1, x = p.x - p.vx / v * 1.5, y = p.y - p.vy / v * 1.5, z = p.z - p.vz / v * 1.5;
      R.beam(p.x, p.y, p.z, x, y, z, 0.16, 0.3, 0.9, 1); R.beam(p.x, p.y, p.z, x, y, z, 0.07, 1, 1, 1); B(p.x, p.y, p.z, 0.24, 0.24, 0.24, K.white, 1.4);
      return;
    }
    push(); T(p.x, p.y, p.z); RY(p.t * 5); RX(p.t * 7); const s = p.size;
    if (p.type === 'orb') { B(0, 0, 0, s, s, s, K.mirC, 1.2); B(0, 0, 0, s * 1.25, s * 0.5, s * 0.5, K.aqua, 1); B(0, 0, 0, s * 0.5, s * 1.25, s * 0.5, K.white, 1.2); } else if (p.type === 'rock') { B(0, 0, 0, s * 1.5, s * 1.3, s * 1.4, K.basB); B(0, 0, 0, s * 1.56, s * 0.3, s * 1.46, K.lava, 1.2); B(0, 0, 0, s * 0.4, s * 1.4, s * 1.5, K.lavaHot, 1.2); } else for (let k = 0; k < 3; k++) BR(0, 0, 0, k, k * 2, 0, s * 1.4, 0.07, 0.07, K.silk, 0.4);
    pop();
  }
  function drawHazard(h) {
    const k = h.fuse > 0 ? clamp(h.t / h.fuse, 0, 1) : 1, boom = h.t - h.fuse;
    if (h.type === 'ring') {
      const rad = h.t * 9, n = clamp(floor(rad * 4), 10, 40), hgt = 0.55 * (1 - rad / h.r * 0.5);
      for (let q = 0; q < n; q++) { const a = q * TAU / n + h.spin; BR(h.x + cos(a) * rad, h.y + hgt / 2, h.z + sin(a) * rad, 0, -a, 0, 0.35, hgt, rad * 6.3 / n, q & 1 ? K.lava : K.lavaHot, 1.1); }
      return;
    }
    if (h.type === 'spore') {
      const fade = clamp(min((h.fuse - h.t) * 1.2, h.t * 3), 0.02, 1);
      groundRing(h.x, h.y, h.z, h.r, K.spore, h.spin + h.t * 0.3, 0.7 * fade);
      for (let i = 0; i < 22; i++) { const a = i * 2.4 + h.spin + h.t * 0.12, r = sqrt((i + 0.5) / 22) * h.r * 0.92, s = (0.2 + HASH[i + 60] * 0.24) * fade * (1 + sin(h.t * 2 + i) * 0.15); BR(h.x + cos(a) * r, h.y + 0.3 + HASH[i + 90] * 1.3 + sin(h.t * 1.3 + i * 2) * 0.15, h.z + sin(a) * r, h.t * 0.4 + i, i, 0, s, s, s, i % 4 ? K.spore : K.aqua, 0.55 + 0.35 * sin(h.t * 3 + i)); }
      return;
    }
    if (h.type === 'web') {
      const fade = clamp(min((h.fuse - h.t) * 2, h.t * 6), 0.02, 1);
      for (let q = 0; q < 4; q++) BR(h.x, h.y + 0.04, h.z, 0, q * PI / 4 + h.spin, 0, h.r * 2 * fade, 0.03, 0.05, K.silk, 0.35);
      groundRing(h.x, h.y, h.z, h.r * 0.45 * fade, K.silk, h.spin, 0.35); groundRing(h.x, h.y, h.z, h.r * 0.85 * fade, K.silk, h.spin, 0.35);
      return;
    }
    if (boom < 0) {
      const col = h.type === 'ice' ? K.iceGlow : h.type === 'met' || h.type === 'mark' ? K.lava : K.petal, pulse = 0.7 + k * 0.6;
      groundRing(h.x, h.y, h.z, h.r, col, h.spin + h.t, pulse);
      if (h.type === 'spike') BR(h.x, h.y + 0.08 + k * 0.1, h.z, 0, h.spin, 0, 0.4 * k + 0.02, 0.16, 0.4 * k + 0.02, K.quB); else groundRing(h.x, h.y, h.z, h.r * (1 - k) + 0.05, col, -h.t * 2, pulse);
      if (h.type === 'ice' && boom > -0.35) { const y = h.y - boom / 0.35 * 13; B(h.x, y + 1.2, h.z, 0.55, 0.8, 0.55, K.iceA, 0.3); B(h.x, y + 0.7, h.z, 0.36, 0.7, 0.36, K.iceB, 0.4); B(h.x, y + 0.2, h.z, 0.17, 0.6, 0.17, K.iceGlow, 0.8); }
      if (h.type === 'met' && boom > -0.75) { const y = h.y - boom / 0.75 * 26; BR(h.x, y + 0.8, h.z, h.t * 5, h.t * 4, 0, 1.5, 1.4, 1.5, K.wyC, 0.2); BR(h.x, y + 0.8, h.z, h.t * 5, h.t * 4, 0, 1.6, 0.4, 1.6, K.gold, 1.2); B(h.x, y + 2.4, h.z, 0.7, 2.6, 0.7, K.lava, 1.1); B(h.x, y + 4.2, h.z, 0.35, 2.4, 0.35, K.lavaHot, 1); }
    } else if (h.type === 'spike') {
      const up = max(0.02, boom < 0.07 ? boom / 0.07 : 1 - smooth((boom - 0.25) / 0.25)); push(); T(h.x, h.y, h.z); RY(h.spin); RX(0.12); B(0, 0.5 * up, 0, 0.5, 1.1 * up, 0.5, K.quB); B(0, 1.2 * up, 0, 0.3, 0.8 * up, 0.3, K.vine); B(0, 1.75 * up, 0, 0.14, 0.6 * up, 0.14, K.thorn); BR(0.3, 0.7 * up, 0, 0, 0, -0.7, 0.1, 0.45 * up, 0.1, K.thorn); BR(-0.3, 0.5 * up, 0, 0, 0, 0.7, 0.1, 0.45 * up, 0.1, K.thorn); pop();
    } else if (h.type === 'ice') { const m = max(0.02, 1 - boom * 2); for (let q = 0; q < 4; q++) BR(h.x + cos(q * 1.6) * 0.4, h.y + 0.2 * m, h.z + sin(q * 1.6) * 0.4, 0.5, q * 1.6, 0.4, 0.2 * m, 0.7 * m, 0.2 * m, K.iceB, 0.5); }
  }

  function draw() {
    if (!readFrame() || !R) return;
    // The camera is not always the player's eyes (the title screen orbits), so cull against it when it is known.
    const cam = R.cam && R.cam.pos && R.cam.b ? R.cam : null;
    const ex = cam ? cam.pos[0] : L.x, ey = cam ? cam.pos[1] : L.y, ez = cam ? cam.pos[2] : L.z;
    const fx = cam ? -cam.b[0] : L.lx, fy = cam ? -cam.b[1] : L.ly, fz = cam ? -cam.b[2] : L.lz;
    let lamp = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.boss) { identity(); drawBoss(c); continue; }
      const dx = c.x - ex, dy = c.y - ey, dz = c.z - ez, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 9216) continue;                          // beyond 96 blocks
      if (d2 > 100 + c.h * c.h * 9 && dx * fx + dy * fy + dz * fz < -2 - c.h) continue; // well behind the camera
      if (c.light < 0 || --c.lightT < 0) { c.lightT = 9 + (c.id & 3); c.lightTo = W.light(floor(c.x), floor(c.y + min(c.h * 0.6, 1.5)), floor(c.z)); if (c.light < 0) c.light = c.lightTo; }
      c.light += (c.lightTo - c.light) * 0.12;
      penLight = max(c.light, c.tameGlow > 0 ? 0.9 : 0.05); penFlash = clamp(c.hurt / 0.2, 0, 1); penTint = c.tint; penIndex = c.id * 13 & 255; penGone = 0;
      identity();
      let sq = c.squash;
      const fall = c.dead ? smooth(c.deadT / 0.45) : 0;
      if (c.dead) { sq *= 1 - fall * 0.35; penGone = clamp((c.deadT - 0.4) / (deathTime(c) - 0.45), 0, 1); }
      if (c.key === 'lantern_widow') drawWidowLegs(c); else if (c.key === 'arcsentry') drawSentry(c);
      if (c.key === 'hoverling' && c.glow > 0.02) lamp = max(lamp, c.glow * c.scale * clamp(1.15 - sqrt(d2) / 16, 0, 1)); // a tamed one is a lantern
      push(); T(c.x, c.y + c.stepOff, c.z); RY(c.yaw);
      if (c.scale !== 1) SC(c.scale, c.scale, c.scale);
      if (fall && !c.sp.rooted && !c.legs) { if (c.sp.elite) RX(-fall * 0.5); else { T(0, c.hw * fall * 0.6, 0); RZ(c.side * fall * 1.35); } }
      if (abs(sq - 1) > 0.002) { const wd = 1 / sqrt(sq); SC(wd, sq, wd); }
      models[c.key](c);
      pop();
    }
    if (lamp > 0 && R.lamp !== undefined) R.lamp = max(R.lamp, min(1, lamp)); // main eases it back down each frame
    penFlash = 0; penGone = 0; penTint = 1; penLight = 1; penIndex = 0; identity();
    for (let i = 0; i < projectiles.length; i++) if (projectiles[i].on) drawShot(projectiles[i]);
    for (let i = 0; i < hazards.length; i++) if (hazards[i].on) drawHazard(hazards[i]);
  }

  // ---------------------------------------------------------------- raycast
  function raySphere(ox, oy, oz, dx, dy, dz, x, y, z, r) {
    const lx = x - ox, ly = y - oy, lz = z - oz, b = lx * dx + ly * dy + lz * dz, d2 = lx * lx + ly * ly + lz * lz;
    if (d2 < r * r) return 0;
    if (b < 0) return -1;
    const q = r * r - (d2 - b * b);
    return q < 0 ? -1 : b - sqrt(q);
  }
  function rayBox(ox, oy, oz, dx, dy, dz, c, pad) {
    let t0 = 0, t1 = 1e9;
    for (let a = 0; a < 3; a++) {
      const o = a === 0 ? ox : a === 1 ? oy : oz, d = a === 0 ? dx : a === 1 ? dy : dz;
      const lo = (a === 0 ? c.x - c.hw : a === 1 ? c.y : c.z - c.hw) - pad, hi = (a === 0 ? c.x + c.hw : a === 1 ? c.y + c.h : c.z + c.hw) + pad;
      if (abs(d) < 1e-7) { if (o < lo || o > hi) return -1; continue; }
      let a0 = (lo - o) / d, a1 = (hi - o) / d; if (a0 > a1) { const t = a0; a0 = a1; a1 = t; }
      if (a0 > t0) t0 = a0; if (a1 < t1) t1 = a1;
      if (t0 > t1) return -1;
    }
    return t0;
  }
  /** Returns {creature, dist, part}. part is 'body', 'core', 'heart', 'head' or 'orb'. */
  function raycast(ox, oy, oz, dx, dy, dz, maxDist) {
    let best = maxDist, found = null, part = null;
    const riding = GW.player ? GW.player.riding : null;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.dead || c === riding) continue;
      if (c.boss) {
        const h = raySphere(ox, oy, oz, dx, dy, dz, c.x, c.y + 0.2, c.z, 1.35);
        if (h >= 0 && h < best) { best = h; found = c; part = 'head'; }
        for (let s = 0; s < SEGS; s++) {
          const j = s * 3, heart = isHeart(s), t = raySphere(ox, oy, oz, dx, dy, dz, c.seg[j], c.seg[j + 1] + (heart ? 0.2 : 0), c.seg[j + 2], heart ? 1.35 : 1.15 - s * 0.022);
          if (t >= 0 && t < best) { best = t; found = c; part = heart ? 'heart' : 'body'; }
        }
        continue;
      }
      const t = rayBox(ox, oy, oz, dx, dy, dz, c, c.hw < 0.5 ? 0.12 : 0.04);
      if (t >= 0 && t < best) {
        best = t; found = c; part = 'body';
        if (c.key === 'cinderhulk') {                   // chest core sits on the front face
          const fx = -sin(c.yaw), fz = -cos(c.yaw), y = c.y + (c.exposed ? 1.95 : 2.45);
          if ((ox - c.x) * fx + (oz - c.z) * fz > 0 && raySphere(ox, oy, oz, dx, dy, dz, c.x + fx * 0.84, y, c.z + fz * 0.84, 0.75) >= 0) part = 'core';
        }
      }
    }
    for (let i = 0; i < projectiles.length; i++) {      // orbs and rocks can be batted back
      const p = projectiles[i];
      if (!p.on || p.back || p.loyal || p.type === 'web') continue;
      const t = raySphere(ox, oy, oz, dx, dy, dz, p.x, p.y, p.z, p.size * 0.6 + 0.45);
      if (t >= 0 && t < best) { best = t; found = p; part = 'orb'; }
    }
    if (!found) return null;
    lastRay.creature = found; lastRay.part = part; lastRay.at = clock;
    return { creature: found, dist: best, part };
  }

  // ------------------------------------------------------------- save / load
  function serialize() {
    const tamed = [];
    for (const c of list) if (c.tamed && !c.dead) tamed.push({ key: c.key, x: round2(c.x), y: round2(c.y), z: round2(c.z), yaw: round2(c.yaw), hp: Math.ceil(c.hp), name: c.name, sit: c.sit, ownerId: c.ownerId, scale: Math.round(c.scale * 1000) / 1000 });
    const kept = list.filter((c) => c.captive && !c.isEgg), eggs = [];
    const captives = kept.map((c) => ({ key: c.key, x: round2(c.x), y: round2(c.y), z: round2(c.z), yaw: round2(c.yaw), ownerId: c.ownerId, scale: Math.round(c.scale * 1000) / 1000, eggT: round2(c.eggT) }));
    for (const c of list) if (c.isEgg) eggs.push({ of: c.eggOf, x: round2(c.x), y: round2(c.y), z: round2(c.z), placed: c.placed, hatchT: round2(c.hatchT), ownerId: c.ownerId, parent: kept.findIndex((k) => k.id === c.parentId) });
    return { v: 2, tamed, captives, eggs, defeated: [...defeated], bestiary: [...bestiary] };
  }
  function restore(json) {
    reset();
    let data = json;
    if (typeof json === 'string') { try { data = JSON.parse(json); } catch (err) { data = null; } }
    if (!data) return;
    for (const k of data.defeated || []) if (species[k] && species[k].elite) defeated.add(k);
    for (const k of data.bestiary || []) if (species[k]) bestiary.add(k);
    for (const t of data.tamed || []) if (isKeepable(t.key) && isFinite(t.x) && isFinite(t.y) && isFinite(t.z)) spawn(t.key, t.x, t.y, t.z, { tamed: true, name: t.name, hp: t.hp, yaw: t.yaw || 0, sit: !!t.sit, ownerId: t.ownerId === undefined ? null : t.ownerId, scale: t.scale || 1 });
    const kept = (data.captives || []).map((t) => {
      if (!isKeepable(t.key) || !isFinite(t.x + t.y + t.z)) return null;
      const c = spawn(t.key, t.x, t.y, t.z, { captive: true, yaw: t.yaw || 0, scale: t.scale || 1, ownerId: t.ownerId === undefined ? null : t.ownerId });
      if (isFinite(t.eggT)) c.eggT = t.eggT;
      return c;
    });
    for (const t of data.eggs || []) {
      if (!isKeepable(t.of) || !isFinite(t.x + t.y + t.z)) continue;
      const c = enlist(makeEgg(t.of, t.x, t.y, t.z));
      c.placed = !!t.placed; c.hatchT = t.hatchT || 0; c.ownerId = t.ownerId === undefined ? null : t.ownerId;
      if (kept[t.parent]) c.parentId = kept[t.parent].id;
    }
  }
  function reset() {
    list.length = 0; index.clear(); projectiles.length = 0; hazards.length = 0; fxQueue = [];
    bestiary.clear(); defeated.clear(); viewById.clear(); views.length = 0;
    totems = []; totemsNext = []; scanI = 0; scanWho = 0; spawnT = 1; tickT = 0; lairGen = null; lairCache = null; homeGen = null;
    lastRay.creature = null; lastSnap = -1; clockOffset = null; Creatures.boss = null;
    if (GW.player) { GW.player.slowT = 0; if (GW.player.riding) GW.player.riding = null; }
  }

  const Creatures = GW.Creatures = {
    species, list, bestiary, defeated, projectiles, hazards, boss: null,
    reset, update, draw, spawn, raycast, hit, interact, summonBoss, serialize, restore,
    rideControl, seat, setPose, dismount, byId, snapshot, applySnapshot,
    addCaptive, captiveCount, CAPTIVE_MAX, placeEgg, companionCount,
    /** Elite currently fighting, or null (handy for a health bar). */
    get elite() { for (const c of list) if (c.sp.elite && c.awake && !c.dead) return c; return null; },
  };
})();
