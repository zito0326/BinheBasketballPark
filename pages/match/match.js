/* ===== pages/match —— 比赛（移植 88-view-match.js） =====
 * 引擎一次性算完整场（ADR-002），视图用「游标 + 时间缩放」消费归一化事件流。
 * 事件流每条都带 positions / ballPos / scoreAfter，直接驱动 canvas 2D 球场。
 */
const U = require('../../utils/bhb.js');
const BHB = U.BHB;
const C = U.C;

const EVENT_MS = 640;
const SPEEDS = C.ANIM.SPEEDS || [0.5, 1, 2, 4];
const DISPLAYS = [
  { value: 'avatar', label: '头像' },
  { value: 'name', label: '名字' },
  { value: 'both', label: '头+名' }
];

/* ---------------- 半场视觉（战术板风格） ----------------
 * 参照：木地板 + 深蓝禁区 + 白色粗线条 + 圆形队员标记（队友白底深边 / 对手深底白边）。
 * 纯绘制，不参与任何数值与判罚逻辑。 */
const COURT_VIS = {
  wood: ['#F3DAB4', '#E9C99E', '#DEB684'],
  plankLight: 'rgba(255,247,232,.20)',
  plankDark: 'rgba(150,100,55,.07)',
  plankSeam: 'rgba(118,76,38,.15)',
  line: '#FFFFFF',
  lineShadow: 'rgba(70,44,22,.30)',
  paint: '#0E2A47',
  rim: '#FF7A18',
  homeFill: '#F8FBFF',
  homeRing: '#12324F',
  awayFill: '#12324F',
  awayRing: '#FFFFFF',
  homeText: '#12324F',
  awayText: '#FFFFFF'
};
const COURT_GEO = {
  BASE: 0.4, HALF: 13.6, RIM_X: 7.5, RIM_Y: 1.575,
  KEY_HW: 2.45, KEY_L: 5.8, FT_R: 1.8, R3: 6.75, CORNER_X: 6.6,
  NC_R: 1.25, BOARD_Y: 1.2, BOARD_HW: 0.9
};

