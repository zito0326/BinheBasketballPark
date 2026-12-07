/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 58-possession.js — P2-10 转球（球权流转）
 *
 * 规格真源：design/spec/possession-bo-p2-10.md §3.1/§3.2/§4.4。
 *
 * 职责（只此三件，绝不越界）：
 *   ① passQuality —— 一次进攻内「传导充分 vs 仓促出手」的确定性修正，∈[-0.04,+0.05]
 *   ② tempoCarry  —— make-it-take-it 后胜方下一回合的小幅转换动量（dur:1，用完即清）
 *   ③ liveness    —— 反向登记 C 类机制存活（同 62-balance.js 的 registerLiveness 范式）
 *
 * 硬纪律（与 P2-6/7/8/9 定稿共存的前提）：
 *   · **零 RNG**：全部为「属性 + 防守压力 + 性格」的确定性函数，绝不调用 gs._rand（断言 G7）。
 *   · **只读**：读 Persona.social / gs._players，绝不写 gs.rage / persona / 球员真身。
 *   · **不新增事件类型**：助攻仍由 55-stats 的既有 PASS 处理（D3）。
 *   · **修正只出不进**：本模块只返回标量，由引擎 step() 作为 optional 字段传给概率层；
 *     概率层绝不反向读 gs._tempoCarry（杜绝双源真相，§8.5）。
 *   · 模块缺失时引擎侧 `if (BHB.Possession)` 守卫使所有修正恒 0 → 逐位回归 P2-9 定稿（D12/R1）。
 */
