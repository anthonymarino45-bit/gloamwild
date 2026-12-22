// Gloamwild co-op: up to four players, joined by a six-character code.
// The host's browser runs the world. Friends connect to it directly (WebRTC); PeerJS's public
// server only introduces the two browsers to each other. Everything received is validated.
(() => {
  'use strict';
  const GW = window.GW;
  const LIB = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js', SRI = 'sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu';
  const PREFIX = 'gloamwild-v3-', ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', MAX = 4, RATE = 1 / 12;
  const COLORS = ['#ffb347', '#5fe0c0', '#ff7f9f', '#a99bff'];
  let peer = null, hostConn = null, acc = 0, editsOut = [], applying = false, session = 0;
  const guests = new Map();  // connection -> {proxy, last}
  const locks = new Map();   // chest key -> player id
  const num = (v, a = -1e5, b = 1e5) => (typeof v === 'number' && isFinite(v) ? Math.min(b, Math.max(a, v)) : 0);
  const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, n);
  const r2 = (v) => Math.round(v * 100) / 100;

  function loadLib() {
    if (window.Peer) return Promise.resolve();
    return new Promise((ok, no) => {
      const s = document.createElement('script'); s.src = LIB; s.integrity = SRI; s.crossOrigin = 'anonymous'; s.onload = ok;
      s.onerror = () => { s.remove(); no(new Error('Could not load the co-op service. Check your connection.')); }; document.head.append(s);
    });
  }
  const explain = (e) => ({
    'peer-unavailable': 'No world found with that code. Ask the host to check it is still open.', network: 'Could not reach the matchmaking server.', 'server-error': 'The matchmaking server is not answering. Try again shortly.',
    'browser-incompatible': 'This browser does not support direct connections.', webrtc: 'The two networks could not connect directly.',
  }[e && e.type] || (e && e.message) || 'Connection failed.');

  function remotePlayer(id, name, color, send) {
    return {
      id, name, color, pos: [0, 60, 0], to: [0, 60, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, yawTo: 0, hp: 100, maxHp: 100, dead: false, held: null, swings: 0, ridingId: null, riding: null, ping: 0, fresh: false,
      eye() { return [this.pos[0], this.pos[1] + 1.62, this.pos[2]]; },
      hurt(d, from, cause) { if (this.dead || !send) return; const p = from && (from.pos || from); this.flash = .6; send({ t: 'hurt', d: r2(d), f: p ? [r2(p[0]), r2(p[1]), r2(p[2])] : null, c: cause || '' }); },
      heal(n) { if (send) send({ t: 'heal', n }); },
      knock(x, y, z) { if (send) send({ t: 'knock', v: [r2(x), r2(y), r2(z)] }); },
      set slowT(v) { if (send) send({ t: 'slow', v }); }, get slowT() { return 0; },
    };
  }
  function applyPose(p, m) {
    if (!Array.isArray(m.p)) return; const to = m.p.map((v) => num(v)); if (to.length !== 3) return;
    p.to = to; if (!p.fresh || Math.hypot(to[0] - p.pos[0], to[1] - p.pos[1], to[2] - p.pos[2]) > 14) { p.pos = to.slice(); p.fresh = true; }
    p.yawTo = num(m.y); p.pitch = num(m.x, -1.6, 1.6); p.hp = num(m.h, 0, 1000); p.maxHp = num(m.m, 1, 1000) || 100; p.dead = !!m.d; p.held = typeof m.i === 'string' && GW.items[m.i] ? m.i : null; p.swings = num(m.s); p.ridingId = m.r ?? null;
  }
  const pose = (p) => ({ p: p.pos.map(r2), y: r2(p.yaw), x: r2(p.pitch), h: Math.ceil(p.hp), m: p.maxHp, d: p.dead ? 1 : 0, i: p === GW.player ? (GW.Inv.held() || {}).key || null : p.held, s: p.swings, r: p === GW.player ? (p.riding ? p.riding.id : null) : p.ridingId });

  function applyEdits(list) {
    if (!Array.isArray(list)) return []; const ok = [];
    applying = true;
    for (const e of list.slice(0, 4000)) {
      if (!Array.isArray(e) || e.length !== 4) continue; const [x, y, z, id] = e;
      if (![x, y, z, id].every(Number.isInteger) || y < 1 || y > GW.H - 2 || Math.abs(x) > 1e5 || Math.abs(z) > 1e5 || !GW.blocks[id]) continue;
      const old = GW.world.get(x, y, z); if (old !== id && GW.world.loaded(x, z) && list.length < 12) { if (!id && old) GW.game.breakEffect(x, y, z, old); else if (id) GW.game.placeEffect(x, y, z, id); }
      GW.world.set(x, y, z, id); ok.push(e);
    }
    applying = false; return ok;
  }

  const Net = GW.Net = {
    mode: 'solo', code: null, status: 'idle', error: null, name: 'Wanderer', peers: [],
    setName(s) { Net.name = str(s, 16) || 'Wanderer'; try { localStorage.setItem('gloamwild-name', Net.name); } catch { /* fine */ } },

    async host(o = {}) {
      if (Net.mode === 'host') return Net.code; Net.close(); const me = ++session; Net.status = 'connecting'; Net.error = null;
      try {
        await loadLib();
        for (let tries = 0; ; tries++) {
          const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (v) => ABC[v % ABC.length]).join('');
          try { peer = await openPeer(PREFIX + code); Net.code = code; break; } catch (e) { if (e.type !== 'unavailable-id' || tries > 3) throw e; }
        }
        if (me !== session) { peer.destroy(); throw new Error('Cancelled.'); }
      } catch (e) { Net.status = 'error'; Net.error = explain(e); throw new Error(Net.error); }
      Net.mode = 'host'; Net.status = 'connected'; GW.player.name = Net.name; GW.player.color = COLORS[0];
      peer.on('connection', accept);
      peer.on('disconnected', () => { if (peer && !peer.destroyed) setTimeout(() => { try { peer && peer.reconnect(); } catch { /* existing friends stay connected */ } }, 2000); });
      if (!o.current) { if (o.fresh || !GW.game.hasSave()) GW.game.newGame(o.seed); else GW.game.continueGame(); }
      GW.UI.chat(null, null, `Your world is open. Join code: ${Net.code}`);
      return Net.code;
    },

    async join(raw) {
      const code = str(raw, 12).toUpperCase().replace(/[^A-Z0-9]/g, ''); if (code.length !== 6) { Net.status = 'error'; Net.error = 'Codes have six letters and numbers.'; throw new Error(Net.error); }
      Net.close(); const me = ++session; Net.status = 'connecting'; Net.error = null;
      try {
        await loadLib(); peer = await openPeer(); if (me !== session) throw new Error('Cancelled.');
        await new Promise((ok, no) => {
          const c = hostConn = peer.connect(PREFIX + code, { reliable: true }), timer = setTimeout(() => no(new Error('The host did not answer. Some work and school networks block direct connections.')), 20000);
          const fail = (e) => { clearTimeout(timer); no(e); };
          peer.on('error', fail); c.on('error', fail);
          c.on('open', () => c.send({ t: 'hello', name: Net.name, id: GW.player.id }));
          c.on('data', (m) => { try { if (m && m.t === 'welcome') { clearTimeout(timer); welcome(m); ok(); } else if (m && m.t === 'full') fail(new Error('That world already has four players.')); else if (Net.mode === 'guest') fromHost(m); } catch (e) { console.warn('Ignored a bad message', e); } });
          c.on('close', () => { fail(new Error('The host closed the world.')); if (Net.mode === 'guest' && hostConn === c) { GW.game.quitToTitle(); GW.UI.toast('The host closed the world. Your items are saved for next time.'); } });
        });
        Net.code = code; Net.status = 'connected';
      } catch (e) { const msg = explain(e); Net.close(); Net.status = 'error'; Net.error = msg; throw new Error(msg); }
    },

    close() {
      session++; for (const c of guests.keys()) { try { c.close(); } catch { /* already closed */ } } guests.clear(); locks.clear(); const h = hostConn; hostConn = null; if (h) try { h.close(); } catch { /* already closed */ }
      if (peer) { const p = peer; peer = null; try { p.destroy(); } catch { /* already gone */ } }
      Net.mode = 'solo'; Net.code = null; Net.status = 'idle'; Net.peers = []; GW.players = [GW.player]; editsOut = [];
    },
    leave() { Net.close(); },

    toHost(m) { if (Net.mode === 'guest' && hostConn && hostConn.open) hostConn.send(m); },
    broadcast(m, except) { if (Net.mode === 'host') for (const c of guests.keys()) if (c !== except && c.open) c.send(m); },
    relay(m) { if (Net.mode === 'guest') Net.toHost(m); else Net.broadcast(m); },
    broadcastDrop(x, y, z, key, n) { Net.broadcast({ t: 'loot', x: r2(x), y: r2(y), z: r2(z), key, n }); },
    shareDrop(d) { if (Net.mode === 'solo') return; d.shared = true; Net.relay({ t: 'drop', d: { x: r2(d.x), y: r2(d.y), z: r2(d.z), vx: r2(d.vx), vy: r2(d.vy), vz: r2(d.vz), key: d.key, n: d.n, did: d.did } }); },
    takeDrop(did) { if (Net.mode !== 'solo') Net.relay({ t: 'took', did }); },
    shareShot(s) { if (Net.mode !== 'solo') Net.relay({ t: 'shot', s: { kind: s.kind, x: r2(s.x), y: r2(s.y), z: r2(s.z), vx: r2(s.vx), vy: r2(s.vy), vz: r2(s.vz), life: s.life } }); },
    shareFx(k, a) { if (Net.mode !== 'solo') Net.relay({ t: 'fx', k, a: a.map(r2) }); },
    sendChat(text) { const s = str(text, 160); if (!s) return; GW.UI.chat(Net.name, GW.player.color, s); Net.relay({ t: 'chat', s }); },
    chestBusy: (k) => locks.has(k),

    tick(dt) {
      if (Net.mode === 'solo') return;
      const k = 1 - Math.exp(-dt * 13);
      for (const p of Net.peers) {
        for (let i = 0; i < 3; i++) { const o = p.pos[i]; p.pos[i] += (p.to[i] - o) * k; p.vel[i] += ((p.pos[i] - o) / dt - p.vel[i]) * .25; }
        let d = (p.yawTo - p.yaw) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; p.yaw += d * k; p.flash = Math.max(0, (p.flash || 0) - dt * 3);
      }
      acc += dt; if (acc < RATE) return; acc = 0;
      if (Net.mode === 'guest') {
        const c = GW.player.riding; Net.toHost({ t: 'me', s: pose(GW.player), c: c ? [r2(c.x), r2(c.y), r2(c.z), r2(c.yaw)] : null }); if (editsOut.length) { Net.toHost({ t: 'edits', e: editsOut }); editsOut = []; }
      } else {
        const open = GW.game.chestOpenKey(); for (const [key, who] of locks) if (who === GW.player.id && key !== open) locks.delete(key); if (open) locks.set(open, GW.player.id);
        const boss = GW.Creatures.boss;
        Net.broadcast({ t: 'state', time: [GW.time.day, GW.time.t], b: boss ? 1 : 0, pl: GW.players.map((p) => ({ id: p.id, name: p.name, color: p.color, ...pose(p) })), cr: GW.Creatures.snapshot() });
        if (editsOut.length) { Net.broadcast({ t: 'edits', e: editsOut }); editsOut = []; }
      }
    },
    drawTags() {
      if (Net.mode === 'solo') { if (Net.tagged) { Net.tagged = false; GW.UI.nameTags([]); } return; }
      const e = GW.player.pos, out = []; for (const p of Net.peers) { const s = GW.R.project(p.pos[0], p.pos[1] + 2.35, p.pos[2]), d = Math.hypot(p.pos[0] - e[0], p.pos[1] - e[1], p.pos[2] - e[2]); if (s && !p.dead) out.push({ id: p.id, name: p.name, color: p.color, sx: s[0], sy: s[1], dist: d, hp: p.hp / p.maxHp }); } Net.tagged = true; GW.UI.nameTags(out);
    },
  };
  try { Net.name = str(localStorage.getItem('gloamwild-name'), 16) || 'Wanderer'; } catch { /* default name */ }
  GW.world.onEdit = (x, y, z, id) => { if (!applying && Net.mode !== 'solo') editsOut.push([x, y, z, id]); };

  function openPeer(id) {
    return new Promise((ok, no) => {
      const p = id ? new window.Peer(id) : new window.Peer(), t = setTimeout(() => { p.destroy(); no(new Error('The matchmaking server did not answer.')); }, 15000);
      p.on('open', () => { clearTimeout(t); ok(p); }); p.on('error', (e) => { clearTimeout(t); no(e); });
    });
  }

  // ------------------------------------------------------------------ host side
  function accept(c) {
    c.on('data', (m) => { try { if (m && typeof m === 'object') fromGuest(c, m); } catch (e) { console.warn('Ignored a bad message', e); } });
    const bye = () => { const g = guests.get(c); if (!g) return; guests.delete(c); for (const [k, who] of locks) if (who === g.id) locks.delete(k); for (const q of GW.Creatures.list) if (q.riderId === g.id) q.riderId = null; refresh(); GW.UI.chat(null, null, `${g.name} left.`); Net.broadcast({ t: 'say', s: `${g.name} left.` }); };
    c.on('close', bye); c.on('error', bye);
  }
  function refresh() { Net.peers = [...guests.values()]; GW.players = [GW.player, ...Net.peers]; }
  function fromGuest(c, m) {
    const g = guests.get(c), game = GW.game, C = GW.Creatures;
    if (m.t === 'hello') {
      if (g) return; if (guests.size >= MAX - 1) { c.send({ t: 'full' }); setTimeout(() => c.close(), 500); return; }
      let id = str(m.id, 24) || Math.random().toString(36).slice(2); if (GW.players.some((p) => p.id === id)) id += '-' + Math.random().toString(36).slice(2, 5);
      const used = GW.players.map((p) => p.color), p = remotePlayer(id, str(m.name, 16) || 'Friend', COLORS.find((k) => !used.includes(k)) || COLORS[3], (x) => { if (c.open) c.send(x); });
      p.pos = GW.player.pos.slice(); p.to = p.pos.slice(); guests.set(c, p); refresh();
      c.send({ t: 'welcome', id, color: p.color, world: game.worldPacket() }); GW.UI.chat(null, null, `${p.name} joined.`); Net.broadcast({ t: 'say', s: `${p.name} joined.` }, c); return;
    }
    if (!g) return;
    const cr = Number.isInteger(m.id) ? C.byId(m.id) : null, near = (q, d) => q && Math.hypot(q.x - g.pos[0], q.y - g.pos[1], q.z - g.pos[2]) < d, xyz = [m.x, m.y, m.z].every(Number.isInteger), k = [m.x, m.y, m.z].join();
    switch (m.t) {
      case 'me': if (m.s) applyPose(g, m.s); if (Array.isArray(m.c) && g.ridingId != null) { const q = C.byId(g.ridingId); if (q && q.riderId === g.id) C.setPose(q, ...m.c.slice(0, 4).map((v) => num(v))); } break;
      case 'edits': { const ok = applyEdits(m.e); if (ok.length) Net.broadcast({ t: 'edits', e: ok }, c); break; }
      case 'hit': if (cr && !cr.dead && near(cr, 90)) C.hit(cr, num(m.d, 0, 90), num(m.dx, -1, 1), num(m.dz, -1, 1), { player: g }); break;
      case 'interact': if (near(cr, 12)) { const r = C.interact(cr, str(m.key, 32), g); if (r === true) c.send({ t: 'used', key: str(m.key, 32) }); else if (r && r.give) c.send({ t: 'give', key: r.give, n: 1 }); } break;
      case 'mount': if (near(cr, 14) && cr.tamed && !(cr.scale <= .75) && !cr.riderId) cr.riderId = g.id; else c.send({ t: 'unmount' }); break;
      case 'dismount': if (cr && cr.riderId === g.id) cr.riderId = null; break;
      case 'summon': if (!C.boss && !game.won) game.summonBoss(); break;
      case 'buy': { const s = C.species[m.key]; if (!s || !s.price) break; if (C.addCaptive(m.key, g.id)) { const l = `${s.name} moved into the viewing hall.`; c.send({ t: 'toast', s: l }); GW.UI.chat(null, null, `${g.name}: ${l}`); } else { c.send({ t: 'give', key: 'glint', n: s.price }); c.send({ t: 'toast', s: 'The viewing hall is full. Your Glints were returned.' }); } break; }
      case 'egg': { if (!GW.items['egg_' + m.key] || !Array.isArray(m.p)) break; const q = m.p.map((v) => num(v)); if (Math.hypot(q[0] - g.pos[0], q[1] - g.pos[1], q[2] - g.pos[2]) > 12 || !C.placeEgg(m.key, q[0], q[1], q[2], g)) { c.send({ t: 'give', key: 'egg_' + m.key, n: 1 }); c.send({ t: 'toast', s: 'That egg could not be placed.' }); } break; }
      case 'sleep': game.wake(); Net.broadcast({ t: 'toast', s: 'Dawn breaks over the wilds.' }); break;
      case 'chest': if (!xyz) break; if (locks.has(k)) c.send({ t: 'toast', s: 'A friend is looking through this chest.' }); else { locks.set(k, g.id); c.send({ t: 'chest', x: m.x, y: m.y, z: m.z, slots: game.chestAt(m.x, m.y, m.z) }); } break;
      case 'chestClose': if (xyz && locks.get(k) === g.id) { locks.delete(k); const s = cleanSlots(m.slots), o = game.chestAt(m.x, m.y, m.z); for (let i = 0; i < 18; i++) o[i] = s[i]; } break;
      case 'chestBreak': if (xyz) for (const s of game.takeChest(m.x, m.y, m.z)) c.send({ t: 'loot', x: m.x + .5, y: m.y + .6, z: m.z + .5, key: s.key, n: s.n }); break;
      case 'drop': case 'took': case 'shot': case 'fx': shared(m); Net.broadcast(m, c); break;
      case 'chat': { const s = str(m.s, 160); if (s) { GW.UI.chat(g.name, g.color, s); Net.broadcast({ t: 'chat', n: g.name, c: g.color, s }, c); } break; }
    }
  }
  const cleanSlots = (a) => Array.from({ length: 18 }, (_, i) => { const s = Array.isArray(a) && a[i]; return s && GW.items[s.key] && Number.isInteger(s.n) && s.n > 0 ? { key: s.key, n: Math.min(s.n, GW.items[s.key].stack || 64) } : null; });
  function shared(m) {
    const game = GW.game;
    if (m.t === 'drop' && m.d && GW.items[m.d.key]) { const s = m.d, d = game.addDrop(num(s.x), num(s.y), num(s.z), s.key, num(s.n, 1, 99) | 0, 1); d.vx = num(s.vx, -20, 20); d.vy = num(s.vy, -20, 20); d.vz = num(s.vz, -20, 20); d.did = str(s.did, 12); d.shared = true; }
    else if (m.t === 'took') { const i = game.drops.findIndex((d) => d.did === m.did); if (i >= 0) game.drops.splice(i, 1); }
    else if (m.t === 'shot' && m.s) { const s = m.s; game.addShot({ kind: s.kind === 'bomb' || s.kind === 'plasma' ? s.kind : 'bolt', x: num(s.x), y: num(s.y), z: num(s.z), vx: num(s.vx, -80, 80), vy: num(s.vy, -80, 80), vz: num(s.vz, -80, 80), life: num(s.life, 0, 4) || undefined, mine: false }); }
    else if (m.t === 'fx' && m.k === 'boom' && Array.isArray(m.a)) game.boomFx(num(m.a[0]), num(m.a[1]), num(m.a[2]), 3.2);
  }

  // ------------------------------------------------------------------ guest side
  function welcome(m) {
    const w = m.world, saved = GW.game.guestSave(w.seed), P = GW.player; P.name = Net.name; P.netId = String(m.id); P.color = String(m.color);
    Net.mode = 'guest'; GW.players = [P]; if (P.netId !== P.id) P.id = P.netId;
    GW.game.startAsGuest({ seed: w.seed, gv: w.gv, edits: w.edits, time: w.time, spawn: w.spawn, inv: saved && saved.inv, player: saved && saved.player, jobs: saved && saved.jobs, furn: saved && saved.furn });
  }
  function fromHost(m) {
    if (!m || typeof m !== 'object') return; const P = GW.player, UI = GW.UI;
    switch (m.t) {
      case 'state': {
        if (Array.isArray(m.time)) { GW.time.day = num(m.time[0]); GW.time.t = num(m.time[1], 0, 1); }
        const seen = new Set();
        for (const s of (Array.isArray(m.pl) ? m.pl : []).slice(0, MAX)) { if (s.id === P.id) continue; seen.add(s.id); let p = Net.peers.find((q) => q.id === s.id); if (!p) { p = remotePlayer(s.id, str(s.name, 16) || 'Friend', /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : COLORS[1], null); Net.peers.push(p); } applyPose(p, s); }
        Net.peers = Net.peers.filter((p) => seen.has(p.id)); GW.players = [P, ...Net.peers]; GW.Creatures.applySnapshot(m.cr); break;
      }
      case 'edits': applyEdits(m.e); break;
      case 'hurt': P.hurt(num(m.d, 0, 999), Array.isArray(m.f) ? m.f.map((v) => num(v)) : null, str(m.c, 60)); break;
      case 'heal': P.heal(num(m.n, 0, 100)); break;
      case 'knock': if (Array.isArray(m.v)) P.knock(...m.v.map((v) => num(v, -40, 40))); break;
      case 'slow': P.slowT = num(m.v, 0, 10); break;
      case 'loot': GW.game.addDrop(num(m.x), num(m.y), num(m.z), m.key, num(m.n, 1, 99) | 0); break;
      case 'give': if (GW.items[m.key]) GW.game.giveItem(m.key, num(m.n, 1, 999) | 0); break;
      case 'used': GW.Inv.remove(m.key, 1); break;
      case 'unmount': if (P.riding) { P.riding.riderId = null; P.riding = null; } break;
      case 'chest': GW.game.showChest(m.x, m.y, m.z, cleanSlots(m.slots)); break;
      case 'toast': UI.toast(str(m.s, 120)); break;
      case 'say': UI.chat(null, null, str(m.s, 120)); break;
      case 'chat': UI.chat(str(m.n, 16), /^#[0-9a-f]{6}$/i.test(m.c) ? m.c : '#ffffff', str(m.s, 160)); break;
      case 'won': GW.game.win(); break;
      default: shared(m);
    }
  }
  addEventListener('pagehide', () => Net.close());
})();