/* 木地板：底色渐变 + 竖向地板缝 + 顶部灯光高光 + 四角暗角 */
function paintFloor(ctx, cw, ch) {
  const V = COURT_VIS;
  const g = ctx.createLinearGradient(0, 0, 0, ch);
  g.addColorStop(0, V.wood[0]);
  g.addColorStop(0.55, V.wood[1]);
  g.addColorStop(1, V.wood[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, cw, ch);

  const pw = Math.max(16, cw / 24);
  for (let x = 0, i = 0; x < cw; x += pw, i++) {
    ctx.fillStyle = i % 2 ? V.plankLight : V.plankDark;
    ctx.fillRect(x, 0, pw * 0.62, ch);
    ctx.fillStyle = V.plankSeam;
    ctx.fillRect(x, 0, 1, ch);
  }

  const rg = ctx.createRadialGradient(cw * 0.5, -ch * 0.2, ch * 0.1, cw * 0.5, ch * 0.45, ch * 1.25);
  rg.addColorStop(0, 'rgba(255,255,255,.20)');
  rg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, cw, ch);

  const vg = ctx.createRadialGradient(cw * 0.5, ch * 0.5, ch * 0.35, cw * 0.5, ch * 0.5, Math.max(cw, ch) * 0.78);
  vg.addColorStop(0, 'rgba(60,36,12,0)');
  vg.addColorStop(1, 'rgba(60,36,12,.20)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, cw, ch);
}

/* 白线路径：边线 / 禁区 / 罚球圈 / 三分弧与底角 / 合理冲撞区 / 罚球区标记 */
function courtLinePath(ctx, X, Y, s) {
  const G = COURT_GEO;
  const cx = X(G.RIM_X), cy = Y(G.RIM_Y);
  const ftx = X(G.RIM_X), fty = Y(G.BASE + G.KEY_L), ftr = G.FT_R * s;

  ctx.rect(X(G.BASE), Y(G.BASE), (15 - 2 * G.BASE) * s, (G.HALF - G.BASE) * s);
  ctx.rect(X(G.RIM_X - G.KEY_HW), Y(G.BASE), G.KEY_HW * 2 * s, G.KEY_L * s);

  ctx.moveTo(ftx - ftr, fty);
  ctx.arc(ftx, fty, ftr, Math.PI, Math.PI * 2);

  const cornerTop = G.RIM_Y + Math.sqrt(G.R3 * G.R3 - G.CORNER_X * G.CORNER_X);
  ctx.moveTo(X(G.RIM_X - G.CORNER_X), Y(G.BASE));
  ctx.lineTo(X(G.RIM_X - G.CORNER_X), Y(cornerTop));
  ctx.moveTo(X(G.RIM_X + G.CORNER_X), Y(G.BASE));
  ctx.lineTo(X(G.RIM_X + G.CORNER_X), Y(cornerTop));

  const ang = Math.atan2(cornerTop - G.RIM_Y, G.CORNER_X);
  ctx.moveTo(X(G.RIM_X + G.CORNER_X), Y(cornerTop));
  ctx.arc(cx, cy, G.R3 * s, ang, Math.PI - ang);

  ctx.moveTo(cx + G.NC_R * s, cy);
  ctx.arc(cx, cy, G.NC_R * s, 0, Math.PI);

  [2.1, 3.0, 3.9, 4.8].forEach(function (ty) {
    [-1, 1].forEach(function (dir) {
      ctx.moveTo(X(G.RIM_X + dir * G.KEY_HW), Y(ty));
      ctx.lineTo(X(G.RIM_X + dir * (G.KEY_HW + 0.4)), Y(ty));
    });
  });
}

/* 画完整半场（地板 + 线条 + 篮架 + 中场圈），返回坐标换算器 */
function paintCourt(ctx, cw, ch) {
  const G = COURT_GEO, V = COURT_VIS;
  const s = Math.min(cw / 15, ch / 14);
  const ox = (cw - 15 * s) / 2;
  const oy = (ch - 14 * s) / 2;
  const X = function (x) { return ox + x * s; };
  const Y = function (y) { return oy + y * s; };

  paintFloor(ctx, cw, ch);

  /* 禁区深蓝底 */
  ctx.fillStyle = V.paint;
  ctx.fillRect(X(G.RIM_X - G.KEY_HW), Y(G.BASE), G.KEY_HW * 2 * s, G.KEY_L * s);

  /* 白线：先描深色底衬再加白线，木地板上更清晰 */
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  courtLinePath(ctx, X, Y, s);
  ctx.strokeStyle = V.lineShadow;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.strokeStyle = V.line;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  /* 罚球圈外侧虚线（禁区外那段） */
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.arc(X(G.RIM_X), Y(G.BASE + G.KEY_L), G.FT_R * s, 0, Math.PI);
  ctx.strokeStyle = V.line;
  ctx.lineWidth = 2;
  ctx.stroke();
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);

  /* 中场圈：深蓝底 + 白边 */
  ctx.beginPath();
  ctx.arc(X(G.RIM_X), Y(G.HALF), G.FT_R * s, 0, Math.PI * 2);
  ctx.fillStyle = V.paint;
  ctx.fill();
  ctx.strokeStyle = V.line;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  /* 篮板 */
  ctx.beginPath();
  ctx.moveTo(X(G.RIM_X - G.BOARD_HW), Y(G.BOARD_Y));
  ctx.lineTo(X(G.RIM_X + G.BOARD_HW), Y(G.BOARD_Y));
  ctx.strokeStyle = V.line;
  ctx.lineWidth = 3;
  ctx.stroke();

  /* 篮筐 + 网 */
  const rimPx = { x: X(G.RIM_X), y: Y(G.RIM_Y) };
  const rr = 0.225 * s;
  ctx.beginPath();
  ctx.arc(rimPx.x, rimPx.y, rr, 0, Math.PI * 2);
  ctx.strokeStyle = V.rim;
  ctx.lineWidth = Math.max(2, 0.03 * s);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,.92)';
  ctx.lineWidth = 1;
  for (let k = 0; k < 8; k++) {
    const ang = k * Math.PI / 4;
    ctx.beginPath();
    ctx.moveTo(rimPx.x + Math.cos(ang) * rr, rimPx.y + Math.sin(ang) * rr);
    ctx.lineTo(rimPx.x + Math.cos(ang) * rr * 0.42, rimPx.y + 0.4 * s);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(rimPx.x, rimPx.y + 0.4 * s, rr * 0.42, 0, Math.PI * 2);
  ctx.stroke();

  return { s: s, ox: ox, oy: oy, X: X, Y: Y };
}

const FALLBACK = {
  POSSESSION_START: '球权转换', PASS: '一次传球', MOVE: '球员跑位',
  SHOT_ATTEMPT: '出手', SHOT_MADE: '命中得分！', SHOT_MISS: '打铁',
  FOUL: '犯规', FREE_THROW: '罚球', CHECK_BALL: '中线验球',
  TURNOVER: '球权丢失', STEAL: '抢断！', CLEAR_BALL: '清球',
  REBOUND: '篮板', INJURY: '球员受伤', CLEAR_STOLEN: '清球被断',
  MATCH_POINT: '赛点！', BLOCK: '盖帽！', GAME_OVER: '比赛结束', EVENT: '场上出现变化'
};
const TICKER_TYPES = ['SHOT_MADE', 'STEAL', 'BLOCK', 'REBOUND', 'FOUL', 'CHECK_BALL',
  'TURNOVER', 'MATCH_POINT', 'INJURY', 'EVENT', 'FREE_THROW'];

function levelOf(ev) {
  if (ev.type === 'INJURY') return 'injury';
  if (ev.type === 'EVENT') return 'event';
  if (ev.type === 'SHOT_MADE' || ev.type === 'MATCH_POINT' || ev.type === 'GAME_OVER') return 'score';
  if (ev.commentaryLevel === 'big' || ev.commentaryLevel === 'matchPoint') return 'big';
  return 'normal';
}
function iconOf(tag) {
  return { luck: '🍀', ref: '📣', env: '🌤', home: '🏠' }[tag] || '✨';
}

