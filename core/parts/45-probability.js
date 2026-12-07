/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 45-probability.js — 概率核心
 *
 * 全部公式忠实移植自 design/spec/sim/_final.py（蒙特卡洛定稿，已通过风险 A/B 验收）。
 * 三大负反馈机制在本层生效，**不是可选项**：
 *   · 连胜惩罚 STREAK_PENALTY  —— 连续得分方命中率逐球衰减，上限 STREAK_CAP 球
 *   · 追分补偿 COMEBACK_BONUS  —— 落后方按分差获得命中率补偿
 *   · 赛点系数 MATCH_POINT_FACTOR —— 距目标分仅剩 1 分时命中率打折（手紧）
 * 三者共同把 6 分制一边倒率压到 ~15.6%、期望回合数拉到 ~22.4。
 *
 * 命中率计算顺序（顺序不可调换，clamp 位置会影响结果）：
 *   base → 站位修正 → 属性修正（sho/drv 已是含体能衰减的单回合能力）
 *   → 连胜惩罚 → 赛点 → 追分
 *   → clamp[FG_MIN, FG_MAX] → 再除以防守质量 defQuality
 *   注：体力（体能）不在本层乘池乘数，已迁至能力链 staminaDecay
 *   （详见 55-ability-chain.js / production/PHASE2-ADR.md §4），避免重复惩罚。
 *
 * 本层是纯函数集合：不持有状态、不碰 DOM、不读全局可变量。
 */
