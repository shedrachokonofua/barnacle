/*! barnacle.js: page feedback collector. Sticks to any site. Draw boxes, arrows and notes on any page,
 *  then send them with the DOM, console, errors, network and framework context.
 *  No dependencies (screenshots lazy-load html2canvas from next to this file).
 *
 *  <script src="https://barnacle.pop.home.shdr.ch/barnacle.js" defer></script>
 *  Load it early (in <head>) to capture console and network from page start.
 */
(() => {
  'use strict';
  if (window.Barnacle && window.Barnacle.version) return;

  const VERSION = '0.1.0';
  const script = document.currentScript;
  const scriptURL = script && script.src ? new URL(script.src, location.href) : null;
  const BASE = scriptURL ? scriptURL.href.replace(/[^/]*([?#].*)?$/, '') : '';
  const ds = (script && script.dataset) || {};
  const nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  const DRAFT_KEY = 'barnacle:draft';
  const BAR_KEY = 'barnacle:bar';

  // ---------------------------------------------------------------- config
  const cfg = {
    destinations: null,        // [{type:'pop'|'webhook'|'function'|'download'|'clipboard', ...}] or functions
    hotkey: 'alt+shift+f',
    launcher: true,
    screenshot: 'dom',         // 'dom' (html2canvas) | 'tab' (getDisplayMedia, pixel exact) | 'off'
    html2canvasUrl: BASE + 'vendor/html2canvas.min.js',
    domSnapshot: true,
    captureConsole: true,
    captureNetwork: true,
    captureFailedBodies: true,
    storage: 'keys',           // 'keys' | 'values' | 'off'
    redact: 'input[type=password],input[autocomplete^="cc-"],[data-barnacle-redact]',
    redactParams: /token|key|secret|pass|auth|session|sig|jwt|code/i,
    maxEntries: 200,
    meta: null,                // object or () => object, merged into report.meta
    user: null,                // object or () => object
    onSend: null,              // (report) => void, after delivery
  };
  if (ds.hotkey) cfg.hotkey = ds.hotkey;
  if (ds.screenshot) cfg.screenshot = ds.screenshot;
  if (ds.launcher === 'false') cfg.launcher = false;
  const attrDests = [];
  if (ds.pop) attrDests.push({ type: 'pop', url: ds.pop });
  if (ds.webhook) attrDests.push({ type: 'webhook', url: ds.webhook });
  if ('download' in ds) attrDests.push({ type: 'download' });
  if ('clipboard' in ds) attrDests.push({ type: 'clipboard' });
  if (attrDests.length) cfg.destinations = attrDests;
  if (window.BarnacleConfig) Object.assign(cfg, window.BarnacleConfig);

  // ---------------------------------------------------------------- utils
  const ts = () => new Date().toISOString();
  const trunc = (s, n) => (s == null ? s : (s = String(s)).length > n ? s.slice(0, n) + `… [+${s.length - n}]` : s);
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
  const push = (arr, item) => { arr.push(item); if (arr.length > cfg.maxEntries) arr.shift(); };
  const val = (v) => (typeof v === 'function' ? v() : v);
  const currentUrl = () => location.origin + location.pathname + location.search;

  function redactUrl(u) {
    try {
      const url = new URL(u, location.href);
      for (const k of [...url.searchParams.keys()]) if (cfg.redactParams.test(k)) url.searchParams.set(k, '[redacted]');
      return trunc(url.href, 500);
    } catch { return trunc(String(u), 500); }
  }

  function fmt(v, d = 0, seen = new WeakSet()) {
    const t = typeof v;
    if (v == null || t === 'number' || t === 'boolean' || t === 'symbol' || t === 'bigint') return String(v);
    if (t === 'string') return trunc(v, 2000);
    if (t === 'function') return `ƒ ${v.name || 'anonymous'}()`;
    if (v instanceof Error) return `${v.name}: ${v.message}${v.stack ? '\n' + trunc(v.stack, 1500) : ''}`;
    if (typeof Element !== 'undefined' && v instanceof Element) return `<${cssPath(v)}>`;
    if (seen.has(v)) return '[Circular]';
    if (d > 2) return Array.isArray(v) ? `[Array(${v.length})]` : '[Object]';
    seen.add(v);
    try {
      if (Array.isArray(v)) return '[' + v.slice(0, 20).map((x) => fmt(x, d + 1, seen)).join(', ') + (v.length > 20 ? ', …' : '') + ']';
      const keys = Object.keys(v);
      const name = v.constructor && v.constructor !== Object && v.constructor.name ? v.constructor.name + ' ' : '';
      return name + '{' + keys.slice(0, 20).map((k) => `${k}: ${fmt(v[k], d + 1, seen)}`).join(', ') + (keys.length > 20 ? ', …' : '') + '}';
    } catch { return '[Unserializable]'; }
  }

  // ---------------------------------------------------------------- instrumentation (runs at load)
  const buf = { console: [], errors: [], network: [], breadcrumbs: [], vitals: {} };
  let host = null; // our shadow host, set by ui()
  const isOurs = (e) => host && e.composedPath && e.composedPath().includes(host);

  ['log', 'info', 'warn', 'error', 'debug'].forEach((level) => {
    const orig = console[level];
    if (typeof orig !== 'function') return;
    let inside = false;
    console[level] = function (...args) {
      if (cfg.captureConsole && !inside) {
        inside = true;
        try { push(buf.console, { t: ts(), level, message: trunc(args.map((a) => fmt(a)).join(' '), 4000) }); } catch {}
        inside = false;
      }
      return orig.apply(this, args);
    };
  });

  addEventListener('error', (e) => {
    const el = e.target;
    if (el && el !== window && el instanceof Element) {
      push(buf.errors, { t: ts(), type: 'resource', tag: el.localName, url: redactUrl(el.src || el.href || ''), selector: cssPath(el) });
      return;
    }
    push(buf.errors, { t: ts(), type: 'error', message: e.message, source: e.filename, line: e.lineno, col: e.colno, stack: trunc(e.error && e.error.stack, 3000) });
  }, true);
  addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    push(buf.errors, { t: ts(), type: 'unhandledrejection', message: trunc(r && r.message ? r.message : fmt(r), 2000), stack: trunc(r && r.stack, 3000) });
  });

  if (nativeFetch) {
    window.fetch = function (input, init) {
      if (!cfg.captureNetwork) return nativeFetch(input, init);
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      const url = typeof input === 'string' ? input : (input && input.url) || String(input);
      const e = { t: ts(), type: 'fetch', method, url: redactUrl(url) };
      const start = performance.now();
      push(buf.network, e);
      return nativeFetch(input, init).then((res) => {
        e.status = res.status; e.ok = res.ok; e.duration = Math.round(performance.now() - start);
        if (!res.ok && cfg.captureFailedBodies) res.clone().text().then((t) => { e.body = trunc(t, 2000); }).catch(() => {});
        return res;
      }, (err) => {
        e.error = String(err && err.message ? err.message : err); e.duration = Math.round(performance.now() - start);
        throw err;
      });
    };
  }
  if (window.XMLHttpRequest) {
    const XP = XMLHttpRequest.prototype, open = XP.open, send = XP.send;
    XP.open = function (m, u) { this.__barnacle = { type: 'xhr', method: String(m).toUpperCase(), url: redactUrl(String(u)) }; return open.apply(this, arguments); };
    XP.send = function () {
      const e = this.__barnacle;
      if (e && cfg.captureNetwork) {
        e.t = ts(); const start = performance.now(); push(buf.network, e);
        this.addEventListener('loadend', () => {
          e.status = this.status; e.ok = this.status >= 200 && this.status < 400; e.duration = Math.round(performance.now() - start);
          if (this.status === 0) e.error = 'network error or aborted';
          else if (!e.ok && cfg.captureFailedBodies && (this.responseType === '' || this.responseType === 'text')) e.body = trunc(this.responseText, 2000);
        });
      }
      return send.apply(this, arguments);
    };
  }

  document.addEventListener('click', (e) => {
    if (isOurs(e) || !(e.target instanceof Element)) return;
    const el = e.target.closest('a,button,input,select,textarea,label,summary,[role],[onclick],[tabindex]') || e.target;
    push(buf.breadcrumbs, { t: ts(), type: 'click', selector: cssPath(el), text: trunc(textOf(el), 80) });
  }, true);
  document.addEventListener('change', (e) => {
    if (isOurs(e) || !(e.target instanceof Element)) return;
    push(buf.breadcrumbs, { t: ts(), type: 'change', selector: cssPath(e.target), name: e.target.name || undefined });
  }, true);
  const onNav = (how) => { push(buf.breadcrumbs, { t: ts(), type: 'navigate', how, url: redactUrl(location.href) }); if (ui.ready) render(); };
  ['pushState', 'replaceState'].forEach((k) => {
    const orig = history[k];
    history[k] = function () { const r = orig.apply(this, arguments); onNav(k); return r; };
  });
  addEventListener('popstate', () => onNav('popstate'));
  addEventListener('hashchange', () => onNav('hashchange'));

  try {
    new PerformanceObserver((l) => { const last = l.getEntries().pop(); if (last) buf.vitals.lcp = Math.round(last.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) buf.vitals.cls = +((buf.vitals.cls || 0) + e.value).toFixed(4); }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { buf.vitals.longTasks = (buf.vitals.longTasks || 0) + l.getEntries().length; }).observe({ type: 'longtask', buffered: true });
  } catch {}

  // ---------------------------------------------------------------- DOM context
  function textOf(el) {
    if (redacted(el)) return '[redacted]';
    return (el.innerText || el.textContent || (el.type === 'password' ? '' : el.value) || '').replace(/\s+/g, ' ').trim();
  }

  function cssPath(el) {
    if (!(el instanceof Element)) return '';
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.localName;
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id) && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + node.id);
        break;
      }
      const tid = ['data-testid', 'data-test', 'data-cy'].find((a) => node.hasAttribute(a));
      if (tid) part += `[${tid}="${CSS.escape(node.getAttribute(tid))}"]`;
      else if (node.parentElement) {
        const sibs = [...node.parentElement.children].filter((c) => c.localName === node.localName);
        if (sibs.length > 1) part += `:nth-of-type(${sibs.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if ((tid || parts.length > 4) && document.querySelectorAll(parts.join(' > ')).length === 1) break;
      const parent = node.parentElement;
      if (!parent && node.getRootNode() instanceof ShadowRoot) { parts.unshift('::shadow'); node = node.getRootNode().host; } else node = parent;
    }
    return parts.join(' > ');
  }

  function xPath(el) {
    const parts = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      let i = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === n.localName) i++;
      parts.unshift(`${n.localName}[${i}]`);
    }
    return '/' + parts.join('/');
  }

  function accName(el) {
    const by = el.getAttribute('aria-labelledby');
    if (by) return trunc(by.split(/\s+/).map((id) => { const x = document.getElementById(id); return x ? textOf(x) : ''; }).join(' '), 120);
    if (el.labels && el.labels[0]) return trunc(textOf(el.labels[0]), 120);
    return trunc(el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder') || textOf(el), 120) || undefined;
  }

  function summarizeProps(p) {
    if (!p || typeof p !== 'object') return undefined;
    const out = {};
    for (const k of Object.keys(p).slice(0, 25)) {
      if (k === 'children') continue;
      const v = p[k], t = typeof v;
      out[k] = v == null || t === 'number' || t === 'boolean' ? v : t === 'string' ? trunc(v, 120) : t === 'function' ? `ƒ ${v.name || ''}` : Array.isArray(v) ? `Array(${v.length})` : v.$$typeof ? '<element>' : '{…}';
    }
    return out;
  }

  function framework(el) {
    const out = {};
    // React (fiber keys on DOM nodes)
    for (let n = el; n && !out.react; n = n.parentElement) {
      const key = Object.keys(n).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!key) continue;
      const components = []; let props, source;
      for (let f = n[key]; f && components.length < 8; f = f.return) {
        const t = f.type;
        if (t && typeof t !== 'string') {
          const name = t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && (t.type.displayName || t.type.name));
          if (name) { components.push(name); if (!props) props = summarizeProps(f.memoizedProps); }
        }
        if (!source && f._debugSource) source = `${f._debugSource.fileName}:${f._debugSource.lineNumber}`;
      }
      out.react = { components, props, source };
    }
    // Vue 3 / Vue 2
    for (let n = el; n && !out.vue; n = n.parentElement) {
      const c = n.__vueParentComponent;
      if (c) {
        const chain = [];
        for (let x = c; x && chain.length < 8; x = x.parent) { const t = x.type || {}; const nm = t.name || t.__name || (t.__file && t.__file.split('/').pop()); if (nm) chain.push(nm); }
        out.vue = { components: chain, file: c.type && c.type.__file, props: summarizeProps(c.props) };
      } else if (n.__vue__) {
        const vm = n.__vue__, o = vm.$options || {};
        out.vue = { components: [o.name || o._componentTag || 'Anonymous'], file: o.__file, props: summarizeProps(vm.$props) };
      }
    }
    // Svelte (dev builds)
    for (let n = el; n && !out.svelte; n = n.parentElement) {
      const m = n.__svelte_meta;
      if (m && m.loc) out.svelte = { file: m.loc.file, line: m.loc.line, column: m.loc.column };
    }
    // Angular (dev mode exposes window.ng)
    if (window.ng && window.ng.getOwningComponent) {
      try { const c = window.ng.getOwningComponent(el); if (c) out.angular = { component: c.constructor.name }; } catch {}
    }
    return Object.keys(out).length ? out : undefined;
  }

  const STYLE_KEYS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'border', 'border-radius', 'opacity', 'visibility', 'overflow', 'z-index', 'transform', 'cursor', 'flex-direction', 'gap', 'justify-content', 'align-items'];

  const redacted = (el) => { try { return el.matches(cfg.redact); } catch { return false; } };

  function scrub(root) {
    const list = root.matches && root.matches(cfg.redact) ? [root] : [];
    list.push(...root.querySelectorAll(cfg.redact));
    for (const n of list) { n.removeAttribute('value'); if (n.localName !== 'input') n.textContent = '[redacted]'; }
  }

  function outer(el, max) {
    let html;
    if (redacted(el) || el.querySelector(cfg.redact)) { const c = el.cloneNode(true); scrub(c); html = c.outerHTML; } else html = el.outerHTML;
    return trunc(html, max);
  }

  function describe(el, full = true) {
    if (!el || !(el instanceof Element)) return undefined;
    const r = el.getBoundingClientRect();
    const d = {
      selector: cssPath(el),
      tag: el.localName,
      name: accName(el),
      text: trunc(textOf(el), full ? 300 : 120) || undefined,
      rect: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
      framework: framework(el),
    };
    if (!full) return d;
    d.xpath = xPath(el);
    d.role = el.getAttribute('role') || undefined;
    d.attributes = {};
    for (const a of el.attributes) if (a.name !== 'style' || a.value.length < 300) d.attributes[a.name] = trunc(a.value, 200);
    if (redacted(el)) delete d.attributes.value;
    const cs = getComputedStyle(el);
    d.styles = {}; for (const k of STYLE_KEYS) d.styles[k] = cs.getPropertyValue(k);
    if ('value' in el && /^(input|textarea|select)$/.test(el.localName)) {
      d.state = { value: redacted(el) ? '[redacted]' : trunc(el.value, 300), disabled: el.disabled, required: el.required, valid: el.validity ? el.validity.valid : undefined, message: el.validationMessage || undefined };
      if (el.type === 'checkbox' || el.type === 'radio') d.state.checked = el.checked;
    }
    if (el.hasAttribute('aria-expanded') || el.hasAttribute('aria-disabled') || el.hasAttribute('aria-invalid')) {
      d.aria = { expanded: el.getAttribute('aria-expanded'), disabled: el.getAttribute('aria-disabled'), invalid: el.getAttribute('aria-invalid') };
    }
    d.ancestors = [];
    for (let p = el.parentElement; p && p !== document.body && d.ancestors.length < 6; p = p.parentElement) {
      d.ancestors.push(p.localName + (p.id ? '#' + p.id : '') + (p.classList.length ? '.' + [...p.classList].slice(0, 3).join('.') : ''));
    }
    d.html = outer(el, 4000);
    return d;
  }

  function withHidden(fn) {
    const prev = host.style.display;
    host.style.display = 'none';
    try { return fn(); } finally { host.style.display = prev; }
  }
  const pointEl = (px, py) => withHidden(() => document.elementFromPoint(px - scrollX, py - scrollY));

  function common(list) {
    let a = list[0];
    while (a && !list.every((x) => a.contains(x))) a = a.parentElement;
    return a;
  }

  function containedIn(root, b) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let n, count = 0;
    while ((n = walker.nextNode()) && count++ < 5000 && out.length < 8) {
      if (out.some((o) => o.contains(n))) continue;
      const r = n.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const x = r.left + scrollX, y = r.top + scrollY;
      if (x >= b.x - 4 && y >= b.y - 4 && x + r.width <= b.x + b.w + 4 && y + r.height <= b.y + b.h + 4) out.push(n);
    }
    return out;
  }

  function targetsFor(a) {
    const g = a.geometry;
    if (a.tool === 'element') return { primary: describe(a._el), container: describe(a._el.parentElement, false) };
    if (a.tool === 'pin') return { primary: describe(pointEl(g.x, g.y)) };
    if (a.tool === 'arrow') return { primary: describe(pointEl(g.x2, g.y2)), from: describe(pointEl(g.x1, g.y1), false) };
    const b = bbox(a);
    const hits = withHidden(() => [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]]
      .map(([fx, fy]) => document.elementFromPoint(b.x + b.w * fx - scrollX, b.y + b.h * fy - scrollY)).filter(Boolean));
    const container = common(hits) || document.body;
    const inside = containedIn(container, b);
    const center = hits[0];
    return {
      primary: describe(inside.length === 1 ? inside[0] : center),
      container: describe(container, false),
      elements: inside.length > 1 ? inside.map((e) => describe(e, false)) : undefined,
    };
  }

  // ---------------------------------------------------------------- state
  const S = { open: false, tool: 'box', color: '#ef4444', annotations: [], notes: '', draft: null, editing: null, panel: false, busy: false, hover: null };
  try { const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); if (d) { S.annotations = d.annotations || []; S.notes = d.notes || ''; } } catch {}
  function save() {
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ annotations: S.annotations.map(({ _el, ...a }) => a), notes: S.notes })); } catch {}
  }

  function bbox(a) {
    const g = a.geometry;
    if (a.tool === 'box' || a.tool === 'element') return { x: g.x, y: g.y, w: g.w, h: g.h };
    if (a.tool === 'pin') return { x: g.x - 60, y: g.y - 40, w: 120, h: 80 };
    const pts = a.tool === 'arrow' ? [[g.x1, g.y1], [g.x2, g.y2]] : g.points;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  function anchor(a) {
    const g = a.geometry;
    if (a.tool === 'box' || a.tool === 'element') return [g.x, g.y];
    if (a.tool === 'pin') return [g.x, g.y];
    if (a.tool === 'arrow') return [g.x1, g.y1];
    return g.points[0];
  }

  function addAnnotation(tool, geometry, el) {
    const a = { id: uid(), tool, kind: 'bug', color: S.color, comment: '', url: currentUrl(), title: document.title, t: ts(), geometry, scroll: { x: Math.round(scrollX), y: Math.round(scrollY) }, viewport: { w: innerWidth, h: innerHeight } };
    if (el) a._el = el;
    try { a.targets = targetsFor(a); } catch (e) { a.targets = { error: String(e) }; }
    delete a._el;
    S.annotations.push(a);
    S.editing = { id: a.id, fresh: true };
    save(); render();
    const ta = ui.root.querySelector('.pop textarea');
    if (ta) ta.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- UI
  const ICONS = {
    browse: '<path d="M5 3l14 8-6 2-3 6z"/>',
    element: '<rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 3"/><path d="M12 9v6M9 12h6"/>',
    box: '<rect x="4" y="5" width="16" height="14" rx="2"/>',
    arrow: '<path d="M5 19L19 5M10 5h9v9"/>',
    pen: '<path d="M4 20c4-1 5-6 8-9s6-5 8-7"/>',
    pin: '<path d="M12 21s-6-6.2-6-11a6 6 0 1112 0c0 4.8-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    chat: '<path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z"/>',
  };
  const icon = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>`;
  const TOOLS = [['browse', 'Browse (V)', 'v'], ['element', 'Pick element (E)', 'e'], ['box', 'Box (B)', 'b'], ['arrow', 'Arrow (A)', 'a'], ['pen', 'Draw (P)', 'p'], ['pin', 'Comment pin (N)', 'n']];
  const COLORS = ['#ef4444', '#f59e0b', '#3b82f6', '#22c55e'];
  const KINDS = [['bug', 'Bug'], ['change', 'Change'], ['question', 'Question']];

  const CSS_TEXT = `
:host{all:initial}
*{box-sizing:border-box;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.layer{position:absolute;left:0;top:0;width:0;height:0;pointer-events:none}
svg.shapes{position:absolute;left:0;top:0;overflow:visible;width:1px;height:1px}
.mk{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;color:#fff;font:600 12px/22px ui-sans-serif,system-ui;text-align:center;pointer-events:auto;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.35);border:2px solid #fff}
.mk:hover{transform:scale(1.12)}
.capture{position:fixed;inset:0;cursor:crosshair;pointer-events:auto;display:none}
.hover{position:fixed;pointer-events:none;border:2px solid #3b82f6;background:rgba(59,130,246,.12);border-radius:3px;display:none}
.hover span{position:absolute;left:-2px;top:-22px;background:#3b82f6;color:#fff;font:500 11px/18px ui-monospace,monospace;padding:0 6px;border-radius:3px;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis}
.ui{position:fixed;pointer-events:auto;color:#e5e7eb;background:#111827;border:1px solid #374151;box-shadow:0 10px 30px rgba(0,0,0,.35);border-radius:12px;font-size:13px}
.bar{left:50%;bottom:18px;transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:5px}
.bar button,.ib{all:unset;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;min-width:32px;padding:0 7px;border-radius:8px;cursor:pointer;color:#d1d5db}
.bar button:hover,.ib:hover{background:#1f2937;color:#fff}
.bar button.on{background:#374151;color:#fff}
.bar svg,.ib svg,.launch svg{width:17px;height:17px}
.grip{width:16px;height:32px;display:flex;align-items:center;justify-content:center;color:#6b7280;cursor:grab;touch-action:none;border-radius:6px}
.grip:hover{color:#d1d5db;background:#1f2937}
.grip.drag{cursor:grabbing}
.grip svg{width:10px;height:16px}
.sep{width:1px;height:20px;background:#374151;margin:0 4px}
.dot{width:14px!important;min-width:14px!important;height:14px!important;padding:0!important;border-radius:50%!important;margin:0 3px;box-shadow:0 0 0 2px #111827}
.dot.on{box-shadow:0 0 0 2px #111827,0 0 0 4px #9ca3af}
.bar.v{flex-direction:column;align-items:stretch;max-height:calc(100vh - 8px);overflow-y:auto;scrollbar-width:none}
.bar.v button{flex-direction:column;gap:1px;height:auto;min-height:30px;padding:0}
.bar.v button:has(.cnt){padding:4px 0}
.bar.v .dot{align-self:center;margin:4px 0;min-height:14px!important}
.bar.v .sep{width:20px;height:1px;margin:4px auto}
.bar.v .grip{width:auto;height:16px}
.bar.v .grip svg{transform:rotate(90deg)}
.bar.v .t{display:none}
.bar.v .cnt{font-size:10px;line-height:14px;padding:0 5px}
.bar.v .primary{padding:0!important;min-height:32px}
.bar.snap{outline:2px solid #3b82f6;outline-offset:2px}
.cnt{font:600 11px/16px ui-sans-serif,system-ui,-apple-system,sans-serif;background:#374151;border-radius:8px;padding:0 6px}
.primary{background:#2563eb!important;color:#fff!important;padding:0 12px!important;font-weight:600}
.primary:hover{background:#1d4ed8!important}
.primary[disabled]{opacity:.5;cursor:default}
.launch{right:18px;bottom:18px;display:flex;align-items:center;gap:6px;padding:9px 13px;cursor:pointer;font-weight:600;border-radius:999px}
.launch:hover{background:#1f2937}
.pop{position:absolute;width:300px;padding:10px;pointer-events:auto;color:#e5e7eb;background:#111827;border:1px solid #374151;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.4);font-size:13px}
textarea{width:100%;min-height:70px;resize:vertical;background:#0b1220;color:#f3f4f6;border:1px solid #374151;border-radius:8px;padding:8px;font-size:13px;outline:none}
textarea:focus{border-color:#3b82f6}
.chips{display:flex;gap:4px;margin-bottom:8px}
.chip{all:unset;cursor:pointer;font-size:12px;padding:2px 9px;border-radius:999px;border:1px solid #374151;color:#9ca3af}
.chip.on{background:#e5e7eb;color:#111827;border-color:#e5e7eb}
.tgt{margin-top:6px;color:#9ca3af;font:11px/1.4 ui-monospace,SFMono-Regular,monospace;word-break:break-all;max-height:3em;overflow:hidden}
.row{display:flex;justify-content:space-between;align-items:center;margin-top:8px;gap:6px}
.btn{all:unset;cursor:pointer;padding:5px 11px;border-radius:7px;font-size:12px;font-weight:600;background:#374151;color:#f9fafb}
.btn:hover{background:#4b5563}
.btn.blue{background:#2563eb}.btn.blue:hover{background:#1d4ed8}
.btn.ghost{background:none;color:#f87171}
.hint{color:#6b7280;font-size:11px}
.panel{right:18px;top:18px;bottom:76px;width:340px;display:flex;flex-direction:column;overflow:hidden}
.panel header{display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-bottom:1px solid #1f2937;font-weight:600}
.panel .body{flex:1;overflow:auto;padding:10px 14px}
.panel footer{padding:10px 14px;border-top:1px solid #1f2937}
.item{display:flex;gap:10px;padding:8px;border-radius:8px;cursor:pointer;margin:0 -8px}
.item:hover{background:#1f2937}
.item .n{flex:none;width:20px;height:20px;border-radius:50%;color:#fff;font:600 11px/20px ui-sans-serif,system-ui,-apple-system,sans-serif;text-align:center}
.item .c{flex:1;min-width:0}
.item .k{font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:.04em}
.item .m{white-space:pre-wrap;word-break:break-word}
.item .other{color:#fbbf24;font-size:11px}
.lbl{font-size:11px;color:#9ca3af;margin:4px 0}
.status{font-size:12px;margin-top:8px;color:#9ca3af;white-space:pre-wrap}
.status.err{color:#f87171}.status.ok{color:#4ade80}
.toast{position:fixed;left:50%;bottom:70px;transform:translateX(-50%);padding:8px 14px;pointer-events:none}
`;

  const ui = { ready: false };
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
    return el;
  }
  const svgEl = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) el.setAttribute(k, attrs[k]); return el; };

  function mount() {
    if (ui.ready) return;
    host = document.createElement('barnacle-feedback');
    host.setAttribute('style', 'all:initial;position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;display:block');
    const root = host.attachShadow({ mode: 'open' });
    // Constructable stylesheets aren't subject to CSP style-src, so the toolbar works on strict pages.
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS_TEXT); root.adoptedStyleSheets = [sheet]; }
    catch { root.append(h('style', {}, CSS_TEXT)); }
    ui.root = root;
    ui.layer = h('div', { class: 'layer' });
    ui.capture = h('div', { class: 'capture' });
    ui.hover = h('div', { class: 'hover' }, h('span'));
    ui.chrome = h('div');
    root.append(ui.capture, ui.layer, ui.hover, ui.chrome);
    // Keep our clicks and keys away from the page's own handlers.
    for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup', 'keypress', 'input', 'focusin', 'focusout', 'wheel', 'touchstart'])
      host.addEventListener(t, (e) => e.stopPropagation(), t === 'wheel' || t === 'touchstart' ? { passive: true } : undefined);
    document.documentElement.append(host);
    ui.capture.addEventListener('pointerdown', drawStart);
    ui.capture.addEventListener('pointermove', drawMove);
    ui.capture.addEventListener('pointerup', drawEnd);
    ui.capture.addEventListener('pointercancel', () => { S.draft = null; render(); });
    ui.ready = true;
    render();
  }

  // ----- drawing
  const pagePt = (e) => [Math.round(e.clientX + scrollX), Math.round(e.clientY + scrollY)];
  function drawStart(e) {
    if (e.button !== 0) return;
    ui.capture.setPointerCapture(e.pointerId);
    const [x, y] = pagePt(e);
    if (S.editing) closeEditor();
    S.draft = { tool: S.tool, x0: x, y0: y, x, y, points: [[x, y]] };
    render();
  }
  function drawMove(e) {
    if (!S.draft) return;
    const [x, y] = pagePt(e);
    const d = S.draft; d.x = x; d.y = y;
    if (d.tool === 'pen') { const l = d.points[d.points.length - 1]; if (Math.hypot(x - l[0], y - l[1]) > 2) d.points.push([x, y]); }
    renderShapes();
  }
  function drawEnd() {
    const d = S.draft; S.draft = null;
    if (!d) return;
    const dist = Math.hypot(d.x - d.x0, d.y - d.y0);
    if (d.tool === 'pin' || dist < 6) { if (d.tool === 'pin' || d.tool === 'box') addAnnotation('pin', { x: d.x0, y: d.y0 }); else render(); return; }
    if (d.tool === 'box') addAnnotation('box', { x: Math.min(d.x0, d.x), y: Math.min(d.y0, d.y), w: Math.abs(d.x - d.x0), h: Math.abs(d.y - d.y0) });
    else if (d.tool === 'arrow') addAnnotation('arrow', { x1: d.x0, y1: d.y0, x2: d.x, y2: d.y });
    else if (d.tool === 'pen') addAnnotation('pen', { points: d.points });
  }

  // ----- element picking (capture-phase listeners on window)
  function pickTarget(e) {
    if (S.hover && S.hover.x === e.clientX && S.hover.y === e.clientY && S.hover.el) return S.hover.el;
    const el = withHidden(() => document.elementFromPoint(e.clientX, e.clientY));
    return el && el !== document.documentElement ? el : null;
  }
  function showHover(el) {
    if (!el) { ui.hover.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(ui.hover.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
    const fw = framework(el); const comp = fw && ((fw.react && fw.react.components[0]) || (fw.vue && fw.vue.components[0]));
    ui.hover.firstChild.textContent = (comp ? `<${comp}> ` : '') + cssPath(el).split(' > ').slice(-2).join(' > ') + `  ${Math.round(r.width)}×${Math.round(r.height)}`;
  }
  const picking = () => S.open && S.tool === 'element' && !S.busy;
  addEventListener('pointermove', (e) => {
    if (!picking() || isOurs(e)) return;
    const el = withHidden(() => document.elementFromPoint(e.clientX, e.clientY));
    if (!S.hover || S.hover.base !== el) S.hover = { base: el, el, x: e.clientX, y: e.clientY };
    S.hover.x = e.clientX; S.hover.y = e.clientY;
    showHover(S.hover.el);
  }, true);
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'touchstart', 'contextmenu']) {
    addEventListener(t, (e) => { if (picking() && !isOurs(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, { capture: true, passive: false });
  }
  addEventListener('click', (e) => {
    if (!picking() || isOurs(e)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const el = pickTarget(e);
    if (!el) return;
    const r = el.getBoundingClientRect();
    ui.hover.style.display = 'none';
    addAnnotation('element', { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }, el);
  }, true);

  // ----- keyboard
  function parseHotkey(s) {
    const p = s.toLowerCase().split('+'); const key = p.pop();
    return { alt: p.includes('alt'), shift: p.includes('shift'), ctrl: p.includes('ctrl'), meta: p.includes('meta') || p.includes('cmd'), code: /^[a-z]$/.test(key) ? 'Key' + key.toUpperCase() : /^\d$/.test(key) ? 'Digit' + key : key };
  }
  addEventListener('keydown', (e) => {
    const hk = parseHotkey(cfg.hotkey);
    if (e.code === hk.code && e.altKey === hk.alt && e.shiftKey === hk.shift && e.ctrlKey === hk.ctrl && e.metaKey === hk.meta) { e.preventDefault(); api.toggle(); return; }
    if (!S.open || isOurs(e)) return;
    const tgt = e.target;
    if (tgt && (tgt.isContentEditable || /^(input|textarea|select)$/i.test(tgt.localName))) return;
    if (picking() && S.hover && S.hover.el && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (e.key === 'ArrowUp' && S.hover.el.parentElement && S.hover.el.parentElement !== document.documentElement) S.hover.el = S.hover.el.parentElement;
      if (e.key === 'ArrowDown' && S.hover.base !== S.hover.el) { let c = S.hover.base; while (c.parentElement !== S.hover.el) c = c.parentElement; S.hover.el = c; }
      showHover(S.hover.el);
      return;
    }
    if (e.key === 'Escape') { if (S.editing) closeEditor(); else if (S.tool !== 'browse') setTool('browse'); else api.close(); e.preventDefault(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = TOOLS.find((x) => x[2] === e.key.toLowerCase());
    if (t) { e.preventDefault(); setTool(t[0]); }
  }, true);

  function setTool(t) { S.tool = t; S.hover = null; ui.hover.style.display = 'none'; render(); }
  function undo() { const a = S.annotations.filter((x) => x.url === currentUrl()).pop(); if (a) remove(a.id); }
  function remove(id) { S.annotations = S.annotations.filter((a) => a.id !== id); if (S.editing && S.editing.id === id) S.editing = null; save(); render(); }
  function closeEditor(cancel) {
    const ed = S.editing; S.editing = null;
    if (ed) { const a = S.annotations.find((x) => x.id === ed.id); if (a && (ed.fresh || ed.wasFresh) && cancel && !a.comment) return remove(a.id); }
    render();
  }

  // ----- render
  function render() {
    if (!ui.ready) return;
    ui.capture.style.display = S.open && !S.busy && ['box', 'arrow', 'pen', 'pin'].includes(S.tool) ? 'block' : 'none';
    ui.capture.style.cursor = S.tool === 'pin' ? 'copy' : 'crosshair';
    if (!picking()) ui.hover.style.display = 'none';
    renderShapes();
    renderChrome();
  }

  function shapeNodes(a, g, color, scale = 1) {
    const out = [];
    const sw = 3 * scale;
    if (a.tool === 'box' || a.tool === 'element') {
      out.push(svgEl('rect', { x: g.x, y: g.y, width: g.w, height: g.h, rx: 4, fill: color, 'fill-opacity': 0.08, stroke: color, 'stroke-width': sw, 'stroke-dasharray': a.tool === 'element' ? '6 4' : '' }));
    } else if (a.tool === 'arrow') {
      const ang = Math.atan2(g.y2 - g.y1, g.x2 - g.x1), L = 14;
      const p = (s) => [g.x2 - L * Math.cos(ang + s), g.y2 - L * Math.sin(ang + s)];
      const [a1, a2] = [p(0.45), p(-0.45)];
      out.push(svgEl('line', { x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, stroke: color, 'stroke-width': sw, 'stroke-linecap': 'round' }));
      out.push(svgEl('polygon', { points: `${g.x2},${g.y2} ${a1} ${a2}`, fill: color, stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    } else if (a.tool === 'pen') {
      out.push(svgEl('polyline', { points: g.points.map((p) => p.join(',')).join(' '), fill: 'none', stroke: color, 'stroke-width': sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    }
    return out;
  }

  function renderShapes() {
    const layer = ui.layer;
    layer.textContent = '';
    if (!S.open) return;
    const svg = svgEl('svg', { class: 'shapes' });
    const here = currentUrl();
    S.annotations.forEach((a, i) => {
      if (a.url !== here) return;
      shapeNodes(a, a.geometry, a.color).forEach((n) => svg.append(n));
      const [x, y] = anchor(a);
      layer.append(h('div', { class: 'mk', style: { left: x + 'px', top: y + 'px', background: a.color }, title: a.comment || 'No comment', onclick: () => { S.editing = { id: a.id }; render(); } }, String(i + 1)));
    });
    const d = S.draft;
    if (d) {
      const g = d.tool === 'box' ? { x: Math.min(d.x0, d.x), y: Math.min(d.y0, d.y), w: Math.abs(d.x - d.x0), h: Math.abs(d.y - d.y0) } : d.tool === 'arrow' ? { x1: d.x0, y1: d.y0, x2: d.x, y2: d.y } : { points: d.points };
      if (d.tool !== 'pin') shapeNodes({ tool: d.tool }, g, S.color).forEach((n) => svg.append(n));
    }
    layer.prepend(svg);
    if (S.editing) renderEditor();
  }

  function targetLine(a) {
    const p = a.targets && a.targets.primary;
    if (!p) return '';
    const fw = p.framework, comp = fw && ((fw.react && fw.react.components[0]) || (fw.vue && fw.vue.components[0]) || (fw.angular && fw.angular.component));
    return (comp ? `<${comp}> ` : '') + p.selector;
  }

  function renderEditor() {
    const a = S.annotations.find((x) => x.id === S.editing.id);
    if (!a || a.url !== currentUrl()) return;
    const b = bbox(a);
    const left = Math.max(scrollX + 8, Math.min(b.x, scrollX + innerWidth - 316));
    let top = b.y + b.h + 10;
    if (top + 190 > scrollY + innerHeight) top = Math.max(scrollY + 8, b.y - 200);
    const ta = h('textarea', { placeholder: 'What should change? (⌘/Ctrl+Enter to save)' });
    ta.value = a.comment;
    ta.addEventListener('input', () => { a.comment = ta.value; save(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); closeEditor(); }
      if (e.key === 'Escape') { e.preventDefault(); closeEditor(true); }
    });
    const chips = h('div', { class: 'chips' }, KINDS.map(([k, label]) => h('button', { class: 'chip' + (a.kind === k ? ' on' : ''), onclick: () => { a.kind = k; save(); renderShapes(); } }, label)));
    ui.layer.append(h('div', { class: 'pop', style: { left: left + 'px', top: top + 'px' } },
      chips, ta,
      h('div', { class: 'tgt', title: targetLine(a) }, targetLine(a)),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', onclick: () => remove(a.id) }, 'Delete'),
        h('span', { class: 'hint' }, 'Esc to cancel'),
        h('button', { class: 'btn blue', onclick: () => closeEditor() }, 'Save'))));
    if (S.editing.fresh) { S.editing.fresh = false; S.editing.wasFresh = true; }
  }

  function renderChrome() {
    const c = ui.chrome;
    const focused = ui.root.activeElement;
    const keepNotes = focused && focused.classList && focused.classList.contains('notes');
    if (keepNotes) { c.querySelectorAll(':scope > :not(.panel)').forEach((n) => n.remove()); }
    else c.textContent = '';
    if (!S.open) {
      if (cfg.launcher) c.append(h('div', { class: 'ui launch', title: `Feedback (${cfg.hotkey})`, onclick: () => api.open(), html: icon('chat') + '<span>Feedback</span>' + (S.annotations.length ? ` <span class="cnt">${S.annotations.length}</span>` : '') }));
      return;
    }
    const btn = (k, title, on, onclick, extra = '') => h('button', { class: on ? 'on' : '', title, onclick, html: icon(k) + extra });
    const grip = h('div', { class: 'grip', title: 'Drag to move · double-click to reset', html: '<svg viewBox="0 0 10 16" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>' });
    c.append(h('div', { class: 'ui bar' }, grip,
      TOOLS.map(([k, title]) => btn(k, title, S.tool === k, () => setTool(k))),
      h('span', { class: 'sep' }),
      COLORS.map((col) => h('button', { class: 'dot' + (S.color === col ? ' on' : ''), style: { background: col }, title: 'Color', onclick: () => { S.color = col; render(); } })),
      h('span', { class: 'sep' }),
      btn('undo', 'Undo (⌘Z)', false, undo),
      btn('list', 'Items & send', S.panel, () => { S.panel = !S.panel; render(); }, `<span class="cnt">${S.annotations.length}</span>`),
      h('button', { class: 'primary', disabled: S.busy || (!S.annotations.length && !S.notes.trim()), onclick: () => (S.panel ? api.send() : ((S.panel = true), render())), html: icon('send') + `<span class="t">${S.busy ? 'Sending…' : 'Send'}</span>` }),
      btn('close', 'Close (Esc)', false, () => api.close())));
    dragBar(c.querySelector('.bar'), grip);
    if (S.panel && !keepNotes) c.append(renderPanel());
    placePanel();
    if (ui.toast) c.append(h('div', { class: 'ui toast' }, ui.toast));
  }

  // ----- movable toolbar: {x, y} is the bar's top-left in viewport px; dock 'left'|'right'
  // snaps it to that edge and turns it vertical. Always kept on screen.
  const SNAP = 56, EDGE = 12;
  function barPos() { try { return JSON.parse(localStorage.getItem(BAR_KEY) || 'null'); } catch { return null; } }
  function placeBar(bar, pos) {
    if (!pos) return;
    bar.classList.toggle('v', !!pos.dock);
    const w = bar.offsetWidth, hh = bar.offsetHeight;
    const x = pos.dock === 'left' ? EDGE : pos.dock === 'right' ? innerWidth - w - EDGE : Math.max(4, Math.min(pos.x, innerWidth - w - 4));
    const y = Math.max(4, Math.min(pos.y, innerHeight - hh - 4));
    Object.assign(bar.style, { left: x + 'px', top: y + 'px', bottom: 'auto', transform: 'none' });
  }
  // The panel goes on the side away from the bar and clears it vertically.
  function placePanel() {
    const bar = ui.chrome.querySelector('.bar'), panel = ui.chrome.querySelector('.panel');
    if (!bar || !panel) return;
    const b = bar.getBoundingClientRect(), vertical = bar.classList.contains('v');
    const left = b.left + b.width / 2 > innerWidth / 2;
    const st = { left: left ? '18px' : 'auto', right: left ? 'auto' : '18px', top: '18px', bottom: '18px' };
    if (!vertical) {
      if (b.top > innerHeight / 2) st.bottom = Math.max(18, innerHeight - b.top + 10) + 'px';
      else st.top = Math.max(18, b.bottom + 10) + 'px';
    }
    Object.assign(panel.style, st);
  }
  function dragBar(bar, grip) {
    placeBar(bar, barPos());
    let off = null, dock = null;
    const gripOffset = () => { const g = grip.getBoundingClientRect(), r = bar.getBoundingClientRect(); return { dx: g.left - r.left + g.width / 2, dy: g.top - r.top + g.height / 2 }; };
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const r = bar.getBoundingClientRect();
      off = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      dock = bar.classList.contains('v') ? (r.left < innerWidth / 2 ? 'left' : 'right') : null;
      grip.setPointerCapture(e.pointerId); grip.classList.add('drag');
    });
    grip.addEventListener('pointermove', (e) => {
      if (!off) return;
      const next = e.clientX < SNAP ? 'left' : e.clientX > innerWidth - SNAP ? 'right' : null;
      if (next !== dock) {
        dock = next;
        bar.classList.toggle('v', !!dock);
        off = gripOffset(); // orientation changed size: keep the pointer on the grip
        bar.classList.add('snap'); setTimeout(() => bar.classList.remove('snap'), 180);
      }
      placeBar(bar, { x: e.clientX - off.dx, y: e.clientY - off.dy, dock });
      placePanel();
    });
    const end = () => {
      if (!off) return;
      off = null; grip.classList.remove('drag');
      const r = bar.getBoundingClientRect();
      try { localStorage.setItem(BAR_KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top), dock })); } catch {}
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    grip.addEventListener('dblclick', () => { try { localStorage.removeItem(BAR_KEY); } catch {} renderChrome(); });
  }
  addEventListener('resize', () => { if (ui.ready && S.open) { const bar = ui.chrome.querySelector('.bar'); if (bar) placeBar(bar, barPos()); placePanel(); } });

  function renderPanel() {
    const notes = h('textarea', { class: 'notes', placeholder: 'Overall notes (optional)' });
    notes.value = S.notes;
    notes.addEventListener('input', () => { S.notes = notes.value; save(); renderChrome(); });
    const here = currentUrl();
    const items = S.annotations.map((a, i) => h('div', { class: 'item', onclick: () => {
      if (a.url !== here) { location.href = a.url; return; }
      const b = bbox(a); scrollTo({ top: Math.max(0, b.y - 120), behavior: 'smooth' }); S.editing = { id: a.id }; render();
    } },
      h('div', { class: 'n', style: { background: a.color } }, String(i + 1)),
      h('div', { class: 'c' },
        h('div', { class: 'k' }, `${a.kind} · ${a.tool}`),
        h('div', { class: 'm' }, a.comment || h('i', { style: { color: '#6b7280' } }, 'No comment')),
        h('div', { class: 'tgt' }, targetLine(a)),
        a.url !== here ? h('div', { class: 'other' }, '↗ ' + a.url.replace(location.origin, '')) : null)));
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const counts = `Captured ${plural(buf.errors.length, 'error')} · ${plural(buf.console.filter((x) => x.level === 'error' || x.level === 'warn').length, 'warning')} · ${plural(buf.network.filter((n) => n.ok === false || n.error).length, 'failed request')}`;
    return h('div', { class: 'ui panel' },
      h('header', {}, h('span', {}, `Feedback · ${S.annotations.length}`), h('button', { class: 'ib', title: 'Close panel', onclick: () => { S.panel = false; render(); }, html: icon('close') })),
      h('div', { class: 'body' },
        h('div', { class: 'lbl' }, 'Notes'), notes,
        h('div', { class: 'lbl', style: { marginTop: '12px' } }, 'Annotations'),
        items.length ? items : h('div', { class: 'hint' }, 'Draw on the page with the toolbar: B box, A arrow, P pen, N pin, E pick an element.')),
      h('footer', {},
        h('div', { class: 'hint' }, counts),
        h('div', { class: 'hint' }, 'To: ' + destinations().map(destLabel).join(', ')),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost', onclick: () => { if (confirm('Discard all annotations?')) { S.annotations = []; S.notes = ''; save(); render(); } } }, 'Clear'),
          h('button', { class: 'btn blue', disabled: S.busy, onclick: () => api.send() }, S.busy ? 'Sending…' : 'Send feedback')),
        ui.status ? h('div', { class: 'status ' + (ui.status.cls || '') }, ui.status.text) : null));
  }

  function toast(text, ms = 2500) { ui.toast = text; renderChrome(); clearTimeout(ui.tt); ui.tt = setTimeout(() => { ui.toast = null; renderChrome(); }, ms); }

  // ---------------------------------------------------------------- report
  function environment() {
    const n = navigator, c = n.connection;
    return {
      userAgent: n.userAgent, platform: (n.userAgentData && n.userAgentData.platform) || n.platform, language: n.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      screen: { width: screen.width, height: screen.height },
      scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, readyState: document.readyState },
      colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      online: n.onLine, connection: c ? { effectiveType: c.effectiveType, rtt: c.rtt, downlink: c.downlink } : undefined,
      deviceMemory: n.deviceMemory, cores: n.hardwareConcurrency, touchPoints: n.maxTouchPoints,
    };
  }
  function performanceInfo() {
    const nav = performance.getEntriesByType('navigation')[0];
    const res = performance.getEntriesByType('resource');
    return {
      navigation: nav && { type: nav.type, ttfb: Math.round(nav.responseStart), domContentLoaded: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), transferSize: nav.transferSize },
      vitals: buf.vitals,
      memory: performance.memory ? { usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), limitMB: Math.round(performance.memory.jsHeapSizeLimit / 1048576) } : undefined,
      resources: res.length,
      slowest: res.slice().sort((a, b) => b.duration - a.duration).slice(0, 5).map((r) => ({ url: redactUrl(r.name), ms: Math.round(r.duration), type: r.initiatorType })),
      uptimeMs: Math.round(performance.now()),
    };
  }
  function storageInfo() {
    if (cfg.storage === 'off') return undefined;
    const dump = (st) => {
      const out = {};
      try { for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k === DRAFT_KEY) continue; const v = st.getItem(k) || ''; out[k] = cfg.storage === 'values' && !cfg.redactParams.test(k) ? trunc(v, 500) : `(${v.length} chars)`; } } catch {}
      return out;
    };
    return { localStorage: dump(localStorage), sessionStorage: dump(sessionStorage), cookies: document.cookie ? document.cookie.split(';').map((c) => c.split('=')[0].trim()) : [] };
  }

  function buildReport() {
    let meta, user;
    try { meta = val(cfg.meta); } catch (e) { meta = { error: String(e) }; }
    try { user = val(cfg.user); } catch {}
    return {
      barnacle: VERSION, id: uid(), createdAt: ts(),
      notes: S.notes,
      page: { url: location.href, title: document.title, referrer: document.referrer || undefined },
      annotations: S.annotations.map((a, i) => ({ n: i + 1, ...a })),
      environment: environment(),
      errors: buf.errors.slice(),
      console: buf.console.slice(),
      network: buf.network.slice(),
      breadcrumbs: buf.breadcrumbs.slice(),
      performance: performanceInfo(),
      storage: storageInfo(),
      meta, user,
    };
  }

  function markdown(r) {
    const L = [`# Feedback: ${r.page.title || r.page.url}`, `${r.page.url}`, `${r.createdAt} · ${r.environment.viewport.width}×${r.environment.viewport.height} · ${r.environment.userAgent}`, ''];
    if (r.notes) L.push(r.notes, '');
    for (const a of r.annotations) {
      L.push(`## ${a.n}. ${a.kind[0].toUpperCase() + a.kind.slice(1)} (${a.tool})`, a.comment || '_no comment_');
      const p = a.targets && a.targets.primary;
      if (p) {
        const fw = p.framework;
        const comp = fw && [fw.react && 'React: ' + fw.react.components.slice(0, 3).join(' ‹ ') + (fw.react.source ? ` @ ${fw.react.source}` : ''), fw.vue && 'Vue: ' + fw.vue.components.slice(0, 3).join(' ‹ ') + (fw.vue.file ? ` @ ${fw.vue.file}` : ''), fw.svelte && `Svelte: ${fw.svelte.file}:${fw.svelte.line}`, fw.angular && 'Angular: ' + fw.angular.component].filter(Boolean).join('; ');
        L.push(`- Target: \`${p.selector}\`${p.text ? ` "${trunc(p.text, 80)}"` : ''}`);
        if (comp) L.push(`- Component: ${comp}`);
      }
      if (a.url !== currentUrl()) L.push(`- Page: ${a.url}`);
      L.push('');
    }
    const failed = r.network.filter((n) => n.ok === false || n.error);
    L.push(`---`, `${r.errors.length} errors · ${r.console.filter((c) => c.level === 'error').length} console errors · ${failed.length} failed requests`);
    for (const e of r.errors.slice(-5)) L.push(`- ${e.type}: ${trunc(e.message || e.url, 200)}`);
    for (const n of failed.slice(-5)) L.push(`- ${n.method} ${n.url} → ${n.status || n.error}`);
    return L.join('\n');
  }

  // ---------------------------------------------------------------- screenshots & snapshot
  function loadHtml2canvas() {
    const get = () => window.html2canvas && (window.html2canvas.default || window.html2canvas);
    if (get()) return Promise.resolve(get());
    return new Promise((res, rej) => {
      const amd = window.define; if (amd && amd.amd) window.define = undefined;
      const s = document.createElement('script');
      s.src = cfg.html2canvasUrl;
      s.onload = () => { if (amd) window.define = amd; get() ? res(get()) : rej(new Error('html2canvas did not load')); };
      s.onerror = () => { if (amd) window.define = amd; rej(new Error('could not load ' + cfg.html2canvasUrl)); };
      document.head.append(s);
    });
  }

  async function domShot() {
    const h2c = await loadHtml2canvas();
    const de = document.documentElement;
    const w = Math.max(de.scrollWidth, document.body ? document.body.scrollWidth : 0);
    const H = Math.min(Math.max(de.scrollHeight, document.body ? document.body.scrollHeight : 0), 15000);
    let scale = Math.min(devicePixelRatio || 1, 2);
    if (w * H * scale * scale > 30e6) scale = Math.sqrt(30e6 / (w * H));
    const bg = getComputedStyle(document.body || de).backgroundColor;
    const canvas = await h2c(document.body || de, {
      scale, useCORS: true, logging: false, x: 0, y: 0, width: w, height: H, windowWidth: innerWidth, windowHeight: innerHeight,
      scrollX: 0, scrollY: 0,
      backgroundColor: bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#ffffff',
      ignoreElements: (el) => el.localName === 'barnacle-feedback',
      onclone: (doc) => doc.querySelectorAll(cfg.redact).forEach((n) => { n.style.background = '#111'; n.style.color = 'transparent'; }),
    });
    return { canvas, ox: 0, oy: 0, scale, burned: false };
  }

  async function tabShot() {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, preferCurrentTab: true, selfBrowserSurface: 'include', audio: false });
    ui.chrome.style.display = 'none';
    try {
      const v = document.createElement('video'); v.srcObject = stream; v.muted = true; await v.play();
      await new Promise((r) => setTimeout(r, 250));
      const canvas = document.createElement('canvas'); canvas.width = v.videoWidth; canvas.height = v.videoHeight;
      canvas.getContext('2d').drawImage(v, 0, 0);
      return { canvas, ox: scrollX, oy: scrollY, scale: v.videoWidth / innerWidth, burned: true };
    } finally { stream.getTracks().forEach((t) => t.stop()); ui.chrome.style.display = ''; }
  }

  function burn(shot, list) {
    const ctx = shot.canvas.getContext('2d');
    ctx.save(); ctx.setTransform(shot.scale, 0, 0, shot.scale, -shot.ox * shot.scale, -shot.oy * shot.scale); // html2canvas leaves its own transform set
    for (const a of list) {
      const g = a.geometry, n = S.annotations.indexOf(a) + 1;
      ctx.strokeStyle = ctx.fillStyle = a.color; ctx.lineWidth = 3; ctx.lineCap = ctx.lineJoin = 'round';
      if (a.tool === 'box' || a.tool === 'element') {
        ctx.setLineDash(a.tool === 'element' ? [6, 4] : []); ctx.strokeRect(g.x, g.y, g.w, g.h); ctx.setLineDash([]);
        ctx.globalAlpha = 0.08; ctx.fillRect(g.x, g.y, g.w, g.h); ctx.globalAlpha = 1;
      } else if (a.tool === 'arrow') {
        const ang = Math.atan2(g.y2 - g.y1, g.x2 - g.x1);
        ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(g.x2, g.y2);
        ctx.lineTo(g.x2 - 14 * Math.cos(ang + 0.45), g.y2 - 14 * Math.sin(ang + 0.45));
        ctx.lineTo(g.x2 - 14 * Math.cos(ang - 0.45), g.y2 - 14 * Math.sin(ang - 0.45)); ctx.closePath(); ctx.fill();
      } else if (a.tool === 'pen') {
        ctx.beginPath(); g.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
      }
      const [x, y] = anchor(a);
      ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = '600 12px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(n), x, y + 0.5);
    }
    ctx.restore();
  }

  const toBlob = (c) => new Promise((r) => c.toBlob(r, 'image/png'));

  async function clips(shot, list) {
    const out = [];
    const cw = shot.canvas.width, ch = shot.canvas.height;
    for (const a of list) {
      const b = bbox(a), pad = 48;
      let x = Math.max(0, (b.x - pad - shot.ox) * shot.scale), y = Math.max(0, (b.y - pad - shot.oy) * shot.scale);
      const w = Math.min(cw - x, (b.w + pad * 2) * shot.scale), hh = Math.min(ch - y, (b.h + pad * 2) * shot.scale);
      if (w < 4 || hh < 4) continue;
      const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(hh);
      c.getContext('2d').drawImage(shot.canvas, x, y, w, hh, 0, 0, c.width, c.height);
      out.push({ n: S.annotations.indexOf(a) + 1, name: `mark-${S.annotations.indexOf(a) + 1}.png`, blob: await toBlob(c) });
    }
    return out;
  }

  function domSnapshot() {
    const de = document.documentElement;
    const clone = de.cloneNode(true);
    const ours = clone.querySelector('barnacle-feedback'); if (ours) ours.remove();
    const live = de.querySelectorAll('input,textarea,select'), copy = clone.querySelectorAll('input,textarea,select');
    live.forEach((el, i) => {
      const c = copy[i]; if (!c) return;
      if (el.localName === 'textarea') c.textContent = el.value;
      else if (el.localName === 'select') [...c.options].forEach((o, j) => { if (el.options[j] && el.options[j].selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); });
      else if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked) c.setAttribute('checked', ''); else c.removeAttribute('checked'); }
      else if (el.type !== 'file') c.setAttribute('value', el.value);
    });
    scrub(clone);
    // CSS-in-JS libraries insert rules through the CSSOM, which outerHTML misses.
    const liveStyles = de.querySelectorAll('style'), copyStyles = clone.querySelectorAll('style');
    liveStyles.forEach((s, i) => {
      try { if (copyStyles[i] && !s.textContent.trim() && s.sheet && s.sheet.cssRules.length) copyStyles[i].textContent = [...s.sheet.cssRules].map((r) => r.cssText).join('\n'); } catch {}
    });
    clone.querySelectorAll('script').forEach((s) => { if (!s.src && s.textContent.length > 500) s.textContent = `/* barnacle: inline script omitted (${s.textContent.length} chars) */`; });
    const head = clone.querySelector('head');
    if (head) head.prepend(Object.assign(document.createElement('base'), { href: location.href }));
    return trunc('<!DOCTYPE html>\n' + clone.outerHTML, 8e6);
  }

  // ---------------------------------------------------------------- destinations
  function destinations() {
    const d = cfg.destinations && cfg.destinations.length ? cfg.destinations : BASE ? [{ type: 'pop', url: BASE + 'feedback' }] : [{ type: 'download' }];
    return d.map((x) => (typeof x === 'function' ? { type: 'function', fn: x } : x));
  }
  function destLabel(d) {
    if (d.label) return d.label;
    if (d.url) { try { const u = new URL(d.url, location.href); return `${d.type} ${u.host}${u.pathname}`; } catch {} }
    return d.type;
  }
  const blobToDataURL = (b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });

  const SENDERS = {
    // A pop form: <form data-pop-form="feedback" action="/feedback" ...> on the receiving pop site.
    async pop(d, b) {
      const fd = new FormData();
      fd.append('summary', trunc(b.markdown, 60000));
      fd.append('url', location.href);
      fd.append('title', trunc(document.title, 500));
      fd.append('count', String(b.report.annotations.length));
      fd.append('report', new Blob([JSON.stringify(b.report, null, 1)], { type: 'application/json' }), 'report.json');
      if (b.screenshot) fd.append('screenshot', b.screenshot, 'screenshot.png');
      if (b.dom) fd.append('dom', new Blob([b.dom], { type: 'text/html' }), 'dom.html');
      b.clips.slice(0, 17).forEach((c) => fd.append('marks', c.blob, c.name));
      const same = new URL(d.url, location.href).origin === location.origin;
      const res = await nativeFetch(d.url, { method: 'POST', body: fd, mode: same ? 'same-origin' : 'no-cors', credentials: same ? 'include' : 'omit', redirect: 'manual' });
      if (same && res.type !== 'opaqueredirect' && !res.ok) throw new Error(`HTTP ${res.status}: ${trunc(await res.text(), 200)}`);
      return same ? 'stored' : 'sent (cross-origin, unconfirmed)';
    },
    async webhook(d, b) {
      const body = { ...b.report, markdown: b.markdown };
      if (d.attachments !== false) body.attachments = { screenshot: b.screenshot ? await blobToDataURL(b.screenshot) : undefined, marks: await Promise.all(b.clips.map(async (c) => ({ n: c.n, dataUrl: await blobToDataURL(c.blob) }))), dom: b.dom };
      const res = await nativeFetch(d.url, { method: d.method || 'POST', headers: { 'content-type': 'application/json', ...(d.headers || {}) }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return 'delivered';
    },
    async function(d, b) { await d.fn(b.report, { screenshot: b.screenshot, marks: b.clips, dom: b.dom, markdown: b.markdown }); return 'handled'; },
    async download(d, b) {
      const body = { ...b.report, markdown: b.markdown, attachments: { screenshot: b.screenshot ? await blobToDataURL(b.screenshot) : undefined, marks: await Promise.all(b.clips.map(async (c) => ({ n: c.n, dataUrl: await blobToDataURL(c.blob) }))), dom: b.dom } };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 1)], { type: 'application/json' }));
      a.download = `feedback-${b.report.createdAt.replace(/[:.]/g, '-')}.json`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      return 'downloaded';
    },
    async clipboard(d, b) {
      const { console: _c, network: _n, ...lean } = b.report;
      await navigator.clipboard.writeText(b.markdown + '\n\n```json\n' + JSON.stringify(lean, null, 1) + '\n```\n');
      return 'copied';
    },
  };

  // ---------------------------------------------------------------- API
  const api = {
    version: VERSION,
    init(opts) { Object.assign(cfg, opts || {}); if (ui.ready) render(); return api; },
    open() { mount(); S.open = true; render(); },
    close() { S.open = false; S.editing = null; S.draft = null; render(); },
    toggle() { S.open ? api.close() : api.open(); },
    report: () => buildReport(),
    clear() { S.annotations = []; S.notes = ''; save(); render(); },
    async send() {
      if (S.busy) return;
      S.busy = true; S.editing = null; ui.status = { text: 'Capturing…' }; render();
      try {
        const report = buildReport();
        const here = S.annotations.filter((a) => a.url === currentUrl());
        let screenshot = null, clipList = [];
        if (cfg.screenshot !== 'off') {
          try {
            const shot = cfg.screenshot === 'tab' ? await tabShot() : await domShot();
            if (!shot.burned) burn(shot, here);
            clipList = await clips(shot, here);
            screenshot = await toBlob(shot.canvas);
            report.screenshot = { mode: cfg.screenshot, width: shot.canvas.width, height: shot.canvas.height, scale: +shot.scale.toFixed(3), origin: { x: shot.ox, y: shot.oy }, marks: clipList.map((c) => c.name) };
          } catch (e) { report.screenshot = { error: String(e && e.message ? e.message : e) }; }
        }
        let dom = null;
        if (cfg.domSnapshot) { try { dom = domSnapshot(); } catch (e) { report.domSnapshotError = String(e); } }
        const bundle = { report, markdown: markdown(report), screenshot, clips: clipList, dom };
        ui.status = { text: 'Sending…' }; renderChrome();
        const results = [];
        for (const d of destinations()) {
          try { results.push({ d, ok: true, msg: await SENDERS[d.type](d, bundle) }); }
          catch (e) { results.push({ d, ok: false, msg: String(e && e.message ? e.message : e) }); }
        }
        const ok = results.every((r) => r.ok);
        ui.status = { cls: ok ? 'ok' : 'err', text: results.map((r) => `${r.ok ? '✓' : '✗'} ${destLabel(r.d)}: ${r.msg}`).join('\n') };
        if (ok) { S.annotations = []; S.notes = ''; save(); toast('Feedback sent ✓'); }
        if (cfg.onSend) try { cfg.onSend(report, results); } catch {}
        return { ok, results, report };
      } finally { S.busy = false; render(); }
    },
  };
  window.Barnacle = api;

  const boot = () => { mount(); if (S.annotations.length && sessionStorage.getItem('barnacle:open') === '1') api.open(); };
  addEventListener('pagehide', () => { try { sessionStorage.setItem('barnacle:open', S.open ? '1' : '0'); } catch {} });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
