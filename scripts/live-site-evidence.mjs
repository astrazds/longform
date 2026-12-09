import { setTimeout as delay } from 'node:timers/promises';

class DeadlineError extends Error {}

export async function bounded(action, ms = 10000) {
  let timer;
  try {
    return await Promise.race([action(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DeadlineError(`timed out after ${ms} ms`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export async function runCase(id, url, work) {
  const row = { id, url, outcome: 'setup-error' };
  const cleanup = [];
  try {
    await work(row, (name, close) => cleanup.push([name, close]));
  } catch (error) {
    row.error = error.message;
  } finally {
    for (const [name, close] of cleanup.reverse()) {
      try { await bounded(close); } catch (error) {
        (row.cleanupErrors ??= []).push(`${name}: ${error.message}`);
      }
    }
  }
  return row;
}

export async function openSite(row, page, selector) {
  row.outcome = 'site-unavailable';
  const response = await page.goto(row.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  row.http = response?.status();
  row.finalUrl = page.url();
  if (!response?.ok()) throw new Error(`Navigation HTTP ${row.http}`);
  await page.locator(selector).first().waitFor({ state: 'attached', timeout: 15000 });
  row.outcome = 'driver-error';
}

export function insertionPhase({ clickedAt, phases }, insertedAt) {
  if (!Number.isFinite(clickedAt) || !Number.isFinite(insertedAt) || insertedAt <= clickedAt) return null;
  return phases.find(({ at, label }, i) => (
    label?.startsWith('Capturing section ')
    && at >= clickedAt && insertedAt > at + 1 && insertedAt < phases[i + 1]?.at - 1
  ))?.label ?? null;
}

export async function pngInfo(bytes, popup) {
  if (bytes.length < 33 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a'
      || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR'
      || bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND') return null;
  const size = await popup.evaluate(async (encoded) => {
    const blob = new Blob([Uint8Array.fromBase64(encoded)], { type: 'image/png' });
    try {
      const image = await createImageBitmap(blob);
      const size = { width: image.width, height: image.height };
      image.close();
      return size;
    } catch (error) {
      if (error.name === 'InvalidStateError') return null;
      throw error;
    }
  }, bytes.toString('base64'));
  if (!size || size.width !== bytes.readUInt32BE(16) || size.height !== bytes.readUInt32BE(20)) return null;
  return { ...size, bytes: bytes.length };
}

export async function captureSave(row, popup, { probes, save, inspect }, {
  graceMs = 1000, deliveryMs = 15000, diagnosticMs = 10000, fileMs = 15000,
} = {}) {
  const downloads = [];
  const remember = (download) => downloads.push(download);
  popup.on('download', remember);
  row.failures = [];
  const sample = async (label, action, ms = diagnosticMs) => {
    try { return await bounded(action, ms); } catch (error) {
      (row.evidenceErrors ??= []).push(`${label}: ${error.message}`);
    }
  };
  const start = Date.now();
  let clicked = false;
  let terminal = false;
  try {
    await popup.locator('#screenshotBtn').click({ timeout: 10000 });
    clicked = true;
    await popup.waitForFunction(() => {
      const s = document.querySelector('#status');
      return s.textContent === 'Download started.' || s.classList.contains('error');
    }, null, { timeout: 135000 });
    terminal = true;
  } catch (error) {
    if (clicked && error.name === 'TimeoutError') row.failures.push('capture-timeout');
    else row.error = error.message;
  }
  row.elapsedMs = Date.now() - start;
  row.message = await sample('status', () => popup.locator('#status').textContent({ timeout: 2000 }));
  const success = row.message === 'Download started.';
  if (terminal && success && !downloads.length) {
    try { await popup.waitForEvent('download', { timeout: 10000 }); } catch (error) {
      if (error.name === 'TimeoutError') row.failures.push('missing-download');
      else row.error = error.message;
    }
  }
  for (const [label, probe] of Object.entries(probes)) Object.assign(row, await sample(label, probe));
  await delay(graceMs);
  if (downloads.length) {
    const first = downloads[0];
    try {
      const reason = await bounded(() => first.failure(), deliveryMs);
      if (reason !== null) {
        row.delivery = 'failed';
        row.downloadError = reason;
        row.failures.push('download-failed');
      } else {
        row.delivery = 'completed';
        row.savedFile = await sample('save file', () => save(first), fileMs);
        if (row.savedFile !== undefined) {
          const png = await sample('inspect PNG', () => inspect(row.savedFile), fileMs);
          if (png === null) row.failures.push('invalid-png');
          else if (png !== undefined) row.png = png;
        }
      }
    } catch (error) {
      if (error instanceof DeadlineError) {
        row.delivery = 'timed-out';
        row.failures.push('artifact-timeout');
        void first.cancel().catch(() => {});
      } else {
        row.delivery = 'unknown';
        (row.evidenceErrors ??= []).push(`download status: ${error.message}`);
      }
    }
  }
  await sample('close popup', () => popup.close());
  popup.off('download', remember);
  row.downloads = downloads.length;
  const countMismatch = terminal && row.message !== undefined && row.downloads !== Number(success);
  if (row.downloads > 1 || countMismatch) row.failures.push('download-count');
  if (row.after && (Math.abs(row.before.x - row.after.x) > 1 || Math.abs(row.before.y - row.after.y) > 1)) {
    row.failures.push('scroll-not-restored');
  }
  if (row.failures.length) row.outcome = 'failed';
  else if (!terminal || row.error || row.evidenceErrors?.length) row.outcome = 'driver-error';
  else if (row.trigger === 'not-exercised') row.outcome = 'not-exercised';
  else row.outcome = success ? 'review-png' : 'review-refusal';
}
