import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRuntime } from './helpers/runtime.mjs';

const { geometry } = await loadRuntime(['capture-geometry.js']);
const plain = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const rect = (left, top, right, bottom) => ({ left, top, right, bottom });

test('top and bottom tiles cannot hide an interior gap', () => {
  const coverage = geometry.createCoverage({ width: 800, height: 2000 });
  coverage.add(rect(0, 0, 800, 100));
  coverage.add(rect(0, 1900, 800, 2000));
  assert.deepEqual(plain(coverage.result()), {
    complete: false, uncoveredArea: 800 * 1800, gaps: [rect(0, 100, 800, 1900)],
  });
});

test('diagonal tiles leave two missing corners despite touching every edge', () => {
  const coverage = geometry.createCoverage({ width: 10, height: 10 });
  coverage.add(rect(0, 0, 5, 5));
  coverage.add(rect(5, 5, 10, 10));
  assert.equal(coverage.result().complete, false);
  assert.equal(coverage.result().uncoveredArea, 50);
});

test('overlapping and clipped tiles count each canvas pixel only once', () => {
  const coverage = geometry.createCoverage({ width: 10, height: 10 });
  const tile = rect(-2, -2, 7, 12);
  coverage.add(tile);
  tile.right = 0; // The accumulator must own its recorded bounds.
  coverage.add(rect(5, -1, 12, 11));
  coverage.add(rect(20, 20, 30, 30));
  coverage.add(null);
  coverage.add(rect(0, 0, 0, 10));
  assert.deepEqual(plain(coverage.result()), { complete: true, uncoveredArea: 0, gaps: [] });
});

// This oracle marks individual pixels; it shares no sweep/interval logic.
function pixelOracle(width, height, tiles) {
  const missing = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!tiles.some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom)) {
        missing.push(`${x},${y}`);
      }
    }
  }
  return missing.sort();
}

test('randomized bounded rectangle unions agree with an independent pixel oracle', () => {
  let seed = 751;
  const random = (max) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % max; };
  for (let trial = 0; trial < 300; trial += 1) {
    const width = 1 + random(8);
    const height = 1 + random(7);
    const tiles = Array.from({ length: random(12) }, () => {
      const x = random(13) - 2;
      const y = random(12) - 2;
      return rect(x, y, x + random(9), y + random(8));
    });
    const coverage = geometry.createCoverage({ width, height });
    tiles.forEach((tile) => coverage.add(tile));
    const actual = plain(coverage.result());
    const expected = pixelOracle(width, height, tiles);
    assert.equal(actual.uncoveredArea, expected.length, `area at trial ${trial}`);
    assert.equal(actual.complete, expected.length === 0, `complete at trial ${trial}`);
    const gapPixels = actual.gaps.flatMap((r) => {
      const pixels = [];
      for (let y = r.top; y < r.bottom; y += 1) {
        for (let x = r.left; x < r.right; x += 1) pixels.push(`${x},${y}`);
      }
      return pixels;
    }).sort();
    assert.deepEqual(gapPixels, expected, `gap pixels at trial ${trial}`);
  }
});

test('gap diagnostics are bounded while area includes every missing pixel', () => {
  const coverage = geometry.createCoverage({ width: 1000, height: 1000 });
  for (let y = 1; y < 1000; y += 2) coverage.add(rect(0, y, 1000, y + 1));
  const result = coverage.result();
  assert.equal(result.uncoveredArea, 500000);
  assert.equal(result.complete, false);
  assert.ok(result.gaps.length > 0 && result.gaps.length <= 64);
});

test('actual drawn rectangles include bitmap and canvas clipping', () => {
  const calls = [];
  const context = { canvas: { width: 10, height: 10 }, drawImage: (...args) => calls.push(args) };
  const bitmap = { width: 10, height: 10 };
  const metrics = { pageWidth: 10, pageHeight: 10, viewportWidth: 10, viewportHeight: 10, pixelRatio: 1 };
  assert.deepEqual(plain(geometry.drawCapture(context, bitmap, metrics, -2, -3)), rect(0, 0, 8, 7));
  assert.deepEqual(calls, [[bitmap, 2, 3, 8, 7, 0, 0, 8, 7]]);
  assert.deepEqual(plain(geometry.drawCapture(context, bitmap, metrics, 8, 8)), rect(8, 8, 10, 10));
  assert.deepEqual(calls[1], [bitmap, 0, 0, 2, 2, 8, 8, 2, 2]);
  assert.equal(geometry.drawCapture(context, bitmap, metrics, 10, 10), null);
  assert.equal(geometry.drawCapture(context, { width: 0, height: 0 }, metrics, 0, 0), null);
  assert.equal(calls.length, 2);
});

