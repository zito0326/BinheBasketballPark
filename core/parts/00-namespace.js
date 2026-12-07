/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 00-namespace.js =====
 * 全局命名空间 BHB + 模块注册器。
 * 职责：建立唯一全局对象、版本号、依赖登记与启动引导。
 * 所有 part 文件都用 IIFE 挂在 window.BHB 上；本文件最先拼接。
 * 为支持 Node 下的语法/契约自测，浏览器外临时把 window 指到 globalThis。
 */
(function (BHB) {
  'use strict';

  // —— 让拼接脚本在 Node 下也能加载（仅自测用，浏览器无副作用）——
  if (typeof window === 'undefined') {
    globalThis.window = globalThis;
  }

  // 单例：window.BHB 已存在则复用（保留已注册的模块），否则新建
  if (!window.BHB) window.BHB = {};
  var NS = window.BHB;

  NS.VERSION = '1.0.0';
  NS.SCHEMA_VERSION = 3;            // v3=区间属性(V1.4路线A)，与 05-constants C.SCHEMA_VERSION 同步
  NS._mods = NS._mods || {};       // 模块登记表：{ name: { deps, init, fn } }
  NS._booted = false;

  /**
   * 登记一个模块。引擎层/渲染层在 IIFE 末尾调用。
   * @param {string} name   模块名（如 'GameEngine'），作为 BHB[name] 的键
   * @param {string[]} deps  依赖的模块名（数字前缀更小的那些）
   * @param {function} init  可选。BHB.boot() 时按依赖顺序执行
   * @param {object} [mod]   模块对象（可省略，省略时由 BHB[name] 提供）
   */
  NS.register = function (name, deps, init, mod) {
    if (!name || typeof name !== 'string') throw new Error('BHB.register: name required');
    NS._mods[name] = {
      deps: Array.isArray(deps) ? deps : [],
      init: typeof init === 'function' ? init : null,
      fn: mod || null
    };
    if (mod) NS[name] = mod;
    return mod;
  };

  /**
   * 取依赖模块，缺失即抛错（把拼接顺序/命名错误暴露在启动瞬间）。
   * @param {string} name
   * @returns {*}
   */
  NS.require = function (name) {
    if (NS[name] === undefined || NS[name] === null) {
      throw new Error('BHB.require: 模块 "' + name + '" 尚未挂载，请检查拼接顺序');
    }
    return NS[name];
  };

  /**
   * 启动引导：校验依赖闭环，按拓扑顺序执行各模块 init。
   * 幂等：重复调用只执行一次。
   * @returns {{ok:boolean, booted:string[], missing:string[]}}
   */
  NS.boot = function () {
    if (NS._booted) return { ok: true, booted: [], missing: [] };
    var order = [];
    var visiting = {};
    var done = {};
    var missing = [];

    function resolve(name) {
      if (done[name]) return;
      if (visiting[name]) throw new Error('BHB.boot: 检测到循环依赖 "' + name + '"');
      visiting[name] = true;
      var m = NS._mods[name];
      if (!m) { missing.push(name); visiting[name] = false; return; }
      m.deps.forEach(function (d) {
        if (NS._mods[d]) resolve(d);
        else if (NS[d] === undefined) missing.push(d);
      });
      visiting[name] = false;
      done[name] = true;
      order.push(name);
    }

    Object.keys(NS._mods).forEach(resolve);

    if (missing.length) {
      return { ok: false, booted: [], missing: missing };
    }

    order.forEach(function (name) {
      var m = NS._mods[name];
      if (m.init) m.init(NS);
    });
    NS._booted = true;
    return { ok: true, booted: order, missing: [] };
  };

  // 自测钩子：导出到 module.exports（Node 下可用），浏览器忽略
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = NS;
  }
})(window.BHB = window.BHB || {});
