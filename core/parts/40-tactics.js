/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 40-tactics.js — 战术系统
 *
 * 职责：
 *   1. 队伍级进攻战术倾向（强攻内线 / 外线投射 / 稳健控球 / 均衡）
 *   2. 自适应防守站位（收缩护筐 pack / 均衡 balanced / 扩张扑外 extend）
 *   3. 出手选择分布（内外线 EV 比较 → 概率化选择）
 *
 * 设计依据：docs/rules-baseline-4v4.md §4 风险 A
 *   「所有进球 1 分」会让理性策略永远打篮下。解法是**自适应防守**：
 *   对手内线出手占比高 → 防守方收缩（helpers 2.40，内线命中大幅衰减、外线放空）
 *   对手外线出手占比高 → 防守方扩张（perim 0.82，外线受干扰、内线松动）
 *   由此「混合出手」成为最优解，投篮属性不贬值。
 *
 * 数值来源：design/spec/sim/_final.py（蒙特卡洛定稿，4000 场 × 多组验证）
 * 本层纯计算，不碰 DOM / Canvas。
 */
(function (BHB) {
  'use strict';

  var C = (BHB.Config = BHB.Config || {});

  /* ------------------------------------------------------------------ *
   * 调参表 BHB.Config
   *
   * 单一真源原则：五个主理人裁定的机制系数以 05-constants 的 BHB.C.MECH 为准，
   * 本文件只做**镜像**，不另立数值。BHB.C 被 Object.freeze，因此调参写在
   * BHB.Config 上；BHB.C.MECH 存在时优先取它，避免两套数字漂移。
   * 其余细粒度系数（基础命中、站位、篮板等）契约未覆盖，在此定义并标注来源。
   * ------------------------------------------------------------------ */
  function def(key, value) {
    if (C[key] === undefined || C[key] === null) C[key] = value;
  }
  var MECH = (BHB.C && BHB.C.MECH) || {};
  function defMech(key, fallback) {
    def(key, MECH[key] !== undefined ? MECH[key] : fallback);
  }

  // —— 主理人裁定的定稿参数（镜像自 BHB.C.MECH）——
  defMech('TOV_BASE', 0.16);                            // 基础失误率
  defMech('STREAK_PENALTY', 0.090);                     // 连胜惩罚 / 球
  defMech('STREAK_CAP', 6);                             // 惩罚累计上限
  defMech('MATCH_POINT_FACTOR', 0.87);                  // 赛点系数
  defMech('COMEBACK_BONUS', [1.06, 1.14, 1.24, 1.34]);  // 落后 1/2/3/4+ 补偿

  // —— 出手基础命中率（来源：_final.py BASE）——
  def('SHOT_BASE', {
    outside: 0.375,   // 三分线外远投
    mid: 0.445,       // 中距离
    drive: 0.580,     // 突破上篮
    post: 0.530,      // 背身强攻
    putback: 0.500    // 前场篮板补篮
  });

  // —— 防守站位系数（来源：_final.py STANCE）——
  //   helpers: 护筐协防人数当量，越高内线越难打
  //   perim  : 外线干扰系数，越高外线越好打（被放空）
  def('STANCE', {
    pack: { helpers: 2.40, perim: 1.20 },
    balanced: { helpers: 1.30, perim: 1.00 },
    extend: { helpers: 0.60, perim: 0.82 }
  });

  def('RIM_HELP_PENALTY', 0.155);   // 每单位协防对内线命中的削减
  def('RIM_FLOOR', 0.32);           // 内线命中削减地板，防止归零

  // —— 属性影响标度：(attr - PIVOT) / SCALE ——
  def('ATTR_PIVOT', 60);
  def('DRIVE_SCALE', 180);
  def('SHOOT_SCALE', 170);
  def('DEF_SCALE', 210);
  def('REB_SCALE', 210);

  def('FG_MIN', 0.05);
  def('FG_MAX', 0.85);

  def('ORB_BASE', 0.26);            // 前场篮板基础率
  def('CLEAR_STEAL_BASE', 0.075);   // 清球被断基础率

  // —— 出手选择混合参数 ——
  def('SHOT_MIX', {
    insideMin: 0.15,      // 内线选择概率下界
    insideSpan: 0.70,     // 可浮动区间
    logitK: 14,           // EV 差 → 选择概率的陡峭度
    driveShare: 0.72,     // 选内线时突破 vs 背身
    outsideShare: 0.68    // 选外线时三分 vs 中距离
  });

  // —— 自适应防守判定参数 ——
  def('STANCE_MEMORY', 6);          // 回溯对手最近 N 次出手
  def('STANCE_PACK_TH', 0.55);      // 内线占比 > 此值 → 收缩
  def('STANCE_EXTEND_TH', 0.45);    // 内线占比 < 此值 → 扩张
  def('STANCE_COMMIT', 0.88);       // 明确读出倾向时的执行率
  def('STANCE_NEUTRAL_BAL', 0.60);  // 中性局面选 balanced 的累积概率
  def('STANCE_NEUTRAL_PACK', 0.80); // 中性局面选 pack 的累积概率上界

  def('INSIDE_SHOTS', ['drive', 'post', 'putback']);

  // 基础层导出的是 BHB.Util（大写），契约文本写的是 BHB.util，两者都兼容
  var U = BHB.util || BHB.Util || {};
  var clamp = U.clamp || function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };

  /* ------------------------------------------------------------------ *
   * 战术预设
   *   pdBias   : 内线出手概率的加性偏移（0 = 中性，正数更爱打内线）
   *   tovMul   : 失误率乘数（控球型更稳）
   *   fgMul    : 命中率乘数
   *   packBias : 己方防守站位偏移（正数更爱收缩护筐）
   *   forceShot: 强制出手类型（仅平衡测试用，正常玩法为 null）
   *
   * 'balanced' 必须保持全 1 / 全 0 —— 它是蒙特卡洛定稿基线，
   * 改动即破坏 15.6% 一边倒率与 22.4 回合的验收结论。
   * ------------------------------------------------------------------ */
  var PRESETS = {
    balanced: {
      id: 'balanced', name: '均衡', desc: '内外结合，随防守站位择优出手',
      pdBias: 0, tovMul: 1, fgMul: 1, packBias: 0, forceShot: null
    },
    inside: {
      id: 'inside', name: '强攻内线', desc: '压迫篮筐，吃身体与突破属性',
      pdBias: 0.22, tovMul: 1.06, fgMul: 1, packBias: 0.04, forceShot: null
    },
    outside: {
      id: 'outside', name: '外线投射', desc: '拉开空间，吃投篮属性',
      pdBias: -0.22, tovMul: 0.94, fgMul: 1, packBias: -0.04, forceShot: null
    },
    control: {
      id: 'control', name: '稳健控球', desc: '减少失误，牺牲一点出手质量',
      pdBias: -0.06, tovMul: 0.88, fgMul: 0.98, packBias: 0, forceShot: null
    },
    // —— 以下两个仅供 62-balance.js 的风险 A 验收使用，不进 UI ——
    allDrive: {
      id: 'allDrive', name: '纯突破', desc: '（测试用）每球都冲篮下',
      pdBias: 0, tovMul: 1, fgMul: 1, packBias: 0, forceShot: 'drive'
    },
    allShoot: {
      id: 'allShoot', name: '纯投射', desc: '（测试用）每球都投三分',
      pdBias: 0, tovMul: 1, fgMul: 1, packBias: 0, forceShot: 'outside'
    }
  };

  var PLAYABLE = ['balanced', 'inside', 'outside', 'control'];

  /** 内线出手命中期望（未计连胜/体能/赛点修正，仅用于出手选择比较） */
  function insideEV(drv, stance) {
    var st = C.STANCE[stance] || C.STANCE.balanced;
    return C.SHOT_BASE.drive
      * Math.max(C.RIM_FLOOR, 1 - C.RIM_HELP_PENALTY * st.helpers)
      * (1 + (drv - C.ATTR_PIVOT) / C.DRIVE_SCALE);
  }

  /** 外线出手命中期望 */
  function outsideEV(sho, stance) {
    var st = C.STANCE[stance] || C.STANCE.balanced;
    return C.SHOT_BASE.outside
      * st.perim
      * (1 + (sho - C.ATTR_PIVOT) / C.SHOOT_SCALE);
  }

  /**
   * 自适应防守站位。
   * @param {number[]} recentInside 对手最近若干次出手的内线标记（1=内线, 0=外线）
   * @param {function} rand         [0,1) 随机源
   * @param {number}   packBias     防守方战术的收缩偏好
   * @returns {'pack'|'balanced'|'extend'}
   */
  function pickStance(recentInside, rand, packBias) {
    if (!recentInside || recentInside.length < 2) return 'balanced';
    var sum = 0;
    for (var i = 0; i < recentInside.length; i++) sum += recentInside[i];
    var insideRate = sum / recentInside.length + (packBias || 0);
    var r = rand();
    if (insideRate > C.STANCE_PACK_TH) {
      return r < C.STANCE_COMMIT ? 'pack' : 'balanced';
    }
    if (insideRate < C.STANCE_EXTEND_TH) {
      return r < C.STANCE_COMMIT ? 'extend' : 'balanced';
    }
    if (r < C.STANCE_NEUTRAL_BAL) return 'balanced';
    return r < C.STANCE_NEUTRAL_PACK ? 'pack' : 'extend';
  }

  /**
   * 出手类型选择。内外线期望值越接近，选择越随机；差距越大越偏向高期望一侧。
   * @param {object} o {sho, drv, stance, tactic, rand, personaSocial?}
   *   personaSocial {number} [0,1] 出手人的 social 轴（P2-7）。缺省 → 行为与 P2-6 定稿逐位一致。
   *                 亦接受别名 o.social（规格 §4.7 的命名口径）。
   * @returns {'outside'|'mid'|'drive'|'post'}
   */
  function pickShot(o) {
    var tac = o.tactic || PRESETS.balanced;
    // ⚠ forceShot 短路**必须在任何性格计算之前**（规格 §4.6 裁定 1）：
    //   否则 allDrive / allShoot 两个测试预设被性格污染，62-balance.js 的风险 A 验收结论作废。
    if (tac.forceShot) return tac.forceShot;

    var mix = C.SHOT_MIX;
    var rim = insideEV(o.drv, o.stance);
    var per = outsideEV(o.sho, o.stance);
    var pd = mix.insideMin + mix.insideSpan / (1 + Math.exp(-(rim - per) * mix.logitK));
    // ⭐ pd（内外线比例）**绝不受性格影响**（PERSONA_PD_K 恒 0，规格 §4.5 核心裁定）。
    //   pd 是自适应防守均衡的唯一控制变量：内线出手占比 → 对手 pickStance 收缩/扩张 → 改变内外线 EV。
    //   逐球员的 pd 偏移会污染 gs._recent 内线标记 → 反馈环进入未验证区域，
    //   并让「凑一队特定性格」成为绕过自适应防守的主导策略（红线）。守护断言见 C9。
    pd = clamp(pd + (tac.pdBias || 0), 0, 1);

    // —— P2-7 社交轴：只做**族内二次拆分**，对内线率完全不可见 ——
    //   isInside() 判定 drive/post/putback 全为内线、outside/mid 全为外线，
    //   故改这两个 share 不改变 inside 标记 → 蒙卡定稿基线零漂移。
    //   中性 social=0.5 → σ=0 → 两个 share 逐位等于 mix 原值（R1 恒等）。
    var driveShare = mix.driveShare;
    var outsideShare = mix.outsideShare;
    var social = (typeof o.personaSocial === 'number') ? o.personaSocial
      : (typeof o.social === 'number') ? o.social : null;
    if (social !== null && BHB.Persona) {
      driveShare = BHB.Persona.driveShare(social, mix.driveShare);
      outsideShare = BHB.Persona.outsideShare(social, mix.outsideShare);
    }

    // rand() 调用次数与 P2-6 定稿完全一致（分支结构未变）→ gs._rand 抽样计数中立。
    if (o.rand() < pd) {
      return o.rand() < driveShare ? 'drive' : 'post';
    }
    return o.rand() < outsideShare ? 'outside' : 'mid';
  }

  /** 该出手类型是否算内线 */
  function isInside(shot) {
    return C.INSIDE_SHOTS.indexOf(shot) !== -1;
  }

  var Tactics = {
    PRESETS: PRESETS,
    PLAYABLE: PLAYABLE,
    DEFAULT_ID: 'balanced',
    get: function (id) { return PRESETS[id] || PRESETS.balanced; },
    list: function () {
      return PLAYABLE.map(function (id) { return PRESETS[id]; });
    },
    pickStance: pickStance,
    pickShot: pickShot,
    insideEV: insideEV,
    outsideEV: outsideEV,
    isInside: isInside
  };

  BHB.tactics = Tactics;
  if (BHB.register) BHB.register('Tactics', ['C'], null, Tactics);
})(window.BHB = window.BHB || {});
