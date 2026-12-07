/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 10-util.js =====
 * 通用工具 BHB.Util。无业务语义：数学、随机、格式化、DOM helper、事件委托。
 * 依赖 05-constants（C）、12-rng（BHB.rng）；不直接碰 DOM 之外的全局。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var rng = BHB.rng;

  /** 钳制到 [lo, hi] */
  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  /** 线性插值 */
  function lerp(a, b, t) { return a + (b - a) * t; }

  /** 缓动 easeOutCubic，t∈[0,1] */
  function easeOut(t) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    var u = 1 - t;
    return 1 - u * u * u;
  }

  /** 保留 n 位小数（返回 number，非字符串） */
  function round(v, digits) {
    var d = digits == null ? 0 : digits;
    var p = Math.pow(10, d);
    return Math.round((v + Number.EPSILON) * p) / p;
  }

  /** RFC4122 v4 UUID（优先 crypto，回退到 Math.random） */
  function uuid() {
    var c = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
    if (c) {
      var b = new Uint8Array(16);
      c.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      var h = function (n) { return ('0' + n.toString(16)).slice(-2); };
      return b[0].toString(16) + b[1].toString(16) + b[2].toString(16) + b[3].toString(16) +
        '-' + b[4].toString(16) + b[5].toString(16) + '-' + h(b[6]) + h(b[7]) + '-' +
        h(b[8]) + h(b[9]) + '-' + b[10].toString(16) + b[11].toString(16) +
        b[12].toString(16) + b[13].toString(16) + b[14].toString(16) + b[15].toString(16);
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (cc) {
      var r = (Math.random() * 16) | 0;
      var v = cc === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  /** 深拷贝（仅 JSON 安全值；含 Date 时退化为 toString） */
  function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    return JSON.parse(JSON.stringify(obj));
  }

  /** Fisher-Yates 洗牌，返回新数组 */
  function shuffle(arr) {
    return (rng && rng(1) ? rng : BHB.rng)(Date.now()).shuffle(arr);
  }

  /** 加权随机取一个；weights 全 0 / 空数组返回 items[0] */
  function weightedPick(items, weights, rand) {
    if (!items || !items.length) return null;
    var r = rand || (rng ? rng(1) : BHB.rng(1));
    var total = 0, i;
    for (i = 0; i < weights.length; i++) total += (weights[i] > 0 ? weights[i] : 0);
    if (total <= 0) return items[0];
    var roll = r() * total;
    for (i = 0; i < items.length; i++) {
      var w = weights[i] > 0 ? weights[i] : 0;
      roll -= w;
      if (roll <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  /** 数组稳定降序排序，返回新数组 */
  function sortByDesc(arr, keyFn) {
    return arr.slice().sort(function (a, b) {
      var ka = keyFn(a), kb = keyFn(b);
      return kb - ka;
    });
  }

  /** 构造带 code 的 Error，便于 UI 分类处理 */
  function err(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  /** 姓名 → 显示缩写（中文取末两字，英文取首字母，长度 ≤2） */
  function initials(name) {
    if (!name) return '?';
    var s = String(name).trim();
    if (/^[\u4e00-\u9fa5]+$/.test(s)) {
      // 中文：去空格后取末两字
      return s.slice(-2);
    }
    if (/^[\x00-\x7f]+$/.test(s)) {
      var parts = s.split(/\s+/).filter(Boolean);
      if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
      return s.slice(0, 2).toUpperCase();
    }
    return s.slice(-2);
  }

  /** 由 id 稳定哈希出 HSL 底色（无头像时的文字 Logo 底色） */
  function hashColor(id) {
    var h = 0, s = String(id || '');
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
    var hue = h % 360;
    return 'hsl(' + hue + ', 62%, 52%)';
  }

  /** 秒/模拟秒数 → "MM:SS" */
  function fmtClock(sec) {
    var n = Math.max(0, Math.floor(sec));
    var m = Math.floor(n / 60);
    var s = n % 60;
    return (m < 10 ? '0' + m : m) + ':' + (s < 10 ? '0' + s : s);
  }

  /** 小数 → 百分比字符串，如 0.4567 → "45.7%"；分母 0 返回 "-" */
  function fmtPct(v, digits) {
    if (v == null || isNaN(v)) return '-';
    var d = digits == null ? 1 : digits;
    return (round(v * 100, d)) + '%';
  }

  /** 数字千分位 / 普通格式化（防 NaN 显示） */
  function fmtNum(v, digits) {
    if (v == null || isNaN(v)) return '0';
    return round(v, digits == null ? 0 : digits).toLocaleString('en-US');
  }

  /** 当前 ISO 时间戳串 */
  function nowISO() {
    try { return new Date().toISOString(); } catch (e) { return String(Date.now()); }
  }

  /** 创建 DOM 元素。attrs.text 走 textContent（安全）；attrs.html 走 innerHTML（仅内部可信串） */
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null) return;
      if (k === 'class') node.className = v;
      else if (k === 'id') node.id = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'dataset') { Object.keys(v).forEach(function (dk) { node.dataset[dk] = v[dk]; }); }
      else if (k === 'style' && typeof v === 'object') { Object.assign(node.style, v); }
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k in node) {
        try { node[k] = v; } catch (e) { node.setAttribute(k, v); }
      } else {
        node.setAttribute(k, v);
      }
    });
    if (children) {
      (Array.isArray(children) ? children : [children]).forEach(function (c) {
        if (c == null) return;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      });
    }
    return node;
  }

  /** 事件委托：在 root 上为匹配 selector 的后代绑定 type 事件。返回解绑函数 */
  function delegate(root, type, selector, handler) {
    if (!root || !root.addEventListener) return function () {};
    var wrapped = function (e) {
      var target = e.target;
      while (target && target !== root) {
        if (target.matches && target.matches(selector)) {
          handler.call(target, e);
          return;
        }
        target = target.parentNode;
      }
    };
    root.addEventListener(type, wrapped);
    return function () { root.removeEventListener(type, wrapped); };
  }

  /** 节流 */
  function throttle(fn, ms) {
    var last = 0, timer = null, lastArgs = null;
    return function () {
      var now = Date.now();
      lastArgs = arguments;
      if (now - last >= ms) {
        last = now;
        fn.apply(null, lastArgs);
      } else if (!timer) {
        timer = setTimeout(function () {
          last = Date.now();
          timer = null;
          fn.apply(null, lastArgs);
        }, ms - (now - last));
      }
    };
  }

  /** 防抖 */
  function debounce(fn, ms) {
    var timer = null;
    return function () {
      var ctx = this, args = arguments;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, ms);
    };
  }

  var Util = {
    clamp: clamp, lerp: lerp, easeOut: easeOut, round: round,
    uuid: uuid, deepClone: deepClone, shuffle: shuffle, weightedPick: weightedPick,
    sortByDesc: sortByDesc, err: err,
    initials: initials, hashColor: hashColor,
    fmtClock: fmtClock, fmtPct: fmtPct, fmtNum: fmtNum, nowISO: nowISO,
    el: el, delegate: delegate, throttle: throttle, debounce: debounce
  };

  BHB.Util = Util;
  BHB.register('Util', ['C', 'RNG'], null, Util);
})(window.BHB = window.BHB || {});
