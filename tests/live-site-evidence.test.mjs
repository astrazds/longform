import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { captureSave, insertionPhase, openSite, pngInfo, runCase } from '../scripts/live-site-evidence.mjs';

const completed = { failure: async () => null };
function popup({ message = 'Download started.', deliver = true, terminal = true, download = completed } = {}) {
  const p = new EventEmitter();
  const timeout = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  p.locator = () => ({
    click: async () => { if (deliver) p.emit('download', download); },
    textContent: async () => message,
  });
  p.waitForFunction = async () => { if (!terminal) throw timeout(); };
  p.waitForEvent = async () => { throw timeout(); };
  p.close = async () => {};
  return p;
}

const quick = { graceMs: 0 };
const evidence = {
  probes: { scroll: async () => ({ after: { x: 0, y: 160 } }) },
  save: async () => 'demo.png',
  inspect: async () => ({ width: 1280, height: 800 }),
};
const before = () => ({ before: { x: 0, y: 160 } });

test('only mutations inside an observed active capture phase exercise insertion', () => {
  const trace = { clickedAt: 200, phases: [
    { at: 220, label: 'Preparing page…' }, { at: 246, label: 'Capturing section 1 of 1…' },
    { at: 290, label: 'Validating capture…' }, { at: 320, label: 'Download started.' },
  ] };
  for (const time of [100, 200, 210, 230, 245.9, 290, 300, 340, null]) assert.equal(insertionPhase(trace, time), null);
  assert.equal(insertionPhase(trace, 260), 'Capturing section 1 of 1…');
  assert.equal(insertionPhase({ ...trace, clickedAt: null }, 260), null);
});

test('second download during artifact saving fails the case', async () => {
  const p = popup(), row = before();
  await captureSave(row, p, { ...evidence, save: async () => {
    p.emit('download', completed);
    return 'demo.png';
  } }, quick);
  assert.equal(row.downloads, 2);
  assert.equal(row.outcome, 'failed');
});

test('a duplicate is a failure even if the status read fails; a single download is inconclusive', async () => {
  for (const count of [1, 2]) {
    const p = popup(), row = before();
    const locator = p.locator;
    p.locator = (selector) => selector === '#status' ? {
      textContent: async () => { throw new Error('status unavailable'); },
    } : locator(selector);
    await captureSave(row, p, { ...evidence, save: async () => {
      if (count === 2) p.emit('download', completed);
      return 'demo.png';
    } }, quick);
    assert.equal(row.downloads, count);
    assert.deepEqual(row.failures, count === 2 ? ['download-count'] : []);
    assert.equal(row.outcome, count === 2 ? 'failed' : 'driver-error');
    assert.deepEqual(row.evidenceErrors, ['status: status unavailable']);
  }
});

test('only navigation and page identification failures are attributed to the site', async () => {
  const url = 'https://example.org/';
  for (const stage of ['http', 'selector', 'before-image']) {
    const status = stage === 'http' ? 503 : 200;
    const page = {
      goto: async () => ({ status: () => status, ok: () => status === 200 }),
      url: () => url,
      locator: () => ({ first: () => ({ waitFor: async () => {
        if (stage === 'selector') throw new Error('selector absent');
      } }) }),
    };
    const row = await runCase('control', url, async (result) => {
      await openSite(result, page, 'main h1');
      throw new Error('EISDIR writing control-before.png');
    });
    assert.equal(row.http, status);
    assert.equal(row.finalUrl, url);
    assert.equal(row.outcome, stage === 'before-image' ? 'driver-error' : 'site-unavailable');
    assert.match(row.error, { http: /HTTP 503/, selector: /selector absent/, 'before-image': /EISDIR/ }[stage]);
  }
});

test('unexpected download after refusal during the restoration check is retained', async () => {
  const p = popup({ message: 'This page kept changing.', deliver: false }), row = before();
  let saves = 0;
  await captureSave(row, p, { ...evidence,
    probes: { ...evidence.probes, extra: async () => { p.emit('download', completed); } },
    save: async () => { saves++; return 'demo.png'; },
  }, quick);
  assert.equal(row.downloads, 1);
  assert.equal(saves, 1);
  assert.equal(row.outcome, 'failed');
});

test('terminal timeout and false download success keep diagnostic evidence', async () => {
  for (const [message, terminal, reason] of [
    ['Capturing section 1 of 3…', false, 'capture-timeout'],
    ['Download started.', true, 'missing-download'],
  ]) {
    const row = before();
    await captureSave(row, popup({ message, terminal, deliver: false }), { ...evidence, save: assert.fail }, quick);
    assert.equal(row.outcome, 'failed');
    assert.ok(row.failures.includes(reason));
    assert.equal(row.message, message);
    assert.equal(row.downloads, 0);
    assert.deepEqual(row.after, row.before);
    assert.ok(row.elapsedMs >= 0);
  }
});

