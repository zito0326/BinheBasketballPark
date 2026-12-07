/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 33-skill-pack.js =====
 * V1.4 路线 A 技能包系统（见 production/PHASE2-ADR.md §4 第④步）。
 * 链第④步：baseVal *= (1 + Σ matchedSkill.bonusRate)，带触发概率 gate。
 * 规则（原文档 L544）：匹配回合动作才会概率触发；支持正向特长、负向短板；
 *   多技能叠加设置上限保护；直播输出技能触发日志（日志由消费方在命中事件里输出）。
 * 依赖 05-constants(C)、10-util(Util.clamp)、12-rng(BHB.rng)。
 *
 * 接口：
 *  SkillPack.collectSkillBonus(player, action, ctx) -> number
 *    遍历 player.skillPacks，对 matchAction 含 action 且通过触发概率 gate(rng.chance(triggerRate)) 的，
 *    累加 bonusRate；结果经 SKILL_BONUS_CAP 对称截断（正负）。返回 Σ，供 calcTurnAbility 的 ctx.skillBonus
 *    使用（baseVal *= (1 + skillBonus)）。
 *  非匹配动作、未通过 gate、无技能包 → 返回 0（不影响能力）。
 *  rng 消耗：仅对「匹配本动作且 triggerRate>0」的技能调用一次 rng.chance；其余不消耗，保证确定性可复现。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var clamp = Util.clamp;

  var SKILL_BONUS_CAP = (typeof C.SKILL_BONUS_CAP === 'number') ? C.SKILL_BONUS_CAP : 0.45;

  // —— P2-12 C 类机制存活计数（control-manifest G2）——
  // 纯统计：零 RNG、零分配、不参与任何数值判定，故对 shotProb/turnover 抽样逐位无影响。
  // games 为**调用口径**（collectSkillBonus 每次入口自增），fired 为「实际产生非零 bonus」次数。
  var STATS = { games: 0, fired: 0 };

  // —— 原文档示例技能包（L265-465），作为内置参考目录；matchAction 已映射为 20 区间动作键 ——
  // type: attack(正向进攻特长) / org(组织) / tactic(战术) ；负向短板用 bonusRate<0 表达。
  var SKILLS = [
    { skillId: 'sk_001', skillName: '右侧篮下擦板', type: 'attack', matchAction: ['layupNear'], triggerRate: 0.65, bonusRate: 0.12 },
    { skillId: 'sk_002', skillName: '变向一步过人', type: 'attack', matchAction: ['crossoverDrive'], triggerRate: 0.60, bonusRate: 0.11 },
    { skillId: 'sk_003', skillName: '传球大师', type: 'org', matchAction: ['passOrg', 'driveKickOrg'], triggerRate: 0.70, bonusRate: 0.13 },
    { skillId: 'sk_004', skillName: '中距离干拔跳投', type: 'attack', matchAction: ['midShot'], triggerRate: 0.62, bonusRate: 0.10 },
    { skillId: 'sk_005', skillName: '低位背打巨兽', type: 'attack', matchAction: ['postUp'], triggerRate: 0.68, bonusRate: 0.14 },
    { skillId: 'sk_006', skillName: '高质量掩护', type: 'tactic', matchAction: ['screenQuality', 'pickRun'], triggerRate: 0.72, bonusRate: 0.13 },
    { skillId: 'sk_007', skillName: '定点三分炮台', type: 'attack', matchAction: ['threePt'], triggerRate: 0.70, bonusRate: 0.15 }
  ];

  function getById(id) {
    for (var i = 0; i < SKILLS.length; i++) {
      if (SKILLS[i].skillId === id) return SKILLS[i];
    }
    return null;
  }

  // —— 技能加成系数（Σ matchedSkill.bonusRate，仅通过 gate 的生效）——
  // 返回 number ∈ [−SKILL_BONUS_CAP, SKILL_BONUS_CAP]，配合 calcTurnAbility 的 ctx.skillBonus。
  function collectSkillBonus(player, action, ctx) {
    ctx = ctx || {};
    STATS.games++;                       // P2-12 存活计数（入口，纯统计）
    var packs = player && player.skillPacks;
    if (!packs || !packs.length) return 0;
    var rng = ctx.rng || BHB.rng(1);
    var sum = 0;
    for (var i = 0; i < packs.length; i++) {
      var sp = packs[i];
      if (!sp) continue;
      var ma = sp.matchAction;
      if (!ma || ma.indexOf(action) < 0) continue; // 不匹配本动作 → 跳过（不消耗 rng）
      var rate = (typeof sp.triggerRate === 'number') ? sp.triggerRate
        : (typeof sp.triggerProb === 'number' ? sp.triggerProb : 0);
      if (!(rate > 0)) continue;
      if (!rng.chance(rate)) continue; // 触发概率 gate 未通过
      var b = (typeof sp.bonusRate === 'number') ? sp.bonusRate
        : (typeof sp.bonusValue === 'number' ? sp.bonusValue : 0);
      sum += b;
    }
    if (sum !== 0) STATS.fired++;        // P2-12：实际产生非零加成才算触发（规格 §9 R2 口径）
    return clamp(sum, -SKILL_BONUS_CAP, SKILL_BONUS_CAP);
  }

  /* ================================================================== *
   * P2-12：C 类机制存活登记（稀有机制缺登即 CI 失败，GDD §4.3 G2）
   *   由 62-balance.js 在自身 init 末尾回调（加载顺序 33 < 62）。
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
    B.registerMechanicLiveness('skillPackActive', {
      key: 'skillPackActive',
      expected: [1, Infinity],
      // 触发/调用（games 为调用口径）。P2-12 实测 0.404（60 局 × 全 7 技能，n=66000 次调用），
      // 由 triggerRate 0.60~0.72 × 匹配动作占比决定；区间按实测留 ~10× 余量收紧自 [0,60]。
      rateRange: [0.05, 5],
      desc: 'P2-4 招牌技在匹配情境改变 shotProb（Σ bonusRate ≠ 0 即计触发）',
      enabledByDefault: true,
      cClass: true,
      rationale: '技能包是 C 类稀有机制，只在匹配动作 + 概率 gate 命中时生效，均值型断言无法察觉其断线',
      collect: function () { var s = stats(); return { count: s.fired, games: s.games }; },
      reset: resetStats
    });
    return true;
  }

  var SkillPack = {
    SKILL_BONUS_CAP: SKILL_BONUS_CAP,
    SKILLS: SKILLS,
    getById: getById,
    collectSkillBonus: collectSkillBonus,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.SkillPack = SkillPack;
  BHB.register('SkillPack', ['C', 'Util', 'RNG'], null, SkillPack);
})(window.BHB = window.BHB || {});