(function (BHB) {
  'use strict';

  var C = (BHB.Config = BHB.Config || {});
  var U = BHB.util || BHB.Util || {};
  var clamp = U.clamp || function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };

  /** 读常量并给出兜底：本模块可能在 50-game-engine 的 def() 之前被单独加载 */
  function K(k, d) {
    var v = C[k];
    return (v === undefined || v === null) ? d : v;
  }

  /* ------------------------------------------------------------------ *
   * 存活性计数（纯统计，不参与任何判定）
   * ------------------------------------------------------------------ */
  var STATS = { games: 0, passBonus: 0, passPenalty: 0, tempo: 0 };
  function stats() {
    return { games: STATS.games, passBonus: STATS.passBonus,
      passPenalty: STATS.passPenalty, tempo: STATS.tempo };
  }
  function resetStats() {
    STATS.games = 0; STATS.passBonus = 0; STATS.passPenalty = 0; STATS.tempo = 0;
  }

  /* ------------------------------------------------------------------ *
   * 局初始化：转换动量清零（加时首回合 / BO 新局都从零开始，GDD §2.8 ⑥-4）
   * ------------------------------------------------------------------ */
  function initGameState(gs, opts) {
    if (!gs) return;
    gs._tempoCarry = null;
    gs._passStats = { passBonus: 0, tempo: 0 };
    STATS.games++;
    return gs;
  }

  /** 家族中值（与 50-game-engine.js:familyMid 同式；引擎已导出时优先复用，避免双源） */
  var ABILITY_FAMILY = {
    shoot: ['layupNear', 'midShot', 'long2Shot', 'threePt', 'postUp'],
    drive: ['crossoverDrive', 'burstDrive', 'pickDrive']
  };
  function familyMid(p, family) {
    if (BHB.engine && typeof BHB.engine.familyMid === 'function') return BHB.engine.familyMid(p, family);
    var iv = p && p.attr20;
    if (iv) {
      var keys = ABILITY_FAMILY[family], s = 0, n = 0, i;
      for (i = 0; i < keys.length; i++) {
        if (iv[keys[i]]) { s += (iv[keys[i]][0] + iv[keys[i]][1]) / 2; n++; }
      }
      if (n) return s / n;
    }
    var five = (family === 'shoot') ? 'shooting' : 'driving';
    return (p && p.attrs && typeof p.attrs[five] === 'number') ? p.attrs[five] : 60;
  }

  /** 场上均值防守（复用概率层 teamRating，与引擎 rating() 同源；羁绊加成不在此计） */
  function defRatingOf(gs, side) {
    var ids = (gs && gs._onCourt && gs._onCourt[side]) || [];
    var list = [], i, p;
    for (i = 0; i < ids.length; i++) { p = gs._players[ids[i]]; if (p) list.push(p); }
    if (BHB.prob && BHB.prob.teamRating) return BHB.prob.teamRating(list, 'defense');
    return K('ATTR_PIVOT', 60);
  }

  /**
   * 传球质量（规格 §3.1，确定性、零 RNG）。
   *   充分传导（发生 PASS + 控球手强 + 压力低 + 团队型）→ 正向，≤ +PASS_BONUS_MAX
   *   仓促出手（无 PASS / 高压）                        → 负向，≥ -PASS_PENALTY_MAX
   * @returns {number} ∈ [-PASS_PENALTY_MAX, +PASS_BONUS_MAX]
   */
  function passQuality(gs, handlerId, shooterId, off, dfn) {
    var BONUS = K('PASS_BONUS_MAX', 0.05);
    var PEN = K('PASS_PENALTY_MAX', 0.04);
    if (!gs || !gs._players) return 0;
    var handler = gs._players[handlerId];
    if (!handler) return 0;

    // 控球能力代理（60 基线）：突破 / 投篮家族中值各半。
    // ⚠ 规格 §3.1 把它列为「基线代理」，但定版 q 公式未消费它 —— 此处如实保留计算口径，
    //   不擅自并入公式（并入即偏离定稿数值，违反「规格是唯一依据」）。
    var ballHandle = familyMid(handler, 'drive') * 0.5 + familyMid(handler, 'shoot') * 0.5;
    var defRating = defRatingOf(gs, dfn || (off === 'A' ? 'B' : 'A'));
    var pressure = (defRating - K('ATTR_PIVOT', 60)) / K('DEF_SCALE', 210);
    var social = BHB.Persona ? BHB.Persona.of(handler).social : 0.5;
    if (typeof social !== 'number' || !isFinite(social)) social = 0.5;
    var passed = (shooterId !== handlerId) ? 1 : 0;

    var q = passed * (BONUS * (1 - 0.5 * pressure)) * (0.6 + 0.8 * (social - 0.5))
      - (1 - passed) * PEN * (0.8 + 0.4 * pressure);

    q = clamp(q, -PEN, BONUS);
    if (gs._passStats) {
      if (q > 0) { gs._passStats.passBonus += 1; STATS.passBonus++; }
      else if (q < 0) { STATS.passPenalty++; }
    }
    return q;
  }

  /**
   * make-it-take-it 后设置转换动量（规格 §3.2）。dur:1 → 只覆盖下一回合，杜绝滚雪球。
   */
  function setTempo(gs, side) {
    if (!gs) return null;
    gs._tempoCarry = {
      side: side,
      shot: K('TEMPO_SHOT', 0.01),
      turnover: K('TEMPO_TURNOVER', -0.015),
      dur: K('TEMPO_DUR', 1)
    };
    if (gs._passStats) gs._passStats.tempo += 1;
    STATS.tempo++;
    return gs._tempoCarry;
  }

  /**
   * 下一回合消费转换动量。仅同侧、dur>0 才生效；消费后 dur-=1，归零即清空。
   * @returns {{shot:number,turnover:number}|null}
   */
  function consumeTempo(gs, side) {
    if (!gs) return null;
    var tc = gs._tempoCarry;
    if (!tc || tc.side !== side || !(tc.dur > 0)) return null;
    var out = { shot: tc.shot, turnover: tc.turnover };
    tc.dur -= 1;
    if (tc.dur === 0) gs._tempoCarry = null;
    return out;
  }

  /** 反向登记 C 类机制存活（62-balance.js 底部回调，同 Persona/Injury/EventPool 范式） */
  function registerLiveness(balance) {
    var B = balance || BHB.balance;
    if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
    B.registerMechanicLiveness('possessionBo', {
      key: 'possessionBo',
      expected: [1, Infinity],
      desc: 'P2-10 转球（传导质量 + 转换动量）与 BO 系列赛节奏机制',
      enabledByDefault: true,
      cClass: true,
      rationale: '转球+BO 是 C 类比赛节奏机制，默认开启',
      collect: function () { var s = stats(); return { count: s.passBonus + s.tempo, games: s.games }; },
      reset: resetStats
    });
    return true;
  }

  var Possession = {
    initGameState: initGameState,
    passQuality: passQuality,
    setTempo: setTempo,
    consumeTempo: consumeTempo,
    familyMid: familyMid,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.Possession = Possession;
  if (BHB.register) BHB.register('Possession', ['C', 'Util', 'Prob'], null, Possession);
})(window.BHB = window.BHB || {});
