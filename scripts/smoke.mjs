import { contentFiles, extensionFiles, iconFiles } from './extension-files.mjs';
import assert from 'node:assert/strict';
import { runPopupChecks } from './popup-checks.mjs';
import { reliabilityWorldScript, runReliabilityChecks } from './reliability-checks.mjs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { accessSync, constants, createReadStream } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const artifactsDir = path.join(repoRoot, 'artifacts', 'smoke');
const downloadsDir = path.join(artifactsDir, 'downloads');
const reportPath = path.join(artifactsDir, 'longform-smoke.json');
const releaseReportPath = path.join(artifactsDir, 'longform-release-smoke.json');
if (process.env.LONGFORM_RELIABILITY_CASE && !process.argv.some((arg) => ['--reliability', '--popup-reliability'].includes(arg))) {
  throw new Error('LONGFORM_RELIABILITY_CASE is for focused reliability runs only; unset it for the full gate.');
}
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const smokeHarnessHtml = '<!doctype html><meta charset="utf-8"><title>Longform smoke</title><script src="protocol.js"></script><script src="capture-transfer.js"></script><script src="capture-delivery.js"></script><script src="clipboard.js"></script><script src="popup.js"></script><script src="smoke.js"></script>';
const smokeHarnessScript = `
const params = new URL(location.href).searchParams;
const targetUrl = params.get('targetUrl') || '';
const filename = params.get('filename') || 'longform-capture-smoke.png';
const setState = (patch) => { window.__longformSmoke = { ...(window.__longformSmoke || {}), ...patch, at: new Date().toISOString() }; };
(async () => {
  const started = performance.now();
  setState({ status: 'booting', targetUrl });
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((candidate) => candidate.url === targetUrl);
  if (!tab?.id) throw new Error('Smoke target tab not found');
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: Longform.protocol.contentFiles });
  const client = await Longform.popup.connectSession(tab.id);
  await client.start('download');
  await new Promise((resolve, reject) => {
    let unsubscribe;
    const check = (state) => {
      if (state.phase === 'ready-to-deliver') { unsubscribe?.(); resolve(); }
      else if (['failed','expired','cancelled'].includes(state.phase)) { unsubscribe?.(); reject(Object.assign(new Error(state.errorCode || state.phase), { code: state.errorCode })); }
    };
    unsubscribe = client.subscribe(check);
    if (['ready-to-deliver','failed','expired','cancelled'].includes(client.snapshot().phase)) unsubscribe();
  });
  const { notice } = client.snapshot();
  const { blob, transferId } = await client.artifact();
  const [memory] = await chrome.scripting.executeScript({ target: { tabId: tab.id },
    args: [blob.size], func: (pngBytes) => {
      const metrics = Longform.page.measure();
      const canvas = Longform.geometry.getCanvasSize(metrics);
      const canvasPixels = canvas.width * canvas.height;
      const tilePixels = Math.ceil(metrics.viewportWidth * metrics.pixelRatio) * Math.ceil(metrics.viewportHeight * metrics.pixelRatio);
      const pngReserveBytes = Longform.capture.estimatePngBytes(canvasPixels, canvas.height);
      return { captureWorkingBytes: Longform.capture.estimateWorkingBytes({ canvasPixels, tilePixels, pngBytes: pngReserveBytes }),
        encodedCaptureWorkingBytes: Longform.capture.estimateWorkingBytes({ canvasPixels, tilePixels, pngBytes }),
        transferWorkingBytes: Longform.transfer.estimateWorkingBytes(pngBytes, canvasPixels), canvasPixels, tilePixels, pngBytes, pngReserveBytes };
    } });
  await client.commit(transferId);
  Longform.delivery.save(blob, filename);
  await client.result(transferId, 'success');
  setState({ durationMs: Math.round(performance.now() - started), notice, estimatedMemory: memory.result, artifact: { byteSize: blob.size, delivery: 'download' }, filename, status: 'success', success: true, targetTabId: tab.id, targetWindowId: tab.windowId });
  client.disconnect();
})().catch((error) => setState({ error: error.message || 'Smoke capture failed', errorCode: error.code, status: 'error', success: false }));
`;
// Solid colours unique to tests/fixtures/inner-scroller.html.
const innerColors = { topBar: [30, 58, 138], folders: [15, 118, 110], toolbar: [245, 158, 11], message: [236, 229, 213], marker: [255, 59, 138], statusBar: [124, 45, 18], notice: [124, 58, 237], icon: [8, 145, 178] };
const innerPageBackground = [247, 244, 234];
function recordCheckpoint(checkpoints, name, payload = {}) {
  checkpoints.push({
    name,
    at: new Date().toISOString(),
    ...payload,
  });
}

