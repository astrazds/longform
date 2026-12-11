import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRuntime, flush, fakeClock, deferred } from './helpers/runtime.mjs';

// A CSSOM boundary double: production reads and writes real declaration values,
// priorities, and presence. It does not replace any transaction behavior.
class Style {
  values = new Map();
  fail = null;
  get length() { return this.values.size; }
  item(index) { return [...this.values.keys()][index] || ''; }
  getPropertyValue(name) { return this.values.get(name)?.value || ''; }
  getPropertyPriority(name) { return this.values.get(name)?.priority || ''; }
  setProperty(name, value, priority = '') {
    if (this.fail?.(name, value)) throw new Error('private page data');
    this.values.set(name, { value, priority });
  }
  removeProperty(name) {
    if (this.fail?.(name, '')) throw new Error('private page data');
    this.values.delete(name);
  }
  get visibility() { return this.getPropertyValue('visibility'); }
  get color() { return this.getPropertyValue('color'); }
}

// A pinned element and the box it occupies when the page is at scroll 0,0.
const pinned = (position, rect = {}, computed = {}) => ({ style: new Style(), position, ...computed,
  getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 0, ...rect, width: (rect.right ?? 800) - (rect.left ?? 0), height: (rect.bottom ?? 0) - (rect.top ?? 0) }) });

async function setup({ suspendedPaint = false, elements = 2, pinnedElements } = {}) {
  const root = { style: new Style(), scrollWidth: 1600, scrollHeight: 2000, clientWidth: 800, clientHeight: 600 };
  const body = { style: new Style() };
  const sticky = pinnedElements || Array.from({ length: elements }, () => ({ style: new Style(), position: 'fixed' }));
  const listeners = new Map();
  const nodes = [];
  const frames = [];
  const scrolls = [];
  let removes = 0;
  const window = {
    scrollX: 17.5, scrollY: 96.25, innerWidth: 800, innerHeight: 600, devicePixelRatio: 1.25,
    getComputedStyle: (element) => ({ position: element.position || 'static', top: element.top ?? 'auto', bottom: element.bottom ?? 'auto' }),
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name, callback) { if (listeners.get(name) === callback) listeners.delete(name); },
    scrollTo(x, y) {
      if (typeof x === 'object') ({ left: x, top: y } = x);
      scrolls.push({ x, y, behavior: root.style.getPropertyValue('scroll-behavior'), snap: root.style.getPropertyValue('scroll-snap-type') });
      window.scrollX = x;
      window.scrollY = y;
    },
  };
  const document = {
    documentElement: root, body, scrollingElement: root,
    head: { append(node) { node.isConnected = true; nodes.push(node); } },
    querySelectorAll: () => [root, body, ...sticky],
    createElement: () => ({ textContent: '', isConnected: false, sheet: { cssRules: [], media: { mediaText: '' } },
      remove() { removes++; this.isConnected = false; nodes.splice(nodes.indexOf(this), 1); } }),
  };
  const controller = new AbortController();
  const ctx = {
    signal: controller.signal, attempt: 1,
    checkpoint() { if (controller.signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' }); },
  };
  const { page } = await loadRuntime(['capture-geometry.js', 'capture-page.js'], {
    window, document,
    requestAnimationFrame(callback) {
      if (suspendedPaint) frames.push(callback);
      else queueMicrotask(callback);
      return frames.length;
    },
  });
  return { page, root, body, sticky, window, nodes, scrolls, ctx, controller,
    pagehide: () => listeners.get('pagehide')?.(),
    resumePaint() { for (const fn of frames.splice(0)) fn(); },
    get removes() { return removes; },
  };
}

async function layoutSetup() {
  const clock = fakeClock();
  const records = [];
  let observer;
  const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
  const element = (extra = {}) => ({ style: new Style(), getBoundingClientRect: () => rect, getRootNode: () => document, ...extra });
  const root = element({ scrollWidth: 800, scrollHeight: 600, clientWidth: 800, clientHeight: 600 });
  const body = element();
  const elements = [root, body];
  const listeners = new Map();
  const mutate = (record) => records.push(record);
  for (const node of elements) {
    const set = node.style.setProperty.bind(node.style);
    node.style.setProperty = (...args) => {
      set(...args);
      mutate({ type: 'attributes', target: node, attributeName: 'style' });
    };
  }
  const window = {
    innerWidth: 800, innerHeight: 600, devicePixelRatio: 1.25, scrollX: 0, scrollY: 0,
    getComputedStyle: (node) => ({ position: 'static', display: 'block', visibility: 'visible', transform: 'none', rotate: 'none', scale: 'none', offsetPath: 'none', ...node.computed }),
    addEventListener() {}, removeEventListener() {},
    scrollTo({ left, top }) { window.scrollX = left; window.scrollY = top; },
  };
  const document = {
    documentElement: root, scrollingElement: root, body,
    head: { append(node) { node.isConnected = true; mutate({ type: 'childList', target: this, addedNodes: [node], removedNodes: [] }); } },
    querySelectorAll: () => elements,
    createElement: () => ({ textContent: '', isConnected: false, remove() { this.isConnected = false; } }),
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const controller = new AbortController();
  const ctx = {
    attempt: 1, signal: controller.signal,
    checkpoint(attempt = this.attempt) {
      if (controller.signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      if (attempt !== this.attempt) throw Object.assign(new Error('stale'), { code: 'stale-attempt' });
    },
    external: (operation) => operation(),
  };
  const backgrounds = [];
  const { page } = await loadRuntime(['capture-geometry.js', 'capture-page.js'], {
    window, document, Date: { now: clock.now },
    setTimeout(fn, delay) { return clock.schedule(fn, delay); }, clearTimeout(cancel) { cancel?.(); },
    requestAnimationFrame(fn) { queueMicrotask(fn); },
    MutationObserver: class {
      constructor(fn) { this.callback = fn; observer = this; }
      observe() {} takeRecords() { return records.splice(0); }
      disconnect() { this.disconnected = true; }
    },
    Image: class {
      complete = false; naturalWidth = 0;
      constructor() { backgrounds.push(this); }
    },
  });
  const tx = page.beginTransaction(ctx);
  return { page, tx, ctx, clock, root, body, elements, window, backgrounds, mutate, element, controller,
    get observer() { return observer; }, listeners };
}

test('clipped descendant does not enlarge root', async () => {
  const env = await layoutSetup();
  env.elements.push(env.element({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 5000, width: 800, height: 5000 }) }));
  const observer = env.page.observeLayout(env.tx, env.ctx);
  assert.equal(observer.measure().pageHeight, 600);
  assert.equal((await env.page.measure()).pageHeight, 600);
  observer.dispose();
});

test('settles after two samples', async () => {
  const env = await layoutSetup();
  assert.equal(env.page.sampleDelayMs, 150);
  assert.equal(env.page.stableSamplesRequired, 2);
  const observer = env.page.observeLayout(env.tx, env.ctx);
  let result;
  const pending = observer.settleVisible().then((sample) => { result = sample; });
  await env.clock.advance(149);
  assert.equal(result, undefined);
  await env.clock.advance(1);
  await pending;
  assert.equal(result.visibleResourcesReady, true);
  assert.equal(result.pixelRatio, 1.25);
  observer.dispose();
});

test('visible image timeout is not success', async () => {
  const env = await layoutSetup();
  env.elements.push(env.element({ tagName: 'IMG', src: 'pending.png', complete: false, naturalWidth: 0 }));
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const result = assert.rejects(observer.settleVisible(), { code: 'resource-timeout' });
  await env.clock.advance(10000);
  await result;
  observer.dispose();
});

test('page mutations invalidate generation', async () => {
  const env = await layoutSetup();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const before = observer.sample();
  env.mutate({ type: 'characterData', target: { parentElement: env.body } });
  assert.ok(observer.sample().generation > before.generation);
  const generation = observer.sample().generation;
  env.root.scrollWidth = 1400;
  env.root.clientWidth = 785;
  env.window.innerWidth = 785;
  const changed = observer.sample();
  assert.equal(changed.pageWidth, 1400);
  assert.equal(changed.viewportWidth, 785);
  assert.ok(changed.generation > generation);
  observer.dispose();
});

test('extension mutations do not invalidate generation', async () => {
  const env = await layoutSetup();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const before = observer.sample();
  await env.tx.prepare();
  await env.tx.scrollTo(10.5, 20.25);
  const after = observer.sample();
  assert.equal(after.generation, before.generation);
  assert.equal(after.scrollX, 10.5);
  assert.equal(after.scrollY, 20.25);
  observer.dispose();
  assert.equal(env.observer.disconnected, true);
});

test('same-size page text adjacent to an owned write is retained', async () => {
  const env = await layoutSetup();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const before = observer.sample();
  env.mutate({ type: 'characterData', target: env.body });
  const write = env.root.style.setProperty.bind(env.root.style);
  env.root.style.setProperty = (...args) => {
    write(...args);
    env.mutate({ type: 'characterData', target: env.body });
  };
  await env.tx.prepare();
  assert.ok(observer.sample().generation >= before.generation + 2);
  observer.dispose();
});

test('a synchronous site style edit on the owned target is retained', async () => {
  const env = await layoutSetup();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const before = observer.sample();
  const write = env.root.style.setProperty.bind(env.root.style);
  env.root.style.setProperty = (...args) => {
    write(...args);
    write('color', 'red');
  };
  await env.tx.prepare();
  assert.ok(observer.sample().generation > before.generation);
  observer.dispose();
});

test('clipped images and unrelated network traffic do not block settling', async () => {
  const env = await layoutSetup();
  const parent = env.element({ computed: { overflow: 'hidden' },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) });
  env.elements.push(env.element({ tagName: 'IMG', complete: false, parentElement: parent,
    getBoundingClientRect: () => ({ left: 0, top: 200, right: 100, bottom: 300, width: 100, height: 100 }) }));
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const pending = observer.settleVisible();
  env.listeners.get('load')({ target: { tagName: 'SCRIPT' } });
  await env.clock.advance(150);
  assert.equal((await pending).visibleResourcesReady, true);
  observer.dispose();
});

