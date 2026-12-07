# 滨河篮球公园 · 微信小程序

4V4 半场篮球模拟器的微信小程序版本。包含 9 个页面、31 个逻辑模块，以及云端球员资料库和社区功能。H5 单文件原版见项目历史版本。

## 功能

- **首页**：球员资料库门户，Top10 榜单（综合 + 五维切换）、趋势箭头、新用户引导、背景切换
- **球员库**：在线球员资料，六维雷达图、排名、认领入口、CSV/JSON 导入导出（本地调试）、21 项细分能力编辑
- **阵容编排**：4V4 / 2V2、替补轮换、随机均衡分队、实力对比
- **比赛**：Canvas 2D 战术板球场、文字直播、逐球员实时统计、怒气/伤病角标、赛果落盘、系列赛
- **技术统计**：球员 / 球队 / 生涯三个维度
- **锦标赛**：循环赛 / 淘汰赛 / 分组赛 / BO 系列赛，横向列式对阵图
- **排行榜**：综合总榜 + 五维分榜，缓存 90 秒，名次变化用红↑绿↓标记
- **我的**：微信登录、认领/自创球员、资料自改、六维打分、数值历史、管理员入口
- **管理员**：认领审批、自评复核、评论审核、数值维护、审计日志

## 导入微信开发者工具

1. 打开微信开发者工具，选择「导入项目」。
2. 目录选择本仓库根目录（含 `app.json` 的这一层）。
3. AppID 选择「测试号」，或填入自己的小程序 AppID。
4. 首次打开若提示云 SDK 未安装，在项目根目录执行：

```bash
npm install
```

然后在微信开发者工具里点「工具 → 构建 npm」。`package.json` 只声明一个依赖 `@tencent-ai/workbuddy-cloud-sdk`，未锁定版本。

> 仓库里的 `project.config.json` 使用 `touristappid`（游客模式）。游客模式可以在开发者工具里预览界面，但无法真机预览和上传。正式使用请换成自己的 AppID。

## 云后端配置

`utils/cloud.js` 里有一组公开配置：

```js
var PUBLIC_CONFIG = {
  endpoint: 'https://mp-api.app.workbuddy.host',
  publishableKey: 'wbpk_gGSWEyt3kT91xdSBqFev2w_wPBvIk74q1gZpWpbuDQtsrCKvUuZMa5K'
};
```

这组 key 来自原项目的 WorkBuddy 云服务激活结果，`publishableKey` 属于可公开的配置，不是 secret。它指向原作者的云项目，仓库里的在线功能（登录、认领、打分、社区）会连到该项目。

自己部署时，在 WorkBuddy 侧激活云服务并绑定自己的小程序，然后把 `endpoint` 和 `publishableKey` 换成自己的值。云端需要 6 张表和若干 RPC，表结构与函数定义见原项目的 `docs/miniprogram/` 目录（不在本仓库范围内）。无云端时，本地模拟比赛、阵容编排、技术统计、锦标赛仍可用。

## 目录结构

```
app.js / app.json / app.wxss      小程序入口与全局配置
pages/                            9 个页面，每页 .js/.wxml/.wxss/.json
components/nav-bar/               底部导航
components/radar-chart/           六维雷达图（canvas 2d）
components/trend-chart/           数值变化折线（纯 view）
components/score-panel/           六维打分面板
components/comment-wall/          社区评论墙
components/onboarding/            新用户引导
core/runtime.js                   小程序环境适配（window / localStorage 桩）
core/index.js                     31 个逻辑模块的加载入口
core/parts/                       原样复用的逻辑模块（引擎、RNG、数据表、锦标赛等）
utils/bhb.js                      视图层适配：球员派生、头像、格式化、比赛记录
utils/cloud.js                    云服务客户端
utils/cloud-data.js               云端数据层（登录、认领、打分、懒重算）
utils/roster.js                   统一资料源，云端失败时降级本地
images/avatars/                   49 张默认球员头像
```

## 技术约束

- 引擎数值文件（`50-game-engine.js`、`45-probability.js`、`55-ability-chain.js`）从 H5 原版原样复制，未改动。
- 随机流中立：每个系统用独立 RNG，关闭某系统时主流逐位一致。
- 模拟器一次性跑完整场再回放，事件流驱动画面与文字直播。
- WXML 不写复杂表达式，视图数据由 JS 预处理后传给模板。

## 校验

仓库内不含校验脚本。原项目的校验入口为 `build/_verify_miniprogram.js`、`build/_verify_miniprogram_boot.js`、`build/_verify_miniprogram_jscore.js`，需在完整项目目录下运行。最近一次结果：`_verify_miniprogram.js` 8 组全绿，启动仿真 19/19，JSCore 7/0。

## 许可

MIT，见 `LICENSE`。
