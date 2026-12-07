/* ===== components/comment-wall =====
 * 球员社区评价墙（S4 建立 / S5 扩展）。
 *
 * S5 新增三件事：
 *  1) 列表 / 弹幕 双模式切换 —— 弹幕是「看热闹」的轻形态，列表是「能点赞能回」的重形态，
 *     由用户自己选；
 *  2) 认领者回复 —— 当前用户是这名球员的认领者时，每条评价下出现「回复」，
 *     回复以嵌套块展示并带「本人」标记（服务端 RPC 二次校验，前端只是入口）；
 *  3) 管理员隐藏 —— isAdmin 为真时每条评价右侧出现「隐藏」，调 bhb_admin_comment_hide，
 *     隐藏后本地即时移除。
 *
 * 加固：require 全部 try/catch；用序号 _seq 丢弃过期响应，避免连点球员时旧数据覆盖新详情；
 * 组件样式隔离（isolated），不依赖 app.wxss 的公共类。
 */
var CM = null;
try { CM = require('../../utils/comments.js'); } catch (e) { CM = null; }
var U = null;
try { U = require('../../utils/bhb.js'); } catch (e) { U = null; }

var DANMU_MAX = 12;
var DANMU_LANES = 3;
var LANE_H = 76;          /* rpx，每条弹幕占一条轨道 */

function toast(msg) {
  var text = String(msg || '');
  if (!text) return;
  try {
    if (U && typeof U.toast === 'function') { U.toast(text); return; }
  } catch (e) {}
  try { wx.showToast({ title: text, icon: 'none' }); } catch (e2) {}
}

