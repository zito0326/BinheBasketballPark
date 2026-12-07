/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 35-persona.js =====
 * V1.4 路线 A 性格系统 BHB.Persona（P2-7）。
 * 规格真源：design/spec/personality-p2-7.md（631 行，规则层定版）。
 *
 * 两条正交轴（连续标量，值域 [0,1]，中性 0.5，1 为「更戏剧」一极）：
 *   volatility  铁稳定 steady ↔ 神经刀 neurotic   → **采样分布层**（能力链 step3′ + step7）
 *   social      绿叶 teamPlayer ↔ 独狼 selfish    → **决策层**（pickShooter 权重 + pickShot 族内拆分）
 *
 * 核心设计公理（所有系数必须服从）：
 *   **性格改变分布的形状，不改变分布的期望。**
 *   volatility 是均值守恒的方差调制器；social 是总量守恒的份额再分配器。
 *   → 性格不带来净胜率优势（断言 B1/B2：任意性格阵容互殴胜率 ∈[0.45,0.55]）。
 *
 * 中性锚点铁律：σ = 0 时所有公式**恒等退化为 P2-6 定稿行为**
 *   （varScale 恰为 1、burstSlump 恰为 0、事件概率恰为 0、usageMul 恰为 1、两个 share 逐位不变）。
 *
 * 架构定位（延续 P2-4 SkillPack / P2-5 Bond / P2-6 Rage 的模式）：
 *   **裁决权归本模块，能力链与战术层只消费算好的标量。** 能力链保持「哑」——它不该知道什么叫神经刀。
 *
 * ⭐ gs._rand 抽样计数中立契约（规格 §5.6，最重要的工程约束）：
 *   爆发/拉胯的掷骰全部走 gs._randPersona（seed ^ PERSONA_RNG_SALT 的独立流）；
 *   且 volatility ≤ 0.5 时事件概率**精确为 0**，直接短路、连 _randPersona 都不消耗。
 *   → 全员中性/旧档时 gs._rand 序列与 P2-6 定稿逐位相同（断言 R1/R2）。
 *
 * 依赖 05-constants(C.PERSONA_*)、10-util(Util.clamp)、12-rng(BHB.rng)。
 * 被 40-tactics / 50-game-engine / 55-ability-chain / 25-schema 消费。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var clamp = Util.clamp;

  var DEF = (C.PERSONA_DEFAULT != null) ? C.PERSONA_DEFAULT : 0.5;

  /* ------------------------------------------------------------------ *
   * 读取侧全回退（规格 §5.4 方案 A —— **强制项**）
   *
   * migrate_v2_v3 存在幂等早退（25-schema.js L240 `if (p.attr20 && ...) return p;`），
   * 已跑过 v2→v3 的存档永远补不到新字段。因此引擎**任何位置不得假设 p.personality 存在**，
   * 一律经 Persona.of() 取值：缺失 / 非数字 / NaN / 越界 → 一律回退 0.5 + clamp，
   * 不抛错、不告警。（该 migrate bug 已单独上报，本模块不修改迁移逻辑。）
   * ------------------------------------------------------------------ */

  /** 任意输入 → [0,1] 数字；非数字 / NaN / Infinity → 中性默认 */
  function num01(v) {
    if (typeof v !== 'number' || !isFinite(v)) return DEF;
    return clamp(v, 0, 1);
  }

  /** 规范化 personality 对象（供 25-schema.newPlayer / PlayerModel.update 复用，单一真源） */
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { volatility: DEF, social: DEF };
    }
    return { volatility: num01(raw.volatility), social: num01(raw.social) };
  }

  /** 球员 → {volatility, social}。永不抛错，永不返回 undefined。 */
  function of(p) {
    return normalize(p && p.personality);
  }

  /** 是否中性（两轴均为默认值）。用于热路径短路。 */
  function isNeutral(p) {
    var v = of(p);
    return v.volatility === DEF && v.social === DEF;
  }

  /** 有符号强度 σ = 2x − 1 ∈[−1,+1]；x=0.5 → 恰为 0（中性锚点的数学基础） */
  function sigma(x) {
    return 2 * num01(x) - 1;
  }

  /* ------------------------------------------------------------------ *
   * volatility 轴 · 机制 A：区间半宽缩放（能力链 step 3′ 消费）
   *
   * k_v = 1 + PERSONA_VAR_K * σ_vol，σ_vol=0 → k_v **严格 === 1.0**（断言 A4）。
   * 只给标量，几何应用（mid ± half*k_v）由能力链 scaleInterval 完成 ——
   * 与 P2-6「Rage 给 rageMul、能力链自己乘」的分工完全一致。
   * ------------------------------------------------------------------ */
  function varScale(volatility) {
    var k = 1 + C.PERSONA_VAR_K * sigma(volatility);
    return clamp(k, C.PERSONA_VAR_SCALE_MIN, C.PERSONA_VAR_SCALE_MAX);
  }

  function varScaleOf(player) {
    return varScale(of(player).volatility);
  }

  /* ------------------------------------------------------------------ *
   * volatility 轴 · 机制 B：爆发 / 拉胯事件（能力链 step 7 消费）
   * ------------------------------------------------------------------ */

  /** 事件触发概率。⚠ clamp(σ_vol, 0, 1)：volatility ≤ 0.5 → **精确 0**，
   *  不是「几乎不发生」而是「精确不发生」——这让 R1/R2 中性恒等成为可证明的恒等式而非统计近似。 */
  function eventProb(volatility) {
    return C.PERSONA_EVENT_P * clamp(sigma(volatility), 0, 1) + C.PERSONA_EVENT_FLOOR;
  }

  /* —— C 类机制存活计数器（Balance.mechanicLiveness 的数据源）——
   * 事件不落事件流（不新增事件类型 → 事件白名单与归一化契约零改动，与 P2-6 怒气同策），
   * 因此存活统计只能由本模块自计数。批次统计前调 resetStats()。 */
  var STATS = { burst: 0, slump: 0, games: 0 };

  function stats() {
    return { burst: STATS.burst, slump: STATS.slump, games: STATS.games };
  }

  function resetStats() {
    STATS.burst = 0; STATS.slump = 0; STATS.games = 0;
    return stats();
  }

  /** GameState 侧初始化：独立 RNG 流 + 回合级闩锁表。
   *  两者均以 `_` 前缀（遵循 gs._rand / gs._players / gs._bonds 约定）→ **不序列化**。
   *  @param gs   GameState
   *  @param seed 缺省取 gs.seed；与主流同种子、不同盐 → 序列不同但同样可复现。
   *
   *  ⚠ 读档恢复（规格 §5.6 开放问题）：现引擎 gs._rand 的策略是「不保存内部状态，
   *    靠 seed + 重放重建」。_randPersona 采用**完全相同**的策略（同样只靠 seed 重建），
   *    因此两条流的可复现性等价；若将来引擎改为保存 rng 内部状态，本函数需同步跟改。 */
  function initGameState(gs, seed) {
    if (!gs) return null;
    var s = (seed == null) ? gs.seed : seed;
    var mixed = ((s >>> 0) ^ (C.PERSONA_RNG_SALT >>> 0)) >>> 0;
    gs._randPersona = (typeof BHB.rng === 'function') ? BHB.rng(mixed) : null;
    if (!gs._persona) gs._persona = {};
    STATS.games++;
    return gs._randPersona;
  }

  /** 惰性取独立流（测试用的手搓 gs 也能工作，无需强制先 init） */
  function randOf(gs) {
    if (!gs) return null;
    if (!gs._randPersona) initGameState(gs);
    return gs._randPersona;
  }

  /** 入参兼容：数字标量 / {volatility} / 球员对象 / {personaVolatility} */
  function resolveVolatility(x) {
    if (typeof x === 'number') return num01(x);
    if (!x || typeof x !== 'object') return DEF;
    if (typeof x.volatility === 'number') return num01(x.volatility);
    if (typeof x.personaVolatility === 'number') return num01(x.personaVolatility);
    return of(x).volatility;
  }

  /**
   * 爆发 / 拉胯（signed 属性点），按 **(球员, 回合) 二元组闩锁**。
   *
   * ⚠ 为什么必须闩锁（规格 §3.4，最容易踩的坑）：
   *   familySample 单回合内对同一球员调用 calcTurnAbility **8 次**（shoot 5 + drive 3）。
   *   若每次独立掷骰：①事件频率 ×8；②单属性 +14 经家族均值稀释为 +2.8，戏剧性归零；
   *   ③shoot(5 项) 与 drive(3 项) 稀释系数不同 → 动作族之间产生隐性不对称。
   *   闩锁后，同回合内所有调用共享同一值，**同回合补篮（putback）也复用**
   *   —— 同一次进攻的手感应当连续。
   *
   * @param {string} pid 球员 id（闩锁键）
   * @param {number|object} ctx volatility 标量 / personality 对象 / 球员对象
   * @param {object} gs GameState（提供 possessionCount 与 _randPersona）
   * @returns {number} signed 属性点；无事件为 0
   */
  function burstSlump(pid, ctx, gs) {
    if (!gs || pid == null) return 0;

    var store = gs._persona || (gs._persona = {});
    var poss = gs.possessionCount || 0;
    var latch = store[pid];
    if (latch && latch.poss === poss) return latch.val;   // 同回合复用（含补篮）

    var p = eventProb(resolveVolatility(ctx));
    var val = 0;
    // p === 0（volatility ≤ 0.5）→ 直接短路：**一次随机数都不抽**，连独立流都不动。
    if (p > 0) {
      var r = randOf(gs);
      if (r && r() < p) {
        var isBurst = r() < C.PERSONA_EVENT_BURST_SHARE;   // 0.5 锁死 → 零均值
        var mag = C.PERSONA_EVENT_MIN + r() * (C.PERSONA_EVENT_MAX - C.PERSONA_EVENT_MIN);
        val = isBurst ? mag : -mag;
        if (isBurst) STATS.burst++; else STATS.slump++;
      }
    }
    store[pid] = { poss: poss, val: val };
    return val;
  }

  /** 规格 §5.7 签名：Persona.burstSlumpOf(gs, player) */
  function burstSlumpOf(gs, player) {
    if (!player || player.id == null) return 0;
    return burstSlump(player.id, of(player).volatility, gs);
  }

  /* ------------------------------------------------------------------ *
   * social 轴 · S1/S2：使用率乘子（引擎 pickShooter 权重消费）
   *
   * pickWeighted 无论权重如何都只抽一次 rand → 对 gs._rand 抽样计数中立。
   * 中性球员乘子 (1+0)*(1+0) = 1，权重逐位不变。
   * S2（传球率）是 S1 的**自然派生**：PERSONA_HOLD_K 推高独狼「自己就是持球人」
   * 的概率 → 引擎 `if (shooterId !== handler) push('PASS')` 自动少发 PASS 事件，
   * 零新增代码路径（规格 §4.3）。
   * ------------------------------------------------------------------ */
  function usageMul(social, isHandler) {
    var s = sigma(social);
    var m = (1 + C.PERSONA_USAGE_K * s) * (1 + C.PERSONA_HOLD_K * s * (isHandler ? 1 : 0));
    return clamp(m, 1 / (1 + C.PERSONA_USAGE_CAP), 1 + C.PERSONA_USAGE_CAP);
  }

  function usageMulOf(player, isHandler) {
    return usageMul(of(player).social, isHandler);
  }

  /** 出手占比乘子（不含持球加成）。team-lead 命名口径。 */
  function shotShare(social) {
    return usageMul(social, false);
  }

  /** 传球倾向指示量（= 持球时自持乘子的倒数）。
   *  ⚠ **引擎不消费此函数** —— PASS 事件率由 usageMul 自然派生（规格 §4.3）。
   *  仅供断言 C8 与 UI/解说做方向性读数，避免第二处真源。 */
  function passRate(social) {
    return 1 / usageMul(social, true);
  }

  /* ------------------------------------------------------------------ *
   * social 轴 · S3：出手类型族内二次拆分（40-tactics.pickShot 消费）
   *
   * ⭐ 绝不触碰 pd（内外线比例）。pd 是自适应防守均衡（rules-baseline-4v4 §4 风险 A）
   *   的唯一控制变量：内线出手占比 → 对手 pickStance 收缩/扩张 → 反过来改变内外线 EV。
   *   逐球员的 pd 偏移会 ①污染 gs._recent 内线标记序列 ②让阵容内线率取决于「上场了谁」
   *   ③使「凑一队特定性格」成为绕过自适应防守的主导策略（红线）。
   *
   *   而 driveShare 是**内线族内部**拆分（drive ↔ post，isInside 判定二者皆为内线）、
   *   outsideShare 是**外线族内部**拆分（outside ↔ mid，二者皆为外线）
   *   → 对自适应防守反馈环的输入完全不可见，内线率严格不变（断言 C9）。
   * ------------------------------------------------------------------ */
  function mixOf() {
    return (BHB.Config && BHB.Config.SHOT_MIX) || { driveShare: 0.72, outsideShare: 0.68 };
  }

  /** 独狼 σ=+1 → driveShare 下降（更多 post 背身单打）；绿叶 → 上升（更多借掩护 drive） */
  function driveShare(social, base) {
    var b = (typeof base === 'number') ? base : mixOf().driveShare;
    return clamp(b - C.PERSONA_ISO_K * sigma(social),
      C.PERSONA_DRIVE_SHARE_MIN, C.PERSONA_DRIVE_SHARE_MAX);
  }

  /** 独狼 σ=+1 → outsideShare 上升（更多干拔三分）；绿叶 → 下降（更多 mid） */
  function outsideShare(social, base) {
    var b = (typeof base === 'number') ? base : mixOf().outsideShare;
    return clamp(b + C.PERSONA_PULLUP_K * sigma(social),
      C.PERSONA_OUTSIDE_SHARE_MIN, C.PERSONA_OUTSIDE_SHARE_MAX);
  }

  /** pd 偏移。PERSONA_PD_K 恒 0 且不开放调参 → 本函数**恒返回 0**，
   *  作为断言 C9 的可机械验证入口（若有人日后改了常量，C9 立刻红）。 */
  function pdDelta(social) {
    return C.PERSONA_PD_K * sigma(social);
  }

  /** 规格 §5.7 签名：Persona.shotSplits(player, mix) */
  function shotSplits(player, mix) {
    var s = of(player).social;
    mix = mix || mixOf();
    return {
      driveShare: driveShare(s, mix.driveShare),
      outsideShare: outsideShare(s, mix.outsideShare)
    };
  }

  /* ------------------------------------------------------------------ *
   * 原型命名：展示层派生，**即时计算不落盘**（避免双真源）。
   * 引擎不读标签、只读标量。
   * ------------------------------------------------------------------ */
  function volTag(v) {
    if (v >= C.PERSONA_ARCHETYPE_HI) return 'neurotic';
    if (v >= C.PERSONA_ARCHETYPE_MID_HI) return 'swingy';
    if (v > C.PERSONA_ARCHETYPE_MID_LO) return 'normal';
    if (v > C.PERSONA_ARCHETYPE_LO) return 'composed';
    return 'steady';
  }

  function socTag(v) {
    if (v >= C.PERSONA_ARCHETYPE_HI) return 'lonewolf';
    if (v >= C.PERSONA_ARCHETYPE_MID_HI) return 'gunner';
    if (v > C.PERSONA_ARCHETYPE_MID_LO) return 'normal';
    if (v > C.PERSONA_ARCHETYPE_LO) return 'teamish';
    return 'glue';
  }

  var COMBO = {
    'neurotic|lonewolf': '街头杀手',
    'neurotic|glue': '气氛组',
    'steady|lonewolf': '稳定核心',
    'steady|glue': '工兵'
  };

  function archetypeOf(player) {
    var v = of(player);
    var vt = volTag(v.volatility), st = socTag(v.social);
    return { volatilityTag: vt, socialTag: st, comboName: COMBO[vt + '|' + st] || null };
  }

  /* ------------------------------------------------------------------ *
   * C 类机制存活登记（control-manifest G2：稀有机制缺登即 CI 失败）
   *
   * ⚠ 登记前提：liveness 批次样本**必须包含 volatility > 0.5 的球员**，
   *   否则两条断言恒为 count=0 → 恒 ok:false。批次构造见 62-balance.personaLivenessBatch。
   * 由 62-balance.js 在自身 init 末尾回调（加载顺序 35 < 62，故不能在本模块 init 时登记）。
   * ------------------------------------------------------------------ */
  function registerLiveness(balance) {
    var B = balance || BHB.balance;
    if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
    // reset 两条都指向同一个 resetStats：STATS 是共享计数器，重复清零幂等。
    B.registerMechanicLiveness('personaBurst', {
      expected: [1, Infinity],
      rateRange: [0.05, 40],         // 次/场；批次含 vol≈1 球员时的合理带宽（8 人 × 数十回合）
      desc: 'P2-7 性格爆发事件（volatility>0.5 才可能触发）',
      collect: function () { var s = stats(); return { count: s.burst, games: s.games }; },
      reset: resetStats
    });
    B.registerMechanicLiveness('personaSlump', {
      expected: [1, Infinity],
      rateRange: [0.05, 40],
      desc: 'P2-7 性格拉胯事件（volatility>0.5 才可能触发）',
      collect: function () { var s = stats(); return { count: s.slump, games: s.games }; },
      reset: resetStats
    });
    return true;
  }

  var Persona = {
    DEFAULT: DEF,
    // 读取侧
    of: of,
    normalize: normalize,
    isNeutral: isNeutral,
    sigma: sigma,
    // volatility
    varScale: varScale,
    varScaleOf: varScaleOf,
    eventProb: eventProb,
    burstSlump: burstSlump,
    burstSlumpOf: burstSlumpOf,
    // social
    usageMul: usageMul,
    usageMulOf: usageMulOf,
    shotShare: shotShare,
    passRate: passRate,
    driveShare: driveShare,
    outsideShare: outsideShare,
    pdDelta: pdDelta,
    shotSplits: shotSplits,
    // 展示层
    archetypeOf: archetypeOf,
    // 工程
    initGameState: initGameState,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.Persona = Persona;
  if (BHB.register) BHB.register('Persona', ['C', 'Util', 'RNG'], null, Persona);
})(window.BHB = window.BHB || {});
