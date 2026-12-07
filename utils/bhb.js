/* ===== utils/bhb.js =====
 * 小程序侧适配层：把原 H5 的 BHB.UI 能力（设置、校验、头像、格式化、
 * 生涯聚合、Toast / 确认框、跨页状态）翻译成 wx API + 数据预处理。
 * 逻辑层（core/）保持零改动；本文件是视图层唯一依赖 BHB 的地方。
 */
const BHB = require('../core/index.js');
const C = BHB.C;
const DS = BHB.DataStore;
const PM = BHB.PlayerModel;
const SD = BHB.SampleData;

const SETTINGS_DEFAULT = {
  targetScore: 6, benchSize: 0, speed: 1,
  autoRotation: true, textOnlyMode: false, soundOn: false, theme: 'default',
  bg: 'hero', bgCustom: ''
};

const CAREER_KEYS = ['pts', 'fgm', 'fga', 'pm', 'pa', 'ia', 'im',
  'orb', 'drb', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf', 'clearStl', 'poss'];

const ROUTE_PATHS = {
  home: '/pages/index/index',
  ranking: '/pages/ranking/ranking',
  players: '/pages/players/players',
  mine: '/pages/mine/mine',
  admin: '/pages/admin/admin',
  lineup: '/pages/lineup/lineup',
  match: '/pages/match/match',
  stats: '/pages/stats/stats',
  tournament: '/pages/tournament/tournament'
};

function app() { return getApp(); }
function state() { return getApp().globalData; }

/* ---------------- 设置 ---------------- */
function settings() {
  const s = DS.load(C.KEYS.SETTINGS, {}) || {};
  const out = {};
  Object.keys(SETTINGS_DEFAULT).forEach(function (k) {
    out[k] = (s && s[k] !== undefined) ? s[k] : SETTINGS_DEFAULT[k];
  });
  if (!isFinite(out.targetScore)) out.targetScore = C.TARGET_DEFAULT;
  return out;
}
function saveSettings(patch) {
  const next = settings();
  Object.keys(patch || {}).forEach(function (k) { next[k] = patch[k]; });
  DS.save(C.KEYS.SETTINGS, next);
  return next;
}

/* ---------------- 反馈 ---------------- */
function toast(text, type) {
  wx.showToast({
    title: String(text == null ? '' : text).slice(0, 40),
    icon: 'none',
    duration: type === 'error' ? 4000 : 2600
  });
}
function confirmDanger(title, body, dangerText) {
  return new Promise(function (resolve) {
    wx.showModal({
      title: title, content: body || '', confirmText: dangerText || '确定',
      confirmColor: '#DC2626', cancelText: '取消',
      success: function (r) { resolve(!!r.confirm); },
      fail: function () { resolve(false); }
    });
  });
}
function confirmAsk(title, body, okText) {
  return new Promise(function (resolve) {
    wx.showModal({
      title: title, content: body || '', confirmText: okText || '确定', cancelText: '取消',
      success: function (r) { resolve(!!r.confirm); },
      fail: function () { resolve(false); }
    });
  });
}
function safeWrite(fn, label) {
  try { fn(); return true; }
  catch (e) {
    toast('「' + (label || '保存') + '」失败：' + ((e && e.message) || e), 'error');
    return false;
  }
}

/* ---------------- 导航 ---------------- */
function go(route, query) {
  const base = ROUTE_PATHS[route];
  if (!base) return;
  /* 支持透传查询串（如从球员库点「认领」直接打开我的页认领面板） */
  const url = query ? base + (base.indexOf('?') >= 0 ? '&' : '?') + query : base;
  wx.redirectTo({ url: url, fail: function () { wx.reLaunch({ url: url }); } });
}

/* ---------------- 头像 ---------------- */
function avatarsMap() { return DS.load(C.KEYS.AVATARS, {}) || {}; }
function avatarSrc(pid, map) {
  const m = map || avatarsMap();
  const custom = m[pid];
  // 用户上传的本地文件路径优先
  if (custom && typeof custom === 'string' && custom.indexOf('data:') !== 0) return custom;
  // 默认头像与 H5 一致直接使用 data URL；预览沙箱与真机均支持，避免静态路径解析失败
  if (SD.RAW_AVATARS[pid]) return SD.RAW_AVATARS[pid];
  if (custom && typeof custom === 'string' && custom.indexOf('data:') === 0) return custom;
  return '';
}
function setAvatar(id, src) {
  const m = avatarsMap(); m[id] = src; DS.save(C.KEYS.AVATARS, m);
}
function clearAvatar(id) {
  const m = avatarsMap(); delete m[id]; DS.save(C.KEYS.AVATARS, m);
}

/* ---------------- 球员派生 ---------------- */
function overall(p) { try { return PM.calcOverall(p); } catch (e) { return 0; } }
function styleTag(p) { try { return PM.deriveStyleTag(p); } catch (e) { return C.STYLE_TAGS.GRINDER; } }
function ovrTier(v) { return v >= 78 ? 'tier-a' : (v >= 62 ? 'tier-b' : 'tier-c'); }
function attrLevel(v) { return v >= 85 ? 'lv-elite' : (v >= 70 ? 'lv-high' : (v >= 50 ? 'lv-mid' : 'lv-low')); }
function initials(name) {
  const s = String(name || '').trim();
  if (!s) return '?';
  if (/^[\x00-\x7F]+$/.test(s)) {
    const parts = s.split(/\s+/).filter(Boolean);
    return (parts.length >= 2 ? parts[0][0] + parts[1][0] : s.slice(0, 2)).toUpperCase();
  }
  return s.length <= 2 ? s : s.slice(-2);
}
const LOGO_HUES = [12, 28, 42, 200, 212, 226, 150, 168, 340, 356, 268, 288];
function logoColor(id) {
  let h = 5381;
  const s = String(id || '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  const hue = LOGO_HUES[h % LOGO_HUES.length];
  const sat = 52 + (h >> 4) % 16;
  const lig = 38 + (h >> 8) % 10;
  return 'hsl(' + hue + ',' + sat + '%,' + lig + '%)';
}
function attrBars(p) {
  const attrs = (p && p.attrs) || {};
  const out = C.ATTRS.map(function (k) {
    const v = Math.max(0, Math.min(100, Number(attrs[k]) || 0));
    return { key: k, label: C.ATTR_LABEL[k], value: v, level: attrLevel(v) };
  });
  /* 网页版是六维（含传球），这里补第 6 条 */
  const passing = Math.max(0, Math.min(100, Math.round(PM.passingOf(p) || 0)));
  out.push({ key: 'passing', label: '传球', value: passing, level: attrLevel(passing) });
  return out;
}
function styleTagOptions() {
  return [{ value: 'all', label: '全部' }].concat(
    Object.keys(C.STYLE_TAGS).map(function (k) { return { value: C.STYLE_TAGS[k], label: C.STYLE_TAGS[k] }; })
  );
}

/* ---------------- 格式化 ---------------- */
function pct(made, att, digits) {
  if (!att) return '—';
  return (made / att * 100).toFixed(digits === undefined ? 1 : digits) + '%';
}
function pad(n) { return n < 10 ? '0' + n : String(n); }
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function fmtDateShort(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/* ---------------- 校验 ---------------- */
const validate = {
  name: function (raw, opts) {
    const s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!s) return '总得有个名字吧';
    if (s.length > 8) return '名字最多 8 个字';
    if (opts && Array.isArray(opts.existing)) {
      const dup = opts.existing.some(function (p) {
        return p.id !== (opts.selfId || null) && String(p.name).trim() === s;
      });
      if (dup) return '已经有一个「' + s + '」了，换个昵称？';
    }
    return null;
  },
  number: function (raw) {
    const n = Number(raw);
    if (raw === '' || raw === null || raw === undefined || !isFinite(n) || Math.floor(n) !== n) return '球衣号只能是 0 到 99 的整数';
    if (n < 0 || n > 99) return '球衣号只能是 0 到 99';
    return null;
  },
  attr: function (raw) {
    const n = Number(raw);
    if (raw === '' || !isFinite(n) || Math.floor(n) !== n) return '属性范围 ' + C.ATTR_MIN + '–' + C.ATTR_MAX + '，别搞 999';
    if (n < C.ATTR_MIN || n > C.ATTR_MAX) return '属性范围 ' + C.ATTR_MIN + '–' + C.ATTR_MAX + '，别搞 999';
    return null;
  },
  targetScore: function (raw) {
    const n = Number(raw);
    if (raw === '' || raw === null || raw === undefined || !isFinite(n) || Math.floor(n) !== n) {
      return '目标分要填 ' + C.TARGET_MIN + '–' + C.TARGET_MAX + ' 的整数';
    }
    if (n < C.TARGET_MIN || n > C.TARGET_MAX) return '目标分只能是 ' + C.TARGET_MIN + '–' + C.TARGET_MAX;
    return null;
  },
  note: function (raw) { return String(raw || '').length > 50 ? '备注最多 50 字' : null; }
};

/* ---------------- 比赛记录与生涯 ---------------- */
function games() {
  const a = DS.load(C.KEYS.GAMES, []);
  return Array.isArray(a) ? a.slice() : [];
}
function saveGame(result) {
  const a = games();
  a.unshift(result);
  const limit = C.RECENT_LIMIT || 30;
  if (a.length > limit) a.length = limit;
  DS.save(C.KEYS.GAMES, a);
}
function careerAgg(list) {
  const agg = {};
  (list || []).forEach(function (g) {
    ['home', 'away'].forEach(function (side) {
      const rows = (g && g.box && g.box[side]) || [];
      const win = !!g && g.winner === side;
      rows.forEach(function (r) {
        if (!r || !r.id) return;
        let a = agg[r.id];
        if (!a) {
          a = agg[r.id] = { id: r.id, name: r.name, games: 0, wins: 0, highPts: 0, lastAt: null };
          CAREER_KEYS.forEach(function (k) { a[k] = 0; });
        }
        a.games++;
        if (win) a.wins++;
        const l = r.line || {};
        CAREER_KEYS.forEach(function (k) { a[k] += (l[k] || 0); });
        if ((l.pts || 0) > a.highPts) a.highPts = l.pts || 0;
        const at = String((g && g.at) || '');
        if (at && (!a.lastAt || at > a.lastAt)) a.lastAt = at;
      });
    });
  });
  return agg;
}
function careerOf(pid) { return pid ? (careerAgg(games())[pid] || null) : null; }

/* ---------------- 默认球员库 ---------------- */
function seedPlayers() {
  const n = SD.loadSamplePlayers();
  toast(n > 0 ? ('已导入 ' + n + ' 名默认球员（含头像）') : '默认球员库已全部导入', 'success');
  return n;
}
function seedCount() { return (SD.RAW || []).length; }

module.exports = {
  BHB: BHB, C: C, DS: DS, PM: PM, SD: SD,
  app: app, state: state, go: go,
  settings: settings, saveSettings: saveSettings,
  toast: toast, confirmDanger: confirmDanger, confirmAsk: confirmAsk, safeWrite: safeWrite,
  avatarsMap: avatarsMap, avatarSrc: avatarSrc, setAvatar: setAvatar, clearAvatar: clearAvatar,
  overall: overall, styleTag: styleTag, ovrTier: ovrTier, attrLevel: attrLevel,
  initials: initials, logoColor: logoColor, attrBars: attrBars, styleTagOptions: styleTagOptions,
  pct: pct, fmtDate: fmtDate, fmtDateShort: fmtDateShort,
  validate: validate,
  games: games, saveGame: saveGame, careerAgg: careerAgg, careerOf: careerOf,
  seedPlayers: seedPlayers, seedCount: seedCount,
  ROUTE_PATHS: ROUTE_PATHS
};
