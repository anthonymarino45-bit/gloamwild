// Gloamwild game loop: player, building, combat, items, saving.
(() => {
  'use strict';
  const GW = window.GW, M4 = GW.M4, W = GW.world, R = GW.R, B = GW.B, Inv = GW.Inv, UI = GW.UI, Audio = GW.Audio;
  const SAVE = 'gloamwild-save-v1', SET = 'gloamwild-settings-v1', DAY = 780, REACH = 5.2;
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
  };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), rnd = (a = 1, b = 0) => b + Math.random() * (a - b);
  const fl = Math.floor;

  // ---------------------------------------------------------------- state
  const time = GW.time = { day: 0, // shown to players as day + 1
    t: .06, night: 0, elapsed: 0 };
  let myId = store.get('gloamwild-id'); if (!myId) store.set('gloamwild-id', myId = Math.random().toString(36).slice(2, 12));
  const player = GW.player = {
    id: myId, pos: [0, 60, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, hp: 100, maxHp: 100, food: 100, stamina: 100, onGround: false, inWater: false, dead: false, armor: 0, riding: null, swings: 0,
    eye() { return [player.pos[0], player.pos[1] + eyeH, player.pos[2]]; },
    hurt(d, from, cause) {
      if (player.dead || game.state === 'title' || game.state === 'won' || invuln > 0) return;
      d = Math.max(1, d * (1 - clamp(player.armor, 0, .8)));
      player.hp -= d; invuln = .65; sinceHurt = 0; R.hurt = Math.min(1, .45 + d / 40); R.shake(Math.min(.8, .25 + d / 50));
      UI.damageFlash(); Audio.sfx('hurt');
      if (from) { const p = from.pos || from, dx = player.pos[0] - p[0], dz = player.pos[2] - p[2], l = Math.hypot(dx, dz) || 1; player.vel[0] += dx / l * 5; player.vel[2] += dz / l * 5; player.vel[1] = Math.max(player.vel[1], 3); }
      if (player.hp <= 0) die(cause);
    },
    heal(n) { if (!player.dead) player.hp = Math.min(player.maxHp, player.hp + n); },
    knock(x, y, z) { player.vel[0] += x; player.vel[1] += y; player.vel[2] += z; player.onGround = false; },
  };
  GW.players = [player];
  let eyeH = 1.62, invuln = 0, sinceHurt = 99, airT = 0, fallTop = 0, breath = 12, spawnPt = [0, 60, 0], seed = 1, deathCause = '', lavaT = 0, stepD = 0, dashT = 0, coyote = 0;
  let mine = null, swingT = 1, attackCd = 0, useCd = 0, bob = 0, bobA = 0, fovKick = 0, hook = null, gliding = false, slow = 0, equipT = 0, lastHeld = null, saveT = 0, waiting = false, autosaveOk = true;
  const drops = [], shots = [], chests = new Map(), waterQ = [], leafQ = [], placedAt = new Map();
  let openChest = null, worldV = 2;

  const settings = Object.assign({ sens: 1, volume: .8, music: .5, viewDist: 7, fov: 75, padSens: 1, padInvert: false, rumble: true }, store.get(SET));

  const game = GW.game = {
    state: 'title', settings, onEvent: null,
    isCoop: () => !!GW.Net && GW.Net.mode !== 'solo',
    applySettings() { settings.viewDist = clamp(settings.viewDist | 0, 4, 10); Audio.volume(settings.volume, settings.music); store.set(SET, settings); },
    toast: (t) => UI.toast(t),
    hasSave: () => !!store.get(SAVE),
    // Creature loot: in co-op every player gets their own copy.
    giveDrop(x, y, z, key, n) { addDrop(x, y, z, key, n); if (GW.Net) GW.Net.broadcastDrop(x, y, z, key, n); },
    summonBoss() { const a = GW.worldgen.altar(); GW.Creatures.summonBoss(a[0], a[1], a[2]); game.toast('The sky goes dark. Vorrakai has come.'); },
    bossDefeated() { if (GW.Net) GW.Net.broadcast({ t: 'won' }); win(); },
    explode, sprinkleSave: save,
    newGame(s) { start({ seed: hashSeed(s), gv: 2 }); },
    continueGame() { const s = store.get(SAVE); if (s) start(s); },
    startAsGuest(w) { start(w, true); },
    worldPacket: () => ({ seed, gv: worldV, edits: W.exportEdits(), time: { day: time.day, t: time.t }, spawn: spawnPt, creatures: GW.Creatures.serialize() }),
    resume() { UI.close(); closeChest(); UI.show(null); if (player.dead) return; game.state = 'playing'; lock(); },
    pause() { if (game.state !== 'playing' && game.state !== 'menu') return; UI.close(); closeChest(); game.state = 'paused'; unlock(); UI.show('pause'); save(); },
    respawn() {
      player.dead = false; player.hp = player.maxHp; player.food = Math.max(60, player.food); player.stamina = 100; player.vel.fill(0); player.riding = null; hook = null; invuln = 3;
      player.pos = spawnPt.slice(); fallTop = player.pos[1]; waiting = true; UI.show(null); game.state = 'playing'; lock();
    },
    quitToTitle() { save(); if (GW.Net) GW.Net.leave(); toTitle(); },
    toTitle, addDrop, addShot, chests,
    placeEffect(x, y, z, id) { const b = GW.blocks[id]; Audio.sfx('place_' + b.sound, { x: x + .5, y, z: z + .5 }); },
    breakEffect,
  };
  function hashSeed(s) {
    if (typeof s === 'number' && isFinite(s)) return s >>> 0 || 1;
    s = String(s ?? '').trim(); if (!s) return (Math.random() * 4294967295) >>> 0 || 1;
    if (/^\d+$/.test(s)) return Number(s) >>> 0 || 1;
    let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0 || 1;
  }

  function start(s, guest) {
    seed = s.seed; worldV = s.gv || 1; // worlds saved before the big expansion keep their old terrain
    W.reset(seed, worldV); W.importEdits(s.edits);
    GW.Creatures.reset(); drops.length = shots.length = waterQ.length = leafQ.length = 0; chests.clear(); placedAt.clear(); R.clearParticles();
    for (const [k, v] of s.chests || []) chests.set(k, v);
    Object.assign(time, { day: 0, t: .06 }, s.time);
    spawnPt = s.spawn || GW.worldgen.spawn(); spawnPt = spawnPt.map(Number);
    const p = s.player;
    Object.assign(player, { hp: 100, food: 100, stamina: 100, dead: false, riding: null, yaw: 0, pitch: 0 });
    player.pos = p ? p.pos.slice() : [spawnPt[0] + (guest ? rnd(2, -2) : 0), spawnPt[1], spawnPt[2] + (guest ? rnd(2, -2) : 0)];
    if (p) { player.hp = p.hp || 100; player.food = p.food ?? 100; player.yaw = p.yaw || 0; }
    player.vel.fill(0); fallTop = player.pos[1]; hook = null; mine = null; waiting = true; invuln = 3; breath = 12; sky.eclipse = 0;
    if (s.inv) Inv.restore(s.inv); else { Inv.clear(); Inv.add('berry', 5); Inv.add('lantern', 1); }
    if (s.creatures) GW.Creatures.restore(s.creatures);
    loadJobs(s.jobs); hasFurnace = !!s.furn; game.won = !!s.won; saveT = 0; autosaveOk = true;
    UI.show(null); UI.close(); game.state = 'playing'; lock();
    if (!p) setTimeout(() => UI.toast('Gather wood, build a shelter, and light it before dusk.'), 2500);
  }
  function save() {
    if (game.state === 'title') return;
    const p = { pos: player.pos.map((v) => +v.toFixed(2)), hp: player.dead ? 100 : player.hp, food: player.food, yaw: player.yaw };
    if (player.dead) p.pos = spawnPt.slice();
    if (GW.Net && GW.Net.mode === 'guest') { store.set('gloamwild-guest-' + seed, { inv: Inv.serialize(), player: p, jobs, furn: hasFurnace }); return; }
    const ok = store.set(SAVE, { v: 1, gv: worldV, seed, edits: W.exportEdits(), chests: [...chests], time: { day: time.day, t: time.t }, spawn: spawnPt, player: p, inv: Inv.serialize(), creatures: GW.Creatures.serialize(), won: game.won, jobs, furn: hasFurnace });
    if (!ok && autosaveOk) { autosaveOk = false; UI.toast('This browser could not save your world.'); }
  }
  game.guestSave = (s) => store.get('gloamwild-guest-' + s);
  function toTitle() {
    UI.close(); closeChest(); unlock(); player.riding = null; player.dead = false; game.state = 'title'; titleWorld(); UI.show('title');
  }
  function titleWorld() {
    W.reset(20261222); GW.Creatures.reset(); drops.length = shots.length = 0; R.clearParticles();
    const s = GW.worldgen.spawn(); player.pos = [s[0], s[1], s[2]]; time.t = .43; time.day = 1; player.vel.fill(0); sky.eclipse = .2;
  }
  function die(cause) {
    player.hp = 0; player.dead = true; deathCause = cause || 'The wilds'; game.deathCause = deathCause; game.state = 'dead'; if (player.riding) dismount(); UI.close(); closeChest(); unlock(); Audio.sfx('death');
    // Half of every loose stack falls where you died; gear, tools and quest items stay with you.
    for (let i = 0; i < 36; i++) {
      const s = Inv.slots[i]; if (!s) continue; const it = GW.items[s.key]; if (!it || !['block', 'material', 'food'].includes(it.type) || s.key === 'heartshard' || s.key.endsWith('_core')) continue;
      const n = fl(s.n / 2); if (!n) continue; s.n -= n; addDrop(player.pos[0], player.pos[1] + 1, player.pos[2], s.key, n);
    }
    UI.show('dead', { cause: deathCause });
  }
  function win() { if (game.won && game.state === 'won') return; if (!game.won) game.giveItem('wyrm_crown', 1); game.won = true; save(); setTimeout(() => { if (game.state === 'title') return; UI.close(); game.state = 'won'; unlock(); Audio.sfx('victory'); UI.show('won'); }, 3500); }
  game.win = win;

  // ---------------------------------------------------------------- input
  const canvas = document.getElementById('view'), keys = new Set(), mouse = { l: false, r: false };
  let locked = false, everLocked = false, lockFails = 0, freeLook = false, mx = 0, my = 0, tapW = 0, dblSprint = false;
  function lock() { keys.clear(); mouse.l = mouse.r = false; if (locked || freeLook || GW.Pad.active) return; try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(lockFail); } catch { lockFail(); } }
  function lockFail() { if (!everLocked && ++lockFails >= 3) freeLook = true; }
  function unlock() { keys.clear(); mouse.l = mouse.r = false; if (document.pointerLockElement) document.exitPointerLock(); }
  document.addEventListener('pointerlockerror', lockFail);
  document.addEventListener('pointerlockchange', () => {
    const was = locked; locked = document.pointerLockElement === canvas; if (locked) everLocked = true;
    if (was && !locked && game.state === 'playing') game.pause();
  });
  document.addEventListener('mousemove', (e) => {
    if (game.state !== 'playing' || !(locked || freeLook)) return;
    if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return; // some browsers report a jump after focus changes
    const s = .0022 * settings.sens; player.yaw -= e.movementX * s; player.pitch = clamp(player.pitch - e.movementY * s, -1.55, 1.55);
    mx = e.clientX / innerWidth; my = e.clientY / innerHeight;
  });
  canvas.addEventListener('mousedown', (e) => {
    if (game.state !== 'playing') return; e.preventDefault();
    if (!locked && !freeLook) { lock(); return; }
    if (e.button === 0) { mouse.l = true; primary(); } else if (e.button === 2) { mouse.r = true; useCd = 0; } else if (e.button === 1) pickBlock();
  });
  addEventListener('mouseup', (e) => { if (e.button === 0) { mouse.l = false; stopMining(); } if (e.button === 2) mouse.r = false; });
  addEventListener('contextmenu', (e) => { if (game.state !== 'title') e.preventDefault(); });
  addEventListener('wheel', (e) => { if (game.state === 'playing') Inv.selected = (Inv.selected + (e.deltaY > 0 ? 1 : 8)) % 9; }, { passive: true });
  addEventListener('blur', () => { keys.clear(); mouse.l = mouse.r = false; });
  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  addEventListener('keydown', (e) => {
    if (typing(e)) return;
    const c = e.code;
    if (game.state === 'playing') {
      if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'Slash', 'AltLeft'].includes(c)) e.preventDefault();
      if (e.repeat) return;
      keys.add(c);
      if (c === 'KeyW') { const n = performance.now(); if (n - tapW < 260) dblSprint = true; tapW = n; }
      if (/^Digit[1-9]$/.test(c)) Inv.selected = +c[5] - 1;
      else if (c === 'KeyE') menu('inventory', { bench: nearBench() });
      else if (c === 'KeyB') menu('bestiary'); else if (c === 'KeyM') menu('map');
      else if (c === 'Escape' || c === 'KeyP') game.pause();
      else if (c === 'KeyQ') dash();
      else if (c === 'KeyF') interactOnly();
      else if (c === 'KeyX') dropHeld(e.shiftKey);
      else if ((c === 'KeyT' || c === 'Enter') && game.isCoop()) { e.preventDefault(); menuState(); UI.openChat(); }
      else if (c === 'KeyC' && player.riding) dismount();
    } else if (game.state === 'menu') {
      if (e.repeat) return;
      if (c === 'KeyE' || c === 'KeyB' || c === 'KeyM' || c === 'Escape') { e.preventDefault(); game.resume(); }
    } else if (game.state === 'paused' && c === 'Escape' && !e.repeat) game.resume();
  });
  addEventListener('keyup', (e) => { keys.delete(e.code); if (e.code === 'KeyW') dblSprint = false; });
  // Actions shared with the controller module.
  game.input = {
    primary(on) { mouse.l = on; if (on) { updateAim(); primary(); } else stopMining(); },
    secondary(on) { mouse.r = on; if (on) useCd = Math.min(useCd, 0); },
    hotbar(d) { Inv.selected = (Inv.selected + d + 9) % 9; }, release() { mouse.l = mouse.r = false; stopMining(); }, aimingAtFoe: () => !!aim.foe,
    act(a) {
      if (a === 'inventory') menu('inventory', { bench: nearBench() }); else if (a === 'map' || a === 'bestiary') menu(a); else if (a === 'pause') game.pause(); else if (a === 'dash') dash(); else if (a === 'dismount') dismount();
      else if (a === 'interact') interactOnly(); else if (a === 'drop') dropHeld(false); else if (a === 'pick') { updateAim(); pickBlock(); } else if (a === 'chat' && game.isCoop()) { menuState(); UI.openChat(); }
    },
  };
  function menuState() { game.state = 'menu'; stopMining(); unlock(); }
  function menu(name, data) { menuState(); Audio.sfx('ui'); UI.open(name, data); }
  function nearBench() {
    const [x, y, z] = player.pos.map(fl);
    for (let dy = -2; dy <= 3; dy++) for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) if (W.get(x + dx, y + dy, z + dz) === B.WORKBENCH) return true;
    return false;
  }
  game.nearBench = nearBench;

  // ---------------------------------------------------------------- movement
  const HW = .3;
  const collides = (x, y, z, h) => W.hits(x - HW, y, z - HW, x + HW, y + h, z + HW);
  function moveAxis(a, d) {
    const p = player.pos; if (!d) return false; const o = p[a], stuck = collides(p[0], p[1], p[2], 1.8); p[a] = o + d;
    if (!collides(p[0], p[1], p[2], 1.8)) return false;
    if (stuck && !(a === 1 && d < 0)) return false; // a door closed on you: let yourself out
    let lo = 0, hi = 1; for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; p[a] = o + d * m; if (collides(p[0], p[1], p[2], 1.8)) hi = m; else lo = m; }
    p[a] = o + d * lo; return true;
  }
  // Walk up stairs, slabs and rugs without jumping.
  function stepUp(a, want) {
    const p = player.pos, y = p[1], o = p[a]; p[1] = y + .56; p[a] = want;
    if (!collides(p[0], p[1], p[2], 1.8)) { moveAxis(1, -.56); const rise = p[1] - y; if (rise > .01) { eyeH -= rise; return true; } }
    p[1] = y; p[a] = o; return false;
  }
  let bumped = false;
  const charm = () => { const c = Inv.gear.charm; return c && (c.key || c); };
  let jetting = false, jetS = 0, denied = 0, climbS = 0;
  const hasGlider = () => Inv.count('glider') > 0 || (Inv.gear.charm && (Inv.gear.charm.key || Inv.gear.charm) === 'glider');
  function dash() {
    if (dashT > 0 || player.riding) return; if (player.stamina < 25) { UI.staminaFlash?.(); return; }
    let f = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0), s = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0); if (!f && !s) { s = GW.Pad.move[0]; f = GW.Pad.move[1]; } if (!f && !s) f = -1;
    const l = Math.hypot(f, s), sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
    player.vel[0] = (-sy * f + cy * s) / l * 15; player.vel[2] = (-cy * f - sy * s) / l * 15; if (player.onGround) player.vel[1] = 3.2;
    player.stamina -= 25; dashT = .55; invuln = Math.max(invuln, .3); Audio.sfx('swing', { pitch: .6 }); R.burst(player.pos[0], player.pos[1] + .3, player.pos[2], 10, { r: .8, g: .85, b: .9, speed: 2, size: .12, life: .4, gravity: 1 });
  }
  function dismount() { const c = player.riding; if (!c) return; player.riding = null; c.riderId = null; player.pos = [c.x, c.y + c.h * .8, c.z]; if (collides(...player.pos, 1.8)) player.pos[1] += 1; player.vel = [0, 4, 0]; fallTop = player.pos[1]; if (GW.Net) GW.Net.toHost({ t: 'dismount', id: c.id }); }

  function movePlayer(dt) {
    const p = player.pos, v = player.vel, live = game.state === 'playing';
    const K = (k) => live && (keys.has(k) || GW.Pad.keys.has(k)), pm = GW.Pad.move;
    let f = (K('KeyW') || K('ArrowUp') ? 1 : 0) - (K('KeyS') || K('ArrowDown') ? 1 : 0), s = (K('KeyD') || K('ArrowRight') ? 1 : 0) - (K('KeyA') || K('ArrowLeft') ? 1 : 0);
    if (live && !f && !s) { s = pm[0]; f = pm[1]; }
    const jump = K('Space'), sneak = K('KeyC') || K('ControlLeft'), l = Math.max(1, Math.hypot(f, s)); f /= l; s /= l;
    const sprint = (K('ShiftLeft') || dblSprint) && f > 0 && player.stamina > 1 && player.food > 6 && !sneak;
    if (!W.loaded(p[0], p[2])) { v.fill(0); return; }
    dashT = Math.max(0, dashT - dt); slow = Math.max(0, slow - dt);
    if (player.slowT > 0) player.slowT -= dt;

    if (player.riding) {
      const c = player.riding; if (c.dead || !GW.Creatures.list.includes(c)) { dismount(); return; }
      GW.Creatures.rideControl(c, dt, { fwd: f, strafe: s, jump, sprint: K('ShiftLeft'), yaw: player.yaw, pitch: player.pitch });
      p[0] = c.x; p[1] = c.y + c.h * .82; p[2] = c.z; v.fill(0); fallTop = p[1]; player.onGround = true; gliding = false; bobA *= .9;
      return;
    }
    const feet = W.get(fl(p[0]), fl(p[1] + .3), fl(p[2])), mid = W.get(fl(p[0]), fl(p[1] + 1), fl(p[2])), liq = (i) => GW.blocks[i].kind === 'liquid';
    const was = player.inWater; player.inWater = liq(feet) || liq(mid);
    if (player.inWater && !was && v[1] < -5) { Audio.sfx('splash'); R.burst(p[0], p[1] + .6, p[2], 24, { r: .5, g: .8, b: .9, speed: 4, size: .09, life: .6 }); }
    if (feet === B.MAGMA || mid === B.MAGMA) { lavaT -= dt; if (lavaT <= 0) { lavaT = .5; invuln = 0; player.hurt(9, null, 'Molten rock'); } }

    let speed = sneak ? 1.9 : sprint ? 6.9 : 4.6; if (player.slowT > 0) speed *= .4; if (player.inWater) speed *= .62;
    const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw), wx = (-sy * f + cy * s) * speed, wz = (-cy * f - sy * s) * speed;
    const acc = dashT > .3 ? 1.5 : player.onGround ? 14 : player.inWater ? 6 : gliding ? 2.2 : 4.5, k = 1 - Math.exp(-acc * dt);
    const gs = gliding ? 1.9 : 1;
    v[0] += (wx * gs - v[0]) * k; v[2] += (wz * gs - v[2]) * k;
    if (sprint && (f || s)) player.stamina = Math.max(0, player.stamina - dt * 7); else if (!jetting) player.stamina = Math.min(100, player.stamina + dt * (player.food > 10 ? 16 : 6));

    gliding = false; jetting = false; denied -= dt; coyote = player.onGround ? .1 : coyote - dt;
    if (hook) {
      const d = [hook.x - p[0], hook.y - p[1] - 1, hook.z - p[2]], L = Math.hypot(...d); hook.t += dt;
      if (L < 1.6 || hook.t > 2.6 || (jump && hook.t > .25)) { if (v[1] < 7) v[1] = 7; hook = null; fallTop = p[1]; }
      else for (let i = 0; i < 3; i++) v[i] += (d[i] / L * 21 - v[i]) * Math.min(1, dt * 7);
      fallTop = p[1];
    } else if (player.inWater) {
      v[1] += (-3 - v[1]) * Math.min(1, dt * 2.2); if (jump) v[1] += dt * 26; if (sneak) v[1] -= dt * 14; v[1] = clamp(v[1], -6, 4.6); fallTop = p[1];
      if (jump && !liq(mid) && (f || s)) v[1] = Math.max(v[1], 6.2);
    } else if (GW.blocks[feet].climb || GW.blocks[mid].climb || GW.blocks[W.get(fl(p[0]), fl(p[1] + .05), fl(p[2]))].climb) {
      const want = jump || (bumped && (f || s)) ? 3.6 : sneak ? 0 : player.onGround ? -1 : -2.6; v[1] += (want - v[1]) * Math.min(1, dt * 14); fallTop = p[1]; airT = 0;
      if (Math.abs(v[1]) > 1 && !player.onGround && (climbS -= dt * Math.abs(v[1])) < 0) { climbS = 1.5; Audio.sfx('step_wood', { vol: .4 }); }
    } else {
      v[1] -= 25 * dt;
      if (jump && coyote > 0 && v[1] < 1) { v[1] = 8.7; coyote = 0; Audio.sfx('jump'); airT = 0; }
      airT = player.onGround ? 0 : airT + dt;
      if (jump && airT > .28 && charm() === 'jetpack') {
        if (player.stamina > 1) {
          jetting = true; player.stamina = Math.max(0, player.stamina - dt * 15); v[1] = Math.min(6.4, v[1] + dt * 46); fallTop = p[1];
          if ((jetS -= dt) <= 0) { jetS = .12; Audio.sfx('jetpack', { vol: .5 }); }
          for (const sd of [-.16, .16]) R.particle({ x: p[0] + cy * sd + sy * .25, y: p[1] + .75, z: p[2] - sy * sd + cy * .25, vx: rnd(.5, -.5), vy: -5, vz: rnd(.5, -.5), life: .35, size: .12, r: .3, g: .9, b: 1, glow: 1 });
        } else if (denied <= 0) { denied = 1; UI.staminaFlash?.(); }
      }
      if (jump && !jetting && v[1] < -.5 && airT > .35 && hasGlider()) { gliding = true; v[1] = Math.max(v[1], -2.1); fallTop = p[1]; }
      v[1] = Math.max(v[1], -52);
    }
    const n = Math.max(1, Math.ceil(Math.hypot(v[0], v[1], v[2]) * dt / .35)), h = dt / n, preY = v[1]; let hitG = false; bumped = false;
    for (let i = 0; i < n; i++) {
      const y0 = p[1];
      if (moveAxis(1, v[1] * h)) { if (v[1] < 0) hitG = true; v[1] = 0; }
      for (const a of [0, 2]) {
        const o = p[a];
        if (sneak && player.onGround) { p[a] += v[a] * h; const edge = !collides(p[0], p[1] - .1, p[2], 1.8); p[a] = o; if (edge) { v[a] = 0; continue; } }
        if (moveAxis(a, v[a] * h)) { if (player.onGround && !hook && !sneak && stepUp(a, o + v[a] * h)) continue; if (hook) { hook.t += .03; } v[a] = 0; bumped = true; }
      }
      void y0;
    }
    const wasG = player.onGround; player.onGround = hitG;
    if (hitG) {
      if (!wasG) { const fall = fallTop - p[1]; if (fall > .8) { Audio.sfx('land', { vol: Math.min(1, fall / 6) }); landKick = Math.min(.25, fall * .04); } if (fall > 4.6 && preY < -10) { invuln = 0; player.hurt((fall - 4) * 5.5, null, 'A long fall'); } }
      fallTop = p[1];
    } else fallTop = Math.max(fallTop, p[1]);
    const hs = Math.hypot(v[0], v[2]);
    bobA += ((hitG && hs > .6 ? Math.min(1, hs / 6) : 0) - bobA) * Math.min(1, dt * 9); bob += hs * dt * 1.75;
    if (hitG) { stepD += hs * dt; if (stepD > 2.1) { stepD = 0; const b = GW.blocks[W.get(fl(p[0]), fl(p[1] - .2), fl(p[2]))]; if (b.sound) Audio.sfx('step_' + b.sound, { vol: sneak ? .2 : .55 }); } }
    fovKick += (((sprint && hs > 5 ? .09 : 0) + (gliding ? .12 : 0) + (jetting ? .08 : 0) + (hook ? .15 : 0) + (dashT > .3 ? .12 : 0)) - fovKick) * Math.min(1, dt * 8);
    eyeH += ((sneak ? 1.38 : 1.62) - eyeH) * Math.min(1, dt * 12);
  }
  let landKick = 0;

  function vitals(dt) {
    invuln = Math.max(0, invuln - dt); sinceHurt += dt; R.hurt = Math.max(player.hp < 25 ? .28 + .12 * Math.sin(time.elapsed * 5) : 0, R.hurt - dt * 1.6);
    const act = Math.hypot(player.vel[0], player.vel[2]) > 5 ? 2.2 : 1; player.food = Math.max(0, player.food - dt * .075 * act);
    if (player.food > 40 && sinceHurt > 5 && player.hp < player.maxHp) { player.hp = Math.min(player.maxHp, player.hp + dt * 2.4); player.food = Math.max(0, player.food - dt * .22); }
    if (player.food <= 0) { player.starve = (player.starve || 0) + dt; if (player.starve > 3) { player.starve = 0; if (player.hp > 8) player.hurt(3, null, 'Hunger'); } }
    const e = player.eye(), under = GW.blocks[W.get(...e.map(fl))].id === B.WATER;
    if (under) { breath -= dt; if (breath < 0) { breath = 1.2; invuln = 0; player.hurt(7, null, 'The deep water'); } } else breath = Math.min(12, breath + dt * 5);
    player.breath = breath / 12;
    const a = Inv.gear.armor, it = a && GW.items[a.key || a]; let ar = it ? it.armor || 0 : 0; if (ar > 1) ar /= 100; player.armor = ar;
    if (player.pos[1] < -8) { invuln = 0; player.hurt(999, null, 'The void below'); }
  }

  // ---------------------------------------------------------------- mining and building
  const lookDir = () => { const c = Math.cos(player.pitch); return [-Math.sin(player.yaw) * c, Math.sin(player.pitch), -Math.cos(player.yaw) * c]; };
  let aim = { block: null, foe: null };
  function updateAim() {
    const e = player.eye(), d = lookDir();
    aim.block = W.raycast(...e, ...d, REACH); aim.foe = GW.Creatures.raycast(...e, ...d, 4.4);
    if (aim.foe && player.riding === aim.foe.creature) aim.foe = null;
    if (aim.foe && aim.block && aim.block.dist < aim.foe.dist && GW.blocks[aim.block.id].solid) aim.foe = null;
  }
  const heldItem = () => { const h = Inv.held(); return h ? GW.items[h.key] : null; };
  const spared = (c) => c.isEgg || c.captive;
  function primary() { if (aim.foe) attack(); }
  function attack() {
    if (attackCd > 0) return; const it = heldItem(), c = aim.foe.creature; if (spared(c)) { attackCd = .4; swing(); return; }
    let dmg = it && it.damage ? it.damage : 3; if (it && (it.ranged || it.key === 'sunbow')) dmg = 3;
    const crit = player.vel[1] < -1.5 && !player.onGround && !player.inWater; if (crit) dmg *= 1.5;
    attackCd = (it && it.cooldown) || .42; swing(); const d = lookDir();
    hitCreature(c, dmg, d[0], d[2], crit, aim.foe.dist);
  }
  function hitCreature(c, dmg, dx, dz, crit, dist) {
    dmg = Math.round(dmg * (.92 + Math.random() * .16) * 10) / 10;
    if (GW.Net && GW.Net.mode === 'guest') { GW.Net.toHost({ t: 'hit', id: c.id, d: dmg, dx, dz }); c.flash = .2; } else GW.Creatures.hit(c, dmg, dx, dz, { player });
    Audio.sfx(crit ? 'crit' : 'hit', { x: c.x, y: c.y, z: c.z }); R.shake(crit ? .22 : .1);
    const s = R.project(c.x, c.y + c.h * (c.h > 4 ? .5 : .9), c.z); if (s) UI.damageNumber(s[0], s[1], Math.round(dmg), crit); void dist;
  }
  function swing() { swingT = 0; player.swings++; Audio.sfx('swing', { vol: .5 }); }
  function stopMining() { if (mine) { mine = null; UI.mining(0); } }
  function mineTime(b, it) {
    if (!isFinite(b.hard)) return Infinity;
    const right = it && it.tool && it.tool === b.tool, sp = right ? it.speed || 1 : 1, tier = right ? it.tier || 0 : 0;
    return Math.max(.05, b.hard / sp * (b.tier > tier ? 3.2 : 1));
  }
  function mining(dt) {
    if (!mouse.l || game.state !== 'playing') return stopMining();
    if (aim.foe) { attack(); return stopMining(); }
    const h = aim.block; if (!h) { if (attackCd <= 0 && swingT >= 1 && !mine) { swing(); attackCd = .35; } return stopMining(); }
    if (!mine || mine.x !== h.x || mine.y !== h.y || mine.z !== h.z || mine.id !== h.id) mine = { x: h.x, y: h.y, z: h.z, id: h.id, p: 0, s: 0 };
    const b = GW.blocks[h.id], T = mineTime(b, heldItem()); if (!isFinite(T)) { UI.mining(0); return; }
    mine.p += dt / T; mine.s -= dt; UI.mining(Math.min(1, mine.p));
    if (mine.s <= 0) {
      mine.s = .24; swingT = 0; player.swings++; Audio.sfx('step_' + b.sound, { vol: .7, pitch: .8 }); const c = tileColor(h.id);
      R.burst(h.x + .5 + h.nx * .52, h.y + .5 + h.ny * .52, h.z + .5 + h.nz * .52, 4, { r: c[0], g: c[1], b: c[2], speed: 1.6, size: .07, life: .5 });
    }
    if (mine.p >= 1) { breakBlock(h.x, h.y, h.z); mine = null; UI.mining(0); }
  }
  const colors = new Map();
  function tileColor(id) {
    if (colors.has(id)) return colors.get(id);
    const t = GW.tiles[GW.blocks[id].tiles[1]], d = t.getContext('2d').getImageData(0, 0, 32, 32).data; let r = 0, g = 0, b = 0, n = 1;
    for (let i = 0; i < d.length; i += 28) if (d[i + 3] > 128) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    const c = [r, g, b].map((v) => Math.pow(v / n / 255, 2.2) * 1.1); colors.set(id, c); return c;
  }
  function breakEffect(x, y, z, id) { const b = GW.blocks[id], c = tileColor(id); R.burst(x + .5, y + .5, z + .5, 18, { r: c[0], g: c[1], b: c[2], speed: 3, size: .1, life: .7 }); if (b.sound) Audio.sfx('break_' + b.sound, { x: x + .5, y: y + .5, z: z + .5 }); }
  const isLog = (id) => id === B.LOG || id === B.FROSTLOG || id === B.GLOWCAP_STEM;
  function yieldDrops(x, y, z, b, tier) {
    if (b.drop && b.tier <= tier) addDrop(x + .5, y + .5, z + .5, b.drop[0], b.drop[1]);
    if (b.extraDrop && b.tier <= tier && Math.random() < b.extraDrop[2]) addDrop(x + .5, y + .5, z + .5, b.extraDrop[0], b.extraDrop[1]);
  }
  function breakBlock(x, y, z) {
    const id = W.get(x, y, z), b = GW.blocks[id], it = heldItem(), tier = it && it.tool && it.tool === b.tool ? it.tier || 0 : 0;
    breakEffect(x, y, z, id); yieldDrops(x, y, z, b, tier); removeAt(x, y, z);
    if (b.interact === 'chest') spillChest(x, y, z);
    if (isLog(id) && it && it.tool === 'axe') timber(x, y, z, id);
    player.food = Math.max(0, player.food - .03);
  }
  function removeAt(x, y, z) {
    const q = GW.blocks[W.get(x, y, z)].pair; W.set(x, y, z, 0);
    if (q && W.get(x + q[0], y + q[1], z + q[2]) === q[3]) W.set(x + q[0], y + q[1], z + q[2], 0); // the other half of a bed or door
    const up = W.get(x, y + 1, z); if (up && GW.blocks[up].kind === 'cross') { breakEffect(x, y + 1, z, up); yieldDrops(x, y + 1, z, GW.blocks[up], 9); W.set(x, y + 1, z, 0); }
    waterQ.push({ x, y, z, t: .12 });
  }
  // An axe fells everything the cut trunk was holding up, then the loose leaves drift away.
  function timber(x, y, z, id) {
    const seen = new Set(), q = [[x, y, z]], logs = [];
    while (q.length && logs.length < 90) {
      const [a, b, c] = q.shift();
      for (let dy = 0; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const X = a + dx, Y = b + dy, Z = c + dz, k = X + ',' + Y + ',' + Z; if (seen.has(k) || Math.abs(X - x) > 7 || Math.abs(Z - z) > 7) continue; seen.add(k);
        if (W.get(X, Y, Z) === id && !placedAt.has(k)) { logs.push([X, Y, Z]); q.push([X, Y, Z]); }
      }
    }
    if (logs.length) R.shake(.25);
    logs.forEach(([X, Y, Z], i) => leafQ.push({ x: X, y: Y, z: Z, id, t: .05 + (Y - y) * .045 + i * .002 }));
    const box = [x, z, x, z, y]; for (const [X, Y, Z] of logs) { box[0] = Math.min(box[0], X); box[1] = Math.min(box[1], Z); box[2] = Math.max(box[2], X); box[3] = Math.max(box[3], Z); box[4] = Math.max(box[4], Y); }
    const gone = new Set(logs.map((l) => l.join())); let n = 0;
    for (let Y = y; Y <= box[4] + 5; Y++) for (let Z = box[1] - 5; Z <= box[3] + 5; Z++) for (let X = box[0] - 5; X <= box[2] + 5; X++) {
      const i = W.get(X, Y, Z), b = GW.blocks[i]; if (!i || !(b.sound === 'leaf' && b.kind === 'cube' || i === B.GLOWCAP) || n > 700) continue;
      let held = false;
      for (let a = -3; a <= 3 && !held; a++) for (let c = -3; c <= 3 && !held; c++) for (let d = -3; d <= 1; d++) if (isLog(W.get(X + a, Y + d, Z + c)) && !gone.has([X + a, Y + d, Z + c].join())) { held = true; break; }
      if (!held) { n++; leafQ.push({ x: X, y: Y, z: Z, id: i, t: .5 + Math.random() * 3.5 }); }
    }
  }
  function delayed(dt) {
    let n = 0;
    for (let i = leafQ.length - 1; i >= 0; i--) {
      const q = leafQ[i]; if ((q.t -= dt) > 0 || n > 10) continue; leafQ.splice(i, 1); if (W.get(q.x, q.y, q.z) !== q.id) continue; n++;
      const b = GW.blocks[q.id], c = tileColor(q.id); R.burst(q.x + .5, q.y + .5, q.z + .5, isLog(q.id) ? 6 : 3, { r: c[0], g: c[1], b: c[2], speed: 1.4, size: .1, life: 1, gravity: 4 });
      if (isLog(q.id) || Math.random() < .15) Audio.sfx('break_' + b.sound, { x: q.x, y: q.y, z: q.z, vol: .4 });
      if (isLog(q.id) || Math.random() < .3) yieldDrops(q.x, q.y, q.z, b, 9); W.set(q.x, q.y, q.z, 0);
    }
    for (let i = waterQ.length - 1; i >= 0; i--) {
      const q = waterQ[i]; if ((q.t -= dt) > 0) continue; waterQ.splice(i, 1); if (W.get(q.x, q.y, q.z)) continue;
      const above = W.get(q.x, q.y + 1, q.z) === B.WATER, side = q.y <= GW.SEA && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => W.get(q.x + a, q.y, q.z + b) === B.WATER);
      if (!above && !side) continue; W.set(q.x, q.y, q.z, B.WATER);
      if (waterQ.length < 400) for (const [a, b, c] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) if (!W.get(q.x + a, q.y + b, q.z + c)) waterQ.push({ x: q.x + a, y: q.y + b, z: q.z + c, t: .16 });
    }
  }

  function interactOnly() { updateAim(); if (!useCreature()) useBlock(); }
  function useCreature() {
    if (!aim.foe) return false; const c = aim.foe.creature, h = Inv.held();
    if (GW.Net && GW.Net.mode === 'guest') {
      if (c.tamed && c.sp && c.sp.rideable && !(c.scale <= .75) && (!h || h.key !== 'honeyfruit') && !c.riderId) { mount(c); return true; }
      if (c.isEgg) { GW.Net.toHost({ t: 'interact', id: c.id, key: '' }); swing(); return true; }
      if (h) { GW.Net.toHost({ t: 'interact', id: c.id, key: h.key }); return !c.sp.hostile; } return false;
    }
    const r = GW.Creatures.interact(c, h ? h.key : null, player);
    if (r && r.give) { game.giveItem(r.give, 1); swing(); return true; }
    if (r === true) { Inv.consumeHeld(1); swing(); return true; } if (r === 'ride') { mount(c); return true; } return r === 'handled';
  }
  function mount(c) { if (player.riding) return; player.riding = c; c.riderId = player.id; Audio.sfx('tame', { vol: .4 }); UI.toast(GW.Pad.words('Press C to dismount')); if (GW.Net) GW.Net.toHost({ t: 'mount', id: c.id }); }
  function useBlock() {
    const h = aim.block; if (!h) return false; const b = GW.blocks[h.id];
    switch (b.interact) {
      case 'craft': menu('craft', { bench: true }); return true;
      case 'chest': requestChest(h.x, h.y, h.z); return true;
      case 'bed': sleep(h); return true;
      case 'furnace': menu('furnace', { at: [h.x, h.y, h.z] }); return true;
      case 'swing': swingOpen(h, b); return true;
      case 'altar': altar(); return true;
      case 'shop': menu('shop'); Audio.sfx('shop'); return true;
      case 'door': toggleDoor(h); return true;
      default: return false;
    }
  }
  function swingOpen(h, b) {
    const q = b.pair; W.set(h.x, h.y, h.z, b.swing);
    if (q && W.get(h.x + q[0], h.y + q[1], h.z + q[2]) === q[3]) W.set(h.x + q[0], h.y + q[1], h.z + q[2], GW.blocks[q[3]].swing);
    swing(); Audio.sfx('door', { x: h.x, y: h.y, z: h.z });
  }
  // The hall door is one pane made of nine blocks, so all of it swings together.
  function toggleDoor(h) {
    const to = h.id === B.GLASS_DOOR ? B.GLASS_DOOR_OPEN : B.GLASS_DOOR, cells = GW.worldgen.menagerie().door;
    if (to === B.GLASS_DOOR && cells.some(([x, y, z]) => GW.players.some((p) => Math.abs(p.pos[0] - x - .5) < .9 && Math.abs(p.pos[2] - z - .5) < .9 && p.pos[1] < y + 1 && p.pos[1] + 1.8 > y))) { UI.toast('Someone is standing in the doorway.'); return; }
    for (const [x, y, z] of cells) W.set(x, y, z, to);
    Audio.sfx('door', { x: h.x, y: h.y, z: h.z });
  }
  // Shop. In co-op the host owns the hall, so a guest's order goes to the host and is refunded if refused.
  game.buyCreature = (key) => {
    const s = GW.Creatures.species[key], C = GW.Creatures; if (!s || !s.price) return { ok: false, message: 'That creature is not for sale.' };
    if (Inv.count('glint') < s.price) return { ok: false, message: 'You need more Glints.' };
    if (C.captiveCount() >= C.CAPTIVE_MAX) return { ok: false, message: 'The viewing hall is full.' };
    if (GW.Net && GW.Net.mode === 'guest') { Inv.remove('glint', s.price); GW.Net.toHost({ t: 'buy', key }); return { ok: true, message: 'Order sent' }; }
    if (!C.addCaptive(key, player.id)) return { ok: false, message: 'There is no room in the hall right now.' };
    Inv.remove('glint', s.price); Audio.sfx('shop'); save(); return { ok: true, message: `${s.name} moved into the viewing hall.` };
  };
  game.sell = (key, n) => {
    const it = GW.items[key]; n = Math.min(n | 0, Inv.count(key)); if (!it || !it.value || n < 1) return false;
    if (!Inv.remove(key, n)) return false; const left = Inv.add('glint', it.value * n); if (left) addDrop(player.pos[0], player.pos[1] + 1, player.pos[2], 'glint', left); Audio.sfx('shop'); return true;
  };
  game.giveItem = (key, n) => { const left = Inv.add(key, n); if (n - left) { UI.pickup(key, n - left); Audio.sfx('pickup'); } if (left) addDrop(player.pos[0], player.pos[1] + 1, player.pos[2], key, left); };
  function altar() {
    if (GW.Creatures.boss) return; if (game.won) { UI.toast('The altar is quiet. The sun is whole again.'); return; }
    const n = Inv.count('heartshard'); if (n < 3) { UI.toast(`The altar has three hollows. You carry ${n} of 3 Heartshards.`); Audio.sfx('crystal'); return; }
    Inv.remove('heartshard', 3); if (GW.Net && GW.Net.mode === 'guest') GW.Net.toHost({ t: 'summon' }); else game.summonBoss();
  }
  function sleep(h) {
    spawnPt = [h.x + .5, h.y + 1.05, h.z + .5]; const foe = GW.Creatures.list.some((c) => !c.dead && c.sp && c.sp.hostile && Math.hypot(c.x - h.x, c.y - h.y, c.z - h.z) < 16);
    if (time.t < .47 || time.t > .97) { UI.toast('You will wake here from now on. You can sleep once dusk falls.'); return; }
    if (foe) { UI.toast('You will wake here from now on, but something is too close to sleep.'); return; }
    if (GW.Net && GW.Net.mode === 'guest') GW.Net.toHost({ t: 'sleep' }); else game.wake(); player.heal(40); player.food = Math.max(10, player.food - 10);
  }
  game.wake = () => { if (time.t > .4) { time.t = .01; time.day++; } UI.toast('Dawn breaks over the wilds.'); Audio.sfx('dawn'); save(); };

  // Cooking. Ingredients go in at once; each player's batches keep going while they do other things nearby or far away.
  const jobs = []; let hasFurnace = false, emberT = 0; const JOBS_MAX = 8;
  const jobsAt = (at) => jobs.filter((j) => j.p[0] === at[0] && j.p[1] === at[1] && j.p[2] === at[2]);
  game.cookJobs = jobsAt;
  game.cook = (r, at) => {
    if (!r || !r.furnace || !Inv.canCraft(r, 'furnace')) return 'You are missing ingredients'; if (jobsAt(at).length >= JOBS_MAX) return 'The furnace is full';
    for (const [k, n] of r.in) Inv.remove(k, n); jobs.push({ p: at.slice(), out: r.out.slice(), in: r.in.map((q) => q.slice()), t: 0, T: r.secs || 5 }); return null;
  };
  function loadJobs(list) {
    jobs.length = 0; const ok = (q) => Array.isArray(q) && GW.items[q[0]] && q[1] > 0;
    for (const j of Array.isArray(list) ? list : []) if (j && Array.isArray(j.p) && j.p.every(Number.isInteger) && ok(j.out) && Array.isArray(j.in) && j.in.every(ok)) jobs.push({ p: j.p, out: j.out, in: j.in, t: +j.t || 0, T: +j.T || 5 });
  }
  function cooking(dt) {
    const busy = new Set(); emberT -= dt; const puff = emberT <= 0; if (puff) emberT = .16;
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i], [x, y, z] = j.p, k = ck(x, y, z), here = W.loaded(x, z), first = !busy.has(k); busy.add(k); // one batch at a time in each furnace
      if (here && GW.blocks[W.get(x, y, z)].interact !== 'furnace') { for (const q of j.in) addDrop(x + .5, y + .5, z + .5, q[0], q[1]); jobs.splice(i--, 1); continue; }
      if (!first) continue; j.t += dt; const near = here && Math.hypot(player.pos[0] - x, player.pos[1] - y, player.pos[2] - z) < 24;
      if (puff && near) { const f = GW.blocks[W.get(x, y, z)].front, n = f === 0 ? [1, 0] : f === 1 ? [-1, 0] : f === 4 ? [0, 1] : [0, -1]; R.particle({ x: x + .5 + n[0] * .56 + rnd(.2, -.2) * Math.abs(n[1]), y: y + .35, z: z + .5 + n[1] * .56 + rnd(.2, -.2) * Math.abs(n[0]), vy: .8, life: .5, size: .07, r: 1, g: .55, b: .18, glow: 1 }); R.particle({ x: x + .5, y: y + 1.05, z: z + .5, vx: rnd(.2, -.2), vy: 1, vz: rnd(.2, -.2), life: 1.2, size: .12, r: .3, g: .27, b: .34 }); }
      if (j.t < j.T || !near) continue; jobs.splice(i--, 1); Audio.sfx('pickup', { pitch: 1.4 });
      if (game.state === 'menu' && UI.furnaceAt && ck(...UI.furnaceAt()) === k) game.giveItem(j.out[0], j.out[1]); else { const d = addDrop(x + .5, y + 1.1, z + .5, j.out[0], j.out[1]); d.vx *= .4; d.vz *= .4; }
    }
  }

  // Chests
  const ck = (x, y, z) => x + ',' + y + ',' + z;
  game.chestAt = (x, y, z) => {
    const k = ck(x, y, z); let c = chests.get(k);
    if (!c) { c = Array(18).fill(null); if (!placedAt.has(k)) { const loot = GW.worldgen.chestLoot(x, y, z) || []; loot.forEach(([key, n], i) => { if (GW.items[key]) c[(i * 5 + 2) % 18] = { key, n }; }); } chests.set(k, c); }
    return c;
  };
  function requestChest(x, y, z) {
    if (GW.Net && GW.Net.mode === 'guest') GW.Net.toHost({ t: 'chest', x, y, z });
    else if (GW.Net && GW.Net.chestBusy(ck(x, y, z))) UI.toast('A friend is looking through this chest.');
    else game.showChest(x, y, z, game.chestAt(x, y, z));
  }
  game.showChest = (x, y, z, slots) => { openChest = { x, y, z, slots }; menu('chest', { slots }); };
  game.chestOpenKey = () => openChest && ck(openChest.x, openChest.y, openChest.z);
  function closeChest() { if (!openChest) return; const c = openChest; openChest = null; if (GW.Net) GW.Net.toHost({ t: 'chestClose', x: c.x, y: c.y, z: c.z, slots: c.slots }); }
  function spillChest(x, y, z) {
    if (GW.Net && GW.Net.mode === 'guest') { GW.Net.toHost({ t: 'chestBreak', x, y, z }); return; }
    for (const s of game.takeChest(x, y, z)) addDrop(x + .5, y + .6, z + .5, s.key, s.n);
  }
  game.takeChest = (x, y, z) => { const c = game.chestAt(x, y, z).filter(Boolean); chests.delete(ck(x, y, z)); placedAt.set(ck(x, y, z), 1); return c; };

  function secondary() {
    if (!mouse.r || useCd > 0 || game.state !== 'playing') return; useCd = .24;
    const h = Inv.held(), it = heldItem(), crouch = keys.has('KeyC') || keys.has('ControlLeft') || GW.Pad.keys.has('KeyC');
    if (useCreature() || (!(crouch && it && it.block !== undefined) && useBlock())) { mouse.r = false; return; } // crouch to build against a door or chest
    if (!it) return;
    if (it.food || it.heal) {
      if (player.food >= 99 && player.hp >= player.maxHp) return; useCd = .7;
      player.food = Math.min(100, player.food + (it.food || 0)); if (it.heal) player.heal(it.heal); Inv.consumeHeld(1); swing(); Audio.sfx('eat'); return;
    }
    const e = player.eye(), d = lookDir();
    if (it.key === 'sunbow') {
      if (!Inv.remove('light_bolt', 1)) { UI.toast('You need Light Bolts for the Sunbow.'); useCd = .8; return; }
      useCd = it.cooldown || .55; swingT = .35; Audio.sfx('bow'); addShot({ kind: 'bolt', x: e[0] + d[0] * .6, y: e[1] - .12, z: e[2] + d[2] * .6, vx: d[0] * 46, vy: d[1] * 46, vz: d[2] * 46, dmg: it.damage || 14, mine: true }, true); return;
    }
    if (it.key === 'plasma_caster') {
      if (!Inv.remove('energy_cell', 1)) { UI.toast('You need Energy Cells for the Plasma Caster.'); useCd = .8; return; }
      useCd = it.cooldown || .22; swingT = .6; Audio.sfx('plasma'); addShot({ kind: 'plasma', x: e[0] + d[0] * .6, y: e[1] - .12, z: e[2] + d[2] * .6, vx: d[0] * 62, vy: d[1] * 62, vz: d[2] * 62, dmg: it.damage || 24, mine: true }, true); return;
    }
    if (it.key === 'emberbomb') { Inv.consumeHeld(1); useCd = .6; swing(); addShot({ kind: 'bomb', x: e[0], y: e[1], z: e[2], vx: d[0] * 17 + player.vel[0], vy: d[1] * 17 + 4, vz: d[2] * 17 + player.vel[2], life: 1.7, mine: true }, true); return; }
    if (it.egg) {
      const h = aim.block; if (!h) return; const cross = GW.blocks[h.id].kind === 'cross', x = h.x + (cross ? 0 : h.nx) + .5, y = h.y + (cross ? 0 : h.ny), z = h.z + (cross ? 0 : h.nz) + .5; useCd = .5;
      if (W.solid(fl(x), fl(y), fl(z))) return;
      if (GW.Net && GW.Net.mode === 'guest') { Inv.consumeHeld(1); GW.Net.toHost({ t: 'egg', key: it.egg, p: [x, y, z] }); swing(); return; }
      if (GW.Creatures.placeEgg(it.egg, x, y, z, player)) { Inv.consumeHeld(1); swing(); Audio.sfx('place_leaf', { x, y, z }); } else UI.toast('You already care for as many creatures as you can.'); return;
    }
    if (it.key === 'grapple') {
      const t = W.raycast(...e, ...d, 34); useCd = .7; if (!t) { Audio.sfx('swing'); UI.toast('Nothing in reach of the grapple.'); return; }
      hook = { x: e[0] + d[0] * t.dist, y: e[1] + d[1] * t.dist, z: e[2] + d[2] * t.dist, t: 0 }; Audio.sfx('grapple'); player.vel[1] = Math.max(player.vel[1], 3); return;
    }
    if (it.block !== undefined && aim.block) place(it, h);
  }
  const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  function place(it) {
    const h = aim.block; let x = h.x, y = h.y, z = h.z, id = it.block, mate = null; const b = GW.blocks[it.block], how = GW.place[it.key], e = player.eye();
    const dir = (4 - Math.round(player.yaw / (Math.PI / 2)) % 4) % 4, hy = e[1] + lookDir()[1] * h.dist - h.y;
    // A second slab on the first makes a whole block.
    if (how && how.how === 'slab' && ((h.id === how.ids[0] && h.ny > 0) || (h.id === how.ids[1] && h.ny < 0))) {
      if (GW.players.some((p) => x + 1 > p.pos[0] - HW && x < p.pos[0] + HW && z + 1 > p.pos[2] - HW && z < p.pos[2] + HW && y + 1 > p.pos[1] + .01 && y < p.pos[1] + 1.8)) return;
      W.set(x, y, z, how.full); placedAt.set(ck(x, y, z), 1); Inv.consumeHeld(1); swing(); game.placeEffect(x, y, z, how.full); return;
    }
    if (GW.blocks[h.id].kind !== 'cross') { x += h.nx; y += h.ny; z += h.nz; }
    const cur = W.get(x, y, z), k = GW.blocks[cur].kind; if (cur && (k === 'cube' || k === 'shape') || y < 1 || y > GW.H - 2) return;
    if (b.kind === 'cross' && !W.solid(x, y - 1, z)) return;
    if (how) {
      const free = (X, Y, Z) => { const q = W.get(X, Y, Z), t = GW.blocks[q].kind; return Y < GW.H - 1 && (!q || t === 'cross' || t === 'liquid'); };
      if (how.how === 'turn') id = how.ids[dir];
      else if (how.how === 'slab') id = how.ids[h.ny < 0 || (h.ny === 0 && hy > .5) ? 1 : 0];
      else if (how.how === 'wall') {
        if (GW.blocks[h.id].climb && h.id !== undefined && how.ids.includes(h.id)) id = h.id; // carry a ladder on upwards
        else { if (h.ny || !GW.blocks[h.id].solid) { UI.toast('Ladders need a wall to lean on.'); return; } id = how.ids[DIRS.findIndex((q) => q[0] === -h.nx && q[1] === -h.nz)]; }
        const w = DIRS[how.ids.indexOf(id)]; if (!w || !W.solid(x + w[0], y, z + w[1])) { UI.toast('Ladders need a wall to lean on.'); return; }
      } else if (how.how === 'door') {
        if (!W.solid(x, y - 1, z) || !free(x, y + 1, z)) { UI.toast('A door needs solid ground and two blocks of height.'); return; }
        id = how.ids[dir]; mate = [x, y + 1, z, how.tops[dir]];
      } else if (how.how === 'bed') {
        const q = DIRS[dir], X = x + q[0], Z = z + q[1];
        if (!free(X, y, Z) || !W.solid(x, y - 1, z) || !W.solid(X, y - 1, Z)) { UI.toast('A bed needs two clear blocks of floor.'); return; }
        id = how.ids[dir]; mate = [X, y, Z, how.heads[dir]];
      }
    }
    if (mate && [...GW.players.map((p) => [...p.pos, HW, 1.8]), ...GW.Creatures.list.filter((c) => !c.dead).map((c) => [c.x, c.y, c.z, c.hw, c.h])].some((p) => mate[0] + 1 > p[0] - p[3] && mate[0] < p[0] + p[3] && mate[2] + 1 > p[2] - p[3] && mate[2] < p[2] + p[3] && mate[1] + 1 > p[1] && mate[1] < p[1] + p[4])) return;
    if (b.solid) {
      for (const p of GW.players) if (x + 1 > p.pos[0] - HW && x < p.pos[0] + HW && z + 1 > p.pos[2] - HW && z < p.pos[2] + HW && y + 1 > p.pos[1] && y < p.pos[1] + 1.8) return;
      for (const c of GW.Creatures.list) if (!c.dead && x + 1 > c.x - c.hw && x < c.x + c.hw && z + 1 > c.z - c.hw && z < c.z + c.hw && y + 1 > c.y && y < c.y + c.h) return;
    }
    W.set(x, y, z, id); placedAt.set(ck(x, y, z), 1); if (mate) { W.set(...mate); placedAt.set(ck(mate[0], mate[1], mate[2]), 1); } if (b.interact === 'furnace') hasFurnace = true; if (b.interact === 'chest') chests.set(ck(x, y, z), Array(18).fill(null));
    Inv.consumeHeld(1); swing(); game.placeEffect(x, y, z, id);
  }
  function pickBlock() { if (!aim.block) return; const o = GW.blocks[aim.block.id], k = o.item || o.key.toLowerCase(), i = Inv.slots.findIndex((s, j) => j < 9 && s && s.key === k); if (i >= 0) Inv.selected = i; }
  function dropHeld(all) { const h = Inv.held(); if (!h) return; const n = all ? h.n : 1, d = lookDir(), e = player.eye(), key = h.key; Inv.consumeHeld(n); const o = addDrop(e[0], e[1] - .3, e[2], key, n, 1.6); o.vx = d[0] * 6; o.vy = d[1] * 6 + 2; o.vz = d[2] * 6; if (GW.Net) GW.Net.shareDrop(o); }

  // ---------------------------------------------------------------- pickups and projectiles
  function addDrop(x, y, z, key, n, wait = .45) {
    if (!GW.items[key]) return {}; if (drops.length > 160) drops.shift();
    const d = { x, y, z, vx: rnd(1.6, -1.6), vy: rnd(4, 2.2), vz: rnd(1.6, -1.6), key, n, t: 0, wait, did: Math.random().toString(36).slice(2, 9) }; drops.push(d); return d;
  }
  game.drops = drops;
  function updateDrops(dt) {
    const p = player.pos;
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i]; d.t += dt; if (d.t > 300) { drops.splice(i, 1); continue; }
      const dx = p[0] - d.x, dy = p[1] + .7 - d.y, dz = p[2] - d.z, L = Math.hypot(dx, dy, dz);
      if (!player.dead && d.t > d.wait && L < 2.6 && !d.full) {
        d.x += dx / L * dt * 11; d.y += dy / L * dt * 11; d.z += dz / L * dt * 11;
        if (L < .6) { const left = Inv.add(d.key, d.n), got = d.n - left; if (got) { UI.pickup(d.key, got); Audio.sfx('pickup', { pitch: .9 + Math.random() * .3 }); } if (left) { d.n = left; d.full = 2; } else { drops.splice(i, 1); if (GW.Net && d.shared) GW.Net.takeDrop(d.did); } }
        continue;
      }
      if (d.full) d.full = Math.max(0, d.full - dt);
      d.vy -= 20 * dt; const f = Math.exp(-dt * 2.5); d.vx *= f; d.vz *= f;
      if (W.solid(fl(d.x + d.vx * dt), fl(d.y + .1), fl(d.z))) d.vx = 0; if (W.solid(fl(d.x), fl(d.y + .1), fl(d.z + d.vz * dt))) d.vz = 0; d.x += d.vx * dt; d.z += d.vz * dt;
      if (W.get(fl(d.x), fl(d.y), fl(d.z)) === B.WATER) d.vy = Math.min(d.vy + 34 * dt, 1.2);
      if (W.solid(fl(d.x), fl(d.y + d.vy * dt), fl(d.z))) { d.vy = 0; if (W.solid(fl(d.x), fl(d.y), fl(d.z))) d.y += dt * 3; } else d.y += d.vy * dt;
    }
  }
  function addShot(s, send) { s.t = 0; shots.push(s); if (send && GW.Net) GW.Net.shareShot(s); }
  function updateShots(dt) {
    for (let i = shots.length - 1; i >= 0; i--) {
      const s = shots[i]; s.t += dt; const pl = s.kind === 'plasma'; s.vy -= (s.kind === 'bomb' ? 20 : pl ? 0 : 7) * dt; let dead = false;
      const v = Math.hypot(s.vx, s.vy, s.vz), L = v * dt, d = [s.vx / v, s.vy / v, s.vz / v];
      if (s.kind !== 'bomb') {
        const q = pl ? { r: .3, g: .95, b: 1 } : { r: 1, g: .72, b: .3 }, b = W.raycast(s.x, s.y, s.z, ...d, L), c = s.mine && GW.Creatures.raycast(s.x, s.y, s.z, ...d, L);
        if (c && (!b || c.dist < b.dist) && c.creature !== player.riding && !spared(c.creature)) { hitCreature(c.creature, s.dmg, d[0], d[2], false, 0); dead = true; } else if (b && GW.blocks[b.id].solid) dead = true;
        if (Math.random() < .8) R.particle({ x: s.x, y: s.y, z: s.z, life: .35, size: .09, ...q, glow: 1 });
        if (dead) R.burst(s.x + d[0] * L * .5, s.y + d[1] * L * .5, s.z + d[2] * L * .5, 10, { ...q, speed: 3, size: .1, life: .4, glow: 1 });
        s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; if (s.t > 4) dead = true;
      } else {
        for (const [a, va] of [['x', 'vx'], ['y', 'vy'], ['z', 'vz']]) { const o = s[a]; s[a] += s[va] * dt; if (W.solid(fl(s.x), fl(s.y), fl(s.z))) { s[a] = o; s[va] *= -.38; if (a === 'y') { s.vx *= .7; s.vz *= .7; } } }
        R.particle({ x: s.x, y: s.y + .2, z: s.z, vy: 1, life: .4, size: .08, r: 1, g: .5, b: .2, glow: 1 });
        if (s.t > (s.life || 1.7)) { dead = true; if (s.mine) { explode(s.x, s.y, s.z, 3.2, 42); if (GW.Net) GW.Net.shareFx('boom', [s.x, s.y, s.z]); } }
      }
      if (dead) shots.splice(i, 1);
    }
  }
  game.boomFx = (x, y, z, r) => {
    Audio.sfx('explode', { x, y, z }); const d = Math.hypot(x - player.pos[0], y - player.pos[1], z - player.pos[2]); R.shake(clamp(1.1 - d / 26, 0, .9));
    R.burst(x, y, z, 40, { r: 1, g: .5, b: .16, speed: r * 3, size: .35, life: .6, glow: 1, gravity: 2 }); R.burst(x, y, z, 30, { r: .16, g: .13, b: .15, speed: r * 2, size: .3, life: 1.3, gravity: -1 });
  };
  function explode(x, y, z, r, dmg) {
    game.boomFx(x, y, z, r); const n = Math.ceil(r); let c = 0;
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (let q = -n; q <= n; q++) {
      if (a * a + b * b + q * q > r * r * (.75 + Math.random() * .25)) continue; const X = fl(x) + a, Y = fl(y) + b, Z = fl(z) + q, id = W.get(X, Y, Z), bl = GW.blocks[id];
      if (!id || bl.kind === 'liquid' || bl.hard > 12 || bl.interact) continue; if (Math.random() < .5 && c++ < 40) yieldDrops(X, Y, Z, bl, 2); W.set(X, Y, Z, 0); if (Y <= GW.SEA) waterQ.push({ x: X, y: Y, z: Z, t: .2 });
    }
    for (const e of [...GW.Creatures.list]) { if (e.dead || e.tamed || spared(e)) continue; const d = Math.hypot(e.x - x, e.y + e.h / 2 - y, e.z - z); if (d < r + 2.5) hitCreature(e, dmg * (1 - d / (r + 3)), (e.x - x) / (d || 1), (e.z - z) / (d || 1), false, d); }
    const d = Math.hypot(player.pos[0] - x, player.pos[1] + 1 - y, player.pos[2] - z); if (d < r + 1.5) player.hurt(dmg * .5 * (1 - d / (r + 2)), [x, y, z], 'An explosion');
  }

  // ---------------------------------------------------------------- drawing
  const m1 = M4.create(), m2 = M4.create(), m3 = M4.create(), models = new Map();
  // Turn an item icon into a small voxel model: runs of similar pixels become boxes.
  function itemModel(key) {
    if (models.has(key)) return models.get(key);
    const N = 16, c = document.createElement('canvas'); c.width = c.height = N; const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(GW.itemIcon(key), 0, 0, N, N);
    const d = g.getImageData(0, 0, N, N).data, out = [];
    for (let y = 0; y < N; y++) for (let x = 0; x < N;) {
      const i = (y * N + x) * 4; if (d[i + 3] < 120) { x++; continue; } let w = 1;
      while (x + w < N) { const j = i + w * 4; if (d[j + 3] < 120 || Math.abs(d[j] - d[i]) + Math.abs(d[j + 1] - d[i + 1]) + Math.abs(d[j + 2] - d[i + 2]) > 36) break; w++; }
      const f = (v) => Math.pow(v / 255, 2.2); out.push([(x + w / 2) / N - .5, .5 - (y + .5) / N, w / N, f(d[i]), f(d[i + 1]), f(d[i + 2])]); x += w;
    }
    models.set(key, out); return out;
  }
  const GLOWY = /lantern|glow|core|heartshard|bolt|crystal|essence|sunbow|emberbomb|voidglass_|crown|plasma|arc_|energy_cell|circuit|prism|lumen|jetpack/;
  function drawItem(base, key, light) { // base: world matrix whose unit box holds the item
    const it = GW.items[key]; if (!it) return;
    if (it.block !== undefined && GW.blocks[it.block].kind === 'cube') { M4.trs(m2, 0, 0, 0, 0, 0, 0, .62, .62, .62); M4.mul(m3, base, m2); R.blockBox(m3, it.block, light, GW.blocks[it.block].glow ? .35 : 0); return; }
    if (it.block !== undefined && GW.blocks[it.block].kind === 'shape') {
      const parts = it.icon || [[it.block, 0, 0, 0]], sc = (it.icon ? .36 : .62) / 8, my = Math.max(...parts.map((q) => q[2])) * 4 + 4, mz = Math.max(...parts.map((q) => q[3])) * 4 + 4;
      for (const [id, ox, oy, oz] of parts) for (const q of GW.blocks[id].boxes) {
        M4.trs(m2, ((q[0] + q[3]) / 2 + ox * 8 - 4) * sc, ((q[1] + q[4]) / 2 + oy * 8 - my) * sc, ((q[2] + q[5]) / 2 + oz * 8 - mz) * sc, 0, 0, 0, (q[3] - q[0]) * sc, (q[4] - q[1]) * sc, (q[5] - q[2]) * sc); M4.mul(m3, base, m2); R.blockBox(m3, id, light, 0, q[6]);
      }
      return;
    }
    const em = GLOWY.test(key) ? .3 : 0;
    for (const p of itemModel(key)) { M4.trs(m2, p[0], p[1], 0, 0, 0, 0, p[2], 1 / 16, .075); M4.mul(m3, base, m2); R.box(m3, p[3], p[4], p[5], em, light, 0); }
  }
  function drawHand(dt) {
    const h = Inv.held(), key = h ? h.key : null; if (key !== lastHeld) { lastHeld = key; equipT = 0; } equipT = Math.min(1, equipT + dt * 5); swingT = Math.min(1, swingT + dt * 3.6);
    if (game.state === 'title' || game.state === 'won' || player.dead) return;
    const s = Math.sin(Math.sqrt(swingT) * Math.PI) * (swingT < 1 ? 1 : 0), e = (1 - equipT) * -.5, bx = Math.sin(bob) * .022 * bobA, by = -Math.abs(Math.cos(bob)) * .022 * bobA, li = Math.max(.12, W.light(...player.eye()));
    const pr = R.cam.fov > 1.2 ? 1 : .94; R.beginHand();
    M4.trs(m1, .5 * pr + bx - s * .2, -.45 + by + e + s * .12, -.86 - s * .16, -.2 + s * .5, .12 - s * 1.0, .1, .78, .78, .78);
    // sleeve and hand
    const P = (x, y, z, sx, sy, sz, r, g, b, em) => { M4.trs(m2, x, y, z, 0, 0, 0, sx, sy, sz); M4.mul(m3, m1, m2); R.camToWorld(m3, m3); R.box(m3, r, g, b, em || 0, li, 0); };
    P(0, -.08, .22, .15, .15, .42, .15, .10, .30); P(0, -.08, .02, .165, .165, .05, .9, .55, .18, .15); P(0, -.075, -.05, .115, .115, .12, .62, .36, .24);
    if (key) {
      const it = GW.items[key], block = it.block !== undefined && GW.blocks[it.block].kind !== 'cross';
      if (block) M4.trs(m2, -.01, .11, -.13, .7, .12, 0, .34, .34, .34); else M4.trs(m2, -.02, .2, -.16, -1.25, 0, it.type === 'tool' || key.endsWith('_blade') ? .1 : 0, it.type === 'tool' || it.type === 'weapon' ? .66 : .36, it.type === 'tool' || it.type === 'weapon' ? .66 : .36, .5);
      const b = drawHand.b || (drawHand.b = M4.create()); M4.mul(b, m1, m2); R.camToWorld(b, b); drawItem(b, key, li);
    }
    R.endHand();
  }
  const mb = M4.create(), ma = M4.create();
  const hex = (h) => [1, 3, 5].map((i) => Math.pow(parseInt(h.slice(i, i + 2), 16) / 255, 2.2) || 0);
  function drawAvatar(p, dt) { // hooded lantern-bearer
    const [x, y, z] = p.pos, li = W.light(x, y + 1, z), c = p.rgb || (p.rgb = hex(p.color || '#ff9966')), sp = Math.hypot(p.vel[0], p.vel[2]); p.walk = (p.walk || 0) + sp * dt * 2.2; p.sw = Math.max(0, (p.sw || 0) - dt * 3.5);
    if (p.lastSw !== p.swings) { p.lastSw = p.swings; p.sw = 1; } const a = Math.sin(p.walk) * Math.min(1, sp / 4) * .8; if (p.dead) return;
    M4.trs(mb, x, y, z, p.yaw, 0, 0, 1, 1, 1);
    const Q = (px, py, pz, rx, rz, oy, sx, sy, sz, r, g, b, em) => { M4.trs(ma, px, py, pz, 0, rx, rz, 1, 1, 1); M4.trs(m2, 0, oy, 0, 0, 0, 0, sx, sy, sz); M4.mul(ma, ma, m2); M4.mul(ma, mb, ma); R.box(ma, r, g, b, em || 0, li, p.flash || 0); };
    const rid = p.ridingId != null;
    Q(-.13, .72, 0, rid ? 1.3 : a, 0, -.36, .2, .72, .22, .10, .09, .16); Q(.13, .72, 0, rid ? 1.3 : -a, 0, -.36, .2, .72, .22, .10, .09, .16);
    Q(0, .72, 0, 0, 0, .33, .52, .68, .3, c[0] * .6, c[1] * .6, c[2] * .6); Q(0, 1.36, .19, .12 + sp * .06, 0, -.45, .56, .95, .06, c[0], c[1], c[2]); Q(0, .76, 0, 0, 0, 0, .55, .09, .33, .9, .6, .2, .2);
    Q(-.34, 1.34, 0, -a, 0, -.28, .16, .62, .2, c[0] * .7, c[1] * .7, c[2] * .7); Q(.34, 1.34, 0, a + Math.sin(p.sw * 3.14) * 1.7 + .25, 0, -.28, .16, .62, .2, c[0] * .7, c[1] * .7, c[2] * .7);
    const hp = clamp(p.pitch, -.7, .7); Q(0, 1.4, 0, hp, 0, .24, .46, .48, .46, c[0], c[1], c[2]); Q(0, 1.4, -.2, hp, 0, .2, .34, .32, .1, .02, .02, .05);
    Q(-.08, 1.4, -.255, hp, 0, .23, .06, .08, .02, 1, .8, .4, 1); Q(.08, 1.4, -.255, hp, 0, .23, .06, .08, .02, 1, .8, .4, 1); Q(0, 1.4, .06, hp, 0, .53, .16, .14, .16, c[0], c[1], c[2]);
    if (p.held && GW.items[p.held]) { const t = a + Math.sin(p.sw * 3.14) * 1.7 + .25; M4.trs(ma, .34, 1.34, 0, 0, t, 0, 1, 1, 1); M4.trs(m2, 0, -.62, -.24, -1.57, 0, 0, .55, .55, .55); M4.mul(ma, ma, m2); M4.mul(ma, mb, ma); drawItem(ma, p.held, li); }
  }
  function drawWorldThings(dt) {
    const e = player.pos;
    for (const d of drops) { if (Math.abs(d.x - e[0]) > 40 || Math.abs(d.z - e[2]) > 40) continue; M4.trs(m1, d.x, d.y + .28 + Math.sin(d.t * 2.4) * .07, d.z, d.t * 1.5, 0, 0, .4, .4, .4); drawItem(m1, d.key, Math.max(.2, W.light(d.x, d.y + .3, d.z))); }
    for (const s of shots) {
      if (s.kind !== 'bomb') { const v = Math.hypot(s.vx, s.vy, s.vz); if (s.kind === 'plasma') { R.beam(s.x, s.y, s.z, s.x - s.vx / v * 1.4, s.y - s.vy / v * 1.4, s.z - s.vz / v * 1.4, .08, .3, .95, 1); continue; } R.beam(s.x, s.y, s.z, s.x - s.vx / v * .9, s.y - s.vy / v * .9, s.z - s.vz / v * .9, .06, 1, .75, .35); }
      else { M4.trs(m1, s.x, s.y + .15, s.z, s.t * 6, s.t * 5, 0, .3, .3, .3); R.box(m1, .9, .25 + .2 * Math.sin(s.t * 30), .06, 1, 1, 0); }
    }
    if (hook) { const k = player.eye(), c = R.cam; R.beam(k[0] + c.r[0] * .3 - c.u[0] * .3, k[1] + c.r[1] * .3 - c.u[1] * .3, k[2] + c.r[2] * .3 - c.u[2] * .3, hook.x, hook.y, hook.z, .035, 1, .7, .3); }
    if (gliding) {
      const f = lookDir(), l = Math.hypot(f[0], f[2]) || 1, L = W.light(e[0], e[1] + 2, e[2]), tilt = Math.sin(time.elapsed * 2) * .04;
      for (const sd of [-1, 1]) { M4.trs(m1, e[0] + f[0] / l * .3, e[1] + 2.45, e[2] + f[2] / l * .3, player.yaw, 0, 0, 1, 1, 1); for (let i = 0; i < 4; i++) { M4.trs(m2, sd * (.28 + i * .5), -.06 * i * i * .6, i * .13, 0, .08, -sd * (.12 + i * .13) + tilt, .54, .05, 1.25 - i * .22); M4.mul(m3, m1, m2); R.box(m3, i % 2 ? .95 : .85, i % 2 ? .45 : .16, i % 2 ? .2 : .28, .12, L, 0); } }
    }
    const h = aim.block; // selection frame
    if (h && game.state === 'playing' && !aim.foe) {
      const b = GW.blocks[h.id], q = .5 + .006, t = .018 + (mine ? .02 * mine.p : 0), g = .75 + .25 * Math.sin(time.elapsed * 5);
      if (b.kind === 'cube') for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) for (let a = 0; a < 3; a++) {
        const p = [h.x + .5, h.y + .5, h.z + .5], s = [t, t, t]; s[a] = 1; p[(a + 1) % 3] += s1 * q; p[(a + 2) % 3] += s2 * q; M4.trs(m1, ...p, 0, 0, 0, ...s); R.box(m1, .9 * g, .6 * g, .28 * g, .55, 1, 0);
      }
    }
    if (h && game.state === 'playing' && !aim.foe && GW.blocks[h.id].kind === 'shape') {
      const lo = [8, 8, 8], hi = [0, 0, 0], g = .75 + .25 * Math.sin(time.elapsed * 5), t = .018 + (mine ? .02 * mine.p : 0), o = [h.x, h.y, h.z];
      for (const q of W.boxes(h.id, h.x, h.y, h.z)) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q[i]); hi[i] = Math.max(hi[i], q[i + 3]); }
      for (const s1 of [0, 1]) for (const s2 of [0, 1]) for (let a = 0; a < 3; a++) {
        const p = [0, 0, 0], s = [t, t, t], b1 = (a + 1) % 3, b2 = (a + 2) % 3; s[a] = (hi[a] - lo[a]) / 8 + t; p[a] = o[a] + (lo[a] + hi[a]) / 16;
        p[b1] = o[b1] + (s1 ? hi[b1] / 8 + .006 : lo[b1] / 8 - .006); p[b2] = o[b2] + (s2 ? hi[b2] / 8 + .006 : lo[b2] / 8 - .006); M4.trs(m1, ...p, 0, 0, 0, ...s); R.box(m1, .9 * g, .6 * g, .28 * g, .55, 1, 0);
      }
    }
    for (const p of GW.players) if (p !== player) drawAvatar(p, dt);
  }

  // ---------------------------------------------------------------- frame
  const sky = GW.sky; let lastBiome = null, biomeT = 0, biome = null, caveS = 0, sayNight = false, objT = 0, nearT = 0;
  function objective() {
    const c = Inv.count.bind(Inv), any = (s) => ['wood', 'stone', 'sunbrass', 'voidglass'].some((t, i) => i >= s && c(t + '_pick'));
    if (game.won) return 'The sun is whole. The wilds are yours.'; if (GW.Creatures.boss) return 'Defeat Vorrakai, the Eclipse Wyrm';
    const h = c('heartshard'), co = c('ember_core') + c('frost_core') + c('bloom_core');
    if (h >= 3) return 'Carry the three Heartshards to the Eclipse Altar'; if (co) return 'Forge your elite core into a Heartshard at a workbench'; if (h) return `Find the next Heartshard (${h} of 3)`;
    if (!any(0)) { if (!c('log') && !c('planks') && !c('workbench') && !nearB) return 'Hold left mouse on a tree to gather wood'; if (!nearB && !c('workbench')) return 'Press E and craft a workbench'; return nearB ? 'Craft a wooden pick at the workbench' : 'Place your workbench'; }
    if (!any(1)) return 'Mine stone and craft a stone pick'; if (!hasFurnace && !any(2)) return c('furnace') ? 'Place your furnace and cook a meal' : 'Craft a furnace from 8 duskstone, so you can cook'; if (!any(2)) return 'Find glinting sunbrass ore underground'; if (!c('arc_blade') && !c('plasma_caster')) return any(3) ? 'Seek strange signals beyond the wilds, or hunt the elites. Press M for the map' : 'Hunt the three elites. Press M for the map'; return 'Hunt the three elites. Press M for the map';
  }
  let nearB = false;
  const SCIFI = new Set(['circuit_flats', 'skyfall_wreck', 'prism_wastes', 'the_shatter', 'lumen_mire']);
  // Drifting particles that give each region its own air: [r, g, b, size, rise, sideways drift]
  const MOTES = { circuit_flats: [.2, .95, 1, .05, 1.1, .1], skyfall_wreck: [1, .55, .2, .05, .5, .8], prism_wastes: [.85, .7, 1, .06, .1, .5], the_shatter: [.7, .35, 1, .07, .8, .3], lumen_mire: [.35, 1, .7, .1, .6, .2], blossom_highlands: [1, .62, .78, .09, -.7, .9], painted_canyon: [1, .72, .42, .04, .1, 1.3] };
  function ambient(dt) {
    biomeT -= dt; if (biomeT <= 0 || !biome) { biomeT = .5; biome = GW.worldgen.biomeAt(player.pos[0], player.pos[2]); lastBiome = biome.key; }
    game.biome = biome; const e = player.eye(), sl = W.loaded(e[0], e[2]) ? W.skyLight(...e) : 15; caveS += ((sl <= 1 && e[1] < 60 ? 1 : sl < 5 ? .5 * (5 - sl) / 4 : 0) - caveS) * Math.min(1, dt * 1.6); R.cave = caveS < .01 ? 0 : caveS;
    R.wet = W.get(...e.map(fl)) === B.WATER; R.fogDist = settings.viewDist * 16 - 6; const h = Inv.held(); R.lamp += ((h && h.key === 'lantern' ? 1 : 0) - R.lamp) * Math.min(1, dt * 8);
    const boss = GW.Creatures.boss; if (game.state !== 'title') sky.eclipse += ((boss ? 1 : game.won ? 0 : .18) - sky.eclipse) * Math.min(1, dt * .5);
    fogN = fogN.map((v, i) => v + (biome.fog[i] - v) * Math.min(1, dt)); const sk = SKIES[biome.key]; tintN = tintN.map((v, i) => v + ((sk ? sk[i] : i === 3 ? 0 : v) - v) * Math.min(1, dt * .7)); alienN += ((SCIFI.has(biome.key) ? 1 : 0) - alienN) * Math.min(1, dt * .7); sky.update(time.t, fogN, tintN, alienN); time.night = sky.night;
    Audio.mood(game.state === 'title' ? 'title' : boss ? 'boss' : caveS > .7 ? 'cave' : SCIFI.has(biome.key) ? (time.night > .5 ? 'scifi_night' : 'scifi') : time.night > .5 ? 'night' : 'day'); Audio.listener(...e, player.yaw);
    if (game.state !== 'title') { if (time.night > .5 && !sayNight) { sayNight = true; Audio.sfx('night_falls'); UI.toast('The Gloam is rising. Stay near the light.'); } if (time.night < .3 && sayNight) { sayNight = false; Audio.sfx('dawn'); UI.toast(`Dawn of day ${time.day + 1}`); } }
    // drifting motes: pollen by day, fireflies by night, embers and snow by biome
    if (Math.random() < dt * 14) {
      const a = rnd(6.28), r = rnd(16, 3), x = player.pos[0] + Math.cos(a) * r, z = player.pos[2] + Math.sin(a) * r, y = player.pos[1] + rnd(6, -1);
      if (!W.get(fl(x), fl(y), fl(z)) && W.skyLight(x, y, z) > 9) { const k = biome.key, n = time.night > .5;
        if (k === 'frost_spires') R.particle({ x, y: y + 5, z, vx: rnd(.6, -.6), vy: -1.6, vz: rnd(.6, -.6), life: 5, size: .05, r: .9, g: .95, b: 1 });
        else if (k === 'ember_dunes') R.particle({ x, y, z, vx: 1.4, vy: rnd(.8), vz: rnd(.5, -.5), life: 3, size: .05, r: 1, g: .42, b: .12, glow: 1 });
        else if (MOTES[k]) { const m = MOTES[k]; R.particle({ x, y: y + (m[4] < 0 ? 4 : 0), z, vx: m[5] + rnd(.3, -.3), vy: m[4], vz: rnd(.4, -.4), life: 4, size: m[3], r: m[0], g: m[1], b: m[2], glow: k === 'blossom_highlands' || k === 'painted_canyon' ? 0 : 1 }); }
        else R.particle({ x, y, z, vx: rnd(.4, -.4), vy: rnd(.3, -.1), vz: rnd(.4, -.4), life: 4, size: n ? .07 : .035, r: n ? .6 : 1, g: n ? 1 : .85, b: n ? .45 : .5, glow: 1 }); }
    }
  }
  // Sky colour of the regions with their own air: r, g, b, strength
  const SKIES = { circuit_flats: [.12, .5, .72, .6], skyfall_wreck: [.86, .5, .3, .55], prism_wastes: [.78, .66, .98, .5], the_shatter: [.42, .2, .72, .75], lumen_mire: [.18, .62, .5, .6], painted_canyon: [.98, .66, .46, .35], blossom_highlands: [.95, .74, .86, .35], sunken_isles: [.4, .86, .95, .3] };
  let fogN = [.6, .75, .8], tintN = [.5, .5, .5, 0], alienN = 0;

  function simulate(dt) {
    const coop = game.isCoop(), frozen = game.state === 'title' || (!coop && (game.state === 'paused' || game.state === 'menu')) || waiting;
    time.elapsed += dt;
    if (game.state !== 'title') {
      if (waiting) { if (W.readiness(player.pos[0], player.pos[2], 1) >= 1) { waiting = false; settle(); } }
      else if (!frozen) {
        if (!GW.Net || GW.Net.mode !== 'guest') { const boss = GW.Creatures.boss; if (!boss) time.t += dt / DAY; if (time.t >= 1) { time.t -= 1; time.day++; } }
        if (!player.dead && game.state !== 'won') { movePlayer(dt); vitals(dt); }
        attackCd = Math.max(0, attackCd - dt); useCd = Math.max(0, useCd - dt); updateAim(); if (!player.dead) { mining(dt); secondary(); }
        delayed(dt); updateDrops(dt); updateShots(dt); GW.Creatures.update(dt);
        saveT += dt; if (saveT > 25) { saveT = 0; save(); }
      }
    } else GW.Creatures.update(dt);
    if (!waiting && ['playing', 'menu', 'dead'].includes(game.state)) cooking(dt); // keeps going while its own screen is open
    if (GW.Net) GW.Net.tick(dt);
  }
  // Lift the player clear of terrain that changed or was generated around a saved position.
  function settle() { const p = player.pos; let n = 0; while (collides(p[0], p[1], p[2], 1.8) && n++ < 90) p[1] = fl(p[1]) + 1; fallTop = p[1]; player.vel.fill(0); }

  function prompt() {
    if (game.state !== 'playing') return null; const h = Inv.held();
    if (!locked && !freeLook && !GW.Pad.active) return 'Click to look around';
    if (aim.foe) { const c = aim.foe.creature, s = c.sp || {}; if (c.isEgg) return 'Right click to extract the egg'; if (c.captive) return s.name; if (c.tamed) return s.rideable ? 'Right click to ride' : 'Your companion'; if (s.tameable && !s.hostile) return h && h.key === 'honeyfruit' ? 'Right click to offer honeyfruit' : `${s.name} (tame with honeyfruit)`; return null; }
    const b = aim.block && GW.blocks[aim.block.id]; if (!b || !b.interact) return null;
    return { craft: 'Right click to craft', chest: 'Right click to open', bed: 'Right click to rest', altar: 'Right click to offer Heartshards', shop: 'Right click to trade', door: 'Right click to open or close', swing: 'Right click to open or close', furnace: 'Right click to cook' }[b.interact] || null;
  }

  let last = performance.now(), slowT = 0, qStep = 0, avg = 16, qWas = null, avgWas = 0;
  function autoQuality(ms) {
    if (document.hidden || waiting || game.state === 'title') return; avg += (Math.min(ms, 100) - avg) * .04; slowT = avg > 23 ? slowT + ms : 0; if (slowT < 4000 || qStep > 4) return;
    const q = R.quality; if (!qWas) { qWas = { ...q }; avgWas = avg; }
    // If two cuts bought nothing, the screen or browser is capping the frame rate, not the graphics card: put the quality back.
    if (qStep === 2 && avg > avgWas * .9) { Object.assign(q, qWas); qStep = 9; return; }
    slowT = 0; avg = 16; qStep++;
    if (qStep === 1) { q.scale = .85; } else if (qStep === 2) { q.msaa = false; q.scale = .8; } else if (qStep === 3) q.shadows = false; else if (qStep === 4) q.scale = .65; else if (settings.viewDist > 5) settings.viewDist = 5;
  }
  function frame(now) {
    requestAnimationFrame(frame); const ms = now - last; last = now; const dt = Math.min(.05, Math.max(.001, ms / 1000)); autoQuality(ms);
    try { step(dt); } catch (e) { if (!frame.err) { frame.err = true; console.error(e); } }
  }
  function step(dt) {
    GW.Pad.tick(dt);
    simulate(dt); landKick *= Math.exp(-dt * 9); ambient(dt);
    let pos, yaw = player.yaw, pitch = player.pitch, roll = 0, fov = (settings.fov + fovKick * 57) * Math.PI / 180;
    if (game.state === 'title') { const a = time.elapsed * .035 + 2, r = 26, s = player.pos, y = Math.max(s[1] + 13, W.surfaceY(s[0] + Math.sin(a) * r, s[2] + Math.cos(a) * r) + 5); titleY += (y - titleY) * Math.min(1, dt * .8); if (Math.abs(y - titleY) > 25) titleY = y; pos = [s[0] + Math.sin(a) * r, titleY, s[2] + Math.cos(a) * r]; yaw = a + .15; pitch = -.2; fov = 1.15; }
    else { pos = player.eye(); pos[1] += Math.abs(Math.sin(bob)) * .055 * bobA - landKick; roll = Math.sin(bob) * .004 * bobA + (gliding ? Math.sin(time.elapsed * 1.3) * .03 : 0); if (player.dead) { roll = .5; pos[1] -= 1; } }
    W.stream(pos[0], pos[2], settings.viewDist, waiting ? 26 : 5);
    R.setCamera(pos, yaw, pitch, roll, fov); GW.Creatures.draw(); drawWorldThings(dt); drawHand(dt); R.render(dt);
    objT -= dt; if (objT <= 0 && game.state !== 'title') { objT = .7; nearB = nearBench(); UI.setObjective(waiting ? 'Waking the world...' : GW.Pad.words(objective())); }
    UI.prompt(GW.Pad.words(prompt())); UI.update(dt); if (GW.Net) GW.Net.drawTags(); void nearT; void lastBiome;
  }
  let titleY = 60;

  // A hidden or covered tab stops drawing, and some browsers still call it visible, so watch for missing frames. In co-op, a small timer worker keeps the shared world alive for friends.
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),50)'], { type: 'text/javascript' }))); let lt = performance.now();
    w.onmessage = () => { const n = performance.now(), d = Math.min(.1, (n - lt) / 1000); lt = n; if ((!document.hidden && n - last < 300) || !game.isCoop()) return; simulate(d / 2); simulate(d / 2); W.stream(player.pos[0], player.pos[2], settings.viewDist, 4); };
  } catch { /* co-op still works while the tab is visible */ }

  addEventListener('beforeunload', save); document.addEventListener('visibilitychange', () => { if (document.hidden) { save(); if (game.state === 'playing' && !game.isCoop()) game.pause(); } });

  // ---------------------------------------------------------------- boot
  try {
    const mk = GW.makeTiles; const tiles = GW.tiles = mk(); GW.makeTiles = () => tiles; // painted once, shared with the engine
    R.init(canvas); UI.init(document.getElementById('ui')); titleWorld(); game.applySettings(); UI.show('title');
    addEventListener('pointerdown', () => Audio.init(), { once: true }); addEventListener('keydown', () => Audio.init(), { once: true });
    document.getElementById('boot')?.remove(); requestAnimationFrame(frame);
  } catch (e) { console.error(e); const b = document.getElementById('boot'); if (b) b.textContent = 'Gloamwild could not start: ' + e.message; }
  GW.debug = { step, simulate, start, aim: () => aim, setWaiting: (v) => { waiting = v; } };
})();
