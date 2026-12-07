/* ===== pages/index —— 首页（移植 82-view-home.js + 81-view-guide.js） ===== */
/* 真机加固：顶层 require 全部包 try/catch。
 * 真机上 core 任一模块加载失败会让页面 JS 整体抛错、页面不注册 → 纯白且连错误框都不显示。
 * 这里兜住异常并写进 bootErrors，页面首帧即可见错误文本，不再白屏无从排查。 */
var REQUIRE_ERRORS = [];
var U = null;
var ASSETS = null;
try { U = require('../../utils/bhb.js'); }
catch (e) { REQUIRE_ERRORS.push('[bhb.js] ' + ((e && (e.stack || e.message)) || String(e))); }
try { ASSETS = require('../../utils/assets.js'); }
catch (e) { REQUIRE_ERRORS.push('[assets.js] ' + ((e && (e.stack || e.message)) || String(e))); }
/* 资料库统一数据源（S2 云端 / S3 缓存与趋势，均由 roster.js 统一封装） */
var R = null;
try { R = require('../../utils/roster.js'); }
catch (e) { REQUIRE_ERRORS.push('[roster.js] ' + ((e && (e.stack || e.message)) || String(e))); }
/* S8c：首页要显示真实绑定状态，需要直连云端会话与认领记录 */
var D = null;
try { D = require('../../utils/cloud-data.js'); }
catch (e) { REQUIRE_ERRORS.push('[cloud-data.js] ' + ((e && (e.stack || e.message)) || String(e))); }

/* 构建版本标记：真机打开后若能看到此标记，说明加载的是最新代码包 */
var BUILD_TAG = 'BUILD-20261206-s15';

/* ===== S8c：首页「我的球员」摘要 =====
 * 之前这段是写死的默认文案，绑定了球员首页也一直显示「未绑定」——真 bug。
 * 现在按真实 claim 状态渲染，并用本机缓存先秒显、云端再校正（断网时保留上次状态）。
 */
var MINE_KEY = 'bhb.mine.v1';

function mineOf(claim) {
  var st = String((claim && claim.status) || '');
  var pname = String((claim && claim.player && claim.player.name) || '');
  if (st === 'approved' || st === 'bound') {
    return {
      bound: true, icon: '✓',
      hint: pname ? '已绑定 · ' + pname : '已绑定',
      sub: '点开可维护资料、自评与查看名次'
    };
  }
  if (st === 'pending') {
    return {
      bound: false, icon: '…',
      hint: '认领待审核' + (pname ? ' · ' + pname : ''),
      sub: '管理员确认后即可维护资料与打分'
    };
  }
  if (st === 'rejected') {
    return { bound: false, icon: '!', hint: '认领未通过 · 可重新申请', sub: '换一个球员或自创一个再试' };
  }
  if (st === 'unbound') {
    return { bound: false, icon: '?', hint: '已解绑 · 可重新认领', sub: '认领 / 自创需管理员确认' };
  }
  return { bound: false, icon: '?', hint: '未绑定 · 去认领或自创', sub: '认领 / 自创需管理员确认，在线版已开放' };
}

const TARGET_PRESETS = [3, 5, 6, 7, 10];

/* 首页背景：hero 用网页版航拍原图，其余为纯 CSS 渐变，custom 走相册 */
const BG_OPTIONS = [
  { value: 'hero', label: '航拍球场' },
  { value: 'navy', label: '深蓝' },
  { value: 'wood', label: '木地板' },
  { value: 'night', label: '夜色' },
  { value: 'none', label: '纯色' },
  { value: 'custom', label: '相册' }
];

