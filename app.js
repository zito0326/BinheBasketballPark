/* ===== app.js =====
 * 小程序入口。加载原样复用的逻辑层，建立跨页面内存状态。
 * 原 H5 的 BHB.UI.state（setup / series / lastResult / viewGameId / tournamentRef）
 * 是纯内存跨视图状态，这里用 App.globalData 等价承载，不落盘。
 *
 * 真机加固（2026-12-04）：
 *  1) core 加载包在 try/catch 内——任何模块解析失败不再让 app.js 整体崩溃（白屏根因），
 *     失败信息写入 globalData.__bootErrors，首页会可见地显示出来。
 *  2) 注册 App.onError / onUnhandledRejection 兜底捕获运行期异常。
 */
var BOOT_ERRORS = [];
var BHB = null;
/* 避免对象字面量 getter（部分真机 JSCore 兼容差异），用普通数组属性引用。
 * globalData.bootErrors 在 onLaunch 里挂同一个数组引用，首页读它即可。 */
function bootError(tag, e) {
  try {
    var msg = (e && (e.stack || e.message)) ? (e.stack || e.message) : String(e);
    BOOT_ERRORS.push('[' + tag + '] ' + msg);
    console.error('[bhb] ' + tag, e);
  } catch (_) {}
}
try {
  BHB = require('./core/index.js');
} catch (e) { bootError('core-require', e); }

App({
  globalData: {
    BHB: BHB,
    setup: null,
    series: null,
    lastResult: null,
    viewGameId: null,
    tournamentRef: null,
    guideShown: false,
    bootErrors: BOOT_ERRORS
  },

  onLaunch: function () {
    /* 不再清空 BOOT_ERRORS：core require 阶段的错误必须保留，否则真机红框只剩栈、看不到真正的错误文本。 */
    if (!BHB) { bootError('onLaunch', 'BHB 未加载（core Require 失败）'); return; }
    try { BHB.boot(); } catch (e) { bootError('boot', e); }
    try { BHB.DataStore.init(); } catch (e) { bootError('datastore-init', e); }
    // 默认球员库：空库时种入 49 名球员（与原 H5 启动序列一致）
    try { BHB.SampleData.ensureDefaultPlayers(); } catch (e) { bootError('seed-players', e); }
    // 默认头像不写 bhb.avatars：49 张已导出为本地 jpg，由 utils/bhb.js 按 id 映射。
  },

  onError: function (msg) { bootError('runtime', msg); },
  onUnhandledRejection: function (res) { bootError('promise', res && res.reason); }
});
