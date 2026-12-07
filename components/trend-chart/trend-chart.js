/* 数值变化折线图（S3-Polish）：纯 view 绘制，无 canvas、无外部依赖。
 * 真机加固要点：不依赖节点尺寸查询，按 rpx 逻辑画布（640rpx 宽）计算线段长度与角度，
 * 因此弹窗内首次渲染即可显示，规避 radar-chart 曾遇到的 canvas 布局竞态。 */
Component({
  properties: {
    points: { type: Array, value: [] },       /* [{ value, label }]，按时间正序 */
    height: { type: Number, value: 180 },
    lineColor: { type: String, value: '#1D428A' }
  },
  observers: {
    'points, height': function (points, height) { this.build(points, height); }
  },
  ready: function () { this.build(this.data.points, this.data.height); },
  methods: {
    build: function (points, height) {
      var list = (points || []).filter(function (p) {
        return p && isFinite(Number(p.value));
      }).map(function (p) {
        return { value: Math.max(0, Math.min(100, Number(p.value))), label: p.label || '' };
      }).slice(-10);

      if (list.length < 1) {
        this.setData({ dots: [], segments: [], firstLabel: '', lastLabel: '', empty: true });
        return;
      }

      var vals = list.map(function (p) { return p.value; });
      var min = Math.min.apply(null, vals);
      var max = Math.max.apply(null, vals);
      if (max - min < 4) {
        min = Math.max(0, min - 4);
        max = Math.min(100, max + 4);
      }
      var h = Number(height) || 180;
      var inner = Math.max(40, h - 28);
      var n = list.length;
      var xs = list.map(function (_, i) { return n === 1 ? 50 : (6 + 88 * i / (n - 1)); });
      var ys = vals.map(function (v) { return 12 + (1 - (v - min) / (max - min)) * inner; });

      var dots = [];
      var segments = [];
      var logicalW = 640;
      for (var i = 0; i < n; i++) {
        dots.push({
          key: i, x: xs[i], y: ys[i],
          style: 'left:' + xs[i] + '%;top:' + ys[i].toFixed(1) + 'rpx;'
        });
        if (i > 0) {
          var dx = (xs[i] - xs[i - 1]) / 100 * logicalW;
          var dy = ys[i] - ys[i - 1];
          var len = Math.sqrt(dx * dx + dy * dy);
          var deg = Math.atan2(dy, dx) * 180 / Math.PI;
          segments.push({
            i: i,
            style: 'left:' + xs[i - 1] + '%;top:' + ys[i - 1].toFixed(1) + 'rpx;width:' + len.toFixed(1) + 'rpx;transform:rotate(' + deg.toFixed(1) + 'deg);'
          });
        }
      }
      this.setData({
        dots: dots, segments: segments, empty: false,
        firstLabel: list[0].label || '', lastLabel: list[n - 1].label || '',
        minText: String(Math.round(min)), maxText: String(Math.round(max))
      });
    }
  }
});
