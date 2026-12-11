// Regenerates the Chrome Web Store screenshots in webstore/assets/ from the
// unpacked extension at the repository root and webstore/demo/article.html.
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { bounded } from './live-site-evidence.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const assets = path.join(root, 'webstore', 'assets');
const size = { width: 1280, height: 800 };
const outputs = {
  popup: 'screenshot-1-popup-1280x800.png',
  capturing: 'screenshot-2-capturing-1280x800.png',
  result: 'screenshot-3-result-1280x800.png',
};
const palette = {
  canvas: 'oklch(0.92 0.007 78)',
  paperRaised: 'oklch(0.985 0.004 78)',
  line: 'oklch(0.855 0.006 78)',
  ink: 'oklch(0.185 0.012 80)',
  muted: 'oklch(0.43 0.01 82)',
};

function fail(message) {
  throw new Error(message);
}

function serve(dir) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
  const server = createServer(async (request, response) => {
    const file = path.resolve(dir, `.${decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)}`);
    try {
      if (!file.startsWith(dir) || !(await stat(file)).isFile()) throw new Error('not a file');
      response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      createReadStream(file).pipe(response);
    } catch {
      response.writeHead(404);
      response.end('Not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// PNG: decode 8-bit RGB or RGBA (no interlace), encode opaque 8-bit RGB.
function readPng(bytes) {
  if (bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') fail('Not a PNG');
  let offset = 8;
  let header;
  const data = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colorType: body[9], interlace: body[12] };
    } else if (type === 'IDAT') data.push(body);
    offset += 12 + length;
  }
  return { ...header, data: Buffer.concat(data) };
}

function opaqueRgb(png) {
  const { width, height, depth, colorType, interlace } = png;
  if (depth !== 8 || interlace !== 0 || ![2, 6].includes(colorType)) {
    fail(`Unsupported PNG layout (depth ${depth}, colour type ${colorType}, interlace ${interlace})`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(png.data);
  const rgb = Buffer.alloc(height * (width * 3 + 1));
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = previous[i];
      const c = i >= channels ? previous[i - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      else if (filter === 2) predictor = b;
      else if (filter === 3) predictor = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) fail(`Unknown PNG filter ${filter}`);
      line[i] = (line[i] + predictor) & 0xff;
    }
    const out = y * (width * 3 + 1);
    rgb[out] = 1; // Sub filter
    for (let x = 0; x < width; x++) {
      if (colorType === 6 && line[x * 4 + 3] !== 255) fail(`Pixel ${x},${y} is not opaque`);
      for (let k = 0; k < 3; k++) {
        const value = line[x * channels + k];
        const left = x > 0 ? line[(x - 1) * channels + k] : 0;
        rgb[out + 1 + x * 3 + k] = (value - left) & 0xff;
      }
    }
    previous = line;
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rgb, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const dataUrl = (png) => `data:image/png;base64,${png.toString('base64')}`;

// Chrome draws an extension popup below the toolbar, flush with the right edge.
function popupOverPage(pagePng, popupPng) {
  return `<body style="margin:0;width:${size.width}px;height:${size.height}px;overflow:hidden;position:relative">
    <img src="${dataUrl(pagePng)}" style="display:block;width:${size.width}px;height:${size.height}px">
    <img src="${dataUrl(popupPng)}" style="position:absolute;top:6px;right:10px;display:block;border-radius:8px;
      box-shadow:0 1px 3px rgb(0 0 0 / 0.18),0 8px 28px rgb(0 0 0 / 0.22)">
  </body>`;
}

function resultView(pagePng, savedPng, saved) {
  const label = (title, detail) => `<div style="display:flex;gap:12px;align-items:baseline;margin-bottom:14px">
      <span style="font:650 18px/1.2 var(--text);color:${palette.ink}">${title}</span>
      <span style="font:15px/1.2 var(--text);color:${palette.muted};font-variant-numeric:tabular-nums">${detail}</span></div>`;
  const frame = `border:1px solid ${palette.line};box-shadow:0 2px 10px rgb(60 50 30 / 0.12);display:block;background:${palette.paperRaised}`;
  const savedHeight = 680;
  const savedWidth = Math.round(saved.width * savedHeight / saved.height);
  return `<body style="--text:ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;width:${size.width}px;
      height:${size.height}px;overflow:hidden;background:${palette.canvas};display:grid;place-items:center">
    <div style="display:flex;align-items:flex-start;gap:72px">
      <div>${label('On screen', `${size.width} × ${size.height}`)}
        <img src="${dataUrl(pagePng)}" style="width:832px;height:520px;${frame}"></div>
      <div>${label('Saved PNG', `${saved.width} × ${saved.height}`)}
        <img src="${dataUrl(savedPng)}" style="width:${savedWidth}px;height:${savedHeight}px;${frame}"></div>
    </div>
  </body>`;
}

async function shoot(cdp, clip) {
  const { data } = await bounded(() => cdp.send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) }));
  return Buffer.from(data, 'base64');
}

async function shootPopup({ popup, popupCdp }) {
  const { width, height } = await popup.evaluate(() => ({
    width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
  }));
  return shoot(popupCdp, { x: 0, y: 0, width, height, scale: 1 });
}

async function openPopup(browserCdp, page, profile) {
  const { extensions } = await bounded(() => browserCdp.send('Extensions.getExtensions'));
  const ext = extensions.find((e) => e.name === 'Longform') ?? fail('Longform did not load');
  const { targetInfos } = await bounded(() => browserCdp.send('Target.getTargets', { filter: [{ type: 'tab' }] }));
  const tab = targetInfos.find((t) => t.url === page.url()) ?? fail('The demo page is not a browser tab');
  await bounded(() => browserCdp.send('Extensions.triggerAction', { id: ext.id, targetId: tab.targetId }));
  const popupUrl = `chrome-extension://${ext.id}/popup.html`;
  const deadline = Date.now() + 10000;
  while (!(await bounded(() => browserCdp.send('Target.getTargets', {}))).targetInfos.some((t) => t.url === popupUrl)) {
    if (Date.now() >= deadline) fail('The toolbar popup never opened');
    await delay(50);
  }
  const [port] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
  const attached = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 10000 });
  const popup = attached.contexts()[0].pages().find((p) => p.url() === popupUrl) ?? fail('The toolbar popup closed before attachment');
  const popupCdp = await attached.contexts()[0].newCDPSession(popup);
  await popup.waitForFunction(() => document.querySelector('h1')?.textContent === 'Full-page screenshot'
    && !document.querySelector('#screenshotBtn').disabled && document.getAnimations().length === 0, null, { timeout: 10000 })
    .catch(() => fail('The popup never reached its resting state with Save enabled'));
  if (!await popup.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches)) fail('The popup is not in the light theme');
  const restStatus = await popup.locator('#status').textContent();
  if (restStatus) fail(`The popup shows a status at rest: "${restStatus}"`);
  return { attached, popup, popupCdp };
}

