/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 62-balance.js — 平衡自测工具
 *
 * 供主理人做数值验收：批量跑 N 场，输出统计聚合。
 * 复刻 design/spec/sim/_final.py 的验收矩阵，用于确认 JS 引擎实现
 * 与蒙特卡洛定稿模型在统计意义上一致。
 *
 * 用法（浏览器控制台或 Node 自测脚本）：
 *   BHB.balance.simulate(2000, { targetScore: 6 })
 *   BHB.balance.acceptance(2000).lines.join('\n')
 *
 * 本模块只在开发/调试期使用，不参与正式对局流程。
 */
(function (BHB) {
  'use strict';

  /** 五维简写 → 契约字段名 */
  function normalizeSpec(spec) {
    return {
      shooting: spec.shooting !== undefined ? spec.shooting : spec.SHO,
      driving: spec.driving !== undefined ? spec.driving : spec.DRV,
      defense: spec.defense !== undefined ? spec.defense : spec.DEF,
      rebounding: spec.rebounding !== undefined ? spec.rebounding : spec.REB,
      stamina: spec.stamina !== undefined ? spec.stamina : spec.STA
    };
  }

  /** 构造一支同质队伍（全部球员属性相同），用于对照实验。
   *  P2-7：spec.personality = {volatility, social} 时给全队挂同一性格
   *  （**不写该字段就完全不出现 personality 键** → 走 Persona.of() 回退，
   *   与 P2-6 定稿的球员对象逐字段相同，保证 R1 对拍成立）。 */
  function makeTeam(side, spec, size, name) {
    var s = normalizeSpec(spec);
    var persona = spec && spec.personality;
    var ids = [], players = [];
    size = size || BHB.Config.TEAM_SIZE;
    for (var i = 0; i < size; i++) {
      var pid = side + '_p' + i;
      ids.push(pid);
      var pl = {
        id: pid,
        name: side + '号位' + (i + 1),
        avatar: null,
        shooting: s.shooting, driving: s.driving, defense: s.defense,
        rebounding: s.rebounding, stamina: s.stamina,
        ovr: Math.round((s.shooting + s.driving + s.defense + s.rebounding + s.stamina) / 5),
        styleTag: null
      };
      if (persona) {
        pl.personality = {
          volatility: persona.volatility != null ? persona.volatility : 0.5,
          social: persona.social != null ? persona.social : 0.5
        };
      }
      // P2-8：spec.durability / spec.injuries 才挂对应字段（**不写就完全不出现该键**
      //   → 走 Injury 读取侧回退，与 P2-7 定稿的球员对象逐字段相同，保证 R1 对拍成立）。
      if (spec && spec.durability != null) pl.durability = spec.durability;
      if (spec && spec.injuries) {
        // 支持 injuries: [...] 直给，或 injuries: {every:k, severity:s, type:t} 按位次挂伤
        if (Array.isArray(spec.injuries)) {
          pl.injuries = spec.injuries.map(function (x) {
            return { type: x.type || 'generic', severity: x.severity, until: null, recovery: x.recovery || 0 };
          });
        } else if (spec.injuries.every && (i % spec.injuries.every) === 0) {
          pl.injuries = [{
            type: spec.injuries.type || 'generic',
            severity: spec.injuries.severity || 1,
            until: null, recovery: 0
          }];
        }
      }
      // P2-12：spec.skillPacks / spec.bond 才挂对应字段（**不写就完全不出现该键**
      //   → 走 SkillPack/Bond 读取侧回退，与 P2-11 定稿的球员对象逐字段相同，保证 R1 对拍成立）。
      //   仅 skillLivenessBatch / bondLivenessBatch 会显式传入。
      if (spec && spec.skillPacks) pl.skillPacks = spec.skillPacks;
      if (spec && spec.bond) {
        // 相邻两人结对（p0-p1、p2-p3…），保证 4 人首发时双方都在场 → 羁绊必然咬合
        var mate = (i % 2 === 0) ? (i + 1) : (i - 1);
        if (mate >= 0 && mate < size) {
          pl.bondList = [{
            targetPlayerId: side + '_p' + mate,
            bondType: spec.bond.bondType || 'friend',
            desc: spec.bond.desc || 'P2-12 存活批次羁绊',
            effectType: spec.bond.effectType || ['shoot', 'defense'],
            bonusValue: (spec.bond.bonusValue != null) ? spec.bond.bonusValue : 0.05
          }];
        }
      }
      players.push(pl);
    }
    return {
      team: { id: side, name: name || ('队' + side), color: null, playerIds: ids },
      players: players
    };
  }

  function median(sorted) {
    var n = sorted.length;
    if (!n) return 0;
    var mid = n >> 1;
    return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  var EVEN = { SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65 };

  /**
   * 批量模拟。
   * @param {number} n 场次
   * @param {object} opts
   *   targetScore {number}  目标分，默认 6
   *   teamA/teamB {object}  五维规格，默认均衡 65
   *   tacticA/tacticB {string} 战术 id
   *   seed        {number}  基准种子
   *   box         {boolean} 是否累计技术统计（慢约 2 倍）
   *   teamSize    {number}
   *   normalize   {boolean} 默认 true → 对外输出契约形态（home/away + C.EV）。
   *                         false → 引擎内部形态（A/B），仅 acceptance 矩阵做纯数值验收用，
   *                         避免逐事件摊平坐标/解说带来的 ~75× 热路径开销。
   * @returns {object} 聚合结果
   */
  function simulate(n, opts, norm) {
    opts = opts || {};
    n = n || 1000;
    // 默认归一化（供 UI 直接用 home/away + C.EV）。
    // 验收矩阵显式传 norm=false 走原始 A/B 形态，免去逐事件摊平坐标/解说的 ~75× 开销。
    if (norm === false) opts.normalize = false;
    else if (opts.normalize === undefined) opts.normalize = true;
    var target = opts.targetScore || BHB.Config.TARGET_SCORE_DEFAULT;
    var specA = opts.teamA || EVEN;
    var specB = opts.teamB || EVEN;
    var size = opts.teamSize || BHB.Config.TEAM_SIZE;
    var baseSeed = (opts.seed === undefined ? 20260805 : opts.seed) >>> 0;
    var wantBox = !!opts.box;
    var norm = opts.normalize !== false;   // 公开 API 默认归一化（供 UI）

    var A = makeTeam('A', specA, size);
    var B = makeTeam('B', specB, size);
    var players = A.players.concat(B.players);

    var winsA = 0, blow = 0, possList = [], marginSum = 0, abnormal = 0;
    var boxKeys = ['poss', 'fga', 'fgm', 'pa', 'pm', 'ia', 'im',
      'tov', 'stl', 'clearStl', 'orb', 'drb', 'ast', 'blk', 'pts'];
    var box = null, shotAgg = null;
    if (wantBox) {
      box = {};
      boxKeys.forEach(function (k) { box[k] = 0; });
      shotAgg = { outside: 0, mid: 0, drive: 0, post: 0, putback: 0 };
    }

    for (var i = 0; i < n; i++) {
      var r = BHB.engine.simulate({
        seed: (baseSeed + i * 2654435761) >>> 0,
        targetScore: target,
        teams: [A.team, B.team],
        players: players,
        teamSize: size,
        tactics: { A: opts.tacticA || 'balanced', B: opts.tacticB || 'balanced' },
        collectEvents: false,
        stats: wantBox,
        // P2-8：默认 undefined → 引擎侧 falsy → 增量层 OFF、_randInjury 零消耗（断言 G7）。
        //   只有 injuryLivenessBatch 会显式置 true。
        injuryEnabled: opts.injuryEnabled,
        allowPlayHurt: opts.allowPlayHurt,
        // P2-9：环境扰动层默认 ON（D7）→ 不传即 undefined，引擎侧 `!== false` 判定为开启。
        //   显式传 false 才关闭（G4/G7 的 RNG 中立对照批次用）。
        eventEnabled: opts.eventEnabled,
        // P2-10：转球默认 ON（D1）→ 不传即 undefined，引擎侧回落到 C.POSSESSION_ENABLED。
        //   显式传 false 才关闭（G7/R1 的 RNG 中立对照批次用）。
        possessionEnabled: opts.possessionEnabled,
        // 验收矩阵跑数万局，走原始形态避免逐事件摊平坐标/解说的开销；
        // 数值链路与 _final.py 保持逐字对应。契约形态由 selftest 冒烟/对拍段单独验证。
        normalize: norm
      });
      var st = r.state;
      var scA = norm ? st.score.home : st.score.A;
      var scB = norm ? st.score.away : st.score.B;
      var winner = norm
        ? (st.winner === 'home' ? 'A' : st.winner === 'away' ? 'B' : null)
        : st.winner;
      if (winner === 'A') winsA++;
      if (Math.min(scA, scB) <= 1) blow++;
      possList.push(st.possessionCount);
      marginSum += Math.abs(scA - scB);
      if (st._abnormal) abnormal++;

      if (wantBox && r.stats) {
        var tl = norm ? r.stats.teams.home : r.stats.teams.A;
        boxKeys.forEach(function (k) { box[k] += tl[k] || 0; });
        Object.keys(shotAgg).forEach(function (k) { shotAgg[k] += tl.shots[k] || 0; });
      }
    }

    possList.sort(function (a, b) { return a - b; });
    var sum = 0;
    for (var j = 0; j < possList.length; j++) sum += possList[j];

    var out = {
      n: n,
      targetScore: target,
      winRateA: winsA / n,
      blowoutRate: blow / n,
      abnormalRate: abnormal / n,
      margin: marginSum / n,
      poss: {
        mean: sum / n,
        median: median(possList),
        p25: possList[Math.floor(n / 4)],
        p75: possList[Math.floor(3 * n / 4)]
      }
    };
    if (wantBox) {
      out.box = {};
      boxKeys.forEach(function (k) { out.box[k] = box[k] / n; });
      out.box.fgPct = box.fga > 0 ? box.fgm / box.fga : 0;
      // 阵地抢断 = 总抢断 - 清球抢断。
      // rules-baseline §4bis 的统计表把「抢断」与「清球断」分列，此字段对应其「抢断」列。
      out.box.stlOpen = out.box.stl - out.box.clearStl;
      var typed = shotAgg.outside + shotAgg.mid + shotAgg.drive + shotAgg.post;
      out.box.perimeterRate = typed > 0 ? (shotAgg.outside + shotAgg.mid) / typed : 0;
      out.box.shots = {};
      Object.keys(shotAgg).forEach(function (k) { out.box.shots[k] = shotAgg[k] / n; });
    }
    return out;
  }

  /** 等属性预算（总和 325）的专精队，用于风险 A 验收 */
  var SPEC = {
    '射手 SHO85': { SHO: 85, DRV: 55, DEF: 62, REB: 58, STA: 65 },
    '突破 DRV85': { SHO: 55, DRV: 85, DEF: 62, REB: 58, STA: 65 },
    '锁匠 DEF85': { SHO: 58, DRV: 58, DEF: 85, REB: 59, STA: 65 },
    '篮板 REB88': { SHO: 55, DRV: 55, DEF: 62, REB: 88, STA: 65 },
    '铁人 STA85': { SHO: 58, DRV: 60, DEF: 62, REB: 60, STA: 85 },
    '均衡 65x5': EVEN
  };

  function f1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
  function pc(x) { return f1(x * 100) + '%'; }

  /**
   * 完整验收矩阵，对齐 _final.py 的输出结构。
   * @param {number} n 每个算例的场次
   */
  function acceptance(n, seed) {
    n = n || 2000;
    var base = seed === undefined ? 20260805 : seed;
    var L = [], data = {};
    function W(s) { L.push(s); }

    W('='.repeat(78));
    W('滨河 4V4 引擎自测 · 每算例 ' + n + ' 场 · 定稿参数');
    W('  TOV=' + BHB.Config.TOV_BASE
      + '  连胜罚=' + BHB.Config.STREAK_PENALTY + '/球(上限' + BHB.Config.STREAK_CAP + ')'
      + '  赛点=' + BHB.Config.MATCH_POINT_FACTOR
      + '  追分=' + BHB.Config.COMEBACK_BONUS.join('/'));
    W('='.repeat(78));

    W('');
    W('[验收 1] 风险B —— 各目标分的一边倒率与回合数（65 vs 65）');
    W('  目标分  一边倒%   期望回合  中位  P25-P75   平均分差');
    data.riskB = {};
    [3, 5, 6, 7, 8, 10, 15, 21].forEach(function (t, i) {
      var r = simulate(n, { targetScore: t, seed: base + i * 1000 }, false);
      data.riskB[t] = r;
      W('   ' + String(t).padStart(2) + '     ' + pc(r.blowoutRate).padStart(6)
        + '    ' + f1(r.poss.mean).padStart(6) + '   ' + String(r.poss.median).padStart(3)
        + '   ' + String(r.poss.p25).padStart(3) + '-' + String(r.poss.p75).padEnd(3)
        + '   ' + f1(r.margin));
    });

    W('');
    W('[验收 2] 风险A-1 —— 纯策略应被自适应防守压制（6 分制）');
    data.riskA1 = {};
    [['allDrive', '纯突破'], ['allShoot', '纯投射'], ['balanced', '混合']].forEach(function (p, i) {
      var r = simulate(n, { targetScore: 6, tacticA: p[0], seed: base + 50000 + i * 1000 }, false);
      data.riskA1[p[0]] = r;
      W('   A 策略 ' + p[1].padEnd(6) + ' 胜率 ' + pc(r.winRateA).padStart(6));
    });

    W('');
    W('[验收 3] 风险A-2 —— 等预算专精队 vs 均衡队（总属性均 325）');
    W('   专精类型        6分制胜率   10分制胜率');
    data.riskA2 = {};
    Object.keys(SPEC).forEach(function (name, i) {
      var r6 = simulate(n, { targetScore: 6, teamA: SPEC[name], seed: base + 90000 + i * 1000 }, false);
      var r10 = simulate(n, { targetScore: 10, teamA: SPEC[name], seed: base + 95000 + i * 1000 }, false);
      data.riskA2[name] = { t6: r6.winRateA, t10: r10.winRateA };
      W('   ' + name.padEnd(12) + '    ' + pc(r6.winRateA).padStart(6)
        + '      ' + pc(r10.winRateA).padStart(6));
    });

    W('');
    W('[验收 4] 实力差距 → 胜率（冷门空间）');
    W('   属性差   6分制胜率   10分制胜率');
    data.gap = {};
    [0, 5, 10, 15, 20, 25].forEach(function (d, i) {
      var s = { SHO: 65 + d, DRV: 65 + d, DEF: 65 + d, REB: 65 + d, STA: 65 + d };
      var r6 = simulate(n, { targetScore: 6, teamA: s, seed: base + 130000 + i * 1000 }, false);
      var r10 = simulate(n, { targetScore: 10, teamA: s, seed: base + 135000 + i * 1000 }, false);
      data.gap[d] = { t6: r6.winRateA, t10: r10.winRateA };
      W('    +' + String(d).padStart(2) + '      ' + pc(r6.winRateA).padStart(6)
        + '      ' + pc(r10.winRateA).padStart(6));
    });

    W('');
    W('[产出] 单队技术统计（65 vs 65，单场单队）');
    W('   目标分  进攻回合  出手  命中  命中率  失误  抢断  清球断  前板  后板  远投占比');
    data.box = {};
    [6, 10, 21].forEach(function (t, i) {
      var r = simulate(n, { targetScore: t, box: true, seed: base + 170000 + i * 1000 }, false);
      data.box[t] = r.box;
      var b = r.box;
      W('    ' + String(t).padStart(2) + '      ' + f1(b.poss).padStart(5)
        + '   ' + f1(b.fga).padStart(5) + ' ' + f1(b.fgm).padStart(5)
        + '  ' + pc(b.fgPct).padStart(6)
        + '  ' + f1(b.tov).padStart(4) + "  " + f1(b.stlOpen).padStart(4)
        + '   ' + f1(b.clearStl).padStart(4)
        + '   ' + f1(b.orb).padStart(4) + '  ' + f1(b.drb).padStart(4)
        + '   ' + pc(b.perimeterRate).padStart(6));
    });

    return { lines: L, data: data };
  }

  /* ================================================================== *
   * C 类「机制存活」登记与核查（control-manifest G2 / module-contracts L1332）
   *
   * 背景：稀有机制（爆发、拉胯、盖帽、清球断……）如果因接线断裂而**一次都没触发**，
   * 所有均值型断言仍然全绿 —— 因为「机制不生效」和「机制生效但影响很小」在聚合
   * 统计上无法区分。故约定：每个稀有机制必须登记一个存活探针，count===0 即红。
   *
   * ⚠ 责任边界：本模块只提供**登记表 + 核查算法**，不知道任何机制的内部实现；
   *   计数由各机制模块自持（如 35-persona.js 的 STATS）并通过 collect() 回传。
   * ================================================================== */
  var LIVENESS = {};      // key -> spec
  var LIVENESS_ORDER = [];

  /**
   * 登记一个机制存活探针。
   * @param {string} key  机制名（如 'personaBurst'）
   * @param {object} spec
   *   expected  [min,max]  触发**总次数**的期望区间，默认 [1, Infinity]
   *   rateRange [min,max]  每场触发次数的期望区间（可选；给了才校验）
   *   collect   fn -> {count, games}   由机制模块提供的计数快照
   *   reset     fn                     （可选）批次开始前清零
   *   desc      string
   */
  function registerMechanicLiveness(key, spec) {
    if (!key || !spec || typeof spec.collect !== 'function') return false;
    if (!LIVENESS[key]) LIVENESS_ORDER.push(key);
    LIVENESS[key] = {
      key: key,
      expected: spec.expected || [1, Infinity],
      rateRange: spec.rateRange || null,
      collect: spec.collect,
      reset: typeof spec.reset === 'function' ? spec.reset : null,
      desc: spec.desc || '',
      // 语义标注透传（P2-9 起 mechanicLiveness 一并回显，供自测门判「默认开/关」与 C 类归属）：
      //   enabled  —— 该机制是否默认开启（未标注视为 true，兼容 P2-7 既有登记）
      //   cClass   —— 是否计入 C 类稀有机制存活
      // ⚠ 纯信息字段，不参与 ok 判定 → 对既有断言零影响。
      enabled: spec.enabledByDefault !== false,
      cClass: !!spec.cClass
    };
    return true;
  }

  function listMechanicLiveness() { return LIVENESS_ORDER.slice(); }

  function resetMechanicLiveness() {
    LIVENESS_ORDER.forEach(function (k) { if (LIVENESS[k].reset) LIVENESS[k].reset(); });
  }

  /**
   * 核查所有已登记机制的存活性。
   * @param {object} [results] 可选覆盖：{key: {count, games}}，用于离线核查历史批次
   * @returns {object} {[key]: {count, games, rate, expected, rateRange, ok, reason}}
   */
  function mechanicLiveness(results) {
    var out = {};
    LIVENESS_ORDER.forEach(function (k) {
      var spec = LIVENESS[k];
      var snap = (results && results[k]) || spec.collect() || {};
      var count = snap.count || 0;
      var games = snap.games || 0;
      var rate = games > 0 ? count / games : 0;
      var lo = spec.expected[0], hi = spec.expected[1];
      var ok = true, reason = '';
      if (count < lo) { ok = false; reason = '触发 ' + count + ' 次 < 期望下限 ' + lo + '（机制可能未接线）'; }
      else if (count > hi) { ok = false; reason = '触发 ' + count + ' 次 > 期望上限 ' + hi; }
      else if (spec.rateRange && games > 0) {
        if (rate < spec.rateRange[0]) { ok = false; reason = '频率 ' + rate.toFixed(3) + '/场 < ' + spec.rateRange[0]; }
        else if (rate > spec.rateRange[1]) { ok = false; reason = '频率 ' + rate.toFixed(3) + '/场 > ' + spec.rateRange[1]; }
      }
      out[k] = {
        count: count, games: games, rate: rate,
        expected: spec.expected, rateRange: spec.rateRange,
        desc: spec.desc, enabled: spec.enabled, cClass: spec.cClass,
        ok: ok, reason: reason
      };
    });
    return out;
  }

  /**
   * P2-7 专用存活批次：必须**含 volatility > 0.5 的球员**，否则
   * eventProb 精确为 0 → personaBurst/personaSlump 恒 count=0 → 恒 ok:false。
   * 这不是「机制坏了」而是「批次样本选错了」，最容易误判，故单独封装。
   * @returns {object} mechanicLiveness() 结果
   */
  function personaLivenessBatch(n, seed) {
    n = n || 60;
    var Ps = BHB.Persona;
    if (Ps && Ps.resetStats) Ps.resetStats();
    resetMechanicLiveness();
    // A 队神经刀（vol=0.95）+ 独狼；B 队铁稳定（vol=0.05）作为对照。
    // 属性两侧一致 → 该批次同时是 B1 胜率红线的一个抽样点。
    simulate(n, {
      targetScore: 10,
      seed: (seed === undefined ? 20260807 : seed),
      teamA: { SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65, personality: { volatility: 0.95, social: 0.90 } },
      teamB: { SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65, personality: { volatility: 0.05, social: 0.10 } }
    }, false);
    return mechanicLiveness();
  }

  /**
   * P2-8 专用存活批次。两条断言的前提**各不相同**，最容易误判，故单独封装：
   *   injuryOccur       —— 增量层默认 OFF，必须显式 injuryEnabled:true，否则恒 count=0；
   *                        且 BASE_RATE 仅 0.0022，需要足够场次 × 低 durability 才能稳定出伤。
   *   injuryUnavailable —— 必须**批次里真的有 severity≥3 的球员**，否则闸门一次都不咬合。
   * 两队都挂：A 队玻璃人（durability 15）拉高触发率；B 队每 3 人一个 sev3 重伤 → 闸门必咬。
   * @returns {object} mechanicLiveness() 结果
   */
  function injuryLivenessBatch(n, seed) {
    n = n || 60;
    var Ij = BHB.Injury;
    if (Ij && Ij.resetStats) Ij.resetStats();
    resetMechanicLiveness();
    simulate(n, {
      targetScore: 10,
      seed: (seed === undefined ? 20260808 : seed),
      injuryEnabled: true,               // 显式开启增量层（否则 injuryOccur 恒 0）
      allowPlayHurt: false,              // 保持闸门生效（否则 injuryUnavailable 恒 0）
      teamA: {
        SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65,
        durability: 15                   // 玻璃人：durabilityFactor ≈ 1.45，触发率抬到可测区间
      },
      teamB: {
        SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65,
        durability: 15,
        injuries: { every: 3, severity: 3, type: 'knee' }   // 每 3 人一个 sev3 → unavailable 闸门必咬
      }
    }, false);
    return mechanicLiveness();
  }

  /* ------------------------------------------------------------------ *
   * P2-12 收口：补齐 P2-4/5/6/9/10 五个存活批次。
   * 每个批次的「样本前提」各不相同，与 persona/injury 同理单独封装（写清踩坑点）。
   * ⚠ 所有批次共用同一纪律：先 resetMechanicLiveness() → 跑批 → 立刻读走结果。
   * ------------------------------------------------------------------ */

  /**
   * P2-9 随机事件段。环境扰动层默认 ON（D7，引擎侧 `!== false`），
   * 此处**显式** eventEnabled:true 固化前提 —— 将来默认值若翻转，本批次不会静默变成恒 0。
   */
  function eventLivenessBatch(n, seed) {
    n = n || 60;
    var Ep = BHB.EventPool;
    if (Ep && Ep.resetStats) Ep.resetStats();
    resetMechanicLiveness();
    simulate(n, {
      targetScore: 10,
      seed: (seed === undefined ? 20260809 : seed),
      eventEnabled: true
    }, false);
    return mechanicLiveness();
  }

  /**
   * P2-10 转球 + BO 段。possessionBo 的 count = passBonus + tempo，
   * 二者都由 gs._passStats 驱动，而 _passStats 只在 Possession.initGameState 里建 —— 
   * 该函数又只在 gs.possessionEnabled 为真时被引擎调用，故必须显式置 true。
   */
  function possessionLivenessBatch(n, seed) {
    n = n || 60;
    var Po = BHB.Possession;
    if (Po && Po.resetStats) Po.resetStats();
    resetMechanicLiveness();
    simulate(n, {
      targetScore: 10,
      seed: (seed === undefined ? 20260810 : seed),
      possessionEnabled: true
    }, false);
    return mechanicLiveness();
  }

  /**
   * P2-4 技能包段。makeTeam 默认球员**不带** skillPacks，而引擎 L422 的守卫是
   * `if (SP && p.skillPacks && p.skillPacks.length)` → 不挂技能包时 collectSkillBonus
   * 一次都不进入，skillPackActive 恒 count=0。这是「样本选错」而非「机制坏了」，
   * 与 personaLivenessBatch 的 volatility>0.5 前提完全同构，故显式挂内置技能目录。
   */
  function skillLivenessBatch(n, seed) {
    n = n || 60;
    var SP = BHB.SkillPack;
    if (SP && SP.resetStats) SP.resetStats();
    resetMechanicLiveness();
    var packs = (SP && SP.SKILLS) ? SP.SKILLS : [];
    simulate(n, {
      targetScore: 10,
      seed: (seed === undefined ? 20260811 : seed),
      teamA: { SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65, skillPacks: packs },
      teamB: { SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65, skillPacks: packs }
    }, false);
    return mechanicLiveness();
  }

  /**
   * P2-5 羁绊段。makeTeam 默认球员**不带** bondList → seenPair 恒空 → acc 全 0，
   * bondActive 恒 count=0。必须显式给两队相邻结对挂羁绊（双方在场才生效）。
   */
  function bondLivenessBatch(n, seed) {
    n = n || 60;
    var Bd = BHB.Bond;
    if (Bd && Bd.resetStats) Bd.resetStats();
    resetMechanicLiveness();
    var bond = { effectType: ['shoot', 'defense'], bonusValue: 0.05 };
    simulate(n, {
      targetScore: 10,
      seed: (seed === undefined ? 20260812 : seed),
      teamA: { SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65, bond: bond },
      teamB: { SHO: 65, DRV: 65, DEF: 65, REB: 65, STA: 65, bond: bond }
    }, false);
    return mechanicLiveness();
  }

  /**
   * P2-6 怒气段。怒气由引擎 bumpRage（被断 / 被犯规 / 队友被犯规）自然驱动，
   * 无需特殊阵容；全程确定性、零 gs._rand 消耗，故本批次即普通均衡对局。
   */
  function rageLivenessBatch(n, seed) {
    n = n || 60;
    var Rg = BHB.Rage;
    if (Rg && Rg.resetStats) Rg.resetStats();
    resetMechanicLiveness();
    simulate(n, {
      targetScore: 10,
      seed: (seed === undefined ? 20260813 : seed)
    }, false);
    return mechanicLiveness();
  }

  /**
   * C 类总闸：跑各机制存活批次并汇总。
   * 含 P2-7 性格段 + P2-8 受伤段；后续机制在此追加自己的批次即可。
   * ⚠ 各段之间必须**串行且各自 reset** —— resetMechanicLiveness 会清所有已登记机制的计数，
   *   所以先跑完 persona 并读走结果，再跑 injury，不能交叉。
   * @returns {object} {ok, sections:{...}, lines:[...]}
   */
  function runSuite(opts) {
    opts = opts || {};
    var sections = {}, lines = [], allOk = true;

    function report(sec, keys) {
      keys.forEach(function (k) {
        var r = sec[k];
        if (!r) return;
        if (!r.ok) allOk = false;
        lines.push((r.ok ? '  ok  ' : '  RED ') + k.padEnd(18)
          + ' count=' + String(r.count).padStart(5)
          + ' games=' + String(r.games).padStart(4)
          + ' rate=' + r.rate.toFixed(3)
          + (r.ok ? '' : '  << ' + r.reason));
      });
    }

    if (opts.persona !== false) {
      var pv = personaLivenessBatch(opts.personaGames, opts.seed);
      sections.persona = pv;
      // 只报性格段自己的两条：本段批次不开增量伤病，injury* 计数必为 0，报了会误红。
      report(pv, ['personaBurst', 'personaSlump']);
    }

    // P2-8 受伤段
    if (opts.injury !== false) {
      var iv = injuryLivenessBatch(opts.injuryGames, opts.seed);
      sections.injury = iv;
      report(iv, ['injuryOccur', 'injuryUnavailable']);
    }

    // P2-9 随机事件段（P2-12 补：此前 eventActive 虽已登记但从未被 suite 验证）
    if (opts.event !== false) {
      var ev = eventLivenessBatch(opts.eventGames, opts.seed);
      sections.event = ev;
      report(ev, ['eventActive']);
    }

    // P2-10 转球 + BO 段（P2-12 补）
    if (opts.possession !== false) {
      var po = possessionLivenessBatch(opts.possessionGames, opts.seed);
      sections.possession = po;
      report(po, ['possessionBo']);
    }

    // P2-4 技能包段（P2-12 补：G2 合规硬缺口）
    if (opts.skill !== false) {
      var sk = skillLivenessBatch(opts.skillGames, opts.seed);
      sections.skill = sk;
      report(sk, ['skillPackActive']);
    }

    // P2-5 羁绊段（P2-12 补：GDD §4.3 L484 点名必须登记）
    if (opts.bond !== false) {
      var bd = bondLivenessBatch(opts.bondGames, opts.seed);
      sections.bond = bd;
      report(bd, ['bondActive']);
    }

    // P2-6 怒气段（P2-12 补）
    if (opts.rage !== false) {
      var rg = rageLivenessBatch(opts.rageGames, opts.seed);
      sections.rage = rg;
      report(rg, ['rageActive']);
    }
    return { ok: allOk, sections: sections, lines: lines };
  }

  BHB.balance = {
    simulate: simulate,
    acceptance: acceptance,
    makeTeam: makeTeam,
    SPEC: SPEC,
    EVEN: EVEN,
    // —— C 类机制存活 ——
    registerMechanicLiveness: registerMechanicLiveness,
    listMechanicLiveness: listMechanicLiveness,
    resetMechanicLiveness: resetMechanicLiveness,
    mechanicLiveness: mechanicLiveness,
    personaLivenessBatch: personaLivenessBatch,
    injuryLivenessBatch: injuryLivenessBatch,
    eventLivenessBatch: eventLivenessBatch,
    possessionLivenessBatch: possessionLivenessBatch,
    skillLivenessBatch: skillLivenessBatch,
    bondLivenessBatch: bondLivenessBatch,
    rageLivenessBatch: rageLivenessBatch,
    runSuite: runSuite
  };

  // 加载顺序 35 < 62 / 36 < 62，故由本模块反向回调各机制模块完成登记
  // （它们自身在 init 时 balance 尚未就绪，无法登记）。
  if (BHB.Persona && BHB.Persona.registerLiveness) BHB.Persona.registerLiveness(BHB.balance);
  if (BHB.Injury && BHB.Injury.registerLiveness) BHB.Injury.registerLiveness(BHB.balance);
  if (BHB.EventPool && BHB.EventPool.registerLiveness) BHB.EventPool.registerLiveness(BHB.balance);
  if (BHB.Possession && BHB.Possession.registerLiveness) BHB.Possession.registerLiveness(BHB.balance);
  // P2-12 收口：补齐 P2-4/5/6 三条（此前缺登 → control-manifest G2 失效）
  if (BHB.Rage && BHB.Rage.registerLiveness) BHB.Rage.registerLiveness(BHB.balance);
  // P2-? 犯规系统（C 类稀有机制存活登记，仿 Rage）
  if (BHB.Foul && BHB.Foul.registerLiveness) BHB.Foul.registerLiveness(BHB.balance);
  if (BHB.Bond && BHB.Bond.registerLiveness) BHB.Bond.registerLiveness(BHB.balance);
  if (BHB.SkillPack && BHB.SkillPack.registerLiveness) BHB.SkillPack.registerLiveness(BHB.balance);
})(window.BHB = window.BHB || {});
