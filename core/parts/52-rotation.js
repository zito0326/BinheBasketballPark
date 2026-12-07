/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 52-rotation.js — 轮换与替补
 *
 * 4 人制下的换人逻辑。规则基线 §2.2：
 *   替补**可选**，允许配置 0–4 人替补席，死球时可换人；不设替补则全程 4 人打满。
 *
 * 触发时机：仅在死球（攻防转换需要清球）时由引擎调用，比赛中不打断回合。
 *
 * ⚠ 事件类型说明：GameEvent.type 是闭集，其中**没有 SUBSTITUTION 类型**。
 *   因此换人不单独发事件，而是挂在 POSSESSION_START 的 payload.subs 上，
 *   同时写入 gs._subLog 供赛后复盘。若后续需要独立换人播报，
 *   须由主理人批准新增 SUBSTITUTION 事件类型后再改。
 */
(function (BHB) {
  'use strict';

  var C = (BHB.Config = BHB.Config || {});
  function def(k, v) { if (C[k] === undefined || C[k] === null) C[k] = v; }

  def('SUB_FATIGUE_TH', 42);      // 场上球员疲劳超过此值才考虑换下
  def('SUB_MARGIN', 12);          // 替补必须比场上球员至少精神这么多
  def('SUB_MAX_PER_STOP', 1);     // 每次死球每队最多换几人
  def('SUB_MIN_POSSESSIONS', 3);  // 上场不足几个回合不轮换，避免抽搐式换人

  /**
   * 为单侧计算并执行换人。
   * @returns {Array} [{side, out, in, outFatigue, inFatigue}]
   */
  /** 该球员是否因重伤不可用（P2-8 §8.5）。无 Injury 模块 / 全员健康 → 恒 false（回归中立）。 */
  function unavailable(gs, pid) {
    var Ij = BHB.Injury;
    if (!Ij) return false;
    return Ij.isUnavailable(gs._players && gs._players[pid], gs && gs._allowPlayHurt);
  }

  function autoSub(gs, side) {
    var done = [];
    var bench = gs._bench[side];
    if (!bench || !bench.length) return done;
    var court, i, f, outId, inId, rec;

    // —— 阶段 0（P2-8 §8.5）：场上重伤 unavailable 者**优先强制换下**，不看疲劳、不受 SUB_MAX 限制。
    //   换上替补席**可用**者中最精神的一位；无可用替补则只能带伤留场（数据层已如实标注）。
    //   全员健康时本阶段一次都不进（unavailable 恒 false）→ 对健康花名册零影响、逐位不变。
    if (BHB.Injury) {
      court = gs._onCourt[side];
      for (var ci = 0; ci < court.length; ci++) {
        if (!unavailable(gs, court[ci])) continue;
        // 替补席最精神的**可用**者
        var subIdx = -1, subFat = Infinity;
        for (i = 0; i < bench.length; i++) {
          if (unavailable(gs, bench[i])) continue;   // 跳过同样重伤的替补
          f = BHB.fatigue.of(gs, bench[i]);
          if (f < subFat) { subFat = f; subIdx = i; }
        }
        if (subIdx < 0) continue;                    // 无可用替补 → 带伤留场
        outId = court[ci]; inId = bench[subIdx];
        court[ci] = inId; bench[subIdx] = outId;
        if (gs.ballHolder === outId) gs.ballHolder = inId;
        rec = {
          side: side, out: outId, 'in': inId,
          reason: 'injuryUnavailable',
          outFatigue: Math.round(BHB.fatigue.of(gs, outId) * 10) / 10,
          inFatigue: Math.round(subFat * 10) / 10,
          possIndex: gs.possessionCount
        };
        done.push(rec);
        gs._subLog.push(rec);
      }
    }

    // —— 阶段 1：常规疲劳轮换（原逻辑，不变）——
    var limit = C.SUB_MAX_PER_STOP;
    for (var k = 0; k < limit; k++) {
      court = gs._onCourt[side];
      if (!court.length || !bench.length) break;

      // 场上最累的人
      var outIdx = -1, outFat = -Infinity;
      for (i = 0; i < court.length; i++) {
        f = BHB.fatigue.of(gs, court[i]);
        if (f > outFat) { outFat = f; outIdx = i; }
      }
      if (outFat < C.SUB_FATIGUE_TH) break;

      // 替补席最精神的人（P2-8：跳过重伤不可用的候选，别把伤员换上场）
      var inIdx = -1, inFat = Infinity;
      for (i = 0; i < bench.length; i++) {
        if (unavailable(gs, bench[i])) continue;
        f = BHB.fatigue.of(gs, bench[i]);
        if (f < inFat) { inFat = f; inIdx = i; }
      }
      if (inIdx < 0) break;
      if (outFat - inFat < C.SUB_MARGIN) break;

      outId = court[outIdx];
      inId = bench[inIdx];
      court[outIdx] = inId;
      bench[inIdx] = outId;

      // 被换下的人若正持球，球权交给替补
      if (gs.ballHolder === outId) gs.ballHolder = inId;

      rec = {
        side: side, out: outId, 'in': inId,
        outFatigue: Math.round(outFat * 10) / 10,
        inFatigue: Math.round(inFat * 10) / 10,
        possIndex: gs.possessionCount
      };
      done.push(rec);
      gs._subLog.push(rec);
    }
    return done;
  }

  /** 两侧一起处理 */
  function autoSubAll(gs) {
    return autoSub(gs, 'A').concat(autoSub(gs, 'B'));
  }

  /** 手动换人（UI 调用）。返回是否成功 */
  function manualSub(gs, side, outId, inId) {
    var court = gs._onCourt[side], bench = gs._bench[side];
    var ci = court.indexOf(outId), bi = bench.indexOf(inId);
    if (ci < 0 || bi < 0) return false;
    court[ci] = inId;
    bench[bi] = outId;
    if (gs.ballHolder === outId) gs.ballHolder = inId;
    gs._subLog.push({
      side: side, out: outId, 'in': inId,
      manual: true, possIndex: gs.possessionCount
    });
    return true;
  }

  /** 当前阵容快照，供 UI 渲染 */
  function lineup(gs, side) {
    return {
      onCourt: gs._onCourt[side].slice(),
      bench: gs._bench[side].slice()
    };
  }

  BHB.rotation = {
    autoSub: autoSub,
    autoSubAll: autoSubAll,
    manualSub: manualSub,
    lineup: lineup
  };
})(window.BHB = window.BHB || {});
