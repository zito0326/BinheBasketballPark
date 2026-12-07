/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 55-ability-chain.js =====
 * V1.4 路线 A 能力链 BHB.AbilityChain（见 production/PHASE2-ADR.md §4）。
 * 核心：单回合能力 calcTurnAbility = 区间 → 体能衰减 → 采样 → 技能包 → 羁绊 → 怒气 → buff → clamp。
 * 依赖 05-constants(C)、10-util(Util.clamp)、12-rng(BHB.rng)。
 *
 * 设计要点：
 *  - 本模块只定义纯函数。引擎接入在 P2-2（替换 50-game-engine 的扁平读）。
 *  - 技能包(P2-4)/羁绊(P2-5)/怒气(P2-6)/爆发拉胯(P2-7) 经 ctx 可选钩子预留接口：传入即应用，缺省不影响。
 *  - 采样依赖 BHB.rng 保证整局可复现；调用方（P2-2 引擎）须传入 per-game rng。
 *  - attr20 为区间属性真源；5 维 attrs 为派生中值视图（P2-2 前供现引擎兼容）。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var clamp = Util.clamp;

  // —— 区间合法性 ——
  function isInterval(x) {
    return Array.isArray(x) && x.length === 2 &&
      typeof x[0] === 'number' && typeof x[1] === 'number' &&
      x[0] <= x[1] && x[0] >= C.ATTR_MIN && x[1] <= C.ATTR_MAX;
  }

  // —— 体能衰减：返回有效区间 [effMin, effMax] ——
  // factor = cur/staminaMax ∈[0,1]；dec = 0.75 + 0.25*factor ∈ [0.75,1.0]
  // 体能低 → 区间整体下移（变差）且收窄（更可预测），还原 30-player-model.effectiveAttrs 的 0.75 下限。
  function staminaDecay(interval, curStamina, staminaMax) {
    var lo = interval[0], hi = interval[1];
    var factor = clamp((staminaMax > 0 ? curStamina / staminaMax : 1), 0, 1);
    var dec = 0.75 + 0.25 * factor;
    return [clamp(lo * dec, 0, 100), clamp(hi * dec, 0, 100)];
  }

  // —— 采样：在有效区间内确定性采样（依赖 rng，保证复现）——
  function sampleAbility(effMin, effMax, rng) {
    var r = rng || BHB.rng(1);
    return r.range(effMin, effMax + 1e-9); // [effMin, effMax]
  }

  // —— step 3′：性格波动的区间半宽缩放（P2-7 机制 A，规格 §3.1）——
  // effMin' = clamp(mid − half*k, 0, 100)；effMax' = clamp(mid + half*k, 0, 100)
  //
  // 设计裁定（必须遵守）：
  //  1. **只允许乘性缩放，禁止加性加宽**（如 half + c）。旧档 / 无 attr20 球员退化为 [v,v]
  //     （half=0），加性加宽会凭空为退化球员制造波动，破坏「旧档行为不变」的回归守护。
  //     乘性缩放对 half=0 天然无效果 —— 这是特性不是缺陷（断言 A5）。
  //  2. **缩放在体能衰减之后**：累了的铁稳定仍然是铁稳定；顺序反转会让体能间接调制性格。
  //  3. 均值守恒但受 clamp 截断：mid 距 0/100 墙不足 half*k 时 clamp 会把均值往内推（已知边界）。
  //
  // ⭐ 不改变 rng 调用次数：仍然是后续 sampleAbility 的**一次**采样，只是区间边界变了。
  function scaleInterval(effMin, effMax, k) {
    if (typeof k !== 'number' || !isFinite(k) || k === 1) return [effMin, effMax];
    var half = (effMax - effMin) / 2;
    if (half === 0) return [effMin, effMax];          // 退化区间：禁止凭空造波动
    var mid = (effMin + effMax) / 2;
    var kk = clamp(k, C.PERSONA_VAR_SCALE_MIN, C.PERSONA_VAR_SCALE_MAX);
    return [clamp(mid - half * kk, 0, 100), clamp(mid + half * kk, 0, 100)];
  }

  // —— 20区间 → 5维中值投影（派生视图，供现引擎 P2-2 前兼容）——
  function fold20to5(attr20, staminaMax) {
    var out = { shooting: 0, driving: 0, defense: 0, rebounding: 0, stamina: 0 };
    var map = C.ATTR20_TO_5;
    var sum = { shooting: 0, driving: 0, defense: 0, rebounding: 0 };
    var cnt = { shooting: 0, driving: 0, defense: 0, rebounding: 0 };
    C.ATTRS20.forEach(function (k) {
      var target = map[k];
      if (!target) return; // 组织/战术类无5维对应，忽略（信息损失，ADR 已承认）
      var iv = attr20[k];
      if (!iv) return;
      sum[target] += (iv[0] + iv[1]) / 2;
      cnt[target]++;
    });
    C.ATTRS.forEach(function (a) {
      if (a === 'stamina') {
        out.stamina = clamp(staminaMax || C.STAMINA_MAX_DEFAULT, 0, 100);
      } else {
        out[a] = cnt[a] ? clamp(Math.round(sum[a] / cnt[a]), 0, 100) : 60;
      }
    });
    return out;
  }

  // —— 5维 → 20区间展开（迁移用）；组织/战术类不在 FIVE_TO_ATTR20 中，由调用方补默认区间 ——
  function expand5to20(attrs, staminaMax) {
    var out = {};
    C.ATTRS20.forEach(function (k) { out[k] = C.ATTR20_DEFAULT.slice(); });
    var fmap = C.FIVE_TO_ATTR20;
    Object.keys(fmap).forEach(function (five) {
      var v = attrs[five];
      if (typeof v !== 'number') v = 60;
      fmap[five].forEach(function (k) {
        var lo, hi;
        if (k === 'layupNear') { lo = v - 2; hi = v + 10; }
        else if (k === 'midShot') { lo = v - 5; hi = v + 5; }
        else if (k === 'long2Shot') { lo = v - 8; hi = v + 4; }
        else if (k === 'threePt') { lo = v - 14; hi = v + 2; }
        else if (k === 'postUp') { lo = v - 12; hi = v + 6; }
        else if (k === 'crossoverDrive') { lo = v - 3; hi = v + 9; }
        else if (k === 'burstDrive') { lo = v - 2; hi = v + 9; }
        else if (k === 'pickDrive') { lo = v - 5; hi = v + 7; }
        else if (k === 'defBurstDrive') { lo = v - 6; hi = v + 6; }
        else if (k === 'defPostUp') { lo = v - 8; hi = v + 5; }
        else if (k === 'defShoot') { lo = v - 4; hi = v + 6; }
        else if (k === 'defThree') { lo = v - 10; hi = v + 4; }
        else if (k === 'steal') { lo = v - 6; hi = v + 7; }
        else if (k === 'rebound') { lo = v - 3; hi = v + 9; }
        else { lo = v; hi = v; }
        out[k] = [clamp(lo, 0, 100), clamp(hi, 0, 100)];
      });
    });
    return out;
  }

  // —— 主链：单回合能力（严格按原文档计算顺序）——
  function calcTurnAbility(action, player, ctx) {
    ctx = ctx || {};
    var rng = ctx.rng || BHB.rng(1);

    // 1. 取属性区间
    var interval = player.attr20 && player.attr20[action];
    if (!interval) {
      // 兜底：旧球员仅有 5 维 → 退化区间 [v,v]（无波动）
      var five = C.ATTR20_TO_5[action];
      var v = (player.attrs && five) ? player.attrs[five] : 60;
      interval = [v, v];
    }
    if (!isInterval(interval)) interval = C.ATTR20_DEFAULT.slice();

    // 2. 体能衰减 → 有效区间
    var cur = (ctx.curStamina != null) ? ctx.curStamina
      : (player.currentStamina != null ? player.currentStamina : 100);
    var max = (ctx.staminaMax != null) ? ctx.staminaMax
      : (player.staminaMax || C.STAMINA_MAX_DEFAULT);
    var eff = staminaDecay(interval, cur, max);

    // 3′. 性格波动 · 机制 A（P2-7）：区间半宽缩放。裁决权归 35-persona.js，本链只消费标量。
    //     双通道设计**精确镜像 P2-6 的 ctx.rageMul / ctx.rage**：
    //       ctx.varScale          —— 首选，调用方（引擎 turnAbility）传 Persona.varScaleOf(p)
    //       ctx.personaVolatility —— 兼容回退，未接 Persona 模块的调用方直传 [0,1] 标量
    //     两者同时存在以 varScale 优先；均缺省 → 不缩放（中性恒等，断言 R1/R2）。
    var vscale = null;
    if (typeof ctx.varScale === 'number') {
      vscale = ctx.varScale;
    } else if (typeof ctx.personaVolatility === 'number') {
      var Pv = BHB.Persona;
      if (Pv) vscale = Pv.varScale(ctx.personaVolatility);
    }
    if (vscale !== null && vscale !== 1) eff = scaleInterval(eff[0], eff[1], vscale);

    // 3. 采样 baseVal
    var baseVal = sampleAbility(eff[0], eff[1], rng);

    // 4. 技能包修正（P2-4 完整实现；此处应用 ctx.skillBonus 累乘系数）
    if (typeof ctx.skillBonus === 'number' && ctx.skillBonus !== 0) {
      baseVal *= (1 + ctx.skillBonus);
    }
    // 5. 羁绊加成（P2-5；ctx.bondBonus 为加成值，可正负）
    if (typeof ctx.bondBonus === 'number') {
      baseVal += ctx.bondBonus;
    }
    // 6. 怒气修正（P2-6）。档位判定与「仅进攻族生效」的裁决权归 56-rage.js：
    //    调用方（引擎 turnAbility）传入算好的倍率 ctx.rageMul = Rage.mulFor(action, rage)。
    //    ctx.rage 为兼容回退路径（无动作区分，仅供未接 Rage 模块的调用方使用）。
    if (typeof ctx.rageMul === 'number') {
      baseVal *= ctx.rageMul;
    } else if (typeof ctx.rage === 'number') {
      var R = BHB.Rage;
      baseVal *= R ? R.mulFor(action, ctx.rage) : 1;
    }
    // 6.5 伤病乘子（P2-8）。裁决权归 36-injury.js，能力链只消费标量（对齐 ctx.rageMul）。
    //     乘法语义（§8.1 R9 朱柱漂移）：**不复用加性的 ctx.buff**（§8.3），也不碰 attr20/attrs/sta。
    //     中性球员 / 该动作不受影响 → Injury.mulFor 恰为 1 → 此字段不写 → 逐位恒等（断言 G12）。
    //     调用方（引擎 turnAbility）传入算好的 ctx.injuryMul = Injury.mulFor(action, p)，已在 [0.4,1]。
    if (typeof ctx.injuryMul === 'number') {
      baseVal *= ctx.injuryMul;
    }
    // 7. 加性修正（可正可负）：
    //    ctx.buff       —— 预留给 P2-8 伤病 / P2-9 事件池
    //    ctx.burstSlump —— P2-7 性格爆发/拉胯（机制 B），由 35-persona.js 按 (球员,回合) 闩锁产出
    //    ⚠ 有意**不复用 ctx.buff**（规格 §3.6）：两个系统写同一字段会互相静默覆盖，
    //      且 C 类机制存活断言无法归因到底是谁在动它。分字段 = 可归因 + 可独立断言。
    var add = 0;
    if (typeof ctx.buff === 'number') add += ctx.buff;
    if (typeof ctx.burstSlump === 'number') add += ctx.burstSlump;
    if (add !== 0) baseVal += add;

    // 8. clamp + 取整
    return clamp(Math.round(baseVal), 0, 100);
  }

  var AbilityChain = {
    isInterval: isInterval,
    staminaDecay: staminaDecay,
    scaleInterval: scaleInterval,
    sampleAbility: sampleAbility,
    fold20to5: fold20to5,
    expand5to20: expand5to20,
    calcTurnAbility: calcTurnAbility
  };

  BHB.AbilityChain = AbilityChain;
  BHB.register('AbilityChain', ['C', 'Util', 'RNG'], null, AbilityChain);
})(window.BHB = window.BHB || {});
