/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 30-player-model.js =====
 * 球员模型 BHB.PlayerModel（契约 §4）。
 * 无 position 字段；综合评分走统一权重 C.OVR_WEIGHTS；球风标签由属性分布推导。
 * 数据持久化走 DataStore（BHB.DataStore 由 App 在 boot 前 init）。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var DS = BHB.DataStore;
  var SCHEMA = BHB.Schema;
  var ER = 'E_PLAYER';
  var PERSONA_DEF = (C.PERSONA_DEFAULT != null) ? C.PERSONA_DEFAULT : 0.5;   // P2-7 中性锚点

  function err(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  // ---- 计算 ----

  /** 综合评分：统一权重，1..99，四舍五入 + 钳制 */
  function calcOverall(player) {
    if (!player || !player.attrs) return 0;
    var sum = 0;
    C.ATTRS.forEach(function (a) {
      sum += (player.attrs[a] || 0) * (C.OVR_WEIGHTS[a] || 0);
    });
    return Util.clamp(Math.round(sum), C.OVR_MIN, C.OVR_MAX);
  }

  /** 球风标签：7 选 1，纯函数、确定性（并列按 C.ATTRS 顺序取先者） */
  function deriveStyleTag(player) {
    if (!player || !player.attrs) return C.STYLE_TAGS.GRINDER;
    var attrs = player.attrs, A = C.ATTRS;
    var sum = 0, min = Infinity, max = -Infinity;
    var byAttr = {};
    A.forEach(function (a) {
      var v = attrs[a] || 0;
      byAttr[a] = v;
      sum += v; min = Math.min(min, v); max = Math.max(max, v);
    });
    var mean = sum / A.length;
    var spread = max - min;
    var ovr = calcOverall(player);

    if (ovr >= C.STYLE.ALLROUND_OVR && spread <= C.STYLE.ALLROUND_SPREAD) {
      return C.STYLE_TAGS.ALL;
    }
    if (spread >= C.STYLE.SPECIALIST_DEV) {
      var best = -Infinity, bestAttr = null;
      A.forEach(function (a) {
        var dev = byAttr[a] - mean;
        if (dev > best) { best = dev; bestAttr = a; }
      });
      switch (bestAttr) {
        case 'shooting': return C.STYLE_TAGS.SHOOTER;
        case 'driving': return C.STYLE_TAGS.SLASHER;
        case 'defense': return C.STYLE_TAGS.LOCK;
        case 'rebounding': return C.STYLE_TAGS.GLASS;
        case 'stamina': return C.STYLE_TAGS.IRON;
        default: return C.STYLE_TAGS.GRINDER;
      }
    }
    return C.STYLE_TAGS.GRINDER;
  }

  /** 五维有效属性（叠加体能衰减）；stamina 本身不衰减 */
  function effectiveAttrs(player, curStamina) {
    var a = player.attrs;
    var mult = 1.0;
    if (curStamina < 30) mult = 0.75;
    else if (curStamina < 50) mult = 0.90;
    var out = {};
    C.ATTRS.forEach(function (k) {
      out[k] = (k === 'stamina') ? (a.stamina || 0) : Util.clamp(Math.round((a[k] || 0) * mult), 0, 100);
    });
    return out;
  }

  /** 雷达图用的归一化数据，顺序同 C.ATTRS */
  function attrList(player) {
    return C.ATTRS.map(function (a) {
      return { key: a, label: C.ATTR_LABEL[a], value: player.attrs[a] || 0 };
    });
  }

  /** V1.4 区间属性视图：顺序同 C.ATTRS20，含每个属性的 [min,max] 与中值（供后续战术板 UI） */
  function attrList20(player) {
    return C.ATTRS20.map(function (a) {
      var iv = (player.attr20 && player.attr20[a]) || C.ATTR20_DEFAULT;
      return { key: a, label: C.ATTR20_LABEL[a], min: iv[0], max: iv[1], mid: (iv[0] + iv[1]) / 2 };
    });
  }

  /**
   * 传球能力值（0–100），供雷达图第6轴使用。
   * 数据源：
   *   1) 20 项细分中 3 项组织类（dribbleOrg / passOrg / driveKickOrg）的中值均值 —— 主分量；
   *   2) 性格 social 轴修正 —— 团队型(social→1)微加，独狼(social→0)微减。
   * 纯函数，不写库，不修改 player 对象。
   */
  function passingOf(player) {
    var ORG_KEYS = ['dribbleOrg', 'passOrg', 'driveKickOrg'];
    var list = attrList20(player);
    var sum = 0, cnt = 0;
    ORG_KEYS.forEach(function (k) {
      var item = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].key === k) { item = list[i]; break; }
      }
      if (item) { sum += item.mid; cnt++; }
    });
    var base = cnt > 0 ? sum / cnt : 60;           // 无 attr20 时给中性默认
    // 性格修正：social ∈ [0,1]，中性 0.5 不偏；团队型 +5，独狼 -5
    var ps = (player && player.personality && player.personality.social != null)
      ? player.personality.social : PERSONA_DEF;
    var socialAdj = (ps - 0.5) * 10;               // [-5, +5]
    return Util.clamp(Math.round(base + socialAdj), 0, 100);
  }

  /** 含传球的六维属性列表（雷达图用）。前 5 项同 attrList，第 6 项为「传球」 */
  function attrList6(player) {
    var base = attrList(player);
    base.push({ key: 'passing', label: '传球', value: passingOf(player) });
    return base;
  }

  // ---- 持久化（全部经 DataStore）----

  function loadAll() {
    var list = DS.load(C.KEYS.PLAYERS, []);
    if (!Array.isArray(list)) return [];
    // 存量档自愈：补齐新增的「协防」(defHelp) 子属性。
    //   取自同档其余防守子项的中值，保证整体防守评分不变；仅当该键缺失时处理，
    //   已含 defHelp 的球员（新档 / 已编辑保存过）不受影响。显示态补齐，落盘交由编辑保存。
    return list.map(function (p) {
      if (!p || !p.attr20 || Array.isArray(p.attr20.defHelp)) return p;
      var defKeys = ['defBurstDrive', 'defPostUp', 'defShoot', 'defThree', 'steal'];
      var mids = defKeys.map(function (k) { return p.attr20[k]; })
        .filter(function (iv) { return Array.isArray(iv) && typeof iv[0] === 'number'; })
        .map(function (iv) { return (iv[0] + iv[1]) / 2; });
      var mid = mids.length ? Math.round(mids.reduce(function (s, v) { return s + v; }, 0) / mids.length) : 60;
      mid = Util.clamp(mid, C.ATTR_MIN, C.ATTR_MAX);
      var out = Util.deepClone(p.attr20);
      out.defHelp = [Math.max(C.ATTR_MIN, mid - 5), Math.min(C.ATTR_MAX, mid + 5)];
      var np = Util.deepClone(p);
      np.attr20 = out;
      return np;
    });
  }
  function saveAll(list) {
    try { DS.save(C.KEYS.PLAYERS, list); }
    catch (e) { throw err(ER, 'E_SAVE_FAILED: ' + (e && e.message || e)); }
  }

  function list() { return loadAll().slice(); }
  function get(id) {
    var all = loadAll();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  function create(partial) {
    var v = SCHEMA.validatePlayer(partial);
    if (!v.ok) throw err(ER, 'E_VALIDATION: ' + v.errors.map(function (x) { return x.field + ' ' + x.msg; }).join('; '));
    var all = loadAll();
    all.push(v.value);
    saveAll(all);
    if (BHB.Bus) BHB.Bus.emit(C.CH.DATA_CHANGED, { key: C.KEYS.PLAYERS });
    return v.value;
  }

  function update(id, patch) {
    var all = loadAll();
    var idx = -1;
    for (var i = 0; i < all.length; i++) if (all[i].id === id) { idx = i; break; }
    if (idx < 0) throw err(ER, 'E_NOT_FOUND');
    var merged = Util.deepClone(all[idx]);
    var touchedAttrs = false;
    Object.keys(patch).forEach(function (k) {
      if (k === 'attrs') {
        touchedAttrs = true;
        C.ATTRS.forEach(function (a) {
          if (patch.attrs[a] != null) merged.attrs[a] = Util.clamp(Math.round(patch.attrs[a]), C.ATTR_MIN, C.ATTR_MAX);
        });
      } else if (k === 'attr20') {
        // 补全老球员（可能无 attr20）：自 attrs 展开兜底
        if (!merged.attr20 && BHB.AbilityChain) {
          merged.attr20 = BHB.AbilityChain.expand5to20(merged.attrs || {}, merged.staminaMax || C.STAMINA_MAX_DEFAULT);
        }
        if (!merged.attr20) merged.attr20 = {};
        C.ATTRS20.forEach(function (a) {
          var iv = patch.attr20 ? patch.attr20[a] : undefined;
          if (Array.isArray(iv) && typeof iv[0] === 'number' && typeof iv[1] === 'number') {
            merged.attr20[a] = [
              Util.clamp(Math.min(iv[0], iv[1]), C.ATTR_MIN, C.ATTR_MAX),
              Util.clamp(Math.max(iv[0], iv[1]), C.ATTR_MIN, C.ATTR_MAX)
            ];
          } else if (merged.attr20[a] == null) {
            merged.attr20[a] = C.ATTR20_DEFAULT.slice();
          }
        });
        // 真源改后，派生 attrs 重新折叠对齐（保持引擎兼容）
        if (BHB.AbilityChain) merged.attrs = BHB.AbilityChain.fold20to5(merged.attr20, merged.staminaMax || C.STAMINA_MAX_DEFAULT);
      } else if (k === 'personality') {
        // P2-7：**逐轴合并**，不整体替换。
        //   若走默认分支 merged[k]=patch[k]，则 update(id,{personality:{volatility:0.9}})
        //   会把已有的 social 一并丢掉（newPlayer 补回 0.5）—— 静默改数值，属数据损坏。
        //   老球员无 personality 时，先补中性底再逐轴覆盖。
        var base = merged.personality;
        if (!base || typeof base !== 'object' || Array.isArray(base)) {
          base = { volatility: PERSONA_DEF, social: PERSONA_DEF };
        }
        var pp = patch.personality;
        if (pp === null) {
          merged.personality = { volatility: PERSONA_DEF, social: PERSONA_DEF };   // 显式重置为中性
        } else if (pp && typeof pp === 'object' && !Array.isArray(pp)) {
          var next = { volatility: base.volatility, social: base.social };
          if (pp.volatility !== undefined) next.volatility = pp.volatility;
          if (pp.social !== undefined) next.social = pp.social;
          // 归一化交给 Schema/Persona 单一真源（validatePlayer → newPlayer）；
          // 这里保留原值以便非法输入能被 validatePlayer 拦成显式错误，而非静默 clamp。
          merged.personality = next;
        }
      } else if (patch[k] !== undefined) {
        merged[k] = patch[k];
      }
    });
    // ★ 五维 attrs 是 attr20 的**派生视图**：改了视图必须回投真源，否则 validatePlayer →
    //   Schema.newPlayer 末尾的 fold20to5 会拿**旧 attr20** 把用户刚改的数字覆盖回去
    //   —— 这正是「编辑面板改属性、保存后数值不变」的根因。
    //   patch 显式带了 attr20 时不做：上面的 attr20 分支已按真源优先折叠对齐，此处再投会打架。
    if (patch.attr20 === undefined) {
      // stamina 的真源是 staminaMax（fold20to5 的 stamina 直接取 staminaMax）。
      //   不同步这一行，体能滑杆就永远无效 —— 存进去多少，fold 回来还是旧 staminaMax。
      if (touchedAttrs && patch.attrs && patch.attrs.stamina != null) {
        merged.staminaMax = Util.clamp(Math.round(patch.attrs.stamina), C.ATTR_MIN, C.ATTR_MAX);
      } else if (typeof merged.staminaMax !== 'number' && merged.attrs && typeof merged.attrs.stamina === 'number') {
        merged.staminaMax = Util.clamp(Math.round(merged.attrs.stamina), C.ATTR_MIN, C.ATTR_MAX);   // 老档兜底，与 newPlayer 同语义
      }
      if (BHB.AbilityChain) {
        // 老档无 attr20：先展开出形状先验，再由 project5to20 平移对齐（缺一不可）。
        if (!merged.attr20) {
          merged.attr20 = BHB.AbilityChain.expand5to20(merged.attrs || {}, merged.staminaMax || C.STAMINA_MAX_DEFAULT);
        }
        // 存量档自愈：历史上 create 走的是「expand 后不回投」，落盘的 attr20 与卡片 attrs
        //   差 ±1~3。此处首次保存时把真源平移对齐卡片数值 —— 卡片数字不变，用户无感。
        if (SCHEMA.project5to20) {
          merged.attr20 = SCHEMA.project5to20(merged.attr20, merged.attrs, merged.staminaMax);
        }
      }
    }
    merged.updatedAt = Util.nowISO();
    var v = SCHEMA.validatePlayer(merged);
    if (!v.ok) throw err(ER, 'E_VALIDATION: ' + v.errors.map(function (x) { return x.field + ' ' + x.msg; }).join('; '));
    all[idx] = v.value;
    saveAll(all);
    if (BHB.Bus) BHB.Bus.emit(C.CH.DATA_CHANGED, { key: C.KEYS.PLAYERS });
    return v.value;
  }

  function remove(id) {
    var all = loadAll();
    var idx = -1;
    for (var i = 0; i < all.length; i++) if (all[i].id === id) { idx = i; break; }
    if (idx < 0) throw err(ER, 'E_NOT_FOUND');
    all.splice(idx, 1);
    saveAll(all);
    // 清理头像与生涯数据
    try { DS.remove(C.KEYS.AVATARS + '.' + id); } catch (e) {}
    var career = DS.load(C.KEYS.CAREER, {});
    if (career[id]) { delete career[id]; try { DS.save(C.KEYS.CAREER, career); } catch (e) {} }
    // 从阵容移除
    var affected = [];
    var teams = DS.load(C.KEYS.TEAMS, []);
    teams.forEach(function (t) {
      if ((t.starters || []).indexOf(id) >= 0 || (t.bench || []).indexOf(id) >= 0) {
        t.starters = (t.starters || []).filter(function (x) { return x !== id; });
        t.bench = (t.bench || []).filter(function (x) { return x !== id; });
        affected.push(t.id);
      }
    });
    if (affected.length) { try { DS.save(C.KEYS.TEAMS, teams); } catch (e) {} }
    if (BHB.Bus) BHB.Bus.emit(C.CH.DATA_CHANGED, { key: C.KEYS.PLAYERS });
    return { ok: true, affectedTeams: affected };
  }

  function duplicate(id) {
    var src = get(id);
    if (!src) throw err(ER, 'E_NOT_FOUND');
    var copy = Util.deepClone(src);
    copy.id = Util.uuid();
    copy.name = src.name + ' (2)';
    copy.createdAt = Util.nowISO();
    copy.updatedAt = copy.createdAt;
    return create(copy);
  }

  function career(id) {
    var c = DS.load(C.KEYS.CAREER, {});
    if (!c[id]) { c[id] = SCHEMA.newCareer(id); }
    return c[id];
  }

  var PlayerModel = {
    calcOverall: calcOverall,
    deriveStyleTag: deriveStyleTag,
    effectiveAttrs: effectiveAttrs,
    attrList: attrList,
    attrList20: attrList20,
    attrList6: attrList6,
    passingOf: passingOf,
    list: list, get: get, create: create, update: update, remove: remove,
    duplicate: duplicate, career: career
  };

  BHB.PlayerModel = PlayerModel;
  BHB.register('PlayerModel', ['C', 'Util', 'DataStore', 'Schema'], null, PlayerModel);
})(window.BHB = window.BHB || {});
