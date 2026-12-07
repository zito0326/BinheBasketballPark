/* ===== utils/cloud.js =====
 * WorkBuddy Cloud Service 客户端（全应用唯一实例）。
 * 公开配置来自云服务激活结果，仅含 endpoint / publishableKey，可随代码发布。
 * 小程序端无需 oauthRelayBaseUrl；本版使用微信原生登录，不走 WorkBuddy 账号授权。
 */
var factory = null;
try {
  var sdk = require('@tencent-ai/workbuddy-cloud-sdk/miniprogram');
  factory = sdk.createMiniProgramWorkBuddyCloud;
} catch (e) {
  factory = null;
}

var diagnostics = null;
try { diagnostics = require('./workbuddy-cloud-diagnostics'); }
catch (e) { diagnostics = null; }

if (typeof factory !== 'function') {
  throw new Error('WorkBuddy Cloud SDK 未安装：请在项目根目录执行 npm install，并在微信开发者工具中构建 npm');
}

var PUBLIC_CONFIG = {
  endpoint: 'https://mp-api.app.workbuddy.host',
  publishableKey: 'wbpk_gGSWEyt3kT91xdSBqFev2w_wPBvIk74q1gZpWpbuDQtsrCKvUuZMa5K'
};

var wxAdapter = (diagnostics && typeof diagnostics.createDiagnosticWx === 'function')
  ? diagnostics.createDiagnosticWx(wx)
  : wx;

var cloud = factory({
  endpoint: PUBLIC_CONFIG.endpoint,
  publishableKey: PUBLIC_CONFIG.publishableKey,
  wx: wxAdapter
});

module.exports = { cloud: cloud, PUBLIC_CONFIG: PUBLIC_CONFIG };
