/* ===== pages/lineup —— 阵容编排（移植 86-view-lineup.js） ===== */
const U = require('../../utils/bhb.js');
const BHB = U.BHB;
const C = U.C;
const PM = U.PM;

const PRESETS_4V4 = [3, 5, 6, 7, 10];
const PRESETS_2V2 = [25, 50, 75, 100];
const BENCH_OPTIONS = ['无（打满全场）', '1 人', '2 人', '3 人', '4 人'];
/* 队色板：NBA 主色/强调色派生，避免旧橙色系与新主题冲突 */
const COLORS = ['#E11647', '#1D428A', '#0E8A43', '#B58100', '#7C3AED', '#0268D6', '#0B1936', '#6D737B'];

const NOTE_4V4 = '所有进球 1 分，谁进谁球，先到目标分即胜；无加时、无罚球、无比赛时钟。';
const NOTE_2V2 = '进球交换球权、2/3 分制、四节制（先到 25/50/75/100 分结束）、犯规罚球（1+1）、中线发球、12 秒进攻限制。';

function blankTeam(name, color) {
  return { name: name, color: color, playerIds: [] };
}

Page({
  data: {
    modes: [{ value: '4v4', label: '半场 4V4 (默认)' }, { value: '2v2', label: '半场 2V2 竞赛' }],
    mode: '4v4', rulesetId: 'halfcourt4v4',
    targetScore: 6, presets: [], customTarget: '', targetErr: '',
    benchIndex: 0, benchOptions: BENCH_OPTIONS,
    rotation: true, textOnly: false,
    colors: COLORS,
    teams: [], perTeam: 4, rosterMax: 8,
    participants: [], selectMode: false, participantText: '',
    pool: [], poolSearch: '', poolEmpty: '',
    versus: { show: false },
    status: '', canStart: false,
    paramNote: NOTE_4V4
  },

  onLoad: function () {
    const st = U.settings();
    const s = U.state();
    const draft = s.lineupDraft;
    if (draft && draft.home && draft.away) {
      this.setData({
        home: draft.home, away: draft.away,
        participants: (draft.participants || []).slice(),
        targetScore: draft.targetScore || st.targetScore,
        benchIndex: draft.benchIndex || 0,
        rotation: draft.rotation !== false,
        textOnly: !!draft.textOnly,
        mode: draft.mode || '4v4'
      });
      this.syncRuleset();
      return;
    }
    if (s.setup) {
      this.setData({
        home: { name: s.setup.home.name, color: s.setup.home.color, playerIds: s.setup.home.playerIds.slice() },
        away: { name: s.setup.away.name, color: s.setup.away.color, playerIds: s.setup.away.playerIds.slice() },
        targetScore: s.setup.targetScore, benchIndex: s.setup.benchSize || 0,
        rotation: s.setup.rotation !== false, textOnly: !!s.setup.textOnly,
        mode: s.setup.mode || '4v4'
      });
    } else {
      this.setData({ home: blankTeam('主队', COLORS[0]), away: blankTeam('客队', COLORS[1]), targetScore: st.targetScore });
    }
    this.syncRuleset();
  },
  onShow: function () { this.render(); },

  syncRuleset: function () {
    const mode = this.data.mode;
    const rulesetId = mode === '2v2' ? 'halfcourt2v2' : 'halfcourt4v4';
    const R = BHB.Ruleset.resolve(rulesetId);
    const presets = (mode === '2v2' ? PRESETS_2V2 : PRESETS_4V4);
    let targetScore = Number(this.data.targetScore);
    const maxScore = mode === '2v2' ? 100 : C.TARGET_MAX;
    if (!isFinite(targetScore) || targetScore < 3) targetScore = 3;
    if (targetScore > maxScore) targetScore = maxScore;
    this.setData({
      rulesetId: rulesetId, presets: presets.map(function (v) { return { value: v, label: v + ' 分', active: v === Number(targetScore) }; }),
      targetScore: targetScore,
      paramNote: mode === '2v2' ? NOTE_2V2 : NOTE_4V4
    });
    this.render();
  },

  rosterReady: function () {
    let R;
    try { R = BHB.Ruleset.resolve(this.data.rulesetId); } catch (e) { R = null; }
    const teamSize = R ? R.teamSize : C.PLAYERS_PER_SIDE;
    const rosterMax = R ? R.rosterMax : 8;
    const perTeam = teamSize + this.data.benchIndex;
    return { teamSize: teamSize, rosterMax: rosterMax, perTeam: perTeam, total: perTeam * 2 };
  },

  render: function () {
    const rr = this.rosterReady();
    const all = PM.list();
    const avatars = U.avatarsMap();
    const byId = {};
    all.forEach(function (p) { byId[p.id] = p; });
    const home = this.data.home || blankTeam('主队', COLORS[0]);
    const away = this.data.away || blankTeam('客队', COLORS[1]);

    // 清理已删除球员 / 超出上限
    ['home', 'away'].forEach(function (side) {
      const t = side === 'home' ? home : away;
      t.playerIds = t.playerIds.filter(function (id) { return !!byId[id]; }).slice(0, rr.perTeam);
    });

    function slots(t) {
      const out = [];
      for (let i = 0; i < rr.perTeam; i++) {
        const id = t.playerIds[i];
        const p = id ? byId[id] : null;
        out.push(p ? {
          id: p.id, name: p.name, numberText: '#' + (p.number || 0),
          avatar: U.avatarSrc(p.id, avatars), initials: U.initials(p.name), bg: U.logoColor(p.id),
          overall: U.overall(p), suspended: BHB.Injury.isSuspended(p)
        } : { id: '', empty: true, index: i + 1 });
      }
      return out;
    }
    function strength(t) {
      const ids = t.playerIds;
      if (!ids.length) return 0;
      let s = 0;
      ids.forEach(function (id) { s += U.overall(byId[id]); });
      return Math.round(s / ids.length);
    }
    const teams = [
      { side: 'home', name: home.name, color: home.color, slots: slots(home), filled: home.playerIds.length, strength: strength(home), colorOptions: COLORS.map(function (c) { return { value: c, active: c === home.color }; }) },
      { side: 'away', name: away.name, color: away.color, slots: slots(away), filled: away.playerIds.length, strength: strength(away), colorOptions: COLORS.map(function (c) { return { value: c, active: c === away.color }; }) }
    ];

    // 球员池
    const selMode = this.data.selectMode;
    const participants = this.data.participants || [];
    const inEither = {};
    home.playerIds.concat(away.playerIds).forEach(function (id) { inEither[id] = true; });
    const kw = String(this.data.poolSearch || '').toLowerCase();
    let candidates = all.filter(function (p) {
      if (kw && (String(p.name) + ' ' + (p.number || '')).toLowerCase().indexOf(kw) < 0) return false;
      return true;
    });
    if (!selMode && participants.length) {
      candidates = candidates.filter(function (p) { return participants.indexOf(p.id) >= 0; });
    }
    const pool = candidates.map(function (p) {
      return {
        id: p.id, name: p.name, numberText: '#' + (p.number || 0),
        avatar: U.avatarSrc(p.id, avatars), initials: U.initials(p.name), bg: U.logoColor(p.id),
        overall: U.overall(p), tag: U.styleTag(p),
        participant: participants.indexOf(p.id) >= 0,
        inTeam: !!inEither[p.id], disabled: !selMode && inEither[p.id]
      };
    });

    // 实力对比
    let versus = { show: false };
    if (home.playerIds.length === rr.perTeam && away.playerIds.length === rr.perTeam) {
      function avgOf(t, k) {
        let s = 0;
        t.playerIds.forEach(function (id) { s += ((byId[id].attrs || {})[k] || 0); });
        return Math.round(s / t.playerIds.length);
      }
      const hs = Math.round(teams[0].strength), as = Math.round(teams[1].strength);
      const total = hs + as || 1;
      const hp = Math.round(hs / total * 100);
      versus = {
        show: true, homePct: hp, awayPct: 100 - hp, homeStrength: hs, awayStrength: as,
        homeName: home.name, awayName: away.name,
        rows: C.ATTRS.map(function (k) {
          const hv = avgOf(home, k), av = avgOf(away, k);
          const m = Math.max(hv, av, 1);
          return { label: C.ATTR_LABEL[k], hv: hv, av: av, hpct: Math.round(hv / m * 100), apct: Math.round(av / m * 100) };
        })
      };
    }

    const status = home.name + ' ' + home.playerIds.length + '/' + rr.perTeam + ' · ' +
      away.name + ' ' + away.playerIds.length + '/' + rr.perTeam + ' · 目标分 ' + this.data.targetScore;
    const canStart = home.playerIds.length >= rr.perTeam && away.playerIds.length >= rr.perTeam;

    this.setData({
      home: home, away: away, teams: teams, perTeam: rr.perTeam, rosterMax: rr.rosterMax,
      pool: pool,
      poolEmpty: pool.length === 0 ? (kw ? '没有匹配的球员' : '没有可选球员') : '',
      participantText: participants.length
        ? ('已选择参赛名单 ' + participants.length + ' 人')
        : '未选择参赛名单（使用全部球员）',
      versus: versus, status: status, canStart: canStart
    });
    this.saveDraft();
  },

  /* 跨页保留编排草稿：网页版 L 是模块级状态，这里落到 globalData */
  saveDraft: function () {
    U.state().lineupDraft = {
      home: this.data.home, away: this.data.away,
      participants: this.data.participants,
      targetScore: this.data.targetScore,
      benchIndex: this.data.benchIndex,
      rotation: this.data.rotation,
      textOnly: this.data.textOnly,
      mode: this.data.mode
    };
  },

  /* ---- 模式与参数 ---- */
  onMode: function (e) {
    this.setData({ mode: e.currentTarget.dataset.value });
    this.syncRuleset();
  },
  onPreset: function (e) {
    const v = Number(e.currentTarget.dataset.value);
    U.saveSettings({ targetScore: v });
    const s = U.state();
    if (s.setup) s.setup.targetScore = v;
    this.setData({ targetScore: v, presets: this.data.presets.map(function (p) { return { value: p.value, label: p.label, active: p.value === v }; }) });
    this.render();
  },
  onCustomInput: function (e) { this.setData({ customTarget: e.detail.value }); },
  applyCustomTarget: function () {
    const raw = this.data.customTarget;
    const max = this.data.mode === '2v2' ? 100 : C.TARGET_MAX;
    const n = Number(raw);
    let err = null;
    if (raw === '' || !isFinite(n) || Math.floor(n) !== n) err = '目标分要填整数';
    else if (n < 3 || n > max) err = '目标分只能是 3–' + max;
    if (err) { this.setData({ targetErr: err }); return; }
    U.saveSettings({ targetScore: n });
    const s = U.state();
    if (s.setup) s.setup.targetScore = n;
    this.setData({ targetScore: n, customTarget: '', targetErr: '', presets: this.data.presets.map(function (p) { return { value: p.value, label: p.label, active: p.value === n }; }) });
    U.toast('目标分已设为 ' + n + ' 分', 'success');
    this.render();
  },
  onBench: function (e) { this.setData({ benchIndex: Number(e.detail.value) }); this.render(); },
  onRotation: function (e) { this.setData({ rotation: e.detail.value }); this.saveDraft(); },
  onTextOnly: function (e) { this.setData({ textOnly: e.detail.value }); this.saveDraft(); },

  /* ---- 参赛名单 ---- */
  toggleSelectMode: function () { this.setData({ selectMode: !this.data.selectMode }); this.render(); },
  participantAll: function (e) {
    const on = e.currentTarget.dataset.on === '1';
    this.setData({ participants: on ? PM.list().map(function (p) { return p.id; }) : [] });
    this.render();
  },
  toggleParticipant: function (e) {
    const id = e.currentTarget.dataset.id;
    const list = this.data.participants.slice();
    const i = list.indexOf(id);
    if (i >= 0) {
      list.splice(i, 1);
      const home = Object.assign({}, this.data.home, { playerIds: this.data.home.playerIds.filter(function (x) { return x !== id; }) });
      const away = Object.assign({}, this.data.away, { playerIds: this.data.away.playerIds.filter(function (x) { return x !== id; }) });
      this.setData({ participants: list, home: home, away: away });
    } else {
      list.push(id);
      this.setData({ participants: list });
    }
    this.render();
  },
  onPoolSearch: function (e) { this.setData({ poolSearch: e.detail.value }); this.render(); },

  /* ---- 分队 ---- */
  addTo: function (e) {
    const side = e.currentTarget.dataset.side;
    const id = e.currentTarget.dataset.id;
    const t = Object.assign({}, this.data[side], { playerIds: this.data[side].playerIds.slice() });
    const other = side === 'home' ? this.data.away : this.data.home;
    if (t.playerIds.length >= this.data.rosterMax) { U.toast(t.name + ' 已满 ' + this.data.rosterMax + ' 人', 'error'); return; }
    if (t.playerIds.indexOf(id) >= 0 || other.playerIds.indexOf(id) >= 0) return;
    t.playerIds.push(id);
    this.setData({ [side]: t });
    this.render();
  },
  removeSlot: function (e) {
    const side = e.currentTarget.dataset.side;
    const idx = Number(e.currentTarget.dataset.idx);
    const t = Object.assign({}, this.data[side], { playerIds: this.data[side].playerIds.slice() });
    t.playerIds.splice(idx, 1);
    this.setData({ [side]: t });
    this.render();
  },
  onTeamName: function (e) {
    const side = e.currentTarget.dataset.side;
    this.setData({ [side + '.name']: e.detail.value || (side === 'home' ? '主队' : '客队') });
    this.render();
  },
  onTeamColor: function (e) {
    const side = e.currentTarget.dataset.side;
    const v = e.currentTarget.dataset.value;
    this.setData({ [side + '.color']: v });
    this.render();
  },
  clearAll: function () {
    this.setData({ 'home.playerIds': [], 'away.playerIds': [] });
    this.render();
  },
  swapTeams: function () {
    const h = this.data.home, a = this.data.away;
    this.setData({ home: a, away: h });
    this.render();
  },
  randomBalance: function () {
    const rr = this.rosterReady();
    const participants = this.data.participants;
    let candidates = PM.list().filter(function (p) { return !participants.length || participants.indexOf(p.id) >= 0; });
    if (candidates.length < rr.total) {
      U.toast('参赛名单至少要有 ' + rr.total + ' 名球员才能分队', 'error');
      return;
    }
    candidates = candidates.sort(function (a, b) { return U.overall(b) - U.overall(a); }).slice(0, rr.total);
    const home = [], away = [];
    candidates.forEach(function (p, i) { (i % 2 === 0 ? home : away).push(p.id); });
    const h = Object.assign({}, this.data.home, { playerIds: home });
    const a = Object.assign({}, this.data.away, { playerIds: away });
    this.setData({ home: h, away: a });
    U.toast('已按综合评分蛇形均分', 'success');
    this.render();
  },

  startMatch: function () {
    const rr = this.rosterReady();
    const h = this.data.home, a = this.data.away;
    if (h.playerIds.length < rr.perTeam || a.playerIds.length < rr.perTeam) {
      U.toast('两队各需 ' + rr.perTeam + ' 人', 'error');
      return;
    }
    U.state().setup = {
      home: { id: 'home', name: h.name, color: h.color, playerIds: h.playerIds.slice() },
      away: { id: 'away', name: a.name, color: a.color, playerIds: a.playerIds.slice() },
      targetScore: this.data.targetScore,
      benchSize: this.data.benchIndex,
      rotation: this.data.rotation,
      textOnly: this.data.textOnly,
      mode: this.data.mode,
      rulesetId: this.data.rulesetId,
      seed: null
    };
    U.state().series = null;
    U.go('match');
  },
  goPlayers: function () { U.go('players'); },
  noop: function () {}
});
