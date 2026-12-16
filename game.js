/* Retro Racer by PewPlay — original PewPlay game, revised.
 * Mechanics kept from the original: pseudo-3D segment road with curves and
 * hills, striped sunset / desert / neon-night themes, palm trees and signs,
 * auto-accelerating car, traffic and roadside crashes, checkpoint gates
 * every 900 segments adding 32 s, same physics constants, slug/title and
 * old save keys (best/played/muted under "retro-racer:").
 * Zero-bar sunset HUD: mode top-left, big time/position + speed board
 * top-centre (duel progress integrated), red fullscreen + pause/sound
 * top-right, mini ping bottom-left online only, floating steer joystick
 * + BRAKE on touch (ghost at rest). No bars, no chips, no pills.
 * Added: common pp-start/pp-panel shell, light/dark themes, fixed-step
 * physics (120/s), seeded traffic (same for both racers) and the 1v1 duel
 * the owner asked for: vs Computer (Easy/Normal/Hard), 2 players split
 * screen, Online. A duel is a 36 km ghost race to the second gate on the
 * same road with the same traffic; racers do not collide with each other.
 *
 * Online is real time and follows the latency rule (multiplayer/README.md):
 * each driver simulates their own car locally at a fixed step, so steering
 * moves the car in the same frame as the input — no fixed-constant chase
 * anywhere (the old steering ease is gone). pewplay-net.js streams each
 * car (60/s direct, 30/s relay) with the true message age; the rival car
 * is drawn extrapolated by velocity x age (cap 100 ms), never interpolated
 * towards a stale position. The host arbitrates the finish from both
 * drivers' race times. Probes p0/p1/ball report car positions in segments
 * on both screens for lag-test.cjs; there is no pointer-follow piece, so
 * no meScreen probe (steering is keys/buttons, measured in tests as
 * input -> lateral move in the same frame).
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  function rng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /* tiny colour helpers (the old art.js is gone; drawing lives here) */
  function rgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  function shade(hex, k) {
    var c = rgb(hex), t = k >= 0 ? 255 : 0, a = Math.abs(k);
    return 'rgb(' + c.map(function (v) { return Math.round(v + (t - v) * a); }).join(',') + ')';
  }
  function alpha(hex, a) { var c = rgb(hex); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
  function glow(ctx, x, y, r, color, a) {
    if (r <= 0) return;
    var g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, alpha(color, a)); g.addColorStop(1, alpha(color, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  }

  var SEG = 200, ROADW = 2000, RUMBLE = 3, LANES = 3, FOV = 100, CAMH = 1000, DRAW = 220;
  var MAXV = SEG * 60, ACCEL = MAXV / 5, BRAKE = -MAXV, DECEL = -MAXV / 5;
  var OFF_DECEL = -MAXV / 2, OFF_LIMIT = MAXV / 4, CENTRIF = 0.3;
  var CP_EVERY = 900, START_TIME = 40, CP_BONUS = 32;
  var FINISH_SEG = CP_EVERY * 2;               // duel: 1800 segments = 36.0 km
  var STEP = 1 / 120;                          // fixed physics step
  var THEMES = [
    { name: 'Sunset Coast', sky: ['#2a1040', '#8a2a7a', '#ff6a5a', '#ffc070'], sun: true, grass: ['#3a8a4a', '#348044'], rumble: ['#e8e8e8', '#c83a3a'], road: ['#6a6a72', '#646470'], hills: '#5a2a6a', hills2: '#3a1a4a', side: ['palm', 'palm', 'sign', 'bush'] },
    { name: 'Desert Highway', sky: ['#3a5ab0', '#7aa8e0', '#f2c890', '#f8e0b0'], sun: false, grass: ['#d8a860', '#cc9c56'], rumble: ['#f2f2f2', '#d84a2a'], road: ['#787068', '#726a62'], hills: '#b8603a', hills2: '#8a4a2a', side: ['cactus', 'rock', 'cactus', 'sign'] },
    { name: 'Neon Night', sky: ['#05040f', '#120a30', '#2a1050', '#4a1a6a'], sun: false, grass: ['#14142a', '#101024'], rumble: ['#ff3aa0', '#30e0ff'], road: ['#2a2a34', '#26262f'], hills: '#1a1040', hills2: '#0c0828', side: ['lamp', 'tower', 'lamp', 'sign'], night: true }
  ];
  var TRAFFIC_COLS = ['#2a6ad8', '#e8c22a', '#30b070', '#e8e8f0', '#8a3ad8', '#e87a2a'];
  var CPU = [
    { top: 0.78, decide: 0.30, noise: 0.38, mistake: 0.16, look: 10 },
    { top: 0.88, decide: 0.19, noise: 0.19, mistake: 0.07, look: 14 },
    { top: 0.97, decide: 0.11, noise: 0.08, mistake: 0.02, look: 18 }
  ];

  /* ---------- storage (old keys, same formats) ---------- */
  var store = {
    get: function (k, fb) {
      try { var v = localStorage.getItem('retro-racer:' + k); return v === null ? fb : JSON.parse(v); }
      catch (e) { return fb; }
    },
    set: function (k, v) { try { localStorage.setItem('retro-racer:' + k, JSON.stringify(v)); } catch (e) {} }
  };
  var level = clamp(store.get('level', 1) | 0, 0, 2);
  var muted = !!store.get('muted', false);
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* ---------- audio: WebAudio from code ---------- */
  var AC = null, engine = null;
  function audio() {
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      return AC;
    } catch (e) { return null; }
  }
  function beep(freq, dur, type, vol, slide) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    try {
      var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
      o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
      g.gain.setValueAtTime(vol || 0.05, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
    } catch (e) {}
  }
  function noiseBurst(dur, vol, freq) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    try {
      var n = Math.floor(ac.sampleRate * dur), buf = ac.createBuffer(1, n, ac.sampleRate);
      var d = buf.getChannelData(0);
      for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = ac.createBufferSource(); src.buffer = buf;
      var f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq || 500;
      var g = ac.createGain(); g.gain.value = vol || 0.15;
      src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
    } catch (e) {}
  }
  function sndCrash() { noiseBurst(0.32, 0.16, 450); beep(120, 0.2, 'square', 0.06); }
  function sndCheckpoint() { beep(784, 0.14, 'triangle', 0.06); setTimeout(function () { beep(1047, 0.2, 'triangle', 0.06); }, 110); }
  function sndCount(go) { beep(go ? 1047 : 523, go ? 0.22 : 0.1, 'triangle', 0.06); }
  function sndFinish(win) {
    var notes = win ? [659, 784, 1047] : [392, 330, 262];
    notes.forEach(function (f, i) { setTimeout(function () { beep(f, 0.22, 'triangle', 0.06); }, i * 140); });
  }
  function engineStart() {
    if (muted || engine) return;
    var ac = audio(); if (!ac) return;
    try {
      var o = ac.createOscillator(), g = ac.createGain(), f = ac.createBiquadFilter();
      o.type = 'sawtooth'; o.frequency.value = 55;
      f.type = 'lowpass'; f.frequency.value = 420;
      g.gain.value = 0.012;
      o.connect(f); f.connect(g); g.connect(ac.destination); o.start();
      engine = { o: o, g: g };
    } catch (e) {}
  }
  function engineStop() {
    if (!engine) return;
    try { engine.o.stop(); } catch (e) {}
    engine = null;
  }
  function engineUpdate(ratio) {
    if (engine) { try { engine.o.frequency.value = 55 + ratio * 135; } catch (e) {} }
  }

  /* ---------- road (original build, seeded scenery) ---------- */
  var road = [];
  function buildRoad() {
    road = [];
    var lastY = function () { return road.length ? road[road.length - 1].p2.y : 0; };
    var add = function (curve, y) {
      var n = road.length;
      road.push({ i: n, p1: { z: n * SEG, y: lastY() }, p2: { z: (n + 1) * SEG, y: y }, curve: curve, sprites: [] });
    };
    var ease = function (a, b, t) { return a + (b - a) * ((-Math.cos(t * Math.PI) / 2) + 0.5); };
    var section = function (enter, hold, leave, curve, hill) {
      var y0 = lastY(), y1 = y0 + hill * SEG, tot = enter + hold + leave, n;
      for (n = 0; n < enter; n++) add(ease(0, curve, n / enter), ease(y0, y1, n / tot));
      for (n = 0; n < hold; n++) add(curve, ease(y0, y1, (enter + n) / tot));
      for (n = 0; n < leave; n++) add(ease(curve, 0, n / leave), ease(y0, y1, (enter + hold + n) / tot));
    };
    var r = rng(1234);
    section(30, 30, 30, 0, 0);
    while (road.length < 9000) {
      var L = [25, 50, 80][Math.floor(r() * 3)];
      var c = (r() < 0.5 ? -1 : 1) * [0, 2, 4, 6][Math.floor(r() * 4)];
      var h = [-40, -20, 0, 0, 20, 40][Math.floor(r() * 6)];
      section(L, L, L, c, h);
    }
    var n, th, kind;
    for (n = 20; n < road.length; n += 4 + Math.floor(r() * 5)) {
      th = THEMES[Math.floor(n / CP_EVERY) % THEMES.length];
      kind = th.side[Math.floor(r() * th.side.length)];
      road[n].sprites.push({ kind: kind, off: (r() < 0.5 ? -1 : 1) * (1.3 + r() * 1.6), seed: r() });
    }
    for (n = CP_EVERY; n < road.length; n += CP_EVERY) {
      road[n].sprites.push({ kind: 'gate', off: 0, seed: 0 });
    }
  }
  function findSeg(z) { return road[Math.floor(z / SEG) % road.length]; }

  /* ---------- racers ---------- */
  function makeTraffic(seed) {
    var r = rng(seed), cars = [], k;
    for (k = 0; k < 120; k++) {
      cars.push({
        z: (40 + k * 70 + r() * 40) * SEG,
        off: [-0.66, 0, 0.66][Math.floor(r() * 3)] + (r() * 0.2 - 0.1),
        speed: MAXV * (0.28 + r() * 0.27),
        col: TRAFFIC_COLS[Math.floor(r() * TRAFFIC_COLS.length)],
        kind: r() < 0.2 ? 'truck' : 'car'
      });
    }
    return cars;
  }
  function makeRacer(name, color, glyph, seed, audible) {
    return {
      name: name, color: color, glyph: glyph, audible: !!audible,
      pos: 0, x: 0, speed: 0, steer: 0, vx: 0,
      input: { l: false, r: false, down: false, up: true },
      cars: makeTraffic(seed), cp: 1, time: START_TIME, dist: 0,
      crashes: 0, crashTraffic: 0, crashSide: 0, shake: 0, msg: '', msgT: 0, curveAcc: 0,
      finished: false, finishT: 0, cpuT: 0, cpuTarget: 0, cpuBrake: false, cpuRnd: rng(seed ^ 0x9e37)
    };
  }

  var mode = null;            // 'solo' | 'cpu' | 'duo' | 'online'
  var phase = 'menu';         // 'wait' | 'count' | 'run' | 'over'
  var racers = [], raceT = 0, countT = 0, acc = 0, paused = false, frozen = false;
  var raceSeed = 1, rid = 0, lastPos = 0, assist = false;
  var particles = [];

  function themeOf(r) {
    var idx = mode === 'solo' ? (r.cp - 1) : Math.floor(r.pos / SEG / CP_EVERY);
    return THEMES[((idx % THEMES.length) + THEMES.length) % THEMES.length];
  }
  function kmOf(pos) { return pos / SEG / 50; }

  /* CPU driver: reads the curve ahead, picks a gap in the traffic,
   * makes level-sized mistakes. Drives through the same input flags. */
  function cpuDrive(r, dt, lvl, topOverride) {
    var p = CPU[lvl];
    r.cpuT -= dt;
    if (r.cpuT <= 0) {
      r.cpuT = p.decide;
      var ahead = findSeg(r.pos + SEG * 10);
      var curveTarget = clamp(-ahead.curve * 0.14, -0.75, 0.75);
      /* score the three lanes: traffic ahead, roadside, curve, distance */
      var lanes = [-0.66, 0, 0.66], best = curveTarget, bestScore = -1e9, brake = false;
      var li, i, c, dz, segN;
      for (li = 0; li < lanes.length; li++) {
        var lane = lanes[li], score = -Math.abs(lane - curveTarget) * 1.2 - Math.abs(lane - r.x) * 0.8;
        for (i = 0; i < r.cars.length; i++) {
          c = r.cars[i]; dz = c.z - r.pos;
          if (dz > 0 && dz < SEG * p.look && Math.abs(c.off - lane) < 0.5) {
            score -= (1 - dz / (SEG * p.look)) * 6;
          }
        }
        for (segN = 4; segN < 16; segN += 4) {
          var sg = findSeg(r.pos + SEG * segN);
          for (i = 0; i < sg.sprites.length; i++) {
            var sp = sg.sprites[i];
            if (sp.kind !== 'gate' && Math.abs(sp.off - lane) < 0.45) score -= 1.5;
          }
        }
        if (score > bestScore) { bestScore = score; best = lane; }
      }
      var target = best;
      for (i = 0; i < r.cars.length; i++) {
        c = r.cars[i]; dz = c.z - r.pos;
        if (dz > 0 && dz < SEG * 7 && Math.abs(c.off - r.x) < 0.45 &&
            r.speed > c.speed * 1.15 && Math.abs(target - r.x) > dz / SEG * 0.09) {
          brake = true; break;
        }
      }
      if (r.cpuRnd() < p.mistake) target = clamp(target + (r.cpuRnd() < 0.5 ? -0.9 : 0.9), -1.15, 1.15);
      target += (r.cpuRnd() * 2 - 1) * p.noise;
      r.cpuTarget = clamp(target, -1.2, 1.2);
      r.cpuBrake = brake;
    }
    var top = MAXV * (topOverride || p.top);
    r.input.l = r.x > r.cpuTarget + 0.05;
    r.input.r = r.x < r.cpuTarget - 0.05;
    r.input.down = r.cpuBrake;
    r.input.up = !r.cpuBrake && r.speed < top;
  }

  /* One fixed physics step for one racer (original constants).
   * Steering applies in full in the step the input is read: no ease. */
  function stepRacer(r, dt, solo) {
    var seg = findSeg(r.pos), ratio = r.speed / MAXV;
    r.msgT = Math.max(0, r.msgT - dt);
    r.shake = Math.max(0, r.shake - dt);
    var dx = dt * 2 * ratio;
    r.steer = r.input.l ? -1 : r.input.r ? 1 : 0;
    var oldX = r.x;
    r.x += r.steer * dx;
    r.x -= dx * ratio * seg.curve * CENTRIF;
    r.vx = dt > 0 ? (r.x - oldX) / dt : 0;
    if (r.input.down) r.speed += BRAKE * dt;
    else if (r.input.up) r.speed += ACCEL * dt;
    else r.speed += DECEL * dt;
    if ((r.x < -1 || r.x > 1) && r.speed > OFF_LIMIT) {
      r.speed += OFF_DECEL * dt; r.shake = Math.max(r.shake, 0.05);
      if (r.audible && !reduced && Math.random() < 0.3) burst(r);
    }
    var i, sp, c, dz;
    for (i = 0; i < seg.sprites.length; i++) {
      sp = seg.sprites[i];
      if (sp.kind === 'gate') continue;
      if (Math.abs(r.x - sp.off) < 0.35 && r.speed > MAXV * 0.15) {
        r.speed = MAXV / 6;
        r.x = sp.off + (r.x < sp.off ? -0.35 : 0.35) * 1.05;
        r.shake = 0.4; r.crashes++; r.crashSide++;
        if (r.audible) { sndCrash(); burst(r); }
      }
    }
    for (i = 0; i < r.cars.length; i++) {
      c = r.cars[i];
      c.z += c.speed * dt;
      if (c.z >= road.length * SEG) c.z -= road.length * SEG;
      dz = c.z - r.pos;
      if (dz > 0 && dz < SEG * 1.1 && Math.abs(c.off - r.x) < 0.42 && r.speed > c.speed) {
        r.speed = c.speed * 0.6;
        r.pos = c.z - SEG * 1.15;
        r.shake = 0.5; r.crashes++; r.crashTraffic++;
        if (r.audible) { sndCrash(); burst(r); }
      }
    }
    r.x = clamp(r.x, -3, 3);
    r.speed = clamp(r.speed, 0, MAXV);
    r.pos += r.speed * dt;
    r.dist += r.speed * dt;
    r.curveAcc += seg.curve * (r.speed / MAXV) * dt * 36;
    var segN = Math.floor(r.pos / SEG);
    if (solo) {
      if (segN >= r.cp * CP_EVERY) {
        r.cp++; r.time += CP_BONUS;
        r.msg = 'CHECKPOINT +' + CP_BONUS + 's'; r.msgT = 2;
        if (r.audible) { sndCheckpoint(); announce('Checkpoint! ' + CP_BONUS + ' seconds added.'); }
      }
      r.time -= dt;
    } else {
      if (r.cp === 1 && segN >= CP_EVERY) {
        r.cp = 2; r.msg = 'HALFWAY!'; r.msgT = 1.6;
        if (r.audible) { sndCheckpoint(); announce('Halfway.'); }
      }
      if (!r.finished && segN >= FINISH_SEG) {
        r.finished = true; r.finishT = raceT;
        r.msg = 'FINISH!'; r.msgT = 2;
      }
    }
  }
  function burst(r) {
    if (reduced) return;
    for (var i = 0; i < 10; i++) {
      particles.push({
        x: 0.5 + (Math.random() - 0.5) * 0.12, y: 0.92,
        vx: (Math.random() - 0.5) * 0.35, vy: -Math.random() * 0.35,
        t: 0, col: themeOf(r).grass[0]
      });
    }
    if (particles.length > 90) particles.splice(0, particles.length - 90);
  }

  /* ---------- race flow ---------- */
  function announce(text) { var el = $('live'); if (el) el.textContent = text; }
  function names() {
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    if (mode === 'cpu') return ['You', 'Computer'];
    if (mode === 'online') return ['You', 'Rival'];
    return ['You'];
  }
  function setupRacers(seed) {
    raceSeed = seed; raceT = 0; acc = 0; lastPos = 0; particles = [];
    var nm = names();
    if (mode === 'solo') racers = [makeRacer(nm[0], '#e83a3a', '\u25CF', seed, true)];
    else if (mode === 'online') racers = [makeRacer(nm[0], '#e83a3a', '\u25CF', seed, true)];
    else racers = [
      makeRacer(nm[0], '#e83a3a', '\u25CF', seed, true),
      makeRacer(nm[1], '#2a9ad8', '\u25A0', seed, mode === 'duo')
    ];
  }
  function beginCountdown(ms) {
    phase = 'count'; countT = ms; acc = 0;
    racers.forEach(function (r) { r.msg = ''; r.msgT = 0; });
    sndCount(false);
  }
  function startRace(m, seed) {
    mode = m; paused = false; frozen = false; assist = false;
    if (!road.length) buildRoad();
    setupRacers(seed || (Math.floor(Math.random() * 1e9) + 1));
    showStage();
    beginCountdown(2400);
    engineStart();
    updateHud();
  }
  function gapText(me, otherPos) {
    var m = Math.round((me.pos - otherPos) / SEG * 20);
    if (m === 0) return 'side by side';
    return (m > 0 ? '+' : '') + m + ' m';
  }
  function rivalPos() {
    if (mode === 'online') return peerView().pos;
    return racers[1] ? racers[1].pos : racers[0].pos;
  }
  function finishSolo() {
    phase = 'over'; engineStop();
    var r = racers[0];
    var km = Math.round(kmOf(r.dist) * 10) / 10;
    var best = store.get('best', 0), rec = km > best;
    if (rec) store.set('best', km);
    sndFinish(rec);
    announce('Time up. ' + km.toFixed(1) + ' kilometres.');
    showOverlay('Checkpoint run',
      rec && best > 0 ? 'New distance record!' : 'Time up!',
      km.toFixed(1) + ' km driven · ' + (r.cp - 1) + ' checkpoints · ' + r.crashes + ' crashes' +
      (best > 0 ? ' · best ' + Math.max(best, km).toFixed(1) + ' km' : ''),
      'Drive again', function () { hideOverlay(); startRace('solo'); });
    updateRecord();
  }
  function finishDuel(winner, t0, t1) {
    phase = 'over'; engineStop();
    var nm = names();
    var title, text;
    var fmt = function (t) { return t > 0 ? t.toFixed(1) + ' s' : '—'; };
    if (winner < 0) { title = 'Dead heat!'; text = 'Both cars crossed together in ' + fmt(t0) + '.'; }
    else {
      title = nm[winner] === 'You' ? 'You win the race!' : nm[winner] + ' wins the race';
      text = nm[0] + ' ' + fmt(t0) + ' · ' + nm[1] + ' ' + fmt(t1) +
        ' · crashes ' + racers[0].crashes + (racers[1] ? '–' + racers[1].crashes : '');
    }
    if (mode === 'cpu') {
      var duels = store.get('duels', { w: 0, g: 0 });
      duels.g++; if (winner === 0) duels.w++;
      store.set('duels', duels);
      if (winner === 0) {
        var br = store.get('bestRace', 0);
        if (!br || t0 < br) store.set('bestRace', Math.round(t0 * 10) / 10);
      }
    }
    if (mode === 'online' && winner === 0) store.set('onlineWins', store.get('onlineWins', 0) + 1);
    sndFinish(nm[winner] === 'You');
    announce(title + ' ' + text);
    if (mode === 'online') {
      againMe = againPeer = false;
      showOverlay('Online race', title, text, 'Rematch', function () {
        againMe = true;
        ovPrimary.textContent = 'Waiting for rival…';
        if (net) net.event('again', { k: 'again' });
        if (room && room.isHost && againPeer) hostRematch();
      });
    } else {
      showOverlay(mode === 'duo' ? '2 players' : 'vs Computer', title, text, 'Race again', function () {
        hideOverlay(); startRace(mode);
      });
    }
    updateRecord();
  }
  function checkDuelEnd() {
    if (mode === 'cpu' || mode === 'duo') {
      var a = racers[0], b = racers[1];
      if (a.finished || b.finished) {
        /* let the other car finish too if it is close, for a fair time */
        var other = a.finished ? b : a;
        if (!(a.finished && b.finished) &&
            FINISH_SEG - other.pos / SEG < 180 &&
            raceT - Math.min(a.finished ? a.finishT : 1e9, b.finished ? b.finishT : 1e9) < 3) return;
        var w = a.finished && b.finished
          ? (Math.abs(a.finishT - b.finishT) < 0.05 ? -1 : a.finishT < b.finishT ? 0 : 1)
          : a.finished ? 0 : 1;
        finishDuel(w, a.finishT, b.finishT);
      }
    }
  }

  /* ---------- online ---------- */
  var room = null, net = null;
  var againMe = false, againPeer = false, waitShown = false;
  var peer = null;              // last rival state + when it was made
  var finMine = 0, finPeer = 0, finFirstAt = 0, resultSent = false;
  function peerView() {
    /* rival extrapolated by velocity x true age, cap 100 ms */
    if (!peer) return { pos: 0, x: 0, speed: 0, steer: 0, name: 'Rival', color: '#2a9ad8', glyph: '\u25A0', finished: false };
    var age = peer.age + (performance.now() - peer.at);
    var pos = net ? net.extrapolate(peer.pos, peer.speed, age, 100) : peer.pos;
    var x = net ? net.extrapolate(peer.x, peer.vx || 0, age, 100) : peer.x;
    return {
      pos: pos, x: clamp(x, -3, 3), speed: peer.speed, steer: peer.steer || 0,
      name: 'Rival', color: '#2a9ad8', glyph: '\u25A0', finished: !!peer.fin
    };
  }
  function hostSetup() {
    rid++;
    var seed = Math.floor(Math.random() * 1e9) + 1;
    finMine = finPeer = finFirstAt = 0; resultSent = false; peer = null;
    startRace('online', seed);
    if (net) net.event('setup', { k: 'setup', seed: seed, rid: rid, cd: 2400 });
  }
  function hostRematch() {
    againMe = againPeer = false;
    hideOverlay();
    hostSetup();
  }
  function guestSetup(seed, newRid, cdMs) {
    rid = newRid;
    finMine = finPeer = finFirstAt = 0; resultSent = false; peer = null;
    againMe = againPeer = false;
    hideOverlay();
    mode = 'online'; paused = false; frozen = false; assist = false;
    if (!road.length) buildRoad();
    setupRacers(seed);
    showStage();
    beginCountdown(Math.max(500, cdMs));
    engineStart();
    updateHud();
  }
  function hostDecide() {
    if (!room || !room.isHost || resultSent || phase === 'over') return;
    var both = finMine > 0 && finPeer > 0;
    var timedOut = (finMine > 0 || finPeer > 0) && finFirstAt && performance.now() - finFirstAt > 3000;
    if (!both && !timedOut) return;
    resultSent = true;
    var w;
    if (both) w = Math.abs(finMine - finPeer) < 0.05 ? -1 : finMine < finPeer ? 0 : 1;
    else w = finMine > 0 ? 0 : 1;
    if (net) net.event('result', { k: 'result', w: w, t0: finMine, t1: finPeer });
    finishDuel(w, finMine, finPeer);
  }
  function onPeerState(p, age) {
    if (!p || mode !== 'online' || !room) return;
    if (waitShown) { waitShown = false; assist = false; }
    peer = {
      pos: p.pos || 0, x: p.x || 0, vx: p.vx || 0, speed: p.speed || 0,
      steer: p.steer || 0, fin: p.fin || 0, age: age, at: performance.now()
    };
    if (!room.isHost && p.rid !== undefined && p.rid !== rid && p.seed) {
      /* setup event was missed: sync from the state stream */
      var cd = p.rt < 0 ? -p.rt * 1000 : 500;
      guestSetup(p.seed, p.rid, cd);
      return;
    }
    if (!room.isHost && p.rt !== undefined && (phase === 'count' || (phase === 'run' && raceT < 5))) {
      /* sync my race clock to the host's (rt at send time + true age),
       * so finish times are comparable despite the network delay */
      var hostNow = p.rt + age / 1000;
      if (phase === 'count' && hostNow < 0) countT = -hostNow * 1000;
      else if (phase === 'run' && hostNow > 0 && Math.abs(hostNow - raceT) < 1) {
        raceT += (hostNow - raceT) * 0.5;
      }
    }
    if (room.isHost && p.fin && !finPeer) {
      finPeer = p.fin;
      if (!finFirstAt) finFirstAt = performance.now();
      hostDecide();
    }
  }
  function onNetEvent(type, d, age) {
    if (mode !== 'online' || !room || !d) return;
    if (type === 'setup' && !room.isHost) {
      guestSetup(d.seed, d.rid, (d.cd || 2400) - age);
    } else if (type === 'fin' && room.isHost) {
      if (!finPeer) { finPeer = d.t || 0; if (!finFirstAt) finFirstAt = performance.now(); }
      hostDecide();
    } else if (type === 'result' && !room.isHost) {
      if (phase !== 'over') finishDuel(d.w === 0 ? 1 : d.w === 1 ? 0 : -1, d.t1, d.t0);
    } else if (type === 'again') {
      againPeer = true;
      if (room.isHost && againMe) hostRematch();
      else if (phase === 'over') ovPrimary.textContent = 'Rematch — rival is ready!';
    }
  }
  function leaveOnline() {
    if (net) { try { net.destroy(); } catch (e) {} net = null; }
    if (room) { try { room.leave(); } catch (e) {} room = null; }
    $('ping').classList.add('hidden');
    peer = null;
  }
  function startOnline(r) {
    room = r;
    mode = 'online';
    againMe = againPeer = false; waitShown = false; peer = null;
    finMine = finPeer = finFirstAt = 0; resultSent = false;
    if (!road.length) buildRoad();
    setupRacers(1);
    phase = 'wait';
    showStage();
    $('ping').classList.remove('hidden');
    net = window.PewPlayNet.create(room, {
      pingEl: $('ping'),
      getState: function () {
        var me = racers[0] || { pos: 0, x: 0, vx: 0, speed: 0, steer: 0, finishT: 0 };
        return {
          rid: rid, seed: raceSeed, ph: phase,
          rt: phase === 'count' ? -countT / 1000 : raceT,
          pos: Math.round(me.pos), x: Math.round(me.x * 1000) / 1000,
          vx: Math.round(me.vx * 100) / 100, speed: Math.round(me.speed),
          steer: me.steer, fin: me.finished ? Math.round(me.finishT * 1000) / 1000 : 0
        };
      },
      onState: onPeerState,
      onEvent: onNetEvent
    });
    net.probe('p0', function () {
      var v = room.isHost ? racers[0] : peerView();
      return [v.pos / SEG, v.x];
    });
    net.probe('p1', function () {
      var v = room.isHost ? peerView() : racers[0];
      return [v.pos / SEG, v.x];
    });
    net.probe('ball', function () {
      var v = peerView();
      return [v.pos / SEG, v.x];
    });
    room.on('player-left', function () {
      if (mode === 'online' && phase !== 'over') {
        phase = 'over'; engineStop();
        showOverlay('Online race', 'Your rival left', 'The race ended early. Head back and find a new rival!', 'Main menu', openMenu);
      }
    });
    room.on('closed', function () {
      if (mode === 'online' && phase !== 'over') {
        phase = 'over'; engineStop();
        showOverlay('Online race', 'Race closed', 'The host closed the race.', 'Main menu', openMenu);
      }
    });
    if (room.isHost) hostSetup();
    else updateHud();
  }

  /* ---------- drawing ---------- */
  var canvas = $('game'), ctx = canvas.getContext('2d');
  var geo = { w: 0, h: 0, dpr: 1 };
  var skyCache = {};
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function resize() {
    var r = canvas.parentElement.getBoundingClientRect();
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(50, Math.round(r.width * dpr));
    canvas.height = Math.max(50, Math.round(r.height * dpr));
    geo = { w: r.width, h: r.height, dpr: dpr };
  }
  window.addEventListener('resize', resize);
  window.addEventListener('pewplay-theme', function () {});

  function text(str, x, y, size, color, align, weight) {
    ctx.fillStyle = color;
    ctx.font = (weight || 800) + ' ' + size + 'px system-ui, sans-serif';
    ctx.textAlign = align || 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(str, x, y);
  }
  function panel(x, y, w, h, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
    ctx.fill();
  }
  function background(W, H, th, horizon, curveShift) {
    var key = th.name + '|' + Math.round(W) + 'x' + Math.round(H);
    var sky = skyCache[key];
    if (!sky) {
      sky = document.createElement('canvas');
      sky.width = Math.max(2, Math.round(W)); sky.height = Math.max(2, Math.round(H));
      var c = sky.getContext('2d'), w = sky.width, h = sky.height;
      var g = c.createLinearGradient(0, 0, 0, h * 0.55);
      th.sky.forEach(function (col, i) { g.addColorStop(i / (th.sky.length - 1), col); });
      c.fillStyle = g; c.fillRect(0, 0, w, h);
      if (th.sun) {
        var sx = w / 2, sy = h * 0.42, sr = h * 0.17, k;
        var sg = c.createLinearGradient(0, sy - sr, 0, sy + sr);
        sg.addColorStop(0, '#fff2a0'); sg.addColorStop(1, '#ff4a7a');
        c.fillStyle = sg; c.beginPath(); c.arc(sx, sy, sr, 0, 7); c.fill();
        for (k = 0; k < 7; k++) {
          c.fillStyle = th.sky[2];
          c.fillRect(sx - sr, sy + k * sr * 0.13 + sr * 0.05, sr * 2, sr * 0.03 + k * 0.6);
        }
        glow(c, sx, sy, sr * 2.2, '#ff8a6a', 0.35);
      }
      if (th.night) {
        var r = rng(3), i;
        for (i = 0; i < 160; i++) {
          c.fillStyle = 'rgba(255,255,255,' + (r() * 0.8) + ')';
          c.fillRect(r() * w, r() * h * 0.45, 1.5, 1.5);
        }
        c.fillStyle = '#e8e0ff';
        c.beginPath(); c.arc(w * 0.78, h * 0.14, h * 0.05, 0, 7); c.fill();
      }
      if (!th.sun && !th.night) {
        for (var j = 0; j < 6; j++) {
          var cx = (j * 0.19 + 0.05) * w, cy = h * (0.08 + (j % 3) * 0.06), q;
          c.fillStyle = 'rgba(255,255,255,.7)';
          for (q = 0; q < 5; q++) {
            c.beginPath(); c.ellipse(cx + q * 22, cy + Math.sin(q) * 4, 34, 12, 0, 0, 7); c.fill();
          }
        }
      }
      if (Object.keys(skyCache).length > 8) skyCache = {};
      skyCache[key] = sky;
    }
    ctx.drawImage(sky, 0, 0, W, H);
    var layers = [[th.hills2, 0.16, 0.004, 0.2], [th.hills, 0.1, 0.007, 0.5]];
    layers.forEach(function (layer) {
      var col = layer[0], amp = layer[1], f = layer[2], sh = layer[3], x, u, top;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(0, horizon + 2);
      for (x = 0; x <= W; x += 8) {
        u = x + curveShift * sh;
        ctx.lineTo(x, horizon - H * amp * (0.45 + 0.35 * Math.sin(u * f) + 0.2 * Math.sin(u * f * 2.7 + 1)));
      }
      ctx.lineTo(W, horizon + 2); ctx.closePath(); ctx.fill();
      if (th.night && col === th.hills) {
        ctx.fillStyle = 'rgba(255,220,120,.55)';
        for (x = 0; x < W; x += 13) {
          u = x + curveShift * sh;
          top = horizon - H * amp * (0.45 + 0.35 * Math.sin(u * f) + 0.2 * Math.sin(u * f * 2.7 + 1));
          if (Math.sin(u * 3.1) > 0.3) ctx.fillRect(x, top + 6 + Math.abs(Math.sin(u)) * (horizon - top - 10), 2, 2);
        }
      }
    });
  }
  function sprite(sp, x, y, s, W, clipY) {
    var k = s * W / 2, r = sp.seed, i;
    ctx.save();
    if (clipY) { ctx.beginPath(); ctx.rect(0, 0, W, clipY); ctx.clip(); }
    if (sp.kind === 'palm') {
      var h = 1500 * k, w = 80 * k;
      ctx.strokeStyle = '#7a5030'; ctx.lineWidth = Math.max(1, w); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + h * 0.15 * (r - 0.5) * 2, y - h * 0.5, x + h * 0.1, y - h);
      ctx.stroke();
      ctx.fillStyle = '#2a8a4a';
      for (i = 0; i < 7; i++) {
        var a = -Math.PI / 2 + (i - 3) * 0.5;
        ctx.save(); ctx.translate(x + h * 0.1, y - h); ctx.rotate(a + Math.PI / 2);
        ctx.beginPath(); ctx.ellipse(h * 0.18, 0, h * 0.2, h * 0.04, 0.3, 0, 7); ctx.fill();
        ctx.restore();
      }
    } else if (sp.kind === 'cactus') {
      var ch = 700 * k, cw = 110 * k;
      ctx.fillStyle = '#3a7a3a';
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x - cw / 2, y - ch, cw, ch, cw / 2); else ctx.rect(x - cw / 2, y - ch, cw, ch); ctx.fill();
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x - cw * 1.6, y - ch * 0.7, cw * 0.8, ch * 0.35, cw / 2); else ctx.rect(x - cw * 1.6, y - ch * 0.7, cw * 0.8, ch * 0.35); ctx.fill();
      ctx.fillRect(x - cw * 1.2, y - ch * 0.4, cw * 0.9, cw * 0.6);
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x + cw * 0.8, y - ch * 0.85, cw * 0.8, ch * 0.4, cw / 2); else ctx.rect(x + cw * 0.8, y - ch * 0.85, cw * 0.8, ch * 0.4); ctx.fill();
      ctx.fillRect(x + cw * 0.4, y - ch * 0.5, cw * 0.9, cw * 0.6);
      ctx.fillStyle = 'rgba(255,255,255,.15)'; ctx.fillRect(x - cw * 0.25, y - ch, cw * 0.15, ch);
    } else if (sp.kind === 'rock') {
      var rw = 500 * k, rh = 300 * k;
      ctx.fillStyle = '#a85a3a';
      ctx.beginPath();
      ctx.moveTo(x - rw / 2, y); ctx.lineTo(x - rw * 0.35, y - rh * 0.8); ctx.lineTo(x, y - rh);
      ctx.lineTo(x + rw * 0.4, y - rh * 0.6); ctx.lineTo(x + rw / 2, y); ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,.2)';
      ctx.beginPath();
      ctx.moveTo(x, y - rh); ctx.lineTo(x + rw * 0.4, y - rh * 0.6); ctx.lineTo(x + rw / 2, y); ctx.lineTo(x, y); ctx.fill();
    } else if (sp.kind === 'bush') {
      var bw = 400 * k;
      ctx.fillStyle = '#2a6a3a';
      for (i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.arc(x + (i - 1.5) * bw * 0.22, y - bw * 0.2 - (i % 2) * bw * 0.08, bw * 0.22, 0, 7);
        ctx.fill();
      }
    } else if (sp.kind === 'sign') {
      var sw = 600 * k, sh2 = 900 * k;
      ctx.fillStyle = '#555';
      ctx.fillRect(x - sw * 0.4, y - sh2, sw * 0.05, sh2);
      ctx.fillRect(x + sw * 0.35, y - sh2, sw * 0.05, sh2);
      ctx.fillStyle = r < 0.5 ? '#1f6a3a' : '#2a4aa8';
      ctx.fillRect(x - sw / 2, y - sh2, sw, sh2 * 0.42);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, sw * 0.02);
      ctx.strokeRect(x - sw / 2 + 3, y - sh2 + 3, sw - 6, sh2 * 0.42 - 6);
      if (sw > 30) {
        text(r < 0.33 ? 'OCEAN DRIVE' : r < 0.66 ? 'NEXT EXIT' : 'TURBO CITY',
          x, y - sh2 * 0.79, sw * 0.13, '#fff', 'center', 800);
      }
    } else if (sp.kind === 'lamp') {
      var lh = 1300 * k, lw = 40 * k, dir = sp.off < 0 ? 1 : -1;
      ctx.fillStyle = '#3a3a4a';
      ctx.fillRect(x - lw / 2, y - lh, lw, lh);
      ctx.fillRect(x, y - lh, dir * lh * 0.25, lw);
      ctx.fillStyle = '#ffe8a0';
      ctx.fillRect(x + dir * lh * 0.2 - lw, y - lh + lw, lw * 2, lw * 0.6);
      ctx.globalCompositeOperation = 'lighter';
      glow(ctx, x + dir * lh * 0.2, y - lh + lw, lh * 0.3, '#ffcc66', 0.35);
    } else if (sp.kind === 'tower') {
      var tw = 900 * k, th2 = 2800 * k * (0.7 + r * 0.6), yy, xx;
      ctx.fillStyle = '#1a1a2e'; ctx.fillRect(x - tw / 2, y - th2, tw, th2);
      if (tw > 12) {
        for (yy = y - th2 + tw * 0.1; yy < y - tw * 0.1; yy += tw * 0.14) {
          for (xx = x - tw * 0.4; xx < x + tw * 0.4; xx += tw * 0.16) {
            if (Math.sin(xx * 13 + yy * 7 + r * 50) > 0.1) {
              ctx.fillStyle = Math.sin(xx + yy) > 0.6 ? '#ff5aa8' : '#ffd870';
              ctx.fillRect(xx, yy, tw * 0.07, tw * 0.06);
            }
          }
        }
      }
    } else if (sp.kind === 'gate') {
      var gw = ROADW * 2.3 * k, gh = 1500 * k, t = 120 * k;
      var finish = !!sp.finish;
      ctx.fillStyle = '#e8e8e8';
      ctx.fillRect(x - gw / 2 - t, y - gh, t, gh);
      ctx.fillRect(x + gw / 2, y - gh, t, gh);
      ctx.fillStyle = '#1a1a1a';
      ctx.fillRect(x - gw / 2 - t, y - gh - t * 2.5, gw + t * 2, t * 2.5);
      for (i = 0; i < 20; i++) {
        ctx.fillStyle = i % 2 ? '#fff' : '#1a1a1a';
        ctx.fillRect(x - gw / 2 - t + i * (gw + t * 2) / 20, y - gh - t * 2.5, (gw + t * 2) / 20, t * 1.2);
      }
      if (gw > 60) {
        text(finish ? 'FINISH' : 'CHECKPOINT', x, y - gh - t * 0.65, t * 1.0, '#ffd23f', 'center', 900);
      }
    }
    ctx.restore();
  }
  function carSprite(x, y, s, W, col, kind, player, steer, night) {
    var k = s * W / 2;
    var w = (kind === 'truck' ? 620 : 520) * k;
    var h = (kind === 'truck' ? 520 : 300) * k;
    if (w < 2) return;
    ctx.save(); ctx.translate(x, y);
    if (player) ctx.rotate(steer * 0.03);
    ctx.fillStyle = 'rgba(0,0,0,.4)';
    ctx.beginPath(); ctx.ellipse(0, 0, w * 0.55, h * 0.12, 0, 0, 7); ctx.fill();
    if (kind === 'truck') {
      var g = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
      g.addColorStop(0, shade(col, -0.3)); g.addColorStop(0.5, col); g.addColorStop(1, shade(col, -0.35));
      ctx.fillStyle = g; ctx.fillRect(-w / 2, -h, w, h * 0.88);
      ctx.fillStyle = 'rgba(0,0,0,.25)';
      for (var i = 1; i < 4; i++) ctx.fillRect(-w / 2 + i * w / 4, -h, 2, h * 0.88);
      ctx.fillStyle = '#222';
      ctx.fillRect(-w * 0.45, -h * 0.12, w * 0.15, h * 0.12);
      ctx.fillRect(w * 0.3, -h * 0.12, w * 0.15, h * 0.12);
      ctx.fillStyle = '#ff3030';
      ctx.fillRect(-w * 0.46, -h * 0.26, w * 0.08, h * 0.06);
      ctx.fillRect(w * 0.38, -h * 0.26, w * 0.08, h * 0.06);
    } else {
      ctx.fillStyle = '#1a1a1a';
      ctx.fillRect(-w * 0.47, -h * 0.28, w * 0.2, h * 0.28);
      ctx.fillRect(w * 0.27, -h * 0.28, w * 0.2, h * 0.28);
      var g2 = ctx.createLinearGradient(0, -h, 0, 0);
      g2.addColorStop(0, shade(col, 0.25)); g2.addColorStop(0.6, col); g2.addColorStop(1, shade(col, -0.4));
      ctx.fillStyle = g2;
      ctx.beginPath();
      ctx.moveTo(-w / 2, -h * 0.18); ctx.lineTo(-w / 2, -h * 0.55);
      ctx.lineTo(-w * 0.34, -h * 0.68); ctx.lineTo(w * 0.34, -h * 0.68);
      ctx.lineTo(w / 2, -h * 0.55); ctx.lineTo(w / 2, -h * 0.18);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = shade(col, -0.15);
      ctx.beginPath();
      ctx.moveTo(-w * 0.3, -h * 0.68); ctx.lineTo(-w * 0.22, -h);
      ctx.lineTo(w * 0.22, -h); ctx.lineTo(w * 0.3, -h * 0.68); ctx.fill();
      ctx.fillStyle = '#1a2a3a';
      ctx.beginPath();
      ctx.moveTo(-w * 0.26, -h * 0.7); ctx.lineTo(-w * 0.2, -h * 0.94);
      ctx.lineTo(w * 0.2, -h * 0.94); ctx.lineTo(w * 0.26, -h * 0.7); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.18)';
      ctx.beginPath();
      ctx.moveTo(-w * 0.18, -h * 0.92); ctx.lineTo(-w * 0.08, -h * 0.92);
      ctx.lineTo(-w * 0.16, -h * 0.72); ctx.lineTo(-w * 0.24, -h * 0.72); ctx.fill();
      ctx.fillStyle = '#1a1a1a'; ctx.fillRect(-w * 0.44, -h * 0.5, w * 0.88, h * 0.16);
      ctx.fillStyle = '#ff2a2a';
      ctx.fillRect(-w * 0.42, -h * 0.48, w * 0.24, h * 0.12);
      ctx.fillRect(w * 0.18, -h * 0.48, w * 0.24, h * 0.12);
      if (player || night) {
        ctx.globalCompositeOperation = 'lighter';
        glow(ctx, -w * 0.3, -h * 0.42, w * 0.25, '#ff3030', player ? 0.3 : 0.45);
        glow(ctx, w * 0.3, -h * 0.42, w * 0.25, '#ff3030', player ? 0.3 : 0.45);
        ctx.globalCompositeOperation = 'source-over';
      }
      ctx.fillStyle = '#e8e8e8'; ctx.fillRect(-w * 0.1, -h * 0.32, w * 0.2, h * 0.08);
      if (player) {
        ctx.fillStyle = '#222';
        ctx.fillRect(-w * 0.42, -h * 0.98, w * 0.84, h * 0.06);
        ctx.fillRect(-w * 0.4, -h * 0.98, w * 0.04, h * 0.25);
        ctx.fillRect(w * 0.36, -h * 0.98, w * 0.04, h * 0.25);
      }
    }
    ctx.restore();
  }
  function project(p, camX, camY, camZ, W, H, depth) {
    var cx = (p.x || 0) - camX, cy = p.y - camY, cz = p.z - camZ, s = depth / cz;
    p.sx = Math.round(W / 2 + s * cx * W / 2);
    p.sy = Math.round(H / 2 - s * cy * H / 2);
    p.sw = Math.round(s * ROADW * W / 2);
    p.scale = s;
  }
  function quad(x1, y1, w1, x2, y2, w2, col) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x1 - w1, y1); ctx.lineTo(x2 - w2, y2);
    ctx.lineTo(x2 + w2, y2); ctx.lineTo(x1 + w1, y1);
    ctx.closePath(); ctx.fill();
  }
  function renderView(r, vx, vy, W, H, rival, label) {
    var th = themeOf(r);
    var depth = 1 / Math.tan((FOV / 2) * Math.PI / 180);
    var base = findSeg(r.pos), baseI = base.i;
    var pct = (r.pos % SEG) / SEG;
    var playerY = lerp(base.p1.y, base.p2.y, pct);
    var camY = playerY + CAMH, camX = r.x * ROADW;
    /* portrait views project with a wider virtual width, so the road
     * and car fill the screen instead of shrinking to the narrow width */
    var PW = Math.max(W, H * 1.05);
    ctx.save();
    ctx.beginPath(); ctx.rect(vx, vy, W, H); ctx.clip();
    ctx.translate(vx + (W - PW) / 2, vy);
    var sh = r.shake > 0 && !reduced ? (Math.random() * 2 - 1) * r.shake * 12 : 0;
    ctx.save(); ctx.translate(sh, sh * 0.5);
    background(PW, H, th, H / 2 + 6, -r.curveAcc * 6 - r.x * 40);
    var maxy = H, x = 0, dx = -(base.curve * pct), segs = [], n, seg;
    for (n = 0; n < DRAW; n++) {
      seg = road[(baseI + n) % road.length];
      var looped = seg.i < baseI;
      var camZ = r.pos - (looped ? road.length * SEG : 0);
      var p1 = { z: seg.p1.z, y: seg.p1.y, x: 0 };
      var p2 = { z: seg.p2.z, y: seg.p2.y, x: 0 };
      project(p1, camX - x, camY, camZ, PW, H, depth);
      project(p2, camX - x - dx, camY, camZ, PW, H, depth);
      x += dx; dx += seg.curve;
      seg.clip = maxy;
      segs.push({ seg: seg, p1: p1, p2: p2 });
      if (p1.scale <= 0 || p2.sy >= maxy || p2.sy >= p1.sy) continue;
      var alt = Math.floor(seg.i / RUMBLE) % 2;
      var fog = clamp(n / DRAW, 0, 1);
      var segTheme = THEMES[Math.floor(seg.i / CP_EVERY) % THEMES.length];
      ctx.fillStyle = segTheme.grass[alt];
      ctx.fillRect(0, p2.sy, PW, p1.sy - p2.sy);
      var r1 = p1.sw / Math.max(6, 2 * LANES), r2 = p2.sw / Math.max(6, 2 * LANES);
      quad(p1.sx, p1.sy, p1.sw + r1, p2.sx, p2.sy, p2.sw + r2, segTheme.rumble[alt]);
      quad(p1.sx, p1.sy, p1.sw, p2.sx, p2.sy, p2.sw, segTheme.road[alt]);
      if (alt) {
        var l1 = p1.sw / 32, l2 = p2.sw / 32;
        var lw1 = p1.sw * 2 / LANES, lw2 = p2.sw * 2 / LANES, l;
        for (l = 1; l < LANES; l++) {
          quad(p1.sx - p1.sw + lw1 * l, p1.sy, l1,
            p2.sx - p2.sw + lw2 * l, p2.sy, l2,
            segTheme.night ? '#ffd23f' : '#f2f2f2');
        }
      }
      if (seg.i % CP_EVERY === 0 && seg.i) {
        quad(p1.sx, p1.sy, p1.sw, p2.sx, p2.sy, p2.sw, '#f2f2f2');
      }
      if (fog > 0.55) {
        ctx.fillStyle = alpha(th.sky[th.sky.length - 1], (fog - 0.55) * 1.2);
        ctx.fillRect(0, p2.sy, PW, p1.sy - p2.sy);
      }
      maxy = p2.sy;
    }
    /* traffic in view, grouped by segment */
    var bySeg = {};
    r.cars.forEach(function (c) {
      var dz = c.z - r.pos;
      if (dz > -SEG && dz < DRAW * SEG) {
        var idx = Math.floor(c.z / SEG) - baseI;
        if (idx >= 0 && idx < DRAW) (bySeg[idx] = bySeg[idx] || []).push(c);
      }
    });
    for (n = segs.length - 1; n > 0; n--) {
      var entry = segs[n];
      seg = entry.seg;
      if (entry.p1.scale <= 0) continue;
      seg.sprites.forEach(function (sp) {
        var drawSp = sp.kind === 'gate'
          ? { kind: 'gate', off: 0, seed: 0, finish: mode !== 'solo' && seg.i === FINISH_SEG }
          : sp;
        sprite(drawSp,
          entry.p1.sx + entry.p1.scale * sp.off * ROADW * PW / 2,
          entry.p1.sy, entry.p1.scale, PW, seg.clip);
      });
      (bySeg[n] || []).forEach(function (c) {
        var pc = (c.z % SEG) / SEG;
        var s = lerp(entry.p1.scale, entry.p2.scale, pc);
        var sx = lerp(entry.p1.sx, entry.p2.sx, pc) + s * c.off * ROADW * PW / 2;
        var sy = lerp(entry.p1.sy, entry.p2.sy, pc);
        if (sy < seg.clip + 40) carSprite(sx, sy, s, PW, c.col, c.kind, false, 0, th.night);
      });
      /* rival car in the world, at its (extrapolated online) position */
      if (rival) {
        var rel = Math.floor((rival.pos - r.pos) / SEG);
        if (rel === n) {
          var frac = ((rival.pos % SEG) + SEG) % SEG / SEG;
          var rs = lerp(entry.p1.scale, entry.p2.scale, frac);
          var rx = lerp(entry.p1.sx, entry.p2.sx, frac) + rs * rival.x * ROADW * PW / 2;
          var ry = lerp(entry.p1.sy, entry.p2.sy, frac);
          if (ry < seg.clip + 60) {
            carSprite(rx, ry, rs, PW, rival.color, 'car', true, rival.steer || 0, th.night);
            if (rs * PW > 26) {
              var tag = rival.glyph + ' ' + rival.name;
              panel(rx - 42, ry - rs * PW * 0.42 - 24, 84, 20, 6, 'rgba(42,26,38,.78)');
              text(tag, rx, ry - rs * PW * 0.42 - 14, 11, '#fff', 'center', 800);
            }
          }
        }
      }
    }
    var ps = depth / CAMH * 0.84;
    var bounce = r.speed > 0 && !reduced ? Math.sin(performance.now() / 33) * r.speed / MAXV * 1.5 : 0;
    carSprite(PW / 2, H - 14 + bounce, ps * 1.15, PW, r.color, 'car', true, r.steer, th.night);
    ctx.restore();
    ctx.translate((PW - W) / 2, 0);

    if (r.msgT > 0 && r.msg) {
      ctx.globalAlpha = clamp(r.msgT, 0, 1);
      var ms = W < 520 ? 30 : 44;
      text(r.msg, W / 2 + 3, H * 0.33 + 3, ms, 'rgba(0,0,0,.5)', 'center', 900);
      text(r.msg, W / 2, H * 0.33, ms, '#ffd23f', 'center', 900);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
  function draw() {
    if (!racers.length) return;
    ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
    ctx.clearRect(0, 0, geo.w, geo.h);
    var W = geo.w, H = geo.h;
    if (mode === 'duo' && racers[1]) {
      if (W >= H) {
        renderView(racers[0], 0, 0, W / 2 - 2, H, racers[1], 'Player 1');
        renderView(racers[1], W / 2 + 2, 0, W / 2 - 2, H, racers[0], 'Player 2');
        ctx.fillStyle = isDark() ? '#0a0a14' : '#e8e4f5';
        ctx.fillRect(W / 2 - 2, 0, 4, H);
      } else {
        renderView(racers[0], 0, 0, W, H / 2 - 2, racers[1], 'Player 1');
        renderView(racers[1], 0, H / 2 + 2, W, H / 2 - 2, racers[0], 'Player 2');
        ctx.fillStyle = isDark() ? '#0a0a14' : '#e8e4f5';
        ctx.fillRect(0, H / 2 - 2, W, 4);
      }
    } else if (mode === 'cpu') {
      renderView(racers[0], 0, 0, W, H, racers[1], null);
    } else if (mode === 'online') {
      renderView(racers[0], 0, 0, W, H, peerView(), null);
    } else {
      renderView(racers[0], 0, 0, W, H, null, null);
    }
    /* dust particles (main view only) */
    particles.forEach(function (p) {
      ctx.fillStyle = alpha(p.col, Math.max(0, 0.7 - p.t));
      ctx.beginPath(); ctx.arc(p.x * W, p.y * H, 3 + p.t * 14, 0, 7); ctx.fill();
    });
    if (phase === 'count') {
      var n = Math.ceil(countT / 800);
      panel(W / 2 - 90, H * 0.30, 180, 104, 10, 'rgba(42,26,38,.85)');
      text(countT > 200 ? String(clamp(n, 1, 3)) : 'GO!', W / 2, H * 0.30 + 38, 52, '#ffd23f', 'center', 900);
      text(mode === 'duo' ? 'P1 arrows · P2 W A S D' : 'Steer with arrows or the joystick',
        W / 2, H * 0.30 + 80, 12, 'rgba(255,255,255,.85)', 'center', 750);
    } else if (phase === 'wait') {
      panel(W / 2 - 150, H * 0.34, 300, 64, 10, 'rgba(42,26,38,.85)');
      text('Waiting for the host…', W / 2, H * 0.34 + 32, 18, '#fff', 'center', 800);
    } else if (waitShown && mode === 'online') {
      panel(W / 2 - 170, 128, 340, 36, 8, 'rgba(42,26,38,.88)');
      text('Waiting for your rival… autopilot on', W / 2, 147, 13, '#ffd23f', 'center', 800);
    } else if (phase === 'run' && racers[0] && racers[0].finished && mode === 'online') {
      panel(W / 2 - 170, 128, 340, 36, 8, 'rgba(42,26,38,.88)');
      text('Finished in ' + racers[0].finishT.toFixed(1) + ' s — waiting for rival…',
        W / 2, 147, 13, '#7dff8a', 'center', 800);
    }
    if (phase === 'run' && mode === 'solo' && racers[0].dist < SEG * 120 && !frozen) {
      text('Steer with \u2190 \u2192 or the joystick \u00b7 brake with \u2193 or BRAKE', W / 2, H - 16, 12, '#fff', 'center', 800);
    }
  }

  /* ---------- input ---------- */
  var keys = {};
  var touchFlags = [{ l: false, r: false, down: false }, { l: false, r: false, down: false }];
  var canvasTouches = new Map();
  function pollInputs() {
    if (!racers.length) return;
    var canvasFlags = [{ l: false, r: false, down: false }, { l: false, r: false, down: false }];
    canvasTouches.forEach(function (p) {
      if (mode === 'duo') {
        var who = p.x < geo.w / 2 ? 0 : 1;
        var halfC = who === 0 ? geo.w / 4 : geo.w * 3 / 4;
        if (p.y > geo.h * 0.78 && Math.abs(p.x - halfC) < geo.w * 0.09) canvasFlags[who].down = true;
        else if (p.x < halfC) canvasFlags[who].l = true;
        else canvasFlags[who].r = true;
      } else {
        if (p.y > geo.h * 0.75 && Math.abs(p.x - geo.w / 2) < geo.w * 0.15) canvasFlags[0].down = true;
        else if (p.x < geo.w / 2) canvasFlags[0].l = true;
        else canvasFlags[0].r = true;
      }
    });
    var p1 = racers[0].input;
    p1.l = !!(keys.ArrowLeft || touchFlags[0].l || canvasFlags[0].l);
    p1.r = !!(keys.ArrowRight || touchFlags[0].r || canvasFlags[0].r);
    p1.down = !!(keys.ArrowDown || keys.Space || touchFlags[0].down || canvasFlags[0].down);
    if (mode !== 'duo') {
      p1.l = p1.l || !!keys.KeyA;
      p1.r = p1.r || !!keys.KeyD;
      p1.down = p1.down || !!keys.KeyS;
    }
    p1.up = !p1.down;
    if (mode === 'duo' && racers[1]) {
      var p2 = racers[1].input;
      p2.l = !!(keys.KeyA || touchFlags[1].l || canvasFlags[1].l);
      p2.r = !!(keys.KeyD || touchFlags[1].r || canvasFlags[1].r);
      p2.down = !!(keys.KeyS || touchFlags[1].down || canvasFlags[1].down);
      p2.up = !p2.down;
    }
    /* steering tilt follows the input in the same frame */
    racers.forEach(function (r) { r.steer = r.input.l ? -1 : r.input.r ? 1 : 0; });
  }
  /* fullscreen: red button inside the game, also in the menu.
     Safari iPhone has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function () {
    btnFs.blur();
    var pr;
    try {
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
    } catch (err) { btnFs.classList.add('hidden'); return; }
    if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
  });

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Escape' && fsElement()) return; // Esc exits fullscreen, no pause
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (phase !== 'menu' && mode) { e.preventDefault(); togglePause(); }
      return;
    }
    var gameKeys = ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Space', 'KeyA', 'KeyD', 'KeyS', 'KeyW'];
    if (gameKeys.indexOf(e.code) >= 0) {
      if (mode && phase === 'run') e.preventDefault();
      keys[e.code] = true;
      if (mode && phase === 'run') pollInputs();
    }
  });
  document.addEventListener('keyup', function (e) {
    keys[e.code] = false;
    if (mode && phase === 'run') pollInputs();
  });
  window.addEventListener('blur', function () { keys = {}; canvasTouches.clear(); });
  function canvasPoint(e) {
    var r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  canvas.addEventListener('pointerdown', function (e) {
    canvasTouches.set(e.pointerId, canvasPoint(e));
    if (mode && phase === 'run') pollInputs();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!canvasTouches.has(e.pointerId)) return;
    canvasTouches.set(e.pointerId, canvasPoint(e));
    if (mode && phase === 'run') pollInputs();
  });
  function canvasUp(e) {
    canvasTouches.delete(e.pointerId);
    if (mode === 'duo' && racers[1]) {
      racers[1].input.l = racers[1].input.r = racers[1].input.down = false;
    }
    if (mode && phase === 'run') pollInputs();
  }
  canvas.addEventListener('pointerup', canvasUp);
  canvas.addEventListener('pointercancel', canvasUp);
  /* floating steer joystick + BRAKE per player, poco invasivi:
     ghost at rest, full opacity while held; multitouch steer+brake. */
  var tcEl = $('touch-controls');
  Array.from(tcEl.querySelectorAll('.tc-set')).forEach(function (setEl) {
    var who = +setEl.dataset.set;
    var zone = setEl.querySelector('.tc-zone');
    var stick = setEl.querySelector('.tc-stick');
    var knob = setEl.querySelector('.tc-knob');
    var brakeBtn = setEl.querySelector('.tc-brake');
    var pid = null, ox = 0, oy = 0;
    function placeStick() {
      var r = tcEl.getBoundingClientRect();
      var duoPortrait = tcEl.classList.contains('duo') && r.height > r.width;
      if (duoPortrait) {
        stick.style.left = (r.width * 0.16) + 'px';
        stick.style.top = (who === 0 ? r.height / 2 - 74 : r.height - 110) + 'px';
      } else {
        stick.style.left = (r.width * (who === 0 ? 0.16 : 0.84)) + 'px';
        stick.style.top = (r.height - 110) + 'px';
      }
      knob.style.transform = 'translate(-50%,-50%)';
    }
    setEl._place = placeStick;
    placeStick();
    function setAxis(a) {
      touchFlags[who].l = a < -0.22;
      touchFlags[who].r = a > 0.22;
      if (mode && phase === 'run') pollInputs();
    }
    zone.addEventListener('pointerdown', function (e) {
      if (pid !== null) return;
      pid = e.pointerId; ox = e.clientX; oy = e.clientY;
      try { zone.setPointerCapture(pid); } catch (err) {}
      stick.style.left = ox + 'px'; stick.style.top = oy + 'px';
      stick.classList.add('active');
      e.preventDefault();
    });
    zone.addEventListener('pointermove', function (e) {
      if (e.pointerId !== pid) return;
      var dx = clamp(e.clientX - ox, -44, 44);
      knob.style.transform = 'translate(calc(-50% + ' + dx + 'px),-50%)';
      setAxis(dx / 44);
    });
    function endStick(e) {
      if (e.pointerId !== pid) return;
      pid = null;
      stick.classList.remove('active');
      placeStick();
      setAxis(0);
    }
    zone.addEventListener('pointerup', endStick);
    zone.addEventListener('pointercancel', endStick);
    function setBrake(on) {
      touchFlags[who].down = on;
      brakeBtn.classList.toggle('on', on);
      if (mode && phase === 'run') pollInputs();
    }
    brakeBtn.addEventListener('pointerdown', function (e) { e.preventDefault(); brakeBtn.blur(); setBrake(true); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) {
      brakeBtn.addEventListener(t, function () { setBrake(false); });
    });
    brakeBtn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  });
  function placeSticks() {
    Array.from(tcEl.querySelectorAll('.tc-set')).forEach(function (el) { if (el._place) el._place(); });
  }
  window.addEventListener('resize', placeSticks);

  /* ---------- main loop: fixed-step simulation ---------- */
  var lastFrame = performance.now(), lastCountShown = 4, hudT = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (net && mode === 'online') net.frame(dt);
    if (!mode || paused || frozen) { if (mode) draw(); return; }
    particles = particles.filter(function (p) { return p.t < 0.7; });
    particles.forEach(function (p) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += dt * 0.5; });
    if (phase === 'count') {
      countT -= dt * 1000;
      var shown = Math.ceil(countT / 800);
      if (shown !== lastCountShown && shown >= 1 && shown <= 3) sndCount(false);
      lastCountShown = shown;
      pollInputs();
      if (countT <= 0) {
        phase = 'run'; acc = 0; raceT = 0; lastCountShown = 4;
        racers.forEach(function (r) { r.msg = 'GO!'; r.msgT = 1.1; });
        sndCount(true);
        announce('Go!');
      }
    } else if (phase === 'run') {
      pollInputs();
      acc += dt;
      var guard = 0;
      while (acc >= STEP && phase === 'run' && guard++ < 40) {
        acc -= STEP;
        raceT += STEP;
        if (mode === 'solo') {
          stepRacer(racers[0], STEP, true);
          if (racers[0].time <= 0) { racers[0].time = 0; finishSolo(); }
        } else if (mode === 'cpu') {
          cpuDrive(racers[1], STEP, level);
          stepRacer(racers[0], STEP, false);
          stepRacer(racers[1], STEP, false);
          checkDuelEnd();
        } else if (mode === 'duo') {
          stepRacer(racers[0], STEP, false);
          stepRacer(racers[1], STEP, false);
          checkDuelEnd();
        } else if (mode === 'online') {
          if (assist) cpuDrive(racers[0], STEP, 1);
          stepRacer(racers[0], STEP, false);
          if (racers[0].finished && !finMine) {
            finMine = racers[0].finishT;
            if (!finFirstAt) finFirstAt = performance.now();
            if (room && !room.isHost && net) {
              net.event('fin', { k: 'fin', t: Math.round(finMine * 1000) / 1000 });
            }
            if (room && room.isHost) hostDecide();
          }
          if (room && room.isHost) hostDecide();
        }
      }
      if (acc > STEP * 10) acc = 0;
      engineUpdate(racers[0] ? racers[0].speed / MAXV : 0);
      if (mode !== 'solo' && racers[0]) {
        var pos = racers[0].pos >= rivalPos() ? 1 : 2;
        if (pos !== lastPos && raceT > 3) {
          lastPos = pos;
          announce(pos === 1 ? 'You are in the lead.' : 'Rival ahead.');
        }
      }
      hudT -= dt;
      if (hudT <= 0) { hudT = 0.15; updateHud(); }
    }
    if (mode === 'online' && net && phase !== 'over') {
      var silence = net.silence();
      if (silence > 15000 && phase === 'run') {
        phase = 'over'; engineStop();
        showOverlay('Online race', 'Connection lost',
          'No word from your rival for 15 seconds, so the race ended.', 'Main menu', openMenu);
      } else if (silence > 4000 && !waitShown && phase === 'run') {
        waitShown = true; assist = true;
        announce('Waiting for your rival. Autopilot on.');
      }
    }
    draw();
  }
  requestAnimationFrame(frame);

  /* ---------- shell / HUD / overlay ---------- */
  var startEl = $('start'), hudModeEl = $('hud-mode'), scoreEl = $('scoreboard');
  var touchEl = $('touch-controls'), btnPause = $('btn-pause');
  var overlay = $('overlay'), ovTitle = $('ov-title'), ovName = $('ov-name'), ovText = $('ov-text');
  var ovPrimary = $('ov-primary'), ovSecondary = $('ov-secondary');
  var primaryFn = null;
  function showOverlay(eyebrow, title, text2, primaryLabel, fn) {
    ovTitle.textContent = eyebrow;
    ovName.textContent = title;
    ovText.textContent = text2;
    ovPrimary.textContent = primaryLabel;
    primaryFn = fn;
    overlay.classList.remove('hidden');
    ovPrimary.focus();
  }
  function hideOverlay() { overlay.classList.add('hidden'); }
  ovPrimary.addEventListener('click', function () { ovPrimary.blur(); if (primaryFn) primaryFn(); });
  ovSecondary.addEventListener('click', function () { ovSecondary.blur(); openMenu(); });
  function updateHud() {
    if (!mode || !racers[0]) return;
    var r = racers[0];
    $('sb-speed').textContent = Math.round(r.speed / MAXV * 180);
    if (mode === 'solo') {
      $('sb-name-l').textContent = 'Time';
      var t = Math.max(0, Math.ceil(r.time));
      var main = $('sb-main');
      main.textContent = t;
      main.classList.toggle('low', r.time < 10);
      $('sb-sub-l').textContent = 'seconds left';
      $('sb-progress').classList.add('hidden');
      var toCp = r.cp * CP_EVERY - Math.floor(r.pos / SEG);
      $('sb-mid-top').textContent = 'CHECKPOINT IN ' + (toCp / 50).toFixed(1) + ' KM · +32 S';
      $('sb-mid-sub').textContent = kmOf(r.dist).toFixed(1) + ' km · best ' + store.get('best', 0) + ' km';
      $('hud-mode-sub').textContent = themeOf(r).name + ' · checkpoint ' + r.cp;
    } else {
      var rp = rivalPos();
      $('sb-name-l').textContent = mode === 'duo' ? 'Player 1' : 'You';
      var main2 = $('sb-main');
      main2.textContent = r.pos >= rp ? '1st' : '2nd';
      main2.classList.remove('low');
      $('sb-sub-l').textContent = gapText(r, rp);
      $('sb-progress').classList.remove('hidden');
      var pct = function (pos) { return (clamp(pos / SEG / FINISH_SEG, 0, 1) * 100) + '%'; };
      $('sb-dot-me').style.left = pct(r.pos);
      $('sb-dot-rival').style.left = pct(rp);
      $('sb-mid-top').textContent = 'FIRST TO 36.0 KM';
      $('sb-mid-sub').textContent = kmOf(r.pos).toFixed(1) + ' / 36.0 km · ' + raceT.toFixed(1) + ' s';
      $('hud-mode-sub').textContent = themeOf(r).name +
        (mode === 'duo' ? ' · P1 red · P2 blue' : mode === 'cpu' ? ' · same road, same traffic' : ' · same road, same traffic');
    }
  }
  function showStage() {
    startEl.classList.add('hidden');
    hudModeEl.classList.remove('hidden');
    scoreEl.classList.remove('hidden');
    btnPause.classList.remove('hidden');
    touchEl.classList.remove('hidden');
    touchEl.classList.toggle('duo', mode === 'duo');
    touchEl.classList.toggle('solo', mode !== 'duo');
    $('hud-mode-name').textContent =
      mode === 'solo' ? 'Checkpoint run' :
      mode === 'cpu' ? 'vs Computer · ' + ['Easy', 'Normal', 'Hard'][level] :
      mode === 'duo' ? '2 players' : 'Online race';
    resize();
    placeSticks();
  }
  function openMenu() {
    leaveOnline();
    engineStop();
    mode = null; phase = 'menu'; paused = false; frozen = false; assist = false;
    hideOverlay();
    hudModeEl.classList.add('hidden');
    scoreEl.classList.add('hidden');
    btnPause.classList.add('hidden');
    touchEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var best = store.get('best', 0), played = store.get('played', 0);
    var duels = store.get('duels', { w: 0, g: 0 });
    var parts = [];
    if (best) parts.push('Best run ' + best + ' km of ' + played + ' drives');
    if (duels.g) parts.push('duels vs computer ' + duels.w + ' won of ' + duels.g);
    var br = store.get('bestRace', 0);
    if (br) parts.push('best duel ' + br + ' s');
    $('record').textContent = parts.length
      ? parts.join(' · ') + '.'
      : 'Your car accelerates by itself — just steer, and brake only when a crash is unavoidable.';
  }
  function togglePause() {
    if (!mode || phase === 'over' || phase === 'menu') return;
    if (mode === 'online') {
      showOverlay('Online race', 'Paused view',
        'The race keeps running online — your rival is still driving!', 'Back to the road', hideOverlay);
      return;
    }
    if (paused) { paused = false; hideOverlay(); engineStart(); return; }
    paused = true; engineStop();
    var r = racers[0];
    showOverlay('Paused', 'Take a breath',
      mode === 'solo'
        ? kmOf(r.dist).toFixed(1) + ' km driven, ' + Math.max(0, Math.ceil(r.time)) + ' seconds left.'
        : kmOf(r.pos).toFixed(1) + ' of 36 km, ' + gapText(r, rivalPos()) + '.',
      'Resume', function () { paused = false; hideOverlay(); engineStart(); });
  }
  $('btn-pause').addEventListener('click', function () { this.blur(); togglePause(); });
  var hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && mode && mode !== 'online' && phase === 'run' && !paused) togglePause();
    if (document.hidden) hiddenAt = performance.now();
    else if (hiddenAt && performance.now() - hiddenAt > 15000 && room) openMenu();
    if (!document.hidden) hiddenAt = 0;
  });
  window.addEventListener('pagehide', function () { if (room) { try { room.leave(); } catch (e) {} } });

  /* ---------- start screen wiring ---------- */
  function syncSegs() {
    document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
      b.setAttribute('aria-pressed', String(+b.dataset.level === level));
    });
  }
  document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
    b.addEventListener('click', function () {
      level = +b.dataset.level; store.set('level', level); syncSegs(); b.blur();
    });
  });
  $('btn-solo').addEventListener('click', function () {
    this.blur();
    store.set('played', store.get('played', 0) + 1);
    startRace('solo');
  });
  $('btn-cpu').addEventListener('click', function () { this.blur(); startRace('cpu'); });
  $('btn-duo').addEventListener('click', function () { this.blur(); startRace('duo'); });
  $('btn-online').addEventListener('click', function () {
    this.blur();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({
      game: 'retro-racer', max: 2, title: 'Play online', gameTitle: 'Retro Racer',
      onReady: startOnline, onCancel: openMenu
    });
  });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function () {
    muted = !muted; store.set('muted', muted); syncSound(); this.blur();
    if (muted) engineStop();
    else { beep(784, 0.1, 'triangle', 0.05); if (mode && phase === 'run') engineStart(); }
  });

  /* ---------- scenes for screenshots + calibration sims ---------- */
  function arrange(n) {
    if (!road.length) buildRoad();
    engineStop();
    if (n === 1) {           // split-screen duel in the desert
      mode = 'duo'; setupRacers(4242);
      racers[0].pos = 1080 * SEG; racers[0].dist = racers[0].pos;
      racers[0].speed = MAXV * 0.92; racers[0].x = -0.35;
      racers[1].pos = 1092 * SEG; racers[1].dist = racers[1].pos;
      racers[1].speed = MAXV * 0.9; racers[1].x = 0.4;
      raceT = 24.5;
    } else if (n === 2) {    // neon night solo
      mode = 'solo'; setupRacers(777);
      racers[0].cp = 3;
      racers[0].pos = 1960 * SEG; racers[0].dist = racers[0].pos;
      racers[0].speed = MAXV * 0.95; racers[0].x = 0.25; racers[0].time = 41;
    } else {                 // sunset solo with traffic
      mode = 'solo'; setupRacers(12345);
      racers[0].pos = 320 * SEG; racers[0].dist = racers[0].pos;
      racers[0].speed = MAXV * 0.9; racers[0].x = -0.2; racers[0].time = 34;
    }
    phase = 'run'; paused = false; frozen = true;
    showStage(); updateHud(); draw();
  }
  window.__retro = {
    arrange: arrange,
    state: function () {
      return {
        mode: mode, phase: phase, raceT: raceT, seed: raceSeed, rid: rid,
        racers: racers.map(function (r) {
          return {
            name: r.name, pos: r.pos, seg: r.pos / SEG, x: r.x, speed: r.speed,
            steer: r.steer, crashes: r.crashes, finished: r.finished,
            finishT: r.finishT, time: r.time, cp: r.cp
          };
        }),
        peer: peer ? { pos: peer.pos, x: peer.x, age: peer.age } : null,
        peerView: mode === 'online' ? peerView() : null
      };
    },
    /* headless calibration: CPU level (or topOverride) over one duel */
    simCpu: function (lvl, seed, topOverride) {
      if (!road.length) buildRoad();
      var savedMode = mode, savedT = raceT;
      mode = 'cpu'; raceT = 0;
      var r = makeRacer('CPU', '#2a9ad8', '\u25A0', seed, false);
      var steps = 0;
      while (!r.finished && steps < 120 * 180) {
        raceT += STEP; steps++;
        cpuDrive(r, STEP, lvl, topOverride);
        stepRacer(r, STEP, false);
      }
      var out = { t: r.finishT, crashes: r.crashes, traffic: r.crashTraffic, side: r.crashSide, seg: r.pos / SEG };
      mode = savedMode; raceT = savedT;
      return out;
    },
    /* headless solo: autopilot until the clock runs out */
    simSolo: function (seed) {
      if (!road.length) buildRoad();
      var savedMode = mode, savedT = raceT;
      mode = 'solo'; raceT = 0;
      var r = makeRacer('Auto', '#e83a3a', '\u25CF', seed, false);
      var steps = 0;
      while (r.time > 0 && steps < 120 * 900) {
        raceT += STEP; steps++;
        cpuDrive(r, STEP, 2, 1.0);
        stepRacer(r, STEP, true);
      }
      var out = { km: kmOf(r.dist), cp: r.cp - 1, crashes: r.crashes, t: raceT };
      mode = savedMode; raceT = savedT;
      return out;
    }
  };

  if (!road.length) buildRoad();
  syncSegs();
  syncSound();
  updateRecord();
  resize();
})();
