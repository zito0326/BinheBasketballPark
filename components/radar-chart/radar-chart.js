/* 六维属性雷达图（Task 6）—— canvas 2d 绘制。
 * 真机加固（2026-12-04）：组件在 wx:if 弹窗内，ready/observer 触发时 canvas 节点
 * 可能尚未完成布局（node 存在但 width/height=0，或干脆取不到 node）。原实现直接
 * return 且无重试 → 真机首开大概率空白。改为有限次延迟重绘（最多 6 次 × 120ms），
 * 每次重新取尺寸，直到拿到有效 node 与尺寸为止；bars 存实例以便重试复用。 */
Component({
  properties: {
    bars: { type: Array, value: [] }
  },
  observers: {
    'bars': function (bars) {
      this._bars = bars;
      this._retry = 0;
      this.draw(bars);
    }
  },
  ready: function () {
    this._retry = 0;
    this.draw(this.data.bars);
  },
  methods: {
    /* S13：图表可点 → 打开打分面板。view 的 tap 与 canvas 的 touchend 双保险，
     * 400ms 去重避免一次点击触发两次（父层重复 openScore 虽无害，但会打断异步取分）。 */
    onTap: function () {
      const now = Date.now();
      if (this._lastTap && now - this._lastTap < 400) return;
      this._lastTap = now;
      this.triggerEvent('tap');
    },
    draw: function (bars) {
      if (!bars || bars.length < 3) return;
      const self = this;
      this._bars = bars;
      let query = null;
      try {
        if (typeof this.createSelectorQuery === 'function') query = this.createSelectorQuery();
        else if (typeof wx !== 'undefined' && typeof wx.createSelectorQuery === 'function') {
          query = wx.createSelectorQuery().in(this);
        }
      } catch (e) { query = null; }
      if (!query) { this.retryDraw(); return; }
      let dispatched = false;
      try {
        dispatched = query.select('#radar').fields({ node: true, size: true }).exec(function (res) {
          if (!res || !res[0] || !res[0].node || !(res[0].width > 0) || !(res[0].height > 0)) {
            self.retryDraw();
            return;
          }
          const canvas = res[0].node;
          const ctx = canvas.getContext('2d');
          if (!ctx) { self.retryDraw(); return; }
          let dpr = 2;
          try {
            const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
            dpr = info.pixelRatio || 2;
          } catch (e) {}
          const w = res[0].width, h = res[0].height;
          try {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
            ctx.setTransform(1, 0, 0, 1, 0, 0);   /* 重试时重置变换，避免 scale 叠加 */
            ctx.scale(dpr, dpr);
          } catch (e) {}
          self.paint(ctx, w, h, bars);
        });
      } catch (e) { this.retryDraw(); return; }
      /* 部分基础库 exec 不返回布尔；undefined 也视为已派发，靠回调内重试兜底 */
      if (dispatched === false) this.retryDraw();
    },
    /* 延迟重绘：节点布局未完成时分批重试，最多 6 次（≈720ms） */
    retryDraw: function () {
      const self = this;
      this._retry = (this._retry || 0) + 1;
      if (this._retry > 6) return;             /* 放弃：宁可留空也不无限重试 */
      setTimeout(function () {
        if (self._bars && self._bars.length >= 3) self.draw(self._bars);
      }, 120);
    },
    paint: function (ctx, w, h, bars) {
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2 + 4;
      const R = Math.min(w / 2, h / 2) - 26;
      const n = bars.length;
      function pt(i, r) {
        const a = -Math.PI / 2 + i * 2 * Math.PI / n;
        return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      }
      ctx.strokeStyle = 'rgba(255,255,255,.16)';
      ctx.lineWidth = 1;
      [0.25, 0.5, 0.75, 1].forEach(function (f) {
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const p = pt(i, R * f);
          if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]);
        }
        ctx.closePath();
        ctx.stroke();
      });
      for (let i = 0; i < n; i++) {
        const p = pt(i, R);
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(p[0], p[1]); ctx.stroke();
      }
      ctx.beginPath();
      bars.forEach(function (b, i) {
        const v = Math.max(0, Math.min(100, Number(b.value) || 0));
        const p = pt(i, R * v / 100);
        if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(29,66,138,.34)'; ctx.fill();
      ctx.strokeStyle = '#E11647'; ctx.lineWidth = 2; ctx.stroke();
      bars.forEach(function (b, i) {
        const v = Math.max(0, Math.min(100, Number(b.value) || 0));
        const p = pt(i, R * v / 100);
        ctx.beginPath(); ctx.arc(p[0], p[1], 3, 0, Math.PI * 2);
        ctx.fillStyle = '#FFC53D'; ctx.fill();
      });
      ctx.fillStyle = 'rgba(255,255,255,.82)';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      bars.forEach(function (b, i) {
        const p = pt(i, R + 14);
        ctx.fillText(String(b.label || '').slice(0, 3), p[0], p[1]);
      });
    }
  }
});
