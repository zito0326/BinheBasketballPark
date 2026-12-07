/* ===== pages/players —— 球员库（移植 84-view-players.js） ===== */
const U = require('../../utils/bhb.js');
const BHB = U.BHB;
const C = U.C;
const PM = U.PM;
const SC = BHB.Schema;
var R = null;
try { R = require('../../utils/roster.js'); } catch (e) { R = null; }
var D = null;
try { D = require('../../utils/cloud-data.js'); } catch (e) { D = null; }
/* S4 荣誉体系：前 3 冠冕 / 4–10 星标。加载失败不影响球员库主体功能。 */
var H = null;
try { H = require('../../utils/honor.js'); } catch (e) { H = null; }

/* S13 打分维度：六维（五维 + 传球），key 与云端 score_event 严格一致 */
const SCORE_DIMS = ['shooting', 'driving', 'defense', 'rebounding', 'stamina', 'passing'];
function scoreVal(v) {
  const n = Number(v);
  if (!isFinite(n)) return 60;
  return Math.max(0, Math.min(100, Math.round(n)));
}
/* 取球员当前六维（作为打分面板起始值）：传球与详情页雷达图同源（U.attrBars） */
function scoresOf(p) {
  const a = (p && p.attrs) || {};
  const out = {};
  SCORE_DIMS.forEach(function (k) { out[k] = scoreVal(a[k]); });
  try {
    const bars = U.attrBars(p) || [];
    const pb = bars.filter(function (b) { return b.key === 'passing'; })[0];
    out.passing = scoreVal(pb ? pb.value : (U.PM && U.PM.passingOf ? U.PM.passingOf(p) : 60));
  } catch (e) { out.passing = 60; }
  return out;
}

/* 全库综合分名次（与筛选/排序无关），卡片与详情共用 */
function overallRankMap(list) {
  const map = {};
  (list || []).slice().sort(function (a, b) { return U.overall(b) - U.overall(a); })
    .forEach(function (p, i) { map[p.id] = i + 1; });
  return map;
}
function honorOf(rank) {
  if (H && typeof H.badgeOf === 'function') return H.badgeOf(rank);
  if (R && typeof R.badgeOf === 'function') return R.badgeOf(rank);
  return null;
}
/* S5 流动荣誉：上周综合榜第一 → 「上周 GOAT」（无一周以上快照时返回 null） */
function lastGoatOf(id) {
  try {
    var t = (R && typeof R.prevWeekTop === 'function') ? R.prevWeekTop() : null;
    if (!t || !t.id || t.id !== id) return null;
    return (H && H.prevGoatOf) ? H.prevGoatOf(true) : null;
  } catch (e) { return null; }
}

const SORT_OPTIONS = [
  { value: 'ovr-desc', label: '综合评分 ↓' },
  { value: 'ovr-asc', label: '综合评分 ↑' },
  { value: 'name', label: '姓名' },
  { value: 'number', label: '球衣号' },
  { value: 'new', label: '最近添加' }
];
const HAND_OPTIONS = [
  { value: 'R', label: '右手 (R)' },
  { value: 'L', label: '左手 (L)' },
  { value: 'B', label: '左右开弓 (B)' }
];
const ATTR_KEYS = ['shooting', 'driving', 'defense', 'rebounding', 'stamina'];

function blankEditor() {
  return {
    visible: false, isEdit: false, playerId: null,
    name: '', number: '0', hand: 'R', handIndex: 0,
    attrs: { shooting: 60, driving: 60, defense: 60, rebounding: 60, stamina: 60 },
    passing: 60, note: '',
    avatarSrc: '', pendingAvatar: null,
    crop: { visible: false, path: '', x: 0, y: 0, scale: 1 },
    attr20Rows: [], attr20Open: false,
    errors: {}, previewOverall: 60, previewTag: '工兵'
  };
}