function getChromiumExecutable() {
  const configuredExecutable = process.env.CHROMIUM_EXECUTABLE?.trim();
  if (configuredExecutable) {
    return configuredExecutable;
  }

  const browserNames = process.platform === 'win32'
    ? ['chrome.exe', 'chromium.exe']
    : ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
  const searchDirectories = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  let systemExecutable = '';

  for (const directory of searchDirectories) {
    for (const browserName of browserNames) {
      const candidate = path.join(directory, browserName);

      try {
        accessSync(candidate, constants.X_OK);
        systemExecutable = candidate;
        break;
      } catch {
      }
    }

    if (systemExecutable) {
      break;
    }
  }

  const executable = systemExecutable || chromium.executablePath();

  if (!executable) {
    throw new Error(
      'Chromium executable not found. Set CHROMIUM_EXECUTABLE or run `mise run browser:install`.'
    );
  }

  return executable;
}

async function resetArtifactsDirectory() {
  await rm(artifactsDir, { force: true, recursive: true });
  await mkdir(downloadsDir, { recursive: true });
}

async function buildSmokeExtensionBundle(sourceDir) {
  const extensionDir = await mkdtemp(path.join(tmpdir(), 'longform-extension-'));

  for (const file of extensionFiles) {
    await copyFile(path.join(sourceDir, file), path.join(extensionDir, file));
  }

  await mkdir(path.join(extensionDir, 'icons'));
  for (const icon of iconFiles) {
    await copyFile(path.join(sourceDir, 'icons', icon), path.join(extensionDir, 'icons', icon));
  }

  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  manifest.permissions = Array.from(new Set([...(manifest.permissions || []), 'tabs']));
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(path.join(extensionDir, 'smoke.html'), smokeHarnessHtml);
  await writeFile(path.join(extensionDir, 'smoke.js'), smokeHarnessScript);
  await writeFile(path.join(extensionDir, 'reliability-world.js'), reliabilityWorldScript);

  return extensionDir;
}

function createStaticServer(rootDir) {
  const server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
      const relativePath = decodeURIComponent(requestUrl.pathname === '/' ? '/index.html' : requestUrl.pathname);
      const resolvedPath = path.resolve(rootDir, `.${relativePath}`);

      if (!resolvedPath.startsWith(rootDir)) {
        response.writeHead(403);
        response.end('Forbidden');
        return;
      }

      const fileInfo = await stat(resolvedPath);
      if (!fileInfo.isFile()) {
        response.writeHead(404);
        response.end('Not found');
        return;
      }

      const fileExtension = path.extname(resolvedPath);
      response.writeHead(200, {
        'Content-Type': mimeTypes[fileExtension] || 'application/octet-stream',
      });
      createReadStream(resolvedPath).pipe(response);
    } catch (error) {
      response.writeHead(error?.code === 'ENOENT' ? 404 : 500);
      response.end(error?.code === 'ENOENT' ? 'Not found' : 'Server error');
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Could not determine local smoke server port'));
        return;
      }

      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

async function writeReport(payload, targetPath = reportPath) {
  await mkdir(artifactsDir, { recursive: true });
  await writeFile(targetPath, `${JSON.stringify(payload, null, 2)}\n`);
}

// The preserved baseline report predates these fixtures.
const sinceBaseline = new Set(['inner-scroller', 'inner-scroller-changing', 'inner-scroller-flipped']);

