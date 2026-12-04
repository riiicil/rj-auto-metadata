const VOID_TAGS = new Set(['input', 'img', 'br', 'hr', 'meta', 'link']);

function decodeHtmlEntities(str) {
  return String(str)
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function escapeAttr(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function parseAttributes(attrText, el) {
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(attrText)) !== null) {
    const name = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4];
    const val = rawVal !== undefined ? decodeHtmlEntities(rawVal) : '';
    el.setAttribute(name, val);
  }
}

function parseHtmlIntoChildren(html, ownerDoc, parentEl) {
  const tokens = String(html || '').match(/<[^>]+>|[^<]+/g) || [];
  const stack = [parentEl];

  for (const token of tokens) {
    if (!token.startsWith('<')) {
      const top = stack[stack.length - 1];
      top.childNodes.push({ nodeType: 3, textContent: decodeHtmlEntities(token), parentNode: top });
      continue;
    }

    if (token.startsWith('<!--') || token.startsWith('<!')) {
      continue;
    }

    if (token.startsWith('</')) {
      const closeTag = token.slice(2, -1).trim().toLowerCase();
      while (stack.length > 1) {
        const popped = stack.pop();
        if (popped.tagName.toLowerCase() === closeTag) {
          break;
        }
      }
      continue;
    }

    const selfClosing = token.endsWith('/>');
    const inner = token.slice(1, selfClosing ? -2 : -1).trim();
    const spaceIdx = inner.search(/\s/);
    const tagName = (spaceIdx === -1 ? inner : inner.slice(0, spaceIdx)).toLowerCase();
    const attrPart = spaceIdx === -1 ? '' : inner.slice(spaceIdx + 1);

    const el = ownerDoc.createElement(tagName);
    if (attrPart) {
      parseAttributes(attrPart, el);
    }
    if (tagName === 'textarea' || tagName === 'title') {
      // Text content accumulates until closing tag
    }
    const currentParent = stack[stack.length - 1];
    currentParent.appendChild(el);

    if (!selfClosing && !VOID_TAGS.has(tagName)) {
      stack.push(el);
    }
  }
}

function camelFromDataAttr(attrName) {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function attrFromDatasetKey(key) {
  return 'data-' + key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

class ShimClassList {
  constructor(el) {
    this._el = el;
  }

  _set() {
    return new Set(
      String(this._el._attrs.get('class') || '')
        .split(/\s+/)
        .filter(Boolean)
    );
  }

  _commit(set) {
    this._el._attrs.set('class', Array.from(set).join(' '));
  }

  add(...names) {
    const s = this._set();
    names.filter(Boolean).forEach((n) => s.add(n));
    this._commit(s);
  }

  remove(...names) {
    const s = this._set();
    names.forEach((n) => s.delete(n));
    this._commit(s);
  }

  toggle(name, force) {
    const s = this._set();
    const shouldAdd = force !== undefined ? Boolean(force) : !s.has(name);
    if (shouldAdd) {
      s.add(name);
    } else {
      s.delete(name);
    }
    this._commit(s);
    return shouldAdd;
  }

  contains(name) {
    return this._set().has(name);
  }
}

function matchesSimpleSelector(el, simple) {
  if (!el || el.nodeType !== 1 || !simple) {
    return false;
  }
  let rest = simple.trim();
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) {
      return false;
    }
    rest = rest.slice(tagMatch[0].length);
  }

  while (rest.length > 0) {
    if (rest.startsWith('#')) {
      const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) {
        return false;
      }
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('.')) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !el.classList.contains(m[1])) {
        return false;
      }
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('[')) {
      const end = rest.indexOf(']');
      if (end === -1) {
        return false;
      }
      const expr = rest.slice(1, end).trim();
      rest = rest.slice(end + 1);
      const eqIdx = expr.indexOf('=');
      if (eqIdx === -1) {
        if (!el.hasAttribute(expr.toLowerCase())) {
          return false;
        }
      } else {
        const attr = expr.slice(0, eqIdx).trim().toLowerCase();
        const expected = expr.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (el.getAttribute(attr) !== expected) {
          return false;
        }
      }
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelectorParts(el, parts) {
  if (!matchesSimpleSelector(el, parts[parts.length - 1])) {
    return false;
  }
  let cur = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let matched = false;
    while (cur && cur.nodeType === 1) {
      if (matchesSimpleSelector(cur, parts[i])) {
        matched = true;
        cur = cur.parentNode;
        break;
      }
      cur = cur.parentNode;
    }
    if (!matched) {
      return false;
    }
  }
  return true;
}