test('fractional device ratios cover shared boundaries using only valid source pixels', () => {
  for (const pixelRatio of [1.25, 1.5, 1.75]) {
    const metrics = { pageWidth: 9, pageHeight: 9, viewportWidth: 3, viewportHeight: 3, pixelRatio };
    const size = geometry.getCanvasSize(metrics);
    const coverage = geometry.createCoverage(size);
    const bitmap = { width: Math.round(3 * pixelRatio), height: Math.round(3 * pixelRatio) };
    const context = { canvas: size, drawImage: (_, sx, sy, sw, sh, dx, dy, dw, dh) => {
      assert.ok(sx >= 0 && sy >= 0 && sx + sw <= bitmap.width && sy + sh <= bitmap.height);
      assert.ok(dx >= 0 && dy >= 0 && dx + dw <= size.width && dy + dh <= size.height);
    } };
    for (const y of [0, 3, 6]) {
      for (const x of [0, 3, 6]) coverage.add(geometry.drawCapture(context, bitmap, metrics, x, y));
    }
    assert.equal(coverage.result().uncoveredArea, 0, `ratio ${pixelRatio}`);
  }
});

// A 400x300 viewport whose panel, x 100.5 to 379.5 and y 43.5 to 260, scrolls 500px. The page is 400x800.
const panelMetrics = (pixelRatio, panel = { left: 100.5, top: 43.5, width: 279, height: 216.5 }, range = 500) => ({
  pageWidth: 400, pageHeight: 300 + range, viewportWidth: 400, viewportHeight: 300, pixelRatio, panel });

test('the origin tile of a panel draws the shell above the panel, then the shell below it after the scroll range', () => {
  for (const [pixelRatio, canvas, expected] of [
    [1, { width: 400, height: 800 }, [
      [[0, 0, 400, 260], [0, 0, 400, 260, 0, 0, 400, 260]],
      [[0, 760, 400, 800], [0, 260, 400, 40, 0, 760, 400, 40]]]],
    [1.25, { width: 500, height: 1000 }, [
      [[0, 0, 500, 325], [0, 0, 500, 325, 0, 0, 500, 325]],
      [[0, 950, 500, 1000], [0, 325, 500, 50, 0, 950, 500, 50]]]],
  ]) {
    const calls = [];
    const context = { canvas, drawImage: (_, ...args) => calls.push(args) };
    const bitmap = { width: canvas.width, height: Math.round(300 * pixelRatio) };
    const drawn = geometry.drawPanelCapture(context, bitmap, panelMetrics(pixelRatio), 0);
    assert.deepEqual(plain(drawn), expected.map(([[left, top, right, bottom]]) => rect(left, top, right, bottom)), `ratio ${pixelRatio}`);
    assert.deepEqual(calls, expected.map(([, call]) => call), `ratio ${pixelRatio}`);
  }
});

test('a later tile of a panel draws only the panel box, from its first row that is wholly panel', () => {
  for (const [pixelRatio, canvas, expected] of [
    [1, { width: 400, height: 800 }, { rect: rect(100, 344, 380, 560), call: [100, 44, 280, 216, 100, 344, 280, 216] }],
    [1.25, { width: 500, height: 1000 }, { rect: rect(125, 430, 475, 700), call: [125, 55, 350, 270, 125, 430, 350, 270] }],
  ]) {
    const calls = [];
    const context = { canvas, drawImage: (_, ...args) => calls.push(args) };
    const bitmap = { width: canvas.width, height: Math.round(300 * pixelRatio) };
    assert.deepEqual(plain(geometry.drawPanelCapture(context, bitmap, panelMetrics(pixelRatio), 300)), [expected.rect], `ratio ${pixelRatio}`);
    assert.deepEqual(calls, [expected.call], `ratio ${pixelRatio}`);
  }
});

test('a panel strip is clipped to the canvas and draws nothing without a bitmap', () => {
  const calls = [];
  const context = { canvas: { width: 400, height: 800 }, drawImage: (...args) => calls.push(args) };
  const bitmap = { width: 400, height: 300 };
  assert.deepEqual(plain(geometry.drawPanelCapture(context, bitmap, panelMetrics(1), 500)), [rect(100, 544, 380, 760)]);
  assert.deepEqual(plain(geometry.drawPanelCapture(context, bitmap, panelMetrics(1), 800)), []);
  assert.deepEqual(plain(geometry.drawPanelCapture(context, { width: 0, height: 0 }, panelMetrics(1), 0)), []);
  assert.equal(calls.length, 1);
});

