/* 五项底部导航（资料库重心重构 S1）：首页 / 排名 / 球员库 / 我的 / 比赛。
 * 阵容、统计、锦标赛仍保留为独立页面，入口收进比赛页二级区，不再占底部导航位。 */
const PATHS = {
  home: '/pages/index/index',
  ranking: '/pages/ranking/ranking',
  players: '/pages/players/players',
  mine: '/pages/mine/mine',
  match: '/pages/match/match',
  lineup: '/pages/lineup/lineup',
  stats: '/pages/stats/stats',
  tournament: '/pages/tournament/tournament'
};

Component({
  properties: {
    active: { type: String, value: 'home' }
  },
  data: {
    items: [
      { key: 'home', icon: '⌂', label: '首页' },
      { key: 'ranking', icon: '榜', label: '排名' },
      { key: 'players', icon: '人', label: '球员库' },
      { key: 'mine', icon: '我', label: '我的' },
      { key: 'match', icon: '赛', label: '比赛' }
    ]
  },
  methods: {
    onTap: function (e) {
      const key = e.currentTarget.dataset.key;
      if (key === this.data.active) return;
      wx.redirectTo({
        url: PATHS[key],
        fail: function () { wx.reLaunch({ url: PATHS[key] }); }
      });
    }
  }
});
