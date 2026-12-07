/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 65-coords.js =====
 * 坐标系 BHB.Coords。逻辑米 ↔ Canvas 像素双向换算。
 * 坐标真源：design/spec/court-constants.md（渲染坐标真源）。
 * 半场（y-up）：原点 (0,0)=左底角；X∈[0,15] 向右；Y∈[0,14] 向上（底线→半场线）。
 * 固定锚点映射：X(m)=OX+SCALE·m，Y(m)=OY−SCALE·m（SCALE=20, OX=0, OY=280）。
 * 设计画布 300×280，与球场 15m×14m 严格同比，球场铺满整画布。
 */
(function (BHB) {
  'use strict';

  var C = BHB.C;
  var COURT = C.COURT;

  // 固定标度与锚点（与 court-constants.md §0/§2 完全一致）
  var SCALE = COURT.SCALE;
  var OX = COURT.OX;
  var OY = COURT.OY;

  /** 绑定/校验画布尺寸。仅记录 pxW/pxH，坐标换算始终用固定锚点（不居中）。 */
  function setCanvasSize(pxW, pxH) {
    setCanvasSize._w = pxW;
    setCanvasSize._h = pxH;
    // 防御：真实 canvas 缓冲是「舞台 CSS 宽 × DPR」的任意分辨率，绝不会等于 VW，
    // 所以只校验「长宽比」是否与设计画布一致（容差 0.02），避免每帧刷警告。
    if (pxW && pxH) {
      var ratio = pxW / pxH;
      var want = COURT.VW / COURT.VH;
      if (Math.abs(ratio - want) >= 0.02) {
        (console.warn || function () {})(
          '[Coords] 画布长宽比 ' + ratio.toFixed(3) + ' 与真源 VW/VH ' + want.toFixed(3) + ' 不一致'
        );
      }
    }
  }

  /** 米 → 像素 [px, py] */
  function toPx(xM, yM) {
    return [OX + xM * SCALE, OY - yM * SCALE];
  }

  /** 像素 → 米 */
  function toM(px, py) {
    return [(px - OX) / SCALE, (OY - py) / SCALE];
  }

  /** 距离（米）→ 像素长度 */
  function len(m) { return m * SCALE; }

  /** 篮筐像素坐标 */
  function rimPx() {
    var p = toPx(COURT.RIM.x, COURT.RIM.y);
    return { x: p[0], y: p[1] };
  }

  /** 距离篮筐（米） */
  function distToRim(xM, yM) {
    var dx = xM - COURT.RIM.x;
    var dy = yM - COURT.RIM.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /** 是否三分线外（用于 shotZone 兜底判定，以 R3 为准） */
  function isOutside(xM, yM) {
    return distToRim(xM, yM) >= COURT.R3;
  }

  /** 清球点（make-it-take-it 接球/check 点），像素 */
  function checkSpotPx() {
    var p = toPx(COURT.CHECK_SPOT.x, COURT.CHECK_SPOT.y);
    return { x: p[0], y: p[1] };
  }

  var Coords = {
    setCanvasSize: setCanvasSize,
    toPx: toPx,
    toM: toM,
    len: len,
    rimPx: rimPx,
    distToRim: distToRim,
    isOutside: isOutside,
    checkSpotPx: checkSpotPx
  };

  BHB.Coords = Coords;
  BHB.register('Coords', ['C'], null, Coords);
})(window.BHB = window.BHB || {});
