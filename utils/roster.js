/* ===== utils/roster.js =====
 * 球员资料库统一读取入口（S2-Cloud / S3-Polish）。
 *
 * 页面只调本模块的 listPlayers()/rankRows()/top()；数据源由 refresh() 决定：
 *  - 云端可达 → 以云端 player 表为真源，并同步到本地 PlayerModel 供比赛模拟使用；
 *  - 云端失败 → 优先使用上次成功拉取的云端缓存（带时间戳），再降级本机球员库；
 *  - 比赛模拟只读本地快照，永远不写云端。
 *
 * S3-Polish：
 *  - 榜单缓存：成功拉取后写入本机缓存，TTL 内重复 onShow 不再重复请求云端；
 *  - 趋势箭头：按维度保存名次快照（至少间隔 SNAPSHOT_GAP_MS 才滚动），
 *    rankRows() 直接输出 trend 字段，页面无需自行比对。
 */
var U = require('./bhb.js');
var D = null;
try { D = require('./cloud-data.js'); }
catch (e) { D = null; }

/* S4：荣誉徽章（前 3 冠冕 / 4–10 星标）。加载失败时用内联保底，绝不让整页渲染断掉。 */
var H = null;
try { H = require('./honor.js'); }
catch (e) { H = null; }
/* S5：社区人气聚合（评论×2 + 赞），失败时人气全 0，不影响榜单其它维度 */
var S = null;
try { S = require('./social-stats.js'); }
catch (e) { S = null; }
function badgeOf(rank) {
  if (H && typeof H.badgeOf === 'function') return H.badgeOf(rank);
  var r = Number(rank) || 0;
  if (!r || r > 10) return null;
  if (r <= 3) {
    var cls = r === 1 ? 'gold' : (r === 2 ? 'silver' : 'bronze');
    return { key: 'goat' + r, cls: cls, label: 'GOAT', no: String(r), rank: r, crown: true, top: true };
  }
  return { key: 'top10', cls: 'star', label: 'TOP10', no: String(r), rank: r, crown: false, top: true };
}

var DIMS = [
  { key: 'overall', label: '综合' },
  { key: 'shooting', label: '投射' },
  { key: 'driving', label: '突破' },
  { key: 'defense', label: '防守' },
  { key: 'rebounding', label: '篮板' },
  { key: 'stamina', label: '耐力' },
  { key: 'popularity', label: '人气' }
];

var CACHE_KEY = 'bhb.rank.cache.v1';
var SNAPSHOT_KEY = 'bhb.rank.snapshot.v1';
var WEEK_KEY = 'bhb.rank.week.v1';            /* S5：周榜首快照，7 天滚动一次 */
var CACHE_TTL_MS = 90 * 1000;          /* 90 秒内重复进入页面直接复用内存缓存 */
var SNAPSHOT_GAP_MS = 6 * 60 * 60 * 1000; /* 名次快照至少间隔 6 小时才滚动一次 */
var WEEK_GAP_MS = 7 * 24 * 60 * 60 * 1000; /* 周榜首快照满 7 天才滚动，语义才叫「上周」 */

var cache = [];
var cacheSavedAt = 0;
var source = 'local';
var lastError = '';
var refreshing = null;

function readStore(key) {
  try {
    var raw = wx.getStorageSync(key);
    if (!raw) return null;
    return (typeof raw === 'string') ? JSON.parse(raw) : raw;
  } catch (e) { return null; }
}
function writeStore(key, value) {
  try { wx.setStorageSync(key, JSON.stringify(value)); } catch (e) {}
}

function localList() {
  try { return (U && U.PM && U.PM.list()) || []; } catch (e) { return []; }
}

function syncLocal(rows) {
  if (!U || !U.PM) return;
  (rows || []).forEach(function (p) {
    if (!p || !p.id) return;
    var patch = {
      name: p.name || '未命名',
      number: Number(p.number) || 0,
      hand: p.hand || 'R',
      note: p.note || '',
      attrs: p.attrs,
      attr20: p.attr20,
      staminaMax: p.staminaMax,
      hasAvatar: !!p.hasAvatar
    };
    try {
      var old = null;
      try { old = U.PM.get(p.id); } catch (e) {}
      if (old) U.PM.update(p.id, patch);
      else U.PM.create(patch);
    } catch (e) {}
    try { if (p.avatar) U.setAvatar(p.id, p.avatar); } catch (e2) {}
  });
}

/* 首次加载：先读上次成功的云端缓存，页面首帧即可见榜，不等网络 */
(function restoreCache() {
  var saved = readStore(CACHE_KEY);
  if (!saved || !Array.isArray(saved.rows) || !saved.rows.length) return;
  cache = saved.rows;
  cacheSavedAt = Number(saved.savedAt) || 0;
  source = 'cache';
  syncLocal(cache);
})();

