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
  const tab = async (label, n) => { const [b] = await page.$$(`xpath/.//div[contains(@class,"tabs")]/button[contains(., "${label}")]`); await b.click(); await shot(n); };
  await tab('Trace', '05-trace');
  const [row] = await page.$$('xpath/.//tr[contains(@class,"click")][.//b[contains(., "PVDU")]]');
  if (row) { await row.click(); await shot('06-trace-expanded'); }
  await tab('Documents', '07-documents');
  const [d] = await page.$$('xpath/.//div[contains(@class,"docitem")][.//div[contains(., "Bretts transaction")]]');
  if (d) { await d.click(); await shot('08-doc-sheet'); }
  await tab('KDEs', '09-kdes');
  await tab('Checks', '10-checks');
  const [req] = await page.$$('xpath/.//button[contains(., "Request from")]');
  if (req) { await req.click(); await shot('11-request'); await page.keyboard.press('Escape'); const [cl] = await page.$$('xpath/.//button[.="Close"]'); if (cl) await cl.click(); }
  await tab('Report', '12-report');
  const [prof] = await page.$$('xpath/.//button[contains(., "Supplier profiles")]'); await prof.click(); await shot('13-profiles');
  const [home] = await page.$$('xpath/.//div[contains(@class,"links")]/button[contains(., "Traces")]'); await home.click(); await shot('14-home');
  // reload: everything should persist
  await page.reload({ waitUntil: 'networkidle0' });
  const txt = await page.evaluate(() => document.body.innerText);
  console.log('after reload has trace:', /LQ166/.test(txt));
  console.log('ERRORS', errors.length ? errors.join('\n') : 'none');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
