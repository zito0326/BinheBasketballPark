/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 60-tournament.js =====
 * 锦标赛引擎：单文件离线优先，复用 GameEngine.simulate 跑量。
 *
 * 赛制（format）：
 *   'rr'  单循环       —— N 队两两交手一次，按 胜场→净胜分→总得分→相互战绩 排定名次
 *   'ko'  单淘汰       —— N 队，补齐到 2 的幂，高种子轮空，逐轮淘汰至冠军
 *   'gk'  小组+淘汰    —— 2 个小组各打单循环，各组前 2 交叉进 4 强淘汰赛
 *
 * 数据落地：BHB.DataStore(KEYS.TOURNAMENTS)，整张数组读写。
 * 荣誉回写：决赛收官时把 冠军 / MVP / 最佳阵容 / 得分王 累加进各球员 career.honors，
 *           幂等——重复 finalize 不重复累加。
 *
 * 依赖（契约 contracts-4v4-delta.md）：BHB.C / BHB.Util / BHB.DataStore / BHB.PlayerModel / BHB.engine
 * 本文件对缺失依赖只暴露错误，不做静默兜底。
 */
(function (BHB) {
  'use strict';

  var Util = BHB.Util;
  var DS = BHB.DataStore;
  var PM = BHB.PlayerModel;
  var ENGINE = BHB.engine;
  var C = BHB.C;
  // P2-10 调参常量（BO_HOME_ADV / BO_COMPOSURE_MAX）由 50-game-engine.js 的 def() 写在
  // **BHB.Config**（可写调参表）上，而非 BHB.C（契约常量表）。二者是不同对象 ——
  // 若在此误读 BHB.C 会得到 undefined，主场优势静默退化为 0。单一真源：一律读 Config。
  var CFG = (BHB.Config = BHB.Config || {});

  // —— 队色板（蛇形选秀自动组队时用）——
  var PALETTE = [
    '#e8731a', '#2f7be0', '#27a567', '#d23b6e',
    '#8b5cf6', '#0fb5ba', '#e0a800', '#ef5350',
    '#5c6bc0', '#26a69a', '#ab47bc', '#789262'
  ];
  var GROUP_PALETTE = ['#e8731a', '#2f7be0'];

  var clamp = (Util && Util.clamp) || function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };

  function nowKey() { return C.KEYS.TOURNAMENTS; }

  function uid() { return Util.uuid(); }
  function nowISO() { return Util.nowISO(); }

  /** 从字符串稳定派生 32bit 种子（同输入必同输出，保证可复现） */
  function hashStr(s) {
    var h = 2166136261 >>> 0;
    s = String(s);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /* ============================================================
   * 1. 持久化
   * ============================================================ */
  function loadAll() {
    try { return DS.load(nowKey(), []) || []; } catch (e) { return []; }
  }
  function saveAll(list) {
    var ok = true;
    try { DS.save(nowKey(), list); } catch (e) { ok = false; }
    return ok;
  }

  /* ============================================================
   * 2. 组队（蛇形选秀，从球员池取前 N*4 名）
   * ============================================================ */
  function draftTeams(numTeams, names) {
    var players = (PM.list() || []).slice()
      .sort(function (a, b) { return PM.calcOverall(b) - PM.calcOverall(a); });
    var need = numTeams * C.PLAYERS_PER_SIDE;
    if (players.length < need) {
      return { error: '球员不足：需要 ' + need + ' 名（' + numTeams + ' 队 × ' + C.PLAYERS_PER_SIDE + ' 人），当前仅 ' + players.length + ' 名。请先到球员库添加。' };
    }
    var top = players.slice(0, need);
    var teams = [];
    for (var t = 0; t < numTeams; t++) {
      teams.push({
        id: 'T' + (t + 1),
        name: (names && names[t]) ? String(names[t]).slice(0, 8) : ('第 ' + (t + 1) + ' 队'),
        color: PALETTE[t % PALETTE.length],
        playerIds: []
      });
    }
    // 蛇形：0,1,2,...,n-1,n-1,...,1,0,...
    top.forEach(function (p, i) {
      var round = Math.floor(i / numTeams);
      var col = i % numTeams;
      var t = round % 2 === 0 ? col : (numTeams - 1 - col);
      teams[t].playerIds.push(p.id);
    });
    return { teams: teams };
  }

  /* ============================================================
   * 3. 赛程生成
   * ============================================================ */
  function nextPow2(n) { var p = 1; while (p < n) p *= 2; return p; }

  /** BO 主客编排（1=系列赛主队做东，2=客队做东）：bo5 → 2-2-1，bo7 → 2-3-2（对称，不引入赛制失衡） */
  function homePatternFor(bestOf) {
    if (bestOf === 3) return [1, 2, 1];
    if (bestOf === 7) return [1, 1, 1, 2, 2, 2, 1];
    return [1, 1, 2, 2, 1];
  }

  /* 场次 id 必须全局唯一：GK 赛制下 A 组 / B 组 / 淘汰赛的 (round,idx) 会重合，
   * 不加前缀会让 locate() 定位到错误场次、也会让种子撞车。 */
  function makeMatch(prefix, round, idx, home, away) {
    return {
      id: (prefix || '') + 'm' + round + '_' + idx,
      round: round,
      idx: idx,
      home: home,            // teamId | {feed:{round,idx}} | null(轮空对手)
      away: away,
      status: 'pending',     // pending | done | bye
      score: { home: 0, away: 0 },
      winner: null,          // teamId | null
      homeName: '', awayName: ''
    };
  }

  /* 参赛位三态：
   *   team    —— 已确定具体球队
   *   empty   —— 结构性空位（对手轮空），可立即判轮空晋级
   *   pending —— 上游赛果未出，必须等待，绝不能当成轮空
   * 早期版本把 empty 与 pending 混为 null，导致淘汰赛出现"半决赛卡死 + 决赛误判轮空"。*/
  var SLOT_EMPTY = { kind: 'empty' };
  var SLOT_PENDING = { kind: 'pending' };
  function slotTeam(id) { return { kind: 'team', id: id }; }
  function settled(m) { return m && (m.status === 'done' || m.status === 'bye'); }

  /** 解析一个参赛位（普通 rr/ko 赛程） */
  function resolveSlot(side, rounds) {
    if (side === null || side === undefined) return SLOT_EMPTY;
    if (typeof side === 'string') return slotTeam(side);
    if (side.feed) {
      var rd = rounds[side.feed.round];
      var m = rd && rd[side.feed.idx];
      if (!m) return SLOT_EMPTY;
      if (!settled(m)) return SLOT_PENDING;              // 上游未定
      return m.winner ? slotTeam(m.winner) : SLOT_EMPTY; // 轮空场也有 winner
    }
    return SLOT_PENDING;
  }

  /** 只要 id 的薄封装（视图展示用） */
  function resolveSide(side, rounds) {
    var s = resolveSlot(side, rounds);
    return s.kind === 'team' ? s.id : null;
  }

  function teamName(t, id) {
    var f = t.teams.filter(function (x) { return x.id === id; })[0];
    return f ? f.name : id;
  }

  /** 单循环：圆桌法，返回 rounds（每 round 为 match[]） */
  function genRR(teams, prefix) {
    var arr = teams.slice();
    var n = arr.length;
    if (n % 2 === 1) arr.push(null);          // 奇数队加一个轮空位
    var m = arr.length;                       // 偶数
    var rounds = [];
    for (var r = 0; r < m - 1; r++) {
      var round = [];
      for (var i = 0; i < m / 2; i++) {
        var a = arr[i], b = arr[m - 1 - i];
        // 任一侧为 null 即轮空场，makeMatch 原样记录，模拟时判 bye
        round.push(makeMatch(prefix, r, round.length, a ? a.id : null, b ? b.id : null));
      }
      // 旋转：固定首元素，其余右移一位
      arr = [arr[0]].concat(arr.slice(m - 1)).concat(arr.slice(1, m - 1));
      rounds.push(round);
    }
    return rounds;
  }

  /** 单淘汰：补齐到 2 的幂，高种子轮空 */
  function genKO(teams, prefix) {
    var N = teams.length;
    var p = nextPow2(N);
    var byes = p - N;
    var byeSeeds = teams.slice(0, byes);       // 高种子直接进次轮
    var firstSeeds = teams.slice(byes);        // 其余打首轮
    var rounds = [];
    var r1 = [], k = 0;
    // 轮空场排在前面：这样 R2 的 feed(0,1)/(2,3) 不会出现"两场轮空喂一场"的怪配对
    for (var b = 0; b < byes; b++) {
      r1.push(makeMatch(prefix, 0, k++, byeSeeds[b].id, null));
    }
    for (var i = 0; i < firstSeeds.length / 2; i++) {
      r1.push(makeMatch(prefix, 0, k++, firstSeeds[i].id, firstSeeds[firstSeeds.length - 1 - i].id));
    }
    rounds.push(r1);
    // 后续轮：每场两个输入取自上一轮相邻两场胜者
    var rr = 1;
    while (rounds[rr - 1].length > 1) {
      var prev = rounds[rr - 1];
      var cur = [];
      for (var j = 0; j < prev.length / 2; j++) {
        cur.push(makeMatch(prefix, rr, j,
          { feed: { round: rr - 1, idx: 2 * j } },
          { feed: { round: rr - 1, idx: 2 * j + 1 } }));
      }
      rounds.push(cur);
      rr++;
    }
    return rounds;
  }

  /** 小组+淘汰：2 组单循环，各组前 2 交叉进 4 强 */
  function genGK(teams) {
    var n = teams.length;
    var gA = teams.slice(0, Math.ceil(n / 2));
    var gB = teams.slice(Math.ceil(n / 2));
    return {
      groups: {
        A: { name: 'A 组', teams: gA.map(function (t) { return t.id; }), rounds: genRR(gA, 'A:') },
        B: { name: 'B 组', teams: gB.map(function (t) { return t.id; }), rounds: genRR(gB, 'B:') }
      },
      // 4 强淘汰：A1-B2 / B1-A2 / 决赛
      ko: genKO4('K:')
    };
  }

  /** 固定 4 队淘汰（来自两个小组前 2），A1-B2、B1-A2、决赛；
   *  小组前 2 用语义占位 {group,rank}，模拟阶段按小组排名解析为具体 teamId */
  function genKO4(prefix) {
    return [
      [
        makeMatch(prefix, 0, 0, { group: 'A', rank: 1 }, { group: 'B', rank: 2 }),
        makeMatch(prefix, 0, 1, { group: 'B', rank: 1 }, { group: 'A', rank: 2 })
      ],
      [
        makeMatch(prefix, 1, 0, { feed: { round: 0, idx: 0 } }, { feed: { round: 0, idx: 1 } })
      ]
    ];
  }

  /** 小组赛是否全部打完——排名未定死之前不许解析 {group,rank} 占位 */
  function groupComplete(t, g) {
    var grp = t.groups && t.groups[g];
    if (!grp) return false;
    return allDone(grp.rounds);
  }

  /** GK 的 4 强参赛位解析：group+rank → 具体 teamId（三态） */
  function resolveSlotGK(side, t) {
    if (side === null || side === undefined) return SLOT_EMPTY;
    if (typeof side === 'string') return slotTeam(side);
    if (side.group) {
      // 小组赛没打完就取排名会拿到"全 0 并列"的假名次，必须挡住
      if (!groupComplete(t, side.group)) return SLOT_PENDING;
      var st = groupStandings(t, side.group);
      var row = st[side.rank - 1];
      return row ? slotTeam(row.id) : SLOT_EMPTY;
    }
    if (side.feed) {
      var rd = t.bracket.ko[side.feed.round];
      var m = rd && rd[side.feed.idx];
      if (!m) return SLOT_EMPTY;
      if (!settled(m)) return SLOT_PENDING;
      return m.winner ? slotTeam(m.winner) : SLOT_EMPTY;
    }
    return SLOT_PENDING;
  }

  function resolveGKSide(side, t) {
    var s = resolveSlotGK(side, t);
    return s.kind === 'team' ? s.id : null;
  }

  /* ============================================================
   * 4. 创建
   * ============================================================ */
  function create(opts) {
    opts = opts || {};
    var format = opts.format || 'rr';
    // BO 系列赛是两队多局对抗，默认 2 队；其余赛制门槛保持原样（零改动）
    var numTeams = Math.max(2, Math.min(16, parseInt(opts.numTeams, 10) || (format === 'bo' ? 2 : 4)));
    if (format === 'bo') {
      if (numTeams < 2) return { error: 'BO 赛至少需要 2 支队伍' };
    } else if (numTeams < 4) return { error: '锦标赛至少需要 4 支队伍' };
    if (format === 'gk' && numTeams < 4) return { error: '小组赛至少需要 4 队' };

    var targetScore = opts.targetScore || (C.TARGET_DEFAULT || 6);
    var drafted = draftTeams(numTeams, opts.teamNames);
    if (drafted.error) return { error: drafted.error };
    var teams = drafted.teams;

    var t = {
      id: uid(),
      name: (opts.name || '').trim() || ('锦标赛 ' + new Date().toLocaleDateString('zh-CN')),
      format: format,
      createdAt: nowISO(),
      targetScore: targetScore,
      teams: teams,
      status: 'ongoing',
      finalized: false,
      rounds: null,        // rr / ko
      groups: null,        // gk
      bracket: null,       // gk (ko 阶段) / ko
      playerStats: {},     // realId -> {pts,gp,fgm,fga,...}
      champion: null,
      honors: null
    };

    if (format === 'rr') {
      t.rounds = genRR(teams, '');
    } else if (format === 'ko') {
      // 按综合实力排种子（蛇形选秀已使强队集中在前几队，直接按序）
      t.rounds = genKO(teams.slice(), '');
      t.bracket = t.rounds;
    } else if (format === 'gk') {
      var g = genGK(teams);
      t.groups = g.groups;
      t.bracket = { ko: g.ko };
    } else if (format === 'bo') {
      // P2-10 §3.3.1：BO 系列赛（两队多局）。非法配置直接 error，绝不进入模拟（§8.7 / G11）。
      var bestOf = clamp(parseInt(opts.bestOf, 10) || 5, 3, 7);
      if (bestOf % 2 === 0) return { error: 'BO 赛 must be odd' };
      t.bestOf = bestOf;
      t.needed = Math.ceil(bestOf / 2);
      t.games = [];
      t.bigScore = { home: 0, away: 0 };
      t.homePattern = opts.homePattern || homePatternFor(bestOf);   // bo5 2-2-1 / bo7 2-3-2
      t.game7Composure = clamp(opts.game7Composure || 0, 0, CFG.BO_COMPOSURE_MAX || 0.03);
    }

    var all = loadAll();
    all.unshift(t);
    if (!saveAll(all)) return { error: '本地存储写入失败（可能已满）' };
    return { tournament: t };
  }

  function get(id) {
    var all = loadAll();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }
  function list() { return loadAll(); }

  function remove(id) {
    var all = loadAll();
    var next = all.filter(function (x) { return x.id !== id; });
    if (next.length === all.length) return false;
    return saveAll(next);
  }

  /** 回写整张数组（内部修改后用） */
  function persist(t) {
    var all = loadAll();
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === t.id) { all[i] = t; break; }
    }
    return saveAll(all);
  }

  /* ============================================================
   * 5. 模拟
   * ============================================================ */
  function collectPlayers(home, away) {
    var map = {};
    home.playerIds.concat(away.playerIds).forEach(function (id) {
      var p = PM.get(id); if (p) map[id] = p;
    });
    return map;
  }

  /**
   * P2-8 过滤点 ①（规格 §8.4）：把重伤 unavailable 者剔出参赛花名册。
   * 护栏：剔完不足 PLAYERS_PER_SIDE 人时**放弃过滤**并回报告警 —— 队伍不能因伤打不满而直接崩，
   *       宁可带伤出战（数据层如实标注，衰减乘子照常施加）也不产出非法阵容。
   * 无 Injury 模块 / 全员健康 → 返回原数组引用，逐位不变（回归中立）。
   * @returns {{ids:Array, warn:string|null}}
   */
  function availableRoster(ids, allowPlayHurt) {
    var Ij = BHB.Injury;
    if (!Ij || !ids || !ids.length) return { ids: ids, warn: null };
    var ok = [], dropped = [];
    for (var i = 0; i < ids.length; i++) {
      var p = PM.get(ids[i]);
      if (p && Ij.isUnavailable(p, allowPlayHurt)) dropped.push(ids[i]);
      else ok.push(ids[i]);
    }
    if (!dropped.length) return { ids: ids, warn: null };
    if (ok.length < C.PLAYERS_PER_SIDE) {
      return { ids: ids, warn: 'E_ROSTER_TOO_THIN: 伤停 ' + dropped.length + ' 人后不足 '
        + C.PLAYERS_PER_SIDE + ' 人，本场放弃伤停过滤（带伤出战）' };
    }
    return { ids: ok, warn: 'INJURY_EXCLUDED: ' + dropped.join(',') };
  }

  /** 跑一场并返回 {winner, score, stats, state}；任一侧为 null 视为轮空。
   *  @param carry {rage, composure, homeAdv} P2-10 §3.3.3 系列赛承接（可选，缺省即向后兼容） */
  function runGame(homeId, awayId, t, seed, carry) {
    var home = teamById(t, homeId), away = teamById(t, awayId);
    if (!home || !away) return null;
    var map = collectPlayers(home, away);
    // GDD ⑥-4：带伤出战由 tournament 层（表现层）决定，数据层只提供钩子。默认 false。
    var allowPlayHurt = !!(t && t.allowPlayHurt);
    // 规格 §4.7：增量层在系列赛/联赛上下文才有意义。
    //   P-REQ 2026-08-11：主理人拍板**默认开启**受伤（含停赛惩罚），保留 t.injuryEnabled===false 时关闭。
    //     开启会经 Injury.commit 写 PM.get 返回的球员真身（持久化副作用），属有意跨场后果。
    var injuryEnabled = (t ? t.injuryEnabled !== false : true);
    var rHome = availableRoster(home.playerIds, allowPlayHurt);
    var rAway = availableRoster(away.playerIds, allowPlayHurt);
    var injuryWarn = [rHome.warn, rAway.warn].filter(Boolean);
    var res = ENGINE.simulate({
      seed: seed >>> 0,
      targetScore: t.targetScore,
      teams: [
        { id: home.id, name: home.name, playerIds: rHome.ids.slice() },
        { id: away.id, name: away.name, playerIds: rAway.ids.slice() }
      ],
      players: map,
      tactics: { home: 'balanced', away: 'balanced' },
      teamSize: C.PLAYERS_PER_SIDE,
      autoRotation: false,
      injuryEnabled: injuryEnabled,
      allowPlayHurt: allowPlayHurt,
      // P2-10 §3.3.3：系列赛承接。缺省全为 null/0 → 与引入 BO 前逐位相同（R3）。
      initialRage: (carry && carry.rage) || null,
      composure: (carry && carry.composure) || 0,
      homeAdvantage: (carry && carry.homeAdv) || 0,
      homeSide: 'A'                                   // teams[0] = home = 本场做东方
    });
    // 赛后提交：把本局临时伤（gs._injuries）落到球员真身。仅在显式开启增量层时执行。
    var injuredPids = [];
    if (injuryEnabled && BHB.Injury && res.state) {
      var _pend = res.state._injuries;
      if (_pend) Object.keys(_pend).forEach(function (k) {
        if (_pend[k] && _pend[k].length) injuredPids.push(k);
      });
      BHB.Injury.commit(res.state, function (pid) { return map[pid]; });
    }
    return {
      winner: res.state.winner === 'home' ? home.id : (res.state.winner === 'away' ? away.id : null),
      score: { home: res.state.score.home, away: res.state.score.away },
      stats: res.stats,
      injuryWarn: injuryWarn.length ? injuryWarn : null,
      injuredPids: injuredPids,
      rosterIds: home.playerIds.concat(away.playerIds),
      state: res.state            // P2-10：BO 跨局怒气承接需读 state.rage（既有调用方不读此键）
    };
  }

  /**
   * 系列赛每场后的受伤推进（P-REQ 2026-08-11）：
   *   recoveryTick 推进 recovery（痊愈移除，轻伤快/重伤慢）；
   *   tickSuspension 对"非本场新伤"球员 decrement gamesOut（停赛倒计时）。
   *   本场新伤（injuredPids）跳过 tickSuspension —— 其停赛从下一场开始倒计时，
   *   确保「停赛 N 场 = 缺席 N 场」。
   */
  function advanceInjuries(ids, injuredPids) {
    var Ij = BHB.Injury;
    if (!Ij) return;
    var skip = {};
    (injuredPids || []).forEach(function (id) { skip[id] = true; });
    (ids || []).forEach(function (id) {
      var p = PM.get(id);
      if (!p) return;
      if (Ij.recoveryTick) Ij.recoveryTick(p, 1);
      if (Ij.tickSuspension && !skip[id]) Ij.tickSuspension(p, 1);
    });
  }

  function teamById(t, id) {
    var f = t.teams.filter(function (x) { return x.id === id; })[0];
    return f || null;
  }

  /* 引擎（55-stats.js）的 sheet.players 以**真实球员 id** 为键——
   * 50-game-engine.js:buildIdMap 只在 id 形如 A_xx / B_xx 时才改写成 home_/away_ 前缀，
   * 我们喂进去的是 PlayerModel 的 uuid，所以这里必须按真实 id 直接取。 */
  function accrueStats(t, stats, home, away) {
    var pl = stats && stats.players;
    if (!pl) return;
    home.playerIds.concat(away.playerIds).forEach(function (rid) {
      var line = pl[rid];
      if (line) bump(t, rid, line);
    });
  }
  function bump(t, rid, line) {
    var s = t.playerStats[rid] || (t.playerStats[rid] = { id: rid, pts: 0, gp: 0, fgm: 0, fga: 0, reb: 0, ast: 0, stl: 0, blk: 0 });
    s.gp += 1;
    s.pts += line.pts || 0;
    s.fgm += line.fgm || 0;
    s.fga += line.fga || 0;
    s.reb += (line.reb || 0);
    s.ast += (line.ast || 0);
    s.stl += (line.stl || 0);
    s.blk += (line.blk || 0);
  }

  function recordMatch(t, match, homeId, awayId, result) {
    match.home = homeId; match.away = awayId;
    match.homeName = teamName(t, homeId); match.awayName = teamName(t, awayId);
    if (homeId && !awayId) { match.status = 'bye'; match.winner = homeId; match.score = { home: 1, away: 0 }; }
    else if (!homeId && awayId) { match.status = 'bye'; match.winner = awayId; match.score = { home: 0, away: 1 }; }
    else if (homeId && awayId) {
      match.status = 'done';
      match.winner = result.winner;
      match.score = { home: result.score.home, away: result.score.away };
      accrueStats(t, result.stats, teamById(t, homeId), teamById(t, awayId));
    }
  }

  /** 解析某场次的双方（按其所在赛程上下文选用对应解析器） */
  function slotsOf(t, found) {
    var m = found.match;
    if (found.scope === 'ko' && t.groups) {
      return { h: resolveSlotGK(m.home, t), a: resolveSlotGK(m.away, t) };
    }
    return { h: resolveSlot(m.home, found.rounds), a: resolveSlot(m.away, found.rounds) };
  }

  /** 就地打一场：返回 'done' | 'bye' | 'pending'（未就绪）| 'skip'（已结算） */
  function playInto(t, found) {
    var m = found.match;
    if (settled(m)) return 'skip';
    var s = slotsOf(t, found);
    if (s.h.kind === 'pending' || s.a.kind === 'pending') return 'pending';
    var hid = s.h.kind === 'team' ? s.h.id : null;
    var aid = s.a.kind === 'team' ? s.a.id : null;
    if (!hid && !aid) return 'pending';                 // 双方皆空，无意义
    if (!hid || !aid) { recordMatch(t, m, hid, aid, null); return 'bye'; }
    var result = runGame(hid, aid, t, hashStr(t.id + ':' + m.id));
    if (!result) return 'pending';
    advanceInjuries(result.rosterIds, result.injuredPids);   // 本场后推进受伤（停赛倒计时）
    recordMatch(t, m, hid, aid, result);
    return 'done';
  }

  /** 单场模拟（自动定位 match 并写回） */
  function simulateMatch(tid, matchId) {
    var t = get(tid);
    if (!t) return { error: '锦标赛不存在' };
    var found = locate(t, matchId);
    if (!found) return { error: '找不到该场次' };
    if (settled(found.match)) return { error: '该场次已模拟' };
    var r = playInto(t, found);
    if (r === 'pending') return { error: '该场次尚未就绪（上游未决出）' };
    afterSimulate(t);
    persist(t);
    return { tournament: t, match: found.match };
  }

  /** 模拟全部可模拟的待定场次。
   *  顺序至关重要：GK 必须先打完小组赛，否则 {group,rank} 占位会解析到"全 0 并列"的假名次。 */
  function simulateAll(tid) {
    var t = get(tid);
    if (!t) return { error: '锦标赛不存在' };
    var isGK = !!t.groups;
    var done = 0;

    function sweep(rounds, scope) {
      for (var r = 0; r < rounds.length; r++) {
        for (var i = 0; i < rounds[r].length; i++) {
          var res = playInto(t, { match: rounds[r][i], rounds: rounds, scope: scope });
          if (res === 'done' || res === 'bye') done++;
        }
      }
    }

    if (isGK) {
      sweep(t.groups.A.rounds, 'group');
      sweep(t.groups.B.rounds, 'group');
      sweep(t.bracket.ko, 'ko');              // 小组赛落定后名次才可解析
    } else {
      sweep(t.rounds, 'rounds');
    }

    afterSimulate(t);
    persist(t);
    return { tournament: t, simulated: done };
  }

  /**
   * P2-10 §3.3.2：跑完整个 BO 系列赛。
   *   · 每局种子由 seedFor(tid,'g'+i) 独立派生 → 同 seed 重跑逐位可复现（G8）
   *   · 跨局怒气经 Rage.carryOver(map,'bo') 保留 50%（P2-6 既有能力，只读复用）
   *   · 跨局伤病靠球员真身 p.injuries 持久化，无新机制（D7）
   *   · 任一方先达 needed 即终局（G11）
   */
  function simulateSeries(tid) {
    var t = get(tid);
    if (!t) return { error: '锦标赛不存在' };
    if (t.format !== 'bo') return { error: '非 BO 赛' };

    var carriedRage = null;                       // 首局无承接
    for (var g = 0; ; g++) {
      if (t.bigScore.home >= t.needed || t.bigScore.away >= t.needed) break;   // 提前收官
      if (g >= t.bestOf) break;                                                // 防御：不该到这
      var hostIsHome = (t.homePattern[g] === 1);  // 1 = 系列赛主队做东，2 = 客队做东
      var homeId = hostIsHome ? t.teams[0].id : t.teams[1].id;
      var awayId = hostIsHome ? t.teams[1].id : t.teams[0].id;
      var isDecider = (g === t.bestOf - 1) && (t.bigScore.home < t.needed) && (t.bigScore.away < t.needed);
      var composure = isDecider ? (t.game7Composure || 0) : 0;
      var seed = Tournament.seedFor(tid, 'g' + g);
      var res = runGame(homeId, awayId, t, seed, {
        rage: carriedRage, composure: composure, homeAdv: CFG.BO_HOME_ADV || 0
      });
      if (!res) break;
      advanceInjuries(res.rosterIds, res.injuredPids);     // 本场后推进受伤（停赛倒计时）
      // runGame 的 home/away 是「本场主客」，须按 hostIsHome 映射回 series 主客（§8.6）
      var winnerSide = (res.winner === homeId) ? (hostIsHome ? 'home' : 'away')
        : (hostIsHome ? 'away' : 'home');
      t.bigScore[winnerSide] += 1;
      t.games.push('g' + g);
      carriedRage = (BHB.Rage && res.state && res.state.rage)
        ? BHB.Rage.carryOver(res.state.rage, 'bo') : null;
    }

    t.status = (t.bigScore.home >= t.needed) ? 'home_champ'
      : (t.bigScore.away >= t.needed) ? 'away_champ' : 'ongoing';
    afterSimulate(t);
    persist(t);
    return { tournament: t };
  }

  /** 在赛程里定位场次，连同它所属的 rounds 上下文一并返回（解析上游时要用） */
  function findIn(rounds, matchId, scope) {
    for (var r = 0; r < rounds.length; r++)
      for (var i = 0; i < rounds[r].length; i++)
        if (rounds[r][i].id === matchId) return { match: rounds[r][i], rounds: rounds, scope: scope };
    return null;
  }

  function locate(t, matchId) {
    if (t.groups) {
      return findIn(t.bracket.ko, matchId, 'ko')
        || findIn(t.groups.A.rounds, matchId, 'group')
        || findIn(t.groups.B.rounds, matchId, 'group');
    }
    return findIn(t.rounds, matchId, 'rounds');
  }

  /** 给视图用的统一场次信息：解析后的双方 teamId、就绪状态、比分、胜者 */
  function matchInfo(tid, matchId) {
    var t = get(tid);
    if (!t) return null;
    var found = locate(t, matchId);
    if (!found) return null;
    var m = found.match;
    var s = slotsOf(t, found);
    var home = s.h.kind === 'team' ? s.h.id : null;
    var away = s.a.kind === 'team' ? s.a.id : null;
    return {
      match: m,
      home: home, away: away,
      homeName: home ? teamName(t, home) : '',
      awayName: away ? teamName(t, away) : '',
      ready: !!(home && away),
      status: m.status,
      score: m.score,
      winner: m.winner
    };
  }

  /* ============================================================
   * 6. 积分榜 / 收官 / 荣誉
   * ============================================================ */
  function emptyStanding(id) {
    return { id: id, w: 0, l: 0, pts: 0, pf: 0, pa: 0, diff: 0 };
  }

  function applyResult(rows, homeId, awayId, score, winner) {
    var h = rows[homeId], a = rows[awayId];
    if (!h || !a) return;
    h.pf += score.home; h.pa += score.away;
    a.pf += score.away; a.pa += score.home;
    if (winner === homeId) { h.w++; a.l++; }
    else if (winner === awayId) { a.w++; h.l++; }
    h.pts = h.w * 2 + h.l * 1;
    a.pts = a.w * 2 + a.l * 1;
    h.diff = h.pf - h.pa; a.diff = a.pf - a.pa;
  }

  /** @param {string[]=} only 仅统计这些队（小组积分榜必须传，否则别组球队会以 0 分混进来） */
  function rrStandingsFromRounds(t, rounds, only) {
    var ids = only && only.length ? only.slice() : t.teams.map(function (tm) { return tm.id; });
    var rows = {};
    ids.forEach(function (id) { rows[id] = emptyStanding(id); });
    for (var r = 0; r < rounds.length; r++) {
      for (var i = 0; i < rounds[r].length; i++) {
        var m = rounds[r][i];
        if (m.status !== 'done' && m.status !== 'bye') continue;
        if (m.home && m.away) applyResult(rows, m.home, m.away, m.score, m.winner);
        else if (m.home && rows[m.home]) { rows[m.home].w++; rows[m.home].pts += 2; }
        else if (m.away && rows[m.away]) { rows[m.away].w++; rows[m.away].pts += 2; }
      }
    }
    var arr = ids.map(function (id) { return rows[id]; });
    arr.sort(function (x, y) {
      if (y.pts !== x.pts) return y.pts - x.pts;
      if (y.diff !== x.diff) return y.diff - x.diff;
      if (y.pf !== x.pf) return y.pf - x.pf;
      return headToHead(t, rounds, x.id, y.id);
    });
    return arr;
  }

  function headToHead(t, rounds, a, b) {
    for (var r = 0; r < rounds.length; r++) {
      for (var i = 0; i < rounds[r].length; i++) {
        var m = rounds[r][i];
        if (m.status === 'done' && ((m.home === a && m.away === b) || (m.home === b && m.away === a))) {
          if (m.winner === a) return -1;
          if (m.winner === b) return 1;
        }
      }
    }
    return 0;
  }

  function groupStandings(t, g) {
    var grp = t.groups && t.groups[g];
    if (!grp) return [];
    return rrStandingsFromRounds(t, grp.rounds, grp.teams);
  }

  function allDone(rounds) {
    for (var r = 0; r < rounds.length; r++)
      for (var i = 0; i < rounds[r].length; i++)
        if (rounds[r][i].status !== 'done' && rounds[r][i].status !== 'bye') return false;
    return true;
  }

  function finalMatchWinner(rounds) {
    var last = rounds[rounds.length - 1];
    if (last && last[0] && last[0].status === 'done') return last[0].winner;
    return null;
  }

  /** 模拟后的统一收尾：判定是否收官并 finalize */
  function afterSimulate(t) {
    // P2-10：BO 系列赛无 rounds/groups 赛程树，收官判定走 bigScore（其余赛制路径逐字不变）
    if (t.format === 'bo') {
      if (t.bigScore && t.needed) {
        var boChamp = (t.bigScore.home >= t.needed) ? t.teams[0].id
          : (t.bigScore.away >= t.needed) ? t.teams[1].id : null;
        if (boChamp) {
          t.champion = boChamp;
          // finalize 会把 status 覆写成 'done'（rr/ko/gk 语义）；BO 的 status 是系列赛结果
          // （home_champ / away_champ），荣誉回写照做，但语义状态必须保留（G8）。
          var boStatus = t.status;
          if (!t.finalized) finalize(t);
          t.status = boStatus;
        }
      }
      return;
    }
    var isGK = !!t.groups;
    if (isGK) {
      if (allDone(t.bracket.ko)) {
        var champ = finalMatchWinner(t.bracket.ko);
        if (champ && t.status !== 'done') { t.champion = champ; finalize(t); }
        else if (champ) t.champion = champ;
      }
    } else {
      if (allDone(t.rounds)) {
        var winner = t.format === 'rr'
          ? rrStandingsFromRounds(t, t.rounds)[0].id
          : finalMatchWinner(t.rounds);
        if (winner && t.status !== 'done') { t.champion = winner; finalize(t); }
        else if (winner) t.champion = winner;
      }
    }
  }

  function computeHonors(t) {
    // 最佳阵容 = 累计得分前 5；MVP = 综合（得分 + 命中率加权）；得分王 = 累计得分最高
    var ids = Object.keys(t.playerStats);
    var list = ids.map(function (id) {
      var s = t.playerStats[id];
      var fgPct = s.fga ? s.fgm / s.fga : 0;
      var composite = s.pts + fgPct * 20 + (s.reb + s.ast + s.stl + s.blk) * 0.5;
      return { id: id, pts: s.pts, gp: s.gp, fgm: s.fgm, fga: s.fga, composite: composite,
        reb: s.reb, ast: s.ast, stl: s.stl, blk: s.blk };
    });
    list.sort(function (a, b) { return b.composite - a.composite; });
    var bestLineup = list.slice(0, Math.min(5, list.length)).map(function (x) { return x.id; });
    var mvp = list.length ? list[0].id : null;
    list.sort(function (a, b) { return b.pts - a.pts; });
    var scoring = list.length ? list[0].id : null;
    return { mvp: mvp, bestLineup: bestLineup, scoring: scoring };
  }

  function finalize(t) {
    if (t.finalized) return;
    var honors = computeHonors(t);
    t.honors = honors;
    t.finalized = true;
    t.status = 'done';
    // 回写生涯荣誉（幂等：仅首次 finalize 写入）
    try {
      var champTeam = teamById(t, t.champion);
      var champIds = champTeam ? champTeam.playerIds : [];
      var store = readCareerStore();
      function addSafe(id, key) {
        if (!id) return;
        // PM.career() 返回的是"从存档新读一份"的对象，改它不会落盘，
        // 必须把结果挂回 store 再整体 save，否则荣誉全部丢失。
        var c = store[id] || (store[id] = PM.career(id));
        c.honors = c.honors || {};
        c.honors[key] = (c.honors[key] || 0) + 1;
      }
      champIds.forEach(function (id) { addSafe(id, 'champion'); });
      (honors.bestLineup || []).forEach(function (id) { addSafe(id, 'firstTeam'); });
      addSafe(honors.mvp, 'fmvp');
      addSafe(honors.scoring, 'scoringTitle');
      DS.save(C.KEYS.CAREER, store);
    } catch (e) { /* 荣誉回写失败不影响赛事本身 */ }
    persist(t);
  }

  function readCareerStore() {
    try { return DS.load(C.KEYS.CAREER, {}) || {}; } catch (e) { return {}; }
  }

  /* ============================================================
   * 导出
   * ============================================================ */
  var Tournament = {
    create: create,
    get: get,
    list: list,
    remove: remove,
    simulateMatch: simulateMatch,
    simulateAll: simulateAll,
    simulateSeries: simulateSeries,     // P2-10：BO 系列赛
    runGame: runGame,                   // P2-10：carry={rage,composure,homeAdv}（可选，向后兼容）
    homePatternFor: homePatternFor,
    matchInfo: matchInfo,
    // 观战视图必须拿到与本引擎一致的种子，否则「看到的比分」和「回填的比分」会不一致。
    // 由此处唯一导出，禁止调用方自行复刻哈希公式。
    seedFor: function (tid, matchId) { return hashStr(String(tid) + ':' + String(matchId)); },
    rrStandings: rrStandingsFromRounds,
    groupStandings: groupStandings,
    computeHonors: computeHonors,
    FORMATS: {
      rr: '单循环',
      ko: '单淘汰',
      gk: '小组+淘汰',
      bo: 'BO 系列赛'
    }
  };

  BHB.Tournament = Tournament;
  BHB.register('Tournament', ['C', 'Util', 'DataStore', 'PlayerModel', 'engine'], null, Tournament);
})(window.BHB = window.BHB || {});