Page({
  data: {
    cards: [], search: '', tag: 'all', sortIndex: 0,
    sortLabels: SORT_OPTIONS.map(function (o) { return o.label; }),
    handLabels: HAND_OPTIONS.map(function (o) { return o.label; }),
    tagOptions: [], attrLabels: C.ATTR_LABEL,
    stat: { count: 0, avg: 0, grinder: 0, shooter: 0, slasher: 0 },
    multi: false, selMap: {}, selectedCount: 0, allSelected: false,
    emptyState: null,
    /* 管理员开关：只有管理员才显示导入/导出/新增/删除等维护入口 */
    isAdmin: false, toolsOpen: false,
    editor: blankEditor(),
    detail: { visible: false },
    /* S12 社区打分面板：起始值＝被打分球员当前五维 */
    score: { visible: false, targetKey: '', targetName: '', isSelf: false, init: null, cooldownText: '', canSubmit: false, blockTip: '' },
    myClaim: null, signedIn: false,
    io: { visible: false, mode: 'csv', title: '', text: '' },
    attrKeys: ATTR_KEYS
  },

  onLoad: function () {
    this.loadAdmin();
  },

  onShow: function () {
    this.render();
    this.loadAdmin();
    this.loadMine();
    if (R && typeof R.refresh === 'function') {
      try { R.refresh().then(this.render.bind(this)).catch(function () {}); } catch (e) {}
    }
  },

  /* S12：打分资格来源 —— 已登录 + 已绑定球员（服务端同样校验，前端只做提前提示） */
  loadMine: function () {
    var self = this;
    if (!D || typeof D.getMyClaim !== 'function') return;
    try {
      Promise.resolve(D.getSession()).then(function (s) {
        var signed = !!(s && D.uidOf && D.uidOf(s));
        if (!signed) { self.setData({ signedIn: false, myClaim: null }); return null; }
        self.setData({ signedIn: true });
        return D.getMyClaim();
      }).then(function (c) {
        if (c === null) return;
        self.setData({ myClaim: c || null });
        /* 详情已打开时同步「是否本人」标记 */
        if (self.data.detail && self.data.detail.visible) {
          self.setData({ 'detail.isMine': !!(c && c.status === 'bound' && c.playerKey === self.data.detail.playerKey) });
        }
      }).catch(function () {});
    } catch (e) {}
  },

  /* 管理员身份：失败一律按普通用户处理，绝不因取不到身份而放出维护按钮 */
  loadAdmin: function () {
    var self = this;
    if (!D || typeof D.isAdmin !== 'function') { this.setData({ isAdmin: false }); return; }
    try {
      Promise.resolve(D.isAdmin()).then(function (v) {
        self.setData({ isAdmin: !!v });
      }).catch(function () { self.setData({ isAdmin: false }); });
    } catch (e) { this.setData({ isAdmin: false }); }
  },

  /* 资料库重心重构 S1：认领/排名入口
   * 认领需要带上球员 id，直接打开「我的」页认领确认面板，避免用户点了没反应 */
  goMine: function (e) {
    var ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    var id = ds.id;
    if (!id) { U.go('mine'); return; }
    var name = '';
    (this.data.cards || []).forEach(function (c) { if (c.id === id) name = c.name; });
    U.go('mine', 'claim=' + encodeURIComponent(id) + (name ? '&name=' + encodeURIComponent(name) : ''));
  },
  goRanking: function () { U.go('ranking'); },

  render: function () {
    var cloudList = (R && typeof R.listPlayers === 'function') ? R.listPlayers() : [];
    const all = cloudList.length ? cloudList : PM.list();
    const avatars = U.avatarsMap();
    const search = String(this.data.search || '').toLowerCase().trim();
    const tag = this.data.tag;
    const sort = SORT_OPTIONS[this.data.sortIndex].value;

    let list = all.filter(function (p) {
      const hay = (String(p.name) + ' ' + (p.number || '')).toLowerCase();
      if (search && hay.indexOf(search) < 0) return false;
      if (tag !== 'all' && U.styleTag(p) !== tag) return false;
      return true;
    });
    list.sort(function (a, b) {
      if (sort === 'ovr-desc') return U.overall(b) - U.overall(a);
      if (sort === 'ovr-asc') return U.overall(a) - U.overall(b);
      if (sort === 'name') return String(a.name).localeCompare(String(b.name), 'zh');
      if (sort === 'number') return (a.number || 0) - (b.number || 0);
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

    /* 资料库重心重构 S1：全库综合分名次（与当前筛选/排序无关），用于卡片排名列 */
    const rankMap = overallRankMap(all);
    /* S5：上周榜首只读一次快照，避免逐卡片解析 storage */
    let prevTopId = '';
    try { prevTopId = (R && R.prevWeekTop && (R.prevWeekTop() || {}).id) || ''; } catch (e) { prevTopId = ''; }

    const selMap = this.data.selMap;
    const cards = list.map(function (p) {
      const ovr = U.overall(p);
      const susp = BHB.Injury.suspendGamesOf(p);
      const rank = rankMap[p.id] || 0;
      return {
        id: p.id, name: p.name, numberText: '#' + (p.number || 0),
        rank: rank,
        honor: honorOf(rank),
        lastGoat: (prevTopId && prevTopId === p.id && H && H.prevGoatOf) ? H.prevGoatOf(true) : null,
        tag: U.styleTag(p), overall: ovr, tier: U.ovrTier(ovr),
        avatar: U.avatarSrc(p.id, avatars), initials: U.initials(p.name), bg: U.logoColor(p.id),
        suspended: susp > 0, suspendN: susp,
        bars: U.attrBars(p), note: p.note || '',
        selected: !!selMap[p.id]
      };
    });

    let sum = 0, grinder = 0, shooter = 0, slasher = 0;
    all.forEach(function (p) {
      sum += U.overall(p);
      const t = U.styleTag(p);
      if (t === C.STYLE_TAGS.GRINDER) grinder++;
      if (t === C.STYLE_TAGS.SHOOTER) shooter++;
      if (t === C.STYLE_TAGS.SLASHER) slasher++;
    });

    let emptyState = null;
    if (all.length === 0) {
      emptyState = { glyph: '人', title: '球员库还是空的', desc: '录入身边的球友，或一键导入默认球员（含头像），马上就能排阵容开打。', clearable: false };
    } else if (cards.length === 0) {
      emptyState = { glyph: '∅', title: '没有匹配的球员', desc: '换个关键词或球风筛选试试。', clearable: true };
    }

    this.setData({
      cards: cards,
      tagOptions: U.styleTagOptions(),
      stat: { count: all.length, avg: all.length ? Math.round(sum / all.length) : 0, grinder: grinder, shooter: shooter, slasher: slasher },
      emptyState: emptyState,
      selectedCount: Object.keys(selMap).filter(function (k) { return selMap[k]; }).length,
      allSelected: cards.length > 0 && cards.every(function (c) { return c.selected; })
    });
  },

  /* ---- 筛选 / 排序 ---- */
  onSearch: function (e) { this.setData({ search: e.detail.value }); this.render(); },
  onTag: function (e) { this.setData({ tag: e.currentTarget.dataset.value }); this.render(); },
  onSort: function (e) { this.setData({ sortIndex: Number(e.detail.value) }); this.render(); },
  clearFilters: function () { this.setData({ search: '', tag: 'all' }); this.render(); },

  /* ---- 多选删除 ---- */
  toggleTools: function () {
    this.setData({ toolsOpen: !this.data.toolsOpen });
  },
  toggleMulti: function () {
    const on = !this.data.multi;
    this.setData({ multi: on, selMap: on ? this.data.selMap : {} });
    this.render();
  },
  selectAll: function () {
    const map = {};
    const allOn = this.data.allSelected;
    if (!allOn) this.data.cards.forEach(function (c) { map[c.id] = true; });
    this.setData({ selMap: map });
    this.render();
  },
  onCardTap: function (e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.multi) {
      const map = Object.assign({}, this.data.selMap);
      map[id] = !map[id];
      this.setData({ selMap: map });
      this.render();
    } else {
      this.openDetail(id);
    }
  },
  deleteSelected: async function () {
    const ids = Object.keys(this.data.selMap).filter(function (k) { return this.data.selMap[k]; }, this);
    const n = ids.length;
    if (!n) return;
    const yes = await U.confirmDanger(
      '删除选中的 ' + n + ' 名球员？',
      '将删除这些球员及其头像，并从任何阵容里剔除。生涯统计与历史比赛记录保留，相关球员显示为「已删除球员」。此操作不可撤销。',
      '删除 ' + n + ' 人'
    );
    if (!yes) return;
    U.safeWrite(function () {
      ids.forEach(function (id) {
        const p = PM.get(id);
        if (p) PM.remove(id);
        U.clearAvatar(id);
      });
    }, '删除球员');
    U.state().setup = null;
    U.toast('已删除 ' + n + ' 名球员', 'success');
    const remain = PM.list().length;
    this.setData({ selMap: {}, multi: remain > 0 ? this.data.multi : false });
    this.render();
  },

  /* ---- 卡片动作 ---- */
  openEditorById: function (e) {
    this.setData({ 'detail.visible': false });
    this.openEditor(e.currentTarget.dataset.id);
  },
  duplicateOne: function (e) {
    const id = e.currentTarget.dataset.id;
    try {
      const np = PM.duplicate(id);
      U.toast('已复制为「' + np.name + '」', 'success');
      this.render();
    } catch (err) { U.toast('复制失败：' + err.message, 'error'); }
  },
  removeOne: async function (e) {
    const id = e.currentTarget.dataset.id;
    const p = PM.get(id);
    if (!p) return;
    const yes = await U.confirmDanger(
      '删除球员「' + p.name + '」？',
      '该球员将从球员库移除，并从任何阵容里剔除；其头像与生涯数据一并清理。此操作不可撤销。', '删除'
    );
    if (!yes) return;
    U.safeWrite(function () { PM.remove(id); U.clearAvatar(id); }, '删除球员');
    U.state().setup = null;
    U.toast('已删除 ' + p.name, 'success');
    this.render();
  },
  seedPlayers: function () { U.seedPlayers(); this.render(); },

  /* ---- 球员详情 ---- */
  openDetail: function (id) {
    const p = (R && typeof R.find === 'function' ? R.find(id) : null) || PM.get(id);
    if (!p) { U.toast('这名球员已被移除'); return; }
    /* S4：详情页也带名次与荣誉（卡片可能处于筛选/排序状态，详情要显示真实全库名次） */
    const cloudList = (R && typeof R.listPlayers === 'function') ? R.listPlayers() : [];
    const allForRank = cloudList.length ? cloudList : PM.list();
    const rank = overallRankMap(allForRank)[p.id] || 0;
    const honor = honorOf(rank);
    const avatars = U.avatarsMap();
    const persona = BHB.Persona.of(p) || {};
    const arch = BHB.Persona.archetypeOf(p) || {};
    const skills = (p.skillPacks || []).map(function (s) {
      const sp = (typeof s === 'string') ? BHB.SkillPack.getById(s) : s;
      return sp ? {
        name: sp.skillName || sp.skillId || '技能',
        type: sp.type || '',
        rate: sp.triggerRate != null ? Math.round(sp.triggerRate * 100) + '%' : '',
        bonus: sp.bonusRate != null ? Math.round(sp.bonusRate * 100) + '%' : ''
      } : null;
    }).filter(Boolean);
    const bonds = (p.bondList || []).map(function (b) {
      const t = PM.get(b.targetPlayerId);
      return {
        targetName: t ? t.name : '已删除球员',
        bondType: b.bondType || '', effectType: b.effectType || '',
        bonusValue: b.bonusValue != null ? b.bonusValue : ''
      };
    });
    const injuries = (p.injuries || []).map(function (it) {
      return { type: it.type || '伤病', severity: it.severity || '', recovery: it.recovery != null ? it.recovery : '' };
    });
    const career = U.careerOf(p.id);
    const honors = (PM.career(p.id) || {}).honors || {};
    const HONOR_MAP = [
      ['champion', '🏆 冠军'], ['fmvp', '🏅 FMVP'],
      ['firstTeam', '🥇 最佳一阵'], ['secondTeam', '🥈 最佳二阵'],
      ['scoringTitle', '🔥 得分王'], ['reboundTitle', '🪨 篮板王'],
      ['assistTitle', '🎯 助攻王'], ['dpoy', '🛡️ DPOY']
    ];
    const honorRows = HONOR_MAP
      .filter(function (h) { return Number(honors[h[0]]) > 0; })
      .map(function (h) { return { label: h[1], value: '×' + honors[h[0]] }; });

    this.setData({
      detail: {
        visible: true,
        id: p.id, playerKey: p.playerKey || p.id, name: p.name, numberText: '#' + (p.number || 0),
        hand: p.hand || '', note: p.note || '',
        rank: rank, rankLabel: rank ? ('全库第 ' + rank + ' 名') : '',
        honor: honor,
        lastGoat: lastGoatOf(p.id),
        champion: !!(honor && honor.crown && honor.rank === 1),
        avatar: U.avatarSrc(p.id, avatars), initials: U.initials(p.name), bg: U.logoColor(p.id),
        overall: U.overall(p), tag: U.styleTag(p), tier: U.ovrTier(U.overall(p)),
        bars: U.attrBars(p),
        attr20: PM.attrList20(p).map(function (a) {
          return { key: a.key, label: a.label, min: a.min, mid: a.mid, max: a.max };
        }),
        persona: {
          volatility: persona.volatility != null ? persona.volatility : '',
          social: persona.social != null ? persona.social : '',
          volatilityTag: arch.volatilityTag || '', socialTag: arch.socialTag || '', comboName: arch.comboName || ''
        },
        skills: skills, bonds: bonds, injuries: injuries,
        durability: BHB.Injury.durabilityOf(p),
        suspended: BHB.Injury.suspendGamesOf(p),
        career: career ? {
          games: career.games, wins: career.wins, pts: career.pts,
          fgm: career.fgm, fga: career.fga, pm: career.pm, pa: career.pa,
          reb: career.reb, ast: career.ast, stl: career.stl, blk: career.blk,
          tov: career.tov, pf: career.pf, highPts: career.highPts
        } : null,
        careerKpi: career && career.games ? [
          { label: '场均得分', value: (career.pts / career.games).toFixed(1) },
          { label: '场均篮板', value: (career.reb / career.games).toFixed(1) },
          { label: '场均助攻', value: (career.ast / career.games).toFixed(1) },
          { label: '命中率', value: U.pct(career.fgm, career.fga) },
          { label: '远投命中率', value: U.pct(career.pm, career.pa) }
        ] : [],
        honors: honorRows,
        /* S12：本人（已绑定且就是这名球员）才显示「自评打分」 */
        isMine: !!(this.data.myClaim && this.data.myClaim.status === 'bound' && this.data.myClaim.playerKey === (p.playerKey || p.id)),
        bound: !!(this.data.myClaim && this.data.myClaim.status === 'bound'),
        signedIn: !!this.data.signedIn
      }
    });
  },
  closeDetail: function () { this.setData({ 'detail.visible': false }); },

  /* ---- S12 社区打分：入口就在球员详情页 ----
   * 起始值一律取「被打分球员当前五维」，用户只有动了滑块才允许提交。 */
  ensureClaim: async function () {
    if (this.data.signedIn && this.data.myClaim) return this.data.myClaim;
    if (!D) return null;
    try {
      var s = await D.getSession();
      var signed = !!(s && D.uidOf && D.uidOf(s));
      this.setData({ signedIn: signed });
      if (!signed) { this.setData({ myClaim: null }); return null; }
      var c = await D.getMyClaim();
      this.setData({ myClaim: c || null });
      return c || null;
    } catch (err) { return this.data.myClaim; }
  },

  openScore: async function (e) {
    var ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    var isSelf = String(ds.self || '') === '1';
    var d = this.data.detail || {};
    if (!d.playerKey) { U.toast('球员信息缺失，请重新打开详情'); return; }
    var claim = await this.ensureClaim();
    var bound = !!(claim && claim.status === 'bound');
    var mine = !!(bound && claim.playerKey === d.playerKey);
    if (isSelf && !mine) { U.toast('只能给自己认领的球员自评', 'error'); return; }

    var p = (R && typeof R.find === 'function' ? R.find(d.id) : null) || PM.get(d.id);
    var tip = '';
    if (!this.data.signedIn) tip = '未登录：先到「我的」页微信登录后才能打分';
    else if (!bound) tip = '未绑定球员：先到「我的」页认领或自创球员后才能打分';

    /* 先用详情页正在展示的当前值秒开面板，再去云端校正 */
    this.setData({
      score: {
        visible: true, targetKey: d.playerKey, targetName: d.name,
        isSelf: isSelf, init: scoresOf(p), cooldownText: '',
        canSubmit: bound, blockTip: tip
      }
    });

    var key = d.playerKey;
    try {
      var fresh = await D.currentScores(key);
      if (fresh && this.data.score.visible && this.data.score.targetKey === key) {
        this.setData({ 'score.init': fresh });
      }
    } catch (err) {}
    if (!bound) { this.setData({ 'score.cooldownText': '' }); return; }
    try {
      var left = await D.scoreCooldownLeft(key);
      if (this.data.score.visible && this.data.score.targetKey === key) {
        this.setData({
          'score.cooldownText': left > 0
            ? ('冷却中，剩余 ' + Math.ceil(left / 86400000) + ' 天')
            : '可对这名球员打分'
        });
      }
    } catch (err) {}
  },

  closeScore: function () { this.setData({ 'score.visible': false }); },

  onScoreDone: function (e) {
    var need = !!(e && e.detail && e.detail.needsReview);
    var self = this;
    this.setData({ 'score.visible': false });
    U.toast(need ? '已提交，差异较大等待管理员复核' : '打分已提交', 'success');
    /* 打分会走云端懒计算回写五维：刷一次资料库，让详情页数值与排名同步 */
    try {
      if (R && typeof R.refresh === 'function') {
        R.refresh().then(function () { self.render(); }).catch(function () {});
      }
    } catch (err) {}
  },

  /* S6：管理员从球员库直达评论审核（navigateTo 保留返回栈，退出后回到本页） */
  openCommentsAdmin: function () {
    wx.navigateTo({
      url: '/pages/admin/admin?tab=comments',
      fail: function () { if (U && U.go) U.go('admin'); }
    });
  },

  /* ---- 新增 / 编辑 ---- */
  openEditor: function (id) {
    const isEdit = !!id;
    const p = isEdit ? PM.get(id) : null;
    const ed = blankEditor();
    ed.visible = true;
    ed.isEdit = isEdit;
    ed.playerId = id || null;
    if (p) {
      ed.name = p.name;
      ed.number = String(p.number || 0);
      ed.hand = p.hand || 'R';
      ed.handIndex = Math.max(0, HAND_OPTIONS.findIndex(function (o) { return o.value === ed.hand; }));
      const a = p.attrs || {};
      ATTR_KEYS.forEach(function (k) { ed.attrs[k] = a[k] != null ? a[k] : 60; });
      ed.passing = Math.round(PM.passingOf(p));
      ed.note = p.note || '';
      ed.avatarSrc = U.avatarSrc(p.id);
      ed.previewOverall = U.overall(p);
      ed.previewTag = U.styleTag(p);
    }
    /* 21 项细分能力区间：编辑时可直接改，保存后在投影之后回写 */
    ed.attr20Rows = PM.attrList20(p || { attr20: {} }).map(function (a) {
      return { key: a.key, label: a.label, min: a.min, max: a.max };
    });
    ed.attr20Open = false;
    this.setData({ editor: ed });
  },
  closeEditor: function () { this.setData({ 'editor.visible': false }); },
  toggleAttr20: function () { this.setData({ 'editor.attr20Open': !this.data.editor.attr20Open }); },
  onAttr20Slider: function (e) {
    const i = Number(e.currentTarget.dataset.i);
    const which = e.currentTarget.dataset.w;
    const v = Number(e.detail.value);
    const rows = this.data.editor.attr20Rows.slice();
    if (!rows[i]) return;
    const r = Object.assign({}, rows[i]);
    r[which] = v;
    if (r.min > r.max) {
      if (which === 'min') r.max = v; else r.min = v;
    }
    rows[i] = r;
    this.setData({ 'editor.attr20Rows': rows });
  },
  onEditorInput: function (e) {
    const k = e.currentTarget.dataset.k;
    this.setData({ ['editor.' + k]: e.detail.value });
  },
  onHand: function (e) {
    const i = Number(e.detail.value);
    this.setData({ 'editor.handIndex': i, 'editor.hand': HAND_OPTIONS[i].value });
  },
  onSlider: function (e) {
    const k = e.currentTarget.dataset.k;
    const v = Number(e.detail.value);
    const patch = {};
    if (k === 'passing') patch['editor.passing'] = v;
    else patch['editor.attrs.' + k] = v;
    patch['editor.previewOverall'] = this.previewOverall(this.data.editor, k, v);
    this.setData(patch);
  },
  previewOverall: function (ed, changedKey, v) {
    const a = Object.assign({}, ed.attrs);
    if (changedKey !== 'passing') a[changedKey] = v;
    return Math.round(a.shooting * .25 + a.driving * .25 + a.defense * .22 + a.rebounding * .16 + a.stamina * .12);
  },
  chooseAvatar: function () {
    const self = this;
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sourceType: ['album', 'camera'],
      success: function (res) {
        const path = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!path) return;
        self.setData({ crop: { visible: true, path: path, x: 0, y: 0, scale: 1 } });
      },
      fail: function () {}
    });
  },
  closeCrop: function () { this.setData({ 'crop.visible': false }); },
  onCropMove: function (e) {
    this.setData({ 'crop.x': e.detail.x, 'crop.y': e.detail.y, 'crop.scale': e.detail.scale || this.data.crop.scale });
  },
  onCropScale: function (e) {
    this.setData({ 'crop.scale': e.detail.scale, 'crop.x': e.detail.x, 'crop.y': e.detail.y });
  },
  confirmCrop: function () {
    this.setData({ 'crop.visible': false });
    this.cropAvatar();
  },
  /* 按 movable-view 的位移与缩放换算源矩形，输出 96×96 头像 */
  cropAvatar: function () {
    const self = this;
    const crop = this.data.crop;
    const path = crop.path;
    if (!path) return;
    /* 真机加固（2026-12-04）：onload/onerror 可能因 canvas 节点未就绪都不触发，
     * 导致点「确认裁剪」后无任何结果。加 1200ms 超时兜底：未结算则原图直存并提示。 */
    let settled = false;
    const fallback = function () {
      if (settled) return;
      settled = true;
      self.applyAvatarPath(path);
      U.toast('已按原图保存头像', 'info');
    };
    setTimeout(function () { if (!settled) fallback(); }, 1200);
    let query = null;
    try {
      if (typeof this.createSelectorQuery === 'function') query = this.createSelectorQuery();
      else if (typeof wx !== 'undefined' && typeof wx.createSelectorQuery === 'function') query = wx.createSelectorQuery().in(this);
    } catch (e) { query = null; }
    if (!query) { fallback(); return; }
    try {
      query.select('#avatar-canvas').fields({ node: true, size: true }).exec(function (res) {
        if (!res || !res[0] || !res[0].node) { fallback(); return; }
        const canvas = res[0].node;
        const ctx = canvas.getContext('2d');
        const img = canvas.createImage();
        img.onload = function () {
          try {
            if (typeof wx === 'undefined' || typeof wx.canvasToTempFilePath !== 'function') { fallback(); return; }
            const side0 = Math.min(img.width, img.height);
            const sx0 = (img.width - side0) / 2, sy0 = (img.height - side0) / 2;
            let wp = 375;
            try {
              const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
              wp = info.windowWidth || 375;
            } catch (e) {}
            const C = wp * 480 / 750;  /* 裁剪区 480rpx */
            const F = wp * 288 / 750;  /* 圆形取景框 288rpx */
            const scale = Math.max(1, Number(crop.scale) || 1);
            const shown = C * scale;
            const lx = (C - F) / 2 - (Number(crop.x) || 0);
            const ly = (C - F) / 2 - (Number(crop.y) || 0);
            let size = F / shown * side0;
            let sx = sx0 + lx / shown * side0;
            let sy = sy0 + ly / shown * side0;
            sx = Math.max(0, Math.min(img.width - size, sx));
            sy = Math.max(0, Math.min(img.height - size, sy));
            size = Math.max(1, Math.min(size, img.width - sx, img.height - sy));
            canvas.width = 96; canvas.height = 96;
            ctx.drawImage(img, sx, sy, size, size, 0, 0, 96, 96);
            wx.canvasToTempFilePath({
              canvas: canvas, width: 96, height: 96, destWidth: 96, destHeight: 96,
              fileType: 'jpg', quality: 0.8,
              success: function (r) { settled = true; self.applyAvatarPath(r.tempFilePath); U.toast('头像已更新', 'success'); },
              fail: fallback
            });
          } catch (e) { fallback(); }
        };
        img.onerror = fallback;
        img.src = path;
      });
    } catch (e) { fallback(); }
  },
  applyAvatarPath: function (path) {
    const fs = wx.getFileSystemManager();
    const dir = wx.env.USER_DATA_PATH + '/avatars';
    try { fs.mkdirSync(dir, true); } catch (e) {}
    const dest = dir + '/a_' + Date.now() + '.jpg';
    let finalPath = path;
    try { fs.copyFileSync(path, dest); finalPath = dest; } catch (e) {}
    this.setData({ 'editor.avatarSrc': finalPath, 'editor.pendingAvatar': finalPath });
  },
  removeAvatar: function () {
    this.setData({ 'editor.avatarSrc': '', 'editor.pendingAvatar': '' });
  },
  saveEditor: function () {
    const ed = this.data.editor;
    const isEdit = ed.isEdit;
    const p = isEdit ? PM.get(ed.playerId) : null;
    const errs = {};
    errs.name = U.validate.name(ed.name, { existing: PM.list(), selfId: isEdit ? ed.playerId : null });
    errs.number = U.validate.number(ed.number);
    ATTR_KEYS.forEach(function (k) { errs[k] = U.validate.attr(ed.attrs[k]); });
    errs.passing = U.validate.attr(ed.passing);
    errs.note = U.validate.note(ed.note);
    const first = Object.keys(errs).find(function (k) { return errs[k]; });
    if (first) { this.setData({ 'editor.errors': errs }); U.toast(errs[first], 'error'); return; }
    this.setData({ 'editor.errors': {} });

    const attrs = {};
    ATTR_KEYS.forEach(function (k) { attrs[k] = Number(ed.attrs[k]); });
    attrs.passing = Number(ed.passing);
    const staminaVal = Math.round(Math.max(C.ATTR_MIN, Math.min(C.ATTR_MAX, attrs.stamina)));
    const base20 = (isEdit && p && p.attr20) ? p.attr20 : {};
    let newAttr20 = SC.project5to20(base20, {
      shooting: attrs.shooting, driving: attrs.driving, defense: attrs.defense,
      rebounding: attrs.rebounding, stamina: staminaVal
    }, staminaVal);
    if (!newAttr20 || typeof newAttr20 !== 'object') newAttr20 = {};
    const pv = Math.round(Math.max(C.ATTR_MIN, Math.min(C.ATTR_MAX, attrs.passing)));
    let orgLo = Math.max(pv - 5, C.ATTR_MIN);
    let orgHi = Math.min(pv + 5, C.ATTR_MAX);
    if (orgLo >= orgHi) orgLo = Math.max(orgHi - 1, C.ATTR_MIN);
    newAttr20.dribbleOrg = [orgLo, orgHi];
    newAttr20.passOrg = [orgLo, orgHi];
    newAttr20.driveKickOrg = [orgLo, orgHi];
    /* 细分能力编辑值必须在 project5to20 之后覆盖，否则被投影结果冲掉 */
    (ed.attr20Rows || []).forEach(function (r) {
      let lo = Number(r.min), hi = Number(r.max);
      if (!isFinite(lo)) lo = C.ATTR_MIN;
      if (!isFinite(hi)) hi = C.ATTR_MAX;
      lo = Math.max(C.ATTR_MIN, Math.min(C.ATTR_MAX, lo));
      hi = Math.max(C.ATTR_MIN, Math.min(C.ATTR_MAX, hi));
      if (lo > hi) { const t = lo; lo = hi; hi = t; }
      newAttr20[r.key] = [lo, hi];
    });
    (C.ATTRS20 || []).forEach(function (k) {
      const iv = newAttr20[k];
      if (!Array.isArray(iv) || typeof iv[0] !== 'number' || typeof iv[1] !== 'number' ||
        iv[0] > iv[1] || iv[0] < C.ATTR_MIN || iv[1] > C.ATTR_MAX) {
        newAttr20[k] = (C.ATTR20_DEFAULT || [55, 65]).slice();
      }
    });

    const data = {
      name: String(ed.name).trim(), number: Number(ed.number), hand: ed.hand,
      hasAvatar: !!ed.pendingAvatar || (isEdit ? !!(p && p.hasAvatar) : false),
      staminaMax: staminaVal, attr20: newAttr20,
      note: String(ed.note || '').trim().slice(0, 50)
    };
    if (!isEdit) {
      data.attrs = {
        shooting: attrs.shooting, driving: attrs.driving, defense: attrs.defense,
        rebounding: attrs.rebounding, stamina: attrs.stamina
      };
    }

    const pending = ed.pendingAvatar;
    const ok = U.safeWrite(function () {
      if (isEdit) {
        PM.update(ed.playerId, data);
        if (pending !== null) {
          if (pending) U.setAvatar(ed.playerId, pending);
          else { U.clearAvatar(ed.playerId); PM.update(ed.playerId, { hasAvatar: false }); }
        }
      } else {
        const np = PM.create(data);
        if (pending) { U.setAvatar(np.id, pending); PM.update(np.id, { hasAvatar: true }); }
      }
    }, '保存球员');
    if (!ok) return;
    U.toast(isEdit ? '已保存' : ('已添加 ' + data.name), 'success');
    this.setData({ 'editor.visible': false });
    this.render();
  },

  /* ---- 导入 / 导出 ---- */
  openImport: function (e) {
    const mode = e.currentTarget.dataset.mode;
    this.setData({
      io: {
        visible: true, mode: mode, text: '', stage: 'input', plan: null,
        title: mode === 'csv' ? '批量导入球员（CSV）' : '导入球员库 JSON（全量）'
      }
    });
  },
  onIoText: function (e) { this.setData({ 'io.text': e.detail.value, 'io.stage': 'input', 'io.plan': null }); },
  closeIo: function () { this.setData({ 'io.visible': false, 'io.stage': 'input', 'io.plan': null }); },
  exportLibrary: function () {
    const list = PM.list();
    if (!list.length) { U.toast('球员库为空', 'error'); return; }
    const payload = {
      __bhbPlayers: true, schemaVersion: C.SCHEMA_VERSION, appVersion: C.APP_VERSION,
      exportedAt: BHB.Util.nowISO(), count: list.length,
      players: list, avatars: U.avatarsMap()
    };
    wx.setClipboardData({
      data: JSON.stringify(payload),
      success: function () { U.toast('已导出 ' + list.length + ' 名球员到剪贴板', 'success'); }
    });
  },
  /* 两阶段导入：先解析成计划（不落库），展示预览和错误行号，确认后再写入 */
  runImport: function () { this.planImport(); },
  planImport: function () {
    const io = this.data.io;
    const raw = String(io.text || '').trim();
    if (!raw) { U.toast('还没粘贴任何数据', 'error'); return; }
    const existing = PM.list();
    const names = {}, ids = {};
    existing.forEach(function (p) { names[String(p.name).trim()] = true; ids[p.id] = true; });
    const rows = [], problems = [], avatarMap = {};
    let dup = 0;

    if (io.mode === 'json') {
      let payload;
      try { payload = JSON.parse(raw); } catch (e) { U.toast('JSON 解析失败：' + e.message, 'error'); return; }
      const arr = Array.isArray(payload) ? payload : (payload && payload.players);
      if (!Array.isArray(arr) || !arr.length) { U.toast('文件里没有球员', 'error'); return; }
      arr.forEach(function (row, idx) {
        const line = idx + 1;
        if (!row) { problems.push({ line: line, reason: '空记录' }); return; }
        if (row.id && ids[row.id]) { dup++; return; }
        const v = SC.validatePlayer(row);
        if (!v.ok) { problems.push({ line: line, reason: v.msg || v.reason || v.error || '字段不合法' }); return; }
        try {
          const data = SC.newPlayer(row);
          if (payload.avatars && payload.avatars[row.id]) avatarMap[row.id] = payload.avatars[row.id];
          rows.push({
            idx: rows.length, label: data.name || row.name || '?',
            number: data.number || 0, hand: data.hand || 'R',
            data: data, avatarKey: row.id
          });
        } catch (e) { problems.push({ line: line, reason: e.message || '创建失败' }); }
      });
    } else {
      String(raw).split(/\r?\n/).filter(Boolean).forEach(function (line, idx) {
        const lineNo = idx + 1;
        const sep = line.indexOf('\t') >= 0 ? '\t' : ',';
        const cells = line.split(sep).map(function (s) { return s.trim().replace(/^"|"$/g, ''); });
        if (idx === 0 && /^(name|姓名|名字|球员|球员姓名|昵称)$/i.test(cells[0] || '')) return;
        if (cells.length < 5) { problems.push({ line: lineNo, reason: '列数不足 5，需要：name,number,hand,shooting,driving,defense,rebounds,stamina,note' }); return; }
        const name = cells[0];
        if (!name) { problems.push({ line: lineNo, reason: '姓名为空' }); return; }
        if (names[name]) { dup++; return; }
        const num = Math.max(0, Math.min(99, parseInt(cells[1], 10) || 0));
        const hand = /^(L|B)$/i.test(cells[2] || '') ? String(cells[2]).toUpperCase() : 'R';
        function av(i2) { return Math.max(0, Math.min(100, parseInt(cells[i2], 10) || 60)); }
        const attrs = { shooting: av(3), driving: av(4), defense: av(5), rebounding: av(6), stamina: av(7) };
        const note = String(cells[8] || '').slice(0, 50);
        const v = SC.validatePlayer({ name: name, number: num, hand: hand, attrs: attrs, note: note });
        if (!v.ok) { problems.push({ line: lineNo, reason: v.msg || v.reason || v.error || '字段不合法' }); return; }
        names[name] = true;
        rows.push({
          idx: rows.length, label: name, number: num, hand: hand,
          data: { name: name, number: num, hand: hand, hasAvatar: false, attrs: attrs, note: note },
          avatarKey: null
        });
      });
    }

    if (!rows.length && !problems.length && !dup) { U.toast('没有可导入的球员', 'error'); return; }
    this.setData({
      'io.stage': 'preview',
      'io.plan': { rows: rows, problems: problems, dup: dup, avatarMap: avatarMap }
    });
    U.toast('解析完成：可导入 ' + rows.length + ' 人 / 问题 ' + problems.length + ' 条 / 重复 ' + dup + ' 人', problems.length ? 'error' : 'success');
  },
  commitImport: function () {
    const plan = this.data.io.plan;
    if (!plan) return;
    let added = 0, avatars = 0;
    const ok = U.safeWrite(function () {
      plan.rows.forEach(function (r) {
        const np = PM.create(r.data);
        added++;
        if (r.avatarKey && plan.avatarMap[r.avatarKey]) { U.setAvatar(np.id, plan.avatarMap[r.avatarKey]); avatars++; }
      });
    }, '导入球员');
    if (!ok) return;
    this.setData({ 'io.visible': false, 'io.plan': null, 'io.stage': 'input', 'io.text': '' });
    U.toast('成功导入 ' + added + ' 人' + (avatars ? (' / 头像 ' + avatars + ' 张') : ''), 'success');
    this.render();
  },
  backToInput: function () { this.setData({ 'io.stage': 'input', 'io.plan': null }); },
  noop: function () {}
});