Component({
  properties: {
    playerKey: { type: String, value: '' },
    isAdmin: { type: Boolean, value: false }
  },

  data: {
    items: [],
    hot: [],
    total: 0,
    popText: '0',
    from: 'none',
    loading: false,
    signedIn: false,
    draft: '',
    postBusy: false,
    quick: [],
    maxLen: 80,
    /* S5 */
    mode: 'list',
    canReply: false,
    replyTo: 0,
    replyName: '',
    replyDraft: '',
    replyBusy: false,
    danmu: [],
    hideBusy: 0,
    /* S8：改 / 删自己的评价（与管理员隐藏互不干扰） */
    opBusy: 0,
    /* S7 实名 / 匿名：默认实名，昵称由 comments.myName() 兜底计算 */
    displayName: '',
    anonymous: false
  },

  observers: {
    'playerKey': function (key) {
      if (!this._ready) return;
      if (key) { this.reload(true); this.checkReply(key); }
      else this.setData({
        items: [], hot: [], total: 0, popText: '0', from: 'none',
        danmu: [], replyTo: 0, canReply: false
      });
    }
  },

  lifetimes: {
    attached: function () {
      this._ready = true;
      this._seq = 0;
      if (CM) this.setData({ quick: CM.QUICK || [], maxLen: CM.MAX_LEN || 80 });
      this.loadNick();
      this.checkSignIn();
      if (this.data.playerKey) {
        this.reload(false);
        this.checkReply(this.data.playerKey);
      }
    }
  },

  methods: {
    checkSignIn: function () {
      var self = this;
      if (!CM) return;
      try {
        Promise.resolve(CM.isSignedIn()).then(function (v) {
          self.setData({ signedIn: !!v });
        }).catch(function () { self.setData({ signedIn: false }); });
      } catch (e) { this.setData({ signedIn: false }); }
    },

    /* 是否是这名球员的认领者（决定「回复」入口是否出现） */
    /* 当前用户对外显示的名字：本机昵称 → 登录昵称 → 球友+uid末4位 */
    loadNick: function () {
      var self = this;
      if (!CM || typeof CM.myName !== 'function') { this.setData({ displayName: '球友' }); return; }
      try {
        Promise.resolve(CM.myName()).then(function (n) {
          self.setData({ displayName: String(n || '球友') });
        }).catch(function () { self.setData({ displayName: '球友' }); });
      } catch (e) { this.setData({ displayName: '球友' }); }
    },

    idReal: function () { this.setData({ anonymous: false }); },
    idAnon: function () { this.setData({ anonymous: true }); },

    /* 改昵称：原生可编辑弹窗，存本机后立即用于后续实名评价（历史评价保留发布时的名字快照） */
    editName: function () {
      var self = this;
      if (!CM || typeof CM.setMyName !== 'function') { toast('当前版本不支持修改昵称'); return; }
      wx.showModal({
        title: '设置署名',
        editable: true,
        placeholderText: CM.NICK_MIN + '-' + CM.NICK_MAX + ' 个字，留空＝用球员名',
        content: self.data.displayName && self.data.displayName.indexOf('球友') !== 0 ? self.data.displayName : '',
        success: function (res) {
          if (!res.confirm) return;
          /* 留空：撤掉手动昵称，回到默认署名（认领球员姓名） */
          if (!String(res.content || '').trim() && typeof CM.clearMyName === 'function') {
            Promise.resolve(CM.clearMyName()).then(function (n) {
              self.setData({ displayName: n, anonymous: false });
              toast('已恢复默认署名');
              return self.reload(true);
            }).catch(function () { toast('已恢复默认署名'); });
            return;
          }
          try {
            var n = CM.setMyName(res.content);
            self.setData({ displayName: n, anonymous: false });
            /* S8b：账号名同步到本人已发的实名评价（匿名与「球员本人回复」不跟改） */
            if (typeof CM.syncName === 'function') {
              Promise.resolve(CM.syncName(n)).then(function () {
                toast('昵称已保存');
                return self.reload(true);
              }).catch(function () {
                toast('昵称已保存，历史评价下次联网再同步');
              });
            } else {
              toast('昵称已保存');
            }
          } catch (e) { toast((e && e.message) || '昵称不合法'); }
        }
      });
    },

    checkReply: function (key) {
      var self = this;
      if (!CM || !key) { this.setData({ canReply: false }); return; }
      try {
        Promise.resolve(CM.canReplyAs(key)).then(function (v) {
          self.setData({ canReply: !!v });
        }).catch(function () { self.setData({ canReply: false }); });
      } catch (e) { this.setData({ canReply: false }); }
    },

    /* 顶层评论 + 回复打平为弹幕条目；轨道与动画时长在此预计算（WXML 不做运算） */
    buildDanmu: function (items) {
      var flat = [];
      (items || []).forEach(function (it) {
        flat.push({ id: 'c' + it.id, text: it.content, author: it.author, owner: !!it.owner });
        (it.replies || []).forEach(function (r) {
          flat.push({ id: 'r' + r.id, text: r.content, author: r.author, owner: true });
        });
      });
      flat = flat.slice(0, DANMU_MAX);
      return flat.map(function (d, i) {
        var len = String(d.text || '').length;
        var dur = Math.max(9, Math.min(18, 8 + len * 0.28));
        return {
          id: d.id,
          text: d.text,
          author: d.author,
          owner: d.owner,
          top: (i % DANMU_LANES) * LANE_H,
          dur: Math.round(dur * 10) / 10,
          delay: -Math.round(i * 2.3 * 10) / 10
        };
      });
    },

    reload: function (force) {
      var self = this;
      var key = this.data.playerKey;
      if (!CM || !key) return Promise.resolve();
      var seq = ++this._seq;
      this.setData({ loading: true });
      return Promise.resolve(CM.list(key, { force: !!force })).then(function (res) {
        if (seq !== self._seq) return;
        var items = (res && res.items) || [];
        var likes = 0;
        items.forEach(function (i) {
          likes += Number(i.likes) || 0;
          (i.replies || []).forEach(function (r) { likes += Number(r.likes) || 0; });
        });
        self.setData({
          items: items,
          hot: (res && res.hot) || [],
          total: (res && res.total) || items.length,
          from: (res && res.from) || 'none',
          popText: String(CM.popularity((res && res.total) || items.length, likes)),
          danmu: self.buildDanmu(items),
          loading: false
        });
      }).catch(function () {
        if (seq !== self._seq) return;
        self.setData({ loading: false });
      });
    },

    /* 列表 / 弹幕 切换：只切视图，不重新拉数据 */
    toggleMode: function () {
      this.setData({ mode: this.data.mode === 'list' ? 'danmu' : 'list', replyTo: 0 });
    },

    onSignIn: function () {
      var self = this;
      if (!CM) { toast('云端未就绪'); return; }
      try {
        Promise.resolve(CM.signIn()).then(function () {
          self.setData({ signedIn: true });
          self.reload(true);
          self.checkReply(self.data.playerKey);
        }).catch(function (e) {
          toast((e && e.message) || '登录未完成');
        });
      } catch (e) { toast('登录未完成'); }
    },

    onDraft: function (e) {
      this.setData({ draft: (e && e.detail && e.detail.value) || '' });
    },

    useQuick: function (e) {
      var t = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.t) || '';
      if (!t) return;
      this.setData({ draft: t });
    },

    submit: function () {
      var self = this;
      if (!CM || this.data.postBusy) return;
      var text = this.data.draft;
      var bad = CM.validate(text);
      if (bad) { toast(bad); return; }
      this.setData({ postBusy: true });
      Promise.resolve(CM.post(this.data.playerKey, text, { anonymous: self.data.anonymous })).then(function () {
        self.setData({ postBusy: false, draft: '' });
        toast(self.data.anonymous ? '已匿名发布' : '评价已发布');
        return self.reload(true);
      }).catch(function (e) {
        var msg = (e && e.message) || '发布失败';
        self.setData({ postBusy: false });
        toast(msg);
        if (msg.indexOf('登录') >= 0) self.setData({ signedIn: false });
      });
    },

    /* ---- 认领者回复 ---- */
    startReply: function (e) {
      var ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
      var id = Number(ds.id) || 0;
      if (!id) return;
      this.setData({
        replyTo: this.data.replyTo === id ? 0 : id,
        replyName: String(ds.name || ''),
        replyDraft: ''
      });
    },

    cancelReply: function () { this.setData({ replyTo: 0, replyDraft: '' }); },

    onReplyDraft: function (e) {
      this.setData({ replyDraft: (e && e.detail && e.detail.value) || '' });
    },

    submitReply: function () {
      var self = this;
      if (!CM || this.data.replyBusy || !this.data.replyTo) return;
      var text = String(this.data.replyDraft || '').trim();
      if (!text) { toast('回复内容不能为空'); return; }
      this.setData({ replyBusy: true });
      Promise.resolve(CM.reply(this.data.replyTo, text)).then(function () {
        self.setData({ replyBusy: false, replyTo: 0, replyDraft: '' });
        toast('回复已发布');
        return self.reload(true);
      }).catch(function (e) {
        var msg = (e && e.message) || '回复失败';
        self.setData({ replyBusy: false });
        toast(msg);
      });
    },

    /* ---- S8：改 / 删自己的评价（仅“我”的条目出现入口，服务端仍二次校验）---- */
    locate: function (id) {
      var items = this.data.items || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === id) return { item: items[i], isReply: false };
        var rs = items[i].replies || [];
        for (var j = 0; j < rs.length; j++) {
          if (rs[j].id === id) return { item: rs[j], isReply: true };
        }
      }
      return null;
    },

    editOne: function (e) {
      var self = this;
      var id = Number((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || 0);
      if (!CM || !id || this.data.opBusy) return;
      var hit = this.locate(id);
      if (!hit) return;
      if (!hit.item.canEdit) { toast('超过 24 小时，已不能再修改'); return; }
      try {
        wx.showModal({
          title: '修改评价',
          editable: true,
          content: hit.item.content,
          placeholderText: CM.MIN_LEN + '-' + CM.MAX_LEN + ' 个字',
          confirmText: '保存',
          success: function (res) {
            if (!res || !res.confirm) return;
            var text = String(res.content == null ? '' : res.content);
            var bad = CM.validate(text);
            if (bad) { toast(bad); return; }
            self.setData({ opBusy: id });
            Promise.resolve(CM.edit(id, text, self.data.playerKey)).then(function () {
              self.setData({ opBusy: 0 });
              toast('已修改');
              return self.reload(true);
            }).catch(function (err) {
              self.setData({ opBusy: 0 });
              toast((err && err.message) || '修改失败');
            });
          }
        });
      } catch (err) { toast('当前环境不支持修改'); }
    },

    delOne: function (e) {
      var self = this;
      var id = Number((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || 0);
      if (!CM || !id || this.data.opBusy) return;
      var hit = this.locate(id);
      if (!hit) return;
      if (!hit.item.canDel) { toast('这条评价已不可删除'); return; }
      var tip = hit.isReply
        ? '删除后本条回复立即消失，且无法恢复。'
        : '删除后立即对所有人生效且无法恢复，今天已用的发表名额不返还。';
      var doDel = function () {
        self.setData({ opBusy: id });
        Promise.resolve(CM.remove(id, self.data.playerKey)).then(function () {
          self.setData({ opBusy: 0 });
          toast('已删除');
          return self.reload(true);
        }).catch(function (err) {
          self.setData({ opBusy: 0 });
          toast((err && err.message) || '删除失败');
        });
      };
      try {
        wx.showModal({
          title: '删除这条评价',
          content: tip,
          confirmText: '删除', confirmColor: '#E11647',
          success: function (r) { if (r && r.confirm) doDel(); }
        });
      } catch (err) { doDel(); }
    },

    /* ---- 管理员隐藏（含回复）---- */
    hideOne: function (e) {
      var self = this;
      if (!CM || this.data.hideBusy) return;
      var id = Number((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || 0);
      if (!id) return;
      var doHide = function () {
        self.setData({ hideBusy: id });
        Promise.resolve(CM.hide(id, true)).then(function () {
          self.setData({ hideBusy: 0 });
          toast('已隐藏');
          return self.reload(true);
        }).catch(function (err) {
          self.setData({ hideBusy: 0 });
          toast((err && err.message) || '操作失败');
        });
      };
      try {
        wx.showModal({
          title: '隐藏这条评价',
          content: '隐藏后所有用户都看不到，可在后台恢复。',
          confirmText: '隐藏', confirmColor: '#E11647',
          success: function (r) { if (r && r.confirm) doHide(); }
        });
      } catch (err) { doHide(); }
    },

    /* 点赞：顶层评论与回复都支持，按 id 定位到具体 setData 路径 */
    likeOne: function (e) {
      var self = this;
      if (!CM) return;
      var id = Number((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || 0);
      if (!id) return;
      var items = this.data.items || [];
      var cur = null, hit = -1, hitR = -1;
      for (var i = 0; i < items.length && !cur; i++) {
        if (items[i].id === id) { cur = items[i]; hit = i; break; }
        var rs = items[i].replies || [];
        for (var j = 0; j < rs.length; j++) {
          if (rs[j].id === id) { cur = rs[j]; hit = i; hitR = j; break; }
        }
      }
      if (!cur || hit < 0) return;
      if (cur.liked) { toast('你已经点过赞了'); return; }
      var isReply = hitR >= 0;
      var path = 'items[' + hit + ']' + (isReply ? ('.replies[' + hitR + ']') : '');
      var patch = {};
      patch[path + '.likes'] = cur.likes + 1;
      patch[path + '.liked'] = true;
      this.setData(patch);
      Promise.resolve(CM.like(id)).then(function (res) {
        var likes = res && res.likes != null ? Number(res.likes) : null;
        if (likes != null) {
          var p2 = {};
          p2[path + '.likes'] = likes;
          self.setData(p2);
        }
      }).catch(function (err) {
        var msg = (err && err.message) || '点赞失败';
        var p3 = {};
        p3[path + '.likes'] = cur.likes;
        p3[path + '.liked'] = false;
        self.setData(p3);
        toast(msg);
        if (msg.indexOf('登录') >= 0) self.setData({ signedIn: false });
      });
    }
  }
});
