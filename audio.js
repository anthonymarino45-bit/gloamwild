/* GLOAMWILD audio: every sound and every note is synthesised here with WebAudio.
   Signal path:  sound -> pan -> sfxBus ─┐
                 music voice -> mood bus -> musicBus ─┤-> master -> limiter -> speakers
                 (both also feed one shared reverb)  */
(() => {
  'use strict';
  const GW = window.GW = window.GW || {};

  let ctx = null;
  let master, sfxBus, musicBus, reverb, reverbReturn, noiseBuf;
  let masterVol = 0.8, musicVol = 0.6;
  const ear = { x: 0, y: 0, z: 0, rx: 1, rz: 0 };

  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (list) => list[(Math.random() * list.length) | 0];
  const chance = (p) => Math.random() < p;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
  const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);

  // ------------------------------------------------------------------ setup

  function init() {
    if (ctx) {
      if (ctx.state === 'suspended') quietly(ctx.resume());
      return;
    }
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    try {
      ctx = new Ctor({ latencyHint: 'interactive' });
      buildGraph();
      if (ctx.state === 'suspended') quietly(ctx.resume());
      if (wantedMood !== 'none') startMood(wantedMood);
      setInterval(tickMusic, 250);
    } catch (e) {
      ctx = null; // no audio device: the game simply stays silent
    }
  }

  function quietly(promise) {
    if (promise && promise.catch) promise.catch(() => {});
  }

  function buildGraph() {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 4;
    limiter.ratio.value = 18;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.16;
    limiter.connect(ctx.destination);

    master = gainNode(masterVol, limiter);
    sfxBus = gainNode(0.9, master);
    musicBus = gainNode(musicVol, master);

    // Two seconds of white noise, shared by every noisy sound.
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const noise = noiseBuf.getChannelData(0);
    for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 2 - 1;

    // Reverb: exponentially fading noise that darkens as it decays.
    const len = Math.floor(ctx.sampleRate * 2.2);
    const impulse = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let smooth = 0;
      for (let i = 0; i < len; i++) {
        const k = i / len;
        smooth += (Math.random() * 2 - 1 - smooth) * (0.75 - 0.65 * k);
        data[i] = smooth * Math.pow(1 - k, 3.2);
      }
    }
    reverb = ctx.createConvolver();
    reverb.buffer = impulse;
    reverbReturn = gainNode(0.55, master);
    reverb.connect(reverbReturn);
  }

  function gainNode(value, dest) {
    const g = ctx.createGain();
    g.gain.value = value;
    if (dest) g.connect(dest);
    return g;
  }

  // ------------------------------------------------------------- primitives

  // Quick swell then exponential fade: the envelope of nearly everything here.
  function envelope(param, t, attack, dur, peak) {
    param.setValueAtTime(0.0001, t);
    param.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    param.exponentialRampToValueAtTime(0.0001, t + Math.max(attack + 0.01, dur));
  }

  function playTone(dest, t, o) {
    const osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    const f0 = clamp(o.f, 12, 16000);
    osc.frequency.setValueAtTime(f0, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(clamp(o.to, 12, 16000), t + (o.glide || o.dur));
    if (o.detune) osc.detune.value = o.detune;
    const amp = ctx.createGain();
    envelope(amp.gain, t, o.attack || 0.004, o.dur, o.vol);
    let head = osc;
    if (o.lp) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(o.lp, t);
      if (o.lpTo) filter.frequency.exponentialRampToValueAtTime(o.lpTo, t + o.dur);
      filter.Q.value = o.q || 0.8;
      osc.connect(filter);
      head = filter;
    }
    head.connect(amp);
    amp.connect(dest);
    let lfo = null;
    if (o.wobble) { // [rate Hz, depth Hz]
      lfo = ctx.createOscillator();
      lfo.frequency.value = o.wobble[0];
      const depth = gainNode(o.wobble[1], osc.frequency);
      lfo.connect(depth);
      lfo.start(t);
      lfo.stop(t + o.dur + 0.05);
    }
    osc.start(t);
    osc.stop(t + o.dur + 0.05);
    return osc;
  }

  function playNoise(dest, t, o) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = o.type || 'bandpass';
    filter.frequency.setValueAtTime(clamp(o.f, 20, 18000), t);
    if (o.to) filter.frequency.exponentialRampToValueAtTime(clamp(o.to, 20, 18000), t + o.dur);
    filter.Q.value = o.q || 0.9;
    const amp = ctx.createGain();
    envelope(amp.gain, t, o.attack || 0.003, o.dur, o.vol);
    src.connect(filter);
    filter.connect(amp);
    amp.connect(dest);
    src.start(t, Math.random() * 1.5);
    src.stop(t + o.dur + 0.05);
    return src;
  }

  // ---------------------------------------------------------- sound effects

  // `s.tone(f, to, dur, vol, opts)` and `s.noise(f, to, dur, vol, opts)`; opts.at delays a layer.
  const MATERIAL = {
    stone: { body: 210, grit: 2600, q: 1.4, tail: 0.07, ring: 0 },
    dirt: { body: 105, grit: 700, q: 0.7, tail: 0.09, ring: 0 },
    wood: { body: 260, grit: 1100, q: 2.4, tail: 0.08, ring: 420 },
    leaf: { body: 0, grit: 4200, q: 0.6, tail: 0.13, ring: 0 },
    sand: { body: 0, grit: 3000, q: 0.5, tail: 0.15, ring: 0 },
    glass: { body: 900, grit: 6200, q: 2.2, tail: 0.05, ring: 2300 },
  };

  const SFX = {
    swing: (s) => s.noise(500, 2200, 0.16, 0.22, { attack: 0.05, q: 1.6 }),
    hit(s) {
      s.tone(190, 62, 0.14, 0.6);
      s.noise(1500, 500, 0.08, 0.4);
    },
    crit(s) {
      s.tone(240, 60, 0.2, 0.7);
      s.noise(2600, 700, 0.12, 0.45);
      s.tone(1320, 1980, 0.22, 0.16, { type: 'triangle', at: 0.02 });
      s.tone(1980, 2640, 0.2, 0.1, { type: 'triangle', at: 0.06 });
    },
    hurt(s) {
      s.tone(300, 110, 0.24, 0.42, { type: 'triangle' });
      s.tone(88, 48, 0.26, 0.6);
      s.noise(900, 260, 0.14, 0.3);
    },
    pickup(s) {
      s.tone(620, 880, 0.09, 0.2, { type: 'triangle' });
      s.tone(1240, 1500, 0.12, 0.09, { at: 0.04 });
    },
    craft(s) {
      s.noise(1300, 900, 0.05, 0.4, { q: 3 });
      s.noise(1700, 1100, 0.05, 0.4, { q: 3, at: 0.11 });
      [523, 659, 988].forEach((f, i) => s.tone(f, 0, 0.34, 0.16, { type: 'triangle', at: 0.2 + i * 0.06 }));
    },
    eat(s) {
      for (let i = 0; i < 3; i++) s.noise(rand(900, 1500), 500, 0.07, 0.34, { q: 1.8, at: i * 0.11 });
      s.tone(180, 120, 0.1, 0.2, { at: 0.36 });
    },
    plasma(s) { // a wet, round pulse of energy
      s.tone(920, 190, 0.22, 0.34, { type: 'triangle', wobble: [52, 90] });
      s.tone(1840, 420, 0.13, 0.12, { type: 'sawtooth', lp: 4200, lpTo: 900 });
      s.noise(3200, 700, 0.16, 0.2, { q: 1.4 });
    },
    jetpack(s) { // retriggered many times a second, so it is brief and overlaps itself smoothly
      s.noise(520, 380, 0.19, 0.22, { attack: 0.05, q: 0.7 });
      s.tone(86, 78, 0.18, 0.18, { type: 'triangle', attack: 0.05 });
    },
    beam_charge(s) {
      s.tone(140, 980, 0.95, 0.22, { type: 'sawtooth', lp: 700, lpTo: 4800, attack: 0.5, wobble: [23, 18] });
      s.tone(280, 1960, 0.95, 0.1, { attack: 0.6 });
      s.noise(900, 6500, 0.95, 0.14, { attack: 0.7, q: 2.5 });
    },
    robot(s) { // a small machine clearing its throat
      const n = 3 + ((Math.random() * 3) | 0);
      for (let i = 0; i < n; i++) {
        const f = pick([330, 415, 494, 622, 740]);
        s.tone(f, f * pick([1, 1, 1.12, 0.84]), 0.075, 0.15, { type: 'square', lp: 2100, at: i * 0.095 });
      }
      s.noise(1500, 900, 0.12, 0.08, { q: 5, at: n * 0.095 });
    },
    portal(s) {
      s.tone(110, 330, 1.5, 0.24, { type: 'triangle', attack: 0.5, wobble: [6, 14] });
      s.tone(165, 494, 1.5, 0.14, { attack: 0.6, wobble: [7.5, 22] });
      s.noise(400, 3400, 1.3, 0.2, { attack: 0.8, q: 3 });
      [880, 1109, 1480, 1760].forEach((f, i) => s.tone(f, 0, 0.7, 0.07, { at: 0.75 + i * 0.09 }));
    },
    shop(s) { // a small pouch of glass coins
      for (let i = 0; i < 4; i++) s.tone(rand(1900, 2900), 0, 0.16, 0.12, { type: 'triangle', at: i * 0.05 });
      s.tone(784, 0, 0.4, 0.15, { type: 'triangle', at: 0.2 });
      s.tone(1175, 0, 0.5, 0.13, { type: 'triangle', at: 0.27 });
    },
    door(s) {
      s.noise(520, 900, 0.34, 0.26, { attack: 0.12, q: 3 });
      s.tone(1250, 1480, 0.3, 0.07, { attack: 0.08 });
      s.tone(130, 70, 0.14, 0.4, { at: 0.3 });
    },
    hatch(s) {
      for (let i = 0; i < 4; i++) s.noise(rand(2600, 4200), 1500, 0.05, 0.34, { q: 3, at: i * rand(0.07, 0.11) });
      s.noise(2400, 700, 0.14, 0.4, { at: 0.42 });
      [659, 880, 1319].forEach((f, i) => s.tone(f, f * 1.03, 0.36, 0.16, { type: 'triangle', at: 0.46 + i * 0.08 }));
    },
    jump: (s) => s.noise(600, 1300, 0.1, 0.13, { attack: 0.03 }),
    land(s) {
      s.tone(120, 50, 0.13, 0.45);
      s.noise(700, 260, 0.1, 0.3);
    },
    splash(s) {
      s.noise(1800, 420, 0.45, 0.45, { attack: 0.015, q: 0.5 });
      for (let i = 0; i < 4; i++) s.tone(rand(500, 900), rand(1000, 1700), 0.07, 0.1, { at: 0.12 + i * rand(0.05, 0.08) });
    },
    bow(s) {
      s.tone(330, 150, 0.2, 0.32, { type: 'sawtooth', lp: 1800, lpTo: 300 });
      s.tone(1500, 2600, 0.24, 0.12, { type: 'triangle' });
      s.noise(2200, 5200, 0.18, 0.18, { attack: 0.02 });
    },
    explode(s) {
      s.tone(130, 26, 0.9, 1.0);
      s.noise(2400, 90, 1.1, 0.95, { type: 'lowpass', q: 0.4 });
      s.noise(5200, 900, 0.16, 0.5);
      s.noise(240, 60, 1.5, 0.4, { type: 'lowpass', at: 0.12 });
    },
    grapple(s) {
      s.noise(3400, 1500, 0.1, 0.35, { q: 4 });
      s.tone(420, 1300, 0.24, 0.17, { type: 'sawtooth', lp: 2400, wobble: [38, 60] });
      s.tone(1700, 1650, 0.18, 0.16, { type: 'triangle', at: 0.2 });
    },
    glide: (s) => s.noise(380, 900, 0.7, 0.26, { attack: 0.24, q: 1.1 }),
    ui: (s) => s.tone(880, 1040, 0.07, 0.13, { type: 'triangle' }),
    levelup(s) {
      [392, 523, 587, 784, 1047].forEach((f, i) => s.tone(f, 0, 0.6, 0.17, { type: 'triangle', at: i * 0.085 }));
      s.noise(5000, 9000, 0.8, 0.05, { at: 0.2, attack: 0.3 });
    },
    tame(s) {
      [523, 698, 880, 1175].forEach((f, i) => s.tone(f, f * 1.01, 0.45, 0.17, { at: i * 0.12 }));
      s.tone(262, 0, 0.9, 0.14, { type: 'triangle' });
    },
    roar(s) {
      s.tone(135, 58, 0.95, 0.6, { type: 'sawtooth', lp: 1100, lpTo: 220, attack: 0.07, wobble: [27, 26] });
      s.tone(92, 44, 1.0, 0.5, { type: 'square', lp: 520, attack: 0.09, wobble: [19, 14] });
      s.noise(850, 260, 0.9, 0.5, { attack: 0.08, q: 0.8 });
    },
    growl(s) {
      s.tone(88, 62, 0.55, 0.45, { type: 'sawtooth', lp: 480, attack: 0.06, wobble: [24, 18] });
      s.noise(420, 260, 0.5, 0.25, { attack: 0.08, q: 1.5 });
    },
    screech(s) {
      s.tone(1500, 720, 0.42, 0.24, { type: 'sawtooth', lp: 4200, attack: 0.03, wobble: [46, 210] });
      s.tone(2300, 1250, 0.36, 0.1, { type: 'square', lp: 5000, wobble: [61, 240] });
      s.noise(3200, 1900, 0.35, 0.2, { q: 2 });
    },
    chirp(s) {
      const n = 2 + ((Math.random() * 3) | 0);
      for (let i = 0; i < n; i++) s.tone(rand(1500, 2100), rand(2300, 3000), 0.075, 0.14, { at: i * 0.1 });
    },
    moo(s) {
      s.tone(165, 118, 0.85, 0.34, { type: 'sawtooth', lp: 620, attack: 0.14, wobble: [5.5, 4] });
      s.tone(248, 180, 0.75, 0.15, { type: 'triangle', attack: 0.16 });
    },
    hiss: (s) => s.noise(5200, 3600, 0.55, 0.3, { attack: 0.06, q: 0.7 }),
    zap(s) {
      s.tone(1700, 170, 0.2, 0.26, { type: 'square', lp: 5200, lpTo: 700, wobble: [70, 260] });
      s.noise(6000, 1500, 0.13, 0.24);
    },
    crystal(s) {
      const root = pick([1047, 1175, 1319, 1568]);
      [1, 1.5, 2.76].forEach((m, i) => s.tone(root * m, 0, 0.75 - i * 0.18, 0.15 / (i + 1), { at: i * 0.025 }));
    },
    warn(s) {
      s.tone(494, 0, 0.13, 0.26, { type: 'triangle' });
      s.tone(699, 0, 0.24, 0.3, { type: 'triangle', at: 0.13 });
      s.noise(1200, 3600, 0.34, 0.12, { attack: 0.2 });
    },
    boss_roar(s) {
      s.tone(98, 34, 2.3, 0.75, { type: 'sawtooth', lp: 1500, lpTo: 160, attack: 0.22, wobble: [17, 24] });
      s.tone(147, 46, 2.0, 0.45, { type: 'sawtooth', lp: 900, lpTo: 200, attack: 0.3, wobble: [31, 34] });
      s.tone(49, 28, 2.6, 0.8, { attack: 0.1 });
      s.noise(1300, 200, 2.2, 0.6, { attack: 0.25, q: 0.6 });
      s.tone(1250, 420, 1.3, 0.09, { type: 'sawtooth', lp: 2800, attack: 0.4, at: 0.25, wobble: [41, 160] });
    },
    death(s) {
      [440, 392, 311, 233].forEach((f, i) => s.tone(f, f * 0.985, 0.95, 0.2, { type: 'triangle', at: i * 0.26 }));
      s.tone(70, 32, 1.9, 0.6);
    },
    victory(s) {
      [[0, 392], [0.16, 523], [0.32, 659], [0.48, 784], [0.8, 698], [0.96, 880], [1.28, 1047]]
        .forEach(([at, f]) => {
          s.tone(f, 0, 1.1, 0.2, { type: 'triangle', at });
          s.tone(f / 2, 0, 1.0, 0.12, { at });
        });
      [523, 659, 784].forEach((f) => s.tone(f, 0, 2.4, 0.1, { at: 1.3, attack: 0.1, type: 'triangle' }));
    },
    night_falls(s) {
      s.tone(146, 73, 2.6, 0.34, { type: 'triangle', attack: 0.4 });
      s.tone(155, 77, 2.6, 0.2, { type: 'triangle', attack: 0.6 });
      s.tone(587, 0, 1.9, 0.09, { at: 0.5 });
      s.tone(622, 0, 1.9, 0.07, { at: 0.95 });
      s.noise(260, 700, 2.4, 0.2, { attack: 1.1 });
    },
    dawn(s) {
      [294, 440, 587, 740, 880].forEach((f, i) => s.tone(f, 0, 1.6, 0.13, { at: i * 0.2, attack: 0.03, type: i < 2 ? 'triangle' : 'sine' }));
      for (let i = 0; i < 4; i++) s.tone(rand(1900, 2300), rand(2600, 3100), 0.08, 0.05, { at: 1 + i * 0.14 });
    },
  };

  for (const name in MATERIAL) {
    const m = MATERIAL[name];
    SFX['step_' + name] = (s) => {
      if (m.body) s.tone(m.body * 0.7, m.body * 0.4, m.tail, 0.15);
      s.noise(m.grit, m.grit * 0.6, m.tail, 0.17, { q: m.q, attack: m.body ? 0.003 : 0.02 });
    };
    SFX['break_' + name] = (s) => {
      if (m.body) s.tone(m.body, m.body * 0.35, 0.15, 0.42);
      s.noise(m.grit, m.grit * 0.4, m.tail * 2.2, 0.45, { q: m.q });
      for (let i = 1; i < 4; i++) {
        s.noise(m.grit * rand(0.7, 1.5), 0, 0.045, 0.24, { q: m.q * 2, at: i * rand(0.03, 0.055) });
      }
      if (m.ring) for (let i = 0; i < 3; i++) s.tone(m.ring * rand(0.8, 1.9), 0, name === 'glass' ? 0.32 : 0.07, 0.13, { at: i * 0.035 });
    };
    SFX['place_' + name] = (s) => {
      s.tone((m.body || 150) * 0.85, (m.body || 150) * 0.5, 0.09, 0.36);
      s.noise(m.grit * 0.8, m.grit * 0.5, m.tail, 0.28, { q: m.q });
      if (m.ring) s.tone(m.ring, 0, 0.1, 0.09);
    };
  }

  const MAX_LIVE = 24;
  const HEARING = 52; // blocks
  const LOUD = { boss_roar: 4, explode: 2, roar: 1.6, warn: 1.5 }; // carry further
  const WET = { portal: 0.7, plasma: 0.2, beam_charge: 0.3, robot: 0.2, crystal: 0.5, boss_roar: 0.6, night_falls: 0.7, dawn: 0.5, victory: 0.5, death: 0.5, tame: 0.4, levelup: 0.4, explode: 0.35, roar: 0.3 };
  const lastPlayed = new Map();
  let live = 0;

  function sfx(name, opts) {
    if (!ctx || ctx.state !== 'running' || masterVol <= 0) return;
    if (!Object.prototype.hasOwnProperty.call(SFX, name)) return;
    const o = opts || {};
    const t = ctx.currentTime;
    const important = name === 'hurt' || name === 'warn' || name === 'boss_roar' || name === 'victory' || name === 'death';
    if (live >= MAX_LIVE && !important) return;

    let vol = num(o.vol, 1);
    let pan = 0;
    let dist = 0;
    if (Number.isFinite(o.x) && Number.isFinite(o.z)) {
      const dx = o.x - ear.x, dy = num(o.y, ear.y) - ear.y, dz = o.z - ear.z;
      const reach = LOUD[name] || 1;
      dist = Math.hypot(dx, dy, dz) / reach;
      if (dist > HEARING) return;
      vol *= (1 / (1 + Math.pow(dist / 7, 1.6))) * (1 - dist / HEARING);
      const flat = Math.hypot(dx, dz);
      // Close sounds stay centred so they do not flip from ear to ear.
      if (flat > 0.01) pan = ((dx * ear.rx + dz * ear.rz) / flat) * 0.85 * Math.min(1, flat / 3);
    }
    if (vol < 0.004) return;

    // The same sound twice within a blink only adds mud.
    const gap = name.startsWith('step_') ? 0.09 : 0.045;
    if (t - (lastPlayed.has(name) ? lastPlayed.get(name) : -9) < gap) return;
    lastPlayed.set(name, t);

    const out = gainNode(Math.min(2, vol));
    const nodes = [out];
    let tail = out;
    if (dist > 10) { // air swallows treble
      const muffle = ctx.createBiquadFilter();
      muffle.type = 'lowpass';
      muffle.frequency.value = clamp(14000 - dist * 260, 900, 14000);
      tail.connect(muffle);
      tail = muffle;
      nodes.push(muffle);
    }
    if (pan && ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      tail.connect(panner);
      tail = panner;
      nodes.push(panner);
    }
    tail.connect(sfxBus);
    if (WET[name]) {
      const send = gainNode(WET[name], reverb);
      tail.connect(send);
      nodes.push(send);
    }

    const pitch = clamp(num(o.pitch, 1), 0.2, 4) * rand(0.94, 1.06);
    let last = null, lastEnd = 0;
    const track = (node, end) => { if (end > lastEnd) { lastEnd = end; last = node; } };
    const s = {
      tone(f, to, dur, v, x) {
        const extra = x || {};
        const at = t + (extra.at || 0);
        track(playTone(out, at, Object.assign({}, extra, { f: f * pitch, to: to ? to * pitch : 0, dur, vol: v })), at + dur);
      },
      noise(f, to, dur, v, x) {
        const extra = x || {};
        const at = t + (extra.at || 0);
        track(playNoise(out, at, Object.assign({}, extra, { f: f * pitch, to: to ? to * pitch : 0, dur, vol: v })), at + dur);
      },
    };
    SFX[name](s);
    if (!last) { nodes.forEach((n) => n.disconnect()); return; }
    live++;
    last.onended = () => {
      live--;
      nodes.forEach((n) => n.disconnect());
    };
  }

  // ------------------------------------------------------------------ music

  // Instruments. `bus` is the mood's gain node, `wet` its reverb send.
  function kalimba(mood, t, note, vol) {
    const f = midi(note);
    playTone(mood.bus, t, { f, dur: 1.5, vol, attack: 0.003 });
    playTone(mood.bus, t, { f: f * 5.42, dur: 0.13, vol: vol * 0.24, attack: 0.002 });
    playTone(mood.bus, t, { f: f * 2.003, dur: 0.6, vol: vol * 0.2, attack: 0.003, type: 'triangle' });
  }

  function pad(mood, t, notes, dur, vol, cutoff) {
    for (const note of notes) {
      const f = midi(note);
      const o = { dur, vol: vol / notes.length, attack: dur * 0.4, lp: cutoff };
      playTone(mood.bus, t, Object.assign({ f, type: 'sawtooth', detune: -6 }, o));
      playTone(mood.bus, t, Object.assign({ f, type: 'triangle', detune: 7 }, o));
    }
  }

  function glassBell(mood, t, note, vol) {
    const f = midi(note);
    playTone(mood.bus, t, { f, dur: 3.4, vol, attack: 0.02, wobble: [4.2, f * 0.003] });
    playTone(mood.bus, t, { f: f * 2.41, dur: 1.3, vol: vol * 0.25, attack: 0.01 });
  }

  function drum(mood, t, f, vol, dur) {
    playTone(mood.bus, t, { f: f * 2.1, to: f, glide: 0.07, dur: dur || 0.32, vol });
    playNoise(mood.bus, t, { f: f * 9, dur: 0.05, vol: vol * 0.35 });
  }

  // Melodies wander by scale degree and remember their last phrase, so tunes feel composed.
  const degree = (scale, root, d) => {
    const n = scale.length;
    return root + scale[((d % n) + n) % n] + 12 * Math.floor(d / n);
  };

  function makePhrase(steps, density) {
    const phrase = [];
    let d = pick([2, 3, 4, 5]);
    for (let i = 0; i < steps; i++) {
      const strong = i % 4 === 0;
      if (chance(strong ? density + 0.3 : density)) {
        phrase.push(d);
        d = clamp(d + pick([-2, -1, -1, 1, 1, 2, 3]), 0, 9);
      } else phrase.push(null);
    }
    return phrase;
  }

  const LYDIAN_FIVE = [0, 2, 4, 6, 9]; // bright, floating
  const DUSK = [0, 2, 3, 7, 8]; // hollow and uneasy

  // A struck-glass voice for the machine lands: pure, quick, slightly out of true.
  function glassPluck(mood, t, note, vol) {
    const f = midi(note);
    playTone(mood.bus, t, { f, dur: 0.85, vol, attack: 0.004, detune: rand(-5, 5) });
    playTone(mood.bus, t, { f: f * 3.01, dur: 0.22, vol: vol * 0.3, attack: 0.002 });
  }
  function subPad(mood, t, root, dur, vol) {
    playTone(mood.bus, t, { f: midi(root), dur, vol, attack: dur * 0.35 });
    playTone(mood.bus, t, { f: midi(root + 12), type: 'triangle', dur, vol: vol * 0.4, attack: dur * 0.45, lp: 420, detune: 6 });
    playTone(mood.bus, t, { f: midi(root + 19), type: 'sawtooth', dur, vol: vol * 0.16, attack: dur * 0.5, lp: 520, detune: -7 });
  }

  // Each mood: length of one step in seconds, and what to play on it.
  const MOODS = {
    title: {
      step: 0.36, wet: 0.7, level: 0.9,
      begin(m) { m.phrase = [0, null, 3, 4, null, 2, null, null, 5, null, 4, 2, null, 1, null, null]; },
      play(m, i, t) {
        const bar = Math.floor(i / 16) % 4;
        const root = [57, 53, 60, 55][bar];
        if (i % 16 === 0) pad(m, t, [root - 12, root - 5, root + 2, root + 4], 6.6, 0.17, 720);
        const d = m.phrase[i % 16];
        if (d !== null && !(bar === 3 && i % 16 > 9)) kalimba(m, t + rand(0, 0.015), degree([0, 2, 4, 7, 9], 69, d), 0.13);
        if (i % 8 === 6 && chance(0.4)) glassBell(m, t, degree([0, 2, 4, 7, 9], 81, pick([0, 1, 3])), 0.035);
      },
    },
    day: {
      step: 0.27, wet: 0.45, level: 0.8,
      begin(m) { m.a = makePhrase(16, 0.36); m.b = makePhrase(16, 0.3); },
      play(m, i, t) {
        const bar = Math.floor(i / 16);
        const section = bar % 12;
        const root = [62, 62, 57, 59][Math.floor(bar / 2) % 4];
        if (i % 32 === 0) pad(m, t, [root - 12, root - 5, root + 4], 9.4, 0.12, 560);
        if (section >= 9) return; // let the world breathe between verses
        if (i % 16 === 0 && section === 0) m.begin(m);
        const phrase = section % 4 === 2 ? m.b : m.a;
        const d = phrase[i % 16];
        if (d !== null && !(section % 4 === 3 && chance(0.3))) {
          kalimba(m, t + rand(0, 0.018), degree(LYDIAN_FIVE, 62, d), rand(0.09, 0.14));
        }
        if (i % 8 === 0) kalimba(m, t, root - 12 + (i % 16 ? 7 : 0), 0.1);
      },
    },
    night: {
      step: 0.62, wet: 0.9, level: 0.85,
      begin(m) { m.rest = 4; m.d = 3; },
      play(m, i, t) {
        if (i % 16 === 0) {
          const root = pick([38, 38, 41, 36]);
          pad(m, t, [root, root + 7, root + 15], 11.5, 0.15, 330);
        }
        if (i % 16 === 9 && chance(0.5)) { // something breathes out in the dark
          playNoise(m.bus, t, { f: 260, to: 620, dur: 3.4, vol: 0.06, attack: 1.6, q: 3.5 });
        }
        if (--m.rest > 0) return;
        glassBell(m, t + rand(0, 0.08), degree(DUSK, 62, m.d), rand(0.045, 0.085));
        m.d = clamp(m.d + pick([-3, -1, 1, 2, -2]), -2, 8);
        m.rest = pick([1, 2, 3, 6, 9]);
        if (chance(0.16)) glassBell(m, t + 0.31, degree(DUSK, 62, m.d) + 1, 0.03);
      },
    },
    scifi: {
      step: 0.17, wet: 0.65, level: 0.85,
      begin(m) { m.turn = pick([5, 7]); m.dir = 1; },
      play(m, i, t) {
        const bar = Math.floor(i / 16);
        const root = [40, 40, 43, 36, 45, 38][Math.floor(bar / 2) % 6];
        if (i % 32 === 0) {
          subPad(m, t, root, 6.6, 0.15);
          if (bar % 8 === 0) m.begin(m);
        }
        // Chord tones climb in fives or sevens over a beat of eight, so the pattern keeps turning over.
        const tones = [0, 7, 14, 16, 19, 23, 26];
        const thin = bar % 8 >= 6; // the last two bars of each verse empty out
        if ((i % 8 !== 5) && chance(thin ? 0.3 : 0.82)) {
          const step = i % m.turn;
          glassPluck(m, t + rand(0, 0.006), root + 24 + tones[bar % 4 === 3 ? m.turn - 1 - step : step], i % 8 === 0 ? 0.085 : rand(0.035, 0.06));
        }
        if (i % 32 === 20 && chance(0.6)) glassBell(m, t, root + 36 + pick([2, 7, 11, 14]), 0.04);
      },
    },
    scifi_night: {
      step: 0.41, wet: 1, level: 0.85,
      begin() {},
      play(m, i, t) {
        const root = [35, 35, 38, 34][Math.floor(i / 24) % 4];
        if (i % 24 === 0) subPad(m, t, root, 11.5, 0.17);
        if (i % 24 === 12) playNoise(m.bus, t, { f: 1900, to: 700, dur: 4, vol: 0.03, attack: 1.8, q: 6 });
        // A lonely beacon: three notes, then a long wait.
        const call = i % 24;
        if (call === 4 || call === 5 || call === 7) glassPluck(m, t, root + 36 + { 4: 3, 5: 10, 7: 2 }[call], 0.065);
        if (call === 10 && chance(0.6)) glassPluck(m, t, root + 48 + 2, 0.022); // its echo from far away
        if (chance(0.05)) playTone(m.bus, t, { f: rand(1500, 2600), dur: 0.05, vol: 0.02, type: 'square', lp: 3000 });
      },
    },
    cave: {
      step: 0.5, wet: 1.1, level: 0.9,
      begin() {},
      play(m, i, t) {
        if (i % 14 === 0) {
          const f = midi(pick([31, 31, 33, 29]));
          playTone(m.bus, t, { f, type: 'sawtooth', dur: 9.5, vol: 0.15, attack: 3.4, lp: 190, detune: -9 });
          playTone(m.bus, t, { f: f * 1.5, type: 'sawtooth', dur: 9, vol: 0.07, attack: 4, lp: 230, detune: 8 });
        }
        if (chance(0.17)) { // drip, sometimes with an answering drip
          const f = rand(750, 1500);
          const at = t + rand(0, 0.4);
          playTone(m.bus, at, { f, to: f * 1.7, dur: 0.07, vol: 0.09 });
          if (chance(0.4)) playTone(m.bus, at + 0.17, { f: f * 1.2, to: f * 2, dur: 0.05, vol: 0.05 });
        }
        if (chance(0.025)) playTone(m.bus, t, { f: 72, to: 46, dur: 3, vol: 0.14, attack: 0.9, type: 'triangle' });
        if (chance(0.035)) glassBell(m, t, degree(DUSK, 67, pick([0, 1, 3, 4])), 0.035);
      },
    },
    boss: {
      step: 0.113, wet: 0.28, level: 1,
      begin() {},
      play(m, i, t) {
        const s = i % 16;
        const bar = Math.floor(i / 16);
        const root = [38, 38, 41, 37][Math.floor(bar / 2) % 4];
        // A limping 3+3+2 pulse with rolling toms on every fourth bar.
        if (s === 0 || s === 6 || s === 12 || (bar % 2 === 1 && s === 14)) drum(m, t, 52, 0.55, 0.34);
        if (s === 4 || s === 10) drum(m, t, 96, 0.26, 0.2);
        if (bar % 4 === 3 && s >= 8) drum(m, t, 150 - (s - 8) * 9, 0.15 + (s - 8) * 0.012, 0.16);
        if (s % 2 === 0) playNoise(m.bus, t, { f: 7200, dur: s % 4 ? 0.035 : 0.075, vol: 0.055, type: 'highpass' });
        if (s % 2 === 0) {
          const hop = [0, 0, 12, 0, 7, 0, 10, 1][s / 2];
          playTone(m.bus, t, { f: midi(root + hop), type: 'sawtooth', dur: 0.19, vol: 0.15, lp: 950, lpTo: 200, q: 3 });
        }
        if (s === 0 && bar % 2 === 0) pad(m, t, [root + 12, root + 19, root + 24, root + 27], 3.5, 0.14, 900);
        if (bar % 8 >= 4 && s % 4 === 2) {
          const d = [4, 3, 5, 2, 4, 6, 3, 1][(bar % 2) * 4 + ((s - 2) / 4)];
          playTone(m.bus, t, { f: midi(degree([0, 1, 3, 5, 7, 8, 10], root + 24, d)), type: 'square', dur: 0.42, vol: 0.055, lp: 1900, attack: 0.012 });
        }
      },
    },
  };

  let wantedMood = 'none';
  let active = null; // the mood being composed right now

  function startMood(name) {
    const t = ctx.currentTime;
    if (active) {
      const old = active;
      old.fade.gain.cancelScheduledValues(t);
      old.fade.gain.setTargetAtTime(0, t, 1.1);
      // Notes already scheduled ring out under the fade, then the bus is released.
      setTimeout(() => { old.fade.disconnect(); old.bus.disconnect(); }, 9000);
      active = null;
    }
    const def = MOODS[name];
    if (!def) return;
    const fade = gainNode(0, musicBus);
    const send = gainNode(def.wet, reverb);
    fade.connect(send);
    const bus = gainNode(def.level, fade);
    fade.gain.setValueAtTime(0, t);
    fade.gain.setTargetAtTime(1, t + 0.1, name === 'boss' ? 0.35 : 1.4);
    // One instance per start, so a fading mood keeps its own buses.
    active = Object.assign({}, def, { name, bus, fade, i: 0, next: t + 0.25 });
    active.begin(active);
  }

  function tickMusic() {
    if (!ctx || !active || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    if (musicVol <= 0 || masterVol <= 0) { active.next = now + 0.2; return; }
    if (active.next < now) active.next = now + 0.05; // tab was asleep: do not play catch-up
    // Background tabs only tick once a second, hence the long look-ahead.
    while (active.next < now + 1.3) {
      active.play(active, active.i, active.next);
      active.i++;
      active.next += active.step;
    }
  }

  function mood(name) {
    let next = name;
    if (!name || name === 'none') next = 'none';
    // A mood this file has never heard of still gets fitting music.
    else if (!Object.prototype.hasOwnProperty.call(MOODS, name)) next = /night|dark/i.test(String(name)) ? 'night' : 'day';
    if (next === wantedMood) return;
    wantedMood = next;
    if (ctx) startMood(next);
  }

  function volume(m, mus) {
    masterVol = clamp(num(m, masterVol), 0, 1);
    musicVol = clamp(num(mus, musicVol), 0, 1);
    if (!ctx) return;
    // Squared: slider travel then matches how loud it feels.
    master.gain.setTargetAtTime(masterVol * masterVol * 1.2, ctx.currentTime, 0.04);
    musicBus.gain.setTargetAtTime(musicVol * musicVol * 1.3, ctx.currentTime, 0.08);
  }

  function listener(x, y, z, yaw) {
    ear.x = num(x, 0);
    ear.y = num(y, 0);
    ear.z = num(z, 0);
    const a = num(yaw, 0);
    ear.rx = Math.cos(a);
    ear.rz = -Math.sin(a);
  }

  GW.Audio = {
    init() { init(); volume(masterVol, musicVol); },
    sfx, listener, mood, volume,
    names: Object.keys(SFX),
  };
})();
