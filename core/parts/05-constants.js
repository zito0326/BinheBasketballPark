/* __WINDOW_SHIM__ */var window = (typeof globalThis !== "undefined") ? globalThis : (typeof global !== "undefined") ? global : (function () { return this; })();
/* ===== 05-constants.js =====
 * 全局常量 BHB.C。所有规则数字、枚举、配置默认值一律走这里，源码禁止裸魔法数字。
 * 本文件对应契约 contracts-4v4-delta.md §1/§2.1/§3/§4。
 * 数值归属：规则结构由程基岩定稿；平衡系数由 eng-sim（design-strategist 协同）提供，
 *           标注 PROVISIONAL 的权重/阈值以 balance v2 为准。
 */
(function (BHB) {
  'use strict';

  var C = {
    // ---- 版本（与 00-namespace 同步）----
    APP_VERSION: '1.0.0',
    SCHEMA_VERSION: 3,            // v1=5V5计时 → v2=4V4目标分 → v3=区间属性(V1.4路线A)，见 production/PHASE2-ADR.md

    // ========================= 规则配置默认值（契约 §1）=========================
    RULES: {
      teamSize: 4,
      benchSize: 0,
      rosterMin: 4,
      rosterMax: 8,

      targetScore: 6,
      scorePerBasket: 1,
      winByTwo: false,
      overtime: false,
      freeThrows: false,

      possessionRule: 'makeItTakeIt',
      requireClear: true,
      clearLine: 'threePoint',
      firstPossession: 'random',

      foulRule: 'callYourOwn',
      foulKeepsPossession: true,
      foulOut: 0,

      maxPossessions: 200,
      maxSecondChance: 2,
      maxClearChain: 3,

      seed: null,
      speed: 1,
      autoPlay: true,
      textOnlyMode: false,
      autoRotation: true,
      mode: 'friendly',
      tournamentRef: null,

      homeTeam: null,
      awayTeam: null
    },

    // 目标分预设与范围（契约 §1）
    TARGET_PRESETS: [5, 6, 10],
    TARGET_MIN: 3,
    TARGET_MAX: 21,            // 自定义建议区间 3..21
    TARGET_DEFAULT: 6,         // 单场友谊赛默认
    TARGET_DEFAULT_MULTI: 5,   // 参赛队 ≥4 时默认

    // ========================= 属性体系（契约 §4）=========================
    ATTRS: ['shooting', 'driving', 'defense', 'rebounding', 'stamina'],
    ATTR_LABEL: { shooting: '投篮', driving: '突破', defense: '防守', rebounding: '篮板', stamina: '体能' },
    ATTR_MIN: 0,
    ATTR_MAX: 100,

    // ========================= V1.4 区间属性真源（路线 A，原文档为唯一权威）=========================
    // 21 个 [min,max] 区间属性（含协防 defHelp）。注意 offBallCut（非 offBallMove）。5 维 C.ATTRS 降级为派生中值视图。
    ATTRS20: [
      'layupNear', 'midShot', 'long2Shot', 'threePt', 'postUp',
      'crossoverDrive', 'burstDrive', 'pickDrive',
      'defBurstDrive', 'defPostUp', 'defShoot', 'defThree', 'defHelp',
      'dribbleOrg', 'passOrg', 'driveKickOrg',
      'screenQuality', 'pickRun', 'offBallCut',
      'rebound', 'steal'
    ],
    ATTR20_LABEL: {
      layupNear: '近筐', midShot: '中投', long2Shot: '长两分', threePt: '三分', postUp: '背打',
      crossoverDrive: '变向突破', burstDrive: '爆发突破', pickDrive: '挡拆突破',
      defBurstDrive: '防突破', defPostUp: '防背打', defShoot: '防投射', defThree: '防三分', defHelp: '协防',
      dribbleOrg: '运球组织', passOrg: '传球', driveKickOrg: '突破分球',
      screenQuality: '掩护质量', pickRun: '挡拆跑动', offBallCut: '无球切入',
      rebound: '篮板', steal: '抢断'
    },
    // 默认区间：新球员无 attr20 时给 [55,65]，±5 抖动体现野球手感
    ATTR20_DEFAULT: [55, 65],
    // 体能上限默认（原文档 staminaMax 字段；业余体能 0..100）
    STAMINA_MAX_DEFAULT: 75,
    // 技能包多技能叠加上限保护（原文档 L544「多技能叠加设置上限保护」）：Σ bonusRate 经此对称截断 [−cap, cap]
    SKILL_BONUS_CAP: 0.45,
    // 羁绊多组叠加每类上下限保护（原文档 L542「多组羁绊设置上下限保护」）：四类(shoot/pass/defense/screen)各自累加后 clamp 到 [−cap, cap]
    BOND_BONUS_CAP: 0.30,

    // ========================= 怒气系统（P2-6，原文档 L87-93 / L537-540）=========================
    // 取值 0-100；档位：0-30 平静｜31-60 火气上来(进攻+8%，负面概率小幅上升)｜61-100 暴怒(进攻+18%，犯规/受伤/争吵大幅提高)
    RAGE_MAX: 100,
    RAGE_TIER_HEATED: 31,          // 火气上来下界
    RAGE_TIER_FURIOUS: 61,         // 暴怒下界
    RAGE_OFF_MUL: { calm: 1.00, heated: 1.08, furious: 1.18 },   // 进攻能力倍率（仅进攻族动作）
    RAGE_NEG_MUL: { calm: 1.00, heated: 1.15, furious: 1.60 },   // 负面事件概率倍率（供 P2-8 受伤 / P2-9 事件池）
    // 衰减（原文档：每回合自然衰减；进球加速衰减；下场替补快速回落）
    // ⚠ 标定原则：自然衰减是**缓慢**回落，必须显著小于人均每回合怒气收益，否则档位形同虚设。
    //   P2-6 首版取 1.5/回合 + 进球全队 -6，实测 21 分局峰值仅 17，永远够不到「火气上来」(31)；
    //   现降为 0.5/回合、进球衰减只作用于**得分者本人**（情绪释放），并同步提高来源权重。
    RAGE_DECAY_PER_POSSESSION: 0.5,
    RAGE_DECAY_ON_SCORE: 5,        // 得分者本人回落（非全队）
    RAGE_BENCH_DECAY: 3,           // 替补席每回合快速回落（仍显著快于场上）
    // 来源（原文档：被强硬防守限制、被犯规、队友被犯规）
    RAGE_GAIN: {
      blocked: 18,         // 被盖帽（强硬防守被限制，最强触发）
      stolen: 14,          // 被抢断
      contestedMiss: 6,    // 被针对性站位限制下打铁
      fouled: 20,          // 被犯规（P2-9 事件池接入）
      teammateFouled: 8,   // 队友被犯规（P2-9）
      argue: 15            // 卷入争吵（P2-9）
    },
    // 性格标签修正（原文档 L76-77：hotHead 怒气更易上涨；calmMind 涨得慢、衰减更快）
    RAGE_TAG_GAIN_MUL: { hotHead: 1.5, calmMind: 0.6 },
    RAGE_TAG_DECAY_MUL: { hotHead: 0.8, calmMind: 1.6 },
    // 跨局承接（原文档 L93：BO 小局间不完全清零；接波排队大幅回落）
    RAGE_CARRY_BO: 0.5,
    RAGE_CARRY_QUEUE: 0.25,

    // ========================= 性格系统（P2-7，规则真源 design/spec/personality-p2-7.md §5.8）=========================
    // ⚠ 数值同步义务：以下系数须在 design/spec/balance.md 登记为数值真源条目（**待同步**）。
    // 公理：性格改变分布的**形状**，不改变分布的**期望**。σ=0（中性 0.5）时所有公式恒等退化为 P2-6 行为。
    //   σ_vol = 2*volatility − 1 ∈[−1,+1]（+1=神经刀）  σ_soc = 2*social − 1 ∈[−1,+1]（+1=独狼）
    PERSONA_DEFAULT: 0.5,               // 两轴中性默认（锁死）
    // —— volatility 轴：机制 A 区间半宽缩放（能力链 step3′）——
    PERSONA_VAR_K: 0.60,                // 边界 [0.40,0.90]；上界硬边界保证 k_v ≥ 0.10，防 steady 区间塌成一点
    PERSONA_VAR_SCALE_MIN: 0.10,        // k_v 防御性下界（§3.7 ctx.varScale 推荐域 [0.10,1.90]）
    PERSONA_VAR_SCALE_MAX: 1.90,
    // —— volatility 轴：机制 B 爆发/拉胯事件（能力链 step7，加性，零均值）——
    PERSONA_EVENT_P: 0.22,              // 边界 [0.10,0.35]；volatility=1.0 时每「采样回合」事件概率
    PERSONA_EVENT_BURST_SHARE: 0.5,     // **锁死 0.5**：偏离即破坏零均值公理，不开放调参
    PERSONA_EVENT_MIN: 6,               // 属性点，边界 [4,8]
    PERSONA_EVENT_MAX: 14,              // 属性点，边界 [10,18]，硬上限 18
    PERSONA_EVENT_FLOOR: 0,             // **恒 0**：volatility ≤ 0.5 事件概率精确为 0（可证明的恒等式，非统计近似）
    // —— social 轴：S1/S2 使用率与自持率（引擎 pickShooter 权重乘子）——
    PERSONA_USAGE_K: 0.35,              // 边界 [0.20,0.50]；独狼 ×1.35 / 绿叶 ×0.65
    PERSONA_HOLD_K: 0.30,               // 边界 [0.15,0.40]；独狼持球时再 ×1.30（自持不传 → PASS 事件率下降）
    PERSONA_USAGE_CAP: 0.55,            // 边界 [0.40,0.70]；总乘子对称截断到 [1/1.55, 1.55]
    // —— social 轴：S3 出手类型子分布（40-tactics.pickShot 族内二次拆分）——
    PERSONA_ISO_K: 0.12,                // 边界 [0.06,0.20]；driveShare 偏移（独狼更多 post 背身单打）
    PERSONA_PULLUP_K: 0.10,             // 边界 [0.05,0.20]；outsideShare 偏移（独狼更多干拔三分）
    PERSONA_DRIVE_SHARE_MIN: 0.45, PERSONA_DRIVE_SHARE_MAX: 0.90,
    PERSONA_OUTSIDE_SHARE_MIN: 0.45, PERSONA_OUTSIDE_SHARE_MAX: 0.85,
    // ⭐ PERSONA_PD_K 恒 0 且**不开放调参**：pd（内外线比例）是自适应防守反馈环的唯一控制变量，
    //    逐球员偏移会污染 gs._recent 内线标记 → 站位误判 → 蒙卡定稿基线漂移（规格 §4.5）。由断言 C9 守护。
    PERSONA_PD_K: 0,
    PERSONA_RAGE_COUPLING: 0,           // **恒 0**：性格不耦合怒气（规格 §3.5 明确否决旧 GDD 的 volatile 特质）
    // —— 工程：独立随机流盐值。gs._randPersona = rng(hash(seed) ^ SALT)，保证 gs._rand 抽样计数中立 ——
    PERSONA_RNG_SALT: 0x50524E,
    // 原型分档（展示层派生，引擎不读标签只读标量；archetypeOf 即时计算，不落盘）
    PERSONA_ARCHETYPE_HI: 0.70,
    PERSONA_ARCHETYPE_MID_HI: 0.55,
    PERSONA_ARCHETYPE_MID_LO: 0.45,
    PERSONA_ARCHETYPE_LO: 0.30,

    // 21区间 → 5维 聚合映射（fold20to5 用）。组织/战术类无5维对应 → null（信息损失，派生视图忽略）
    ATTR20_TO_5: {
      layupNear: 'shooting', midShot: 'shooting', long2Shot: 'shooting', threePt: 'shooting',
      postUp: 'driving', crossoverDrive: 'driving', burstDrive: 'driving', pickDrive: 'driving',
      defBurstDrive: 'defense', defPostUp: 'defense', defShoot: 'defense', defThree: 'defense', defHelp: 'defense', steal: 'defense',
      rebound: 'rebounding',
      dribbleOrg: null, passOrg: null, driveKickOrg: null, screenQuality: null, pickRun: null, offBallCut: null
    },
    // 反向：5维 → 21区间展开（迁移用）。组织/战术类由迁移器给默认区间。
    FIVE_TO_ATTR20: {
      shooting: ['layupNear', 'midShot', 'long2Shot', 'threePt'],
      driving: ['postUp', 'crossoverDrive', 'burstDrive', 'pickDrive'],
      defense: ['defBurstDrive', 'defPostUp', 'defShoot', 'defThree', 'defHelp', 'steal'],
      rebounding: ['rebound']
    },

    // 综合评分统一权重（无位置）。PROVISIONAL，待 balance v2 确认（契约 §4.2）
    OVR_WEIGHTS: {
      shooting: 0.25,
      driving: 0.25,
      defense: 0.22,
      rebounding: 0.16,
      stamina: 0.12
    },
    OVR_MIN: 1,
    OVR_MAX: 99,

    // 球风标签判定（契约 §4.3）
    STYLE_TAGS: { SHOOTER: '射手', SLASHER: '突破手', LOCK: '锁匠', GLASS: '篮板怪', IRON: '铁人', ALL: '全能', GRINDER: '工兵' },
    STYLE: {
      ALLROUND_OVR: 75,
      ALLROUND_SPREAD: 12,
      SPECIALIST_DEV: 8
    },

    // ========================= 机制系数（蒙特卡洛定稿，照抄 team-lead 下发）=========================
    MECH: {
      TOV_BASE: 0.16,            // 单回合失误率基准
      STREAK_PENALTY: 0.090,     // 连得方每连一分，命中率乘数再 ×(1-0.090)
      STREAK_CAP: 6,             // 连得衰减最多叠加次数（防 make-it-take-it 一波流）
      MATCH_POINT_FACTOR: 0.87,  // 赛点压力下投篮命中率乘数
      COMEBACK_BONUS: [1.06, 1.14, 1.24, 1.34], // 落后 1/2/3/≥4 分时的追赶乘数
      MAX_SECOND_CHANCE: 2,      // 同 RULES.maxSecondChance（双源一致）
      MAX_CLEAR_CHAIN: 3         // 同 RULES.maxClearChain
    },

    POINTS_PER_MADE_SHOT: 1,
    PLAYERS_PER_SIDE: 4,

    // ========================= 事件类型枚举（契约 §2.1，逐字）=========================
    EV: {
      GAME_START: 'GAME_START',
      POSSESSION_START: 'POSSESSION_START',
      POSSESSION_END: 'POSSESSION_END',
      CHECK_BALL: 'CHECK_BALL',
      MATCH_POINT: 'MATCH_POINT',
      GAME_OVER: 'GAME_OVER',
      SUB: 'SUB',
      CLEAR_BALL: 'CLEAR_BALL',
      CLEAR_STOLEN: 'CLEAR_STOLEN',
      SHOT_ATTEMPT: 'SHOT_ATTEMPT',
      SHOT_MADE: 'SHOT_MADE',
      SHOT_MISS: 'SHOT_MISS',
      ASSIST: 'ASSIST',
      TURNOVER: 'TURNOVER',
      STEAL: 'STEAL',
      BLOCK: 'BLOCK',
      FOUL: 'FOUL',
      FREE_THROW: 'FREE_THROW',
      REBOUND: 'REBOUND',
      PASS: 'PASS',
      MOVE: 'MOVE',
      INJURY: 'INJURY',
      EVENT: 'EVENT'
    },

    // ========================= 状态机枚举（契约 §3，逐字）=========================
    GAME_STATE: {
      IDLE: 'IDLE',
      READY: 'READY',
      CHECK_BALL: 'CHECK_BALL',
      OFFENSE: 'OFFENSE',
      SHOOTING: 'SHOOTING',
      REBOUND: 'REBOUND',
      CLEARING: 'CLEARING',
      GAME_OVER: 'GAME_OVER'
    },

    // ========================= 存储键（契约 §5.1）=========================
    KEYS: {
      META: 'bhb.meta',
      PLAYERS: 'bhb.players',
      AVATARS: 'bhb.avatars',
      TEAMS: 'bhb.teams',
      CAREER: 'bhb.career',
      GAMES: 'bhb.games',
      TOURNAMENTS: 'bhb.tournaments',
      SETTINGS: 'bhb.settings',
      CURRENT_GAME: 'bhb.currentGame'
    },
    QUOTA_WARN: 3.5 * 1024 * 1024,
    QUOTA_HARD: 4 * 1024 * 1024,
    RECENT_LIMIT: 30,

    // ========================= 动画速度（契约 §2.3）=========================
    ANIM: {
      SPEEDS: [0.5, 1, 2, 4],
      MAX_DRAW_CALLS: 80,
      MAX_PARTICLES: 60
    },

    // ========================= Bus 频道（契约 §2.4）=========================
    CH: {
      ANIM_SCORE: 'anim:score',
      ANIM_COMMENTARY: 'anim:commentary',
      ANIM_FX: 'anim:fx',
      ANIM_POSS_DONE: 'anim:possDone',
      ANIM_MATCH_POINT: 'anim:matchPoint',
      GAME_OVER: 'game:over',
      DATA_CHANGED: 'data:changed',
      TOAST: 'ui:toast'
    },

    // ========================= 半场坐标系（渲染坐标真源：design/spec/court-constants.md）=========================
    // ⚠ 逻辑坐标 y-up：原点 (0,0)=左底角（左边线×底线），X∈[0,15] 向右，Y∈[0,14] 向上（底线→半场线）。
    //   像素映射（固定锚点，非居中）：X(m)=OX+SCALE·m，Y(m)=OY−SCALE·m。SCALE=20，OX=0，OY=280。
    //   RIM_Y 必须 1.575，取 1.4 会让篮筐穿透篮板（见 court-constants §6）。
    COURT: {
      VW: 300, VH: 280,               // 设计画布（CSS px）＝球场真实尺寸 15m×14m ×SCALE，球场铺满整画布、无透明 apron
      SCALE: 20,                      // px/m
      OX: 0, OY: 280,                 // 逻辑(0,0)=左底角的像素锚点
      W: 15, D: 14,                   // 边线宽 / 纵深（底线→半场线）
      RIM: { x: 7.5, y: 1.575 },      // 篮筐圆心
      RIM_R: 0.225,
      R3: 6.75,                       // 三分弧半径（兼清球线）
      CNR_X: 0.9,                     // 三分底角直线距边线
      KEY_HW: 2.45, KEY_L: 5.8,       // 限制区半宽 / 深（罚球线距底线）
      BOARD_OFF: 1.2, BOARD_HW: 0.9,  // 篮板距底线 / 半宽
      FT_R: 1.8,                      // 罚球圈半径
      NC_R: 1.25,                     // 合理冲撞区半径
      C3_DY: 1.41510, C3_TH: 0.21099, // 三分弧切点参数（rad）
      CLEAR_LINE: 'three',
      CHECK_SPOT: { x: 7.5, y: 8.40 },// make-it-take-it 接球/check 点（art-spec 建议值，待 design-strategist 回填）
      // 兼容别名（原占位字段，供已有引用过渡）
      W_M: 15, H_M: 14, RIM_X_M: 7.5, RIM_Y_M: 1.575, RIM_R_M: 0.225,
      THREE_R_M: 6.75, THREE_CORNER_X_M: 0.9, PAINT_W_M: 4.9, PAINT_H_M: 5.8, NC_R_M: 1.25
    },

    // ========================= 受伤系统（P2-8）=========================
    // 规格真源：design/spec/injury-p2-8.md §7.1（常量落位）/ §10 Q9（主理人授权本文件建组）。
    // ⚠ design/spec/balance.md 全文 455 行**不含任何受伤常量**（设计层已通读确认），
    //   故受伤数值真源唯一为此处 INJURY_* 组，单点可调；设计层只给规则与调参边界。
    // 三组：存量层（乘子/下限/部位映射）· 增量层（触发率/风险系数/耐操度/严重度权重）· 工程（治愈/RNG 盐）。

    // —— 存量层：severity → 单伤能力乘子（规格 §3.1；GDD §2.6 ⑤）——
    // 调参边界：1 ∈[0.88,0.96]｜2 ∈[0.72,0.86]｜3 ∈[0.45,0.65]
    INJURY_SEV_MUL: { 1: 0.88, 2: 0.80, 3: 0.55 },   // 轻伤 0.88（调参边界下限，明显"状态下降"）；中/重保持
    // 多伤连乘下限硬护栏（规格 §3.2 / ADR §6 / GDD ⑥-1）：受伤球员永远可玩，只是变差。
    // 调参边界 [0.35, 0.50]。三条 sev3 = 0.55³ = 0.166 → 被此值兜到 0.40。
    INJURY_MUL_FLOOR: 0.40,
    // severity ≥ 此值默认 unavailable（规格 §3.6）；可被表现层 allowPlayHurt 覆盖（GDD ⑥-4）
    INJURY_UNAVAIL_SEV: 3,
    // —— 停赛场次映射（P-REQ 停赛机制，主理人 2026-08-11 拍板）——
    // severity → 强制停赛场数：轻伤 0（仅状态惩罚，不强制停）/ 中度 1 / 重度 3。
    // 停赛期间 gamesOut>0 → 系列赛 roster 强制排除（allowPlayHurt 不可绕过，q-2 决策）；
    // 单场不持久化，由 50-game-engine 读 gs._injuries 做本场临时伤退。
    INJURY_SUSPEND_GAMES: { 1: 0, 2: 1, 3: 3 },
    INJURY_SUSPEND_SEV: 2,        // 触发停赛的最低 severity（中度起停赛）
    // 耐操度 durability 默认值（规格 §6.2；GDD §2.6 ④）。值域 [0,100]。
    INJURY_DURABILITY_DEFAULT: 75,

    // —— 存量层：部位 type → 受影响动作族（规格 §3.3）——
    // 未命中的动作乘子恒为 1（「崴脚的人突破崩了，但定点投篮还在」= 可辨识度）。
    // null = 影响全部动作。⚠ 表中**未登记**的 type 亦回退「影响全部动作」（见 36-injury.affectsAction）
    //   —— 宁可全衰减，也不要漏配后静默失效。
    INJURY_TYPE_ACTIONS: {
      ankle: ['crossoverDrive', 'burstDrive', 'pickDrive', 'layupNear', 'steal', 'defBurstDrive'],
      knee: ['crossoverDrive', 'burstDrive', 'pickDrive', 'postUp', 'defPostUp', 'rebound',
        'defBurstDrive', 'defShoot', 'defThree', 'defHelp', 'steal'],
      wrist: ['midShot', 'long2Shot', 'threePt', 'layupNear', 'passOrg', 'dribbleOrg'],
      hand: ['midShot', 'long2Shot', 'threePt', 'layupNear', 'passOrg', 'dribbleOrg'],
      shoulder: ['postUp', 'midShot', 'long2Shot', 'threePt', 'rebound'],
      back: null,        // 腰背 = 整体性伤 → 全部动作
      generic: null      // 安全回退 → 全部动作
    },

    // —— 增量层：触发概率模型（规格 §4.2）——
    // pIncident = clamp(BASE_RATE × riskCoef × durabilityFactor × Rage.negativeMul, [0, CHECK_MAX])
    INJURY_BASE_RATE: 0.0022,   // 单次判定基础受伤率，调参边界 [0.0010, 0.0040]
    INJURY_CHECK_MAX: 0.02,     // 单检概率硬上限（防复合倍率爆表），调参边界 [0.015, 0.03]
    // durabilityFactor(p) = DUR_BASE + (1 − clamp(D,0,100)/100) × DUR_K
    //   D=100 铁人 → 0.60（最小风险，**不为 0**，规格 §9 R2）｜D=75 默认 → 0.85｜D=0 玻璃人 → 1.60
    INJURY_DUR_BASE: 0.60,      // 调参边界 [0.50, 0.70]
    INJURY_DUR_K: 1.00,         // 调参边界 [0.80, 1.40]

    // —— 增量层：动作风险系数 riskCoef（规格 §4.3）——
    // 键 ①C.ATTRS20 的 21 个动作名；②引擎战术层动作名（40-tactics pickShot 产出 / fatigue.actionLoad
    //   使用的 drive/post/mid/outside/putback/clear）—— 两套同尺度，回合边界钩子直接可用。
    INJURY_RISK_COEF: {
      // ① 20 区间属性动作名
      crossoverDrive: 1.40, burstDrive: 1.40, pickDrive: 1.40, postUp: 1.40,  // 强对抗 / 落地碰撞
      rebound: 1.30,                                                          // 空中争抢
      defBurstDrive: 1.15, defPostUp: 1.15, defShoot: 1.15, defThree: 1.15, defHelp: 1.15, steal: 1.15,  // 防守接触
      layupNear: 1.10,                                                        // 篮下对抗
      dribbleOrg: 0.80, passOrg: 0.80, driveKickOrg: 0.80,
      screenQuality: 0.80, pickRun: 0.80, offBallCut: 0.80,                   // 组织 / 跑动
      midShot: 0.70, long2Shot: 0.70, threePt: 0.70,                          // 定点投射，接触少
      // ② 引擎战术层动作名（族聚合值，规格 §4.3 末段：drive 族 ~1.33 / post 1.40 / shoot 族 ~0.78）
      drive: 1.33, post: 1.40, putback: 1.30, mid: 0.70, outside: 0.70, clear: 0.80
    },
    INJURY_RISK_DEFAULT: 1.00,  // 未登记动作的中性回退（不放大也不缩小）

    // —— 增量层：严重度带权随机（规格 §4.5）——
    // 与触发概率**解耦**：durability 只调概率不调 severity，避免「脆球员既更易伤又必重伤」双重惩罚。
    INJURY_SEV_W: { 1: 0.70, 2: 0.25, 3: 0.05 },

    // —— 增量层：动作 → 伤病部位（injuryCheck 产出 inc.type，规格 §5.4）——
    INJURY_TYPE_BY_ACTION: {
      crossoverDrive: 'ankle', burstDrive: 'ankle', pickDrive: 'knee', layupNear: 'ankle',
      postUp: 'shoulder', rebound: 'knee',
      defBurstDrive: 'ankle', defPostUp: 'shoulder', defShoot: 'wrist', defThree: 'wrist', defHelp: 'knee',
      steal: 'wrist', dribbleOrg: 'wrist', passOrg: 'wrist', driveKickOrg: 'wrist',
      screenQuality: 'shoulder', pickRun: 'knee', offBallCut: 'ankle',
      midShot: 'wrist', long2Shot: 'wrist', threePt: 'wrist',
      drive: 'ankle', post: 'shoulder', putback: 'knee', mid: 'wrist', outside: 'wrist', clear: 'ankle'
    },

    // —— 工程：跨场治愈速率（规格 §6.3）——
    // 比赛间 recovery += PER_GAME[severity]；recovery ≥ 1 → 痊愈，移出 injuries 并 append injuryRecord。
    // 反推场数：sev1 ≈ 3 场｜sev2 ≈ 8 场｜sev3 ≈ 17 场。
    INJURY_RECOVERY_PER_GAME: { 1: 0.34, 2: 0.13, 3: 0.06 },
    // 独立 RNG 流盐（规格 §4.6 / §7.4）：gs._randInjury = rng((seed ^ SALT) >>> 0)。
    // 与 PERSONA_RNG_SALT 同机制、不同盐 → 两条流互不串扰，且都不消耗主流 gs._rand。
    INJURY_RNG_SALT: 0x9E3779B9,

    // ========================= 随机事件池（P2-9）=========================
    // 规格真源：design/spec/event-pool-p2-9.md §6.2（常量骨架）/ §7.1 / §10 Q9（主理人授权本文件建组）。
    // ⚠ design/spec/balance.md 全文**不含任何事件常量**（设计层已通读确认），
    //   故事件数值真源唯一为此处 EVENT_* 组，单点可调；设计层只给规则与调参边界。
    // 铁律（§2 公理）：事件是「有界乘数或偏移」，永不可破 clamp；
    //   随机扰动走独立流 gs._randEvent，确定性事件走 strHash（零 RNG 消耗）。
    EVENT_BASE_RATE: 0.10,          // 单回合基础触发率（§3.2，调参边界 [0.03, 0.12]）
                                    // 2026-08-11 授权(主理人)：0.06→0.10 —— 6 分短局(≈20回合)原场均仅 1.3 次、1/3 场次 0 事件，观感"没有随机事件"；提至 0.10 后场均≈2 次、零事件局约 10%。仍在规格边界内；RNG 中立不变（只走 gs._randEvent 独立流，主流 gs._rand 抽样零影响）。
    EVENT_MAX_RATE: 0.15,           // 单回合触发硬上限（§3.2，调参边界 [0.10, 0.20]）
    EVENT_DEFAULT_DURATION: 2,      // 默认时长（回合，D5）
    EVENT_BUFF_CAP: 12,             // ctx.buff 有界 ±12（D8 / §3.5）
    EVENT_RNG_SALT: 0x5EED0001,     // 独立 RNG 流盐（§4.4 / §7.4）：gs._randEvent = rng((seed ^ SALT) >>> 0)
    EVENT_DETERM_RATE: 0.12,        // 确定性事件触发率（strHash 派生，零 RNG，§3.3 / D4）
    EVENT_DETERM_KEY: 'home',       // 确定性事件默认哈希前缀（事件可用自身 determKey 覆盖）
    EVENT_DETERM_BUCKET: 4,         // 确定性事件的回合分桶宽度（§3.3 possessionCount>>2 的可调形式）
    // 场景系数（§3.4）：常规 1.00 / 胶着(分差≤4) 1.20 / 末节(得分进度≥75%) 1.30，取 max
    EVENT_SCENARIO_COEF: { normal: 1.00, clutch: 1.20, late: 1.30 },
    EVENT_CLUTCH_GAP: 4,            // 胶着判定：分差 ≤ 此值
    EVENT_LATE_PROGRESS: 0.75,      // 末节判定：领先方得分 / targetScore ≥ 此值
    // 默认事件池（§3.1 结构 / §10 Q10 待策划拍板，先给可用默认）。
    //   effect.buff    → 加性 ctx.buff（能力点，§4.1）
    //   effect.shotMul → shotProb 乘数（optional 字段 eventShotMul，§4.2）
    //   effect.turnOff → turnoverChance 加法偏移（optional 字段 eventTurnOff，§4.2）
    EVENT_POOL: [
      { id: 'hot_hand', tag: 'luck', weight: 0.28, trigger: 'random', duration: 2, effect: { buff: +6, shotMul: 1.06, turnOff: 0 }, desc: '手感火热' },
      { id: 'cold_hand', tag: 'luck', weight: 0.20, trigger: 'random', duration: 2, effect: { buff: -6, shotMul: 1.0, turnOff: 0 }, desc: '手感冰凉' },
      { id: 'tight_whistle', tag: 'ref', weight: 0.20, trigger: 'random', duration: 2, effect: { buff: 0, shotMul: 1.0, turnOff: +0.05 }, desc: '裁判严判' },
      { id: 'slippery_floor', tag: 'env', weight: 0.16, trigger: 'random', duration: 1, effect: { buff: -4, shotMul: 1.0, turnOff: +0.02 }, desc: '地板打滑' },
      { id: 'home_boil', tag: 'home', weight: 0.16, trigger: 'deterministic', duration: 3, effect: { buff: +3, shotMul: 1.0, turnOff: 0 }, desc: '主场沸腾' }
    ],

    // ========================= 犯规系统（P2-? 街头篮球 call-your-own）=========================
    // 规则结构见 RULES.foulRule / foulKeepsPossession / foulOut（契约 §1）。
    // 本组只放「是否接入 + 触发率模型 + 独立 RNG 盐」。语义（主理人 2026-08-10 签核）：叠加风味——
    //   犯规不打断出手、不改比分球权（契合 foulKeepsPossession / freeThrows:false），仅驱动怒气
    //   （消费 RAGE_GAIN.fouled=20 / teammateFouled=8，常量已就位）。
    // 铁律：不引入新事件类型（FOUL 已在 C.EV 登记）、不碰 shotProb/turnoverChance 的 clamp；
    //       随机流走独立 gs._randFoul（salt 模式），绝不消耗主流 gs._rand（RNG 中立契约 §5.6）。
    FOUL_ENABLED: true,               // 默认开启
    // 2026-08-11 授权(主理人)：「每场至少 5 次以上犯规」（真实野球场手感）
    //   探针链：BASE 0.06→0.16→0.28 均不足（0.28 时实测 6 分场 3.63，因篮下出手 threat=NaN 被吞一半）；
    //   修复 Config/C 镜像（50-game-engine L853）后 6 分场 7.63 偏多 → 定稿 BASE 0.20 + MAX 0.45：
    //   6 分场 ≈5.5、10 分场 ≈9，全部场次≥2 次。RNG 中立不变（判定只走 gs._randFoul 独立流）。
    FOUL_BASE_CHANCE: 0.20,           // 单次出手对抗基础防守犯规率（命中/不中均判定）
    FOUL_DEF_SCALE: 0.08,             // 防守强度→犯规率次要斜率（更贴身=更高身体接触）：defRating 每偏离 50 一点 ±0.08*(d-50)/50
    FOUL_THREAT_SCALE: 0.20,          // 进攻方威胁度→犯规率主斜率（P-REQ5-A2：threat 现已含 投射+突破+连中+篮下加成）
    FOUL_DEF_GAP_SCALE: 0.22,         // 防不住差距→犯规率斜率：max(0, threat-防守能力) 越大越易犯规
    FOUL_INSIDE_BONUS: 0.10,          // 篮下强打额外威胁加成（P-REQ5-A2：突破/篮下霸主亦易被战略犯规）
    FOUL_MAX_CHANCE: 0.45,            // 单检概率硬上限（防复合放大；提至 0.45 配合高 BASE）
    FOUL_OFF_BASE: 0.030,             // 进攻犯规基础率（罕见，但不再 30 场 0 次）
    FOUL_OFF_DRIVE_W: 0.030,          // 突破时进攻犯规率附加（带球撞人多发生于突破）
    FOUL_OFF_COMP_W: 0.05,            // 球员冷静度→进攻犯规率减免（越冷静越不冒失）
    FOUL_OFF_MAX: 0.10,               // 进攻犯规单检概率上限
    FOUL_RNG_SALT: 0x464F554C         // 独立 RNG 流盐：gs._randFoul = rng((seed ^ SALT) >>> 0)（"FOUL" ASCII）
  };

  // —— P2-7 派生别名（**单一真源**：值由上面的规格常量算出，不另立数字）——
  // team-lead 下发的接线名 ↔ 设计规格名 的桥接，便于全局检索；两套名字指向同一份数值。
  C.PERSONA_BURST_PROB = C.PERSONA_EVENT_P * C.PERSONA_EVENT_BURST_SHARE;        // = 0.11 @σ_vol=1
  C.PERSONA_SLUMP_PROB = C.PERSONA_EVENT_P * (1 - C.PERSONA_EVENT_BURST_SHARE);  // = 0.11 @σ_vol=1
  C.PERSONA_BURST_MAG = [C.PERSONA_EVENT_MIN, C.PERSONA_EVENT_MAX];              // 属性点区间
  C.PERSONA_SLUMP_MAG = [C.PERSONA_EVENT_MIN, C.PERSONA_EVENT_MAX];              // 同幅反向（零均值）
  C.PERSONA_DRIVE_K = C.PERSONA_ISO_K;
  C.PERSONA_OUTSIDE_K = C.PERSONA_PULLUP_K;
  Object.freeze(C.PERSONA_BURST_MAG);
  Object.freeze(C.PERSONA_SLUMP_MAG);

  // —— P2-8 派生别名（**单一真源**：规格文中同一数值出现过两套写法，此处桥接，便于全局检索）——
  C.INJURY_UNAVAIL_SEVERITY = C.INJURY_UNAVAIL_SEV;   // §3.6 用长名 / §7.1 骨架用短名
  C.INJURY_BASE = C.INJURY_BASE_RATE;                 // §4.2 用 INJURY_BASE / §7.1 用 INJURY_BASE_RATE
  C.INJURY_SEV_W_1 = C.INJURY_SEV_W[1];               // §4.5 逐条写法
  C.INJURY_SEV_W_2 = C.INJURY_SEV_W[2];
  C.INJURY_SEV_W_3 = C.INJURY_SEV_W[3];
  Object.freeze(C.INJURY_SEV_MUL);
  Object.freeze(C.INJURY_SEV_W);
  Object.freeze(C.INJURY_RISK_COEF);
  Object.freeze(C.INJURY_TYPE_BY_ACTION);
  Object.freeze(C.INJURY_RECOVERY_PER_GAME);
  Object.keys(C.INJURY_TYPE_ACTIONS).forEach(function (k) {
    if (C.INJURY_TYPE_ACTIONS[k]) Object.freeze(C.INJURY_TYPE_ACTIONS[k]);
  });
  Object.freeze(C.INJURY_TYPE_ACTIONS);
  Object.freeze(C.INJURY_SUSPEND_GAMES);

  // —— P2-9 冻结（事件池是只读裁决表；调参改本文件而非运行时改对象）——
  Object.freeze(C.EVENT_SCENARIO_COEF);
  C.EVENT_POOL.forEach(function (e) { Object.freeze(e.effect); Object.freeze(e); });
  Object.freeze(C.EVENT_POOL);

  // 冻结：常量不可被引擎层误改（deepFreeze 见 util，但 05 不依赖 util，这里就地浅冻）
  Object.freeze(C.ATTRS);
  Object.freeze(C.TARGET_PRESETS);
  Object.freeze(C.EV);
  Object.freeze(C.GAME_STATE);
  Object.freeze(C.KEYS);
  Object.freeze(C.CH);
  Object.freeze(C.ANIM.SPEEDS);
  Object.freeze(C);

  BHB.C = C;
  BHB.register('C', [], null, C);
})(window.BHB = window.BHB || {});
