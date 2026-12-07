/* ===== core/index.js =====
 * 自动生成（build/_migrate_core.js），请勿手改。
 * 先建立浏览器兼容环境，再按 bundle.js 的拼接顺序加载逻辑层模块。
 * 模块内容原样复用，导出 BHB 命名空间。
 */
/* 真机加固：模块作用域裸 window 不可解析，显式声明局部变量（与 parts/*.js 同款 shim）。
 * 没有这一行，第 38 行的 typeof window 会走 global.BHB 分支而取到 null。 */
/* __WINDOW_SHIM__ */
var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : this;

require('./runtime.js');
require('./parts/00-namespace.js');
require('./parts/05-constants.js');
require('./parts/05b-rulesets.js');
require('./parts/10-util.js');
require('./parts/12-rng.js');
require('./parts/15-eventbus.js');
require('./parts/20-datastore.js');
require('./parts/25-schema.js');
require('./parts/30-player-model.js');
require('./parts/32-team-model.js');
require('./parts/33-skill-pack.js');
require('./parts/34-bond.js');
require('./parts/35-persona.js');
require('./parts/35-sample-data.js');
require('./parts/36-injury.js');
require('./parts/37-event.js');
require('./parts/40-tactics.js');
require('./parts/42-fatigue.js');
require('./parts/45-probability.js');
require('./parts/50-game-engine.js');
require('./parts/52-rotation.js');
require('./parts/55-ability-chain.js');
require('./parts/55-stats.js');
require('./parts/56-rage.js');
require('./parts/57-foul.js');
require('./parts/57b-freethrow.js');
require('./parts/58-commentary.js');
require('./parts/58-possession.js');
require('./parts/60-tournament.js');
require('./parts/62-balance.js');
require('./parts/65-coords.js');
var BHB = (typeof window !== "undefined" && window.BHB) ? window.BHB
          : ((typeof globalThis !== "undefined" && globalThis.BHB) ? globalThis.BHB
          : ((typeof global !== "undefined" && global.BHB) ? global.BHB : null));
if (!BHB) throw new Error("[core] BHB 命名空间未建立");
module.exports = BHB;
