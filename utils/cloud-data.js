/* ===== utils/cloud-data.js =====
 * 在线球员资料库数据层（S2）。所有云端读写集中于此，页面不直接访问数据库。
 *
 * 不变式：
 *  1) 比赛模拟只读取本地快照，本模块从不写比赛结果；
 *  2) 球员本人只能改 L2 资料，L3 数值只由本模块的懒计算或管理员 RPC 写入；
 *  3) 五维写回必须经 Schema.project5to20（fold20to5 的右逆），再用 fold20to5 对齐派生视图。
 */
var U = require('./bhb.js');
var CLOUD = require('./cloud.js');
var P = require('./passing.js');
var cloud = CLOUD.cloud;
var BHB = U.BHB;
var C = U.C;

var DIMS = ['shooting', 'driving', 'defense', 'rebounding', 'stamina'];
/* S13：评分为六维 —— 第 6 维「传球」不落在 attrs（attrs 只有五维），
 * 而是由 attr20 的组织类三项（dribbleOrg/passOrg/driveKickOrg）中值派生。
 * fold20to5 明确忽略组织类 → 改传球不会反噬五维，两条链路互不干扰。 */
var PASSING = 'passing';
var ORG_KEYS = ['dribbleOrg', 'passOrg', 'driveKickOrg'];
var DIMS6 = DIMS.concat([PASSING]);
var DAY = 24 * 60 * 60 * 1000;
var SCORE_COOLDOWN_MS = 3 * DAY;
var SCORE_WINDOW_MS = 3 * DAY;
var RECOMPUTE_TTL_MS = 60 * 60 * 1000;
var ALPHA = 0.4;
var SELF_WEIGHT = 2.5;
var SELF_CAP = 10;
var SELF_REVIEW_DELTA = 15;
var PROFILE_EDIT_DAILY = 3;

var adminChecked = false;
var adminFlag = false;
var seeded = false;

function nowISO() { return new Date().toISOString(); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, Number(v) || 0)); }
function round(v) { return Math.round(clamp(v, C.ATTR_MIN, C.ATTR_MAX)); }
function uidOf(session) {
  var user = session && session.user;
  if (!user) return '';
  return String(user.id || user.uid || user.sub || '');
}
function nameOf(session) {
  var user = session && session.user;
  if (!user) return null;
  return typeof user.name === 'string' && user.name ? user.name : null;
}
function ok(result) {
  return !!(result && !result.error);
}
function messageOf(error) {
  if (!error) return '操作失败';
  return String(error.message || error.msg || error.code || error);
}

/* ---------------- 头像文件（云存储） ---------------- */
function readLocalFile(filePath) {
  return new Promise(function (resolve, reject) {
    try {
      var fs = wx.getFileSystemManager();
      fs.readFile({
        filePath: filePath,
        success: function (res) { resolve(res.data); },
        fail: function (e) { reject(new Error(String(e && e.errMsg || '读取头像失败'))); }
      });
    } catch (e) { reject(e); }
  });
}

