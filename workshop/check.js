// Plays The Workshop from start to finish in a real browser and checks the brief.
// Usage: node workshop/check.js [folder for screenshots] [sizes, such as phone,desktop]
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const url = 'file://' + path.join(__dirname, 'index.html');
const out = process.argv[2];
const src = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const fails = [];
const ok = (cond, msg) => { console.log((cond ? 'pass  ' : 'FAIL  ') + msg); if (!cond) fails.push(msg); };

const lines = [...src.match(/const LINES = \{([\s\S]*?)\n\};/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
ok(lines.length > 15 && lines.every(l => l.split(/\s+/).length < 15), `${lines.length} assistant lines, all under fifteen words`);
ok(!/(src|href)=["']?https?:|@import|url\(|fetch\(|XMLHttpRequest|localStorage|sendBeacon/.test(src), 'no outside files, requests or storage');

const SIZES = [
  { name: 'phone', width: 390, height: 844, mobile: true },
  { name: 'small', width: 360, height: 640, mobile: true },
  { name: 'calm', width: 390, height: 844, mobile: true, calm: true },
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'sideways', width: 844, height: 390, mobile: true },
];

(async () => {
  const browser = await chromium.launch();
  const pick = (process.argv[3] || '').split(',').filter(Boolean);
  await Promise.all(SIZES.filter(s => !pick.length || pick.includes(s.name)).map(async s => {
    const page = await browser.newPage({ viewport: { width: s.width, height: s.height }, hasTouch: !!s.mobile, isMobile: !!s.mobile, reducedMotion: s.calm ? 'reduce' : 'no-preference' });
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push(m.text()));
    await page.clock.install(); await page.goto(url);
    let secs = 0; const seen = new Set(), problems = new Set();
    const audit = async () => {
      const r = await page.evaluate(() => {
        const bad = [], vis = e => e.getClientRects().length;
        for (const b of document.querySelectorAll('button, input')) if (vis(b)) {
          const q = b.getBoundingClientRect();
          if (q.height < 48) bad.push(`${b.textContent || b.id} is ${q.height}px tall`);
          if (q.left < 0 || q.right > innerWidth + .5 || q.top < 0 || q.bottom > innerHeight + .5) bad.push(`${b.textContent || b.id} is off screen`);
          if (b.scrollWidth > b.clientWidth + 1) bad.push(`${b.textContent} text overflows`);
        }
        const nodes = [...document.querySelectorAll('#nodes button')].map(n => n.getBoundingClientRect()), p = document.getElementById('caption').getBoundingClientRect(), t = document.getElementById('title').getBoundingClientRect();
        nodes.forEach((a, i) => { if (a.top < t.bottom - 1 && a.left < t.right && a.right > t.left) bad.push('node covers the name'); [...nodes.slice(i + 1), p].forEach(b => { if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) bad.push('nodes overlap'); }); });
        if (document.documentElement.scrollWidth > innerWidth) bad.push('scrolls sideways');
        if (!vis(document.getElementById('skip'))) bad.push('skip button hidden');
        for (const e of document.querySelectorAll('body *')) if (vis(e) && e.childNodes.length && [...e.childNodes].some(c => c.nodeType === 3 && c.data.trim()) && parseFloat(getComputedStyle(e).fontSize) < 14) bad.push('tiny text ' + e.textContent);
        return { bad, text: document.body.innerText };
      });
      r.bad.forEach(b => problems.add(b)); r.text.split('\n').forEach(t => seen.add(t));
    };
    const wait = async sec => { for (let t = 0; t < sec; t += .25) { await page.clock.runFor(250); } secs += sec; await audit(); };
    const shot = async n => out && page.screenshot({ path: path.join(out, `${s.name}-${n}.png`) });
    const tap = async name => { const b = page.getByRole('button', { name }); for (let i = 0; i < 60 && !(await b.count()); i++) await wait(.25); await (s.mobile ? b.tap({ force: true }) : b.click({ force: true })); };
    const num = async () => +(await page.textContent('#num'));

    await wait(2); await shot('1a');
    await tap('Scan Model'); await wait(s.calm ? .5 : 2); await shot('1b'); await wait(5); await shot('1c');
    const total = await num();
    await tap('Pull It Apart'); await wait(2);
    const counts = [total];
    for (const [i, n] of ['Remove Noise', 'Remove Labels', 'Remove Weak Signals'].entries()) { await tap(n); await wait(1.75); counts.push(await num()); if (i < 2) await wait(1); await shot('2' + 'abc'[i]); }
    ok(counts.every((c, i) => !i || c < counts[i - 1]), `${s.name}: node counter drops ${counts.join(', ')}`);
    await wait(4); await shot('3'); await tap('Hardware Mode'); await wait(2);
    await tap('Base frame'); await wait(2); await tap('Coil ring'); await wait(3); await shot('4a');
    ok(!(await page.getByRole('button', { name: 'Power cells' }).count()), `${s.name}: build waits while the coil is tilted`);
    if (s.name === 'phone') await page.locator('#tilt').fill('1');
    else for (let i = 0; i < 6; i++) await page.getByRole('button', { name: 'Tilt left' }).click({ force: true });
    await wait(2);
    for (const n of ['Power cells', 'Control panel']) { await tap(n); await wait(2); }
    await shot('4b'); await tap('Core chamber'); await wait(3.5); await shot('4c');
    await tap('Ignite the Core'); await wait(3); await shot('5a'); await wait(1); await shot('5b'); await wait(6); await shot('5c');
    ok(/Jame Roy/.test(await page.textContent('#name')) && (await page.textContent('#end')) === 'I built this.', `${s.name}: portfolio opens with the end line`);
    for (const n of ['Clear Price', 'Sleep Depression Risk Model', 'Power BI Reporting Work']) { await tap(n); await wait(.5); if (n[0] === 'S') await shot('5d'); ok(await page.locator('#card p').count() === 2 && await page.locator('#card').isVisible(), `${s.name}: ${n} card opens`); await tap('Close'); }
    ok(secs < 180, `${s.name}: full run took ${Math.round(secs)} seconds`);
    const text = [...seen].join('\n');
    ok(!/[-;–—]/.test(text), `${s.name}: no hyphens, dashes or semicolons on screen`);
    await tap('Play Again'); await wait(1); await tap('Scan Model'); await wait(1); await tap('Skip to Portfolio'); await wait(4); await shot('skip');
    ok(await page.locator('#nodes button').count() === 3, `${s.name}: skip works in the middle of a scan`);
    ok(!problems.size, `${s.name}: layout ${[...problems].join(', ') || 'clean'}`);
    ok(!errors.length, `${s.name}: script errors ${errors.join(', ') || 'none'}`);
    await page.close();
  }));
  await browser.close();
  console.log(fails.length ? `\n${fails.length} failed` : '\nAll checks passed'); process.exit(fails.length ? 1 : 0);
})();