test('repeated offscreen and clipped image events do not invalidate visible settling', async () => {
  const env = await layoutSetup();
  const parent = env.element({ computed: { overflow: 'hidden' },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) });
  const image = env.element({ tagName: 'IMG', complete: false,
    getBoundingClientRect: () => ({ left: 0, top: 700, right: 100, bottom: 800, width: 100, height: 100 }) });
  const clipped = env.element({ tagName: 'IMG', complete: false, parentElement: parent,
    getBoundingClientRect: () => ({ left: 0, top: 200, right: 100, bottom: 300, width: 100, height: 100 }) });
  env.elements.push(image, clipped);
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const before = observer.sample();
  let settled;
  const pending = observer.settleVisible().then((sample) => { settled = sample; });
  pending.catch(() => {});
  for (const ms of [50, 100, 150]) env.clock.schedule(() => {
    env.listeners.get('load')({ target: image });
    env.listeners.get('error')({ target: clipped });
  }, ms);
  try {
    await env.clock.advance(150);
    assert.equal(observer.sample().generation, before.generation);
    assert.equal(settled?.visibleResourcesReady, true);
    await pending;
    image.getBoundingClientRect = env.body.getBoundingClientRect;
    image.complete = true;
    image.naturalWidth = 10;
    env.listeners.get('load')({ target: image });
    assert.ok(observer.sample().generation > before.generation);
  } finally { observer.dispose(); }
});

test('unreadable resources fail with a safe specific code', async () => {
  const env = await layoutSetup();
  env.body.getBoundingClientRect = () => { throw new Error('private URL'); };
  const observer = env.page.observeLayout(env.tx, env.ctx);
  await assert.rejects(observer.settleVisible(), { code: 'resource-unreadable', message: 'resource-unreadable' });
  observer.dispose();
});

test('cancelled decode continuations do not start resource work', async () => {
  const env = await layoutSetup();
  let decodes = 0;
  env.elements.push(env.element({ tagName: 'IMG', src: 'ready.png', complete: true, naturalWidth: 10,
    decode() { decodes++; return Promise.resolve(); } }));
  const observer = env.page.observeLayout(env.tx, env.ctx);
  observer.sample();
  env.controller.abort();
  await flush();
  assert.equal(decodes, 0);
  observer.dispose();
});

test('continuous same-size text mutations hit the layout bound', async () => {
  const env = await layoutSetup();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  let active = true;
  const change = () => {
    if (!active) return;
    env.mutate({ type: 'characterData', target: env.body });
    env.clock.schedule(change, 50);
  };
  env.clock.schedule(change, 50);
  const result = assert.rejects(observer.settleVisible(), { code: 'layout-unstable' });
  await env.clock.advance(10000);
  await result;
  active = false;
  observer.dispose();
});

test('broken images and failed decode are resource failures', async () => {
  for (const image of [
    { complete: true, naturalWidth: 0 },
    { complete: true, naturalWidth: 20, decode: () => Promise.reject(new Error('private URL')) },
  ]) {
    const env = await layoutSetup();
    env.elements.push(env.element({ tagName: 'IMG', src: 'broken.png', ...image }));
    const observer = env.page.observeLayout(env.tx, env.ctx);
    const result = assert.rejects(observer.settleVisible(), { code: 'resource-failed' });
    await env.clock.advance(300);
    await result;
    observer.dispose();
  }
});

test('a same URL image reload rechecks readiness and decodes the new request', async () => {
  const env = await layoutSetup();
  let decodes = 0;
  const image = env.element({ tagName: 'IMG', src: 'same.png', complete: true, naturalWidth: 20,
    decode() { decodes++; return Promise.resolve(); } });
  env.elements.push(image);
  const observer = env.page.observeLayout(env.tx, env.ctx);
  try {
    assert.equal(observer.sample().visibleResourcesReady, false);
    await flush();
    assert.equal(observer.sample().visibleResourcesReady, true);
    image.complete = false;
    image.naturalWidth = 0;
    assert.equal(observer.sample().visibleResourcesReady, false);
    let settled = false;
    const pending = observer.settleVisible().then(() => { settled = true; });
    pending.catch(() => {});
    await env.clock.advance(300);
    assert.equal(settled, false);
    image.complete = true;
    image.naturalWidth = 20;
    await env.clock.advance(450);
    await pending;
    assert.equal(decodes, 2);
    image.naturalWidth = 0;
    assert.throws(() => observer.sample(), { code: 'resource-failed' });
  } finally { observer.dispose(); }
});

test('an old decode cannot complete a later request for the same image URL', async () => {
  const env = await layoutSetup();
  const decodes = [];
  const image = env.element({ tagName: 'IMG', src: 'same.png', complete: true, naturalWidth: 20,
    decode() { const pending = deferred(); decodes.push(pending); return pending.promise; } });
  env.elements.push(image);
  const observer = env.page.observeLayout(env.tx, env.ctx);
  try {
    observer.sample();
    await flush();
    image.complete = false;
    assert.equal(observer.sample().visibleResourcesReady, false);
    image.complete = true;
    observer.sample();
    await flush();
    assert.equal(decodes.length, 2);
    decodes[0].resolve();
    await flush();
    assert.equal(observer.sample().visibleResourcesReady, false);
    decodes[1].resolve();
    await flush();
    assert.equal(observer.sample().visibleResourcesReady, true);
  } finally { observer.dispose(); }
});

