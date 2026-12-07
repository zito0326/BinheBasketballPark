/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 20-datastore.js =====
 * LocalStorage 封装 BHB.DataStore（契约 §5）。
 * 行为：JSON 序列化、配额兜底、导入导出、版本迁移、内存降级。
 * 注意：迁移器由 25-schema.js 通过 registerMigration 注册，init() 再执行——
 * 这样 DataStore 不反向依赖 Schema（保持分层）。LocalStorage 不可用时降级内存 Map。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var Util = BHB.Util;
  var ER = 'E_STORAGE';

  var store = null;          // 真实 localStorage 或 null
  var mem = null;            // 内存降级 Map
  var useMemory = false;
  var migrations = [];       // [{from, to, run}]

  function tryLocalStorage() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return false;
      var k = '__bhb_probe__';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      return true;
    } catch (e) { return false; }
  }

  function write(k, v) {
    if (useMemory) { mem.set(k, v); return; }
    localStorage.setItem(k, v);
  }
  function read(k) {
    if (useMemory) return mem.has(k) ? mem.get(k) : null;
    return localStorage.getItem(k);
  }
  function del(k) {
    if (useMemory) { mem.delete(k); return; }
    localStorage.removeItem(k);
  }

  /** 探测可用存储；必要时降级内存；执行迁移链 */
  function init() {
    useMemory = !tryLocalStorage();
    if (useMemory) mem = new Map();

    if (!useMemory) {
      var meta = read(C.KEYS.META);
      if (!meta) {
        write(C.KEYS.META, JSON.stringify(meta_obj(1)));
      } else {
        var parsed;
        try { parsed = JSON.parse(meta); } catch (e) { parsed = { schemaVersion: 1 }; }
        var from = parsed.schemaVersion || 1;
        if (from > C.SCHEMA_VERSION) {
          throw err(ER, 'E_VERSION_TOO_NEW: 存档版本 ' + from + ' 高于当前 ' + C.SCHEMA_VERSION);
        }
        if (from < C.SCHEMA_VERSION) {
          var raw = {};
          Object.keys(C.KEYS).forEach(function (kk) {
            var key = C.KEYS[kk];
            var v = read(key);
            if (v != null) raw[key] = v;
          });
          var res = runMigrations(raw, from, C.SCHEMA_VERSION);
          // 迁移链可能返回已解析的数组/对象（非字符串），写入前序列化，避免 localStorage 存成 "[object Object]"（v2→v3 必须正确）
          Object.keys(res.data).forEach(function (key) {
            var v = res.data[key];
            write(key, typeof v === 'string' ? v : JSON.stringify(v));
          });
          write(C.KEYS.META, JSON.stringify(meta_obj(C.SCHEMA_VERSION)));
        }
      }
    }
    return { ok: true, mode: useMemory ? 'memory' : 'local', migrated: false };
  }

  function meta_obj(version) {
    return {
      schemaVersion: version,
      appVersion: C.APP_VERSION,
      createdAt: Util.nowISO(),
      updatedAt: Util.nowISO()
    };
  }

  function err(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  /** 注册迁移器（25-schema 调用） */
  function registerMigration(from, to, run) {
    if (typeof run !== 'function') throw err(ER, 'registerMigration: run 必须为函数');
    migrations.push({ from: from, to: to, run: run });
  }

  /** 执行迁移链（也可手动触发） */
  function runMigrations(raw, fromVersion, toVersion) {
    if (fromVersion === toVersion) return { data: raw, applied: [] };
    // 备份
    var backupKey = 'bhb.backup.v' + fromVersion;
    try { write(backupKey, JSON.stringify(raw)); } catch (e) { /* 备份失败不致命 */ }

    var data = raw;
    var applied = [];
    migrations
      .slice()
      .sort(function (a, b) { return a.from - b.from; })
      .forEach(function (m) {
        if (m.from >= fromVersion && m.from < toVersion) {
          try {
            var out = m.run(data);
            if (out && typeof out === 'object') data = out;
            applied.push(m.from + '->' + m.to);
          } catch (e) {
            // 回滚备份
            var bk = read(backupKey);
            if (bk != null) {
              try { data = JSON.parse(bk); } catch (e2) { /* ignore */ }
            }
            throw err(ER, 'E_MIGRATION_FAILED: ' + (e && e.message || e));
          }
        }
      });
    return { data: data, applied: applied };
  }

  function usage() {
    if (useMemory) {
      var n = 0;
      mem.forEach(function (v) { n += (v ? v.length : 0); });
      return n;
    }
    var total = 0;
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf('bhb.') === 0) total += (localStorage.getItem(k) || '').length;
    }
    return total;
  }

  function usageInfo() {
    var bytes = usage();
    var ratio = bytes / C.QUOTA_HARD;
    var level = 'ok';
    if (bytes >= C.QUOTA_HARD) level = 'critical';
    else if (bytes >= C.QUOTA_WARN) level = 'warn';
    return { bytes: bytes, ratio: ratio, level: level };
  }

  function save(key, data) {
    if (usageInfo().level === 'critical') {
      throw err(ER, 'E_QUOTA_EXCEEDED: 存储已达上限');
    }
    try {
      write(key, JSON.stringify(data));
      return true;
    } catch (e) {
      if (e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014)) {
        throw err(ER, 'E_QUOTA_EXCEEDED: ' + (e.message || ''));
      }
      throw err(ER, 'E_WRITE_FAILED: ' + (e && e.message || e));
    }
  }

  var throttleTimers = {};
  function saveThrottled(key, data) {
    if (throttleTimers[key]) clearTimeout(throttleTimers[key]);
    throttleTimers[key] = setTimeout(function () {
      try { save(key, data); }
      catch (e) { if (BHB.Bus) BHB.Bus.emit(C.CH.TOAST, { text: '保存失败：存储空间不足', type: 'error' }); }
      throttleTimers[key] = null;
    }, 300);
  }

  function load(key, defaultValue) {
    var raw = read(key);
    if (raw == null) return (defaultValue == null ? null : defaultValue);
    try { return JSON.parse(raw); }
    catch (e) {
      write('bhb.corrupt.' + key + '.' + Date.now(), raw);
      return (defaultValue == null ? null : defaultValue);
    }
  }

  function remove(key) { del(key); }

  function clearAll() {
    if (useMemory) { mem.clear(); return; }
    var toDel = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && (k.indexOf('bhb.') === 0) && k.indexOf('bhb.corrupt.') !== 0 && k.indexOf('bhb.backup.') !== 0) {
        toDel.push(k);
      }
    }
    toDel.forEach(function (k) { localStorage.removeItem(k); });
  }

  function exportAll() {
    var data = {};
    Object.keys(C.KEYS).forEach(function (kk) {
      var key = C.KEYS[kk];
      var raw = read(key);
      if (raw != null) data[key] = raw;
    });
    return {
      __bhb: true,
      schemaVersion: C.SCHEMA_VERSION,
      appVersion: C.APP_VERSION,
      exportedAt: Util.nowISO(),
      data: data
    };
  }

  function downloadExport(filename) {
    var payload = exportAll();
    var json = JSON.stringify(payload, null, 2);
    try {
      var blob = new Blob([json], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename || ('binhe-basketball-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.json');
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    } catch (e) {
      throw err(ER, 'E_EXPORT_FAILED: ' + (e && e.message || e));
    }
  }

  function importAll(jsonData, mode) {
    mode = mode || 'replace';
    var obj = (typeof jsonData === 'string') ? JSON.parse(jsonData) : jsonData;
    if (!obj || obj.__bhb !== true) throw err(ER, 'E_IMPORT_FORMAT: 缺少 __bhb 标记');
    if ((obj.schemaVersion || 0) > C.SCHEMA_VERSION) throw err(ER, 'E_VERSION_TOO_NEW');

    var imported = obj.data || {};
    var counts = { players: 0, teams: 0, tournaments: 0 };
    var renamed = [];

    Object.keys(C.KEYS).forEach(function (kk) {
      var key = C.KEYS[kk];
      if (imported[key] == null) return;
      var parsedInner;
      try { parsedInner = JSON.parse(imported[key]); } catch (e) { return; }
      if (mode === 'replace') {
        write(key, imported[key]);
      } else {
        // merge：按 id 合并；id 冲突导入方重生成 id 并追加 '(导入)'
        if (key === C.KEYS.PLAYERS) {
          counts.players = mergeById(parsedInner, key, renamed);
        } else if (key === C.KEYS.TEAMS) {
          counts.teams = mergeById(parsedInner, key, renamed);
        } else if (key === C.KEYS.TOURNAMENTS) {
          counts.tournaments = mergeById(parsedInner, key, renamed);
        } else {
          write(key, imported[key]);
        }
      }
    });
    return { ok: true, mode: mode, counts: counts, renamed: renamed, migrated: false };
  }

  function mergeById(arr, key, renamed) {
    if (!Array.isArray(arr)) return 0;
    var existing = BHB.Util.deepClone(load(key, []));
    var existingIds = {};
    existing.forEach(function (it) { existingIds[it.id] = true; });
    arr.forEach(function (it) {
      if (it && existingIds[it.id]) {
        it.id = BHB.Util.uuid();
        if (it.name) it.name = it.name + '(导入)';
        renamed.push(it.name || it.id);
      }
      existing.push(it);
    });
    write(key, JSON.stringify(existing));
    return arr.length;
  }

  var DataStore = {
    init: init,
    save: save,
    saveThrottled: saveThrottled,
    load: load,
    remove: remove,
    clearAll: clearAll,
    exportAll: exportAll,
    downloadExport: downloadExport,
    importAll: importAll,
    migrate: runMigrations,
    registerMigration: registerMigration,
    usage: usage,
    usageInfo: usageInfo
  };

  BHB.DataStore = DataStore;
  BHB.register('DataStore', ['C', 'Util'], null, DataStore);
})(window.BHB = window.BHB || {});
