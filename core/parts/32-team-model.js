/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 32-team-model.js =====
 * 队伍模型 BHB.TeamModel（契约 §5 队伍部分）。
 * 4 人首发 + 0..4 替补；评估不依赖位置（无 position 体系）。
 * 持久化走 DataStore。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var DS = BHB.DataStore;
  var SCHEMA = BHB.Schema;
  var PM = BHB.PlayerModel;
  var ER = 'E_TEAM';

  function err(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  function loadAll() { return DS.load(C.KEYS.TEAMS, []); }
  function saveAll(list) {
    try { DS.save(C.KEYS.TEAMS, list); }
    catch (e) { throw err(ER, 'E_SAVE_FAILED: ' + (e && e.message || e)); }
  }
  function playerMap() {
    var map = {};
    try {
      var all = PM.list();
      all.forEach(function (p) { map[p.id] = p; });
    } catch (e) {}
    return map;
  }

  function list() { return loadAll().slice(); }
  function get(id) {
    var all = loadAll();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  function create(partial) {
    var v = SCHEMA.validateTeam(partial);
    if (!v.ok) throw err(ER, 'E_VALIDATION: ' + v.errors.map(function (x) { return x.field + ' ' + x.msg; }).join('; '));
    var all = loadAll();
    all.push(v.value);
    saveAll(all);
    if (BHB.Bus) BHB.Bus.emit(C.CH.DATA_CHANGED, { key: C.KEYS.TEAMS });
    return v.value;
  }

  function update(id, patch) {
    var all = loadAll();
    var idx = -1;
    for (var i = 0; i < all.length; i++) if (all[i].id === id) { idx = i; break; }
    if (idx < 0) throw err(ER, 'E_NOT_FOUND');
    var merged = Util.deepClone(all[idx]);
    Object.keys(patch).forEach(function (k) { if (patch[k] !== undefined) merged[k] = patch[k]; });
    merged.updatedAt = Util.nowISO();
    var v = SCHEMA.validateTeam(merged);
    if (!v.ok) throw err(ER, 'E_VALIDATION: ' + v.errors.map(function (x) { return x.field + ' ' + x.msg; }).join('; '));
    all[idx] = v.value;
    saveAll(all);
    if (BHB.Bus) BHB.Bus.emit(C.CH.DATA_CHANGED, { key: C.KEYS.TEAMS });
    return v.value;
  }

  function remove(id) {
    var all = loadAll();
    var idx = -1;
    for (var i = 0; i < all.length; i++) if (all[i].id === id) { idx = i; break; }
    if (idx < 0) throw err(ER, 'E_NOT_FOUND');
    all.splice(idx, 1);
    saveAll(all);
    if (BHB.Bus) BHB.Bus.emit(C.CH.DATA_CHANGED, { key: C.KEYS.TEAMS });
    return { ok: true };
  }

  /** 阵容强度评分（预览用，非细分胜率）：首发权重 1.0 + 替补权重 0.6 */
  function teamStrength(team) {
    if (!team) return 0;
    var map = playerMap();
    var score = 0, n = 0;
    (team.starters || []).forEach(function (pid) {
      var p = map[pid];
      if (p) { score += PM.calcOverall(p); n++; }
    });
    (team.bench || []).forEach(function (pid) {
      var p = map[pid];
      if (p) { score += PM.calcOverall(p) * 0.6; n++; }
    });
    return n ? Math.round(score / n) : 0;
  }

  /** 阵容评估：校验、人数、平均五维、强项/短板、强度 */
  function evaluateRoster(team) {
    var v = SCHEMA.validateTeam(team);
    var map = playerMap();
    var ids = (team.starters || []).concat(team.bench || []);
    var present = ids.map(function (pid) { return map[pid]; }).filter(Boolean);
    var avg = {};
    C.ATTRS.forEach(function (a) { avg[a] = 0; });
    present.forEach(function (p) {
      C.ATTRS.forEach(function (a) { avg[a] += (p.attrs[a] || 0); });
    });
    if (present.length) {
      C.ATTRS.forEach(function (a) { avg[a] = Math.round(avg[a] / present.length); });
    }
    var best = null, worst = null;
    C.ATTRS.forEach(function (a) {
      if (best === null || avg[a] > avg[best]) best = a;
      if (worst === null || avg[a] < avg[worst]) worst = a;
    });
    return {
      valid: v.ok,
      errors: v.errors,
      starterCount: (team.starters || []).length,
      benchCount: (team.bench || []).length,
      avgAttrs: avg,
      strength: teamStrength(team),
      strengthTop: best ? C.ATTR_LABEL[best] : null,
      strengthWeak: worst ? C.ATTR_LABEL[worst] : null
    };
  }

  var TeamModel = {
    list: list, get: get, create: create, update: update, remove: remove,
    teamStrength: teamStrength, evaluateRoster: evaluateRoster
  };

  BHB.TeamModel = TeamModel;
  BHB.register('TeamModel', ['C', 'Util', 'DataStore', 'Schema', 'PlayerModel'], null, TeamModel);
})(window.BHB = window.BHB || {});