test('image completion events invalidate the cached decode for an unchanged URL', async () => {
  const env = await layoutSetup();
  let decodes = 0;
  const image = env.element({ tagName: 'IMG', src: 'same.png', complete: true, naturalWidth: 20,
    decode() { decodes++; return Promise.resolve(); } });
  env.elements.push(image);
  const observer = env.page.observeLayout(env.tx, env.ctx);
  try {
    observer.sample();
    await flush();
    assert.equal(observer.sample().visibleResourcesReady, true);
    env.listeners.get('load')({ target: image });
    assert.equal(observer.sample().visibleResourcesReady, false);
    await flush();
    assert.equal(observer.sample().visibleResourcesReady, true);
    assert.equal(decodes, 2);
  } finally { observer.dispose(); }
});

test('computed backgrounds settle while offscreen images do not block', async () => {
  const env = await layoutSetup();
  env.body.computed = { backgroundImage: 'url("background.png")' };
  env.elements.push(env.element({ tagName: 'IMG', complete: false,
    getBoundingClientRect: () => ({ left: 0, top: 700, right: 100, bottom: 800, width: 100, height: 100 }) }));
  const observer = env.page.observeLayout(env.tx, env.ctx);
  let settled = false;
  const pending = observer.settleVisible().then(() => { settled = true; });
  await env.clock.advance(150);
  assert.equal(settled, false);
  assert.equal(env.backgrounds.length, 1);
  env.backgrounds[0].complete = true;
  env.backgrounds[0].naturalWidth = 200;
  await env.clock.advance(300);
  await pending;
  assert.equal(settled, true);
  observer.dispose();
});

test('computed backgrounds load the URL the CSS string escapes stand for', async () => {
  const env = await layoutSetup();
  // Chrome serializes a quoted url() with backslash escapes, as on datatables.net's header icon.
  env.body.computed = { backgroundImage: String.raw`url("data:image/svg+xml;utf8,<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"16\"/>"), url("a\\b\31 c.png")` };
  const observer = env.page.observeLayout(env.tx, env.ctx);
  try {
    observer.sample();
    assert.deepEqual(env.backgrounds.map((image) => image.src), [
      'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="16"/>', String.raw`a\b1c.png`]);
  } finally { observer.dispose(); }
});

test('retry preserves newer declarations but refuses broken suppression and fences old scroll continuations', async () => {
  const env = await setup({ suspendedPaint: true });
  env.ctx.checkpoint = (attempt = env.ctx.attempt) => {
    if (attempt !== env.ctx.attempt) throw Object.assign(new Error('stale'), { code: 'stale-attempt' });
  };
  const tx = env.page.beginTransaction(env.ctx);
  const first = tx.prepare();
  env.resumePaint(); await flush(); env.resumePaint(); await first;
  const oldScroll = tx.scrollTo(100, 200);
  const rejected = assert.rejects(oldScroll, { code: 'stale-attempt' });
  env.sticky[0].style.setProperty('visibility', 'visible', 'important');
  const lateFixed = { style: new Style(), position: 'fixed' };
  env.sticky.push(lateFixed);
  env.ctx.attempt = 2;
  await assert.rejects(tx.prepare(), { code: 'preparation-changed' });
  env.resumePaint(); await flush(); env.resumePaint();
  await rejected;
  assert.equal(env.nodes.length, 1);
  assert.equal(env.sticky[0].style.visibility, 'visible');
  assert.equal((await tx.restore()).ok, true);
  assert.equal(lateFixed.style.visibility, '');
  assert.equal(env.sticky[0].style.visibility, 'visible');
  assert.deepEqual([env.window.scrollX, env.window.scrollY], [17.5, 96.25]);
});

// Accepting a nonthrowing scroll without observing it used to release a PNG.
test('ineffective restoration reports failure and still restores all policies', async () => {
  const env = await setup();
  env.root.style.setProperty('scroll-behavior', 'smooth');
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare(); await tx.scrollTo(500, 700);
  env.sticky[1].style.fail = (name, value) => name === 'visibility' && value === '';
  env.window.scrollTo = () => {};
  const result = tx.restoreSync();
  assert.equal(result.ok, false);
  assert.deepEqual([...result.failures], ['visibility', 'scroll-position']);
  assert.equal(env.root.style.getPropertyValue('scroll-behavior'), 'smooth');
  assert.equal(env.sticky[0].style.visibility, '');
  assert.equal(env.nodes.length, 0);
});

test('restoration permits genuine live shrink and device pixel rounding before releasing policies', async () => {
  for (const shrink of [false, true]) {
    const env = await setup();
    const tx = env.page.beginTransaction(env.ctx);
    await tx.prepare(); await tx.scrollTo(500, 700);
    if (shrink) env.root.scrollHeight = 650; // live max Y is 50, originally 1400
    env.window.scrollTo = ({ left, top }) => {
      assert.equal(env.root.style.getPropertyValue('scroll-snap-type'), 'none');
      env.window.scrollX = Math.round(left * 1.25) / 1.25;
      env.window.scrollY = shrink ? 50 : Math.round(top * 1.25) / 1.25;
    };
    const x = Object.getOwnPropertyDescriptor(env.window, 'scrollX');
    let readWhileSuppressed = false;
    Object.defineProperty(env.window, 'scrollX', { configurable: true,
      get() { readWhileSuppressed = env.root.style.getPropertyValue('scroll-snap-type') === 'none'; return x.value; },
      set(value) { x.value = value; } });
    assert.equal(tx.restoreSync().ok, true);
    assert.equal(readWhileSuppressed, true, 'verification occurs before policies are restored');
    assert.equal(env.root.style.length, 0);
  }
});

test('preparation stylesheet integrity is checked during retry and observer validation', async () => {
  for (const change of ['remove', 'text', 'disabled', 'rules', 'media']) {
    const env = await setup();
    const tx = env.page.beginTransaction(env.ctx);
    await tx.prepare();
    if (change === 'remove') env.nodes[0].isConnected = false;
    if (change === 'text') env.nodes[0].textContent += 'body { color: red; }';
    if (change === 'disabled') env.nodes[0].disabled = true;
    // CSSOM edits need not modify textContent or fire MutationObserver.
    if (change === 'rules') env.nodes[0].sheet = { cssRules: [{ cssText: 'body {}' }] };
    if (change === 'media') env.nodes[0].sheet.media.mediaText = 'print';
    await assert.rejects(tx.prepare(), { code: 'preparation-changed' });
    await tx.restore();
    assert.equal(env.root.style.length, 0);
  }
  const env = await layoutSetup();
  await env.tx.prepare();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  env.root.style.setProperty('scroll-snap-type', 'y mandatory', 'important');
  assert.throws(() => observer.sample(), { code: 'preparation-changed' });
  observer.dispose(); await env.tx.restore();
  assert.equal(env.root.style.getPropertyValue('scroll-snap-type'), 'y mandatory');
});

test('partial preparation unwinds', async () => {
  const env = await setup();
  env.sticky[1].style.fail = (name) => name === 'visibility';
  assert.equal(typeof env.page.beginTransaction, 'function');
  const tx = env.page.beginTransaction(env.ctx);
  await assert.rejects(tx.prepare());
  env.controller.abort(); // cleanup must not call the cancelled checkpoint.
  const result = await tx.restore();
  assert.equal(result.ok, true);
  assert.equal(env.sticky[0].style.visibility, '');
  assert.equal(env.root.style.length, 0);
  assert.equal(env.nodes.length, 0);
  assert.deepEqual([env.window.scrollX, env.window.scrollY], [17.5, 96.25]);
});

