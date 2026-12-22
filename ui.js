/* GLOAMWILD interface: inventory data (GW.Inv), HUD, screens, menus, co-op panels and chat (GW.UI).
   All text goes in through textContent; innerHTML is only ever given constants from this file.
   Player names and chat come from strangers, so nothing else is allowed to touch them. */
(() => {
  'use strict';
  const GW = window.GW = window.GW || {};

  const has = (obj, key) => obj != null && Object.prototype.hasOwnProperty.call(obj, key);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const itemDef = (key) => (typeof key === 'string' && has(GW.items, key) ? GW.items[key] : null);
  const itemName = (key) => (itemDef(key) || {}).name || String(key).replace(/_/g, ' ');
  const stackSize = (key) => Math.max(1, Math.floor((itemDef(key) || {}).stack) || 1);
  const gearSlotOf = (key) => {
    const def = itemDef(key);
    if (!def || def.type !== 'gear') return null;
    return def.armor ? 'armor' : 'charm';
  };

  // =====================================================================
  // Inventory data
  // =====================================================================
  const SLOTS = 36, HOTBAR = 9;

  const Inv = GW.Inv = {
    slots: new Array(SLOTS).fill(null),
    gear: { armor: null, charm: null }, // item keys
    selected: 0,
    cursor: null, // stack held by the mouse while a menu is open; saved so it cannot be lost

    held() { return this.slots[this.selected] || null; },

    // Tops up matching stacks first, then fills empty slots (hotbar first). Returns what did not fit.
    add(key, n) {
      n = Math.floor(n);
      if (!(n > 0)) return 0;
      if (!itemDef(key)) return n;
      return addTo(this.slots, key, n);
    },

    count(key) {
      let total = 0;
      for (const s of this.slots) if (s && s.key === key) total += s.n;
      return total;
    },

    // All or nothing. Takes from the back of the pack before the hotbar.
    remove(key, n) {
      n = n === undefined ? 1 : Math.floor(n);
      if (!(n > 0)) return true;
      if (this.count(key) < n) return false;
      for (let i = SLOTS - 1; i >= 0 && n > 0; i--) {
        const s = this.slots[i];
        if (!s || s.key !== key) continue;
        const take = Math.min(n, s.n);
        s.n -= take;
        n -= take;
        if (s.n <= 0) this.slots[i] = null;
      }
      return true;
    },

    consumeHeld(n) {
      n = n === undefined ? 1 : Math.floor(n);
      const s = this.held();
      if (!s || s.n < n) return false;
      s.n -= n;
      if (s.n <= 0) this.slots[this.selected] = null;
      return true;
    },

    clear() {
      this.slots.fill(null);
      this.gear.armor = this.gear.charm = null;
      this.cursor = null;
      this.selected = 0;
    },

    serialize() {
      return {
        slots: this.slots.map((s) => (s ? { key: s.key, n: s.n } : null)),
        gear: { armor: this.gear.armor, charm: this.gear.charm },
        selected: this.selected,
        cursor: this.cursor ? { key: this.cursor.key, n: this.cursor.n } : null,
      };
    },

    // Accepts anything: unknown items, bad counts and wrong shapes are dropped.
    restore(json) {
      this.clear();
      let data = json;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
      if (!data || typeof data !== 'object') return;
      if (Array.isArray(data.slots)) {
        for (let i = 0; i < SLOTS; i++) this.slots[i] = cleanStack(data.slots[i]);
      }
      const gear = data.gear && typeof data.gear === 'object' ? data.gear : {};
      for (const where of ['armor', 'charm']) {
        const key = gear[where] && typeof gear[where] === 'object' ? gear[where].key : gear[where];
        if (gearSlotOf(key) === where) this.gear[where] = key;
      }
      if (Number.isInteger(data.selected)) this.selected = clamp(data.selected, 0, HOTBAR - 1);
      const loose = cleanStack(data.cursor);
      if (loose) this.add(loose.key, loose.n);
    },

    canCraft(recipe, atBench) {
      if (!recipe || !Array.isArray(recipe.in) || (recipe.bench && atBench !== true) || (recipe.furnace && atBench !== 'furnace')) return false;
      const needs = totals(recipe);
      for (const key in needs) if (this.count(key) < needs[key]) return false;
      return true;
    },

    // Returns false and changes nothing when ingredients are missing or the result would not fit.
    craft(recipe, atBench) {
      if (!this.canCraft(recipe, atBench) || !itemDef(recipe.out[0])) return false;
      const before = this.slots.map((s) => (s ? { key: s.key, n: s.n } : null));
      const needs = totals(recipe);
      for (const key in needs) this.remove(key, needs[key]);
      if (this.add(recipe.out[0], recipe.out[1] || 1) > 0) {
        for (let i = 0; i < SLOTS; i++) this.slots[i] = before[i];
        return false;
      }
      return true;
    },
  };

  function totals(recipe) {
    const needs = Object.create(null);
    for (const [key, n] of recipe.in) needs[key] = (needs[key] || 0) + n;
    return needs;
  }

  function addTo(slots, key, n) {
    const max = stackSize(key);
    for (const s of slots) {
      if (n <= 0) return 0;
      if (!s || s.key !== key || s.n >= max) continue;
      const put = Math.min(n, max - s.n);
      s.n += put;
      n -= put;
    }
    for (let i = 0; i < slots.length && n > 0; i++) {
      if (slots[i]) continue;
      const put = Math.min(n, max);
      slots[i] = { key, n: put };
      n -= put;
    }
    return n;
  }

  function cleanStack(s) {
    if (!s || typeof s !== 'object' || !itemDef(s.key)) return null;
    const n = Math.floor(Number(s.n));
    return n > 0 ? { key: s.key, n: Math.min(n, stackSize(s.key)) } : null;
  }

  // =====================================================================
  // DOM helpers
  // =====================================================================
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const key in props || {}) {
      const v = props[key];
      if (v === null || v === undefined || v === false) continue;
      if (key.startsWith('on')) el.addEventListener(key.slice(2), v);
      else if (key === 'class') el.className = v;
      else if (key === 'text') el.textContent = v;
      else el.setAttribute(key, v === true ? '' : v);
    }
    for (const c of children.flat(3)) if (c != null && c !== false) el.append(c);
    return el;
  }

  // `markup` must be a constant written in this file.
  function svg(className, viewBox, markup) {
    const box = document.createElement('div');
    box.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" aria-hidden="true" focusable="false">${markup}</svg>`;
    const el = box.firstChild;
    el.setAttribute('class', className);
    return el;
  }

  // Writers that skip the DOM when nothing changed.
  const setText = (el, v) => { if (el._text !== v) { el._text = v; el.textContent = v; } };
  const setStyle = (el, prop, v) => {
    const seen = el._style || (el._style = {});
    if (seen[prop] !== v) { seen[prop] = v; el.style.setProperty(prop, v); }
  };
  const setClass = (el, name, on) => {
    const seen = el._class || (el._class = {});
    if (seen[name] !== on) { seen[name] = on; el.classList.toggle(name, on); }
  };
  const setAttr = (el, name, v) => {
    const seen = el._attr || (el._attr = {});
    if (seen[name] !== v) { seen[name] = v; el.setAttribute(name, v); }
  };
  const setHidden = (el, v) => { if (el.hidden !== v) el.hidden = v; };

  function replay(el, name) {
    el.classList.remove(name);
    void el.offsetWidth; // restart the CSS animation
    el.classList.add(name);
  }

  const sound = (name) => { if (GW.Audio) GW.Audio.sfx(name); };
  const safeColour = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#63e2c2');

  function drawIcon(canvas, key) {
    if (canvas._key === key) return;
    canvas._key = key;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, 48, 48);
    if (!key) return;
    try {
      g.drawImage(GW.itemIcon(key), 0, 0, 48, 48);
    } catch (e) { // an item without art still gets a visible token
      g.fillStyle = (itemDef(key) || {}).color || '#c9a6ff';
      g.beginPath();
      g.arc(24, 24, 15, 0, 7);
      g.fill();
    }
  }
  function icon(key, className) {
    const c = h('canvas', { width: 48, height: 48, class: 'gw-icon ' + (className || ''), 'aria-hidden': 'true' });
    drawIcon(c, key);
    return c;
  }

  // =====================================================================
  // State shared by the HUD, screens and menus
  // =====================================================================
  let root = null;
  let hud = null;
  let toastBox, screenLayer, menuLayer, tip;
  let screenName = null, screenView = 'main', screenData = {};
  let shownAt = 0; // when the current layer appeared
  let menu = null; // {name, data, tick, destroy, bench}

  const net = () => GW.Net || null;
  const inCoop = () => !!net() && (net().mode === 'host' || net().mode === 'guest');
  const peers = () => (inCoop() && net().peers) || [];

  // =====================================================================
  // HUD
  // =====================================================================
  const SUN_RAYS = Array.from({ length: 12 }, (_, i) =>
    `<path d="M50 17 q3 5 0 10 q-3 -5 0 -10" transform="rotate(${i * 30} 50 50)"/>`).join('');

  function buildHud() {
    const el = h('div', { class: 'gw-hud', hidden: true });

    const orb = svg('gw-orb', '0 0 140 140', `
      <defs>
        <radialGradient id="gwEmber" cx=".42" cy=".34" r=".8">
          <stop offset="0" stop-color="#fff0b8"/><stop offset=".3" stop-color="#ffb14e"/>
          <stop offset=".68" stop-color="#f4574f"/><stop offset="1" stop-color="#8e2350"/>
        </radialGradient>
        <radialGradient id="gwHusk" cx=".5" cy=".4" r=".7">
          <stop offset="0" stop-color="#432249"/><stop offset="1" stop-color="#1a1032"/>
        </radialGradient>
        <clipPath id="gwOrbClip"><circle cx="70" cy="70" r="37"/></clipPath>
      </defs>
      <circle cx="70" cy="70" r="66" fill="#170f2e" opacity=".62"/>
      <circle cx="70" cy="70" r="37" fill="url(#gwHusk)"/>
      <g clip-path="url(#gwOrbClip)"><g data-el="fill">
        <path fill="url(#gwEmber)" d="M20 33 q12.5 -5 25 0 t25 0 t25 0 t25 0 V112 H20Z"/>
      </g></g>
      <circle cx="70" cy="70" r="37.5" fill="none" stroke="#ffd89a" stroke-opacity=".55" stroke-width="1.5"/>
      <path d="M50 57 q6 -14 21 -15" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="3.5" stroke-linecap="round"/>
      <g fill="none" stroke-width="6" stroke-linecap="round">
        <path d="M57 119.3 A51 51 0 0 1 57 20.7" stroke="#3a2350"/>
        <path d="M83 119.3 A51 51 0 0 0 83 20.7" stroke="#1f3352" class="gw-wind-bed"/>
        <path data-el="food" pathLength="100" d="M57 119.3 A51 51 0 0 1 57 20.7" stroke="#ffc766" stroke-dasharray="100 200"/>
        <path data-el="stamina" pathLength="100" d="M83 119.3 A51 51 0 0 0 83 20.7" stroke="#63e2c2" stroke-dasharray="100 200"/>
      </g>`);
    const hpText = h('span', { class: 'gw-orb-num' });
    const vitals = h('div', { class: 'gw-vitals' }, orb, hpText,
      h('span', { class: 'gw-orb-key gw-key-food', text: 'Food' }), h('span', { class: 'gw-orb-key gw-key-stamina', text: 'Wind' }));

    const dial = svg('gw-dial', '0 0 100 100', `
      <defs>
        <radialGradient id="gwSun"><stop offset="0" stop-color="#fff3c4"/><stop offset=".6" stop-color="#ffc766"/><stop offset="1" stop-color="#ff8b5e"/></radialGradient>
        <clipPath id="gwSunClip"><circle cx="50" cy="50" r="18.5"/></clipPath>
      </defs>
      <circle cx="50" cy="50" r="48" fill="#170f2e" opacity=".7"/>
      <path d="M8 50 A42 42 0 0 1 92 50" fill="none" stroke="#ffc766" stroke-opacity=".55" stroke-width="2.5"/>
      <path d="M8 50 A42 42 0 0 0 92 50" fill="none" stroke="#8a78e0" stroke-opacity=".7" stroke-width="2.5"/>
      <g data-el="rays" fill="#ffb860">${SUN_RAYS}</g>
      <circle cx="50" cy="50" r="18" fill="url(#gwSun)"/>
      <g clip-path="url(#gwSunClip)"><g data-el="bite" fill="#2a1644">
        <circle cx="50" cy="50" r="20"/><circle cx="31" cy="40" r="5.5"/><circle cx="29" cy="50" r="5.5"/><circle cx="31" cy="60" r="5.5"/>
      </g></g>
      <circle cx="50" cy="50" r="18.5" fill="none" stroke="#ff9a72" stroke-opacity=".7" stroke-width="1.2"/>
      <g data-el="hand"><circle cx="50" cy="8" r="5" fill="#fff0c9" stroke="#2a1644" stroke-width="1.5"/></g>`);
    const dayText = h('span', { class: 'gw-day' });
    const phaseText = h('span', { class: 'gw-phase' });
    const biomeText = h('span', { class: 'gw-place' });

    const strip = h('div', { class: 'gw-compass' });
    const compassMarks = [];
    ['N', '', 'E', '', 'S', '', 'W', ''].forEach((label, i) => {
      const m = h('span', { class: label ? 'gw-cardinal' : 'gw-tick', text: label });
      strip.append(m);
      compassMarks.push({ el: m, angle: i * Math.PI / 4 });
    });
    const pins = h('div', { class: 'gw-pins' });
    strip.append(pins, h('i', { class: 'gw-needle' }));

    const bossName = h('span', { class: 'gw-boss-name' });
    const bossFill = h('i', { class: 'gw-boss-fill' });
    const bossTrail = h('i', { class: 'gw-boss-trail' });
    const boss = h('div', { class: 'gw-boss', hidden: true }, bossName, h('div', { class: 'gw-boss-bar' }, bossTrail, bossFill));

    const objective = h('p', { class: 'gw-objective', hidden: true });

    const cross = svg('gw-cross', '0 0 60 60', `
      <circle cx="30" cy="30" r="15" fill="none" stroke="#1a1032" stroke-opacity=".5" stroke-width="5" data-el="ringBack" opacity="0"/>
      <circle cx="30" cy="30" r="15" fill="none" stroke="#ffc766" stroke-width="3.5" stroke-linecap="round" pathLength="100"
        stroke-dasharray="0 200" transform="rotate(-90 30 30)" data-el="ring" opacity="0"/>
      <g fill="#fff6e0" stroke="#1a1032" stroke-opacity=".65" stroke-width="1">
        <circle cx="30" cy="30" r="2.2"/>
        <path d="M30 20 q1.8 2.5 0 5 q-1.8 -2.5 0 -5"/>
        <path d="M30 20 q1.8 2.5 0 5 q-1.8 -2.5 0 -5" transform="rotate(120 30 30)"/>
        <path d="M30 20 q1.8 2.5 0 5 q-1.8 -2.5 0 -5" transform="rotate(240 30 30)"/>
      </g>`);
    const promptEl = h('p', { class: 'gw-prompt', hidden: true });

    const hotSlots = [];
    const hotbar = h('div', { class: 'gw-hotbar' });
    for (let i = 0; i < HOTBAR; i++) {
      const canvas = icon(null);
      const count = h('span', { class: 'gw-count' });
      const slot = h('div', { class: 'gw-pebble gw-pebble-' + (i % 4) }, canvas, count);
      // The bar follows a gentle smile-shaped curve.
      slot.style.setProperty('--lift', (Math.pow((i - 4) / 4, 2) * -9).toFixed(1) + 'px');
      hotbar.append(slot);
      hotSlots.push({ slot, canvas, count });
    }
    const heldName = h('span', { class: 'gw-held-name' });

    const feed = h('div', { class: 'gw-feed' });
    const card = h('div', { class: 'gw-biome-card' });
    const vignette = h('div', { class: 'gw-vignette' });
    const lowHp = h('div', { class: 'gw-low' });
    const numbers = h('div', { class: 'gw-numbers' });
    const numberPool = Array.from({ length: 24 }, () => {
      const n = h('span', { class: 'gw-number' });
      numbers.append(n);
      return n;
    });
    const tags = h('div', { class: 'gw-tags' });
    const lessons = h('div');
    const partyCode = h('p', { class: 'gw-party-code' });
    const partyRows = h('div');
    const party = h('div', { class: 'gw-party', hidden: true }, partyCode, partyRows);

    el.append(lowHp, vignette, tags, numbers,
      h('div', { class: 'gw-left' },
        h('div', { class: 'gw-sky' }, dial, h('div', { class: 'gw-sky-text' }, dayText, phaseText, biomeText)), party),
      h('div', { class: 'gw-top' }, strip, boss, card),
      h('div', { class: 'gw-right' }, objective, lessons), cross, promptEl, vitals,
      h('div', { class: 'gw-belt' }, heldName, hotbar), feed, buildChat());

    const part = (host, name) => host.querySelector(`[data-el="${name}"]`);
    hud = {
      el, hpText, dayText, phaseText, biomeText, strip, pins, compassMarks, boss, bossName, bossFill, bossTrail,
      objective, promptEl, hotSlots, heldName, feed, card, vignette, lowHp, numberPool, tags, lessons, party, partyCode, partyRows,
      orbFill: part(orb, 'fill'), food: part(orb, 'food'), stamina: part(orb, 'stamina'), vitals,
      bite: part(dial, 'bite'), rays: part(dial, 'rays'), hand: part(dial, 'hand'),
      ring: part(cross, 'ring'), ringBack: part(cross, 'ringBack'),
      nextNumber: 0, heldKey: undefined, heldIndex: -1, feedRows: new Map(),
      biomeKey: null, biomeCandidate: null, biomeSince: 0, slowTimer: 0, hp: 100,
      placePins: [], peerPins: [], partyViews: [], tagViews: [],
    };
    return el;
  }

  function update(dt) {
    if (!hud || hud.el.hidden) return;
    const p = GW.player;
    if (p) updateVitals(p, dt || 0);
    if (GW.time) updateDial(GW.time);
    updateHotbar();
    updateBoss();
    updateParty();
    if (p && p.pos) {
      hud.slowTimer -= dt || 0.016;
      if (hud.slowTimer <= 0) {
        hud.slowTimer = 0.4;
        updatePlace(p);
        watchForLessons(p);
        refreshPins(p);
      }
      updateCompass(p);
    }
  }

  function updateVitals(p, dt) {
    const max = p.maxHp || 100;
    const hp = clamp(p.hp || 0, 0, max);
    // The ember drains smoothly even when damage lands all at once.
    hud.hp += (hp / max * 100 - hud.hp) * Math.min(1, dt * 9);
    setStyle(hud.orbFill, 'transform', `translateY(${((1 - hud.hp / 100) * 76).toFixed(1)}px)`);
    setText(hud.hpText, String(Math.ceil(hp)));
    setAttr(hud.food, 'stroke-dasharray', `${Math.round(clamp(p.food || 0, 0, 100))} 200`);
    setAttr(hud.stamina, 'stroke-dasharray', `${Math.round(clamp(p.stamina || 0, 0, 100))} 200`);
    // A round cap would leave a dot behind on an empty arc.
    setAttr(hud.food, 'opacity', p.food >= 1 ? '1' : '0');
    setAttr(hud.stamina, 'opacity', p.stamina >= 1 ? '1' : '0');
    setClass(hud.vitals, 'is-hungry', p.food < 20);
    setClass(hud.lowHp, 'is-on', hp > 0 && hp / max < 0.28);
  }

  function updateDial(time) {
    const t = time.t || 0;
    // The bite creeps over the sun all afternoon, so the dial doubles as a countdown to night.
    const eaten = t < 0.55 ? clamp((t - 0.08) / 0.47, 0, 1) : 1 - clamp((t - 0.9) / 0.1, 0, 1);
    setStyle(hud.bite, 'transform', `translateX(${((1 - eaten) * 44).toFixed(1)}px)`);
    setStyle(hud.rays, 'opacity', (1 - eaten * 0.85).toFixed(2));
    setAttr(hud.hand, 'transform', `rotate(${(t * 360 - 90).toFixed(0)} 50 50)`);
    setText(hud.dayText, 'Day ' + ((time.day || 0) + 1));
    setText(hud.phaseText, t < 0.08 ? 'First light' : t < 0.38 ? 'Daylight' : t < 0.5 ? 'The sun wanes' : t < 0.58 ? 'Dusk' : t < 0.92 ? 'The Gloam' : 'Before dawn');
  }

  function updateHotbar() {
    for (let i = 0; i < HOTBAR; i++) {
      const s = Inv.slots[i], ui = hud.hotSlots[i];
      drawIcon(ui.canvas, s ? s.key : null);
      setText(ui.count, s && s.n > 1 ? String(s.n) : '');
      setClass(ui.slot, 'is-held', i === Inv.selected);
    }
    const held = Inv.held();
    const key = held ? held.key : null;
    if (key !== hud.heldKey || Inv.selected !== hud.heldIndex) {
      hud.heldKey = key;
      hud.heldIndex = Inv.selected;
      if (key) {
        setText(hud.heldName, itemName(key));
        replay(hud.heldName, 'is-shown');
      } else hud.heldName.classList.remove('is-shown');
    }
  }

  function updateBoss() {
    const b = GW.Creatures && GW.Creatures.boss;
    const on = !!(b && !b.dead);
    setHidden(hud.boss, !on);
    if (!on) return;
    const frac = clamp(b.hp / (b.maxHp || 1), 0, 1).toFixed(3);
    setText(hud.bossName, b.name || (b.sp && b.sp.name) || 'Vorrakai');
    setStyle(hud.bossFill, 'transform', `scaleX(${frac})`);
    setStyle(hud.bossTrail, 'transform', `scaleX(${frac})`);
  }

  const BIOME_LINES = {
    jade_meadow: 'The grass leans toward the last of the light.',
    glowcap_forest: 'Lanterns that nobody lit, on stems that nobody planted.',
    coral_grove: 'It remembers being a sea.',
    ember_dunes: 'The sand keeps yesterday\u2019s heat, and a few older fires.',
    frost_spires: 'Every breath you take here stays a while.',
    circuit_flats: 'The ground is thinking. Tread between the thoughts.',
    skyfall_wreck: 'It fell for a hundred years and is still not finished.',
    prism_wastes: 'Your shadow arrives in seven colours.',
    the_shatter: 'The land let go of itself, politely, piece by piece.',
    lumen_mire: 'The mud glows brightest where something is breathing.',
    painted_canyon: 'Each stripe was once a shoreline.',
    blossom_highlands: 'Petals fall upward when the wind is in the mood.',
    sunken_isles: 'Rooftops at low tide, and bells beneath.',
  };
  const STRANGE_BIOMES = new Set(['circuit_flats', 'skyfall_wreck', 'prism_wastes', 'the_shatter', 'lumen_mire']);

  function updatePlace(p) {
    if (!GW.worldgen) return;
    const b = GW.worldgen.biomeAt(p.pos[0], p.pos[2]);
    if (!b) return;
    const now = performance.now();
    if (b.key !== hud.biomeCandidate) { hud.biomeCandidate = b.key; hud.biomeSince = now; }
    // Must settle for a moment, so walking along a border does not flicker.
    if (b.key === hud.biomeKey || (hud.biomeKey !== null && now - hud.biomeSince < 1200)) return;
    hud.biomeKey = b.key;
    setText(hud.biomeText, b.name);
    const line = has(BIOME_LINES, b.key) ? BIOME_LINES[b.key] : null;
    hud.card.replaceChildren(h('span', { text: 'You have entered' }), h('strong', { text: b.name }), line ? h('em', { text: line }) : '');
    hud.card.classList.toggle('is-strange', STRANGE_BIOMES.has(b.key));
    replay(hud.card, 'is-shown');
  }

  // ----- fellow players
  function updateParty() {
    const list = peers();
    setHidden(hud.party, !inCoop());
    if (!inCoop()) return;
    setText(hud.partyCode, net().code ? 'Code ' + net().code : 'Playing together');
    while (hud.partyViews.length < list.length) {
      const name = h('span', { class: 'gw-party-name' }), fill = h('i'), dot = h('b');
      const el = h('div', { class: 'gw-party-row' }, dot, name, h('div', { class: 'gw-mini' }, fill));
      hud.partyRows.append(el);
      hud.partyViews.push({ el, name, fill, dot });
    }
    hud.partyViews.forEach((v, i) => {
      const peer = list[i];
      setHidden(v.el, !peer);
      if (!peer) return;
      setText(v.name, String(peer.name || 'Wanderer') + (peer.dead ? ' (down)' : ''));
      setStyle(v.dot, 'background', safeColour(peer.color));
      setClass(v.el, 'is-down', !!peer.dead);
      setStyle(v.fill, 'transform', `scaleX(${peer.dead ? 0 : clamp((peer.hp || 0) / (peer.maxHp || 100), 0, 1).toFixed(2)})`);
    });
  }

  // Called every frame with screen positions in CSS pixels; elements are reused.
  function nameTags(list) {
    if (!hud) return;
    const n = list ? list.length : 0;
    while (hud.tagViews.length < n) {
      const name = h('span'), fill = h('i');
      const el = h('div', { class: 'gw-tag' }, name, h('div', { class: 'gw-mini' }, fill));
      hud.tags.append(el);
      hud.tagViews.push({ el, name, fill });
    }
    for (let i = 0; i < hud.tagViews.length; i++) {
      const v = hud.tagViews[i], t = i < n ? list[i] : null;
      const on = !!t && Number.isFinite(t.sx) && Number.isFinite(t.sy);
      setHidden(v.el, !on);
      if (!on) continue;
      setText(v.name, String(t.name || 'Wanderer'));
      setStyle(v.name, 'color', safeColour(t.color));
      setStyle(v.fill, 'transform', `scaleX(${clamp((Number.isFinite(t.hp) ? t.hp : 100) / (t.maxHp || 100), 0, 1).toFixed(2)})`);
      setStyle(v.el, 'opacity', clamp(1.25 - (t.dist || 0) / 90, 0.45, 1).toFixed(2));
      setStyle(v.el, 'transform', `translate(${t.sx.toFixed(1)}px, ${t.sy.toFixed(1)}px) translate(-50%, -100%)`);
    }
  }

  // ----- places of interest, shared by compass and map
  const known = new Set(); // lairs seen this session
  let defeatedCache = { at: -1e9, set: new Set() };

  function defeatedElites() {
    const now = performance.now();
    if (now - defeatedCache.at < 1500) return defeatedCache.set;
    let list = [];
    const c = GW.Creatures;
    try {
      let raw = c && c.defeated;
      if (!raw && c && c.serialize) {
        const saved = c.serialize() || {};
        raw = saved.defeated || saved.defeatedElites || saved.elites;
      }
      if (raw instanceof Set || Array.isArray(raw)) list = [...raw];
      else if (raw && typeof raw === 'object') list = Object.keys(raw).filter((k) => raw[k]);
    } catch (e) { /* not ready yet */ }
    defeatedCache = { at: now, set: new Set(list) };
    return defeatedCache.set;
  }

  let placesFor = null, placesList = [];
  function places() {
    const gen = GW.worldgen;
    if (!gen) return [];
    if (placesFor !== gen) {
      placesFor = gen;
      known.clear();
      placesList = [];
      for (const lair of gen.lairs() || []) placesList.push({ kind: 'lair', species: lair.species, x: lair.pos[0], z: lair.pos[2] });
      const a = gen.altar();
      if (a) placesList.push({ kind: 'altar', label: 'Eclipse Altar', x: a[0], z: a[2] });
      const shop = gen.menagerie && gen.menagerie();
      if (shop && shop.front) placesList.push({ kind: 'menagerie', label: 'Menagerie', x: shop.front[0], z: shop.front[2] });
    }
    addLandmarks(gen);
    const beaten = defeatedElites();
    const seen = GW.Creatures && GW.Creatures.bestiary;
    const p = GW.player && GW.player.pos;
    for (const place of placesList) {
      if (place.kind === 'landmark') {
        if (!place.found && p && Math.hypot(place.x - p[0], place.z - p[2]) < 150) place.found = true;
        place.label = place.found ? place.name : 'Strange signal';
      }
      if (place.kind !== 'lair') continue;
      if (p && Math.hypot(place.x - p[0], place.z - p[2]) < 80) known.add(place.species);
      place.done = beaten.has(place.species);
      place.found = place.done || known.has(place.species) || !!(seen && seen.has && seen.has(place.species));
      const sp = GW.Creatures && GW.Creatures.species && GW.Creatures.species[place.species];
      place.label = place.found ? ((sp && sp.name) || place.species) + (place.done ? ' (felled)' : '') : 'Unknown lair';
    }
    return placesList;
  }

  // Asked for once per world, but tolerant of a generator that has none.
  function addLandmarks(gen) {
    if (placesList.landmarks) return;
    placesList.landmarks = true;
    let list = [];
    try { list = (gen.landmarks && gen.landmarks()) || []; } catch (e) { /* older generator */ }
    for (const m of list) {
      if (m && m.pos) placesList.push({ kind: 'landmark', name: String(m.name || 'Landmark'), found: false, x: m.pos[0], z: m.pos[2] });
    }
  }

  const roughly = (d) => String(d < 100 ? Math.round(d) : Math.round(d / 10) * 10);

  function growPins(list, n) {
    while (list.length < n) {
      const dot = h('i'), dist = h('small');
      const el = h('span', { class: 'gw-pin' }, dot, dist);
      hud.pins.append(el);
      list.push({ el, dot, dist, target: null });
    }
  }

  function refreshPins(p) {
    const list = places().filter((pl) => !pl.done && pl.kind !== 'landmark');
    // The compass is narrow: only the two closest landmarks earn a pin.
    const range = (pl) => Math.hypot(pl.x - p.pos[0], pl.z - p.pos[2]);
    list.push(...placesList.filter((pl) => pl.kind === 'landmark' && range(pl) < 420).sort((a, b) => range(a) - range(b)).slice(0, 2));
    growPins(hud.placePins, list.length);
    hud.placePins.forEach((pin, i) => {
      const pl = pin.target = list[i] || null;
      if (!pl) { setStyle(pin.el, 'opacity', '0'); return; }
      setAttr(pin.el, 'class', 'gw-pin gw-pin-' + pl.kind + ((pl.kind === 'lair' || pl.kind === 'landmark') && !pl.found ? ' is-rumour' : ''));
      setText(pin.dist, roughly(Math.hypot(pl.x - p.pos[0], pl.z - p.pos[2])));
    });
    const friends = peers().filter((f) => f.pos);
    growPins(hud.peerPins, friends.length);
    hud.peerPins.forEach((pin, i) => {
      const f = pin.target = friends[i] || null;
      if (!f) { setStyle(pin.el, 'opacity', '0'); return; }
      setAttr(pin.el, 'class', 'gw-pin gw-pin-peer');
      setStyle(pin.dot, 'background', safeColour(f.color));
      setText(pin.dist, roughly(Math.hypot(f.pos[0] - p.pos[0], f.pos[2] - p.pos[2])));
    });
  }

  const wrapAngle = (a) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

  function placeOnCompass(el, bearing, yaw) {
    const half = 1.25; // radians shown to each side
    const rel = wrapAngle(bearing + yaw); // yaw grows anticlockwise, bearings clockwise
    const out = Math.abs(rel) > half;
    setStyle(el, 'opacity', out ? '0' : Math.min(1, (half - Math.abs(rel)) * 4).toFixed(2));
    if (!out) setStyle(el, 'transform', `translateX(${(rel / half * 50).toFixed(1)}cqw) translateX(-50%)`);
  }

  function updateCompass(p) {
    const x = p.pos[0], z = p.pos[2], yaw = p.yaw || 0;
    for (const m of hud.compassMarks) placeOnCompass(m.el, m.angle, yaw);
    for (const pin of hud.placePins) if (pin.target) placeOnCompass(pin.el, Math.atan2(pin.target.x - x, z - pin.target.z), yaw);
    // Where distances would print over each other, only the nearest place keeps its number.
    const shown = [];
    for (const pin of hud.placePins.filter((q) => q.target).sort((a, b) => Math.hypot(a.target.x - x, a.target.z - z) - Math.hypot(b.target.x - x, b.target.z - z))) {
      const at = Math.atan2(pin.target.x - x, z - pin.target.z), clash = shown.some((o) => Math.abs(wrapAngle(at - o)) < .34);
      setStyle(pin.dist, 'visibility', clash ? 'hidden' : 'visible');
      if (!clash) shown.push(at);
    }
    for (const pin of hud.peerPins) {
      const at = pin.target && pin.target.pos;
      if (at) placeOnCompass(pin.el, Math.atan2(at[0] - x, z - at[2]), yaw);
    }
  }

  // ----- momentary feedback
  function toast(text) {
    if (!root || !text) return;
    const last = toastBox.lastChild;
    if (last && last._msg === String(text)) last.remove(); // refresh rather than stack repeats
    const el = h('p', { class: 'gw-toast', text });
    el._msg = String(text);
    toastBox.append(el);
    while (toastBox.children.length > 3) toastBox.firstChild.remove();
    setTimeout(() => el.classList.add('is-leaving'), 3400);
    setTimeout(() => el.remove(), 3900);
  }

  function pickup(key, n) {
    if (!hud) return;
    let row = hud.feedRows.get(key);
    if (!row) {
      const label = h('span');
      row = { n: 0, label, el: h('div', { class: 'gw-feed-row' }, icon(key), label) };
      hud.feedRows.set(key, row);
      hud.feed.append(row.el);
      if (hud.feedRows.size > 5) dropFeedRow(hud.feedRows.keys().next().value);
    }
    row.n += n || 1;
    row.label.textContent = `+${row.n} ${itemName(key)}`;
    clearTimeout(row.timer);
    row.timer = setTimeout(() => dropFeedRow(key), 2800);
  }
  function dropFeedRow(key) {
    const row = hud.feedRows.get(key);
    if (!row) return;
    hud.feedRows.delete(key);
    clearTimeout(row.timer);
    row.el.classList.add('is-leaving');
    setTimeout(() => row.el.remove(), 350);
  }

  function damageFlash() { if (hud) replay(hud.vignette, 'is-hit'); }

  // sx, sy: CSS pixels from the top left of the window.
  function damageNumber(sx, sy, n, crit) {
    if (!hud || !Number.isFinite(sx) || !Number.isFinite(sy)) return;
    const el = hud.numberPool[hud.nextNumber++ % hud.numberPool.length];
    el.textContent = String(Math.round(n));
    el.style.left = (sx + (Math.random() - 0.5) * 26).toFixed(0) + 'px';
    el.style.top = sy.toFixed(0) + 'px';
    el.style.setProperty('--drift', ((Math.random() - 0.5) * 44).toFixed(0) + 'px');
    el.classList.toggle('is-crit', !!crit);
    replay(el, 'is-live');
  }

  function prompt(text) {
    if (!hud) return;
    setHidden(hud.promptEl, !text);
    if (text) setText(hud.promptEl, String(text));
  }

  function mining(k) {
    if (!hud) return;
    const on = k > 0;
    setAttr(hud.ring, 'opacity', on ? '1' : '0');
    setAttr(hud.ringBack, 'opacity', on ? '1' : '0');
    if (on) setAttr(hud.ring, 'stroke-dasharray', `${(clamp(k, 0, 1) * 100).toFixed(0)} 200`);
  }

  function setObjective(text) {
    if (!hud) return;
    setHidden(hud.objective, !text);
    if (text && hud.objective._msg !== text) {
      hud.objective._msg = text;
      hud.objective.replaceChildren(h('span', { text: 'Now' }), h('b', { text }));
      hud.objective.classList.remove('is-small');
      replay(hud.objective, 'is-new');
      clearTimeout(hud.objective._timer);
      hud.objective._timer = setTimeout(() => hud.objective.classList.add('is-small'), 8000);
    }
  }

  // A dodge or jetpack was refused for lack of stamina.
  let windedAt = 0;
  function staminaFlash() {
    if (!hud || performance.now() - windedAt < 350) return; // held buttons ask every frame
    windedAt = performance.now();
    replay(hud.vitals, 'is-winded');
  }

  // ----- first-time tips: each is shown once ever, one at a time
  const LESSON_KEY = 'gloamwild.lessons';
  const LESSONS = {
    night: ['Night is falling', () => 'Monsters rise in the dark. Stay by lanterns or a hearth totem, or sleep in a bed.'],
    eggs: ['An egg!', () => `${useButton()} it to extract the egg, then place it anywhere to hatch a new creature.`],
    taming: ['A gentle creature', () => `Hold a Honeyfruit and ${useButton().toLowerCase()} to befriend it. Craft one from berries and a glowshroom.`],
    gliding: ['You have a glider', () => `Leap from somewhere high and hold ${padMode ? 'A' : 'Space'} to ride the air down.`],
  };
  const useButton = () => (padMode ? 'Press X on' : 'Right-click');
  let lessonsSeen = null, lessonBusy = false;

  function lesson(id) {
    if (!hud || hud.el.hidden || lessonBusy || !has(LESSONS, id)) return false;
    if (!lessonsSeen) {
      lessonsSeen = new Set();
      try { for (const k of JSON.parse(localStorage.getItem(LESSON_KEY) || '[]')) lessonsSeen.add(k); } catch (e) { /* no storage, or bad data */ }
    }
    if (lessonsSeen.has(id)) return false;
    lessonsSeen.add(id);
    try { localStorage.setItem(LESSON_KEY, JSON.stringify([...lessonsSeen])); } catch (e) { /* shown once this session */ }
    lessonBusy = true;
    const [title, text] = LESSONS[id];
    const el = h('div', { class: 'gw-lesson', role: 'status' }, h('strong', { text: title }), h('span', { text: text() }));
    hud.lessons.append(el);
    setTimeout(() => el.classList.add('is-leaving'), 9000);
    setTimeout(() => { el.remove(); lessonBusy = false; }, 9500);
    return true;
  }

  function watchForLessons(p) {
    if (lessonBusy || menu || screenName) return;
    if (GW.time && GW.time.night > 0.4 && lesson('night')) return;
    if ((Inv.gear.charm === 'glider' || Inv.count('glider') > 0) && lesson('gliding')) return;
    for (const c of (GW.Creatures && GW.Creatures.list) || []) {
      if (c.dead || Math.hypot(c.x - p.pos[0], c.y - p.pos[1], c.z - p.pos[2]) > 8) continue;
      if (c.isEgg) { if (lesson('eggs')) return; } else if (c.sp && c.sp.tameable && !c.tamed && !c.captive && lesson('taming')) return;
    }
  }

  // ----- chat
  let chatBox, chatLog, chatInput, chatOpen = false;

  function buildChat() {
    chatLog = h('div', { class: 'gw-chat-log', role: 'log', 'aria-live': 'polite' });
    chatInput = h('input', { type: 'text', maxlength: 160, autocomplete: 'off', placeholder: 'Say something, then press Enter', 'aria-label': 'Chat message' });
    chatBox = h('div', { class: 'gw-chat' }, chatLog, chatInput);
    chatInput.hidden = true;
    return chatBox;
  }

  function chat(name, colour, text) {
    if (!hud || text === null || text === undefined) return;
    const line = h('p', { class: 'gw-chat-line' + (name ? '' : ' is-system') });
    if (name) {
      const who = h('b', { text: String(name).slice(0, 24) });
      who.style.color = safeColour(colour);
      line.append(who, ' ');
    }
    line.append(String(text).slice(0, 300));
    chatLog.append(line);
    while (chatLog.children.length > 30) chatLog.firstChild.remove();
    setTimeout(() => line.classList.add('is-old'), 9000);
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function openChat() {
    if (!hud || chatOpen || screenName) return;
    closeMenu();
    chatOpen = true;
    chatBox.classList.add('is-open');
    chatInput.hidden = false;
    chatInput.value = '';
    chatLog.scrollTop = chatLog.scrollHeight;
    // Wait a tick, so the key that opened the chat is not typed into it.
    setTimeout(() => {
      if (!chatOpen) return;
      chatInput.focus({ preventScroll: true });
      if (padMode) openOsk(chatInput);
    }, 0);
  }

  function closeChat() {
    closeOsk();
    if (!chatOpen) return;
    chatOpen = false;
    chatBox.classList.remove('is-open');
    chatInput.blur();
    chatInput.hidden = true;
  }

  function onChatKey(e) {
    e.stopImmediatePropagation(); // typing never reaches the game
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    e.preventDefault();
    finishChat(e.key === 'Enter');
  }

  function finishChat(send) {
    const text = chatInput.value.trim();
    closeChat();
    if (send && text && net()) net().sendChat(text);
    if (GW.game && GW.game.resume) GW.game.resume();
  }

  // =====================================================================
  // Screens: title, pause, death, victory
  // =====================================================================
  const CONTROLS = [
    ['W A S D', 'Walk'], ['Mouse', 'Look around'], ['Space', 'Jump, swim up, hold to glide'], ['Shift', 'Sprint'],
    ['Left click', 'Mine or strike'], ['Right click', 'Place, use, feed or ride'], ['1 to 9, wheel', 'Choose from your belt'],
    ['E', 'Satchel and crafting'], ['B', 'Bestiary'], ['M', 'Map'], ['C', 'Crouch, dismount'], ['T or Enter', 'Chat with friends'], ['Esc', 'Pause'],
  ];

  function logotype() {
    // The "o" is a sun with a bite taken out of it.
    const sun = svg('gw-logo-sun', '0 0 100 100', `
      <defs><radialGradient id="gwLogoSun"><stop offset="0" stop-color="#fff6d2"/><stop offset=".55" stop-color="#ffd078"/><stop offset="1" stop-color="#ff7f6b"/></radialGradient>
      <mask id="gwLogoBite"><rect width="100" height="100" fill="#fff"/>
        <g fill="#000"><circle cx="92" cy="20" r="27"/><circle cx="66" cy="13" r="8.5"/><circle cx="64" cy="29" r="8.5"/><circle cx="74" cy="42" r="8.5"/><circle cx="89" cy="48" r="8"/></g></mask></defs>
      <circle cx="50" cy="52" r="45" fill="url(#gwLogoSun)" mask="url(#gwLogoBite)"/>
      <circle cx="44" cy="58" r="17" fill="#2a1644"/><circle cx="40" cy="54" r="4.5" fill="#ffe7ab"/>`);
    return h('h1', { class: 'gw-logo', 'aria-label': 'Gloamwild' },
      h('span', { 'aria-hidden': 'true' }, 'Gl', sun, 'amwild'));
  }

  const button = (label, onclick, kind) => h('button', {
    type: 'button', class: 'gw-btn' + (kind ? ' gw-btn-' + kind : ''), text: label,
    onclick: (e) => { sound('ui'); onclick(e); },
  });

  let hashUsed = false; // an invitation link opens the join panel once

  function show(name, data) {
    if (!root) return;
    closeMenu();
    closeChat();
    screenName = name || null;
    screenView = 'main';
    screenData = data || {};
    shownAt = performance.now();
    dropAttempt();
    hud.el.hidden = name === 'title' || name === 'won';
    if (name === 'title') {
      hud.biomeKey = null;
      hud.biomeCandidate = null;
      hud.hp = 100;
      const invited = codeFrom(location.hash);
      if (net() && invited && !hashUsed) {
        hashUsed = true;
        joinCode = invited;
        screenView = 'together';
      }
    }
    renderScreen();
  }

  function viewScreen(view) {
    closeOsk();
    if (attempt.busy) cancelAttempt();
    attempt.error = null;
    screenView = view;
    renderScreen();
  }

  const VIEWS = { settings: settingsView, help: helpView, new: newWorldView, together: togetherView, invite: inviteView };
  const MAIN_VIEWS = { title: titleView, pause: pauseView, dead: deadView, won: wonView };

  function renderScreen() {
    screenLayer.hidden = !screenName;
    screenLayer.className = 'gw-screen gw-screen-' + (screenName || 'none');
    if (!screenName) { screenLayer.replaceChildren(); return; }
    const build = VIEWS[screenView] || MAIN_VIEWS[screenName];
    if (!build) return;
    const label = { title: 'Gloamwild', pause: 'Paused', dead: 'You died', won: 'Victory' }[screenName];
    const panel = h('section', { class: 'gw-panel gw-panel-' + screenView, role: 'dialog', 'aria-label': label }, build());
    screenLayer.replaceChildren(panel);
    const first = panel.querySelector('[data-first]') || panel.querySelector('input:not(:disabled), button:not(:disabled)');
    const lead = padMode && panel.querySelector('.gw-btn-main:not(:disabled)');
    if (lead || first) (lead || first).focus({ preventScroll: true });
    if (padMode) padCurrent(screenLayer);
  }

  const backButton = () => button('Back', () => viewScreen('main'), 'quiet');

  function hasSave() {
    try { return !!GW.game.hasSave(); } catch (e) { return false; }
  }

  function titleView() {
    const saved = hasSave();
    return [
      logotype(),
      h('p', { class: 'gw-tagline', text: 'Something is eating the sun. You have until dark.' }),
      h('nav', { class: 'gw-stack' },
        saved && button('Continue', () => GW.game.continueGame(), 'main'),
        button('New world', () => viewScreen('new'), saved ? '' : 'main'),
        net() && button('Play together', () => viewScreen('together')),
        button('How to play', () => viewScreen('help')),
        button('Settings', () => viewScreen('settings'))),
    ];
  }

  function seedFrom(text) {
    const s = text.trim();
    if (!s) return (Math.random() * 2147483647) | 0;
    if (/^\d{1,9}$/.test(s)) return Number(s);
    let hash = 2166136261;
    for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619);
    return (hash >>> 0) % 2147483647;
  }

  function newWorldView() {
    const seed = h('input', { type: 'text', id: 'gw-seed', maxlength: 40, autocomplete: 'off', spellcheck: 'false', placeholder: 'Leave empty for a surprise' });
    return h('form', {
      class: 'gw-stack',
      onsubmit: (e) => { e.preventDefault(); sound('ui'); GW.game.newGame(seedFrom(seed.value)); },
    },
    h('h2', { text: 'A new world' }),
    h('label', { for: 'gw-seed', text: 'Seed: any word or number' }), seed,
    hasSave() && h('p', { class: 'gw-warn', text: 'Starting a new world replaces your saved one.' }),
    h('button', { type: 'submit', class: 'gw-btn gw-btn-main', text: 'Begin' }), backButton());
  }

  // ----- playing together
  const NAME_KEY = 'gloamwild.name';
  const CODE_LENGTH = 6;
  let joinCode = '';
  let attempt = { busy: false, error: null, label: '' }; // the current try at hosting or joining

  function readName() {
    let name = '';
    try { name = localStorage.getItem(NAME_KEY) || ''; } catch (e) { /* no storage */ }
    return (name || (net() && net().name) || '').slice(0, 16);
  }
  function writeName(value) {
    const name = value.trim().slice(0, 16);
    try { localStorage.setItem(NAME_KEY, name); } catch (e) { /* no storage */ }
    if (net() && net().setName) net().setName(name || 'Wanderer');
  }

  // Finds a code in anything pasted: the bare code, a spaced one, or a whole invitation link.
  function codeFrom(text) {
    const s = String(text || '');
    const link = s.match(/#join-([a-z0-9]{6})/i);
    if (link) return link[1].toUpperCase();
    return s.startsWith('#') ? '' : s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
  }

  function dropAttempt() { attempt = { busy: false, error: null, label: '' }; }
  function cancelAttempt() {
    attempt.cancelled = true;
    dropAttempt();
    if (net() && net().leave) net().leave();
  }

  function tryConnect(label, start, done) {
    const mine = attempt = { busy: true, error: null, label };
    renderScreen();
    Promise.resolve().then(start).then((result) => {
      if (mine.cancelled) return;
      if (done) done(result);
      if (attempt !== mine) return; // the game has already moved on to another screen
      dropAttempt();
      renderScreen();
    }, (err) => {
      if (attempt !== mine) return;
      const why = (net() && net().error) || (err && err.message);
      attempt = { busy: false, error: why || 'Could not connect. Check the code and your connection, then try again.', label: '' };
      renderScreen();
    });
  }

  const connectingNote = () => [
    h('p', { class: 'gw-status', role: 'status' }, h('i', { class: 'gw-spinner' }), attempt.label),
    button('Cancel', () => { cancelAttempt(); if (screenView === 'invite') screenView = 'main'; renderScreen(); }, 'quiet'),
  ];
  const errorNote = () => attempt.error && h('p', { class: 'gw-warn', role: 'alert', text: attempt.error });

  function togetherView() {
    if (attempt.busy) return [h('h2', { text: 'Play together' }), connectingNote()];
    const saved = hasSave();
    const name = h('input', { type: 'text', id: 'gw-name', maxlength: 16, autocomplete: 'nickname', spellcheck: 'false', placeholder: 'Wanderer', value: readName() });
    name.addEventListener('change', () => writeName(name.value));
    const code = h('input', {
      type: 'text', id: 'gw-code', class: 'gw-code-input', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false',
      placeholder: 'ABC234', value: joinCode, 'data-first': joinCode ? true : null,
    });
    const joinBtn = h('button', { type: 'submit', class: 'gw-btn gw-btn-main', text: 'Join' });
    const sync = () => { joinCode = code.value = codeFrom(code.value); joinBtn.disabled = joinCode.length !== CODE_LENGTH; };
    code.addEventListener('input', sync);
    joinBtn.disabled = joinCode.length !== CODE_LENGTH;

    const host = (options) => {
      writeName(name.value);
      tryConnect('Opening your world to friends', () => net().host(options), (made) => {
        toast('Your world is open. Join code: ' + (made || net().code));
      });
    };
    return [
      h('h2', { text: 'Play together' }),
      errorNote(),
      h('div', { class: 'gw-field' }, h('label', { for: 'gw-name', text: 'Your name' }), name),
      h('form', {
        class: 'gw-field',
        onsubmit: (e) => {
          e.preventDefault();
          if (joinCode.length !== CODE_LENGTH) return;
          sound('ui');
          writeName(name.value);
          tryConnect('Looking for world ' + joinCode, () => net().join(joinCode), () => {
            // Used up: reloading later should not drag the player back here.
            try { if (/^#join-/i.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); } catch (err) { /* sandboxed */ }
          });
        },
      }, h('label', { for: 'gw-code', text: 'Join a friend with their code' }), h('div', { class: 'gw-row' }, code, joinBtn)),
      h('div', { class: 'gw-field' },
        h('p', { class: 'gw-label', text: 'Or host, for up to three friends' }),
        h('div', { class: 'gw-row' },
          saved && button('Host saved world', () => host({ fresh: false })),
          button('Host new world', () => host({ fresh: true }))),
        saved && h('p', { class: 'gw-hint', text: 'Hosting a new world replaces your saved one.' })),
      backButton(),
    ];
  }

  async function copyText(text, btn) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const area = h('textarea', { class: 'gw-offscreen' });
      area.value = text;
      root.append(area);
      area.select();
      try { ok = document.execCommand('copy'); } catch (err) { /* blocked */ }
      area.remove();
      btn.focus();
    }
    const label = btn._label || (btn._label = btn.textContent);
    btn.textContent = ok ? 'Copied' : 'Copy blocked';
    clearTimeout(btn._timer);
    btn._timer = setTimeout(() => { btn.textContent = label; }, 1800);
  }

  function invite() {
    screenView = 'invite';
    if (inCoop()) { renderScreen(); return; }
    writeName(readName());
    tryConnect('Opening your world to friends', () => net().host({ current: true }));
  }

  function inviteView() {
    const title = h('h2', { text: 'Invite friends' });
    if (attempt.busy) return [title, connectingNote()];
    const code = net() && net().code;
    if (attempt.error || !code) {
      return [title, errorNote() || h('p', { text: 'Your world is not open yet.' }), button('Try again', invite, 'main'), backButton()];
    }
    const link = location.origin + location.pathname + '#join-' + code;
    return [
      title,
      h('p', { text: 'Share this code or link. Up to four people can play in one world.' }),
      h('p', { class: 'gw-code', text: code }),
      h('div', { class: 'gw-row' },
        button('Copy link', (e) => copyText(link, e.currentTarget), 'main'),
        button('Copy code', (e) => copyText(code, e.currentTarget))),
      h('p', { class: 'gw-hint', text: net().mode === 'host' ? 'The world stays open for as long as you keep playing.' : 'Your friend is hosting this world.' }),
      backButton(),
    ];
  }

  const padHelp = () => h('dl', { class: 'gw-keys' }, PAD_CONTROLS.map(([keys, what]) =>
    h('div', {}, h('dt', { 'aria-label': keys.join(' and ') }, keys.map(glyph)), h('dd', { text: what }))));

  function helpView() {
    return [
      h('h2', { text: 'How to play' }),
      padMode && [h('h3', { text: 'Controller' }), padHelp()],
      h('h3', { text: 'Keyboard and mouse' }),
      h('dl', { class: 'gw-keys' }, CONTROLS.map(([k, what]) => h('div', {}, h('dt', { text: k }), h('dd', { text: what })))),
      !padMode && [h('h3', { text: 'Controller' }), padHelp()],
      h('h3', { text: 'Out in the wilds' }),
      h('ul', { class: 'gw-tips' },
        h('li', { text: 'Gather logs, make planks, then a workbench. Better tools reach deeper ore. Build a furnace to cook food and make glass.' }),
        h('li', { text: 'Monsters rise after dusk. Lanterns and hearth totems keep them back.' }),
        h('li', { text: 'Honeyfruit befriends gentle creatures, and some of them will carry you.' }),
        h('li', { text: 'At the Menagerie, sell what you find for Glints and buy creatures for its viewing hall. They lay eggs you can hatch anywhere.' }),
        h('li', { text: 'Three elite monsters guard the cores that become Heartshards. Take all three to the Eclipse Altar.' })),
      backButton(),
    ];
  }

  function settingsView() {
    const s = GW.game.settings || {};
    const percent = (v) => Math.round(v * 100) + '%';
    const rows = [
      ['sens', 'Look sensitivity', 0.2, 3, 0.05, 1, (v) => v.toFixed(2) + '×'],
      ['padSens', 'Stick sensitivity', 0.3, 2.5, 0.1, 1, (v) => v.toFixed(1) + '×'],
      ['volume', 'Volume', 0, 1, 0.05, 0.8, percent],
      ['music', 'Music', 0, 1, 0.05, 0.6, percent],
      ['viewDist', 'View distance', 4, 10, 1, 6, (v) => v + ' chunks'],
      ['fov', 'Field of view', 60, 100, 1, 75, (v) => v + '°'],
    ].map(([key, label, min, max, step, fallback, format]) => {
      const value = clamp(Number.isFinite(s[key]) ? s[key] : fallback, min, max);
      const out = h('output', { text: format(value) });
      const input = h('input', { type: 'range', id: 'gw-set-' + key, min, max, step, value });
      const commit = () => {
        s[key] = Number(input.value);
        if (GW.game.applySettings) GW.game.applySettings();
      };
      input.addEventListener('input', () => {
        out.textContent = format(Number(input.value));
        if (key !== 'viewDist') commit(); // changing view distance rebuilds chunks: wait for release
      });
      input.addEventListener('change', () => { commit(); if (key === 'volume') sound('pickup'); });
      return h('div', { class: 'gw-setting' }, h('label', { for: 'gw-set-' + key, text: label }), out, input);
    });
    const toggles = [['padInvert', 'Invert stick look', false], ['rumble', 'Controller rumble', true]].map(([key, label, fallback]) => {
      const isOn = () => (typeof s[key] === 'boolean' ? s[key] : fallback);
      const state = h('span', { text: isOn() ? 'On' : 'Off' });
      const el = h('button', {
        type: 'button', class: 'gw-toggle', role: 'switch', 'aria-checked': String(isOn()),
        onclick: () => {
          s[key] = !isOn();
          el.setAttribute('aria-checked', String(s[key]));
          state.textContent = s[key] ? 'On' : 'Off';
          sound('ui');
          if (GW.game.applySettings) GW.game.applySettings();
          if (key === 'rumble' && s[key] && GW.Pad && GW.Pad.rumble) GW.Pad.rumble(0.6);
        },
      }, h('span', { text: label }), state, h('i'));
      return el;
    });
    return [h('h2', { text: 'Settings' }), rows, toggles, backButton()];
  }

  function quitToTitle() {
    const g = GW.game;
    if (g.quitToTitle) { g.quitToTitle(); return; }
    if (g.sprinkleSave && !(net() && net().mode === 'guest')) g.sprinkleSave();
    if (inCoop()) net().leave();
    g.state = 'title';
    show('title');
  }
  const quitLabel = () => (net() && net().mode === 'guest' ? 'Leave this world' : inCoop() ? 'Save and close the world' : 'Save and quit to title');

  function pauseView() {
    return [
      h('h2', { text: inCoop() ? 'The world goes on' : 'A quiet moment' }),
      inCoop() && h('p', { class: 'gw-hint', text: 'You are playing together, so nothing stops while this menu is open.' }),
      h('nav', { class: 'gw-stack' },
        button(inCoop() ? 'Back to the game' : 'Resume', () => GW.game.resume(), 'main'),
        net() && button('Invite friends', invite),
        button('Settings', () => viewScreen('settings')),
        button('How to play', () => viewScreen('help')),
        button(quitLabel(), quitToTitle, 'quiet')),
    ];
  }

  function deadView() {
    const p = GW.player || {};
    const cause = screenData.cause || p.deathCause || p.lastCause;
    return [
      h('h2', { text: 'Your light went out' }),
      cause && h('p', { class: 'gw-cause', text: 'Cause: ' + cause }),
      h('nav', { class: 'gw-stack' },
        button('Rekindle', () => GW.game.respawn(), 'main'),
        button(quitLabel(), quitToTitle, 'quiet')),
    ];
  }

  function wonView() {
    const found = GW.Creatures && GW.Creatures.bestiary ? GW.Creatures.bestiary.size : 0;
    const days = ((GW.time && GW.time.day) || 0) + 1;
    return [
      svg('gw-won-sun', '0 0 100 100', `<g fill="#ffc766">${SUN_RAYS}</g><circle cx="50" cy="50" r="18" fill="#ffe2a0"/>`),
      h('h2', { text: 'The sun is whole again' }),
      h('p', { text: 'Vorrakai has fallen, and morning spills over the wilds.' }),
      h('p', { class: 'gw-cause', text: `${days} ${days === 1 ? 'day' : 'days'} survived, ${found} ${found === 1 ? 'creature' : 'creatures'} in your bestiary` }),
      h('nav', { class: 'gw-stack' },
        button('Keep exploring', () => GW.game.resume(), 'main'),
        button(quitLabel(), quitToTitle, 'quiet')),
    ];
  }

  // =====================================================================
  // Menus
  // =====================================================================
  const MENU_KEYS = { KeyE: 'inventory', KeyB: 'bestiary', KeyM: 'map' };

  function open(name, data) {
    if (!root) return;
    const builders = { inventory: satchelMenu, craft: satchelMenu, furnace: satchelMenu, chest: chestMenu, shop: shopMenu, bestiary: bestiaryMenu, map: mapMenu };
    if (!has(builders, name)) return;
    const fromBench = name === 'craft' || (!!menu && menu.bench && name !== 'chest' && name !== 'shop' && name !== 'furnace');
    closeMenu();
    closeChat();
    if (screenName) show(null);
    menu = { name: name === 'craft' || name === 'furnace' ? 'inventory' : name, oven: name === 'furnace', data: data || {}, bench: fromBench, tick: null, destroy: null };
    shownAt = performance.now();
    const titles = { inventory: fromBench ? 'Workbench' : name === 'furnace' ? 'Furnace' : 'Satchel', furnace: 'Furnace', chest: 'Chest', shop: 'The Menagerie', bestiary: 'Bestiary', map: 'Map' };
    const tabs = name === 'chest' || name === 'shop' || name === 'furnace' ? h('h2', { text: titles[name] }) : h('nav', { class: 'gw-tabs', 'aria-label': 'Menus' },
      [['inventory', titles.inventory, 'E'], ['bestiary', 'Bestiary', 'B'], ['map', 'Map', 'M']].map(([id, label, key]) =>
        h('button', {
          type: 'button', class: 'gw-tab', 'aria-current': menu.name === id ? 'page' : null,
          onclick: () => { sound('ui'); if (menu.name !== id) open(id); },
        }, label, h('kbd', { text: key }))));
    if (name !== 'chest' && name !== 'shop' && name !== 'furnace') tabs.append(h('span', { class: 'gw-pad-only' }, glyph('LB'), glyph('RB')));
    const body = h('div', { class: 'gw-book-body gw-body-' + menu.name });
    const closeBtn = h('button', { type: 'button', class: 'gw-close', 'aria-label': 'Close', onclick: () => { sound('ui'); leaveMenu(); } },
      svg('', '0 0 20 20', '<path d="M5 5 L15 15 M15 5 L5 15" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>'));
    const book = h('section', { class: 'gw-book', role: 'dialog', 'aria-label': titles[menu.name], tabindex: '-1' },
      h('header', {}, tabs, closeBtn), body);
    menuLayer.replaceChildren(book);
    menuLayer.hidden = false;
    builders[name](body);
    book.focus({ preventScroll: true });
    if (padMode) padCurrent(menuLayer);
    menuFrame(menu);
  }

  function menuFrame(current) {
    if (menu !== current) return;
    if (current.tick) current.tick();
    requestAnimationFrame(() => menuFrame(current));
  }

  function closeMenu() {
    if (!menu) return;
    closeOsk();
    returnCursor();
    if (menu.destroy) menu.destroy();
    menu = null;
    hideTip();
    menuLayer.hidden = true;
    menuLayer.replaceChildren();
  }

  // Closed by the player: tell the game to carry on.
  function leaveMenu() {
    closeMenu();
    if (GW.game && GW.game.resume) GW.game.resume();
  }

  function onKeyDown(e) {
    if (osk) { // a real keyboard was touched: hand typing back to it
      const { input } = osk;
      closeOsk();
      input.focus();
      if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); return; }
    }
    if (chatOpen) { onChatKey(e); return; }
    if (!menu && !screenName) return;
    const typing = e.target && e.target.matches && e.target.matches('input[type=text], input[type=search]');
    const swallow = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.code === 'Escape') {
      swallow();
      // The same Escape press that released the mouse must not also dismiss what it opened.
      if (e.repeat || performance.now() - shownAt < 200) return;
      if (menu) leaveMenu();
      else if (screenView !== 'main') viewScreen('main');
      else if (screenName === 'pause') GW.game.resume();
      return;
    }
    if (e.code === 'Tab') { trapFocus(e); e.stopPropagation(); return; }
    if (typing) { e.stopPropagation(); return; }
    if (menu && MENU_KEYS[e.code] && !e.ctrlKey && !e.metaKey && !e.altKey) {
      swallow();
      if (e.repeat) return;
      const wanted = MENU_KEYS[e.code];
      if (menu.name === wanted || menu.name === 'chest' || menu.name === 'shop') leaveMenu();
      else open(wanted);
    }
  }

  function trapFocus(e) {
    const layer = menu ? menuLayer : screenLayer;
    const items = [...layer.querySelectorAll('button, input, [tabindex="0"]')].filter((el) => el.offsetParent !== null && !el.disabled);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1], now = document.activeElement;
    if (!layer.contains(now) || (e.shiftKey && now === first)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (!e.shiftKey && now === last) { e.preventDefault(); first.focus(); }
  }

  // ----- tooltip
  function showTip(key, x, y) {
    const def = itemDef(key);
    if (!def || Inv.cursor) { hideTip(); return; }
    if (tip._key !== key) {
      tip._key = key;
      const facts = [];
      if (def.damage) facts.push(def.damage + ' damage');
      if (def.speed && def.type === 'tool') facts.push('mines ' + def.speed + '× faster');
      if (def.armor) facts.push('armour ' + def.armor);
      if (def.food) facts.push('food +' + def.food);
      if (def.heal) facts.push('health +' + def.heal);
      tip.replaceChildren(h('strong', { text: itemName(key) }), def.desc ? h('span', { text: def.desc }) : '',
        facts.length ? h('em', { text: facts.join(', ') }) : '',
        gearSlotOf(key) ? h('em', { text: 'Click to wear' }) : '');
    }
    tip.hidden = false;
    const w = tip.offsetWidth, ht = tip.offsetHeight;
    tip.style.left = clamp(x + 16, 8, Math.max(8, innerWidth - w - 8)) + 'px';
    tip.style.top = clamp(y + 18, 8, Math.max(8, innerHeight - ht - 8)) + 'px';
  }
  function hideTip() { if (tip) { tip.hidden = true; tip._key = null; } }

  // ----- slots and the stack carried by the mouse
  let ghost, ghostIcon, ghostCount;
  let slotViews = [];
  let press = null; // current mouse press: {view, button, picked, painted}

  function returnCursor() {
    press = null;
    const c = Inv.cursor;
    Inv.cursor = null;
    if (c) {
      const left = Inv.add(c.key, c.n);
      if (left > 0) throwStack({ key: c.key, n: left });
    }
    drawGhost();
  }

  function throwStack(stack) {
    const p = GW.player;
    if (!p || !p.pos || !GW.game || !GW.game.giveDrop) return;
    GW.game.giveDrop(p.pos[0] - Math.sin(p.yaw) * 2.5, p.pos[1] + 1.2, p.pos[2] - Math.cos(p.yaw) * 2.5, stack.key, stack.n);
  }

  function drawGhost() {
    const c = Inv.cursor;
    ghost.hidden = !c;
    if (!c) return;
    drawIcon(ghostIcon, c.key);
    ghostCount.textContent = c.n > 1 ? c.n : '';
  }
  function moveGhost(x, y) { ghost.style.transform = `translate(${x}px, ${y}px)`; }

  const listCell = (list, i) => ({
    get: () => list[i] || null,
    set: (v) => { list[i] = v; },
    accepts: () => true,
    max: (key) => stackSize(key),
  });
  const gearCell = (where) => ({
    gear: where,
    get: () => (Inv.gear[where] ? { key: Inv.gear[where], n: 1 } : null),
    set: (v) => { Inv.gear[where] = v ? v.key : null; },
    accepts: (key) => gearSlotOf(key) === where,
    max: () => 1,
  });

  function slotView(cell, group, index, label) {
    const canvas = icon(null);
    const count = h('span', { class: 'gw-count' });
    const el = h('button', { type: 'button', class: `gw-slot gw-pebble-${index % 4}` }, canvas, count);
    const view = { el, canvas, count, cell, group, label, key: undefined, n: -1, hover: false };
    slotViews.push(view);
    const tipAt = (x, y) => { const s = cell.get(); if (s) showTip(s.key, x, y); else hideTip(); };

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      e.preventDefault();
      el.focus({ preventScroll: true });
      moveGhost(e.clientX, e.clientY);
      const had = !!Inv.cursor;
      if (e.button === 0 && e.shiftKey && !had) { quickMove(view); afterMove(); return; }
      if (e.button === 0) had ? putDown(view, Infinity) : pickUp(view, false);
      else had ? putDown(view, 1) : pickUp(view, true);
      press = { view, button: e.button, picked: !had && !!Inv.cursor, painted: had ? new Set([view]) : null };
      afterMove();
    });
    el.addEventListener('pointerenter', (e) => {
      view.hover = true;
      if (press && press.button === 2 && press.painted && Inv.cursor && !press.painted.has(view)) {
        press.painted.add(view); // right-drag deals out one at a time
        putDown(view, 1);
        afterMove();
      }
      tipAt(e.clientX, e.clientY);
    });
    el.addEventListener('pointermove', (e) => tipAt(e.clientX, e.clientY));
    el.addEventListener('pointerleave', () => { view.hover = false; hideTip(); });
    el.addEventListener('focus', () => {
      if (!padMode && !el.matches(':focus-visible')) return;
      const r = el.getBoundingClientRect();
      moveGhost(r.left + r.width * 0.7, r.top + r.height * 0.7);
      tipAt(r.right - 10, r.top + 20);
    });
    view.describe = () => { const r = el.getBoundingClientRect(); tipAt(r.right - 10, r.top + 20); };
    el.addEventListener('blur', hideTip);
    el.addEventListener('click', (e) => { // keyboard: Enter or Space (mouse presses were handled above)
      if (e.detail !== 0) return;
      if (Inv.cursor) putDown(view, Infinity);
      else if (e.shiftKey) quickMove(view);
      else if (!toggleGear(view)) pickUp(view, false);
      afterMove();
    });
    el.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyX') return;
      if (Inv.cursor) putDown(view, 1); else pickUp(view, true);
      afterMove();
    });
    return view;
  }

  function afterMove() { hideTip(); drawGhost(); refreshSlots(); }

  function pickUp(view, half) {
    const s = view.cell.get();
    if (!s) return;
    const take = half ? Math.ceil(s.n / 2) : s.n;
    Inv.cursor = { key: s.key, n: take };
    view.cell.set(s.n > take ? { key: s.key, n: s.n - take } : null);
  }

  function putDown(view, most) {
    const c = Inv.cursor, s = view.cell.get();
    if (!c || !view.cell.accepts(c.key)) return;
    const max = view.cell.max(c.key);
    if (s && s.key !== c.key) { // swap, when all of the carried stack fits
      if (most === Infinity && c.n <= max) { view.cell.set(c); Inv.cursor = s; }
      return;
    }
    const n = Math.min(most, c.n, max - (s ? s.n : 0));
    if (n <= 0) return;
    view.cell.set({ key: c.key, n: (s ? s.n : 0) + n });
    c.n -= n;
    if (c.n <= 0) Inv.cursor = null;
  }

  // Click gear to wear it; click worn gear to take it off.
  function toggleGear(view) {
    const s = view.cell.get();
    if (!s) return false;
    if (view.cell.gear) {
      if (Inv.add(s.key, 1) > 0) { toast('Your satchel is full'); return true; }
      view.cell.set(null);
      sound('ui');
      return true;
    }
    const where = gearSlotOf(s.key);
    if (!where || s.n !== 1) return false;
    const worn = Inv.gear[where];
    Inv.gear[where] = s.key;
    view.cell.set(worn ? { key: worn, n: 1 } : null);
    sound('craft');
    return true;
  }

  // Shift-click: chest <-> satchel, or belt <-> pack when no chest is open.
  function quickMove(view) {
    const s = view.cell.get();
    if (!s) return;
    if (view.cell.gear) { toggleGear(view); return; }
    const chest = menu && menu.name === 'chest' ? menu.data.slots : null;
    let left;
    if (view.group === 'chest') left = Inv.add(s.key, s.n);
    else if (chest) left = addTo(chest, s.key, s.n);
    else {
      const [from, to] = view.group === 'belt' ? [HOTBAR, SLOTS] : [0, HOTBAR];
      const part = Inv.slots.slice(from, to); // stack objects are shared, so top-ups land in place
      left = addTo(part, s.key, s.n);
      for (let i = from; i < to; i++) Inv.slots[i] = part[i - from];
    }
    view.cell.set(left > 0 ? { key: s.key, n: left } : null);
    sound('ui');
  }

  function onPointerUp(e) {
    const p = press;
    press = null;
    if (!p || !p.picked || !Inv.cursor) return;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const view = slotViews.find((v) => v.el.contains(target));
    if (view === p.view) { // a click rather than a drag: keep carrying, unless it is something to wear
      const s = Inv.cursor;
      if (p.button === 0 && s.n === 1 && !p.view.cell.get() && gearSlotOf(s.key)) {
        Inv.cursor = null;
        p.view.cell.set(s);
        toggleGear(p.view);
      }
    } else if (view) putDown(view, Infinity);
    afterMove();
  }

  function refreshSlots() {
    for (const v of slotViews) {
      const s = v.cell.get();
      const key = s ? s.key : null, n = s ? s.n : 0;
      if (v.key === key && v.n === n) continue;
      v.key = key;
      v.n = n;
      drawIcon(v.canvas, key);
      v.count.textContent = n > 1 ? n : '';
      v.el.classList.toggle('is-empty', !key);
      v.el.setAttribute('aria-label', (v.label ? v.label + ': ' : '') + (key ? `${itemName(key)}${n > 1 ? ', ' + n : ''}` : 'empty'));
    }
  }

  function onMenuKey(e) { // 1-9 over a slot swaps it with that place on the belt
    if (!menu || Inv.cursor || !/^Digit[1-9]$/.test(e.code) || (e.target.matches && e.target.matches('input'))) return;
    const view = slotViews.find((v) => v.hover) || slotViews.find((v) => v.el === document.activeElement);
    if (!view || view.cell.gear) return;
    const i = Number(e.code.slice(5)) - 1;
    const a = view.cell.get(), b = Inv.slots[i];
    if (a === b) return;
    Inv.slots[i] = a;
    view.cell.set(b || null);
    afterMove();
  }

  function packGrids() {
    const cells = (from, to, group) => {
      const list = [];
      for (let i = from; i < to; i++) list.push(slotView(listCell(Inv.slots, i), group, i, group === 'belt' ? 'Belt ' + (i + 1) : '').el);
      return list;
    };
    return [
      h('div', { class: 'gw-grid', role: 'group', 'aria-label': 'Satchel' }, cells(HOTBAR, SLOTS, 'pack')),
      h('h3', { text: 'Belt' }),
      h('div', { class: 'gw-grid gw-grid-belt', role: 'group', 'aria-label': 'Belt' }, cells(0, HOTBAR, 'belt')),
    ];
  }

  function endSlots() { slotViews = []; press = null; }

  // ----- satchel and crafting
  const CATEGORIES = [
    ['all', 'All'], ['build', 'Building'], ['tools', 'Tools'], ['gear', 'Gear'], ['special', 'Special'], ['food', 'Food'], ['materials', 'Materials'],
  ];
  const categoryOf = (def) => ({ block: 'build', tool: 'tools', weapon: 'tools', gear: 'gear', special: 'special', food: 'food' }[def.type] || 'materials');
  let craftFilter = 'all';

  function satchelMenu(body) {
    const oven = menu.oven, bench = oven ? 'furnace' : menu.bench;
    slotViews = [];
    const wear = (where, name) => h('div', { class: 'gw-wear' }, slotView(gearCell(where), 'gear', where === 'armor' ? 1 : 2, name).el, h('span', { text: name }));

    const purse = itemDef('glint') ? purseView() : null;

    const search = h('input', { type: 'search', placeholder: 'Search recipes', 'aria-label': 'Search recipes', autocomplete: 'off' });
    const chips = CATEGORIES.map(([id, label]) => h('button', {
      type: 'button', class: 'gw-chip', text: label, 'aria-pressed': String(id === craftFilter),
      onclick: (e) => {
        craftFilter = id;
        for (const c of chips) c.setAttribute('aria-pressed', String(c === e.currentTarget));
        arrange();
        list.scrollTop = 0;
      },
    }));
    const list = h('div', { class: 'gw-recipes' });
    const none = h('p', { class: 'gw-none', text: 'No recipe matches. Try another word or category.', hidden: true });

    const rows = (GW.recipes || []).filter((r) => itemDef(r.out[0]) && (!oven || r.furnace)).map((recipe, order) => {
      const [outKey, outN] = recipe.out;
      const needs = totals(recipe);
      const parts = Object.keys(needs).map((key) => {
        const have = h('b');
        const el = h('span', { class: 'gw-need' }, icon(key), have, h('span', { text: itemName(key) }));
        return { key, need: needs[key], have, el };
      });
      const el = h('button', { type: 'button', class: 'gw-recipe', onclick: (e) => craftRow(row, e.shiftKey) },
        icon(outKey, 'gw-icon-big'),
        h('span', { class: 'gw-recipe-main' },
          h('span', { class: 'gw-recipe-name' }, itemName(outKey) + (outN > 1 ? ' ×' + outN : ''), recipe.bench && h('i', { text: 'Workbench' }), recipe.furnace && h('i', { text: oven ? recipe.secs + ' seconds' : 'Furnace' })),
          h('span', { class: 'gw-needs' }, parts.map((p) => p.el))));
      el.addEventListener('pointermove', (e) => showTip(outKey, e.clientX, e.clientY));
      el.addEventListener('pointerleave', hideTip);
      const words = [outKey, ...parts.map((p) => p.key)].map((k) => itemName(k).toLowerCase()).join(' ');
      const row = { recipe, order, el, parts, words, cat: categoryOf(itemDef(outKey)), rank: 0 };
      return row;
    });

    function craftRow(row, many) {
      const [key, n] = row.recipe.out;
      if (!Inv.canCraft(row.recipe, bench)) {
        toast(row.recipe.furnace && !oven ? 'Cook this one in a furnace' : row.recipe.bench && !bench ? 'This one needs a workbench' : 'You are missing ingredients');
        return;
      }
      if (oven) { // batches queue up and cook one after another
        let queued = 0, why = null;
        while (queued < (many ? 8 : 1) && !(why = GW.game.cook(row.recipe, menu.data.at))) queued++;
        if (!queued) { toast(why); return; }
        sound('craft'); replay(row.el, 'is-made'); refresh(); return;
      }
      const limit = many ? Math.max(1, Math.floor(stackSize(key) / (n || 1))) : 1;
      let made = 0;
      while (made < limit && Inv.craft(row.recipe, bench)) made++;
      if (!made) { toast('Your satchel is full'); return; }
      sound('craft');
      replay(row.el, 'is-made');
      refresh();
    }

    const fire = h('div', { class: 'gw-fire', role: 'status', 'aria-label': 'Cooking now' });
    let fireStamp = null;
    function drawJobs() {
      const jobs = GW.game.cookJobs ? GW.game.cookJobs(menu.data.at) : [];
      const next = jobs.map((j) => j.out.join()).join('|');
      if (next !== fireStamp) {
        fireStamp = next;
        fire.replaceChildren(...(jobs.length ? jobs.map((j) => h('span', { class: 'gw-job' }, icon(j.out[0]), h('b', { text: '×' + j.out[1] }), h('i', {}))) : [h('p', { class: 'gw-hint', text: 'The embers are waiting. Pick something to cook.' })]));
      }
      if (jobs.length && fire.firstChild && fire.firstChild.lastChild) setStyle(fire.firstChild.lastChild, 'width', Math.min(100, jobs[0].t / jobs[0].T * 100).toFixed(1) + '%');
    }

    let stamp = '';
    function refresh() {
      refreshSlots();
      if (purse) purse.refresh();
      if (oven) drawJobs();
      let next = '';
      for (const s of Inv.slots) next += s ? s.key + s.n + '|' : '|';
      if (next === stamp) return;
      stamp = next;
      for (const row of rows) {
        let ready = true;
        for (const p of row.parts) {
          const have = Inv.count(p.key);
          setText(p.have, `${have}/${p.need}`);
          setClass(p.el, 'is-short', have < p.need);
          if (have < p.need) ready = false;
        }
        const can = ready && (row.recipe.furnace ? oven : !row.recipe.bench || bench);
        row.rank = can ? 0 : ready ? 1 : 2;
        setClass(row.el, 'is-ready', can);
        setClass(row.el, 'is-benchless', (!!row.recipe.bench && !bench) || (!!row.recipe.furnace && !oven));
        setAttr(row.el, 'aria-disabled', String(!can));
      }
      // Never reshuffle rows under the pointer or the focused row.
      if (!list.matches(':hover') && !list.contains(document.activeElement)) arrange();
    }

    function arrange() {
      const q = search.value.trim().toLowerCase();
      const shown = rows.filter((r) => (oven || craftFilter === 'all' || r.cat === craftFilter) && r.words.includes(q))
        .sort((a, b) => a.rank - b.rank || a.order - b.order);
      const focused = document.activeElement;
      list.replaceChildren(...shown.map((r) => r.el));
      if (focused !== document.activeElement && list.contains(focused)) focused.focus({ preventScroll: true });
      none.hidden = shown.length > 0;
    }
    search.addEventListener('input', arrange);
    list.addEventListener('pointerleave', arrange);

    body.append(
      h('div', { class: 'gw-page' },
        h('div', { class: 'gw-wearing' }, wear('armor', 'Armour'), wear('charm', 'Charm'), purse && purse.el),
        packGrids(),
        h('p', { class: 'gw-hint gw-mouse-only', text: 'Shift-click moves a stack. Right-click splits it. Drop it outside to throw it away.' })),
      h('div', { class: 'gw-page gw-page-craft' },
        oven ? fire : search, oven ? '' : h('div', { class: 'gw-chips' }, chips),
        bench ? '' : h('p', { class: 'gw-hint', text: 'Stand at a workbench to make everything here.' }),
        list, none));
    refresh();
    arrange();
    menu.tick = refresh;
    menu.destroy = endSlots;
  }

  function chestMenu(body) {
    if (!Array.isArray(menu.data.slots)) menu.data.slots = new Array(18).fill(null);
    slotViews = [];
    const slots = menu.data.slots;
    const cells = [];
    for (let i = 0; i < Math.max(18, slots.length); i++) cells.push(slotView(listCell(slots, i), 'chest', i, 'Chest').el);
    body.append(h('div', { class: 'gw-page' },
      h('div', { class: 'gw-grid gw-grid-chest', role: 'group', 'aria-label': 'Chest' }, cells),
      button('Take everything', () => {
        for (let i = 0; i < slots.length; i++) {
          const s = slots[i];
          if (!s) continue;
          const left = Inv.add(s.key, s.n);
          slots[i] = left > 0 ? { key: s.key, n: left } : null;
        }
        refreshSlots();
      }, 'small'),
      h('h3', { text: 'Satchel' }), packGrids()));
    refreshSlots();
    menu.tick = refreshSlots;
    menu.destroy = endSlots;
  }

  // ----- the Menagerie shop
  const glints = (n) => `${n} ${n === 1 ? 'Glint' : 'Glints'}`;

  function purseView() {
    const text = h('span');
    return {
      el: h('div', { class: 'gw-purse' }, icon('glint'), text),
      refresh() { setText(text, glints(Inv.count('glint'))); },
    };
  }

  function shopMenu(body) {
    const purse = purseView();
    const hall = h('span', { class: 'gw-hall' });
    const page = h('div', { class: 'gw-shop-page' });
    const views = { creatures: creatureStall(), sell: sellStall() };
    let tab = 'creatures';
    const chips = [['creatures', 'Creatures'], ['sell', 'Sell']].map(([id, label]) => h('button', {
      type: 'button', class: 'gw-chip', text: label, 'aria-pressed': String(id === tab),
      onclick: (e) => {
        sound('ui');
        tab = id;
        for (const c of chips) c.setAttribute('aria-pressed', String(c === e.currentTarget));
        page.replaceChildren(views[tab].el);
        body.scrollTop = 0;
        tick();
      },
    }));
    page.append(views[tab].el);
    body.append(h('div', { class: 'gw-shop-head' }, h('div', { class: 'gw-chips' }, chips), hall, purse.el), page);

    function occupancy() {
      const c = GW.Creatures || {};
      if (typeof c.captiveCount !== 'function' || !Number.isFinite(c.CAPTIVE_MAX)) return null;
      return { now: c.captiveCount(), max: c.CAPTIVE_MAX };
    }
    function tick() {
      const room = occupancy();
      purse.refresh();
      setText(hall, room ? `Viewing hall: ${room.now} of ${room.max}` : '');
      views[tab].refresh(room);
    }
    tick();
    menu.tick = tick;
  }

  function creatureStall() {
    const species = (GW.Creatures && GW.Creatures.species) || {};
    const cards = Object.keys(species).filter((key) => species[key].price > 0).map((key) => {
      const sp = species[key];
      const why = h('p', { class: 'gw-why' });
      const buy = button('Buy', () => {
        if (buy.getAttribute('aria-disabled') === 'true') { toast(why.textContent); return; }
        const result = GW.game && GW.game.buyCreature ? GW.game.buyCreature(key) : null;
        if (result && result.ok) sound('shop');
        toast(result ? result.message : 'The Menagerie is closed just now.');
      }, 'small');
      buy.setAttribute('aria-label', 'Buy ' + sp.name);
      const kind = sp.boss ? 'Boss' : sp.elite ? 'Elite' : sp.hostile ? 'Monster' : 'Animal';
      const tags = [kind, sp.rideable && 'Rideable', sp.tameable && 'Tameable'].filter(Boolean);
      const el = h('article', { class: 'gw-card' }, portrait(key, true, sp), h('h4', { text: sp.name }),
        h('p', { class: 'gw-traits' }, tags.map((t) => h('span', { text: t }))),
        h('p', { class: 'gw-lore', text: sp.lore || '' }),
        h('div', { class: 'gw-deal' }, h('span', { class: 'gw-price' }, icon('glint'), glints(sp.price)), buy), why);
      return { el, buy, why, price: sp.price };
    });
    return {
      el: h('div', {},
        h('p', { class: 'gw-hint', text: 'Creatures you buy live in the viewing hall and lay eggs. Extract an egg, then place it anywhere to hatch another.' }),
        cards.length ? h('div', { class: 'gw-cards' }, cards.map((c) => c.el)) : h('p', { class: 'gw-none', text: 'No creatures are for sale just now.' })),
      refresh(room) {
        const purse = Inv.count('glint');
        for (const c of cards) {
          const reason = room && room.now >= room.max ? 'The viewing hall is full' : purse < c.price ? `You need ${glints(c.price - purse)} more` : '';
          setText(c.why, reason);
          setAttr(c.buy, 'aria-disabled', String(!!reason)); // still focusable, so the reason can be read
        }
      },
    };
  }

  function sellStall() {
    const rows = new Map();
    const list = h('div', { class: 'gw-sales' });
    const none = h('p', { class: 'gw-none', text: 'Nothing in your satchel is worth Glints yet. Ores, crystals and creature finds sell well.' });
    const sell = (key, n) => {
      if (n > 0 && GW.game && GW.game.sell && GW.game.sell(key, n)) sound('shop');
      else toast('That could not be sold.');
    };
    function makeRow(key, value) {
      const count = h('span', { class: 'gw-hint' });
      const all = button('Sell all', () => sell(key, Inv.count(key)), 'small');
      const one = button('Sell 1', () => sell(key, 1), 'small');
      one.setAttribute('aria-label', 'Sell 1 ' + itemName(key));
      const el = h('div', { class: 'gw-sale' }, icon(key, 'gw-icon-big'), h('div', { class: 'gw-sale-name' }, h('strong', { text: itemName(key) }), count), one, all);
      return {
        el,
        refresh(n) {
          setText(count, `${n} carried, ${glints(value)} each`);
          setText(all, `Sell all for ${n * value}`);
          setAttr(all, 'aria-label', `Sell all ${n} ${itemName(key)} for ${glints(n * value)}`);
        },
      };
    }
    return {
      el: h('div', {}, list, none),
      refresh() {
        const owned = new Map();
        for (const s of Inv.slots) {
          if (s && s.key !== 'glint' && itemDef(s.key) && itemDef(s.key).value > 0) owned.set(s.key, (owned.get(s.key) || 0) + s.n);
        }
        for (const [key, row] of rows) if (!owned.has(key)) { row.el.remove(); rows.delete(key); }
        for (const [key, n] of owned) {
          let row = rows.get(key);
          if (!row) { row = makeRow(key, itemDef(key).value); rows.set(key, row); list.append(row.el); }
          row.refresh(n);
        }
        setHidden(none, owned.size > 0);
      },
    };
  }

  // ----- bestiary
  function bestiaryMenu(body) {
    const species = (GW.Creatures && GW.Creatures.species) || {};
    const found = (GW.Creatures && GW.Creatures.bestiary) || new Set();
    const keys = Object.keys(species);
    const groups = [
      ['Gentle creatures', (s) => !s.hostile && !s.elite && !s.boss], ['Things of the Gloam', (s) => s.hostile && !s.elite && !s.boss],
      ['Elites', (s) => s.elite && !s.boss], ['The Eclipse Wyrm', (s) => s.boss],
    ];
    const page = h('div', { class: 'gw-page gw-journal', tabindex: 0 }, // focusable so the keyboard can scroll it
      h('p', { class: 'gw-hint', text: `${keys.filter((k) => found.has(k)).length} of ${keys.length} met. Get close to a creature to record it.` }));
    for (const [title, test] of groups) {
      const mine = keys.filter((k) => test(species[k]));
      if (!mine.length) continue;
      page.append(h('h3', { text: title }), h('div', { class: 'gw-cards' }, mine.map((key) => {
        const sp = species[key], met = found.has(key);
        const traits = [];
        if (met) {
          if (sp.hp) traits.push(sp.hp + ' health');
          if (sp.tameable) traits.push('Befriend');
          if (sp.rideable) traits.push('Ride');
        }
        return h('article', { class: 'gw-card' + (met ? '' : ' is-unmet'), tabindex: -1, 'data-pad': true },
          portrait(key, met, sp),
          h('h4', { text: met ? sp.name : 'Not yet met' }),
          traits.length ? h('p', { class: 'gw-traits' }, traits.map((t) => h('span', { text: t }))) : null,
          h('p', { text: met ? sp.lore || '' : 'Only a shape at the edge of the lantern light.' }));
      })));
    }
    body.append(page);
  }

  // Portraits: each creature is a handful of soft shapes on a 240 x 160 stage.
  function brush(g) {
    const paint = (fill) => { g.fillStyle = fill; g.fill(); };
    const api = {
      oval(fill, x, y, rx, ry, rot) { g.beginPath(); g.ellipse(x, y, rx, ry || rx, rot || 0, 0, 7); paint(fill); },
      shape(fill, ...p) { g.beginPath(); for (let i = 0; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.closePath(); paint(fill); },
      // Closed curve through soft corners.
      blob(fill, ...p) {
        const n = p.length / 2, x = (i) => p[(i % n) * 2], y = (i) => p[(i % n) * 2 + 1];
        g.beginPath();
        g.moveTo((x(0) + x(n - 1)) / 2, (y(0) + y(n - 1)) / 2);
        for (let i = 0; i < n; i++) g.quadraticCurveTo(x(i), y(i), (x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2);
        paint(fill);
      },
      stroke(colour, width, ...p) {
        g.beginPath();
        g.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length - 2; i += 2) g.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
        g.lineTo(p[p.length - 2], p[p.length - 1]);
        g.strokeStyle = colour;
        g.lineWidth = width;
        g.lineCap = g.lineJoin = 'round';
        g.stroke();
      },
      glow(colour, x, y, r) {
        const grad = g.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, colour);
        grad.addColorStop(1, colour + '00');
        g.save();
        g.globalAlpha = 0.55;
        g.fillStyle = grad;
        g.fillRect(x - r, y - r, r * 2, r * 2);
        g.restore();
      },
      eye(x, y, r, colour) { api.oval(colour || '#1d1230', x, y, r); api.oval('#fff', x - r * 0.3, y - r * 0.35, r * 0.35); },
      ember(x, y, r, colour) { api.glow(colour, x, y, r * 4); api.oval(colour, x, y, r); api.oval('#fff8dc', x, y, r * 0.45); },
    };
    return api;
  }

  const PORTRAITS = {
    mossback(b) {
      for (const x of [78, 112, 146, 172]) b.blob('#5f5247', x - 11, 104, x + 11, 104, x + 13, 146, x - 13, 146);
      b.blob('#7a6a58', 170, 94, 214, 74, 226, 96, 212, 112, 176, 116);
      b.blob('#6b5c4c', 48, 104, 62, 60, 120, 38, 178, 62, 192, 108, 120, 124);
      b.blob('#4fa36f', 46, 88, 64, 46, 120, 26, 178, 50, 192, 90, 160, 80, 136, 94, 108, 80, 78, 96);
      b.blob('#7fd08d', 70, 62, 96, 40, 126, 38, 112, 54, 92, 58);
      for (const [x, y, s] of [[92, 42, 1], [118, 34, 1.3], [144, 42, 0.9]]) {
        b.stroke('#f2dfc0', 5 * s, x, y + 6, x, y - 10 * s);
        b.blob('#ff8f7a', x - 15 * s, y - 6 * s, x, y - 26 * s, x + 15 * s, y - 6 * s);
      }
      b.eye(204, 90, 4);
      b.stroke('#4b4036', 2, 214, 104, 206, 107, 198, 104);
    },
    lumifox(b) {
      b.glow('#59e6d6', 54, 62, 52);
      b.blob('#2f6f8c', 96, 104, 62, 104, 30, 72, 44, 28, 72, 40, 66, 74, 104, 86);
      b.blob('#a9fff0', 36, 60, 44, 28, 72, 40, 62, 62, 46, 70);
      for (const x of [98, 114, 146, 158]) b.stroke('#24536f', 8, x, 108, x - 1, 142);
      b.blob('#3a83a0', 84, 84, 130, 72, 172, 78, 170, 116, 92, 118);
      b.shape('#2f6f8c', 152, 60, 150, 22, 174, 46);
      b.shape('#2f6f8c', 182, 48, 200, 22, 204, 60);
      b.shape('#a9fff0', 156, 52, 154, 34, 166, 46);
      b.blob('#4796b0', 146, 60, 178, 40, 210, 60, 222, 86, 178, 98, 150, 86);
      b.blob('#dffaf2', 170, 82, 198, 76, 224, 86, 184, 98);
      b.oval('#1d1230', 211, 84, 4, 3);
      b.eye(188, 68, 4.5);
      for (const x of [110, 126, 142]) b.ember(x, 92, 2.6, '#7ff4e4');
    },
    puffalo(b) {
      for (const x of [84, 104, 148, 168]) b.stroke('#7b5a76', 11, x, 118, x, 142);
      for (const [x, y, r] of [[70, 92, 26], [90, 66, 30], [126, 54, 34], [160, 68, 30], [172, 96, 26], [120, 96, 36]]) b.oval('#f3dcea', x, y, r);
      for (const [x, y, r] of [[84, 58, 16], [122, 42, 20], [154, 56, 16]]) b.oval('#fff6fb', x, y, r);
      b.stroke('#ffe0a8', 7, 178, 80, 164, 56, 180, 42);
      b.stroke('#ffe0a8', 7, 208, 80, 222, 58, 208, 42);
      b.blob('#94688a', 162, 76, 194, 60, 224, 78, 216, 122, 188, 130, 166, 114);
      b.oval('#c795b4', 194, 112, 13, 8);
      b.eye(182, 92, 4);
      b.eye(206, 92, 4);
      b.oval('#fff6fb', 193, 72, 16, 9);
    },
    skyray(b) {
      b.stroke('#5767c9', 5, 98, 100, 60, 126, 24, 148);
      b.blob('#6c7fe6', 120, 40, 176, 34, 230, 20, 196, 84, 150, 108, 122, 128, 94, 106, 60, 80, 10, 20, 68, 34);
      b.blob('#94a9ff', 122, 48, 160, 50, 150, 88, 122, 114, 94, 88, 84, 50);
      b.stroke('#ffd8b8', 7, 112, 42, 104, 30, 110, 20);
      b.stroke('#ffd8b8', 7, 134, 42, 142, 30, 136, 20);
      for (const [x, y] of [[56, 50], [78, 66], [188, 48], [166, 68], [122, 92]]) b.ember(x, y, 3.2, '#ffd98f');
      b.eye(110, 58, 4);
      b.eye(136, 58, 4);
    },
    glimmerhop(b) {
      b.blob('#8e6ad0', 60, 116, 78, 72, 128, 78, 126, 130, 78, 144);
      b.blob('#b28cf0', 86, 104, 108, 58, 158, 62, 168, 112, 136, 138, 92, 136);
      b.stroke('#8e6ad0', 10, 84, 136, 124, 141);
      b.stroke('#b28cf0', 8, 146, 122, 150, 141);
      b.blob('#b28cf0', 134, 76, 126, 16, 144, 6, 154, 68);
      b.blob('#b28cf0', 160, 70, 180, 12, 194, 18, 178, 78);
      b.stroke('#ffc3e1', 4, 141, 34, 143, 50, 146, 60);
      b.oval('#c6a5fa', 160, 82, 27, 23);
      b.eye(166, 78, 6);
      b.oval('#ff9fc0', 180, 88, 4, 3);
      b.oval('#fff0d0', 128, 114, 17, 14);
      b.ember(140, 18, 4, '#ffe58a');
      b.ember(184, 24, 4, '#ffe58a');
    },
    dunestrider(b) {
      b.stroke('#a9673e', 6, 104, 88, 90, 114, 102, 144);
      b.stroke('#a9673e', 6, 138, 88, 152, 112, 140, 144);
      b.stroke('#c8834e', 6, 118, 90, 126, 116, 116, 146);
      b.blob('#ff8f6b', 86, 70, 40, 52, 16, 76, 44, 82, 22, 104, 80, 96);
      b.blob('#e4a661', 66, 72, 104, 42, 158, 50, 168, 86, 122, 106, 80, 96);
      b.blob('#f6cf86', 82, 64, 112, 44, 148, 54, 118, 68);
      b.stroke('#e4a661', 13, 148, 72, 176, 62, 178, 32);
      b.oval('#e4a661', 184, 28, 17, 12);
      b.shape('#6b3d3a', 196, 22, 224, 32, 196, 36);
      b.stroke('#ff8f6b', 5, 176, 18, 166, 12, 154, 14);
      b.stroke('#ff8f6b', 5, 182, 16, 176, 8, 164, 5);
      b.eye(188, 26, 4);
    },
    crystalhart(b) {
      for (const x of [86, 100, 142, 154]) b.stroke('#8fa9cf', 7, x, 100, x + 2, 144);
      b.blob('#bdd3ee', 66, 76, 108, 64, 164, 62, 172, 102, 120, 114, 74, 110);
      b.blob('#e9f4ff', 74, 94, 120, 98, 160, 94, 150, 110, 90, 110);
      b.blob('#bdd3ee', 142, 90, 158, 44, 182, 42, 180, 98);
      b.glow('#8fe9ff', 170, 24, 50);
      const horn = (...pts) => b.stroke('#86e6ff', 5, ...pts);
      horn(170, 46, 150, 34, 144, 14);
      horn(156, 36, 138, 32, 126, 20);
      horn(182, 44, 198, 30, 196, 12);
      horn(192, 34, 208, 30, 216, 18);
      for (const [x, y] of [[144, 16], [126, 22], [196, 14], [216, 20]]) b.shape('#d9fbff', x - 5, y + 2, x, y - 12, x + 5, y + 2, x, y + 8);
      b.blob('#cfe2f7', 156, 50, 182, 34, 214, 58, 206, 72, 168, 72);
      b.eye(184, 54, 3.8);
      b.oval('#50638b', 202, 60, 3.5);
      b.shape('#d9fbff', 98, 74, 106, 48, 114, 72);
      b.shape('#b5efff', 114, 72, 124, 54, 130, 70);
    },
    driftjelly(b) {
      b.glow('#ff9ed0', 120, 62, 80);
      [84, 102, 120, 138, 156].forEach((x, i) => b.stroke(i % 2 ? '#ffb7dc' : '#c79bff', 5, x, 70, x - 14, 96, x + 13, 122, x - 4, 150));
      b.blob('#e585c4', 58, 86, 50, 22, 120, 0, 190, 22, 182, 86, 150, 74, 120, 90, 90, 74);
      b.blob('#ffc4e4', 82, 58, 88, 30, 120, 18, 134, 30, 104, 42);
      for (const [x, y] of [[92, 62], [150, 56], [132, 36]]) b.ember(x, y, 3, '#fff0a8');
      b.eye(110, 64, 4);
      b.eye(132, 64, 4);
    },
    gloamling(b) {
      b.glow('#7c4dff', 120, 90, 76);
      b.shape('#2c1c55', 88, 66, 64, 18, 112, 46);
      b.shape('#2c1c55', 152, 66, 176, 18, 128, 46);
      b.stroke('#2c1c55', 9, 88, 96, 58, 104, 46, 126);
      b.stroke('#2c1c55', 9, 152, 96, 182, 104, 194, 126);
      b.blob('#2c1c55', 70, 152, 76, 84, 92, 42, 120, 34, 148, 42, 164, 84, 170, 152, 150, 134, 136, 154, 120, 136, 104, 154, 88, 134);
      b.ember(104, 74, 8, '#ffce5c');
      b.ember(138, 74, 6, '#ffce5c');
      b.stroke('#b18cff', 3, 100, 100, 112, 108, 124, 100, 136, 108, 146, 98);
    },
    thornmaw(b) {
      b.stroke('#3a7a55', 14, 120, 146, 100, 124, 122, 98);
      for (const [x, y, k] of [[108, 134, -1], [122, 138, 1], [106, 118, -1]]) b.blob('#57a873', x, y - 4, x + 34 * k, y - 18, x + 52 * k, y + 4, x + 12 * k, y + 10);
      for (const [x, y] of [[84, 30], [108, 20], [136, 20], [160, 30]]) b.shape('#57a873', x - 6, y + 5, x + 6, y + 5, x + (x - 121) * 0.12, y - 14);
      b.blob('#7c2450', 60, 70, 88, 26, 156, 26, 184, 70, 154, 114, 90, 114);
      b.blob('#d6467a', 52, 68, 74, 8, 168, 8, 190, 68, 121, 46);
      b.blob('#b7336b', 56, 74, 121, 100, 186, 74, 164, 126, 78, 126);
      for (let i = 0; i < 7; i++) {
        const x = 77 + i * 14.6, d = Math.abs(i - 3) * 2;
        b.shape('#fff0cf', x - 6, 49 + d, x + 6, 49 + d, x, 68 + d * 0.4);
        if (i < 6) b.shape('#fff0cf', x + 1, 96 - d, x + 13, 96 - d, x + 7, 77);
      }
      b.ember(100, 36, 4, '#ffe06a');
      b.ember(142, 36, 4, '#ffe06a');
    },
    lantern_widow(b) {
      for (const k of [-1, 1]) for (let i = 0; i < 4; i++) {
        b.stroke('#3b2350', 6, 121 + k * 12, 100, 121 + k * (40 + i * 10), 40 + i * 20, 121 + k * (62 + i * 12), 98 + i * 11, 121 + k * (54 + i * 14), 144);
      }
      b.glow('#ffb24d', 121, 54, 64);
      b.blob('#59306a', 74, 58, 88, 10, 154, 10, 168, 58, 150, 98, 92, 98);
      b.blob('#ffbf5c', 88, 56, 98, 26, 144, 26, 154, 56, 138, 84, 104, 84);
      b.blob('#fff0b0', 104, 56, 112, 40, 130, 40, 138, 56, 128, 72, 114, 72);
      b.stroke('#59306a', 4, 104, 24, 96, 54, 104, 84);
      b.stroke('#59306a', 4, 138, 24, 146, 54, 138, 84);
      b.oval('#4a2860', 121, 106, 24, 18);
      for (const [x, y, r] of [[111, 102, 3.6], [131, 102, 3.6], [103, 110, 2.2], [139, 110, 2.2], [121, 97, 2.4]]) b.ember(x, y, r, '#ff6f61');
      b.stroke('#ffe4c0', 4, 113, 120, 110, 130, 116, 134);
      b.stroke('#ffe4c0', 4, 129, 120, 132, 130, 126, 134);
    },
    shardback(b) {
      for (const [x, y, l, r] of [[80, 74, 40, -0.4], [102, 62, 52, -0.15], [128, 60, 56, 0.08], [152, 68, 42, 0.35]]) {
        const tx = x + Math.sin(r) * l, ty = y - Math.cos(r) * l;
        b.shape('#6a55d8', x - 12, y + 14, tx, ty, x + 12, y + 14);
        b.shape('#b7a6ff', x - 2, y + 14, tx, ty, x + 12, y + 14);
      }
      for (const x of [74, 98, 146, 170]) b.blob('#463a63', x - 12, 96, x + 12, 96, x + 15, 150, x - 15, 150);
      b.blob('#5b4c80', 46, 98, 70, 56, 130, 48, 182, 62, 194, 110, 120, 126);
      b.blob('#6e5d98', 156, 74, 200, 66, 232, 98, 214, 124, 164, 118);
      b.shape('#fff0cf', 190, 112, 200, 112, 194, 126);
      b.shape('#fff0cf', 206, 110, 215, 107, 212, 122);
      b.ember(200, 90, 4.5, '#ff7f6b');
      b.stroke('#b7a6ff', 3, 80, 92, 104, 84, 128, 92, 150, 86);
    },
    mirewisp(b) {
      b.glow('#7df0a0', 120, 80, 84);
      b.blob('#2f8f78', 118, -14, 146, 38, 180, 72, 166, 128, 120, 140, 74, 128, 62, 74, 100, 56);
      b.blob('#76e6a4', 120, 26, 138, 60, 158, 84, 148, 118, 120, 126, 92, 116, 84, 82, 110, 68);
      b.blob('#e7ffcf', 120, 64, 138, 92, 130, 118, 110, 118, 102, 92);
      b.oval('#143f42', 106, 90, 7, 10);
      b.oval('#143f42', 136, 90, 7, 10);
      b.oval('#143f42', 121, 110, 6, 5);
      for (const [x, y, r] of [[56, 122, 5], [188, 116, 6], [174, 40, 4], [66, 46, 4]]) b.ember(x, y, r, '#9cf7b4');
      b.oval('rgba(47,143,120,.5)', 120, 146, 58, 7);
    },
    screechwing(b) {
      for (const k of [-1, 1]) {
        const x = (v) => 120 + k * v;
        b.shape('#43265e', x(6), 78, x(44), 28, x(112), 26, x(96), 58, x(98), 94, x(68), 82, x(54), 110, x(34), 94, x(8), 114);
        for (const [tx, ty] of [[96, 90], [54, 104]]) b.stroke('#7f4b8e', 3, x(10), 76, x(44), 34, x(tx), ty);
      }
      b.shape('#6b3a7d', 100, 66, 90, 20, 118, 50);
      b.shape('#6b3a7d', 140, 66, 150, 20, 122, 50);
      b.blob('#6b3a7d', 94, 60, 120, 38, 146, 60, 142, 118, 120, 142, 98, 118);
      b.oval('#2a1038', 120, 90, 13, 17);
      for (const [x, d] of [[113, 1], [127, 1], [115, -1], [125, -1]]) b.shape('#fff0cf', x - 4, 90 - d * 15, x + 4, 90 - d * 15, x, 90 - d * 5);
      b.ember(108, 66, 4.5, '#ffd34f');
      b.ember(132, 66, 4.5, '#ffd34f');
    },
    cinderhulk(b) {
      b.glow('#ff6a2b', 120, 82, 92);
      b.blob('#3d2a33', 88, 96, 118, 96, 114, 154, 80, 154);
      b.blob('#3d2a33', 124, 96, 154, 96, 162, 154, 128, 154);
      b.blob('#35242d', 76, 34, 24, 46, 14, 108, 22, 142, 64, 142, 60, 92, 86, 70);
      b.blob('#35242d', 164, 34, 216, 46, 226, 108, 218, 142, 176, 142, 180, 92, 154, 70);
      b.blob('#4c343c', 60, 34, 120, 20, 182, 34, 172, 110, 120, 128, 70, 110);
      b.blob('#5c4045', 94, 42, 102, 4, 140, 4, 148, 42, 120, 54);
      const crack = (...p) => { b.stroke('#ff7a2f', 6, ...p); b.stroke('#ffe08a', 2.5, ...p); };
      crack(88, 56, 108, 68, 100, 88, 118, 104);
      crack(156, 54, 138, 70, 146, 90, 128, 104);
      crack(36, 70, 44, 90, 36, 112);
      crack(204, 70, 196, 90, 206, 112);
      b.ember(121, 78, 10, '#ffb14e');
      b.ember(111, 26, 4, '#ffd34f');
      b.ember(131, 26, 4, '#ffd34f');
    },
    frostwail(b) {
      b.glow('#7fd6ff', 120, 66, 90);
      b.stroke('#8cc3ee', 8, 96, 80, 56, 82, 38, 60);
      b.stroke('#8cc3ee', 8, 144, 80, 184, 82, 202, 60);
      for (const [x, k] of [[38, -1], [202, 1]]) for (const a of [-8, 0, 8]) b.shape('#e6faff', x + a - 3, 60, x + a + 3, 60, x + a + k * 6, 38);
      b.blob('#5f8fc9', 84, 66, 120, 42, 156, 66, 184, 150, 158, 128, 142, 160, 120, 130, 98, 160, 82, 128, 56, 150);
      b.blob('#a9dcff', 100, 70, 120, 54, 140, 70, 148, 132, 120, 116, 92, 132);
      for (const [x, y, t] of [[96, 34, 78], [106, 24, 98], [120, 20, 120], [134, 24, 142], [144, 34, 162]]) b.shape('#d8f5ff', x - 7, y + 20, x + 7, y + 20, t, y - 14);
      b.blob('#eefaff', 90, 48, 102, 20, 138, 20, 150, 48, 134, 80, 106, 80);
      b.oval('#27457d', 109, 46, 6, 8);
      b.oval('#27457d', 131, 46, 6, 8);
      b.oval('#27457d', 120, 64, 5, 8);
      b.ember(109, 47, 2, '#8fe9ff');
      b.ember(131, 47, 2, '#8fe9ff');
    },
    thornqueen(b) {
      b.glow('#ff5fa8', 120, 50, 84);
      b.stroke('#3f8a63', 7, 104, 84, 66, 98, 48, 74, 28, 84);
      b.stroke('#3f8a63', 7, 136, 84, 174, 98, 192, 74, 212, 84);
      for (const [x, y] of [[66, 90], [48, 80], [174, 90], [192, 80]]) b.shape('#ffe6b8', x - 4, y, x + 4, y, x, y - 12);
      b.blob('#2f6b52', 96, 66, 144, 66, 200, 154, 160, 142, 142, 158, 120, 142, 98, 158, 80, 142, 40, 154);
      b.stroke('#7fc98f', 3, 116, 84, 96, 112, 82, 138);
      b.stroke('#7fc98f', 3, 124, 84, 144, 112, 158, 138);
      for (let i = 0; i < 9; i++) {
        const a = Math.PI + i * Math.PI / 8;
        b.oval(i % 2 ? '#ff7db4' : '#c93a86', 120 + Math.cos(a) * 32, 52 + Math.sin(a) * 28, 20, 9, a);
      }
      for (const x of [106, 120, 134]) b.shape('#ffd36b', x - 6, 34, x + 6, 34, x + (x - 120) * 0.3, 12);
      b.blob('#f6d9c4', 96, 50, 106, 24, 134, 24, 144, 50, 132, 78, 108, 78);
      b.ember(111, 50, 3.2, '#e9336f');
      b.ember(129, 50, 3.2, '#e9336f');
      b.stroke('#8a2456', 2.5, 113, 62, 120, 65, 127, 62);
    },
    hoverling(b) {
      b.oval('rgba(16,9,34,.4)', 120, 142, 34, 6);
      b.glow('#7fe9ff', 120, 112, 34);
      b.blob('#5cc3c9', 94, 62, 40, 32, 14, 62, 34, 92, 92, 88);
      b.blob('#5cc3c9', 146, 62, 200, 32, 226, 62, 206, 92, 148, 88);
      b.stroke('#c4fbf4', 3, 88, 72, 58, 58, 34, 64);
      b.stroke('#c4fbf4', 3, 152, 72, 182, 58, 206, 64);
      b.blob('#f1e6d6', 74, 76, 84, 26, 156, 26, 166, 76, 146, 116, 94, 116);
      b.blob('#cdb9cf', 82, 88, 120, 102, 158, 88, 142, 116, 98, 116);
      b.oval('#2a1f4a', 120, 66, 25, 23);
      b.oval('#46d6e8', 120, 66, 16);
      b.oval('#14243f', 120, 66, 8);
      b.oval('#fff', 113, 59, 5);
      b.stroke('#f1e6d6', 4, 120, 32, 126, 20, 138, 16);
      b.ember(140, 15, 4, '#ff9f7f');
      for (const x of [104, 120, 136]) b.ember(x, 110, 2.6, '#7fe9ff');
    },
    prismback(b) {
      b.blob('#d79ac0', 26, 142, 34, 124, 110, 122, 176, 116, 178, 70, 206, 64, 216, 104, 200, 144);
      b.blob('#f3c6dc', 40, 142, 110, 134, 190, 132, 190, 146, 100, 148);
      b.stroke('#d79ac0', 5, 190, 74, 184, 56, 176, 44);
      b.stroke('#d79ac0', 5, 202, 74, 210, 56, 212, 42);
      b.eye(175, 41, 5);
      b.eye(213, 39, 5);
      const steps = [['#5b6fd8', '#8ea2ff', 46, 128, 124, 30], ['#8a5fd6', '#c09bff', 56, 98, 100, 28], ['#d765b8', '#ffa6dd', 68, 72, 74, 26], ['#ff9a78', '#ffd2a8', 80, 48, 46, 24]];
      for (const [dark, light, x, y, w, t] of steps) {
        b.shape(dark, x, y, x + 8, y - t, x + w - 8, y - t, x + w, y);
        b.shape(light, x + w * 0.3, y, x + w * 0.36, y - t, x + w - 8, y - t, x + w * 0.72, y);
      }
      b.shape('#fff0cf', 90, 24, 103, 4, 116, 24);
      b.stroke('#a8587f', 2, 208, 92, 201, 96, 194, 93);
    },
    petalwing(b) {
      for (const k of [-1, 1]) {
        const x = (v) => 120 + k * v;
        b.blob('#f58bb0', x(4), 74, x(30), 8, x(92), 2, x(110), 42, x(70), 82);
        b.blob('#ffc2d4', x(16), 66, x(40), 22, x(82), 18, x(88), 42, x(56), 68);
        b.blob('#e8628f', x(4), 78, x(64), 78, x(92), 112, x(60), 148, x(20), 118);
        b.blob('#ffa3b8', x(14), 86, x(56), 90, x(70), 112, x(52), 130, x(26), 110);
        b.stroke('#fff0d8', 2, x(10), 72, x(46), 46, x(84), 30);
        b.stroke('#fff0d8', 2, x(10), 82, x(40), 100, x(58), 124);
        b.ember(x(76), 40, 4, '#ffd98f');
        b.stroke('#5b3a56', 3, x(4), 48, x(14), 28, x(28), 22);
        b.oval('#ffd98f', x(28), 22, 4);
      }
      b.blob('#6e4a66', 108, 54, 120, 42, 132, 54, 130, 124, 120, 138, 110, 124);
      b.oval('#fff0d8', 120, 68, 14, 9);
      for (const y of [88, 100, 112]) b.stroke('#a97a92', 3, 113, y, 120, y + 3, 127, y);
      b.eye(113, 54, 4);
      b.eye(127, 54, 4);
    },
    tidestrider(b) {
      b.oval('#5fc4cf', 116, 146, 110, 10);
      for (const [x, k] of [[82, -4], [102, 3], [130, -3], [148, 5]]) b.stroke('#2f7f92', 7, x, 92, x + k, 118, x + k * 0.4, 145);
      for (const x of [81, 103, 129, 150]) b.oval('#b8f2ee', x, 145, 11, 3);
      b.blob('#3f9fae', 56, 84, 30, 72, 22, 88, 44, 98, 90, 112, 154, 108, 174, 78, 130, 58, 84, 58);
      b.blob('#ffd9a6', 70, 96, 116, 104, 160, 94, 144, 110, 90, 112);
      b.stroke('#3f9fae', 17, 154, 84, 184, 70, 168, 42, 184, 22);
      b.stroke('#8fe3df', 4, 158, 78, 178, 64, 164, 42, 178, 24);
      b.blob('#3f9fae', 172, 12, 196, 6, 222, 20, 224, 32, 188, 36, 172, 28);
      b.eye(194, 18, 4);
      b.blob('#ff9f86', 74, 66, 84, 34, 104, 48, 118, 32, 130, 50, 146, 44, 148, 70, 110, 62);
      for (const x of [88, 112, 136]) b.oval('#b8f2ee', x, 82, 5, 4);
    },
    arcsentry(b) {
      b.shape('rgba(255,236,170,.30)', 136, 48, 240, 60, 240, 150, 196, 160);
      for (const [x1, x2] of [[100, 54], [140, 186], [120, 122]]) {
        b.stroke('#51506f', 9, 120, 78, x1 + (x2 - x1) * 0.7, 88, x2, 144);
        b.oval('#8f8fb4', x1 + (x2 - x1) * 0.62, 95, 7);
        b.oval('#33324c', x2, 145, 11, 5);
      }
      b.blob('#6d6c92', 80, 70, 92, 46, 148, 46, 160, 70, 146, 94, 94, 94);
      b.blob('#9c9bc2', 88, 66, 98, 50, 142, 50, 146, 62, 116, 68);
      b.blob('#474666', 92, 40, 102, 14, 142, 12, 162, 30, 154, 56, 106, 58);
      b.stroke('#e2a05a', 5, 98, 76, 120, 83, 142, 76);
      b.stroke('#474666', 4, 108, 18, 98, 8, 94, 2);
      b.ember(94, 5, 3.5, '#ff6f61');
      b.oval('#c9c8e6', 141, 36, 17);
      b.glow('#ffe9a6', 143, 37, 40);
      b.oval('#ffe9a6', 143, 37, 12);
      b.oval('#fffdf0', 143, 37, 6);
    },
    nullshade(b) {
      b.glow('#8f7bff', 120, 78, 84);
      b.shape('#0b0620', 120, 4, 176, 48, 158, 92, 184, 146, 126, 122, 70, 150, 84, 92, 60, 46);
      b.shape('#1d1350', 120, 4, 176, 48, 126, 62);
      b.shape('#2b1c6b', 60, 46, 120, 4, 126, 62, 84, 92);
      b.shape('#150d3a', 126, 62, 158, 92, 184, 146, 126, 122);
      b.shape('#23175c', 84, 92, 126, 62, 126, 122, 70, 150);
      for (const e of [[120, 4, 176, 48], [176, 48, 158, 92], [158, 92, 184, 146], [184, 146, 126, 122], [126, 122, 70, 150], [70, 150, 84, 92], [84, 92, 60, 46], [60, 46, 120, 4], [126, 62, 120, 4], [126, 62, 84, 92], [126, 62, 158, 92], [126, 62, 126, 122]]) b.stroke('#a493ff', 1.8, ...e);
      for (const [x, y, r] of [[96, 40, 1.6], [110, 26, 1], [142, 38, 1.8], [156, 52, 1], [92, 62, 1.2], [104, 98, 1.9], [90, 126, 1.2], [116, 84, 1], [140, 84, 1.5], [150, 116, 1.9], [166, 130, 1], [136, 108, 1], [112, 114, 1.2], [130, 28, 1.1]]) b.oval('#fff', x, y, r);
      b.ember(106, 66, 4.5, '#e7dcff');
      b.ember(142, 66, 4.5, '#e7dcff');
    },
    sporehulk(b) {
      b.glow('#b9f25a', 120, 84, 92);
      b.blob('#33502f', 84, 104, 112, 100, 112, 152, 74, 152);
      b.blob('#33502f', 128, 100, 158, 104, 168, 152, 128, 152);
      b.blob('#2b4429', 78, 52, 26, 58, 14, 110, 20, 148, 62, 148, 64, 104, 90, 86);
      b.blob('#2b4429', 162, 52, 214, 58, 226, 110, 220, 148, 178, 148, 176, 104, 150, 86);
      b.blob('#456b3a', 54, 74, 74, 18, 166, 18, 186, 74, 164, 126, 76, 126);
      b.blob('#6f9a48', 72, 44, 92, 20, 150, 20, 160, 40, 116, 48);
      for (const [x, y, s] of [[78, 34, 0.9], [106, 22, 1.2], [140, 22, 1], [164, 38, 0.8]]) {
        b.stroke('#e3efb4', 5 * s, x, y + 6, x, y - 6 * s);
        b.blob('#d5f56c', x - 13 * s, y - 3 * s, x, y - 20 * s, x + 13 * s, y - 3 * s);
      }
      for (const [x, y, r] of [[84, 92, 7], [156, 94, 8], [120, 108, 6], [36, 116, 5], [204, 112, 6]]) b.ember(x, y, r, '#c8f560');
      b.shape('#1b2c1d', 92, 78, 148, 78, 138, 92, 102, 92);
      for (const x of [102, 114, 126, 138]) b.shape('#f3f7cf', x - 4, 78, x + 4, 78, x, 86);
      b.ember(104, 62, 5, '#fff07a');
      b.ember(136, 62, 5, '#fff07a');
    },
    prism_stalker(b) {
      const ghost = 'rgba(214,232,255,.13)';
      b.blob(ghost, 30, 96, 60, 66, 130, 62, 172, 72, 170, 104, 110, 112, 60, 116);
      b.blob(ghost, 150, 76, 184, 48, 220, 74, 226, 94, 178, 104);
      const hues = ['#ff8fb8', '#ffd27a', '#8ff0c6', '#7fc9ff', '#c49bff'];
      const trace = (i, w, ...p) => b.stroke(hues[i % 5], w, ...p);
      trace(3, 3, 14, 78, 34, 98, 62, 74);
      trace(4, 3, 62, 74, 104, 58, 146, 68);
      trace(0, 3, 146, 68, 160, 54, 184, 54);
      trace(1, 3, 184, 54, 214, 66, 226, 90);
      trace(2, 3, 226, 90, 200, 102, 174, 98);
      trace(1, 2.5, 66, 108, 116, 104, 160, 100);
      [[70, 100, 54, 122, 68, 146], [92, 104, 100, 126, 88, 146], [138, 102, 128, 124, 142, 146], [160, 98, 172, 122, 162, 146]].forEach((p, i) => trace(i, 3, ...p));
      for (const [i, x] of [[0, 78], [2, 100], [3, 122]]) b.shape(hues[i] + '66', x - 9, 66, x + 4, 38, x + 11, 64);
      trace(4, 2.5, 168, 56, 162, 34, 180, 52);
      for (const x of [196, 206, 216]) b.shape('rgba(255,255,255,.75)', x - 3, 91, x + 3, 91, x, 100);
      b.ember(196, 74, 4, '#ffffff');
    },
    vorrakai(b) {
      b.glow('#ffb04a', 86, 78, 78);
      b.oval('#ffd27a', 86, 78, 34);
      b.oval('#fff2c2', 80, 72, 18);
      const coil = [18, 158, 16, 92, 34, 30, 100, 14, 158, 34, 164, 86, 138, 120, 172, 132];
      for (const [x, y, r] of [[18, 84, -1.4], [42, 38, -0.8], [96, 18, 0], [148, 40, 0.7], [160, 80, 1.5]]) {
        const s = Math.sin(r), c = Math.cos(r);
        b.shape('#ff7f6b', x - c * 10, y - s * 10, x + s * 27, y - c * 27, x + c * 10, y + s * 10);
      }
      b.stroke('#140b2c', 30, ...coil);
      b.stroke('#3a2170', 22, ...coil);
      b.stroke('#7b50c9', 7, ...coil);
      b.shape('#ff7f6b', 172, 112, 152, 78, 188, 102);
      b.shape('#ff7f6b', 188, 106, 184, 74, 204, 104);
      b.blob('#2a1656', 146, 138, 184, 134, 230, 144, 206, 162, 158, 162);
      b.glow('#ff8a3d', 196, 134, 28);
      b.blob('#3a2170', 144, 122, 176, 90, 212, 98, 242, 126, 206, 134, 176, 134);
      for (const x of [194, 207, 220]) b.shape('#fff0cf', x - 4, 129, x + 4, 129, x, 140);
      b.ember(194, 114, 4.5, '#ffe06a');
    },
  };

  function portrait(key, met, sp) {
    const canvas = h('canvas', { width: 480, height: 320, role: 'img', 'aria-label': met ? 'Portrait of ' + sp.name : 'Silhouette of an unknown creature' });
    const g = canvas.getContext('2d');
    const [top, low] = sp.boss ? ['#3b1236', '#a5464a'] : sp.elite ? ['#2b1746', '#8a3d66'] : sp.hostile ? ['#1c143c', '#5d4090'] : ['#21305e', '#4b8d8d'];
    const sky = g.createLinearGradient(0, 0, 0, 320);
    sky.addColorStop(0, top);
    sky.addColorStop(1, low);
    g.fillStyle = sky;
    g.fillRect(0, 0, 480, 320);
    g.fillStyle = 'rgba(16,9,34,.45)';
    g.beginPath();
    g.ellipse(240, 306, 270, 38, 0, 0, 7);
    g.fill();

    const layer = document.createElement('canvas');
    layer.width = 480;
    layer.height = 320;
    const lg = layer.getContext('2d');
    lg.scale(2, 2);
    const b = brush(lg);
    if (!met) b.glow = () => {}; // a silhouette has no light of its own
    if (has(PORTRAITS, key)) PORTRAITS[key](b);
    else { b.blob('#6b5c98', 60, 150, 70, 50, 120, 24, 170, 50, 180, 150); b.eye(106, 80, 6); b.eye(134, 80, 6); }
    if (!met) {
      lg.setTransform(1, 0, 0, 1, 0, 0);
      lg.globalCompositeOperation = 'source-in';
      lg.fillStyle = '#120a26';
      lg.fillRect(0, 0, 480, 320);
    }
    g.drawImage(layer, 0, 0);
    return canvas;
  }

  // ----- map
  // The world is sampled in square tiles of cells, a few milliseconds per frame, and kept for next time.
  const CELL = 3; // screen pixels per sample
  const TILE = 32; // samples per tile side
  const ZOOMS = [1, 2, 4, 8, 16]; // blocks per sample
  const MAP_COLOURS = {
    jade_meadow: [74, 168, 132], glowcap_forest: [98, 82, 168], coral_grove: [222, 118, 128],
    ember_dunes: [224, 158, 92], frost_spires: [196, 216, 240],
    circuit_flats: [38, 122, 142], skyfall_wreck: [124, 116, 134], prism_wastes: [206, 150, 232], the_shatter: [84, 62, 122],
    lumen_mire: [92, 152, 64], painted_canyon: [198, 96, 70], blossom_highlands: [244, 172, 200], sunken_isles: [128, 210, 190],
  };
  let mapTiles = new Map(), mapTilesFor = null, mapZoom = 2;

  function mapTile(step, tx, tz) {
    const key = step + ':' + tx + ':' + tz;
    let tile = mapTiles.get(key);
    if (!tile) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = TILE;
      tile = { canvas, g: canvas.getContext('2d'), step, tx, tz, row: 0, prev: null, biomes: new Map() };
      mapTiles.set(key, tile);
      if (mapTiles.size > 900) mapTiles.delete(mapTiles.keys().next().value);
    }
    return tile;
  }

  function paintTileRow(tile) {
    const gen = GW.worldgen, { step } = tile;
    const sea = GW.SEA || 30;
    const x0 = tile.tx * TILE * step, z = (tile.tz * TILE + tile.row) * step;
    const heightRow = (rowZ) => {
      const out = new Float32Array(TILE + 1); // one extra to the west, for slopes
      for (let i = 0; i <= TILE; i++) out[i] = gen.heightAt(x0 + (i - 1) * step, rowZ);
      return out;
    };
    const heights = heightRow(z);
    const north = tile.prev || heightRow(z - step);
    const img = tile.g.createImageData(TILE, 1);
    for (let i = 0; i < TILE; i++) {
      const y = heights[i + 1];
      let r, g, b;
      if (y < sea) {
        const d = clamp((sea - y) / 14, 0, 1);
        r = 62 - 36 * d; g = 124 - 72 * d; b = 178 - 66 * d;
      } else {
        const biome = gen.biomeAt(x0 + i * step, z);
        const base = MAP_COLOURS[biome.key] || (biome.fog || [0.5, 0.5, 0.6]).map((v) => v * 220);
        if (!tile.biomes.has(biome.key)) tile.biomes.set(biome.key, { name: biome.name, base });
        const slope = ((y - heights[i]) + (y - north[i + 1])) / step;
        let light = 0.78 + clamp(slope * 0.16, -0.34, 0.34) + clamp((y - sea) / 60, 0, 1) * 0.36;
        // Ink a contour wherever the land crosses a height band.
        const band = Math.floor(y / 8);
        if (band !== Math.floor(heights[i] / 8) || band !== Math.floor(north[i + 1] / 8)) light *= 0.8;
        r = base[0] * light; g = base[1] * light; b = base[2] * light;
      }
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 255;
    }
    tile.g.putImageData(img, 0, tile.row);
    tile.prev = heights;
    tile.row++;
  }

  function mapMenu(body) {
    const p = GW.player;
    if (!GW.worldgen || !p || !p.pos) {
      body.append(h('p', { class: 'gw-none', text: 'There is no world to chart yet.' }));
      return;
    }
    if (mapTilesFor !== GW.worldgen) { mapTiles = new Map(); mapTilesFor = GW.worldgen; }
    const canvas = h('canvas', { class: 'gw-map', tabindex: 0, role: 'img', 'aria-label': 'Map of the land around you. Arrow keys move it, plus and minus zoom.' });
    const g = canvas.getContext('2d');
    const readout = h('span', { class: 'gw-map-read' });
    const legend = h('div', { class: 'gw-legend', 'aria-label': 'Biomes in view' });
    let legendSig = '';
    const drawLegend = (visible) => {
      const inView = new Map();
      for (const t of visible) for (const [key, b] of t.biomes) inView.set(key, b);
      const keys = [...inView.keys()].sort();
      if (keys.join() === legendSig) return;
      legendSig = keys.join();
      legend.replaceChildren(...keys.map((key) => {
        const swatch = h('i');
        swatch.style.background = `rgb(${inView.get(key).base.map(Math.round).join()})`;
        return h('span', {}, swatch, inView.get(key).name);
      }));
    };
    const spawn = GW.worldgen.spawn && GW.worldgen.spawn();
    let cx = p.pos[0], cz = p.pos[2], dirty = true, dragging = null, drawnAt = 0;

    const zoom = (by) => { mapZoom = clamp(mapZoom + by, 0, ZOOMS.length - 1); dirty = true; };
    const pan = (dx, dy) => { const k = ZOOMS[mapZoom] / CELL; cx += dx * k; cz += dy * k; dirty = true; };
    const recentre = () => { cx = p.pos[0]; cz = p.pos[2]; dirty = true; };

    canvas.addEventListener('pointerdown', (e) => {
      dragging = [e.clientX, e.clientY];
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (dragging) { pan(dragging[0] - e.clientX, dragging[1] - e.clientY); dragging = [e.clientX, e.clientY]; return; }
      const r = canvas.getBoundingClientRect(), k = ZOOMS[mapZoom] / CELL;
      const x = Math.floor(cx + (e.clientX - r.left - r.width / 2) * k), z = Math.floor(cz + (e.clientY - r.top - r.height / 2) * k);
      setText(readout, `${GW.worldgen.biomeAt(x, z).name}  ${x}, ${z}`);
    });
    canvas.addEventListener('pointerup', () => { dragging = null; });
    canvas.addEventListener('pointercancel', () => { dragging = null; });
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.sign(e.deltaY)); }, { passive: false });
    canvas.addEventListener('keydown', (e) => {
      const move = { ArrowLeft: [-40, 0], ArrowRight: [40, 0], ArrowUp: [0, -40], ArrowDown: [0, 40] }[e.key];
      if (move) { pan(...move); e.preventDefault(); } else if (e.key === '+' || e.key === '=') zoom(-1);
      else if (e.key === '-') zoom(1);
    });

    body.append(h('div', { class: 'gw-map-wrap' }, canvas), legend,
      h('div', { class: 'gw-map-bar' }, button('Closer', () => zoom(-1), 'small'), button('Farther', () => zoom(1), 'small'), button('Find me', recentre, 'small'), readout));

    function label(text, x, y, colour) {
      g.font = '600 14px "Alegreya Sans", "Segoe UI", sans-serif';
      g.textAlign = 'center';
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = 'rgba(23,13,46,.88)';
      const half = g.measureText(text).width / 2;
      x = clamp(x, half + 8, canvas.width - half - 8);
      g.strokeText(text, x, y);
      g.fillStyle = colour;
      g.fillText(text, x, y);
    }

    function dot(x, y, colour, r) {
      g.beginPath();
      g.arc(x, y, r, 0, 7);
      g.fillStyle = colour;
      g.fill();
      g.lineWidth = 2.5;
      g.strokeStyle = '#1d1036';
      g.stroke();
    }

    function arrow(x, y, yaw) {
      g.save();
      g.translate(x, y);
      g.rotate(-yaw);
      g.beginPath();
      g.moveTo(0, -12);
      g.quadraticCurveTo(5, 0, 8, 9);
      g.quadraticCurveTo(0, 4, -8, 9);
      g.quadraticCurveTo(-5, 0, 0, -12);
      g.fillStyle = '#fffbe8';
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = '#1d1036';
      g.stroke();
      g.restore();
    }

    function draw(visible, w, ht, toScreen) {
      g.fillStyle = '#1b1238';
      g.fillRect(0, 0, w, ht);
      g.imageSmoothingEnabled = false;
      const step = ZOOMS[mapZoom], size = TILE * CELL;
      for (const t of visible) {
        if (!t.row) continue;
        const [sx, sy] = toScreen(t.tx * TILE * step, t.tz * TILE * step);
        g.drawImage(t.canvas, Math.round(sx), Math.round(sy), size, size);
      }
      // Off-map places wait at the edge, pointing the way.
      const edge = (x, z) => { const [sx, sy] = toScreen(x, z); return [clamp(sx, 14, w - 14), clamp(sy, 28, ht - 14)]; };
      if (spawn) { const [x, y] = toScreen(spawn[0], spawn[2]); dot(x, y, '#fff0cf', 4); label('Where you woke', x, y - 10, '#fff0cf'); }
      for (const c of (GW.Creatures && GW.Creatures.list) || []) {
        if (c.tamed && !c.dead) { const [x, y] = toScreen(c.x, c.z); dot(x, y, '#63e2c2', 4); }
      }
      for (const pl of places()) {
        const [x, y] = edge(pl.x, pl.z);
        const colour = pl.kind === 'altar' ? '#ffc766' : pl.kind === 'menagerie' ? '#d3b0ff' : pl.kind === 'landmark' ? '#7fe9ff' : pl.done ? '#a99cc4' : '#ff7f6b';
        dot(x, y, colour, pl.kind === 'landmark' ? (pl.found ? 5 : 4) : pl.found || pl.kind !== 'lair' ? 7 : 5);
        label(pl.label, x, y - 13, colour);
      }
      for (const f of peers()) {
        if (!f.pos) continue;
        const [x, y] = edge(f.pos[0], f.pos[2]);
        dot(x, y, safeColour(f.color), 6);
        label(String(f.name || 'Wanderer'), x, y - 11, safeColour(f.color));
      }
      const [x, y] = toScreen(p.pos[0], p.pos[2]);
      arrow(x, y, p.yaw || 0);
    }

    Object.assign(menu, { pan, zoom, recentre }); // for the controller

    menu.tick = () => {
      const w = canvas.clientWidth, ht = canvas.clientHeight;
      if (!w || !ht) return;
      if (canvas.width !== w || canvas.height !== ht) { canvas.width = w; canvas.height = ht; dirty = true; }
      const now = performance.now();
      if (inCoop() && now - drawnAt > 150) dirty = true; // the world keeps moving
      const step = ZOOMS[mapZoom], span = TILE * step, k = CELL / step;
      const toScreen = (x, z) => [(x - cx) * k + w / 2, (z - cz) * k + ht / 2];
      const halfX = w / 2 / k, halfZ = ht / 2 / k;
      const visible = [];
      for (let tx = Math.floor((cx - halfX) / span); tx <= Math.floor((cx + halfX) / span); tx++) {
        for (let tz = Math.floor((cz - halfZ) / span); tz <= Math.floor((cz + halfZ) / span); tz++) visible.push(mapTile(step, tx, tz));
      }
      const distance = (t) => Math.hypot((t.tx + 0.5) * span - cx, (t.tz + 0.5) * span - cz);
      const todo = visible.filter((t) => t.row < TILE).sort((a, b) => distance(a) - distance(b));
      for (const t of todo) {
        while (t.row < TILE && performance.now() < now + 6) { paintTileRow(t); dirty = true; }
        if (performance.now() >= now + 6) break;
      }
      if (dirty) { dirty = false; drawnAt = now; draw(visible, w, ht, toScreen); drawLegend(visible); }
    };
  }

  // =====================================================================
  // Controller: focus movement, on-screen keyboard, button hints
  // =====================================================================
  let padMode = false;
  let padLast = null; // {el, x, y}: where the focus was, so it can be restored after content changes
  let hintBar, osk = null; // osk: {el, input, isCode, shift, keys, preview}

  // Our own button drawings: soft seeds for face buttons, pills for the shoulders.
  const GLYPHS = {};
  const seed = (letter, fill) => ['0 0 28 28', `<path d="M14 1.5 C22 1.5 26.5 7 26.5 14 S22 26.5 14 26.5 1.5 21 1.5 14 6 1.5 14 1.500Z" fill="${fill}"/><text x="14" y="19.5" text-anchor="middle" font-size="16" font-weight="700" fill="#1d1036">${letter}</text>`];
  const pill = (letters) => ['0 0 42 28', `<path d="M10 4 H32 Q40 4 40 13 V18 Q40 25 32 25 H10 Q2 25 2 18 V13 Q2 4 10 4Z" fill="#e8dcf6"/><text x="21" y="20" text-anchor="middle" font-size="15" font-weight="700" fill="#1d1036">${letters}</text>`];
  Object.assign(GLYPHS, {
    A: seed('A', '#63e2c2'), B: seed('B', '#ff8f7d'), X: seed('X', '#a9b8ff'), Y: seed('Y', '#ffc766'),
    LB: pill('LB'), RB: pill('RB'), LT: pill('LT'), RT: pill('RT'), LS: pill('LS'), RS: pill('RS'),
    View: ['0 0 28 28', '<circle cx="14" cy="14" r="12.5" fill="#e8dcf6"/><path d="M8 8.500h8v7H8z M12 12.500h8v7h-8z" fill="#e8dcf6" stroke="#1d1036" stroke-width="2" stroke-linejoin="round"/>'],
    Menu: ['0 0 28 28', '<circle cx="14" cy="14" r="12.5" fill="#e8dcf6"/><path d="M8.5 9.500h11 M8.5 14h11 M8.5 18.500h11" stroke="#1d1036" stroke-width="2.2" stroke-linecap="round"/>'],
    Dpad: ['0 0 28 28', '<path d="M10.5 3 h7 v7.5 H25 v7 h-7.5 V25 h-7 v-7.5 H3 v-7 h7.500Z" fill="#e8dcf6" stroke="#e8dcf6" stroke-width="2" stroke-linejoin="round"/>'],
  });
  for (const [name, dir] of [['Up', 0], ['Right', 90], ['Down', 180], ['Left', 270]]) {
    GLYPHS[name] = ['0 0 28 28', GLYPHS.Dpad[1].replace(/#e8dcf6/g, '#8d7bb0') + `<path d="M14 3 l4 6 h-8Z" fill="#fff" stroke="#fff" stroke-width="1.5" stroke-linejoin="round" transform="rotate(${dir} 14 14)"/>`];
  }
  const glyph = (name) => svg('gw-glyph', ...GLYPHS[name]);

  const PAD_CONTROLS = [
    [['LS'], 'Walk, click to sprint'], [['RS'], 'Look, click to sneak'], [['A'], 'Jump, hold to glide'], [['B'], 'Dodge, or dismount'],
    [['X'], 'Interact'], [['Y'], 'Satchel and crafting'], [['RT'], 'Mine or attack'], [['LT'], 'Use or place'],
    [['LB', 'RB'], 'Choose from your belt'], [['View'], 'Map'], [['Menu'], 'Pause'], [['Up'], 'Bestiary'],
    [['Down'], 'Drop item'], [['Left'], 'Pick the block you face'], [['Right'], 'Chat with friends'],
  ];

  // ----- where the focus may go
  function padScope() {
    if (osk) return osk.el;
    if (chatOpen) return chatBox;
    if (menu) return menuLayer;
    return screenName ? screenLayer : null;
  }

  function padTargets(scope) {
    if (menu && !osk && !chatOpen && menu.name === 'map') return [...scope.querySelectorAll('.gw-map')];
    return [...scope.querySelectorAll('button, input, [data-pad]')].filter((el) => !el.disabled && el.offsetParent !== null);
  }

  function scrollerOf(el, scope) {
    for (let n = el && el.parentElement; n; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
      if (n === scope) break;
    }
    return null;
  }

  // Scrolled out of its own list, so a player cannot see it.
  function isTuckedAway(el, scroller) {
    if (!scroller) return false;
    const r = el.getBoundingClientRect(), s = scroller.getBoundingClientRect(), y = (r.top + r.bottom) / 2;
    return y < s.top || y > s.bottom;
  }

  const middle = (el) => { const r = el.getBoundingClientRect(); return { el, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; };

  let ringed = null; // wears the focus ring; a class, because :focus fails while the window is inactive
  function setRing(el) {
    if (ringed === el) return;
    if (ringed) ringed.classList.remove('gw-ring');
    ringed = el;
    if (el) el.classList.add('gw-ring');
  }

  function padFocus(el) {
    if (!el) return;
    el.focus({ preventScroll: true });
    setRing(el);
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const scope = padScope();
    padLast = Object.assign(middle(el), { scope, panel: scope && scope.firstElementChild });
    const r = el.getBoundingClientRect();
    if (Inv.cursor) moveGhost(r.right + 2, r.bottom - 6); // carried stack rides beside the focused slot
  }

  function firstTarget(scope, targets) {
    const want = osk ? '.gw-osk-key' : menu && !chatOpen
      ? { inventory: '.gw-grid .gw-slot', chest: '.gw-grid .gw-slot', shop: '.gw-shop-page button', bestiary: '.gw-card' }[menu.name]
      : '.gw-btn-main';
    return (want && targets.find((el) => el.matches(want))) || targets[0] || null;
  }

  // The focused element, or the best stand-in if it has vanished.
  function padCurrent(scope) {
    const now = document.activeElement;
    const targets = padTargets(scope);
    if (targets.includes(now)) return now;
    let el = null;
    if (padLast && padLast.scope === scope && padLast.panel === scope.firstElementChild) {
      if (targets.includes(padLast.el)) el = padLast.el;
      else if (targets.length) {
        const away = (t) => { const m = middle(t); return Math.hypot(m.x - padLast.x, m.y - padLast.y); };
        el = targets.reduce((best, t) => (away(t) < away(best) ? t : best));
      }
    }
    el = el || firstTarget(scope, targets);
    padFocus(el);
    return el;
  }

  function padMove(scope, dir) {
    let from = padCurrent(scope);
    if (!from) { padScroll(scope, dir === 'up' ? -90 : dir === 'down' ? 90 : 0); return; }
    if (from.type === 'range' && (dir === 'left' || dir === 'right')) {
      const before = from.value;
      if (dir === 'left') from.stepDown(); else from.stepUp();
      if (from.value !== before) {
        from.dispatchEvent(new Event('input', { bubbles: true }));
        from.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }
    const targets = padTargets(scope), home = scrollerOf(from, scope);
    if (isTuckedAway(from, home)) { // the stick scrolled past it: pick up from what is on screen
      const seen = targets.filter((el) => scrollerOf(el, scope) === home && !isTuckedAway(el, home));
      if (seen.length) { padFocus(dir === 'up' ? seen[seen.length - 1] : seen[0]); return; }
    }
    const a = from.getBoundingClientRect();
    const flat = dir === 'left' || dir === 'right', sign = dir === 'right' || dir === 'down' ? 1 : -1;
    let best = null, bestScore = Infinity;
    for (const el of targets) {
      if (el === from) continue;
      const own = scrollerOf(el, scope);
      if (own !== home && isTuckedAway(el, own)) continue;
      const b = el.getBoundingClientRect();
      const [a0, a1, b0, b1] = flat ? [a.left, a.right, b.left, b.right] : [a.top, a.bottom, b.top, b.bottom];
      const [c0, c1, d0, d1] = flat ? [a.top, a.bottom, b.top, b.bottom] : [a.left, a.right, b.left, b.right];
      const ahead = sign > 0 ? b0 - a1 : a0 - b1;
      if (ahead < -Math.min(a1 - a0, b1 - b0) * 0.4) continue; // not really in that direction
      const aside = Math.max(0, d0 - c1, c0 - d1);
      if (flat && aside > 60) continue; // left and right stay roughly on the same row
      const score = Math.max(0, ahead) + aside * 2.5 + Math.abs((c0 + c1) - (d0 + d1)) * 0.06;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (best) {
      padFocus(best);
      if (GW.Audio) GW.Audio.sfx('ui', { vol: 0.3, pitch: 1.4 });
    } else if (!flat) padScroll(scope, sign * 90); // nothing further: show the rest of the text
  }

  function padScroll(scope, px) {
    if (!px) return;
    if (menu && !chatOpen && menu.pan) { menu.pan(0, px); return; }
    let el = scrollerOf(document.activeElement, scope);
    if (!el || !scope.contains(el)) {
      el = [scope, ...scope.querySelectorAll('*')].find((n) => n.scrollHeight > n.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(n).overflowY));
    }
    if (el) el.scrollTop += px;
  }

  function pad(action, value) {
    const scope = padScope();
    if (!scope) return false;
    if (action === 'back') return padBack();
    if (action === 'scroll') { padScroll(scope, Number(value) || 0); return true; }
    const onMap = !osk && !chatOpen && menu && menu.name === 'map' && menu.pan;
    if (onMap && action !== 'tabPrev' && action !== 'tabNext') {
      padCurrent(scope);
      const step = { left: [-45, 0], right: [45, 0], up: [0, -45], down: [0, 45] }[action];
      if (step) menu.pan(...step);
      else if (action === 'accept') menu.recentre();
      else if (action === 'alt') menu.zoom(-1);
      else if (action === 'quick') menu.zoom(1);
      return true;
    }
    if (action === 'up' || action === 'down' || action === 'left' || action === 'right') { padMove(scope, action); return true; }
    if (action === 'tabPrev' || action === 'tabNext') { padTab(action === 'tabNext' ? 1 : -1); return true; }

    if (osk && action === 'alt') { oskErase(); return true; }
    if (osk && action === 'quick') { oskType(' '); return true; }
    const el = padCurrent(scope);
    if (!el) return true;
    const slot = slotViews.find((v) => v.el === el);
    if (action === 'accept') {
      if (el.matches('input[type=text], input[type=search]')) openOsk(el);
      else if (el.tagName === 'BUTTON') el.click();
    } else if (action === 'alt' && slot) {
      if (Inv.cursor) putDown(slot, 1); else pickUp(slot, true);
      afterMove();
    } else if (action === 'quick' && (slot || el.classList.contains('gw-recipe'))) {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
    }
    const after = padScope();
    if (after) {
      const at = padCurrent(after);
      if (at === el) padFocus(el); // keeps the carried stack beside its slot
      if (slot && at === el) slot.describe();
    }
    return true;
  }

  function padBack() {
    if (osk) {
      const wasChat = chatOpen;
      closeOsk();
      if (!wasChat) return true;
    }
    if (chatOpen) {
      closeChat();
      if (GW.game && GW.game.resume) GW.game.resume();
      return true;
    }
    if (menu) {
      if (!Inv.cursor) return false;
      returnCursor(); // first B puts the carried stack away
      refreshSlots();
      return true;
    }
    if (screenView === 'main') return false;
    viewScreen('main');
    return true;
  }

  function padTab(by) {
    if (osk) { if (!osk.isCode) setShift(!osk.shift); return; }
    if (chatOpen || !menu) return;
    if (menu.name === 'chest') { // hop between the chest and the satchel
      const grids = [...menuLayer.querySelectorAll('.gw-grid')];
      const at = grids.findIndex((g) => g.contains(document.activeElement));
      padFocus(grids[(at + by + grids.length) % grids.length].querySelector('.gw-slot'));
      return;
    }
    const tabs = [...menuLayer.querySelectorAll(menu.name === 'shop' ? '.gw-shop-head .gw-chip' : '.gw-tab')];
    const at = tabs.findIndex((t) => t.getAttribute('aria-current') || t.getAttribute('aria-pressed') === 'true');
    const next = tabs[(at + by + tabs.length) % tabs.length];
    padLast = null;
    next.click();
    const scope = padScope();
    if (scope) padFocus(firstTarget(scope, padTargets(scope)));
  }

  // ----- on-screen keyboard
  const CODE_ROWS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ', '23456789']; // no lookalikes: codes never use I, O, 0 or 1
  const TEXT_ROWS = ['1234567890', 'qwertyuiop', "asdfghjkl'", 'zxcvbnm,.?', '!-:()&+/#@'];

  function openOsk(input) {
    closeOsk();
    const isCode = input.id === 'gw-code';
    const preview = h('p', { class: 'gw-osk-text' });
    const key = (label, run, className) => h('button', { type: 'button', class: 'gw-osk-key ' + (className || ''), text: label, onclick: run });
    const letters = [];
    const rows = (isCode ? CODE_ROWS : TEXT_ROWS).map((row) => h('div', { class: 'gw-osk-row' }, [...row].map((c) => {
      const k = key(c, () => oskType(osk.shift ? c.toUpperCase() : c));
      if (/[a-z]/.test(c)) letters.push([k, c]);
      return k;
    })));
    const shift = isCode ? null : key('Shift', () => setShift(!osk.shift), 'gw-osk-wide');
    const last = h('div', { class: 'gw-osk-row' }, shift, isCode ? null : key('Space', () => oskType(' '), 'gw-osk-space'),
      key('Delete', oskErase, 'gw-osk-wide'), key(input === chatInput ? 'Send' : 'Done', oskDone, 'gw-osk-wide gw-osk-done'));
    const title = input.getAttribute('aria-label') || (input.labels && input.labels[0] && input.labels[0].textContent) || 'Type';
    const el = h('div', { class: 'gw-osk', role: 'dialog', 'aria-label': 'On-screen keyboard' }, h('p', { class: 'gw-osk-title', text: title }), preview, rows, last);
    osk = { el, input, isCode, shift: false, letters, preview, shiftKey: shift };
    root.insertBefore(el, hintBar);
    showOskText();
    padFocus(el.querySelector('.gw-osk-row:nth-of-type(2) button') || el.querySelector('button'));
  }

  function setShift(on) {
    osk.shift = on;
    for (const [k, c] of osk.letters) k.textContent = on ? c.toUpperCase() : c;
    if (osk.shiftKey) osk.shiftKey.setAttribute('aria-pressed', String(on));
  }
  function showOskText() {
    osk.preview.replaceChildren(osk.input.value, h('i'));
    osk.preview.scrollLeft = osk.preview.scrollWidth;
  }
  function oskSet(value) {
    const max = osk.isCode ? CODE_LENGTH : osk.input.maxLength;
    osk.input.value = max > 0 ? value.slice(0, max) : value;
    osk.input.dispatchEvent(new Event('input', { bubbles: true }));
    showOskText();
  }
  function oskType(c) {
    if (osk.isCode && c === ' ') return;
    oskSet(osk.input.value + c);
    if (osk.shift) setShift(false);
  }
  function oskErase() { oskSet([...osk.input.value].slice(0, -1).join('')); }
  function oskDone() {
    if (chatOpen) { finishChat(true); return; }
    const { input, isCode } = osk;
    closeOsk();
    // A finished code goes straight on to the Join button.
    if (isCode && input.value.length === CODE_LENGTH) padFocus(input.form.querySelector('button[type=submit]'));
  }
  function closeOsk() {
    if (!osk) return;
    const { el, input } = osk;
    osk = null;
    el.remove();
    if (!input.isConnected) return;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    if (input.offsetParent !== null) padFocus(input);
  }

  // ----- pad mode: focus ring, hints, hidden mouse
  function setPadMode(on) {
    on = !!on;
    if (!root || padMode === on) return;
    padMode = on;
    root.classList.toggle('is-pad', on);
    document.documentElement.classList.toggle('gw-no-mouse', on);
    hideTip();
    hintBar._sig = '';
    if (on) padWatch(); else { hintBar.hidden = true; setRing(null); }
  }

  function hintsFor() {
    if (osk) return [['A', 'Type'], ['X', 'Delete'], !osk.isCode && ['Y', 'Space'], !osk.isCode && ['LB', 'Shift'], ['B', chatOpen ? 'Cancel' : 'Done']];
    if (chatOpen) return [['A', 'Keyboard'], ['B', 'Close']];
    const now = document.activeElement;
    if (menu) {
      const tabs = menu.name === 'chest' ? ['LB RB', 'Chest or satchel'] : ['LB RB', 'Switch tab'];
      if (menu.name === 'map') return [['Dpad', 'Move'], ['A', 'Find me'], ['X', 'Closer'], ['Y', 'Farther'], tabs, ['B', 'Close']];
      if (now && now.classList.contains('gw-slot')) {
        return Inv.cursor ? [['A', 'Put down'], ['X', 'Place one'], tabs, ['B', 'Put away']]
          : [['A', 'Pick up or wear'], ['X', 'Take half'], ['Y', 'Move stack'], tabs, ['B', 'Close']];
      }
      if (now && now.classList.contains('gw-recipe')) return [['A', 'Craft'], ['Y', 'Craft many'], tabs, ['B', 'Close']];
      if (menu.name === 'bestiary') return [['RS', 'Scroll'], tabs, ['B', 'Close']];
      return [['A', 'Choose'], ['RS', 'Scroll'], tabs, ['B', 'Close']];
    }
    const slide = now && now.type === 'range' && ['Dpad', 'Adjust'];
    const canLeave = screenView !== 'main' || screenName === 'pause';
    return [slide || ['A', now && now.tagName === 'INPUT' ? 'Keyboard' : 'Choose'], screenView === 'help' && ['RS', 'Scroll'], canLeave && ['B', screenView === 'main' ? 'Resume' : 'Back']];
  }

  // Runs only while a controller is in use: rescues lost focus and keeps the hints right.
  function padWatch() {
    if (!padMode) return;
    requestAnimationFrame(padWatch);
    const scope = padScope();
    if (!scope) { hintBar.hidden = true; padLast = null; setRing(null); return; }
    const el = padCurrent(scope);
    if (el) padLast = Object.assign(middle(el), { scope, panel: scope.firstElementChild });
    setRing(el);
    const hints = hintsFor().filter(Boolean);
    const sig = hints.join('|');
    if (hintBar._sig !== sig) {
      hintBar._sig = sig;
      hintBar.replaceChildren(...hints.map(([keys, what]) => h('span', {}, keys.split(' ').map(glyph), what)));
    }
    hintBar.hidden = false;
  }

  // =====================================================================
  // Public interface
  // =====================================================================
  function init(rootEl) {
    if (root) return;
    root = rootEl;
    root.classList.add('gw-ui');
    toastBox = h('div', { class: 'gw-toasts', role: 'status', 'aria-live': 'polite' });
    screenLayer = h('div', { class: 'gw-screen', hidden: true });
    menuLayer = h('div', { class: 'gw-menu', hidden: true });
    tip = h('div', { class: 'gw-tip', role: 'tooltip', hidden: true });
    ghostIcon = icon(null);
    ghostCount = h('span', { class: 'gw-count' });
    ghost = h('div', { class: 'gw-ghost', hidden: true }, ghostIcon, ghostCount);
    hintBar = h('div', { class: 'gw-hints', 'aria-hidden': 'true', hidden: true });
    root.append(buildHud(), menuLayer, screenLayer, toastBox, hintBar, tip, ghost);

    root.addEventListener('contextmenu', (e) => e.preventDefault());
    menuLayer.addEventListener('pointerdown', (e) => { // carrying something, clicked outside the book
      if (e.target !== menuLayer || !Inv.cursor) return;
      const c = Inv.cursor;
      const n = e.button === 2 ? 1 : c.n;
      throwStack({ key: c.key, n });
      c.n -= n;
      if (c.n <= 0) Inv.cursor = null;
      drawGhost();
    });
    window.addEventListener('pointermove', (e) => { if (Inv.cursor) moveGhost(e.clientX, e.clientY); });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown, true); // capture: ahead of the game's own keys
    window.addEventListener('keydown', onMenuKey);
    window.addEventListener('hashchange', () => { // an invitation opened in a tab already showing the title
      if (screenName !== 'title' || attempt.busy || !net() || !/^#join-/i.test(location.hash)) return;
      joinCode = codeFrom(location.hash);
      hashUsed = true;
      viewScreen('together');
    });
  }

  GW.UI = {
    init, update, open, show, toast, pickup, damageFlash, damageNumber, prompt, mining, setObjective,
    staminaFlash, furnaceAt: () => (menu && menu.oven ? menu.data.at : [NaN, NaN, NaN]), lesson, nameTags, chat, openChat, pad, setPadMode,
    close() { closeMenu(); closeChat(); },
    isOpen: () => !!menu || chatOpen,
    controls: CONTROLS, // edit these rows if the real keys differ
  };
})();
