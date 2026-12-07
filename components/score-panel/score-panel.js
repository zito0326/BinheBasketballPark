/* ===== components/score-panel —— 社区打分面板（S12）
 * 起始值 = 被打分球员当前五维分数（由调用方经 currentScores 取云端最新值传入 init）。
 * 组件样式隔离（isolated）：不依赖 app.wxss 公共类，只用继承进来的 CSS 变量。
 */
var D = null;
try { D = require('../../utils/cloud-data.js'); } catch (e) { D = null; }

/* S13：评分为六维（五维 + 传球）。传球由 attr20 组织类派生，服务端单独聚合。 */
var DIM_DEFS = [
  { key: 'shooting', label: '投射' },
  { key: 'driving', label: '突破' },
  { key: 'defense', label: '防守' },
  { key: 'rebounding', label: '篮板' },
  { key: 'stamina', label: '耐力' },
  { key: 'passing', label: '传球' }
];
var FALLBACK = 60;

function pick(src, key) {
  var v = Number(src && src[key]);
  if (!isFinite(v)) return FALLBACK;
  return Math.max(0, Math.min(100, Math.round(v)));
}
function fillFrom(src) {
  var out = {};
  DIM_DEFS.forEach(function (d) { out[d.key] = pick(src, d.key); });
  return out;
}
function same(a, b) {
  return DIM_DEFS.every(function (d) { return Number(a[d.key]) === Number(b[d.key]); });
}
function errText(e) { return (e && (e.message || e.errMsg)) || '提交失败'; }

Component({
  properties: {
    visible: { type: Boolean, value: false },
    targetKey: { type: String, value: '' },
    targetName: { type: String, value: '' },
    isSelf: { type: Boolean, value: false },
    /* 当前分数：父层传入该球员的现有五维 */
    init: { type: Object, value: null },
    cooldownText: { type: String, value: '' },
    /* 已绑定球员才可打分（服务端同样校验） */
    canSubmit: { type: Boolean, value: true },
    blockTip: { type: String, value: '' }
  },

  data: {
    dims: DIM_DEFS,
    values: {},
    busy: false,
    dirty: false,
    overall: 0
  },

  observers: {
    /* 打开面板即用「当前分数」初始化 */
    visible: function (visible) {
      if (visible) this.fill();
    },
    /* 父层异步取回云端最新分数后覆盖初值：仅在用户还没动手时刷新，避免打断拖动 */
    init: function () {
      if (this.data.visible && !this.data.dirty) this.fill();
    }
  },

  lifetimes: {
    attached: function () {
      if (this.data.visible) this.fill();
    }
  },

  methods: {
    /* 用「当前分数」铺满滑块：进入面板不改动直接提交＝分数不变 */
    fill: function () {
      var v = fillFrom(this.data.init || {});
      this.setData({ values: v, dirty: false, busy: false, overall: this.avgOf(v) });
    },
    avgOf: function (v) {
      var sum = 0;
      DIM_DEFS.forEach(function (d) { sum += Number(v[d.key]) || 0; });
      return Math.round(sum / DIM_DEFS.length);
    },
    onSlide: function (e) {
      var dim = e.currentTarget.dataset.dim;
      var val = Number(e.detail.value);
      if (!dim || !isFinite(val)) return;
      var v = fillFrom(this.data.values);
      v[dim] = Math.max(0, Math.min(100, Math.round(val)));
      this.setData({
        values: v,
        overall: this.avgOf(v),
        dirty: !same(v, fillFrom(this.data.init || {}))
      });
    },
    /* 恢复为当前分数 */
    onReset: function () {
      this.fill();
      wx.showToast({ title: '已恢复为当前分数', icon: 'none' });
    },
    onClose: function () {
      if (this.data.busy) return;
      this.triggerEvent('close');
    },
    noop: function () {},
    onSubmit: async function () {
      if (this.data.busy) return;
      if (!this.data.canSubmit) {
        wx.showToast({ title: this.data.blockTip || '还不能打分', icon: 'none' });
        return;
      }
      if (!D) { wx.showToast({ title: '云端未就绪', icon: 'none' }); return; }
      if (!this.data.dirty) {
        wx.showToast({ title: '没有改动，无需提交', icon: 'none' });
        return;
      }
      this.setData({ busy: true });
      try {
        var r = await D.submitScore(this.data.targetKey, this.data.values, !!this.data.isSelf);
        wx.showToast({
          title: r && r.needsReview ? '已提交，差异较大待复核' : '打分已提交',
          icon: r && r.needsReview ? 'none' : 'success'
        });
        this.setData({ busy: false });
        this.triggerEvent('done', { needsReview: !!(r && r.needsReview), scores: this.data.values });
      } catch (e) {
        this.setData({ busy: false });
        wx.showToast({ title: errText(e), icon: 'none' });
      }
    }
  }
});
