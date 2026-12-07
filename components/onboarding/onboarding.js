/* ===== components/onboarding —— 新手三件事 + 分步向导（S15）
 * 目标：新用户第一次登录后不用猜「我现在该点哪」。
 * 设计原则：
 *  1) 卡片由**真实状态**驱动（是否登录 / 是否认领 / 是否打过分），不写死文案；
 *  2) 每条待办只有一个动作按钮，点完即跳，不做成说明书；
 *  3) 三步都完成自动收成一行，可永久隐藏，不长期占屏；
 *  4) 隔离样式，只用 CSS 变量，不继承 app.wxss 公共类。
 */
var D = null;
try { D = require('../../utils/cloud-data.js'); } catch (e) { D = null; }

var HIDE_KEY = 'bhb.onboard.v1.hide';
var SEEN_KEY = 'bhb.onboard.v1.seen';
var PATH = {
  mine: '/pages/mine/mine',
  ranking: '/pages/ranking/ranking',
  players: '/pages/players/players',
  match: '/pages/match/match'
};

/* 四步向导：每步只讲「为什么 + 点哪里」，并给一个直达按钮 */
var GUIDE = [
  {
    title: '先登录，才有身份',
    lines: [
      '微信一键登录，不用注册、不填手机号。',
      '登录后才能认领球员、给自己打分。',
      '一个微信号只能认领或自创一名球员。'
    ],
    action: { text: '微信登录', type: 'login' }
  },
  {
    title: '认领你自己的球员',
    lines: [
      '在「球员库」或「我的」里找到你的名字，点「认领」。',
      '名单里没有你，就点「自创球员」，填姓名和初始五维。',
      '提交后等管理员确认（管理员本人认领即时通过）。'
    ],
    action: { text: '去认领', type: 'claim' }
  },
  {
    title: '看榜 & 给球员打分',
    lines: [
      '「排名」页有综合总榜，以及投射/突破/防守/篮板/耐力/传球六项单项榜。',
      '点开任意球员 → 点六维雷达图，就能给他打分（滑块起始值＝他现在的分数）。',
      '同一名球员 3 天只能打一次，所以请按真实感受打。'
    ],
    action: { text: '去看排名', type: 'ranking' }
  },
  {
    title: '想打球，再开模拟比赛',
    lines: [
      '「比赛」页排阵容就能开打：半场 4V4，所有进球 1 分。',
      '比赛结果只保存在本机，不会改动资料库里的任何数值。',
      '所以放心玩，资料库是大家的，比赛是你自己的。'
    ],
    action: { text: '去比赛页', type: 'match' }
  }
];

function nav(path) {
  wx.redirectTo({ url: path, fail: function () { wx.reLaunch({ url: path }); } });
}

function buildSteps(loggedIn, claimName, scoreCount) {
  return [
    {
      key: 'login', no: '1', title: '微信登录',
      desc: loggedIn ? '已登录' : '认领与打分都需要身份',
      done: !!loggedIn, action: loggedIn ? '' : '去登录'
    },
    {
      key: 'claim', no: '2', title: '认领你的球员',
      desc: claimName ? ('已绑定 · ' + claimName) : '从球员库认领，或自创一个',
      done: !!claimName, action: claimName ? '' : '去认领'
    },
    {
      key: 'score', no: '3', title: '给球员打个分',
      desc: scoreCount > 0 ? ('已打分 ' + scoreCount + ' 次') : '详情页点六维图即可打分',
      done: scoreCount > 0, action: scoreCount > 0 ? '' : '去看看'
    }
  ];
}

