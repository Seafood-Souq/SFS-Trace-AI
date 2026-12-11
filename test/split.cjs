// Mixed upload: several trace exercises dropped at once must be offered as separate traces.
// Usage: node test/split.cjs <folder-with-several-cases> <screenshot-dir>   (app running with a mock covering them)
const puppeteer = require('puppeteer-core');
const fs = require('fs'), path = require('path');
const [, , folder, out = 'test/shots-split'] = process.argv;
const walk = d => fs.readdirSync(d).flatMap(f => { const p = path.join(d, f); return fs.statSync(p).isDirectory() ? walk(p) : [p]; });
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--window-size=1440,1000'] });
  const page = await browser.newPage(); await page.setViewport({ width: 1440, height: 1000 });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const shot = async n => { await new Promise(r => setTimeout(r, 500)); await page.screenshot({ path: `${out}/${n}.png`, fullPage: true }); };
  await page.goto('http://localhost:3000', { waitUntil: 'networkidle0' });
  const input = await page.$('input[type=file]');
  await input.uploadFile(...walk(folder).filter(f => !f.endsWith('.zip')));
  await page.waitForFunction(() => /\d+ files? ·/.test(document.body.innerText));
  const [btn] = await page.$$('xpath/.//button[contains(., "Upload and file")]'); await btn.click();
  await page.waitForFunction(() => document.body.innerText.includes('Run trace now'), { timeout: 300000 });
  const [run] = await page.$$('xpath/.//button[contains(., "Run trace now")]'); await run.click();
  await page.waitForFunction(() => document.body.innerText.includes('See summary'), { timeout: 600000 });
  const [see] = await page.$$('xpath/.//a[contains(., "See summary")]'); await see.click(); await new Promise(r => setTimeout(r, 1500));
  await page.waitForSelector('.splitbanner', { timeout: 30000 }).catch(() => {});
  console.log('banner:', await page.$eval('.splitbanner', e => e.innerText.split('\n')[0]).catch(() => 'NONE'));
  console.log('title:', await page.$eval('h1, .h1', e => e.innerText).catch(() => ''));
  await shot('01-banner');
  const [rev] = await page.$$('xpath/.//button[.="Review and split"]'); if (rev) { await rev.click(); await shot('02-review'); }
  const [go] = await page.$$('xpath/.//div[contains(@class,"sheet")]//button[starts-with(., "Split into")]');
  if (go) { await go.click(); await new Promise(r => setTimeout(r, 4000)); }
  await shot('03-home');
  const rows = await page.$$eval('table.t tbody tr', trs => trs.map(t => t.innerText.replace(/\s+/g, ' ').slice(0, 110)));
  console.log('traces after split:\n  ' + rows.join('\n  '));
  console.log('ERRORS', errors.filter(e => !/401|favicon/.test(e)).slice(0, 5).join(' | ') || 'none');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
