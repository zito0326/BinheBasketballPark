/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 58-commentary.js =====
 * 解说文本层 BHB.Commentary。把 GameEvent 翻译成中文解说行。
 * 纯函数、零 DOM、零 Math.random。
 *
 * 唯一对外 API：
 *   BHB.Commentary.forEvent(ev, ctx) -> { key, text, level } | null
 *
 * 世界观约束（半场 4V4 单筐 · 目标分制）：
 *   - 每次进球恒 +1 分，先到 targetScore 者胜；make-it-take-it 保有球权。
 *   - 攻防转换靠「清球」（CLEAR_BALL / CLEAR_STOLEN）退到弧顶外重新组织。
 *   - 无三分/两分之分、无罚球、无加时、无节次、无上下半场、无进攻时限、无跳球。
 *     以上词汇在本文件所有文案中均不得出现（58 自测脚本会 grep 兜底）。
 *
 * 确定性：变体选择走 strHash + ev.seq/possIndex/actorId 的纯哈希，
 *   同一场比赛重放两次，解说逐字一致（全链路可复现是硬要求）。
 *
 * 健壮性：forEvent 整体包 try/catch，任何字段缺失静默兜底，
 *   **在任何输入下都不抛异常**（引擎在事件循环里逐条调用，一次抛错整场作废）。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C || {};
  var EV = C.EV || {};

  /** 取事件类型常量，C 未就位时回落到同名字面量（EV 的键与值本就相同） */
  function T(name) { return EV[name] || name; }

  /* ============================================================
   * 1. 确定性变体选择
   * ========================================================== */

  /** djb2 变体字符串哈希，返回 uint32 */
  function strHash(s) {
    if (typeof s !== 'string' || !s.length) return 0;
    var h = 5381;
    for (var i = 0; i < s.length; i++) {
      h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return h >>> 0;
  }

  /**
   * 从变体池里确定性地挑一条。禁用 Math.random。
   * @param {string[]} arr 变体池
   * @param {object} ev    事件（seq / possIndex / actorId 参与哈希）
   * @param {string} salt  盐（传池 key），让同一事件的不同池去相关
   */
  function pick(arr, ev, salt) {
    if (!arr || !arr.length) return '';
    var h = ((ev && ev.seq) | 0) * 2654435761
          + ((ev && ev.possIndex) | 0) * 40503
          + strHash(ev && ev.actorId)
          + strHash(salt) * 97;
    h = h >>> 0;
    return arr[h % arr.length] || '';
  }

  /* ============================================================
   * 2. 文案池（每 key 4-5 条变体）
   * ========================================================== */

  var POOLS = {

    /* ---- 开局 / 争球权 ---- */
    game_start: [
      '开打！{team}对上{oppTeam}，先到{target}分的赢。',
      '半场斗牛，{target}分制，{team}先拿球权。',
      '球场规矩：进球归你接着打。{team}对{oppTeam}，开始！',
      '今天这场{team}打{oppTeam}，目标{target}分，走起。',
      '双方站好位，{target}分见分晓，开打！'
    ],
    check_ball: [
      '{player}在弧顶把球递出去，check完毕，可以打了。',
      '弧顶check球，{team}这一攻开始。',
      '{player}举手示意，对面把球拍回来——check好了。',
      '球在弧顶交接完毕，{team}发起进攻。'
    ],

    /* ---- 出手（未定结果）---- */
    shot_attempt_outside: [
      '{player}在外线举起来了……',
      '{player}弧顶外一步，起手！',
      '{player}接球就撒手，外线出手——',
      '{player}晃开半步，外线拔了。'
    ],
    shot_attempt_inside: [
      '{player}一步杀进篮下，起来了！',
      '{player}内线要到位，转身就上——',
      '{player}顶开{defender}，篮下强起。',
      '{player}切进去了，篮下出手——'
    ],

    /* ---- 命中 ---- */
    shot_made_outside: [
      '{player}外线出手，唰！空心进。',
      '{player}站着不动就投——进了，这手感烫。',
      '{defender}退了半步，{player}立刻起手，外线命中！',
      '{player}一步后撤远投，进了！',
      '{player}这球没打板没打框，纯的。'
    ],
    shot_made_inside: [
      '{player}篮下把球放进去了！',
      '{player}顶着{defender}强起，进了！',
      '{player}一个变向杀进内线，上篮命中。',
      '{player}内线转身小勾手，进！',
      '{player}在篮下把球摁了进去，干净。'
    ],
    shot_made_outside_assist: [
      '{assist}分球出来，{player}外线接球就投——进了！',
      '{assist}吸引包夹后甩给{player}，空位命中！',
      '{assist}一次漂亮的转移球，{player}外线接住撒手，进。',
      '{assist}传到底角，{player}起手，唰！'
    ],
    shot_made_inside_assist: [
      '{assist}一记穿针传球，{player}篮下轻松放进！',
      '{assist}低位喂球，{player}转身就进。',
      '挡拆顺下，{assist}及时给球，{player}上篮得手。',
      '{assist}突破分球，{player}底线切入放篮命中。'
    ],
    shot_made_second_chance: [
      '{player}二次进攻补进去了！球还是{team}的。',
      '第一下没进，但{player}人没走，二次进攻得手！',
      '篮下混战，{player}把这个二次进攻的球补进了。',
      '前场篮板换来的二次进攻，{player}命中！'
    ],
    shot_made_clutch: [
      '{player}顶着防守出手——进了！这球太关键！',
      '关键时刻，{player}站出来了，球进！',
      '所有人都知道球要给{player}，他还是投进了！',
      '{player}这心脏够大，这种球都敢投，还进了！',
      '{defender}贴得死死的，{player}照样把球放进去了！'
    ],
    shot_made_matchpoint: [
      '赛点上这球也进！{player}太顶了！',
      '{player}在赛点球上没手软，进了！',
      '顶着赛点的压力，{player}把球投进去了！',
      '赛点球！{player}这一投把{oppTeam}的希望摁下去了！'
    ],
    shot_made_winner: [
      '进了！！{player}把{team}送到{target}分，赢球留场！',
      '收工球！{player}这一记打完，{team}赢了！',
      '制胜一球！{score}，{player}今天是英雄！',
      '球出手——中！{team}达到{target}分，打完收工！',
      '{player}把比赛收了！全场都炸了！'
    ],

    /* ---- 不中 ---- */
    shot_miss_outside: [
      '{player}外线出手——铁了，前框弹出来。',
      '{player}这球短了，砸在框上。',
      '{defender}贴脸干扰，{player}这记远投打铁。',
      '球在框上转了两圈，还是掉出来了。',
      '{player}外线不中，摇了摇手腕。'
    ],
    shot_miss_inside: [
      '{player}篮下这球放得太急，滑出来了。',
      '{player}强起上篮，被{defender}干扰到，不进。',
      '上篮打板角度不对，{player}弹框而出。',
      '{player}内线硬吃失败，球撞在框沿上。',
      '{player}篮下打铁，可惜了。'
    ],
    shot_miss_second_chance: [
      '二次进攻的机会，{player}没把握住。',
      '{player}这记二次进攻太仓促，砸框而出。',
      '前场篮板白抢了，{player}二次进攻没进。',
      '{player}二次进攻打铁，实在可惜。'
    ],
    shot_miss_clutch: [
      '{player}关键时刻这一投偏了！',
      '这球没进！{player}双手抱头。',
      '压力上来了，{player}出手明显变形，铁。',
      '差一点点！球在框上转一圈掉出来了！'
    ],
    shot_miss_matchpoint: [
      '赛点球没进！{team}痛失好局，还得接着打。',
      '赛点就差这一个，{player}没把握住，比赛继续。',
      '{player}赛点这一投弹框而出，{oppTeam}缓过一口气。',
      '赛点投失！{oppTeam}看到了翻盘的火光。'
    ],

    /* ---- 助攻 ---- */
    assist: [
      '{player}这一传很到位，助攻到手。',
      '好球！{player}把球喂到了最舒服的位置。',
      '{player}送出助攻，这球看得很准。',
      '{player}一眼就找到了空位，助攻。'
    ],

    /* ---- 篮板 ---- */
    rebound_off: [
      '{player}冲进去把前场篮板抢下来了！还有一次机会！',
      '球弹出来，{player}眼疾手快，前场篮板！',
      '{player}这份积极性太值了，抢到前场篮板。',
      '前场篮板！{team}的球权续上了。',
      '{player}在篮下把前场篮板拼下来了，全靠意志。'
    ],
    rebound_def: [
      '{player}卡住位置，稳稳摘下后场篮板。',
      '后场篮板被{player}单手摘了下来。',
      '{player}在人堆里抢下后场篮板，该清球了。',
      '球弹到外面，{player}捡起这个后场篮板，{team}拿到球权。',
      '{player}保护住后场篮板，{team}可以打了。'
    ],

    /* ---- 抢断 ---- */
    steal: [
      '{player}突然伸手，把球捅走了！',
      '抢断！{player}预判了传球路线！',
      '{player}手真快，对面都不知道球怎么没的。',
      '一次贴身逼抢，{player}断球得手！',
      '{player}从背后偷走了这个球！'
    ],
    steal_clutch: [
      '关键抢断！{player}这一下可能就是胜负手！',
      '{player}赌了一把，赌对了！关键断球！',
      '这个时候被断球太致命了！{player}抢断成功！',
      '{player}关键时刻断掉了这条传球线！'
    ],

    /* ---- 盖帽 ---- */
    block: [
      '{player}大帽！把球扇出去了！',
      '盖帽！{player}一巴掌把这球送回去了。',
      '{player}从后面追上来把球拍下！',
      '篮下是{player}的地盘，这球被拒绝！',
      '{player}这个封盖时机太准了，干净利落。'
    ],
    block_clutch: [
      '关键封盖！{player}这球太神了！',
      '{player}追身大帽，把胜利拍在手里！',
      '这种时候还能盖出来，{player}太强了！',
      '{player}一记大帽，把对面的希望摁灭了！'
    ],

    /* ---- 失误 ---- */
    turnover: [
      '{player}传球出界了，这球有点想当然。',
      '{player}走步，球权交出去。',
      '传球脱手，{player}这球送给对面了。',
      '{player}接球没拿稳，球滚出界。',
      '{player}被逼到边线，自己把球带出去了。'
    ],
    turnover_clutch: [
      '致命失误！{player}这个时候把球丢了！',
      '{player}关键球失误，{team}必须在防守端顶住！',
      '这个时候丢球，{player}要被队友念叨很久了。',
      '球权丢了！{oppTeam}拿到了绝佳机会！'
    ],

    /* ---- 犯规（自己喊，球权不变）---- */
    foul: [
      '{player}这下手大了，犯规，球权还是进攻方的。',
      '有身体接触，{player}犯规，重新开球。',
      '{player}拉了一把，自己报了犯规，球权不变。',
      '球场规矩，谁犯规谁自己喊。{player}认了。'
    ],

    /* ---- 清球（4V4 半场特有）---- */
    clear_ball: [
      '{player}把球带出弧顶，清球完成，{team}可以打了。',
      '清球成功！{team}拿到进攻权。',
      '{player}退到弧顶外，球清干净了。',
      '球场规矩，防守方拿球得先清出去。{team}清完了。',
      '{player}控住球清出弧顶，{team}这一攻开始。'
    ],
    clear_stolen: [
      '清球被断了！{player}一把把球抢了回去！',
      '清球刚要出去，球就被{player}掏了！球权回来。',
      '清球没清利索，{player}下手太狠，球又回去了。',
      '清球带出弧顶的路上被断，这波防守白忙活。',
      '{player}赌了一把，清球路上把球断回来了！'
    ],

    /* ---- 赛点 / 终局 ---- */
    match_point: [
      '赛点！{team}还差一个就到{target}分了。',
      '{team}站上赛点，差一球收工。',
      '再进一个就完事——{team}到赛点了。',
      '赛点压力给到{oppTeam}，{team}只差一球。',
      '赛点！{team}距离{target}分只差一个球，全场屏住呼吸。'
    ],
    game_over: [
      '打完收工！{team}以{score}赢下这场，赢球留场！',
      '终局！{score}，{team}先到{target}分。',
      '比赛结束，{team}{score}拿下{oppTeam}。',
      '收工！{score}，{team}赢了，{oppTeam}下场歇着。',
      '{team}摸到{target}分，{score}，这场是他们的。'
    ],

    /* ---- 换人（可选）---- */
    sub: [
      '{team}换人，{player}上场。',
      '{player}上来顶一下，换换活力。',
      '{team}调整阵容，{player}登场。',
      '{player}上场，队友下去喝口水。'
    ],

    /* ---- 过程句（仅 playByPlay 使用，forEvent 不路由）----
     * 组织/传导/突破这类事件不值得解说员喊，但契约要求每条 GameEvent 都带文字，
     * 所以单独备一套平铺直叙的池子，语气刻意压低，不跟上面的高光文案抢戏。 */
    possession_start: [
      '{team}这一攻开始，{player}控着球。',
      '{player}持球组织，队友拉开要位。',
      '{team}拿到球权，{player}在弧顶招呼。',
      '{player}压住速度，{team}摆开阵型。'
    ],
    pass: [
      '{player}把球转移出去。',
      '{player}一记传球，找到了空位队友。',
      '{player}分球，球在外围转起来了。',
      '{player}把球倒出去，重新找机会。'
    ],
    move: [
      '{player}持球突破，杀进内线。',
      '{player}一个变向，直接往篮下切。',
      '{player}压低重心，硬冲了进去。',
      '{player}晃开防守人，切进禁区。'
    ]
  };

  /* ============================================================
   * 3. 占位符填充与兜底取值
   * ========================================================== */

  var SIDE_FALLBACK = { home: '主队', away: '客队' };

  /** 球员名：ctx.names 优先 → actorId 原样 → '球员' */
  function nameOf(id, ctx, fallback) {
    var names = (ctx && ctx.names) || null;
    if (names && typeof id === 'string' && typeof names[id] === 'string' && names[id]) {
      return names[id];
    }
    if (typeof id === 'string' && id) return id;
    return fallback || '球员';
  }

  /** 队名：ctx.teamNames 优先 → 主队/客队 */
  function teamOf(side, ctx) {
    var tn = (ctx && ctx.teamNames) || null;
    if (tn && typeof side === 'string' && typeof tn[side] === 'string' && tn[side]) {
      return tn[side];
    }
    return SIDE_FALLBACK[side] || '主队';
  }

  function otherSide(side) { return side === 'away' ? 'home' : 'away'; }

  /** 归一化 actorSide：缺失时回落 offenseSide，再回落 'home' */
  function sideOf(ev) {
    var s = ev && ev.actorSide;
    if (s === 'home' || s === 'away') return s;
    var o = ev && ev.offenseSide;
    if (o === 'home' || o === 'away') return o;
    return 'home';
  }

  /** 取比分对象，兼容 scoreAfter / score / ctx.score */
  function scoreOf(ev, ctx) {
    var s = (ev && ev.scoreAfter) || (ev && ev.score) || (ctx && ctx.score) || null;
    var h = (s && typeof s.home === 'number') ? s.home : 0;
    var a = (s && typeof s.away === 'number') ? s.away : 0;
    return { home: h, away: a };
  }

  function targetOf(ctx) {
    var t = ctx && ctx.targetScore;
    if (typeof t === 'number' && t > 0) return t;
    if (C.RULES && typeof C.RULES.targetScore === 'number') return C.RULES.targetScore;
    return 6;
  }

  /**
   * 归一化篮板类型。
   * ⚠ 契约文档写 'offensive'/'defensive'，50-game-engine.js 实际发 'offense'/'defense'。
   *   两种都必须认，否则前后场篮板全部错判。已上报 team-lead。
   */
  function isOffReb(ev) {
    var r = ev && ev.reboundType;
    if (typeof r !== 'string') return false;
    return r.indexOf('off') === 0;
  }

  /** 出手区域：显式 outside 才算外线，其余（含缺失）按篮下处理 */
  function zoneOf(ev) {
    return (ev && ev.shotZone === 'outside') ? 'outside' : 'inside';
  }

  /** secondChance 引擎实发数字 0/1，契约写 bool —— 一律按真值判断 */
  function isSecondChance(ev) { return !!(ev && ev.secondChance); }

  /** 占位符替换；未知/空占位符直接抹掉，绝不把 {xxx} 漏给玩家 */
  function fill(tpl, vars) {
    if (typeof tpl !== 'string' || !tpl) return '';
    return tpl.replace(/\{(\w+)\}/g, function (m, k) {
      var v = vars[k];
      if (v === undefined || v === null || v === '') return '';
      return String(v);
    });
  }

  /* ============================================================
   * 4. 事件 → { key, level } 路由
   * ========================================================== */

  var LV_DIVIDER = 'divider';
  var LV_BIG = 'big';
  var LV_SCORE = 'score';
  var LV_NORMAL = 'normal';

  /** 本次命中是否直接达成目标分（制胜球） */
  function isGameWinner(ev, ctx) {
    if (!ev || ev.success === false) return false;
    var sc = scoreOf(ev, ctx);
    var target = targetOf(ctx);
    var side = sideOf(ev);
    return sc[side] >= target;
  }

  function routeShotMade(ev, ctx) {
    if (isGameWinner(ev, ctx)) return { key: 'shot_made_winner', level: LV_BIG };
    if (ev.isMatchPoint) return { key: 'shot_made_matchpoint', level: LV_BIG };
    if (ev.isClutch) return { key: 'shot_made_clutch', level: LV_BIG };
    if (isSecondChance(ev)) return { key: 'shot_made_second_chance', level: LV_SCORE };
    var z = zoneOf(ev);
    if (ev.assistBy) return { key: 'shot_made_' + z + '_assist', level: LV_SCORE };
    return { key: 'shot_made_' + z, level: LV_SCORE };
  }

  function routeShotMiss(ev) {
    if (ev.isMatchPoint) return { key: 'shot_miss_matchpoint', level: LV_NORMAL };
    if (ev.isClutch) return { key: 'shot_miss_clutch', level: LV_NORMAL };
    if (isSecondChance(ev)) return { key: 'shot_miss_second_chance', level: LV_NORMAL };
    return { key: 'shot_miss_' + zoneOf(ev), level: LV_NORMAL };
  }

  function hot(ev) { return !!(ev && (ev.isClutch || ev.isMatchPoint)); }

  var ROUTE = {};
  ROUTE[T('GAME_START')] = function () { return { key: 'game_start', level: LV_DIVIDER }; };
  ROUTE[T('GAME_OVER')] = function () { return { key: 'game_over', level: LV_DIVIDER }; };
  ROUTE[T('MATCH_POINT')] = function () { return { key: 'match_point', level: LV_BIG }; };
  ROUTE[T('CHECK_BALL')] = function () { return { key: 'check_ball', level: LV_NORMAL }; };
  ROUTE[T('SHOT_ATTEMPT')] = function (ev) {
    return { key: 'shot_attempt_' + zoneOf(ev), level: LV_NORMAL };
  };
  ROUTE[T('SHOT_MADE')] = routeShotMade;
  ROUTE[T('SHOT_MISS')] = routeShotMiss;
  ROUTE[T('ASSIST')] = function () { return { key: 'assist', level: LV_NORMAL }; };
  ROUTE[T('REBOUND')] = function (ev) {
    return { key: isOffReb(ev) ? 'rebound_off' : 'rebound_def', level: LV_NORMAL };
  };
  ROUTE[T('STEAL')] = function (ev) {
    return { key: hot(ev) ? 'steal_clutch' : 'steal', level: LV_BIG };
  };
  ROUTE[T('BLOCK')] = function (ev) {
    return { key: hot(ev) ? 'block_clutch' : 'block', level: LV_BIG };
  };
  ROUTE[T('TURNOVER')] = function (ev) {
    return { key: hot(ev) ? 'turnover_clutch' : 'turnover', level: LV_NORMAL };
  };
  ROUTE[T('FOUL')] = function () { return { key: 'foul', level: LV_NORMAL }; };
  ROUTE[T('CLEAR_BALL')] = function () { return { key: 'clear_ball', level: LV_NORMAL }; };
  ROUTE[T('CLEAR_STOLEN')] = function () { return { key: 'clear_stolen', level: LV_NORMAL }; };
  ROUTE[T('SUB')] = function () { return { key: 'sub', level: LV_NORMAL }; };
  // POSSESSION_START / POSSESSION_END / PASS / MOVE 无需解说 —— 不注册即返回 null

  /* ============================================================
   * 5. 变量装配
   * ========================================================== */

  function buildVars(ev, ctx, key) {
    var side = sideOf(ev);
    var opp = otherSide(side);
    var sc = scoreOf(ev, ctx);
    var target = targetOf(ctx);

    var teamName = teamOf(side, ctx);
    var oppName = teamOf(opp, ctx);
    var scoreStr = sc.home + ':' + sc.away;

    // 终局：{team} 必须是胜方，{score} 按「胜方:负方」念，避免念反
    if (key === 'game_over') {
      var w = (ev && (ev.winner === 'home' || ev.winner === 'away'))
        ? ev.winner
        : (sc.home === sc.away ? side : (sc.home > sc.away ? 'home' : 'away'));
      teamName = teamOf(w, ctx);
      oppName = teamOf(otherSide(w), ctx);
      var hi = Math.max(sc.home, sc.away);
      var lo = Math.min(sc.home, sc.away);
      scoreStr = hi + ':' + lo;
    }

    return {
      player: nameOf(ev && ev.actorId, ctx, '球员'),
      defender: nameOf(ev && ev.defenderId, ctx, '对面'),
      assist: nameOf(ev && ev.assistBy, ctx, '队友'),
      target: target,
      team: teamName,
      oppTeam: oppName,
      score: scoreStr,
      diff: Math.abs(sc.home - sc.away)
    };
  }

  /* ============================================================
   * 6. 对外入口
   * ========================================================== */

  /**
   * 把一条 GameEvent 翻译成解说行。
   * @param {object} ev  GameEvent（扁平 schema）
   * @param {object} [ctx] { names, teamNames, targetScore, score }，可为 undefined
   * @returns {{key:string, text:string, level:string}|null} 无需解说返回 null
   */
  function forEvent(ev, ctx) {
    try {
      if (!ev || typeof ev !== 'object') return null;
      var type = ev.type;
      if (typeof type !== 'string' || !type) return null;

      var route = ROUTE[type];
      if (typeof route !== 'function') return null;

      var r = route(ev, ctx);
      if (!r || !r.key) return null;

      var pool = POOLS[r.key];
      if (!pool || !pool.length) return null;

      var text = fill(pick(pool, ev, r.key), buildVars(ev, ctx, r.key));
      if (typeof text !== 'string') text = '';
      text = text.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
      if (!text) return null;

      return { key: r.key, text: text, level: r.level || LV_NORMAL };
    } catch (err) {
      // 解说层任何异常都不得中断引擎的事件循环
      return null;
    }
  }

  /**
   * 过程句路由。**故意不并入 ROUTE**：forEvent 的语义是「值得喊出来的那几句」，
   * POSSESSION_START / PASS / MOVE 必须继续返回 null（58 自测第 [2] 节据此断言）。
   */
  var PLAIN_ROUTE = {};
  PLAIN_ROUTE[T('POSSESSION_START')] = 'possession_start';
  PLAIN_ROUTE[T('PASS')] = 'pass';
  PLAIN_ROUTE[T('MOVE')] = 'move';

  /**
   * 逐事件文字直播：先走 forEvent，它放弃（null）时再补一句过程句。
   *
   * 为什么要两个入口：契约 §2.1 要求每条 GameEvent 都带 commentaryText/Key/Level
   * （引擎归一化时逐条回填，走本入口）；而只想要高光播报的消费方（弹幕、集锦）
   * 继续用 forEvent，行为一个字都没变。
   *
   * @returns {{key:string, text:string, level:string}|null}
   */
  function playByPlay(ev, ctx) {
    try {
      var r = forEvent(ev, ctx);
      if (r) return r;
      if (!ev || typeof ev !== 'object') return null;

      var key = PLAIN_ROUTE[ev.type];
      if (!key) return null;
      var pool = POOLS[key];
      if (!pool || !pool.length) return null;

      var text = fill(pick(pool, ev, key), buildVars(ev, ctx, key));
      if (typeof text !== 'string') text = '';
      text = text.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
      if (!text) return null;

      return { key: key, text: text, level: LV_NORMAL };
    } catch (err) {
      return null;   // 与 forEvent 同样的铁律：解说层绝不向上抛
    }
  }

  var API = { forEvent: forEvent, playByPlay: playByPlay, VERSION: 1 };
  API.POOLS = POOLS;          // 只读文案池，供自测脚本做变体统计与禁用词扫描
  BHB.Commentary = API;
  BHB.register('Commentary', ['C'], null, API);
})(window.BHB = window.BHB || {});
