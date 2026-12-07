/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 37-event.js =====
 * P2-9 随机事件池（Random Events · 环境扰动层）。
 * 规格真源：design/spec/event-pool-p2-9.md（486 行，D1-D9 裁决表 / §4 实现契约 / §5 接口 / §7 自测门）。
 *
 * 一句话：让「手感火热、裁判严判、主场沸腾、地板打滑」成为**有界、可辨识、关掉即中立**的
 *   比赛调味料——它改变概率与手感，但永不破 clamp 护栏。
 *
 * 三条通道（§5.4，互不串扰）：
 *   effect.buff    → 加性 ctx.buff       （能力链 55-ability-chain.js step7 L186 消费，§4.1）
 *   effect.shotMul → optional eventShotMul（45-probability.js shotProb，clamp 之前，§4.2）
 *   effect.turnOff → optional eventTurnOff（45-probability.js turnoverChance，clamp 之前，§4.2）
 *
 * 铁律：
 *   1. RNG 中立（D4 / §4.6）：随机扰动只消费 gs._randEvent 独立流，**绝不碰 gs._rand**；
 *      确定性事件走 strHash 派生，**零 RNG 消耗**。关闭事件池 → 主流逐位不变（断言 G4）。
 *   2. 不写球员真身（§6.1 / §5.1）：只写 gs._eventStack（本局瞬时态），
 *      不碰 PM.get 真身 / p.injuries / p.events / attr20（断言 G11）。
 *   3. 不破 clamp（D8）：shotProb ∈[FG_MIN,FG_MAX]、turnoverChance ∈[0,0.95]、
 *      ctx.buff 有界 ±EVENT_BUFF_CAP（断言 G3 / G9）。
 *   4. 与 P2-10 正交（§5.3）：只写 eventShotMul/eventTurnOff，**绝不读** passShot/tempoTurn。
 *   5. 事件绝不致伤（§8.5）：只读 Injury 产出，不逆向写 gs._injuries。
 *   6. 读取侧全回退（§6.3）：字段缺失永不抛错。
 *
 * 编号 37 位于 36-injury 之后、40-tactics 之前（bundle 按数字前缀升序，加载顺序自洽）。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C || {};

  function clampN(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function numOr(v, d) { return isNum(v) ? v : d; }
  /** 取常量（缺失回退），保证手搓测试环境也能跑 */
  function cn(k, d) { return isNum(C[k]) ? C[k] : d; }

  // 共享空数组：读取侧无事件时返回它，避免热路径每次分配（core 零热路径分配约定）
  var EMPTY = Object.freeze([]);
  var NEUTRAL_MODS = Object.freeze({ shotMul: 1, turnOff: 0 });

  /* ================================================================== *
   * C 类机制存活计数器（Balance.mechanicLiveness 的数据源，§7.3 / D9）
   * 与 P2-7/P2-8 同策：不新增事件类型 → 事件白名单零改动，故只能自计数。
   * ================================================================== */
  var STATS = { games: 0, fired: 0, randomFired: 0, determFired: 0, ticks: 0, expired: 0 };

  function stats() {
    return {
      games: STATS.games, fired: STATS.fired,
      randomFired: STATS.randomFired, determFired: STATS.determFired,
      ticks: STATS.ticks, expired: STATS.expired
    };
  }

  function resetStats() {
    STATS.games = 0; STATS.fired = 0; STATS.randomFired = 0;
    STATS.determFired = 0; STATS.ticks = 0; STATS.expired = 0;
    return stats();
  }

  /* ================================================================== *
   * 0. strHash —— djb2 变体，返回 uint32（§8.3 / D4）
   *   与 58-commentary.js L34-44 **同源实现**，但有意内联一份：
   *   commentary 的 strHash 是模块私有符号，不导出；P2-9 不依赖其私有实现。
   *   若 BHB.Util.strHash 将来被提升为共享函数（Q3），此处自动复用。
   * ================================================================== */
  var sharedHash = (BHB.Util && BHB.Util.strHash) || (BHB.util && BHB.util.strHash) || null;

  function strHash(s) {
    if (typeof sharedHash === 'function') return sharedHash(s) >>> 0;
    if (typeof s !== 'string' || !s.length) return 0;
    var h = 5381;
    for (var i = 0; i < s.length; i++) {
      h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return h >>> 0;
  }

  /* ================================================================== *
   * 1. 事件池读取（纯函数，零 RNG，缺字段全回退 —— §6.3）
   * ================================================================== */

  /** 常量事件池；缺失/非数组 → [] */
  function pool() {
    var p = C.EVENT_POOL;
    return Array.isArray(p) ? p : EMPTY;
  }

  /** 按 id 取事件定义；找不到 → null */
  function defOf(id) {
    var arr = pool();
    for (var i = 0; i < arr.length; i++) if (arr[i] && arr[i].id === id) return arr[i];
    return null;
  }

  /** effect 归一：三通道各自有默认值，非法值不参与运算 */
  function effectOf(e) {
    var ef = (e && e.effect) || null;
    return {
      buff: numOr(ef && ef.buff, 0),
      shotMul: numOr(ef && ef.shotMul, 1),
      turnOff: numOr(ef && ef.turnOff, 0)
    };
  }

  /* ================================================================== *
   * 2. GameState 侧（独立 RNG 流 + 本局临时态，§4.4 / §6.1）
   * ================================================================== */

  /**
   * 建独立流 + 本局事件栈。对齐 Persona.initGameState / Injury.initGameState。
   * 全部字段 `_` 前缀 → 不序列化（gs.eventEnabled 例外，是开关不是状态）。
   * @param {object} gs
   * @param {number} [seed] 缺省取 gs.seed
   */
  function initGameState(gs, seed) {
    if (!gs) return null;
    var s = (seed == null) ? gs.seed : seed;
    var mixed = (((s >>> 0) || 1) ^ (cn('EVENT_RNG_SALT', 0x5EED0001) >>> 0)) >>> 0;
    gs._randEvent = (typeof BHB.rng === 'function') ? BHB.rng(mixed) : null;
    gs._eventStack = [];
    if (gs.eventEnabled === undefined) gs.eventEnabled = true;   // 默认 ON（D7）
    STATS.games++;
    return gs._randEvent;
  }

  /** 惰性取独立流（手搓 gs 的测试也能工作，无需强制先 init）。 */
  function randOf(gs) {
    if (!gs) return null;
    if (!gs._randEvent) initGameState(gs);
    return gs._randEvent;
  }

  /** 事件池是否开启（默认 ON，D7；关闭即中立 —— 这是 G4/G7 的前提）。 */
  function isEnabled(gs) {
    return !!(gs && gs.eventEnabled);
  }

  /* ================================================================== *
   * 3. 读取侧（供 turnAbility / shotProb / turnoverChance 消费，零 RNG）
   * ================================================================== */

  /** 当前生效事件数组（副本）。缺失 / 关闭 / 无事件 → []（§6.3 防御式，永不抛错）。 */
  function of(gs) {
    if (!gs || !isEnabled(gs)) return EMPTY;
    var st = gs._eventStack;
    if (!Array.isArray(st) || st.length === 0) return EMPTY;
    return st.slice();
  }

  /**
   * 加性能力偏移（→ ctx.buff，§4.1）。所有生效事件 effect.buff 之和，
   * clamp 到 ±EVENT_BUFF_CAP（D8 / G9：异类叠加也不爆表）。
   * @returns {number} 默认 0
   */
  function currentBuff(gs) {
    if (!gs || !isEnabled(gs)) return 0;
    var st = gs._eventStack;
    if (!Array.isArray(st) || st.length === 0) return 0;
    var sum = 0;
    for (var i = 0; i < st.length; i++) sum += numOr(st[i] && st[i].effect && st[i].effect.buff, 0);
    var cap = Math.abs(cn('EVENT_BUFF_CAP', 12));
    return clampN(sum, -cap, cap);
  }

  /**
   * 概率层修正（→ 45-probability.js optional 字段，§4.2）。
   *   shotMul = Π effect.shotMul（乘性）
   *   turnOff = Σ effect.turnOff（加性）
   * ⚠ 只产出本模块自己的两个字段，**绝不读取 P2-10 的 passShot/tempoTurn**（§5.3 / G10）。
   * @returns {{shotMul:number, turnOff:number}} 默认 {shotMul:1, turnOff:0}
   */
  function currentProbMods(gs) {
    if (!gs || !isEnabled(gs)) return NEUTRAL_MODS;
    var st = gs._eventStack;
    if (!Array.isArray(st) || st.length === 0) return NEUTRAL_MODS;
    var mul = 1, off = 0;
    for (var i = 0; i < st.length; i++) {
      var ef = st[i] && st[i].effect;
      mul *= numOr(ef && ef.shotMul, 1);
      off += numOr(ef && ef.turnOff, 0);
    }
    if (mul === 1 && off === 0) return NEUTRAL_MODS;
    return { shotMul: mul, turnOff: off };
  }

  /* ================================================================== *
   * 4. 状态变更（§3.6，D5：同 id 刷新不叠加、异类并存、到期清理）
   * ================================================================== */

  /**
   * 施加一个事件到 gs._eventStack。
   * 同 id **不叠加**，只刷新 duration（D5）；异类事件并存。
   * @returns {object|null} 生效中的事件实例
   */
  function apply(gs, e) {
    if (!gs || !e || !e.id) return null;
    if (!Array.isArray(gs._eventStack)) gs._eventStack = [];
    var dur = numOr(e.duration, cn('EVENT_DEFAULT_DURATION', 2));
    if (dur < 1) dur = 1;
    var st = gs._eventStack, i;
    for (i = 0; i < st.length; i++) {
      if (st[i] && st[i].id === e.id) { st[i].duration = dur; return st[i]; }   // 刷新，不叠加
    }
    var inst = {
      id: e.id,
      tag: e.tag || 'env',
      trigger: e.trigger || 'random',
      duration: dur,
      effect: effectOf(e),
      desc: e.desc || e.id
    };
    st.push(inst);
    return inst;
  }

  /** 主动移除一个事件（确定性事件转 off 时用）。@returns {boolean} 是否移除了 */
  function remove(gs, id) {
    if (!gs || !Array.isArray(gs._eventStack)) return false;
    var st = gs._eventStack;
    for (var i = st.length - 1; i >= 0; i--) {
      if (st[i] && st[i].id === id) { st.splice(i, 1); return true; }
    }
    return false;
  }

  /**
   * 回合边界清理（D5 / §3.6），与 Rage.tickPossession 同刻度。
   * 每个生效事件 duration--，移除 duration <= 0 的。零 RNG。
   */
  function tick(gs) {
    if (!gs || !Array.isArray(gs._eventStack) || gs._eventStack.length === 0) return;
    var st = gs._eventStack, keep = [], i;
    for (i = 0; i < st.length; i++) {
      var x = st[i];
      if (!x) continue;
      x.duration = numOr(x.duration, 1) - 1;
      if (x.duration > 0) keep.push(x);
      else STATS.expired++;
    }
    gs._eventStack = keep;
    STATS.ticks++;
  }

  /* ================================================================== *
   * 5. 触发（回合边界，§3.2 / §3.3，D1）
   * ================================================================== */

  /**
   * 场景系数（§3.4）：常规 1.00；末节 ×1.30；胶着（分差 ≤ EVENT_CLUTCH_GAP）×1.20；取 max。
   * 纯确定性，零 RNG。
   */
  function scenarioCoef(gs) {
    var co = C.EVENT_SCENARIO_COEF || { normal: 1.00, clutch: 1.20, late: 1.30 };
    var coef = numOr(co.normal, 1);
    if (!gs || !gs.score) return coef;
    var a = numOr(gs.score.A, 0), b = numOr(gs.score.B, 0);
    var target = numOr(gs.targetScore, 0);
    // 末节：领先方得分进度进入后 25%（possessionCount 无总量可参照，按得分进度等价折算）
    if (target > 0 && Math.max(a, b) >= target * cn('EVENT_LATE_PROGRESS', 0.75)) {
      coef = Math.max(coef, numOr(co.late, coef));
    }
    // 胶着：分差 ≤ 4
    if (Math.abs(a - b) <= cn('EVENT_CLUTCH_GAP', 4)) {
      coef = Math.max(coef, numOr(co.clutch, coef));
    }
    return coef;
  }

  /** 本回合的随机事件触发概率（§3.2）：clamp(BASE × scenarioCoef, [0, MAX])。零 RNG。 */
  function triggerRate(gs) {
    var p = cn('EVENT_BASE_RATE', 0.06) * scenarioCoef(gs);
    return clampN(p, 0, cn('EVENT_MAX_RATE', 0.15));
  }

  /**
   * 确定性事件是否处于 on（§3.3 / D4）：strHash 派生，**零 RNG 消耗**。
   * key = (e.determKey || EVENT_DETERM_KEY) + ':' + seed + ':' + floor(possessionCount / BUCKET)
   * 同一 (seed, possessionCount) 永远得同一结果（断言 G5）。
   * @param {object} gs
   * @param {object|string} ev 事件定义或事件 id
   * @returns {boolean}
   */
  function determOn(gs, ev) {
    var e = (typeof ev === 'string') ? defOf(ev) : ev;
    if (!e || !gs) return false;
    var bucket = Math.max(1, Math.floor(cn('EVENT_DETERM_BUCKET', 4)));
    var slot = Math.floor(numOr(gs.possessionCount, 0) / bucket);
    var key = (e.determKey || C.EVENT_DETERM_KEY || 'home') + ':' + (numOr(gs.seed, 0) >>> 0) + ':' + slot;
    var rate = clampN(cn('EVENT_DETERM_RATE', 0.12), 0, 1);
    return (strHash(key) % 100) < (rate * 100);
  }

  /** 按 weight 抽一个事件（消费传入的 rand —— 只会是 gs._randEvent）。 */
  function weightedPick(list, rand) {
    var n = list.length;
    if (!n || typeof rand !== 'function') return null;
    var w = new Array(n), total = 0, i, x;
    for (i = 0; i < n; i++) {
      x = numOr(list[i] && list[i].weight, 0);
      if (x < 0) x = 0;
      w[i] = x; total += x;
    }
    if (total <= 0) return null;
    var r = rand() * total;
    for (i = 0; i < n; i++) {
      r -= w[i];
      if (r <= 0) return list[i];
    }
    return list[n - 1];
  }

  /**
   * 回合边界判定（D1，引擎在 step() 的死球/回合边界处调用，§4.3）。
   *
   *   确定性事件：strHash 派生 on/off，写入/移除 _eventStack，**零 RNG**。
   *   随机事件  ：单次掷骰 pEvent（gs._randEvent），命中则 weightedPick 一个 apply。
   *
   * 关闭时（gs.eventEnabled falsy）直接 return [] —— 零掷骰、零开销（断言 G4/G7）。
   * @returns {object[]} 本回合新触发的事件实例数组
   */
  function possessionCheck(gs) {
    if (!gs || !isEnabled(gs)) return EMPTY;
    var fired = [];
    var arr = pool(), i, e;

    // ① 确定性事件（零 RNG 消耗，D4 / §3.3）
    for (i = 0; i < arr.length; i++) {
      e = arr[i];
      if (!e || e.trigger !== 'deterministic') continue;
      var on = determOn(gs, e);
      var had = false, st = gs._eventStack;
      if (Array.isArray(st)) {
        for (var j = 0; j < st.length; j++) if (st[j] && st[j].id === e.id) { had = true; break; }
      }
      if (on) {
        var inst = apply(gs, e);
        if (inst && !had) { fired.push(inst); STATS.fired++; STATS.determFired++; }
      } else if (had) {
        remove(gs, e.id);
      }
    }

    // ② 随机事件（只消费 gs._randEvent 独立流，绝不碰 gs._rand，§4.6）
    var rand = randOf(gs);
    if (rand) {
      var randoms = [];
      for (i = 0; i < arr.length; i++) {
        e = arr[i];
        if (e && e.trigger !== 'deterministic') randoms.push(e);
      }
      if (randoms.length && rand() < triggerRate(gs)) {
        var pick = weightedPick(randoms, rand);
        if (pick) {
          var pi = apply(gs, pick);
          if (pi) { fired.push(pi); STATS.fired++; STATS.randomFired++; }
        }
      }
    }

    return fired.length ? fired : EMPTY;
  }

  /* ================================================================== *
   * 6. C 类机制存活登记（control-manifest G2：稀有机制缺登即 CI 失败）
   *   由 62-balance.js 在自身 init 末尾回调（加载顺序 37 < 62）。
   * ================================================================== */
  function registerLiveness(balance) {
    var B = balance || BHB.balance;
    if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
    B.registerMechanicLiveness('eventActive', {
      key: 'eventActive',
      expected: [1, Infinity],
      rateRange: [0.02, 60],         // 次/场；BASE 0.06 × scenarioCoef × 数十回合 → 每场约 1-3 次
      desc: 'P2-9 随机事件触发（环境扰动层，默认 ON，关闭即中立）',
      enabledByDefault: true,        // D7：默认 ON
      cClass: true,
      rationale: '环境扰动是 C 类比赛调味料，默认开启以体现涌现叙事；关闭即回归中立',
      collect: function () { var s = stats(); return { count: s.fired, games: s.games }; },
      reset: resetStats
    });
    return true;
  }

  var EventPool = {
    // 读取侧（零 RNG，全回退）
    of: of,
    currentBuff: currentBuff,
    currentProbMods: currentProbMods,
    // 触发 / 状态
    possessionCheck: possessionCheck,
    tick: tick,
    apply: apply,
    remove: remove,
    // 模型（纯函数，可单测）
    strHash: strHash,
    scenarioCoef: scenarioCoef,
    triggerRate: triggerRate,
    determOn: determOn,
    weightedPick: weightedPick,
    pool: pool,
    defOf: defOf,
    // 工程
    initGameState: initGameState,
    isEnabled: isEnabled,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.EventPool = EventPool;
  if (BHB.register) BHB.register('EventPool', ['C', 'Util', 'RNG'], null, EventPool);
})(window.BHB = window.BHB || {});
