import { setTimeout as delay } from 'node:timers/promises';

export async function runCase(id, url, work) {
  const row = { id, url, outcome: 'setup-error' };
  const cleanup = [];
  try {
    await work(row, (name, close) => cleanup.push([name, close]));
  } catch (error) {
    row.error = error.message;
  } finally {
    for (const [name, close] of cleanup.reverse()) {
      try { await close(); } catch (error) {
        (row.cleanupErrors ??= []).push(`${name}: ${error.message}`);
      }
    }
  }
  return row;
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

export async function captureSave(row, popup, readAfter, saveFirst, { graceMs = 1000, saveMs = 15000 } = {}) {
  const downloads = [];
  const remember = (download) => downloads.push(download);
  popup.on('download', remember);
  row.failures = [];
  const sample = async (label, action) => {
    try { await action(); } catch (error) {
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
  await sample('status', async () => { row.message = await popup.locator('#status').textContent({ timeout: 2000 }); });
  const success = row.message === 'Download started.';
  if (terminal && success && !downloads.length) {
    try { await popup.waitForEvent('download', { timeout: 10000 }); } catch (error) {
      if (error.name === 'TimeoutError') row.failures.push('missing-download');
      else row.error = error.message;
    }
  }
  await sample('after capture', () => readAfter(row, sample));
  await delay(graceMs);
  if (downloads.length) await sample('PNG', async () => {
    const expired = Symbol('save deadline');
    let timer;
    try {
      const png = await Promise.race([saveFirst(downloads[0]), new Promise((resolve) => {
        timer = setTimeout(() => resolve(expired), saveMs);
      })]);
      if (png === expired) {
        row.failures.push('artifact-timeout');
        void downloads[0].cancel().catch(() => {});
      } else if (png === null) row.failures.push('invalid-png');
      else row.png = png;
    } finally { clearTimeout(timer); }
  });
  await sample('close popup', () => popup.close());
  popup.off('download', remember);
  row.downloads = downloads.length;
  if (terminal && row.message !== undefined && row.downloads !== Number(success)) row.failures.push('download-count');
  if (row.after && (Math.abs(row.before.x - row.after.x) > 1 || Math.abs(row.before.y - row.after.y) > 1)) {
    row.failures.push('scroll-not-restored');
  }
  if (row.failures.length) row.outcome = 'failed';
  else if (!terminal || row.error || row.evidenceErrors?.length) row.outcome = 'driver-error';
  else if (row.trigger === 'not-exercised') row.outcome = 'not-exercised';
  else row.outcome = success ? 'review-png' : 'review-refusal';
}
