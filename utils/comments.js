/* ===== utils/comments.js =====
 * 球员社区评价（S4 社区娱乐化）。
 *
 * 数据流：页面/组件 → 本模块 → 云端 player_comment / comment_like；
 * 云端不可达时退回上次成功拉取的本地缓存，再退回空态，绝不让详情页报错崩掉。
 *
 * 不变式：
 *  1) 评论与数值完全解耦 —— 只做展示与互动，永不写 player.attrs；
 *  2) 发表/点赞都要求已登录，未登录只读；
 *  3) 每人每名球员每天最多 3 条（服务端 RPC 兜底，本模块只做友好提示）。
 */
var U = null;
try { U = require('./bhb.js'); } catch (e) { U = null; }
var D = null;
try { D = require('./cloud-data.js'); } catch (e) { D = null; }
var cloud = null;
try { cloud = require('./cloud.js').cloud; } catch (e) { cloud = null; }
/* S5：人气聚合缓存 —— 发表/点赞后失效，榜单与评论区人气同步 */
var S = null;
try { S = require('./social-stats.js'); } catch (e) { S = null; }

/* v2：S8 起视图对象多了 canEdit/canDel/edited，旧缓存没有这些字段会让自己的评价丢入口 */
var CACHE_PREFIX = 'bhb.cm.v3.';
var CACHE_TTL_MS = 60 * 1000;
var LIST_LIMIT = 24;
var HOT_N = 3;
var MIN_LEN = 2;
var MAX_LEN = 80;
var DAILY_LIMIT = 3;
/* S8：发表后可修改的时间窗，与云端 bhb_comment_edit 的 24 小时保持一致 */
var EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

/* 快捷短语：降低发表门槛，点一下就成一楼，互动率远高于纯输入框 */
var QUICK = [
  '这数值太顶了', '篮下终结真稳', '防守脚步扎实', '投篮手感在线',
  '下一场看他表演', '配合意识一流', '体力是真能跑', '值得重点关注'
];

/* 轻量词表：只挡明显的脏话与广告，真正的处置交给管理员隐藏 */
var BLOCK_WORDS = ['傻', '垃圾', '废物', '代练', '加微信', '出售', '外挂'];

function dbOf() {
  return (cloud && cloud.database) ? cloud.database : null;
}
function errText(e) {
  if (!e) return '操作失败';
  return String(e.message || e.msg || e.code || e);
}
function cacheKey(playerKey) { return CACHE_PREFIX + String(playerKey || ''); }

function readCache(playerKey) {
  try {
    var raw = wx.getStorageSync(cacheKey(playerKey));
    if (!raw) return null;
    var v = (typeof raw === 'string') ? JSON.parse(raw) : raw;
    if (!v || !Array.isArray(v.items)) return null;
    return v;
  } catch (e) { return null; }
}
function writeCache(playerKey, items) {
  try { wx.setStorageSync(cacheKey(playerKey), JSON.stringify({ savedAt: Date.now(), items: items })); } catch (e) {}
}
function dropCache(playerKey) {
  try { wx.removeStorageSync(cacheKey(playerKey)); } catch (e) {}
}

/* ISO → 毫秒。云端返回 timestamp with time zone（带微秒），部分老旧 iOS 内核
 * 对 6 位小数直接返回 NaN，导致时间与「24 小时内可改」判断同时失效，故做一次截断重试。 */
function parseIso(iso) {
  var s = String(iso || '');
  if (!s) return NaN;
  var t = Date.parse(s);
  if (isFinite(t)) return t;
  t = Date.parse(s.replace(/(\.\d{3})\d+/, '$1').replace(' ', 'T'));
  if (isFinite(t)) return t;
  return NaN;
}

