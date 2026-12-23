// Plays The Workshop inside Gesture Lab with made up hands sent through the real gesture code.
// Usage: node tests/hands.js [folder for screenshots]
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = process.argv[2];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const fails = [];
const ok = (c, m) => { console.log((c ? 'pass  ' : 'FAIL  ') + m); if (!c) fails.push(m); };

// 21 hand points for a gesture. x and y are the palm, roll leans the hand to the right.
function hand(g, x, y, roll = 0) {
  const s = 95, up = { point: [1], pinch: [], open: [1, 2, 3, 4], fist: [], peace: [1, 2] }[g];
  const p = [[0, 0.5]];
  p.push([-0.3, 0.3], [-0.45, 0.1], [-0.5, -0.1], [-0.55, -0.25]);
  [-0.25, 0, 0.2, 0.4].forEach((fx, i) => {
    const y0 = -0.5 + i * 0.05, on = up.includes(i + 1);
    p.push([fx, y0], ...(on ? [[fx, y0 - 0.4], [fx, y0 - 0.65], [fx, y0 - 0.9]] : [[fx, y0 - 0.25], [fx, y0 + 0.1], [fx, y0 + 0.35]]));
  });
  if (g === 'pinch') { p[8] = [-0.35, -0.7]; p[4] = [-0.4, -0.65]; }
  const c = Math.cos(roll * Math.PI / 180), n = Math.sin(roll * Math.PI / 180);
  return p.map(([a, b]) => ({ x: x + (a * c - b * n) * s, y: y + (a * n + b * c) * s }));
}