test('a missed insertion does not become a reviewed capture', async () => {
  const row = before();
  await captureSave(row, popup(), { ...evidence,
    probes: { ...evidence.probes, insertion: async () => ({ trigger: 'not-exercised' }) },
  }, quick);
  assert.equal(row.outcome, 'not-exercised');
});

test('a stalled artifact is cancelled and the case finishes', async () => {
  const row = before(), p = popup({ deliver: false });
  let cancelled = false;
  p.waitForEvent = async () => p.emit('download', {
    failure: () => new Promise(() => {}), cancel: async () => { cancelled = true; },
  });
  await captureSave(row, p, { ...evidence, save: assert.fail }, { ...quick, deliveryMs: 5 });
  assert.equal(row.outcome, 'failed');
  assert.deepEqual(row.failures, ['artifact-timeout']);
  assert.equal(cancelled, true);
  assert.equal(row.downloads, 1);
});

test('proven invalid PNGs fail; an inability to read the file is a driver error', async () => {
  for (const corrupt of [true, false]) {
    const row = before(), p = popup();
    await captureSave(row, p, { ...evidence, inspect: async () => {
      if (!corrupt) throw new Error('EACCES');
      return pngInfo(Buffer.from('not a PNG'), p);
    } }, quick);
    assert.equal(row.outcome, corrupt ? 'failed' : 'driver-error');
    assert.equal(row.failures.includes('invalid-png'), corrupt);
    if (!corrupt) assert.match(row.evidenceErrors[0], /EACCES/);
  }
});

test('a frozen restoration probe preserves other evidence and late results cannot change the row', async () => {
  let resume;
  const row = before(), p = popup();
  let closed = false;
  p.close = async () => { closed = true; };
  await captureSave(row, p, { ...evidence, probes: {
    scroll: () => new Promise((r) => { resume = r; }),
    items: async () => ({ itemsAtEnd: 4 }),
  } }, { ...quick, diagnosticMs: 5 });
  assert.equal(closed, true);
  assert.equal(row.outcome, 'driver-error');
  assert.match(row.evidenceErrors[0], /scroll: timed out/);
  assert.equal(row.itemsAtEnd, 4);
  assert.equal(row.delivery, 'completed');
  assert.equal(row.png.width, 1280);
  resume({ after: row.before });
  await Promise.resolve();
  assert.equal(row.after, undefined);
});

test('a browser-confirmed canceled download fails delivery without inspecting a file', async () => {
  const row = before();
  await captureSave(row, popup({ download: { failure: async () => 'canceled' } }),
    { ...evidence, save: assert.fail, inspect: assert.fail }, quick);
  assert.deepEqual(row.failures, ['download-failed']);
  assert.equal(row.downloadError, 'canceled');
  assert.equal(row.delivery, 'failed');
  assert.equal(row.outcome, 'failed');
  assert.equal(row.downloads, 1);
  assert.equal(row.evidenceErrors, undefined);
});

test('local copy or inspection timeouts never cancel a completed download', async () => {
  for (const stage of ['save', 'inspect']) {
    const row = before();
    let cancelled = false;
    const p = popup({ download: { ...completed, cancel: async () => { cancelled = true; } } });
    await captureSave(row, p, { ...evidence, [stage]: () => new Promise(() => {}) }, { ...quick, fileMs: 5 });
    assert.equal(row.outcome, 'driver-error');
    assert.equal(row.delivery, 'completed');
    assert.deepEqual(row.failures, []);
    assert.match(row.evidenceErrors[0], /timed out/);
    assert.equal(row.savedFile, stage === 'inspect' ? 'demo.png' : undefined);
    assert.equal(cancelled, false);
  }
});

test('site setup and teardown failures preserve rows and allow the next site to run', async () => {
  const order = [];
  const results = [];
  for (const id of ['setup', 'locked', 'next']) {
    results.push(await runCase(id, 'https://example.org', async (row, defer) => {
      if (id === 'setup') throw new Error('profile not created');
      defer('profile', async () => order.push(`${id}-profile`));
      defer('browser', async () => {
        order.push(`${id}-browser`);
        if (id === 'locked') throw new Error('EBUSY');
      });
      row.outcome = 'review-png';
      row.downloads = 1;
    }));
  }
  assert.equal(results[0].outcome, 'setup-error');
  assert.match(results[0].error, /profile not created/);
  assert.equal(results[1].downloads, 1);
  assert.match(results[1].cleanupErrors[0], /browser.*EBUSY/);
  assert.equal(results[2].outcome, 'review-png');
  assert.deepEqual(order, ['locked-browser', 'locked-profile', 'next-browser', 'next-profile']);
});