Component({
  properties: {
    /* 父页面 onShow 时递增，触发重新读取状态 */
    refreshKey: { type: Number, value: 0 }
  },

  data: {
    hiddenAll: false,
    loaded: false,
    collapsed: false,
    loggedIn: false,
    claimName: '',
    scoreCount: 0,
    doneCount: 0,
    allDone: false,
    steps: [],
    guideVisible: false,
    guideIdx: 0,
    guideTotal: GUIDE.length,
    guideDots: [0, 1, 2, 3],
    guideCurrent: GUIDE[0]
  },

  observers: {
    'refreshKey': function () { this.load(); }
  },

  lifetimes: {
    attached: function () {
      var hidden = false;
      try { hidden = !!wx.getStorageSync(HIDE_KEY); } catch (e) {}
      this.setData({ hiddenAll: hidden });
      this.load();
    }
  },

  methods: {
    /* 读取真实状态：登录 / 认领 / 打分数 */
    load: async function () {
      var self = this;
      if (!D) { self.apply(false, '', 0); return; }
      var loggedIn = false;
      var claimName = '';
      var scoreCount = 0;
      try {
        var s = await D.getSession();
        loggedIn = !!(s && D.uidOf(s));
      } catch (e) { loggedIn = false; }
      if (!loggedIn) { self.apply(false, '', 0); return; }
      try {
        var claim = await D.getMyClaim();
        if (claim && (claim.status === 'bound' || claim.status === 'approved') && claim.player) {
          claimName = String(claim.player.name || '');
        }
      } catch (e) {}
      try {
        var rows = await D.listMyScores();
        scoreCount = (rows && rows.length) || 0;
      } catch (e) {}
      self.apply(loggedIn, claimName, scoreCount);
    },

    apply: function (loggedIn, claimName, scoreCount) {
      var steps = buildSteps(loggedIn, claimName, scoreCount);
      var done = steps.filter(function (s) { return s.done; }).length;
      this.setData({
        loaded: true,
        loggedIn: !!loggedIn,
        claimName: claimName || '',
        scoreCount: scoreCount || 0,
        steps: steps,
        doneCount: done,
        allDone: done === steps.length
      });
      /* 全完成时只自动收起一次；之后用户点「展开」不再被强行折回 */
      if (done === steps.length && !this._autoCollapsed) {
        this._autoCollapsed = true;
        this.setData({ collapsed: true });
      }
    },

    toggle: function () { this.setData({ collapsed: !this.data.collapsed }); },

    noop: function () {},

    /* 永久隐藏（全完成时才给这个按钮） */
    hideAll: function () {
      var self = this;
      wx.showModal({
        title: '隐藏新手引导',
        content: '之后可在首页「新手向导」重新查看。',
        confirmText: '隐藏',
        success: function (res) {
          if (!res.confirm) return;
          try { wx.setStorageSync(HIDE_KEY, true); } catch (e) {}
          self.setData({ hiddenAll: true });
        }
      });
    },

    /* 单步动作 */
    onStep: async function (e) {
      var key = e.currentTarget.dataset.key;
      if (key === 'login') { this.doLogin(); return; }
      if (key === 'claim') { nav(PATH.mine); return; }
      if (key === 'score') { nav(PATH.ranking); return; }
    },

    doLogin: async function () {
      if (!D) return;
      wx.showLoading({ title: '登录中', mask: true });
      try {
        await D.signIn();
        wx.hideLoading();
        wx.showToast({ title: '登录成功', icon: 'success' });
        await this.load();
      } catch (err) {
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '登录失败', icon: 'none' });
      }
    },

    /* ---- 向导 ---- */
    openGuide: function () {
      this.setData({ guideVisible: true, guideIdx: 0, guideCurrent: GUIDE[0] });
    },
    guideStep: function (idx) {
      idx = Math.max(0, Math.min(GUIDE.length - 1, idx));
      this.setData({ guideIdx: idx, guideCurrent: GUIDE[idx] });
    },
    guideNext: function () {
      if (this.data.guideIdx >= GUIDE.length - 1) { this.guideFinish(); return; }
      this.guideStep(this.data.guideIdx + 1);
    },
    guidePrev: function () { this.guideStep(this.data.guideIdx - 1); },
    guideClose: function () { this.guideFinish(); },
    guideFinish: function () {
      try { wx.setStorageSync(SEEN_KEY, Date.now()); } catch (e) {}
      this.setData({ guideVisible: false });
    },
    guideAction: async function () {
      var a = this.data.guideCurrent && this.data.guideCurrent.action;
      if (!a) return;
      if (a.type === 'login') {
        this.guideFinish();
        await this.doLogin();
        return;
      }
      this.guideFinish();
      if (a.type === 'claim') { nav(PATH.mine); return; }
      if (a.type === 'ranking') { nav(PATH.ranking); return; }
      if (a.type === 'match') { nav(PATH.match); return; }
      if (a.type === 'players') { nav(PATH.players); }
    }
  }
});
