/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 15-eventbus.js =====
 * 极简发布订阅 BHB.Bus。UI ↔ 动画层解耦通道。
 * 支持通配频道 '*'（监听所有频道）；emit 内单订阅者异常被捕获，不阻断其余。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;

  var channels = {};       // channel -> [fn, fn, ...]
  var wildcard = [];       // '*' 订阅者，on('*', fn)

  /** 订阅某频道，返回取消订阅函数 */
  function on(channel, fn) {
    if (!channel || typeof fn !== 'function') return function () {};
    if (channel === '*') {
      wildcard.push(fn);
      return function () { off('*', fn); };
    }
    if (!channels[channel]) channels[channel] = [];
    channels[channel].push(fn);
    return function () { off(channel, fn); };
  }

  /** 取消订阅 */
  function off(channel, fn) {
    if (channel === '*') {
      var i = wildcard.indexOf(fn);
      if (i >= 0) wildcard.splice(i, 1);
      return;
    }
    var list = channels[channel];
    if (!list) return;
    var j = list.indexOf(fn);
    if (j >= 0) list.splice(j, 1);
  }

  /** 一次性订阅 */
  function once(channel, fn) {
    var unsub = on(channel, function (payload) {
      unsub();
      fn(payload);
    });
    return unsub;
  }

  /** 发布。同步调用订阅者；单订阅者抛错仅 console.error，不影响其他订阅者 */
  function emit(channel, payload) {
    if (!channel) return;
    var list = channels[channel];
    if (list) {
      // 复制一份，允许订阅者在回调里退订
      var snapshot = list.slice();
      for (var i = 0; i < snapshot.length; i++) {
        try { snapshot[i](payload); }
        catch (e) { (console.error || function () {})(('[Bus] channel "' + channel + '" 订阅者异常: ') + (e && e.stack || e)); }
      }
    }
    if (wildcard.length) {
      var wsnap = wildcard.slice();
      for (var k = 0; k < wsnap.length; k++) {
        try { wsnap[k](channel, payload); }
        catch (e2) { (console.error || function () {})(('[Bus] wildcard 订阅者异常: ') + (e2 && e2.stack || e2)); }
      }
    }
  }

  /** 清空某频道或全部（不传频道清全部） */
  function clear(channel) {
    if (channel) { channels[channel] = []; }
    else { channels = {}; wildcard = []; }
  }

  var Bus = { on: on, off: off, once: once, emit: emit, clear: clear };
  BHB.Bus = Bus;
  BHB.register('Bus', ['C', 'Util'], null, Bus);
})(window.BHB = window.BHB || {});
