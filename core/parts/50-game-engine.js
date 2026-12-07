/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 50-game-engine.js — 主引擎（半场 4V4 斗牛）
 *
 * 规则基线：docs/rules-baseline-4v4.md
 *   · 每队 4 人，同一个篮筐，所有进球一律 1 分
 *   · 先到 targetScore 即胜，无净胜分、无加时、无罚球、无比赛时钟
 *   · 谁进谁球（make it take it）；防守方获球后必须清球
 *
 * 架构约束（ADR-002 引擎/动画解耦）：
 *   引擎是**纯计算**。step() 一次算完整个回合的 GameEvent 序列并返回，
 *   动画层自行消费队列。本文件绝不触碰 DOM / Canvas / requestAnimationFrame。
 *   这样 2x 倍速与「一键跳到结束」只是消费速度不同，引擎无需改动。
 *
 * 输出归一化（P5-SIM 接口对齐，team-lead 裁定）：
 *   引擎**内部**一律用 'A' / 'B' 与内部事件名（可读性 + 与定稿蒙卡模型逐字对应）。
 *   simulate() 出口统一过一层 normalize()，把内部形态翻译成契约形态：
 *     'A'/'B' → 'home'/'away'，内部事件名 → BHB.C.EV，内部 phase → BHB.C.GAME_STATE。
 *   normalize 只做**改名与投影**，绝不改变任何概率、判定顺序或 RNG 取数——
 *   同 seed 归一化前后的比分/胜负/回合数必然逐位一致（selftest 有专项对拍）。
 *   开发期批量蒙卡（62-balance.js）传 normalize:false 走原始形态，
 *   既省掉热路径分配，也保证已验收的数值链路零改动。
 *
 * 回合状态机：
 *   CLEARING ──清球成功──> OFFENSE ──出手──> SHOT
 *      ↑                      │                │
 *      │                   失误/被断            ├─进 → SCORE_UPDATE →（谁进谁球）OFFENSE
 *      └──────────────────────┘                └─不进 → REBOUND
 *                                                        ├─前板 → 补篮
 *                                                        └─后板 → CLEARING（换手）
 */
