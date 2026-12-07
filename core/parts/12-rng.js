/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 12-rng.js =====
 * 可复现伪随机数生成器（mulberry32）。L2 逻辑层禁止使用 Math.random()。
 * 约定：BHB.rng(seed) 返回一个无状态函数 next => [0,1)，并可附带工具方法。
 * 同一 seed → 同一序列；比赛/回放必须靠它复现（契约 §2.3 确定性保证）。
 */
(function (BHB) {
  'use strict';

  // 把任意字符串/数字散成 32 位无符号整数种子（xfnv1a）
  function hashSeed(seed) {
    if (typeof seed === 'string') {
      var h = 2166136261 >>> 0;
      for (var i = 0; i < seed.length; i++) {
        h ^= seed.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }
    if (typeof seed === 'number') {
      // 用位混淆把任意整数映射成不同的 32 位初值，避免相邻 seed 出相近序列
      var x = (seed >>> 0) || 1;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      return x >>> 0;
    }
    // 兜底：用当前时间散列（非确定，仅当调用方没给 seed 时）
    return hashSeed(Date.now() + ':' + Math.floor(performanceNow()));
  }

  function performanceNow() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
  }

  // 工厂：返回一个 RNG 实例
  function create(seed) {
    var s = typeof seed === 'number' || typeof seed === 'string'
      ? hashSeed(seed)
      : hashSeed(Date.now());
    var state = s >>> 0;

    // mulberry32 核心
    function next() {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    var rng = next;

    // —— 实例方法（挂在函数对象上，保持 BHB.rng(seed) 返回可调用的 next）——
    rng.seed = s >>> 0;

    rng.int = function (lo, hi) {
      // 闭区间 [lo, hi]
      return lo + Math.floor(next() * (hi - lo + 1));
    };
    rng.range = function (lo, hi) {
      // [lo, hi)
      return lo + next() * (hi - lo);
    };
    rng.chance = function (p) {
      if (p <= 0) return false;
      if (p >= 1) return true;
      return next() < p;
    };
    rng.pick = function (arr) {
      if (!arr || arr.length === 0) return null;
      return arr[Math.floor(next() * arr.length)];
    };
    rng.shuffle = function (arr) {
      var a = arr.slice();
      for (var i = a.length - 1; i > 0; i--) {
        var j = Math.floor(next() * (i + 1));
        var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
      }
      return a;
    };
    rng.getState = function () { return state >>> 0; };
    rng.setState = function (st) { state = (st >>> 0); return rng; };

    return rng;
  }

  // 顶层便捷入口：BHB.rng(seed) → 可调用的 next 函数（带方法）
  BHB.rng = create;

  BHB.register('RNG', [], null, { create: create });
})(window.BHB = window.BHB || {});
