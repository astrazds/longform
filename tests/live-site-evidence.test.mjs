import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { captureSave, insertionPhase, pngInfo, runCase } from '../scripts/live-site-evidence.mjs';

function popup({ message = 'Download started.', deliver = true, terminal = true } = {}) {
  const p = new EventEmitter();
  const timeout = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  p.locator = () => ({
    click: async () => { if (deliver) p.emit('download', {}); },
    textContent: async () => message,
  });
  p.waitForFunction = async () => { if (!terminal) throw timeout(); };
  p.waitForEvent = async () => { throw timeout(); };
  p.close = async () => {};
  return p;
}

const quick = { graceMs: 0 };
const restored = async (row) => { row.after = { x: 0, y: 160 }; };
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
  await captureSave(row, p, restored, async () => p.emit('download', {}), quick);
  assert.equal(row.downloads, 2);
  assert.equal(row.outcome, 'failed');
});

test('unexpected download after refusal during the restoration check is retained', async () => {
  const p = popup({ message: 'This page kept changing.', deliver: false }), row = before();
  let saves = 0;
  await captureSave(row, p, async (r) => { await restored(r); p.emit('download', {}); }, async () => saves++, quick);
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
    await captureSave(row, popup({ message, terminal, deliver: false }), restored, assert.fail, quick);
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
  await captureSave(row, popup(), async (r) => { await restored(r); r.trigger = 'not-exercised'; }, async () => {}, quick);
  assert.equal(row.outcome, 'not-exercised');
});

test('a stalled artifact is cancelled and the case finishes', async () => {
  const row = before(), p = popup({ deliver: false });
  let cancelled = false;
  p.waitForEvent = async () => p.emit('download', { cancel: async () => { cancelled = true; } });
  await captureSave(row, p, restored, async () => new Promise(() => {}), { ...quick, saveMs: 5 });
  assert.equal(row.outcome, 'failed');
  assert.deepEqual(row.failures, ['artifact-timeout']);
  assert.equal(cancelled, true);
  assert.equal(row.downloads, 1);
});

test('proven invalid PNGs fail; an inability to read the file is a driver error', async () => {
  for (const corrupt of [true, false]) {
    const row = before(), p = popup();
    await captureSave(row, p, restored, async () => {
      if (!corrupt) throw new Error('EACCES');
      return pngInfo(Buffer.from('not a PNG'), p);
    }, quick);
    assert.equal(row.outcome, corrupt ? 'failed' : 'driver-error');
    assert.equal(row.failures.includes('invalid-png'), corrupt);
    if (!corrupt) assert.match(row.evidenceErrors[0], /EACCES/);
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
