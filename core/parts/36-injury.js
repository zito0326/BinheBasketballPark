/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 36-injury.js =====
 * P2-8 受伤系统。规格真源：design/spec/injury-p2-8.md（639 行）。
 *
 * 三层职责（规格 §2.2）：
 *   存量层 mulFor    —— 已挂在身上的伤 → 能力链乘性衰减（ctx.injuryMul），**始终生效**
 *   增量层 injuryCheck —— 比赛中新受伤的概率判定，**默认关闭**（Q7 / G7，保 RNG 中立）
 *   闸门层 isUnavailable —— severity ≥ 3 默认不可用，三处过滤点消费（§8.4），**始终生效**
 *
 * 铁律：
 *   1. 决策/变更分离（§5.2）：injuryCheck 只返回描述符，applyInjury 才改状态。
 *      P2-9 事件池只能经 applyInjury 变更，不得直写 injuries。
 *   2. 引擎不写玩家真身（§4.8）：赛中新伤先落 gs._injuries，赛后 commit 才写 p.injuries。
 *   3. RNG 中立（§4.6 / §7.4）：所有掷骰走 gs._randInjury 独立流，绝不碰 gs._rand。
 *   4. 读取侧全回退（§6.5）：字段缺失永不抛错。
 *   5. 不碰 attr20 / attrs / 当前 sta（§8.1 R9 朱柱漂移）——只产出一个瞬时标量。
 *
 * 签名兼容说明（实现层裁决，见文件末 SIGNATURE NOTE）：
 *   规格 §5.3 与 team-lead 接线单给出的参数顺序不一致，本模块对两套写法**都兼容**，
 *   靠首参类型嗅探分派，不强迫任何一方改口径。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }

  // 共享空数组：读取侧无伤时返回它，避免热路径每次分配（core 零热路径分配约定）
  var EMPTY = Object.freeze([]);

  /* ================================================================== *
   * C 类机制存活计数器（Balance.mechanicLiveness 的数据源，§7.3 / §8）
   * 与 P2-7 同策：不新增事件类型 → 事件白名单零改动，故只能自计数。
   * ================================================================== */
  var STATS = { occur: 0, unavailable: 0, games: 0, sev: { 1: 0, 2: 0, 3: 0 } };

  function stats() {
    return {
      occur: STATS.occur, unavailable: STATS.unavailable, games: STATS.games,
      sev1: STATS.sev[1], sev2: STATS.sev[2], sev3: STATS.sev[3]
    };
  }

  function resetStats() {
    STATS.occur = 0; STATS.unavailable = 0; STATS.games = 0;
    STATS.sev[1] = 0; STATS.sev[2] = 0; STATS.sev[3] = 0;
    return stats();
  }

  /* ================================================================== *
   * 1. 读取侧（纯函数，零 RNG，缺字段全回退 —— §6.5）
   * ================================================================== */

  /** 规范化单条伤病；非法 → null。severity 越界 clamp 到 1..3。 */
  function normalizeInjury(x) {
    if (!x || typeof x !== 'object') return null;
    var sev = x.severity;
    if (!isNum(sev)) sev = Number(sev);
    if (!isFinite(sev)) return null;
    sev = clamp(Math.round(sev), 1, 3);
    return {
      type: (typeof x.type === 'string' && x.type) ? x.type : 'generic',
      severity: sev,
      until: isNum(x.until) ? x.until : null,
      recovery: isNum(x.recovery) ? clamp(x.recovery, 0, 1) : 0,
      gamesOut: isNum(x.gamesOut) ? clamp(Math.round(x.gamesOut), 0, 99) : 0
    };
  }

  /** 活跃伤病数组（规范化副本）。缺失 → []。⚠ 会分配，勿放热路径；热路径用 mulFor/levelOf。 */
  function of(p) {
    if (!p) return EMPTY;
    var arr = p.injuries;
    if (!Array.isArray(arr) || arr.length === 0) return EMPTY;
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var n = normalizeInjury(arr[i]);
      if (n) out.push(n);
    }
    return out.length ? out : EMPTY;
  }

  /** injuryLevel 语义（§3.4 / §6.1）：max(severity)，空 → 0。**派生不存储**。零分配。 */
  function levelOf(p) {
    if (!p) return 0;
    var arr = p.injuries;
    if (!Array.isArray(arr)) return 0;
    var mx = 0;
    for (var i = 0; i < arr.length; i++) {
      var inj = arr[i];
      if (!inj) continue;
      var s = inj.severity;
      if (!isNum(s)) s = Number(s);
      if (!isFinite(s)) continue;
      s = clamp(Math.round(s), 1, 3);
      if (s > mx) mx = s;
    }
    return mx;
  }

  /** 耐操度读取回退（§6.2）：缺失/非数 → 75；clamp[0,100]。 */
  function durabilityOf(p) {
    var d = p && p.durability;
    if (!isNum(d)) return C.INJURY_DURABILITY_DEFAULT;
    return clamp(d, 0, 100);
  }

  /** 部位 type → 是否影响该动作（§3.3）。
   *  null 表 = 全部动作；**表中未登记的 type 亦回退全部动作**（宁可全衰减，不要漏配静默失效）。 */
  function affectsAction(type, action) {
    if (!action) return true;                       // 不给动作 → 视为全局查询
    var key = (typeof type === 'string' && type) ? type : 'generic';
    var map = C.INJURY_TYPE_ACTIONS;
    if (!Object.prototype.hasOwnProperty.call(map, key)) return true;
    var list = map[key];
    if (!list) return true;                         // null = 全部动作
    return list.indexOf(action) >= 0;
  }

  /**
   * 存量乘子（§3.1/§3.2，断言 G1/G2/G3）。零分配、零 RNG、纯确定性。
   * 无伤 / 该动作不受影响 → 恰好 1（中性恒等，回归逐位不变的基石）。
   * 多伤连乘后 clamp 到 [INJURY_MUL_FLOOR, 1]。
   */
  function mulFor(action, p) {
    if (!p) return 1;
    var arr = p.injuries;
    if (!Array.isArray(arr) || arr.length === 0) return 1;
    var m = 1, hit = false;
    for (var i = 0; i < arr.length; i++) {
      var inj = arr[i];
      if (!inj) continue;
      var s = inj.severity;
      if (!isNum(s)) s = Number(s);
      if (!isFinite(s)) continue;
      s = clamp(Math.round(s), 1, 3);
      if (!affectsAction(inj.type, action)) continue;
      m *= C.INJURY_SEV_MUL[s];
      hit = true;
    }
    if (!hit) return 1;
    // 上界 1：SEV_MUL 全 <1，理论不会 >1；仍显式 clamp 以满足 G3「永在 [0.40,1]」。
    return clamp(m, C.INJURY_MUL_FLOOR, 1);
  }

  /** opts 兼容：布尔 allowPlayHurt / {allowPlayHurt} / gs（读 gs._allowPlayHurt）。 */
  function readAllowPlayHurt(opts) {
    if (opts === true || opts === false) return opts;
    if (!opts || typeof opts !== 'object') return false;
    if (typeof opts.allowPlayHurt === 'boolean') return opts.allowPlayHurt;
    if (typeof opts._allowPlayHurt === 'boolean') return opts._allowPlayHurt;
    return false;
  }

  /**
   * 不可用闸门（§3.6，断言 G10）。severity ≥ INJURY_UNAVAIL_SEV 且未开「带伤出战」。
   * 缺字段 → false（永不误判为伤退，§6.5）。
   * @param {object} p
   * @param {boolean|object} [opts] true | {allowPlayHurt:true} | gs
   */
  function isUnavailable(p, opts) {
    if (!p) return false;
    // 停赛机制（P-REQ 2026-08-11）：任一伤病 gamesOut>0 → 强制不可用，
    // allowPlayHurt 不可绕过（q-2 决策：停赛是战略惩罚）。
    var arr = p.injuries;
    if (Array.isArray(arr)) {
      for (var i = 0; i < arr.length; i++) {
        var g = arr[i] && arr[i].gamesOut;
        if (isNum(g) && g > 0) { STATS.unavailable++; return true; }
      }
    }
    // 兼容旧语义（无 gamesOut 字段的存量重伤）：severity≥UNAVAIL_SEV 且未开带伤出战
    if (levelOf(p) >= C.INJURY_UNAVAIL_SEV) {
      if (readAllowPlayHurt(opts)) return false;
      STATS.unavailable++;
      return true;
    }
    return false;
  }

  /** 是否处于停赛期（gamesOut>0）。供 roster 排除 / UI 展示。零分配、纯读取。 */
  function isSuspended(p) {
    if (!p || !Array.isArray(p.injuries)) return false;
    for (var i = 0; i < p.injuries.length; i++) {
      var g = p.injuries[i] && p.injuries[i].gamesOut;
      if (isNum(g) && g > 0) return true;
    }
    return false;
  }

  /** 当前剩余停赛场次（取最大 gamesOut）。UI 展示用。 */
  function suspendGamesOf(p) {
    if (!p || !Array.isArray(p.injuries)) return 0;
    var mx = 0;
    for (var i = 0; i < p.injuries.length; i++) {
      var g = p.injuries[i] && p.injuries[i].gamesOut;
      if (isNum(g) && g > mx) mx = g;
    }
    return mx;
  }

  /* ================================================================== *
   * 2. 概率模型（§4.2 ~ §4.5）
   * ================================================================== */

  /** 动作固有身体风险；未登记动作 → 中性 1.00（不放大也不缩小）。 */
  function riskCoef(action) {
    var v = C.INJURY_RISK_COEF[action];
    return isNum(v) ? v : C.INJURY_RISK_DEFAULT;
  }

  /** durabilityFactor = DUR_BASE + (1 − D/100) × DUR_K。D=100 → 0.60（**不为 0**，R2）。 */
  function durabilityFactor(p) {
    return C.INJURY_DUR_BASE + (1 - durabilityOf(p) / 100) * C.INJURY_DUR_K;
  }

  /** 只读复用 56-rage.js（§8.6，Q3：不新增 RAGE_NEG_MUL）。无 Rage 模块 → 1。 */
  function rageNegMulOf(gs, p) {
    var Rg = BHB.Rage;
    if (!Rg || !gs || !p || p.id == null) return 1;
    if (typeof Rg.of !== 'function' || typeof Rg.negativeMul !== 'function') return 1;
    var v = Rg.negativeMul(Rg.of(gs, p.id));
    return isNum(v) ? v : 1;
  }

  /** pIncident（§4.2，断言 G4/G5）。纯函数，不掷骰。 */
  function incidentProb(action, p, gs) {
    var raw = C.INJURY_BASE_RATE * riskCoef(action) * durabilityFactor(p) * rageNegMulOf(gs, p);
    return clamp(raw, 0, C.INJURY_CHECK_MAX);
  }

  /** 带权 severity（§4.5）。与触发概率**解耦** —— durability 只调概率不调 severity。 */
  function severityPick(rand) {
    var w = C.INJURY_SEV_W;
    var x = rand();
    if (x < w[1]) return 1;
    if (x < w[1] + w[2]) return 2;
    return 3;
  }

  /* ================================================================== *
   * 3. GameState 侧（独立 RNG 流 + 本局临时态，§4.6 / §4.8）
   * ================================================================== */

  /**
   * 建独立流 + 本局临时伤病表。对齐 Persona.initGameState。
   * 全部字段 `_` 前缀 → 不序列化。
   * @param {object} gs
   * @param {number} [seed]  缺省取 gs.seed
   * @param {object} [opts]  {injuryEnabled|injuryCheck: bool, allowPlayHurt: bool}
   */
  function initGameState(gs, seed, opts) {
    if (!gs) return null;
    var s = (seed == null) ? gs.seed : seed;
    var mixed = ((s >>> 0) ^ (C.INJURY_RNG_SALT >>> 0)) >>> 0;
    gs._randInjury = (typeof BHB.rng === 'function') ? BHB.rng(mixed) : null;
    if (!gs._injuries) gs._injuries = {};       // { pid: [inc, ...] } 本局新伤，赛后 commit
    gs._injuryLatch = {};                       // (球员,回合) 去重闩锁，G6
    if (opts) {
      // 增量层默认 OFF（Q7 / §4.7）；两个键名都认（engine 用 injuryEnabled，balance 用 injuryCheck）
      gs._injuryCheck = !!(opts.injuryEnabled || opts.injuryCheck);
      gs._allowPlayHurt = !!opts.allowPlayHurt;
    } else {
      if (gs._injuryCheck === undefined) gs._injuryCheck = false;
      if (gs._allowPlayHurt === undefined) gs._allowPlayHurt = false;
    }
    STATS.games++;
    return gs._randInjury;
  }

  /** 惰性取独立流（手搓 gs 的测试也能工作，无需强制先 init）。 */
  function randOf(gs) {
    if (!gs) return null;
    if (!gs._randInjury) initGameState(gs);
    return gs._randInjury;
  }

  /** 增量层是否开启（默认 OFF —— 这是 G7「不消耗 gs._rand」的前提）。 */
  function isCheckEnabled(gs) {
    return !!(gs && gs._injuryCheck);
  }

  /* ================================================================== *
   * 4. 决策 / 变更（§5.2 —— P2-9 必须复用这两个入口，不得自行致伤）
   * ================================================================== */

  /**
   * 决策：判定是否新发一次受伤。**只决策不变更**。
   * 消耗 gs._randInjury（且仅在开关打开时消耗）；绝不碰 gs._rand。
   *
   * 兼容两套调用口径：
   *   team-lead 接线单：injuryCheck(action, player, gs)
   *   规格 §5.3：      injuryCheck(ctx, gs, player, action)
   * @returns {{severity:number,type:string,cause:string}|null}
   */
  function injuryCheck(a, b, c, d) {
    var action, p, gs;
    if (typeof a === 'string' || a == null) {
      action = a; p = b; gs = c;                       // (action, player, gs)
    } else {
      gs = b; p = c; action = d;                       // (ctx, gs, player, action)
    }
    if (!p) return null;
    if (!isCheckEnabled(gs)) return null;              // G7：默认 OFF → 零掷骰、零污染
    var rand = randOf(gs);
    if (!rand) return null;
    var pr = incidentProb(action, p, gs);
    if (!(pr > 0)) return null;
    if (rand() >= pr) return null;                     // 触发 roll
    var sev = severityPick(rand);                      // severity roll
    STATS.occur++;
    STATS.sev[sev]++;
    return {
      severity: sev,
      type: (action && C.INJURY_TYPE_BY_ACTION[action]) || 'generic',
      cause: action || 'generic'
    };
  }

  /** inc 归一：数字 sev / {severity,type,cause} 皆可。 */
  function toInc(x, fallbackType) {
    if (isNum(x)) {
      return { severity: clamp(Math.round(x), 1, 3), type: fallbackType || 'generic', cause: 'manual' };
    }
    if (x && typeof x === 'object') {
      var s = isNum(x.severity) ? x.severity : Number(x.severity);
      if (!isFinite(s)) return null;
      return {
        severity: clamp(Math.round(s), 1, 3),
        type: (typeof x.type === 'string' && x.type) ? x.type : (fallbackType || 'generic'),
        cause: (typeof x.cause === 'string' && x.cause) ? x.cause : 'manual'
      };
    }
    return null;
  }

  /** 由 inc 造一条伤病对象（§5.4）。until 需外层日历给，单场态为 null。 */
  function makeInjury(inc, until) {
    var sev = (inc && isNum(inc.severity)) ? clamp(Math.round(inc.severity), 1, 3) : 1;
    var out = isNum(inc.gamesOut)
      ? clamp(Math.round(inc.gamesOut), 0, 99)
      : (C.INJURY_SUSPEND_GAMES[sev] || 0);   // 缺省按 severity 推停赛场数
    return { type: inc.type, severity: inc.severity, until: isNum(until) ? until : null, recovery: 0, gamesOut: out };
  }

  /** 嗅探：这个对象像 GameState 吗？（用于 applyInjury / commit 的参数分派） */
  function looksLikeGs(x) {
    return !!(x && typeof x === 'object' &&
      (x._injuries !== undefined || x._randInjury !== undefined ||
        (x.possessionCount !== undefined && x.score !== undefined)));
  }

  /**
   * 变更：**唯一状态变更入口**（§5.2；P2-9 强制致伤也必须走这里）。
   *
   *   applyInjury(gs, player, inc)  → 写 gs._injuries[pid]（本局临时态，不碰真身，§4.8）
   *   applyInjury(player, sev|inc)  → 直接写 p.injuries（赛间 / 外层养成线用）
   *
   * @returns {object|null} 新伤病对象
   */
  function applyInjury(a, b, c) {
    if (looksLikeGs(a)) {
      var gs = a, p = b, inc = toInc(c);
      if (!p || !inc) return null;
      if (!gs._injuries) gs._injuries = {};
      var pid = p.id != null ? p.id : String(p);
      if (!gs._injuries[pid]) gs._injuries[pid] = [];
      var rec = makeInjury(inc, null);
      gs._injuries[pid].push(rec);
      return rec;
    }
    // 真身直写路径
    var pl = a, inc2 = toInc(b, c && typeof c === 'string' ? c : null);
    if (!pl || !inc2) return null;
    if (!Array.isArray(pl.injuries)) pl.injuries = [];
    var rec2 = makeInjury(inc2, (c && isNum(c.until)) ? c.until : null);
    pl.injuries.push(rec2);
    return rec2;
  }

  /**
   * 回合边界钩子（§4.1 / §8.7）：遍历双方在场球员各做**至多一次**判定（G6 去重）。
   * 由 50-game-engine.js step() 在 Rage.tickPossession 之后调用。
   * 默认 OFF → 直接 return，零开销、零 RNG。
   * @returns {Array} 本回合新增 [{pid, inc}]
   */
  function possessionCheck(gs) {
    if (!isCheckEnabled(gs) || !gs._onCourt) return EMPTY;
    var poss = gs.possessionCount || 0;
    var latch = gs._injuryLatch || (gs._injuryLatch = {});
    var out = [];
    var sides = ['A', 'B'];
    for (var si = 0; si < sides.length; si++) {
      var side = sides[si];
      var list = gs._onCourt[side];
      if (!list) continue;
      // 进攻方吃进攻动作风险，防守方吃防守动作风险；持球人另加突破风险。
      var offense = (gs.possession === side);
      for (var i = 0; i < list.length; i++) {
        var pid = list[i];
        var key = pid + '#' + poss;
        if (latch[key]) continue;                      // G6：同回合同球员只判一次
        latch[key] = 1;
        var p = gs._players && gs._players[pid];
        if (!p) continue;
        var action = offense
          ? (pid === gs.ballHolder ? 'drive' : 'offBallCut')
          : 'defBurstDrive';
        var inc = injuryCheck(action, p, gs);
        if (inc) {
          applyInjury(gs, p, inc);
          out.push({ pid: pid, inc: inc });
        }
      }
    }
    return out.length ? out : EMPTY;
  }

  /* ================================================================== *
   * 5. 赛后提交 / 赛间治愈（作用于真身，§4.8 / §6.3）
   * ================================================================== */

  /** 把一条本局临时伤落到真身（去重由调用方保证 —— commit 只做一次）。 */
  function pushToPlayer(p, rec) {
    if (!Array.isArray(p.injuries)) p.injuries = [];
    p.injuries.push({
      type: rec.type, severity: rec.severity, until: rec.until,
      recovery: rec.recovery || 0,
      gamesOut: isNum(rec.gamesOut) ? rec.gamesOut : 0
    });
  }

  /**
   * 赛后提交：gs._injuries → 真身 p.injuries。提交后清空临时表（幂等：再调返回 0）。
   *
   *   commit(gs, getPlayer)  规格 §5.3 口径；getPlayer 缺省用 gs._players
   *   commit(player, gs)     接线单口径；只提交这一名球员
   *
   * @returns {number} 提交条数
   */
  function commit(a, b) {
    if (looksLikeGs(a)) {
      var gs = a;
      var get = (typeof b === 'function') ? b
        : function (pid) { return gs._players && gs._players[pid]; };
      var pend = gs._injuries;
      if (!pend) return 0;
      var n = 0;
      Object.keys(pend).forEach(function (pid) {
        var recs = pend[pid];
        if (!recs || !recs.length) return;
        var p = get(pid);
        if (!p) return;
        for (var i = 0; i < recs.length; i++) { pushToPlayer(p, recs[i]); n++; }
        pend[pid] = [];
      });
      gs._injuries = {};
      return n;
    }
    // 单球员口径
    var pl = a, g = looksLikeGs(b) ? b : null;
    if (!pl || !g || !g._injuries) return 0;
    var pid2 = pl.id != null ? pl.id : String(pl);
    var list = g._injuries[pid2];
    if (!list || !list.length) return 0;
    for (var j = 0; j < list.length; j++) pushToPlayer(pl, list[j]);
    g._injuries[pid2] = [];
    return list.length;
  }

  /**
   * 赛间治愈推进（§6.3，作用于真身）。双轨：
   *   recovery += RECOVERY_PER_GAME[severity] × games   → ≥1 痊愈
   *   until 已到（给了 now 才判）                        → 痊愈
   * 痊愈的伤从 injuries 移除，append 进 injuryRecord（历史归档，Q2 并存不替换）。
   *
   *   recoveryTick(p, 2)                 推进 2 场
   *   recoveryTick(p, {games:2, now:D})  规格 §5.3 口径
   * @returns {{healed:Array, remaining:number, changed:boolean}}
   */
  function recoveryTick(p, opts) {
    var res = { healed: [], remaining: 0, changed: false };
    if (!p || !Array.isArray(p.injuries) || p.injuries.length === 0) return res;
    var games = 1, now = null;
    if (isNum(opts)) games = opts;
    else if (opts && typeof opts === 'object') {
      if (isNum(opts.games)) games = opts.games;
      else if (isNum(opts.dt)) games = opts.dt;
      if (isNum(opts.now)) now = opts.now;
    }
    if (games <= 0) { res.remaining = p.injuries.length; return res; }

    var keep = [];
    for (var i = 0; i < p.injuries.length; i++) {
      var inj = normalizeInjury(p.injuries[i]);
      if (!inj) { res.changed = true; continue; }     // 脏数据顺手清掉
      var rate = C.INJURY_RECOVERY_PER_GAME[inj.severity] || 0;
      inj.recovery = clamp(inj.recovery + rate * games, 0, 1);
      var healed = (inj.recovery >= 1) || (now !== null && inj.until !== null && now >= inj.until);
      if (healed) {
        inj.recovery = 1;
        if (!Array.isArray(p.injuryRecord)) p.injuryRecord = [];
        p.injuryRecord.push({ type: inj.type, severity: inj.severity, until: inj.until, healedAt: now });
        res.healed.push(inj);
        res.changed = true;
      } else {
        keep.push(inj);
        res.changed = true;
      }
    }
    p.injuries = keep;
    res.remaining = keep.length;
    return res;
  }

  /**
   * 停赛倒计时推进（P-REQ 2026-08-11）：对 p.injuries 每条伤病 gamesOut 减 games，到 0 复出。
   * 与 recoveryTick 解耦——recoveryTick 管"痊愈移除"，本函数只管"停赛场次倒计时"。
   * 由 series 层每场调用，且在 commit 本场新伤后跳过本场新伤者，错开一个场次，
   * 确保「停赛 N 场 = 缺席 N 场」（而非受伤当赛季后立刻少算一场）。
   * @returns {number} 仍处停赛的伤病条数
   */
  function tickSuspension(p, games) {
    if (!p || !Array.isArray(p.injuries) || p.injuries.length === 0) return 0;
    var n = games > 0 ? games : 1;
    var active = 0;
    for (var i = 0; i < p.injuries.length; i++) {
      var inj = normalizeInjury(p.injuries[i]);
      if (!inj) continue;
      inj.gamesOut = clamp(((inj.gamesOut || 0) - n), 0, 99);
      p.injuries[i] = inj;
      if (inj.gamesOut > 0) active++;
    }
    return active;
  }

  /* ================================================================== *
   * 6. C 类机制存活登记（control-manifest G2：稀有机制缺登即 CI 失败）
   *
   * ⚠ 登记前提：injuryOccur 批次必须**显式开启增量层**（默认 OFF），
   *   injuryUnavailable 批次必须**含 severity≥3 的球员**，否则两条恒 count=0。
   *   批次构造见 62-balance.injuryLivenessBatch。
   * 由 62-balance.js 在自身 init 末尾回调（加载顺序 36 < 62）。
   * ================================================================== */
  function registerLiveness(balance) {
    var B = balance || BHB.balance;
    if (!B || typeof B.registerMechanicLiveness !== 'function') return false;
    B.registerMechanicLiveness('injuryOccur', {
      expected: [1, Infinity],
      rateRange: [0.002, 20],        // 次/场；BASE 0.0022 × 8 人 × 数十回合 → 稀有但可测
      desc: 'P2-8 受伤发生（增量层，默认 OFF，需显式 injuryEnabled 开启）',
      enabledByDefault: false,       // §7.3 语义标注（registerMechanicLiveness 目前不消费，保留供后续）
      cClass: true,
      collect: function () { var s = stats(); return { count: s.occur, games: s.games }; },
      reset: resetStats
    });
    B.registerMechanicLiveness('injuryUnavailable', {
      expected: [1, Infinity],
      rateRange: [0.01, 200],        // 每场可被多个过滤点各查一次，带宽放宽
      desc: 'P2-8 重伤不可用过滤（存量层，始终开启）',
      enabledByDefault: true,
      cClass: true,
      collect: function () { var s = stats(); return { count: s.unavailable, games: s.games }; },
      reset: resetStats
    });
    return true;
  }

  /* ------------------------------------------------------------------ *
   * SIGNATURE NOTE（实现层裁决，需 team-lead 知悉）
   * 规格 §5.3 与接线单的参数顺序有 5 处不一致：
   *   injuryCheck(ctx,gs,p,action) vs (action,p,gs)
   *   applyInjury(gs,p,inc)        vs (p,sev)
   *   isUnavailable(p,opts)        vs (p,allowPlayHurt)
   *   recoveryTick(p,opts)         vs (p,dt)
   *   commit(gs,getPlayer)         vs (p)
   * 处理：**两套全兼容**，靠首参类型嗅探分派（looksLikeGs / typeof）。
   * 不擅自选边，也不让任何一方的调用点报错。
   * ------------------------------------------------------------------ */

  var Injury = {
    // 读取侧
    of: of,
    levelOf: levelOf,
    durabilityOf: durabilityOf,
    mulFor: mulFor,
    isUnavailable: isUnavailable,
    isSuspended: isSuspended,
    suspendGamesOf: suspendGamesOf,
    affectsAction: affectsAction,
    normalizeInjury: normalizeInjury,
    // 概率模型
    riskCoef: riskCoef,
    durabilityFactor: durabilityFactor,
    incidentProb: incidentProb,
    severityPick: severityPick,
    // 决策 / 变更
    injuryCheck: injuryCheck,
    applyInjury: applyInjury,
    possessionCheck: possessionCheck,
    // 真身侧
    commit: commit,
    recoveryTick: recoveryTick,
    tickSuspension: tickSuspension,
    // 工程
    initGameState: initGameState,
    isCheckEnabled: isCheckEnabled,
    stats: stats,
    resetStats: resetStats,
    registerLiveness: registerLiveness
  };

  BHB.Injury = Injury;
  if (BHB.register) BHB.register('Injury', ['C', 'Util', 'RNG'], null, Injury);
})(window.BHB = window.BHB || {});