async function writeOpaque(name, png) {
  const rgb = opaqueRgb(readPng(png));
  const file = path.join(assets, name);
  await writeFile(file, rgb);
  const check = readPng(await readFile(file));
  if (check.width !== size.width || check.height !== size.height) fail(`${name} is ${check.width}×${check.height}, not 1280×800`);
  if (check.colorType !== 2 || check.depth !== 8) fail(`${name} has colour type ${check.colorType}, depth ${check.depth}; expected 2 (RGB), 8`);
  console.log(`${name}: ${check.width}×${check.height}, colour type ${check.colorType} (RGB, no alpha), ${rgb.length} bytes`);
}

const cleanup = [];
try {
  const server = await serve(root);
  cleanup.push(() => new Promise((resolve) => server.close(resolve)));
  const articleUrl = `http://127.0.0.1:${server.address().port}/webstore/demo/article.html`;
  const profile = await mkdtemp(path.join(tmpdir(), 'longform-store-'));
  cleanup.push(() => rm(profile, { recursive: true, force: true, maxRetries: 5 }));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_EXECUTABLE?.trim() || chromium.executablePath(),
    headless: true, chromiumSandbox: true, viewport: size, deviceScaleFactor: 1, colorScheme: null,
    // Page emulation does not reliably reach the extension popup, so the
    // light theme is a browser-wide default instead.
    args: ['--blink-settings=preferredColorScheme=1',
      '--enable-unsafe-extension-debugging', '--remote-debugging-port=0',
      `--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  cleanup.push(() => context.close());
  const browserCdp = await context.browser().newBrowserCDPSession();
  const page = context.pages()[0];
  const response = await page.goto(articleUrl, { waitUntil: 'load' });
  if (!response?.ok()) fail(`The demo page returned HTTP ${response?.status()}`);
  const pageCdp = await context.newCDPSession(page);

  const popupView = await openPopup(browserCdp, page, profile);
  const { attached, popup } = popupView;
  cleanup.push(() => attached.close());
  const pageAtRest = await shoot(pageCdp);
  const popupAtRest = await shootPopup(popupView);

  const downloads = [];
  popup.on('download', (download) => downloads.push(download));
  await popup.locator('#screenshotBtn').click({ timeout: 10000 });
  // Section 0 is announced while the page still sits at the top; wait for a
  // later section so the page pixels show the capture scrolling.
  const capturing = /^Capturing section [1-9]\d* of \d+…$/;
  await popup.waitForFunction((source) => {
    const text = document.querySelector('#status').textContent;
    return new RegExp(source).test(text) || !/^(Preparing page|Capturing section|Page changed)/.test(text);
  }, capturing.source, { timeout: 60000, polling: 'raf' }).catch(() => {});
  const [pageCapturing, popupCapturing] = await Promise.all([shoot(pageCdp), shootPopup(popupView)]);
  const capturingStatus = await popup.locator('#status').textContent();
  if (!capturing.test(capturingStatus)) fail(`The capture never showed a "Capturing section" status past the first (last status: "${capturingStatus}")`);
  if (await popup.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)) fail('The popup switched to the dark theme');
  console.log(`Mid-capture status: ${capturingStatus}`);

  await popup.waitForFunction(() => {
    const status = document.querySelector('#status');
    return status.textContent === 'Download started.' || status.classList.contains('error');
  }, null, { timeout: 120000 }).catch(() => fail('Save did not finish within 120 s'));
  const finalStatus = await popup.locator('#status').textContent();
  if (finalStatus !== 'Download started.') fail(`Save failed: "${finalStatus}"`);
  if (downloads.length !== 1) fail(`Save delivered ${downloads.length} downloads, expected 1`);
  const failure = await bounded(() => downloads[0].failure(), 15000);
  if (failure !== null) fail(`The download failed: ${failure}`);
  const savedFile = path.join(profile, 'saved.png');
  await bounded(() => downloads[0].saveAs(savedFile), 15000);
  const savedPng = await readFile(savedFile);
  const saved = readPng(savedPng);
  if (saved.width !== size.width || saved.height <= size.height) fail(`The saved PNG is ${saved.width}×${saved.height}; expected 1280 wide and taller than the viewport`);
  console.log(`Saved PNG: ${saved.width}×${saved.height}`);

  const template = await context.newPage();
  const templateCdp = await context.newCDPSession(template);
  const render = async (html) => {
    await template.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"></head>${html}</html>`, { waitUntil: 'load' });
    await template.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
    return shoot(templateCdp);
  };
  await writeOpaque(outputs.popup, await render(popupOverPage(pageAtRest, popupAtRest)));
  await writeOpaque(outputs.capturing, await render(popupOverPage(pageCapturing, popupCapturing)));
  await writeOpaque(outputs.result, await render(resultView(pageAtRest, savedPng, saved)));
} catch (error) {
  console.error(`store-screenshots: ${error.message}`);
  process.exitCode = 1;
} finally {
  for (const close of cleanup.reverse()) {
    try { await bounded(close); } catch (error) { console.error(`cleanup: ${error.message}`); process.exitCode = 1; }
  }
}