(async () => {
  const server = http.createServer((q, r) => {
    const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': TYPES[path.extname(f)] || 'text/plain' }); r.end(d); });
  }).listen(0);
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install(); await page.goto(url);
  const wait = (ms) => page.clock.runFor(ms);
  const shot = (n) => out && page.screenshot({ path: path.join(out, `lab-${n}.png`) });
  const small = (scope) => scope.evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 48).map((b) => b.textContent));
  await shot('start');
  ok(!(await small(page)).length, 'start screen buttons are at least 48 pixels tall');

  // the older modes still work
  await page.click('#go-touch'); for (let i = 0; i < 20; i++) await wait(100);
  await page.evaluate(() => { __gl.V.vw = innerWidth; __gl.V.vh = innerHeight; __gl.V.s = 1; __gl.V.dx = 0; __gl.V.dy = 0; __gl.S.mirror = false; });
  let at = null;
  const pose = async (g, x, y, roll = 0, ms = 50) => {
    at = [g, x, y, roll];
    await page.evaluate((lm) => { const { hands, updateHand, handFromLandmarks } = __gl; updateHand('Right', handFromLandmarks(lm.map((p) => ({ x: p.x / innerWidth, y: p.y / innerHeight })), hands.get('Right')), performance.now()); }, hand(g, x, y, roll));
    await wait(ms);
  };
  const hold = async (g, x, y, ms, roll = 0) => { for (let t = 0; t < ms; t += 50) await pose(g, x, y, roll); };
  const move = async (g, x0, y0, x1, y1, ms) => { for (let t = 0; t <= ms; t += 50) await pose(g, x0 + (x1 - x0) * t / ms, y0 + (y1 - y0) * t / ms); };
  const swipe = async () => { await hold('open', 90, 400, 200); await move('open', 90, 400, 300, 400, 250); };
  const gone = () => wait(500);
  await hold('point', 100, 400, 200); await move('point', 100, 400, 300, 500, 600); await gone();
  ok(await page.evaluate(() => __gl.S.strokes.length) === 1, 'draw mode still draws with a pointing hand');
  await page.evaluate(() => __gl.setMode('plan')); await hold('peace', 200, 500, 900); await gone();
  ok(await page.evaluate(() => __gl.S.cards.length) === 1, 'plan mode still makes a card with a peace sign');
  ok(!(await small(page)).length, 'dock buttons are at least 48 pixels tall');
  await shot('plan');

  // The Workshop, start to finish, hands only
  await page.click('[data-mode=workshop]');
  const f = page.frame({ url: /workshop/ }) || await (await page.$('#ws-frame')).contentFrame();
  await f.waitForSelector('#acts button', { state: 'attached' });
  const step = () => page.evaluate(() => __gl.shop.step());
  const until = async (s, max = 15000) => { for (let t = 0; t < max && await step() !== s; t += 250) await wait(250); return await step() === s; };
  const box = (name) => f.getByRole('button', { name }).boundingBox().then((b) => [b.x + b.width / 2, b.y + b.height / 2]);
  await wait(500);
  ok(await until('scan'), 'opens on the scan step');
  await hold('open', 200, 400, 1500); ok(await step() === 'scan', 'a still open hand does nothing');
  await swipe(); ok(await step() !== 'scan', 'swipe starts the scan'); await gone();
  ok(await until('go'), 'hologram lifts');
  // hold the scene still, so only the hand can change the picture
  const picture = () => f.evaluate(() => document.getElementById('stage').toDataURL());
  await f.evaluate(() => document.getElementById('calm').click()); await wait(1500);
  const p0 = await picture(); await wait(300); ok(p0 === await picture(), 'less motion keeps the scene still');
  await hold('pinch', 120, 420, 150); await move('pinch', 120, 420, 300, 420, 400); await shot('turn'); await gone();
  ok(p0 !== await picture(), 'pinch and move turns the model');
  await f.evaluate(() => document.getElementById('calm').click());
  ok(await step() === 'go', 'turning presses nothing');
  await swipe(); ok(await until('layers', 500), 'swipe moves on'); await wait(800);
  for (let i = 0; i < 3; i++) { await swipe(); await gone(); await wait(900); }
  ok(await f.textContent('#num') === '13', 'three swipes clear three layers'); ok(await until('go'), 'discovery ends with Hardware Mode');
  const press = async (name, ms = 1100) => { const [x, y] = await box(name); await hold('point', x + 24, y + 133, ms); };
  const [hx, hy] = await box('Hardware Mode'); await hold('point', hx + 24, hy + 133, 400); ok(await step() === 'go', 'a short point does not press');
  await press('Hardware Mode'); ok(await until('parts', 1000), 'point and hold presses a button');
  await hold('point', hx + 24, hy + 133, 1500); ok(await f.locator('#acts button:disabled').count() === 0, 'a finger that stays put does not press what appears under it'); await gone();
  const carry = async (name, snap) => {
    const [x, y] = await box(name); const dx = 36, dy = 64;
    await hold('open', x + dx, y + dy, 100); await hold('pinch', x + dx, y + dy, 200); await move('pinch', x + dx, y + dy, 200, 400, 400);
    if (snap) await shot('carry'); await hold('open', 200, 400, 200); await gone(); await wait(1200);
  };
  await carry('Base frame', true); ok(await f.getByRole('button', { name: 'Base frame' }).isDisabled(), 'pinch, lift and let go places a part');
  // a hand that vanishes while holding a part must not place it
  { const [x, y] = await box('Power cells'); await hold('pinch', x + 36, y + 64, 300); await gone(); ok(!(await f.getByRole('button', { name: 'Power cells' }).isDisabled()), 'a lost hand drops the part back in the tray'); }
  await carry('Coil ring'); ok(await step() === 'level', 'coil arrives tilted');
  await hold('open', 200, 400, 1500, 25); ok(await step() === 'level' && +(await f.inputValue('#tilt')) < -10, 'a leaning hand leans the coil'); await shot('tilt');
  await hold('open', 200, 400, 1800, 3); ok(await step() === 'parts', 'an upright hand levels it'); await gone();
  for (const n of ['Power cells', 'Control panel', 'Core chamber']) await carry(n);
  ok(await until('ignite'), 'all five parts are in');
  await hold('open', 200, 400, 600); ok(await step() === 'ignite', 'an open hand alone does not ignite');
  await hold('fist', 200, 400, 900); await shot('fist'); await hold('open', 200, 400, 200); ok(await step() !== 'ignite', 'fist then open ignites the core'); await gone();
  ok(await until('folio'), 'portfolio opens'); await wait(2500);
  await press('Clear Price'); ok(await step() === 'card', 'point and hold opens a project'); await shot('card'); await gone();
  await swipe(); ok(await step() === 'folio', 'swipe closes it'); await gone();
  await page.evaluate(() => __gl.handleVoice('sleep')); ok(await step() === 'card', 'voice opens a project by name'); await wait(700);
  await page.evaluate(() => __gl.handleVoice('close')); ok(await step() === 'folio', 'voice closes it'); await wait(700); await shot('folio');
  ok(!(await small(page)).length && !(await small(f)).length, 'workshop buttons are at least 48 pixels tall');
  await page.click('#ws-back'); await wait(200);
  ok(await page.evaluate(() => __gl.S.mode === 'draw' && __gl.S.strokes.length === 1 && __gl.S.cards.length === 1 && document.querySelector('#workshop').hidden), 'back to the lab with drawings kept');
  ok(!errors.length, 'script errors ' + (errors.join(', ') || 'none'));
  await browser.close(); server.close();
  console.log(fails.length ? `\n${fails.length} failed` : '\nAll checks passed'); process.exit(fails.length ? 1 : 0);
})();
