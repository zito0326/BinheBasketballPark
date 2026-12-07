/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 57b-freethrow.js =====
 * 2v2 罚球子系统（1+1）。仅当 gs.ruleset.freeThrows 为真时由 50-game-engine.js 调用。
 * 规则（SPEC-2V2-RULES §2）：
 *   · 防守犯规 → 被犯规方执行 1+1 罚球（球队犯规达 ftBonusThreshold 后升级为 2 罚）：第一罚命中方可罚第二罚（bonus 段无条件罚第二罚）；
 *   · 每罚 1 分；
 *   · 罚球后球权归防守方/犯规方（D2=A，foulPossessionAfter:'defendingTeam'；CHECK_SPOT 发球，requireClear 时须回清）。
 * 与 4v4 完全隔离：4v4 走 call-your-own（emitFoul 仅驱动怒气，不进入本模块）。
 */
(function (BHB) {
  'use strict';
  var C = BHB.C;

  // 罚球命中率：由主罚球员投射属性派生（确定性；实际抽样走引擎 gs._rand）。
  function ftProb(shooting) {
    var sh = (typeof shooting === 'number') ? shooting : 60;
    var p = 0.70 + (sh - 60) / 200;   // 基准 0.70，随投射线性微调
    if (p < 0.40) p = 0.40;
    if (p > 0.95) p = 0.95;
    return p;
  }

  function shootingOf(gs, pid) {
    var p = gs._players[pid];
    if (p && p.attrs && typeof p.attrs.shooting === 'number') return p.attrs.shooting;
    return 60;
  }

  // —— mechanicLiveness 计数（仅 R.freeThrows 守卫内由 50-game-engine.js 累加，4v4 恒 0）——
  var STATS = { games: 0, bonus: 0, penalty: 0 };
  function noteGame(gs) { if (gs && !gs._ftCounted) { gs._ftCounted = true; STATS.games++; } }
  function recordBonus() { STATS.bonus++; }
  function recordPenalty() { STATS.penalty++; }
  function stats() { return { games: STATS.games, bonus: STATS.bonus, penalty: STATS.penalty }; }
  function resetStats() { STATS.games = 0; STATS.bonus = 0; STATS.penalty = 0; }

  var FreeThrow = {
    ftProb: ftProb,
    shootingOf: shootingOf,
    FT_POINTS: 1,
    noteGame: noteGame,
    recordBonus: recordBonus,
    recordPenalty: recordPenalty,
    stats: stats,
    resetStats: resetStats,
    // SPEC-2V2-FOUL-COMPENSATION §4.4：登记 ftBonusAward / ftImplicitPenalty 两个 liveness 键，
    // 使平衡套件可观测 bonus 2 罚与补偿分的真实触发率。collect 只读模块级 STATS（不碰 gs 序列化字段）。
    registerLiveness: function (balance) {
      var B = balance || BHB.balance;
      if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
      B.registerMechanicLiveness('ftBonusAward', {
        key: 'ftBonusAward',
        expected: [1, Infinity],
        rateRange: [0.5, 4],
        desc: '2v2 球队犯规 bonus 阈值触发后升级 2 罚的实际发生次数（R.freeThrows 守卫内，4v4 恒 0）',
        enabledByDefault: true,
        cClass: false,
        collect: function () { var s = stats(); return { count: s.bonus, games: s.games }; },
        reset: resetStats
      });
      B.registerMechanicLiveness('ftImplicitPenalty', {
        key: 'ftImplicitPenalty',
        expected: [0, Infinity],
        desc: '2v2 透明犯规补偿分触发次数（候选e；当前 foulImplicitPenalty=0 故恒 0）',
        enabledByDefault: false,
        cClass: false,
        collect: function () { var s = stats(); return { count: s.penalty, games: s.games }; },
        reset: resetStats
      });
      return true;
    }
  };
  BHB.FreeThrow = FreeThrow;

  // ⚠ 对齐 62-balance.js:659 钩子（该钩子调用 BHB.Foul.registerLiveness）。
  // 注意：BHB.Foul 已由 57-foul.js 挂载（含 maybeFoul / initGameState / 4v4 call-your-own 逻辑），
  //   严禁用「BHB.Foul = FreeThrow」直接覆盖——会摧毁 maybeFoul 致引擎崩溃（4v4+2v2 全崩）。
  //   此处把 FreeThrow.registerLiveness 合并进既有 BHB.Foul.registerLiveness，
  //   使 2v2 罚球 bonus 的 mechanicLiveness 可被子平衡套件观测，且 4v4（freeThrows:false）永不触发、不污染。
  if (BHB.Foul && typeof BHB.Foul.registerLiveness === 'function') {
    var _origFoulReg = BHB.Foul.registerLiveness;
    BHB.Foul.registerLiveness = function (balance) {
      var r = _origFoulReg.call(BHB.Foul, balance);
      FreeThrow.registerLiveness(balance);
      return r;
    };
  }

  if (BHB.register) BHB.register('FreeThrow', ['C'], null, FreeThrow);
})(window.BHB = window.BHB || {});
