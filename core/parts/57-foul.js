/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 57-foul.js =====
 * 犯规系统（街头篮球 call-your-own）。叠加风味：犯规不打断出手、不改比分球权，仅驱动怒气。
 * 规则结构见 05-constants RULES.foul*；本模块只负责「何时犯规」的独立判定 + 独立 RNG 流。
 * 事件发射与怒气累加由 50-game-engine.js 在 resolveShot 中统一处理（保持 push/mkEvent/stats 单一来源）。
 * RNG 中立：全部走 gs._randFoul，绝不碰 gs._rand（规格 §5.6 契约）。
 */
(function (BHB) {
  'use strict';
  var C = BHB.C;

  var STATS = { games: 0, fired: 0, firedOff: 0 };

  /** 建独立流。对齐 Injury.initGameState 范式：gs._randFoul = rng((seed ^ SALT) >>> 0)。 */
  function initGameState(gs, seed) {
    if (!gs) return null;
    var s = (seed == null) ? gs.seed : seed;
    var mixed = ((s >>> 0) ^ (C.FOUL_RNG_SALT >>> 0)) >>> 0;
    gs._randFoul = (typeof BHB.rng === 'function') ? BHB.rng(mixed) : null;
    STATS.games++;
    return gs._randFoul;
  }

  /** 单次出手对抗的防守犯规率：基线 + 进攻方威胁度 + 防不住的差距 + 防守强度次要项。
   *  threat(0..1)=投射能力+近期连中；defGap(0..1)=max(0, threat-防守能力)。
   *  公式直接建模「防不住 → 拉一把」的野球场因果（P-REQ5-A）。 */
  function foulChance(ctx) {
    ctx = ctx || {};
    var d = (typeof ctx.defRating === 'number') ? ctx.defRating : 50;
    var threat = (typeof ctx.threat === 'number') ? ctx.threat : 0;
    var defGap = (typeof ctx.defGap === 'number') ? ctx.defGap : 0;
    var p = (typeof ctx.baseChance === 'number' ? ctx.baseChance : C.FOUL_BASE_CHANCE)
          + C.FOUL_THREAT_SCALE * threat
          + C.FOUL_DEF_GAP_SCALE * defGap
          + C.FOUL_DEF_SCALE * (d - 50) / 50;   // 防守越贴身，身体接触概率略高（次要项）
    if (p < 0) p = 0;
    if (p > C.FOUL_MAX_CHANCE) p = C.FOUL_MAX_CHANCE;
    return p;
  }

  /** 判定是否防守犯规。命中返回 true，否则 false。仅在 gs._randFoul 存在时生效（关闭即恒 false）。 */
  function maybeFoul(gs, ctx) {
    if (!gs || !gs._randFoul) return false;
    var p = foulChance(ctx);
    if (gs._randFoul() < p) {
      STATS.fired++;
      return true;
    }
    return false;
  }

  /** 进攻犯规率（带球撞人 / 移动掩护）：罕见。突破时更高、球员冷静度越高越低。 */
  function offFoulChance(ctx) {
    ctx = ctx || {};
    var isDrive = !!ctx.isDrive;
    var comp = (typeof ctx.composure === 'number') ? ctx.composure : 50;
    var compN = comp / 100;
    var p = C.FOUL_OFF_BASE + (isDrive ? C.FOUL_OFF_DRIVE_W : 0) - C.FOUL_OFF_COMP_W * compN;
    if (p < 0) p = 0;
    if (p > C.FOUL_OFF_MAX) p = C.FOUL_OFF_MAX;
    return p;
  }

  /** 判定是否进攻犯规（P-REQ5-C）。仅在 gs._randFoul 存在时生效（关闭即恒 false）。 */
  function maybeOffensiveFoul(gs, ctx) {
    if (!gs || !gs._randFoul) return false;
    var p = offFoulChance(ctx);
    if (gs._randFoul() < p) {
      STATS.firedOff++;
      return true;
    }
    return false;
  }

  function stats() { return { games: STATS.games, fired: STATS.fired, firedOff: STATS.firedOff }; }
  function resetStats() { STATS.games = 0; STATS.fired = 0; STATS.firedOff = 0; }

  /* P2-?：C 类机制存活登记（仿 56-rage.registerLiveness）。由 62-balance.js 在自身 init 末尾回调。 */
  function registerLiveness(balance) {
    var B = balance || BHB.balance;
    if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
    B.registerMechanicLiveness('foulActive', {
      key: 'foulActive',
      expected: [1, Infinity],
      rateRange: [0.1, 100],
      desc: 'P2-? 犯规事件真实发生（call-your-own 街头篮球，仅驱动怒气）；fired>0 即计触发',
      enabledByDefault: true,
      cClass: true,
      rationale: '犯规是 C 类稀有机制；接线断裂时 rate→0，下界 0.1 可察觉',
      collect: function () {
        var s = (BHB.Foul && BHB.Foul.stats) ? BHB.Foul.stats() : { games: 0, fired: 0 };
        return { count: s.fired, games: s.games };
      },
      reset: function () { if (BHB.Foul && BHB.Foul.resetStats) BHB.Foul.resetStats(); }
    });
    return true;
  }

  var Foul = {
    initGameState: initGameState,
    foulChance: foulChance,
    maybeFoul: maybeFoul,
    offFoulChance: offFoulChance,
    maybeOffensiveFoul: maybeOffensiveFoul,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.Foul = Foul;
  if (BHB.register) BHB.register('Foul', ['C'], null, Foul);
})(window.BHB = window.BHB || {});