test('a successful mutation is journaled before CSSOM verification can throw', async () => {
  const env = await setup();
  const style = env.sticky[0].style;
  let reads = 0;
  const originalRead = style.getPropertyPriority.bind(style);
  style.getPropertyPriority = (name) => {
    if (name === 'visibility' && ++reads === 2) throw new Error('page detail');
    return originalRead(name);
  };
  const tx = env.page.beginTransaction(env.ctx);
  await assert.rejects(tx.prepare());
  assert.equal((await tx.restore()).ok, true);
  assert.equal(style.visibility, '');
});

test('priorities and newer page edits survive', async () => {
  const env = await setup({ elements: 3 });
  const [old, changed, priorityChanged] = env.sticky;
  old.style.setProperty('visibility', 'collapse', 'important');
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  assert.equal(old.style.getPropertyPriority('visibility'), 'important');
  old.style.setProperty('color', 'blue');
  changed.style.setProperty('visibility', 'visible', 'important');
  priorityChanged.style.setProperty('visibility', 'hidden');
  const result = await tx.restore();
  assert.equal(old.style.visibility, 'collapse');
  assert.equal(old.style.getPropertyPriority('visibility'), 'important');
  assert.equal(old.style.color, 'blue');
  assert.equal(changed.style.visibility, 'visible');
  assert.equal(changed.style.getPropertyPriority('visibility'), 'important');
  assert.equal(priorityChanged.style.visibility, 'hidden');
  assert.equal(priorityChanged.style.getPropertyPriority('visibility'), '');
  assert.deepEqual([...result.conflicts], ['visibility']);
  assert.equal(result.ok, true);
});

test('transaction retains the original fractional position', async () => {
  const env = await setup();
  env.window.scrollX = 7.5; env.window.scrollY = 80.25;
  const transaction = env.page.beginTransaction(env.ctx);
  await transaction.prepare();
  await transaction.scrollTo(400, 700);
  await transaction.restore();
  assert.deepEqual([env.window.scrollX, env.window.scrollY], [7.5, 80.25]);
});

test('restore scroll before smooth policy', async () => {
  const env = await setup();
  env.root.style.setProperty('scroll-behavior', 'smooth', 'important');
  env.root.style.setProperty('scroll-snap-type', 'y mandatory', 'important');
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  await tx.scrollTo(500.5, 800.25);
  const result = await tx.restore();
  assert.equal(result.ok, true);
  assert.deepEqual(env.scrolls.at(-1), { x: 17.5, y: 96.25, behavior: 'auto', snap: 'none' });
  assert.equal(env.root.style.getPropertyValue('scroll-behavior'), 'smooth');
  assert.equal(env.root.style.getPropertyPriority('scroll-behavior'), 'important');
  assert.equal(env.root.style.getPropertyValue('scroll-snap-type'), 'y mandatory');
});

test('cleanup continues after one failure', async () => {
  const env = await setup();
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  env.sticky[1].style.fail = (name, value) => name === 'visibility' && value === '';
  const result = await tx.restore();
  assert.equal(result.ok, false);
  assert.deepEqual([...result.failures], ['visibility']);
  assert.equal(env.sticky[0].style.visibility, '');
  assert.equal(env.root.style.length, 0);
  assert.equal(env.nodes.length, 0);
  assert.equal(JSON.stringify(result).includes('private page data'), false);
  assert.equal(tx.restoreSync(), result);
  assert.equal(await tx.restore(), result);
  assert.equal(env.removes, 1);
  assert.equal(env.scrolls.length, 1);
});

test('pagehide fences resumed callbacks', async () => {
  const env = await setup({ suspendedPaint: true });
  const tx = env.page.beginTransaction(env.ctx);
  const preparing = tx.prepare();
  const preparationRejected = assert.rejects(preparing, { code: 'page-restored' });
  env.pagehide();
  assert.equal(env.nodes.length, 0);
  assert.equal(env.root.style.length, 0);
  env.resumePaint();
  await preparationRejected;
  await assert.rejects(tx.scrollTo(99, 999), { code: 'page-restored' });
  await flush();
  assert.equal(env.scrolls.length, 1); // only the synchronous restoration
  assert.equal(env.removes, 1);
});

test('paint waits are bounded when animation frames stop', async () => {
  const env = await setup({ suspendedPaint: true });
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  await tx.scrollTo(20, 30);
  assert.equal((await tx.restore()).ok, true);
});

for (const fails of [false, true]) {
  test(`transaction restores after ${fails ? 'failed' : 'successful'} capture`, async () => {
    const env = await setup();
    const capture = (async () => {
      const transaction = env.page.beginTransaction(env.ctx);
      try {
        await transaction.prepare(); await transaction.scrollTo(400, 700);
        if (fails) throw new Error('capture failed');
        return 'image';
      } finally { await transaction.restore(); }
    })();
    if (fails) await assert.rejects(capture, /capture failed/);
    else assert.equal(await capture, 'image');
    assert.deepEqual([env.window.scrollX, env.window.scrollY], [17.5, 96.25]);
    assert.equal(env.root.style.length, 0);
    assert.equal(env.sticky[0].style.visibility, '');
    assert.equal(env.nodes.length, 0);
  });
}

// The viewport is 800x600.
test('reveal shows page-top bars and in-flow sticky boxes and keeps other pinned elements hidden', async () => {
  const topBar = pinned('fixed', { top: 0, bottom: 60 });
  const bottomWidget = pinned('fixed', { top: 520, bottom: 580, left: 700, right: 780 });
  const overlay = pinned('fixed', { top: 0, bottom: 600 });
  const rail = pinned('fixed', { top: 0, bottom: 600, left: 0, right: 100 });
  const empty = pinned('fixed', { top: 0, bottom: 0 });
  const inFlow = pinned('sticky', { top: 60, bottom: 120 }, { top: '0px' });
  const bottomBar = pinned('sticky', { top: 552, bottom: 600 }, { bottom: '0px' });
  const offscreen = pinned('sticky', { top: 900, bottom: 960 }, { top: '0px' });
  const env = await setup({ pinnedElements: [topBar, bottomWidget, overlay, rail, empty, inFlow, bottomBar, offscreen] });
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  for (const element of env.sticky) assert.equal(element.style.visibility, 'hidden');
  assert.equal(await tx.reveal(), 2);
  assert.deepEqual(env.sticky.map((element) => element.style.visibility === ''),
    [true, false, false, false, false, true, false, false]);
  assert.equal((await tx.restore()).ok, true);
  for (const element of env.sticky) assert.equal(element.style.visibility, '');
});

test('conceal and a second prepare hide revealed elements again', async () => {
  const env = await setup({ pinnedElements: [pinned('fixed', { top: 0, bottom: 60 }), pinned('sticky', { top: 60, bottom: 120 }, { top: '0px' })] });
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  assert.equal(await tx.reveal(), 2);
  assert.equal(await tx.reveal(), 0, 'shown elements are not revealed twice');
  await tx.conceal();
  assert.deepEqual(env.sticky.map((element) => element.style.visibility), ['hidden', 'hidden']);
  assert.equal(await tx.reveal(), 2);
  env.ctx.attempt = 2;
  await tx.prepare();
  assert.deepEqual(env.sticky.map((element) => element.style.visibility), ['hidden', 'hidden']);
  assert.equal((await tx.restore()).ok, true);
});

test('restoring a revealed element returns its original inline value', async () => {
  const forced = pinned('fixed', { top: 0, bottom: 60 });
  forced.style.setProperty('visibility', 'visible', 'important');
  const collapsed = pinned('fixed', { top: 0, bottom: 60 });
  collapsed.style.setProperty('visibility', 'collapse');
  const plain = pinned('sticky', { top: 0, bottom: 60 }, { top: '0px' });
  plain.style.setProperty('color', 'blue');
  const env = await setup({ pinnedElements: [forced, collapsed, plain] });
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  assert.equal(await tx.reveal(), 3);
  const inline = () => [forced, collapsed, plain].map(({ style }) => [style.visibility, style.getPropertyPriority('visibility')]);
  assert.deepEqual(inline(), [['visible', 'important'], ['collapse', ''], ['', '']]);
  const result = await tx.restore();
  assert.deepEqual([result.ok, [...result.conflicts]], [true, []]);
  assert.deepEqual(inline(), [['visible', 'important'], ['collapse', ''], ['', '']]);
  assert.equal(plain.style.color, 'blue');
  assert.equal(plain.style.length, 1);
});