export class ShimElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this._attrs = new Map();
    this._listeners = new Map();
    this.style = {};
    this._value = null;
    this._checked = false;
    this._disabled = false;
    this._hidden = false;
    this.scrollTop = 0;
    this.scrollHeight = 0;

    this.classList = new ShimClassList(this);
    this.dataset = new Proxy(
      {},
      {
        get: (_, prop) => {
          if (typeof prop !== 'string') {
            return undefined;
          }
          return this.getAttribute(attrFromDatasetKey(prop)) ?? undefined;
        },
        set: (_, prop, val) => {
          if (typeof prop === 'string') {
            this.setAttribute(attrFromDatasetKey(prop), String(val));
          }
          return true;
        }
      }
    );
  }

  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument?.body) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  get disabled() {
    return this._disabled;
  }

  set disabled(val) {
    this._disabled = Boolean(val);
    if (this._disabled) {
      this._attrs.set('disabled', '');
    } else {
      this._attrs.delete('disabled');
    }
  }

  get hidden() {
    return this._hidden;
  }

  set hidden(val) {
    this._hidden = Boolean(val);
    if (this._hidden) {
      this._attrs.set('hidden', '');
    } else {
      this._attrs.delete('hidden');
    }
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get firstElementChild() {
    return this.children[0] || null;
  }

  get id() {
    return this.getAttribute('id') || '';
  }

  set id(val) {
    this.setAttribute('id', String(val));
  }

  get className() {
    return this.getAttribute('class') || '';
  }

  set className(val) {
    this.setAttribute('class', String(val));
  }

  get title() {
    return this.getAttribute('title') || '';
  }

  set title(val) {
    if (val === null || val === undefined || val === '') {
      this.removeAttribute('title');
    } else {
      this.setAttribute('title', String(val));
    }
  }

  get value() {
    if (this._value !== null) {
      return this._value;
    }
    if (this.tagName === 'TEXTAREA') {
      return this.textContent;
    }
    return '';
  }

  set value(val) {
    const str = String(val ?? '');
    this._value = str;
    if (this.tagName === 'TEXTAREA') {
      this.textContent = str;
    } else {
      this._attrs.set('value', str);
    }
  }

  get checked() {
    return this._checked;
  }

  set checked(val) {
    this._checked = Boolean(val);
    if (this._checked) {
      this._attrs.set('checked', '');
    } else {
      this._attrs.delete('checked');
    }
  }

  get textContent() {
    return this.childNodes
      .map((n) => (n.nodeType === 3 ? n.textContent : n.textContent))
      .join('');
  }

  set textContent(val) {
    this.childNodes = [];
    if (val !== null && val !== undefined && String(val) !== '') {
      this.childNodes.push({ nodeType: 3, textContent: String(val), parentNode: this });
    }
    if (this.tagName === 'TEXTAREA') {
      this._value = String(val ?? '');
    }
  }

  get innerHTML() {
    return this.childNodes
      .map((node) => {
        if (node.nodeType === 3) {
          return node.textContent;
        }
        const tag = node.tagName.toLowerCase();
        const attrs = Array.from(node._attrs.entries())
          .map(([k, v]) => (v === '' ? k : `${k}="${escapeAttr(v)}"`))
          .join(' ');
        const open = attrs ? `<${tag} ${attrs}>` : `<${tag}>`;
        if (VOID_TAGS.has(tag)) {
          return open;
        }
        return `${open}${node.innerHTML}</${tag}>`;
      })
      .join('');
  }

  set innerHTML(html) {
    this.childNodes = [];
    parseHtmlIntoChildren(html, this.ownerDocument, this);
    if (this.tagName === 'TEXTAREA') {
      this._value = this.textContent;
    }
  }

  setAttribute(name, val) {
    const key = String(name).toLowerCase();
    const str = String(val ?? '');
    this._attrs.set(key, str);
    if (key === 'disabled') {
      this.disabled = true;
    } else if (key === 'hidden') {
      this.hidden = true;
    } else if (key === 'checked') {
      this._checked = true;
    } else if (key === 'value' && this.tagName !== 'TEXTAREA') {
      this._value = str;
    }
  }

  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this._attrs.has(key) ? this._attrs.get(key) : null;
  }

  hasAttribute(name) {
    return this._attrs.has(String(name).toLowerCase());
  }

  removeAttribute(name) {
    const key = String(name).toLowerCase();
    this._attrs.delete(key);
    if (key === 'disabled') {
      this.disabled = false;
    } else if (key === 'hidden') {
      this.hidden = false;
    } else if (key === 'checked') {
      this._checked = false;
    }
  }

  appendChild(child) {
    if (!child) {
      return null;
    }
    if (child.parentNode && Array.isArray(child.parentNode.childNodes)) {
      child.parentNode.childNodes = child.parentNode.childNodes.filter((n) => n !== child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    if (this.tagName === 'TEXTAREA' && child.nodeType === 3) {
      this._value = this.textContent;
    }
    return child;
  }

  insertBefore(newNode, refNode) {
    if (!newNode) {
      return null;
    }
    if (!refNode) {
      return this.appendChild(newNode);
    }
    if (newNode.parentNode && Array.isArray(newNode.parentNode.childNodes)) {
      newNode.parentNode.childNodes = newNode.parentNode.childNodes.filter((n) => n !== newNode);
    }
    newNode.parentNode = this;
    const idx = this.childNodes.indexOf(refNode);
    if (idx === -1) {
      this.childNodes.push(newNode);
    } else {
      this.childNodes.splice(idx, 0, newNode);
    }
    return newNode;
  }

  remove() {
    if (this.parentNode && Array.isArray(this.parentNode.childNodes)) {
      this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this);
      this.parentNode = null;
    }
  }

  contains(target) {
    if (this === target) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, new Set());
    }
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  dispatchEvent(evt) {
    const eventObj = evt && typeof evt === 'object' ? evt : { type: String(evt) };
    if (!eventObj.target) {
      eventObj.target = this;
    }
    eventObj.currentTarget = this;
    eventObj.preventDefault = eventObj.preventDefault || (() => {});
    let propagationStopped = false;
    eventObj.stopPropagation = () => {
      propagationStopped = true;
    };

    const set = this._listeners.get(eventObj.type);
    if (set) {
      for (const handler of [...set]) {
        handler(eventObj);
      }
    }
    if (!propagationStopped && eventObj.bubbles) {
      if (this.parentNode && this.parentNode.dispatchEvent) {
        this.parentNode.dispatchEvent(eventObj);
      } else if (this === this.ownerDocument?.body && this.ownerDocument?.dispatchEvent) {
        this.ownerDocument.dispatchEvent(eventObj);
      }
    }
    return true;
  }

  click() {
    if (this.disabled) {
      return;
    }
    if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') {
      this.checked = !this.checked;
      this.dispatchEvent({ type: 'change', bubbles: true, target: this });
    }
    this.dispatchEvent({ type: 'click', bubbles: true, target: this });
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  blur() {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  scrollIntoView() {}

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  closest(selector) {
    const selectors = String(selector || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    let cur = this;
    while (cur && cur.nodeType === 1) {
      for (const sel of selectors) {
        const parts = sel.split(/\s+/).filter(Boolean);
        if (matchesSelectorParts(cur, parts)) {
          return cur;
        }
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const selectors = String(selector || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        for (const sel of selectors) {
          const parts = sel.split(/\s+/).filter(Boolean);
          if (matchesSelectorParts(child, parts)) {
            out.push(child);
            break;
          }
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

export class ShimDocument {
  constructor() {
    this.nodeType = 9;
    this.readyState = 'complete';
    this.activeElement = null;
    this._listeners = new Map();
    this.body = new ShimElement('body', this);
  }

  createElement(tagName) {
    return new ShimElement(tagName, this);
  }

  getElementById(id) {
    return this.body.querySelector(`#${id}`);
  }

  querySelector(selector) {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector);
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, new Set());
    }
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  dispatchEvent(evt) {
    const set = this._listeners.get(evt?.type);
    if (set) {
      for (const handler of [...set]) {
        handler(evt);
      }
    }
    return true;
  }
}

/**
 * Install minimal pure-Node DOM globals and return a cleanup function.
 */
export function installDomGlobals({ rjMeta = null } = {}) {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevNoBoot = globalThis.__RJ_TEST_NO_AUTO_BOOT__;
  const prevCreateObjectURL = globalThis.URL?.createObjectURL;
  const prevRevokeObjectURL = globalThis.URL?.revokeObjectURL;
  const prevClipboard = globalThis.navigator?.clipboard;

  const doc = new ShimDocument();
  doc.body.innerHTML = `
    <header id="titlebar">
      <span id="appVersionTag">(v4.0.0)</span>
      <span id="routeBreadcrumb">Workspace</span>
    </header>
    <aside id="sidebar">
      <button type="button" class="nav-btn is-active" id="navWorkspaceBtn" data-route="workspace"></button>
      <button type="button" class="nav-btn" id="navResultsBtn" data-route="results"></button>
      <button type="button" class="nav-btn" id="navLogsBtn" data-route="logs"></button>
      <button type="button" class="nav-btn" id="navSettingsBtn" data-route="settings"></button>
      <button type="button" class="nav-btn" id="navAboutBtn" data-route="about"></button>
    </aside>
    <main id="mainStage">
      <div class="app-system-banners" id="appSystemBanners" hidden></div>
      <div id="appViewRoot"></div>
    </main>
    <div id="modalRoot" hidden></div>
    <div id="toastContainer"></div>
  `;

  const winListeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { hash: '#/' },
    rjMeta,
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) {
        winListeners.set(type, new Set());
      }
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (evt) => {
      const set = winListeners.get(evt?.type);
      if (set) {
        for (const fn of [...set]) {
          fn(evt);
        }
      }
      return true;
    }
  };
  doc.defaultView = win;

  let blobSeq = 0;
  const revokedUrls = [];
  const copiedTexts = [];

  if (globalThis.URL) {
    globalThis.URL.createObjectURL = () => {
      blobSeq += 1;
      return `blob:test/${blobSeq}`;
    };
    globalThis.URL.revokeObjectURL = (url) => {
      revokedUrls.push(url);
    };
  }

  try {
    if (globalThis.navigator) {
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            copiedTexts.push(String(text));
          }
        }
      });
    }
  } catch {
    // Ignore read-only navigator environments
  }

  globalThis.__RJ_TEST_NO_AUTO_BOOT__ = true;
  globalThis.document = doc;
  globalThis.window = win;

  return {
    document: doc,
    window: win,
    revokedUrls,
    copiedTexts,
    cleanup() {
      globalThis.document = prevDocument;
      globalThis.window = prevWindow;
      globalThis.__RJ_TEST_NO_AUTO_BOOT__ = prevNoBoot;
      if (globalThis.URL) {
        globalThis.URL.createObjectURL = prevCreateObjectURL;
        globalThis.URL.revokeObjectURL = prevRevokeObjectURL;
      }
      try {
        if (globalThis.navigator && prevClipboard !== undefined) {
          Object.defineProperty(globalThis.navigator, 'clipboard', {
            configurable: true,
            value: prevClipboard
          });
        }
      } catch {
        // Ignore cleanup restrictions
      }
    }
  };
}