(function (BHB) {
  'use strict';

  var C = (BHB.Config = BHB.Config || {});
  function def(k, v) { if (C[k] === undefined || C[k] === null) C[k] = v; }

  // 盖帽判定：对「已经确定不进」的出手做归因再标注，
  // 不改变任何命中概率，因此不影响已验收的数值模型。
  def('BLOCK_SHARE_INSIDE', 0.16);
  def('BLOCK_SHARE_OUTSIDE', 0.03);
  def('BLOCK_DEF_SCALE', 260);

  var U = BHB.util || BHB.Util || {};
  var clamp = U.clamp || function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };

  function stanceOf(stance) { return C.STANCE[stance] || C.STANCE.balanced; }

  /** 内线命中削减：协防人数越多越难打，有地板保护 */
  function rimMul(stance) {
    return Math.max(C.RIM_FLOOR, 1 - C.RIM_HELP_PENALTY * stanceOf(stance).helpers);
  }

  /** 防守质量系数：>1 表示防守强于基准。命中率除以它，失误率乘以它 */
  function defQuality(defRating) {
    return 1 + (defRating - C.ATTR_PIVOT) / C.DEF_SCALE;
  }

  /** 体能池 → 效率乘数（委托 42-fatigue，保持单一真源） */
  function staminaMul(poolValue) {
    if (BHB.fatigue && BHB.fatigue.multiplier) return BHB.fatigue.multiplier(poolValue);
    var tiers = C.STA_TIERS;
    for (var i = 0; i < tiers.length; i++) {
      if (poolValue >= tiers[i][0]) return tiers[i][1];
    }
    return tiers[tiers.length - 1][1];
  }

  /** 连胜惩罚乘数：连中 n 球后命中率衰减，n 计入上限 */
  function streakMul(count) {
    var n = Math.min(count || 0, C.STREAK_CAP);
    return 1 - C.STREAK_PENALTY * n;
  }

  /**
   * 追分补偿乘数。
   * @param {number} diff 己方得分 - 对方得分（负数为落后）
   */
  function comebackMul(diff) {
    var deficit = -diff;
    if (deficit < 1) return 1;
    var arr = C.COMEBACK_BONUS;
    var idx = Math.min(Math.floor(deficit), arr.length) - 1;
    return arr[idx];
  }

  /**
   * 投篮命中率主公式。
   * @param {object} o
   *   shot       'outside'|'mid'|'drive'|'post'
   *   stance     防守站位
   *   sho, drv   出手球员的「单回合」投篮/突破能力（已由 calcTurnAbility 采样，含体能衰减）。
   *              P2-3 起概率模型只消费此值，不再读固定扁平属性，亦不再单独乘体力池。
   *   streak     己方当前连续进球数
   *   matchPoint 是否处于赛点（己方再进 1 球即胜）
   *   diff       己方分差（负 = 落后）
   *   pool       （已弃用）体力现由能力链 staminaDecay 建模，shotProb 不再应用此乘数。
   *   defRating  对方场上均值防守
   *   fgMul      战术出手质量乘数（默认 1）
   * @returns {number} 0..1 命中概率
   */
  function shotProb(o) {
    var st = stanceOf(o.stance);
    var p = C.SHOT_BASE[o.shot];
    var inside = BHB.tactics.isInside(o.shot);

    if (inside) {
      p *= rimMul(o.stance);
      p *= 1 + (o.drv - C.ATTR_PIVOT) / C.DRIVE_SCALE;
    } else {
      p *= st.perim;
      p *= 1 + (o.sho - C.ATTR_PIVOT) / C.SHOOT_SCALE;
    }

    p *= streakMul(o.streak);
    if (o.matchPoint) p *= C.MATCH_POINT_FACTOR;
    p *= comebackMul(o.diff);  // P2-3：体力不再在本层乘池；已迁至能力链 staminaDecay（路线 A 无双惩）
    if (o.fgMul && o.fgMul !== 1) p *= o.fgMul;
    // P2-9 随机事件池：有界乘数，**必须在 clamp 之前**注入（规格 §4.2 / D8 —— 永不破护栏）。
    // 与 P2-10 的 passShot/tempoTurn 是并列 optional 字段，互不读取、互不覆盖（§5.3）。
    if (o && typeof o.eventShotMul === 'number' && o.eventShotMul !== 1) p = p * o.eventShotMul;
    // P2-10 转球 + BO（规格 §4.3）：与上面 P2-9 的 eventShotMul **并列**，互不读取、互不覆盖。
    //   全部为 optional 键（缺省 0）→ 既有调用方输出逐位不变；一律在 clamp 之前叠加（G10）。
    p += (o.tempoShot || 0) + (o.passShot || 0);
    p *= 1 + (o.homeAdv || 0);
    p *= 1 + (o.composure || 0);

    p = clamp(p, C.FG_MIN, C.FG_MAX);
    return p / defQuality(o.defRating);
  }

  /**
   * 失误率。防守越强越容易失误，己方越累越容易失误。
   * @param {object} o {defRating, pool, tovMul}
   */
  function turnoverChance(o) {
    var p = C.TOV_BASE * defQuality(o.defRating) / staminaMul(o.pool);
    if (o.tovMul && o.tovMul !== 1) p *= o.tovMul;
    // P2-9 随机事件池：有界加性偏移，**必须在 clamp 之前**注入（规格 §4.2 / D8）。
    if (o && typeof o.eventTurnOff === 'number' && o.eventTurnOff !== 0) p = p + o.eventTurnOff;
    // P2-10 转换动量失误减免（规格 §4.3）：optional 加性偏移，与 eventTurnOff 并列，clamp 之前叠加。
    p += (o.tempoTurn || 0);
    return clamp(p, 0, 0.95);
  }

  /**
   * 清球被断概率。防守方（即刚丢球的一方）防守属性越高，越可能断回来。
   * @param {number} stealerDefRating 尝试抢断一方的均值防守
   */
  function clearStealChance(stealerDefRating) {
    return C.CLEAR_STEAL_BASE * (1 + (stealerDefRating - C.ATTR_PIVOT) / C.DEF_SCALE);
  }

  /**
   * 进攻篮板率。
   * @param {number} offReb 进攻方均值篮板
   * @param {number} defReb 防守方均值篮板
   */
  function offRebChance(offReb, defReb) {
    return clamp(C.ORB_BASE * (1 + (offReb - defReb) / C.REB_SCALE), 0, 0.95);
  }

  /** 补篮命中率：只受站位护筐影响 */
  function putbackProb(stance) {
    return C.SHOT_BASE.putback * rimMul(stance);
  }

  /**
   * 已确定的打铁是否归因为被盖帽。纯标注，不改变命中结果。
   * @param {boolean} inside 是否内线出手
   * @param {number}  defRating 防守方均值防守
   * @param {function} rand
   */
  function isBlocked(inside, defRating, rand) {
    var base = inside ? C.BLOCK_SHARE_INSIDE : C.BLOCK_SHARE_OUTSIDE;
    var p = base * (1 + (defRating - C.ATTR_PIVOT) / C.BLOCK_DEF_SCALE);
    return rand() < clamp(p, 0, 0.6);
  }

  /* ------------------------------------------------------------------ *
   * 选择工具
   * ------------------------------------------------------------------ */

  /** 按权重函数从列表中抽一个元素 */
  function pickWeighted(list, weightFn, rand) {
    var n = list.length;
    if (!n) return null;
    var total = 0, w = new Array(n), i;
    for (i = 0; i < n; i++) {
      w[i] = Math.max(0.0001, weightFn(list[i], i));
      total += w[i];
    }
    var r = rand() * total;
    for (i = 0; i < n; i++) {
      r -= w[i];
      if (r <= 0) return list[i];
    }
    return list[n - 1];
  }

  /** 队伍某属性的场上均值 */
  function teamRating(players, key) {
    if (!players.length) return C.ATTR_PIVOT;
    var s = 0;
    for (var i = 0; i < players.length; i++) {
      var pl = players[i];
      // P2-5：球员对象仅含 attrs.*（无顶层属性）→ 顶层缺失时回退 attrs[key]，修复 defRating 恒 0 / rebounding 缺失
      var v = (pl && pl[key] != null) ? pl[key]
        : (pl && pl.attrs && pl.attrs[key] != null) ? pl.attrs[key]
        : 0;
      s += v;
    }
    return s / players.length;
  }

  var Prob = {
    rimMul: rimMul,
    defQuality: defQuality,
    staminaMul: staminaMul,
    streakMul: streakMul,
    comebackMul: comebackMul,
    shotProb: shotProb,
    turnoverChance: turnoverChance,
    clearStealChance: clearStealChance,
    offRebChance: offRebChance,
    putbackProb: putbackProb,
    isBlocked: isBlocked,
    pickWeighted: pickWeighted,
    teamRating: teamRating
  };

  BHB.prob = Prob;
  if (BHB.register) BHB.register('Prob', ['C', 'Tactics', 'Fatigue'], null, Prob);
})(window.BHB = window.BHB || {});
