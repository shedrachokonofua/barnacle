/*! barnacle.js: page feedback that sticks to any site. Draw boxes, arrows and notes on a page,
 *  then send them with the DOM, component, console, error and network context.
 *  No dependencies (screenshots lazy-load html2canvas from next to this file).
 *
 *  <script src="/barnacle.js"></script>   (with vendor/html2canvas.min.js next to it)
 *  Load it early in <head>, without defer, to capture console and network from page start.
 */
(() => {
  'use strict';
  if (window.Barnacle && window.Barnacle.version) return;

  const VERSION = '0.4.0';
  const SCHEMA = 1;
  const script = document.currentScript;
  const scriptURL = script && script.src ? new URL(script.src, location.href) : null;
  const BASE = scriptURL ? scriptURL.href.replace(/[^/]*([?#].*)?$/, '') : '';
  const ds = (script && script.dataset) || {};
  const nativeFetch = window.fetch.bind(window);
  const KEY = { draft: 'barnacle:draft:1', bar: 'barnacle:bar', open: 'barnacle:open', tab: 'barnacle:tab' };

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
    meta: null,                // object or () => object, copied into report.meta
    user: null,                // object or () => object, copied into report.user
    onSend: null,              // (report, results) => void, after every send attempt
    turmericUrl: null,         // base URL of your turmeric app; adds report.turmeric.url (replay link)
    context: null,             // object or () => object, copied (size-capped) into report.context
  };
  if (ds.hotkey) cfg.hotkey = ds.hotkey;
  if (ds.screenshot) cfg.screenshot = ds.screenshot;
  if (ds.launcher === 'false') cfg.launcher = false;
  if (ds.turmericUrl) cfg.turmericUrl = ds.turmericUrl;
  const attrDests = [];
  if (ds.pop) attrDests.push({ type: 'pop', url: ds.pop });
  if (ds.webhook) attrDests.push({ type: 'webhook', url: ds.webhook });
  if ('download' in ds) attrDests.push({ type: 'download' });
  if ('clipboard' in ds) attrDests.push({ type: 'clipboard' });
  if (attrDests.length) cfg.destinations = attrDests;
  configure(window.BarnacleConfig);

  function configure(opts) {
    Object.assign(cfg, opts || {});
    if (!(cfg.redactParams instanceof RegExp)) cfg.redactParams = new RegExp(String(cfg.redactParams || '(?!)'), 'i');
    else if (cfg.redactParams.global || cfg.redactParams.sticky) cfg.redactParams = new RegExp(cfg.redactParams.source, cfg.redactParams.flags.replace(/[gy]/g, '')); // .test() on these is stateful
  }

  // ---------------------------------------------------------------- utils
  const now = () => new Date().toISOString();
  const trunc = (s, n) => (s == null ? s : (s = String(s)).length > n ? s.slice(0, n) + `… [+${s.length - n}]` : s);
  const uid = () => crypto.randomUUID();
  const push = (arr, item) => { arr.push(item); if (arr.length > cfg.maxEntries) arr.shift(); };
  // Like push, but an entry identical to the previous one only bumps its count (a loop logging one line is one entry).
  const pushRepeat = (arr, item, same) => {
    const last = arr[arr.length - 1];
    if (last && same(last, item)) { last.count = (last.count || 1) + 1; last.lastTime = item.time; } else push(arr, item);
  };
  const occurrences = (list) => list.reduce((n, x) => n + (x.count || 1), 0);
  const val = (v) => (typeof v === 'function' ? v() : v);
  const errText = (e) => String(e && e.message ? e.message : e);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const currentUrl = () => location.origin + location.pathname + location.search;
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

  function redactUrl(u) {
    if (!u) return u;
    try {
      const url = new URL(u, location.href);
      for (const k of [...url.searchParams.keys()]) if (cfg.redactParams.test(k)) url.searchParams.set(k, '[redacted]');
      return trunc(url.href, 500);
    } catch { return trunc(String(u), 500); }
  }

  // W3C traceparent ("00-<32 hex trace id>-<16 hex span id>-<flags>"), as set by tracing SDKs like turmeric's.
  const TRACEPARENT = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;
  const traceId = (v) => { const m = TRACEPARENT.exec(String(v).trim()); return m ? m[1] : undefined; };
  // Trace id from fetch headers in any init form: Headers, [[k, v]] or a plain object. No work when there are none.
  function traceOf(h) {
    if (!h) return undefined;
    if (h instanceof Headers) return traceId(h.get('traceparent'));
    if (Array.isArray(h)) { const p = h.find((x) => x && String(x[0]).toLowerCase() === 'traceparent'); return p && traceId(p[1]); }
    for (const k in h) if (k.length === 11 && k.toLowerCase() === 'traceparent') return traceId(h[k]);
    return undefined;
  }

  // Safe, bounded serialization of console arguments.
  function fmt(v, d = 0, seen = new WeakSet(), budget = { n: 300 }) {
    if (--budget.n < 0) return '…';
    const t = typeof v;
    if (v == null || t === 'number' || t === 'boolean' || t === 'symbol' || t === 'bigint') return String(v);
    if (t === 'string') return trunc(v, 2000);
    if (t === 'function') return `ƒ ${v.name || 'anonymous'}()`;
    if (v instanceof Error) return `${v.name}: ${v.message}${v.stack ? '\n' + trunc(v.stack, 1500) : ''}`;
    if (v instanceof Element) return `<${cssPath(v)}>`;
    if (seen.has(v)) return '[Circular]';
    if (d > 2) return Array.isArray(v) ? `[Array(${v.length})]` : '[Object]';
    seen.add(v);
    try {
      if (Array.isArray(v)) return '[' + v.slice(0, 20).map((x) => fmt(x, d + 1, seen, budget)).join(', ') + (v.length > 20 ? ', …' : '') + ']';
      const keys = Object.keys(v);
      const name = v.constructor && v.constructor !== Object && v.constructor.name ? v.constructor.name + ' ' : '';
      return name + '{' + keys.slice(0, 20).map((k) => `${k}: ${fmt(v[k], d + 1, seen, budget)}`).join(', ') + (keys.length > 20 ? ', …' : '') + '}';
    } catch { return '[Unserializable]'; }
  }

  // ---------------------------------------------------------------- instrumentation (runs at load)
  const buf = { console: [], errors: [], network: [], breadcrumbs: [], vitals: {} };
  let host = null; // our shadow host, created by mount()
  const isOurs = (e) => host && e.composedPath().includes(host);

  ['log', 'info', 'warn', 'error', 'debug'].forEach((level) => {
    const orig = console[level];
    let inside = false;
    console[level] = function (...args) {
      if (cfg.captureConsole && !inside) {
        inside = true;
        try { pushRepeat(buf.console, { time: now(), level, message: trunc(args.map((a) => fmt(a)).join(' '), 4000) }, (a, b) => a.level === b.level && a.message === b.message); } catch {}
        inside = false;
      }
      return orig.apply(this, args);
    };
  });

  const sameError = (a, b) => a.type === b.type && a.message === b.message && a.url === b.url && a.source === b.source && a.line === b.line && a.column === b.column && a.blocked === b.blocked;
  const pushError = (item) => pushRepeat(buf.errors, item, sameError);
  addEventListener('error', (e) => {
    const el = e.target;
    if (el && el !== window && el instanceof Element) {
      const src = el.currentSrc || (typeof el.src === 'string' && el.src) || (typeof el.href === 'string' ? el.href : el.getAttribute('href')) || '';
      pushError({ time: now(), type: 'resource', tag: el.localName, url: redactUrl(src), selector: cssPath(el) });
      return;
    }
    pushError({ time: now(), type: 'error', message: e.message, source: redactUrl(e.filename), line: e.lineno, column: e.colno, stack: trunc(e.error && e.error.stack, 3000) });
  }, true);
  addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    pushError({ time: now(), type: 'unhandledrejection', message: trunc(r && r.message ? r.message : fmt(r), 2000), stack: trunc(r && r.stack, 3000) });
  });
  // Content Security Policy violations (enforced or report-only). blockedURI is a URL, or a keyword like inline, eval, data.
  document.addEventListener('securitypolicyviolation', (e) => {
    const blocked = /^[a-z][a-z0-9+.-]*:\/\/|^\//i.test(e.blockedURI) ? redactUrl(e.blockedURI) : e.blockedURI || undefined;
    pushError({ time: now(), type: 'csp', message: `${e.effectiveDirective} blocked ${blocked || 'a resource'}${e.disposition === 'report' ? ' (report-only)' : ''}`, directive: e.effectiveDirective, blocked, source: redactUrl(e.sourceFile) || undefined, line: e.lineNumber || undefined, column: e.columnNumber || undefined });
  });

  window.fetch = function (input, init) {
    if (!cfg.captureNetwork) return nativeFetch(input, init);
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    const e = { time: now(), type: 'fetch', method, url: redactUrl(url) };
    const trace = traceOf(init && init.headers) || (input && traceOf(input.headers));
    if (trace) e.traceId = trace;
    const start = performance.now();
    push(buf.network, e);
    return nativeFetch(input, init).then((res) => {
      e.duration = Math.round(performance.now() - start);
      if (res.type === 'opaque' || res.type === 'opaqueredirect') { e.opaque = true; return res; }
      e.status = res.status; e.ok = res.ok;
      if (!res.ok && cfg.captureFailedBodies) res.clone().text().then((t) => { e.body = trunc(t, 2000); }).catch(() => {});
      return res;
    }, (err) => {
      e.error = errText(err); e.duration = Math.round(performance.now() - start);
      throw err;
    });
  };
  {
    const XP = XMLHttpRequest.prototype, open = XP.open, send = XP.send, setHeader = XP.setRequestHeader;
    XP.setRequestHeader = function (k, v) {
      if (this.__barnacle && String(k).length === 11 && String(k).toLowerCase() === 'traceparent') { const t = traceId(v); if (t) this.__barnacle.traceId = t; }
      return setHeader.apply(this, arguments);
    };
    XP.open = function (m, u) { this.__barnacle = { type: 'xhr', method: String(m).toUpperCase(), url: redactUrl(String(u)) }; return open.apply(this, arguments); };
    XP.send = function () {
      const e = this.__barnacle;
      if (e && cfg.captureNetwork) {
        e.time = now(); const start = performance.now(); push(buf.network, e);
        this.addEventListener('loadend', () => {
          e.duration = Math.round(performance.now() - start);
          if (this.status === 0) { e.error = 'network error or aborted'; return; }
          e.status = this.status; e.ok = this.status >= 200 && this.status < 300;
          if (!e.ok && cfg.captureFailedBodies && (this.responseType === '' || this.responseType === 'text')) e.body = trunc(this.responseText, 2000);
        });
      }
      return send.apply(this, arguments);
    };
  }

  // WebSockets: one network entry per socket, updated as it opens and closes. Messages are not recorded.
  const WS = new Proxy(window.WebSocket, {
    construct(target, args, newTarget) {
      const ws = Reflect.construct(target, args, newTarget === WS ? target : newTarget);
      if (cfg.captureNetwork) {
        const e = { time: now(), type: 'websocket', method: 'WS', url: redactUrl(String(args[0])), state: 'connecting' };
        const start = performance.now(), took = () => { if (e.duration == null) e.duration = Math.round(performance.now() - start); };
        push(buf.network, e);
        ws.addEventListener('open', () => { took(); e.state = 'open'; e.status = 101; });
        ws.addEventListener('error', () => { took(); e.error = 'websocket error'; });
        ws.addEventListener('close', (c) => {
          took(); e.state = 'closed'; e.closeCode = c.code;
          if (c.reason) e.closeReason = trunc(c.reason, 200);
          if (c.code >= 1002 && c.code <= 1015 && c.code !== 1005 && !e.error) e.error = `closed abnormally (${c.code})`;
        });
      }
      return ws;
    },
  });
  window.WebSocket = WS;
  const beacon = Navigator.prototype.sendBeacon;
  Navigator.prototype.sendBeacon = function (url, data) {
    const queued = beacon.apply(this, arguments);
    if (cfg.captureNetwork) {
      const size = data == null ? undefined : data instanceof Blob ? data.size : data.byteLength != null ? data.byteLength : typeof data === 'string' ? new Blob([data]).size : undefined;
      push(buf.network, { time: now(), type: 'beacon', method: 'POST', url: redactUrl(String(url)), queued, size, error: queued ? undefined : 'not queued' });
    }
    return queued;
  };

  document.addEventListener('click', (e) => {
    if (isOurs(e) || !(e.target instanceof Element)) return;
    const el = e.target.closest('a,button,input,select,textarea,label,summary,[role],[onclick],[tabindex]') || e.target;
    push(buf.breadcrumbs, { time: now(), type: 'click', selector: cssPath(el), text: quickText(el) });
  }, true);
  document.addEventListener('change', (e) => {
    if (isOurs(e) || !(e.target instanceof Element)) return;
    push(buf.breadcrumbs, { time: now(), type: 'change', selector: cssPath(e.target), name: e.target.name || undefined });
  }, true);
  let lastUrl = currentUrl();
  const onNav = (how) => {
    push(buf.breadcrumbs, { time: now(), type: 'navigate', how, url: redactUrl(location.href) });
    if (currentUrl() !== lastUrl) { lastUrl = currentUrl(); if (ui.ready) render(); }
  };
  ['pushState', 'replaceState'].forEach((k) => {
    const orig = history[k];
    history[k] = function () { const r = orig.apply(this, arguments); onNav(k); return r; };
  });
  addEventListener('popstate', () => onNav('popstate'));
  addEventListener('hashchange', () => onNav('hashchange'));

  const observe = (type, fn, extra) => { try { new PerformanceObserver((l) => fn(l.getEntries())).observe({ type, buffered: true, ...extra }); } catch {} };
  observe('largest-contentful-paint', (es) => { const last = es[es.length - 1]; if (last) buf.vitals.lcp = Math.round(last.startTime); });
  observe('layout-shift', (es) => { for (const e of es) if (!e.hadRecentInput) buf.vitals.cls = +((buf.vitals.cls || 0) + e.value).toFixed(4); });
  observe('longtask', (es) => { buf.vitals.longTasks = (buf.vitals.longTasks || 0) + es.length; });
  // INP-like: the slowest interaction (click, key or tap) so far, with its target kept weakly until the report is built.
  let inpTarget = null;
  observe('event', (es) => {
    for (const e of es) if (e.interactionId && e.duration > (buf.vitals.inp || 0) && !(host && e.target === host)) { buf.vitals.inp = e.duration; buf.vitals.inpEvent = e.name; inpTarget = e.target ? new WeakRef(e.target) : null; }
  }, { durationThreshold: 40 });

  // Last focused page element: the page loses focus to barnacle's overlay as soon as someone draws.
  let focusRef = null, ownDown = false;
  addEventListener('pointerdown', (e) => { ownDown = !!isOurs(e); if (!ownDown) focusRef = null; }, true); // a focusable target gets focusin right after
  addEventListener('focusin', (e) => { const t = e.composedPath()[0]; if (!isOurs(e) && t instanceof Element) focusRef = new WeakRef(t); }, true);
  addEventListener('focusout', (e) => { if (!ownDown && e.relatedTarget !== host && !isOurs(e)) focusRef = null; }, true);

  // ---------------------------------------------------------------- DOM context
  const redacted = (el) => safe(() => !!el.closest(cfg.redact), false);
  // Fields whose value is never captured: hidden inputs (CSRF tokens and friends) and any input or textarea
  // whose name or id looks like a secret (redactParams). Their markup stays, minus the value.
  const secretField = (el) => (el.localName === 'input' || el.localName === 'textarea') && (el.type === 'hidden' || cfg.redactParams.test(el.name) || cfg.redactParams.test(el.id));
  const squash = (s) => (s || '').replace(/\s+/g, ' ').trim();
  // Visible text for descriptions (innerText respects layout, so only call it on demand).
  function textOf(el) {
    if (redacted(el) || secretField(el)) return '[redacted]';
    return squash(el.innerText || el.textContent || el.value);
  }
  // Cheap text for breadcrumbs on every click: no layout, never input values.
  const quickText = (el) => (redacted(el) ? '[redacted]' : trunc(squash((el.textContent || '').slice(0, 200)), 80));

  const countIn = (root, sel) => safe(() => root.querySelectorAll(sel).length, 0);
  // Unique-ish selector. Inside shadow DOM it reads "host-path >>> inner-path" (not queryable as one string).
  function cssPath(el) {
    if (!(el instanceof Element)) return '';
    const root = el.getRootNode();
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== document.documentElement; node = node.parentElement) {
      let part = node.localName;
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id) && countIn(root, '#' + node.id) === 1) { parts.unshift('#' + node.id); break; }
      const tid = ['data-testid', 'data-test', 'data-cy'].find((a) => node.hasAttribute(a));
      if (tid) part += `[${tid}="${CSS.escape(node.getAttribute(tid))}"]`;
      else if (node.parentElement) {
        const sibs = [...node.parentElement.children].filter((c) => c.localName === node.localName);
        if (sibs.length > 1) part += `:nth-of-type(${sibs.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if ((tid || parts.length > 4) && countIn(root, parts.join(' > ')) === 1) break;
    }
    const inner = parts.join(' > ');
    return root instanceof ShadowRoot ? cssPath(root.host) + ' >>> ' + inner : inner;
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

  function accName(el, text) {
    const by = el.getAttribute('aria-labelledby');
    if (by) return trunc(by.split(/\s+/).map((id) => { const x = document.getElementById(id); return x ? textOf(x) : ''; }).join(' '), 120);
    if (el.labels && el.labels[0]) return trunc(textOf(el.labels[0]), 120);
    return trunc(el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder') || text, 120) || undefined;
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

  // Component context from whichever framework rendered the element.
  function framework(el) {
    const out = {};
    for (let n = el; n && !(out.react && out.vue && out.svelte); n = n.parentElement) {
      if (!out.react) {
        const key = Object.keys(n).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        if (key) {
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
      }
      if (!out.vue) {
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
      if (!out.svelte && n.__svelte_meta && n.__svelte_meta.loc) {
        const m = n.__svelte_meta.loc;
        out.svelte = { file: m.file, line: m.line, column: m.column };
      }
    }
    if (window.ng && window.ng.getOwningComponent) {
      try { const c = window.ng.getOwningComponent(el); if (c) out.angular = { component: c.constructor.name }; } catch {}
    }
    return Object.keys(out).length ? out : undefined;
  }
  const componentName = (fw) => fw && ((fw.react && fw.react.components[0]) || (fw.vue && fw.vue.components[0]) || (fw.angular && fw.angular.component));

  const STYLE_KEYS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'border', 'border-radius', 'opacity', 'visibility', 'overflow', 'z-index', 'transform', 'cursor', 'flex-direction', 'gap', 'justify-content', 'align-items'];

  // Blanks redacted content in a detached clone (an element, document fragment or shadow root).
  function scrub(root) {
    const list = root.matches && root.matches(cfg.redact) ? [root] : [];
    list.push(...root.querySelectorAll(cfg.redact));
    for (const n of list) { n.removeAttribute('value'); if (n.localName !== 'input') n.textContent = '[redacted]'; }
    const fields = root.matches && root.matches('input,textarea') ? [root] : [];
    fields.push(...root.querySelectorAll('input,textarea'));
    for (const f of fields) if (secretField(f)) { f.removeAttribute('value'); if (f.localName === 'textarea') f.textContent = ''; }
  }
  const needsScrub = (el) => secretField(el) || !!el.querySelector(cfg.redact) || [...el.querySelectorAll('input,textarea')].some(secretField);

  function outer(el, max) {
    if (redacted(el)) return `<${el.localName}>[redacted]</${el.localName}>`;
    let html;
    if (needsScrub(el)) { const c = el.cloneNode(true); scrub(c); html = c.outerHTML; } else html = el.outerHTML;
    return trunc(html, max);
  }

  const pageRect = (r) => ({ x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), width: Math.round(r.width), height: Math.round(r.height) });

  // Style rules that match `el` right now, in cascade order (the last 30), from same-origin, adopted and shadow-root
  // stylesheets. Media and supports conditions are evaluated; container queries and nested rules are skipped.
  function matchedRules(el) {
    const root = el.getRootNode();
    const sheets = root instanceof ShadowRoot ? [...root.styleSheets, ...root.adoptedStyleSheets] : [...document.styleSheets, ...document.adoptedStyleSheets];
    const out = [];
    let budget = 20000;
    const walk = (rules, source, media) => {
      for (const r of rules) {
        if (--budget < 0) return;
        if (r instanceof CSSStyleRule) {
          if (safe(() => el.matches(r.selectorText), false)) { out.push({ selector: trunc(r.selectorText, 200), source, declarations: trunc(r.style.cssText, 600), media }); if (out.length > 30) out.shift(); }
        } else if (r instanceof CSSMediaRule) { if (matchMedia(r.media.mediaText).matches) walk(r.cssRules, source, r.media.mediaText); }
        else if (r instanceof CSSSupportsRule) { if (CSS.supports(r.conditionText)) walk(r.cssRules, source, media); }
        else if (r instanceof CSSLayerBlockRule) walk(r.cssRules, source, media);
        else if (r instanceof CSSImportRule && r.styleSheet) walkSheet(r.styleSheet, source);
      }
    };
    const walkSheet = (sh, via) => {
      if (sh.disabled || (sh.media.length && !matchMedia(sh.media.mediaText).matches)) return;
      if (sh.href && safe(() => new URL(sh.href, location.href).origin !== location.origin, true)) return; // same-origin only
      safe(() => walk(sh.cssRules, sh.href ? redactUrl(sh.href) : via || 'inline'));
    };
    for (const sh of sheets) walkSheet(sh);
    return out;
  }

  function describe(el, full = true) {
    if (!el || !(el instanceof Element)) return undefined;
    const text = textOf(el);
    const d = {
      selector: cssPath(el),
      tag: el.localName,
      name: accName(el, text),
      text: trunc(text, full ? 300 : 120) || undefined,
      rect: pageRect(el.getBoundingClientRect()),
      framework: framework(el),
    };
    if (!full) return d;
    d.xpath = xPath(el);
    d.role = el.getAttribute('role') || undefined;
    d.attributes = {};
    for (const a of el.attributes) if (a.name !== 'style' || a.value.length < 300) d.attributes[a.name] = trunc(a.value, 200);
    const secret = redacted(el) || secretField(el);
    if (secret) delete d.attributes.value;
    const cs = getComputedStyle(el);
    d.styles = {}; for (const k of STYLE_KEYS) d.styles[k] = cs.getPropertyValue(k);
    if ('value' in el && /^(input|textarea|select)$/.test(el.localName)) {
      d.state = { value: secret ? '[redacted]' : trunc(el.value, 300), disabled: el.disabled, required: el.required, valid: el.validity ? el.validity.valid : undefined, message: el.validationMessage || undefined };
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
    const rules = safe(() => matchedRules(el), []);
    if (rules.length) d.cssRules = rules;
    return d;
  }

  // The page element at a viewport point, looking through our overlay and into open shadow roots.
  function deepAt(cx, cy) {
    let el = document.elementsFromPoint(cx, cy).find((n) => n !== host && n !== document.documentElement) || null;
    while (el && el.shadowRoot) {
      const inner = el.shadowRoot.elementsFromPoint(cx, cy).find((n) => n !== el && el.shadowRoot.contains(n));
      if (!inner) break;
      el = inner;
    }
    return el;
  }
  const pageAt = (px, py) => deepAt(px - scrollX, py - scrollY);

  function common(list) {
    let a = list[0];
    while (a && !list.every((x) => a.contains(x))) a = a.parentElement;
    return a;
  }

  // Up to 8 outermost elements fully inside the box. Matched subtrees are not descended into.
  function containedIn(root, b) {
    const out = [];
    let budget = 5000;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (--budget < 0 || out.length >= 8) return NodeFilter.FILTER_REJECT;
        const r = n.getBoundingClientRect();
        if (r.width >= 2 && r.height >= 2) {
          const x = r.left + scrollX, y = r.top + scrollY;
          if (x >= b.x - 4 && y >= b.y - 4 && x + r.width <= b.x + b.width + 4 && y + r.height <= b.y + b.height + 4) { out.push(n); return NodeFilter.FILTER_REJECT; }
        }
        return NodeFilter.FILTER_SKIP;
      },
    });
    while (walker.nextNode()) { /* acceptNode does the work */ }
    return out;
  }

  function targetsFor(a, el) {
    const g = a.geometry;
    if (a.tool === 'element') return { primary: describe(el), container: describe(el.parentElement, false) };
    if (a.tool === 'text') { const p = elementOf(el.commonAncestorContainer); return { primary: describe(p), container: describe(p.parentElement, false) }; }
    if (a.tool === 'pin') return { primary: describe(pageAt(g.x, g.y)) };
    if (a.tool === 'arrow') return { primary: describe(pageAt(g.x2, g.y2)), from: describe(pageAt(g.x1, g.y1), false) };
    const b = bbox(a);
    const hits = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].map(([fx, fy]) => pageAt(b.x + b.width * fx, b.y + b.height * fy)).filter(Boolean);
    const container = common(hits) || document.body;
    const inside = containedIn(container, b);
    return {
      primary: describe(inside.length === 1 ? inside[0] : hits[0]),
      container: describe(container, false),
      elements: inside.length > 1 ? inside.map((e) => describe(e, false)) : undefined,
    };
  }

  // ---------------------------------------------------------------- state
  // annotations[].url is the raw page URL (used to navigate between pages); reports redact it.
  const S = { open: false, tool: 'box', color: '#ef4444', annotations: [], notes: '', drawing: null, editing: null, panel: false, busy: false, hover: null, delivered: new Set() };
  safe(() => { const d = JSON.parse(sessionStorage.getItem(KEY.draft) || 'null'); if (d) { S.annotations = d.annotations || []; S.notes = d.notes || ''; } });
  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer); saveTimer = 0;
    S.delivered = new Set(); // content changed: a retry must go to every destination again
    safe(() => sessionStorage.setItem(KEY.draft, JSON.stringify({ annotations: S.annotations, notes: S.notes })));
  }
  const saveSoon = () => { S.delivered = new Set(); clearTimeout(saveTimer); saveTimer = setTimeout(save, 300); };
  addEventListener('pagehide', () => { if (saveTimer) save(); safe(() => sessionStorage.setItem(KEY.open, S.open ? '1' : '0')); });

  function bbox(a) {
    const g = a.geometry;
    if (a.tool === 'box' || a.tool === 'element' || a.tool === 'text') return { x: g.x, y: g.y, width: g.width, height: g.height };
    if (a.tool === 'pin') return { x: g.x - 60, y: g.y - 40, width: 120, height: 80 };
    const pts = a.tool === 'arrow' ? [[g.x1, g.y1], [g.x2, g.y2]] : g.points;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }
  function anchor(a) {
    const g = a.geometry;
    if (a.tool === 'arrow') return [g.x1, g.y1];
    if (a.tool === 'pen') return g.points[0];
    if (a.tool === 'text' && g.lines && g.lines.length) { const [x, y, , hh] = g.lines[0]; return [Math.max(12, x - 15), y + hh / 2]; } // in the margin, clear of the text
    return [g.x, g.y];
  }

  // Marks follow the element they were placed on, so one on a sticky or fixed bar, or inside a scrolled container,
  // stays on it. a.geometry keeps the page coordinates from when the mark was made; shift() says how far it has moved.
  const follow = new Map(); // id -> { ref, selector, x, y, last } | text: { range, quote, lines, last }

  // ----- text marks: a Range while the page keeps it, re-found by its quote (W3C TextQuoteSelector: exact text plus
  // up to 32 characters either side) when the page re-renders it or after a reload.
  const SKIP_TEXT = /^(script|style|noscript|template|textarea|option)$/;
  function textIndex() {
    const nodes = [], starts = []; let text = '';
    if (!document.body) return { nodes, starts, text };
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement && SKIP_TEXT.test(n.parentElement.localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    for (let n; (n = w.nextNode());) { nodes.push(n); starts.push(text.length); text += n.data; }
    return { nodes, starts, text };
  }
  function offsetOf(ix, node, off) {
    if (node.nodeType !== 3) { // an element boundary: the first text at or after it
      const c = node.childNodes[off] || null;
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      w.currentNode = c || node;
      if (!c) { let t = w.nextNode(); while (t && node.contains(t)) t = w.nextNode(); node = t; } else node = c.nodeType === 3 ? c : w.nextNode();
      off = 0;
      if (!node) return ix.text.length;
    }
    const i = ix.nodes.indexOf(node);
    return i < 0 ? -1 : ix.starts[i] + off;
  }
  function rangeAt(ix, start, end) {
    const find = (o, isEnd) => {
      let lo = 0, hi = ix.starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ix.starts[mid] < o || (!isEnd && ix.starts[mid] === o)) lo = mid; else hi = mid - 1; }
      return [ix.nodes[lo], o - ix.starts[lo]];
    };
    const r = document.createRange();
    r.setStart(...find(start, false)); r.setEnd(...find(end, true));
    return r;
  }
  function quoteOf(range) {
    const ix = textIndex();
    const s0 = offsetOf(ix, range.startContainer, range.startOffset), e0 = offsetOf(ix, range.endContainer, range.endOffset);
    const exact = s0 >= 0 && e0 > s0 ? ix.text.slice(s0, e0) : range.toString();
    return { exact: trunc(exact, 5000), prefix: s0 > 0 ? ix.text.slice(Math.max(0, s0 - 32), s0) : '', suffix: e0 >= 0 ? ix.text.slice(e0, e0 + 32) : '' };
  }
  function findQuote(q) {
    if (!q || !q.exact || q.exact === '[redacted]') return null;
    const ix = textIndex();
    let best = null, bestScore = -1;
    for (let i = ix.text.indexOf(q.exact), seen = 0; i >= 0 && seen < 200; i = ix.text.indexOf(q.exact, i + 1), seen++) {
      let score = 0;
      const before = ix.text.slice(Math.max(0, i - q.prefix.length), i), after = ix.text.slice(i + q.exact.length, i + q.exact.length + q.suffix.length);
      while (score < before.length && before[before.length - 1 - score] === q.prefix[q.prefix.length - 1 - score]) score++;
      let k = 0; while (k < after.length && after[k] === q.suffix[k]) k++;
      score += k;
      if (score > bestScore) { best = i; bestScore = score; }
    }
    return best == null ? null : rangeAt(ix, best, best + q.exact.length);
  }
  // One rect per line of the range, from its text only (a range's own client rects include whole element boxes).
  function lineRects(range, ox, oy) {
    const rects = [];
    const root = range.commonAncestorContainer;
    const add = (r) => { if (r.width > 0.5 && r.height > 0.5) rects.push([r.left + ox, r.top + oy, r.width, r.height]); };
    if (root.nodeType === 3) { for (const r of range.getClientRects()) add(r); }
    else {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) {
        if (!range.intersectsNode(n) || !n.data.trim()) continue;
        const sub = document.createRange();
        sub.selectNodeContents(n);
        if (n === range.startContainer) sub.setStart(n, range.startOffset);
        if (n === range.endContainer) sub.setEnd(n, range.endOffset);
        for (const r of sub.getClientRects()) add(r);
      }
    }
    rects.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const out = [];
    for (const r of rects) {
      const l = out[out.length - 1];
      if (l && Math.abs(l[1] - r[1]) < 3 && Math.abs(l[3] - r[3]) < 6 && r[0] <= l[0] + l[2] + 6) { const x2 = Math.max(l[0] + l[2], r[0] + r[2]); l[1] = Math.min(l[1], r[1]); l[2] = x2 - l[0]; }
      else out.push([...r]);
    }
    return out.map((r) => r.map(Math.round));
  }
  const linesBox = (lines) => {
    const x = Math.min(...lines.map((l) => l[0])), y = Math.min(...lines.map((l) => l[1]));
    return { x, y, width: Math.max(...lines.map((l) => l[0] + l[2])) - x, height: Math.max(...lines.map((l) => l[1] + l[3])) - y };
  };
  const elementOf = (n) => (n && n.nodeType === 1 ? n : n && n.parentElement);
  function shiftText(a, f, dom) {
    let r = f.range;
    const intact = r && !r.collapsed && r.startContainer.isConnected && r.endContainer.isConnected && (!a.quote || a.quote.exact === '[redacted]' || r.toString() === a.quote.exact);
    if (!intact) {
      const t = Date.now();
      if (!f.triedAt || t - f.triedAt > 400) { f.triedAt = t; r = f.range = safe(() => findQuote(a.quote), null); } else r = null;
    }
    const el = r && elementOf(r.commonAncestorContainer);
    const ok = el && safe(() => (el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true), true);
    const lines = ok ? lineRects(r, dom && pinned(el) ? 0 : scrollX, dom && pinned(el) ? 0 : scrollY) : [];
    f.hidden = !lines.length;
    if (f.hidden) return f.last;
    f.lines = lines;
    const b = linesBox(lines);
    return (f.last = [b.x - a.geometry.x, b.y - a.geometry.y]);
  }
  const followEl = (a, g) => a.tool === 'pin' ? pageAt(g.x, g.y) : a.tool === 'arrow' ? pageAt(g.x2, g.y2) : (() => { const b = bbox(a); return pageAt(b.x + b.width / 2, b.y + b.height / 2); })();
  function track(a, el) {
    if (!el || el === document.documentElement || el === document.body) return;
    const r = el.getBoundingClientRect();
    follow.set(a.id, { ref: new WeakRef(el), selector: safe(() => cssPath(el), null), x: r.left + scrollX, y: r.top + scrollY, last: [0, 0] });
  }
  function pinned(el) {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement || (n.parentNode instanceof ShadowRoot ? n.parentNode.host : null)) {
      const p = getComputedStyle(n).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  }
  // [dx, dy] from a.geometry to where its element is now. dom: for the html2canvas render, which lays the page out
  // at scroll 0, where a fixed or stuck element sits at its viewport position.
  function shift(a, dom) {
    let f = follow.get(a.id);
    if (a.tool === 'text') { if (!f) follow.set(a.id, (f = { range: null, last: [0, 0] })); return shiftText(a, f, dom); }
    if (!f) { // after a reload: an element mark can find its element again
      const p = a.tool === 'element' && a.targets && a.targets.primary;
      f = { ref: null, selector: p ? p.selector : null, x: a.geometry.x, y: a.geometry.y, last: [0, 0] };
      follow.set(a.id, f);
    }
    if (!f.ref && !f.selector) return f.last; // drawn on the page itself: nothing to follow
    let el = f.ref && f.ref.deref();
    if ((!el || !el.isConnected) && f.selector) { el = safe(() => document.querySelector(f.selector), null); f.ref = el ? new WeakRef(el) : null; }
    // Gone, collapsed or invisible (a closed drawer, menu or tab): hide the mark until its element is back.
    const r = el && el.isConnected ? el.getBoundingClientRect() : null;
    f.hidden = !r || (!r.width && !r.height) || !safe(() => (el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true), true);
    if (f.hidden) return f.last;
    f.last = [Math.round(r.left + scrollX - f.x), Math.round(r.top + scrollY - f.y)];
    return dom && pinned(el) ? [Math.round(r.left - f.x), Math.round(r.top - f.y)] : f.last;
  }
  const shapeKey = (a) => JSON.stringify(a.geometry);
  const rangeRedacted = (r) => { const el = elementOf(r.commonAncestorContainer); return (el && !!redacted(el)) || safe(() => [...document.querySelectorAll(cfg.redact)].some((n) => r.intersectsNode(n)), false); };
  const hidden = (a) => { const f = follow.get(a.id); return !!(f && f.hidden); };
  function moved(a, [dx, dy]) {
    if (a.tool === 'text') { const f = follow.get(a.id); return f && f.lines && !f.hidden ? { ...a, geometry: { ...linesBox(f.lines), lines: f.lines } } : a; }
    if (!dx && !dy) return a;
    const g = a.geometry;
    const geometry = a.tool === 'arrow' ? { x1: g.x1 + dx, y1: g.y1 + dy, x2: g.x2 + dx, y2: g.y2 + dy }
      : a.tool === 'pen' ? { points: g.points.map(([x, y]) => [x + dx, y + dy]) }
      : { ...g, x: g.x + dx, y: g.y + dy };
    return { ...a, geometry };
  }

  function addAnnotation(tool, geometry, el) {
    const a = { id: uid(), tool, kind: 'bug', color: S.color, comment: '', url: currentUrl(), title: document.title, createdAt: now(), geometry, scroll: { x: Math.round(scrollX), y: Math.round(scrollY) }, viewport: { width: innerWidth, height: innerHeight } };
    if (tool === 'text') a.quote = safe(() => (rangeRedacted(el) ? { exact: '[redacted]', prefix: '', suffix: '' } : quoteOf(el)), { exact: trunc(el.toString(), 5000), prefix: '', suffix: '' });
    try { a.targets = targetsFor(a, el); } catch (e) { a.targets = { error: errText(e) }; }
    if (tool === 'text') follow.set(a.id, { range: el, last: [0, 0] });
    else safe(() => track(a, tool === 'element' ? el : followEl(a, geometry)));
    S.annotations.push(a);
    S.editing = { id: a.id, fresh: true };
    save(); render();
    const ta = ui.root.querySelector('.editor textarea');
    if (ta) ta.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- shapes (shared by the overlay and the screenshot)
  function prims(tool, g) {
    if (tool === 'box' || tool === 'element') return [{ k: 'rect', x: g.x, y: g.y, w: g.width, h: g.height, dash: tool === 'element' }];
    if (tool === 'arrow') {
      const ang = Math.atan2(g.y2 - g.y1, g.x2 - g.x1), L = 14;
      const p = (s) => [g.x2 - L * Math.cos(ang + s), g.y2 - L * Math.sin(ang + s)];
      return [{ k: 'line', pts: [[g.x1, g.y1], [g.x2, g.y2]] }, { k: 'head', pts: [[g.x2, g.y2], p(0.45), p(-0.45)] }];
    }
    if (tool === 'pen') return [{ k: 'line', pts: g.points }];
    if (tool === 'text') return (g.lines || [[g.x, g.y, g.width, g.height]]).map(([x, y, w, hh]) => ({ k: 'hl', x, y, w, h: hh }));
    return [];
  }
  // A text highlight: a translucent fill with an underline, like a comment range in a document editor.
  function hlSvg(p, color) {
    const g = svgEl('g', {});
    g.append(svgEl('rect', { x: p.x - 1, y: p.y, width: p.w + 2, height: p.h, rx: 2, fill: color, 'fill-opacity': 0.22 }),
      svgEl('rect', { x: p.x - 1, y: p.y + p.h - 2, width: p.w + 2, height: 2, fill: color }));
    return g;
  }
  function svgShapes(list, color) {
    const stroke = { stroke: color, 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    return list.map((p) =>
      p.k === 'hl' ? hlSvg(p, color)
      : p.k === 'rect' ? svgEl('rect', { x: p.x, y: p.y, width: p.w, height: p.h, rx: 4, fill: color, 'fill-opacity': 0.08, ...stroke, 'stroke-dasharray': p.dash ? '6 4' : 'none' })
      : p.k === 'head' ? svgEl('polygon', { points: p.pts.join(' '), fill: color, ...stroke, 'stroke-width': 2 })
      : svgEl('polyline', { points: p.pts.join(' '), fill: 'none', ...stroke }));
  }
  function canvasShapes(ctx, list, color) {
    ctx.strokeStyle = ctx.fillStyle = color; ctx.lineCap = ctx.lineJoin = 'round';
    for (const p of list) {
      ctx.beginPath();
      if (p.k === 'hl') {
        ctx.globalAlpha = 0.22; ctx.fillRect(p.x - 1, p.y, p.w + 2, p.h); ctx.globalAlpha = 1;
        ctx.fillRect(p.x - 1, p.y + p.h - 2, p.w + 2, 2);
        continue;
      }
      if (p.k === 'rect') {
        ctx.roundRect(p.x, p.y, p.w, p.h, 4);
        ctx.globalAlpha = 0.08; ctx.fill(); ctx.globalAlpha = 1;
        ctx.setLineDash(p.dash ? [6, 4] : []); ctx.lineWidth = 3; ctx.stroke(); ctx.setLineDash([]);
        continue;
      }
      p.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (p.k === 'head') { ctx.closePath(); ctx.fill(); ctx.lineWidth = 2; } else ctx.lineWidth = 3;
      ctx.stroke();
    }
  }
  const drawingGeometry = (d) =>
    d.tool === 'box' ? { x: Math.min(d.x0, d.x), y: Math.min(d.y0, d.y), width: Math.abs(d.x - d.x0), height: Math.abs(d.y - d.y0) }
    : d.tool === 'arrow' ? { x1: d.x0, y1: d.y0, x2: d.x, y2: d.y } : { points: d.points };

  // ---------------------------------------------------------------- UI
  // Icons are element specs (no innerHTML), so the widget works under Trusted Types.
  const ICONS = {
    browse: [['path', { d: 'M5 3l14 8-6 2-3 6z' }]],
    element: [['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2, 'stroke-dasharray': '3 3' }], ['path', { d: 'M12 9v6M9 12h6' }]],
    box: [['rect', { x: 4, y: 5, width: 16, height: 14, rx: 2 }]],
    arrow: [['path', { d: 'M5 19L19 5M10 5h9v9' }]],
    pen: [['path', { d: 'M4 20c4-1 5-6 8-9s6-5 8-7' }]],
    pin: [['path', { d: 'M12 21s-6-6.2-6-11a6 6 0 1112 0c0 4.8-6 11-6 11z' }], ['circle', { cx: 12, cy: 10, r: 2 }]],
    undo: [['path', { d: 'M9 14L4 9l5-5' }], ['path', { d: 'M4 9h10a6 6 0 010 12h-3' }]],
    list: [['path', { d: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01' }]],
    send: [['path', { d: 'M22 2L11 13M22 2l-7 20-4-9-9-4z' }]],
    close: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
    chat: [['path', { d: 'M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z' }]],
    text: [['path', { d: 'M5 6h14M5 11h9M5 16h6' }], ['path', { d: 'M15 14l5 5M15 19l5-5', 'stroke-width': 0 }], ['rect', { x: 14, y: 14, width: 7, height: 6, rx: 1.5, 'fill-opacity': 0.25, fill: 'currentColor', stroke: 'none' }]],
  };
  function icon(k) {
    const s = svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    for (const [tag, attrs] of ICONS[k]) s.append(svgEl(tag, attrs));
    return s;
  }
  function gripIcon() {
    const s = svgEl('svg', { viewBox: '0 0 10 16', fill: 'currentColor' });
    for (const cy of [3, 8, 13]) for (const cx of [2.5, 7.5]) s.append(svgEl('circle', { cx, cy, r: 1.4 }));
    return s;
  }
  const TOOLS = [['browse', 'Browse (V)', 'v'], ['element', 'Pick element (E)', 'e'], ['box', 'Box (B)', 'b'], ['arrow', 'Arrow (A)', 'a'], ['pen', 'Draw (P)', 'p'], ['pin', 'Comment pin (N)', 'n'], ['text', 'Comment on text (T)', 't']];
  const DRAW_TOOLS = ['box', 'arrow', 'pen', 'pin'];
  const COLORS = ['#ef4444', '#f59e0b', '#3b82f6', '#22c55e'];
  const KINDS = [['bug', 'Bug'], ['change', 'Change'], ['question', 'Question']];
  const SANS = 'ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif';

  const CSS_TEXT = `
:host{all:initial}
*{box-sizing:border-box;font-family:${SANS}}
.layer{position:absolute;left:0;top:0;width:0;height:0;pointer-events:none}
svg.shapes{position:absolute;left:0;top:0;overflow:visible;width:1px;height:1px}
.mk{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;color:#fff;font:600 12px/18px ${SANS};text-align:center;pointer-events:auto;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.35);border:2px solid #fff}
.mk:hover{transform:scale(1.12)}
.capture{position:fixed;inset:0;cursor:crosshair;pointer-events:auto;display:none;touch-action:none}
.hover{position:fixed;pointer-events:none;border:2px solid #3b82f6;background:rgba(59,130,246,.12);border-radius:3px;display:none}
.hover span{position:absolute;left:-2px;top:-22px;background:#3b82f6;color:#fff;font:500 11px/18px ui-monospace,SFMono-Regular,monospace;padding:0 6px;border-radius:3px;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis}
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
.cnt{font:600 11px/16px ${SANS};background:#374151;border-radius:8px;padding:0 6px}
.primary{background:#2563eb!important;color:#fff!important;padding:0 12px!important;font-weight:600}
.primary:hover{background:#1d4ed8!important}
.primary[disabled]{opacity:.5;cursor:default}
.launch{display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 6px;cursor:pointer;font-weight:600;font-size:12px;touch-action:none;user-select:none;transition:top .15s ease,transform .12s ease,opacity .12s ease;opacity:.88}
.launch.r{border-radius:9px 0 0 9px;border-right:0}
.launch.l{border-radius:0 9px 9px 0;border-left:0}
.launch span.t{writing-mode:vertical-rl;transform:rotate(180deg);letter-spacing:.02em}
.launch.l span.t{transform:none}
.launch:hover,.launch.drag{background:#1f2937;opacity:1}
.launch.r:hover{transform:translateX(-2px)}
.launch.l:hover{transform:translateX(2px)}
.launch.drag{transition:none;cursor:grabbing}
.launch .cnt{margin:0}
.editor{position:absolute;width:300px;padding:10px;pointer-events:auto;color:#e5e7eb;background:#111827;border:1px solid #374151;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.4);font-size:13px}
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
.btn[disabled]{opacity:.5;cursor:default}
.hint{color:#6b7280;font-size:11px}
.panel{right:18px;top:18px;bottom:76px;width:340px;display:flex;flex-direction:column;overflow:hidden}
.panel header{display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-bottom:1px solid #1f2937;font-weight:600}
.panel .body{flex:1;overflow:auto;padding:10px 14px}
.panel footer{padding:10px 14px;border-top:1px solid #1f2937}
.item{display:flex;gap:10px;padding:8px;border-radius:8px;cursor:pointer;margin:0 -8px}
.item:hover{background:#1f2937}
.item .n{flex:none;width:20px;height:20px;border-radius:50%;color:#fff;font:600 11px/20px ${SANS};text-align:center}
.item .c{flex:1;min-width:0}
.item .k{font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:.04em}
.item .m{white-space:pre-wrap;word-break:break-word}
.item .other{color:#fbbf24;font-size:11px}
.lbl{font-size:11px;color:#9ca3af;margin:4px 0}
.status{font-size:12px;margin-top:8px;color:#9ca3af;white-space:pre-wrap}
.status.err{color:#f87171}.status.ok{color:#4ade80}
.bubble{position:fixed;display:none;align-items:center;gap:6px;padding:6px 11px;font:600 12px/16px ${SANS};cursor:pointer;border-radius:8px;color:#e5e7eb}
.bubble:hover{background:#1f2937}
.bubble svg{width:15px;height:15px}
.toast{position:fixed;left:50%;bottom:70px;transform:translateX(-50%);padding:8px 14px;pointer-events:none}
`;

  const ui = { ready: false };
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
    return el;
  }
  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }

  function mount() {
    if (ui.ready) return;
    host = document.createElement('barnacle-feedback');
    host.style.cssText = 'all:initial;position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;display:block';
    const root = host.attachShadow({ mode: 'open' });
    // Constructable stylesheets aren't subject to CSP style-src, so the toolbar works on strict pages.
    const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS_TEXT); root.adoptedStyleSheets = [sheet];
    ui.root = root;
    ui.layer = h('div', { class: 'layer' });
    ui.capture = h('div', { class: 'capture' });
    ui.hover = h('div', { class: 'hover' }, h('span'));
    ui.chrome = h('div');
    ui.bubble = h('button', { class: 'ui bubble', title: 'Comment on the selected text (T)', onclick: () => { if (bubbleRange) commentOn(bubbleRange); } }, icon('chat'), 'Comment');
    ui.bubble.addEventListener('mousedown', (e) => e.preventDefault()); // keep the page's selection
    root.append(ui.capture, ui.layer, ui.hover, ui.chrome, ui.bubble);
    // Keep our clicks and keys away from the page's own handlers.
    for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup', 'keypress', 'input', 'focusin', 'focusout', 'wheel', 'touchstart'])
      host.addEventListener(t, (e) => e.stopPropagation(), t === 'wheel' || t === 'touchstart' ? { passive: true } : undefined);
    document.documentElement.append(host);
    ui.capture.addEventListener('pointerdown', drawStart);
    ui.capture.addEventListener('pointermove', drawMove);
    ui.capture.addEventListener('pointerup', drawEnd);
    ui.capture.addEventListener('pointercancel', () => { S.drawing = null; renderShapes(); });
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
    S.drawing = { tool: S.tool, x0: x, y0: y, x, y, points: [[x, y]] };
    renderShapes();
  }
  function drawMove(e) {
    const d = S.drawing;
    if (!d) return;
    const [x, y] = pagePt(e);
    d.x = x; d.y = y;
    if (d.tool === 'pen') { const l = d.points[d.points.length - 1]; if (Math.hypot(x - l[0], y - l[1]) > 2) d.points.push([x, y]); }
    if (ui.drawingG && d.tool !== 'pin') ui.drawingG.replaceChildren(...svgShapes(prims(d.tool, drawingGeometry(d)), S.color));
  }
  function drawEnd() {
    const d = S.drawing; S.drawing = null;
    if (!d) return;
    // A freehand stroke counts by its extent, so a loop that ends where it started isn't taken for a click.
    const xs = d.points.map((q) => q[0]), ys = d.points.map((q) => q[1]);
    const dist = d.tool === 'pen' ? Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) : Math.hypot(d.x - d.x0, d.y - d.y0);
    if (d.tool === 'pin' || dist < 6) { if (d.tool === 'pin' || d.tool === 'box') addAnnotation('pin', { x: d.x0, y: d.y0 }); else renderShapes(); return; }
    addAnnotation(d.tool, drawingGeometry(d));
  }

  // ----- element picking (capture-phase listeners on window, throttled to one hit test per frame)
  const picking = () => S.open && S.tool === 'element' && !S.busy;
  function showHover(el) {
    if (!el) { ui.hover.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(ui.hover.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
    const comp = componentName(framework(el));
    ui.hover.firstChild.textContent = (comp ? `<${comp}> ` : '') + cssPath(el).split(' > ').slice(-2).join(' > ') + `  ${Math.round(r.width)}×${Math.round(r.height)}`;
  }
  let hoverFrame = 0, hoverPt = null;
  const clearHover = () => { S.hover = null; hoverPt = null; ui.hover.style.display = 'none'; };
  // No highlight while a comment is being written, nor while the pointer is over our own UI.
  addEventListener('pointermove', (e) => {
    if (!picking()) return;
    if (S.editing || isOurs(e)) { if (S.hover || hoverPt) clearHover(); return; }
    hoverPt = [e.clientX, e.clientY];
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (!picking() || S.editing || !hoverPt) return;
      const el = deepAt(hoverPt[0], hoverPt[1]);
      if (S.hover && S.hover.base === el) return;
      S.hover = { base: el, el };
      showHover(el);
    });
  }, true);
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'touchstart', 'contextmenu']) {
    addEventListener(t, (e) => { if (picking() && !isOurs(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, { capture: true, passive: false });
  }
  addEventListener('click', (e) => {
    if (!picking() || isOurs(e)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (S.editing) { closeEditor(); return; } // like drawing: the first click only saves the open comment
    const at = deepAt(e.clientX, e.clientY);
    const el = S.hover && S.hover.base === at ? S.hover.el : at;
    if (!el || el === document.documentElement) return;
    ui.hover.style.display = 'none';
    addAnnotation('element', pageRect(el.getBoundingClientRect()), el);
  }, true);

  // ----- text: select, then comment. With the text tool a selection becomes a mark as soon as it's made; with the
  // browse tool a small Comment button appears beside it, as in a document editor.
  const commentable = () => S.open && !S.busy && !S.editing && (S.tool === 'text' || S.tool === 'browse');
  function pageSelection() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const el = elementOf(r.commonAncestorContainer);
    if (!el || !document.body || !document.body.contains(el) || !r.toString().trim()) return null;
    return r.cloneRange();
  }
  function commentOn(r) {
    hideBubble();
    const lines = lineRects(r, scrollX, scrollY);
    if (!lines.length) return;
    safe(() => getSelection().removeAllRanges());
    addAnnotation('text', { ...linesBox(lines), lines }, r);
  }
  let bubbleRange = null;
  function hideBubble() { bubbleRange = null; if (ui.bubble) ui.bubble.style.display = 'none'; }
  function afterSelect(e) {
    if (!commentable() || isOurs(e)) return;
    setTimeout(() => {
      const r = commentable() && pageSelection();
      if (!r) return hideBubble();
      if (S.tool === 'text') return commentOn(r);
      const rs = r.getClientRects(), last = rs[rs.length - 1];
      if (!last) return hideBubble();
      bubbleRange = r;
      ui.bubble.style.display = 'flex';
      const w = ui.bubble.offsetWidth, hh = ui.bubble.offsetHeight;
      let top = last.bottom + 8;
      if (top + hh > innerHeight - 8) top = Math.max(8, rs[0].top - hh - 8);
      Object.assign(ui.bubble.style, { left: Math.max(8, Math.min(last.right - w / 2, innerWidth - w - 8)) + 'px', top: top + 'px' });
    }, 0);
  }
  addEventListener('mouseup', afterSelect, true);
  addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Shift') afterSelect(e); }, true);
  document.addEventListener('selectionchange', () => { if (bubbleRange && !pageSelection()) hideBubble(); });
  addEventListener('scroll', () => { if (bubbleRange) hideBubble(); }, { capture: true, passive: true });

  // ----- keyboard
  function parseHotkey(s) {
    const p = String(s).toLowerCase().split('+'); const key = p.pop();
    const code = /^[a-z]$/.test(key) ? 'Key' + key.toUpperCase() : /^\d$/.test(key) ? 'Digit' + key : /^f\d{1,2}$/.test(key) ? key.toUpperCase() : key;
    return { alt: p.includes('alt'), shift: p.includes('shift'), ctrl: p.includes('ctrl'), meta: p.includes('meta') || p.includes('cmd'), code };
  }
  const isTyping = (t) => t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.localName));
  addEventListener('keydown', (e) => {
    const hk = parseHotkey(cfg.hotkey);
    if (e.code === hk.code && e.altKey === hk.alt && e.shiftKey === hk.shift && e.ctrlKey === hk.ctrl && e.metaKey === hk.meta) { e.preventDefault(); api.toggle(); return; }
    if (!S.open || isOurs(e) || isTyping(e.composedPath()[0])) return;
    if (picking() && !S.editing && S.hover && S.hover.el && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const cur = S.hover.el;
      if (e.key === 'ArrowUp' && cur.parentElement && cur.parentElement !== document.documentElement) S.hover.el = cur.parentElement;
      if (e.key === 'ArrowDown' && S.hover.base !== cur) {
        let c = S.hover.base;
        while (c && c.parentElement !== cur) c = c.parentElement;
        if (c) S.hover.el = c;
      }
      showHover(S.hover.el);
      return;
    }
    if (e.key === 'Escape') { if (S.editing) closeEditor(); else if (S.tool !== 'browse') setTool('browse'); else api.close(); e.preventDefault(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = TOOLS.find((x) => x[2] === e.key.toLowerCase());
    if (t) { e.preventDefault(); setTool(t[0]); }
  }, true);

  function setTool(t) {
    S.tool = t; S.hover = null; ui.hover.style.display = 'none'; hideBubble(); render();
    if (t === 'text') { const r = pageSelection(); if (r) commentOn(r); } // text already selected: comment on it now
  }
  function undo() { const a = S.annotations.filter((x) => x.url === currentUrl()).pop(); if (a) remove(a.id); }
  function remove(id) { follow.delete(id); S.annotations = S.annotations.filter((a) => a.id !== id); if (S.editing && S.editing.id === id) S.editing = null; save(); render(); }
  function closeEditor(cancel) {
    const ed = S.editing; S.editing = null;
    if (ed && ed.isNew && cancel) { const a = S.annotations.find((x) => x.id === ed.id); if (a && !a.comment) return remove(a.id); }
    if (saveTimer) save();
    render();
  }

  // ----- render
  function render() {
    if (!ui.ready) return;
    ui.capture.style.display = S.open && !S.busy && DRAW_TOOLS.includes(S.tool) ? 'block' : 'none';
    ui.capture.style.cursor = S.tool === 'pin' ? 'copy' : 'crosshair';
    if (!picking() || S.editing) clearHover();
    watchPage(S.open);
    renderShapes();
    renderChrome();
  }

  function renderShapes() {
    const layer = ui.layer;
    layer.textContent = '';
    ui.drawingG = null;
    ui.placed = [];
    if (!S.open) return;
    const svg = svgEl('svg', { class: 'shapes' });
    const here = currentUrl();
    S.annotations.forEach((a, i) => {
      if (a.url !== here) return;
      const m = moved(a, shift(a)), key = shapeKey(m);
      const g = svgEl('g', {});
      g.append(...svgShapes(prims(m.tool, m.geometry), a.color));
      svg.append(g);
      const [x, y] = anchor(m);
      const mk = h('div', { class: 'mk', style: { left: x + 'px', top: y + 'px', background: a.color }, title: a.comment || 'No comment', onclick: () => { S.editing = { id: a.id }; render(); } }, String(i + 1));
      const off = hidden(a);
      if (off) { g.style.display = 'none'; mk.style.display = 'none'; }
      layer.append(mk);
      ui.placed.push({ a, g, mk, key, off });
    });
    ui.drawingG = svgEl('g', {});
    svg.append(ui.drawingG);
    if (S.drawing && S.drawing.tool !== 'pin') ui.drawingG.append(...svgShapes(prims(S.drawing.tool, drawingGeometry(S.drawing)), S.color));
    layer.prepend(svg);
    if (S.editing) renderEditor();
  }

  function targetLine(a) {
    if (a.quote) return '“' + trunc(a.quote.exact.replace(/\s+/g, ' ').trim(), 120) + '”';
    const p = a.targets && a.targets.primary;
    if (!p) return '';
    const comp = componentName(p.framework);
    return (comp ? `<${comp}> ` : '') + p.selector;
  }

  function renderEditor() {
    const a = S.annotations.find((x) => x.id === S.editing.id);
    if (!a || a.url !== currentUrl()) return;
    if (S.editing.fresh) { S.editing.fresh = false; S.editing.isNew = true; }
    const ta = h('textarea', { placeholder: 'What should change? (⌘/Ctrl+Enter to save)' });
    ta.value = a.comment;
    ta.addEventListener('input', () => { a.comment = ta.value; saveSoon(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); closeEditor(); }
      if (e.key === 'Escape') { e.preventDefault(); closeEditor(true); }
    });
    const chips = h('div', { class: 'chips' }, KINDS.map(([k, label]) => h('button', { class: 'chip' + (a.kind === k ? ' on' : ''), onclick: () => { a.kind = k; save(); renderShapes(); } }, label)));
    const ed = h('div', { class: 'editor' },
      chips, ta,
      h('div', { class: 'tgt', title: targetLine(a) }, targetLine(a)),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', onclick: () => remove(a.id) }, 'Delete'),
        h('span', { class: 'hint' }, 'Esc to cancel'),
        h('button', { class: 'btn blue', onclick: () => closeEditor() }, 'Save')));
    placeEditor(ed, a);
    ui.layer.append(ed);
    const p = ui.placed.find((x) => x.a === a);
    if (p) p.ed = ed;
  }
  function placeEditor(ed, a) {
    const b = bbox(moved(a, shift(a)));
    const left = Math.max(scrollX + 8, Math.min(b.x, scrollX + innerWidth - 316));
    let top = b.y + b.height + 10;
    if (top + 190 > scrollY + innerHeight) top = Math.max(scrollY + 8, b.y - 200);
    ed.style.left = left + 'px'; ed.style.top = top + 'px';
  }

  // Scrolling (the page or any container) can move an element without moving the page: keep its mark on it.
  let followFrame = 0;
  function refollow() {
    if (followFrame || !ui.ready || !S.open || !ui.placed || !ui.placed.length) return;
    followFrame = requestAnimationFrame(() => {
      followFrame = 0;
      for (const p of ui.placed || []) {
        const m = moved(p.a, shift(p.a)), off = hidden(p.a), key = shapeKey(m);
        if (off !== p.off) { p.off = off; p.g.style.display = p.mk.style.display = off ? 'none' : ''; }
        if (key === p.key) continue;
        p.key = key;
        p.g.replaceChildren(...svgShapes(prims(m.tool, m.geometry), p.a.color));
        const [x, y] = anchor(m);
        p.mk.style.left = x + 'px'; p.mk.style.top = y + 'px';
        if (p.ed && p.ed.isConnected) placeEditor(p.ed, p.a);
      }
    });
  }
  addEventListener('scroll', refollow, { capture: true, passive: true });
  addEventListener('resize', refollow);
  // Drawers, menus and tabs open and close without scrolling: also look again after DOM changes and transitions.
  for (const t of ['transitionend', 'animationend']) addEventListener(t, refollow, true);
  let watcher = null;
  function watchPage(on) {
    if (on && !watcher && document.body) { watcher = new MutationObserver(refollow); watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden', 'aria-expanded', 'data-state'] }); }
    else if (!on && watcher) { watcher.disconnect(); watcher = null; }
  }

  const canSend = () => !S.busy && (S.annotations.length > 0 || S.notes.trim() !== '');

  function renderChrome() {
    const c = ui.chrome;
    // Rebuilding replaces the notes field: keep its focus and caret.
    const focused = ui.root.activeElement;
    const notesFocus = focused && focused.classList.contains('notes') ? [focused.selectionStart, focused.selectionEnd] : null;
    c.textContent = '';
    if (!S.open) {
      if (cfg.launcher) {
        const tab = h('div', { class: 'ui launch', role: 'button', tabindex: '0', title: `Feedback (${cfg.hotkey}) · drag to move`, 'aria-label': 'Feedback' },
          icon('chat'), h('span', { class: 't' }, 'Feedback'), S.annotations.length ? h('span', { class: 'cnt' }, String(S.annotations.length)) : null);
        c.append(tab);
        launcherTab(tab);
      }
      return;
    }
    const btn = (k, title, on, onclick, ...extra) => h('button', { class: on ? 'on' : '', title, onclick }, icon(k), ...extra);
    const grip = h('div', { class: 'grip', title: 'Drag to move · double-click to reset' }, gripIcon());
    const bar = h('div', { class: 'ui bar' }, grip,
      TOOLS.map(([k, title]) => btn(k, title, S.tool === k, () => setTool(k))),
      h('span', { class: 'sep' }),
      COLORS.map((col) => h('button', { class: 'dot' + (S.color === col ? ' on' : ''), style: { background: col }, title: 'Color', onclick: () => { S.color = col; render(); } })),
      h('span', { class: 'sep' }),
      btn('undo', 'Undo (⌘Z)', false, undo),
      btn('list', 'Items & send', S.panel, () => { S.panel = !S.panel; render(); }, h('span', { class: 'cnt' }, String(S.annotations.length))),
      h('button', { class: 'primary', disabled: !canSend(), onclick: () => (S.panel ? api.send() : ((S.panel = true), render())) }, icon('send'), h('span', { class: 't' }, S.busy ? 'Sending…' : 'Send')),
      btn('close', 'Close (Esc)', false, () => api.close()));
    c.append(bar);
    dragBar(bar, grip);
    if (S.panel) c.append(renderPanel());
    placePanel();
    if (ui.toast) c.append(h('div', { class: 'ui toast' }, ui.toast));
    if (notesFocus) {
      const n = c.querySelector('.notes');
      if (n) { n.focus({ preventScroll: true }); n.setSelectionRange(notesFocus[0], notesFocus[1]); }
    }
  }

  // ----- movable toolbar: {x, y} is the bar's top-left in viewport px; dock 'left'|'right'
  // snaps it to that edge and turns it vertical. Always kept on screen.
  const SNAP = 56, EDGE = 12;
  const barPos = () => safe(() => JSON.parse(localStorage.getItem(KEY.bar) || 'null'), null);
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
      safe(() => localStorage.setItem(KEY.bar, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top), dock })));
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    grip.addEventListener('dblclick', () => { safe(() => localStorage.removeItem(KEY.bar)); renderChrome(); });
  }
  addEventListener('resize', () => { if (ui.ready && S.open) { const bar = ui.chrome.querySelector('.bar'); if (bar) placeBar(bar, barPos()); placePanel(); } });

  // ----- launcher: a tab on the right (or left) edge, out of the corners where pages put their own buttons.
  // Drag it along or across to the other edge; it remembers where. It moves aside when the page puts a link,
  // button or field under it, and goes back when that clears.
  const tabPos = () => { const t = safe(() => JSON.parse(localStorage.getItem(KEY.tab) || 'null'), null); return t && (t.side === 'left' || t.side === 'right') && t.y >= 0 && t.y <= 1 ? t : { side: 'right', y: 0.62 }; };
  const INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"])';
  function blocks(xs, y0, y1) {
    const ys = []; // every 12px, edge to edge: a short button can't hide between samples
    for (let y = y0; y < y1; y += 12) ys.push(y);
    ys.push(y1 - 1);
    for (const y of ys) for (const x of xs) {
      const el = deepAt(x, y);
      if (el && el !== document.body && safe(() => el.closest(INTERACTIVE), null)) return true;
    }
    return false;
  }
  function placeTab(tab, pos, dodge) {
    const vw = document.documentElement.clientWidth || innerWidth, vh = document.documentElement.clientHeight || innerHeight; // inside the scrollbar
    const hh = tab.offsetHeight, w = tab.offsetWidth, right = pos.side === 'right';
    tab.classList.toggle('r', right); tab.classList.toggle('l', !right);
    const clamp = (t) => Math.max(8, Math.min(t, vh - hh - 8));
    let top = clamp(pos.y * vh - hh / 2);
    if (dodge) {
      const xs = right ? [vw - 6, vw - w + 6] : [6, w - 6];
      if (blocks(xs, top, top + hh)) {
        let best = null;
        for (let d = 24; d < vh && best == null; d += 24) for (const t of [top - d, top + d]) if (t === clamp(t) && !blocks(xs, t, t + hh)) { best = t; break; }
        if (best != null) top = best;
      }
    }
    Object.assign(tab.style, { top: top + 'px', bottom: 'auto', left: right ? 'auto' : '0', right: right ? (innerWidth - vw) + 'px' : 'auto' });
  }
  let tabTimer = 0;
  function launcherTab(tab) {
    placeTab(tab, tabPos(), true);
    clearInterval(tabTimer);
    tabTimer = setInterval(() => { if (tab.isConnected && !tab.classList.contains('drag')) placeTab(tab, tabPos(), true); else if (!tab.isConnected) clearInterval(tabTimer); }, 1500);
    let start = null;
    tab.addEventListener('pointerdown', (e) => { if (e.button === 0) { start = [e.clientX, e.clientY]; tab.setPointerCapture(e.pointerId); } });
    tab.addEventListener('pointermove', (e) => {
      if (!start) return;
      if (!tab.classList.contains('drag') && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 5) return;
      tab.classList.add('drag');
      placeTab(tab, { side: e.clientX < innerWidth / 2 ? 'left' : 'right', y: e.clientY / innerHeight }, false);
    });
    const end = (e, cancel) => {
      if (!start) return;
      start = null;
      if (!tab.classList.contains('drag')) { if (!cancel) api.open(); return; }
      tab.classList.remove('drag');
      const pos = { side: e.clientX < innerWidth / 2 ? 'left' : 'right', y: +Math.max(0, Math.min(1, e.clientY / innerHeight)).toFixed(3) };
      safe(() => localStorage.setItem(KEY.tab, JSON.stringify(pos)));
      placeTab(tab, pos, true);
    };
    tab.addEventListener('pointerup', (e) => end(e));
    tab.addEventListener('pointercancel', (e) => end(e, true));
    tab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); api.open(); } });
  }
  let tabFrame = 0;
  const retab = () => { if (tabFrame || S.open || !ui.ready) return; tabFrame = requestAnimationFrame(() => { tabFrame = 0; const t = ui.chrome.querySelector('.launch'); if (t && !t.classList.contains('drag')) placeTab(t, tabPos(), true); }); };
  addEventListener('resize', retab);
  addEventListener('scroll', retab, { capture: true, passive: true });

  // The same three numbers in the panel and the markdown summary.
  function captureCounts(errors, consoleEntries, network) {
    return {
      errors: occurrences(errors),
      consoleErrors: occurrences(consoleEntries.filter((x) => x.level === 'error')),
      failed: network.filter((n) => n.ok === false || n.error).length,
    };
  }
  const countsLine = (k) => `${plural(k.errors, 'error')} · ${plural(k.consoleErrors, 'console error')} · ${plural(k.failed, 'failed request')}`;

  function renderPanel() {
    const notes = h('textarea', { class: 'notes', placeholder: 'Overall notes (optional)' });
    notes.value = S.notes;
    notes.addEventListener('input', () => {
      S.notes = notes.value; saveSoon();
      const p = ui.chrome.querySelector('.bar .primary'); if (p) p.disabled = !canSend();
    });
    const here = currentUrl();
    const items = S.annotations.map((a, i) => h('div', { class: 'item', onclick: () => {
      if (a.url !== here) { location.href = a.url; return; }
      const b = bbox(moved(a, shift(a))); if (!hidden(a)) scrollTo({ top: Math.max(0, b.y - 120), behavior: 'smooth' }); S.editing = { id: a.id }; render();
    } },
      h('div', { class: 'n', style: { background: a.color } }, String(i + 1)),
      h('div', { class: 'c' },
        h('div', { class: 'k' }, `${a.kind} · ${a.tool}`),
        h('div', { class: 'm' }, a.comment || h('i', { style: { color: '#6b7280' } }, 'No comment')),
        h('div', { class: 'tgt' }, targetLine(a)),
        a.url !== here ? h('div', { class: 'other' }, '↗ ' + a.url.replace(location.origin, '')) : hidden(a) ? h('div', { class: 'other' }, 'Not on screen: its element is hidden or closed') : null)));
    return h('div', { class: 'ui panel' },
      h('header', {}, h('span', {}, `Feedback · ${S.annotations.length}`), h('button', { class: 'ib', title: 'Close panel', onclick: () => { S.panel = false; render(); } }, icon('close'))),
      h('div', { class: 'body' },
        h('div', { class: 'lbl' }, 'Notes'), notes,
        h('div', { class: 'lbl', style: { marginTop: '12px' } }, 'Annotations'),
        items.length ? items : h('div', { class: 'hint' }, 'Draw on the page with the toolbar: B box, A arrow, P pen, N pin, E pick an element, T comment on text (or select text and press Comment).')),
      h('footer', {},
        h('div', { class: 'hint' }, 'Captured ' + countsLine(captureCounts(buf.errors, buf.console, buf.network))),
        h('div', { class: 'hint' }, 'To: ' + destinations().map(destLabel).join(', ')),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost', onclick: () => { if (confirm('Discard all annotations?')) api.clear(); } }, 'Clear'),
          h('button', { class: 'btn blue', disabled: !canSend(), onclick: () => api.send() }, S.busy ? 'Sending…' : 'Send feedback')),
        ui.status ? h('div', { class: 'status ' + (ui.status.cls || '') }, ui.status.text) : null));
  }

  function toast(text, ms = 2500) { ui.toast = text; renderChrome(); clearTimeout(ui.tt); ui.tt = setTimeout(() => { ui.toast = null; renderChrome(); }, ms); }

  // ---------------------------------------------------------------- report
  function environment() {
    const n = navigator, c = n.connection;
    return {
      userAgent: n.userAgent, platform: (n.userAgentData && n.userAgentData.platform) || n.platform, language: n.language,
      timezone: safe(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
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
      vitals: { ...buf.vitals, inpTarget: safe(() => { const el = inpTarget && inpTarget.deref(); return el && el.isConnected ? cssPath(el) : undefined; }) },
      memory: performance.memory ? { usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), limitMB: Math.round(performance.memory.jsHeapSizeLimit / 1048576) } : undefined,
      resources: res.length,
      slowest: res.slice().sort((a, b) => b.duration - a.duration).slice(0, 5).map((r) => ({ url: redactUrl(r.name), ms: Math.round(r.duration), type: r.initiatorType })),
      uptimeMs: Math.round(performance.now()),
    };
  }
  function storageInfo() {
    if (cfg.storage === 'off') return undefined;
    const dump = (get) => {
      const out = {};
      const st = safe(get, null);
      if (!st) return out;
      safe(() => {
        for (let i = 0; i < st.length; i++) {
          const k = st.key(i);
          if (k.startsWith('barnacle:')) continue;
          const v = st.getItem(k) || '';
          out[k] = cfg.storage === 'values' && !cfg.redactParams.test(k) ? trunc(v, 500) : `(${v.length} chars)`;
        }
      });
      return out;
    };
    return {
      localStorage: dump(() => localStorage),
      sessionStorage: dump(() => sessionStorage),
      cookies: safe(() => (document.cookie ? document.cookie.split(';').map((c) => c.split('=')[0].trim()) : []), []),
    };
  }

  // turmeric (self-hosted analytics and session replay), when its SDK is on the page: window.turmeric is a function
  // with .ready (Promise<instance>) and .instance. Nothing here depends on it.
  const turmeric = () => safe(() => window.turmeric.instance, null);
  async function turmericReady() {
    const t = safe(() => window.turmeric, null);
    if (!t || t.instance || !t.ready) return;
    await Promise.race([Promise.resolve(t.ready).catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
  }
  function turmericInfo() {
    const t = turmeric();
    if (!t) return undefined;
    const sessionId = safe(() => String(t.getSessionId() || '') || undefined), distinctId = safe(() => String(t.getDistinctId() || '') || undefined);
    if (!sessionId && !distinctId) return undefined;
    const base = cfg.turmericUrl && String(cfg.turmericUrl).replace(/\/+$/, '');
    return { sessionId, distinctId, url: sessionId && base ? `${base}/app/sessions/${encodeURIComponent(sessionId)}` : undefined };
  }
  function turmericCapture(report) {
    const t = turmeric();
    if (!t) return;
    const kinds = [...new Set(report.annotations.map((a) => a.kind))];
    safe(() => Promise.resolve(t.capture('feedback_submitted', { reportId: report.id, marks: report.annotations.length, kinds, url: report.page.url })).catch(() => {}));
  }

  // ----- page state at send time (all of it is computed here, never on the hot path)
  const activeElement = () => {
    let a = document.activeElement;
    while (a && a !== host && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; // not into our own UI
    const ok = (x) => x && x.isConnected && x !== host && x !== document.body && x !== document.documentElement;
    return ok(a) ? a : (a = focusRef && focusRef.deref(), ok(a) ? a : null);
  };
  function selectedText() {
    const a = activeElement();
    let text;
    if (a && /^(input|textarea)$/.test(a.localName) && a.selectionStart != null && a.selectionStart !== a.selectionEnd) {
      if (redacted(a) || secretField(a)) return '[redacted]';
      text = a.value.slice(a.selectionStart, a.selectionEnd);
    } else {
      const sel = getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return undefined;
      const anchor = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      if ((anchor && redacted(anchor)) || safe(() => [...document.querySelectorAll(cfg.redact)].some((n) => sel.containsNode(n, true)), false)) return '[redacted]';
      text = sel.toString();
    }
    return trunc(text.trim(), 300) || undefined;
  }
  function openDialogs() {
    const out = [];
    for (const el of document.querySelectorAll('dialog[open],[aria-modal="true"],:popover-open')) {
      if (out.length >= 10) break;
      if (!el.checkVisibility()) continue;
      const type = el.matches(':popover-open') ? 'popover' : el.localName === 'dialog' ? 'dialog' : 'aria-modal';
      out.push({ selector: cssPath(el), type, modal: type === 'dialog' ? el.matches(':modal') : undefined, name: accName(el, '') });
    }
    return out;
  }
  // Width media queries found in readable stylesheets, and which of them match now (what the layout is actually doing).
  function breakpoints() {
    const seen = new Set();
    let budget = 30000;
    const walk = (rules) => {
      for (const r of rules) {
        if (--budget < 0 || seen.size >= 200) return;
        if (r instanceof CSSMediaRule && /width/i.test(r.media.mediaText)) seen.add(r.media.mediaText);
        if (r.cssRules && !(r instanceof CSSContainerRule)) walk(r.cssRules);
      }
    };
    for (const sh of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      if (sh.media.length && /width/i.test(sh.media.mediaText)) seen.add(sh.media.mediaText);
      safe(() => walk(sh.cssRules));
    }
    const matched = [...seen].filter((q) => safe(() => matchMedia(q).matches, false));
    return seen.size ? { matched: matched.slice(0, 20), total: seen.size } : undefined;
  }
  // Scrolled containers other than the page itself (menus, side panels, code blocks), at most 10.
  function scrolledContainers() {
    const out = [];
    for (const el of document.querySelectorAll('*')) {
      if ((el.scrollTop || el.scrollLeft) && el !== document.scrollingElement) {
        out.push({ selector: cssPath(el), x: Math.round(el.scrollLeft), y: Math.round(el.scrollTop), max: { x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight } });
        if (out.length >= 10) break;
      }
    }
    return out;
  }
  function pageState() {
    const st = {}, focus = activeElement(), dialogs = openDialogs(), scrolled = scrolledContainers();
    if (focus) st.focused = cssPath(focus);
    st.selection = selectedText();
    if (dialogs.length) st.dialogs = dialogs;
    st.breakpoints = breakpoints();
    st.zoom = { dpr: devicePixelRatio, scale: +visualViewport.scale.toFixed(2) };
    if (scrolled.length) st.scrolled = scrolled;
    return st;
  }

  // A JSON-safe copy of a user-supplied value of at most `max` characters. Cycles, functions, bigints and errors are
  // tamed; if it is still too big, strings and lists are cut harder; if that isn't enough, a preview replaces it.
  function capJson(v, max = 50000) {
    const plain = (x, lim, d = 0, path = new Set()) => {
      const t = typeof x;
      if (x == null || t === 'boolean') return x;
      if (t === 'number') return Number.isFinite(x) ? x : String(x);
      if (t === 'string') return trunc(x, lim.str);
      if (t === 'bigint') return String(x);
      if (t !== 'object') return undefined; // functions, symbols
      if (path.has(x)) return '[Circular]';
      if (x instanceof Error) return { name: x.name, message: trunc(x.message, lim.str), stack: trunc(x.stack, lim.str) };
      if (d >= lim.depth) return Array.isArray(x) ? `[Array(${x.length})]` : '[Object]';
      path.add(x);
      try {
        if (typeof x.toJSON === 'function') return plain(x.toJSON(), lim, d + 1, path);
        if (Array.isArray(x)) {
          const a = x.slice(0, lim.arr).map((i) => { const r = plain(i, lim, d + 1, path); return r === undefined ? null : r; });
          if (x.length > lim.arr) a.push(`… +${x.length - lim.arr} more`);
          return a;
        }
        const o = {}, keys = Object.keys(x);
        for (const k of keys.slice(0, lim.arr * 2)) { const r = plain(x[k], lim, d + 1, path); if (r !== undefined) o[k] = r; }
        if (keys.length > lim.arr * 2) o['…'] = `+${keys.length - lim.arr * 2} more keys`;
        return o;
      } catch { return '[Unserializable]'; } finally { path.delete(x); }
    };
    const tiers = [{ str: 4000, arr: 200, depth: 8 }, { str: 300, arr: 25, depth: 5 }];
    let json;
    for (const lim of tiers) {
      const out = plain(v, lim);
      json = JSON.stringify(out);
      if (json === undefined || json.length <= max) return out;
    }
    return { truncated: true, bytes: json.length, preview: json.slice(0, 2000) };
  }

  // The report without screenshot/dom metadata (send() adds those). See docs/report-format.md.
  function buildReport() {
    let meta, user;
    try { meta = val(cfg.meta); } catch (e) { meta = { error: errText(e) }; }
    try { user = val(cfg.user); } catch {}
    let context;
    try { context = capJson(val(cfg.context)); } catch (e) { context = { error: errText(e) }; }
    return {
      schema: SCHEMA, generator: 'barnacle', version: VERSION,
      id: uid(), createdAt: now(),
      notes: S.notes,
      page: { url: redactUrl(location.href), title: document.title, referrer: redactUrl(document.referrer) || undefined, state: safe(pageState) },
      annotations: S.annotations.map((a, i) => ({ n: i + 1, ...a, url: redactUrl(a.url), bbox: bbox(a), mark: null })),
      environment: environment(),
      errors: buf.errors.slice(),
      console: buf.console.slice(),
      network: buf.network.slice(),
      breadcrumbs: buf.breadcrumbs.slice(),
      performance: performanceInfo(),
      storage: storageInfo(),
      turmeric: turmericInfo(),
      meta, user, context: context == null ? undefined : context,
    };
  }

  function markdown(r) {
    const here = redactUrl(currentUrl());
    const L = [`# Feedback: ${r.page.title || r.page.url}`, r.page.url, `${r.createdAt} · ${r.environment.viewport.width}×${r.environment.viewport.height} · ${r.environment.userAgent}`];
    if (r.turmeric && r.turmeric.sessionId) L.push(`Replay: ${r.turmeric.url || 'turmeric session ' + r.turmeric.sessionId}`);
    L.push('');
    if (r.notes) L.push(r.notes, '');
    for (const a of r.annotations) {
      L.push(`## ${a.n}. ${a.kind[0].toUpperCase() + a.kind.slice(1)} (${a.tool})`);
      if (a.quote) L.push('> ' + trunc(a.quote.exact.replace(/\s+/g, ' ').trim(), 300));
      L.push(a.comment || '_no comment_');
      const p = a.targets && a.targets.primary;
      if (p) {
        const fw = p.framework;
        const comp = fw && [fw.react && 'React: ' + fw.react.components.slice(0, 3).join(' ‹ ') + (fw.react.source ? ` @ ${fw.react.source}` : ''), fw.vue && 'Vue: ' + fw.vue.components.slice(0, 3).join(' ‹ ') + (fw.vue.file ? ` @ ${fw.vue.file}` : ''), fw.svelte && `Svelte: ${fw.svelte.file}:${fw.svelte.line}`, fw.angular && 'Angular: ' + fw.angular.component].filter(Boolean).join('; ');
        L.push(`- Target: \`${p.selector}\`${p.text ? ` "${trunc(p.text, 80)}"` : ''}`);
        if (comp) L.push(`- Component: ${comp}`);
      }
      if (a.url !== here) L.push(`- Page: ${a.url}`);
      L.push('');
    }
    const failed = r.network.filter((n) => n.ok === false || n.error);
    L.push('---', countsLine(captureCounts(r.errors, r.console, r.network)));
    for (const e of r.errors.slice(-5)) L.push(`- ${e.type}: ${trunc(e.message || e.url, 200)}${e.count ? ` (×${e.count})` : ''}`);
    for (const n of failed.slice(-5)) L.push(`- ${n.method} ${n.url} → ${n.status || n.error}${n.traceId ? ` (trace ${n.traceId})` : ''}`);
    return L.join('\n');
  }

  // ---------------------------------------------------------------- screenshots & snapshot
  let ttPolicy = null;
  function trustedScriptURL(u) {
    if (!ttPolicy) ttPolicy = safe(() => window.trustedTypes.createPolicy('barnacle', { createScriptURL: (x) => x }), null);
    return ttPolicy ? ttPolicy.createScriptURL(u) : u;
  }
  function loadHtml2canvas() {
    const get = () => window.html2canvas && (window.html2canvas.default || window.html2canvas);
    if (get()) return Promise.resolve(get());
    return new Promise((res, rej) => {
      // The UMD build registers with an AMD loader instead of window when one is present.
      const amd = window.define; if (amd && amd.amd) window.define = undefined;
      const s = document.createElement('script');
      const done = () => { if (amd) window.define = amd; };
      s.onload = () => { done(); get() ? res(get()) : rej(new Error('html2canvas did not load')); };
      s.onerror = () => { done(); rej(new Error('could not load ' + cfg.html2canvasUrl)); };
      try { s.src = trustedScriptURL(cfg.html2canvasUrl); } catch (e) { done(); rej(e); return; }
      (document.head || document.documentElement).append(s);
    });
  }

  async function domShot() {
    const h2c = await loadHtml2canvas();
    const de = document.documentElement, body = document.body;
    const w = Math.max(de.scrollWidth, body ? body.scrollWidth : 0);
    const H = Math.min(Math.max(de.scrollHeight, body ? body.scrollHeight : 0), 15000);
    let scale = Math.min(devicePixelRatio || 1, 2);
    if (w * H * scale * scale > 30e6) scale = Math.sqrt(30e6 / (w * H));
    const bg = getComputedStyle(body || de).backgroundColor;
    const canvas = await h2c(body || de, {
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
      // The live overlay is already in the captured pixels.
      return { canvas, ox: scrollX, oy: scrollY, scale: v.videoWidth / innerWidth, burned: true };
    } finally { stream.getTracks().forEach((t) => t.stop()); ui.chrome.style.display = ''; }
  }

  function burn(shot, list) {
    const ctx = shot.canvas.getContext('2d');
    ctx.save();
    ctx.setTransform(shot.scale, 0, 0, shot.scale, -shot.ox * shot.scale, -shot.oy * shot.scale); // html2canvas leaves its own transform set
    for (const a of list) {
      canvasShapes(ctx, prims(a.tool, a.geometry), a.color);
      const [x, y] = anchor(a);
      ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fillStyle = a.color; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = `600 12px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(S.annotations.findIndex((x) => x.id === a.id) + 1), x, y + 0.5);
    }
    ctx.restore();
  }

  const toBlob = (c) => new Promise((r) => c.toBlob(r, 'image/png'));

  // A crop around each mark that's on the current page: [{ n, id, name, blob }].
  async function cropMarks(shot, list) {
    const out = [];
    const cw = shot.canvas.width, ch = shot.canvas.height, pad = 48;
    for (const a of list) {
      const b = bbox(a), n = S.annotations.findIndex((x) => x.id === a.id) + 1;
      const x0 = (b.x - pad - shot.ox) * shot.scale, y0 = (b.y - pad - shot.oy) * shot.scale;
      const x = Math.max(0, x0), y = Math.max(0, y0);
      const w = Math.min(cw, x0 + (b.width + pad * 2) * shot.scale) - x;
      const hh = Math.min(ch, y0 + (b.height + pad * 2) * shot.scale) - y;
      if (w < 4 || hh < 4) continue;
      const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(hh);
      c.getContext('2d').drawImage(shot.canvas, x, y, w, hh, 0, 0, c.width, c.height);
      out.push({ n, id: a.id, name: `mark-${n}.png`, blob: await toBlob(c) });
    }
    return out;
  }

  // CSS text of constructable stylesheets as <style> elements (document.adoptedStyleSheets and shadow roots').
  function adoptedStyles(doc, sheets) {
    const out = [];
    for (const sh of sheets) {
      const css = safe(() => [...sh.cssRules].map((r) => r.cssText).join('\n'), '');
      if (sh.disabled || !css) continue;
      const st = doc.createElement('style');
      st.setAttribute('data-barnacle-adopted', '');
      if (sh.media.mediaText) st.setAttribute('media', sh.media.mediaText);
      st.textContent = css.replace(/<\/style/gi, '<\\/style');
      out.push(st);
    }
    return out;
  }

  // Copies state that cloning loses from `live` (an element or shadow root) into its clone `copy`, which has the
  // same structure: form values, CSSOM-only rules, adopted stylesheets and open shadow roots (recursively, as
  // serializable shadow roots collected in `roots`). Redactions are applied to each root once it is complete.
  function mirror(doc, live, copy, adopted, roots) {
    const L = live.querySelectorAll('*'), C = copy.querySelectorAll('*');
    for (let i = 0; i < L.length && i < C.length; i++) {
      const el = L[i], c = C[i];
      switch (el.localName) {
        case 'textarea': c.textContent = el.value; break;
        case 'select': [...c.options].forEach((o, j) => { if (el.options[j] && el.options[j].selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); }); break;
        case 'input':
          if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked) c.setAttribute('checked', ''); else c.removeAttribute('checked'); }
          else if (el.type !== 'file') c.setAttribute('value', el.value);
          break;
        // CSS-in-JS libraries insert rules through the CSSOM, which outerHTML misses.
        case 'style': safe(() => { if (!el.textContent.trim() && el.sheet && el.sheet.cssRules.length) c.textContent = [...el.sheet.cssRules].map((r) => r.cssText).join('\n'); }); break;
        case 'script': if (!el.src && el.textContent.length > 500) c.textContent = `/* barnacle: inline script omitted (${el.textContent.length} chars) */`; break;
      }
      const sr = el.shadowRoot;
      if (sr && el !== host) {
        try {
          // A clonable shadow root was already cloned by importNode; otherwise build one.
          let copyRoot = c.shadowRoot;
          if (!copyRoot) { copyRoot = c.attachShadow({ mode: 'open', serializable: true }); for (const n of sr.childNodes) copyRoot.append(doc.importNode(n, true)); }
          roots.push(copyRoot);
          mirror(doc, sr, copyRoot, sr.adoptedStyleSheets, roots);
        } catch {}
      }
    }
    // Adopted sheets come after the others in the cascade: append them last.
    const extra = adoptedStyles(doc, adopted);
    if (live.nodeType === 11) copy.append(...extra); // a shadow root
    else { const head = copy.querySelector('head') || copy; head.append(...extra); }
    if (live.nodeType === 11) scrub(copy);
  }

  // The live DOM as an HTML string, built from an inert copy (no loads, no custom element constructors).
  function domSnapshot() {
    const de = document.documentElement;
    const doc = document.implementation.createHTMLDocument('');
    const clone = doc.importNode(de, true);
    const roots = [];
    mirror(doc, de, clone, document.adoptedStyleSheets, roots);
    scrub(clone);
    const ours = clone.querySelector('barnacle-feedback'); if (ours) ours.remove();
    const head = clone.querySelector('head');
    if (head) { const base = doc.createElement('base'); base.setAttribute('href', location.href); head.prepend(base); }
    // getHTML() serializes the children only, with shadow roots as <template shadowrootmode> (declarative shadow DOM).
    const tag = clone.cloneNode(false).outerHTML;
    const html = tag.slice(0, tag.lastIndexOf('</')) + clone.getHTML({ serializableShadowRoots: true, shadowRoots: roots }) + '</html>';
    return trunc('<!DOCTYPE html>\n' + html, 8e6);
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
      fd.append('url', b.report.page.url);
      fd.append('title', trunc(document.title, 500));
      fd.append('count', String(b.report.annotations.length));
      fd.append('report', new Blob([JSON.stringify(b.report, null, 1)], { type: 'application/json' }), 'report.json');
      if (b.screenshot) fd.append('screenshot', b.screenshot, 'screenshot.png');
      if (b.dom) fd.append('dom', new Blob([b.dom], { type: 'text/html' }), 'dom.html');
      b.marks.slice(0, 17).forEach((m) => fd.append('marks', m.blob, m.name));
      const same = new URL(d.url, location.href).origin === location.origin;
      const res = await nativeFetch(d.url, { method: 'POST', body: fd, mode: same ? 'same-origin' : 'no-cors', credentials: same ? 'include' : 'omit', redirect: 'manual' });
      if (same && res.type !== 'opaqueredirect' && !res.ok) throw new Error(`HTTP ${res.status}: ${trunc(await res.text(), 200)}`);
      return same ? 'stored' : 'sent (cross-origin, unconfirmed)';
    },
    async webhook(d, b) {
      const body = { ...b.report, markdown: b.markdown };
      if (d.attachments !== false) body.attachments = await b.attachments();
      const res = await nativeFetch(d.url, { method: d.method || 'POST', headers: { 'content-type': 'application/json', ...(d.headers || {}) }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return 'delivered';
    },
    async function(d, b) { await d.fn(b.report, { screenshot: b.screenshot, marks: b.marks, dom: b.dom, markdown: b.markdown }); return 'handled'; },
    async download(d, b) {
      const body = { ...b.report, markdown: b.markdown, attachments: await b.attachments() };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 1)], { type: 'application/json' }));
      a.download = `feedback-${b.report.createdAt.replace(/[:.]/g, '-')}.json`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      return 'downloaded';
    },
    // Chrome wants a focused document; after a slow screenshot or with devtools focused this can fail.
    async clipboard(d, b) {
      const { console: _c, network: _n, ...lean } = b.report;
      await navigator.clipboard.writeText(b.markdown + '\n\n```json\n' + JSON.stringify(lean, null, 1) + '\n```\n');
      return 'copied';
    },
  };

  async function capture() {
    await turmericReady();
    const report = buildReport();
    const here = S.annotations.filter((a) => a.url === currentUrl());
    let screenshot = null, marks = [];
    if (cfg.screenshot === 'off') report.screenshot = { mode: 'off' };
    else {
      try {
        const shot = cfg.screenshot === 'tab' ? await tabShot() : await domShot();
        // Marks whose element isn't on screen have nothing under them to show: no burn, no crop.
        const placed = here.map((a) => [a, shift(a, !shot.burned)]).filter(([a]) => !hidden(a)).map(([a, d]) => moved(a, d));
        if (!shot.burned) burn(shot, placed);
        marks = await cropMarks(shot, placed);
        screenshot = await toBlob(shot.canvas);
        report.screenshot = { mode: cfg.screenshot, width: shot.canvas.width, height: shot.canvas.height, scale: +shot.scale.toFixed(3), origin: { x: shot.ox, y: shot.oy } };
        const byId = Object.fromEntries(marks.map((m) => [m.id, m.name]));
        for (const a of report.annotations) a.mark = byId[a.id] || null;
      } catch (e) { report.screenshot = { mode: cfg.screenshot, error: errText(e) }; }
    }
    let dom = null;
    if (cfg.domSnapshot) {
      try { dom = domSnapshot(); report.dom = { bytes: dom.length }; } catch (e) { report.dom = { error: errText(e) }; }
    }
    let att;
    const attachments = () => (att = att || (async () => ({
      screenshot: screenshot ? await blobToDataURL(screenshot) : undefined,
      marks: await Promise.all(marks.map(async (m) => ({ n: m.n, name: m.name, dataUrl: await blobToDataURL(m.blob) }))),
      dom: dom || undefined,
    }))());
    return { report, markdown: markdown(report), screenshot, marks, dom, attachments };
  }

  // ---------------------------------------------------------------- API
  const api = {
    version: VERSION,
    init(opts) { configure(opts); if (ui.ready) render(); return api; },
    open() { mount(); S.open = true; render(); },
    close() { S.open = false; S.editing = null; S.drawing = null; hideBubble(); render(); },
    toggle() { S.open ? api.close() : api.open(); },
    report: () => buildReport(),
    clear() { S.annotations = []; S.notes = ''; save(); render(); },
    async send() {
      if (S.busy) return undefined;
      S.busy = true; S.editing = null; ui.status = { text: 'Capturing…' }; render();
      try {
        const bundle = await capture();
        ui.status = { text: 'Sending…' }; renderChrome();
        const results = [];
        for (const d of destinations()) {
          const key = destLabel(d);
          if (S.delivered.has(key)) { results.push({ d, ok: true, msg: 'already sent' }); continue; }
          const sender = SENDERS[d.type];
          if (!sender) { results.push({ d, ok: false, msg: `unknown destination type "${d.type}"` }); continue; }
          try { results.push({ d, ok: true, msg: await sender(d, bundle) }); S.delivered.add(key); }
          catch (e) { results.push({ d, ok: false, msg: errText(e) }); }
        }
        const ok = results.every((r) => r.ok);
        ui.status = { cls: ok ? 'ok' : 'err', text: results.map((r) => `${r.ok ? '✓' : '✗'} ${destLabel(r.d)}: ${r.msg}`).join('\n') };
        if (ok) { turmericCapture(bundle.report); S.annotations = []; S.notes = ''; save(); toast('Feedback sent ✓'); }
        if (cfg.onSend) try { cfg.onSend(bundle.report, results); } catch {}
        return { ok, results, report: bundle.report };
      } catch (e) {
        ui.status = { cls: 'err', text: '✗ could not capture: ' + errText(e) };
        return { ok: false, results: [], error: errText(e) };
      } finally { S.busy = false; render(); }
    },
  };
  window.Barnacle = api;

  const boot = () => { mount(); if (S.annotations.length && safe(() => sessionStorage.getItem(KEY.open), null) === '1') api.open(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
