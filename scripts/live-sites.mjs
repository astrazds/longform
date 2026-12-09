import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { captureSave, insertionPhase, runCase } from './live-site-evidence.mjs';

const sites = [
  ['control', 'https://www.iana.org/help/example-domains', 'main h1'],
  ['article', 'https://www.w3.org/Provider/Style/URI', 'h1'],
  ['news', 'https://news.ycombinator.com/news', '.athing'],
  ['catalog', 'https://books.toscrape.com/', '.product_pod img'],
  ['docs', 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position', 'main#content'],
  ['carousel', 'https://getbootstrap.com/docs/5.3/examples/carousel/', '.carousel-item.active'],
  ['map', 'https://leafletjs.com/examples/quick-start/', 'iframe'],
  ['virtual', 'https://datatables.net/examples/scroller/initialisation/simple.html', '.dt-scroll-body'],
  ['sticky', 'https://russellsamora.github.io/scrollama/basic/', '#scrolly .step'],
  ['append', 'https://quotes.toscrape.com/scroll', '.quote'],
  ['endless', 'https://the-internet.herokuapp.com/infinite_scroll', '.jscroll-added'],
  ['insertion', 'https://www.selenium.dev/selenium/web/dynamic.html', '#adder'],
];
const root = fileURLToPath(new URL('../', import.meta.url));
const settled = process.argv.includes('--settled');
const ids = process.argv.slice(2).filter((arg) => arg !== '--settled');
if (ids.some((id) => !sites.some(([key]) => key === id))) throw new Error('Unknown site ID (see docs/screenshot-rubric.md)');
const started = new Date().toISOString();
const out = path.join(root, 'artifacts', 'live-sites', started.replace(/[:.]/g, '-'));
await mkdir(out, { recursive: true });
const results = [];
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const modified = Boolean(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim());
const viewport = { width: 1280, height: 800 };
function metrics() {
  const el = document.scrollingElement;
  return { x: scrollX, y: scrollY, width: Math.max(el.scrollWidth, innerWidth),
    height: Math.max(el.scrollHeight, innerHeight), dpr: devicePixelRatio };
}
async function collect([id, url, selector]) {
  return runCase(id, url, async (row, defer) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'longform-live-'));
    defer('profile', () => rm(profile, { recursive: true, force: true, maxRetries: 5 }));
    const context = await chromium.launchPersistentContext(profile, {
      executablePath: chromium.executablePath(), headless: true, viewport, deviceScaleFactor: 1,
      args: ['--enable-unsafe-extension-debugging', '--remote-debugging-port=0',
        `--disable-extensions-except=${root}`, `--load-extension=${root}`],
    });
    defer('browser', () => context.close());
    row.browser = context.browser().version();
    const cdp = await context.browser().newBrowserCDPSession();
    const page = context.pages()[0];
    row.outcome = 'site-unavailable';
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    row.http = response?.status();
    row.finalUrl = page.url();
    if (!response?.ok()) throw new Error(`Navigation HTTP ${row.http}`);
    await page.locator(selector).first().waitFor({ state: 'attached', timeout: 15000 });
    await page.evaluate(() => scrollTo({ top: 160, behavior: 'instant' }));
    if (settled) {
      if (id === 'insertion') {
        await page.locator(selector).click();
        await page.locator('.redbox').waitFor();
      }
      await delay(3000);
    }
    await page.screenshot({ path: path.join(out, `${id}-before.png`), timeout: 10000 });
    row.before = await page.evaluate(metrics);
    const itemSelector = { insertion: '.redbox', endless: '.jscroll-added', append: '.quote' }[id];
    if (itemSelector) row.itemsBefore = await page.locator(itemSelector).count();
    row.outcome = 'driver-error';
    const { extensions } = await cdp.send('Extensions.getExtensions');
    const ext = extensions.find((e) => e.name === 'Longform');
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    await cdp.send('Extensions.triggerAction', { id: ext.id, targetId: targetInfos.find((t) => t.url === page.url()).targetId });
    const popupUrl = `chrome-extension://${ext.id}/popup.html`;
    const deadline = Date.now() + 10000;
    while (!(await cdp.send('Target.getTargets')).targetInfos.some((t) => t.url === popupUrl)) {
      if (Date.now() >= deadline) throw new Error('Toolbar popup did not open');
      await delay(50);
    }
    const [port] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const attached = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    defer('popup connection', () => attached.close());
    const popup = attached.contexts()[0].pages().find((p) => p.url() === popupUrl);
    let insertion, trace;
    if (id === 'insertion' && !settled) {
      await popup.locator('#screenshotBtn').click({ trial: true, timeout: 10000 });
      trace = await popup.evaluateHandle(() => {
        const state = { clickedAt: null, phases: [] };
        const now = () => performance.timeOrigin + performance.now();
        document.querySelector('#screenshotBtn').addEventListener('click', () => { state.clickedAt = now(); }, { capture: true, once: true });
        const progress = document.querySelector('#progress');
        new MutationObserver(() => {
          const label = progress.getAttribute('aria-label');
          if (label !== state.phases.at(-1)?.label) state.phases.push({ at: now(), label });
        }).observe(progress, { attributes: true, attributeFilter: ['aria-label'] });
        return state;
      });
      insertion = await page.evaluateHandle((button) => {
        const state = { insertedAt: null };
        const watcher = new MutationObserver(() => {
          if (!document.querySelector('.redbox')) return;
          state.insertedAt = performance.timeOrigin + performance.now();
          watcher.disconnect();
        });
        watcher.observe(document.body, { childList: true, subtree: true });
        document.querySelector(button).click();
        return state;
      }, selector);
      row.insertionDelayMs = Number(process.env.LONGFORM_INSERTION_DELAY_MS ?? 525);
      if (!Number.isInteger(row.insertionDelayMs) || row.insertionDelayMs < 0 || row.insertionDelayMs > 2000) {
        throw new Error('LONGFORM_INSERTION_DELAY_MS must be an integer from 0 to 2000');
      }
      await delay(row.insertionDelayMs);
    }
    if (itemSelector) row.itemsBeforeClick = await page.locator(itemSelector).count();
    await captureSave(row, popup, async (result, sample) => {
      await sample('scroll', async () => { result.after = await page.evaluate(metrics); });
      if (itemSelector) await sample('items', async () => { result.itemsAtEnd = await page.locator(itemSelector).count(); });
      if (insertion) await sample('insertion', async () => {
        result.timing = { ...await trace.jsonValue(), ...await insertion.jsonValue() };
        result.insertionPhase = insertionPhase(result.timing, result.timing.insertedAt);
        result.trigger = result.insertionPhase ? 'exercised' : 'not-exercised';
      });
      await sample('viewport', () => page.screenshot({ path: path.join(out, `${id}-after.png`), timeout: 10000 }));
    }, async (download) => {
      const png = path.join(out, `${id}.png`);
      await download.saveAs(png);
      const bytes = await readFile(png);
      if (bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw new Error('Invalid PNG signature');
      row.png = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytes: bytes.length };
    });
  });
}
for (const site of sites.filter(([id]) => !ids.length || ids.includes(id))) {
  const row = await collect(site);
  results.push(row);
  await writeFile(path.join(out, 'report.json'), JSON.stringify({ started, revision, modified, viewport, settled, results }, null, 2));
  console.log(row.id, row.outcome, row.message || row.error, ...(row.failures || []), ...(row.cleanupErrors || []));
}
console.log(out);
if (results.some((r) => !r.outcome.startsWith('review-') || r.cleanupErrors?.length)) process.exitCode = 1;
