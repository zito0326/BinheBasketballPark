/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 42-fatigue.js — 体能模型
 *
 * 契约字段：GameState.fatigue = { [playerId]: 0..100 }，**数值越高越累**。
 *
 * 模型：
 *   1. 每个回合（双方共享的时间刻度），场上 8 人同时累积疲劳
 *   2. 单人每回合消耗 = FATIGUE_DRAIN × drainMul(stamina)
 *      stamina = 65 时 drainMul = 1.0，消耗恰为 0.90 —— 与蒙特卡洛定稿模型对齐
 *   3. 内线强攻额外加体能负荷（rules-baseline §4 风险 A 的解法之一：
 *      长回合后内线效率崩塌，逼迫队伍不能一味打篮下）
 *   4. 替补席球员每回合回复体能（benchSize > 0 时才有意义）
 *   5. 队伍体能池 pool = 100 - 场上均值疲劳，下限 8
 *      pool → 命中/失误修正走分档表 STA_TIERS
 *
 * ⚠ 与定稿模型的一处**有意差异**：
 *   _final.py 中 stamina 属性完全不参与计算（体能池对双方以固定 0.90 衰减），
 *   这是原模型的已知简化，也是「铁人 STA85 胜率仅 46.8%」的根因。
 *   本实现按主理人要求让 stamina 决定衰减速率，并把基准点标定在 65：
 *   所有同质 65 体能阵容（= 全部验收算例）衰减仍为 0.90，数值逐位对齐；
 *   只有高/低体能阵容才体现差异，属于纯增益，不破坏已验收结论。
 */