test('a page edit while elements are shown is a conflict and survives restoration', async () => {
  const edited = pinned('fixed', { top: 0, bottom: 60 });
  const untouched = pinned('fixed', { top: 0, bottom: 60 });
  const env = await setup({ pinnedElements: [edited, untouched] });
  const tx = env.page.beginTransaction(env.ctx);
  await tx.prepare();
  await tx.reveal();
  edited.style.setProperty('visibility', 'collapse', 'important');
  await assert.rejects(tx.conceal(), { code: 'preparation-changed' });
  const result = await tx.restore();
  assert.deepEqual([...result.conflicts], ['visibility']);
  assert.equal(edited.style.visibility, 'collapse');
  assert.equal(edited.style.getPropertyPriority('visibility'), 'important');
  assert.equal(untouched.style.length, 0);
});

// An 800x600 viewport whose root scrolls `rootScrollHeight` px.
async function shell(elements, rootScrollHeight = 600) {
  const root = { scrollHeight: rootScrollHeight, clientHeight: 600 };
  const { page } = await loadRuntime(['capture-geometry.js', 'capture-page.js'], {
    window: { innerWidth: 800, innerHeight: 600,
      getComputedStyle: (element) => ({ overflowY: 'auto', visibility: 'visible', ...element.computed }) },
    document: { documentElement: root, scrollingElement: root, querySelectorAll: () => [root, ...elements] },
  });
  return page;
}
const scroller = ({ left = 200, top = 50, right = 800, bottom = 600, overflow = 1500, ...computed } = {}) => ({
  scrollHeight: bottom - top + overflow, clientHeight: bottom - top, computed,
  getBoundingClientRect: () => ({ left, top, right, bottom, width: right - left, height: bottom - top }),
});

test('an app shell reports the panel that scrolls its content', async () => {
  const panel = scroller();
  const folders = scroller({ left: 0, right: 200 });
  const page = await shell([folders, panel]);
  assert.deepEqual([...page.innerScrollers()], [panel]);
});

test('a document that scrolls at the root reports no inner scroller', async () => {
  const page = await shell([scroller()], 601);
  assert.deepEqual([...page.innerScrollers()], []);
});

test('an inner scroller needs 50px of overflow, half the screen each way, and a scrolling overflow', async () => {
  const kept = [scroller({ overflow: 50 }), scroller({ left: 400 }), scroller({ top: 300 }), scroller({ overflowY: 'scroll' }),
    scroller({ left: -300, right: 400 })];
  const dropped = [scroller({ overflow: 49 }), scroller({ left: 401 }), scroller({ top: 301 }), scroller({ overflowY: 'hidden' }),
    scroller({ overflowY: 'visible' }), scroller({ visibility: 'hidden' }), scroller({ left: -300, right: 399 }),
    scroller({ top: 700, bottom: 1300 })];
  const page = await shell([...dropped, ...kept]);
  assert.deepEqual([...page.innerScrollers()], kept);
});

// A scrolling element at (left, top) of layoutSetup's 800x600 viewport, with `range` px of content beyond its box.
function panelIn(env, { left = 200, top = 56, width = 600, height = 512, range = 1500, scrollTop = 0, ...extra } = {}) {
  const calls = [];
  const panel = env.element({
    computed: { overflowY: 'auto' }, clientLeft: 0, clientTop: 0, clientWidth: width, clientHeight: height,
    offsetWidth: width, offsetHeight: height,
    scrollWidth: width, scrollHeight: height + range, scrollTop, isConnected: true, calls,
    getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
    scrollTo({ top: to }) {
      calls.push({ top: to, behavior: this.style.getPropertyValue('scroll-behavior'), snap: this.style.getPropertyValue('scroll-snap-type') });
      this.scrollTop = Math.min(Math.max(0, to), this.scrollHeight - this.clientHeight);
    },
    contains(node) { return node === this; },
    ...extra });
  env.elements.push(panel);
  return panel;
}

// An ancestor of a panel: `box` is its rect, and it clips its content unless it gives `overflow: visible`.
const ancestor = (env, box, computed = { overflowX: 'hidden', overflowY: 'hidden' }, extra = {}) => env.element({ computed,
  getBoundingClientRect: () => ({ left: box[0], top: box[1], right: box[2], bottom: box[3], width: box[2] - box[0], height: box[3] - box[1] }), ...extra });