/* 与原 H5 逐条一致的 12 名虚拟练手球员 */
const VIRTUAL_PLAYERS = [
  { name: '孙三分', number: 3, hand: 'R', attrs: { shooting: 88, driving: 58, defense: 52, rebounding: 45, stamina: 66 }, note: '站着不动就是准' },
  { name: '神经刀马', number: 7, hand: 'L', attrs: { shooting: 85, driving: 62, defense: 48, rebounding: 40, stamina: 58 }, note: '手感来了谁也拦不住' },
  { name: '快马陈', number: 11, hand: 'R', attrs: { shooting: 55, driving: 87, defense: 60, rebounding: 48, stamina: 78 }, note: '第一步过人' },
  { name: '小钢炮吴', number: 23, hand: 'R', attrs: { shooting: 58, driving: 84, defense: 55, rebounding: 44, stamina: 80 }, note: '矮壮，专打身体' },
  { name: '铁闸老李', number: 33, hand: 'R', attrs: { shooting: 48, driving: 55, defense: 89, rebounding: 70, stamina: 74 }, note: '贴身防守很烦人' },
  { name: '冷面郑', number: 21, hand: 'L', attrs: { shooting: 50, driving: 52, defense: 84, rebounding: 66, stamina: 70 }, note: '一句话不说，只抢球' },
  { name: '王大锤', number: 44, hand: 'R', attrs: { shooting: 42, driving: 60, defense: 68, rebounding: 90, stamina: 72 }, note: '篮下这块归他' },
  { name: '大树张', number: 50, hand: 'R', attrs: { shooting: 45, driving: 50, defense: 72, rebounding: 88, stamina: 68 }, note: '个高，站着就是屏障' },
  { name: '永动机赵', number: 8, hand: 'B', attrs: { shooting: 52, driving: 62, defense: 58, rebounding: 55, stamina: 95 }, note: '打三场都不喘' },
  { name: '全能周', number: 9, hand: 'R', attrs: { shooting: 82, driving: 80, defense: 78, rebounding: 72, stamina: 76 }, note: '哪儿缺人补哪儿' },
  { name: '半场老炮', number: 6, hand: 'L', attrs: { shooting: 76, driving: 74, defense: 80, rebounding: 70, stamina: 74 }, note: '打了十年野球场' },
  { name: '老油条刘', number: 15, hand: 'R', attrs: { shooting: 60, driving: 58, defense: 62, rebounding: 56, stamina: 64 }, note: '样样稀松，样样能用' }
];

