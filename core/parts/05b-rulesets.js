/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 05b-rulesets.js =====
 * 规则集（Ruleset Profile）抽象层 —— 2v2 模式的地基。
 * 设计意图（ADR-020）：所有规则差异（人数/计分/球权/罚球/时限/节次）一律走 gs.ruleset 字段读取，
 *   禁止散落 `if (mode==='2v2')` / `if (teamSize===2)`。引入本文件后，C.RULES 降级为 4v4 的只读投影。
 * 隔离保证：halfcourt4v4 的每个字段 == 当前代码字面量（含 freeThrows:false / shotClockSec:0 / quarters:0），
 *   所有新逻辑都写在 `if (R.freeThrows)` / `if (R.shotClockSec > 0)` 守卫内，4v4 走不到新分支 → 行为逐位不变。
 * 加载顺序：必须在 05-constants.js 之后、所有引擎分片（50-game-engine 等）之前。
 * 发球点统一复用既有 C.COURT.CHECK_SPOT（05-constants.js:300，半场顶弧），无需新增常量。
 */
(function (BHB) {
  'use strict';
  var C = BHB.C;

  // 规则集定义。halfcourt4v4 的值逐位对齐 C.RULES 现状（改动前基线），保证 4v4 零变化。
  var RULESETS = {
    halfcourt4v4: {
      format: '4v4',
      teamSize: 4,
      benchSize: 0,
      rosterMin: 4,
      rosterMax: 8,
      targetScore: 6,
      scorePerBasket: 1,
      winByTwo: false,
      freeThrows: false,
      possessionRule: 'makeItTakeIt',   // 谁进谁球
      requireClear: true,
      clearLine: 'threePoint',
      firstPossession: 'random',
      foulRule: 'callYourOwn',
      foulKeepsPossession: true,
      foulOut: 0,
      maxSecondChance: 2,
      maxClearChain: 3,
      // —— 2v2 才用到的维度，4v4 置 0/关闭，新逻辑守卫内才生效 ——
      pointsScheme: 'flat',             // flat=1 分制；standard=2/3 分制
      shotClockSec: 0,                 // 0 = 无进攻时限
      quarters: 0,                     // 0 = 无节次
      foulBaseChance: C.FOUL_BASE_CHANCE,
      foulPossessionAfter: 'fouledTeam', // 罚球后球权归属（4v4 无罚球，不起作用）
      ftDistance: C.COURT.FT_R
    },

    halfcourt2v2: {
      format: '2v2',
      teamSize: 2,
      benchSize: 0,                    // D7 锁定：×1.6 硬扛，不替补
      rosterMin: 2,
      rosterMax: 4,
      targetScore: 50,                 // 默认档：25/50/75/100
      scorePerBasket: 1,               // 占位，实际分值由 pointsScheme 决定
      winByTwo: false,
      freeThrows: true,                // 1+1 罚球
      possessionRule: 'alternating',    // 进球交换球权（反转 makeItTakeIt）
      requireClear: true,
      clearLine: 'threePoint',
      firstPossession: 'random',
      foulRule: 'oneAndOne',            // 第一罚中才有第二罚
      foulKeepsPossession: false,
      foulOut: 0,
      maxSecondChance: 2,              // D6 恢复前场板（2v2 仍需少量进攻篮板）
      maxClearChain: 3,
      pointsScheme: 'standard',        // 2/3 分制
      shotClockSec: 12,                // 进攻 12 秒
      quarters: 0,                      // D4 先到分即终，无节次
      foulBaseChance: 0.030,           // 大幅下调（原 0.20 在 2v2 ≈ 3.2 次/回合）
      foulPossessionAfter: 'defendingTeam', // D2=A：罚完球权归防守方/犯规方（半场发球）
      ftDistance: 4.60,                // E5-a：罚球线前移（半场尺度）
      // —— 护栏 / 目标分范围（4v4 走 C.TARGET_SCORE_MIN/MAX 与 C.MAX_POSSESSIONS 回退）——
      targetScoreMin: 1,               // 2v2 允许自定义目标分下限
      targetScoreMax: 100,             // P0-1：四档 25/50/75/100 上限
      maxPossessions: 900,             // P0-2：四节护栏（按目标分缩放，留 3× 余量）
      // —— D2 犯规成本补偿（候选 b 主杠杆） + D7 体力 —— 全部仅 halfcourt2v2 读取，4v4 无这些字段 → 守卫跳过 ——
      ftBonusThreshold: 5,              // D2 补偿(b)：全场累计第 5 次防守犯规起，1+1 升级为 2 罚（bonus 段）
      ftBonusFtCount: 2,               // bonus 段罚球数（恒 2）
      foulImplicitPenalty: 0,          // 候选(e)兜底：透明「犯规补偿」分 δ；默认 0 = 不启用（保留接口）
      drain: 1.44                      // D7：≈ C.FATIGUE_DRAIN × 1.6（×1.6 硬扛，不替补）
    }
  };

  // 解析并冻结，防止运行期被意外改写。
  function resolve(id) {
    var base = RULESETS[id];
    if (!base) throw new Error('Unknown ruleset id: ' + id);
    return Object.freeze(Object.assign({}, base));
  }

  BHB.Ruleset = {
    RULESETS: RULESETS,
    resolve: resolve,
    DEFAULT: 'halfcourt4v4'
  };
})(window.BHB = window.BHB || {});
