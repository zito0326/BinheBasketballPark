/* ===== core/runtime.js =====
 * 浏览器环境适配层。
 * build/parts 下的逻辑模块全部是 (function(BHB){...})(window.BHB = window.BHB||{}) 形态，
 * 这里补出 window / localStorage / document 三个最小全局，使它们在小程序 JSCore 里
 * 无需改动一行即可运行。
 *
 * 【真机关键修复 2026-12-05】window 必须挂在模块裸引用能解析到的全局对象上。
 * 真机微信里 `global` 存在但与模块全局作用域（globalThis）不是同一对象，
 * 旧写法优先取 `global` → 把 window 挂到 global 上 → 模块里裸 `window.BHB` 仍报
 * "window is not defined" → 00-namespace.js 加载即抛错 → 核心层全断 → 白屏。
 * Node 下 global === globalThis 故不复现（此前校验全绿却真机白屏的原因）。
 * 现优先取 globalThis，并同时在 global 上补挂，双保险。
 *
 * localStorage 优先映射到 wx 同步存储；wx 不存在时降级为内存 Map（Node 无头验证用）。
 * document 只提供桩：逻辑模块的 DOM helper（Util.el / DataStore.downloadExport）
 * 不在引擎主流程中调用；视图层已由小程序原生 WXML 重写。
 */
/* 关键：优先 globalThis（模块裸标识符解析得到的全局），回退 global / this */
var g = (typeof globalThis !== 'undefined') ? globalThis
      : (typeof global !== 'undefined') ? global
      : (function () { return this; })();

var hasWx = (typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function');
var memStore = Object.create(null);

function allKeys() {
  if (hasWx) {
    try {
      var info = wx.getStorageInfoSync();
      return (info && info.keys) ? info.keys.slice() : [];
    } catch (e) { return []; }
  }
  return Object.keys(memStore);
}

function getItem(k) {
  var v;
  if (hasWx) {
    try { v = wx.getStorageSync(k); } catch (e) { return null; }
  } else {
    v = memStore[k];
  }
  return (v === '' || v === null || v === undefined) ? null : v;
}

function setItem(k, v) {
  var s = String(v);
  if (hasWx) {
    try { wx.setStorageSync(k, s); } catch (e) { memStore[k] = s; }
  } else {
    memStore[k] = s;
  }
}

function removeItem(k) {
  if (hasWx) {
    try { wx.removeStorageSync(k); } catch (e) {}
  }
  delete memStore[k];
}

var storage = {
  getItem: getItem,
  setItem: setItem,
  removeItem: removeItem,
  clear: function () {
    if (hasWx) { try { wx.clearStorageSync(); } catch (e) {} }
    memStore = Object.create(null);
  },
  key: function (i) {
    var ks = allKeys();
    return (i >= 0 && i < ks.length) ? ks[i] : null;
  }
};

try {
  Object.defineProperty(storage, 'length', {
    configurable: true,
    get: function () { return allKeys().length; }
  });
} catch (e) {
  storage.length = 0;
}

function stubNode() {
  return {
    style: {}, dataset: {}, children: [],
    className: '', textContent: '', innerHTML: '', value: '',
    setAttribute: function () {}, getAttribute: function () { return null; },
    appendChild: function (c) { this.children.push(c); return c; },
    removeChild: function () {}, insertBefore: function () {},
    addEventListener: function () {}, removeEventListener: function () {},
    click: function () {}, focus: function () {},
    classList: { add: function () {}, remove: function () {}, contains: function () { return false; } },
    parentNode: null, firstChild: null, href: '', download: ''
  };
}

var docStub = {
  readyState: 'complete',
  createElement: stubNode,
  createElementNS: stubNode,
  createTextNode: function (s) { return { textContent: String(s), nodeType: 3 }; },
  getElementById: function () { return null; },
  querySelector: function () { return null; },
  querySelectorAll: function () { return []; },
  addEventListener: function () {},
  removeEventListener: function () {},
  body: stubNode(),
  documentElement: stubNode()
};

g.window = g;
g.localStorage = storage;
g.document = docStub;
if (!g.navigator) g.navigator = { userAgent: 'WeChatMiniProgram' };
if (!g.location) g.location = { hash: '', replace: function () {} };

/* 双保险：真机 `global` 若与模块全局不同步，也在其上补挂一份，避免裸引用落空 */
try {
  if (typeof global !== 'undefined' && global && global !== g) {
    global.window = g;
    global.localStorage = storage;
    global.document = docStub;
    if (!global.navigator) global.navigator = g.navigator;
    if (!global.location) global.location = g.location;
  }
} catch (e) {}

module.exports = {
  global: g,
  window: g,
  localStorage: storage,
  document: docStub
};
