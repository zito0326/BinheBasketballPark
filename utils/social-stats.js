/* ===== utils/social-stats.js =====
 * 社区人气聚合缓存（S5 人气榜）。
 *
 * 职责：把云端 bhb_popularity_agg() 的聚合结果（按 player_key 统计的评论数、点赞数）
 * 缓存到本机，供 roster 计算「人气」维度、供评论区显示人气。
 *
 * 不变式：
 *  1) 只读聚合数字，不读评论正文 —— 人气榜不需要拉全站评论；
 *  2) 任何失败都退化为空表（人气全 0），永不抛错打断榜单渲染；
 *  3) TTL 5 分钟：点赞/评论后主动 invalidate，下次进入榜单即可看到变化。
 */
var D = null;
try { D = require('./cloud-data.js'); } catch (e) { D = null; }
var cloud = null;
try { cloud = require('./cloud.js').cloud; } catch (e) { cloud = null; }

var STORE_KEY = 'bhb.pop.v1';
var TTL_MS = 5 * 60 * 1000;
var W = 2;              /* 评论权重 */
var L = 1;              /* 点赞权重 */

var map = {};
var savedAt = 0;
var errorText = '';
var pending = null;

function dbOf() {
  return (cloud && cloud.database) ? cloud.database : null;
}

(function restore() {
  try {
    var raw = wx.getStorageSync(STORE_KEY);
    var v = raw ? ((typeof raw === 'string') ? JSON.parse(raw) : raw) : null;
    if (v && v.map && typeof v.map === 'object') {
      map = v.map;
      savedAt = Number(v.savedAt) || 0;
    }
  } catch (e) {}
})();

function persist() {
  try { wx.setStorageSync(STORE_KEY, JSON.stringify({ savedAt: savedAt, map: map })); } catch (e) {}
}

function scoreOf(comments, likes) {
  var c = Number(comments) || 0;
  var l = Number(likes) || 0;
  if (c < 0) c = 0;
  if (l < 0) l = 0;
  return Math.round(c * W + l * L);
}

function normalize(rows) {
  var out = {};
  (rows || []).forEach(function (r) {
    if (!r) return;
    var key = String(r.player_key || r.playerKey || '');
    if (!key) return;
    var c = Number(r.comments) || 0;
    var l = Number(r.likes) || 0;
    out[key] = { comments: c, likes: l, pop: scoreOf(c, l), lastAt: r.last_at || null };
  });
  return out;
}

/* 拉取聚合；force=false 且 TTL 内直接复用内存表 */
async function refresh(options) {
  var force = !!(options && options.force);
  var now = Date.now();
  if (!force && savedAt && (now - savedAt) < TTL_MS) return map;
  if (pending) { try { return await pending; } catch (e) { return map; } }
  pending = (async function () {
    try {
      var db = dbOf();
      if (!db || !D) throw new Error('云端未就绪');
      var r = await db.rpc('bhb_popularity_agg', {});
      if (r && r.error) throw new Error(String(r.error.message || r.error.code || r.error));
      var data = (r && r.data) || [];
      if (data && !Array.isArray(data) && Array.isArray(data.data)) data = data.data;
      map = normalize(Array.isArray(data) ? data : []);
      savedAt = Date.now();
      errorText = '';
      persist();
    } catch (e) {
      errorText = String((e && e.message) || e);
    }
    return map;
  })();
  try { return await pending; }
  finally { pending = null; }
}

/* 同步读取：榜单计算必须在同步流程里拿到数值 */
function get(playerKey) {
  var v = map[String(playerKey || '')];
  return v ? v.pop : 0;
}

function detailOf(playerKey) {
  return map[String(playerKey || '')] || { comments: 0, likes: 0, pop: 0, lastAt: null };
}

function all() { return map; }
function getError() { return errorText; }
function getSavedAt() { return savedAt; }
function hasData() { return savedAt > 0; }

/* 发表/点赞后让缓存过期，避免人气榜显示旧值 */
function invalidate() {
  savedAt = 0;
}

module.exports = {
  W: W, L: L, TTL_MS: TTL_MS,
  refresh: refresh, get: get, detailOf: detailOf, all: all,
  scoreOf: scoreOf, normalize: normalize,
  getError: getError, getSavedAt: getSavedAt, hasData: hasData,
  invalidate: invalidate
};