Page({
  data: {
    ready: false, noSetup: false, noSetupDesc: '',
    homeName: '主队', awayName: '客队', homeColor: '#E11647', awayColor: '#1D428A',
    homeScore: 0, awayScore: 0, targetScore: 6,
    possText: '等待开球', possHome: false,
    mpHome: false, mpAway: false,
    quarter: '', shotClock: '', shotClockLow: false, seriesLabel: '',
    barHome: 50, barAway: 50,
    log: [], logAnchor: '', progress: '',
    playing: true, speedIndex: 1, speeds: SPEEDS,
    speedLabels: SPEEDS.map(function (s) { return s + 'x'; }),
    displayIndex: 0, displays: DISPLAYS,
    finished: false,
    result: { title: '', sub: '', score: '' },
    resultCard: false,
    badges: [], tempoHome: false, tempoAway: false,
    liveHome: [], liveAway: [],
    tickers: [], courtFallback: '',
    courtCss: false, courtPlayers: [], courtBall: null, courtFx: []
  },

  onLoad: function () {
    this.M = {
      events: [], cursor: 0, acc: 0, last: 0, timer: null,
      speed: 1, playing: true, finished: false,
      gs: null, setup: null, seed: 0, ruleset: null,
      fromPos: null, toPos: null, animT: 1,
      possCount: 0, shotClock: 0, shotClockMax: 0,
      canvas: null, ctx: null, cw: 0, ch: 0,
      score: { home: 0, away: 0 }, log: [], names: {}, colors: {},
      sideOf: {}, lastPasser: null,
      live: {},
      ball: null, ballFrom: null, ballTo: null,
      avatarPaths: {}, avatarImgs: {}, fxQueue: [], cssFx: [], cssFxSeq: 0, cssBallAcc: 0,
      tickers: [], tickerSeq: 0
    };
    this.prepare();
  },
  onUnload: function () { this.stopLoop(); },
  onHide: function () { this.stopLoop(); },

  prepare: function () {
    const s = U.state();
    const setup = s.setup;
    const M = this.M;
    if (!setup || !setup.home || !setup.away) { this.renderNoSetup('先去阵容编排选好两队阵容，再开始比赛。'); return; }
    const rulesetId = setup.rulesetId || 'halfcourt4v4';
    let R;
    try { R = BHB.Ruleset.resolve(rulesetId); } catch (e) { this.renderNoSetup('比赛规则集加载失败。'); return; }
    const need = R.teamSize + (setup.benchSize || 0);
    if (setup.home.playerIds.length < need || setup.away.playerIds.length < need) {
      this.renderNoSetup('两队人数不足，先去阵容编排选好 ' + need + ' 人。'); return;
    }
    if (!BHB.engine || !BHB.engine.simulate) { this.renderNoSetup('比赛引擎未加载。'); return; }

    const players = {};
    setup.home.playerIds.concat(setup.away.playerIds).forEach(function (id) {
      const p = U.PM.get(id); if (p) players[id] = p;
    });
    const seed = setup.seed != null ? setup.seed : (Date.now() >>> 0);
    let sim;
    try {
      sim = BHB.engine.simulate({
        seed: seed, targetScore: setup.targetScore, ruleset: rulesetId,
        teams: [
          { id: setup.home.id, name: setup.home.name, playerIds: setup.home.playerIds.slice() },
          { id: setup.away.id, name: setup.away.name, playerIds: setup.away.playerIds.slice() }
        ],
        players: players, tactics: { home: 'balanced', away: 'balanced' },
        autoRotation: (setup.benchSize || 0) > 0, injuryEnabled: true
      });
    } catch (e) {
      U.toast('比赛引擎计算失败：' + (e.message || e), 'error');
      this.renderNoSetup('比赛引擎计算失败。'); return;
    }

    M.setup = setup; M.seed = seed; M.ruleset = R; M.rulesetId = rulesetId;
    M.gs = sim.state; M.stats = sim.stats;
    M.events = sim.events || [];
    M.shotClockMax = (sim.state && sim.state.ruleset && sim.state.ruleset.shotClockSec) || R.shotClockSec || 0;
    M.shotClock = M.shotClockMax;
    M.names = {}; M.colors = {}; M.sideOf = {};
    setup.home.playerIds.forEach(function (id) { M.names[id] = (players[id] && players[id].name) || '?'; M.colors[id] = setup.home.color; M.sideOf[id] = 'home'; });
    setup.away.playerIds.forEach(function (id) { M.names[id] = (players[id] && players[id].name) || '?'; M.colors[id] = setup.away.color; M.sideOf[id] = 'away'; });
    M.live = {};
    setup.home.playerIds.concat(setup.away.playerIds).forEach(function (id) {
      M.live[id] = { pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, pf: 0 };
    });
    /* 头像路径供 canvas 精灵与 CSS 降级层共用 */
    M.avatarPaths = {};
    setup.home.playerIds.concat(setup.away.playerIds).forEach(function (id) {
      M.avatarPaths[id] = U.avatarSrc(id);
    });

    this.bumpSeries(setup);
    const series = U.state().series;
    const seriesLabel = series && series.game > 1 ? ('第 ' + series.game + ' 局') : '';

    this.setData({
      ready: true, noSetup: false,
      homeName: setup.home.name, awayName: setup.away.name,
      homeColor: setup.home.color, awayColor: setup.away.color,
      targetScore: setup.targetScore, seriesLabel: seriesLabel,
      shotClock: M.shotClockMax > 0 ? String(Math.ceil(M.shotClock)) : '',
      quarter: rulesetId === 'halfcourt2v2' ? '第 1/4 节' : '',
      progress: '0 / ' + M.events.length
    });

    if (M.events.length) {
      M.fromPos = M.events[0].positions || null;
      M.toPos = M.events[0].positions || null;
      M.ball = M.events[0].ballPos || null;
    }
    this.initCanvas();
    this.startLoop();
  },

  renderNoSetup: function (desc) {
    this.stopLoop();
    U.state().series = null;
    this.setData({ ready: false, noSetup: true, noSetupDesc: desc || '先去阵容编排选好两队阵容，再开始比赛。' });
  },

  /* ---------------- 系列赛 ---------------- */
  bumpSeries: function (setup) {
    const s = U.state();
    const key = [setup.home.id, setup.home.playerIds.slice().sort().join(','),
      setup.away.id, setup.away.playerIds.slice().sort().join(','), setup.targetScore].join('|');
    if (s._rematch && s.series && s.series.key === key) s.series.game++;
    else s.series = { key: key, game: 1, wins: { home: 0, away: 0 }, draws: 0 };
    s._rematch = false;
  },
  seriesSuffix: function (result) {
    const s = U.state().series;
    if (!s || s.game <= 1) return '';
    return ' · 第 ' + s.game + ' 局 · 系列总比分 ' + this.data.homeName + ' ' +
      s.wins.home + ' : ' + s.wins.away + ' ' + this.data.awayName +
      (s.draws ? '（平局 ' + s.draws + '）' : '');
  },

  /* ---------------- canvas ---------------- */
  initCanvas: function () {
    const self = this;
    /* 降级：拿不到 canvas 节点时改用 view 渲染球场，保证任何环境都能看到场上局面 */
    const useCss = function () {
      if (!self.M) return;
      self.M.canvas = null; self.M.ctx = null;
      self.setData({ courtCss: true, courtFallback: '' });
      self.syncCssCourt();
    };
    let query = null;
    try {
      if (typeof this.createSelectorQuery === 'function') query = this.createSelectorQuery();
      else if (typeof wx !== 'undefined' && typeof wx.createSelectorQuery === 'function') {
        query = wx.createSelectorQuery().in(this);
      }
    } catch (e) { query = null; }
    if (!query) { useCss(); return; }
    let settled = false;
    try {
      query.select('#court').fields({ node: true, size: true }).exec(function (res) {
        settled = true;
        if (!res || !res[0] || !res[0].node) { useCss(); return; }
        let canvas = null, ctx = null;
        try {
          canvas = res[0].node;
          ctx = canvas.getContext('2d');
        } catch (e) { useCss(); return; }
        if (!ctx) { useCss(); return; }
        let dpr = 2;
        try {
          const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
          dpr = info.pixelRatio || 2;
        } catch (e) {}
        const w = res[0].width || 300, h = res[0].height || 280;
        try {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
          ctx.scale(dpr, dpr);
        } catch (e) {}
        self.M.canvas = canvas; self.M.ctx = ctx; self.M.cw = w; self.M.ch = h;
        /* 预加载头像精灵：onload 后 drawCourt 下一帧自然取到 */
        Object.keys(self.M.avatarPaths || {}).forEach(function (pid) {
          const src = self.M.avatarPaths[pid];
          if (!src) return;
          try {
            const img = canvas.createImage();
            img.onload = function () { self.M.avatarImgs[pid] = img; };
            img.src = src;
          } catch (e) {}
        });
        self.setData({ courtCss: false, courtFallback: '' });
        self.drawCourt();
      });
    } catch (e) { useCss(); return; }
    /* 查询回调始终不来时兜底 */
    setTimeout(function () {
      if (!settled && self.M && !self.M.canvas) useCss();
    }, 500);
  },

  /* view 版球场：位置直接给目标坐标，靠 CSS transition 过渡 */
  syncCssCourt: function () {
    if (!this.data.courtCss || !this.M) return;
    const M = this.M;
    const to = M.toPos || {};
    const out = [];
    const mode = DISPLAYS[this.data.displayIndex].value;
    const showAvatar = mode === 'avatar' || mode === 'both';
    ['home', 'away'].forEach(function (side) {
      const arr = to[side] || [];
      arr.forEach(function (p) {
        if (!p || p.x == null || p.y == null) return;
        out.push({
          key: side + '-' + p.playerId,
          side: side,
          left: Math.round(p.x / 15 * 1000) / 10,
          top: Math.round(p.y / 14 * 1000) / 10,
          color: M.colors[p.playerId] || (side === 'home' ? '#E11647' : '#1D428A'),
          name: String(M.names[p.playerId] || '').slice(0, 4),
          hasBall: !!p.hasBall,
          avatar: showAvatar ? (M.avatarPaths[p.playerId] || '') : '',
          hideName: mode === 'avatar'
        });
      });
    });
    this.setData({ courtPlayers: out, courtBall: this.ballCssPos() });
  },
  /* CSS 降级层的球位：与 canvas 同一套插值 + 抛物线 */
  ballCssPos: function () {
    const M = this.M;
    let bx = null, by = null;
    if (M.ballFrom && M.ballTo && M.ballFrom.x != null && M.ballTo.x != null) {
      const t = M.animT;
      bx = M.ballFrom.x + (M.ballTo.x - M.ballFrom.x) * t;
      by = M.ballFrom.y + (M.ballTo.y - M.ballFrom.y) * t - 4 * t * (1 - t);
    } else if (M.ball && M.ball.x != null) { bx = M.ball.x; by = M.ball.y; }
    if (bx == null) return null;
    return { left: Math.round(bx / 15 * 1000) / 10, top: Math.round(by / 14 * 1000) / 10 };
  },

  drawCourt: function () {
    const M = this.M;
    const ctx = M.ctx;
    if (!ctx) return;
    const cw = M.cw, ch = M.ch;
    ctx.clearRect(0, 0, cw, ch);
    const geo = paintCourt(ctx, cw, ch);
    const s = geo.s, X = geo.X, Y = geo.Y;
    const R = Math.max(10, Math.min(cw, ch) * 0.036);

    const t = M.animT;
    const from = M.fromPos || {}, to = M.toPos || {};
    const mode = DISPLAYS[this.data.displayIndex].value;
    const showAvatar = mode === 'avatar' || mode === 'both';
    ['home', 'away'].forEach(function (side) {
      const arr = to[side] || [];
      const prev = from[side] || [];
      const isHome = side === 'home';
      arr.forEach(function (p, i) {
        const a = prev[i] || p;
        const x = X(a.x + (p.x - a.x) * t);
        const y = Y(a.y + (p.y - a.y) * t);
        const img = showAvatar ? M.avatarImgs[p.playerId] : null;
        /* 底盘：队友白底 / 对手深蓝底 */
        ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
        ctx.fillStyle = isHome ? COURT_VIS.homeFill : COURT_VIS.awayFill;
        ctx.fill();
        if (img && img.width) {
          ctx.save();
          ctx.beginPath(); ctx.arc(x, y, R - 1, 0, Math.PI * 2); ctx.clip();
          ctx.drawImage(img, x - R + 1, y - R + 1, (R - 1) * 2, (R - 1) * 2);
          ctx.restore();
        }
        /* 外环：队友深边 / 对手白边 */
        ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
        ctx.strokeStyle = isHome ? COURT_VIS.homeRing : COURT_VIS.awayRing;
        ctx.lineWidth = 2;
        ctx.stroke();
        if (p.hasBall) {
          ctx.strokeStyle = '#FFC53D'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(x, y, R + 4, 0, Math.PI * 2); ctx.stroke();
        }
        if (mode !== 'avatar') {
          ctx.font = 'bold 11px sans-serif';
          ctx.textAlign = 'center';
          ctx.shadowColor = 'rgba(24,32,45,.6)';
          ctx.shadowBlur = 3;
          ctx.fillStyle = isHome ? COURT_VIS.homeText : COURT_VIS.awayText;
          ctx.fillText(String(M.names[p.playerId] || '').slice(0, 4), x, y + R + 13);
          ctx.shadowBlur = 0;
          ctx.shadowColor = 'transparent';
        }
      });
    });
    /* 球：两点插值 + 抛物线弧线 */
    let bx = null, by = null;
    if (M.ballFrom && M.ballTo && M.ballFrom.x != null && M.ballTo.x != null) {
      bx = M.ballFrom.x + (M.ballTo.x - M.ballFrom.x) * t;
      by = M.ballFrom.y + (M.ballTo.y - M.ballFrom.y) * t - 4 * t * (1 - t);
    } else if (M.ball && M.ball.x != null) { bx = M.ball.x; by = M.ball.y; }
    if (bx != null) {
      const px = X(bx), py = Y(by), br = Math.max(4, R * 0.42);
      ctx.beginPath(); ctx.arc(px, py, br, 0, Math.PI * 2);
      ctx.fillStyle = '#FF7A18'; ctx.fill();
      ctx.strokeStyle = '#7a3410'; ctx.lineWidth = 1.2; ctx.stroke();
      /* 篮球缝线 */
      ctx.strokeStyle = 'rgba(90,40,10,.7)'; ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(px - br * 0.86, py); ctx.lineTo(px + br * 0.86, py);
      ctx.moveTo(px, py - br * 0.86); ctx.lineTo(px, py + br * 0.86);
      ctx.stroke();
    }
    /* 得分飘字 */
    if (M.fxQueue.length) {
      const now = Date.now();
      M.fxQueue = M.fxQueue.filter(function (f) { return now - f.at < 900; });
      M.fxQueue.forEach(function (f) {
        const age = (now - f.at) / 900;
        ctx.globalAlpha = Math.max(0, 1 - age);
        ctx.shadowColor = 'rgba(255,255,255,.9)';
        ctx.shadowBlur = 6;
        ctx.fillStyle = f.side === 'home' ? '#C2410C' : '#12324F';
        ctx.font = 'bold 20px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(f.text, X(f.x), Y(f.y) - age * 40);
        ctx.shadowBlur = 0;
        ctx.shadowColor = 'transparent';
      });
      ctx.globalAlpha = 1;
    }
  },

  /* ---------------- 播放循环 ---------------- */
  startLoop: function () {
    if (this.M.timer || this.M.finished || !this.M.events.length) return;
    this.M.playing = true;
    this.M.last = Date.now();
    const self = this;
    this.M.timer = setInterval(function () { self.tick(); }, 50);
    this.setData({ playing: true });
  },
  stopLoop: function () {
    if (this.M && this.M.timer) { clearInterval(this.M.timer); this.M.timer = null; }
    if (this.M) this.M.playing = false;
  },
  tick: function () {
    const M = this.M;
    if (!M || M.finished) return;
    const now = Date.now();
    const dt = Math.min(250, now - M.last);
    M.last = now;
    M.acc += dt * M.speed;
    M.animT = Math.min(1, M.animT + dt / 300);
    /* 弹幕按入场时间过期，避免结束后残留在球场上 */
    if (M.tickers.length) {
      const now = Date.now();
      const next = M.tickers.filter(function (t) { return now - t.at < 2600; });
      if (next.length !== M.tickers.length) { M.tickers = next; this.setData({ tickers: next }); }
    }
    if (M.shotClockMax > 0) {
      M.shotClock = Math.max(0, M.shotClock - dt / 1000 * M.speed);
      const v = M.shotClock >= 10 ? String(Math.ceil(M.shotClock)) : M.shotClock.toFixed(1);
      this.setData({ shotClock: v, shotClockLow: M.shotClock > 0 && M.shotClock <= 4 });
    }
    this.drawCourt();
    M.cssBallAcc = (M.cssBallAcc || 0) + dt;
    if (this.data.courtCss && M.cssBallAcc >= 80) {
      M.cssBallAcc = 0;
      this.setData({ courtBall: this.ballCssPos() });
    }
    while (M.acc >= EVENT_MS && M.cursor < M.events.length && !M.finished) {
      M.acc -= EVENT_MS;
      this.consume(M.events[M.cursor]);
      M.cursor++;
    }
    if (M.cursor >= M.events.length && !M.finished) this.finish();
  },

  consume: function (ev, silent) {
    const M = this.M;
    M.fromPos = M.toPos || ev.positions;
    M.toPos = ev.positions || M.toPos;
    if (ev.ballPos && ev.ballPos.x != null) {
      M.ballFrom = (M.ball && M.ball.x != null) ? M.ball : ev.ballPos;
      M.ballTo = ev.ballPos;
      M.ball = ev.ballPos;
    }
    M.animT = 0;

    // 实时统计增量（口径同 88-view-match rebuildLiveStats）
    const side = ev.actorId ? M.sideOf[ev.actorId] : null;
    if (side && M.live[ev.actorId]) {
      const l = M.live[ev.actorId];
      if (ev.type === 'SHOT_MADE' || (ev.type === 'FREE_THROW' && ev.made)) l.pts += ev.points || 0;
      if (ev.type === 'REBOUND') l.reb++;
      if (ev.type === 'STEAL') l.stl++;
      if (ev.type === 'BLOCK') l.blk++;
      if (ev.type === 'FOUL') l.pf++;
      if (ev.type === 'SHOT_MADE' && M.lastPasser && M.sideOf[M.lastPasser] === side) l.ast++;
    }
    if (ev.type === 'PASS') M.lastPasser = ev.actorId;

    const sa = ev.scoreAfter || {};
    if (sa.home != null) M.score.home = sa.home;
    if (sa.away != null) M.score.away = sa.away;
    const patch = {};
    if (!silent) {
      /* 得分飘字：canvas 走 fxQueue，CSS 降级层走 courtFx */
      if (ev.type === 'SHOT_MADE' || (ev.type === 'FREE_THROW' && ev.made)) {
        const pos = ev.ballPos || { x: 7.5, y: 4 };
        const pts = ev.points || 2;
        M.fxQueue.push({ x: pos.x, y: pos.y, text: '+' + pts, at: Date.now(), side: ev.offenseSide });
        if (M.fxQueue.length > 8) M.fxQueue = M.fxQueue.slice(-8);
        if (this.data.courtCss) {
          const self = this;
          const f = {
            id: ++M.cssFxSeq, left: Math.round(pos.x / 15 * 1000) / 10,
            top: Math.round(pos.y / 14 * 1000) / 10,
            text: '+' + pts, color: ev.offenseSide === 'home' ? '#FF9440' : '#9AC6FF'
          };
          M.cssFx.push(f);
          if (M.cssFx.length > 5) M.cssFx = M.cssFx.slice(-5);
          patch.courtFx = M.cssFx;
          setTimeout(function () {
            M.cssFx = M.cssFx.filter(function (x) { return x.id !== f.id; });
            self.setData({ courtFx: M.cssFx });
          }, 900);
        }
      }
      patch.homeScore = M.score.home;
      patch.awayScore = M.score.away;
      const tot = M.score.home + M.score.away;
      patch.barHome = tot ? Math.round(M.score.home / tot * 100) : 50;
      patch.barAway = tot ? 100 - patch.barHome : 50;
    }

    if (ev.type === 'POSSESSION_START') {
      M.possCount++;
      if (M.shotClockMax > 0) M.shotClock = M.shotClockMax;
      if (this.M.rulesetId === 'halfcourt2v2') {
        const q = Math.min(4, Math.floor(M.possCount / Math.ceil(this.data.targetScore / 2.04)) + 1);
        if (!silent) patch.quarter = '第 ' + q + '/4 节';
      }
    }
    if (ev.offenseSide) {
      if (!silent) {
        patch.possText = (ev.offenseSide === 'home' ? this.data.homeName : this.data.awayName) + ' 进攻';
        patch.possHome = ev.offenseSide === 'home';
      }
    }
    if (ev.type === 'MATCH_POINT') {
      if (!silent) {
        if (ev.actorSide === 'home') patch.mpHome = true;
        else if (ev.actorSide === 'away') patch.mpAway = true;
      }
    }
    if (ev.type === 'GAME_OVER') {
      if (ev.score) { M.score.home = ev.score.home; M.score.away = ev.score.away; }
      if (!silent) patch.possText = '比赛结束';
    }

    if (!silent) {
      const text = ev.commentaryText || FALLBACK[ev.type] || '';
      if (text) {
        const lvl = levelOf(ev);
        M.log.push({ k: M.cursor, text: text, lvl: lvl, cls: 'lvl-' + lvl });
        if (M.log.length > 200) M.log = M.log.slice(-200);
        patch.log = M.log;
        patch.logAnchor = 'cm-' + (M.log.length - 1);
      }
      if (TICKER_TYPES.indexOf(ev.type) >= 0) {
        const tt = ev.commentaryText || text || '';
        if (tt) {
          M.tickers.push({ id: ++M.tickerSeq, text: tt, cls: 'lvl-' + levelOf(ev), at: Date.now() });
          if (M.tickers.length > 3) M.tickers = M.tickers.slice(-3);
          patch.tickers = M.tickers;
        }
      }
      patch.progress = M.cursor + ' / ' + M.events.length;
      patch.liveHome = this.liveRows('home');
      patch.liveAway = this.liveRows('away');
      this.setData(patch);
    }
    this.syncCssCourt();
  },

  /* ---------------- 控制 ---------------- */
  togglePlay: function () {
    if (this.M.finished) return;
    if (this.M.playing) { this.stopLoop(); this.setData({ playing: false }); }
    else this.startLoop();
  },
  onSpeed: function (e) {
    const i = Number(e.currentTarget.dataset.i);
    this.M.speed = SPEEDS[i];
    this.setData({ speedIndex: i });
  },
  onDisplay: function (e) {
    this.setData({ displayIndex: Number(e.currentTarget.dataset.i) });
    this.drawCourt();
  },
  stepPossession: function () {
    const M = this.M;
    if (M.finished) return;
    let next = M.cursor;
    while (next < M.events.length && M.events[next].type !== 'POSSESSION_START') {
      this.consume(M.events[next], true);
      next++;
    }
    M.cursor = Math.min(next + 1, M.events.length);
    if (M.cursor <= M.events.length && M.events[M.cursor - 1]) this.consume(M.events[M.cursor - 1], false);
    this.syncAfterJump();
  },
  jumpToEnd: function () {
    const M = this.M;
    if (M.finished) return;
    while (M.cursor < M.events.length) {
      this.consume(M.events[M.cursor], true);
      M.cursor++;
    }
    M.toPos = M.events.length ? M.events[M.events.length - 1].positions : M.toPos;
    M.fromPos = M.toPos; M.animT = 1;
    this.drawCourt();
    this.finish();
  },
  liveRows: function (side) {
    const M = this.M;
    const ids = (side === 'home'
      ? (M.setup && M.setup.home && M.setup.home.playerIds)
      : (M.setup && M.setup.away && M.setup.away.playerIds)) || [];
    const out = [];
    ids.forEach(function (pid) {
      const l = M.live[pid];
      if (!l) return;
      out.push({
        pid: pid,
        name: String(M.names[pid] || '').slice(0, 4),
        pts: l.pts, reb: l.reb, ast: l.ast, stl: l.stl, blk: l.blk, pf: l.pf
      });
    });
    return out;
  },
  syncAfterJump: function () {
    const M = this.M;
    this.setData({
      homeScore: M.score.home, awayScore: M.score.away,
      progress: M.cursor + ' / ' + M.events.length,
      liveHome: this.liveRows('home'), liveAway: this.liveRows('away'),
      log: M.log, logAnchor: 'cm-' + (M.log.length - 1)
    });
  },
  exitMatch: function () {
    this.stopLoop();
    U.state().series = null;
    U.go('lineup');
  },

  /* ---------------- 结束 ---------------- */
  finish: function () {
    const M = this.M;
    if (M.finished) return;
    M.finished = true;
    this.stopLoop();
    const gs = M.gs || {};
    const setup = M.setup || {};
    const sheet = gs.stats;
    function boxOf(side) {
      if (!sheet || !BHB.stats) return [];
      return BHB.stats.teamBox(sheet, gs, side).map(function (r) {
        return { id: r.id, name: r.name, line: r.line };
      });
    }
    const winner = gs.winner === 'home' ? 'home' : (gs.winner === 'away' ? 'away' : null);
    const result = {
      id: BHB.Util.uuid(), at: BHB.Util.nowISO(),
      targetScore: gs.targetScore || this.data.targetScore, seed: M.seed,
      abnormal: !!gs._abnormal,
      home: { id: setup.home.id, name: setup.home.name, color: setup.home.color, score: gs.score ? gs.score.home : M.score.home, playerIds: setup.home.playerIds.slice() },
      away: { id: setup.away.id, name: setup.away.name, color: setup.away.color, score: gs.score ? gs.score.away : M.score.away, playerIds: setup.away.playerIds.slice() },
      winner: winner,
      score: { home: gs.score ? gs.score.home : M.score.home, away: gs.score ? gs.score.away : M.score.away },
      box: { home: boxOf('home'), away: boxOf('away') },
      teamStats: sheet ? { home: sheet.teams.home, away: sheet.teams.away } : null
    };
    U.safeWrite(function () { U.saveGame(result); }, '比赛记录');
    U.state().lastResult = result;

    const s = U.state().series;
    if (s) {
      if (winner === 'home') s.wins.home++;
      else if (winner === 'away') s.wins.away++;
      else s.draws++;
    }
    const title = winner === null ? '平局！' : (winner === 'home' ? setup.home.name + ' 获胜！' : setup.away.name + ' 获胜！');
    const sub = (result.abnormal ? '（异常终止）' : '') + this.seriesSuffix(result);
    this.setData({
      homeScore: result.score.home, awayScore: result.score.away,
      barHome: result.score.home + result.score.away ? Math.round(result.score.home / (result.score.home + result.score.away) * 100) : 50,
      barAway: result.score.home + result.score.away ? 100 - Math.round(result.score.home / (result.score.home + result.score.away) * 100) : 50,
      finished: true, playing: false,
      result: { title: title, sub: sub, score: result.score.home + ' : ' + result.score.away },
      resultCard: true,
      progress: M.events.length + ' / ' + M.events.length
    });
    this.renderReveal();
    const self = this;
    setTimeout(function () { self.setData({ resultCard: false }); }, 4000);
  },

  renderReveal: function () {
    /* 与 H5 88-view-match.js renderReveal 对齐：
     * 伤病角标写在实时统计行姓名前，怒气条作为行尾细条，动量高亮比分条一侧。 */
    const M = this.M;
    const gs = M.gs || {};
    let badges = [];
    try {
      badges = (BHB.EventPool.of(gs) || []).map(function (e) {
        return { icon: iconOf(e.tag), name: e.desc || e.id, count: (e.duration || 0) + ' 回合' };
      });
    } catch (e) {}

    const hurt = {}, rage = {};
    ['home', 'away'].forEach(function (side) {
      const team = (M.setup && M.setup[side]) || {};
      (team.playerIds || []).forEach(function (pid) {
        const p = U.PM.get(pid) || (gs._players && gs._players[pid]);
        if (!p) return;
        try { hurt[pid] = !!BHB.Injury.isUnavailable(p, gs); } catch (e) { hurt[pid] = false; }
        try {
          const v = Number(BHB.Rage.pct(gs, pid)) || 0;
          rage[pid] = Math.max(0, Math.min(100, Math.round(v)));
        } catch (e) { rage[pid] = 0; }
      });
    });

    /* 终态 _tempoCarry 的 dur 归零即清空，从事件流尾部回溯连续得分方 */
    let tempoSide = '';
    try {
      let side = null, streak = 0;
      for (let i = M.events.length - 1; i >= 0; i--) {
        const ev = M.events[i];
        if (ev.type !== 'SHOT_MADE' || !ev.offenseSide) continue;
        if (side === null) side = ev.offenseSide;
        if (ev.offenseSide !== side) break;
        streak++;
      }
      if (side && streak >= 2) tempoSide = side;
    } catch (e) {}

    const patchRows = function (rows) {
      return (rows || []).map(function (r) {
        return Object.assign({}, r, { hurt: !!hurt[r.pid], ragePct: rage[r.pid] || 0 });
      });
    };
    this.setData({
      badges: badges,
      tempoHome: tempoSide === 'home', tempoAway: tempoSide === 'away',
      liveHome: patchRows(this.data.liveHome), liveAway: patchRows(this.data.liveAway)
    });
  },

  rematch: function () {
    U.state()._rematch = true;
    wx.reLaunch({ url: '/pages/match/match' });
  },
  viewStats: function () {
    const r = U.state().lastResult;
    if (r) U.state().viewGameId = r.id;
    U.go('stats');
  },
  /* 资料库重心重构 S1：阵容/统计/锦标赛收进比赛页二级入口 */
  goLineup: function () { U.go('lineup'); },
  goTournament: function () { U.go('tournament'); },
  goRanking: function () { U.go('ranking'); },
  noop: function () {}
});
