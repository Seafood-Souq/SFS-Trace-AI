// Headless run of the whole journey in the WWF demo design, with Gemini mocked
// (start the app with SFS_MOCK_DIR=test/fixtures/<pack> first).
// Usage: node test/e2e.cjs <folder-of-documents> <screenshot-dir> [shipment name]
const puppeteer = require('puppeteer-core');
const fs = require('fs'), path = require('path');
const [, , folder, out = 'test/shots', shipName = 'MSNU1545659'] = process.argv;
const walk = d => fs.readdirSync(d).flatMap(f => { const p = path.join(d, f); return fs.statSync(p).isDirectory() ? walk(p) : [p]; });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--window-size=1440,1000'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  const errors = [];
  const watch = p => { p.on('pageerror', e => errors.push('pageerror: ' + e.message)); p.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text()); }); };
  watch(page);
  await page.goto('http://localhost:3000/#settings', { waitUntil: 'networkidle0' });
  if (process.env.SFS_PASSWORD) {
    await page.waitForSelector('#pw');
    await page.type('#pw', process.env.SFS_PASSWORD); await page.click('.loginbox button');
    await page.waitForFunction(() => !document.querySelector('#pw'), { timeout: 15000 }); await sleep(800);
  }
  const shot = async (n, full = true) => { await sleep(500); await page.screenshot({ path: `${out}/${n}.png`, fullPage: full }); console.log('shot', n); };
  const click = async (xp, wait = 500) => { const [el] = await page.$$('xpath/' + xp); if (el) { await el.click(); await sleep(wait); } else console.log('  (not found: ' + xp + ')'); return !!el; };
  const text = () => page.evaluate(() => document.body.innerText);
  const typeIn = async (sel, v) => { await page.$eval(sel, e => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, ''); e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.type(sel, v); };

  // profile
  const ins = await page.$$('.setgrid input');
  await ins[0].type('Valeria Mendez'); await ins[2].type('World Wise Foods');
  await shot('00-settings');

  // 1. upload and file: no AI yet
  await page.goto('http://localhost:3000/#new'); await sleep(600);
  await shot('01-new-trace');
  const input = await page.$('input[type=file]');
  await input.uploadFile(...walk(folder));
  await page.waitForFunction(() => /\d+ files? ·/.test(document.body.innerText));
  await typeIn('input[placeholder^="e.g. MSNU"]', shipName);
  await shot('02-files-added');
  await click('.//button[contains(., "Upload and file")]');
  await page.waitForFunction(() => location.hash === '#files' && document.body.innerText.includes('Filed'), { timeout: 120000 });
  await shot('03-uploaded-documents');
  const reads = (await text()).includes('Nothing has been read by the AI yet');
  console.log('filed without AI:', reads);
  await click('(.//button[.="Files"])[1]'); await shot('03b-files-open');

  // 2. run trace: reading screen, then ready
  await click('.//button[contains(., "Run trace now")]');
  await page.waitForFunction(() => /#trace\/.+\/reading/.test(location.hash), { timeout: 10000 });
  await sleep(1500); await shot('04-reading', false);
  await page.waitForFunction(() => document.body.innerText.includes('See summary'), { timeout: 300000 });
  await page.waitForFunction(() => !document.body.innerText.includes('Reviewing the linked documents'), { timeout: 60000 }).catch(() => {});
  await shot('05-trace-ready', false);
  console.log('trace id:', (await text()).match(/Trace ([A-Z]+-\d{4})/)?.[1]);

  // 3. summary
  await click('.//a[contains(., "See summary")]', 1200);
  await shot('06-summary');
  await click('(.//div[contains(@class,"chain")]/button[contains(@class,"stage") or contains(@class,"phf")])[1]');
  await click('(.//div[contains(@class,"phs")]/button[contains(@class,"stage")])[1]', 800);
  await shot('07-summary-step-open');

  // 4. resolve
  await click('.//div[contains(@class,"steps")]//a[contains(., "Resolve")]', 1200);
  await shot('08-resolve');
  const nAskBefore = (await page.$$('xpath/.//button[starts-with(., "Ask ")]')).length;
  console.log('ask buttons:', nAskBefore);
  await click('(.//div[contains(@class,"fr")]//button[starts-with(., "Ask ")])[1]');
  await click('(.//div[contains(@class,"fr")]//button[starts-with(., "Ask ")])[1]');
  await click('(.//div[contains(@class,"fr")]//button[.="Accept"])[1]');
  const miss = await page.$('input.fi[placeholder^="Missing"]');
  if (miss) { await miss.type('Pole and line'); await page.keyboard.press('Enter'); await sleep(800); console.log('typed into a missing field'); }
  await shot('09-resolve-after');
  console.log('handled line:', (await text()).match(/\d+ of \d+ issues handled/)?.[0]);
  await click('.//div[contains(@class,"rtabs")]/button[starts-with(., "All")]', 800);
  await shot('09b-resolve-all');
  await click('.//div[contains(@class,"seg")]/button[.="One by one"]', 600);
  await shot('09c-one-by-one', false);
  await click('.//div[contains(@class,"seg")]/button[.="Data view"]', 300);

  // 5. requests: create the form link, answer it as the supplier, bring the answer back
  await click('.//a[contains(., "Review requests")]', 1200);
  await shot('10-requests');
  const emailIn = await page.$('.reqcard input[type=email]');
  if (emailIn) await emailIn.type('qa@horizon.example');
  await click('(.//div[contains(@class,"reqcard")]//button[contains(., "Copy link")])[1]', 1500);
  const link = await page.$eval('.reqcard input.mono', e => e.value).catch(() => '');
  console.log('form link:', link);
  await shot('11-request-sent');
  const back0 = await page.evaluate(() => location.hash);
  await click('(.//div[contains(@class,"reqcard")]//button[.="Preview"])[1]', 1500);
  await shot('11b-preview', false);
  await click('.//a[contains(., "Back to SFS Trace")]', 1200);
  console.log('preview back returns to requests:', (await page.evaluate(() => location.hash)) === back0);
  if (link) {
    const sup = await browser.createBrowserContext().then(ctx => ctx.newPage());   // a separate browser: no sign-in, no data
    watch(sup);
    await sup.setViewport({ width: 1100, height: 900 });
    await sup.goto(link, { waitUntil: 'networkidle0' });
    await sleep(800);
    await sup.screenshot({ path: `${out}/12-supplier-form.png`, fullPage: true }); console.log('shot 12-supplier-form');
    const tas = await sup.$$('textarea');
    if (tas[0]) await tas[0].type('All vessels pole and line. Landing reports attached.');
    const fileIn = await sup.$('input[type=file]');
    const f = walk(folder).find(x => /\.pdf$/i.test(x));
    if (fileIn && f) await fileIn.uploadFile(f);
    const nm = await sup.$$('.fg input'); await nm[0].type('Ahmed Rasheed'); await nm[1].type('qa@horizon.example');
    const [b] = await sup.$$('xpath/.//button[starts-with(., "Send to")]'); await b.click();
    await sup.waitForFunction(() => document.body.innerText.includes('Thank you'), { timeout: 30000 });
    await sup.screenshot({ path: `${out}/13-supplier-sent.png` }); console.log('shot 13-supplier-sent');
    await page.waitForFunction(() => document.body.innerText.includes('Add answers to the trace'), { timeout: 40000 });
    await shot('14-request-replied');
    await click('.//button[contains(., "Add answers to the trace")]', 2500);
    console.log('answers added:', (await text()).includes('Added to the trace'));
  }

  // 6. report, documents, lists
  await click('.//div[contains(@class,"steps")]//a[contains(., "Report")]', 1200);
  await shot('15-report');
  await click('.//button[contains(., "Documents")]', 1200);
  await shot('16-documents');
  await page.goto('http://localhost:3000/#traces'); await sleep(1500); await shot('17-traces');
  await page.goto('http://localhost:3000/#suppliers'); await sleep(1200); await shot('18-suppliers');
  await page.goto('http://localhost:3000/#settings'); await sleep(800); await shot('19-settings', false);
  console.log(errors.length ? 'ERRORS:\n' + [...new Set(errors)].join('\n') : 'no errors');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
