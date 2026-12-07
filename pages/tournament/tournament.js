/* ===== pages/tournament —— 锦标赛（移植 92-view-tournament.js） ===== */
const U = require('../../utils/bhb.js');
const T = U.BHB.Tournament;
const PM = U.PM;
const C = U.C;

const FORMATS = [
  { value: 'rr', label: '单循环（积分排座次）' },
  { value: 'ko', label: '单淘汰（杯赛）' },
  { value: 'gk', label: '小组+淘汰（分组+4强）' },
  { value: 'bo', label: 'BO系列赛（多局决胜）' }
];
const TARGET_PRESETS = [3, 5, 6, 7, 10, 12];
const BEST_OPTIONS = [3, 5, 7];
const TEAM_OPTIONS = [4, 5, 6, 7, 8, 9, 10, 11, 12];

function teamById(t, id) {
  return (t.teams || []).find(function (x) { return x.id === id; }) || null;
}
function teamName(t, id) {
  const x = teamById(t, id);
  return x ? x.name : (id || '待定');
}
function teamColor(t, id) {
  const x = teamById(t, id);
  return x ? x.color : '#9AA5B1';
}

Page({
  data: {
    cur: null, list: [],
    detail: {}, standings: [], brackets: [], schedule: [], boBoard: null, honors: [],
    isBO: false, isDone: false,
    formats: FORMATS.map(function (f) { return f.label; }),
    targetPresets: TARGET_PRESETS.map(function (v) { return v + ' 分'; }),
    bestOptions: BEST_OPTIONS.map(function (v) { return 'BO' + v + '（先胜 ' + Math.ceil(v / 2) + ' 局）'; }),
    teamOptions: TEAM_OPTIONS.map(function (v) { return v + ' 队'; }),
    create: { visible: false, name: '', fmtIndex: 0, teamsIndex: 0, bestOfIndex: 1, tsIndex: 2, isBO: false }
  },

  onShow: function () {
    this.consumeWatchResult();
    this.render();
  },

  /* 从比赛页「观看」返回后，把对应场次结算进赛事（与原 92 mount 一致） */
  consumeWatchResult: function () {
    const s = U.state();
    if (s.tournamentRef && s.lastResult) {
      const ref = s.tournamentRef;
      s.tournamentRef = null;
      try {
        const r = T.simulateMatch(ref.tid, ref.matchId);
        if (r && r.error) U.toast('比赛结果回填失败：' + r.error, 'error');
      } catch (e) { U.toast('比赛结果回填失败：' + e.message, 'error'); }
    }
  },

  render: function () {
    if (this.data.cur) this.renderDetail();
    else this.renderList();
  },

  renderList: function () {
    const arr = T.list() || [];
    const list = arr.map(function (t) {
      return {
        id: t.id, name: t.name, fmt: T.FORMATS[t.format] || t.format,
        desc: (t.teams || []).length + ' 队 · 目标 ' + t.targetScore + ' 分',
        status: t.status === 'done' ? '已结束' : '进行中',
        champ: t.champion ? ('🏆 ' + teamName(t, t.champion)) : '冠军待决'
      };
    });
    this.setData({ list: list, cur: null });
  },

  standRows: function (rows, t) {
    return (rows || []).map(function (r, i) {
      return {
        rank: i + 1, name: teamName(t, r.id), color: teamColor(t, r.id),
        w: r.w, l: r.l, pts: r.pts,
        pf: r.pf, pa: r.pa, diff: (r.diff > 0 ? '+' : '') + r.diff
      };
    });
  },

  matchRow: function (t, m) {
    let info = null;
    try { info = T.matchInfo(t.id, m.id); } catch (e) {}
    info = info || {};
    const homeName = info.homeName || (typeof info.home === 'string' ? info.home : '待定');
    const awayName = info.awayName || (typeof info.away === 'string' ? info.away : '待定');
    const done = info.status === 'done' || info.status === 'bye';
    const scoreText = done
      ? ((info.score && info.score.home != null ? info.score.home : 0) + ' : ' + (info.score && info.score.away != null ? info.score.away : 0))
      : (info.status === 'ready' ? '未赛' : '待定');
    return {
      id: m.id, homeName: String(homeName), awayName: String(awayName),
      scoreText: scoreText,
      homeWin: info.winner === 'home', awayWin: info.winner === 'away',
      canSim: !done && !!info.ready, canWatch: !done && !!info.ready,
      bye: info.status === 'bye',
      blocked: !done && !info.ready
    };
  },

  renderDetail: function () {
    const t = T.get(this.data.cur);
    if (!t) { this.renderList(); return; }
    const fmt = T.FORMATS[t.format] || t.format;
    const statusText = t.status === 'done' ? '已结束'
      : (t.status === 'home_champ' ? '主队夺冠' : (t.status === 'away_champ' ? '客队夺冠' : '进行中'));
    const champ = t.champion ? ('🏆 ' + teamName(t, t.champion)) : '冠军待决';

    const standings = [];
    if (t.format === 'rr') {
      standings.push({ title: '积分榜', rows: this.standRows(T.rrStandings(t, t.rounds), t) });
    }
    if (t.groups) {
      ['A', 'B'].forEach(function (g) {
        if (t.groups[g]) standings.push({ title: t.groups[g].name, rows: this.standRows(T.groupStandings(t, g), t) });
      }, this);
    }

    const brackets = [];
    const self = this;
    function bracketOf(rounds, title) {
      const rs = (rounds || []).map(function (round, ri) {
        const label = rounds.length === 1 ? '决赛'
          : (ri === rounds.length - 1 ? '决赛'
            : (ri === rounds.length - 2 ? '半决赛' : '第 ' + (ri + 1) + ' 轮'));
        return { label: label, matches: (round || []).map(function (m) { return self.matchRow(t, m); }) };
      });
      brackets.push({ title: title, rounds: rs });
    }
    if (t.format === 'gk' && t.bracket && t.bracket.ko) bracketOf(t.bracket.ko, '淘汰赛');
    else if (t.format === 'ko' || t.format === 'gk') bracketOf(t.rounds, '对阵图');

    const schedule = [];
    if (t.format === 'rr') {
      (t.rounds || []).forEach(function (r, ri) {
        schedule.push({ label: '第 ' + (ri + 1) + ' 轮', matches: (r || []).map(function (m) { return self.matchRow(t, m); }) });
      });
    }

    let boBoard = null;
    if (t.format === 'bo') {
      const bs = t.bigScore || { home: 0, away: 0 };
      const bestOf = t.bestOf || 5;
      const needed = t.needed || Math.ceil(bestOf / 2);
      const played = (t.games || []).length;
      const games = (t.games || []).map(function (g, i) {
        return { label: 'G' + (i + 1), score: (g.score ? g.score.home : 0) + ' : ' + (g.score ? g.score.away : 0) };
      });
      let nextText = '';
      if (t.status === 'done') nextText = t.status === 'home_champ' ? '主队夺冠' : (t.status === 'away_champ' ? '客队夺冠' : '系列赛结束');
      else {
        const decider = (played === bestOf - 1) && bs.home < needed && bs.away < needed;
        nextText = decider ? ('G' + (played + 1) + ' 背水一战') : ('下场 G' + (played + 1));
      }
      boBoard = { home: bs.home, away: bs.away, bestOf: bestOf, needed: needed, nextText: nextText, games: games };
    }

    let honors = [];
    if (t.status === 'done' && t.honors) {
      const h = t.honors;
      const one = function (id) { const p = PM.get(id); return p ? p.name : '—'; };
      const names = function (ids) {
        return (ids || []).map(function (id) { const p = PM.get(id); return p ? p.name : '已删除球员'; }).join('、');
      };
      honors = [
        { label: 'MVP', value: one(h.mvp) },
        { label: '得分王', value: one(h.scoring) },
        { label: '最佳阵容', value: names(h.bestLineup) }
      ];
    }

    this.setData({
      detail: {
        id: t.id, name: t.name, fmt: fmt, statusText: statusText, champ: champ,
        desc: (t.teams || []).length + ' 队 · 目标 ' + t.targetScore + ' 分 · ' + statusText
      },
      standings: standings, brackets: brackets, schedule: schedule,
      boBoard: boBoard, honors: honors,
      isBO: t.format === 'bo', isDone: t.status === 'done'
    });
  },

  /* ---- 列表 / 详情导航 ---- */
  openTour: function (e) { this.setData({ cur: e.currentTarget.dataset.id }); this.renderDetail(); },
  back: function () { this.setData({ cur: null }); this.renderList(); },
  delTour: async function (e) {
    const id = e.currentTarget.dataset.id;
    const t = T.get(id);
    if (!t) return;
    const yes = await U.confirmDanger('删除锦标赛', '确定删除「' + t.name + '」？该操作不可撤销。', '删除');
    if (!yes) return;
    T.remove(id);
    if (this.data.cur === id) this.setData({ cur: null });
    U.toast('已删除', 'success');
    this.renderList();
  },

  /* ---- 模拟 ---- */
  simAll: function () {
    const r = T.simulateAll(this.data.cur);
    if (r && r.error) { U.toast(r.error, 'error'); return; }
    U.toast('已模拟 ' + (r.simulated || 0) + ' 场', 'success');
    this.renderDetail();
  },
  simOne: function (e) {
    const r = T.simulateMatch(this.data.cur, e.currentTarget.dataset.id);
    if (r && r.error) U.toast(r.error, 'error');
    this.renderDetail();
  },
  simSeries: function () {
    const r = T.simulateSeries(this.data.cur);
    if (r && r.error) { U.toast(r.error, 'error'); return; }
    const t = T.get(this.data.cur) || {};
    const bs = t.bigScore || { home: 0, away: 0 };
    U.toast('系列赛已模拟：' + bs.home + ' - ' + bs.away, 'success');
    this.renderDetail();
  },
  watch: function (e) {
    const mid = e.currentTarget.dataset.id;
    const t = T.get(this.data.cur);
    let info = null;
    try { info = T.matchInfo(t.id, mid); } catch (err) {}
    if (!info || !info.ready) { U.toast('该场次尚未就绪', 'error'); return; }
    const hTeam = (typeof info.home === 'object' && info.home) ? info.home : teamById(t, info.home);
    const aTeam = (typeof info.away === 'object' && info.away) ? info.away : teamById(t, info.away);
    if (!hTeam || !aTeam) { U.toast('队伍信息缺失', 'error'); return; }
    U.state().setup = {
      home: { id: hTeam.id, name: hTeam.name, color: hTeam.color || '#E11647', playerIds: (hTeam.playerIds || []).slice() },
      away: { id: aTeam.id, name: aTeam.name, color: aTeam.color || '#1D428A', playerIds: (aTeam.playerIds || []).slice() },
      targetScore: t.targetScore, benchSize: 0, rotation: false, textOnly: false,
      mode: '4v4', rulesetId: 'halfcourt4v4', seed: T.seedFor(t.id, mid)
    };
    U.state().tournamentRef = { tid: t.id, matchId: mid };
    U.state().series = null;
    U.go('match');
  },

  /* ---- 创建 ---- */
  openCreate: function () {
    this.setData({
      create: { visible: true, name: '', fmtIndex: 0, teamsIndex: 0, bestOfIndex: 1, tsIndex: 2, isBO: false }
    });
  },
  closeCreate: function () { this.setData({ 'create.visible': false }); },
  onCreateName: function (e) { this.setData({ 'create.name': e.detail.value }); },
  onFmt: function (e) {
    const i = Number(e.detail.value);
    this.setData({ 'create.fmtIndex': i, 'create.isBO': FORMATS[i].value === 'bo' });
  },
  onTeams: function (e) { this.setData({ 'create.teamsIndex': Number(e.detail.value) }); },
  onBestOf: function (e) { this.setData({ 'create.bestOfIndex': Number(e.detail.value) }); },
  onTarget: function (e) { this.setData({ 'create.tsIndex': Number(e.detail.value) }); },
  createTour: function () {
    const c = this.data.create;
    const opts = {
      name: String(c.name || '').trim(),
      format: FORMATS[c.fmtIndex].value,
      targetScore: TARGET_PRESETS[c.tsIndex]
    };
    if (opts.format === 'bo') { opts.bestOf = BEST_OPTIONS[c.bestOfIndex]; opts.numTeams = 2; }
    else opts.numTeams = TEAM_OPTIONS[c.teamsIndex];
    const r = T.create(opts);
    if (r && r.error) { U.toast(r.error, 'error'); return; }
    U.toast('锦标赛已创建', 'success');
    this.setData({ 'create.visible': false, cur: r.tournament.id });
    this.renderDetail();
  },
  noop: function () {}
});