/* 相对时间：今天 HH:MM / 昨天 / N 天前 */
function timeText(iso) {
  var t = parseIso(iso);
  if (!isFinite(t)) return '';
  var now = Date.now();
  var diff = now - t;
  if (diff < 0) return '刚刚';
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
  var d = new Date(t);
  var today = new Date();
  var sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  if (sameDay) return hh;
  if (diff < 48 * 60 * 60 * 1000) return '昨天 ' + hh;
  if (diff < 7 * 24 * 60 * 60 * 1000) return Math.floor(diff / 86400000) + ' 天前';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

var COLOR_SEED = ['#1D428A', '#E11647', '#0E8A43', '#B58100', '#7C3AED', '#0268D6', '#0B1936', '#6D737B'];
function colorOf(text) {
  var s = String(text || '');
  var h = 0;
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
  return COLOR_SEED[h % COLOR_SEED.length];
}
function initialOf(text) {
  var s = String(text || '球友').trim();
  return s ? s.slice(0, 1) : '友';
}

/* 单条云端行 → 视图对象 */
function shape(row, myUid, likedMap) {
  var author = String((row && row.author_name) || '匿名球友');
  var id = Number(row && row.id) || 0;
  var uid = String((row && row.uid) || '');
  var pid = Number(row && row.parent_id);
  var ts = parseIso(row && row.created_at);
  if (!isFinite(ts)) ts = 0;
  var mine = !!(myUid && uid && uid === myUid);
  /* 隐藏 / 删除的条目对本人也不再提供改删入口（服务端同样会拒绝） */
  var live = String((row && row.status) || 'visible') === 'visible';
  return {
    id: id,
    author: author,
    content: String((row && row.content) || ''),
    likes: Number(row && row.like_count) || 0,
    liked: !!(likedMap && likedMap[id]),
    mine: mine,
    owner: !!(row && row.from_owner),
    anon: !!(row && row.anonymous),
    parentId: isFinite(pid) && pid > 0 ? pid : 0,
    ts: ts,
    edited: !!(row && row.edited_at),
    canEdit: mine && live && ts > 0 && (Date.now() - ts) <= EDIT_WINDOW_MS,
    canDel: mine && live,
    timeText: timeText(row && row.created_at),
    initial: initialOf(author),
    bg: colorOf(author),
    replies: []
  };
}

/* 扁平列表 → 一层树：回复挂到父评论，父评论被隐藏的孤儿回复直接丢弃 */
function buildTree(items) {
  var flat = (items || []).slice();
  var byId = {};
  flat.forEach(function (it) { it.replies = []; byId[it.id] = it; });
  var tops = [];
  flat.forEach(function (it) {
    if (it.parentId) {
      var p = byId[it.parentId];
      if (p) p.replies.push(it);
      return;
    }
    tops.push(it);
  });
  tops.forEach(function (t) {
    t.replies.sort(function (a, b) { return a.id - b.id; });
    t.replyCount = t.replies.length;
  });
  return tops;
}

function sortByHot(items) {
  return (items || []).slice().sort(function (a, b) {
    if (b.likes !== a.likes) return b.likes - a.likes;
    return b.id - a.id;
  });
}

async function fetchMineLikes() {
  var map = {};
  try {
    if (!D || !dbOf()) return map;
    var s = await D.getSession();
    var uid = s ? D.uidOf(s) : '';
    if (!uid) return map;
    var r = await dbOf().from('comment_like').select('comment_id').eq('uid', uid).limit(300);
    if (r && !r.error && Array.isArray(r.data)) {
      r.data.forEach(function (row) { if (row && row.comment_id != null) map[Number(row.comment_id)] = true; });
    }
  } catch (e) {}
  return map;
}

async function fetchCloud(playerKey) {
  var db = dbOf();
  if (!db) throw new Error('云端未就绪');
  var r = await db.from('player_comment').select('*')
    .eq('player_key', String(playerKey))
    .eq('status', 'visible')
    .order('created_at', { ascending: false })
    .limit(LIST_LIMIT);
  if (r && r.error) throw new Error(errText(r.error));
  return (r && r.data) || [];
}

/* 扁平条目 → 视图（顶层 + 热评 + 总条数含回复） */
function viewOf(flat) {
  var tops = buildTree(flat);
  return { items: tops, hot: sortByHot(tops).slice(0, HOT_N), total: (flat || []).length };
}

/* 读取：{ items, hot, total, from }；from = cloud | cache | none */
async function list(playerKey, options) {
  var key = String(playerKey || '');
  if (!key) return { items: [], hot: [], total: 0, from: 'none' };
  var force = !!(options && options.force);
  var cached = readCache(key);
  if (!force && cached && (Date.now() - Number(cached.savedAt || 0)) < CACHE_TTL_MS) {
    var cv = viewOf(cached.items);
    return { items: cv.items, hot: cv.hot, total: cv.total, from: 'cache' };
  }
  try {
    var rows = await fetchCloud(key);
    var likedMap = await fetchMineLikes();
    var myUid = '';
    try {
      var s = D ? await D.getSession() : null;
      myUid = s ? D.uidOf(s) : '';
    } catch (e) {}
    var flat = rows.map(function (row) { return shape(row, myUid, likedMap); });
    writeCache(key, flat);
    var v = viewOf(flat);
    return { items: v.items, hot: v.hot, total: v.total, from: 'cloud' };
  } catch (e) {
    if (cached) {
      var vc = viewOf(cached.items);
      return { items: vc.items, hot: vc.hot, total: vc.total, from: 'cache', error: errText(e) };
    }
    return { items: [], hot: [], total: 0, from: 'none', error: errText(e) };
  }
}

/* 校验：返回错误文案或 '' */
function validate(text) {
  var s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return '写点什么再发吧';
  if (s.length < MIN_LEN) return '至少 ' + MIN_LEN + ' 个字';
  if (s.length > MAX_LEN) return '最多 ' + MAX_LEN + ' 个字';
  for (var i = 0; i < BLOCK_WORDS.length; i++) {
    if (s.indexOf(BLOCK_WORDS[i]) >= 0) return '这段内容不合适，换个说法试试';
  }
  return '';
}

async function post(playerKey, content, options) {
  var text = String(content == null ? '' : content).replace(/\s+/g, ' ').trim();
  var bad = validate(text);
  if (bad) throw new Error(bad);
  if (!D || !dbOf()) throw new Error('云端未就绪，稍后再试');
  var anonymous = !!(options && options.anonymous);
  var s = await D.requireSession();
  var r = await dbOf().rpc('bhb_comment_add', {
    p_player_key: String(playerKey),
    p_content: text,
    p_author: anonymous ? '' : (await myName(s)),
    p_anonymous: anonymous
  });
  if (r && r.error) throw new Error(errText(r.error));
  dropCache(playerKey);
  if (S && S.invalidate) S.invalidate();
  return (r && r.data) || {};
}

/* 认领者回复（S5）：只有该球员的认领者本人可回，服务端二次校验 */
async function reply(parentId, content) {
  var text = String(content == null ? '' : content).replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('回复内容不能为空');
  if (text.length > MAX_LEN) throw new Error('回复最多 ' + MAX_LEN + ' 个字');
  if (!D || !dbOf()) throw new Error('云端未就绪，稍后再试');
  var s = await D.requireSession();
  var r = await dbOf().rpc('bhb_comment_reply', {
    p_parent_id: Number(parentId),
    p_content: text,
    p_author: D.nameOf(s) || ''
  });
  if (r && r.error) throw new Error(errText(r.error));
  if (S && S.invalidate) S.invalidate();
  return (r && r.data) || {};
}

/* 当前用户是否是该球员的认领者（决定是否显示回复入口） */
async function canReplyAs(playerKey) {
  try {
    if (!D || !dbOf() || !playerKey) return false;
    var s = await D.getSession();
    if (!s || !D.uidOf(s)) return false;
    var r = await dbOf().from('claim').select('player_key,status').eq('uid', D.uidOf(s)).maybeSingle();
    if (!r || r.error || !r.data) return false;
    var st = String(r.data.status || '');
    return String(r.data.player_key || '') === String(playerKey) && (st === 'approved' || st === 'bound');
  } catch (e) { return false; }
}

async function like(id) {
  if (!D || !dbOf()) throw new Error('云端未就绪，稍后再试');
  await D.requireSession();
  var r = await dbOf().rpc('bhb_comment_like', { p_id: Number(id) });
  if (r && r.error) throw new Error(errText(r.error));
  if (S && S.invalidate) S.invalidate();
  return (r && r.data) || {};
}

/* 管理员隐藏 / 恢复（S5 起在详情页评论条目上提供入口） */
async function hide(id, hidden) {
  if (!D || !dbOf()) throw new Error('云端未就绪');
  var r = await dbOf().rpc('bhb_admin_comment_hide', { p_id: Number(id), p_hide: !!hidden });
  if (r && r.error) throw new Error(errText(r.error));
  clearAllCache();
  if (S && S.invalidate) S.invalidate();
  return true;
}

/* ===== S8：改 / 删自己的评价 =====
 * 归属、状态、24 小时时间窗与字数全部由云端 RPC 二次校验（SECURITY DEFINER），
 * 前端只负责入口与友好提示；删除是软删（status='deleted'），管理员留档可查。
 */
async function edit(id, content, playerKey) {
  var text = String(content == null ? '' : content).replace(/\s+/g, ' ').trim();
  var bad = validate(text);
  if (bad) throw new Error(bad);
  if (!D || !dbOf()) throw new Error('云端未就绪，稍后再试');
  await D.requireSession();
  var r = await dbOf().rpc('bhb_comment_edit', { p_id: Number(id), p_content: text });
  if (r && r.error) throw new Error(errText(r.error));
  if (playerKey) dropCache(playerKey); else clearAllCache();
  if (S && S.invalidate) S.invalidate();
  return (r && r.data) || {};
}

async function remove(id, playerKey) {
  if (!D || !dbOf()) throw new Error('云端未就绪，稍后再试');
  await D.requireSession();
  var r = await dbOf().rpc('bhb_comment_delete', { p_id: Number(id) });
  if (r && r.error) throw new Error(errText(r.error));
  if (playerKey) dropCache(playerKey); else clearAllCache();
  if (S && S.invalidate) S.invalidate();
  return (r && r.data) || {};
}

/* 管理员操作后清掉所有球员的评论缓存（缓存键按球员分散，逐条清理不现实） */
function clearAllCache() {
  try {
    var info = wx.getStorageInfoSync ? wx.getStorageInfoSync() : null;
    var keys = (info && info.keys) || [];
    keys.forEach(function (k) {
      /* 连旧版本（bhb.cm.v1.）一起清掉，避免升级后残留脏视图 */
      if (String(k).indexOf('bhb.cm.') === 0) { try { wx.removeStorageSync(k); } catch (e) {} }
    });
  } catch (e) {}
}

async function isSignedIn() {
  try {
    if (!D) return false;
    var s = await D.getSession();
    return !!(s && D.uidOf(s));
  } catch (e) { return false; }
}

function signIn() {
  if (!D) return Promise.reject(new Error('云端未就绪'));
  return D.signIn();
}

function popularity(total, likes) {
  var c = Number(total) || 0;
  var l = Number(likes) || 0;
  return c * 2 + l;
}

/* ===== 昵称（S7 默认实名）=====
 * 微信登录不返回昵称（session.user.name 常为空），此前直接把空串传给服务端，
 * 导致所有评价都落成「匿名球友」。现在按 本机昵称 → 登录昵称 → 球友+uid末4位 兜底，
 * 保证「实名」这条默认路径真的可读、可区分。
 */
var NICK_KEY = 'bhb.nick.v1';
var NICK_MIN = 2;
var NICK_MAX = 12;

function nickOfStore() {
  try {
    var v = wx.getStorageSync(NICK_KEY);
    return String(v || '').trim();
  } catch (e) { return ''; }
}

function setMyName(name) {
  var n = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  if (n.length < NICK_MIN) throw new Error('昵称至少 ' + NICK_MIN + ' 个字');
  if (n.length > NICK_MAX) throw new Error('昵称最多 ' + NICK_MAX + ' 个字');
  try { wx.setStorageSync(NICK_KEY, n); } catch (e) {}
  return n;
}

/* 昵称改了之后，把本人已发的实名评价一起改名（S8b）
 * 语义：评价作者名 = 账号名。匿名评价与「球员本人回复」不动名——
 * 前者刻意隐藏身份，后者代表球员身份而不是账号。
 */
async function syncName(name) {
  var n = String(name == null ? '' : name).trim();
  if (!n) return { updated: 0 };
  if (!D || !dbOf()) throw new Error('云端未就绪，稍后再试');
  await D.requireSession();
  var r = await dbOf().rpc('bhb_comment_rename', { p_name: n });
  if (r && r.error) throw new Error(errText(r.error));
  clearAllCache();
  if (S && S.invalidate) S.invalidate();
  return (r && r.data) || {};
}

/* 认领球员姓名（S14）
 * 实名评价的默认署名＝「我的」页显示的那名球员，而不是 球友+uid末4。
 * 30s 内存缓存，避免每开一次评价区就打一次云端；改昵称/认领变更后可 clearClaimName()。
 */
var CLAIM_NAME_TTL = 30 * 1000;
var _claimNameAt = 0;
var _claimNameVal = '';

async function claimName() {
  if (!D) return '';
  var now = Date.now();
  if (_claimNameAt && now - _claimNameAt < CLAIM_NAME_TTL) return _claimNameVal;
  var v = '';
  try {
    var claim = await D.getMyClaim();
    if (claim && claim.status === 'bound' && claim.player && claim.player.name) {
      v = String(claim.player.name).replace(/\s+/g, ' ').trim();
    }
  } catch (e) { v = ''; }
  _claimNameAt = now;
  _claimNameVal = v;
  return v;
}

function clearClaimName() { _claimNameAt = 0; _claimNameVal = ''; }

/* 清掉手动昵称，回到默认署名（球员名 / 球友+uid末4），并把历史实名评价同步回默认名 */
async function clearMyName(session) {
  try { wx.removeStorageSync(NICK_KEY); } catch (e) {}
  clearClaimName();
  var n = await myName(session);
  try {
    if (D && dbOf()) {
      await D.requireSession();
      await dbOf().rpc('bhb_comment_rename', { p_name: n });
    }
  } catch (e) { /* 断网/未登录：本机已回默认，云端下次改名时再同步 */ }
  clearAllCache();
  if (S && S.invalidate) S.invalidate();
  return n;
}

/* 署名优先级：手动昵称 → 认领球员姓名 → 微信账号名 → 球友+uid末4
 * 手动昵称是用户显式选择，最高优先；未设过昵称时用球员名，与「我的」页一致。
 */
async function myName(session) {
  var local = nickOfStore();
  if (local) return local;
  var s = session;
  if (s === undefined) {
    try { s = D ? await D.getSession() : null; } catch (e) { s = null; }
  }
  var pname = await claimName();
  if (pname) return pname;
  var real = '';
  try { real = (D && D.nameOf(s)) || ''; } catch (e) { real = ''; }
  if (real) return real;
  var uid = '';
  try { uid = (D && D.uidOf(s)) || ''; } catch (e) { uid = ''; }
  var tail = String(uid).slice(-4).toUpperCase();
  return tail ? '球友' + tail : '球友';
}

/* 绝对时间戳：管理员审核需要确切时间，相对时间不足以判断先后 */
function stampOf(iso) {
  var t = Date.parse(iso || '');
  if (!isFinite(t)) return '';
  var d = new Date(t);
  function p(n) { return ('0' + n).slice(-2); }
  return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/* ===== 管理员审核列表（S6）=====
 * RLS 只放行 status='visible'，被隐藏的记录客户端读不到，
 * 因此必须走 SECURITY DEFINER 的 bhb_admin_comment_list，函数内部再校验 bhb_is_admin()。
 * 返回 { hidden, visible, items }；items 已按时间倒序，附 playerKey / status / hidden / stamp。
 */
async function adminList(status, limit) {
  if (!D || !dbOf()) throw new Error('云端未就绪，稍后再试');
  await D.requireSession();
  var r = await dbOf().rpc('bhb_admin_comment_list', {
    p_status: String(status || 'hidden'),
    p_limit: Math.max(1, Math.min(Number(limit) || 80, 200))
  });
  if (r && r.error) throw new Error(errText(r.error));
  var o = (r && r.data) || {};
  var rows = Array.isArray(o.rows) ? o.rows : [];
  return {
    hidden: Number(o.hidden) || 0,
    visible: Number(o.visible) || 0,
    items: rows.map(function (row) {
      var v = shape(row, '', null);
      v.playerKey = String((row && row.player_key) || '');
      v.status = String((row && row.status) || 'visible');
      v.hidden = v.status !== 'visible';
      v.replyTo = Number(row && row.parent_id) || 0;
      v.stamp = stampOf(row && row.created_at);
      return v;
    })
  };
}

module.exports = {
  QUICK: QUICK, MIN_LEN: MIN_LEN, MAX_LEN: MAX_LEN, DAILY_LIMIT: DAILY_LIMIT,
  EDIT_WINDOW_MS: EDIT_WINDOW_MS,
  list: list, post: post, like: like, hide: hide, reply: reply,
  edit: edit, remove: remove,
  adminList: adminList, stampOf: stampOf,
  myName: myName, setMyName: setMyName, syncName: syncName, NICK_MIN: NICK_MIN, NICK_MAX: NICK_MAX,
  claimName: claimName, clearClaimName: clearClaimName, clearMyName: clearMyName,
  canReplyAs: canReplyAs, clearAllCache: clearAllCache,
  validate: validate, timeText: timeText, sortByHot: sortByHot,
  buildTree: buildTree, viewOf: viewOf,
  isSignedIn: isSignedIn, signIn: signIn, popularity: popularity
};
