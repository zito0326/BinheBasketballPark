/* ===== pages/admin —— 管理员控制台（S2） =====
 * 仅 bhb_is_admin() 为 true 的用户可见可用；所有操作由服务端 RPC + RLS 双重校验并写审计。 */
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
/* S13：打分复核为六维（五维 + 传球） */
var DIMS6 = (D && D.DIMS6) || DIMS.concat(['passing']);
var DIM_LABELS = { shooting: '投射', driving: '突破', defense: '防守', rebounding: '篮板', stamina: '耐力', passing: '传球' };
function errText(e) { return String((e && e.message) || e || '操作失败'); }

Page({
  data: {
    bootErrors: REQUIRE_ERRORS.slice(0, 8),
    buildTag: BUILD_TAG,
    authorized: false,
    checking: true,
    tab: 'claims',
    claims: [],
    reviews: [],
    audit: [],
    /* S6 评论审核：默认只看已隐藏（这是需要处置的那一批） */
    comments: [],
    commentMode: 'hidden',
    commentLoading: false,
    commentBusyId: 0,
    commentError: '',
    commentCounts: { hidden: 0, visible: 0 },
    players: [],
    playerIndex: 0,
    targetKey: '',
    attrs: {},
    stamina: 60,
    dims: [],
    busy: false
  },

  onLoad: function (options) {
    var o = {};
    DIMS.forEach(function (k) { o[k] = 60; });
    /* 支持从球员库「管理工具 → 评论审核」带 ?tab=comments 直接定位 */
    var tab = (options && options.tab) || '';
    var allow = ['claims', 'reviews', 'attrs', 'comments', 'audit'];
    this.setData({
      dims: DIMS.map(function (k) { return { key: k, label: DIM_LABELS[k] || k }; }),
      attrs: o,
      tab: allow.indexOf(tab) >= 0 ? tab : 'claims'
    });
  },

  onShow: function () { this.restore(); },

  restore: async function () {
    if (!D) { this.setData({ checking: false, authorized: false }); return; }
    this.setData({ checking: true });
    try {
      var ok = await D.isAdmin();
      this.setData({ authorized: ok, checking: false });
      if (ok) await this.loadAll();
    } catch (e) {
      this.pushBootError(errText(e));
      this.setData({ authorized: false, checking: false });
    }
  },

  pushBootError: function (msg) {
    var cur = (this.data && this.data.bootErrors) || [];
    if (cur.length >= 8) return;
    this.setData({ bootErrors: cur.concat([String(msg)]) });
  },

  loadAll: async function () {
    await Promise.all([this.loadClaims(), this.loadReviews(), this.loadAudit(), this.loadPlayers(), this.loadComments()]);
  },

  loadClaims: async function () {
    try {
      var rows = await D.listClaims();
      this.setData({
        claims: rows.map(function (r) {
          return {
            id: r.id, status: r.status, playerKey: r.player_key || '—',
            displayName: r.display_name || '', at: U ? U.fmtDateShort(r.created_at) : r.created_at
          };
        })
      });
    } catch (e) { U && U.toast(errText(e), 'error'); }
  },

  loadReviews: async function () {
    try {
      var rows = await D.listReviewScores();
      this.setData({
        reviews: rows.map(function (r) {
          var vals = r.scores || {};
          return {
            id: r.id, target: r.target_key, scorer: r.scorer_uid ? String(r.scorer_uid).slice(0, 8) : '',
            values: DIMS6.filter(function (k) { return isFinite(Number(vals[k])); })
              .map(function (k) { return (DIM_LABELS[k] || k) + ' ' + vals[k]; }).join(' / '),
            at: U ? U.fmtDateShort(r.created_at) : r.created_at
          };
        })
      });
    } catch (e) { U && U.toast(errText(e), 'error'); }
  },

  loadAudit: async function () {
    try {
      var rows = await D.listAudit();
      this.setData({
        audit: rows.map(function (r) {
          return { id: r.id, action: r.action, target: r.target || '', at: U ? U.fmtDateShort(r.created_at) : r.created_at };
        })
      });
    } catch (e) { U && U.toast(errText(e), 'error'); }
  },

  loadPlayers: async function () {
    if (!R) return;
    try {
      await R.refresh();
      var list = R.listPlayers().map(function (p) {
        return { id: p.id, name: p.name, overall: U ? U.overall(p) : 0 };
      });
      this.setData({ players: list });
      if (list.length) this.pickByIndex(0);
    } catch (e) {}
  },

  pickByIndex: function (i) {
    var p = this.data.players[i];
    if (!p || !R) return;
    var full = R.find(p.id);
    var attrs = {};
    DIMS.forEach(function (k) { attrs[k] = (full && full.attrs && full.attrs[k]) || 60; });
    this.setData({
      playerIndex: i, targetKey: p.id, attrs: attrs,
      stamina: (full && full.staminaMax) || attrs.stamina || 60
    });
  },

  onPickPlayer: function (e) { this.pickByIndex(Number(e.detail.value) || 0); },

  onAttrInput: function (e) {
    var dim = e.currentTarget.dataset.dim;
    var patch = {};
    patch['attrs.' + dim] = Number(e.detail.value);
    this.setData(patch);
  },

  onStamina: function (e) { this.setData({ stamina: Number(e.detail.value) }); },

  onTab: function (e) { this.setData({ tab: e.currentTarget.dataset.tab }); },

  /* ===== S6 评论审核 =====
   * 只读服务端（RLS 读不到 hidden，故走 bhb_admin_comment_list），恢复复用 bhb_admin_comment_hide(id,false)。
   * 动作成功后重拉当前视图并同步两档计数，保证「隐藏→恢复」后不会再出现在已隐藏列表里。 */
  loadComments: async function () {
    if (!CM) { this.setData({ commentError: '评论模块未加载' }); return; }
    this.setData({ commentLoading: true, commentError: '' });
    try {
      var out = await CM.adminList(this.data.commentMode, 80);
      this.setData({
        comments: out.items.map(function (v) {
          var p = R ? R.find(v.playerKey) : null;
          return {
            id: v.id, playerKey: v.playerKey,
            playerName: (p && p.name) || v.playerKey,
            author: v.author, content: v.content, likes: v.likes,
            owner: v.owner, anon: v.anon, replyTo: v.replyTo, hidden: v.hidden,
            stamp: v.stamp
          };
        }),
        commentCounts: { hidden: out.hidden, visible: out.visible }
      });
    } catch (e) {
      this.setData({ commentError: errText(e), comments: [] });
    }
    this.setData({ commentLoading: false });
  },

  onCommentMode: function (e) {
    var mode = e.currentTarget.dataset.mode === 'visible' ? 'visible' : 'hidden';
    if (mode === this.data.commentMode) return;
    this.setData({ commentMode: mode, comments: [] });
    this.loadComments();
  },

  toggleComment: async function (e) {
    if (!CM || this.data.commentBusyId) return;
    var id = Number(e.currentTarget.dataset.id) || 0;
    var nextHidden = e.currentTarget.dataset.next === 'true';
    if (!id) return;
    var self = this;
    this.setData({ commentBusyId: id });
    try {
      /* hide() 内部已清空本机评论缓存并让社会统计失效，页面无需二次处理 */
      await CM.hide(id, nextHidden);
      U && U.toast(nextHidden ? '已隐藏' : '已恢复显示', 'success');
      await self.loadComments();
    } catch (err) {
      U && U.toast(errText(err), 'error');
    }
    this.setData({ commentBusyId: 0 });
  },

  doClaim: async function (e) {
    var id = e.currentTarget.dataset.id;
    var action = e.currentTarget.dataset.action;
    this.setData({ busy: true });
    try {
      await D.claimAction(id, action);
      U && U.toast('已处理', 'success');
      await this.loadClaims();
      await this.loadAll();
    } catch (err) { U && U.toast(errText(err), 'error'); }
    this.setData({ busy: false });
  },

  doReview: async function (e) {
    var id = e.currentTarget.dataset.id;
    var approve = e.currentTarget.dataset.approve === 'true';
    this.setData({ busy: true });
    try {
      await D.reviewScore(id, approve);
      U && U.toast(approve ? '已通过复核' : '已驳回', 'success');
      await this.loadReviews();
      await this.loadAudit();
    } catch (err) { U && U.toast(errText(err), 'error'); }
    this.setData({ busy: false });
  },

  saveAttrs: async function () {
    if (!this.data.targetKey || !D) return;
    this.setData({ busy: true });
    try {
      var full = R ? R.find(this.data.targetKey) : null;
      await D.setAttrs(this.data.targetKey, this.data.attrs, (full && full.attr20) || {}, this.data.stamina, (full && full.baseAttrs) || null);
      U && U.toast('数值已更新并写入审计', 'success');
      await this.loadPlayers();
      await this.loadAudit();
    } catch (e) { U && U.toast(errText(e), 'error'); }
    this.setData({ busy: false });
  },

  goMine: function () { if (U) U.go('mine'); },
  noop: function () {}
});
