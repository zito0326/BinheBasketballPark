/* ===== pages/mine —— 我的（S2 在线资料库） =====
 * 登录 / 认领 / 自创 / 我的球员 / L2 资料 / 打分 / 数值历史 / 管理员入口。
 * 顶层 require 全部 try/catch，避免真机模块加载失败导致页面不注册（白屏）。 */
var REQUIRE_ERRORS = [];
var U = null;
var D = null;
var R = null;
try { U = require('../../utils/bhb.js'); }
catch (e) { REQUIRE_ERRORS.push('[bhb.js] ' + ((e && (e.stack || e.message)) || String(e))); }
try { D = require('../../utils/cloud-data.js'); }
catch (e) { REQUIRE_ERRORS.push('[cloud-data.js] ' + ((e && (e.stack || e.message)) || String(e))); }
try { R = require('../../utils/roster.js'); }
catch (e) { REQUIRE_ERRORS.push('[roster.js] ' + ((e && (e.stack || e.message)) || String(e))); }
var CM = null;
try { CM = require('../../utils/comments.js'); }
catch (e) { REQUIRE_ERRORS.push('[comments.js] ' + ((e && (e.stack || e.message)) || String(e))); }

var BUILD_TAG = 'BUILD-20261206-s15';
var DIMS = (D && D.DIMS) || ['shooting', 'driving', 'defense', 'rebounding', 'stamina'];
/* S13：评价/打分面板为六维（五维 + 传球）；自创新球员仍按五维填基础分 */
var DIMS6 = (D && D.DIMS6) || DIMS.concat(['passing']);
var DIM_LABELS = {
  shooting: '投射', driving: '突破', defense: '防守',
  rebounding: '篮板', stamina: '耐力', passing: '传球'
};
var HAND_OPTIONS = [{ value: 'R', label: '右手' }, { value: 'L', label: '左手' }, { value: 'B', label: '双利手' }];

function emptyScores() {
  var o = {};
  DIMS.forEach(function (k) { o[k] = 70; });
  return o;
}
function statusText(s) {
  return ({ pending: '待管理员确认', bound: '已绑定', rejected: '已被拒绝', unbound: '已解绑' })[s] || (s || '未认领');
}
function errText(e) { return String((e && e.message) || e || '操作失败'); }

