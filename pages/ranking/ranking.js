/* ===== pages/ranking —— 球员排行榜（S3-Polish） =====
 * 综合总榜 + 五维分榜；数据源统一走 utils/roster.js（云端 + 缓存 + 本机降级）。
 * S3 新增：名次趋势箭头、缓存新鲜度、球员详情数值变化折线图。
 * 真机加固沿用首页：顶层 require 全部 try/catch。 */
var REQUIRE_ERRORS = [];
var U = null;
var R = null;
try { U = require('../../utils/bhb.js'); }
catch (e) { REQUIRE_ERRORS.push('[bhb.js] ' + ((e && (e.stack || e.message)) || String(e))); }
try { R = require('../../utils/roster.js'); }
catch (e) { REQUIRE_ERRORS.push('[roster.js] ' + ((e && (e.stack || e.message)) || String(e))); }
var D = null;
try { D = require('../../utils/cloud-data.js'); }
catch (e) { REQUIRE_ERRORS.push('[cloud-data.js] ' + ((e && (e.stack || e.message)) || String(e))); }

var BUILD_TAG = 'BUILD-20261206-s15';
var FALLBACK_DIMS = [
  { key: 'overall', label: '综合' }, { key: 'shooting', label: '投射' },
  { key: 'driving', label: '突破' }, { key: 'defense', label: '防守' },
  { key: 'rebounding', label: '篮板' }, { key: 'stamina', label: '耐力' },
  { key: 'popularity', label: '人气' }
];

/* S3：历史记录 → 折线图点位（最多 10 个），无历史时返回空数组 */
function historyPoints(history) {
  if (!Array.isArray(history) || !history.length) return [];
  return history.slice(-10).map(function (h) {
    var label = '';
    try { label = U ? U.fmtDateShort(h.at) : String(h.at || '').slice(5, 10); } catch (e) { label = ''; }
    return { value: Number(h.overall) || 0, label: label };
  });
}
function historyChange(history) {
  if (!Array.isArray(history) || history.length < 2) return '';
  var first = Number(history[0].overall) || 0;
  var last = Number(history[history.length - 1].overall) || 0;
  var d = Math.round(last - first);
  if (d > 0) return '累计 +' + d;
  if (d < 0) return '累计 ' + d;
  return '累计持平';
}

Page({
  data: {
    dims: (R && R.DIMS) || FALLBACK_DIMS,
    dim: 'overall',
    rows: [],
    cacheText: '',
    detail: { visible: false },
    isAdmin: false,
    popEmpty: false,
    bootErrors: REQUIRE_ERRORS.slice(0, 8),
    buildTag: BUILD_TAG
  },

  onLoad: function () {},
  onShow: function () {
    this.refresh();
    this.checkAdmin();
    if (R && typeof R.refresh === 'function') {
      try {
        R.refresh().then(this.refresh.bind(this)).catch(function (e) {
          try { this.pushBootError('[cloud] ' + ((e && e.message) || e)); } catch (_) {}
        }.bind(this));
      } catch (e) { this.pushBootError('[cloud] ' + ((e && e.message) || e)); }
    }
  },

  /* S5：管理员评论隐藏入口依赖此标记；取不到一律降权为 false */
  checkAdmin: function () {
    var self = this;
    if (!D || typeof D.isAdmin !== 'function') { this.setData({ isAdmin: false }); return; }
    try {
      Promise.resolve(D.isAdmin()).then(function (v) {
        self.setData({ isAdmin: !!v });
      }).catch(function () { self.setData({ isAdmin: false }); });
    } catch (e) { this.setData({ isAdmin: false }); }
  },

  pushBootError: function (msg) {
    try {
      var cur = (this.data && this.data.bootErrors) || [];
      if (cur.length >= 8) return;
      this.setData({ bootErrors: cur.concat([String(msg)]) });
    } catch (e) {}
  },

  refresh: function () {
    if (!R) { this.pushBootError('[ranking] utils/roster.js 未加载'); return; }
    try {
      var rows = R.rankRows(this.data.dim);
      var info = R.getCacheInfo ? R.getCacheInfo() : null;
      var popEmpty = false;
      if (this.data.dim === 'popularity') {
        var hasPop = rows.some(function (r) { return Number(r.value) > 0; });
        popEmpty = !hasPop;
      }
      this.setData({
        cacheText: (info && info.text) || '',
        popEmpty: popEmpty,
        rows: rows.map(function (r) {
          return {
            id: r.id, name: r.name, numberText: r.numberText, pos: r.pos,
            avatar: r.avatar, initials: r.initials, bg: r.bg, note: r.note,
            rank: r.rank, value: r.value, overall: r.overall, minis: r.minis,
            honor: r.honor || null, rising: r.rising || null, lastGoat: r.lastGoat || null,
            trend: r.trend || { text: '—', cls: 'flat', delta: 0 }
          };
        })
      });
    } catch (e) { this.pushBootError('[ranking.refresh] ' + ((e && (e.stack || e.message)) || e)); }
  },

  onDim: function (e) {
    var key = e.currentTarget.dataset.key;
    if (!key || key === this.data.dim) return;
    this.setData({ dim: key }, this.refresh.bind(this));
  },

  onRow: function (e) {
    if (!U) { this.pushBootError('[ranking.onRow] utils/bhb.js 未加载'); return; }
    var id = e.currentTarget.dataset.id;
    var p = null;
    try {
      var list = R ? R.listPlayers() : [];
      for (var i = 0; i < list.length; i++) if (list[i].id === id) { p = list[i]; break; }
    } catch (err) {}
    if (!p) return;
    var avatars = null;
    try { avatars = U.avatarsMap(); } catch (err2) {}
    var row = null;
    try {
      var rows = R ? R.rankRows(this.data.dim) : [];
      for (var j = 0; j < rows.length; j++) if (rows[j].id === p.id) { row = rows[j]; break; }
    } catch (err4) {}
    var rank = row ? row.rank : ((R && R.rankOf(p.id, this.data.dim)) || 0);
    try {
      this.setData({
        detail: {
          visible: true,
          id: p.id, playerKey: p.playerKey || p.id, name: p.name, numberText: '#' + (p.number || 0),
          pos: U.styleTag(p), note: p.note || '',
          avatar: U.avatarSrc(p.id, avatars), initials: U.initials(p.name), bg: U.logoColor(p.id),
          overall: U.overall(p),
          rank: rank,
          honor: row ? (row.honor || null) : null,
          rising: row ? (row.rising || null) : null,
          lastGoat: row ? (row.lastGoat || null) : null,
          champion: !!(row && row.honor && row.honor.crown && row.honor.rank === 1),
          bars: U.attrBars(p),
          chartPoints: historyPoints(p.history),
          changeText: historyChange(p.history)
        }
      });
    } catch (err3) { this.pushBootError('[ranking.onRow] ' + ((err3 && err3.message) || err3)); }
  },

  closeDetail: function () { this.setData({ 'detail.visible': false }); },
  goMine: function () { if (U) U.go('mine'); },
  noop: function () {}
});
