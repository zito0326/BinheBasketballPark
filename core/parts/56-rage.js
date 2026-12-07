/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 56-rage.js =====
 * V1.4 路线 A 怒气系统 BHB.Rage（原文档 L87-93 / L533 / L537-540，见 production/PHASE2-ADR.md §4 第⑥步）。
 *
 * 契约字段：GameState.rage = { [playerId]: 0..100 }，与 GameState.fatigue 同级（可序列化，UI 火光条读它）。
 *
 * 规则（严格照抄原文档，不自创）：
 *  - 取值 0-100。
 *  - 来源：被强硬防守限制（盖帽/抢断/紧逼打铁）、被犯规、队友被犯规。
 *  - 档位：0-30 平静；31-60 火气上来「进攻 +8%，负面概率小幅上升」；61-100 暴怒「进攻 +18%，犯规/受伤/争吵大幅提高」。
 *  - 衰减：每回合自然衰减；进球加速衰减；下场替补快速回落；BO 小局间不完全清零；接波排队大幅回落。
 *
 * ⚠ 两个易错点（本模块的存在理由）：
 *  1. 原文档说的是「**进攻** +8%/+18%」——防守/篮板/组织动作**不吃**怒气加成。
 *     故档位倍率判定放在本模块的 mulFor(action, rage)，能力链只消费算好的 ctx.rageMul。
 *  2. 怒气增减为**纯确定性**，不消耗 gs._rand —— 不扰动已验收蒙卡链路的随机序列。
 *
 * 性格标签（原文档 L76-77）：hotHead 涨得快、衰减慢；calmMind 涨得慢、衰减快。
 * 完整性格系统（爆发/拉胯波动）在 P2-7；此处只实现「性格 → 怒气涨落」这一条，因其属怒气自身逻辑。
 *
 * 依赖 05-constants(C)、10-util(Util.clamp)。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var clamp = Util.clamp;

  // 吃怒气加成的「进攻族」动作（原文档只写了进攻 +8%/+18%）。
  // 防守族(def*/steal)、篮板(rebound)、组织/战术类(dribbleOrg/passOrg/driveKickOrg/screenQuality/pickRun/offBallCut) 均不受影响。
  var OFFENSE_ACTIONS = {
    layupNear: true, midShot: true, long2Shot: true, threePt: true, postUp: true,
    crossoverDrive: true, burstDrive: true, pickDrive: true
  };

  // —— P2-12 C 类机制存活计数（control-manifest G2）——
  // 纯统计：零 RNG、不参与任何数值判定；怒气本身即确定性，故对主流 gs._rand 逐位无影响。
  // 计数点唯一：addRage（addRageBySource 内部转调 addRage，**不重复计**）；mulFor 侧不计。
  var STATS = { games: 0, fired: 0 };

  /* ------------------------------------------------------------------ *
   * 档位
   * ------------------------------------------------------------------ */

  /** 怒气值 → 档位 'calm'|'heated'|'furious' */
  function tierOf(rage) {
    var v = (typeof rage === 'number') ? rage : 0;
    if (v >= C.RAGE_TIER_FURIOUS) return 'furious';
    if (v >= C.RAGE_TIER_HEATED) return 'heated';
    return 'calm';
  }

  /** 进攻能力倍率（1.00 / 1.08 / 1.18） */
  function offenseMul(rage) {
    return C.RAGE_OFF_MUL[tierOf(rage)];
  }

  /** 负面事件概率倍率（犯规/受伤/争吵），供 P2-8 injuryCheck / P2-9 eventPoolTrigger */
  function negativeMul(rage) {
    return C.RAGE_NEG_MUL[tierOf(rage)];
  }

  /** 某动作在当前怒气下的能力倍率：非进攻族恒为 1（原文档只加进攻） */
  function mulFor(action, rage) {
    if (!OFFENSE_ACTIONS[action]) return 1;
    return offenseMul(rage);
  }

  /* ------------------------------------------------------------------ *
   * 状态读写
   * ------------------------------------------------------------------ */

  /** 初始化全体球员怒气。initial 可传 { pid: value } 承接上局（BO/接波） */
  function init(gs, playerIds, initial) {
    gs.rage = gs.rage || {};
    for (var i = 0; i < playerIds.length; i++) {
      var pid = playerIds[i];
      var v = (initial && typeof initial[pid] === 'number') ? initial[pid] : 0;
      gs.rage[pid] = clamp(v, 0, C.RAGE_MAX);
    }
    return gs.rage;
  }

  /** 单人怒气读数 */
  function of(gs, pid) {
    return (gs && gs.rage && gs.rage[pid]) || 0;
  }

  function tagMul(player, table) {
    var tags = (player && player.personalityTag) || [];
    var m = 1;
    for (var i = 0; i < tags.length; i++) {
      if (table[tags[i]] != null) m *= table[tags[i]];
    }
    return m;
  }

  /**
   * 加怒气（原文档 addRage）。性格 hotHead ×1.5 / calmMind ×0.6。
   * @returns {number} 实际增量（已扣除上限截断）
   */
  function addRage(gs, pid, amount, player) {
    STATS.games++;                 // P2-12 存活计数（入口，纯统计）
    if (!pid || !amount) return 0;
    if (amount !== 0) STATS.fired++;
    gs.rage = gs.rage || {};
    var mul = tagMul(player, C.RAGE_TAG_GAIN_MUL);
    var before = gs.rage[pid] || 0;
    var after = clamp(before + amount * mul, 0, C.RAGE_MAX);
    gs.rage[pid] = after;
    return after - before;
  }

  /** 按来源加怒气（来源表见 C.RAGE_GAIN）。未知来源返回 0，不静默造数。 */
  function addRageBySource(gs, pid, source, player) {
    var amt = C.RAGE_GAIN[source];
    if (!amt) return 0;
    return addRage(gs, pid, amt, player);
  }

  /**
   * 衰减怒气（原文档 decayRage）。性格 calmMind ×1.6 衰减更快 / hotHead ×0.8 更慢。
   * @returns {number} 实际减量（负数表示下降幅度的绝对值以正数返回）
   */
  function decayRage(gs, pid, amount, player) {
    if (!pid || !amount) return 0;
    gs.rage = gs.rage || {};
    var mul = tagMul(player, C.RAGE_TAG_DECAY_MUL);
    var before = gs.rage[pid] || 0;
    var after = clamp(before - amount * mul, 0, C.RAGE_MAX);
    gs.rage[pid] = after;
    return before - after;
  }

  /**
   * 推进一个回合的怒气：场上自然衰减、替补席快速回落。
   * 与 fatigue.tickPossession 同构，由引擎 step() 在同一时间刻度调用。
   */
  function tickPossession(gs, onCourt, bench, getPlayer) {
    var sides = ['A', 'B'], s, i, list;
    for (s = 0; s < sides.length; s++) {
      list = (onCourt && onCourt[sides[s]]) || [];
      for (i = 0; i < list.length; i++) {
        decayRage(gs, list[i], C.RAGE_DECAY_PER_POSSESSION, getPlayer ? getPlayer(list[i]) : null);
      }
      list = (bench && bench[sides[s]]) || [];
      for (i = 0; i < list.length; i++) {
        decayRage(gs, list[i], C.RAGE_BENCH_DECAY, getPlayer ? getPlayer(list[i]) : null);
      }
    }
  }

  /** 进球加速衰减：进球方场上球员额外回落（原文档「进球加速衰减」） */
  function onScore(gs, scorerSideIds, getPlayer) {
    var list = scorerSideIds || [];
    for (var i = 0; i < list.length; i++) {
      decayRage(gs, list[i], C.RAGE_DECAY_ON_SCORE, getPlayer ? getPlayer(list[i]) : null);
    }
  }

  /**
   * 跨局承接（原文档：BO 小局间不完全清零；接波排队大幅回落）。
   * @param rageMap 上局终局 { pid: rage }
   * @param mode    'bo' | 'queue'
   * @returns 新的 { pid: rage }，供 init(gs, ids, initial) 使用
   */
  function carryOver(rageMap, mode) {
    var ratio = (mode === 'queue') ? C.RAGE_CARRY_QUEUE : C.RAGE_CARRY_BO;
    var out = {};
    if (!rageMap) return out;
    Object.keys(rageMap).forEach(function (pid) {
      out[pid] = clamp(Math.round((rageMap[pid] || 0) * ratio), 0, C.RAGE_MAX);
    });
    return out;
  }

  /** UI 火光条百分比（0..100） */
  function pct(gs, pid) {
    return clamp(of(gs, pid), 0, C.RAGE_MAX);
  }

  /* ================================================================== *
   * P2-12：C 类机制存活登记（GDD §4.3 L484 点名怒气必须登记）
   *   由 62-balance.js 在自身 init 末尾回调（加载顺序 56 < 62）。
   * ================================================================== */
  function stats() {
    return { games: STATS.games, fired: STATS.fired };
  }

  function resetStats() {
    STATS.games = 0; STATS.fired = 0;
  }

  function registerLiveness(balance) {
    var B = balance || BHB.balance;
    if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
    B.registerMechanicLiveness('rageActive', {
      key: 'rageActive',
      expected: [1, Infinity],
      // 触发/调用（games 为 addRage 调用口径）。P2-12 实测 1.000 —— addRageBySource 会先
      // 拦掉未知来源（amt 为 0 即 return），故进到 addRage 的 amount 恒非零。
      // 下界 0.5 用于捕捉「大量空转调用」的接线退化；上界留宽。
      rateRange: [0.5, 60],
      desc: 'P2-6 怒气累加（被断/被犯规/队友被犯规）真实发生，amount ≠ 0 即计触发',
      enabledByDefault: true,
      cClass: true,
      rationale: '怒气是 C 类稀有机制，来源事件本身低频；接线断裂时档位倍率恒 1，均值断言察觉不到',
      collect: function () { var s = stats(); return { count: s.fired, games: s.games }; },
      reset: resetStats
    });
    return true;
  }

  var Rage = {
    OFFENSE_ACTIONS: OFFENSE_ACTIONS,
    tierOf: tierOf,
    offenseMul: offenseMul,
    negativeMul: negativeMul,
    mulFor: mulFor,
    init: init,
    of: of,
    addRage: addRage,
    addRageBySource: addRageBySource,
    decayRage: decayRage,
    tickPossession: tickPossession,
    onScore: onScore,
    carryOver: carryOver,
    pct: pct,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.Rage = Rage;
  if (BHB.register) BHB.register('Rage', ['C', 'Util'], null, Rage);
})(window.BHB = window.BHB || {});
