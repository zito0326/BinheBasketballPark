/* ===== utils/passing.js =====
 * S13：第六维「传球」的读写口径（独立模块，便于 Node 下单测数学闭环）。
 *
 * 为什么传球需要单独一层：
 *   五维存在 player.attrs；传球**不是** attrs 的字段，而是由 attr20 的三项组织类
 *   （dribbleOrg / passOrg / driveKickOrg）中值均值派生（PlayerModel.passingOf）。
 *   而 AbilityChain.fold20to5 明确忽略组织类（ATTR20_TO_5 里为 null），
 *   Schema.project5to20 也只平移 FIVE_TO_ATTR20 名下的子项、不动组织类。
 *   ⇒ 把传球目标值平移写进这三项，既不污染五维，又能被 passingOf 原样读回。
 */
var U = require('./bhb.js');
var BHB = U.BHB;
var C = U.C;

var ORG_KEYS = ['dribbleOrg', 'passOrg', 'driveKickOrg'];

function clamp(v, lo, hi) {
  var n = Number(v);
  if (!isFinite(n)) n = lo;
  return Math.max(lo, Math.min(hi, n));
}
function round(v) { return Math.round(clamp(v, C.ATTR_MIN, C.ATTR_MAX)); }

/* 从 attr20 读传球值（缺 attr20 / 脏数据 → 中性 60） */
function passingOf(attr20) {
  try {
    var v = (BHB.PlayerModel && typeof BHB.PlayerModel.passingOf === 'function')
      ? BHB.PlayerModel.passingOf({ attr20: attr20 || {} })
      : NaN;
    if (isFinite(v)) return round(v);
  } catch (e) {}
  return 60;
}

/* 把传球目标值写回 attr20：三项组织类区间**以目标值为中心**重设（保留各自原有波动宽度），
 * 这样中值精确等于目标值 → passingOf 下一次原样读回。
 * 目标值贴近 0/100 时自动压缩半宽（room = min(t, 100−t)），到边界时退化为 [t, t]。
 * 纯函数，不修改入参；fold20to5 忽略这三项，因此五维不受影响。 */
function shiftOrg(attr20, target) {
  var src = attr20 && typeof attr20 === 'object' ? attr20 : {};
  var out = {};
  Object.keys(src).forEach(function (k) { out[k] = src[k]; });
  var t = round(target);
  var room = Math.floor(Math.min(t, 100 - t));
  ORG_KEYS.forEach(function (k) {
    var iv = out[k];
    var half = 2;
    if (Array.isArray(iv) && iv.length === 2 && isFinite(iv[0]) && isFinite(iv[1])) {
      half = Math.round(Math.abs(Number(iv[1]) - Number(iv[0])) / 2);
    }
    if (!isFinite(half) || half < 0) half = 2;
    var hw = Math.max(0, Math.min(Math.floor(half), room));
    out[k] = [t - hw, t + hw];      /* 中值恒等于 t（整数半宽） */
  });
  return out;
}

module.exports = {
  ORG_KEYS: ORG_KEYS,
  passingOf: passingOf,
  shiftOrg: shiftOrg,
  round: round
};