async function uploadAvatar(localPath) {
  if (!localPath) return '';
  if (/^https?:\/\//.test(localPath) || localPath.indexOf('shared/') === 0) return localPath;
  var s = await requireSession();
  var bytes = await readLocalFile(localPath);
  var name = 'avatars/a_' + Date.now() + '_' + Math.floor(Math.random() * 1000) + '.jpg';
  var path = cloud.storage.sharedPath(uidOf(s), name);
  var r = await cloud.storage.upload(path, bytes, { contentType: 'image/jpeg', upsert: false });
  if (r && r.error) throw new Error(messageOf(r.error));
  return path;
}

async function avatarUrl(path) {
  if (!path) return '';
  if (path.indexOf('shared/') !== 0) return path;
  try {
    var r = await cloud.storage.createSignedUrl(path, 3600);
    if (r && r.error) return '';
    var d = r && r.data;
    if (typeof d === 'string') return d;
    if (d && typeof d.url === 'string') return d.url;
    if (d && typeof d.signedUrl === 'string') return d.signedUrl;
    if (d && typeof d.downloadUrl === 'string') return d.downloadUrl;
  } catch (e) {}
  return '';
}

/* ---------------- 会话与登录 ---------------- */
async function getSession() {
  try {
    var r = await cloud.auth.getSession();
    if (r && !r.error && r.data) return r.data;
  } catch (e) {}
  return null;
}

async function requireSession() {
  var s = await getSession();
  if (!s || !uidOf(s)) throw new Error('请先登录后再操作');
  return s;
}

function signIn() {
  return new Promise(function (resolve, reject) {
    if (typeof wx.login !== 'function') { reject(new Error('当前环境不支持微信登录')); return; }
    wx.login({
      success: function (res) {
        var code = res && res.code;
        if (!code) {
          console.error('[WorkBuddy Cloud] login failed', JSON.stringify({ stage: 'wx.login', message: 'no code' }));
          reject(new Error('微信登录失败，请重试'));
          return;
        }
        var appid = '';
        try { appid = wx.getAccountInfoSync().miniProgram.appId; } catch (e) { appid = ''; }
        cloud.auth.signInWithWechat(code, appid).then(function (out) {
          if (out && out.error) { reject(new Error(messageOf(out.error))); return; }
          adminChecked = false;
          // 首次登录自动初始化管理员：管理员表为空时，首个登录者成为管理员。
          // 该函数在服务端判定幂等，重复调用不会改变已有管理员。
          cloud.database.rpc('bhb_bootstrap_admin', {}).then(function () {
            adminChecked = false;
            resolve(out && out.data ? out.data : null);
          }).catch(function () { resolve(out && out.data ? out.data : null); });
        }).catch(function (e) {
          console.error('[WorkBuddy Cloud] login failed', JSON.stringify({ stage: 'wechat-login-handler', message: String(e && e.message || e) }));
          reject(new Error('微信登录失败，请重试'));
        });
      },
      fail: function (e) {
        console.error('[WorkBuddy Cloud] login failed', JSON.stringify({ stage: 'wx.login', message: String(e && e.errMsg || e) }));
        reject(new Error('微信登录失败，请重试'));
      }
    });
  });
}

async function signOut() {
  try { await cloud.auth.signOut(); } catch (e) {}
  adminChecked = false;
  adminFlag = false;
}

async function isAdmin() {
  if (adminChecked) return adminFlag;
  var s = await getSession();
  if (!s || !uidOf(s)) { adminChecked = true; adminFlag = false; return false; }
  try {
    var r = await cloud.database.rpc('bhb_is_admin', {});
    adminFlag = !!(r && !r.error && r.data === true);
  } catch (e) { adminFlag = false; }
  adminChecked = true;
  return adminFlag;
}

/* ---------------- 行映射 ---------------- */
function normalizeAttrs(raw, fallback) {
  var out = {};
  var src = raw && typeof raw === 'object' ? raw : {};
  DIMS.forEach(function (k) {
    var v = Number(src[k]);
    if (!isFinite(v)) v = fallback && isFinite(Number(fallback[k])) ? Number(fallback[k]) : 60;
    out[k] = round(v);
  });
  return out;
}

/* 传球当前值：由 attr20 组织类三项中值派生（与雷达图同源，缺失给中性 60）
 * S13：读写口径统一收在 utils/passing.js（可 Node 单测） */
function passingOfRow(row) {
  return P.passingOf((row && row.attr20) || {});
}

/* 把传球目标值写回 attr20：整体平移三项组织类区间（保形） */
function shiftOrg(attr20, target) {
  return P.shiftOrg(attr20, target);
}

/* 六维打分清洗：五维走 normalizeAttrs，传球按需附加（旧客户端只传五维仍然合法） */
function normalizeScore6(values, fallback) {
  var out = normalizeAttrs(values, fallback);
  var p = Number(values && values[PASSING]);
  if (isFinite(p)) out[PASSING] = round(clamp(p, C.ATTR_MIN, C.ATTR_MAX));
  return out;
}

function playerFromRow(row, profile) {
  if (!row) return null;
  var attrs = normalizeAttrs(row.attrs, row.base_attrs);
  var p = {
    id: row.player_key,
    playerKey: row.player_key,
    name: (profile && profile.name) || row.name || '未命名',
    number: Number(row.number) || 0,
    hand: row.hand || 'R',
    position: (profile && profile.position) || row.position || '',
    avatar: (profile && profile.avatar) || row.avatar || '',
    bio: (profile && profile.bio) || row.bio || '',
    note: row.note || '',
    attrs: attrs,
    attr20: row.attr20 || {},
    staminaMax: Number(row.stamina_max) || attrs.stamina,
    baseAttrs: normalizeAttrs(row.base_attrs, attrs),
    history: Array.isArray(row.history) ? row.history : [],
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    createdAt: row.created_at || '',
    lastComputedAt: row.last_computed_at || '',
    hasAvatar: !!((profile && profile.avatar) || row.avatar)
  };
  return p;
}

/* ---------------- 默认种子 ---------------- */
async function seedFromLocal(session) {
  if (seeded) return 0;
  var existing = await cloud.database.from('player').select('player_key', { count: 'exact', head: true });
  if (ok(existing) && Number(existing.count) > 0) { seeded = true; return 0; }

  var raw = (U.SD && U.SD.RAW) || [];
  if (!raw.length) { seeded = true; return 0; }
  var ownerName = nameOf(session);
  var playerRows = [], profileRows = [];
  raw.forEach(function (r) {
    var p;
    try { p = BHB.Schema.newPlayer(r); } catch (e) { return; }
    if (!p || !p.id) return;
    var attrs = normalizeAttrs(p.attrs, null);
    var key = String(p.id);
    playerRows.push({
      player_key: key, name: p.name || '未命名', number: Number(p.number) || 0,
      hand: p.hand || 'R', position: '', avatar: '', bio: '', note: p.note || '',
      base_attrs: attrs, attrs: attrs, attr20: p.attr20 || {},
      stamina_max: Number(p.staminaMax) || attrs.stamina,
      owner_name: ownerName
    });
    profileRows.push({ player_key: key, name: p.name || '未命名', position: '', avatar: '', bio: '' });
  });
  if (!playerRows.length) { seeded = true; return 0; }
  var pr = await cloud.database.from('player').insert(playerRows).select('player_key');
  if (!ok(pr)) throw new Error(messageOf(pr && pr.error));
  var pf = await cloud.database.from('player_profile').insert(profileRows).select('player_key');
  if (!ok(pf)) throw new Error(messageOf(pf && pf.error));
  seeded = true;
  return playerRows.length;
}

/* ---------------- 懒计算 ---------------- */
async function recentScores(targetKey) {
  var cutoff = new Date(Date.now() - SCORE_WINDOW_MS).toISOString();
  var r = await cloud.database.from('score_event').select('*')
    .eq('target_key', targetKey)
    .eq('invalid', false)
    .gte('created_at', cutoff)
    .order('created_at', { ascending: false });
  if (!ok(r)) return [];
  return (r.data || []).filter(function (e) {
    if (!e || e.invalid) return false;
    if (e.needs_review && !(e.reviewed && e.review_result === 'approved')) return false;
    return true;
  });
}

function meanOf(events, dim) {
  var vals = events.map(function (e) { return e && e.scores ? Number(e.scores[dim]) : NaN; })
    .filter(function (v) { return isFinite(v); });
  if (!vals.length) return null;
  return vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
}

async function recomputePlayer(playerKey) {
  var pr = await cloud.database.from('player').select('*').eq('player_key', playerKey).maybeSingle();
  if (!ok(pr) || !pr.data) return null;
  var row = pr.data;
  var events = await recentScores(playerKey);
  var others = events.filter(function (e) { return !e.is_self; });
  var selfRows = events.filter(function (e) { return !!e.is_self; });
  var selfRow = selfRows.length ? selfRows[0] : null;
  var base = normalizeAttrs(row.base_attrs, row.attrs);
  var current = normalizeAttrs(row.attrs, base);
  var next = {};

  DIMS.forEach(function (dim) {
    var co = meanOf(others, dim);
    var cs = selfRow && selfRow.scores ? Number(selfRow.scores[dim]) : NaN;
    var vo = co == null ? current[dim] : clamp(base[dim] * (1 - ALPHA) + co * ALPHA, C.ATTR_MIN, C.ATTR_MAX);
    var va;
    if (co == null && !isFinite(cs)) {
      va = current[dim];
    } else {
      var community = co == null ? (isFinite(cs) ? cs : base[dim]) : co;
      var weightN = co == null ? 0 : others.length;
      var ca = (community * weightN + (isFinite(cs) ? cs : base[dim]) * SELF_WEIGHT) / (weightN + SELF_WEIGHT);
      va = clamp(base[dim] * (1 - ALPHA) + ca * ALPHA, C.ATTR_MIN, C.ATTR_MAX);
    }
    next[dim] = round(clamp(va, vo - SELF_CAP, vo + SELF_CAP));
  });

  var staminaMax = Number(row.stamina_max) || next.stamina;
  var attr20 = BHB.Schema.project5to20 ? BHB.Schema.project5to20(row.attr20 || {}, next, staminaMax) : (row.attr20 || {});

  /* S13 第 6 维「传球」：与五维同一套聚合口径（ALPHA 混合 + 自评加权 + SELF_CAP），
   * 基线取当前传球值（库里没有 base 传球字段），算完再回写组织类三项区间。 */
  var passingNow = passingOfRow(row);
  var co6 = meanOf(others, PASSING);
  var cs6 = selfRow && selfRow.scores ? Number(selfRow.scores[PASSING]) : NaN;
  if (co6 != null || isFinite(cs6)) {
    var vo6 = co6 == null ? passingNow : clamp(passingNow * (1 - ALPHA) + co6 * ALPHA, C.ATTR_MIN, C.ATTR_MAX);
    var va6;
    if (co6 == null && !isFinite(cs6)) {
      va6 = passingNow;
    } else {
      var community6 = co6 == null ? (isFinite(cs6) ? cs6 : passingNow) : co6;
      var weightN6 = co6 == null ? 0 : others.length;
      var ca6 = (community6 * weightN6 + (isFinite(cs6) ? cs6 : passingNow) * SELF_WEIGHT) / (weightN6 + SELF_WEIGHT);
      va6 = clamp(passingNow * (1 - ALPHA) + ca6 * ALPHA, C.ATTR_MIN, C.ATTR_MAX);
    }
    var nextPassing = round(clamp(va6, vo6 - SELF_CAP, vo6 + SELF_CAP));
    if (nextPassing !== passingNow) attr20 = shiftOrg(attr20, nextPassing);
  }

  var folded = BHB.AbilityChain && BHB.AbilityChain.fold20to5
    ? BHB.AbilityChain.fold20to5(attr20, staminaMax)
    : next;
  next = normalizeAttrs(folded, next);
  var history = Array.isArray(row.history) ? row.history.slice() : [];
  history.push({ at: nowISO(), attrs: next, overall: BHB.PlayerModel.calcOverall({ attrs: next }) || 0 });
  if (history.length > 30) history = history.slice(history.length - 30);

  var upd = await cloud.database.from('player').update({
    attrs: next, attr20: attr20, history: history,
    last_computed_at: nowISO(), updated_at: nowISO()
  }).eq('player_key', playerKey).select('player_key');
  if (!ok(upd)) return null;
  return { data: upd.data && upd.data[0] ? upd.data[0] : { player_key: playerKey } };
}

async function recomputeStale(rows, limit) {
  var now = Date.now();
  var stale = rows.filter(function (r) {
    var t = Date.parse(r.last_computed_at || '');
    return !isFinite(t) || (now - t) > RECOMPUTE_TTL_MS;
  }).slice(0, limit || 8);
  for (var i = 0; i < stale.length; i++) {
    try { await recomputePlayer(stale[i].player_key); } catch (e) {}
  }
}

/* ---------------- 公共读取 ---------------- */
async function listPlayers() {
  var session = await getSession();
  try { await seedFromLocal(session); } catch (e) {}
  var pr = await cloud.database.from('player').select('*').order('created_at', { ascending: true }).limit(200);
  if (!ok(pr)) return [];
  var rows = pr.data || [];
  if (!rows.length) return [];
  await recomputeStale(rows, 8);
  var pr2 = await cloud.database.from('player').select('*').order('created_at', { ascending: true }).limit(200);
  if (ok(pr2) && pr2.data && pr2.data.length) rows = pr2.data;
  var pf = await cloud.database.from('player_profile').select('*').limit(200);
  var profileMap = {};
  if (ok(pf) && Array.isArray(pf.data)) {
    pf.data.forEach(function (row) { if (row && row.player_key) profileMap[row.player_key] = row; });
  }
  var players = rows.map(function (row) { return playerFromRow(row, profileMap[row.player_key]); }).filter(Boolean);
  for (var i = 0; i < players.length; i++) {
    if (players[i].avatar && players[i].avatar.indexOf('shared/') === 0) {
      players[i].avatar = await avatarUrl(players[i].avatar);
    }
  }
  return players;
}

/* ---------------- 认领 / 自创 ---------------- */
async function getMyClaim() {
  var s = await requireSession();
  var uid = uidOf(s);
  var r = await cloud.database.from('claim').select('*').eq('uid', uid).maybeSingle();
  if (!ok(r)) throw new Error(messageOf(r && r.error));
  if (!r.data) return null;
  var claim = r.data;
  if (claim.player_key) {
    var pr = await cloud.database.from('player').select('*').eq('player_key', claim.player_key).maybeSingle();
    claim.player = ok(pr) && pr.data ? playerFromRow(pr.data, null) : null;
    if (claim.player && claim.player.avatar && claim.player.avatar.indexOf('shared/') === 0) {
      claim.player.avatar = await avatarUrl(claim.player.avatar);
    }
  }
  return claim;
}

async function submitClaim(input) {
  var s = await requireSession();
  var uid = uidOf(s);
  var displayName = nameOf(s);
  var existing = await cloud.database.from('claim').select('*').eq('uid', uid).maybeSingle();
  if (!ok(existing)) throw new Error(messageOf(existing && existing.error));
  if (existing.data && (existing.data.status === 'pending' || existing.data.status === 'bound')) {
    throw new Error('你已有待确认或已绑定的球员，请先联系管理员处理');
  }

  var key = input.playerKey;
  if (!key) {
    var avatarPath = await uploadAvatar(input.avatar);
    var rawPlayer = BHB.Schema.newPlayer({
      name: input.name, number: Number(input.number) || 0, hand: input.hand || 'R',
      attrs: input.attrs, note: input.note || ''
    });
    var attrs = normalizeAttrs(rawPlayer.attrs, null);
    key = 'c_' + uid.slice(0, 6) + '_' + Date.now();
    var pr0 = await cloud.database.from('player').insert({
      player_key: key, name: rawPlayer.name, number: rawPlayer.number, hand: rawPlayer.hand,
      position: '', avatar: avatarPath, bio: '', note: rawPlayer.note || '',
      base_attrs: attrs, attrs: attrs, attr20: rawPlayer.attr20 || {},
      stamina_max: Number(rawPlayer.staminaMax) || attrs.stamina,
      owner_name: displayName
    }).select('player_key');
    if (!ok(pr0)) throw new Error(messageOf(pr0 && pr0.error));
    var pf0 = await cloud.database.from('player_profile').insert({
      player_key: key, name: rawPlayer.name, position: '', avatar: avatarPath, bio: ''
    }).select('player_key');
    if (!ok(pf0)) throw new Error(messageOf(pf0 && pf0.error));
  }

  var payload = {
    player_key: key, display_name: displayName, status: 'pending',
    bound_at: null, updated_at: nowISO()
  };
  var out;
  if (existing.data) {
    out = await cloud.database.from('claim').update(payload).eq('uid', uid).select('*');
  } else {
    payload.uid = uid;
    payload.created_at = nowISO();
    out = await cloud.database.from('claim').insert(payload).select('*');
  }
  if (!ok(out)) throw new Error(messageOf(out && out.error));
  return { playerKey: key, claim: out.data && out.data[0] ? out.data[0] : null };
}

/* ---------------- L2 资料 ---------------- */
async function updateProfile(playerKey, patch) {
  await requireSession();
  var avatarPath = patch.avatar == null ? null : await uploadAvatar(String(patch.avatar));
  var r = await cloud.database.rpc('bhb_update_profile', {
    p_key: playerKey,
    p_name: patch.name == null ? null : String(patch.name).trim(),
    p_position: patch.position == null ? null : String(patch.position).trim(),
    p_avatar: avatarPath,
    p_bio: patch.bio == null ? null : String(patch.bio).trim()
  });
  if (r && r.error) throw new Error(messageOf(r.error));
  return true;
}

async function myProfileStatus(playerKey) {
  var s = await getSession();
  if (!s) return { editable: false, used: 0, limit: PROFILE_EDIT_DAILY };
  var pr = await cloud.database.from('player_profile').select('edit_count_today,last_edit_date,owner_id')
    .eq('player_key', playerKey).maybeSingle();
  if (!ok(pr) || !pr.data) return { editable: false, used: 0, limit: PROFILE_EDIT_DAILY };
  var used = 0;
  if (pr.data.last_edit_date === new Date().toISOString().slice(0, 10)) used = Number(pr.data.edit_count_today) || 0;
  var mine = pr.data.owner_id === uidOf(s);
  return { editable: mine || await isAdmin(), used: used, limit: PROFILE_EDIT_DAILY };
}

/* ---------------- L3 打分 ---------------- */
async function needsReview(selfValues, targetKey) {
  var events = await recentScores(targetKey);
  var others = events.filter(function (e) { return !e.is_self; });
  if (!others.length) return false;
  /* S13：六维（含传球）都参与「自评与社区差异过大」判定；打分里没带传球则跳过 */
  return DIMS6.some(function (dim) {
    var mean = meanOf(others, dim);
    var self = Number(selfValues && selfValues[dim]);
    return mean != null && isFinite(self) && Math.abs(self - mean) > SELF_REVIEW_DELTA;
  });
}

async function submitScore(targetKey, values, isSelf) {
  var s = await requireSession();
  var clean = normalizeScore6(values, null);
  var review = false;
  if (isSelf) review = await needsReview(clean, targetKey);
  var r = await cloud.database.rpc('bhb_submit_score', {
    p_target: targetKey,
    p_scores: clean,
    p_is_self: !!isSelf,
    p_needs_review: review
  });
  if (r && r.error) throw new Error(messageOf(r.error));
  await recomputePlayer(targetKey);
  return { needsReview: review, id: r && r.data };
}

/* 被打分球员当前分数（S12 起为打分面板起始值；S13 起为六维，含传球）
 * 优先云端最新聚合值，断网/未登录回退本机资料库快照；都没有则返回 null 由调用方兜底 60。 */
async function currentScores(targetKey) {
  var key = String(targetKey || '');
  if (!key) return null;
  var fallback = null;
  try {
    var local = (U.PM && typeof U.PM.get === 'function') ? U.PM.get(key) : null;
    if (local && local.attrs) {
      fallback = normalizeAttrs(local.attrs, null);
      fallback[PASSING] = round((U.PM && typeof U.PM.passingOf === 'function')
        ? U.PM.passingOf(local) : 60);
    }
  } catch (e) {}
  try {
    var r = await cloud.database.from('player').select('attrs,base_attrs,attr20').eq('player_key', key).maybeSingle();
    if (ok(r) && r.data) {
      var out = normalizeAttrs(r.data.attrs, r.data.base_attrs);
      out[PASSING] = passingOfRow(r.data);
      return out;
    }
  } catch (e) {}
  return fallback;
}

async function listMyScores() {
  var s = await requireSession();
  var r = await cloud.database.from('score_event').select('*')
    .eq('scorer_uid', uidOf(s)).order('created_at', { ascending: false }).limit(50);
  if (!ok(r)) throw new Error(messageOf(r && r.error));
  return (r.data || []).map(function (e) {
    return {
      id: e.id, targetKey: e.target_key,
      /* S13：保留第 6 维传球，避免「我的打分记录」里看不到传球分 */
      scores: normalizeScore6(e.scores, null), isSelf: !!e.is_self,
      needsReview: !!e.needs_review, reviewed: !!e.reviewed,
      reviewResult: e.review_result || '', createdAt: e.created_at
    };
  });
}

async function scoreCooldownLeft(targetKey) {
  var s = await getSession();
  if (!s) return 0;
  var r = await cloud.database.from('score_event').select('created_at')
    .eq('scorer_uid', uidOf(s)).eq('target_key', targetKey)
    .order('created_at', { ascending: false }).limit(1);
  if (!ok(r) || !r.data || !r.data.length) return 0;
  var t = Date.parse(r.data[0].created_at);
  if (!isFinite(t)) return 0;
  return Math.max(0, SCORE_COOLDOWN_MS - (Date.now() - t));
}

async function listHistory(playerKey) {
  var r = await cloud.database.from('player').select('history').eq('player_key', playerKey).maybeSingle();
  if (!ok(r) || !r.data) return [];
  return Array.isArray(r.data.history) ? r.data.history : [];
}

/* ---------------- 管理员 ---------------- */
async function listClaims(status) {
  if (!await isAdmin()) throw new Error('无管理员权限');
  var q = cloud.database.from('claim').select('*').order('created_at', { ascending: false }).limit(100);
  if (status) q = q.eq('status', status);
  var r = await q;
  if (!ok(r)) throw new Error(messageOf(r && r.error));
  return r.data || [];
}

async function claimAction(id, action) {
  if (!await isAdmin()) throw new Error('无管理员权限');
  var r = await cloud.database.rpc('bhb_admin_claim_action', { p_claim_id: Number(id), p_action: action });
  if (r && r.error) throw new Error(messageOf(r.error));
  return true;
}

async function listReviewScores() {
  if (!await isAdmin()) throw new Error('无管理员权限');
  var r = await cloud.database.from('score_event').select('*')
    .eq('needs_review', true).eq('reviewed', false)
    .order('created_at', { ascending: false }).limit(100);
  if (!ok(r)) throw new Error(messageOf(r && r.error));
  return r.data || [];
}

async function reviewScore(id, approve) {
  if (!await isAdmin()) throw new Error('无管理员权限');
  var r = await cloud.database.rpc('bhb_admin_review_score', { p_event_id: Number(id), p_approve: !!approve });
  if (r && r.error) throw new Error(messageOf(r.error));
  return true;
}

async function setAttrs(playerKey, attrs, attr20, stamina, baseAttrs) {
  if (!await isAdmin()) throw new Error('无管理员权限');
  var r = await cloud.database.rpc('bhb_admin_set_attrs', {
    p_key: playerKey, p_attrs: normalizeAttrs(attrs, null),
    p_attr20: attr20 || {}, p_stamina: Number(stamina) || 60,
    p_base: baseAttrs ? normalizeAttrs(baseAttrs, null) : null
  });
  if (r && r.error) throw new Error(messageOf(r.error));
  return true;
}

async function listAudit() {
  if (!await isAdmin()) throw new Error('无管理员权限');
  var r = await cloud.database.from('admin_audit').select('*').order('created_at', { ascending: false }).limit(50);
  if (!ok(r)) throw new Error(messageOf(r && r.error));
  return r.data || [];
}

module.exports = {
  DIMS: DIMS, DIMS6: DIMS6, PASSING: PASSING, ALPHA: ALPHA, SELF_WEIGHT: SELF_WEIGHT,
  SELF_CAP: SELF_CAP, SELF_REVIEW_DELTA: SELF_REVIEW_DELTA,
  PROFILE_EDIT_DAILY: PROFILE_EDIT_DAILY,
  RECOMPUTE_TTL_MS: RECOMPUTE_TTL_MS,
  getSession: getSession, requireSession: requireSession, signIn: signIn, signOut: signOut,
  isAdmin: isAdmin, uidOf: uidOf, nameOf: nameOf,
  listPlayers: listPlayers, recomputePlayer: recomputePlayer,
  getMyClaim: getMyClaim, submitClaim: submitClaim,
  updateProfile: updateProfile, myProfileStatus: myProfileStatus,
  submitScore: submitScore, listMyScores: listMyScores,
  scoreCooldownLeft: scoreCooldownLeft, currentScores: currentScores, listHistory: listHistory,
  listClaims: listClaims, claimAction: claimAction,
  listReviewScores: listReviewScores, reviewScore: reviewScore,
  setAttrs: setAttrs, listAudit: listAudit
};