(function (BHB) {
  'use strict';

  var C = (BHB.Config = BHB.Config || {});
  function def(k, v) { if (C[k] === undefined || C[k] === null) C[k] = v; }

  def('TEAM_SIZE', 4);
  def('TARGET_SCORE_DEFAULT', 6);
  def('TARGET_SCORE_MIN', 3);
  def('TARGET_SCORE_MAX', 21);
  def('MAX_POSSESSIONS', 600);      // 死循环护栏，非玩法参数
  def('MAX_SECOND_CHANCE', 1);      // 单回合最多补篮次数

  // —— 机制常量镜像（2026-08-11 修复）——
  // 引擎读 BHB.Config（可写调参表），而 FOUL_*/INJURY_* 等机制常量真源在 BHB.C
  // （契约常量表，Object.freeze 不可写）—— 两表是不同对象，漏镜像即 undefined →
  // 比较恒 false / 算术出 NaN，机制**静默失效**。曾致：篮下出手永不犯规（FOUL_INSIDE_BONUS
  // undefined → threat=NaN）、单场停赛伤退分支死代码（INJURY_SUSPEND_SEV undefined）。
  // FOUL_ENABLED / POSSESSION_ENABLED 此前 undefined 恰好 `!== false` 为 true，语义正确，一并镜像以消除歧义。
  def('FOUL_ENABLED', (BHB.C && BHB.C.FOUL_ENABLED) !== false);
  def('FOUL_INSIDE_BONUS', (BHB.C && BHB.C.FOUL_INSIDE_BONUS) || 0);
  def('INJURY_SUSPEND_SEV', (BHB.C && BHB.C.INJURY_SUSPEND_SEV) || 2);
  def('POSSESSION_ENABLED', (BHB.C && BHB.C.POSSESSION_ENABLED) !== false);

  // —— P2-10 转球（球权流转）+ BO 系列赛（规格 §4.1；def 仅在未定义时设值，零破坏既有定稿）——
  def('POSSESSION_ENABLED', true);  // D1：核心玩法默认 ON，提供 false 关闭路径（G7/R1 守护）
  def('TEMPO_SHOT', 0.01);          // 转换动量：下一回合命中加成（≪ COMEBACK_BONUS 0.34）
  def('TEMPO_TURNOVER', -0.015);    // 转换动量：下一回合失误减免
  def('TEMPO_DUR', 1);              // 仅生效一个回合，杜绝连攻滚雪球
  def('PASS_BONUS_MAX', 0.05);      // 充分传导上限
  def('PASS_PENALTY_MAX', 0.04);    // 仓促出手下限
  def('BO_HOME_ADV', 0.03);         // BO 主场优势（乘法，仅 host 侧）
  def('BO_COMPOSURE_MAX', 0.03);    // BO decider（game7）composure 上限
  def('MAX_PASSES', 6);             // D11：防御性边界常量（本设计不循环传球）

  var U = BHB.util || BHB.Util || {};
  var clamp = U.clamp || function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };

  /** 种子随机源兜底：基础层未就绪时也能独立运行（可复现） */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function makeRng(seed) {
    return (typeof BHB.rng === 'function') ? BHB.rng(seed) : mulberry32(seed);
  }

  var OTHER = { A: 'B', B: 'A' };

  /* ------------------------------------------------------------------ *
   * 输入形状兼容（契约 §1）
   *
   * Team 对象在三处被构造，写法各不相同，引擎必须全认，否则一换调用方就崩：
   *   ① playerIds:[id]                    —— 引擎原生 / 62-balance 合成队
   *   ② starters:[id] + bench:[id]        —— 契约 §1 / 32-team-model
   *   ③ players:[{id,...}] 内嵌球员对象   —— 存档直读、无独立 players 表
   * ------------------------------------------------------------------ */

  /** 从任意写法取球员 id：'p_1' | { id:'p_1' } */
  function idOf(x) {
    if (typeof x === 'string') return x;
    if (x && typeof x === 'object' && typeof x.id === 'string') return x.id;
    return null;
  }

  /** 解析 Team 的完整花名册（保序去重）。解析不出任何 id 时返回 []，由调用方抛 E_TEAM_EMPTY */
  function rosterIdsOf(team) {
    if (!team) return [];
    var raw = null;
    if (Array.isArray(team.playerIds) && team.playerIds.length) {
      raw = team.playerIds;                                   // ①
    } else {
      var st = Array.isArray(team.starters) ? team.starters : [];
      var bn = Array.isArray(team.bench) ? team.bench : [];
      if (st.length || bn.length) raw = st.concat(bn);        // ②（首发在前，替补在后）
      else if (Array.isArray(team.players)) raw = team.players;                       // ③
      else if (team.players && typeof team.players === 'object') {
        raw = Object.keys(team.players).map(function (k) { return team.players[k]; });
      }
    }
    if (!raw) return [];
    var out = [], seen = {};
    for (var i = 0; i < raw.length; i++) {
      var id = idOf(raw[i]);
      if (id && !seen[id]) { seen[id] = 1; out.push(id); }
    }
    return out;
  }

  /** 把内嵌在 team.players / starters / bench 里的球员对象收进球员索引（形状 ②③ 没有 opts.players） */
  function collectPlayers(pmap, src) {
    if (!src || typeof src !== 'object') return;
    var list = Array.isArray(src) ? src : Object.keys(src).map(function (k) { return src[k]; });
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p && typeof p === 'object' && typeof p.id === 'string' && !pmap[p.id]) pmap[p.id] = p;
    }
  }

  /** 克隆 Team 并补齐 playerIds —— 传进来的对象是调用方（批量模拟时跨局共享）的引用，禁止就地改写 */
  function normalizeTeamInput(team, roster) {
    var out = {}, k;
    if (team) for (k in team) if (hasOwn(team, k)) out[k] = team[k];
    out.playerIds = roster.slice();
    return out;
  }

  /* ------------------------------------------------------------------ *
   * 创建对局
   * ------------------------------------------------------------------ */
  /**
   * @param {object} opts
   *   seed        {number}  随机种子，缺省用时间戳（会回写到 gs.seed）
   *   targetScore {number}  目标分 3..21
   *   teams       {Team[]}  [homeTeam, awayTeam]—— [0] 恒为主队（契约 side='home'）
   *   homeTeam/awayTeam {Team} teams[] 的等价写法（契约 §1 RULES 字段名）
   *   players     {object|array} 球员表或数组
   *   tactics     {object}  {A:'balanced', B:'balanced'}（亦接受 home/away 键）
   *   teamSize    {number}  场上人数，默认 4
   *   autoRotation{boolean} 是否自动换人
   *   firstPossession {string} 'home'|'away'|'random'（亦接受内部 'A'|'B'）
   */
  function create(opts) {
    opts = opts || {};
    // E-STAGE4（ADR-020）：规则集抽象层。BHB.Ruleset 由 05b-rulesets.js 提供；
    //   若未加载（如黄金快照精简加载序），R=null → 全盘回退 C.* 常量，4v4 行为逐位不变。
    var R = (BHB.Ruleset && BHB.Ruleset.resolve)
      ? BHB.Ruleset.resolve(opts.ruleset || BHB.Ruleset.DEFAULT)
      : null;
    var teamSize = (opts.teamSize != null) ? opts.teamSize : (R ? R.teamSize : C.TEAM_SIZE);
    var seed = (opts.seed === undefined || opts.seed === null)
      ? (Date.now() >>> 0) : (opts.seed >>> 0);

    // 球员索引：opts.players 优先
    var pmap = {};
    if (Array.isArray(opts.players)) {
      opts.players.forEach(function (p) { if (p && p.id) pmap[p.id] = p; });
    } else if (opts.players) {
      Object.keys(opts.players).forEach(function (k) { pmap[k] = opts.players[k]; });
    }

    // teams[0]=home / teams[1]=away；也接受契约 §1 的 homeTeam/awayTeam 写法
    var teams = opts.teams || [];
    if (!teams.length && (opts.homeTeam || opts.awayTeam)) {
      teams = [opts.homeTeam, opts.awayTeam];
    }
    var teamA = teams[0], teamB = teams[1];
    if (!teamA || !teamB) {
      throw new Error('E_ENGINE_TEAMS: 需要 teams:[homeTeam, awayTeam] 两支队伍');
    }

    // 形状 ②③：球员对象内嵌在 team 里，也要收进索引，否则 step() 读 .shooting 会炸
    [teamA, teamB].forEach(function (t) {
      collectPlayers(pmap, t.players);
      collectPlayers(pmap, t.starters);
      collectPlayers(pmap, t.bench);
    });

    var rosterA = rosterIdsOf(teamA), rosterB = rosterIdsOf(teamB);
    if (!rosterA.length) throw new Error('E_TEAM_EMPTY: teams[0] 解析不出任何球员（需 playerIds / starters / players 之一）');
    if (!rosterB.length) throw new Error('E_TEAM_EMPTY: teams[1] 解析不出任何球员（需 playerIds / starters / players 之一）');

    // 花名册引用了索引里没有的球员 → 立刻炸，不要拖到 step() 里变成 "reading 'shooting' of undefined"
    var missing = rosterA.concat(rosterB).filter(function (id) { return !pmap[id]; });
    if (missing.length) {
      throw new Error('E_PLAYER_NOT_FOUND: 花名册引用了未提供的球员 [' + missing.join(', ') +
        ']，请在 opts.players 或 team.players 中提供其属性');
    }

    // 内部一律按补齐了 playerIds 的克隆走（buildIdMap / cloneTeam / stats 都依赖这个字段）
    teamA = normalizeTeamInput(teamA, rosterA);
    teamB = normalizeTeamInput(teamB, rosterB);

    // P2-8 过滤点 ②/三（规格 §8.4）：重伤不可用者不得进 _onCourt。
    //   排在 _bench 末尾而非直接踢出花名册 —— 花名册（teams[].playerIds）保持完整，
    //   否则 stats/UI 会因为找不到人而错位；只是「排不进先发」。
    //   全员健康时 available 与 roster **逐元素同序相等** → 切片结果逐位不变（回归中立）。
    var allowHurt = !!opts.allowPlayHurt;
    function orderByAvailability(roster) {
      var Ij = BHB.Injury;
      if (!Ij) return roster;
      var ok = [], hurt = [];
      for (var i = 0; i < roster.length; i++) {
        var pl = pmap[roster[i]];
        if (pl && Ij.isUnavailable(pl, allowHurt)) hurt.push(roster[i]);
        else ok.push(roster[i]);
      }
      return hurt.length ? ok.concat(hurt) : roster;
    }
    var availA = orderByAvailability(rosterA);
    var availB = orderByAvailability(rosterB);

    // 战术键兼容 home/away
    var tac = opts.tactics || {};
    var tacA = tac.A !== undefined ? tac.A : tac.home;
    var tacB = tac.B !== undefined ? tac.B : tac.away;

    var gs = {
      // —— 契约字段（可序列化） ——
      seed: seed,
      targetScore: clamp(
        opts.targetScore || (R ? R.targetScore : C.TARGET_SCORE_DEFAULT),
        (R && R.targetScoreMin != null) ? R.targetScoreMin : C.TARGET_SCORE_MIN,
        (R && R.targetScoreMax != null) ? R.targetScoreMax : C.TARGET_SCORE_MAX
      ),
      teams: [teamA, teamB],
      score: { A: 0, B: 0 },
      possession: 'A',
      ballHolder: null,
      streak: { team: null, count: 0 },
      possessionCount: 0,
      fatigue: {},
      rage: {},          // P2-6：{ pid: 0..100 }，与 fatigue 同级可序列化（UI 火光条读它）
      phase: 'IDLE',
      winner: null,

      // —— 内部字段（序列化时剥离） ——
      _rand: makeRng(seed),
      // P2-7 性格系统：独立 RNG 流 + 爆发/拉胯的 (球员,回合) 闩锁。
      //   _randPersona = BHB.rng(seed ^ PERSONA_RNG_SALT)，在下方 Persona.initGameState 中建立。
      //   ⭐ 这是「gs._rand 抽样计数中立」契约的实现手段（规格 §5.6）：性格无法不用随机数，
      //     但可以做到不动主流 → 全员中性/旧档时 gs._rand 序列与 P2-6 定稿逐位相同。
      _randPersona: null,
      _persona: {},
      _seq: 0,
      _players: pmap,
      _teamSize: teamSize,
      _onCourt: {
        A: availA.slice(0, teamSize),
        B: availB.slice(0, teamSize)
      },
      _bench: {
        A: availA.slice(teamSize),
        B: availB.slice(teamSize)
      },
      _recent: { A: [], B: [] },
      _tactics: {
        A: BHB.tactics.get(tacA || BHB.tactics.DEFAULT_ID),
        B: BHB.tactics.get(tacB || BHB.tactics.DEFAULT_ID)
      },
      _needClear: false,
      _mpAnnounced: { A: false, B: false },
      _autoRotation: opts.autoRotation !== false,
      _abnormal: false,
      _subLog: [],

      // —— P2-10 转球 / BO（规格 §4.1）。全部为确定性标量，零 RNG、零事件类型 ——
      _tempoCarry: null,                              // 转换动量（make-it-take-it 后设，dur:1）
      _homeAdv: opts.homeAdvantage || 0,              // BO 主场优势（≤0.03，仅 host 侧生效）
      _composure: opts.composure || 0,                // BO decider composure（≤0.03）
      _homeSide: opts.homeSide || 'A',                // host 对应内部侧
      _passStats: { passBonus: 0, tempo: 0 }          // liveness 计数（不参与任何判定）
    };

    // E-STAGE4：仅非 4v4 规则集挂载模式专属字段，确保 4v4 的 gs 逐字节不变（回归中立）。
    //   2v2 专属字段：rulesetId / ruleset / quarter / clock / 护栏上限 / 团队犯规 / 罚球子状态机。
    if (R && R.format !== '4v4') {
      gs.rulesetId = opts.ruleset || BHB.Ruleset.DEFAULT;
      gs.ruleset = R;
      gs.quarter = 1;
      gs.clock = { quarter: 1, shotClock: 0 };
      gs._maxPossessions = (R.maxPossessions != null) ? R.maxPossessions : C.MAX_POSSESSIONS;
      gs.teamFouls = { A: 0, B: 0 };
      gs.ft = { pending: null };
      gs._pendingFoul = null;          // 2v2 待执行罚球（emitFoul 标记，step() 结算后统一处理）
    }

    // 开球球权。'random'/缺省才消耗 RNG —— 顺序与已验收的蒙卡链路保持一致
    var fp = opts.firstPossession;
    if (fp === 'home') fp = 'A';
    else if (fp === 'away') fp = 'B';
    else if (fp === 'random') fp = null;
    gs.possession = fp || (gs._rand() < 0.5 ? 'A' : 'B');

    // P2-7：性格独立随机流。**必须在开球球权掷骰之后**建立 —— 它不碰 gs._rand，
    // 放这里只是为了让「主流消耗顺序」在视觉上也保持与 P2-6 定稿一致，便于 diff 审查。
    if (BHB.Persona) BHB.Persona.initGameState(gs, seed);
    // P2-8：伤病独立随机流 + 本局临时伤病表。同样不碰 gs._rand（规格 §4.6 / §7.4）。
    //   增量层 opts.injuryEnabled 默认 falsy → possessionCheck 直接 return，零掷骰（断言 G7）。
    if (BHB.Injury) {
      BHB.Injury.initGameState(gs, seed, {
        injuryEnabled: !!(opts.injuryEnabled || opts.injuryCheck),
        allowPlayHurt: allowHurt
      });
    }
    // P2-9：事件池独立随机流 + 本局事件栈（规格 §4.4 / D7）。同样不碰 gs._rand。
    //   与 P2-8 相反，环境扰动层**默认 ON** —— 它不写球员真身、不污染存档，纯瞬时噪声。
    //   独立流只在 EventPool.initGameState 里建一处（避免与模块内部重复建流）；
    //   未加载 EventPool 时事件栈留空，所有钩子自动退化为中性（断言 G4）。
    gs.eventEnabled = opts.eventEnabled !== false;
    if (BHB.EventPool) BHB.EventPool.initGameState(gs, seed);
    else { gs._randEvent = null; gs._eventStack = []; }
    // P2-?：犯规独立随机流（叠加风味，仅驱动怒气）。RNG 中立：绝不碰 gs._rand。
    //   默认 ON（C.FOUL_ENABLED），可经 opts.foulEnabled 单局关闭（关闭 → 零 FOUL 且 gs._rand 序列与基线逐位相同）。
    gs._randFoul = null;
    if (BHB.Foul && (C.FOUL_ENABLED !== false) && (opts.foulEnabled !== false)) {
      BHB.Foul.initGameState(gs, seed);
    }
    // P-REQ5-B：防守犯规（不中）时标记「被犯规方保留球权」，供 step 不中分支改走重新发球。
    gs._foulRetain = null;
    // P2-10：转球开关（默认取 C.POSSESSION_ENABLED，可由 opts 单局覆盖）。
    //   转球全程确定性 → initGameState 不建任何随机流、不动 gs._rand（断言 G7）。
    gs.possessionEnabled = (opts.possessionEnabled === undefined)
      ? (C.POSSESSION_ENABLED !== false)
      : !!opts.possessionEnabled;
    if (BHB.Possession && gs.possessionEnabled) BHB.Possession.initGameState(gs, opts);

    var all = rosterA.concat(rosterB);
    BHB.fatigue.init(gs, all);
    // P2-6：怒气初始化。opts.initialRage = { pid: v } 用于 BO 小局间 / 接波排队承接（见 Rage.carryOver）
    if (BHB.Rage) BHB.Rage.init(gs, all, opts.initialRage);

    gs.ballHolder = gs._onCourt[gs.possession][0] || null;
    gs.phase = 'CLEARING';
    // stats:false 用于批量平衡模拟的快路径，跳过技术统计累计
    gs.stats = (opts.stats === false || !BHB.stats) ? null : BHB.stats.create(gs);
    return gs;
  }

  /* ------------------------------------------------------------------ *
   * 内部工具
   * ------------------------------------------------------------------ */
  function playersOf(gs, side) {
    var ids = gs._onCourt[side], out = [], i, p;
    for (i = 0; i < ids.length; i++) {
      p = gs._players[ids[i]];
      if (p) out.push(p);
    }
    return out;
  }

  function sideOf(gs, pid) {
    if (!gs || !gs._onCourt) return null;
    if (gs._onCourt.A && gs._onCourt.A.indexOf(pid) >= 0) return 'A';
    if (gs._onCourt.B && gs._onCourt.B.indexOf(pid) >= 0) return 'B';
    return null;
  }

  function rating(gs, side, key) {
    var base = BHB.prob.teamRating(playersOf(gs, side), key);
    // P2-5：防守类别羁绊加成（双方在场才生效，已计入 gs._bonds）
    if (key === 'defense' && BHB.Bond && gs._bonds && gs._bonds[side]) {
      base += BHB.Bond.defenseBonusPoints(gs._bonds[side]);
    }
    return base;
  }

  function mkEvent(gs, type, team, actor, target, payload) {
    return {
      type: type,
      seq: gs._seq++,
      possIndex: gs.possessionCount,   // 归一化时据此把事件归到所属回合（清球事件早于 POSSESSION_START）
      team: team || null,
      actor: actor || null,
      target: target || null,
      payload: payload || {},
      commentary: null   // 由 58-commentary.js 回填
    };
  }

  function push(gs, list, type, team, actor, target, payload) {
    var e = mkEvent(gs, type, team, actor, target, payload);
    list.push(e);
    if (gs.stats && BHB.stats) BHB.stats.consume(gs.stats, e, gs);
    return e;
  }

  // —— 路线 A（P2-2 / P2-3）能力内核接入 ——
  // 引擎不再直接读 p.shooting/p.driving 扁平值，改为经 calcTurnAbility 取「单回合能力」。
  //  · 选人权重用家族中值（确定性，不耗 RNG，等价于原 5 维派生中值视图）
  //  · 出手执行用单回合采样（区间→采样），还原 V1.4「神经刀」波动
  // 体能衰减（P2-3 接入）：turnAbility 从 gs.fatigue[pid] 读真实疲劳，
  //   curStamina = staminaMax - fatigue；shotProb 的 pool 乘数已同步迁出（45-probability.js），
  //   故体力惩罚唯一来源为能力链 staminaDecay，无双重惩罚（详见 production/PHASE2-ADR.md §4）。
  // ✅ P2-5 已修正：原 pickByAttr(defense)/teamRating 读球员「顶层」.defense，而球员对象仅有 attrs.defense，
  //   导致防守评级恒为退化值（pre-existing bug）。现两者均回退 p.attrs[key]，防御评级恢复正常（见 45-probability.js / pickByAttr）。
  //   另：P2-5 起 rating('defense') 额外叠加「防守类别羁绊加成」（双方在场才生效，见 calcActiveBonds）。
  var ABILITY_FAMILY = {
    shoot: ['layupNear', 'midShot', 'long2Shot', 'threePt', 'postUp'],
    drive: ['crossoverDrive', 'burstDrive', 'pickDrive']
  };

  /** 家族中值：确定性，用于选人权重（等价于原 5 维派生中值） */
  function familyMid(p, family) {
    var iv = p && p.attr20;
    if (iv) {
      var keys = ABILITY_FAMILY[family], s = 0, n = 0, i;
      for (i = 0; i < keys.length; i++) {
        if (iv[keys[i]]) { s += (iv[keys[i]][0] + iv[keys[i]][1]) / 2; n++; }
      }
      if (n) return s / n;
    }
    var five = (family === 'shoot') ? 'shooting' : 'driving';
    return (p && p.attrs && typeof p.attrs[five] === 'number') ? p.attrs[five] : 60;
  }

  /** 单回合家族能力采样：对家族每个属性跑一次 calcTurnAbility 取均值（波动围绕家族中值） */
  function familySample(p, family, gs) {
    var keys = ABILITY_FAMILY[family], s = 0, i;
    for (i = 0; i < keys.length; i++) s += turnAbility(p, keys[i], gs);
    return s / keys.length;
  }

  /** 单回合能力：经 calcTurnAbility（区间→体能衰减→采样→技能/羁绊/怒气/buff 钩子） */
  function turnAbility(p, action, gs) {
    var AC = BHB.AbilityChain;
    if (!AC) {
      var five = (C.ATTR20_TO_5 && C.ATTR20_TO_5[action]);
      return (p && p.attrs && five) ? p.attrs[five] : 60;
    }
    // P2-3：体能经 GameState.fatigue 真实接入（curStamina = staminaMax - 当前疲劳）。
    // 不再用 P2-2 的 curStamina=staminaMax 禁用态；shotProb 的 pool 乘数已同步迁出，
    // 故此处体能衰减即为唯一体力惩罚来源，无双重惩罚。
    var staminaMax = (p && p.staminaMax) || C.STAMINA_MAX_DEFAULT;
    var fatigue = (gs && gs.fatigue && p && p.id != null) ? (gs.fatigue[p.id] || 0) : 0;
    var curStamina = clamp(staminaMax - fatigue, 0, staminaMax);
    var ctx = {
      rng: gs._rand,
      curStamina: curStamina,
      staminaMax: staminaMax
    };
    // P2-4：技能包挂链（仅执行路径生效；选人 familyMid 不采样不吃技能）。
    // rng 消耗顺序：先 collectSkillBonus 触发 gate，再 calcTurnAbility 采样 → 整体仍确定性可复现。
    var SP = BHB.SkillPack;
    if (SP && p.skillPacks && p.skillPacks.length) {
      ctx.skillBonus = SP.collectSkillBonus(p, action, ctx);
    }
    // P2-5：羁绊加成（仅执行路径生效；选人 familyMid 不吃羁绊，与技能一致）。
    var Bd = BHB.Bond;
    if (Bd) {
      var bside = sideOf(gs, p.id);
      if (bside && gs._bonds && gs._bonds[bside]) {
        var bp = Bd.bondPoints(gs._bonds[bside], action);
        if (bp) ctx.bondBonus = bp;
      }
    }
    // P2-6：怒气修正（仅进攻族动作生效，档位裁决在 56-rage.js；防守/篮板/组织动作恒 ×1）。
    var Rg = BHB.Rage;
    if (Rg && p && p.id != null) {
      var rm = Rg.mulFor(action, Rg.of(gs, p.id));
      if (rm !== 1) ctx.rageMul = rm;
    }
    // P2-8：伤病存量乘子（**始终生效**，不依赖增量层开关）。裁决权在 36-injury.js。
    //   纯确定性、零 RNG、零分配；无伤球员恰为 1 → 不写字段 → 与 P2-7 定稿逐位相同。
    //   ⚠ 走新的 ctx.injuryMul（乘法），绝不复用加性的 ctx.buff（规格 §8.3）。
    var Ij = BHB.Injury;
    if (Ij && p) {
      var im = Ij.mulFor(action, p);
      if (im !== 1) ctx.injuryMul = im;
    }
    // P2-7：性格波动轴（裁决权在 35-persona.js，能力链只消费标量）。与怒气四维正交：
    //   乘性 vs 加性 / 仅进攻族 vs 动作无关 / 纯确定性 vs 走独立 RNG / 正偏置 vs 零均值。
    //   中性球员：varScale 恰为 1、eventProb 恰为 0 → 两个 ctx 字段都不写，行为逐位不变。
    var Ps = BHB.Persona;
    if (Ps && p) {
      var pv = Ps.of(p);
      var vs = Ps.varScale(pv.volatility);
      if (vs !== 1) ctx.varScale = vs;
      // 爆发/拉胯按 (球员,回合) 闩锁：familySample 单回合 8 次调用共享同一值，
      // 同回合补篮也复用 —— 同一次进攻的手感应当连续（规格 §3.4）。
      if (p.id != null && Ps.eventProb(pv.volatility) > 0) {
        var bs = Ps.burstSlump(p.id, pv.volatility, gs);
        if (bs !== 0) ctx.burstSlump = bs;
      }
    }
    // P2-9 事件池：把当前生效事件折算为 ctx.buff（加性，规格 §4.1 / GDD §2.7 ②）。
    //   裁决权在 37-event.js，能力链只消费标量。零 RNG（纯求和 + clamp）。
    //   无事件 / 关闭时 currentBuff 恰为 0 → 不写字段 → 与 P2-8 定稿逐位相同（断言 G4/G7）。
    var Ep = BHB.EventPool;
    if (Ep && gs) {
      var eb = Ep.currentBuff(gs);
      if (eb !== 0) ctx.buff = eb;
    }
    return AC.calcTurnAbility(action, p, ctx);
  }

  /** P2-6 怒气累加助手：来源键见 C.RAGE_GAIN。纯确定性，不消耗 RNG。
   *  ⚠ 有意不新增事件类型、不改 payload —— 事件白名单与归一化契约（S-13d）保持零改动，
   *    怒气变化只落在 gs.rage，UI 直接读 state（火光条）。 */
  function bumpRage(gs, pid, source) {
    if (!BHB.Rage || !pid) return;
    BHB.Rage.addRageBySource(gs, pid, source, gs._players[pid]);
  }

  /** 择一持球人：突破为主、投篮为辅 */
  function pickHandler(gs, side) {
    return BHB.prob.pickWeighted(
      gs._onCourt[side],
      function (pid) {
        var p = gs._players[pid];
        return p ? (familyMid(p, 'drive') * 1.0 + familyMid(p, 'shoot') * 0.6 + 20) : 1;
      },
      gs._rand
    );
  }

  /** 择一出手人：使用率由得分能力决定。
   *  P2-7 社交轴 S1/S2：叠加 Persona.usageMulOf(p, isHandler) 乘子
   *  —— 独狼更爱自己出手、且持球时更不愿传（PASS 事件率随之自然下降，规格 §4.2/§4.3）。
   *  handler 由调用点的 pickHandler 先行确定，无需改变调用顺序。
   *  ⚠ pickWeighted 无论权重如何都**只抽一次** rand → 对 gs._rand 抽样计数中立；
   *    中性球员乘子恒 1 → 权重逐位不变。 */
  function pickShooter(gs, side, handler) {
    var Ps = BHB.Persona;
    return BHB.prob.pickWeighted(
      gs._onCourt[side],
      function (pid) {
        var p = gs._players[pid];
        if (!p) return 1;
        var w = familyMid(p, 'shoot') + familyMid(p, 'drive') + 20;
        if (Ps) w *= Ps.usageMulOf(p, pid === handler);
        return w;
      },
      gs._rand
    );
  }

  function pickByAttr(gs, side, key, bias) {
    return BHB.prob.pickWeighted(
      gs._onCourt[side],
      function (pid) {
        var p = gs._players[pid];
        if (!p) return 1;
        // P2-5：顶层属性缺失时回退 attrs[key]（球员对象无顶层 defense/rebounding）
        var v = (p[key] != null) ? p[key]
          : (p.attrs && p.attrs[key] != null) ? p.attrs[key]
          : 0;
        return v + (bias || 0);
      },
      gs._rand
    );
  }

  function setPossession(gs, side, holder, needClear) {
    gs.possession = side;
    gs.ballHolder = holder || gs._onCourt[side][0] || null;
    gs._needClear = !!needClear;
  }

  function resetStreak(gs) {
    gs.streak.team = null;
    gs.streak.count = 0;
  }

  function streakOf(gs, side) {
    return gs.streak.team === side ? gs.streak.count : 0;
  }

  /* ------------------------------------------------------------------ *
   * 推进一个回合，返回本回合完整事件序列
   * ------------------------------------------------------------------ */
  function step(gs) {
    var out = [];
    if (gs.phase === 'ENDED') return out;

    gs.possessionCount++;

    // E-STAGE4：节次与终局（仅 2v2；4v4 gs.ruleset 为空 → 整段跳过，行为逐位不变）
    var rs0 = gs.ruleset || null;
    if (rs0 && rs0.quarters > 0) {
      var _Q = Math.ceil(gs.targetScore / 2.04);          // 每节回合数（规格 §3.2）
      var _completed = Math.floor(gs.possessionCount / _Q); // 已完成的节数 0..4
      if (_completed >= rs0.quarters) {
        // 4 节打完未达 G：比分高者胜，平分判平局（不设加时 / 净胜 2 分）
        gs.phase = 'ENDED';
        gs.winner = (gs.score.A === gs.score.B) ? null : (gs.score.A > gs.score.B ? 'A' : 'B');
        push(gs, out, 'GAME_END', gs.winner, null, null, {
          winner: gs.winner, score: { A: gs.score.A, B: gs.score.B },
          possessions: gs.possessionCount, abnormal: gs._abnormal, reason: 'regulationEnd'
        });
        return out;
      }
      var _q = _completed + 1;
      if (_q !== gs.quarter) {
        gs.quarter = _q;
        gs.clock.quarter = _q;
        gs.clock.shotClock = rs0.shotClockSec || 0;
      }
    }

    // 1) 体能推进（双方场上 8 人共享同一时间刻度）
    BHB.fatigue.tickPossession(gs, gs._onCourt, gs._bench, function (pid) {
      return gs._players[pid];
    });

    // 1.5) 怒气推进（P2-6）：场上自然衰减、替补席快速回落。纯确定性，不消耗 gs._rand。
    if (BHB.Rage) {
      BHB.Rage.tickPossession(gs, gs._onCourt, gs._bench, function (pid) {
        return gs._players[pid];
      });
    }

    // 1.6) 伤病判定（P2-8）：死球/回合边界，与 Rage 同刻度（规格 §4.1）。
    //   ⚠ 纪律：绝不打断进行中的 SHOT 结算（对齐 GDD §2.7 ③）。
    //   默认 OFF（gs._injuryCheck falsy）→ 函数首行 return，零 RNG、零开销；
    //   开启时只消耗 gs._randInjury 独立流，主流 gs._rand 抽样计数不变（断言 G7）。
    // P-REQ3：回收受伤判定产出，注入事件流（仅读取既有返回值，不新增任何掷骰，
    // 故 RNG 中立与断言 G7 不受影响）。增量层默认 OFF → possessionCheck 返回 EMPTY。
    if (BHB.Injury) {
      var _injHits = BHB.Injury.possessionCheck(gs);
      if (_injHits && _injHits.length) {
        for (var _ii = 0; _ii < _injHits.length; _ii++) {
          var _h = _injHits[_ii];
          if (!_h || !_h.pid || !_h.inc) continue;
          var _side = gs.possession;   // 兜底：当前回合方，保证 offenseSide 合法
          if (gs._onCourt) {
            if (gs._onCourt.A && gs._onCourt.A.indexOf(_h.pid) >= 0) _side = 'A';
            else if (gs._onCourt.B && gs._onCourt.B.indexOf(_h.pid) >= 0) _side = 'B';
          }
          push(gs, out, 'INJURY', _side, _h.pid, null,
            { severity: _h.inc.severity, injuryType: _h.inc.type, cause: _h.inc.cause });
          // 单场临时伤退（P-REQ 2026-08-11）：中/重度本场下场（强制停赛语义）；
          //   有替补(autoRotation)则顶替；无替补则撤下（野球场少打多），
          //   但**地板保护**：无替补时该侧至少保留 2 人，防连续伤停把一队撤空 →
          //   pickShooter 无射手可出（62-balance injuryLivenessBatch 玻璃人夹具踩出）。
          //   单场不 commit → 不持久化真身；系列赛会经 runGame→commit 写真身 gamesOut，
          //   下一场 availableRoster 排除（与单场地板无关）。
          if (_h.inc.severity >= C.INJURY_SUSPEND_SEV && gs._onCourt && gs._onCourt[_side]) {
            var _oc = gs._onCourt[_side];
            var _ix = _oc.indexOf(_h.pid);
            if (_ix >= 0) {
              if (gs._autoRotation && gs._bench && gs._bench[_side] && gs._bench[_side].length) {
                _oc.splice(_ix, 1);
                _oc.push(gs._bench[_side].shift());
              } else if (_oc.length > 2) {
                _oc.splice(_ix, 1);   // 无替补且不至于跌破 2 人 → 撤下
              }
              // 无替补且该侧已 ≤2 人 → 本场不再撤（极端罕见，保对局可玩性）
            }
          }
        }
      }
    }

    // 1.7) 随机事件判定（P2-9）：死球/回合边界，与 Rage/Injury 同刻度（规格 §4.3 / D1）。
    //   先 tick 清理到期事件，再掷骰本回合新事件（确定性事件零 RNG，随机事件只走 gs._randEvent）。
    //   关闭（eventEnabled=false）→ 两个函数都不进入，主流 gs._rand 抽样计数不变（断言 G4）。
    if (BHB.EventPool && gs.eventEnabled) {
      BHB.EventPool.tick(gs);
      // P-REQ3：回收随机事件产出，注入事件流（仅读取既有返回值，不新增任何掷骰，
      // 故 RNG 中立与断言 G4 不受影响）。
      var _evHits = BHB.EventPool.possessionCheck(gs);
      if (_evHits && _evHits.length) {
        for (var _ei = 0; _ei < _evHits.length; _ei++) {
          var _e = _evHits[_ei];
          if (!_e || !_e.id) continue;
          push(gs, out, 'EVENT', gs.possession, null, null,
            { eventId: _e.id, eventName: _e.desc, effect: _e.effect });
        }
      }
    }

    // 2) 死球换人（仅在需要清球，即刚发生攻防转换时）
    var subs = [];
    if (gs._autoRotation && BHB.rotation && gs._needClear) {
      subs = BHB.rotation.autoSubAll(gs);
    }

    // 2.5) 计算生效羁绊（双方在场才生效；每回合重算，反映换人后场上组合）
    var Bond = BHB.Bond;
    if (Bond) {
      gs._bonds = {
        A: Bond.calcActiveBonds(gs._onCourt.A, gs._players),
        B: Bond.calcActiveBonds(gs._onCourt.B, gs._players)
      };
    }

    // 3) 清球阶段
    var off = gs.possession;
    if (gs._needClear) {
      gs.phase = 'CLEARING';
      var stealerSide = OTHER[off];
      var stealChance = BHB.prob.clearStealChance(rating(gs, stealerSide, 'defense'));
      if (gs._rand() < stealChance) {
        var thief = pickByAttr(gs, stealerSide, 'defense', 15);
        var victim = gs.ballHolder;
        push(gs, out, 'CLEAR_FAIL', off, victim, thief, { });
        push(gs, out, 'STEAL', stealerSide, thief, victim, { onClear: true });
        bumpRage(gs, victim, 'stolen');   // P2-6：清球被断

        setPossession(gs, stealerSide, thief, false);
        off = stealerSide;
        resetStreak(gs);
      } else {
        BHB.fatigue.actionLoad(gs, gs.ballHolder, 'clear');
        push(gs, out, 'CLEAR_BALL', off, gs.ballHolder, null, {});
        gs._needClear = false;
      }
    }

    var dfn = OTHER[off];
    var offTac = gs._tactics[off];
    var defTac = gs._tactics[dfn];

    // 4) 防守站位：读对手最近出手倾向后自适应
    var stance = BHB.tactics.pickStance(gs._recent[off], gs._rand, defTac.packBias);

    var defRating = rating(gs, dfn, 'defense');
    var poolOff = BHB.fatigue.pool(gs, gs._onCourt[off]);

    var handler = pickHandler(gs, off);
    setPossession(gs, off, handler, false);
    gs.phase = 'OFFENSE';

    // P2-10：消费上一回合 make-it-take-it 留下的转换动量（规格 §3.2 / §4.2）。
    //   确定性、零 RNG；仅同侧且 dur>0 才返回修正，消费后 dur-=1 归零即清（G4）。
    var tempo = (BHB.Possession && gs.possessionEnabled)
      ? BHB.Possession.consumeTempo(gs, off) : null;

    push(gs, out, 'POSSESSION_START', off, handler, null, {
      possIndex: gs.possessionCount,
      score: { A: gs.score.A, B: gs.score.B },
      stance: stance,
      tactic: offTac.id,
      subs: subs
    });

    // 5) 失误判定
    var tovP = BHB.prob.turnoverChance({
      defRating: defRating, pool: poolOff, tovMul: offTac.tovMul,
      // P2-9：事件池失误偏移（加性，clamp 之前叠加）。无事件/关闭 → 0 → 逐位不变。
      eventTurnOff: (BHB.EventPool && gs.eventEnabled) ? BHB.EventPool.currentProbMods(gs).turnOff : 0,
      // P2-10：转换动量失误减免（加性，clamp 之前叠加）。与 eventTurnOff 并列、互不读取。
      tempoTurn: tempo ? tempo.turnover : 0
    });
    if (gs._rand() < tovP) {
      var stealer = pickByAttr(gs, dfn, 'defense', 15);
      push(gs, out, 'TURNOVER', off, handler, stealer, { cause: 'steal' });
      push(gs, out, 'STEAL', dfn, stealer, handler, { onClear: false });
      bumpRage(gs, handler, 'stolen');   // P2-6：被抢断
      resetStreak(gs);
      setPossession(gs, dfn, stealer, true);
      gs.phase = 'CLEARING';
      return out;
    }

    // 6) 出手选择
    //    P2-7 S1/S2：把已定的 handler 传进去，独狼持球时更倾向自己出手
    //    → shooterId === handler 的概率上升 → PASS 事件自然变少（零新增代码路径）。
    var shooterId = pickShooter(gs, off, handler);
    var shooter = gs._players[shooterId];
    var shoVal = familySample(shooter, 'shoot', gs);   // 单回合投篮能力（采样）
    var drvVal = familySample(shooter, 'drive', gs);   // 单回合突破能力（采样）
    var shot = BHB.tactics.pickShot({
      sho: shoVal, drv: drvVal,
      stance: stance, tactic: offTac, rand: gs._rand,
      // P2-7 S3：只做族内二次拆分（drive↔post / outside↔mid），pd 不受影响 → 内线率不变。
      personaSocial: BHB.Persona ? BHB.Persona.of(shooter).social : 0.5
    });
    var inside = BHB.tactics.isInside(shot);

    // 记录出手倾向，供对手下回合读战术
    gs._recent[off].push(inside ? 1 : 0);
    if (gs._recent[off].length > C.STANCE_MEMORY) gs._recent[off].shift();

    if (shooterId !== handler) {
      push(gs, out, 'PASS', off, handler, shooterId, {});
    }
    if (inside) {
      push(gs, out, 'DRIVE', off, shooterId, null, { shot: shot });
    }

    // P-REQ5-C：进攻犯规（罕见：带球撞人 / 移动掩护）。突破时概率更高、球员越冷静越低。
    //   独立 gs._randFoul 流；关闭（gs._randFoul 为空）时整段跳过，主流 gs._rand 序列逐位不变（RNG 中立）。
    //   触发即本回合结束：进攻方失误、球权翻转给防守方、该进攻球员 pf++（actorId=射手，统计自动正确）。
    if (BHB.Foul && gs._randFoul && BHB.Foul.maybeOffensiveFoul(gs, { isDrive: inside, composure: (gs._composure || 50) })) {
      var offDef = pickByAttr(gs, dfn, 'defense', 10);
      push(gs, out, 'FOUL', off, shooterId, offDef, { onShot: false, foulType: 'offensive' });
      resetStreak(gs);
      return concedePossession(gs, out, off, dfn, 'offensiveFoul');
    }

    // P2-10：进攻内流转质量（规格 §3.1）。确定性、零 RNG、不新增事件类型 ——
    //   助攻仍由 55-stats 消费既有 PASS 事件（D3）。
    var pq = (BHB.Possession && gs.possessionEnabled)
      ? BHB.Possession.passQuality(gs, handler, shooterId, off, dfn) : 0;

    var made = resolveShot(gs, out, {
      off: off, dfn: dfn, shooterId: shooterId, shot: shot, inside: inside,
      stance: stance, defRating: defRating, poolOff: poolOff,
      offTac: offTac, putback: false,
      shoVal: shoVal, drvVal: drvVal,
      // P2-10 转球 / BO 修正（全部 optional，缺省 0 → 与 P2-9 定稿逐位相同）
      passShot: pq,
      tempoShot: tempo ? tempo.shot : 0,
      homeAdv: (off === gs._homeSide ? (gs._homeAdv || 0) : 0),
      composure: gs._composure || 0
    });

    // 7) 未命中 → 篮板争夺（防守犯规不中时改为被犯规方重新发球，跳过篮板争夺）
    if (!made) {
      if (gs._pendingFoul) {
        // 2v2 防守犯规（出手不中）：执行 1+1 罚球，罚球后球权归防守方/犯规方（D2=A），CHECK_SPOT 发球
        var _pf2 = gs._pendingFoul; gs._pendingFoul = null;
        runFreeThrows(gs, out, _pf2.team, _pf2.shooterId, _pf2.dfn);
        return out;
      }
      if (gs._foulRetain === off) {
        // P-REQ5-B：防守犯规发生在不中 → 进攻方保留球权（重新发球 / check ball），不进篮板争夺
        gs._foulRetain = null;
        var rh = pickHandler(gs, off);
        setPossession(gs, off, rh, false);
        gs.phase = 'OFFENSE';
        push(gs, out, 'CHECK_BALL', off, rh, null, { reason: 'foulRetain' });
        resetStreak(gs);
        return out;
      }
      var orbP = BHB.prob.offRebChance(rating(gs, off, 'rebounding'), rating(gs, dfn, 'rebounding'));
      gs.phase = 'REBOUND';
      var _rsOrb = gs.ruleset || null;
      var _maxSC = (_rsOrb && _rsOrb.maxSecondChance != null) ? _rsOrb.maxSecondChance : C.MAX_SECOND_CHANCE;
      if (gs._rand() < orbP && _maxSC > 0) {
        var reb = pickByAttr(gs, off, 'rebounding', 10);
        push(gs, out, 'REBOUND_OFF', off, reb, null, { shot: shot });
        gs.ballHolder = reb;
        // 补篮：只受护筐影响
        made = resolvePutback(gs, out, {
          off: off, dfn: dfn, shooterId: reb, stance: stance, defRating: defRating
        });
        if (!made) {
          return concedePossession(gs, out, off, dfn, 'putback');
        }
        inside = true;   // 补篮恒内线：记分口径与 SHOOT_MADE payload(points:2) 对齐（D6 恢复 2v2 前场板后 standard 计分漂移修复；4v4 flat 恒 1 分不受影响）
      } else {
        return concedePossession(gs, out, off, dfn, 'miss');
      }
    }

    // 8) 命中 → 记分 + 球权
    var rs = gs.ruleset || null;
    var madePts = (rs && rs.pointsScheme === 'standard') ? (inside ? 2 : 3) : 1;
    gs.score[off] += madePts;
    // P2-6：进球加速衰减（原文档 L93）。只作用于**得分者本人**（情绪释放）——
    // 若作用于全队，一局下来的累计衰减会远超怒气累积，档位将永远够不到。
    if (BHB.Rage) {
      BHB.Rage.onScore(gs, [gs.ballHolder], function (pid) { return gs._players[pid]; });
    }
    if (gs.streak.team === off) gs.streak.count += 1;
    else { gs.streak.team = off; gs.streak.count = 1; }

    push(gs, out, 'SCORE_UPDATE', off, gs.ballHolder, null, {
      A: gs.score.A, B: gs.score.B,
      scoringTeam: off, streak: gs.streak.count
    });

    if (gs.score[off] >= gs.targetScore) {
      gs.phase = 'ENDED';
      gs.winner = off;
      push(gs, out, 'GAME_END', off, null, null, {
        winner: off,
        score: { A: gs.score.A, B: gs.score.B },
        possessions: gs.possessionCount,
        abnormal: gs._abnormal
      });
      return out;
    }

    // 赛点播报（每队仅一次）
    ['A', 'B'].forEach(function (s) {
      if (!gs._mpAnnounced[s] && gs.score[s] === gs.targetScore - 1) {
        gs._mpAnnounced[s] = true;
        push(gs, out, 'MATCH_POINT', s, null, null, {
          team: s, score: gs.score[s], target: gs.targetScore
        });
      }
    });

    // 进球后球权：4v4 make-it-take-it（进球方保留、无需清球，野球场惯例）；
    //   2v2 alternating（进球交换球权，规格 §3.3；新进攻方需回清至三分线，requireClear 已开）。
    var madeTo = (rs && rs.possessionRule === 'alternating') ? OTHER[off] : off;
    var madeNeedClear = (rs && rs.possessionRule === 'alternating') ? true : false;
    setPossession(gs, madeTo, pickHandler(gs, madeTo), madeNeedClear);
    gs.phase = 'OFFENSE';
    // P2-10：转换动量（规格 §3.2）。dur:1 → 只覆盖下一回合；单局结束不结转（GDD §2.8 ⑥-2）。
    if (BHB.Possession && gs.possessionEnabled) BHB.Possession.setTempo(gs, off);
    // E-STAGE4 2v2：若本回合有防守犯规（被犯规方=off），执行 1+1 罚球，球权归防守方/犯规方（D2=A）
    if (gs._pendingFoul) {
      var _pf = gs._pendingFoul; gs._pendingFoul = null;
      runFreeThrows(gs, out, _pf.team, _pf.shooterId, _pf.dfn);
    }
    return out;
  }

  /**
   * P2-? 犯规发射（call-your-own 街头篮球，叠加风味）：仅 push 一条 FOUL 事件 + 注入怒气，
   * 不改比分/出手结果。命中与不中都会调用，made 标记是否命中（用于决定「重新发球」）。
   * 判定与犯规者/队友选取全部走独立 gs._randFoul 流，不消耗主流 gs._rand（RNG 中立契约 §5.6）。
   * P-REQ5-A：防守犯规率由「进攻方威胁度 + 防不住差距」驱动（防不住 → 拉一把）。
   */
  function emitFoul(gs, out, o, made) {
    if (!BHB.Foul || !gs._randFoul) return;
    // 进攻方威胁度（P-REQ5-A2）：投射 + 突破 + 近期连中 + 篮下强打加成。
    // 三类强势进攻——射手 / 突破手 / 篮下霸主——都会抬升被战略犯规概率；
    // 防不住差距（defGap=threat-防守能力）的核心因果链保持不变。
    var shoN = (typeof o.shoVal === 'number') ? o.shoVal / 100 : 0.5;
    var drvN = (typeof o.drvVal === 'number') ? o.drvVal / 100 : 0.5;
    var streakN = Math.min(streakOf(gs, o.off) / 4, 1);
    var insideBonus = (o.inside ? C.FOUL_INSIDE_BONUS : 0);
    var threat = clamp(0.42 * shoN + 0.33 * drvN + 0.25 * streakN + insideBonus, 0, 1);
    var defCap = (typeof o.defRating === 'number') ? o.defRating / 100 : 0.5;
    var defGap = Math.max(0, threat - defCap);
    // E-STAGE4：规则集可覆盖犯规基线（2v2 大幅下调至 0.030，避免每回合必犯）；4v4 走 C.FOUL_BASE_CHANCE。
    var Rf = gs.ruleset || null;
    var baseChance = (Rf && Rf.foulBaseChance != null) ? Rf.foulBaseChance : undefined;
    if (!BHB.Foul.maybeFoul(gs, { defRating: o.defRating, threat: threat, defGap: defGap, baseChance: baseChance })) return;
    var defs = gs._onCourt[o.dfn];
    var offender = defs[Math.floor(gs._randFoul() * defs.length)];
    var victim = o.shooterId;
    push(gs, out, 'FOUL', o.dfn, offender, victim, { onShot: true, foulType: 'defensive' });
    bumpRage(gs, victim, 'fouled');                 // +20（RAGE_GAIN.fouled）
    var mates = gs._onCourt[o.off].filter(function (id) { return id !== victim; });
    if (mates.length) {
      var mate = mates[Math.floor(gs._randFoul() * mates.length)];
      bumpRage(gs, mate, 'teammateFouled');          // +8（RAGE_GAIN.teammateFouled）
    }
    // E-STAGE4 2v2（R.freeThrows）：标记待罚球（1+1），由 step() 在出手结算后统一执行；
    //   不沿用 4v4 的 _foulRetain 重新发球（2v2 改用罚球 + D2=A 球权移交）。
    // 4v4 call-your-own：命中无罚球（仅怒气）；不中则被犯规方重新发球（保留球权）。
    if (Rf && Rf.freeThrows) {
      // D2=A / D6：标记待罚球（1+1 或 bonus 2 罚），同时记录防守方并累加全队防守犯规计数。
      // quarters:0 故按全场累计，无需按节重置；_teamFouls 仅 freeThrows 模式读取，4v4（R=null）不进入。
      gs._pendingFoul = { team: o.off, shooterId: o.shooterId, dfn: o.dfn };
      gs._teamFouls = gs._teamFouls || { A: 0, B: 0 };
      gs._teamFouls[o.dfn] = (gs._teamFouls[o.dfn] || 0) + 1;
    } else if (!made) {
      gs._foulRetain = o.off;
    }
  }

  // E-STAGE4 2v2 罚球终局判定：被犯规方罚球期间若触及目标分，提前结束。
  function checkFtEnd(gs, out, team) {
    if (gs.score[team] >= gs.targetScore) {
      gs.phase = 'ENDED';
      gs.winner = team;
      push(gs, out, 'GAME_END', team, null, null, {
        winner: team, score: { A: gs.score.A, B: gs.score.B },
        possessions: gs.possessionCount, abnormal: gs._abnormal, reason: 'freeThrow'
      });
      return true;
    }
    return false;
  }

  // E-STAGE4 2v2 罚球（1+1，可因球队犯规 bonus 升级 2 罚）。由 step() 在出手结算（进球/不中）后调用；
  //   命中目标分则提前终局；dfn = 防守方（犯规方）；bonusActive = 该防守方全场累计犯规数 ≥ R.ftBonusThreshold。
  function runFreeThrows(gs, out, team, shooterId, dfn) {
    var R = gs.ruleset;
    if (!R || !R.freeThrows) return;
    var sh = (BHB.FreeThrow && BHB.FreeThrow.shootingOf) ? BHB.FreeThrow.shootingOf(gs, shooterId) : 60;
    var p = (BHB.FreeThrow && BHB.FreeThrow.ftProb) ? BHB.FreeThrow.ftProb(sh) : 0.75;
    // D2 补偿(b)：防守方全场累计防守犯规数达阈值 → 1+1 升级为固定 2 罚（bonus 段）
    var bonusActive = !!(R && R.ftBonusThreshold && dfn && (gs._teamFouls[dfn] || 0) >= R.ftBonusThreshold);
    if (bonusActive) {
      // 维护 liveness 计数（仅 R.freeThrows 守卫内；4v4 永不到此）
      gs._ftBonusCount = (gs._ftBonusCount || 0) + 1;
      if (BHB.FreeThrow && BHB.FreeThrow.noteGame) BHB.FreeThrow.noteGame(gs);
      if (BHB.FreeThrow && BHB.FreeThrow.recordBonus) BHB.FreeThrow.recordBonus();
    }
    // 第一罚
    var m1 = gs._rand() < p;
    push(gs, out, 'FREE_THROW', team, shooterId, null, { made: m1, points: m1 ? 1 : 0, attempt: 1 });
    if (m1) {
      gs.score[team] += 1;
      if (checkFtEnd(gs, out, team)) return;
    }
    // 第二罚：1+1 仅第一罚命中可罚；bonus 段（球队犯规达阈值）无条件罚第二罚
    if (m1 || bonusActive) {
      var m2 = gs._rand() < p;
      push(gs, out, 'FREE_THROW', team, shooterId, null, { made: m2, points: m2 ? 1 : 0, attempt: 2 });
      if (m2) {
        gs.score[team] += 1;
        if (checkFtEnd(gs, out, team)) return;
      }
    }
    // 候选(e)透明「犯规补偿」分：R.foulImplicitPenalty 为真时给被犯规方 +δ（默认 0 不启用，保留接口）
    if (R && R.foulImplicitPenalty) {
      gs.score[team] += R.foulImplicitPenalty;
      gs._ftPenaltyCount = (gs._ftPenaltyCount || 0) + 1;
      if (BHB.FreeThrow && BHB.FreeThrow.noteGame) BHB.FreeThrow.noteGame(gs);
      if (BHB.FreeThrow && BHB.FreeThrow.recordPenalty) BHB.FreeThrow.recordPenalty();
    }
    // 罚球后球权移交：D2=A（foulPossessionAfter:'defendingTeam'）→ 归防守方 dfn；否则归被犯规方 team
    if (gs.phase !== 'ENDED') {
      var needClear = !!R.requireClear;
      var possTeam = (R.foulPossessionAfter === 'defendingTeam' && dfn) ? dfn : team;
      setPossession(gs, possTeam, pickHandler(gs, possTeam), needClear);
      gs.phase = 'OFFENSE';
      resetStreak(gs);
    }
  }

  /** 常规出手结算 */
  // 实际分值：standard 计分（2v2 内线 2 / 外线 3），flat 计分（4v4）恒 1。
  // 必须与 step() 中 gs.score[off] += madePts 的口径一致，否则归一化推导比分漂移。
  function shotPoints(gs, inside) {
    var rs = gs.ruleset || null;
    return (rs && rs.pointsScheme === 'standard') ? (inside ? 2 : 3) : 1;
  }
  function resolveShot(gs, out, o) {
    var shooter = gs._players[o.shooterId];
    var p = BHB.prob.shotProb({
      shot: o.shot, stance: o.stance,
      sho: o.shoVal, drv: o.drvVal,
      streak: streakOf(gs, o.off),
      matchPoint: gs.score[o.off] === gs.targetScore - 1,
      diff: gs.score[o.off] - gs.score[o.dfn],
      pool: o.poolOff, defRating: o.defRating,
      fgMul: o.offTac.fgMul,
      // P2-9：事件池命中乘数（乘性，clamp 之前叠加）。无事件/关闭 → 1 → 逐位不变。
      //   ⚠ 与 P2-10 的 passShot/tempoTurn 并列且互不读取（规格 §5.3 / G10）。
      eventShotMul: (BHB.EventPool && gs.eventEnabled) ? BHB.EventPool.currentProbMods(gs).shotMul : 1,
      // P2-10：转球 / BO 修正（optional，缺省 0 → 概率层不叠加，逐位回归 P2-9 定稿）。
      passShot: o.passShot || 0,
      tempoShot: o.tempoShot || 0,
      homeAdv: o.homeAdv || 0,
      composure: o.composure || 0
    });

    gs.phase = 'SHOT';
    gs.ballHolder = o.shooterId;
    BHB.fatigue.actionLoad(gs, o.shooterId, o.shot);

    push(gs, out, 'SHOOT_ATTEMPT', o.off, o.shooterId, null, {
      shot: o.shot, zone: o.inside ? 'inside' : 'outside',
      putback: false, prob: p
    });

    var made = gs._rand() < p;
    if (made) {
      push(gs, out, 'SHOOT_MADE', o.off, o.shooterId, null, {
        shot: o.shot, zone: o.inside ? 'inside' : 'outside',
        points: shotPoints(gs, o.inside), putback: false
      });
      emitFoul(gs, out, o, true);   // 命中也可能被犯规（call-your-own：仅驱动怒气，不追加罚球/不改比分）
      return true;
    }

    var blocked = BHB.prob.isBlocked(o.inside, o.defRating, gs._rand);
    if (blocked) {
      var blocker = pickByAttr(gs, o.dfn, 'defense', 10);
      push(gs, out, 'BLOCK', o.dfn, blocker, o.shooterId, { shot: o.shot });
    }
    push(gs, out, 'SHOOT_MISS', o.off, o.shooterId, null, {
      shot: o.shot, zone: o.inside ? 'inside' : 'outside',
      putback: false, blocked: blocked
    });
    // P2-6 怒气来源「被强硬防守限制」：被盖帽 > 被针对性站位限制下打铁
    if (blocked) {
      bumpRage(gs, o.shooterId, 'blocked');
    } else if ((o.inside && o.stance === 'pack') || (!o.inside && o.stance === 'extend')) {
      bumpRage(gs, o.shooterId, 'contestedMiss');
    }
    // P2-? 犯规（叠加风味：不打断出手、不改比分球权，仅驱动怒气）——命中/不中统一走 emitFoul
    emitFoul(gs, out, o, false);
    return false;
  }

  /** 补篮结算 */
  function resolvePutback(gs, out, o) {
    var p = BHB.prob.putbackProb(o.stance);
    gs.phase = 'SHOT';
    BHB.fatigue.actionLoad(gs, o.shooterId, 'putback');
    push(gs, out, 'SHOOT_ATTEMPT', o.off, o.shooterId, null, {
      shot: 'putback', zone: 'inside', putback: true, prob: p
    });
    if (gs._rand() < p) {
      push(gs, out, 'SHOOT_MADE', o.off, o.shooterId, null, {
        shot: 'putback', zone: 'inside', points: shotPoints(gs, true), putback: true
      });
      return true;
    }
    var blocked = BHB.prob.isBlocked(true, o.defRating, gs._rand);
    if (blocked) {
      var blocker = pickByAttr(gs, o.dfn, 'defense', 10);
      push(gs, out, 'BLOCK', o.dfn, blocker, o.shooterId, { shot: 'putback' });
      bumpRage(gs, o.shooterId, 'blocked');   // P2-6：补篮被盖同样上火
    }
    push(gs, out, 'SHOOT_MISS', o.off, o.shooterId, null, {
      shot: 'putback', zone: 'inside', putback: true, blocked: blocked
    });
    return false;
  }

  /** 丢失球权：后场篮板 → 换手，下回合需清球 */
  function concedePossession(gs, out, off, dfn, reason) {
    var reb = pickByAttr(gs, dfn, 'rebounding', 10);
    push(gs, out, 'REBOUND_DEF', dfn, reb, null, { reason: reason });
    resetStreak(gs);
    setPossession(gs, dfn, reb, true);
    gs.phase = 'CLEARING';
    return out;
  }

  /* ------------------------------------------------------------------ *
   * 跑到终局
   * ------------------------------------------------------------------ */
  function runToEnd(gs, collect) {
    var all = collect === false ? null : [];
    var guard = 0;
    while (gs.phase !== 'ENDED' && guard < (gs._maxPossessions || C.MAX_POSSESSIONS)) {
      guard++;
      var evs = step(gs);
      if (all) {
        for (var i = 0; i < evs.length; i++) all.push(evs[i]);
      }
    }
    if (gs.phase !== 'ENDED') {
      // 护栏触发：强制判定，并标记为异常局
      gs._abnormal = true;
      gs.phase = 'ENDED';
      gs.winner = gs.score.A === gs.score.B ? null : (gs.score.A > gs.score.B ? 'A' : 'B');
      var e = mkEvent(gs, 'GAME_END', gs.winner, null, null, {
        winner: gs.winner,
        score: { A: gs.score.A, B: gs.score.B },
        possessions: gs.possessionCount,
        abnormal: true
      });
      if (gs.stats && BHB.stats) BHB.stats.consume(gs.stats, e, gs);
      if (all) all.push(e);
    }
    if (gs.stats && BHB.stats) BHB.stats.finalize(gs.stats, gs);
    return all;
  }

  /* ================================================================== *
   * 输出归一化：内部形态 → 契约形态
   *
   * 只做改名与投影，不做任何判定。三张映射表就是全部真相，
   * 未覆盖的内部类型一律抛错（宁可开发期炸，也不要让 UI 静默丢事件）。
   * ================================================================== */

  /** 队伍：内部 A/B → 契约 home/away（已是 home/away 则原样返回） */
  function side(s) {
    if (s === 'A') return 'home';
    if (s === 'B') return 'away';
    if (s === 'home' || s === 'away') return s;
    return null;
  }

  /** 内部事件名 → BHB.C.EV。缺一个都算 bug */
  var TYPE_MAP = {
    POSSESSION_START: 'POSSESSION_START',
    CLEAR_BALL:       'CLEAR_BALL',
    CLEAR_FAIL:       'CLEAR_STOLEN',
    PASS:             'PASS',
    DRIVE:            'MOVE',
    SHOOT_ATTEMPT:    'SHOT_ATTEMPT',
    SHOOT_MADE:       'SHOT_MADE',
    SHOOT_MISS:       'SHOT_MISS',
    REBOUND_OFF:      'REBOUND',
    REBOUND_DEF:      'REBOUND',
    TURNOVER:         'TURNOVER',
    STEAL:            'STEAL',
    BLOCK:            'BLOCK',
    FOUL:             'FOUL',
    FREE_THROW:       'FREE_THROW',
    MATCH_POINT:      'MATCH_POINT',
    GAME_END:         'GAME_OVER',
    CHECK_BALL:       'CHECK_BALL',
    INJURY:           'INJURY',
    EVENT:            'EVENT'
  };

  /** 内部专用事件：不进契约事件流（比分由 SHOT_MADE.points 推导 / scoreAfter 直接给） */
  var DROP_TYPES = { SCORE_UPDATE: true };

  /**
   * REBOUND 用 reboundType 区分前后场（契约 §2.1 逐字：'offensive' / 'defensive'）。
   * ⚠ 历史上这里发的是 'offense'/'defense'，与契约不符，导致 75-animation-controller
   *   把前场板一律显示成「后场板」。此处对齐契约，消费方以 'offensive'/'defensive' 为准。
   */
  var REBOUND_TYPE = { REBOUND_OFF: 'offensive', REBOUND_DEF: 'defensive' };

  /** 内部 phase → BHB.C.GAME_STATE */
  var PHASE_MAP = {
    IDLE:     'IDLE',
    CLEARING: 'CLEARING',
    OFFENSE:  'OFFENSE',
    SHOT:     'SHOOTING',
    REBOUND:  'REBOUND',
    ENDED:    'GAME_OVER'
  };

  /** 契约枚举取值（BHB.C 缺席时退回本文件映射表的值域，保证可独立运行） */
  function evSet() {
    var out = {}, k;
    if (BHB.C && BHB.C.EV) {
      for (k in BHB.C.EV) if (hasOwn(BHB.C.EV, k)) out[BHB.C.EV[k]] = true;
    } else {
      for (k in TYPE_MAP) if (hasOwn(TYPE_MAP, k)) out[TYPE_MAP[k]] = true;
    }
    return out;
  }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /**
   * 球员 id 前缀改写表：'A_xxx'→'home_xxx'、'B_xxx'→'away_xxx'。
   * ⚠ 仅命中对应花名册里真的以 A_/B_ 开头的 id（即 62-balance 的合成测试队）。
   *   真实球员 id（p_xxxx 之类）不匹配 → 返回 null 走零拷贝快路径，production 完全无副作用。
   */
  function buildIdMap(state) {
    var map = null;
    var specs = [[state.teams[0], /^A_/, 'home_'], [state.teams[1], /^B_/, 'away_']];
    for (var i = 0; i < specs.length; i++) {
      var t = specs[i][0], re = specs[i][1], pre = specs[i][2];
      var ids = (t && t.playerIds) || [];
      for (var j = 0; j < ids.length; j++) {
        if (re.test(ids[j])) {
          if (!map) map = {};
          map[ids[j]] = pre + ids[j].slice(2);
        }
      }
    }
    return map;
  }
  function mid(map, id) {
    if (!id) return id || null;
    return (map && map[id]) ? map[id] : id;
  }
  function remapKeys(obj, map) {
    if (!obj || !map) return obj;
    var out = {}, k;
    for (k in obj) if (hasOwn(obj, k)) out[mid(map, k)] = obj[k];
    return out;
  }
  function remapList(list, map) {
    if (!list || !map) return list;
    return list.map(function (id) { return mid(map, id); });
  }
  function sideKeyed(obj) {
    if (!obj) return obj;
    return { home: obj.A, away: obj.B };
  }

  function cloneTeam(t, sd, map) {
    var out = {}, k;
    if (t) for (k in t) if (hasOwn(t, k)) out[k] = t[k];
    out.side = sd;
    out.playerIds = ((t && t.playerIds) || []).map(function (id) { return mid(map, id); });
    return out;
  }

  /** 每事件建议动画时长（1x 速度，ms）。POSSESSION_START 归 0，回合内 tick 单调不减 */
  var EVT_DUR = {
    POSSESSION_START: 400, CLEAR_BALL: 600, CLEAR_STOLEN: 600, PASS: 500,
    MOVE: 700, SHOT_ATTEMPT: 600, SHOT_MADE: 500, SHOT_MISS: 400,
    REBOUND: 600, BLOCK: 400, TURNOVER: 400, STEAL: 400,
    MATCH_POINT: 800, GAME_OVER: 1200
  };

  function clone(o) {
    if (BHB.util && BHB.util.clone) return BHB.util.clone(o);
    return JSON.parse(JSON.stringify(o));
  }

  /* ================================================================== *
   * 站位快照（半场单筐 4v4）
   *
   * 关键前提：这是**半场斗牛**，两队共用同一个篮筐。所以不存在「两队各占一
   * 半场地」的镜像阵型——进攻方在弧顶/两翼/底角散开，防守方在「人—筐」连线
   * 上贴防，双方都在篮筐这一侧。
   *
   * 布局随 possIndex + 回合内阶段确定性轮换：同一回合内稳定（不抖），回合之间
   * 和攻防阶段之间变化（画面不静止）。纯函数、不消耗 RNG，重放逐帧一致。
   * ================================================================== */

  /** 场地尺寸/篮筐懒取：05-constants 缺席时退回 court-constants.md 的基准值 */
  function courtW() { return (BHB.C && BHB.C.COURT && BHB.C.COURT.W) || 15; }
  function courtD() { return (BHB.C && BHB.C.COURT && BHB.C.COURT.D) || 14; }
  function rimPt() {
    var r = BHB.C && BHB.C.COURT && BHB.C.COURT.RIM;
    return { x: (r && typeof r.x === 'number') ? r.x : 7.5, y: (r && typeof r.y === 'number') ? r.y : 1.575 };
  }

  /** 进攻落位池（court-constants.md §4）。步长 3 与池长 10 互质 → 任取 4 个必不重复 */
  var OFF_SPOTS = [
    { x: 7.50, y: 8.20 },   // 弧顶
    { x: 2.70, y: 6.60 },   // 左翼
    { x: 12.30, y: 6.60 },  // 右翼
    { x: 1.50, y: 2.30 },   // 左底角
    { x: 13.50, y: 2.30 },  // 右底角
    { x: 5.10, y: 5.30 },   // 左肘区
    { x: 9.90, y: 5.30 },   // 右肘区
    { x: 5.40, y: 2.50 },   // 左低位
    { x: 9.60, y: 2.50 },   // 右低位
    { x: 7.50, y: 3.60 }    // 篮下策应
  ];

  /** 回合内阶段：0 组织 → 1 传导 → 2 出手 → 3 篮板。阶段越靠后，进攻方整体越压向篮筐 */
  var PHASE_STEP = {
    POSSESSION_START: 0, CLEAR_BALL: 0, CLEAR_STOLEN: 0,
    PASS: 1, MOVE: 1, TURNOVER: 1, STEAL: 1,
    SHOT_ATTEMPT: 2, SHOT_MADE: 2, SHOT_MISS: 2, BLOCK: 2,
    REBOUND: 3, MATCH_POINT: 3, GAME_OVER: 3
  };

  function r2(v) { return Math.round(v * 100) / 100; }

  function mkPos(id, x, y) {
    return {
      playerId: id || null,
      x: r2(clamp(x, 0, courtW())),
      y: r2(clamp(y, 0, courtD())),
      hasBall: false
    };
  }

  /**
   * 生成一帧 4v4 站位。
   * @param {{home:string[],away:string[]}} roster 场上 4 人（已 remap 的 id）
   * @param {string} offSide 'home'|'away' —— 本回合进攻方
   * @param {number} possIdx 回合序号
   * @param {number} phase   0..3 回合内阶段
   */
  function buildPositions(roster, offSide, possIdx, phase) {
    var defSide = (offSide === 'away') ? 'home' : 'away';
    var rim = rimPt();
    var n = OFF_SPOTS.length;
    var pi = possIdx | 0, ph = phase | 0;
    var rot = ((pi * 3 + ph) % n + n) % n;
    var pull = 0.08 + 0.07 * ph;                        // 进攻方向篮筐收拢的比例
    var tight = 0.20 + 0.06 * (((pi + ph) % 3 + 3) % 3); // 防守贴身度，逐回合轮换
    var out = { home: [], away: [] };                    // 键序固定，保证快照可 JSON 比对
    // 按 roster 实际人数生成位置（替代硬编 4）：2v2=2 / 4v4=4；同时受 OFF_SPOTS 容量保护
    var nPos = Math.min(OFF_SPOTS.length, roster[offSide].length, roster[defSide].length);
    for (var i = 0; i < nPos; i++) {
      var s = OFF_SPOTS[(rot + i * 3) % n];
      var ox = s.x + (rim.x - s.x) * pull;
      var oy = s.y + (rim.y - s.y) * pull;
      out[offSide].push(mkPos(roster[offSide][i], ox, oy));
      // 防守人站在「人—筐」连线上偏筐一侧：凸组合，天然不出界
      out[defSide].push(mkPos(roster[defSide][i], ox + (rim.x - ox) * tight, oy + (rim.y - oy) * tight));
    }
    return out;
  }

  /**
   * 标记持球人，保证**每个事件恰好 1 个 hasBall**。
   * 按 id 命中优先；命中不了（换人后持球人不在首发 4 人里、或事件本身无 actor）
   * 兜底给进攻方首位——动画层任何时候都得有球可画。
   * @returns 持球人的 position 对象（供 ballPos 复用）
   */
  function setBall(positions, holderId, fallbackSide) {
    var sides = ['home', 'away'], i, j, arr;
    if (holderId) {
      for (i = 0; i < sides.length; i++) {
        arr = positions[sides[i]];
        for (j = 0; j < arr.length; j++) {
          if (arr[j].playerId === holderId) { arr[j].hasBall = true; return arr[j]; }
        }
      }
    }
    var fb = positions[fallbackSide] || positions.home;
    if (fb && fb.length) { fb[0].hasBall = true; return fb[0]; }
    return null;
  }

  function findPos(positions, id) {
    if (!id) return null;
    var sides = ['home', 'away'], i, j, arr;
    for (i = 0; i < sides.length; i++) {
      arr = positions[sides[i]];
      for (j = 0; j < arr.length; j++) if (arr[j].playerId === id) return arr[j];
    }
    return null;
  }

  function xy(p) { return p ? { x: p.x, y: p.y } : null; }

  /**
   * 球的位置：投篮/封盖飞向篮筐，传球落到接球人，其余跟着持球人走。
   * 只有 GAME_OVER 没有球（契约 §2.1 对该事件豁免 ballPos）。
   */
  function ballPosOf(positions, type, e, holderPos) {
    if (type === 'GAME_OVER') return null;
    if (type === 'SHOT_ATTEMPT' || type === 'SHOT_MADE' || type === 'SHOT_MISS' || type === 'BLOCK') {
      return rimPt();
    }
    if (type === 'PASS') {
      var t = findPos(positions, e.targetId);
      if (t) return xy(t);
    }
    return xy(holderPos);
  }

  /**
   * 事件特效（契约顶层 fx:[]，**不进 payload**）。
   * kind 取 72-fx.js 能直接渲染的类型（flash=扩散圆环 / 其余按 text 画），
   * effect 保留语义名供后续消费方区分；两者并存，渲染层与逻辑层各取所需。
   * SHOT_ATTEMPT 故意留空：75-animation-controller 已自行 spawn 一次 flash，不重复叠加。
   */
  function fxOf(type) {
    var rim = rimPt();
    function at(effect, color, life) {
      return { kind: 'flash', effect: effect, x: rim.x, y: rim.y, at: { x: rim.x, y: rim.y }, color: color, life: life };
    }
    if (type === 'SHOT_MADE') return [at('made', '#4ade80', 700)];
    if (type === 'SHOT_MISS') return [at('miss', '#94a3b8', 500)];
    if (type === 'BLOCK') return [at('block', '#f87171', 600)];
    return [];
  }

  /**
   * 把单条内部事件摊平成契约 §2.1 的**顶层扁平**结构（禁止 payload 包裹）。
   * 只做改名/投影，不动任何判定或 RNG。
   */
  function normalizeEvent(ev, map, gs, ctx) {
    var p = ev.payload || {};
    var type = TYPE_MAP[ev.type];
    if (!type) throw new Error('E_EVENT_UNMAPPED: 内部事件类型 "' + ev.type + '" 未登记映射 @seq ' + ev.seq);

    var team = side(ev.team);
    var oTeam = ctx.offBy[ev.possIndex] !== undefined ? ctx.offBy[ev.possIndex] : team;
    var dTeam = oTeam === 'home' ? 'away' : 'home';
    var target = mid(map, ev.target);

    // 投篮坐标扁平化
    var zone = (p.zone === 'inside' || p.shot === 'drive' || p.shot === 'post' || p.shot === 'putback') ? 'inside' : 'outside';
    var style = (p.shot === 'drive') ? 'layup' : (p.shot === 'post' ? 'post' : (p.shot === 'putback' ? 'putback' : (p.shot === 'outside' || p.shot === 'mid' ? 'catchShoot' : null)));
    if (style === 'layup' || style === 'post' || style === 'putback') zone = 'inside';  // §2.1 约束

    var pts = (p.points !== undefined) ? p.points : 0;
    // ⚠ 必须比对**内部**事件名 ev.type（SHOOT_MADE，双 O），不是映射后的契约名
    //   type（SHOT_MADE，单 O）。两者只差一个字母，写错就是静默的 success=null。
    var success = null;
    if (ev.type === 'SHOOT_MADE') success = true;
    else if (ev.type === 'SHOOT_MISS') success = false;

    var isMP = (ev.type === 'MATCH_POINT') ? true : (team !== null && ctx.score[team] === (gs && gs.targetScore ? gs.targetScore : 6) - 1);
    var isClutch = (ctx.score.home === (gs && gs.targetScore ? gs.targetScore : 6) - 1) && (ctx.score.away === (gs && gs.targetScore ? gs.targetScore : 6) - 1);

    // —— 持球人推进：绝大多数事件的 actor 就是当前控球者 ——
    //   PASS 结束时球已在接球人手上；BLOCK 的 actor 是防守人（球是死的，仍算在出手人身上）；
    //   MATCH_POINT / GAME_END 没有 actor，沿用上一手。
    var actorId = mid(map, ev.actor);
    if (ev.type === 'PASS' && target) ctx.holder = target;
    else if (actorId && ev.type !== 'BLOCK') ctx.holder = actorId;

    var layoutSide = oTeam || team || 'home';
    var phase = (PHASE_STEP[type] !== undefined) ? PHASE_STEP[type] : 1;
    var positions = buildPositions(ctx.roster, layoutSide, ev.possIndex | 0, phase);
    var holderPos = setBall(positions, ctx.holder, layoutSide);

    var e = {
      id: 'e-' + ctx.gi,
      type: type,
      possessionId: 'p-' + (ev.possIndex || (gs ? gs.possessionCount : 0)),
      possIndex: ev.possIndex,
      seq: ctx.seq,
      tick: ctx.tick,
      duration: EVT_DUR[type] || 400,
      offenseSide: oTeam,
      actorSide: team,
      actorId: actorId,
      targetId: target,
      defenderId: null,
      assistBy: null,
      shotZone: zone,
      shotStyle: style,
      success: success,
      points: pts,
      scoreAfter: { home: ctx.score.home, away: ctx.score.away },
      reboundType: REBOUND_TYPE[ev.type] || null,
      turnoverType: null,
      foulType: null,
      isMatchPoint: isMP,
      isClutch: isClutch,
      secondChance: 0,
      positions: positions,
      ballPos: null,
      ballFrom: null,
      fx: fxOf(type),
      debug: { p: (typeof p.prob === 'number') ? p.prob : null, roll: null, breakdown: null },
      commentaryKey: null,
      commentaryText: null,
      commentaryLevel: null
    };

    // 事件专属字段
    if (ev.type === 'POSSESSION_START') {
      e.subs = normalizeSubs(p.subs, map);
    }
    if (type === 'GAME_OVER') {
      e.winner = side(p.winner);
      e.score = { home: ctx.score.home, away: ctx.score.away };
      e.possessions = (gs ? gs.possessionCount : 0);
      e.abnormal = !!p.abnormal;
    }
    if (ev.type === 'TURNOVER') e.turnoverType = (p.cause === 'steal') ? 'steal' : 'badPass';
    if (type === 'CLEAR_STOLEN') e.turnoverType = 'clearFail';
    // P-REQ5：FOUL 携带犯规类型（防守/进攻），供 88-view-match say() 与弹幕区分
    if (ev.type === 'FOUL') e.foulType = (p.foulType === 'offensive') ? 'offensive' : 'defensive';
    // 2v2 1+1 罚球：命中与第几球标记落到契约事件，供 88-view-match say()/consumeEvent()/rebuildLiveStats() 消费
    if (ev.type === 'FREE_THROW') { e.made = !!(p && p.made); e.attempt = (p && p.attempt); }

    // P-REQ3：受伤 / 随机事件专属字段（供 88-view-match.js say() 与弹幕消费）
    if (ev.type === 'INJURY') {
      e.injurySeverity = (p.severity !== undefined) ? p.severity : null;
      e.injuryType = p.injuryType || null;
      e.injuryCause = p.cause || null;
    }
    if (ev.type === 'EVENT') {
      e.eventId = p.eventId || null;
      e.eventName = p.eventName || null;
      e.eventEffect = p.effect || null;
    }

    // 球轨迹：ballFrom = 上一事件的落点，动画层据此做插值
    e.ballPos = ballPosOf(positions, type, e, holderPos);
    e.ballFrom = ctx.prevBallPos;

    // 解说：防御式调用 58-commentary.js（未就位时整体为 null，不阻塞）。
    // 优先 playByPlay（含 PASS/MOVE/POSSESSION_START 这类过程句，保证每条事件都有文字），
    // 老版本只有 forEvent 时自动退回，行为不变。
    var say = BHB.Commentary && (BHB.Commentary.playByPlay || BHB.Commentary.forEvent);
    if (say) {
      try {
        var c = say(e, {
          score: ctx.score,
          targetScore: gs ? gs.targetScore : 6,
          names: ctx.names,
          teamNames: ctx.teamNames
        });
        if (c) {
          e.commentaryKey = c.key || null;
          e.commentaryText = c.text || null;
          e.commentaryLevel = c.level || null;
        }
      } catch (err) { /* 解说层异常不得污染引擎产物 */ }
    }

    ctx.gi++;
    ctx.seq++;
    ctx.tick += e.duration;
    ctx.prevBallPos = e.ballPos;
    return e;
  }

  function normalizeSubs(subs, map) {
    if (!Array.isArray(subs)) return subs;
    return subs.map(function (s) {
      return {
        side: side(s.side), out: mid(map, s.out), 'in': mid(map, s['in']),
        outFatigue: s.outFatigue, inFatigue: s.inFatigue,
        possIndex: s.possIndex, manual: !!s.manual
      };
    });
  }

  function normalizeState(gs, map) {
    gs.score = { home: gs.score.A, away: gs.score.B };
    gs.winner = side(gs.winner);
    gs.possession = side(gs.possession);
    if (gs.streak) gs.streak = { team: side(gs.streak.team), count: gs.streak.count };
    gs.ballHolder = mid(map, gs.ballHolder);
    gs.phase = PHASE_MAP[gs.phase] || gs.phase;
    // 输入的 Team 对象是调用方（批量模拟时甚至是跨局共享）的引用，必须克隆后再改写
    gs.teams = [cloneTeam(gs.teams[0], 'home', map), cloneTeam(gs.teams[1], 'away', map)];
    if (map) gs.fatigue = remapKeys(gs.fatigue, map);
    if (map && gs.rage) gs.rage = remapKeys(gs.rage, map);   // P2-6

    // 内部结构同步改名，保证 rotation.lineup / stats.teamBox 等 helper 用 home/away 也能读通
    gs._onCourt = { home: remapList(gs._onCourt.A, map), away: remapList(gs._onCourt.B, map) };
    gs._bench   = { home: remapList(gs._bench.A, map),   away: remapList(gs._bench.B, map) };
    gs._tactics = sideKeyed(gs._tactics);
    gs._recent = sideKeyed(gs._recent);
    gs._mpAnnounced = sideKeyed(gs._mpAnnounced);
    if (map) {
      var pm = {}, k;
      for (k in gs._players) {
        if (!hasOwn(gs._players, k)) continue;
        var src = gs._players[k], nid = mid(map, k);
        if (nid === k) { pm[k] = src; continue; }
        var cp = {}, kk;                       // 克隆：球员对象是调用方共享的，禁止就地改 id
        for (kk in src) if (hasOwn(src, kk)) cp[kk] = src[kk];
        cp.id = nid;
        pm[nid] = cp;
      }
      gs._players = pm;
    }
    gs._subLog = (gs._subLog || []).map(function (s) {
      return {
        side: side(s.side), out: mid(map, s.out), 'in': mid(map, s['in']),
        outFatigue: s.outFatigue, inFatigue: s.inFatigue,
        possIndex: s.possIndex, manual: !!s.manual
      };
    });
    return gs;
  }

  /**
   * 场上 4 人名单（remap 后）。此刻 gs._onCourt 仍是内部 A/B 键且是**终局**阵容，
   * 不能用；这里读花名册前 4 人，保证整局身份稳定（动画里球员不会凭空换人）。
   * 已知局限：带替补轮换的对局，中途上场的替补不会出现在快照里 —— 见回传备注。
   */
  function buildRoster(gs, map) {
    var t = (gs && gs.teams) || [];
    var out = { home: [], away: [] };
    ['home', 'away'].forEach(function (sd, i) {
      var ids = (t[i] && t[i].playerIds) || [];
      // 按 roster 实际人数生成（替代硬编 4）：2v2=2 / 4v4=4；mid 失败时退化占位 id 防止 undefined
      for (var j = 0; j < ids.length; j++) out[sd].push(mid(map, ids[j]) || (sd + '_p' + j));
    });
    return out;
  }

  /** 解说用球员名索引：remap 后的 id → name */
  function nameIndex(gs, map) {
    var names = {}, k;
    var src = (gs && gs._players) || {};
    for (k in src) {
      if (!hasOwn(src, k)) continue;
      var p = src[k];
      if (p && p.name) names[mid(map, k)] = p.name;
    }
    return names;
  }

  /** 解说用队名索引 */
  function teamNameIndex(gs) {
    var t = (gs && gs.teams) || [];
    return {
      home: (t[0] && t[0].name) || null,
      away: (t[1] && t[1].name) || null
    };
  }

  function normalizeEvents(events, map, gs) {
    if (!events) return events;
    var i, e;

    // 先建「回合 → 进攻方」索引：清球类事件排在 POSSESSION_START 之前，不能就地推断
    var offBy = {};
    for (i = 0; i < events.length; i++) {
      e = events[i];
      if (e.type === 'POSSESSION_START') offBy[e.possIndex] = side(e.team);
    }

    var out = [], score = { home: 0, away: 0 };
    var ctx = {
      offBy: offBy, score: score, seq: 0, gi: 0, tick: 0,
      roster: buildRoster(gs, map),      // 场上 4v4 名单，站位与持球判定都基于它
      holder: null,                      // 逐事件推进的持球人（remap 后 id）
      names: nameIndex(gs, map),         // 解说用：球员 id → 姓名
      teamNames: teamNameIndex(gs),
      prevBallPos: null
    };
    for (i = 0; i < events.length; i++) {
      e = events[i];

      if (DROP_TYPES[e.type]) {
        // 丢弃前顺手对拍：推导比分必须与引擎内部记分一致，不一致说明归一化漏了口子
        if (e.type === 'SCORE_UPDATE') {
          var pa = e.payload || {};
          if (pa.A !== undefined && (pa.A !== score.home || pa.B !== score.away)) {
            throw new Error('E_SCORE_DRIFT: 推导 ' + score.home + '-' + score.away +
              ' vs 引擎 ' + pa.A + '-' + pa.B + ' @seq ' + e.seq);
          }
        }
        continue;
      }

      var team = side(e.team);
      var pts = (e.payload && e.payload.points) || 0;
      // 半场斗牛所有进球（含罚球）恒为有限分值；4v4 每球 1 分，2v2 用 standard 计分（内线 2 / 外线 3）
      if (e.type === 'SHOOT_MADE' && team) score[team] += pts || 1;
      else if (e.type === 'FREE_THROW' && team) score[team] += pts;   // 1+1 罚球：points 已是 1(中)/0(不中)

      var ne = normalizeEvent(e, map, gs, ctx);
      // 同步运行比分（放 ctx 里给后续事件用）
      ctx.score.home = score.home; ctx.score.away = score.away;
      out.push(ne);
    }
    return out;
  }

  function normalizeStats(st, map) {
    if (!st) return st;
    st.teams = { home: st.teams.A, away: st.teams.B };
    if (map) st.players = remapKeys(st.players, map);
    return st;
  }

  /**
   * 归一化自检：开发期捕获契约漂移，宁可抛错也不要静默放行。
   * 校验项：事件类型 ∈ BHB.C.EV、队伍字段 ∈ {home, away}、phase ∈ GAME_STATE、points ∈ {0,1}。
   */
  function assertNormalized(state, events) {
    var GS = (BHB.C && BHB.C.GAME_STATE) || PHASE_MAP;
    if (state) {
      if (!GS[state.phase]) throw new Error('E_STATE_PHASE: "' + state.phase + '" 不在 GAME_STATE 枚举内');
      if (state.winner !== null && state.winner !== 'home' && state.winner !== 'away') {
        throw new Error('E_STATE_SIDE: winner="' + state.winner + '"');
      }
      if (!state.score || state.score.home === undefined || state.score.away === undefined) {
        throw new Error('E_STATE_SCORE: score 必须是 {home, away}');
      }
    }
    if (!events) return;
    var allowed = evSet();
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      if (!allowed[e.type]) {
        throw new Error('E_EVENT_TYPE: "' + e.type + '" 不在 BHB.C.EV 内 @seq ' + e.seq);
      }
      // 契约形态下事件不再有 team 字段（消费方改用 offenseSide/actorSide）。
      // 唯一允许 actorSide=null 的情况：护栏强制终局且双方同分（GAME_OVER，无 actor）
      if (e.actorSide !== null && e.actorSide !== 'home' && e.actorSide !== 'away') {
        throw new Error('E_EVENT_SIDE: actorSide="' + e.actorSide + '" @' + e.type + ' seq ' + e.seq);
      }
      // GAME_OVER（含双方同分的护栏强制终局）允许 offenseSide=null：终局无进攻方
      var _offOk = (e.offenseSide === 'home' || e.offenseSide === 'away') ||
                   (e.type === 'GAME_OVER' && e.offenseSide === null);
      if (!_offOk) {
        throw new Error('E_EVENT_SIDE: offenseSide="' + e.offenseSide + '" @' + e.type + ' seq ' + e.seq);
      }
      var pts = e.points;
      // 4v4 每球 1 分；2v2 用 standard 计分（内线 2 / 外线 3）；罚球恒 1。放宽为 {0,1,2,3} 不影响 4v4。
      if (pts !== undefined && pts !== null && pts !== 0 && pts !== 1 && pts !== 2 && pts !== 3) {
        throw new Error('E_EVENT_POINTS: points=' + pts + ' —— 半场斗牛进球分值须为 0/1/2/3 @seq ' + e.seq);
      }
    }
  }

  /**
   * 把一局的产物整体翻译成契约形态。幂等：重复调用直接返回。
   * @returns {{state:object, events:Array|null, stats:object|null}}
   */
  function normalize(state, events, stats, opts) {
    if (state && state._normalized) return { state: state, events: events, stats: stats };
    var map = state ? buildIdMap(state) : null;
    var ne = normalizeEvents(events, map, state);
    var ns = normalizeStats(stats, map);
    if (state) { normalizeState(state, map); state._normalized = true; }
    if (!(opts && opts.assert === false)) assertNormalized(state, ne);
    return { state: state, events: ne, stats: ns };
  }

  /**
   * 一次性跑完整场。
   * 默认输出**契约形态**（home/away + BHB.C.EV + GAME_STATE）。
   * 传 normalize:false 得到引擎内部形态（A/B + 内部事件名）——仅 62-balance.js 批量蒙卡使用。
   * @returns {{state:object, events:Array|null, stats:object|null}}
   */
  function simulate(opts) {
    opts = opts || {};
    var gs = create(opts);
    var events = runToEnd(gs, opts.collectEvents === false ? false : true);
    if (opts.normalize === false) return { state: gs, events: events, stats: gs.stats };
    return normalize(gs, events, gs.stats, opts);
  }

  /** 剥离内部字段，得到可 JSON 化的存档对象 */
  function serialize(gs) {
    var out = {};
    Object.keys(gs).forEach(function (k) {
      if (k.charAt(0) !== '_') out[k] = gs[k];
    });
    return out;
  }

  var Engine = {
    create: create,
    step: step,
    runToEnd: runToEnd,
    simulate: simulate,
    serialize: serialize,
    // —— 归一化（step() 流式消费方可自行调用，逐回合翻译） ——
    normalize: normalize,
    normalizeEvents: normalizeEvents,
    assertNormalized: assertNormalized,
    side: side,
    TYPE_MAP: TYPE_MAP,
    PHASE_MAP: PHASE_MAP,
    DROP_TYPES: DROP_TYPES,
    OTHER: OTHER
  };

  BHB.engine = Engine;
  if (BHB.register) BHB.register('GameEngine', ['C', 'RNG', 'Tactics', 'Fatigue', 'Prob'], null, Engine);
})(window.BHB = window.BHB || {});
