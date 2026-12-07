/* ===== pages/stats —— 技术统计（移植 90-view-stats.js） ===== */
const U = require('../../utils/bhb.js');

const TABS = [
  { value: 'players', label: '球员数据' },
  { value: 'teams', label: '球队对比' },
  { value: 'career', label: '生涯统计' }
];
const FOOT_PLAYERS = '命中/远投/罚球均为 中-投；远投含线外+中距。2V2 竞赛含罚球，4V4 无罚球（显示 0/0）。';

Page({
  data: {
    tabs: TABS, tab: 'players',
    gameOptions: [], gameLabels: [], gameIndex: 0,
    meta: '', hasGames: false,
    playerRows: [], teamRows: [], careerRows: [],
    homeName: '', awayName: '',
    footPlayers: FOOT_PLAYERS, footCareer: ''
  },

  onShow: function () { this.render(); },

  render: function (forceIndex) {
    const all = U.games().slice().sort(function (a, b) {
      return String(b.at || '').localeCompare(String(a.at || ''));
    });
    const s = U.state();
    let wanted = s.viewGameId || (all[0] && all[0].id);
    s.viewGameId = null;
    let idx = 0;
    if (forceIndex != null) idx = forceIndex;
    else if (wanted) {
      const found = all.findIndex(function (g) { return g.id === wanted; });
      if (found >= 0) idx = found;
    }
    const labels = all.length
      ? all.map(function (g) {
        return U.fmtDateShort(g.at) + '  ' + ((g.home && g.home.name) || '主队') + ' ' +
          ((g.score && g.score.home) || 0) + ':' + ((g.score && g.score.away) || 0) + ' ' +
          ((g.away && g.away.name) || '客队');
      })
      : ['暂无比赛'];

    const g = all[idx];
    let meta = '还没有比赛记录', homeName = '', awayName = '';
    let playerRows = [], teamRows = [];
    if (g) {
      homeName = (g.home && g.home.name) || '主队';
      awayName = (g.away && g.away.name) || '客队';
      const winnerName = g.winner === 'home' ? homeName : (g.winner === 'away' ? awayName : '平局');
      meta = '目标分 ' + (g.targetScore || 6) + ' · ' + winnerName +
        (g.winner ? ' 获胜' : '') + (g.abnormal ? ' · 异常终止' : '') + ' · ' + U.fmtDate(g.at);

      ['home', 'away'].forEach(function (side) {
        const t = side === 'home' ? (g.home || {}) : (g.away || {});
        ((g.box && g.box[side]) || []).forEach(function (r) {
          const l = r.line || {};
          playerRows.push({
            name: r.name || '已删除球员', team: t.name || '', color: t.color || '#9AA5B1',
            pts: l.pts || 0,
            fg: (l.fgm || 0) + '-' + (l.fga || 0),
            ft: (l.ftm || 0) + '-' + (l.fta || 0),
            pm: (l.pm || 0) + '-' + (l.pa || 0),
            reb: l.reb || 0, ast: l.ast || 0, stl: l.stl || 0,
            blk: l.blk || 0, tov: l.tov || 0, pf: l.pf || 0
          });
        });
      });
      playerRows.sort(function (a, b) { return b.pts - a.pts; });

      const h = (g.teamStats && g.teamStats.home) || {};
      const a = (g.teamStats && g.teamStats.away) || {};
      function pair(label, hv, av) { return { label: label, home: hv, away: av }; }
      teamRows = [
        pair('得分', h.pts || 0, a.pts || 0),
        pair('命中', (h.fgm || 0) + '/' + (h.fga || 0), (a.fgm || 0) + '/' + (a.fga || 0)),
        pair('罚球', (h.ftm || 0) + '/' + (h.fta || 0), (a.ftm || 0) + '/' + (a.fta || 0)),
        pair('命中率', U.pct(h.fgm || 0, h.fga || 0), U.pct(a.fgm || 0, a.fga || 0)),
        pair('远投', (h.pm || 0) + '/' + (h.pa || 0), (a.pm || 0) + '/' + (a.pa || 0)),
        pair('远投命中率', U.pct(h.pm || 0, h.pa || 0), U.pct(a.pm || 0, a.pa || 0)),
        pair('篮板', h.reb || 0, a.reb || 0),
        pair('前场板', h.orb || 0, a.orb || 0),
        pair('后场板', h.drb || 0, a.drb || 0),
        pair('助攻', h.ast || 0, a.ast || 0),
        pair('抢断', h.stl || 0, a.stl || 0),
        pair('盖帽', h.blk || 0, a.blk || 0),
        pair('失误', h.tov || 0, a.tov || 0),
        pair('犯规', h.pf || 0, a.pf || 0),
        pair('进攻回合', h.poss || 0, a.poss || 0)
      ];
    }

    const agg = U.careerAgg(all);
    const careerRows = Object.keys(agg).map(function (k) { return agg[k]; })
      .sort(function (a, b) { return b.pts - a.pts; })
      .map(function (a) {
        return {
          name: a.name || '已删除球员', games: a.games, wins: a.wins, pts: a.pts,
          fg: a.fgm + '-' + a.fga, pm: a.pm + '-' + a.pa,
          reb: a.reb, ast: a.ast, stl: a.stl, blk: a.blk, tov: a.tov, pf: a.pf
        };
      });

    this.setData({
      hasGames: all.length > 0, gameLabels: labels, gameIndex: idx,
      meta: meta, homeName: homeName, awayName: awayName,
      playerRows: playerRows, teamRows: teamRows, careerRows: careerRows,
      footCareer: '生涯统计由全部 ' + all.length + ' 场存档比赛聚合得出（仅含已记录的比赛）。'
    });
  },

  onGame: function (e) { this.render(Number(e.detail.value)); },
  onTab: function (e) { this.setData({ tab: e.currentTarget.dataset.value }); },
  goLineup: function () { U.go('lineup'); },
  clearHistory: async function () {
    const all = U.games();
    if (!all.length) { U.toast('没有可清空的比赛记录'); return; }
    const yes = await U.confirmDanger(
      '清空全部比赛记录？',
      '将删除全部 ' + all.length + ' 场历史比赛与对应技术统计（球员档案不受影响）。此操作不可撤销。', '清空'
    );
    if (!yes) return;
    U.safeWrite(function () { U.DS.save(U.C.KEYS.GAMES, []); }, '清空比赛记录');
    U.toast('已清空比赛记录', 'success');
    this.setData({ gameIndex: 0 });
    this.render(0);
  }
});
