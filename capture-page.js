(() => {
  if (Longform.page) return;
  const sampleDelayMs = 150;
  const stableSamplesRequired = 2;
  const operationTimeoutMs = 10000;
  // Transaction ownership stays private; no page attributes or global markers.
  const transactions = new WeakMap();
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitForPaint = () => new Promise((resolve) => {
    // Hidden documents may stop producing frames. The timer also bounds the
    // preparation path; cleanup itself never waits for paint.
    const timeout = setTimeout(resolve, 100);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timeout);
      resolve();
    }));
  });

  /** The panel's padding box in viewport CSS px. */
  function panelBox(panel) {
    const rect = panel.getBoundingClientRect();
    return Object.freeze({ left: rect.left + panel.clientLeft, top: rect.top + panel.clientTop,
      width: panel.clientWidth, height: panel.clientHeight });
  }

  const panelRange = (panel) => Math.max(0, panel.scrollHeight - panel.clientHeight);

  // The containing block of an absolute box, which Chromium reports as offsetParent. Only HTML elements have that
  // property, so an SVG box asks its parent: the parent itself when it is positioned, or else the parent's own block.
  function containingBlock(node) {
    if (node.offsetParent !== undefined) return node.offsetParent;
    const parent = node.parentElement;
    return !parent || window.getComputedStyle(parent).position !== 'static' ? parent : containingBlock(parent);
  }

  // An absolute box is clipped only from its containing block upward. A fixed box has none.
  // The parent in the tree the browser lays out: a slotted node sits in its slot, and a shadow tree sits in its host.
  const flatParent = (node) => node.assignedSlot || node.parentElement || node.getRootNode().host;
  const containing = (node) => (['absolute', 'fixed'].includes(window.getComputedStyle(node).position) ? containingBlock(node) : flatParent(node));

  // Overflow counts only where the user can scroll to it.
  const clipsSideways = (node) => ['hidden', 'clip'].includes(window.getComputedStyle(node).overflowX);

  // A turn, a flip or a scale changes where scrolled content lands on screen, and a motion path can turn a box. A shift does not.
  function turned(node) {
    const { transform, rotate, scale, offsetPath } = window.getComputedStyle(node);
    return offsetPath !== 'none' || !['none', '0deg'].includes(rotate) || !['none', '1'].includes(scale)
      || (transform !== 'none' && !transform.startsWith('matrix(1, 0, 0, 1, '));
  }

  // The panel's padding box must be what the screen shows: unscaled, upright, inside the viewport and inside every ancestor that clips it.
  function stitchable(element) {
    const root = document.scrollingElement || document.documentElement;
    const rect = element.getBoundingClientRect();
    const box = panelBox(element);
    const within = (left, top, right, bottom) => box.left >= left - 1 && box.top >= top - 1
      && box.left + box.width <= right + 1 && box.top + box.height <= bottom + 1;
    if (Math.abs(rect.width - element.offsetWidth) > 1 || Math.abs(rect.height - element.offsetHeight) > 1) return false;
    for (let node = element; node; node = flatParent(node)) if (turned(node)) return false;
    // The viewport takes its overflow from html, or from body when html leaves it visible.
    const html = window.getComputedStyle(document.documentElement);
    const viewport = html.overflowX === 'visible' && html.overflowY === 'visible' && document.body ? document.body : document.documentElement;
    if (!within(0, 0, window.innerWidth, window.innerHeight)
        || (!clipsSideways(element) && element.scrollWidth > element.clientWidth)
        || (!clipsSideways(viewport) && Math.max(root.scrollWidth, root.clientWidth) > window.innerWidth)
        || Math.max(root.scrollHeight, root.clientHeight) > window.innerHeight
        || window.scrollX !== 0 || window.scrollY !== 0) return false;
    // The overflow of body and html applies to the viewport, and body is often zero-height under a fixed app root.
    for (let node = containing(element); node && node !== document.body && node !== document.documentElement; node = containing(node)) {
      const style = window.getComputedStyle(node);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const clip = node.getBoundingClientRect();
      if (!within(clip.left, clip.top, clip.right, clip.bottom)) return false;
    }
    return true;
  }

  /**
   * Measures the capture surface: the root document ('none'), the viewport plus the panel's scroll range
   * ('panel'), or the viewport alone ('screen').
   */
  function getPageMetrics(surface = 'none', panel = null) {
    const { body, documentElement } = document;
    const root = document.scrollingElement || documentElement;
    const documentMetrics = {
      bodyScrollWidth: body?.scrollWidth || 0,
      bodyOffsetWidth: body?.offsetWidth || 0,
      documentScrollWidth: documentElement.scrollWidth,
      documentOffsetWidth: documentElement.offsetWidth,
      documentClientWidth: documentElement.clientWidth,
      bodyScrollHeight: body?.scrollHeight || 0,
      bodyOffsetHeight: body?.offsetHeight || 0,
      documentScrollHeight: documentElement.scrollHeight,
      documentOffsetHeight: documentElement.offsetHeight,
      documentClientHeight: documentElement.clientHeight,
    };
    // The root scroll surface already accounts for clipping and overflow. A
    // descendant rectangle maximum incorrectly includes clipped/hidden content.
    const rootSurface = surface === 'none';
    const pageWidth = rootSurface ? Math.max(root.scrollWidth, root.clientWidth, window.innerWidth) : window.innerWidth;
    const pageHeight = rootSurface ? Math.max(root.scrollHeight, root.clientHeight, window.innerHeight)
      : window.innerHeight + (panel ? panelRange(panel) : 0);
    const renderedBounds = { width: pageWidth, height: pageHeight };
    const scrollLimits = {
      maxScrollX: Math.max(0, pageWidth - window.innerWidth),
      maxScrollY: Math.max(0, pageHeight - window.innerHeight),
      scrollExtentWidth: pageWidth, scrollExtentHeight: pageHeight,
    };

    return {
      pageWidth,
      pageHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      pixelRatio: window.devicePixelRatio || 1,
      scrollX: rootSurface ? window.scrollX : 0,
      scrollY: panel ? panel.scrollTop : rootSurface ? window.scrollY : 0,
      documentMetrics,
      renderedBounds,
      scrollLimits,
      panel: panel ? panelBox(panel) : null,
    };
  }

  /**
   * The panels that scroll the content of an app shell, whose root cannot scroll:
   * at least 50px of vertical overflow behind half the screen in each direction.
   * Empty on a document that scrolls at the root. Shadow trees are not searched.
   * @returns {Element[]}
   */
  function innerScrollers() {
    const root = document.scrollingElement || document.documentElement;
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (Math.max(root.scrollHeight, root.clientHeight) > height) return [];
    return Array.from(document.querySelectorAll('*')).filter((element) => {
      if (element === root || element.scrollHeight - element.clientHeight < 50) return false;
      const style = window.getComputedStyle(element);
      if (!['auto', 'scroll'].includes(style.overflowY) || style.visibility !== 'visible') return false;
      const rect = element.getBoundingClientRect();
      return Math.min(width, rect.right) - Math.max(0, rect.left) >= width / 2
        && Math.min(height, rect.bottom) - Math.max(0, rect.top) >= height / 2;
    });
  }

  const codedError = (code) => Object.assign(new Error(code), { code });

  // Computed url() values are CSS strings: Chrome writes a quote inside one as \". A backslash takes
  // 1-6 hex digits and one optional whitespace, an escaped newline vanishes, and any other character
  // stands for itself (CSS Syntax 4.3.7).
  const cssUnescape = (text) => text.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|(\r\n|[\n\r\f])|([\s\S]))/g,
    (_, hex, newline, char) => {
      if (newline) return '';
      if (char !== undefined) return char;
      const code = parseInt(hex, 16);
      return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '�' : String.fromCodePoint(code);
    });

  function hiddenCurrentLink(record) {
    const link = record.target;
    if (record.type !== 'attributes' || record.attributeName !== 'aria-current'
        || !(link instanceof HTMLAnchorElement)
        || !link.matches(':is(nav, aside, [role="navigation"]) a[href^="#"]')
        || link.childElementCount || link.hasAttribute('style') || link.matches(':popover-open, :fullscreen')) return false;
    const style = window.getComputedStyle(link);
    if (style.visibility !== 'hidden' || style.display.includes('list-item') || style.cssFloat !== 'none'
        || document.getSelection()?.containsNode(link, true)) return false;
    return ['::before', '::after'].every((pseudo) =>
      ['none', 'normal'].includes(window.getComputedStyle(link, pseudo).content))
      && ['::first-line', '::first-letter'].every((pseudo) => window.getComputedStyle(link, pseudo).visibility === 'hidden');
  }

  // Other pseudo-elements can paint outside a hidden link, e.g. ::scroll-marker.
  // The leaf check above excludes generated content, list markers and top-layer backdrops.
  const plainLinkPseudos = new Set(['before', 'after', 'first-line', 'first-letter', 'marker', 'backdrop', 'selection',
    'part', 'slotted', 'placeholder', '-webkit-details-marker', '-webkit-scrollbar']);

  // Accept only a current-state test on the rule's subject. A trailing :is()
  // of ordinary type/class selectors still selects that same element. Refuse
  // relational selectors, pseudo-elements, layout properties and unknown CSS.
  function currentLinkPaintOnly(rule) {
    const css = rule.cssText;
    if (rule.type === CSSRule.IMPORT_RULE || /\\[a-z0-9_-]|\b(?:attr|style|paint)\(/i.test(css)) return false;
    for (const [, pseudo] of css.matchAll(/::([\w-]+)/g)) {
      if (!plainLinkPseudos.has(pseudo.toLowerCase())) return false;
    }
    if (!/aria-current/i.test(css)) return true;
    if (rule.type !== CSSRule.STYLE_RULE || rule.cssRules.length
        || /aria-current/i.test(rule.style.cssText)) return false;
    const subject = rule.selectorText.replace(/:is\([.\w -]+\)$/i, '');
    const condition = /(?:\[aria-current(?:="[\w-]+")?\]|:not\(\[aria-current(?:="[\w-]+")?\]\))$/i.exec(subject);
    if (!condition || /aria-current|::/i.test(subject.slice(0, condition.index))) return false;
    return Array.from(rule.style).every((name) => ['color', 'background-color', 'box-shadow'].includes(name));
  }

  function currentLinkStylesSafe() {
    const roots = [document];
    const checked = new Set();
    for (const root of roots) {
      for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) {
        if (checked.has(sheet)) continue;
        checked.add(sheet);
        if (!Array.from(sheet.cssRules).every(currentLinkPaintOnly)) return false;
      }
      // Shadow host-context and slotted selectors can depend on the outer document.
      for (const element of root.querySelectorAll('*')) {
        const shadow = element instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(element);
        if (shadow) roots.push(shadow);
      }
    }
    return true;
  }

  /**
   * @typedef {{pageWidth: number, pageHeight: number, viewportWidth: number,
   *   viewportHeight: number, pixelRatio: number, scrollX: number, scrollY: number,
   *   documentMetrics: object, renderedBounds: object, scrollLimits: object,
   *   panel: ?{left: number, top: number, width: number, height: number}}} Metrics
   * @typedef {Metrics & {generation: number, visibleResourcesReady: boolean,
   *   resourceCount: number}} LayoutSample
   * @typedef {{measure(): Metrics, sample(): LayoutSample,
   *   settleVisible(): Promise<LayoutSample>, dispose(): void}} PageObserver
   * @returns {PageObserver}
   *
   * Observe one finite root document, or the transaction's adopted panel, after preparation. Samples retain all
   * Metrics fields, plus generation, visibleResourcesReady and resourceCount.
   * Canvas/video pixels and closed shadow/iframe interiors cannot be observed
   * atomically; this observer makes no atomic-snapshot guarantee for them.
   */
  function observeLayout(transaction, ctx) {
    const owner = transactions.get(transaction);
    if (!owner) throw codedError('invalid-transaction');
    let disposed = false;
    let generation = 0;
    let previousGeometry;
    const images = new WeakMap();
    const backgrounds = new Map();
    const checkpoint = (attempt = ctx.attempt) => {
      if (disposed) throw codedError('observer-disposed');
      owner.checkpoint(attempt);
      ctx.checkpoint(attempt);
      owner.verifyPreparation();
    };
    const changed = (records) => {
      if (disposed || !records.length) return;
      try {
        if (records.every(hiddenCurrentLink) && currentLinkStylesSafe()) return;
      } catch { /* Unsupported selectors and opaque stylesheets leave the effect unknown. */ }
      generation++;
    };
    const mutations = new MutationObserver(changed);
    mutations.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true,
    });
    // Process queued page edits before owned writes; after the write, discard
    // only its exact target/attribute or exact owned-node insertion/removal.
    const drain = (owned) => {
      const records = mutations.takeRecords();
      const matches = owned ? records.filter(owned) : [];
      // More than one matching record means page code may have touched the
      // same attribute synchronously. Conservatively retain that generation.
      changed(matches.length === 1 ? records.filter((record) => record !== matches[0]) : records);
    };
    owner.subscribers.add(drain);
    const onResource = (event) => {
      const image = event.target;
      if (disposed || image?.tagName !== 'IMG') return;
      // A new request may complete between samples with the same source URL.
      // Forget its old decode even when it is currently outside the viewport.
      images.delete(image);
      try {
        if (visible(image, window.getComputedStyle(image), getPageMetrics())) generation++;
      } catch {
        // Sampling reports unreadable visible resources with its safe code.
      }
    };
    document.addEventListener('load', onResource, true);
    document.addEventListener('error', onResource, true);

    function measure() {
      checkpoint();
      const { surface, panel } = owner.surface();
      return getPageMetrics(surface, panel);
    }

    function visible(element, style, metrics) {
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      const rect = element.getBoundingClientRect();
      let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
      let right = Math.min(metrics.viewportWidth, rect.right), bottom = Math.min(metrics.viewportHeight, rect.bottom);
      if (rect.width <= 0 || rect.height <= 0 || right <= left || bottom <= top) return false;
      for (let parent = element.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
        const parentStyle = window.getComputedStyle(parent);
        if (parentStyle.display === 'none' || parentStyle.visibility === 'hidden') return false;
        const clips = (value) => /^(hidden|clip|scroll|auto)$/.test(value);
        const box = parent.getBoundingClientRect();
        if (clips(parentStyle.overflowX || parentStyle.overflow)) {
          left = Math.max(left, box.left); right = Math.min(right, box.right);
        }
        if (clips(parentStyle.overflowY || parentStyle.overflow)) {
          top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
        }
        if (right <= left || bottom <= top) return false;
      }
      return true;
    }

    function resource(image, source, cache, key) {
      let record = cache.get(key);
      const complete = image.complete;
      if (!record || record.source !== source || record.attempt !== ctx.attempt
        || (!complete && (record.status !== 'pending' || record.decoding))) {
        record = { image, source, status: 'pending', decoding: false, attempt: ctx.attempt };
        cache.set(key, record);
      }
      // Read current browser readiness before trusting any cached decode. A
      // same-URL reload can reset completion without changing source/attempt.
      if (!complete) return false;
      if (!(image.naturalWidth > 0)) record.status = 'failed';
      if (record.status === 'pending') {
        if (!record.decoding) {
          record.decoding = true;
          if (typeof image.decode !== 'function') record.status = 'ready';
          else {
            const currentRequest = () => !disposed && !ctx.signal.aborted
              && ctx.attempt === record.attempt && cache.get(key) === record
              && image.complete && image.naturalWidth > 0
              && (image.currentSrc || image.src) === source;
            Promise.resolve().then(() => {
              checkpoint(record.attempt);
              if (!currentRequest()) throw codedError('resource-stale');
              return image.decode();
            }).then(() => {
              if (currentRequest()) record.status = 'ready';
            }, () => {
              if (currentRequest()) record.status = 'failed';
            });
          }
        }
      }
      if (record.status === 'failed') throw codedError('resource-failed');
      return record.status === 'ready';
    }

    function resources(metrics) {
      let ready = true;
      let count = 0;
      try {
        for (const element of document.querySelectorAll('*')) {
          const style = window.getComputedStyle(element);
          if (!visible(element, style, metrics)) continue;
          if (element.tagName === 'IMG') {
            count++;
            ready = resource(element, element.currentSrc || element.src, images, element) && ready;
          }
          const background = style.backgroundImage || '';
          const urls = background.matchAll(/url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^)]*))\s*\)/g);
          for (const match of urls) {
            const url = cssUnescape((match[1] ?? match[2] ?? match[3]).trim());
            if (!url) continue;
            let record = backgrounds.get(url);
            if (!record) {
              const image = new Image();
              image.src = url;
              record = { image, source: url, status: 'pending', decoding: false, attempt: ctx.attempt };
              backgrounds.set(url, record);
            }
            count++;
            ready = resource(record.image, url, backgrounds, url) && ready;
          }
        }
      } catch (error) {
        if (error?.code === 'resource-failed') throw error;
        throw codedError('resource-unreadable');
      }
      return { visibleResourcesReady: ready, resourceCount: count };
    }

    function sample() {
      checkpoint();
      drain();
      const metrics = measure();
      const geometry = JSON.stringify([metrics.pageWidth, metrics.pageHeight, metrics.viewportWidth,
        metrics.viewportHeight, metrics.pixelRatio, metrics.panel]);
      if (previousGeometry !== undefined && geometry !== previousGeometry) generation++;
      previousGeometry = geometry;
      return Object.freeze({ ...metrics, ...resources(metrics), generation });
    }

    async function settleVisible() {
      const attempt = ctx.attempt;
      checkpoint(attempt);
      const deadline = Date.now() + operationTimeoutMs;
      let previous;
      let stable = 0;
      for (;;) {
        checkpoint(attempt);
        const current = sample();
        const signature = JSON.stringify([current.pageWidth, current.pageHeight, current.viewportWidth,
          current.viewportHeight, current.pixelRatio, current.scrollX, current.scrollY,
          current.generation, current.visibleResourcesReady, current.resourceCount]);
        stable = current.visibleResourcesReady ? (signature === previous ? stable + 1 : 1) : 0;
        if (stable >= stableSamplesRequired) return current;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw codedError(current.visibleResourcesReady ? 'layout-unstable' : 'resource-timeout');
        previous = signature;
        await ctx.external(() => delay(Math.min(sampleDelayMs, remaining)), 'resource-timeout');
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      mutations.disconnect();
      owner.subscribers.delete(drain);
      document.removeEventListener('load', onResource, true);
      document.removeEventListener('error', onResource, true);
      backgrounds.clear();
    }
    return Object.freeze({ measure, sample, settleVisible, dispose });
  }

  /**
   * @typedef {{ok: boolean, conflicts: readonly string[], failures: readonly string[]}} CleanupResult
   * @param {object} ctx Session context; cleanup deliberately never checkpoints.
   * @returns {{adoptPanel(): Promise<'none'|'panel'|'screen'>, releasePanel(): Promise<'none'|'panel'|'screen'>,
   *   prepare(): Promise<void>, scrollTo(x: number, y: number): Promise<void>,
   *   reveal(): Promise<number>, conceal(): Promise<void>,
   *   restore(): Promise<CleanupResult>, restoreSync(): CleanupResult}}
   */
  function beginTransaction(ctx) {
    return createTransaction(ctx, { left: window.scrollX, top: window.scrollY }, liveScrollLimits());
  }

  function liveScrollLimits() {
    const root = document.scrollingElement || document.documentElement;
    return { left: Math.max(0, root.scrollWidth - root.clientWidth),
      top: Math.max(0, root.scrollHeight - root.clientHeight) };
  }

  function createTransaction(ctx, originalPosition, originalLimits) {
    const journal = [];
    const properties = new WeakMap();
    const subscribers = new Set();
    let prepared = false;
    let closed = false;
    let result;
    let surface = null; // Unset until adoptPanel() decides; read as 'none'.
    let adopted = null; // The panel with its original scrollTop and scroll range; survives releasePanel() so that restoreSync can verify them.
    const livePanel = () => surface === 'panel' ? adopted.element : null;

    const rules = (node) => node.sheet ? Array.from(node.sheet.cssRules, (rule) => rule.cssText).join('\n') : null;
    function verifyPreparation() {
      for (const entry of journal) {
        if (entry.node) {
          if (!entry.node.isConnected || entry.node.textContent !== entry.text
              || entry.node.sheet !== entry.sheet || rules(entry.node) !== entry.rules
              || entry.node.disabled || entry.node.sheet?.disabled || entry.node.media !== entry.media
              || entry.node.sheet?.media?.mediaText !== entry.sheetMedia) {
            throw codedError('preparation-changed');
          }
        } else if (entry.style.getPropertyValue(entry.property) !== entry.value
            || entry.style.getPropertyPriority(entry.property) !== entry.priority) {
          throw codedError('preparation-changed');
        }
      }
    }

    function checkpoint(attempt = ctx.attempt) {
      if (closed) throw Object.assign(new Error('Page transaction restored'), { code: 'page-restored' });
      ctx.checkpoint(attempt);
    }

    function ownedMutation(operation, matches) {
      for (const subscriber of subscribers) subscriber();
      try { return operation(); }
      finally { for (const subscriber of subscribers) subscriber(matches); }
    }

    const styleMutation = (element, operation) => ownedMutation(operation,
      (record) => record.type === 'attributes' && record.target === element && record.attributeName === 'style');
    const nodeMutation = (node, operation) => ownedMutation(operation,
      (record) => record.type === 'childList'
        && [...record.addedNodes, ...record.removedNodes].length === 1
        && [...record.addedNodes, ...record.removedNodes][0] === node);

    function installProperty(element, property, value, policy = false, pinned) {
      checkpoint();
      if (properties.get(element)?.has(property)) return;
      const { style } = element;
      const previous = {
        present: Array.from({ length: style.length }, (_, index) => style.item(index)).includes(property),
        value: style.getPropertyValue(property),
        priority: style.getPropertyPriority(property),
      };
      styleMutation(element, () => style.setProperty(property, value, 'important'));
      // Journal immediately after each successful mutation, before any further
      // page access can throw or cause reentrant cancellation.
      const entry = { element, style, property, previous, policy, value, priority: 'important', pinned, shown: false };
      journal.push(entry);
      if (!properties.has(element)) properties.set(element, new Set());
      properties.get(element).add(property);
      entry.value = style.getPropertyValue(property);
      entry.priority = style.getPropertyPriority(property);
    }

    function setShown(entry, shown) {
      checkpoint();
      const { element, style, property, previous } = entry;
      styleMutation(element, () => {
        if (!shown) style.setProperty(property, 'hidden', 'important');
        else if (previous.present) style.setProperty(property, previous.value, previous.priority);
        else style.removeProperty(property);
      });
      // Journal the expected values before the read-back, which can throw.
      entry.shown = shown;
      entry.value = shown ? previous.value : 'hidden';
      entry.priority = shown ? previous.priority : 'important';
      entry.value = style.getPropertyValue(property);
      entry.priority = style.getPropertyPriority(property);
    }

    const hideShown = () => { for (const entry of journal) if (entry.shown) setShown(entry, false); };

    // Measured with the page at scroll 0,0. Fixed and absolute boxes in the top half
    // and sticky boxes that are not bottom-anchored belong to the first screen.
    function atPageTop({ element, pinned }) {
      const rect = element.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return false;
      if (pinned !== 'sticky') {
        return rect.top >= -0.5 && rect.bottom <= window.innerHeight / 2 && rect.right > 0 && rect.left < window.innerWidth;
      }
      const style = window.getComputedStyle(element);
      return rect.bottom > 0.5 && rect.top < window.innerHeight - 0.5 && rect.right > 0.5
        && rect.left < window.innerWidth - 0.5 && !(style.top === 'auto' && style.bottom !== 'auto');
    }

    function besidePanel({ element, pinned }) {
      const panel = livePanel();
      if (!panel || pinned !== 'fixed') return false;
      const rect = element.getBoundingClientRect();
      const box = panelBox(panel);
      return rect.width > 0 && rect.height > 0
        && rect.right > 0 && rect.left < window.innerWidth && rect.bottom > 0 && rect.top < window.innerHeight
        && !(rect.left < box.left + box.width && rect.right > box.left
          && rect.top < box.top + box.height && rect.bottom > box.top);
    }

    // An absolutely positioned box over the panel that does not scroll with it would repeat in every strip.
    function floatsOverPanel(element) {
      const panel = livePanel();
      if (!panel || (panel.contains(element) && panel.contains(containingBlock(element)))) return false;
      const rect = element.getBoundingClientRect();
      const box = panelBox(panel);
      return Math.min(rect.right, box.left + box.width) - Math.max(rect.left, box.left) > 1
        && Math.min(rect.bottom, box.top + box.height) - Math.max(rect.top, box.top) > 1;
    }

    const revealable = (entry) => surface === 'screen' || atPageTop(entry) || besidePanel(entry);

    // A position may shrink with the live scroll range and round to half a device pixel.
    function misplaced(actual, original, live, limit) {
      const expected = live < limit ? Math.min(original, live) : original;
      return !Number.isFinite(actual) || !Number.isFinite(expected)
        || Math.abs(actual - expected) > 0.5 / (window.devicePixelRatio || 1) + 1e-7;
    }

    function restoreSync() {
      if (closed) return result;
      // Fence all pending callbacks before the first inverse action, including
      // pagehide/BFCache where neither promises nor animation frames may run.
      closed = true;
      const conflicts = [];
      const failures = [];
      const record = (list, identifier) => { if (!list.includes(identifier)) list.push(identifier); };
      const inverse = (entry) => {
        try {
          if (entry.node) {
            nodeMutation(entry.node, () => entry.node.remove());
          } else if (entry.style.getPropertyValue(entry.property) !== entry.value
            || entry.style.getPropertyPriority(entry.property) !== entry.priority) {
            record(conflicts, entry.property);
          } else if (entry.previous.present) {
            styleMutation(entry.element, () => entry.style.setProperty(entry.property, entry.previous.value, entry.previous.priority));
          } else {
            styleMutation(entry.element, () => entry.style.removeProperty(entry.property));
          }
        } catch {
          record(failures, entry.property || 'owned-style');
        }
      };
      for (const entry of [...journal].reverse()) if (!entry.policy) inverse(entry);
      try {
        window.scrollTo({ ...originalPosition, behavior: 'instant' });
        const live = liveScrollLimits();
        for (const [axis, actual] of [['left', window.scrollX], ['top', window.scrollY]]) {
          if (misplaced(actual, originalPosition[axis], live[axis], originalLimits[axis])) record(failures, 'scroll-position');
        }
      } catch {
        record(failures, 'scroll-position');
      }
      if (adopted?.element.isConnected) {
        try {
          const { element, top, limit } = adopted;
          element.scrollTo({ top, behavior: 'instant' });
          if (misplaced(element.scrollTop, top, panelRange(element), limit)) record(failures, 'scroll-position');
        } catch {
          record(failures, 'scroll-position');
        }
      }
      // Coordinates are restored with smooth scrolling and snapping still
      // suppressed. Newer page-owned declarations survive the comparison.
      for (const entry of [...journal].reverse()) if (entry.policy) inverse(entry);
      try {
        window.removeEventListener('pagehide', restoreSync);
      } catch {
        record(failures, 'pagehide-listener');
      }
      result = Object.freeze({ ok: failures.length === 0,
        conflicts: Object.freeze(conflicts), failures: Object.freeze(failures) });
      return result;
    }

    window.addEventListener('pagehide', restoreSync);

    const transaction = Object.freeze({
      // Must run before the first prepare(), because prepare() keeps pinned ancestors of an adopted panel visible.
      // 'panel': the one element that scrolls the content is measured and scrolled in place of the root.
      // 'screen': that content cannot be stitched, so the capture is the visible screen and nothing scrolls.
      async adoptPanel() {
        checkpoint();
        if (surface) return surface;
        const found = innerScrollers();
        surface = !found.length ? 'none' : found.length === 1 && stitchable(found[0]) ? 'panel' : 'screen';
        if (surface === 'panel') {
          const [element] = found;
          adopted = { element, top: element.scrollTop, limit: panelRange(element) };
          installProperty(element, 'scroll-behavior', 'auto', true);
          installProperty(element, 'scroll-snap-type', 'none', true);
          installProperty(element, 'overflow-anchor', 'none', true);
          installProperty(element, 'scrollbar-width', 'none');
        }
        return surface;
      },
      async releasePanel() {
        checkpoint();
        verifyPreparation();
        if (surface === 'panel') {
          surface = 'screen';
          adopted.element.scrollTo({ top: adopted.top, behavior: 'instant' });
        }
        return surface;
      },
      async prepare() {
        const attempt = ctx.attempt;
        checkpoint(attempt);
        verifyPreparation();
        hideShown();
        if (!prepared) {
          prepared = true;
          const targets = new Set([document.documentElement, document.body, document.scrollingElement].filter(Boolean));
          for (const element of targets) {
            installProperty(element, 'scroll-behavior', 'auto', true);
            installProperty(element, 'scroll-snap-type', 'none', true);
            installProperty(element, 'overflow-anchor', 'none', true);
          }
          const style = document.createElement('style');
          style.textContent = `
            html::-webkit-scrollbar, body::-webkit-scrollbar { display: none !important; }
            *, *::before, *::after {
              animation-play-state: paused !important;
              transition: none !important;
              caret-color: transparent !important;
            }
          `;
          checkpoint();
          nodeMutation(style, () => (document.head || document.documentElement).append(style));
          const entry = { node: style };
          journal.push(entry);
          entry.text = style.textContent; entry.sheet = style.sheet;
          entry.rules = rules(style); entry.media = style.media;
          entry.sheetMedia = style.sheet?.media?.mediaText;
        }
        for (const element of document.querySelectorAll('*')) {
          checkpoint();
          const position = window.getComputedStyle(element).position;
          const pinned = position === 'fixed' || position === 'sticky' || (position === 'absolute' && floatsOverPanel(element));
          // Hiding a pinned ancestor of the panel would hide the content, also once the panel is released.
          if (pinned && !(adopted && element.contains(adopted.element))) installProperty(element, 'visibility', 'hidden', false, position);
        }
        await waitForPaint();
        checkpoint(attempt);
        verifyPreparation();
      },
      async reveal() {
        const attempt = ctx.attempt;
        checkpoint(attempt);
        verifyPreparation();
        let revealed = 0;
        for (const entry of journal) {
          if (!entry.pinned || entry.shown || !revealable(entry)) continue;
          setShown(entry, true);
          revealed++;
        }
        await waitForPaint();
        checkpoint(attempt);
        verifyPreparation();
        return revealed;
      },
      async conceal() {
        const attempt = ctx.attempt;
        checkpoint(attempt);
        verifyPreparation();
        hideShown();
        await waitForPaint();
        checkpoint(attempt);
        verifyPreparation();
      },
      async scrollTo(x, y) {
        const attempt = ctx.attempt;
        checkpoint(attempt);
        verifyPreparation();
        if (surface === 'panel') {
          const { element } = adopted;
          element.scrollTo({ top: y, behavior: 'instant' });
          // A panel that lays out in reverse scrolls below zero and never reaches a planned position.
          if (Math.abs(element.scrollTop - Math.min(y, panelRange(element))) > 1) throw codedError('layout-unstable');
        } else if (surface !== 'screen') window.scrollTo({ left: x, top: y, behavior: 'instant' });
        await waitForPaint();
        checkpoint(attempt);
        verifyPreparation();
      },
      async restore() { return restoreSync(); },
      restoreSync,
    });
    // What the observer measures. A panel that has stopped being stitchable can no longer be measured as one.
    function measuredSurface() {
      const panel = livePanel();
      if (panel && !stitchable(panel)) throw codedError('layout-unstable');
      return { surface: surface ?? 'none', panel };
    }
    transactions.set(transaction, { checkpoint, subscribers, verifyPreparation, surface: measuredSurface });
    return transaction;
  }

  function getPageBackgroundColor() {
    const { body, documentElement } = document;
    const candidates = [body, documentElement].filter(Boolean);

    for (const element of candidates) {
      const color = window.getComputedStyle(element).backgroundColor;
      if (color && color !== 'transparent' && !/rgba?\(0,\s*0,\s*0,\s*0\)/i.test(color)) {
        return color;
      }
    }

    return '#ffffff';
  }

  Longform.page = Object.freeze({
    measure: () => getPageMetrics(),
    innerScrollers,
    backgroundColor: getPageBackgroundColor,
    beginTransaction,
    observeLayout,
    sampleDelayMs,
    stableSamplesRequired,
  });
})();