function persistCache(rows) {
  cacheSavedAt = Date.now();
  writeStore(CACHE_KEY, { savedAt: cacheSavedAt, rows: rows });
}

function valueOf(p, dim) {
  if (!p) return 0;
  if (dim === 'overall') { try { return U.overall(p); } catch (e) { return 0; } }
  if (dim === 'popularity') {
    /* S5 人气维度：纯社区互动量，绝不参与球员数值计算 */
    try { return S ? Number(S.get(p.playerKey || p.id)) || 0 : 0; } catch (e) { return 0; }
  }
  var a = p.attrs || {};
  var v = Number(a[dim]);
  return isFinite(v) ? v : 0;
}

/* 纯计算：不含 trend，供快照与 rankRows 共用，避免递归 */
function rankRowsFrom(list, key) {
  var avatars = null;
  try { avatars = U.avatarsMap(); } catch (e) { avatars = {}; }
  var rows = (list || []).map(function (p) {
    try {
      return {
        id: p.id,
        playerKey: p.playerKey || p.id,
        name: p.name || '未命名',
        numberText: '#' + (p.number || 0),
        pos: p.position || (function () { try { return U.styleTag(p); } catch (e) { return '—'; } })(),
        avatar: p.avatar || U.avatarSrc(p.id, avatars),
        initials: U.initials(p.name),
        bg: U.logoColor(p.id),
        note: p.note || '',
        value: valueOf(p, key),
        overall: valueOf(p, 'overall'),
        minis: ['shooting', 'driving', 'defense', 'rebounding', 'stamina'].map(function (k) {
          return valueOf(p, k);
        })
      };
    } catch (e) {
      return { id: p.id, playerKey: p.playerKey || p.id, name: p.name || '未命名',
        numberText: '#0', pos: '—', avatar: '', initials: '?', bg: '#334155', note: '',
        value: valueOf(p, key), overall: 0, minis: [0, 0, 0, 0, 0] };
    }
  });
  rows.sort(function (a, b) {
    if (b.value !== a.value) return b.value - a.value;
    return String(a.name).localeCompare(String(b.name), 'zh');
  });
  rows.forEach(function (r, i) { r.rank = i + 1; });
  return rows;
}

function ranksMapOf(list, dim) {
  var m = {};
  rankRowsFrom(list, dim).forEach(function (r) { m[r.id] = r.rank; });
  return m;
}

function readSnapshots() {
  var s = readStore(SNAPSHOT_KEY);
  return (s && typeof s === 'object') ? s : {};
}

function updateSnapshots(rows) {
  var st = readSnapshots();
  var prev = st.current || null;
  var now = Date.now();
  if (prev && prev.savedAt && (now - Number(prev.savedAt)) < SNAPSHOT_GAP_MS) {
    updateWeekTop(rows);
    return;
  }
  var next = { savedAt: now, ranks: {} };
  DIMS.forEach(function (d) {
    if (d.key === 'popularity') return;   /* 人气来自社区互动，不进趋势快照，避免与数值趋势混淆 */
    next.ranks[d.key] = ranksMapOf(rows, d.key);
  });
  writeStore(SNAPSHOT_KEY, { previous: prev, current: next });
  updateWeekTop(rows);
}

/* 周榜首快照：每满 7 天滚动一次，previous 即「上周」的榜首，用于流动荣誉 */
function readWeek() {
  var s = readStore(WEEK_KEY);
  return (s && typeof s === 'object') ? s : {};
}
function updateWeekTop(rows) {
  var st = readWeek();
  var prev = st.current || null;
  var now = Date.now();
  if (prev && prev.savedAt && (now - Number(prev.savedAt)) < WEEK_GAP_MS) return;
  var top1 = rankRowsFrom(rows, 'overall')[0];
  var next = {
    savedAt: now,
    championId: top1 ? top1.id : '',
    championName: top1 ? top1.name : ''
  };
  writeStore(WEEK_KEY, { previous: prev, current: next });
}

/* 上周榜首 id；没有满 7 天的历史快照就返回空串（绝不硬凑一个「上周」） */
function prevWeekTop() {
  var st = readWeek();
  var p = st.previous;
  if (p && p.championId) return { id: p.championId, name: p.championName || '' };
  return null;
}

