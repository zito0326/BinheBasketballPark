/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 34-bond.js =====
 * V1.4 路线 A 羁绊系统 BHB.Bond（见 production/PHASE2-ADR.md §4 第⑤步、原文档 L542/L517/L532）。
 * 数据真源：球员对象上的 player.bondList[]，结构为原文档附录：
 *   { targetPlayerId, bondType:'friend'|'personality', desc,
 *     effectType:['shoot'|'pass'|'defense'|'screen'][], bonusValue:number }
 * 规则：
 *  - 必须两人同时在场才生效（替补无效）；按「无序对」去重，避免双向定义重复计。
 *  - 多组羁绊每类(shoot/pass/defense/screen)累加后 clamp 到 [−BOND_BONUS_CAP, BOND_BONUS_CAP]（上下限保护）。
 *  - 负向冤家羁绊 bonusValue 为负，同样受上下限保护。
 * 依赖 05-constants(C.BOND_BONUS_CAP)、10-util(Util.clamp)。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var clamp = Util.clamp;

  // 20 区间动作 → 羁绊加成类别（与原文档 effectType 四类对齐）。
  // 原文档 bond 仅含 shoot/pass/defense/screen 四类，故 drive 家族与组织/掩护类动作无对应类别 → null（dormant）。
  var ACTION_TO_CAT = {
    // 进攻投篮族 → shoot
    layupNear: 'shoot', midShot: 'shoot', long2Shot: 'shoot', threePt: 'shoot', postUp: 'shoot',
    // 防守族 → defense
    defBurstDrive: 'defense', defPostUp: 'defense', defShoot: 'defense', defThree: 'defense', steal: 'defense'
    // crossoverDrive/burstDrive/pickDrive/dribbleOrg/passOrg/driveKickOrg/screenQuality/pickRun/offBallCut/rebound → 无对应类别
  };

  var CATEGORIES = ['shoot', 'pass', 'defense', 'screen'];

  // —— P2-12 C 类机制存活计数（control-manifest G2）——
  // 纯统计：零 RNG、不参与任何数值判定，对 shotProb/turnover 抽样逐位无影响。
  // ⚠ games 按「**对局**」计（规格 §9 R3）：calcActiveBonds 每回合被调 2 次（A/B 各一），
  //   若按调用口径自增会把 rate 摊薄两个数量级。gs._players 每局由引擎新建，
  //   故以 byId 的**引用变更**作为「新对局」的判据（纯确定性，无副作用）。
  var STATS = { games: 0, fired: 0 };
  var _lastById = null;

  function emptyAcc() {
    return { shoot: 0, pass: 0, defense: 0, screen: 0 };
  }

  function pairKey(a, b) {
    return a < b ? (a + '|' + b) : (b + '|' + a);
  }

  /** 扫描场上球员，计算生效羁绊加成字典 {shoot,pass,defense,screen}（fraction 尺度，已 clamp）。
   *  @param onCourtIds 当前场上球员 id 数组（某侧）
   *  @param byId       id → 球员对象（含 bondList）的字典，通常即 gs._players
   */
  function calcActiveBonds(onCourtIds, byId) {
    if (byId !== _lastById) { _lastById = byId; STATS.games++; }   // P2-12：按对局计
    byId = byId || {};
    var onCourt = {};
    onCourtIds.forEach(function (id) { onCourt[id] = true; });

    // 按无序对去重：同一对关系只取首先定义者，避免 A→B 与 B→A 双向重复计
    var seenPair = {};
    onCourtIds.forEach(function (id) {
      var p = byId[id];
      if (!p || !Array.isArray(p.bondList)) return;
      p.bondList.forEach(function (bond) {
        var tgt = bond && bond.targetPlayerId;
        if (!tgt || tgt === id || !onCourt[tgt]) return; // 双方在场才生效
        var pk = pairKey(id, tgt);
        if (!seenPair[pk]) seenPair[pk] = bond;
      });
    });

    var acc = emptyAcc();
    Object.keys(seenPair).forEach(function (pk) {
      var bond = seenPair[pk];
      var ets = (bond && Array.isArray(bond.effectType)) ? bond.effectType : [];
      var bv = (typeof bond.bonusValue === 'number') ? bond.bonusValue : 0;
      ets.forEach(function (et) {
        if (acc[et] != null) acc[et] += bv;
      });
    });

    // 上下限保护（每类独立 clamp）
    var fired = false;
    CATEGORIES.forEach(function (k) {
      acc[k] = clamp(acc[k], -C.BOND_BONUS_CAP, C.BOND_BONUS_CAP);
      if (acc[k] !== 0) fired = true;
    });
    if (fired) STATS.fired++;   // P2-12：存在生效羁绊（某类净加成 ≠ 0）才算触发
    return acc;
  }

  /** 取某动作对应的羁绊加成（能力点，已 ×100）。无对应类别或非 shoot/defense 返回 0。 */
  function bondPoints(dict, action) {
    if (!dict) return 0;
    var cat = ACTION_TO_CAT[action];
    if (!cat) return 0;
    return (dict[cat] || 0) * 100; // fraction → 能力点（与 calcTurnAbility 第⑤步 baseVal += bonus 对齐）
  }

  /** 防守类别羁绊加成（能力点），供 rating('defense') 叠加。 */
  function defenseBonusPoints(dict) {
    if (!dict) return 0;
    return (dict.defense || 0) * 100;
  }

  /* ================================================================== *
   * P2-12：C 类机制存活登记（GDD §4.3 L484 点名羁绊必须各自登记）
   *   由 62-balance.js 在自身 init 末尾回调（加载顺序 34 < 62）。
   * ================================================================== */
  function stats() {
    return { games: STATS.games, fired: STATS.fired };
  }

  function resetStats() {
    STATS.games = 0; STATS.fired = 0; _lastById = null;
  }

  function registerLiveness(balance) {
    var B = balance || BHB.balance;
    if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
    B.registerMechanicLiveness('bondActive', {
      key: 'bondActive',
      expected: [1, Infinity],
      // 次/场（games 按对局计）。每回合双侧各裁决一次 → 量级即「回合数 × 2」。
      // P2-12 实测 365.2（targetScore=10，60 局）；上界放到 1000 容纳 21 分制长局。
      rateRange: [1, 1000],
      desc: 'P2-5 羁绊双方同时在场时产生净加成（每类 clamp 后 ≠ 0 即计触发）',
      enabledByDefault: true,
      cClass: true,
      rationale: '羁绊只在成对球员同时在场时生效，接线断裂时均值型断言全绿仍可能零触发',
      collect: function () { var s = stats(); return { count: s.fired, games: s.games }; },
      reset: resetStats
    });
    return true;
  }

  var Bond = {
    ACTION_TO_CAT: ACTION_TO_CAT,
    CATEGORIES: CATEGORIES,
    calcActiveBonds: calcActiveBonds,
    bondPoints: bondPoints,
    defenseBonusPoints: defenseBonusPoints,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.Bond = Bond;
  if (BHB.register) BHB.register('Bond', ['C', 'Util'], null, Bond);
})(window.BHB = window.BHB || {});