(function (BHB) {
  'use strict';

  var C = (BHB.Config = BHB.Config || {});
  function def(k, v) { if (C[k] === undefined || C[k] === null) C[k] = v; }

  def('FATIGUE_DRAIN', 0.90);          // 基础每回合消耗（stamina=65 基线）
  def('FATIGUE_POOL_FLOOR', 8);        // 体能池下限，防止归零后概率崩坏
  def('FATIGUE_MAX', 100);             // 单人疲劳上限
  def('STAMINA_PIVOT', 65);            // 体能属性基准点
  def('STAMINA_DRAIN_SCALE', 200);     // 属性 → 衰减速率的标度
  def('FATIGUE_DRAIN_MIN_MUL', 0.55);  // 衰减乘数下限（铁人也会累）
  def('FATIGUE_DRAIN_MAX_MUL', 1.60);  // 衰减乘数上限
  def('BENCH_RECOVER', 1.80);          // 替补每回合回复量

  // 出手动作的额外体能负荷（只加在动作执行者身上）
  def('FATIGUE_ACTION_LOAD', {
    drive: 0.30,
    post: 0.25,
    mid: 0.08,
    outside: 0.04,
    putback: 0.22,
    clear: 0.06
  });

  // 体能池 → 效率乘数分档表（来源：_final.py STA_TIERS，定稿值）
  def('STA_TIERS', [
    [90, 1.02],
    [80, 1.00],
    [60, 0.97],
    [45, 0.92],
    [30, 0.85],
    [15, 0.76],
    [0, 0.68]
  ]);

  var U = BHB.util || BHB.Util || {};
  var clamp = U.clamp || function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };

  /** 体能属性 → 每回合衰减乘数。stamina=65 → 恰好 1.0 */
  function drainMul(stamina) {
    var s = (typeof stamina === 'number') ? stamina : C.STAMINA_PIVOT;
    var m = 1 - (s - C.STAMINA_PIVOT) / C.STAMINA_DRAIN_SCALE;
    return clamp(m, C.FATIGUE_DRAIN_MIN_MUL, C.FATIGUE_DRAIN_MAX_MUL);
  }

  /** 初始化全体球员疲劳为 0 */
  function init(gs, playerIds) {
    gs.fatigue = gs.fatigue || {};
    for (var i = 0; i < playerIds.length; i++) gs.fatigue[playerIds[i]] = 0;
    return gs.fatigue;
  }

  /** 单人加疲劳 */
  function addLoad(gs, pid, amount) {
    if (!pid || !amount) return;
    var cur = gs.fatigue[pid] || 0;
    gs.fatigue[pid] = clamp(cur + amount, 0, C.FATIGUE_MAX);
  }

  /** 单人回复 */
  function recover(gs, pid, amount) {
    if (!pid) return;
    var cur = gs.fatigue[pid] || 0;
    gs.fatigue[pid] = clamp(cur - amount, 0, C.FATIGUE_MAX);
  }

  /**
   * 推进一个回合的体能：场上消耗、替补回复。
   * @param {object} gs
   * @param {object} onCourt  {A:[pid...], B:[pid...]}
   * @param {object} bench    {A:[pid...], B:[pid...]}
   * @param {function} getPlayer pid → Player
   */
  function tickPossession(gs, onCourt, bench, getPlayer) {
    var sides = ['A', 'B'], s, i, pid, p;
    // D7：2v2（R.drain，≈ C.FATIGUE_DRAIN × 1.6）硬扛高消耗；4v4（R 无 drain 字段）回退 C.FATIGUE_DRAIN → 逐位不变（R4 安全）
    var R = gs.ruleset;
    var drain = (R && R.drain != null) ? R.drain : C.FATIGUE_DRAIN;
    for (s = 0; s < 2; s++) {
      var side = sides[s];
      var list = onCourt[side] || [];
      for (i = 0; i < list.length; i++) {
        pid = list[i];
        p = getPlayer(pid);
        addLoad(gs, pid, drain * drainMul(p ? p.stamina : C.STAMINA_PIVOT));
      }
      var bl = (bench && bench[side]) || [];
      for (i = 0; i < bl.length; i++) recover(gs, bl[i], C.BENCH_RECOVER);
    }
  }

  /** 动作额外负荷 */
  function actionLoad(gs, pid, action) {
    var amt = C.FATIGUE_ACTION_LOAD[action];
    if (amt) addLoad(gs, pid, amt);
  }

  /**
   * 队伍体能池：100 - 场上均值疲劳，下限 FATIGUE_POOL_FLOOR。
   * 与定稿模型的 sta[] 变量语义完全一致（越高越有劲）。
   */
  function pool(gs, playerIds) {
    if (!playerIds || !playerIds.length) return C.FATIGUE_MAX;
    var sum = 0;
    for (var i = 0; i < playerIds.length; i++) sum += (gs.fatigue[playerIds[i]] || 0);
    return Math.max(C.FATIGUE_POOL_FLOOR, C.FATIGUE_MAX - sum / playerIds.length);
  }

  /** 体能池 → 效率乘数（分档） */
  function multiplier(poolValue) {
    var tiers = C.STA_TIERS;
    for (var i = 0; i < tiers.length; i++) {
      if (poolValue >= tiers[i][0]) return tiers[i][1];
    }
    return tiers[tiers.length - 1][1];
  }

  /** 单人疲劳读数 */
  function of(gs, pid) { return gs.fatigue[pid] || 0; }

  /** 单人剩余体能百分比，供 UI 显示体力条 */
  function remainingPct(gs, pid) {
    return clamp(C.FATIGUE_MAX - of(gs, pid), 0, C.FATIGUE_MAX);
  }

  var Fatigue = {
    init: init,
    addLoad: addLoad,
    recover: recover,
    tickPossession: tickPossession,
    actionLoad: actionLoad,
    pool: pool,
    multiplier: multiplier,
    of: of,
    remainingPct: remainingPct,
    drainMul: drainMul
  };

  BHB.fatigue = Fatigue;
  if (BHB.register) BHB.register('Fatigue', ['C'], null, Fatigue);
})(window.BHB = window.BHB || {});
