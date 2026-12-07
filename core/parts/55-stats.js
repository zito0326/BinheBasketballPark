/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/**
 * 55-stats.js — 技术统计累计
 *
 * 设计：**完全由 GameEvent 流驱动**（consume 逐事件累计），不反向读引擎内部状态。
 * 好处：统计层与引擎解耦，回放同一段事件流可复现同一份技术统计；
 * 也让「跳到结束」与「逐回合观看」得到完全一致的数据。
 *
 * 计分口径遵循 rules-baseline §3.1：所有进球一律 1 分，
 * 但**仍需区分线内/线外**，用于「远投命中率」统计与解说，不影响分值。
 */
(function (BHB) {
  'use strict';

  var PERIMETER = ['outside', 'mid'];
  var SHOT_TYPES = ['outside', 'mid', 'drive', 'post', 'putback'];

  function newLine() {
    return {
      pts: 0,
      fga: 0, fgm: 0,        // 总出手 / 命中
      ftm: 0, fta: 0,        // 罚球 命中 / 出手（2V2 竞赛启用）
      pa: 0, pm: 0,          // 远投（线外+中距）出手 / 命中
      ia: 0, im: 0,          // 内线出手 / 命中
      orb: 0, drb: 0, reb: 0,
      ast: 0, stl: 0, blk: 0, tov: 0, pf: 0,
      clearStl: 0,           // 清球阶段抢断
      poss: 0,               // 在场回合数（球员）/ 进攻回合数（球队）
      shots: { outside: 0, mid: 0, drive: 0, post: 0, putback: 0 }
    };
  }

  function create(gs) {
    var sheet = {
      players: {},
      teams: { A: newLine(), B: newLine() },
      possessions: 0,
      _pendingPass: null
    };
    if (gs) {
      ['A', 'B'].forEach(function (s) {
        var t = gs.teams[s === 'A' ? 0 : 1];
        (t.playerIds || []).forEach(function (pid) {
          sheet.players[pid] = newLine();
        });
      });
    }
    return sheet;
  }

  function P(sheet, pid) {
    if (!pid) return null;
    if (!sheet.players[pid]) sheet.players[pid] = newLine();
    return sheet.players[pid];
  }

  function bump(sheet, pid, team, field, n) {
    n = n === undefined ? 1 : n;
    var p = P(sheet, pid);
    if (p) p[field] += n;
    if (team && sheet.teams[team]) sheet.teams[team][field] += n;
  }

  /**
   * 消费一条 GameEvent。
   * @param {object} sheet
   * @param {object} ev
   * @param {object} gs 可选，用于统计在场回合数
   */
  function consume(sheet, ev, gs) {
    var pl = ev.payload || {};
    switch (ev.type) {
      case 'POSSESSION_START':
        sheet.possessions++;
        sheet._pendingPass = null;
        if (ev.team && sheet.teams[ev.team]) sheet.teams[ev.team].poss++;
        if (gs && gs._onCourt) {
          ['A', 'B'].forEach(function (s) {
            gs._onCourt[s].forEach(function (pid) { P(sheet, pid).poss++; });
          });
        }
        break;

      case 'PASS':
        sheet._pendingPass = { from: ev.actor, to: ev.target };
        break;

      case 'SHOOT_ATTEMPT':
        bump(sheet, ev.actor, ev.team, 'fga');
        if (pl.shot && sheet.teams[ev.team]) {
          sheet.teams[ev.team].shots[pl.shot]++;
          P(sheet, ev.actor).shots[pl.shot]++;
        }
        if (PERIMETER.indexOf(pl.shot) !== -1) bump(sheet, ev.actor, ev.team, 'pa');
        else bump(sheet, ev.actor, ev.team, 'ia');
        break;

      case 'SHOOT_MADE':
        bump(sheet, ev.actor, ev.team, 'fgm');
        bump(sheet, ev.actor, ev.team, 'pts', pl.points || 1);
        if (PERIMETER.indexOf(pl.shot) !== -1) bump(sheet, ev.actor, ev.team, 'pm');
        else bump(sheet, ev.actor, ev.team, 'im');
        if (sheet._pendingPass && sheet._pendingPass.to === ev.actor
            && sheet._pendingPass.from !== ev.actor) {
          bump(sheet, sheet._pendingPass.from, ev.team, 'ast');
        }
        sheet._pendingPass = null;
        break;

      case 'SHOOT_MISS':
        sheet._pendingPass = null;
        break;

      case 'BLOCK':
        bump(sheet, ev.actor, ev.team, 'blk');
        break;

      case 'REBOUND_OFF':
        bump(sheet, ev.actor, ev.team, 'orb');
        bump(sheet, ev.actor, ev.team, 'reb');
        break;

      case 'REBOUND_DEF':
        bump(sheet, ev.actor, ev.team, 'drb');
        bump(sheet, ev.actor, ev.team, 'reb');
        break;

      case 'TURNOVER':
        bump(sheet, ev.actor, ev.team, 'tov');
        sheet._pendingPass = null;
        break;

      case 'STEAL':
        bump(sheet, ev.actor, ev.team, 'stl');
        if (pl.onClear) bump(sheet, ev.actor, ev.team, 'clearStl');
        break;

      case 'FOUL':
        // actor=犯规者（防守方），team=防守方；只累计「个人犯规次数」
        bump(sheet, ev.actor, ev.team, 'pf');
        break;

      case 'FREE_THROW':
        // 归一化后：ev.actor=罚球者 id，ev.team=其所属队，ev.payload.made=是否命中
        bump(sheet, ev.actor, ev.team, 'fta');
        if (pl.made) bump(sheet, ev.actor, ev.team, 'ftm');
        break;

      // 清球被断单独计入 clearStl（由对应的 STEAL 事件累计），
      // 不计入 tov —— 与 rules-baseline §4bis 统计表「失误 / 清球断」分列口径一致
      case 'CLEAR_FAIL':
        break;

      default:
        break;
    }
    return sheet;
  }

  function pct(m, a) { return a > 0 ? m / a : 0; }

  /** 结算派生字段 */
  function finalize(sheet) {
    function derive(line) {
      line.fgPct = pct(line.fgm, line.fga);
      line.paPct = pct(line.pm, line.pa);   // 远投命中率
      line.iaPct = pct(line.im, line.ia);   // 内线命中率
      line.ftPct = pct(line.ftm, line.fta); // 罚球命中率
      var s = line.shots;
      var typed = s.outside + s.mid + s.drive + s.post;
      line.perimeterRate = typed > 0 ? (s.outside + s.mid) / typed : 0;
      return line;
    }
    Object.keys(sheet.players).forEach(function (k) { derive(sheet.players[k]); });
    ['A', 'B'].forEach(function (k) { derive(sheet.teams[k]); });
    delete sheet._pendingPass;
    return sheet;
  }

  /**
   * 侧别 → gs.teams 下标。
   * 引擎内部用 A/B，simulate() 归一化后对外用 home/away，这里两套都认，
   * 免得 UI 拿到归一化后的 state 再调本函数时静默取错队。
   */
  function sideIndex(side) {
    return (side === 'away' || side === 'B' || side === 1) ? 1 : 0;
  }

  /** 取某队球员统计，按得分降序，供赛后表格渲染 */
  function teamBox(sheet, gs, side) {
    var team = gs.teams[sideIndex(side)];
    return (team.playerIds || []).map(function (pid) {
      var line = sheet.players[pid] || newLine();
      return {
        id: pid,
        name: (gs._players[pid] || {}).name || pid,
        line: line
      };
    }).sort(function (a, b) { return b.line.pts - a.line.pts; });
  }

  /** 全场最佳：简单效率值 */
  function topPerformer(sheet, gs) {
    var best = null, bestVal = -Infinity;
    Object.keys(sheet.players).forEach(function (pid) {
      var l = sheet.players[pid];
      var val = l.pts * 2 + l.reb + l.stl * 1.5 + l.blk * 1.5 + l.ast - l.tov;
      if (val > bestVal) { bestVal = val; best = pid; }
    });
    return best ? { id: best, score: bestVal, line: sheet.players[best] } : null;
  }

  BHB.stats = {
    create: create,
    consume: consume,
    finalize: finalize,
    teamBox: teamBox,
    topPerformer: topPerformer,
    newLine: newLine,
    sideIndex: sideIndex,
    SHOT_TYPES: SHOT_TYPES
  };
})(window.BHB = window.BHB || {});
