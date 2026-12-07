/* ===== utils/honor.js =====
 * 排名荣誉体系（S4 社区娱乐化 / S5 GOAT 化）。
 *
 * 设计原则：
 *  1) 纯函数、零 IO —— 只吃「名次 / 趋势 / 评论数」，吐出可直接渲染的徽章对象，
 *     页面与组件都不需要自己判断第几名该显示什么；
 *  2) 三档稀有度：前 3 为 GOAT（金/银/铜，靠底色区分），4–10 为星标（TOP10），
 *     其余不显示，避免整屏徽章导致视觉噪音；
 *  3) 文案与样式分离：cls 只给样式用，label 只给文字用。
 *
 * S5 用词统一：冠军 / 亚军 / 季军 三个词已全部替换为 GOAT，
 * 档位只通过金、银、铜三种底色 + 徽章内的名次数字表达（1 / 2 / 3）。
 * 注意：赛事（系列赛）的球队夺冠仍叫「冠军」，语义不同，不在本次替换范围内。
 */
var CROWN_MAX = 3;
var STAR_MAX = 10;
var RISE_MIN = 3;        /* 名次上升 ≥3 位才算「本周进步」 */
var GOAT_LABEL = 'GOAT';

var CROWNS = [
  { key: 'goat1', cls: 'gold',   label: GOAT_LABEL, no: '1', tier: '金', name: '金底 GOAT' },
  { key: 'goat2', cls: 'silver', label: GOAT_LABEL, no: '2', tier: '银', name: '银底 GOAT' },
  { key: 'goat3', cls: 'bronze', label: GOAT_LABEL, no: '3', tier: '铜', name: '铜底 GOAT' }
];

function toRank(v) {
  var n = Number(v);
  if (!isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/* 名次 → 徽章；第 11 名之后返回 null（不显示任何标识） */
function badgeOf(rank) {
  var r = toRank(rank);
  if (!r) return null;
  if (r <= CROWN_MAX) {
    var c = CROWNS[r - 1];
    return {
      key: c.key, cls: c.cls, label: c.label, no: c.no, rank: r, tier: c.tier || '',
      crown: true, top: true, name: c.name,
      /* 详情页横幅：仅第 1 名有 */
      banner: (r === 1) ? { title: GOAT_LABEL, sub: '社区公认的当前最强', badge: GOAT_LABEL } : null
    };
  }
  if (r <= STAR_MAX) {
    return { key: 'top10', cls: 'star', label: 'TOP' + STAR_MAX, no: String(r), rank: r, tier: '',
      crown: false, top: true, name: '前十', banner: null };
  }
  return null;
}

/* 名次变化 → 「本周进步」标记；roster 的 trend.delta 正数代表名次上升 */
function riseOf(trend) {
  var d = trend && Number(trend.delta);
  if (!isFinite(d) || d < RISE_MIN) return null;
  return { key: 'rising', cls: 'rise', text: '↑' + Math.floor(d), label: '本周进步', no: String(Math.floor(d)) };
}

/* 上一周榜首 → 「上周 GOAT」流动徽章；没有上一周快照时返回 null（绝不臆造） */
function prevGoatOf(isPrevTop) {
  if (!isPrevTop) return null;
  return { key: 'prevgoat', cls: 'prev', text: '上周 GOAT', label: '上周 GOAT' };
}

/* 社区人气值：评论权重 2、点赞权重 1，仅作排序与展示用，不参与数值计算 */
function popularityOf(commentCount, likeCount) {
  var c = Number(commentCount) || 0;
  var l = Number(likeCount) || 0;
  if (c < 0) c = 0;
  if (l < 0) l = 0;
  return Math.round(c * 2 + l);
}

function popularityText(v) {
  var n = Number(v) || 0;
  if (n >= 10000) return (n / 10000).toFixed(1) + 'w';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

/* 名次短语，用于详情页标题：'第 1 名 · GOAT' */
function rankTitle(rank) {
  var r = toRank(rank);
  if (!r) return '';
  var b = badgeOf(r);
  return b && b.crown ? ('第 ' + r + ' 名 · ' + b.label) : ('第 ' + r + ' 名');
}

function isChampion(rank) { return toRank(rank) === 1; }

module.exports = {
  CROWN_MAX: CROWN_MAX, STAR_MAX: STAR_MAX, RISE_MIN: RISE_MIN, CROWNS: CROWNS,
  GOAT_LABEL: GOAT_LABEL,
  badgeOf: badgeOf, riseOf: riseOf, prevGoatOf: prevGoatOf,
  popularityOf: popularityOf, popularityText: popularityText,
  rankTitle: rankTitle, isChampion: isChampion
};