/* 取用于对比的旧名次：优先已滚动的 previous；若当前快照已过期则直接用它 */
function previousRanksOf(dim) {
  var st = readSnapshots();
  var now = Date.now();
  var cur = st.current;
  if (cur && cur.ranks && cur.ranks[dim] && (now - Number(cur.savedAt || 0)) >= SNAPSHOT_GAP_MS) {
    return cur.ranks[dim];
  }
  if (st.previous && st.previous.ranks && st.previous.ranks[dim]) return st.previous.ranks[dim];
  return null;
}

function trendFrom(prev, curr) {
  if (!prev || !curr) return { text: '—', cls: 'flat', delta: 0 };
  var d = Number(prev) - Number(curr);   /* 名次变小 = 上升 */
  if (d > 0) return { text: '↑' + d, cls: 'up', delta: d };
  if (d < 0) return { text: '↓' + (-d), cls: 'down', delta: d };
  return { text: '·', cls: 'flat', delta: 0 };
}

function rankRows(dim) {
  var key = dim || 'overall';
  var rows = rankRowsFrom(listPlayers(), key);
  var prev = previousRanksOf(key) || {};
  var prevTop = prevWeekTop();
  rows.forEach(function (r) {
    r.trend = trendFrom(prev[r.id], r.rank);
    r.honor = badgeOf(r.rank);
    r.rising = (H && typeof H.riseOf === 'function') ? H.riseOf(r.trend) : null;
    /* 流动荣誉：上周综合榜首 → 「上周 GOAT」；只对综合榜生效，分榜不混淆 */
    r.lastGoat = (key === 'overall' && prevTop && prevTop.id === r.id && H && H.prevGoatOf)
      ? H.prevGoatOf(true) : null;
  });
  return rows;
}

function top(n, dim) { return rankRows(dim).slice(0, n || 10); }

function rankOf(pid, dim) {
  var rows = rankRows(dim);
  for (var i = 0; i < rows.length; i++) if (rows[i].id === pid) return rows[i].rank;
  return 0;
}

function find(id) {
  var list = listPlayers();
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

async function refresh(options) {
  var force = !!(options && options.force);
  if (!D) { source = 'local'; lastError = 'cloud-data 未加载'; return cache.length; }
  var now = Date.now();
  if (!force && cache.length && cacheSavedAt && (now - cacheSavedAt) < CACHE_TTL_MS) {
    return cache.length;
  }
  if (refreshing) return refreshing;
  refreshing = (async function () {
    try {
      var rows = await D.listPlayers();
      if (rows && rows.length) {
        cache = rows;
        source = 'cloud';
        lastError = '';
        persistCache(rows);
        updateSnapshots(rows);
        syncLocal(rows);
        /* S5：人气聚合与榜单同一次刷新完成，页面在 refresh() 的 then 里重新渲染即可见到人气值 */
        try { if (S && S.refresh) await S.refresh({ force: force }); } catch (e) {}
      } else {
        cache = localList();
        cacheSavedAt = 0;
        source = 'local';
        lastError = '';
      }
    } catch (e) {
      lastError = String((e && e.message) || e);
      if (cache.length && cacheSavedAt) {
        source = 'cache';
      } else {
        cache = localList();
        cacheSavedAt = 0;
        source = 'local';
      }
    }
    return cache.length;
  })();
  try { return await refreshing; }
  finally { refreshing = null; }
}

function ageText(ms) {
  if (!isFinite(ms) || ms < 0) return '';
  if (ms < 60 * 1000) return '刚刚';
  if (ms < 60 * 60 * 1000) return Math.floor(ms / 60000) + ' 分钟前';
  if (ms < 24 * 60 * 60 * 1000) return Math.floor(ms / 3600000) + ' 小时前';
  return Math.floor(ms / 86400000) + ' 天前';
}

function getCacheInfo() {
  var age = cacheSavedAt ? (Date.now() - cacheSavedAt) : 0;
  var label = source === 'cloud' ? '云端统一数值 · 刚刚更新'
    : source === 'cache' ? ('云端缓存 · ' + (ageText(age) || '已保存'))
    : '本机球员库 · 离线预览';
  return { source: source, savedAt: cacheSavedAt, ageMs: age, text: label, error: lastError };
}

function listPlayers() { return cache.slice(); }
function getSource() { return source; }
function getLastError() { return lastError; }

module.exports = {
  DIMS: DIMS, refresh: refresh, listPlayers: listPlayers, find: find,
  valueOf: valueOf, rankRows: rankRows, top: top, rankOf: rankOf,
  badgeOf: badgeOf, prevWeekTop: prevWeekTop,
  socialReady: function () { try { return !!(S && S.hasData && S.hasData()); } catch (e) { return false; } },
  socialError: function () { try { return (S && S.getError && S.getError()) || ''; } catch (e) { return ''; } },
  getSource: getSource, getLastError: getLastError, getCacheInfo: getCacheInfo
};