async function compareBaseline(captureResults) {
  if (!captureResults.length) return null;
  let baseline;
  try { baseline = JSON.parse(await readFile(path.join(repoRoot, 'artifacts/baseline/chrome-baseline.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { available: false, reason: 'Supply the preserved baseline report at artifacts/baseline/chrome-baseline.json for a local comparison.' }; throw error; }
  return { available: true,
    method: 'Load-to-success wall time; same conservative current memory model applied to baseline dimensions/PNG bytes. Estimates are not browser RSS measurements.',
    tradeoff: 'The new path adds finite-content preparation with two stable samples 150ms apart, exact coverage validation, restoration before encoding, and verified chunk transfer. Most fixtures take longer because of that work. Both paths include browser scheduling and cold-start variation; single-run speedups cannot be attributed to one mechanism. Estimates compare output geometry under the same current model, not historical browser RSS.',
    fixtures: captureResults.filter((current) => !sinceBaseline.has(current.label)).map((current) => {
      const previous = baseline.captureResults.find((result) => result.label === current.label);
      assert.ok(previous, `Baseline contains ${current.label}`);
      const elapsed = (report, label) => Date.parse(report.checkpoints.find((event) => event.name === `${label}.capture.succeeded`).at)
        - Date.parse(report.checkpoints.find((event) => event.name === `${label}.loaded`).at);
      const baselineDurationMs = elapsed(baseline, current.label);
      const durationMs = Date.parse(checkpoints.find((event) => event.name === `${current.label}.capture.succeeded`).at)
        - Date.parse(checkpoints.find((event) => event.name === `${current.label}.loaded`).at);
      const diagnostics = previous.smokeResult.captureDiagnostics;
      const canvasPixels = diagnostics.canvas.width * diagnostics.canvas.height;
      const tilePixels = Math.ceil(diagnostics.metrics.viewportWidth * diagnostics.metrics.pixelRatio)
        * Math.ceil(diagnostics.metrics.viewportHeight * diagnostics.metrics.pixelRatio);
      const raw = canvasPixels * 4 + diagnostics.canvas.height;
      const pngReserveBytes = raw + Math.ceil(raw / 16383) * 5 + Math.ceil(raw / 32768) * 12 + 1024;
      const baselineEstimatedCaptureBytes = Math.max(8 * canvasPixels + 32 * tilePixels, 12 * canvasPixels + 2 * pngReserveBytes) + 16 * 1024 * 1024;
      return { label: current.label, baselineDurationMs, durationMs, durationRatio: Number((durationMs / baselineDurationMs).toFixed(3)),
        baselineEstimatedCaptureBytes, estimatedMemory: current.smokeResult.estimatedMemory };
    }) };
}

const checkpoints = [];
const harnessDiagnostics = [];

async function inspectCapture(browserContext, pngPath, { checkRightEdge = false, pixelRegions = [], colors = [], named = {} } = {}) {
  const data = await readFile(pngPath);
  const dataUrl = `data:image/png;base64,${data.toString('base64')}`;
  const page = await browserContext.newPage();

  try {
    return await page.evaluate(async ({ source, checkRightEdge: shouldCheckRightEdge, pixelRegions, colors, named }) => {
      const image = new Image();
      image.src = source;
      await image.decode();

      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;

      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);

      const startY = Math.floor(canvas.height * 0.75);
      const sampleStep = 4;
      let sampledPixels = 0;
      let markerPixels = 0;
      let rightEdgeRatio = null;

      for (let y = startY; y < canvas.height; y += sampleStep) {
        const row = context.getImageData(0, y, canvas.width, 1).data;

        for (let x = 0; x < canvas.width; x += sampleStep) {
          const offset = x * 4;
          const red = row[offset];
          const green = row[offset + 1];
          const blue = row[offset + 2];

          sampledPixels += 1;
          if (red > 230 && green < 90 && blue > 110) {
            markerPixels += 1;
          }
        }
      }

      if (shouldCheckRightEdge) {
        const stripWidth = Math.min(14, canvas.width);
        const endY = Math.floor(canvas.height * 0.82);
        let edgePixels = 0;
        let pageBackgroundPixels = 0;

        for (let y = 0; y < endY; y += 8) {
          const row = context.getImageData(canvas.width - stripWidth, y, stripWidth, 1).data;

          for (let offset = 0; offset < row.length; offset += 4) {
            const red = row[offset];
            const green = row[offset + 1];
            const blue = row[offset + 2];

            edgePixels += 1;
            if (red < 45 && green > 165 && blue > 85 && blue < 165) {
              pageBackgroundPixels += 1;
            }
          }
        }

        rightEdgeRatio = edgePixels ? pageBackgroundPixels / edgePixels : 0;
      }

      const rowsOf = (color) => {
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        let firstRow = -1, lastRow = -1, lastHalfFilledRow = -1, halfFilledRows = 0, matchingPixels = 0;
        for (let y = 0; y < canvas.height; y++) {
          let count = 0;
          for (let x = 0; x < canvas.width; x++) {
            const i = (y * canvas.width + x) * 4;
            if (color.every((channel, index) => Math.abs(channel - data[i + index]) <= 8)) count++;
          }
          if (count) { if (firstRow < 0) firstRow = y; lastRow = y; matchingPixels += count; }
          if (count * 2 >= canvas.width) { halfFilledRows++; lastHalfFilledRow = y; }
        }
        return { firstRow, lastRow, lastHalfFilledRow, halfFilledRows, matchingPixels };
      };

      return {
        width: canvas.width,
        height: canvas.height,
        sampledPixels,
        markerPixels,
        markerRatio: sampledPixels ? markerPixels / sampledPixels : 0,
        rightEdgeRatio,
        colorRows: colors.map(rowsOf),
        namedRows: Object.fromEntries(Object.entries(named).map(([name, color]) => [name, rowsOf(color)])),
        pixelRegions: pixelRegions.map((region) => {
          const left = Math.max(0, Math.floor(region.left)); const top = Math.max(0, Math.floor(region.top));
          const width = Math.min(canvas.width - left, Math.ceil(region.width));
          const height = Math.min(canvas.height - top, Math.ceil(region.height));
          const pixels = context.getImageData(left, top, width, height).data;
          let matchingPixels = 0;
          for (let i = 0; i < pixels.length; i += 4) if (region.color.every((channel, index) => Math.abs(channel - pixels[i + index]) <= 8)) matchingPixels++;
          return { ...region, matchingPixels };
        }),
      };
    }, { source: dataUrl, checkRightEdge, pixelRegions, colors, named });
  } finally {
    await page.close();
  }
}

async function prepareInnerScroller(page, { selector, scrollTop }) {
  return page.evaluate(async ({ selector, scrollTop }) => {
    const panel = document.querySelector(selector);
    panel.scrollTop = scrollTop;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = (query) => { const { left, top, right, bottom } = document.querySelector(query).getBoundingClientRect(); return { left, top, right, bottom }; };
    return { scrolled: panel.scrollTop, range: panel.scrollHeight - panel.clientHeight, pixelRatio: devicePixelRatio,
      topBar: box('.topbar'), folders: box('.folders'), toolbar: box('.toolbar'), statusBar: box('.statusbar'), notice: box('.notice'), panel: box(selector),
      markerGap: parseFloat(getComputedStyle(document.querySelector('[data-longform-end-marker]')).marginBottom),
      iconArea: [...document.querySelectorAll('.icon')].reduce((total, icon) => total + icon.getBoundingClientRect().width * icon.getBoundingClientRect().height, 0),
      messages: [...document.querySelectorAll('.message')].reduce((total, message) => ({ count: total.count + 1, height: total.height + message.getBoundingClientRect().height }), { count: 0, height: 0 }) };
  }, { selector, scrollTop });
}

function checkInnerScroller({ label, screenOnly, scene, capture, viewport }) {
  const { width, height, namedRows: rows } = capture; const scale = scene.pixelRatio;
  const area = (box) => (box.right - box.left) * (box.bottom - box.top) * scale * scale;
  assert.equal(width, viewport.width * scale, `${label} is one screen wide`);
  assert.equal(height, Math.round((viewport.height + (screenOnly ? 0 : scene.range)) * scale),
    screenOnly ? `${label} is one screen high` : `${label} is the screen plus the panel scroll range high`);
  for (const [name, box] of [['topBar', scene.topBar], ['folders', scene.folders], ['toolbar', scene.toolbar], ['notice', scene.notice]]) {
    const found = rows[name];
    assert.ok(found.lastRow < viewport.height * scale, `${label} ${name} is drawn once, inside the first screen, last row ${found.lastRow}`);
    assert.ok(Math.abs(found.firstRow - Math.floor(box.top * scale)) <= 1, `${label} ${name} starts at its position, first row ${found.firstRow}`);
    assert.ok(found.matchingPixels >= 0.9 * area(box) && found.matchingPixels <= area(box), `${label} ${name} is whole and not repeated, ${found.matchingPixels} pixels`);
  }
  for (const name of ['topBar', 'toolbar']) assert.ok(rows[name].halfFilledRows >= Math.floor((scene[name].bottom - scene[name].top) * scale) - 4, `${label} ${name} is one band, ${rows[name].halfFilledRows} full rows`);
  const status = rows.statusBar;
  assert.ok(status.firstRow >= height - Math.ceil((scene.statusBar.bottom - scene.statusBar.top) * scale) - 1 && status.lastRow >= height - 2,
    `${label} status bar is at the very bottom, rows ${status.firstRow} to ${status.lastRow} of ${height}`);
  assert.ok(status.matchingPixels >= 0.9 * area(scene.statusBar) && status.matchingPixels <= area(scene.statusBar), `${label} status bar is whole and not repeated, ${status.matchingPixels} pixels`);
  if (screenOnly) return assert.equal(rows.marker.matchingPixels, 0, `${label} shows no end marker, only the visible screen`);
  assert.ok(Math.abs(rows.message.halfFilledRows - scene.messages.height * scale) <= 6,
    `${label} has ${scene.messages.count} messages, ${scene.messages.height}px in all, ${rows.message.halfFilledRows} rows`);
  // One anti-aliased pixel of the status bar text can match the message colour, so only a filled row counts as a message.
  assert.ok(rows.message.lastHalfFilledRow < rows.marker.firstRow,
    `${label} ends with the marker, last message row ${rows.message.lastHalfFilledRow}, marker from row ${rows.marker.firstRow}`);
  assert.ok(rows.icon.matchingPixels >= 0.9 * scene.iconArea * scale * scale && rows.icon.matchingPixels <= scene.iconArea * scale * scale,
    `${label} keeps the icon of every message, ${rows.icon.matchingPixels} pixels`);
  assert.ok(Math.abs(status.firstRow - rows.marker.lastRow - 1 - scene.markerGap * scale) <= 3, `${label} marker ends its margin above the status bar, last row ${rows.marker.lastRow}`);
}

async function runCaptureTarget({
  baseUrl,
  browserContext,
  extensionId,
  label,
  route,
  checkRightEdge = false,
  requireFooterMarker = false,
  colorChecks = [],
  inner = null,
}) {
  const targetUrl = new URL(route, baseUrl).href;
  const targetPage = await browserContext.newPage();
  await targetPage.goto(targetUrl, { waitUntil: 'networkidle' });

  const pageMetrics = await targetPage.evaluate(() => {
    const marker = document.querySelector('[data-longform-end-marker]');
    const markerRect = marker?.getBoundingClientRect();

    return {
      pageHeight: document.documentElement.scrollHeight,
      pageWidth: document.documentElement.scrollWidth,
      title: document.title,
      url: window.location.href,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      marker: markerRect
        ? {
            bottom: markerRect.bottom + window.scrollY,
            top: markerRect.top + window.scrollY,
          }
        : null,
      pixelRegions: [...document.querySelectorAll('h1, h2')].map((element) => {
        const rect = element.getBoundingClientRect();
        const color = getComputedStyle(element).color.match(/[\d.]+/g).slice(0, 3).map(Number);
        return { left: rect.left + scrollX, top: rect.top + scrollY, width: rect.width, height: rect.height, color };
      }),
    };
  });

  const colorBoxes = await targetPage.evaluate((checks) => checks.map(({ selector }) => {
    const rect = document.querySelector(selector).getBoundingClientRect();
    return { left: rect.left + scrollX, right: rect.right + scrollX, top: rect.top + scrollY, bottom: rect.bottom + scrollY };
  }), colorChecks);

  const scene = inner && await prepareInnerScroller(targetPage, inner);
  if (inner) assert.equal(scene.scrolled, inner.scrollTop, `${label} fixture scrolls its panel`);
  const pageState = (panelSelector) => targetPage.evaluate((selector) => ({ x: scrollX, y: scrollY, panelTop: selector ? document.querySelector(selector).scrollTop : null,
    styles: [...document.querySelectorAll('*')].map((node) => node.getAttribute('style')) }), panelSelector);

  recordCheckpoint(checkpoints, `${label}.loaded`, pageMetrics);

  const harnessPage = await browserContext.newPage();
  harnessPage.on('console', (message) => {
    harnessDiagnostics.push({
      label,
      text: message.text(),
      type: message.type(),
    });
  });
  harnessPage.on('pageerror', (error) => {
    harnessDiagnostics.push({
      label,
      text: error.message,
      type: 'pageerror',
    });
  });

  const requestedFilename = `longform-capture-smoke-${label}.png`;
  let downloadObserved = false;
  const originalState = await pageState(inner?.selector);
  const downloadPromise = harnessPage.waitForEvent('download', { timeout: 45000 }).then((download) => { downloadObserved = true; return download; });
  downloadPromise.catch(() => {});
  const harnessUrl = `chrome-extension://${extensionId}/smoke.html?targetUrl=${encodeURIComponent(targetUrl)}&filename=${encodeURIComponent(requestedFilename)}`;
  await harnessPage.goto(harnessUrl, { waitUntil: 'domcontentloaded' });
  await harnessPage.waitForFunction(
    () => {
      const state = window.__longformSmoke;
      return state?.success === true || state?.status === 'error';
    },
    null,
    { timeout: 45000 }
  );

  const smokeResult = await harnessPage.evaluate(() => window.__longformSmoke);
  if (!smokeResult?.success) {
    downloadPromise.catch(() => {});
    recordCheckpoint(checkpoints, `${label}.capture.failed`, {
      smokeResult,
    });
    if (label === 'near-limit' && smokeResult?.errorCode === 'page-too-large') {
      assert.equal(downloadObserved, false, 'Memory rejection produces no output');
      assert.deepEqual(await pageState(inner?.selector), originalState, 'Memory rejection restores page');
      await harnessPage.close(); await targetPage.close();
      return { label, pageMetrics, smokeResult, safelyRejected: true, output: false, restored: true };
    }
    throw new Error(
      `Capture failed for ${label}: ${smokeResult?.error || 'Unknown smoke failure'}`
    );
  }

  const screenOnly = Boolean(inner?.screenOnly);
  assert.equal(smokeResult.notice, screenOnly ? 'visible-screen-only' : null,
    screenOnly ? `${label} says only the visible screen was captured` : `${label} publishes no notice`);
  // Removing the last inline property leaves an empty style attribute; empty counts as absent.
  const settled = (state) => ({ ...state, styles: state.styles.map((style) => style || null) });
  if (inner) assert.deepEqual(settled(await pageState(inner.selector)), settled(originalState), `${label} puts the panel scroll position and every style attribute back`);

  recordCheckpoint(checkpoints, `${label}.capture.succeeded`, {
    artifactByteSize: smokeResult?.artifact?.byteSize,
    artifactDelivery: smokeResult?.artifact?.delivery,
    captureDiagnostics: smokeResult?.captureDiagnostics,
    requestedFilename,
  });

  const download = await downloadPromise;
  const artifactCopyPath = path.join(
    artifactsDir,
    download.suggestedFilename() || requestedFilename
  );
  await download.saveAs(artifactCopyPath);
  const downloadedPngInfo = await stat(artifactCopyPath);

  const textRegions = screenOnly ? [] : pageMetrics.pixelRegions;
  // Panel mode never draws these, so they keep the canvas's page-background fill.
  const besideRegions = inner && !screenOnly ? [{ left: 0, top: pageMetrics.viewportHeight, width: scene.panel.left,
    height: scene.panel.bottom + scene.range - pageMetrics.viewportHeight, color: innerPageBackground }] : [];
  const footerMarker = await inspectCapture(browserContext, artifactCopyPath, { checkRightEdge, pixelRegions: [...textRegions, ...besideRegions],
    colors: colorChecks.map(({ color }) => color), named: inner ? innerColors : {} });
  const pngDimensions = {
    height: footerMarker.height,
    width: footerMarker.width,
  };

  if (requireFooterMarker && footerMarker.markerPixels < 100) {
    throw new Error(`Footer marker was not found in ${label} capture`);
  }

  if (checkRightEdge && footerMarker.rightEdgeRatio < 0.9) {
    throw new Error(`Scrollbar edge was visible in ${label} capture`);
  }
  const scale = footerMarker.width / pageMetrics.viewportWidth;
  const viewportRows = pageMetrics.viewportHeight * scale;
  colorChecks.forEach(({ name, expect }, index) => {
    const rows = footerMarker.colorRows[index]; const box = colorBoxes[index];
    const where = `${label} ${name}`;
    if (expect === 'absent') return assert.equal(rows.matchingPixels, 0, `${where} is hidden in every tile`);
    assert.ok(rows.lastRow < viewportRows, `${where} stays inside the first screen, last row ${rows.lastRow}`);
    assert.ok(rows.firstRow >= Math.floor(box.top * scale) - 1 && rows.firstRow <= Math.ceil(box.top * scale) + 1, `${where} starts at its page position, first row ${rows.firstRow}`);
    if (expect === 'top') assert.ok(rows.halfFilledRows >= Math.floor(box.bottom * scale) - 4, `${where} is a band, ${rows.halfFilledRows} full rows`);
    assert.ok(rows.lastRow >= Math.floor(box.bottom * scale) - 3, `${where} is not cut short by the next tile, last row ${rows.lastRow}`);
    assert.ok(rows.matchingPixels >= 0.95 * (box.right - box.left) * (box.bottom - box.top) * scale * scale, `${where} is complete, ${rows.matchingPixels} pixels`);
  });
  if (inner) checkInnerScroller({ label, screenOnly, scene, capture: footerMarker,
    viewport: { width: pageMetrics.viewportWidth, height: pageMetrics.viewportHeight } });
  for (const region of footerMarker.pixelRegions.slice(0, textRegions.length)) assert.ok(region.matchingPixels >= 10,
    `${label} contains expected text-color pixels in interior region at ${region.top}`);
  for (const region of footerMarker.pixelRegions.slice(textRegions.length)) assert.ok(region.matchingPixels >= 0.99 * region.width * region.height,
    `${label} shows page background beside the panel, ${region.matchingPixels} of ${region.width * region.height} pixels`);

  recordCheckpoint(checkpoints, `${label}.artifact.saved`, {
    artifactPath: artifactCopyPath,
    bytes: downloadedPngInfo.size,
    footerMarker,
    pngDimensions,
  });

  await harnessPage.close();
  await targetPage.close();

  return {
    artifactPath: artifactCopyPath,
    footerMarker,
    label,
    pageMetrics,
    pngDimensions,
    smokeResult,
    colorRows: footerMarker.colorRows,
  };
}

async function runReleaseSmoke() {
  let releaseBrowserContext;
  let releaseUserDataDir;

  try {
    const stdout = execFileSync('npm', ['run', 'package:release'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    const packageResult = JSON.parse(stdout.slice(stdout.indexOf('{')));
    const releaseDir = packageResult.releaseDir;
    const zipEntries = execFileSync('unzip', ['-Z1', packageResult.zipPath], { encoding: 'utf8' })
      .trim().split('\n').filter((entry) => !entry.endsWith('/')).sort();
    assert.deepEqual(zipEntries, [...extensionFiles, ...iconFiles.map((icon) => `icons/${icon}`)].sort());
    for (const file of zipEntries) {
      const archived = execFileSync('unzip', ['-p', packageResult.zipPath, file]);
      assert.deepEqual(archived, await readFile(path.join(repoRoot, file)), `Archive bytes match ${file}`);
      assert.deepEqual(await readFile(path.join(releaseDir, file)), archived, `Unpacked bytes match ${file}`);
    }

    releaseUserDataDir = await mkdtemp(path.join(tmpdir(), 'longform-release-smoke-'));
    releaseBrowserContext = await chromium.launchPersistentContext(releaseUserDataDir, {
      executablePath: getChromiumExecutable(),
      headless: true,
      args: [
        `--disable-extensions-except=${releaseDir}`,
        `--load-extension=${releaseDir}`,
      ],
    });

    let [serviceWorker] = releaseBrowserContext.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await releaseBrowserContext.waitForEvent('serviceworker', { timeout: 15000 });
    }

    assert.deepEqual(await serviceWorker.evaluate(() => Longform.protocol.contentFiles), contentFiles);
    const extensionId = new URL(serviceWorker.url()).host;
    const popupPage = await releaseBrowserContext.newPage();
    await popupPage.goto(`chrome-extension://${extensionId}/popup.html`, {
      waitUntil: 'domcontentloaded',
    });
    await popupPage.waitForFunction(() => (
      document.querySelector('h1')?.textContent === 'Full-page screenshot'
      && document.getElementById('screenshotBtn')?.textContent?.trim() === 'Save'
      && document.getElementById('copyBtn')?.textContent?.trim() === 'Copy'
    ));

    const popupState = await popupPage.evaluate(() => ({
      copyLabel: document.getElementById('copyBtn')?.getAttribute('aria-label'),
      copyText: document.getElementById('copyBtn')?.textContent?.trim(),
      heading: document.querySelector('h1')?.textContent,
      oldMetadataPresent: Boolean(document.querySelector('#tabTitle, #tabUrl, #tabFavicon, #statusDetail')),
      screenshotLabel: document.getElementById('screenshotBtn')?.getAttribute('aria-label'),
      screenshotText: document.getElementById('screenshotBtn')?.textContent?.trim(),
      statusAtomic: document.getElementById('status')?.getAttribute('aria-atomic'),
      statusLive: document.getElementById('status')?.getAttribute('aria-live'),
      statusRole: document.getElementById('status')?.getAttribute('role'),
      title: document.title,
    }));

    assert.equal(popupState.title, 'Longform');
    assert.equal(popupState.heading, 'Full-page screenshot');
    assert.equal(popupState.copyText, 'Copy');
    assert.equal(popupState.screenshotText, 'Save');
    assert.equal(popupState.copyLabel, 'Copy full-page screenshot as PNG');
    assert.equal(popupState.screenshotLabel, 'Save full-page screenshot as PNG');
    assert.equal(popupState.statusRole, 'status');
    assert.equal(popupState.statusLive, 'polite');
    assert.equal(popupState.statusAtomic, 'true');
    assert.equal(popupState.oldMetadataPresent, false);
    await popupPage.waitForFunction(() => (
      document.getElementById('status').textContent === 'Open a regular web page, then try again.'
    ));
    assert.equal(await popupPage.locator('#status').getAttribute('class'), 'status error');
    assert.equal(await popupPage.locator('#screenshotBtn').isDisabled(), true);
    assert.equal(await popupPage.locator('#copyBtn').isDisabled(), true);

    const report = {
      ok: true,
      extensionId,
      packageResult,
      popupState,
      releaseDir,
      reportPath: releaseReportPath,
      serviceWorkerUrl: serviceWorker.url(),
    };

    await writeReport(report, releaseReportPath);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    const report = {
      ok: false,
      error: error.message,
      reportPath: releaseReportPath,
    };

    await writeReport(report, releaseReportPath);
    console.error(JSON.stringify(report, null, 2));
    process.exitCode = 1;
  } finally {
    if (releaseBrowserContext) {
      await releaseBrowserContext.close();
    }

    if (releaseUserDataDir) {
      await rm(releaseUserDataDir, { force: true, recursive: true });
    }
  }
}

if (process.argv.includes('--release')) {
  await runReleaseSmoke();
} else {
  let browserContext;
  let localServer;
  let userDataDir;
  let smokeExtensionDir;

try {
  await resetArtifactsDirectory();
  const chromiumExecutable = getChromiumExecutable();
  const serverState = await createStaticServer(repoRoot);
  localServer = serverState.server;
  const { baseUrl } = serverState;
  userDataDir = await mkdtemp(path.join(tmpdir(), 'longform-smoke-'));
  smokeExtensionDir = await buildSmokeExtensionBundle(repoRoot);

  browserContext = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromiumExecutable,
    headless: true,
    acceptDownloads: true,
    downloadsPath: downloadsDir,
    viewport: { width: 1280, height: 720 },
    // Playwright disables BFCache by default. Reliability tests must observe
    // the browser's genuine history lifecycle rather than force a reload.
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
    args: [
      `--disable-extensions-except=${smokeExtensionDir}`,
      `--load-extension=${smokeExtensionDir}`,
      '--remote-debugging-port=0',
    ],
  });

  let [serviceWorker] = browserContext.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await browserContext.waitForEvent('serviceworker', { timeout: 15000 });
  }

  const extensionId = new URL(serviceWorker.url()).host;
  assert.deepEqual(await serviceWorker.evaluate(() => Longform.protocol.contentFiles), contentFiles);
  const commands = await serviceWorker.evaluate(() => chrome.commands.getAll());
  assert.ok(commands.find(({ name }) => name === '_execute_action')?.shortcut, 'The browser kept the suggested toolbar shortcut');
  recordCheckpoint(checkpoints, 'extension.loaded', {
    extensionId,
    serviceWorkerUrl: serviceWorker.url(),
  });

  const landingPage = await browserContext.newPage();
  await landingPage.goto(baseUrl, { waitUntil: 'networkidle' });

  const landingMetrics = await landingPage.evaluate(() => ({
    pageHeight: document.documentElement.scrollHeight,
    pageWidth: document.documentElement.scrollWidth,
    title: document.title,
    url: window.location.href,
    viewportHeight: window.innerHeight,
    viewportWidth: window.innerWidth,
  }));

  recordCheckpoint(checkpoints, 'landing.loaded', landingMetrics);
  await landingPage.close();

  const captureTargets = [
    ['dark-footer', '/tests/fixtures/dark-footer.html'],
    ['no-scrollbar', '/tests/fixtures/no-scrollbar.html'],
    ['nested-long-page', '/tests/fixtures/nested-long-page.html'],
    ['sticky-elements', '/tests/fixtures/sticky-elements.html'],
    ['escaped-background', '/tests/fixtures/escaped-background.html'],
    ['background-mismatch', '/tests/fixtures/background-mismatch.html'],
    ['horizontal-overflow', '/tests/fixtures/horizontal-overflow.html'],
    ['near-limit', '/tests/fixtures/near-limit.html'],
    ['smooth-marquee', '/tests/fixtures/smooth-marquee.html'],
    ['inner-scroller', '/tests/fixtures/inner-scroller.html', { selector: '.panel', scrollTop: 300 }],
    ['inner-scroller-changing', '/tests/fixtures/inner-scroller.html?changing', { selector: '.panel', scrollTop: 300, screenOnly: true }],
    ['inner-scroller-flipped', '/tests/fixtures/inner-scroller.html?flipped', { selector: '.panel', scrollTop: 300, screenOnly: true }],
  ];
  const captureResults = [];
  // Solid colours unique to each fixture.
  const colorChecks = { 'sticky-elements': [
    { name: 'header', selector: 'header', color: [106, 27, 154], expect: 'top' },
    { name: 'side rail', selector: '.rail', color: [0, 179, 164], expect: 'first-screen' },
    { name: 'fixed widget', selector: '.float', color: [255, 176, 0], expect: 'absent' },
    { name: 'bottom bar', selector: '.bar', color: [139, 195, 74], expect: 'absent' },
  ], 'escaped-background': [
    { name: 'header', selector: 'header', color: [106, 27, 154], expect: 'top' },
  ] };

  for (const [label, route, inner] of process.argv.some((arg) => ['--popup', '--reliability', '--popup-reliability'].includes(arg)) ? [] : captureTargets) {
    captureResults.push(await runCaptureTarget({
      baseUrl,
      browserContext,
      extensionId,
      label,
      checkRightEdge: label === 'no-scrollbar',
      requireFooterMarker: !inner?.screenOnly,
      colorChecks: colorChecks[label] || [],
      inner,
      route,
    }));
  }

  const popupChecks = process.argv.some((arg) => ['--reliability', '--fixtures'].includes(arg)) ? [] : await runPopupChecks({ browserContext, serviceWorker, baseUrl, userDataDir, artifactsDir });
  const reliabilityChecks = process.argv.some((arg) => ['--popup', '--fixtures'].includes(arg)) ? null : await runReliabilityChecks({ browserContext, serviceWorker, baseUrl, artifactsDir });
  const performanceComparison = await compareBaseline(captureResults);

  const report = {
    ok: true,
    baseUrl,
    smokeExtensionPath: smokeExtensionDir,
    captureResults,
    popupChecks,
    reliabilityChecks,
    performanceComparison,
    manualAcceptance: { productionToolbar: 'unverified by this harness in Chrome and Edge', screenReaderSpeech: 'manual check required', releaseReady: false },
    extensionPath: repoRoot,
    artifactPath: captureResults[0]?.artifactPath,
    reportPath,
    checkpoints,
    harnessDiagnostics,
  };

  await writeReport(report);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  const report = {
    ok: false,
    error: error.message,
    smokeExtensionPath: smokeExtensionDir,
    extensionPath: repoRoot,
    reportPath,
    harnessDiagnostics,
    checkpoints,
  };

  await writeReport(report);
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  if (browserContext) {
    await browserContext.close();
  }

  if (localServer) {
    await new Promise((resolve, reject) => {
      localServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  }

  if (userDataDir) {
    await rm(userDataDir, { force: true, recursive: true });
  }

  if (smokeExtensionDir) {
    await rm(smokeExtensionDir, { force: true, recursive: true });
  }
}
}
