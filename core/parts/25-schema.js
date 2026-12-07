/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 25-schema.js =====
 * 数据校验与默认值工厂 BHB.Schema（契约 §1/§4/§5.3）。
 * 依赖 05-constants、10-util、20-datastore（DataStore 仅用于注册迁移器，init 时由 App 触发）。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var ER = 'E_SCHEMA';

  function err(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  // ---- 工厂 ----

  function createGameConfig(partial) {
    var cfg = Util.deepClone(C.RULES);
    if (partial && typeof partial === 'object') {
      Object.keys(partial).forEach(function (k) {
        if (partial[k] !== undefined) cfg[k] = partial[k];
      });
    }
    return cfg;
  }

  // —— 区间属性辅助（V1.4 路线 A，见 production/PHASE2-ADR.md）——
  function defaultAttr20() {
    var out = {};
    C.ATTRS20.forEach(function (k) { out[k] = C.ATTR20_DEFAULT.slice(); });
    return out;
  }
  function normalizeAttr20(obj) {
    var out = {};
    C.ATTRS20.forEach(function (k) {
      var iv = obj && obj[k];
      if (Array.isArray(iv) && typeof iv[0] === 'number' && typeof iv[1] === 'number') {
        var lo = Util.clamp(Math.min(iv[0], iv[1]), C.ATTR_MIN, C.ATTR_MAX);
        var hi = Util.clamp(Math.max(iv[0], iv[1]), C.ATTR_MIN, C.ATTR_MAX);
        out[k] = [lo, hi];
      } else {
        out[k] = C.ATTR20_DEFAULT.slice();
      }
    });
    return out;
  }

  /** 五维目标 → 回投 20 区间真源（AbilityChain.fold20to5 的**右逆**）。
   *
   *  为什么需要它：expand5to20 只是「形状先验」——它按每个子项的经验偏移造区间
   *  （layupNear = v−2..v+10 中值 v+4、threePt = v−14..v+2 中值 v−6 …），
   *  所以 fold20to5(expand5to20(a)) ≠ a，实测偏差 ±1~3。若展开后不回投就直接 fold，
   *  用户在编辑面板填的数字会被静默改掉（卡片显示值与引擎采样值长期对不上）。
   *
   *  算法：对每个五维 fk，取残差 d = 目标 − 当前 fold 值，把 fk 名下**全部**子区间
   *  整体平移 d。
   *    - 保形：区间宽度（= 该项的波动性）不变，只平移；
   *    - 局部：不在 target5 里的五维、以及组织/战术类无 5 维映射的项，零变动；
   *    - 收敛：0/100 墙上的 clamp 会吃掉部分位移，故迭代吸收残差，最多 16 轮
   *            （残差为 0 或全部抵墙时提前退出，非死循环）。
   *  纯函数，不修改入参；AbilityChain 未加载时原样返回。 */
  function project5to20(attr20, target5, staminaMax) {
    var AC = BHB.AbilityChain;
    if (!AC || !attr20 || !target5) return attr20;
    var fmap = C.FIVE_TO_ATTR20;
    var out = Util.deepClone(attr20);
    for (var i = 0; i < 16; i++) {
      var cur = AC.fold20to5(out, staminaMax);
      var moved = false;
      Object.keys(fmap).forEach(function (fk) {
        var t = target5[fk];
        if (typeof t !== 'number') return;         // stamina 不在 fmap 中，天然跳过
        var d = t - cur[fk];
        if (!d) return;
        moved = true;
        fmap[fk].forEach(function (k) {
          var iv = out[k] || C.ATTR20_DEFAULT.slice();
          out[k] = [
            Util.clamp(iv[0] + d, C.ATTR_MIN, C.ATTR_MAX),
            Util.clamp(iv[1] + d, C.ATTR_MIN, C.ATTR_MAX)
          ];
        });
      });
      if (!moved) break;
    }
    return out;
  }

  // —— P2-7 性格轴辅助 ——
  // 归一化的**权威真源是 35-persona.js 的 Persona.normalize**；此处仅在 Persona
  // 未加载（纯 Schema 单测、极早期 boot）时提供同语义兜底，两处必须保持一致。
  var PERSONA_DEF = (C.PERSONA_DEFAULT != null) ? C.PERSONA_DEFAULT : 0.5;
  function persona01(v) {
    if (typeof v !== 'number' || !isFinite(v)) return PERSONA_DEF;
    return Util.clamp(v, 0, 1);
  }
  function normalizePersonality(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { volatility: PERSONA_DEF, social: PERSONA_DEF };
    }
    return { volatility: persona01(raw.volatility), social: persona01(raw.social) };
  }

  /** P2-8：活跃伤病数组规范化。真源在 36-injury.js；未加载时就地兜底（同语义）。
   *  非数组 → []；脏条目（无法解析 severity）丢弃，不抛错（规格 §6.4/§6.5）。 */
  function normalizeInjuries(raw) {
    if (!Array.isArray(raw)) return [];
    var Ij = BHB.Injury;
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var x = raw[i];
      if (Ij && typeof Ij.normalizeInjury === 'function') {
        var n = Ij.normalizeInjury(x);
        if (n) out.push(n);
        continue;
      }
      if (!x || typeof x !== 'object') continue;
      var s = Number(x.severity);
      if (!isFinite(s)) continue;
      out.push({
        type: (typeof x.type === 'string' && x.type) ? x.type : 'generic',
        severity: Util.clamp(Math.round(s), 1, 3),
        until: (typeof x.until === 'number' && isFinite(x.until)) ? x.until : null,
        recovery: (typeof x.recovery === 'number' && isFinite(x.recovery)) ? Util.clamp(x.recovery, 0, 1) : 0
      });
    }
    return out;
  }

  function newPlayer(partial) {
    var now = Util.nowISO();
    var AC = BHB.AbilityChain;
    var staminaMax = (partial && typeof partial.staminaMax === 'number')
      ? Util.clamp(Math.round(partial.staminaMax), C.ATTR_MIN, C.ATTR_MAX)
      : (partial && partial.attrs && typeof partial.attrs.stamina === 'number')
        ? Util.clamp(Math.round(partial.attrs.stamina), C.ATTR_MIN, C.ATTR_MAX)
        : C.STAMINA_MAX_DEFAULT;
    var base = {
      id: Util.uuid(),
      name: '',
      number: 0,
      hand: 'R',
      hasAvatar: false,
      attrs: { shooting: 60, driving: 60, defense: 60, rebounding: 60, stamina: 60 },
      attr20: null,
      staminaMax: staminaMax,
      skillPacks: [],
      bondList: [],
      personalityTag: [],
      // P2-7 性格系统：两条正交连续轴，中性 0.5（= P2-6 定稿行为的恒等锚点）。
      //   volatility 铁稳定↔神经刀（采样分布层）／ social 绿叶↔独狼（决策层）
      // ⚠ 与 personalityTag 无关：那是老的展示标签数组，本字段是引擎读的数值真源。
      //   引擎读取一律走 BHB.Persona.of()，不假设本字段存在（老档迁移见 migrate bug 上报）。
      personality: { volatility: 0.5, social: 0.5 },
      injuryRecord: [],
      // P2-8 受伤系统（规格 §6.1）：injuries = 活跃态单一真源，与 injuryRecord（历史归档）**并存不替换**。
      //   durability = 耐操度 [0,100]，反向调节受伤触发率，与 staminaMax 正交（耐操≠体能）。
      //   读取一律走 BHB.Injury.of() / durabilityOf()，全回退，不假设本字段存在（老档迁移见 §6.4）。
      injuries: [],
      durability: C.INJURY_DURABILITY_DEFAULT,
      note: '',
      createdAt: now,
      updatedAt: now
    };
    if (partial && typeof partial === 'object') {
      Object.keys(partial).forEach(function (k) {
        if (k === 'attrs') {
          base.attrs = { shooting: 60, driving: 60, defense: 60, rebounding: 60, stamina: 60 };
          C.ATTRS.forEach(function (a) {
            var v = partial.attrs ? partial.attrs[a] : undefined;
            base.attrs[a] = (typeof v === 'number') ? Util.clamp(Math.round(v), C.ATTR_MIN, C.ATTR_MAX) : 60;
          });
        } else if (k === 'attr20') {
          // ⚠ falsy 保护：attr20 为 null/undefined 表示「**没有真源**」，不是「空区间表」。
          //   normalizeAttr20(null) 会造出 20 项全默认 [55,65]，随后被下方派生块 fold 成
          //   全 60 —— 老档（attr20:null）只要被 update 碰一下就全属性清零，属灾难性数据损坏。
          base.attr20 = partial.attr20 ? normalizeAttr20(partial.attr20) : null;
        } else if (k === 'personality') {
          // P2-7：逐字段 clamp[0,1]，非数字/NaN/缺字段一律落回 0.5。
          // 归一化逻辑的单一真源在 35-persona.js；Persona 未加载时就地兜底（同语义）。
          base.personality = BHB.Persona
            ? BHB.Persona.normalize(partial.personality)
            : normalizePersonality(partial.personality);
        } else if (k === 'durability') {
          // P2-8：clamp[0,100]，非数/NaN 落回 75（规格 §6.2/§6.4）
          var d = partial.durability;
          base.durability = (typeof d === 'number' && isFinite(d))
            ? Util.clamp(Math.round(d), 0, 100) : C.INJURY_DURABILITY_DEFAULT;
        } else if (k === 'injuries') {
          // P2-8：逐条规范化，非数组/脏条目丢弃（真源在 36-injury.js，未加载时保守留原数组）
          base.injuries = normalizeInjuries(partial.injuries);
        } else if (partial[k] !== undefined) {
          base[k] = partial[k];
        }
      });
    }
    // 派生（不变式 INV）：fold20to5(attr20, staminaMax) === attrs，且 attrs.stamina === staminaMax。
    //   attr20 是真源，attrs 是派生视图 —— 但真源缺失时，用户填的 attrs 才是唯一人为输入，
    //   必须**回投**成真源后再折叠，否则 expand 的形状偏移（±1~3）会把用户输入静默改掉。
    if (!base.attr20) {
      base.attr20 = AC
        ? project5to20(AC.expand5to20(base.attrs, base.staminaMax), base.attrs, base.staminaMax)
        : defaultAttr20();
    }
    if (AC) base.attrs = AC.fold20to5(base.attr20, base.staminaMax);
    // stamina 的真源是 staminaMax（fold20to5 对 stamina 直接取 staminaMax，而其中的
    //   `staminaMax || C.STAMINA_MAX_DEFAULT` 会把合法的 0 兜成 75）。55-ability-chain.js
    //   是红线文件不可改，故在此显式对齐绕过该兜底 —— 同时这也是体能滑杆生效的落点。
    base.attrs.stamina = Util.clamp(Math.round(base.staminaMax), C.ATTR_MIN, C.ATTR_MAX);
    return base;
  }

  function newCareer(playerId) {
    return {
      playerId: playerId,
      games: 0, starts: 0, wins: 0, losses: 0,
      minutes: 0,
      pts: 0, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, pf: 0,
      fgm: 0, fga: 0,
      plusMinus: 0,
      highPts: 0, highReb: 0, highAst: 0,
      honors: { champion: 0, fmvp: 0, firstTeam: 0, secondTeam: 0, scoringTitle: 0, reboundTitle: 0, assistTitle: 0, dpoy: 0 },
      lastPlayedAt: null
    };
  }

  function newTeam(partial) {
    var now = Util.nowISO();
    var base = {
      id: Util.uuid(),
      name: '',
      color: '#e8731a',
      starters: [],
      bench: [],
      tactics: { offense: 'balanced', defense: 'balanced' },
      createdAt: now,
      updatedAt: now
    };
    if (partial && typeof partial === 'object') {
      Object.keys(partial).forEach(function (k) {
        if (partial[k] !== undefined) base[k] = partial[k];
      });
    }
    return base;
  }

  function defaultSettings() {
    return {
      targetScore: C.TARGET_DEFAULT,
      benchSize: 0,
      speed: 1,
      autoRotation: true,
      textOnlyMode: false,
      soundOn: false,
      theme: 'default'
    };
  }

  // ---- 校验 ----

  function validateGameConfig(cfg) {
    var errors = [];
    if (!cfg || typeof cfg !== 'object') return { ok: false, value: null, errors: [{ field: 'config', msg: '配置缺失' }] };
    if (!Number.isInteger(cfg.targetScore) || cfg.targetScore < C.TARGET_MIN || cfg.targetScore > C.TARGET_MAX) {
      errors.push({ field: 'targetScore', msg: '目标分需为整数且 ∈ [' + C.TARGET_MIN + ',' + C.TARGET_MAX + ']' });
    }
    if (!Number.isInteger(cfg.benchSize) || cfg.benchSize < 0 || cfg.benchSize > 4) {
      errors.push({ field: 'benchSize', msg: '替补人数需 ∈ [0,4]' });
    }
    if (C.ANIM.SPEEDS.indexOf(cfg.speed) < 0) {
      errors.push({ field: 'speed', msg: 'speed 必须是 ' + C.ANIM.SPEEDS.join('/') + ' 之一' });
    }
    if (cfg.possessionRule !== 'makeItTakeIt' && cfg.possessionRule !== 'alternating') {
      errors.push({ field: 'possessionRule', msg: '未知球权规则' });
    }
    if (!cfg.homeTeam || !cfg.awayTeam) {
      errors.push({ field: 'teams', msg: '必须提供主客两队' });
    }
    return { ok: errors.length === 0, value: cfg, errors: errors };
  }

  function validatePlayer(p) {
    var errors = [];
    if (!p || typeof p !== 'object') return { ok: false, value: null, errors: [{ field: 'player', msg: '球员缺失' }] };
    var name = (p.name == null ? '' : String(p.name)).trim();
    if (!name) errors.push({ field: 'name', msg: '姓名不能为空' });
    else if (name.length > 8) errors.push({ field: 'name', msg: '姓名 ≤ 8 字' });

    if (!Number.isInteger(p.number) || p.number < 0 || p.number > 99) {
      errors.push({ field: 'number', msg: '号码 ∈ [0,99]' });
    }
    if (p.hand && ['L', 'R', 'B'].indexOf(p.hand) < 0) {
      errors.push({ field: 'hand', msg: 'hand ∈ L/R/B' });
    }
    var attrs = p.attrs || {};
    C.ATTRS.forEach(function (a) {
      var v = attrs[a];
      if (typeof v !== 'number' || v < C.ATTR_MIN || v > C.ATTR_MAX) {
        errors.push({ field: 'attrs.' + a, msg: a + ' ∈ [0,100]' });
      }
    });
    // attr20 兼容校验：存在则须为合法 [min,max] 区间（旧档无 attr20 不报错）
    if (p.attr20) {
      C.ATTRS20.forEach(function (a) {
        var iv = p.attr20[a];
        if (!Array.isArray(iv) || typeof iv[0] !== 'number' || typeof iv[1] !== 'number' ||
          iv[0] > iv[1] || iv[0] < C.ATTR_MIN || iv[1] > C.ATTR_MAX) {
          errors.push({ field: 'attr20.' + a, msg: a + ' 须为 [min,max] 且 min≤max ∈ [0,100]' });
        }
      });
    }
    // P2-5：bondList 轻量校验（原文档附录结构）
    if (p.bondList != null) {
      if (!Array.isArray(p.bondList)) {
        errors.push({ field: 'bondList', msg: '须为数组' });
      } else {
        p.bondList.forEach(function (b, i) {
          if (!b || typeof b.targetPlayerId !== 'string') errors.push({ field: 'bondList[' + i + '].targetPlayerId', msg: '须为字符串' });
          if (!Array.isArray(b.effectType)) errors.push({ field: 'bondList[' + i + '].effectType', msg: '须为数组' });
          if (typeof b.bonusValue !== 'number') errors.push({ field: 'bondList[' + i + '].bonusValue', msg: '须为数字' });
          if (b.bondType !== 'friend' && b.bondType !== 'personality') errors.push({ field: 'bondList[' + i + '].bondType', msg: '须为 friend|personality' });
        });
      }
    }
    // P2-7：personality 形状轻量校验（对齐 bondList/attr20 的「存在才校验」策略）。
    //   ⚠ 缺失**不报错** —— 老档没有该字段是合法状态，读取侧 Persona.of() 全回退兜底；
    //     若在此报错，所有 v2→v3 迁移过的旧档会一次性全部校验失败。
    //   写错类型（字符串 / 越界 / NaN）才报错：那是调用方 bug，静默 clamp 会掩盖问题。
    if (p.personality != null) {
      if (typeof p.personality !== 'object' || Array.isArray(p.personality)) {
        errors.push({ field: 'personality', msg: '须为 {volatility, social} 对象' });
      } else {
        ['volatility', 'social'].forEach(function (k) {
          var v = p.personality[k];
          if (v === undefined) return;                       // 单轴缺失 → 回退 0.5，不报错
          if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1) {
            errors.push({ field: 'personality.' + k, msg: k + ' ∈ [0,1]' });
          }
        });
      }
    }
    // P2-8：injuries / durability 形状轻量校验（对齐 personality 的「存在才校验」策略，规格 §6.4）。
    //   缺失**不报错**（老档无此字段是合法态，读取侧全回退）；仅字段存在且类型/取值写错才报错。
    if (p.injuries != null) {
      if (!Array.isArray(p.injuries)) {
        errors.push({ field: 'injuries', msg: '须为数组' });
      } else {
        p.injuries.forEach(function (inj, i) {
          if (!inj || typeof inj !== 'object' || Array.isArray(inj)) {
            errors.push({ field: 'injuries[' + i + ']', msg: '须为 {type,severity,until,recovery} 对象' });
            return;
          }
          var s = inj.severity;
          if (typeof s !== 'number' || !isFinite(s) || s < 1 || s > 3) {
            errors.push({ field: 'injuries[' + i + '].severity', msg: 'severity ∈ {1,2,3}' });
          }
          if (inj.recovery !== undefined &&
            (typeof inj.recovery !== 'number' || !isFinite(inj.recovery) || inj.recovery < 0 || inj.recovery > 1)) {
            errors.push({ field: 'injuries[' + i + '].recovery', msg: 'recovery ∈ [0,1]' });
          }
        });
      }
    }
    if (p.durability != null) {
      if (typeof p.durability !== 'number' || !isFinite(p.durability) || p.durability < 0 || p.durability > 100) {
        errors.push({ field: 'durability', msg: 'durability ∈ [0,100]' });
      }
    }
    if (errors.length) return { ok: false, value: null, errors: errors };

    // 规范化：返回干净副本
    var clean = newPlayer(p);
    return { ok: true, value: clean, errors: [] };
  }

  function validateTeam(t) {
    var errors = [];
    if (!t || typeof t !== 'object') return { ok: false, value: null, errors: [{ field: 'team', msg: '队伍缺失' }] };
    if (!t.name || !String(t.name).trim()) errors.push({ field: 'name', msg: '队名不能为空' });
    var starters = Array.isArray(t.starters) ? t.starters : [];
    if (starters.length !== C.RULES.teamSize) {
      errors.push({ field: 'starters', msg: '首发必须恰好 ' + C.RULES.teamSize + ' 人' });
    }
    var bench = Array.isArray(t.bench) ? t.bench : [];
    if (bench.length > 4) errors.push({ field: 'bench', msg: '替补人数 ≤ 4' });
    return { ok: errors.length === 0, value: t, errors: errors };
  }

  // ---- 迁移 v2 → v3（5维扁平 → 20区间属性，路线 A，见 production/PHASE2-ADR.md §5）----
  function migrate_v2_v3(raw) {
    var out = (typeof raw === 'object' && raw) ? Util.deepClone(raw) : {};
    var AC = BHB.AbilityChain;
    var players = readArr(out, C.KEYS.PLAYERS);
    out[C.KEYS.PLAYERS] = players.map(function (p) {
      if (!p || typeof p !== 'object') return p;
      // 幂等：已有 attr20 跳过
      if (p.attr20 && Array.isArray(p.attr20.layupNear)) return p;
      var attrs = p.attrs || { shooting: 60, driving: 60, defense: 60, rebounding: 60, stamina: 60 };
      var rawStam = (typeof p.staminaMax === 'number') ? p.staminaMax
        : (attrs && typeof attrs.stamina === 'number') ? attrs.stamina
        : C.STAMINA_MAX_DEFAULT;
      var staminaMax = Util.clamp(Math.round(rawStam), C.ATTR_MIN, C.ATTR_MAX);
      p.staminaMax = staminaMax;
      p.skillPacks = Array.isArray(p.skillPacks) ? p.skillPacks : [];
      p.bondList = Array.isArray(p.bondList) ? p.bondList : [];
      p.bondList = Array.isArray(p.bondList) ? p.bondList : [];
      p.personalityTag = Array.isArray(p.personalityTag) ? p.personalityTag : [];
      p.injuryRecord = Array.isArray(p.injuryRecord) ? p.injuryRecord : [];
      // P2-8（规格 §6.4）：injuries / durability 为新字段，加同语义兜底。
      //   老档无 injuries → [] → mulFor 恒 1 → 表现与「无伤引擎」逐字节一致（断言 G11）。
      //   ⚠ 已知 bug（本期不改，仅上报）：本函数 L349 幂等早退 `if (p.attr20 && ...) return p;`
      //     会让**已迁移过 v3 的老档**跳过这里的新字段兜底。对 P2-8 无害（读取侧全回退兜底），
      //     但迁移器「补齐新字段」的语义已被幂等短路破坏，后续新增字段都会踩同一个坑。
      p.injuries = Array.isArray(p.injuries) ? p.injuries : [];
      p.durability = (typeof p.durability === 'number' && isFinite(p.durability))
        ? Util.clamp(Math.round(p.durability), 0, 100) : C.INJURY_DURABILITY_DEFAULT;
      // 真源 attr20 自 5维展开
      p.attr20 = AC ? AC.expand5to20(attrs, staminaMax) : defaultAttr20();
      // 派生视图 attrs 与 attr20 中值对齐（保持现引擎兼容）
      if (AC) p.attrs = AC.fold20to5(p.attr20, staminaMax);
      return p;
    });
    return out;
  }

  // ---- 迁移 v1 → v2 ----

  function migrate_v1_v2(raw) {
    var out = (typeof raw === 'object' && raw) ? Util.deepClone(raw) : {};

    // 1) players：删 position / 缓存 overall；补缺失字段
    var players = readArr(out, C.KEYS.PLAYERS);
    out[C.KEYS.PLAYERS] = players.map(function (p) {
      if (!p || typeof p !== 'object') return p;
      delete p.position;
      delete p.overall;
      p.hand = p.hand || 'R';
      p.note = p.note || '';
      p.hasAvatar = !!p.hasAvatar;
      C.ATTRS.forEach(function (a) {
        if (typeof p.attrs[a] !== 'number') p.attrs[a] = 60;
      });
      return p;
    });

    // 2) teams：首发截断 4、bench 截断 4
    var teams = readArr(out, C.KEYS.TEAMS);
    out[C.KEYS.TEAMS] = teams.map(function (t) {
      if (!t || typeof t !== 'object') return t;
      t.starters = (t.starters || []).slice(0, 4);
      t.bench = (t.bench || []).slice(0, 4);
      t.tactics = t.tactics || { offense: 'balanced', defense: 'balanced' };
      return t;
    });

    // 3) settings：删 quarters/quarterSeconds/allowOT；补 targetScore/benchSize
    var settings = readObj(out, C.KEYS.SETTINGS);
    if (settings) {
      delete settings.quarters;
      delete settings.quarterSeconds;
      delete settings.allowOT;
      if (settings.targetScore == null) settings.targetScore = C.TARGET_DEFAULT;
      if (settings.benchSize == null) settings.benchSize = 0;
      out[C.KEYS.SETTINGS] = JSON.stringify(settings);
    }

    // 4) career：删 ftm/fta/tpm/tpa，保留 pts
    var career = readObj(out, C.KEYS.CAREER) || {};
    Object.keys(career).forEach(function (pid) {
      var c = career[pid];
      if (!c) return;
      delete c.ftm; delete c.fta; delete c.tpm; delete c.tpa;
    });
    out[C.KEYS.CAREER] = JSON.stringify(career);

    // 5) 丢弃 currentGame（旧规则进度无法恢复）
    delete out[C.KEYS.CURRENT_GAME];

    return out;
  }

  function readArr(out, key) {
    var v = out[key];
    if (v == null) return [];
    if (Array.isArray(v)) return v;
    try { var p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (e) { return []; }
  }
  function readObj(out, key) {
    var v = out[key];
    if (v == null) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (e) { return null; }
  }

  // 注册迁移器（幂等：重复注册会被 DataStore 顺序执行，但 run 本身是纯函数）
  if (BHB.DataStore && BHB.DataStore.registerMigration) {
    BHB.DataStore.registerMigration(1, 2, migrate_v1_v2);
    BHB.DataStore.registerMigration(2, 3, migrate_v2_v3);
  }

  var Schema = {
    SCHEMA_VERSION: C.SCHEMA_VERSION,
    createGameConfig: createGameConfig,
    project5to20: project5to20,      // fold20to5 的右逆，供 30-player-model.update 回投真源
    newPlayer: newPlayer,
    newCareer: newCareer,
    newTeam: newTeam,
    defaultSettings: defaultSettings,
    validateGameConfig: validateGameConfig,
    validatePlayer: validatePlayer,
    validateTeam: validateTeam,
    migrations: [{ from: 1, to: 2, run: migrate_v1_v2 }, { from: 2, to: 3, run: migrate_v2_v3 }]
  };

  BHB.Schema = Schema;
  BHB.register('Schema', ['C', 'Util', 'DataStore'], null, Schema);
})(window.BHB = window.BHB || {});