test('adoptPanel names the surface: the root, one panel, or only the screen', async () => {
  const plain = await layoutSetup();
  assert.equal(await plain.tx.adoptPanel(), 'none');

  const env = await layoutSetup();
  const panel = panelIn(env, { scrollTop: 300 });
  assert.equal(await env.tx.adoptPanel(), 'panel');
  assert.deepEqual(['scroll-behavior', 'scroll-snap-type', 'overflow-anchor', 'scrollbar-width'].map((name) =>
    [panel.style.getPropertyValue(name), panel.style.getPropertyPriority(name)]),
  [['auto', 'important'], ['none', 'important'], ['none', 'important'], ['none', 'important']]);
  assert.equal(panel.scrollTop, 300, 'adoption does not move the panel');
  await env.tx.restore();

  // A box up to 1 CSS px outside the viewport is still the panel.
  for (const [name, expected, setup] of [
    ['a box 1px below the viewport', 'panel', (e) => panelIn(e, { top: 89 })],
    ['a box 1.5px below the viewport', 'screen', (e) => panelIn(e, { top: 89.5 })],
    ['a box left of the viewport', 'screen', (e) => panelIn(e, { left: -20 })],
    ['two scrollers', 'screen', (e) => { panelIn(e); panelIn(e, { left: 0 }); }],
    ['a panel that scrolls sideways', 'screen', (e) => panelIn(e, { scrollWidth: 700 })],
    ['a root that scrolls sideways', 'screen', (e) => { panelIn(e); e.root.scrollWidth = 900; }],
    ['a panel that clips its sideways overflow', 'panel', (e) => panelIn(e, { scrollWidth: 3000, computed: { overflowY: 'auto', overflowX: 'hidden' } })],
    ['a viewport that clips its sideways overflow', 'panel', (e) => { panelIn(e); e.root.scrollWidth = 1300; e.root.computed = { overflowX: 'hidden', overflowY: 'hidden' }; }],
    ['a body that clips the sideways overflow of the viewport', 'panel', (e) => { panelIn(e); e.root.scrollWidth = 1300;
      e.root.computed = { overflowX: 'visible', overflowY: 'visible' }; e.body.computed = { overflowX: 'clip', overflowY: 'visible' }; }],
    ['a body that leaves the sideways overflow of the viewport to scroll', 'screen', (e) => { panelIn(e); e.root.scrollWidth = 1300;
      e.root.computed = { overflowX: 'visible', overflowY: 'visible' }; e.body.computed = { overflowX: 'visible', overflowY: 'visible' }; }],
    ['a body whose clipping html overrides', 'screen', (e) => { panelIn(e); e.root.scrollWidth = 1300;
      e.root.computed = { overflowX: 'auto', overflowY: 'visible' }; e.body.computed = { overflowX: 'hidden', overflowY: 'hidden' }; }],
    ['a root scrolled away from its origin', 'screen', (e) => { panelIn(e); e.window.scrollX = 5; }],
    ['a root scrolled down', 'screen', (e) => { panelIn(e); e.window.scrollY = 5; }],
    ['a root that scrolls vertically', 'none', (e) => { panelIn(e); e.root.scrollHeight = 700; }],
    ['a panel that a shorter ancestor clips', 'screen', (e) => panelIn(e, { parentElement: ancestor(e, [0, 0, 800, 400]) })],
    ['a panel that is scaled', 'screen', (e) => panelIn(e, { offsetWidth: 300, offsetHeight: 256 })],
    ['a panel that is flipped', 'screen', (e) => panelIn(e, { computed: { overflowY: 'auto', transform: 'matrix(1, 0, 0, -1, 0, 0)' } })],
    ['a panel that the scale property flips', 'screen', (e) => panelIn(e, { computed: { overflowY: 'auto', scale: '1 -1' } })],
    ['a panel under an ancestor turned upside down', 'screen', (e) => panelIn(e, { parentElement: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible', rotate: '180deg' }) })],
    ['a panel under an ancestor in 3D', 'screen', (e) => panelIn(e, { parentElement: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible',
      transform: 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1)' }) })],
    ['a panel on a motion path', 'screen', (e) => panelIn(e, { computed: { overflowY: 'auto', offsetPath: 'path("M 0 0 L 9 0")' } })],
    ['a slotted panel under a flipped wrapper in the shadow tree', 'screen', (e) => panelIn(e, { parentElement: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible' }),
      assignedSlot: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible' }, {
        parentElement: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible', transform: 'matrix(1, 0, 0, -1, 0, 0)' }) }) })],
    ['a slotted panel that a shorter wrapper in the shadow tree clips', 'screen', (e) => panelIn(e, { parentElement: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible' }),
      assignedSlot: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible' }, { parentElement: ancestor(e, [0, 0, 800, 400]) }) })],
    ['a panel in a shadow tree whose host is turned', 'screen', (e) => panelIn(e, {
      getRootNode: () => ({ host: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible', rotate: '180deg' }) }) })],
    ['a slotted panel under upright wrappers', 'panel', (e) => panelIn(e, {
      assignedSlot: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible' }, { parentElement: ancestor(e, [0, 0, 800, 600]) }) })],
    ['a panel that is only shifted', 'panel', (e) => panelIn(e, { computed: { overflowY: 'auto', transform: 'matrix(1, 0, 0, 1, 0, 12)' },
      parentElement: ancestor(e, [0, 0, 800, 600], { overflowX: 'visible', overflowY: 'visible', transform: 'matrix(1, 0, 0, 1, -4, 0)', rotate: '0deg', scale: '1' }) })],
  ]) {
    const scene = await layoutSetup();
    const found = setup(scene);
    assert.equal(await scene.tx.adoptPanel(), expected, name);
    if (expected !== 'panel') {
      assert.equal(scene.elements.every((element) => element.style.length === 0), true, `${name} leaves the page untouched`);
      assert.equal(found?.scrollTop ?? 0, 0);
    }
    await scene.tx.restore();
  }
});

test('only the ancestors that contain a panel can clip it', async () => {
  const visible = { overflowX: 'visible', overflowY: 'visible' };
  const screen = [0, 0, 800, 600];
  const absolutePanel = { computed: { overflowY: 'auto', position: 'absolute' } };

  // The overflow of body and html belongs to the viewport, and a fixed app root leaves the body without height.
  const rooted = await layoutSetup();
  rooted.body.computed = { overflowX: 'hidden', overflowY: 'hidden' };
  rooted.body.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 0, width: 800, height: 0 });
  const app = ancestor(rooted, screen, { position: 'fixed', overflowX: 'hidden', overflowY: 'hidden' }, { offsetParent: null, parentElement: rooted.body });
  panelIn(rooted, { parentElement: app });
  assert.equal(await rooted.tx.adoptPanel(), 'panel', 'a fixed app root');
  await rooted.tx.restore();

  const wrapped = await layoutSetup();
  wrapped.body.computed = rooted.body.computed;
  wrapped.body.getBoundingClientRect = rooted.body.getBoundingClientRect;
  panelIn(wrapped, { parentElement: ancestor(wrapped, screen, visible, { parentElement: wrapped.body }) });
  assert.equal(await wrapped.tx.adoptPanel(), 'panel', 'a zero-height body');
  await wrapped.tx.restore();

  const overflowing = await layoutSetup();
  panelIn(overflowing, { parentElement: ancestor(overflowing, [0, 0, 800, 100], visible) });
  assert.equal(await overflowing.tx.adoptPanel(), 'panel', 'a short ancestor that does not clip');
  await overflowing.tx.restore();

  // An absolute box is clipped from its containing block upward, not by the ancestors it escapes.
  const escaping = await layoutSetup();
  const block = ancestor(escaping, screen, { position: 'relative', ...visible });
  const short = ancestor(escaping, [0, 0, 800, 100]);
  panelIn(escaping, { ...absolutePanel, offsetParent: block, parentElement: short });
  assert.equal(await escaping.tx.adoptPanel(), 'panel', 'an absolute panel outside a short ancestor that is not its containing block');
  await escaping.tx.restore();

  const contained = await layoutSetup();
  const clipped = ancestor(contained, [0, 0, 800, 100]);
  panelIn(contained, { ...absolutePanel, offsetParent: clipped, parentElement: clipped });
  assert.equal(await contained.tx.adoptPanel(), 'screen', 'an absolute panel in a short containing block');
  await contained.tx.restore();
});

test('a panel that stops being stitchable cannot be measured, and the released screen can', async () => {
  for (const [name, change] of [
    ['a panel that starts to scroll sideways', (env, panel) => { panel.scrollWidth = 700; }],
    ['a root that starts to scroll vertically', (env) => { env.root.scrollHeight = 700; }],
    ['a root that starts to scroll sideways', (env) => { env.root.scrollWidth = 900; }],
    ['a panel that is scaled', (env, panel) => { panel.offsetHeight = 256; }],
    ['a panel that is flipped', (env, panel) => { panel.computed = { overflowY: 'auto', transform: 'matrix(1, 0, 0, -1, 0, 0)' }; }],
    ['a panel that leaves the screen', (env, panel) => { panel.getBoundingClientRect = () => ({ left: -20, top: 56, right: 580, bottom: 568, width: 600, height: 512 }); }],
    ['a panel that an ancestor starts to clip', (env, panel) => { panel.parentElement = ancestor(env, [0, 0, 800, 400]); }],
  ]) {
    const env = await layoutSetup();
    const panel = panelIn(env);
    assert.equal(await env.tx.adoptPanel(), 'panel');
    const observer = env.page.observeLayout(env.tx, env.ctx);
    assert.equal(observer.sample().panel.top, 56);
    change(env, panel);
    assert.throws(() => observer.measure(), { code: 'layout-unstable' }, name);
    assert.throws(() => observer.sample(), { code: 'layout-unstable' }, name);
    await env.tx.releasePanel();
    assert.deepEqual([observer.measure().panel, observer.measure().pageHeight], [null, 600], `${name} is still the visible screen`);
    observer.dispose();
    assert.equal((await env.tx.restore()).ok, true);
  }
});

test('adoptPanel keeps its first answer whatever the page does afterwards', async () => {
  const ordinary = await layoutSetup();
  assert.equal(await ordinary.tx.adoptPanel(), 'none');
  panelIn(ordinary);
  assert.equal(await ordinary.tx.adoptPanel(), 'none');
  await ordinary.tx.restore();

  const crowded = await layoutSetup();
  const first = panelIn(crowded);
  panelIn(crowded, { left: 0 });
  assert.equal(await crowded.tx.adoptPanel(), 'screen');
  crowded.elements.splice(crowded.elements.indexOf(first), 1);
  assert.equal(await crowded.tx.adoptPanel(), 'screen');
  await crowded.tx.restore();

  const stitched = await layoutSetup();
  const panel = panelIn(stitched);
  assert.equal(await stitched.tx.adoptPanel(), 'panel');
  stitched.elements.splice(stitched.elements.indexOf(panel), 1);
  assert.equal(await stitched.tx.adoptPanel(), 'panel');
  await stitched.tx.restore();
});

test('a screen is measured as one viewport and nothing scrolls, even on a root that scrolls sideways', async () => {
  const env = await layoutSetup();
  const panel = panelIn(env, { scrollTop: 300 });
  env.root.scrollWidth = 900;
  assert.equal(await env.tx.adoptPanel(), 'screen');
  const observer = env.page.observeLayout(env.tx, env.ctx);
  await env.tx.prepare();
  await env.tx.scrollTo(40, 700);
  assert.deepEqual([env.window.scrollX, env.window.scrollY, panel.scrollTop], [0, 0, 300]);
  const metrics = observer.measure();
  assert.deepEqual([metrics.pageWidth, metrics.pageHeight, metrics.viewportWidth, metrics.viewportHeight], [800, 600, 800, 600]);
  assert.deepEqual([metrics.scrollX, metrics.scrollY, metrics.panel], [0, 0, null]);
  assert.deepEqual({ ...metrics.scrollLimits }, { maxScrollX: 0, maxScrollY: 0, scrollExtentWidth: 800, scrollExtentHeight: 600 });
  observer.dispose();
  assert.equal((await env.tx.restore()).ok, true);
});

test('a panel is measured as the viewport plus its scroll range, while the public measure stays the root', async () => {
  const env = await layoutSetup();
  const panel = panelIn(env, { scrollTop: 300, clientLeft: 1, clientTop: 2 });
  await env.tx.adoptPanel();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const metrics = observer.measure();
  assert.deepEqual({ ...metrics.panel }, { left: 201, top: 58, width: 600, height: 512 });
  assert.deepEqual([metrics.pageWidth, metrics.pageHeight, metrics.viewportWidth, metrics.viewportHeight], [800, 2100, 800, 600]);
  assert.deepEqual([metrics.scrollX, metrics.scrollY], [0, 300]);
  assert.deepEqual({ ...metrics.scrollLimits }, { maxScrollX: 0, maxScrollY: 1500, scrollExtentWidth: 800, scrollExtentHeight: 2100 });
  assert.deepEqual({ ...metrics.renderedBounds }, { width: 800, height: 2100 });
  const root = env.page.measure();
  assert.equal(root.panel, null);
  assert.equal(root.pageHeight, 600);
  assert.equal(observer.sample().panel.top, 58);
  panel.scrollHeight += 300;
  assert.equal(observer.measure().pageHeight, 2400, 'content that grows extends the page');
  observer.dispose();
});

test('a moved or resized panel invalidates the layout like any page change', async () => {
  const env = await layoutSetup();
  const panel = panelIn(env);
  await env.tx.adoptPanel();
  const observer = env.page.observeLayout(env.tx, env.ctx);
  const before = observer.sample();
  assert.equal(observer.sample().generation, before.generation);
  panel.getBoundingClientRect = () => ({ left: 200, top: 60, right: 800, bottom: 572, width: 600, height: 512 });
  const moved = observer.sample();
  assert.ok(moved.generation > before.generation);
  assert.equal(moved.panel.top, 60);
  observer.dispose();
});

test('scrollTo moves the panel and leaves the window alone, and moves nothing once the panel is released', async () => {
  const env = await layoutSetup();
  const panel = panelIn(env, { scrollTop: 300 });
  await env.tx.adoptPanel();
  await env.tx.prepare();
  await env.tx.scrollTo(0, 700);
  assert.deepEqual([panel.scrollTop, env.window.scrollX, env.window.scrollY], [700, 0, 0]);
  assert.equal(await env.tx.releasePanel(), 'screen');
  assert.equal(panel.scrollTop, 300, 'the panel is back where the user left it');
  await env.tx.scrollTo(10, 20);
  assert.deepEqual([panel.scrollTop, env.window.scrollX, env.window.scrollY], [300, 0, 0], 'the visible screen scrolls nothing');
  panel.scrollTop = 1200;
  assert.equal(await env.tx.releasePanel(), 'screen');
  assert.equal(panel.scrollTop, 1200, 'releasing twice puts nothing back');
  await env.tx.restore();
});

test('a panel that cannot reach a planned position is unstable, so the capture falls back at the first step', async () => {
  const env = await layoutSetup();
  // A column-reverse panel scrolls from -range to 0.
  const reversed = panelIn(env, { scrollTo({ top }) { this.scrollTop = Math.max(-1500, Math.min(0, top)); } });
  assert.equal(await env.tx.adoptPanel(), 'panel');
  await env.tx.prepare();
  await env.tx.scrollTo(0, 0);
  await assert.rejects(env.tx.scrollTo(0, 512), { code: 'layout-unstable' });
  assert.equal(await env.tx.releasePanel(), 'screen');
  assert.equal(reversed.scrollTop, 0);
  assert.equal((await env.tx.restore()).ok, true);

  const rounded = await layoutSetup();
  const panel = panelIn(rounded, { scrollTo({ top }) { this.scrollTop = top - 0.4; } });
  await rounded.tx.adoptPanel();
  await rounded.tx.prepare();
  await rounded.tx.scrollTo(0, 333);
  assert.equal(panel.scrollTop, 332.6, 'a position rounded to a device pixel is reached');
  await rounded.tx.restore();

  const shrunk = await layoutSetup();
  const short = panelIn(shrunk);
  await shrunk.tx.adoptPanel();
  await shrunk.tx.prepare();
  short.scrollHeight = 512 + 200;
  await shrunk.tx.scrollTo(0, 700);
  assert.equal(short.scrollTop, 200, 'a range that shrank is left to the layout checks');
  await shrunk.tx.restore();
});

test('prepare hides pinned elements but never the panel or one that contains it', async () => {
  const env = await layoutSetup();
  const pinnedBox = { left: 0, top: 0, right: 800, bottom: 56, width: 800, height: 56 };
  const outsider = env.element({ computed: { position: 'fixed' }, contains: () => false, getBoundingClientRect: () => pinnedBox });
  const toolbar = env.element({ computed: { position: 'sticky' }, contains: () => false, getBoundingClientRect: () => pinnedBox });
  const panel = panelIn(env, { computed: { overflowY: 'auto', position: 'sticky' } });
  const app = env.element({ computed: { position: 'fixed' }, contains: (node) => node === panel });
  env.elements.push(outsider, toolbar, app);
  assert.equal(await env.tx.adoptPanel(), 'panel');
  await env.tx.prepare();
  const visibility = () => [outsider, toolbar, app, panel].map((element) => element.style.getPropertyValue('visibility'));
  assert.deepEqual(visibility(), ['hidden', 'hidden', '', '']);
  await env.tx.releasePanel();
  await env.tx.prepare();
  assert.deepEqual(visibility(), ['hidden', 'hidden', '', ''], 'the visible-screen retry keeps the content shown');
  assert.equal((await env.tx.restore()).ok, true);
  assert.equal(outsider.style.length + app.style.length, 0);
});

test('an absolute box over the panel that does not scroll with it is hidden in every strip and shown with the first screen', async () => {
  const at = (left, top, right, bottom) => () => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  // The panel box is 200,56 to 800,568. A box is inside the panel when the panel contains it.
  const scene = async ({ withPanel = true } = {}) => {
    const env = await layoutSetup();
    const inside = new Set();
    const panel = withPanel ? panelIn(env, { contains: (node) => node === panel || inside.has(node) }) : null;
    const absolute = (box, offsetParent, { within = false, ...extra } = {}) => {
      const element = env.element({ computed: { position: 'absolute' }, offsetParent, contains: (node) => node === element,
        getBoundingClientRect: at(...box), ...extra });
      if (within) inside.add(element);
      env.elements.push(element);
      return element;
    };
    const row = (computed, extra = {}) => { const element = env.element({ computed, ...extra }); inside.add(element); return element; };
    return { env, panel, absolute, row };
  };
  const { env, panel, absolute, row } = await scene();
  const boxes = {
    'notice over the top right': absolute([600, 80, 780, 140], env.body),
    'banner over the bottom': absolute([300, 500, 780, 560], env.body),
    'rail beside the panel': absolute([0, 56, 200, 568], env.body),
    'badge that scrolls with the panel': absolute([600, 80, 780, 140], panel, { within: true }),
    'badge inside the panel, positioned outside it': absolute([600, 100, 700, 150], env.body, { within: true }),
    'ancestor of the panel': absolute([0, 0, 800, 600], env.body, { contains: (node) => node === panel }),
    // An SVG element has no offsetParent. Its containing block is its parent when that is positioned, or else the parent's.
    'SVG icon in a positioned row of the panel': absolute([600, 80, 620, 100], undefined, { within: true, parentElement: row({ position: 'relative' }) }),
    'SVG icon in a plain row of a positioned list': absolute([600, 80, 620, 100], undefined, { within: true, parentElement: row({}, { offsetParent: row({ position: 'relative' }) }) }),
    'SVG mark inside the panel, positioned outside it': absolute([600, 400, 620, 420], undefined, { within: true, parentElement: row({}, { offsetParent: env.body }) }),
  };
  const state = () => Object.keys(boxes).filter((name) => boxes[name].style.getPropertyValue('visibility') === 'hidden');
  assert.equal(await env.tx.adoptPanel(), 'panel');
  await env.tx.prepare();
  assert.deepEqual(state(), ['notice over the top right', 'banner over the bottom', 'badge inside the panel, positioned outside it',
    'SVG mark inside the panel, positioned outside it']);
  assert.equal(await env.tx.reveal(), 2);
  assert.deepEqual(state(), ['banner over the bottom', 'SVG mark inside the panel, positioned outside it'], 'only the overlays in the top half belong to the first screen');
  await env.tx.conceal();
  assert.equal(state().length, 4);
  assert.equal((await env.tx.restore()).ok, true);
  assert.equal(Object.values(boxes).every((element) => element.style.length === 0), true);

  const ordinary = await scene({ withPanel: false });
  const overlay = ordinary.absolute([600, 80, 780, 140], ordinary.env.body);
  assert.equal(await ordinary.env.tx.adoptPanel(), 'none');
  await ordinary.env.tx.prepare();
  assert.equal(overlay.style.length, 0, 'without a panel nothing absolute is touched');
});

test('reveal shows what the surface counts as the first screen: the page top, the shell around a panel, or everything', async () => {
  const at = (left, top, right, bottom) => () => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  const pinnedAt = (position, box, computed = {}) => (env) => env.element({ computed: { position, ...computed },
    contains: () => false, getBoundingClientRect: at(...box) });
  // The panel box is 200,56 to 800,568.
  const pins = [
    ['top bar', pinnedAt('fixed', [0, 0, 800, 56])],
    ['left rail', pinnedAt('fixed', [0, 56, 200, 568])],
    ['bar under the panel', pinnedAt('fixed', [0, 568, 800, 600])],
    ['widget over the panel', pinnedAt('fixed', [700, 500, 780, 580])],
    ['toolbar in the panel', pinnedAt('sticky', [200, 56, 800, 100], { top: '0px' })],
    ['drawer off screen', pinnedAt('fixed', [-300, 0, -100, 600])],
  ];
  const everything = pins.map(([name]) => name);
  for (const [name, adopted, expected, setup, released] of [
    ['no panel', 'none', ['top bar', 'toolbar in the panel'], () => {}],
    ['an adopted panel', 'panel', ['top bar', 'left rail', 'bar under the panel', 'toolbar in the panel'], (env) => panelIn(env)],
    ['two scrollers', 'screen', everything, (env) => { panelIn(env); panelIn(env, { left: 0 }); }],
    ['a released panel', 'panel', everything, (env) => panelIn(env), true],
  ]) {
    const env = await layoutSetup();
    const elements = pins.map(([, make]) => make(env));
    setup(env);
    env.elements.push(...elements);
    assert.equal(await env.tx.adoptPanel(), adopted, name);
    await env.tx.prepare();
    if (released) {
      assert.equal(await env.tx.releasePanel(), 'screen');
      await env.tx.prepare();
    }
    assert.equal(await env.tx.reveal(), expected.length, `${name} reveals ${expected}`);
    assert.deepEqual(pins.filter((_, index) => elements[index].style.getPropertyValue('visibility') === '').map(([pin]) => pin),
      expected, `${name} shows`);
    await env.tx.conceal();
    assert.equal(elements.every((element) => element.style.getPropertyValue('visibility') === 'hidden'), true);
    assert.equal((await env.tx.restore()).ok, true);
  }
});

test('restoring puts back the panel scroll position and its inline styles, even after release', async () => {
  const env = await layoutSetup();
  const panel = panelIn(env, { scrollTop: 300 });
  panel.style.setProperty('scrollbar-width', 'thin');
  panel.style.setProperty('color', 'blue');
  await env.tx.adoptPanel();
  await env.tx.prepare();
  await env.tx.scrollTo(0, 1500);
  panel.calls.length = 0;
  const result = await env.tx.restore();
  assert.equal(result.ok, true);
  assert.equal(panel.scrollTop, 300);
  assert.deepEqual(panel.calls, [{ top: 300, behavior: 'auto', snap: 'none' }], 'the position returns while smooth scrolling and snapping are still off');
  assert.deepEqual([...panel.style.values].map(([name, { value, priority }]) => [name, value, priority]),
    [['scrollbar-width', 'thin', ''], ['color', 'blue', '']]);

  const released = await layoutSetup();
  const other = panelIn(released, { scrollTop: 300 });
  await released.tx.adoptPanel();
  await released.tx.scrollTo(0, 900);
  await released.tx.releasePanel();
  other.scrollTop = 1200;
  assert.equal((await released.tx.restore()).ok, true);
  assert.equal(other.scrollTop, 300, 'the record survives the release');
  assert.equal(other.style.length, 0);
});

test('restoring reports scroll-position when the panel cannot be put back, and tolerates a live shrink', async () => {
  const stuck = await layoutSetup();
  const panel = panelIn(stuck, { scrollTop: 300 });
  await stuck.tx.adoptPanel();
  await stuck.tx.scrollTo(0, 900);
  panel.scrollTo = () => {};
  const failed = stuck.tx.restoreSync();
  assert.deepEqual([failed.ok, [...failed.failures]], [false, ['scroll-position']]);
  assert.equal(panel.style.length, 0, 'every style is restored anyway');

  const shrunk = await layoutSetup();
  const narrow = panelIn(shrunk, { scrollTop: 1400 });
  await shrunk.tx.adoptPanel();
  await shrunk.tx.scrollTo(0, 100);
  narrow.scrollHeight = 512 + 800; // the live range is now 800, below the saved scrollTop of 1400
  assert.equal(shrunk.tx.restoreSync().ok, true);
  assert.equal(narrow.scrollTop, 800);

  const gone = await layoutSetup();
  const detached = panelIn(gone, { scrollTop: 300 });
  await gone.tx.adoptPanel();
  detached.isConnected = false;
  detached.scrollTo = () => assert.fail('a removed element is not scrolled');
  assert.equal(gone.tx.restoreSync().ok, true);
});
