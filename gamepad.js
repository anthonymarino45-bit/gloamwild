// Xbox (and any standard-layout) controller support through the browser Gamepad API.
(() => {
  'use strict';
  const GW = window.GW;
  const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9, LS: 10, RS: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
  const DIRS = ['up', 'down', 'left', 'right'];
  const prev = new Array(17).fill(false), now = new Array(17).fill(false);
  const repeat = { dir: null, t: 0 };
  let index = -1, sprint = false, sneak = false, blockUntilUp = false, lastState = '', rumbleT = 0;

  const Pad = GW.Pad = {
    active: false, move: [0, 0], keys: new Set(),
    // Read once per frame, before the game simulates.
    tick(dt) {
      const gp = find(); rumbleT = Math.max(0, rumbleT - dt);
      if (!gp) { if (index >= 0) lost(); return; }
      index = gp.index;
      for (let i = 0; i < 17; i++) { prev[i] = now[i]; const b = gp.buttons[i]; now[i] = !!b && (i === BTN.LT || i === BTN.RT ? b.value > (prev[i] ? .25 : .45) : b.pressed); }
      const ls = stick(gp.axes[0], gp.axes[1], .16), rs = stick(gp.axes[2], gp.axes[3], .12);
      if (now.some(Boolean) || ls[2] > .3 || rs[2] > .3) use(true);
      if (!Pad.active) return;
      if (now.some((v, i) => v && !prev[i])) GW.Audio.init();
      const g = GW.game, playing = g.state === 'playing';
      if (g.state !== lastState) { // a button held while a screen opens or closes must not leak into the next one
        lastState = g.state; blockUntilUp = true; repeat.dir = null; g.input.release(); Pad.keys.clear(); sprint = sneak = false;
      }
      if (blockUntilUp) { if (now.some(Boolean)) { Pad.move[0] = Pad.move[1] = 0; if (playing) look(rs, dt); return; } blockUntilUp = false; }
      if (playing) play(ls, rs, dt); else menus(ls, rs, dt);
    },
    // Swap keyboard wording for controller buttons in short on-screen hints.
    words(s) {
      if (!Pad.active || !s) return s;
      return s.replace(/^Right click/, 'LT').replace('Hold left mouse', 'Hold RT').replace('Press E', 'Press Y').replace('Press M', 'Press View').replace('Press C to dismount', 'Press B to dismount').replace('Click to look around', '');
    },
    rumble(amount, ms = 160) {
      if (!Pad.active || rumbleT > 0 || GW.game.settings.rumble === false || amount < .08) return;
      const gp = navigator.getGamepads()[index], v = gp && gp.vibrationActuator; if (!v || !v.playEffect) return;
      rumbleT = .07; const a = Math.min(1, amount);
      v.playEffect('dual-rumble', { duration: ms + a * 160, strongMagnitude: a * a, weakMagnitude: Math.min(1, a * .9) }).catch(() => {});
    },
  };

  const hit = (n) => now[BTN[n]] && !prev[BTN[n]], up = (n) => !now[BTN[n]] && prev[BTN[n]];
  function find() {
    let list; try { list = navigator.getGamepads ? navigator.getGamepads() : []; } catch { return null; } // blocked by page policy
    const ok = (p) => p && p.connected && p.axes.length >= 4 && p.buttons.length >= 16;
    if (index >= 0 && ok(list[index])) return list[index];
    for (const p of list) if (ok(p) && p.mapping === 'standard') return p;
    for (const p of list) if (ok(p)) return p;
    return null;
  }
  // Round dead zone, then a curve that keeps small movements precise.
  function stick(x = 0, y = 0, dead) { const l = Math.hypot(x, y); if (l < dead) return [0, 0, 0]; const m = Math.min(1, (l - dead) / (.96 - dead)); return [x / l * m, y / l * m, m]; }
  function use(v) { if (Pad.active === v) return; Pad.active = v; lastState = ''; if (!v) { Pad.keys.clear(); Pad.move[0] = Pad.move[1] = 0; } GW.UI.setPadMode && GW.UI.setPadMode(v); }
  function lost() { index = -1; const was = Pad.active; use(false); now.fill(false); GW.game.input.release(); if (was) { GW.game.pause(); GW.UI.toast('Controller disconnected'); } }

  function look(rs, dt) {
    if (!rs[2]) return; const s = GW.game.settings, p = GW.player, k = (Number(s.padSens) || 1) * Math.pow(rs[2], .8) * (GW.game.input.aimingAtFoe() ? .6 : 1);
    p.yaw -= rs[0] * k * 3.6 * dt; p.pitch = Math.max(-1.55, Math.min(1.55, p.pitch - rs[1] * k * 2.5 * dt * (s.padInvert ? -1 : 1)));
  }
  const key = (code, on) => { if (on) Pad.keys.add(code); else Pad.keys.delete(code); };
  function play(ls, rs, dt) {
    const I = GW.game.input;
    Pad.move[0] = ls[0]; Pad.move[1] = -ls[1]; look(rs, dt);
    if (hit('LS')) { sprint = !sprint; sneak = false; } if (ls[2] < .35 || ls[1] > .3) sprint = false; if (hit('RS')) { sneak = !sneak; sprint = false; }
    key('Space', now[BTN.A]); key('ShiftLeft', sprint); key('KeyC', sneak && !GW.player.riding);
    if (hit('RT')) I.primary(true); if (up('RT')) I.primary(false);
    if (hit('LT')) I.secondary(true); if (up('LT')) I.secondary(false);
    if (hit('LB')) I.hotbar(-1); if (hit('RB')) I.hotbar(1);
    if (hit('B')) I.act(GW.player.riding ? 'dismount' : 'dash'); if (hit('X')) I.act('interact');
    if (hit('DOWN')) I.act('drop'); if (hit('LEFT')) I.act('pick');
    if (hit('Y')) I.act('inventory'); else if (hit('VIEW')) I.act('map'); else if (hit('UP')) I.act('bestiary'); else if (hit('RIGHT')) I.act('chat'); else if (hit('MENU')) I.act('pause');
  }
  function menus(ls, rs, dt) {
    Pad.move[0] = Pad.move[1] = 0; const UI = GW.UI, g = GW.game; if (!UI.pad) return;
    let dir = null;
    for (let i = 0; i < 4; i++) if (now[BTN.UP + i]) dir = DIRS[i];
    if (!dir && ls[2] > .55) dir = Math.abs(ls[0]) > Math.abs(ls[1]) ? (ls[0] > 0 ? 'right' : 'left') : (ls[1] > 0 ? 'down' : 'up');
    if (dir !== repeat.dir) { repeat.dir = dir; repeat.t = .36; if (dir) UI.pad(dir); } else if (dir && (repeat.t -= dt) <= 0) { repeat.t = .1; UI.pad(dir); }
    if (rs[2]) UI.pad('scroll', rs[1] * 900 * dt);
    if (hit('A')) UI.pad('accept'); else if (hit('X')) UI.pad('alt'); else if (hit('Y')) UI.pad('quick'); else if (hit('LB')) UI.pad('tabPrev'); else if (hit('RB')) UI.pad('tabNext');
    else if (hit('B')) { if (!UI.pad('back') && (g.state === 'menu' || g.state === 'paused')) g.resume(); }
    else if ((hit('MENU') || hit('VIEW')) && (g.state === 'menu' || g.state === 'paused')) g.resume();
  }

  // Touching the mouse or keyboard hands control back.
  addEventListener('mousemove', (e) => { if (e.isTrusted && Math.abs(e.movementX) + Math.abs(e.movementY) > 6) use(false); });
  for (const t of ['mousedown', 'keydown']) addEventListener(t, (e) => { if (e.isTrusted) use(false); }, true);
})();