test('panel margins are the columns beside the panel under the first screen', () => {
  assert.deepEqual(plain(geometry.panelMargins(panelMetrics(1), { width: 400, height: 800 })),
    [rect(0, 260, 100, 760), rect(380, 260, 400, 760)]);
  assert.deepEqual(plain(geometry.panelMargins(panelMetrics(1.25), { width: 500, height: 1000 })),
    [rect(0, 325, 125, 950), rect(475, 325, 500, 950)]);
  const wide = { ...panelMetrics(1), panel: { left: 0, top: 43.5, width: 400, height: 216.5 } };
  assert.deepEqual(plain(geometry.panelMargins(wide, { width: 400, height: 800 })), []);
});

test('a panel flush to the bottom of the screen has margins down to the last canvas row', () => {
  // 2377 CSS px at 1.1 round up to 2615 rows, one more than the floor of where the margins would end under a shell piece.
  const metrics = { pageWidth: 1000, pageHeight: 2377, viewportWidth: 1000, viewportHeight: 600, pixelRatio: 1.1,
    panel: { left: 220, top: 56, width: 700, height: 544 } };
  const size = geometry.getCanvasSize(metrics);
  assert.deepEqual(plain(size), { width: 1100, height: 2615 });
  assert.deepEqual(plain(geometry.panelMargins(metrics, size)), [rect(0, 660, 242, 2615), rect(1013, 660, 1100, 2615)]);
  const above = { ...metrics, panel: { ...metrics.panel, height: 543 } };
  assert.equal(geometry.panelMargins(above, size).at(0).bottom, Math.floor((2377 - 600 + 599) * 1.1), 'a shell piece under the panel starts where the margins end');
});

// A range of 507px makes the canvas height round up at ratios 1.1, 1.25 and 1.5.
const placements = [
  ['inside the screen', { left: 100.5, top: 43.5, width: 279, height: 216.5 }],
  ['flush to the bottom', { left: 100.5, top: 43.5, width: 279, height: 256.5 }],
  ['flush to the left', { left: 0, top: 43.5, width: 379.5, height: 216.5 }],
  ['flush to the right', { left: 100.5, top: 43.5, width: 299.5, height: 216.5 }],
];

test('a planned panel traversal plus its margins covers the canvas exactly, and a missing strip does not', () => {
  for (const [placement, panel] of placements) for (const pixelRatio of [1, 1.1, 1.25, 1.5, 1.75]) for (const off of [-1, 0, 1]) {
    const where = `a panel ${placement} at ratio ${pixelRatio} with a bitmap ${off} rows off`;
    const metrics = panelMetrics(pixelRatio, panel, 507);
    const size = geometry.getCanvasSize(metrics);
    const bitmap = { width: Math.round(400 * pixelRatio), height: Math.round(300 * pixelRatio) + off };
    const context = { canvas: size, drawImage: (_, sx, sy, sw, sh, dx, dy, dw, dh) => {
      assert.ok(sx >= 0 && sy >= 0 && sx + sw <= bitmap.width && sy + sh <= bitmap.height, `source of ${where}`);
      assert.ok(dx >= 0 && dy >= 0 && dx + dw <= size.width && dy + dh <= size.height, `destination of ${where}`);
    } };
    const positions = geometry.getCapturePositions(panel.height + 507, panel.height, 507);
    assert.ok(positions.length > 3 && positions[0] === 0 && positions.at(-1) === 507);
    const tiles = positions.map((y) => geometry.drawPanelCapture(context, bitmap, metrics, y));
    const cover = (drawn, margins = geometry.panelMargins(metrics, size)) => {
      const coverage = geometry.createCoverage(size);
      for (const piece of [...drawn.flat(), ...margins]) coverage.add(piece);
      return coverage.result();
    };
    assert.deepEqual(plain(cover(tiles)), { complete: true, uncoveredArea: 0, gaps: [] }, where);
    const withoutLast = cover(tiles.slice(0, -1));
    assert.equal(withoutLast.complete, false, `the last strip is needed for ${where}`);
    assert.ok(withoutLast.gaps.every((gap) => gap.top >= Math.ceil((panel.top + panel.height + positions.at(-2)) * pixelRatio)), `the gap is the unread end of ${where}`);
    assert.equal(cover(tiles, []).complete, false, `the margins are declared blank for ${where}`);
    assert.equal(cover(tiles.slice(0, 1)).complete, false, `the origin tile alone is not the page for ${where}`);
  }
});
