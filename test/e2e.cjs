// Headless run of the whole journey with Gemini mocked (start the app with SFS_MOCK_DIR=test/fixtures/gyp first).
// Usage: node test/e2e.cjs <folder-of-documents> <screenshot-dir>
const puppeteer = require('puppeteer-core');
const fs = require('fs'), path = require('path');
const [, , folder, out = 'test/shots'] = process.argv;
const walk = d => fs.readdirSync(d).flatMap(f => { const p = path.join(d, f); return fs.statSync(p).isDirectory() ? walk(p) : [p]; });
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--window-size=1440,1000'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('http://localhost:3000', { waitUntil: 'networkidle0' });
  if (process.env.SFS_PASSWORD) {   // team password set: sign in first (inside the app)
    await page.waitForSelector('#pw');
    await page.screenshot({ path: path.join(out, '00-login.png') });
    await page.type('#pw', 'wrong'); await page.click('.loginbox button'); await page.waitForSelector('.loginbox .err');
    console.log('wrong password refused:', await page.$eval('.loginbox .err', e => e.textContent));
    await page.$eval('#pw', e => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, ''); e.dispatchEvent(new Event('input', { bubbles: true })); }); await page.type('#pw', process.env.SFS_PASSWORD); await page.click('.loginbox button');
    await page.waitForFunction(() => !document.querySelector('#pw'), { timeout: 15000 }); await new Promise(r => setTimeout(r, 1000));
    console.log('signed in:', !(await page.$('#pw')));
  }

  const shot = async n => { await new Promise(r => setTimeout(r, 400)); await page.screenshot({ path: `${out}/${n}.png`, fullPage: true }); console.log('shot', n); };
  await shot('01-new-trace');
  const input = await page.$('input[type=file]');
  await input.uploadFile(...walk(folder));
  await page.waitForFunction(() => document.body.innerText.includes('files ·') || /\d+ files? ·/.test(document.body.innerText));
  await shot('02-files-added');
  const [btn] = await page.$$('xpath/.//button[contains(., "Read and trace")]');
  await btn.click();
  await page.waitForFunction(() => document.querySelector('.tabs'), { timeout: 120000 });
  await shot('03-reading');
  await page.waitForFunction(() => !document.body.innerText.includes('Reading documents with Gemini'), { timeout: 300000 });
  await page.waitForFunction(() => document.body.innerText.includes('Mock review') || document.body.innerText.includes('AI review failed') || document.body.innerText.includes('factory side'), { timeout: 60000 }).catch(() => console.log('no review text'));
  await shot('04-overview');
  const tab = async (label, n) => { const [b] = await page.$$(`xpath/.//div[contains(@class,"tabs")]/button[starts-with(normalize-space(.), "${label}")]`); await b.click(); await shot(n); };
  await tab('Trace', '05-trace');
  await tab('Timeline', '05b-timeline');
  const [row] = await page.$$('xpath/.//tr[contains(@class,"click")][.//b[contains(., "PVDU")]]');
  if (row) { await row.click(); await shot('06-trace-expanded'); }
  await tab('Documents', '07-documents');
  const [d] = await page.$$('xpath/.//div[contains(@class,"docitem")][.//div[contains(., "Bretts transaction")]]');
  if (d) { await d.click(); await shot('08-doc-sheet'); }
  await tab('KDEs', '09-kdes');
  // GDST KDE page: AI check, confirm a flagged value, supplier request, add an event no document covers
  const click = async (xp) => { const [el] = await page.$$('xpath/' + xp); if (el) { await el.click(); await new Promise(r => setTimeout(r, 500)); } return !!el; };
  const nDoubt = () => page.evaluate(() => document.querySelectorAll('.frow.doubt, .kitem.doubt, .lcell.doubt').length);
  await click('.//button[contains(., "Check with AI")]'); await page.waitForFunction(() => /Checked by AI|AI check failed/.test(document.body.innerText), { timeout: 60000 }).catch(() => {});
  await shot('09-kdes-checked');
  console.log('to confirm before:', await nDoubt());
  if (await click('(.//div[contains(@class,"frow") and contains(@class,"doubt")]//button[.="Confirm"])[1]')) console.log('to confirm after:', await nDoubt());
  if (await click('(.//div[contains(@class,"evrow")])[1]')) await shot('09a-event-open');
  if (await click('.//button[contains(., "Request missing data")]')) { await shot('09b-request'); await click('.//div[contains(@class,"sheet")]//button[.="Close"]'); }
  const opts = await page.$$eval('select.addsel option', os => os.map(o => o.value).filter(Boolean));
  if (opts.length) {
    await page.select('select.addsel', opts[opts.length - 1]); await new Promise(r => setTimeout(r, 400));
    const [d] = await page.$$('xpath/.//div[contains(@class,"sheet")]//input[starts-with(@placeholder, "12/11/2026")]'); if (d) await d.type('27/08/2026');
    const [so] = await page.$$('xpath/.//div[contains(@class,"sheet")]//div[contains(@class,"field")][label[.="Sales / customer order"]]/input'); if (so) await so.type('SE186032');
    await shot('09c-kde-add');
    await click('.//div[contains(@class,"sheet")]//button[.="Add event"]'); await shot('09d-kde-after');
    console.log('typed POD counted:', (await page.evaluate(() => document.body.innerText)).includes('Added by you'));
  }
  await tab('Checks', '10-checks');
  // open a collapsed point, request info, then add information ourselves
  const rows = await page.$$('.frow:not(.open) .fhead');
  if (rows[0]) { await rows[0].click(); await shot('11-check-open'); }
  const [req] = await page.$$('xpath/.//button[starts-with(., "Request from")]');
  if (req) { await req.click(); await shot('11b-request'); const [cl] = await page.$$('xpath/.//button[.="Close"]'); if (cl) await cl.click(); }
  const [have] = await page.$$('xpath/.//button[.="I have this information"]');
  if (have) {
    await have.click();
    await page.type('.addinfo textarea', 'Pallet 7616521 went to Bretts on SN41236A and was sold on SE186032 to Co-op Andover.');
    const [add] = await page.$$('xpath/.//button[.="Add to the trace"]'); await add.click();
    await page.waitForFunction(() => document.body.innerText.includes('Dealt with'), { timeout: 20000 });
    await new Promise(r => setTimeout(r, 6000));
    await shot('11c-after-add');
    const [dw] = await page.$$('xpath/.//button[starts-with(., "Dealt with")]'); if (dw) { await dw.click(); await shot('11d-dealt-with'); }
  }
  await tab('Report', '12-report');
  const [prof] = await page.$$('xpath/.//button[contains(., "Supplier profiles")]'); await prof.click(); await shot('13-profiles');
  const [home] = await page.$$('xpath/.//div[contains(@class,"links")]/button[contains(., "Traces")]'); await home.click(); await shot('14-home');
  // reload: everything should persist
  await page.reload({ waitUntil: 'networkidle0' });
  const txt = await page.evaluate(() => document.body.innerText);
  console.log('after reload has trace:', /LQ166/.test(txt));
  // demo reset
  const [clr] = await page.$$('xpath/.//button[.="Clear all data"]'); await clr.click(); await shot('15-clear-confirm');
  const [yes] = await page.$$('xpath/.//button[.="Clear everything"]'); await yes.click();
  await new Promise(r => setTimeout(r, 1500));
  const [home2] = await page.$$('xpath/.//div[contains(@class,"links")]/button[contains(., "Traces")]'); await home2.click(); await new Promise(r => setTimeout(r, 500));
  console.log('after clear:', (await page.evaluate(() => document.body.innerText)).includes('No traces yet') ? 'empty' : 'NOT EMPTY');
  await page.reload({ waitUntil: 'networkidle0' });
  console.log('after clear + reload:', /LQ166/.test(await page.evaluate(() => document.body.innerText)) ? 'TRACE STILL THERE' : 'empty');
  console.log('ERRORS', errors.length ? errors.join('\n') : 'none');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
