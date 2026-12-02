// ================================================================
//  RETRO RACER — PewPlay
//  @bg #2a1040
//  @accent #ff5a8a
//  @files art.js
//  Corsa pseudo-3D in stile anni '80: strada a segmenti con curve e
//  colline, tramonto con sole a strisce, palme, cartelli e traffico.
//  Si guida contro il tempo: ogni checkpoint aggiunge secondi e
//  cambia paesaggio (costa, deserto, città di notte).
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;
  const GAME_ID = 'retro-racer';
  const SEG = 200, ROADW = 2000, RUMBLE = 3, LANES = 3, FOV = 100, CAMH = 1000, DRAW = 220;
  const MAXV = SEG * 60, ACCEL = MAXV / 5, BREAK = -MAXV, DECEL = -MAXV / 5, OFF_DECEL = -MAXV / 2, OFF_LIMIT = MAXV / 4, CENTRIF = 0.3;
  const CP_EVERY = 900, START_TIME = 40, CP_BONUS = 32;
  const THEMES = [
    { name: 'Sunset Coast', sky: ['#2a1040', '#8a2a7a', '#ff6a5a', '#ffc070'], sun: true, grass: ['#3a8a4a', '#348044'], rumble: ['#e8e8e8', '#c83a3a'], road: ['#6a6a72', '#646470'], hills: '#5a2a6a', hills2: '#3a1a4a', side: ['palm', 'palm', 'sign', 'bush'] },
    { name: 'Desert Highway', sky: ['#3a5ab0', '#7aa8e0', '#f2c890', '#f8e0b0'], sun: false, grass: ['#d8a860', '#cc9c56'], rumble: ['#f2f2f2', '#d84a2a'], road: ['#787068', '#726a62'], hills: '#b8603a', hills2: '#8a4a2a', side: ['cactus', 'rock', 'cactus', 'sign'] },
    { name: 'Neon Night', sky: ['#05040f', '#120a30', '#2a1050', '#4a1a6a'], sun: false, grass: ['#14142a', '#101024'], rumble: ['#ff3aa0', '#30e0ff'], road: ['#2a2a34', '#26262f'], hills: '#1a1040', hills2: '#0c0828', side: ['lamp', 'tower', 'lamp', 'sign'], night: true },
  ];

  let mode = 0, frozen = false, auto = false;
  let G = null, geo = {}, road = [];

  // ── PISTA ───────────────────────────────────────
  function buildRoad() {
    road = [];
    const lastY = () => (road.length ? road[road.length - 1].p2.y : 0);
    const add = (curve, y) => { const n = road.length; road.push({ i: n, p1: { z: n * SEG, y: lastY() }, p2: { z: (n + 1) * SEG, y }, curve, sprites: [], cars: [] }); };
    const ease = (a, b, t) => a + (b - a) * ((-Math.cos(t * Math.PI) / 2) + 0.5);
    const section = (enter, hold, leave, curve, hill) => { const y0 = lastY(), y1 = y0 + hill * SEG, tot = enter + hold + leave; for (let n = 0; n < enter; n++) add(ease(0, curve, n / enter), ease(y0, y1, n / tot)); for (let n = 0; n < hold; n++) add(curve, ease(y0, y1, (enter + n) / tot)); for (let n = 0; n < leave; n++) add(ease(curve, 0, n / leave), ease(y0, y1, (enter + hold + n) / tot)); };
    const rng = A.rng(1234);
    section(30, 30, 30, 0, 0);
    while (road.length < 9000) {
      const L = [25, 50, 80][Math.floor(rng() * 3)], c = (rng() < 0.5 ? -1 : 1) * [0, 2, 4, 6][Math.floor(rng() * 4)], h = [-40, -20, 0, 0, 20, 40][Math.floor(rng() * 6)];
      section(L, L, L, c, h);
    }
    // scenario ai lati
    for (let n = 20; n < road.length; n += 4 + Math.floor(rng() * 5)) {
      const th = THEMES[Math.floor(n / CP_EVERY) % THEMES.length], kind = th.side[Math.floor(rng() * th.side.length)];
      road[n].sprites.push({ kind, off: (rng() < 0.5 ? -1 : 1) * (1.3 + rng() * 1.6), seed: rng() });
    }
    for (let n = CP_EVERY; n < road.length; n += CP_EVERY) { road[n].sprites.push({ kind: 'gate', off: 0, seed: 0 }); }
  }
  const findSeg = z => road[Math.floor(z / SEG) % road.length];

  function newGame() {
    if (!road.length) buildRoad();
    const cars = [];
    for (let k = 0; k < 120; k++) { const z = (40 + k * 70 + Math.random() * 40) * SEG, c = { z, off: [-0.66, 0, 0.66][Math.floor(Math.random() * 3)] + rand(-0.1, 0.1), speed: MAXV * rand(0.28, 0.55), col: PP.pick(['#2a6ad8', '#e8c22a', '#30b070', '#e8e8f0', '#8a3ad8', '#e87a2a']), kind: Math.random() < 0.2 ? 'truck' : 'car' }; cars.push(c); }
    for (const s of road) s.cars = [];
    for (const c of cars) findSeg(c.z).cars.push(c);
    G = { pos: 0, x: 0, speed: 0, time: START_TIME, dist: 0, cars, cp: 1, over: false, steer: 0, input: { l: false, r: false, up: true, down: false }, shake: 0, msg: 'GO!', msgT: 1.2, bounce: 0, best: 0, crashes: 0 };
  }
  function prep() { newGame(); }
  function start() { prep(); store.set('played', store.get('played', 0) + 1); }

  // ── FISICA ──────────────────────────────────────
  function update(dt) {
    if (!G) return;
    G.msgT -= dt; G.shake = Math.max(0, G.shake - dt);
    if (frozen || G.over) return;
    dt = Math.min(dt, 1 / 30);
    const seg = findSeg(G.pos + CAMH * 0.84 * 0), ratio = G.speed / MAXV;
    // auto-pilota per le demo
    if (auto) { const s = findSeg(G.pos + SEG * 8); G.input.l = G.x > -s.curve * 0.12 + 0.15; G.input.r = G.x < -s.curve * 0.12 - 0.15; }
    const dx = dt * 2 * ratio;
    G.steer = lerp(G.steer, G.input.l ? -1 : G.input.r ? 1 : 0, Math.min(1, dt * 10));
    G.x += G.steer * dx;
    G.x -= dx * ratio * seg.curve * CENTRIF;
    if (G.input.down) G.speed += BREAK * dt; else if (G.input.up) G.speed += ACCEL * dt; else G.speed += DECEL * dt;
    if ((G.x < -1 || G.x > 1) && G.speed > OFF_LIMIT) { G.speed += OFF_DECEL * dt; G.shake = 0.05; }
    // ostacoli a bordo strada
    for (const sp of seg.sprites) { if (sp.kind === 'gate') continue; const w = 0.35; if (Math.abs(G.x - sp.off) < w && G.speed > MAXV * 0.15) { G.speed = MAXV / 6; G.x = sp.off + (G.x < sp.off ? -w : w) * 1.05; G.shake = 0.4; sfx.noise(0.3, 0.15, 400); G.crashes++; } }
    // traffico
    for (const c of G.cars) {
      const before = findSeg(c.z);
      c.z += c.speed * dt; if (c.z >= road.length * SEG) c.z -= road.length * SEG;
      const after = findSeg(c.z); if (before !== after) { before.cars.splice(before.cars.indexOf(c), 1); after.cars.push(c); }
      const dz = c.z - G.pos;
      if (dz > 0 && dz < SEG * 1.1 && Math.abs(c.off - G.x) < 0.42 && G.speed > c.speed) { G.speed = c.speed * 0.6; G.pos = c.z - SEG * 1.15; G.shake = 0.5; sfx.noise(0.35, 0.2, 500); sfx.tone(120, 0.2, 'square', 0.08); G.crashes++; }
    }
    G.x = clamp(G.x, -3, 3); G.speed = clamp(G.speed, 0, MAXV);
    G.pos += G.speed * dt; G.dist += G.speed * dt;
    // checkpoint
    const segN = Math.floor(G.pos / SEG);
    if (segN >= G.cp * CP_EVERY) { G.cp++; G.time += CP_BONUS; G.msg = `CHECKPOINT +${CP_BONUS}s`; G.msgT = 2; sfx.win(); }
    G.time -= dt; if (G.time <= 0) { G.time = 0; finish(); }
    // motore
    G.engT = (G.engT || 0) - dt; if (G.engT <= 0 && !auto) { G.engT = 0.09; sfx.tone(60 + ratio * 140, 0.1, 'sawtooth', 0.025); }
  }
  function finish() {
    G.over = true;
    const km = (G.dist / SEG / 50).toFixed(1), best = store.get('best', 0), rec = +km > best; if (rec) store.set('best', +km);
    sfx.lose(); PP.game.overDelay = 600;
    PP.result({ title: rec ? 'New distance record!' : 'Time up!', score: km, label: 'km driven', record: rec && best > 0, best: Math.max(best, +km), stats: [{ label: 'Checkpoints', value: G.cp - 1 }, { label: 'Crashes', value: G.crashes }] });
  }

  // ── RENDERING ───────────────────────────────────
  function project(p, camX, camY, camZ, W, H, depth) {
    const cx = (p.x || 0) - camX, cy = p.y - camY, cz = p.z - camZ, s = depth / cz;
    p.sx = Math.round(W / 2 + s * cx * W / 2); p.sy = Math.round(H / 2 - s * cy * H / 2); p.sw = Math.round(s * ROADW * W / 2); p.scale = s;
  }
  function quad(ctx, x1, y1, w1, x2, y2, w2, col) { ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(x1 - w1, y1); ctx.lineTo(x2 - w2, y2); ctx.lineTo(x2 + w2, y2); ctx.lineTo(x1 + w1, y1); ctx.closePath(); ctx.fill(); }
  function background(ctx, W, H, th, horizon, curveShift) {
    A.drawSprite(ctx, 'rrsky' + th.name, 0, 0, W, H, (c, w, h) => {
      const g = c.createLinearGradient(0, 0, 0, h * 0.55); th.sky.forEach((col, i) => g.addColorStop(i / (th.sky.length - 1), col)); c.fillStyle = g; c.fillRect(0, 0, w, h);
      if (th.sun) { const sx = w / 2, sy = h * 0.42, r = h * 0.17; const sg = c.createLinearGradient(0, sy - r, 0, sy + r); sg.addColorStop(0, '#fff2a0'); sg.addColorStop(1, '#ff4a7a'); c.fillStyle = sg; c.beginPath(); c.arc(sx, sy, r, 0, 7); c.fill(); for (let k = 0; k < 7; k++) { c.fillStyle = th.sky[2]; c.fillRect(sx - r, sy + k * r * 0.13 + r * 0.05, r * 2, r * 0.03 + k * 0.6); } A.glow(c, sx, sy, r * 2.2, '#ff8a6a', 0.35); }
      if (th.night) { const r = A.rng(3); for (let i = 0; i < 160; i++) { c.fillStyle = `rgba(255,255,255,${r() * 0.8})`; c.fillRect(r() * w, r() * h * 0.45, 1.5, 1.5); } c.fillStyle = '#e8e0ff'; c.beginPath(); c.arc(w * 0.78, h * 0.14, h * 0.05, 0, 7); c.fill(); }
      if (!th.sun && !th.night) for (let i = 0; i < 6; i++) { const x = (i * 0.19 + 0.05) * w, y = h * (0.08 + (i % 3) * 0.06); c.fillStyle = 'rgba(255,255,255,.7)'; for (let k = 0; k < 5; k++) { c.beginPath(); c.ellipse(x + k * 22, y + Math.sin(k) * 4, 34, 12, 0, 0, 7); c.fill(); } }
    });
    // montagne in parallasse
    for (const [col, amp, f, sh] of [[th.hills2, 0.16, 0.004, 0.2], [th.hills, 0.1, 0.007, 0.5]]) {
      ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(0, horizon + 2);
      for (let x = 0; x <= W; x += 8) { const u = x + curveShift * sh; ctx.lineTo(x, horizon - H * amp * (0.45 + 0.35 * Math.sin(u * f) + 0.2 * Math.sin(u * f * 2.7 + 1))); }
      ctx.lineTo(W, horizon + 2); ctx.closePath(); ctx.fill();
      if (th.night && col === th.hills) { ctx.fillStyle = 'rgba(255,220,120,.55)'; for (let x = 0; x < W; x += 13) { const u = x + curveShift * sh, top = horizon - H * amp * (0.45 + 0.35 * Math.sin(u * f) + 0.2 * Math.sin(u * f * 2.7 + 1)); if (Math.sin(u * 3.1) > 0.3) ctx.fillRect(x, top + 6 + (Math.abs(Math.sin(u)) * (horizon - top - 10)), 2, 2); } }
    }
  }
  function sprite(ctx, sp, x, y, s, W, clipY) {
    // s = scala di proiezione; dimensioni in unità di mondo
    const k = s * W / 2;
    ctx.save(); if (clipY) { ctx.beginPath(); ctx.rect(0, 0, W, clipY); ctx.clip(); }
    const r = sp.seed;
    if (sp.kind === 'palm') {
      const h = 1500 * k, w = 80 * k; ctx.strokeStyle = '#7a5030'; ctx.lineWidth = Math.max(1, w); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x + h * 0.15 * (r - 0.5) * 2, y - h * 0.5, x + h * 0.1, y - h); ctx.stroke();
      ctx.fillStyle = '#2a8a4a'; for (let i = 0; i < 7; i++) { const a = -Math.PI / 2 + (i - 3) * 0.5; ctx.save(); ctx.translate(x + h * 0.1, y - h); ctx.rotate(a + Math.PI / 2); ctx.beginPath(); ctx.ellipse(h * 0.18, 0, h * 0.2, h * 0.04, 0.3, 0, 7); ctx.fill(); ctx.restore(); }
    } else if (sp.kind === 'cactus') {
      const h = 700 * k, w = 110 * k; ctx.fillStyle = '#3a7a3a'; ctx.beginPath(); ctx.roundRect(x - w / 2, y - h, w, h, w / 2); ctx.fill(); ctx.beginPath(); ctx.roundRect(x - w * 1.6, y - h * 0.7, w * 0.8, h * 0.35, w / 2); ctx.fill(); ctx.fillRect(x - w * 1.2, y - h * 0.4, w * 0.9, w * 0.6); ctx.beginPath(); ctx.roundRect(x + w * 0.8, y - h * 0.85, w * 0.8, h * 0.4, w / 2); ctx.fill(); ctx.fillRect(x + w * 0.4, y - h * 0.5, w * 0.9, w * 0.6); ctx.fillStyle = 'rgba(255,255,255,.15)'; ctx.fillRect(x - w * 0.25, y - h, w * 0.15, h);
    } else if (sp.kind === 'rock') {
      const w = 500 * k, h = 300 * k; ctx.fillStyle = '#a85a3a'; ctx.beginPath(); ctx.moveTo(x - w / 2, y); ctx.lineTo(x - w * 0.35, y - h * 0.8); ctx.lineTo(x, y - h); ctx.lineTo(x + w * 0.4, y - h * 0.6); ctx.lineTo(x + w / 2, y); ctx.fill(); ctx.fillStyle = 'rgba(0,0,0,.2)'; ctx.beginPath(); ctx.moveTo(x, y - h); ctx.lineTo(x + w * 0.4, y - h * 0.6); ctx.lineTo(x + w / 2, y); ctx.lineTo(x, y); ctx.fill();
    } else if (sp.kind === 'bush') {
      const w = 400 * k; ctx.fillStyle = '#2a6a3a'; for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(x + (i - 1.5) * w * 0.22, y - w * 0.2 - (i % 2) * w * 0.08, w * 0.22, 0, 7); ctx.fill(); }
    } else if (sp.kind === 'sign') {
      const w = 600 * k, h = 900 * k; ctx.fillStyle = '#555'; ctx.fillRect(x - w * 0.4, y - h, w * 0.05, h); ctx.fillRect(x + w * 0.35, y - h, w * 0.05, h);
      ctx.fillStyle = r < 0.5 ? '#1f6a3a' : '#2a4aa8'; ctx.fillRect(x - w / 2, y - h, w, h * 0.42); ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, w * 0.02); ctx.strokeRect(x - w / 2 + 3, y - h + 3, w - 6, h * 0.42 - 6);
      if (w > 30) { ctx.fillStyle = '#fff'; ctx.font = `800 ${w * 0.13}px ${PP.FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(r < 0.33 ? 'OCEAN DRIVE' : r < 0.66 ? 'NEXT EXIT' : 'TURBO CITY', x, y - h * 0.79); }
    } else if (sp.kind === 'lamp') {
      const h = 1300 * k, w = 40 * k, dir = sp.off < 0 ? 1 : -1; ctx.fillStyle = '#3a3a4a'; ctx.fillRect(x - w / 2, y - h, w, h); ctx.fillRect(x, y - h, dir * h * 0.25, w); ctx.fillStyle = '#ffe8a0'; ctx.fillRect(x + dir * h * 0.2 - w, y - h + w, w * 2, w * 0.6);
      ctx.globalCompositeOperation = 'lighter'; A.glow(ctx, x + dir * h * 0.2, y - h + w, h * 0.3, '#ffcc66', 0.35);
    } else if (sp.kind === 'tower') {
      const w = 900 * k, h = 2800 * k * (0.7 + r * 0.6); ctx.fillStyle = '#1a1a2e'; ctx.fillRect(x - w / 2, y - h, w, h);
      if (w > 12) for (let yy = y - h + w * 0.1; yy < y - w * 0.1; yy += w * 0.14) for (let xx = x - w * 0.4; xx < x + w * 0.4; xx += w * 0.16) if (Math.sin(xx * 13 + yy * 7 + r * 50) > 0.1) { ctx.fillStyle = Math.sin(xx + yy) > 0.6 ? '#ff5aa8' : '#ffd870'; ctx.fillRect(xx, yy, w * 0.07, w * 0.06); }
    } else if (sp.kind === 'gate') {
      const w = ROADW * 2.3 * k, h = 1500 * k, t = 120 * k;
      ctx.fillStyle = '#e8e8e8'; ctx.fillRect(x - w / 2 - t, y - h, t, h); ctx.fillRect(x + w / 2, y - h, t, h);
      ctx.fillStyle = '#1a1a1a'; ctx.fillRect(x - w / 2 - t, y - h - t * 2.5, w + t * 2, t * 2.5);
      for (let i = 0; i < 20; i++) { ctx.fillStyle = i % 2 ? '#fff' : '#1a1a1a'; ctx.fillRect(x - w / 2 - t + i * (w + t * 2) / 20, y - h - t * 2.5, (w + t * 2) / 20, t * 1.2); }
      if (w > 60) { ctx.fillStyle = '#ffd23f'; ctx.font = `900 ${t * 1.0}px ${PP.FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('CHECKPOINT', x, y - h - t * 0.65); }
    }
    ctx.restore();
  }
  function carSprite(ctx, x, y, s, W, col, kind, player, steer, night) {
    const k = s * W / 2, w = (kind === 'truck' ? 620 : 520) * k, h = (kind === 'truck' ? 520 : 300) * k;
    ctx.save(); ctx.translate(x, y); if (player) ctx.rotate(steer * 0.03);
    A.shadow(ctx, 0, 0, w * 0.55, h * 0.12, 0.45);
    if (kind === 'truck') {
      const g = ctx.createLinearGradient(-w / 2, 0, w / 2, 0); g.addColorStop(0, A.shade(col, -0.3)); g.addColorStop(0.5, col); g.addColorStop(1, A.shade(col, -0.35));
      ctx.fillStyle = g; ctx.fillRect(-w / 2, -h, w, h * 0.88); ctx.fillStyle = 'rgba(0,0,0,.25)'; for (let i = 1; i < 4; i++) ctx.fillRect(-w / 2 + i * w / 4, -h, 2, h * 0.88);
      ctx.fillStyle = '#222'; ctx.fillRect(-w * 0.45, -h * 0.12, w * 0.15, h * 0.12); ctx.fillRect(w * 0.3, -h * 0.12, w * 0.15, h * 0.12);
      ctx.fillStyle = '#ff3030'; ctx.fillRect(-w * 0.46, -h * 0.26, w * 0.08, h * 0.06); ctx.fillRect(w * 0.38, -h * 0.26, w * 0.08, h * 0.06);
    } else {
      // vista posteriore di una sportiva anni '80
      ctx.fillStyle = '#1a1a1a'; ctx.fillRect(-w * 0.47, -h * 0.28, w * 0.2, h * 0.28); ctx.fillRect(w * 0.27, -h * 0.28, w * 0.2, h * 0.28);
      const g = ctx.createLinearGradient(0, -h, 0, 0); g.addColorStop(0, A.shade(col, 0.25)); g.addColorStop(0.6, col); g.addColorStop(1, A.shade(col, -0.4));
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(-w / 2, -h * 0.18); ctx.lineTo(-w / 2, -h * 0.55); ctx.lineTo(-w * 0.34, -h * 0.68); ctx.lineTo(w * 0.34, -h * 0.68); ctx.lineTo(w / 2, -h * 0.55); ctx.lineTo(w / 2, -h * 0.18); ctx.closePath(); ctx.fill();
      ctx.fillStyle = A.shade(col, -0.15); ctx.beginPath(); ctx.moveTo(-w * 0.3, -h * 0.68); ctx.lineTo(-w * 0.22, -h); ctx.lineTo(w * 0.22, -h); ctx.lineTo(w * 0.3, -h * 0.68); ctx.fill();
      ctx.fillStyle = '#1a2a3a'; ctx.beginPath(); ctx.moveTo(-w * 0.26, -h * 0.7); ctx.lineTo(-w * 0.2, -h * 0.94); ctx.lineTo(w * 0.2, -h * 0.94); ctx.lineTo(w * 0.26, -h * 0.7); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.beginPath(); ctx.moveTo(-w * 0.18, -h * 0.92); ctx.lineTo(-w * 0.08, -h * 0.92); ctx.lineTo(-w * 0.16, -h * 0.72); ctx.lineTo(-w * 0.24, -h * 0.72); ctx.fill();
      ctx.fillStyle = '#1a1a1a'; ctx.fillRect(-w * 0.44, -h * 0.5, w * 0.88, h * 0.16);
      ctx.fillStyle = '#ff2a2a'; ctx.fillRect(-w * 0.42, -h * 0.48, w * 0.24, h * 0.12); ctx.fillRect(w * 0.18, -h * 0.48, w * 0.24, h * 0.12);
      if (player || night) { ctx.globalCompositeOperation = 'lighter'; A.glow(ctx, -w * 0.3, -h * 0.42, w * 0.25, '#ff3030', player ? 0.3 : 0.45); A.glow(ctx, w * 0.3, -h * 0.42, w * 0.25, '#ff3030', player ? 0.3 : 0.45); ctx.globalCompositeOperation = 'source-over'; }
      ctx.fillStyle = '#e8e8e8'; ctx.fillRect(-w * 0.1, -h * 0.32, w * 0.2, h * 0.08);
      if (player) { ctx.fillStyle = '#222'; ctx.fillRect(-w * 0.42, -h * 0.98, w * 0.84, h * 0.06); ctx.fillRect(-w * 0.4, -h * 0.98, w * 0.04, h * 0.25); ctx.fillRect(w * 0.36, -h * 0.98, w * 0.04, h * 0.25); }
    }
    ctx.restore();
  }
  function draw(ctx, W, H) {
    if (!G) prep();
    const th = THEMES[(G.cp - 1) % THEMES.length], depth = 1 / Math.tan((FOV / 2) * Math.PI / 180);
    const base = findSeg(G.pos), baseI = base.i, pct = (G.pos % SEG) / SEG, playerY = lerp(base.p1.y, base.p2.y, pct), camY = playerY + CAMH, camX = G.x * ROADW;
    const sh = G.shake > 0 ? rand(-1, 1) * G.shake * 12 : 0;
    ctx.save(); ctx.translate(sh, sh * 0.5);
    G.curveAcc = (G.curveAcc || 0) + base.curve * G.speed / MAXV * 0.6;
    background(ctx, W, H, th, H / 2 + 6, -G.curveAcc * 6 - G.x * 40);
    let maxy = H, x = 0, dx = -(base.curve * pct);
    const segs = [];
    for (let n = 0; n < DRAW; n++) {
      const seg = road[(baseI + n) % road.length], looped = seg.i < baseI, camZ = G.pos - (looped ? road.length * SEG : 0);
      const p1 = { z: seg.p1.z, y: seg.p1.y, x: 0 }, p2 = { z: seg.p2.z, y: seg.p2.y, x: 0 };
      project(p1, camX - x, camY, camZ, W, H, depth); project(p2, camX - x - dx, camY, camZ, W, H, depth);
      x += dx; dx += seg.curve;
      seg.clip = maxy; segs.push({ seg, p1, p2 });
      if (p1.scale <= 0 || p2.sy >= maxy || p2.sy >= p1.sy) continue;
      const alt = Math.floor(seg.i / RUMBLE) % 2, fog = clamp(n / DRAW, 0, 1);
      const segTheme = THEMES[Math.floor(seg.i / CP_EVERY) % THEMES.length];
      ctx.fillStyle = segTheme.grass[alt]; ctx.fillRect(0, p2.sy, W, p1.sy - p2.sy);
      const r1 = p1.sw / Math.max(6, 2 * LANES), r2 = p2.sw / Math.max(6, 2 * LANES);
      quad(ctx, p1.sx, p1.sy, p1.sw + r1, p2.sx, p2.sy, p2.sw + r2, segTheme.rumble[alt]);
      quad(ctx, p1.sx, p1.sy, p1.sw, p2.sx, p2.sy, p2.sw, segTheme.road[alt]);
      if (alt) { const l1 = p1.sw / 32, l2 = p2.sw / 32, lw1 = p1.sw * 2 / LANES, lw2 = p2.sw * 2 / LANES; for (let l = 1; l < LANES; l++) quad(ctx, p1.sx - p1.sw + lw1 * l, p1.sy, l1, p2.sx - p2.sw + lw2 * l, p2.sy, l2, segTheme.night ? '#ffd23f' : '#f2f2f2'); }
      if (seg.i % CP_EVERY === 0 && seg.i) quad(ctx, p1.sx, p1.sy, p1.sw, p2.sx, p2.sy, p2.sw, '#f2f2f2');
      if (fog > 0.55) { ctx.fillStyle = A.alpha(th.sky[th.sky.length - 1], (fog - 0.55) * 1.2); ctx.fillRect(0, p2.sy, W, p1.sy - p2.sy); }
      maxy = p2.sy;
    }
    // oggetti e auto, dal fondo verso la camera
    for (let n = segs.length - 1; n > 0; n--) {
      const { seg, p1 } = segs[n]; if (p1.scale <= 0) continue;
      for (const sp of seg.sprites) sprite(ctx, sp, p1.sx + p1.scale * sp.off * ROADW * W / 2, p1.sy, p1.scale, W, seg.clip);
      for (const c of seg.cars) { const pc = (c.z % SEG) / SEG, s = lerp(segs[n].p1.scale, segs[n].p2.scale, pc), sx = lerp(segs[n].p1.sx, segs[n].p2.sx, pc) + s * c.off * ROADW * W / 2, sy = lerp(segs[n].p1.sy, segs[n].p2.sy, pc); if (sy < seg.clip + 40) carSprite(ctx, sx, sy, s, W, c.col, c.kind, false, 0, th.night); }
    }
    // auto del giocatore
    const ps = depth / CAMH * 0.84, bounce = G.speed > 0 ? Math.sin(PP.time * 30) * G.speed / MAXV * 1.5 : 0;
    carSprite(ctx, W / 2, H - 14 + bounce, ps * 1.15, W, '#e83a3a', 'car', true, G.steer, th.night);
    if (G.speed > MAXV * 0.7 && (G.x < -1 || G.x > 1)) PP.burst(W / 2 + rand(-60, 60), H - 20, th.grass[0], 1, 80, 3, 0.4, 300);
    ctx.restore();
    // HUD
    const mph = Math.round(G.speed / MAXV * 180);
    A.panel(ctx, 12, 10, 150, 54, 12, '#140a22', { depth: 3 });
    PP.text(`${Math.ceil(G.time)}`, 30, 37, 28, G.time < 10 ? '#ff5a5a' : '#ffd23f', 'left', 900); PP.text('TIME', 30, 58, 9, 'rgba(255,255,255,.5)', 'left', 800);
    PP.text(`${mph}`, 146, 32, 20, '#30e0ff', 'right', 900); PP.text('MPH', 146, 52, 9, 'rgba(255,255,255,.5)', 'right', 800);
    PP.text(`${(G.dist / SEG / 50).toFixed(1)} km · ${th.name}`, W / 2, 26, 13, '#fff', 'center', 850);
    const toCp = G.cp * CP_EVERY - Math.floor(G.pos / SEG); PP.text(`Checkpoint in ${(toCp / 50).toFixed(1)} km`, W / 2, 44, 11, 'rgba(255,255,255,.7)', 'center', 750);
    if (G.msgT > 0) { ctx.globalAlpha = clamp(G.msgT, 0, 1); PP.text(G.msg, W / 2 + 3, H * 0.33 + 3, 46, 'rgba(0,0,0,.5)', 'center', 900); PP.text(G.msg, W / 2, H * 0.33, 46, '#ffd23f', 'center', 900); ctx.globalAlpha = 1; }
    if (G.dist < SEG * 120 && !auto && !frozen) PP.text('Hold left or right to steer · bottom centre to brake', W / 2, H - 16, 12, '#fff', 'center', 800);
    PP.drawFx();
  }

  // ── INPUT ───────────────────────────────────────
  const touches = new Map();
  function applyTouches() { G.input.l = G.input.r = G.input.down = false; for (const p of touches.values()) { if (p.y > PP.H * 0.75 && Math.abs(p.x - PP.W / 2) < PP.W * 0.15) G.input.down = true; else if (p.x < PP.W / 2) G.input.l = true; else G.input.r = true; } G.input.up = !G.input.down || G.keyUp; }
  function pointerDown(p) { if (!G || auto) return; touches.set(p.id ?? 0, { x: p.x, y: p.y }); applyTouches(); }
  function pointerMove(p) { if (!G || !touches.has(p.id ?? 0)) return; touches.set(p.id ?? 0, { x: p.x, y: p.y }); applyTouches(); }
  function pointerUp(p) { if (!G) return; touches.delete(p.id ?? 0); if (p.id === undefined) touches.clear(); applyTouches(); }
  function keyDown(code) { if (!G || auto) return; if (code === 'ArrowLeft' || code === 'KeyA') G.input.l = true; if (code === 'ArrowRight' || code === 'KeyD') G.input.r = true; if (code === 'ArrowDown' || code === 'KeyS' || code === 'Space') { G.input.down = true; G.input.up = false; } }
  function keyUp(code) { if (!G) return; if (code === 'ArrowLeft' || code === 'KeyA') G.input.l = false; if (code === 'ArrowRight' || code === 'KeyD') G.input.r = false; if (code === 'ArrowDown' || code === 'KeyS' || code === 'Space') { G.input.down = false; G.input.up = true; } }

  function demo(n) {
    start(); auto = true; frozen = false;
    G.cp = n; G.pos = ((n - 1) * CP_EVERY + [0, 160, 340, 520][n]) * SEG; G.dist = G.pos; G.speed = MAXV * 0.85; G.x = [0, -0.3, 0.4, 0][n]; G.msgT = 0; G.time = [0, 34, 21, 47][n];
    for (let k = 0; k < 120; k++) update(1 / 60);
    frozen = true;
  }
  function icon(c, S) {
    const th = THEMES[0], g = c.createLinearGradient(0, 0, 0, S * 0.55); th.sky.forEach((col, i) => g.addColorStop(i / 3, col)); c.fillStyle = g; c.fillRect(0, 0, S, S);
    const sg = c.createLinearGradient(0, S * 0.2, 0, S * 0.55); sg.addColorStop(0, '#fff2a0'); sg.addColorStop(1, '#ff4a7a'); c.fillStyle = sg; c.beginPath(); c.arc(S / 2, S * 0.42, S * 0.2, 0, 7); c.fill();
    for (let k = 0; k < 5; k++) { c.fillStyle = th.sky[2]; c.fillRect(S * 0.3, S * 0.45 + k * S * 0.025, S * 0.4, S * 0.006 + k * 1); }
    c.fillStyle = '#3a8a4a'; c.fillRect(0, S * 0.55, S, S); c.fillStyle = '#6a6a72'; c.beginPath(); c.moveTo(S * 0.47, S * 0.55); c.lineTo(S * 0.53, S * 0.55); c.lineTo(S * 0.95, S); c.lineTo(S * 0.05, S); c.fill();
    c.fillStyle = '#fff'; c.beginPath(); c.moveTo(S * 0.497, S * 0.6); c.lineTo(S * 0.503, S * 0.6); c.lineTo(S * 0.51, S * 0.72); c.lineTo(S * 0.49, S * 0.72); c.fill();
    carSprite(c, S / 2, S * 0.97, 0.0011, S, '#e83a3a', 'car', true, 0, false);
  }

  PP.run({
    id: GAME_ID,
    title: 'Retro Racer',
    intro: 'Floor it down the endless highway before the clock runs out.\nReach each checkpoint for extra time, and the scenery changes from coast to desert to neon city.',
    stats: () => [{ label: 'Best', value: `${store.get('best', 0)} km`, hi: true }, { label: 'Races', value: store.get('played', 0) }],
    playLabel: 'Start engine',
    pauseText: () => `${(G.dist / SEG / 50).toFixed(1)} km`,
    start() { auto = false; frozen = false; start(); },
    update, draw, pointerDown, pointerMove, pointerUp, keyDown, keyUp, demo, icon,
  });
  void mode;
})();