Page({
  data: {
    summary: '', meta: '', playersCount: 0, gamesCount: 0, seedCount: 0,
    presets: [], targetScore: 6, customInput: '', targetErr: '', targetHint: '',
    canStart: false, recent: [], emptyState: null,
    playersHint: '', lineupHint: '', statsHint: '',
    /* 资料库门户：Top10 榜单 + 我的球员摘要 */
    rankDims: (R && R.DIMS) || [], rankDim: 'overall', topRows: [], cacheText: '',
    mineHint: '未绑定 · 去认领或自创',
    mineSub: '认领 / 自创需管理员确认，在线版已开放',
    mineIcon: '?', mineBound: false,
    /* S15：新手三件事由 onboarding 组件承载，首页只负责触发刷新与打开向导 */
    loggedIn: false, onboardKey: 0, heroPrimary: '微信登录',
    bgTheme: 'hero',
    bgImage: (ASSETS && ASSETS.HERO_BG) || '',
    bgCurrent: 'hero',
    heroBg: (ASSETS && ASSETS.HERO_BG) || '',
    bgOptions: BG_OPTIONS, bgHasCustom: false, bgCustomSrc: '',
    bgPicker: { visible: false },

    bootErrors: REQUIRE_ERRORS.slice(0, 8),
    buildTag: BUILD_TAG
  },

  /* 真机加固：本地背景图若加载失败，退回 CSS 渐变，绝不留白 */
  onBgError: function () {
    this._bgFailed = true;
    try { this.setData({ bgImage: '', heroBg: '', bgTheme: 'navy' }); } catch (e) {}
  },
  onLoad: function () {},
  /* S15：组件要 attached 之后才存在，向导改在 onReady 由组件自己弹，避免 selectComponent 拿到 null */
  onReady: function () { try { this.maybeShowGuide(); } catch (e) { this.pushBootError('[onReady] ' + ((e && e.message) || e)); } },
  onShow: function () {
    /* 真机加固：把 App 启动期 + 页面 require 期捕获的错误显示到页面，避免白屏无从排查 */
    try {
      var app = getApp();
      var errs = (app && app.globalData && app.globalData.bootErrors) || [];
      var all = REQUIRE_ERRORS.concat(errs);
      if (all.length) this.setData({ bootErrors: all.slice(0, 8) });
    } catch (e) {}
    try { this.refresh(); } catch (e) { this.pushBootError('[refresh] ' + ((e && (e.stack || e.message)) || e)); }
    this.refreshCloud();
    try { this.loadMine(); } catch (e) { this.pushBootError('[mine] ' + ((e && (e.stack || e.message)) || e)); }
    /* 回到首页时让「新手三件事」重新读一次真实状态 */
    try { this.setData({ onboardKey: (this.data.onboardKey || 0) + 1 }); } catch (e) {}
  },

  /* S8c：真实绑定状态 —— 先用本机缓存秒显，再按云端会话 + claim 校正。
   * 首帧云端可能还没初始化完，失败时静默重试一次（1.5s），避免首屏停在「未绑定」。 */
  loadMine: async function (retry) {
    var self = this;
    try {
      var raw = wx.getStorageSync(MINE_KEY);
      if (raw) {
        var c = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (c && c.hint) self.applyMine(c, false);
      }
    } catch (e) {}
    if (!D) return false;
    try {
      var s = await D.getSession();
      if (!s || !D.uidOf(s)) {
        self.setData({ loggedIn: false });
        self.applyMine({ bound: false, icon: '?', hint: '未登录 · 去「我的」登录', sub: '登录后可认领现成球员或自创新球员' }, true);
        return true;
      }
      self.setData({ loggedIn: true });
      var claim = await D.getMyClaim();
      self.applyMine(mineOf(claim), true);
      return true;
    } catch (e) {
      if (!retry) {
        setTimeout(function () { try { self.loadMine(true); } catch (_) {} }, 1500);
      }
      return false;
    }
  },

  applyMine: function (o, save) {
    var bound = !!(o && o.bound);
    this.setData({
      mineBound: bound,
      mineIcon: (o && o.icon) || '?',
      mineHint: (o && o.hint) || '未绑定 · 去认领或自创',
      mineSub: (o && o.sub) || '认领 / 自创需管理员确认，在线版已开放',
      heroPrimary: this.data.loggedIn ? (bound ? '查看排行榜' : '认领我的球员') : '微信登录'
    });
    if (save) { try { wx.setStorageSync(MINE_KEY, JSON.stringify(o)); } catch (e) {} }
  },

  /* S2：先渲染缓存，后台拉取云端统一资料库后再刷新一次；失败自动降级本地库 */
  refreshCloud: function () {
    if (!R || typeof R.refresh !== 'function') return;
    try {
      R.refresh().then(this.refresh.bind(this)).catch(function (e) {
        try { this.pushBootError('[cloud] ' + ((e && e.message) || e)); } catch (_) {}
      }.bind(this));
    } catch (e) { this.pushBootError('[cloud] ' + ((e && e.message) || e)); }
  },

  pushBootError: function (msg) {
    try {
      var cur = (this.data && this.data.bootErrors) || [];
      if (cur.length >= 8) return;
      this.setData({ bootErrors: cur.concat([String(msg)]) });
    } catch (e) {}
  },

  refresh: function () {
    if (!U) { this.pushBootError('[refresh] utils/bhb.js 未加载，无法读取数据'); return; }
    /* 资料库人数以统一数据源为准；本地球员库仅作为离线降级 */
    let players = [];
    try { players = (R && R.listPlayers) ? R.listPlayers() : []; } catch (e) {}
    if (!players.length) players = U.PM.list();
    const gs = U.games();
    const st = U.settings();
    const recent = gs.slice()
      .sort(function (a, b) { return String(b.at || '').localeCompare(String(a.at || '')); })
      .slice(0, 5)
      .map(function (g) {
        return {
          id: g.id,
          date: U.fmtDateShort(g.at),
          homeName: (g.home && g.home.name) || '主队',
          awayName: (g.away && g.away.name) || '客队',
          homeScore: (g.score && g.score.home != null) ? g.score.home : 0,
          awayScore: (g.score && g.score.away != null) ? g.score.away : 0,
          winnerHome: g.winner === 'home',
          targetScore: g.targetScore || 6
        };
      });

    let emptyState = null;
    if (players.length === 0) {
      emptyState = {
        glyph: '＋', title: '还没有球员，先把球友拉进来',
        desc: '一键写入 ' + U.seedCount() + ' 名默认球员（含头像），或者录入你身边的球友。半场 4V4 至少需要 8 人。'
      };
    } else if (players.length < 8) {
      emptyState = {
        glyph: String(8 - players.length), title: '还差 ' + (8 - players.length) + ' 人就能开打',
        desc: '半场 4V4 需要两队各 4 人。'
      };
    }

    const presetActive = TARGET_PRESETS.indexOf(Number(st.targetScore)) >= 0;
    /* 资料库门户：榜单数据统一走 roster.js 封装（S2 切云端不改页面） */
    let topRows = [];
    try { topRows = R ? R.top(10, this.data.rankDim) : []; }
    catch (e) { this.pushBootError('[ranking.top] ' + ((e && e.message) || e)); }
    let cacheText = '';
    try { cacheText = (R && R.getCacheInfo && R.getCacheInfo().text) || ''; } catch (e) {}
    this.setData({
      topRows: topRows,
      cacheText: cacheText,
      summary: '资料库 ' + players.length + ' 人 · ' + ((R && R.getSource && R.getSource() === 'cloud') ? '云端统一数值' : '本地缓存预览') + ' · 社区打分更新',
      meta: players.length + ' 人 / ' + gs.length + ' 场',
      playersCount: players.length, gamesCount: gs.length, seedCount: U.seedCount(),
      presets: TARGET_PRESETS.map(function (v) { return { value: v, label: v + ' 分', active: v === Number(st.targetScore) }; }),
      targetScore: st.targetScore,
      targetHint: presetActive
        ? '范围 3–21；默认 6，参赛队 ≥4 时建议 5。先到即胜，无净胜分、无加时。'
        : '当前使用自定义目标分 ' + st.targetScore + ' 分',
      canStart: players.length >= 8,
      playersHint: players.length + ' 名球友 · 五维属性',
      lineupHint: players.length >= 8 ? '阵容已就绪，随时开打' : ('还差 ' + (8 - players.length) + ' 人'),
      statsHint: gs.length > 0 ? ('共 ' + gs.length + ' 场记录') : '还没有比赛记录',
      recent: recent,
      emptyState: emptyState
    });
    this.applyBg();
  },

  /* ---- 目标分 ---- */
  onPreset: function (e) {
    const v = Number(e.currentTarget.dataset.value);
    U.saveSettings({ targetScore: v });
    const s = U.state();
    if (s.setup) s.setup.targetScore = v;
    this.refresh();
  },
  onCustomInput: function (e) { this.setData({ customInput: e.detail.value }); },
  applyCustom: function () {
    const err = U.validate.targetScore(this.data.customInput);
    if (err) { this.setData({ targetErr: err }); return; }
    const v = Number(this.data.customInput);
    U.saveSettings({ targetScore: v });
    const s = U.state();
    if (s.setup) s.setup.targetScore = v;
    this.setData({ targetErr: '', customInput: '' });
    U.toast('目标分已设为 ' + v + ' 分', 'success');
    this.refresh();
  },

  /* ---- 入口 ---- */
  goLineup: function () { U.go('lineup'); },
  goRanking: function () { if (U) U.go('ranking'); },
  goMine: function () { if (U) U.go('mine'); },
  onRankDim: function (e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.rankDim) return;
    this.setData({ rankDim: key }, this.refresh.bind(this));
  },
  onCard: function (e) { U.go(e.currentTarget.dataset.route); },
  onRecent: function (e) {
    U.state().viewGameId = e.currentTarget.dataset.id;
    U.go('stats');
  },

  quickStart: function () {
    const players = U.PM.list();
    if (players.length < 8) { U.toast('球员不足 8 人，无法快速开局', 'error'); return; }
    const sorted = players.slice().sort(function (a, b) { return U.overall(b) - U.overall(a); });
    const ids = sorted.slice(0, 8).map(function (p) { return p.id; });
    const home = [], away = [];
    ids.forEach(function (id, i) { (i % 2 === 0 ? home : away).push(id); });
    const st = U.settings();
    U.state().setup = {
      home: { id: 'h', name: '滨河老炮', color: '#E11647', playerIds: home },
      away: { id: 'a', name: '白塔飞人', color: '#1D428A', playerIds: away },
      targetScore: st.targetScore, benchSize: 0, rotation: true, textOnly: false,
      mode: '4v4', rulesetId: 'halfcourt4v4', seed: null
    };
    U.state().series = null;
    U.go('match');
  },

  /* ---- 球员库操作 ---- */
  seedPlayers: function () { U.seedPlayers(); this.refresh(); },
  seedVirtual: function () {
    const list = U.PM.list();
    const names = {};
    list.forEach(function (p) { names[String(p.name).trim()] = true; });
    let added = 0, skipped = 0;
    VIRTUAL_PLAYERS.forEach(function (v) {
      if (names[v.name]) { skipped++; return; }
      try {
        U.PM.create({ name: v.name, number: v.number, hand: v.hand, hasAvatar: false, attrs: v.attrs, note: v.note });
        added++;
      } catch (e) {}
    });
    U.toast(added > 0
      ? ('已添加 ' + added + ' 名虚拟球员（跳过 ' + skipped + ' 个重名）')
      : '虚拟球员已经全部存在了', added > 0 ? 'success' : 'info');
    this.refresh();
  },
  wipePlayers: async function () {
    const players = U.PM.list();
    if (!players.length) { U.toast('球员库本来就是空的'); return; }
    const yes = await U.confirmDanger(
      '清空球员库？',
      '将删除全部 ' + players.length + ' 名球员及其头像。生涯统计与历史比赛记录不受影响，但相关球员会显示为「已删除球员」。此操作不可撤销。',
      '清空'
    );
    if (!yes) return;
    U.safeWrite(function () {
      players.forEach(function (p) { U.PM.remove(p.id); });
    }, '清空球员库');
    U.state().setup = null;
    U.toast('球员库已清空', 'success');
    this.refresh();
  },

  /* ---- 新手指引（S15：逻辑移入 onboarding 组件；首页只负责首次自动弹出与常驻入口）---- */
  maybeShowGuide: function () {
    var seen = false;
    try { seen = !!wx.getStorageSync('bhb.onboard.v1.seen'); } catch (e) {}
    if (seen) return;
    var c = this.selectComponent('#onboard');
    if (c && c.openGuide) c.openGuide();
  },
  openGuide: function () {
    var c = this.selectComponent('#onboard');
    if (c && c.openGuide) { c.openGuide(); return; }
    if (U) U.toast('正在加载向导，稍后重试', 'info');
  },

  /* Hero 主按钮随身份变化：未登录→一键登录；已登录未认领→去认领；已绑定→看榜单 */
  onHeroPrimary: function () {
    if (!this.data.loggedIn) {
      var c = this.selectComponent('#onboard');
      if (c && c.doLogin) { c.doLogin(); return; }
      this.goMine();
      return;
    }
    if (!this.data.mineBound) { this.goMine(); return; }
    this.goRanking();
  },

  /* ---- 背景设置 ---- */
  applyBg: function () {
    const st = U.settings();
    const bg = st.bg || 'hero';
    let bgImage = '';
    if (bg === 'hero') bgImage = this._bgFailed ? '' : ASSETS.HERO_BG;
    else if (bg === 'custom') bgImage = st.bgCustom || '';
    this.setData({
      bgTheme: (bg === 'hero' && this._bgFailed) ? 'navy' : bg,
      bgImage: bgImage, bgCurrent: bg,
      bgOptions: BG_OPTIONS, bgHasCustom: !!st.bgCustom,
      bgCustomSrc: st.bgCustom || ''
    });
  },
  openBgPicker: function () { this.setData({ 'bgPicker.visible': true }); },
  closeBgPicker: function () { this.setData({ 'bgPicker.visible': false }); },
  pickBg: function (e) {
    const v = e.currentTarget.dataset.value;
    if (v === 'custom' && !U.settings().bgCustom) { this.pickBgCustom(); return; }
    U.saveSettings({ bg: v });
    this.applyBg();
    this.setData({ 'bgPicker.visible': false });
  },
  pickBgCustom: function () {
    const self = this;
    const done = function (p) {
      U.saveSettings({ bg: 'custom', bgCustom: p });
      self.applyBg();
      self.setData({ 'bgPicker.visible': false });
      U.toast('已换成相册图片', 'success');
    };
    if (typeof wx.chooseMedia !== 'function') { U.toast('当前环境不支持选图', 'error'); return; }
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'],
      success: function (res) {
        const temp = (res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath) || '';
        if (!temp) return;
        /* 真机加固（2026-12-04）：wx.saveFile 已废弃，真机多版本调用失败→降级临时路径→
         * 重启后文件被清理、自定义背景丢失。改用 FileSystemManager.copyFileSync 持久化
         * 到 USER_DATA_PATH（与球员头像 applyAvatarPath 同一套可靠方案），失败仍回退 temp。 */
        let saved = temp;
        try {
          const fs = wx.getFileSystemManager();
          const dir = wx.env.USER_DATA_PATH + '/bg';
          try { fs.mkdirSync(dir, true); } catch (e) {}
          const dest = dir + '/bg_' + Date.now() + '.jpg';
          fs.copyFileSync(temp, dest);
          saved = dest;
        } catch (e) { saved = temp; }
        done(saved);
      },
      fail: function () {}
    });
  },

  noop: function () {}
});
