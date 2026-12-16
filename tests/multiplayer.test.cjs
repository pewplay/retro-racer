// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// retro-racer online relay, finto Firebase semantica RTDB vera, diretto off.
// Due gare complete 36 km (clock performance.now x4 => countdown 2,4 s ->
// 0,6 s reali, gara ~45-60 s -> ~12-15 s reali) + rivincita doppio consenso
// (ospite accetta per primo) giocata fino in fondo, vincitore invertito.
// Vincitore sterza verso il centro leggendo la propria x dalle sonde
// __pewplayNetProbes (tasti veri), perdente tiene il freno: l'host arbitro
// decide col timeout di 3 s dopo il primo arrivo (tempo perdente 0 -> "—").
// Gara 1 vince host, gara 2 vince ospite (evento fin in relay esercitato).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
let errCount = 0;
function logErr(s) { errCount++; if (logs.length < 25) logs.push(s); }

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    const orig = performance.now.bind(performance);
    performance.now = () => orig() * 4;   // gara ~50 s -> ~12,5 s reali, countdown 2,4 s -> 0,6 s
    try { localStorage.setItem('retro-racer:muted', 'true'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logErr(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logErr(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');

  const dom = p => p.evaluate(() => ({
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    title: document.getElementById('ov-title').textContent,
    name: document.getElementById('ov-name').textContent,
    text: document.getElementById('ov-text').textContent,
    primary: document.getElementById('ov-primary').textContent,
    hud: document.getElementById('scoreboard').textContent,
    live: document.getElementById('live').textContent,
    stats: window.__pewplayNetStats ? window.__pewplayNetStats() : null,
    p0: window.__pewplayNetProbes && window.__pewplayNetProbes.p0 ? window.__pewplayNetProbes.p0() : null,
    p1: window.__pewplayNetProbes && window.__pewplayNetProbes.p1 ? window.__pewplayNetProbes.p1() : null,
  }));
  // join: sonde presenti e posizioni iniziali identiche sui due schermi
  let joinH = null, joinG = null;
  for (let i = 0; i < 80; i++) {
    const [h, g] = await Promise.all([dom(host), dom(guest)]);
    if (h.p0 && h.p1 && g.p0 && g.p1 && h.stats && g.stats) { joinH = h; joinG = g; break; }
    await sleep(150);
  }
  console.log('join HOST p0', JSON.stringify(joinH && joinH.p0), 'p1', JSON.stringify(joinH && joinH.p1),
    'GUEST p0', JSON.stringify(joinG && joinG.p0), 'p1', JSON.stringify(joinG && joinG.p1), 'errors', errCount);
  logs.slice(0, 5).forEach(l => console.log(l));
  for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });

  async function playRace(label, winner) {
    const t0 = Date.now();
    const winnerPage = winner === 'host' ? host : guest;
    const loserPage = winner === 'host' ? guest : host;
    await loserPage.keyboard.down('ArrowDown');   // perdente frenato al via
    let held = null, maxWinnerSeg = 0, rivalSeenMoving = false;
    for (let i = 0; i < 900; i++) {
      const [h, g] = await Promise.all([dom(host), dom(guest)]);
      const w = winner === 'host' ? h : g;
      const own = winner === 'host' ? w.p0 : w.p1;      // [segmenti, x] propria auto
      const rivalOnWinner = winner === 'host' ? w.p1 : w.p0;
      if (own) maxWinnerSeg = Math.max(maxWinnerSeg, own[0]);
      if (rivalOnWinner && rivalOnWinner[0] > 5) rivalSeenMoving = true;
      if (h.overlay && g.overlay && /win/.test(h.name) && /win/.test(g.name)) {
        if (held) await winnerPage.keyboard.up(held);
        await loserPage.keyboard.up('ArrowDown');
        console.log(label, 'finished in', ((Date.now() - t0) / 1000).toFixed(1), 's maxWinnerSeg', Math.round(maxWinnerSeg),
          'HOST', h.name, '|', h.text, '|', h.primary,
          ' GUEST', g.name, '|', g.text, '|', g.primary, 'errors', errCount);
        return { h, g, maxWinnerSeg, rivalSeenMoving };
      }
      // sterza verso il centro strada (x=0) con tasti veri
      if (own && !w.overlay) {
        const want = own[1] > 0.12 ? 'ArrowLeft' : own[1] < -0.12 ? 'ArrowRight' : null;
        if (want !== held) {
          if (held) await winnerPage.keyboard.up(held);
          if (want) await winnerPage.keyboard.down(want);
          held = want;
        }
      }
      await sleep(90);
    }
    if (held) await winnerPage.keyboard.up(held);
    await loserPage.keyboard.up('ArrowDown');
    console.log(label, 'TIMEOUT', JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  const end1 = await playRace('race1', 'host');

  let rematchStarted = false, end2 = null;
  if (end1) {
    await guest.click('#ov-primary');
    await sleep(900);
    const gWait = await dom(guest);
    console.log('rematch guest waiting:', gWait.overlay, '|', gWait.name, '|', gWait.primary, 'errors', errCount);
    await host.click('#ov-primary');
    for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    for (let i = 0; i < 80 && !rematchStarted; i++) {
      const [h, g] = await Promise.all([dom(host), dom(guest)]);
      if (!h.overlay && !g.overlay) rematchStarted = true;
      else await sleep(150);
    }
    console.log('rematch started:', rematchStarted, 'errors', errCount);
    if (rematchStarted) end2 = await playRace('race2', 'guest');
  }

  const mirrored = (e, winner) => {
    if (!e) return false;
    // testo: "You 45.2 s · Rival — · crashes N" (crashes propri, non specchiati)
    const mh = e.h.text.match(/^You ([\d.]+|—)(?: s)? · Rival ([\d.]+|—)(?: s)? · crashes \d+$/);
    const mg = e.g.text.match(/^You ([\d.]+|—)(?: s)? · Rival ([\d.]+|—)(?: s)? · crashes \d+$/);
    if (!mh || !mg) return false;
    const timesOk = mh[1] === mg[2] && mh[2] === mg[1];
    const winOk = winner === 'host'
      ? (e.h.name === 'You win the race!' && e.g.name === 'Rival wins the race' && mh[1] !== '—' && mh[2] === '—')
      : (e.h.name === 'Rival wins the race' && e.g.name === 'You win the race!' && mh[2] !== '—' && mh[1] === '—');
    return timesOk && winOk && e.maxWinnerSeg >= 1750;
  };
  const statsH = (await dom(host)).stats, statsG = (await dom(guest)).stats;
  console.log('stats HOST', JSON.stringify(statsH), 'GUEST', JSON.stringify(statsG));
  const ok = !!(joinH && joinG && end1 && end2 && rematchStarted && mirrored(end1, 'host') && mirrored(end2, 'guest')
    && statsH && statsG && statsH.direct === false && statsG.direct === false);
  console.log('complete:', ok, 'mirrored1', mirrored(end1, 'host'), 'mirrored2', mirrored(end2, 'guest'));
  console.log('ERRORS', errCount);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && errCount === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