Page({
  data: {
    features: [
      { key: 'profile', icon: '资', title: '我的球员资料', desc: '姓名 / 位置 / 头像 / 简介，每日限改 3 次' },
      { key: 'self', icon: '评', title: '球员自评', desc: '给自己的五维打分，异常差异进入管理员复核' },
      { key: 'score', icon: '他', title: '给其他球员打分', desc: '同一球员 3 天只能打一次' },
      { key: 'scores', icon: '录', title: '我的打分记录', desc: '查看打过分的对象与分数' },
      { key: 'history', icon: '迹', title: '数值变化历史', desc: '查看社区打分驱动的变化' }
    ],
    bootErrors: REQUIRE_ERRORS.slice(0, 8),
    buildTag: BUILD_TAG,
    authState: 'checking',
    user: null,
    isAdmin: false,
    claim: null,
    claimText: '',
    claimPlayerKey: '',
    claimName: '',
    panel: '',
    panelTitle: '',
    dims: [],
    handOptions: HAND_OPTIONS,
    players: [],
    playerIndex: 0,
    targetKey: '',
    cooldownText: '',
    create: { name: '', number: '0', handIndex: 0, scores: emptyScores(), avatar: '' },
    profile: { name: '', position: '', bio: '', avatar: '', used: 0, limit: 3 },
    scores: emptyScores(),
    /* S12：进入打分时的基线（= 该球员当前分数），用于「没改动不提交」判断 */
    scoreBase: emptyScores(),
    scoreRows: [],
    historyRows: [],
    historyPoints: [],
    historyChangeText: '',
    busy: false
  },

  onLoad: function (options) {
    /* 打分面板用六维；自创新球员的 scores 仍五维 */
    var dims = DIMS6.map(function (k) { return { key: k, label: DIM_LABELS[k] || k }; });
    this.setData({ dims: dims, scores: emptyScores(), 'create.scores': emptyScores() });
    /* 球员库点「认领」会带着 claim=<id>&name=<名字> 跳转过来，直接落到认领确认面板 */
    var q = options || {};
    if (q.claim) {
      var id = q.claim, nm = '';
      try { id = decodeURIComponent(q.claim); } catch (e) {}
      try { nm = q.name ? decodeURIComponent(q.name) : ''; } catch (e) {}
      this.setData({
        panel: 'claim', panelTitle: '认领球员',
        claimPlayerKey: id, claimName: nm || id,
        'create.playerKey': id
      });
    }
  },

  onShow: function () {
    try {
      var app = getApp();
      var errs = (app && app.globalData && app.globalData.bootErrors) || [];
      var all = REQUIRE_ERRORS.concat(errs);
      if (all.length) this.setData({ bootErrors: all.slice(0, 8) });
    } catch (e) {}
    this.restore();
    if (R && typeof R.refresh === 'function') {
      try { R.refresh().then(this.loadPlayers.bind(this)).catch(function () {}); } catch (e) {}
    } else this.loadPlayers();
  },

  pushBootError: function (msg) {
    try {
      var cur = (this.data && this.data.bootErrors) || [];
      if (cur.length >= 8) return;
      this.setData({ bootErrors: cur.concat([String(msg)]) });
    } catch (e) {}
  },

  loadPlayers: function () {
    if (!R || typeof R.listPlayers !== 'function') return;
    try {
      var list = R.listPlayers().map(function (p) {
        return { id: p.id, name: p.name, number: p.number, pos: p.position || '' };
      });
      this.setData({ players: list });
    } catch (e) { this.pushBootError('[players] ' + errText(e)); }
  },

  restore: async function () {
    if (!D) { this.setData({ authState: 'signed-out' }); return; }
    this.setData({ authState: 'checking' });
    try {
      var session = await D.getSession();
      if (!session || !D.uidOf(session)) { this.setData({ authState: 'signed-out', claim: null }); return; }
      var admin = await D.isAdmin();
      /* S7：与评价同一套昵称（本机昵称 → 登录昵称 → 球友+uid末4），避免资料页与评论区名字不一致 */
      var nick = (session.user && session.user.name) || '球友';
      try { if (CM && CM.myName) nick = await CM.myName(session); } catch (e2) {}
      this.setData({
        authState: 'signed-in',
        isAdmin: admin,
        user: {
          name: nick,
          uidShort: D.uidOf(session).slice(0, 8)
        }
      });
      await this.loadClaim();
    } catch (e) {
      this.pushBootError('[restore] ' + errText(e));
      this.setData({ authState: 'signed-out' });
    }
  },

  loadClaim: async function () {
    try {
      var claim = await D.getMyClaim();
      var p = claim && claim.player;
      var text = claim ? statusText(claim.status) : '未认领';
      if (p) text += ' · ' + p.name;
      this.setData({
        claim: claim ? {
          id: claim.id, status: claim.status, playerKey: claim.player_key,
          player: p ? { id: p.id, name: p.name, overall: U ? U.overall(p) : 0 } : null
        } : null,
        claimText: text
      });
    } catch (e) { this.pushBootError('[claim] ' + errText(e)); }
  },

  onLogin: async function () {
    if (!D) return;
    this.setData({ busy: true });
    try {
      await D.signIn();
      U && U.toast('登录成功', 'success');
      await this.restore();
      /* S15：新用户登录后最容易卡住的一步是「不知道该干嘛」——直接指出下一步 */
      var c = this.data.claim;
      if (!c || c.status === 'rejected' || c.status === 'unbound') {
        setTimeout(function () {
          wx.showModal({
            title: '下一步：认领你的球员',
            content: '在下面的「认领或自创球员」里找到你的名字点「认领」；名单里没有你就点「自创球员」。提交后等管理员确认。',
            showCancel: false,
            confirmText: '知道了'
          });
        }, 600);
      }
    } catch (e) { U && U.toast(errText(e), 'error'); }
    this.setData({ busy: false });
  },

  onLogout: async function () {
    if (!D) return;
    await D.signOut();
    /* S8c：清掉首页「我的球员」缓存，避免退出后首页还留着上一个账号的绑定名 */
    try { wx.removeStorageSync('bhb.mine.v1'); } catch (e) {}
    this.setData({ authState: 'signed-out', claim: null, isAdmin: false, panel: '' });
    U && U.toast('已退出登录', 'success');
  },

  /* S8b：账号昵称 = 评价作者名的唯一来源。
   * 改完立刻同步到本人已发的实名评价（匿名评价与「球员本人回复」不跟改），
   * 这样「我的」页显示什么，评价区就显示什么。
   */
  editNick: async function () {
    var self = this;
    if (!CM || typeof CM.setMyName !== 'function') {
      U && U.toast('当前版本不支持改昵称');
      return;
    }
    var cur = String((this.data.user && this.data.user.name) || '');
    wx.showModal({
      title: '改署名',
      editable: true,
      placeholderText: CM.NICK_MIN + '-' + CM.NICK_MAX + ' 个字，留空＝用球员名',
      content: cur.indexOf('球友') === 0 ? '' : cur,
      success: async function (res) {
        if (!res || !res.confirm) return;
        /* 留空：撤掉手动昵称，回到默认署名（认领球员姓名） */
        if (!String(res.content || '').trim() && typeof CM.clearMyName === 'function') {
          try {
            var d = await CM.clearMyName();
            self.setData({ 'user.name': d });
            U && U.toast('已恢复默认署名', 'success');
          } catch (e) { U && U.toast('已恢复默认署名', 'success'); }
          return;
        }
        try {
          var n = CM.setMyName(res.content);
          self.setData({ 'user.name': n });
          try {
            if (CM.syncName) await CM.syncName(n);
          } catch (e2) { /* 云端未登录/断网：本机已生效，下次进详情可重试 */ }
          U && U.toast('昵称已保存', 'success');
        } catch (e) {
          U && U.toast((e && e.message) || '昵称不合法', 'error');
        }
      }
    });
  },

  /* ---- 面板 ---- */
  openPanel: async function (e) {
    var key = e.currentTarget.dataset.key || e.currentTarget.dataset.panel;
    if (!key) return;
    if (key === 'admin') { U && U.go('admin'); return; }
    if (key === 'profile') { await this.openProfile(); return; }
    if (key === 'self') { await this.openScore(this.data.claim && this.data.claim.playerKey, true); return; }
    if (key === 'score') { await this.openScore('', false); return; }
    if (key === 'scores') { await this.openScores(); return; }
    if (key === 'history') { await this.openHistory(); return; }
    this.setData({ panel: key, panelTitle: '认领 / 自创球员' });
  },

  claimPlayer: function (e) {
    var id = e.currentTarget.dataset.id;
    var name = '';
    (this.data.players || []).forEach(function (p) { if (p.id === id) name = p.name; });
    this.setData({
      panel: 'claim', panelTitle: '认领球员',
      claimPlayerKey: id, claimName: name || id,
      'create.playerKey': id
    });
  },

  submitClaimExisting: async function (e) {
    var id = e.currentTarget.dataset.id;
    if (!D || !id) return;
    this.setData({ busy: true });
    try {
      var out = await D.submitClaim({ playerKey: id });
      /* 管理员认领自己的球员时，直接走服务端审批并留审计，避免卡在“待确认”无入口 */
      if (this.data.isAdmin && out && out.claim && out.claim.id) {
        await D.claimAction(out.claim.id, 'approve');
        U && U.toast('已认领并绑定', 'success');
      } else {
        U && U.toast('已提交认领，等待管理员确认', 'success');
      }
      this.setData({ panel: '' });
      /* 认领成功后署名来源变了（默认用球员名），清缓存让「我的」与评价区立刻一致 */
      try { if (CM && CM.clearClaimName) CM.clearClaimName(); } catch (e2) {}
      await this.restore();
    } catch (err) { U && U.toast(errText(err), 'error'); }
    this.setData({ busy: false });
  },

  closePanel: function () { this.setData({ panel: '' }); },

  /* ---- 自创 ---- */
  onInput: function (e) {
    var k = e.currentTarget.dataset.k;
    if (!k) return;
    var patch = {};
    patch[k] = e.detail.value;
    this.setData(patch);
  },

  onHand: function (e) {
    var i = Number(e.detail.value) || 0;
    this.setData({ 'create.handIndex': i });
  },

  onScoreInput: function (e) {
    var dim = e.currentTarget.dataset.dim;
    var v = Number(e.detail.value);
    var patch = {};
    patch['scores.' + dim] = v;
    patch['create.scores.' + dim] = v;
    this.setData(patch);
  },

  chooseAvatar: function () {
    var self = this;
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sourceType: ['album', 'camera'],
      success: function (res) {
        var path = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!path) return;
        var saved = path;
        try {
          var fs = wx.getFileSystemManager();
          var dir = wx.env.USER_DATA_PATH + '/avatars';
          try { fs.mkdirSync(dir, true); } catch (e) {}
          saved = dir + '/mine_' + Date.now() + '.jpg';
          fs.copyFileSync(path, saved);
        } catch (e) { saved = path; }
        self.setData({ 'create.avatar': saved, 'profile.avatar': saved });
      },
      fail: function () {}
    });
  },

  submitCreate: async function () {
    var c = this.data.create;
    var name = String(c.name || '').trim();
    if (!name) { U && U.toast('请填写球员姓名', 'error'); return; }
    if (!D) return;
    this.setData({ busy: true });
    try {
      await D.submitClaim({
        name: name, number: Number(c.number) || 0,
        hand: HAND_OPTIONS[c.handIndex || 0].value,
        attrs: c.scores, note: '', avatar: c.avatar
      });
      U && U.toast('已提交自创球员，等待管理员确认', 'success');
      this.setData({ panel: '' });
      try { if (CM && CM.clearClaimName) CM.clearClaimName(); } catch (e2) {}
      await this.loadClaim();
    } catch (e) { U && U.toast(errText(e), 'error'); }
    this.setData({ busy: false });
  },

  /* ---- L2 资料 ---- */
  openProfile: async function () {
    var claim = this.data.claim;
    if (!claim || claim.status !== 'bound' || !claim.player) {
      U && U.toast('绑定球员后才能修改资料', 'error');
      return;
    }
    var p = claim.player;
    var patch = {
      panel: 'profile', panelTitle: '我的球员资料',
      'profile.name': p.name || '', 'profile.position': p.position || '',
      'profile.bio': p.bio || '', 'profile.avatar': p.avatar || ''
    };
    try {
      var st = await D.myProfileStatus(claim.playerKey);
      patch['profile.used'] = st.used;
      patch['profile.limit'] = st.limit;
    } catch (e) {}
    this.setData(patch);
  },

  submitProfile: async function () {
    var claim = this.data.claim;
    if (!claim || !D) return;
    this.setData({ busy: true });
    try {
      await D.updateProfile(claim.playerKey, this.data.profile);
      U && U.toast('资料已保存', 'success');
      this.setData({ panel: '' });
      /* 球员名变了：默认署名要跟着变 */
      try { if (CM && CM.clearClaimName) CM.clearClaimName(); } catch (e2) {}
      await this.restore();
    } catch (e) { U && U.toast(errText(e), 'error'); }
    this.setData({ busy: false });
  },

  /* ---- 打分 ---- */
  openScore: async function (targetKey, isSelf) {
    if (!D) return;
    var claim = this.data.claim;
    if (!claim || claim.status !== 'bound') { U && U.toast('只有已绑定球员才能打分', 'error'); return; }
    var key = targetKey || (this.data.players[this.data.playerIndex] && this.data.players[this.data.playerIndex].id) || '';
    /* S12：起始值＝被打分球员当前分数，不再固定 70 */
    var vals = emptyScores();
    try {
      var cur = await D.currentScores(key);
      if (cur) DIMS6.forEach(function (k) { if (isFinite(Number(cur[k]))) vals[k] = Math.round(Number(cur[k])); });
    } catch (e) {}
    this.setData({
      panel: 'score', panelTitle: isSelf ? '球员自评' : '给其他球员打分',
      targetKey: key, isSelf: !!isSelf, scores: vals, scoreBase: Object.assign({}, vals)
    });
    await this.updateCooldown();
  },

  onPickPlayer: async function (e) {
    var i = Number(e.detail.value) || 0;
    var p = this.data.players[i];
    var key = p ? p.id : '';
    var vals = emptyScores();
    try {
      var cur = await D.currentScores(key);
      if (cur) DIMS6.forEach(function (k) { if (isFinite(Number(cur[k]))) vals[k] = Math.round(Number(cur[k])); });
    } catch (err) {}
    this.setData({ playerIndex: i, targetKey: key, scores: vals, scoreBase: Object.assign({}, vals) });
    await this.updateCooldown();
  },

  updateCooldown: async function () {
    if (!D || !this.data.targetKey) { this.setData({ cooldownText: '' }); return; }
    try {
      var left = await D.scoreCooldownLeft(this.data.targetKey);
      this.setData({ cooldownText: left > 0 ? ('冷却中，剩余 ' + Math.ceil(left / 86400000) + ' 天') : '可对这名球员打分' });
    } catch (e) { this.setData({ cooldownText: '' }); }
  },

  submitScore: async function () {
    if (!D || !this.data.targetKey) { U && U.toast('请选择球员', 'error'); return; }
    /* S12：起始值＝当前分数，若一个维度都没改就不提交，避免白白消耗 3 天冷却 */
    var base = this.data.scoreBase || {};
    var changed = DIMS6.some(function (k) {
      return Number(this.data.scores[k]) !== Number(base[k]);
    }, this);
    if (!changed) { U && U.toast('没有改动，无需提交'); return; }
    this.setData({ busy: true });
    try {
      var r = await D.submitScore(this.data.targetKey, this.data.scores, !!this.data.isSelf);
      U && U.toast(r.needsReview ? '已提交，自评差异较大，等待管理员复核' : '打分已提交', 'success');
      this.setData({ panel: '' });
      await this.restore();
    } catch (e) { U && U.toast(errText(e), 'error'); }
    this.setData({ busy: false });
  },

  openScores: async function () {
    if (!D) return;
    this.setData({ panel: 'scores', panelTitle: '我的打分记录' });
    try {
      var rows = await D.listMyScores();
      this.setData({
        scoreRows: rows.map(function (r) {
          return {
            id: r.id, target: r.targetKey, at: U ? U.fmtDateShort(r.createdAt) : r.createdAt,
            /* S13：六维展示，老记录没有传球就不显示该项 */
            values: DIMS6.filter(function (k) {
              return r.scores && isFinite(Number(r.scores[k]));
            }).map(function (k) { return (DIM_LABELS[k] || k) + ' ' + r.scores[k]; }).join(' / '),
            tag: r.needsReview ? (r.reviewed ? (r.reviewResult === 'approved' ? '已复核' : '已驳回') : '待复核') : (r.isSelf ? '自评' : '他评')
          };
        })
      });
    } catch (e) { U && U.toast(errText(e), 'error'); }
  },

  openHistory: async function () {
    var claim = this.data.claim;
    if (!claim || !claim.playerKey) { U && U.toast('还没有绑定球员', 'error'); return; }
    this.setData({ panel: 'history', panelTitle: '数值变化历史' });
    try {
      var rows = await D.listHistory(claim.playerKey);
      var points = rows.slice(-10).map(function (h) {
        var label = '';
        try { label = U ? U.fmtDateShort(h.at) : String(h.at || '').slice(5, 10); } catch (e) { label = ''; }
        return { value: Number(h.overall) || 0, label: label };
      });
      var change = '';
      if (rows.length >= 2) {
        var d = Math.round((Number(rows[rows.length - 1].overall) || 0) - (Number(rows[0].overall) || 0));
        change = d > 0 ? ('累计 +' + d) : (d < 0 ? ('累计 ' + d) : '累计持平');
      }
      this.setData({
        historyPoints: points,
        historyChangeText: change,
        historyRows: rows.slice().reverse().map(function (h) {
          return { at: U ? U.fmtDateShort(h.at) : h.at, overall: h.overall, values: h.attrs || {} };
        })
      });
    } catch (e) { U && U.toast(errText(e), 'error'); }
  },

  goRanking: function () { if (U) U.go('ranking'); },
  goPlayers: function () { if (U) U.go('players'); },
  noop: function () {}
});
