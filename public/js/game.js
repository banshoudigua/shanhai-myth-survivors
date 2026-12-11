// public/js/game.js —— 游戏页主逻辑：固定步长循环 + 60fps 渲染
//
// 分工：
//   shared/sim.js   20Hz 逻辑（P2 会原样搬到服务端）
//   js/input.js     输入 → 方向向量
//   js/render.js    Canvas 绘制
//   本文件          把三者接起来、驱动循环、把状态喂给 Vue HUD
//
// 循环结构（标准固定步长 + 插值渲染）：
//   逻辑固定 20Hz 步进，render 每帧用 alpha 在上一帧与当前帧位置之间插值，
//   这样逻辑频率与显示刷新率解耦，既省算力又没有 20Hz 的卡顿感。

(function () {
  'use strict';

  const C = window.VS.CONST;
  const SIM = window.VS.SIM;
  // 音效是纯表现层：声明放在 ui 之前（const 暂时性死区，ui 初值要读它）。
  // 库没加载时是 undefined，下面每个调用点都判空，绝不白屏。
  const SFX = window.VS.Sfx;
  const UIFX = window.VS.UiFx;
  const STORYLINES = window.VS.Storylines;
  // 二进制快照协议（P2-5）。单机模式完全不会用到它 —— 只有联机收快照时才会走。
  const PB = window.VS.PROTO_BIN;
  const createInput = window.VS.createInput;
  const createRenderer = window.VS.createRenderer;
  // 技能图鉴（public/js/skillbook.js）：把 const.js 的技能表整理成可展示条目。
  // 【为什么可以在这里直接取】skillbook.js 排在 game.js 之前，且只依赖 const.js。
  const SKILLBOOK = window.VS.SKILLBOOK;

  // 山海榜：局外成长表（shared/codex.js）与本地存档（public/js/progress.js）。
  // ★两者都由更早的 <script> 加载；缺任意一个都不会白屏 ——
  //   结算页只是不显示「灵玉 / 成就」，游戏本体照常（防的是「脚本顺序改错就整页挂」）。
  const CODEX = window.VS.CODEX;
  const PROGRESS = window.VS_PROGRESS;

  // 调试浮层开关：URL 加 ?debug=1 打开，或本地存过就保持
  const DEBUG = /[?&]debug=1/.test(location.search);

  const STEP_MS = 1000 / C.TICK_HZ;
  // 单帧最多补几步：卡顿（切标签页回来）后不追赶，避免瞬间跑掉一大段时间
  const MAX_CATCHUP_STEPS = 5;

  // ============================================================
  // 玩家档案：由大厅写入 localStorage
  // ============================================================

  function loadProfile() {
    let raw = null;
    try {
      raw = JSON.parse(localStorage.getItem('vs_profile') || 'null');
    } catch (e) {
      raw = null;
    }
    if (!raw || typeof raw !== 'object') raw = {};
    return {
      nickname: raw.nickname || '玩家',
      isGuest: raw.isGuest !== false,
      userId: raw.userId || null,
      charId: raw.charId || 'hunter'
    };
  }

  const profile = loadProfile();
  // nickname / isGuest 的最终取值放在下面「savedMatch 覆盖」之后 —— 联机时要以
  // 大厅写进 sessionStorage 的那一份为准，这里先不急着定。

  // ============================================================
  // 单机 / 联机分流
  // ============================================================
  // 进入方式：大厅候场室里房主点「开始对局」，前端会带着 ?room=XXXX 跳过来。
  // 不带这个参数就是单机（P1 的老路径，一行没改）。
  //
  // 两者的根本区别：**联机模式下本机不推进世界**。
  // 本机只做两件事：上行「我想往哪走」，下行把服务端算出来的世界画出来。
  // 所以联机模式这一页永远不调用 SIM.step()。

  const ONLINE_ROOM = /[?&]room=([A-Za-z0-9]+)/.exec(location.search);
  let roomCode = ONLINE_ROOM ? ONLINE_ROOM[1].toUpperCase() : '';

  // 观战模式：?spec=房间号。与「参战」共用同一套服务端世界与渲染，
  // 区别只在三件事：不占座位、不发操作、不画自己的 HUD。
  //
  // 【为什么用独立参数而不是复用 ?room=】两者走的是不同的上行消息
  // （room_join vs spectate）。共用一个参数就得靠 sessionStorage 里有没有
  // vs_match 去猜当前是哪种 —— 那正是「残留导致进错模式」那类 bug 的来源
  // （之前 vs_match 键名笔误踩过一次）。URL 显式写明，猜的余地就没有了。
  //
  // 【为什么观战时 roomCode 也有值】下面所有用它的地方（分享链接、返回候场室、
  // 写进 sessionStorage）逻辑都一样，不该为观战各写一份。真正的分叉只发生在
  // 「上行发哪条消息」那一步，用 SPECTATING 判就够。
  const SPEC_ROOM = /[?&]spec=([A-Za-z0-9]+)/.exec(location.search);
  const SPECTATING = !!SPEC_ROOM;

  // 联机判定（决定「本机推不推进世界」）。观战也算联机 —— 世界由服务端推进，
  // 本机一行 SIM.step() 都不该调。
  const ONLINE = !!roomCode || SPECTATING;
  // 观战时对外一律用这个房间号
  if (SPECTATING) { roomCode = SPEC_ROOM[1].toUpperCase(); }

  // 地图：?map=地图id。单机直接用；联机由**房间**决定（服务端权威），
  // URL 上的只在联机时当「本地默认值」，game_start 回来后会被覆盖。
  //
  // 【为什么不在这里校验地图是否存在】非法 id 交给 shared/maps.js 的
  // mapById 回落（它会回默认图）—— 「传了乱码」不该让页面开天窗。
  const MAP_PARAM = /[?&]map=([A-Za-z0-9_]+)/.exec(location.search);
  let mapId = MAP_PARAM ? MAP_PARAM[1] : '';

  // 山海悬赏令：只认单人自由模式（联机与剧情都在下面整份关掉）。
  // ★非法 id 在这里就洗干净，__proto__ 之类不会进 HUD 也不会进结算。
  const BOUNTY_PARAM = /[?&]bounty=([A-Za-z0-9_]+)/.exec(location.search);
  const rawBountyId = BOUNTY_PARAM ? BOUNTY_PARAM[1] : '';

  // ---------- 剧情模式（第十五轮）----------
  // ?mod=模组id&stage=关卡id，单机专用。
  // 【为什么联机时忽略这两个参数】剧情是单人体验：关卡与初始角色是绑死的，
  // 而联机的初始角色由「房间里每个人自己选」决定 —— 两套规则同时生效会
  // 出现「服务器按你的选择建人、世界却按关卡的startChar 走」的分歧。
  // 所以联机一律走 vanilla（=不传 modId 时的默认），不进剧情。
  //
  // 【为什么不在这里校验】非法 id 交给 shared/campaign.js 的
  // modById / stageById 回落（→ vanilla / 第一关），理由与 mapId 相同：
  // 「传了乱码」不该让页面开天窗。
  const MOD_PARAM = /[?&]mod=([A-Za-z0-9_]+)/.exec(location.search);
  const STAGE_PARAM = /[?&]stage=([A-Za-z0-9_]+)/.exec(location.search);
  const CAMPAIGN = window.VS.CAMPAIGN;
  const STORY = window.VS.STORY;
  // 联机强制 vanilla（理由见上）
  const modId = ONLINE ? 'vanilla' : (MOD_PARAM ? MOD_PARAM[1] : 'vanilla');
  const stageId = STAGE_PARAM ? STAGE_PARAM[1] : '';
  const isCampaign = !ONLINE && CAMPAIGN.isCampaign(modId);
  // ★剧情关时长与波次是配平过的，悬赏门槛不适配；联机也算不了（服务端不读这份存档）。
  const runBountyId = (!ONLINE && !isCampaign && CODEX && CODEX.bountyOf(rawBountyId))
    ? rawBountyId : '';
  // 本关定义（自由模式为 null）。开局就要拿到它：卷首题记、章节总数、
  // 下一关是哪一关，都在进关之前就要显示。
  let storyStage = isCampaign ? CAMPAIGN.stageById(modId, stageId) : null;
  const campaignTotal = isCampaign ? CAMPAIGN.stageCount(modId) : 0;

  // ---------- 解锁校验（★不能只在大厅的选关页做）----------
  // 选关页只管「哪张卡能点」，而玩家可以直接手输
  // /game.html?mod=myth&stage=ch6 跳进最后一关 —— 那样解锁门槛形同虚设。
  // 所以进关时必须**再校验一次**，规则来自 story-progress.js（同一份，不重复写）。
  //
  // 【为什么是「降级到当前该打的那一关」而不是「拒绝进入」】
  // 拒绝 = 白屏或者弹窗，玩家不知道发生了什么；
  // 降级 = 直接把他送进该打的那一关，界面上题记/章节号都是对的，
  // 他能立刻开始玩，也不会以为游戏坏了。
  if (storyStage && STORY) {
    if (!STORY.isUnlocked(modId, CAMPAIGN, storyStage.id)) {
      const fallbackId = STORY.currentStageId(modId, CAMPAIGN);
      console.log('[story] 关卡 ' + storyStage.id + ' 尚未解锁，降级到 ' + fallbackId);
      storyStage = CAMPAIGN.stageById(modId, fallbackId);
    }
  }
  // 校验之后才能定下「本局实际打的是哪一关」——
  // 后面 buildWorld / 卷首页 / 通关记分全部读它。
  const realStageId = storyStage ? storyStage.id : '';

  // 大厅跳转前写进 sessionStorage 的这一局底细（昵称、座位、角色、快照频率…）。
  // 拿不到也不致命，后面 room_join 时服务端会再回一份权威的。
  const savedMatch = (function () {
    try {
      return JSON.parse(sessionStorage.getItem('vs_match') || 'null') || {};
    } catch (e) {
      return {};
    }
  })();

  // 联机时「这一局我是谁」一律以大厅写进 sessionStorage 的 vs_match 为准：
  // 角色、昵称、游客标记都算。
  //
  // 【昵称为什么也必须走 sessionStorage】profile 来自 localStorage，而 localStorage
  // 是**同一个浏览器所有标签页共享**的。同一台机器开两个窗口对测时，后进大厅的那个
  // 会把 vs_profile 整个覆盖掉，于是两个页面对服务端自报同一个昵称 ——
  // 服务端日志里能直接看到相邻两条一模一样的 "昵称=X"，表现就是
  // 「两个人看起来是同一个人、头顶名牌全一样」，排查时根本分不清谁是谁。
  // sessionStorage 是每个标签页独立的，两个窗口天然互不干扰。
  if (ONLINE && savedMatch.charId) profile.charId = savedMatch.charId;
  if (ONLINE && savedMatch.nickname) profile.nickname = savedMatch.nickname;
  if (ONLINE && savedMatch.isGuest !== undefined) profile.isGuest = !!savedMatch.isGuest;

  const nickname = profile.nickname;
  const isGuest = profile.isGuest;

  // 剧情模式：读出这一关上次选的难度（每关独立，见 startMatch 的说明）
  let savedStoryDiff = '';
  if (isCampaign) {
    try {
      const bag = JSON.parse(localStorage.getItem('vs_story_diff') || '{}');
      savedStoryDiff = bag[modId + '/' + realStageId] || '';
    } catch (e) { /* 隐私模式，忽略 */ }
  }

  // ============================================================
  // 与 Vue HUD 共享的状态
  // ============================================================

  const { createApp, reactive } = Vue;

  // 「技能全学满之后自动领补给」这个开关的初值。
  // 【为什么进 localStorage 而不是世界对象】它是**本机玩家的偏好**，不是世界状态：
  //   重开一局、换个角色、甚至换房间都该记住。放世界对象里重开就丢。
  // 【为什么声明在这里（而不是跟商店代码放一起）】ui 的初始化里要用它，
  //   而 `const` 是**暂时性死区**的 —— 声明写在 ui 后面会直接抛
  //   `Cannot access 'autoSupplyOn' before initialization`，整页白屏。
  //   （踩过：第一版就放在 SHOP_ITEMS 旁边，全局崩。）
  const AUTO_SUPPLY_KEY = 'vs_autosupply';
  const autoSupplyOn = (function () {
    let raw = null;
    try {
      raw = localStorage.getItem(AUTO_SUPPLY_KEY);
    } catch (e) {
      raw = null;   // 隐私模式下读写会抛，当作没开
    }
    return raw === '1';
  })();

  // ============================================================
  // 手机上技能区默认折叠（第二十轮）
  // ============================================================
  // 【为什么】手机竖屏下技能区（10 武器 + 10 被动 + 组合技，20~23 格）实测占屏 28%、
  //   满配时更多，可视战场被压掉一大块 —— 而这个游戏是要**边跑边躲**的，
  //   战场可视面积是命门。折叠成一个角标，点一下才展开。
  //
  // ★只对触摸设备默认折叠（`pointer: coarse`）：
  //   PC 上技能区旁边就是鼠标，点哪看哪，折叠反而多一次点击。
  //   判据用 matchMedia 而不是 UA —— UA 会漏（桌面触屏、远程桌面），
  //   matchMedia 是「本机真的有触摸指针」的唯一可靠来源。
  const SLOTS_FOLD_KEY = 'vs_slotsfold';
  const slotsFoldedOn = (function () {
    // 先问「玩家自己有没有设过」——设过就照他的意思来，不跟设备默认值打架
    let raw = null;
    try {
      raw = localStorage.getItem(SLOTS_FOLD_KEY);
    } catch (e) {
      raw = null;
    }
    if (raw === '1') return true;
    if (raw === '0') return false;
    // 没设过 → 按设备：触摸设备默认折叠，鼠标设备默认展开
    const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    return coarse;
  })();

  // hud：从 sim 的 getHud() 同步过来的只读视图片段
  const hud = reactive({
    state: 'playing',
    time: 0,
    timeLeft: C.MATCH_SEC,
    // 本局时长（秒）。默认取常量（= 普通难度），开局包/HUD 会把它改成真实值。
    matchSec: C.MATCH_SEC,
    wave: 0,
    level: 1,
    exp: 0,
    expNext: C.expNext(1),
    hp: 100,
    maxHp: 100,
    kills: 0,
    gold: 0,
    dmgDealt: 0,
    mobCount: 0,
    weapons: [],
    passives: [],
    // 组合技。必须在这里给默认空数组：模板上写的是 hud.combos.length，
    // 少这个初始值会在第一帧 HUD 到达之前抛「Cannot read properties of undefined」，
    // 而那时 v-cloak 已经摘掉，症状是「界面闪一下就白屏」，很难联想到是缺字段。
    combos: [],
    choices: [],
    charName: '',
    // 关卡区域名（「荒村墓园」等）。同样是模板要读的字段，必须给默认值。
    stageName: '',
    // 地图名（「钟楼广场」等）。整局不变，只在建好世界时写一次。
    mapName: '',
    // 阵亡后的复活倒计时（秒）与本次已倒下次数。
    // 只由服务端 HUD 提供（联机）；单机恒为 0，界面不会显示倒计时层。
    reviveLeft: 0,
    deaths: 0,
    boss: null,
    // 本局难度（id 用于配色、名称用于显示）。单机路径下由本地世界的 getHud 提供，
    // 那就是「普通」—— 单机没有难度选择。
    diffId: '',
    diffName: '',
    // ---------- 剧情模式（第十五轮）----------
    // ★这些默认值必须存在：模板直接读 hud.campaign 等字段，
    //   缺字段不会报错，只是「那一块不显示/显示空」—— 很难定位。
    campaign: false,
    stageNo: 0,
    stageName: '',
    epigraph: '',
    coda: '',
    bossName: '',
    stageWaveTotal: 0,
    ended: false,
    timeout: false,

    // ---------- 金币商店（可花余额）----------
    // ★与 hud.gold 严格区分：gold 是「这一局一共赚了多少」（结算用），
    //   shopGold 是「现在还能花多少」。混成一个数字会让玩家看着余额莫名减少。
    shopGold: 0,
    buffStacks: 0,
    // 角色详细数据。默认给一份全 0 的 —— 少这个初始值会在第一帧 HUD 到达之前
    // 抛「Cannot read properties of undefined」，症状是界面闪一下就白屏。
    detail: {
      maxHp: 0, armor: 0, speed: 0, dmgMul: 1, cdMul: 1, rangeMul: 1,
      pickupMul: 1, expMul: 1, goldMul: 1, crit: 0, exec: 0,
      regen: 0, killHeal: 0, thorns: 0
    }
  });

  // ui：界面自身状态
  const ui = reactive({
    // 联机模式下跳过角色选择（角色在候场室里就定好了），直接停在「连接中」
    screen: ONLINE ? 'connecting' : 'select',
    // 观战状态放在这里（ui 是 reactive 的），理由见 net 处的注释
    spectating: false,
    followSlot: -1,
    // ★剧情模式**不预选角色**：默认走关卡推荐的那个（stage.startChar）。
    // 【为什么不能沿用 profile.charId】它是「上次单人游戏选的角色」，跨模式共享。
    //   留着它会出现两个问题：
    //   ① 卷首页一进来就高亮「刑天」并写「已换用」，而玩家根本没选过 —— 撒谎
    //   ② 开局建出来的是刑天，而关卡推荐是行者（第一关教学靠贴身高频）
    //   所以剧情模式下这个字段只表示「玩家**主动**换成了谁」，空 = 用关卡默认。
    charId: isCampaign ? '' : profile.charId,
    tick: 0,
    fps: 0,
    drawn: 0,
    total: 0,
    pendingLevels: 0,
    // 战况记录（右下角常驻面板）。
    // ★以前这里叫 toasts：每条 2.4 秒后 setTimeout 删掉 —— 玩家反馈「文字一会就不见了，
    //   没法知道之前具体发生了什么」。现在改成**本局历史**：只进不删，最多留 80 条
    //   （超出丢最旧的，防止长时间局把内存与 DOM 撑爆），每条带局内时间戳。
    //   面板可折叠，折叠态仍显示最新一条的入口，不会「静默消失」。
    logs: [],
    logOpen: true,
    surviveText: '0秒',

    // ---------------- 联机状态（P2-4） ----------------
    online: ONLINE,
    roomCode: roomCode,
    netSlot: -1,            // 服务端分配的座位号
    netPlayers: [],         // 这一局的名单（含自己）
    netSnaps: 0,            // 收到的快照帧数
    netKb: 0,               // 收到的快照累计体积（KB），肉眼判断链路有没有在跑
    netPing: 0,             // 上行序号回显延迟（服务端目前不回，留作占位）
    netErr: '',             // 加入失败的原因
    // 正在自动重连（顶栏浮一条提示，别让玩家对着一动不动的画面猜发生了什么）
    netReconnecting: false,
    netRetry: 0,
    // 扫码邀请弹层
    shareOpen: false,
    shareUrl: '',
    shareCode: '',
    shareQrFail: false,
    // 技能图鉴抽屉。helpTab 是当前看的分类（weapon/passive/evo/combo）。
    // 【为什么图鉴不占用 screen】screen 那一套（playing/paused/menu/levelup/result）
    // 决定的是「世界推不推进」与「用哪种面板」；图鉴两者都不该管 ——
    // 尤其联机下它必须与「世界仍在推进」并存，所以只能做成正交的一个布尔开关。
    helpOpen: false,
    helpTab: 'weapon',
    // 剧情：顶部节拍横条当前显示的那一句（空 = 不显示）。
    // ★用 ui 而不是 hud：它与玩家状态无关，纯粹是界面层的一次性提示，
    // 放 hud 里会被 HUD 的签名去抖逻辑当成「每帧在变」而反复重渲染。
    storyLine: '',
    // 游戏倍速（只在单机生效）：1 / 2 / 4。
    // 【为什么放 ui】它是**玩家的选择**（输入），不是世界状态；而且它要进模板
    // （按钮显示 ×2 / ×4），放 ui 才是响应式的正确位置。
    // 联机恒为 1：世界由服务端推进，客户端加速既没意义也不公平。
    speed: 1,
    // 本局带的悬赏令 id（第 116 轮）。空 = 没有悬赏，模板整块不显示。
    // ★放 ui 而不是 hud：它是开局就定下的玩家选择，不参与每帧 HUD 同步。
    bountyId: runBountyId,
    // 技能音效开关。初值直接读音效层（它在脚本加载时就读了 localStorage），
    // 别在这里再读一次存储 —— 两处默认值不一致会出现「按钮显示开、实际静音」。
    sfxOn: SFX ? SFX.enabled : false,
    // 剧情回顾（Ink 运行时逐句读本章题记）。默认收起，别把卷首页面板撑高。
    recapOpen: false,
    recapReady: false,
    // 本局难度（剧情卷首页可改）。空 = 交给 sim 回落「普通」。
    // 【为什么是 ui 而不是 hud】hud.diffId 是**服务端/世界告诉我们的结果**
    // （联机时由房间决定），而这个是**玩家的选择**（输入）。
    // 两者混在一个字段里就会出现「选了难度、HUD 又把它覆盖回去」的死循环。
    diffId: savedStoryDiff || '',
    // 商店买不了时的原因（「还差 25 金币」/「已叠到上限」）。
    // 界面要能说出原因，否则玩家只看到按钮变灰，不知道下一步该干什么。
    shopMsg: '',
    // 两段式商品（血脉契约 / 置换契约）的选择器状态。
    //   open    选择器开着没有
    //   itemId  正在买哪件商品（价格、模式都从它查）
    //   mode    'new'（买一件新的）| 'swap'（遗忘一件 + 换上一件）
    //   drop    置换：要遗忘的那件 id
    //   pick    要习得/换上的那件 id
    // 【为什么是 ui 而不是散落的几个字段】它们必须一起变（开/关时整体重置），
    //   拆成四个布尔/字符串很容易出现「选择器关了但上次选的还在」的残留。
    pick: { open: false, itemId: '', mode: '', drop: '', pick: '' },
    // 技能说明卡：slotInfo = 正在看的那一件（对象，null = 没在看）；
    // mySkillsOpen = 「我的技能」列表开着没有（触屏点整块技能区时走这条）。
    // 【为什么不在模板里按下标/带参取】Vue 3 模板里带参调用 computed 会直接抛
    //   「xxx is not a function」→ 渲染中断、整页白屏（项目踩过）。所以点的那一刻
    //   就算好一个对象塞进 ui，模板只做取值。
    slotInfo: null,
    mySkillsOpen: false,
    // 技能全学满后，升级自动领补给（面板不再弹）。
    autoSupply: autoSupplyOn,
    // 手机上技能区是否折叠（第二十轮）。折叠时只留一个角标，
    // 点角标展开；PC 默认 false（不折叠）。
    slotsFolded: slotsFoldedOn,
    // 结算里的全队战绩（服务端 game_over 带上来的每个人各自的数字）
    resultList: [],
    // 本局结算的「回顾」：伤害构成 / 获得的灵玉 / 新解锁的成就。
    // ready=false 表示还没结算（同一局只入账一次，见 settleRun）。
    // 【为什么放 ui】它是界面数据，不进世界、不进快照；联机时永远是 ready:false。
    runExtra: { ready: false, jade: 0, newAch: [], dmgList: [], total: 0, daily: null, weekly: null, season: null, streak: null, bestiary: null, comeback: null, duel: null, bounty: null },
    // 赤月天象（第三十九轮）：全屏暗红天幕的开关与剩余秒数。
    // 【为什么放 ui 而不是 hud】天幕是**纯表现**（一个不需要参与任何判定的 class），
    // 而 hud 那边是按字段白名单同步的：多一个每帧变的数字就要多一条签名比对。
    // 这里只在下发的 moon 值翻转时才写响应式（见 applyHud），代价一样低。
    moonOn: false,
    moonLeft: 0
  });

  // 商店条目表：整局不变，从 const.js 现算（不手写清单 —— 与技能图鉴同一个原则）
  const SHOP_ITEMS = (window.VS.CONST.SHOP && window.VS.CONST.SHOP.items) || [];

  // 按 id 取商品（选择器要用它的价格与名字）。
  function itemOf(id) {
    for (let i = 0; i < SHOP_ITEMS.length; i++) {
      if (SHOP_ITEMS[i].id === id) return SHOP_ITEMS[i];
    }
    return null;
  }

  // 契约选择器的清单。
  //   owned = true  → 只列**已拥有**的（置换契约里「要遗忘的那件」）
  //   owned = false → 只列**未拥有**的（要习得 / 要换上的那件）
  // 【数据全部来自 const.js 的武器/被动表】新增一件武器，选择器自动多一项，
  //   不存在「加了技能但忘了加进商店清单」这种只能靠人记的同步。
  function buildPickList(owned) {
    const out = [];
    const push = function (def, kind) {
      const lv = lvOf(def.id);
      if ((lv > 0) !== owned) return;
      // 原武器已经进化掉的那些：p.weapons 里存的是进化形态的 id，
      // 原武器按 id 查不到 —— 但它也**不能再买一次**（会出现「血鞭 ＋ 铁鞭」并存）。
      // 直接不列出来，免得给玩家一个点了必然被拒的选项。
      const evo = kind === 'weapon' ? C.EVO_BY_WEAPON[def.id] : null;
      if (!owned && evo && lvOf(evo.id)) return;
      out.push({
        id: def.id,
        name: def.name,
        lv: lv,
        cat: kind,
        catName: kind === 'weapon' ? '武器' : '被动'
      });
    };
    for (let i = 0; i < C.WEAPONS.length; i++) push(C.WEAPONS[i], 'weapon');
    for (let i = 0; i < C.PASSIVES.length; i++) push(C.PASSIVES[i], 'passive');
    return out;
  }

  // 图鉴的静态条目表：整局不变，页面初始化时算一次。
  // 【为什么放外面而不是 computed】它是常量，没有任何响应式依赖；
  // 放进 computed 只会让人误以为它会随对局变化（它不会）。
  // markOwned 才是每次「持有情况变了」要重算的那一步，放在 computed 里。
  const helpBase = SKILLBOOK ? SKILLBOOK.build() : [];

  // 说明卡的查找表：id → skillbook 条目。
  // 【为什么不自己维护一份】54 条说明全部由 skillbook.js 从 const.js 现算，
  // 这里只建一张索引。新增一件武器，说明卡与图鉴同时多一条，不存在两边不一致。
  // ★构建必须放在 `helpBase` 之后：`const` 有暂时性死区，写前面会抛
  //   `Cannot access 'helpBase' before initialization`（踩过，整页白屏）。
  const helpById = {};
  for (let i = 0; i < helpBase.length; i++) {
    const grp = helpBase[i];
    for (let j = 0; j < grp.items.length; j++) helpById[grp.items[j].id] = grp.items[j];
  }
  const CAT_LABEL = { weapon: '武器', passive: '被动', evo: '进化', combo: '组合技' };

  // ============================================================
  // 联机：网络与「快照 → 世界」的搬运
  // ============================================================
  //
  // 为什么能不跑 sim 就把画面画出来：服务端快照的字段白名单
  // （server/game/match.js 的 F_MOB / F_PROJ / F_ZONE …）就是照着 sim 实体的
  // 字段名定的，而 render.js 读的正是这些名字 —— 所以快照可以直接拼成一个
  // 「世界形状」的对象喂给渲染器，两边不需要任何翻译层。
  //
  // 已知不足（留给 P2-4 的后续）：只做快照插值，没有本地预测回滚，
  // 高延迟下自己会有轻微「橡皮筋」感。局域网 RTT 只有 0.6ms，先不折腾。

  const net = {
    ws: null,
    selfSlot: -1,
    players: [],
    snap: null,           // 最近一帧世界快照（二进制帧解码后的普通对象）
    prevSnap: null,       // 上一帧快照：二进制协议靠它重建被省掉的 px/py
    snapAt: 0,            // 收到它的本地时刻（插值用）
    snapInterval: 1000 / (savedMatch.snapshotHz || 20),
    lastSendAt: 0,
    seq: 0,
    snapBytes: 0,
    snapCount: 0,         // 累计收到多少帧快照（HUD 显示 + 自动化断言都读它）
    binFrames: 0,         // 其中二进制帧的帧数
    binFail: 0,           // 解码失败的帧数（正常恒为 0；非 0 说明两端协议版本不一致）
    state: 'connecting',  // connecting / playing / ended / failed
    error: '',

    // ---------------- 重连（P2-7） ----------------
    // 这些字段的存在本身就说明了一件事：**对局页原来完全没有重连**。
    // 大厅页有（lobby.js），对局页没有 —— 于是服务一重启（比如发布新版），
    // 正在打的人只会看到一句「与服务器的连接断开了」，然后永远卡在那里，
    // 必须手动刷新。现在补齐，重连成功后自动申请回到原来这一局。
    retry: 0,             // 已重试次数（界面显示「第 N 次」）
    reconnecting: false,  // 正在自动重连中（界面据此浮出提示条）
    welcomed: false,      // 本次连接是否已完成 hello 握手
    lastPongAt: 0,        // 最近一次收到 pong 的时刻（心跳自检用）
    pingMs: 0,            // 上行往返延迟
    handshakeTimer: null,
    pingTimer: null,
    reconnectTimer: null
  };
  // 【这个对象不是 reactive，所以里面不能放任何要进模板的东西】
  // Vue 只对 reactive 对象做依赖收集；computed 读这里面的字段会**缓存住第一次的值**、
  // 永远不重算，模板也不会重渲染 —— 表现是「调试句柄里读得到正确值，界面却纹丝不动」。
  // 本轮做观战时就踩了这一脚（spectating / followSlot 一开始在 net 里，
  // 数据层全对、界面一点不变）。凡是要显示的，一律放 ui / hud。

  // 联机世界对象**只建一次**（对象本身复用），之后每帧原地改字段；
  // 地形字段（map/obstacles）随 world 走，见下面 ensureOnlineWorld。
  // 【千万不能每帧新建】render.js 用 `R._world !== w` 判断要不要重建地面纹理，
  // 而重建一次要几十到上百毫秒 —— 每帧新建等于每帧重建，画面直接卡死。
  // ★注意：联机下 `R._world` 是 world，而每帧传进去的 `w` 是这个壳，
  //   所以那个判断**在联机下每帧都成立** —— 真正兜住性能的是 buildGround
  //   内部按 mapId 的缓存（见 render.js）。也正因为如此，壳里**必须挂 map**：
  //   否则 mapId 变空 → 缓存判不中 → 真的重建 → 而 R.map 是 null → 地面纹理被清成 null。
  let onlineWorld = null;
  // 上一版 onlineWorld 挂的「地形来源」是哪个 world。
  // 用它当版本号：收到 game_start 时 world 会按房间地图重建，地形必须跟着换。
  let onlineWorldSrc = null;
  const EMPTY_LIST = [];
  // 上一帧的参战人数，只用于「人数变化时打印一次调试信息」，不参与任何逻辑
  let lastPlayersLen = -1;
  // 补 def 用的兜底：MOB_MAP 里查不到 defId 时（正常不会发生）至少别崩。
  const EMPTY_MOB_DEFS = {};
  const FALLBACK_MOB_DEF = { r: 12, tier: 1 };

  // 把「已学的槽位列表」补成**定长列表**，空位用 null 占位。
  //
  // 【为什么要补】武器与被动各有固定格数上限（const.js 的 SLOTS，现为 10 + 10），
  //   但界面原来只画已学的 ——
  //   玩家想知道「还能学几个」只能自己数，也看不出上限到底是多少。
  //   补成定长之后，空位能画成淡色空槽，一眼看到还剩几个位置。
  // ★必须返回**列表**给模板 v-for，不能在模板里写 `hud.weapons[i-1]` 这种按下标取值 ——
  //   项目踩过「模板里做复杂取值 → 渲染中断、整页白屏」的坑（连调试句柄都挂不上）。
  // ★返回新数组是有意的：它是 computed 的结果，靠 hud.weapons 的**引用变化**触发重算；
  //   而 hud.weapons 本身是在 applyHud 里按签名去抖后才赋值的，所以不会每帧重算。
  function padSlots(list, max) {
    const out = [];
    const src = list || EMPTY_LIST;
    for (let i = 0; i < max; i++) out.push(src[i] || null);
    return out;
  }

  function ensureOnlineWorld() {
    // ★★这里曾经漏挂地形（obstacles），是「联机时撞到看不见的障碍物」的真凶。
    //
    // 【为什么单机没有、只有联机有】
    //   单机渲染直接传的是 world 本身，它有 obstacles；
    //   联机渲染传的是本函数拼出来的这个「壳」——快照只带动态实体
    //   （怪/弹/拾取/玩家），**地形从来不在快照里**：它是「按 mapId 两端各算一次」
    //   的纯函数结果，只发一个地图 id。
    //   壳里没有 obstacles → drawObstacles 读到 undefined 直接 return
    //   → **整张图的障碍一个都不画**，而服务端碰撞照用真障碍
    //   → 玩家撞到「看不见的东西」。
    //
    // 【为什么用 world 的引用当版本号，而不是「建过就一直复用」】
    //   收到 game_start 时 world 会按房间地图重建（换图），那时障碍必须跟着换；
    //   写死「只建一次」的话，换图后会把旧图的障碍继续画在新图上 ——
    //   与 buildGround 的纹理缓存是同一个坑（那边已经用 mapId 做版本号了）。
    const src = world;
    if (onlineWorld && onlineWorldSrc === src) return onlineWorld;
    if (!onlineWorld) {
      onlineWorld = {
        // 渲染层会读、但快照里不带（或这一版用不到）的字段，给安全默认值
        state: 'playing',
        pauseAllOnLevelUp: false,
        spawnRadius: 1200,
        events: EMPTY_LIST,
        stats: null,
        player: null,
        self: null
      };
    }
    onlineWorldSrc = src;
    // 地形：map 是这局的战场定义，obstacles 是真正要画（也是服务端真正碰撞）的障碍。
    // 两者都从 world 借引用，不复制 —— 渲染层只读，且这样换图后自动跟着变。
    onlineWorld.map = src ? src.map : null;
    onlineWorld.obstacles = (src && src.obstacles) || EMPTY_LIST;
    // 只在地形真的换过时打一行（不是每帧）：联机排查「看不见的障碍」时，
    // 有这行就能立刻分清是「数据没挂上」还是「挂了没画出来」。
    console.log('[net] 联机地形已挂上：地图=' + (onlineWorld.map ? onlineWorld.map.id : '无') +
      ' 障碍=' + onlineWorld.obstacles.length + ' 个');
    return onlineWorld;
  }

  // 把一帧快照搬进复用的世界对象
  function applySnap(snap) {
    const w = ensureOnlineWorld();
    const list = snap.players || EMPTY_LIST;

    // 镜头跟的是「我自己」。players 是全发不裁剪的（队友永远看得见），一定找得到。
    // 顺带把渲染器要的 attrs 补上：快照为了省包体，把 attrs 整包拍平成顶层一个
    // pickupRadius（见 match.js 的 packPlayers 注释），而 render.js 画拾取范围圈
    // 时读的是 p.attrs.pickupRadius。这里还原成渲染器认的形状，顺便把队友也补上
    // —— 以后要画队友就不用再改这里了。
    // 队友昵称：快照里**刻意不带**（见 server/game/match.js 的 packPlayers —— 中文
    // 昵称每帧发一遍，4 人 20Hz 就是 0.6 KB/s 白烧带宽），名单只在开局那包
    // game_start 全量给过一次，存在 net.players。这里按 slot 关联回快照对象，
    // 渲染层画队友头顶名牌时直接读 p.name。
    // 用双层小循环而不是建 slot->name 映射表：一局最多 4 人、最多 16 次比较，
    // 换来「每帧零对象分配」，比建表划算。
    const roster = net.players || EMPTY_LIST;
    let me = null;
    for (let i = 0; i < list.length; i++) {
      const pl = list[i];
      pl.attrs = { pickupRadius: pl.pickupRadius || 0 };
      pl.name = '';
      pl.avatar = '';
      for (let j = 0; j < roster.length; j++) {
        if (roster[j].slot === pl.slot) {
          pl.name = roster[j].name || '';
          pl.avatar = roster[j].avatar || '';   // 队友头顶名牌要画它
          break;
        }
      }
      if (pl.slot === net.selfSlot) me = pl;
    }
    // 观战者：selfSlot 是 -1（他不占座位），所以「我自己」不存在 ——
    // 这时要找的是「我在跟的那个人」。
    // 【为什么不能靠上面的兜底】list[0] 是座位 0，通常也是房主。观战者切到别人
    // 视角后镜头还钉在房主身上，那这个功能等于没做。所以这里按 followSlot 找。
    if (ui.spectating) {
      me = null;
      const fs = ui.followSlot;
      for (let i = 0; i < list.length; i++) {
        if (list[i].slot === fs) { me = list[i]; break; }
      }
      if (!me) me = list[0] || null;   // 跟随目标不在（刚倒下/刚走）→ 先退回第一个
    }
    if (!me) me = list[0] || null;

    // 调试：参战人数有变化时喊一声。排查「看不到队友」时，靠这行先分清是
    // 「服务端根本没发够人（数据问题）」还是「发了但没画出来（渲染问题）」。
    if (list.length !== lastPlayersLen) {
      lastPlayersLen = list.length;
      const brief = [];
      for (let i = 0; i < list.length; i++) {
        brief.push('#' + list[i].slot + (list[i].name ? '(' + list[i].name + ')' : ''));
      }
      console.log('[net] 本帧玩家 ' + list.length + ' 人: ' + brief.join(' ') +
        '｜我是 #' + net.selfSlot);
    }

    w.tick = snap.tick;
    w.time = snap.time;
    w.wave = snap.wave;
    w.won = !!snap.won;
    w.aliveMobCount = snap.aliveMobCount;
    w.players = list;
    w.player = me;                // render.js 用它当镜头中心
    w.self = me;
    w.mobs = snap.mobs || EMPTY_LIST;
    w.projectiles = snap.projs || EMPTY_LIST;
    w.zones = snap.zones || EMPTY_LIST;
    w.strikes = snap.strikes || EMPTY_LIST;
    w.orbits = snap.orbits || EMPTY_LIST;
    w.pickups = snap.pickups || EMPTY_LIST;
    w.effects = snap.fx || EMPTY_LIST;
    w.enemyShots = snap.shots || EMPTY_LIST;

    // 【快照 → 世界形状】的唯一一处「翻译」：怪。
    // 服务端快照里的怪是**扁平字段**（server/game/match.js 的 F_MOB 白名单：
    // id/defId/x/y/px/py/hp/r/alive…），而 render.js 画怪时读的是 m.def.r
    // 与 m.def.tier（它一直跑的是单机那套 sim 实体形状，实体身上挂着 def 引用）。
    // 所以这里按 defId 从 CONST.MOB_MAP 把 def 引用补回去。
    // 注意两点：① MOB_MAP 里是共享对象，原地挂引用、零分配；
    //          ② 是「原地挂在快照对象上」，不是新建对象 —— 快照对象本来就每帧
    //             是新的（JSON 解析出来的），render.js 只对「世界对象」做引用比较。
    const mobs = w.mobs;
    const mobDefs = (C && C.MOB_MAP) || EMPTY_MOB_DEFS;
    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      if (!m.def) m.def = mobDefs[m.defId] || FALLBACK_MOB_DEF;
    }
    return w;
  }

  function sendNet(obj) {
    if (net.ws && net.ws.readyState === 1) {
      net.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  // ============================================================
  // 联机：连接与自动重连
  // ============================================================
  //
  // 【为什么光有 onclose 不够】这是踩过的坑，三道防线缺一就会出现
  // 「明明断了却永远不重连，只能手动刷新」：
  //   ① 容器重启（例如发布新版）时 TCP 常常进入「半开」——
  //      消息发得出去、收不回来，而 **onclose 根本不会触发**；
  //   ② 连上了但服务端正在重启，没人处理 hello，握手永远不完成；
  //   ③ 中间设备把连接丢了，客户端却还以为是好的。
  // 所以除了 onclose，另加了「握手超时」与「心跳超时」两道自检：
  // 任何一道超时都主动掐断，汇进同一条重连路径。
  // 重连成功后走的是既有的 welcome → room_join 流程，
  // 服务端那边的 match 还挂起等着（suspend/resume），世界原地续上。
  const RECONNECT_MAX_MS = 10000;
  const HANDSHAKE_TIMEOUT_MS = 8000;
  const PING_TIMEOUT_MS = 12000;

  function clearNetTimers() {
    if (net.handshakeTimer) { clearTimeout(net.handshakeTimer); net.handshakeTimer = null; }
    if (net.pingTimer) { clearInterval(net.pingTimer); net.pingTimer = null; }
  }

  function startPingLoop() {
    if (net.pingTimer) clearInterval(net.pingTimer);
    net.lastPongAt = Date.now();
    net.pingTimer = setInterval(function () {
      if (!sendNet({ t: 'ping', ts: Date.now() })) return;
      if (net.welcomed && Date.now() - net.lastPongAt > PING_TIMEOUT_MS) {
        console.log('[net] 心跳超时：' + PING_TIMEOUT_MS + 'ms 没收到 pong，主动断开重连');
        dropAndReconnect('心跳超时');
      }
    }, 5000);
  }

  // 主动掐断并走统一的「等一会儿重连」路径。
  // 先摘掉 onclose 再 close：否则「掐断」本身又触发一次 onclose 重连，
  // 两条重连链互相叠加，退避会翻倍乱套。
  function dropAndReconnect(why) {
    console.log('[net] 断开重连，原因：' + why);
    const ws = net.ws;
    net.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try { ws.close(); } catch (e) { /* 关不掉也没关系，新连接会顶替它 */ }
    }
    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (net.reconnectTimer) return;      // 已经排好了，别重复排
    if (net.state === 'ended') return;   // 对局已经结束，这条连接不再需要
    // failed = 服务端明确说了「这连接没救了」（token 失效、房间没了）。
    // 这时候还重连就是一个永不停止的循环：连上 → 又被拒 → 再连 …
    if (net.state === 'failed') return;
    net.reconnecting = true;
    net.retry += 1;
    const delay = Math.min(1000 * Math.pow(2, net.retry - 1), RECONNECT_MAX_MS);
    console.log('[net] ' + delay + 'ms 后重连（第 ' + net.retry + ' 次）');
    net.reconnectTimer = setTimeout(function () {
      net.reconnectTimer = null;
      connectOnline();
    }, delay);
  }

  function connectOnline() {
    clearNetTimers();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(proto + '//' + location.host + '/ws');
    net.ws = ws;
    net.welcomed = false;

    // 【必须设】浏览器的 WebSocket 默认把二进制帧递成 Blob，那样就拿不到
    // 字节视图，只能异步 FileReader —— 白白多一次异步、还不好调试。
    // 设成 arraybuffer 后 ev.data 直接是 ArrayBuffer。
    ws.binaryType = 'arraybuffer';

    ws.onopen = function () {
      console.log('[net] 已连接，发送 hello 握手');
      // 用大厅那一套握手势：有 token 用 token（账号），否则报昵称（游客）。
      // 必须让服务端认出「我就是刚才在大厅里的那个人」—— 对局是按房间成员
      // 名单 + 座位号认人的，认错了就会多出一个幽灵玩家。
      const hello = { t: 'hello' };
      const token = localStorage.getItem('vs_token');
      if (token) hello.token = token;
      else hello.nickname = nickname;
      // 带上在大厅选的头像：对局名单里的头像就是从这里来的，
      // 队友头顶名牌靠它区分人。
      // 【必须走 AVATARS.readSaved()（sessionStorage 优先）】以前这里直接读
      // localStorage，而它是同浏览器所有标签页共享的 —— 同机双开对测时，
      // 后选头像的窗口会把前一个覆盖掉，两人握手都上报同一个 id，
      // 游戏里图标就长得一模一样。键的读写统一收在 shared/avatars.js 里，别在页面里自己拼。
      const AV = window.VS && window.VS.AVATARS;
      const savedAvatar = AV ? AV.readSaved() : '';
      if (savedAvatar) hello.avatar = savedAvatar;
      ws.send(JSON.stringify(hello));
      // 这里可以紧接着起心跳：它内部是 setInterval，第一条 ping 在 5 秒后才发，
      // 那时握手早已完成。大厅不一样 —— 那边是「发完 hello 立刻手动发一条 ping」，
      // 会赶在异步握手之前到达，所以那边必须等 welcome 之后再起（见 lobby.js）。
      // 服务端现在对「握手前来的 ping」也只回 pong、不断连，两边都不会再踩到。
      startPingLoop();

      // 握手超时自检：TCP 连上不等于握手成功（见本段开头的说明）
      net.handshakeTimer = setTimeout(function () {
        if (net.welcomed) return;
        dropAndReconnect('握手超时：' + HANDSHAKE_TIMEOUT_MS + 'ms 没收到 welcome');
      }, HANDSHAKE_TIMEOUT_MS);
    };

    ws.onmessage = function (ev) {
      // 下行有两种帧：JSON 文本（房间/HUD/事件/结算）与二进制（P2-5 的世界快照）。
      // 靠 ev.data 的类型分流，协议里不需要额外的类型字段。
      if (typeof ev.data !== 'string') {
        handleBinSnap(ev.data);
        return;
      }
      let msg = null;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      handleNet(msg);
    };

    ws.onclose = function () {
      console.log('[net] 连接已关闭');
      // 只清理这条连接自己的定时器；重连定时器不能动（它就是下一步）
      if (net.pingTimer) { clearInterval(net.pingTimer); net.pingTimer = null; }
      if (net.handshakeTimer) { clearTimeout(net.handshakeTimer); net.handshakeTimer = null; }
      if (net.ws === ws) net.ws = null;
      if (net.state === 'ended') return;
      // 不再把 state 标成 failed：那会让界面显示成「加入失败」的死路，
      // 而实际上它马上就会自己接回来。失败态只留给服务端明确报的错。
      scheduleReconnect();
    };

    ws.onerror = function () { console.log('[net] 连接出错'); };
  }

  // 二进制快照帧 → 世界快照。
  // 解码要带上上一帧：服务端在「快照频率 == 逻辑帧率」时会省掉 px/py，
  // 客户端按 id 从上一帧的 x/y 把 px/py 补回来（见 shared/proto_bin.js 的注释）。
  // 解码失败返回 null —— 丢掉这一帧就好，绝不能让它把页面搞崩。
  function handleBinSnap(buf) {
    const snap = PB.decode(buf, net.prevSnap);
    if (!snap) {
      net.binFail += 1;
      // 只在第一次失败时喊一声，避免坏帧持续输出刷爆控制台
      if (net.binFail === 1) console.log('[net] 二进制快照解码失败（两端协议版本可能不一致），已丢弃该帧');
      return;
    }
    net.prevSnap = snap;
    net.snap = snap;
    net.snapAt = performance.now();
    net.snapBytes += buf.byteLength || 0;
    net.snapCount += 1;
    net.binFrames += 1;
  }

  function handleNet(msg) {
    // 握手完成：立刻申请回到这一局。
    // 服务端那边我们刚才处于断线状态（大厅页跳过来时连接断了），
    // 对局已被挂起等着我们回来（server/game/match.js 的 suspend/resume）。
    if (msg.t === 'welcome') {
      // 握手成功 = 连接确实活了：撤掉握手超时自检、清掉重连计数与提示。
      // 这几行是「重连后界面自动恢复正常」的关键 —— 少了它，提示条会一直挂着。
      net.welcomed = true;
      if (net.handshakeTimer) { clearTimeout(net.handshakeTimer); net.handshakeTimer = null; }
      net.retry = 0;
      net.reconnecting = false;
      ui.netErr = '';
      console.log('[net] 握手完成，申请回到对局 ' + roomCode);
      // 顺手把视口尺寸（CSS 像素）报上去，服务端按人算「我这块屏能看到的矩形」再下发。
      // 为什么不由服务端拍一个全局值：它不知道对面是笔记本还是大屏 ——
      // 全局值要么小屏玩家白收一堆画不出来的实体，要么大屏玩家在屏幕角落看到怪凭空出现。
      // 服务端还会在相机矩形外放宽 config.viewPad，覆盖渲染余量 + 相机平滑滞后。
      //
      // 观战发的是 spectate 而不是 room_join —— 这一条是「观战只看不打」的分界线。
      // 房间成员表里从此没有他：不占 maxPlayers、不出现在候场室、不进这一局的结算。
      if (SPECTATING) {
        sendNet({
          t: 'spectate',
          code: roomCode,
          viewW: window.innerWidth,
          viewH: window.innerHeight
        });
        return;
      }
      sendNet({
        t: 'room_join',
        code: roomCode,
        charId: ui.charId,
        viewW: window.innerWidth,
        viewH: window.innerHeight
      });
      return;
    }

    if (msg.t === 'game_start') {
      net.selfSlot = msg.selfSlot;
      net.players = msg.players || [];
      if (msg.snapshotHz) net.snapInterval = 1000 / msg.snapshotHz;
      net.state = 'playing';
      ui.netSlot = msg.selfSlot;
      ui.netPlayers = net.players;
      ui.screen = 'playing';        // 联机不走角色选择界面

      // 联机：地图以**服务端**为准，本机重建一次「背景世界」。
      // 为什么联机也要建：本地世界不跑模拟（tick 永远是 0），但地面纹理与障碍
      // 正是从它画出来的。不按服务端的图重建，就会出现「人站在钟楼广场、
      // 地面却铺着 URL 上那张默认墓园」—— 服务端说什么就是什么。
      if (ONLINE && msg.mapId) {
        mapId = msg.mapId;
        world = buildWorld();
        renderer.buildGround(world);
        const mm = world.map;
        hud.mapName = mm.name;
        console.log('[map] 联机地图=' + mm.id + ' ' + mm.name +
          ' 尺寸=' + mm.w + 'x' + mm.h + ' 障碍=' + world.obstacles.length);
      }

      // 观战者记下自己在跟谁。selfSlot=-1 意味着「我不画自己的 HUD」；
      // followSlot 意味着「我的相机对准这个人」。
      if (msg.spectating) {
        ui.spectating = true;
        ui.followSlot = (msg.followSlot === undefined ? -1 : msg.followSlot);
        console.log('[spec] 进入观战 房间=' + roomCode + ' 跟随座位=' + ui.followSlot +
          ' 被观战=' + net.players.length + ' 人');
        pushToast('正在观战 · 战斗中不能操作', false);
      }
      // 难度与时长：开局面板要立刻显示，不能等第一次 HUD（约 100ms 后）才出现 ——
      // 那一下会看到标题栏里空一块再补上
      if (msg.matchSec) hud.matchSec = msg.matchSec;
      const d = msg.difficulty && C.DIFF_MAP ? C.DIFF_MAP[msg.difficulty] : null;
      if (d) { hud.diffId = d.id; hud.diffName = d.name; }
      console.log('[net] 进入对局 座位=' + msg.selfSlot + ' 参战=' + net.players.length + ' 人' +
        ' 快照=' + (msg.snapshotHz || 20) + 'Hz' + (msg.midJoin ? '（中途加入）' : '') +
        (d ? ' 难度=' + d.name : '') +
        (msg.resumed ? '（已接回断线前进度）' : ''));
      if (msg.resumed) pushToast('重连成功，已恢复上次进度', false);
      return;
    }

    // 名单更新：有人中途加入 / 重连回来 / 离开时服务端补发。
    // 【为什么不能只靠 game_start】多人从大厅页跳进对局时各人重连有先后，
    // 先回来的那位收到的 game_start 里可能只有他自己（队友还没回连），
    // 之后队友回来只会触发一条 ally_join 事件 —— 名单就永久停在 1 项了，
    // 表现是「队友画出来了、头顶名牌却是空的」。这条消息把这个缺口补上。
    if (msg.t === 'roster') {
      net.players = msg.list || [];
      ui.netPlayers = net.players;
      console.log('[net] 名单已更新：' + net.players.length + ' 人（' +
        net.players.map(function (m) { return '#' + m.slot + (m.name ? '(' + m.name + ')' : ''); }).join(' ') + '）');
      return;
    }

    // JSON 快照：只在服务端关掉二进制协议时（BIN_SNAP=0）才会走到。
    // 留着它有两个用处：① 二进制出问题时能一键退回对照；② 老版本客户端连新服务端
    // 时至少还有条路。正常对局里这个分支一次都不该进。
    if (msg.t === 'snap') {
      net.snap = msg;
      net.prevSnap = msg;
      net.snapAt = performance.now();
      net.snapBytes += JSON.stringify(msg).length;
      net.snapCount += 1;
      return;
    }

    if (msg.t === 'hud') {
      applyHud(msg);
      return;
    }

    // 切换跟随视角（观战）。服务端只回这一个 seat 号 —— followSlot 不进快照帧，
    // 因为帧头是固定布局，每帧多带一个数字一局就是好几 MB，而切视角是低频事件。
    if (msg.t === 'spectate_follow') {
      ui.followSlot = msg.slot;
      const p = (net.players || []).filter(function (x) { return x.slot === msg.slot; })[0];
      pushToast('已切换到 ' + (p && p.name ? p.name : '座位 ' + msg.slot), false);
      console.log('[spec] 跟随座位=' + msg.slot);
      return;
    }

    if (msg.t === 'spectate_stop') {
      console.log('[spec] 服务端已结束观战，回大厅');
      try { sessionStorage.removeItem('vs_spec'); } catch (e) { /* 隐私模式忽略 */ }
      goLobby('服务端结束观战');
      return;
    }

    // 心跳回包：证明这条连接真的活着（心跳超时自检读它，见 startPingLoop）
    if (msg.t === 'pong') {
      net.lastPongAt = Date.now();
      if (msg.ts) net.pingMs = Math.max(0, Date.now() - msg.ts);
      return;
    }

    if (msg.t === 'ev') {
      const list = msg.list || [];
      for (let i = 0; i < list.length; i++) applyEvent(list[i]);
      return;
    }

    if (msg.t === 'game_over') {
      net.state = 'ended';
      ui.screen = 'result';
      // 全队战绩：结算包里本来就有（按击杀降序），以前前端只读了自己那一份 hud。
      // 中途退出的人也在里面（带 left 标记）—— 那一局他们确实参战了。
      ui.resultList = msg.result || [];
      // 观战者：这一局他没参与，结算面板不该写「你打到了第几波 / 你被谁杀了」。
      // 只播一句「观战结束」。
      if (msg.spectating || ui.spectating) {
        console.log('[spec] 观战结束：这一局打完了（观战者不是参战者）');
        return;
      }
      console.log('[net] 对局结束 reason=' + msg.reason +
        ' 参战=' + ui.resultList.length + ' 人（已记入战绩的是账号玩家）');
      // 联机局也进局志（不发灵玉 / 不判成就，见 settleOnlineRun 的注释）
      settleOnlineRun();
      return;
    }

    if (msg.t === 'error') {
      console.log('[net] 服务端错误 code=' + msg.code + ' msg=' + msg.msg);

      // 登录态失效：清掉本地 token 并**停止重连**。
      // 【不加这条会怎样】服务端会回 BAD_TOKEN 并关掉连接 → onclose → 自动重连 →
      // 新的 hello 又是坏 token → 再被拒 …… 变成一个永远转圈的「正在自动重连」，
      // 玩家看着像网络问题，其实是账号状态问题，怎么等都等不回来。
      if (msg.code === 'BAD_TOKEN') {
        net.state = 'failed';
        net.error = '登录状态已失效，请重新登录';
        ui.netErr = net.error;
        ui.screen = 'connecting';
        ui.netReconnecting = false;
        net.reconnecting = false;
        net.retry = 0;
        if (net.reconnectTimer) { clearTimeout(net.reconnectTimer); net.reconnectTimer = null; }
        try { localStorage.removeItem('vs_token'); } catch (e) { /* 隐私模式忽略 */ }
        return;
      }

      // 房间解散 / 不在对局里：明确告诉玩家，别再傻等
      if (msg.code === 'ROOM_NOT_FOUND' || msg.code === 'NOT_IN_ROOM' ||
        msg.code === 'JOIN_FAILED' || msg.code === 'ROOM_FULL') {
        net.state = 'failed';
        net.error = msg.msg || '加入对局失败';
        ui.netErr = net.error;
        ui.screen = 'connecting';
      }
      return;
    }
  }

  // 上行移动意图。20Hz 就够（服务端也是按 20Hz 消费的），发太快纯属浪费带宽。
  function sendInput(now) {
    // 观战者不发操作。
    // 【为什么客户端就要挡】服务端也拦了（观战者不在 matchByConn 里，onInput 查不到他），
    // 但那属于「服务端兜底」。客户端这层是为了省带宽与避免误操作：
    // 观战时按 WASD/方向键本该是切视角，不该有人物自己跑起来。
    if (ui.spectating) return;
    if (now - net.lastSendAt < STEP_MS) return;
    net.lastSendAt = now;
    const d = input.update();
    net.seq += 1;
    sendNet({ t: 'input', mx: d.mx, my: d.my, seq: net.seq });
  }

  // ============================================================
  // 运行时对象
  // ============================================================

  let world = null;
  let renderer = null;
  let input = null;
  let acc = 0;
  let lastNow = 0;
  let rafId = 0;
  let toastSeq = 0;
  // 悬赏达标的「只播一次」标记。★每局开局清零，不能靠 progress 的发放记录 ——
  // 那个是结算时才写的；局中要先给玩家看到即时反馈。
  let bountyDoneAnnounced = false;
  // HUD 数组同步用的签名缓存，避免每帧重建响应式数组
  let lastSlotSig = '';
  let lastChoices = null;
  // 倒计时按「整秒变化」才写响应式：timeLeft 是浮点数，
  // 每帧都写会让 Vue 每秒重渲染 60 次，而屏幕上那行字每秒才变 1 次
  let lastSec = -1;
  // 剧情字段的签名（见 syncHud 里的说明）
  let lastStorySig = '';
  let lastBossSig = '';
  // 角色详细数据的签名缓存。同上：属性每次升级都变，但不该每帧重建那个对象 ——
  // 暂停面板里要显示它，重建代价是整块面板重渲染。
  let lastDetailSig = '';

  // 按视口大小算怪物生成半径：屏幕外 200px 的环
  function computeSpawnRadius() {
    const half = Math.sqrt(window.innerWidth * window.innerWidth +
      window.innerHeight * window.innerHeight) / 2;
    return half + 200;
  }

  // ============================================================
  // 起一局 / 重开
  // ============================================================

  // 统一的建世界入口：boot 时先建一个用来铺背景，真正开局时再重建一个干净的
  function buildWorld() {
    return SIM.createWorld({
      // ★剧情关：player 在卷首页换过角色就用他选的，没换就传 null
      //   （null → sim 按关卡的 startChar 建人）。
      //   「能换角色」这一条就是靠这里实现的 —— sim 侧的优先级是
      //   storyStage.startChar > opts.charId，但那是「关卡默认」；
      //   而玩家主动选的角色必须能盖过它，所以这里不能传 null。
      charId: storyStage ? (ui.charId || null) : ui.charId,
      // 种子随机取，但会打进日志，便于复现问题
      seed: (Date.now() & 0x7fffffff),
      mapId: mapId,          // 单机来自 ?map=；联机由房间决定，这里只是本地默认值
      modId: modId,          // 剧情模组（自由模式恒为 'vanilla'）
      // ★用 realStageId（校验后的）而不是 URL 里的 stageId：
      //   手输一个未解锁的关卡会被静默降级，世界必须按降级后的关卡来建。
      stageId: realStageId,  // 剧情关卡（自由模式为空）
      // 难度：卷首页选了哪一档。自由模式传空 → sim 回落「普通」，
      // 与改造前完全一致（原来 createWorld 根本不传这个参数）。
      difficulty: ui.diffId || undefined,
      spawnRadius: computeSpawnRadius(),
      // 山海谱（局外天赋）：折成纯数值交给 sim。联机时 buildWorld 基本不用
      // （联机世界在服务端建），所以这里不需要额外判 ONLINE。
      meta: metaBonus()
    });
  }

  function startMatch() {
    world = buildWorld();
    // 地面纹理是整张预渲染的，建一次要几十到上百毫秒。
    // 放在这里（开局瞬间）做掉，别留到第一帧渲染时卡一下。
    renderer.buildGround(world);
    // 地图名写进 HUD（联机时由 game_start 覆盖成服务端那张）。
    // ★优先走开局缓存的 nameTable：剧情模式的地图名与数据表本名不同。
    //   这一句只是「首帧就有名字」的即时赋值，之后由 syncHud 持续校正。
    hud.mapName = (world.nameTable && world.nameTable.map[world.map.id]) || world.map.name;

    acc = 0;
    lastNow = 0;
    ui.logs = [];
    ui.logOpen = true;
    ui.pendingLevels = 0;
    ui.surviveText = '0秒';
    bountyDoneAnnounced = false;
    ui.screen = 'playing';
    // 新一局：把上一局的结算回顾清掉（否则重开时结算屏会先闪一眼旧数据）
    ui.runExtra = { ready: false, jade: 0, newAch: [], dmgList: [], total: 0, daily: null, weekly: null, season: null, streak: null, bestiary: null, comeback: null, duel: null, bounty: null };

    // 把玩家选择记到本地，下次进来默认还是这个角色。
    // ★剧情模式不写：那里的 ui.charId 表示「主动换成了谁」，空值是常态，
    //   写进去会把自由模式的角色偏好清掉（'' → 下次单人游戏退回猎魔人）。
    if (!isCampaign) profile.charId = ui.charId;
    try {
      localStorage.setItem('vs_profile', JSON.stringify(profile));
      // 剧情难度按「模组 / 关卡」分别记 ——
      // 第五关想用噩梦难度、第一关想用休闲，这两个选择互不干扰。
      if (storyStage && ui.diffId) {
        const bag = JSON.parse(localStorage.getItem('vs_story_diff') || '{}');
        bag[modId + '/' + realStageId] = ui.diffId;
        localStorage.setItem('vs_story_diff', JSON.stringify(bag));
      }
    } catch (e) { /* 隐私模式下写不了，忽略 */ }

    console.log('[game] 开局 charId=' + ui.charId + ' 种子=' + world.rngState +
      ' 生成半径=' + Math.round(world.spawnRadius));
  }

  // ============================================================
  // 界面动作
  // ============================================================

  function pickChar(c) {
    ui.charId = c.id;
  }

  // 暂停 / 联机菜单
  // 单机：真暂停（世界就在本地，说了算）。
  // 联机：**没有「暂停」这回事** —— 世界在服务端推进，你一个人停不下来。
  //   Esc 打开的是一个「不冻结世界的菜单」，只提供 继续 / 返回大厅。
  //   【联机绝不能进 'paused'】那样会弹出一个「对局已停止推进」的面板，
  //   可怪其实还在动、队友照常打 —— 界面自相矛盾（用户实测反馈过）。
  // 当前游戏倍速。只回 1 / 2 / 4，脏值一律当 1 —— 这个数会被乘进「时间入口」，
  // 一旦是 NaN 或负数，整个主循环会立刻停摆（比加速失效严重得多）。
  function gameSpeed() {
    if (ONLINE) return 1;                 // 联机不加速：世界不在本机推进
    return (ui.speed === 2 || ui.speed === 4) ? ui.speed : 1;
  }

  // 切换倍速：1 → 2 → 4 → 1 循环。
  // 【为什么不做成三档并排的按钮】顶栏右侧那一行在手机上只有 ~180px，
  //   已经放了「暂停」和「?」，再塞三个档位必然挤爆。一个循环按钮只占一格。
  function cycleSpeed() {
    const next = ui.speed === 1 ? 2 : (ui.speed === 2 ? 4 : 1);
    ui.speed = next;
    // ★重置时间基准：切换那一帧的 dt 是「按旧倍速攒到现在」的间隔，
    //   直接按新倍速算会让画面跳一下。置 0 后下一帧从 0 开始算。
    lastNow = 0;
    pushToast(next > 1 ? ('游戏速度 ×' + next) : '恢复正常速度', false);
    console.log('[game] 游戏倍速 = ×' + next + (ONLINE ? '（联机不生效）' : ''));
  }

  function togglePause() {
    if (ONLINE) {
      if (ui.screen === 'playing') {
        ui.screen = 'menu';
        console.log('[net] 打开联机菜单（世界仍由服务端推进，不暂停）');
      } else if (ui.screen === 'menu') {
        ui.screen = 'playing';
      }
      return;
    }

    if (ui.screen === 'playing') {
      ui.screen = 'paused';
      console.log('[game] 已暂停（世界冻结，暂停面板应已显示）');
    } else if (ui.screen === 'paused') {
      ui.screen = 'playing';
      // 恢复时把时间基准清掉，否则会把暂停的这一段当成卡顿补步
      lastNow = 0;
      acc = 0;
      console.log('[game] 已继续（世界恢复推进）');
    }
  }

  function restart() {
    startMatch();
  }

  // 【为什么所有回大厅的地方都走这一个函数】
// 旧代码是五处各自 `window.location.href = '/'` —— 那是在历史栈上**再压一条**。
// 于是「大厅 → 对局 → 返回大厅」之后栈是 [大厅][对局][大厅]，
// 玩家再按返回就被弹回那个已经结束的对局（这正是「返回会关闭整个站」的由来）。
// goLobby 统一改走 history.back()，栈不增长；没有来路时（扫码/收藏直接进来的）
// 退化成 location.replace，同样不会留下「回去又回到对局」的死结。
// 全部逻辑在 public/js/nav.js（与大厅页共用同一份，避免两边行为不一致）。
function goLobby(why) {
  const NAV = window.VS && window.VS.NAV;
  if (!NAV || !NAV.backToLobby) {
    // nav.js 没加载上（理论上不会，它是无依赖的小文件）：退回最朴素的做法。
    // ★用 replace 而不是 href —— 后者会再压一条历史，正是本次要消灭的问题。
    console.warn('[game] nav 不可用，退回 location.replace（' + why + '）');
    window.location.replace('/');
    return;
  }
  NAV.backToLobby(why);
}

  function backToLobby() {
    // 观战：退观战，不是「离开对局」—— 发错消息的话服务端会以为他退出了这一局，
    // 连带把房主位给移交了（onGameLeave 里那段逻辑）。
    if (ui.spectating) {
      sendNet({ t: 'spectate_stop' });
      try { sessionStorage.removeItem('vs_spec'); } catch (e) { /* 隐私模式忽略 */ }
      goLobby('观战者返回大厅');
      return;
    }
    // 联机时先跟服务端打声招呼再走：不打招呼的话，队友要等到心跳超时
    // 才会看到「他掉线了」，这一局也会白白挂起一段时间。
    if (ONLINE) sendNet({ t: 'game_leave' });
    goLobby('退出对局');
  }

  // 对局结束后回候场室，等下一局（房主在这里点「开始对局」就能原地再来一局）。
  //
  // 【为什么不发 game_leave】对局已经结束了，服务端那边房间还开着、状态也回到了 waiting
  // （match 收尾时会把大家留在房间里，并把房主置为已准备），就是等着「原地再来一局」。
  // 这时候发 game_leave 等于主动退房 —— 房主就再也没法原地开局了。真想走人要点「返回大厅」。
  //
  // 房间号必须存进 sessionStorage：回到大厅是一个新页面，内存里的 roomCode 会丢，
  // lobby.js 启动时读它自动重进（否则玩家得自己去房间列表里再找一遍）。
  function backToRoom() {
    try {
      sessionStorage.setItem('vs_rejoin', roomCode);
    } catch (e) {
      console.log('[game] 房间号存本地失败（隐私模式？），回大厅后需要手动重进房间');
    }
    goLobby('回到候场室');
  }

  // ---------------- 观战控制 ----------------
  // 切到下一个玩家。观战者最常用的操作就是「看看别人打得怎么样」，
  // 给一排按钮不如一个循环切换：人少时一个按钮够用，也不占地方。
  //
  // 【为什么按名单顺序而不是「下一个活着的」】服务端已经处理了「跟随目标倒了
  // 自动换人」，这里只管玩家主动切 —— 主动切时就是要切到某个**具体的人**，
  // 不该被「他还活着没有」这种隐式判断改掉。
  function cycleFollow() {
    if (!ui.spectating) return;
    const list = net.players || [];
    if (list.length < 2) return;
    let idx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].slot === ui.followSlot) { idx = i; break; }
    }
    const next = list[(idx + 1) % list.length];
    if (!next) return;
    // 视口尺寸一起报：切视角换了窗口大小的话（观战者中途拖窗口），
    // 顺带更新一下裁剪范围，免得白白收窄或收宽。
    sendNet({
      t: 'spectate_follow',
      slot: next.slot,
      viewW: window.innerWidth,
      viewH: window.innerHeight
    });
    // 本地先改：等服务端回执才切会有一次可感知的延迟
    ui.followSlot = next.slot;
  }

  function stopSpectate() {
    // 先跟服务端说一声：不说的话，服务端那边的观众表要等心跳超时才清。
    sendNet({ t: 'spectate_stop' });
    try { sessionStorage.removeItem('vs_spec'); } catch (e) { /* 隐私模式忽略 */ }
    goLobby('退出观战');
  }

  // ---------------- 技能图鉴 ----------------
  //
  // 【为什么图鉴不切 screen、也不碰世界】
  // 联机世界里推进权在服务端，本机无论如何都停不下来。所以图鉴做成正交于
  // screen 的一个布尔开关：开它不影响升级、暂停、结算的任何一条既有分支
  // （那几条分支的判断条件里都没有 helpOpen，也没有它们去判断 helpOpen）。
  //
  // 【为什么不复用 .overlay】.overlay 是全屏遮罩 + blur，用它就等于「战场看不见了」。
  // 而查图鉴时玩家往往正在被怪追 —— 遮住战场等于让他一边读文字一边被打。
  // 抽屉只占右侧一条，左边战场与摇杆全程可用。
  function openHelp(tab) {
    if (tab) ui.helpTab = tab;
    ui.helpOpen = true;
  }

  function closeHelp() {
    ui.helpOpen = false;
  }

  function toggleHelp() {
    if (ui.helpOpen) closeHelp();
    else openHelp();
  }

  function chooseHelp(tab) {
    ui.helpTab = tab;
  }

  // ---------------- 局内商店（花金币）----------------
  //
  // 【为什么钱与效果的结算放在 sim 里】界面先扣钱再让 sim 加血，中途出错就变成
  // 「钱没了血没回」。所以 sim 的 shopBuy 一次判定、一次扣、一次生效，
  // 返回 { ok, reason }；这里只负责把结果翻译成界面状态。
  //
  // 【为什么联机没有商店】联机世界由服务端推进，停不下来。
  // 绝不做「联机也能买」的半吊子：那等于花钱在一个不会停的世界里换东西，
  // 队友还在打你却被砍一刀。canShop 直接返回 false。
  function buy(itemId) {
    if (!world) return;
    // ★两段式商品（血脉契约 / 置换契约）：它们不知道玩家要哪一件技能，
    //   所以点商品**只开选择器**，真正扣钱发生在 confirmPick（带着选择再调一次 sim.shopBuy）。
    //   这样「钱与效果一次结算」这条不变式没被破坏 —— 只是把「选哪件」挪到了界面层。
    const it = itemOf(itemId);
    if (it && it.pick) {
      openPick(itemId);
      return;
    }
    const r = SIM.shopBuy(world, itemId);
    if (!r.ok) {
      ui.shopMsg = r.reason || '买不了';
      return;
    }
    ui.shopMsg = r.item.name + ' 已生效';
    afterShopChange();
  }

  // 买完之后的共同收尾。
  function afterShopChange() {
    // 立刻把 HUD 拉齐：买完血/经验/伤害/技能变了，顶栏、槽位与角色数据要马上反映出来，
    // 否则玩家会盯着没变的数字以为没生效（世界是暂停的，不会靠下一帧自动刷）
    syncHud();
    // 「亡者笔记」会触发升级三选一（它走的是 gainExp），而当前 screen 是 'paused' ——
    // 不切的话升级面板不会弹出来，玩家会觉得「买了没反应」。
    // 只在真的升了级时才切（gainExp 挂了 pendingLevels）。
    if (world && world.self && world.self.pendingLevels > 0) {
      ui.screen = 'levelup';
    }
  }

  // ---------------- 两段式商店：买技能 / 换技能 ----------------

  function openPick(itemId) {
    const it = itemOf(itemId);
    if (!it || !it.pick) return;
    ui.pick.open = true;
    ui.pick.itemId = itemId;
    ui.pick.mode = it.pick;      // 'new' | 'swap'
    ui.pick.drop = '';
    ui.pick.pick = '';
    ui.shopMsg = '';
    console.log('[shop] 打开选择器：' + it.name + '（模式 ' + it.pick + '）');
  }

  // 关掉选择器时把选择一并清掉 —— 否则下次打开会带着上次的选择
  // （玩家会以为「已经选好了」，然后点确认花掉一笔不是他要的钱）。
  function closePick() {
    ui.pick.open = false;
    ui.pick.itemId = '';
    ui.pick.mode = '';
    ui.pick.drop = '';
    ui.pick.pick = '';
  }

  // 点清单里的某一项。
  // 置换模式下按「已拥有 / 未拥有」自动分流：已拥有的那件一定是**要遗忘的**，
  // 未拥有的是**要换上的** —— 玩家不必先想「我现在在第几步」，点错的代价也只是再点一下。
  function pickChoose(id) {
    if (ui.pick.mode === 'swap') {
      if (lvOf(id) > 0) ui.pick.drop = (ui.pick.drop === id) ? '' : id;
      else ui.pick.pick = (ui.pick.pick === id) ? '' : id;
      return;
    }
    ui.pick.pick = (ui.pick.pick === id) ? '' : id;
  }

  function confirmPick() {
    if (!world || !ui.pick.open) return;
    const opt = (ui.pick.mode === 'swap')
      ? { drop: ui.pick.drop, pick: ui.pick.pick }
      : { pick: ui.pick.pick };
    const r = SIM.shopBuy(world, ui.pick.itemId, null, opt);
    if (!r.ok) {
      // 被拒时**不关选择器**：玩家要能就地改一下再点确认，
      // 关掉的话他得重新点商品、重新找那件技能（选择器里可有三十来项）。
      ui.shopMsg = r.reason || '买不了';
      return;
    }
    let msg = r.item.name + ' 已生效';
    if (r.added) msg += '：习得 ' + skillName(r.added);
    if (r.dropped) msg += '，遗忘 ' + skillName(r.dropped);
    ui.shopMsg = msg;
    if (SFX) SFX.play('buy');
    closePick();
    afterShopChange();
  }

  // 这件商品现在买不买得了。禁用按钮必须同时给出原因，
  // 所以「买不了」和「为什么」是两个函数。
  function canBuy(item) {
    if (isMaxed(item)) return false;
    return hud.shopGold >= item.price;
  }

  function isMaxed(item) {
    if (!item.maxStacks) return false;
    return hud.buffStacks >= item.maxStacks;
  }

  // ---------------- 技能说明卡（点左下角技能格）----------------
  //
  // 【要解决的问题】战斗里最常冒出来的疑问是「我身上这件到底干嘛的、能不能凑出组合技」，
  //   而答案原来只写在技能图鉴里 —— 要另开抽屉、再翻到对应分类。
  //   技能格本来就摆在屏幕上，点一下直接给答案，比「记得去翻图鉴」自然得多。
  //
  // 【说明内容一个字都不手写】全部来自 skillbook.js（它从 const.js 现算）。
  //   这里只补「玩家自己有没有、几级、是不是已经进化过了」。

  function lvInList(list, id) {
    for (let i = 0; i < (list || []).length; i++) {
      if (list[i].id === id) return list[i].level;
    }
    return 0;
  }

  // 这件技能玩家现在几级（武器 / 被动 / 组合技三张表一起找；0 = 没有）
  function lvOf(id) {
    if (!id) return 0;
    let lv = lvInList(hud.weapons, id);
    if (lv) return lv;
    lv = lvInList(hud.passives, id);
    if (lv) return lv;
    return lvInList(hud.combos, id);
  }

  function skillName(id) {
    const b = helpById[id];
    return b ? b.name : id;
  }

  // 组装「说明卡」要显示的那一份数据。
  // 【为什么要拼一份、而不是把 skillbook 条目直接塞进 ui】skillbook 是**静态表**
  //   （整局不变），而「我几级 / 是否已进化」每局都在变。拼一份自包含的对象之后，
  //   模板只做取值，不掺任何计算 —— 也就不会踩「模板里带参调用」那个白屏坑。
  function skillDetail(id) {
    const base = helpById[id];
    if (!base) return null;
    const out = {
      id: base.id,
      cat: base.cat,
      catName: CAT_LABEL[base.cat] || '',
      name: base.name,
      tag: base.tag,
      desc: base.desc,
      nums: base.nums || [],
      maxLevel: base.maxLevel || 0,
      recipe: base.recipe || '',
      flavor: base.flavor || '',
      comboOf: base.comboOf || null,
      evoName: base.evoName || null,
      evoOf: base.evoOf || null,
      starters: base.starters || null,
      lv: lvOf(id),
      evolvedTo: ''
    };
    // 「原武器已经进化掉了」：持有表里找不到原武器（它被替换成进化形态了），
    // 这时不该显示成「没拿到」—— 玩家会以为自己的铁鞭不见了（图鉴那边踩过同一个坑）。
    const evo = C.EVO_BY_WEAPON[id];
    if (out.cat === 'weapon' && evo && lvOf(evo.id)) {
      out.evolvedTo = evo.name;
      out.lv = lvOf(evo.id);
    }
    return out;
  }

  function showSkillInfo(id) {
    const d = skillDetail(id);
    if (!d) return;
    ui.slotInfo = d;
    ui.mySkillsOpen = false;
    // 卡片由 v-if 新建，等 DOM 真出来再让 Floating UI 量位置
    if (UIFX) Vue.nextTick(function () { UIFX.layoutSlotCard(); });
  }

  // 再点同一件 = 收起（省得玩家为了关它去戳那个小 ×）
  function toggleSkillInfo(id) {
    if (ui.slotInfo && ui.slotInfo.id === id) {
      closeSlotCard();
      return;
    }
    showSkillInfo(id);
  }

  function openMySkills() {
    ui.slotInfo = null;
    ui.mySkillsOpen = true;
    if (UIFX) Vue.nextTick(function () { UIFX.layoutSlotCard(); });
  }

  function closeSlotCard() {
    ui.slotInfo = null;
    ui.mySkillsOpen = false;
    // ★必须撤掉 autoUpdate：不撤的话每开关一次卡片就多挂一组滚动/resize 监听
    if (UIFX) UIFX.clearSlotCard();
  }

  // 说明卡里「在图鉴里看全部」：先收卡片再开抽屉，否则两张面板叠在一起。
  function openHelpFor(cat) {
    closeSlotCard();
    openHelp(cat || 'weapon');
  }

  // 左下角技能区的点击入口。
  //
  // 【为什么不是每个格子各自一个按钮】技能格只有 20~28px 高，而项目约定触摸目标 ≥44px
  //   （pixel-ui.css 的 `button { min-height: 44px }` 兜底 + mobilecheck 都在守）。
  //   把格子做成 <button>，触屏下会被强行拉到 44px —— 10 格的槽位行立刻变成一堵高墙
  //   （底部 HUD 从 52px 涨到 140px，盖掉小半个战场）。
  //   所以让**整块技能区**当点击目标（它 ≥52px 高、几百 px 宽，天然达标）：
  //     · 鼠标（精细指针）能精确点到某一格 → 直接看那一件的说明
  //     · 触屏（粗指针）手指点不准 16px 宽的空槽 → 一律打开「我的技能」列表
  //   「我的技能」列表每行 44px、可点可滚 —— 比让玩家去戳 10 个 16px 的空槽靠谱得多，
  //   而且两边都不违反触摸目标约定（没有偷偷把 28px 的格子当按钮用）。
  function onSlotsClick(e) {
    const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    if (!coarse && e && e.target && e.target.closest) {
      const chip = e.target.closest('[data-skill]');
      const id = chip ? chip.getAttribute('data-skill') : '';
      if (id && helpById[id]) {
        toggleSkillInfo(id);
        return;
      }
    }
    openMySkills();
  }

  // ============================================================
  // 技能区折叠开关（第二十轮）
  // ============================================================
  // 【为什么折叠时点角标「展开」而不是「开我的技能列表」】
  // 折叠态下屏幕上根本没有技能格，玩家想看装备时点角标就是**想看装备**，
  // 不是想看说明。说明有另一条路：展开后点具体格子（鼠标）或
  // 再点整块（触屏）——「先展开、再说明」比「一步跳到说明」更符合预期。
  function toggleSlotsFold() {
    ui.slotsFolded = !ui.slotsFolded;
    let saved = true;
    try {
      localStorage.setItem(SLOTS_FOLD_KEY, ui.slotsFolded ? '1' : '0');
    } catch (e) {
      saved = false;   // 隐私模式：开关当次仍然生效，只是记不住
    }
    // ★顺手把「我的技能」列表关掉：折叠是为了腾出战场空间，
    //   如果底下还压着一个列表，折叠等于没做（而且玩家会以为点角标没反应）。
    if (ui.slotsFolded) ui.mySkillsOpen = false;
    console.log('[game] 技能区 ' + (ui.slotsFolded ? '已折叠（角标）' : '已展开')
      + (saved ? '' : '（本机存不下，仅本次有效）'));
  }

  // ---------------- 技能全满后「升级自动领补给」----------------
  //
  // 【场景】全部技能练满之后，三选一里只剩「补给」这一个兜底项。每升一级都要点一下、
  //   还要等面板弹出来再点 —— 纯打断。
  //
  // 【为什么只在单机】联机世界停不下来，本机不该替服务端做决定；而且联机本来就有
  //   30 秒超时代选兜底（防「卡面板 = 永久无敌」那招）。
  function toggleAutoSupply() {
    ui.autoSupply = !ui.autoSupply;
    let saved = true;
    try {
      localStorage.setItem(AUTO_SUPPLY_KEY, ui.autoSupply ? '1' : '0');
    } catch (e) {
      saved = false;   // 隐私模式：开关当次仍然生效，只是记不住
    }
    console.log('[game] 升级自动领补给 = ' + ui.autoSupply + (saved ? '' : '（本机存不下，仅本次有效）'));
    pushToast(ui.autoSupply ? '已开启：升级自动领补给' : '已关闭：升级自动领补给', false);
  }

  // ---------------- 剧情回顾（Ink 运行时）----------------
  // 只在剧情模式的卷首页出现；战斗里的 story 事件仍由 sim 推，互不影响。
  function toggleRecap() {
    ui.recapOpen = !ui.recapOpen;
    if (!ui.recapOpen || !STORYLINES || STORYLINES.ready) return;
    STORYLINES.load().then(function (ok) { ui.recapReady = !!ok; });
  }

  // ---------------- 技能音效开关 ----------------
  // 只调音效层，不碰世界、不碰快照；联机时同样只影响本机听到的声音。
  function toggleSfx() {
    if (!SFX) { ui.sfxOn = false; return; }
    const saved = SFX.setEnabled(!ui.sfxOn);
    ui.sfxOn = SFX.enabled;
    pushToast(ui.sfxOn ? '已开启：技能音效' : '已关闭：技能音效', false);
    if (!saved) console.log('[game] 本机存不下音效偏好，仅本次有效');
  }

  // 已经自动领过的那个「候选数组」。
  // 【为什么记数组引用就够了】单机的候选数组是 sim 每次 openLevelUp 现建的
  //   （buildChoices 的返回值），换一次面板就是新对象 —— 正好当「这一次面板」的记号。
  //   不用额外计数器，也不会出现「同一个面板连领两次」。
  let autoSupplyArmed = null;

  function maybeAutoSupply() {
    if (!ui.autoSupply || ONLINE) return;
    if (ui.screen !== 'levelup') { autoSupplyArmed = null; return; }
    const ch = hud.choices;
    // 「只剩补给」= 技能全练满了（sim 只在什么都给不出来时才塞这个兜底项）
    if (!ch || ch.length !== 1 || ch[0].type !== 'fallback') { autoSupplyArmed = null; return; }
    if (autoSupplyArmed === ch) return;
    autoSupplyArmed = ch;
    choose(0);
    pushToast('技能已全满，自动回复 30 点生命', false);
  }

  // 邀请队友（扫码进这一局）
  // 把进入这一局所需的信息浓缩成一个二维码：扫完直接落到大厅并自动进这一桌，
  // 不用手敲 IP、端口和房间号（手机用户基本敲不对）。
  // 队友连进来后是「中途加入」—— 服务端本来就支持，会直接把他放进世界。
  function openShare() {
    const SHARE = window.VS && window.VS.SHARE;
    ui.shareCode = roomCode;
    ui.shareUrl = SHARE ? SHARE.inviteUrl(roomCode) : (location.origin + '/');
    ui.shareOpen = true;
    ui.shareQrFail = false;

    // 弹层是 v-if 控制的，DOM 要等下一帧才存在 —— 这里不能立刻取元素
    Vue.nextTick(function () {
      const cv = document.getElementById('share-qr');
      if (!cv) return;
      const ok = SHARE ? SHARE.drawQr(cv, ui.shareUrl, 216) : false;
      ui.shareQrFail = !ok;
      if (!ok) console.log('[game] 二维码没画出来（vendor 的 qrcode.js 没加载上？），退化成显示链接');
    });
  }

  function closeShare() {
    ui.shareOpen = false;
  }

  // 复制邀请文案。局域网多是 http，非安全上下文拿不到剪贴板 API，
  // 拿不到就把内容显示在提示条里让人手动复制（与大厅页的做法保持一致）。
  function copyShareLink() {
    const text = '山海神话传联机：房间号 ' + roomCode + '，地址 ' + ui.shareUrl;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        pushToast('邀请信息已复制', false);
      }, function () {
        pushToast(text, false);
      });
      return;
    }
    pushToast(text, false);
  }

  function choose(index) {
    // 联机：裁决权在服务端（世界在它那边），本机只上报下标。
    // 界面先乐观地收起面板，服务端随后推来的 hud 会纠正 ——
    // 非法下标它会回一份最新 hud 让我们校正。
    if (ONLINE) {
      if (!sendNet({ t: 'choose', index: index })) {
        console.log('[game] 上行通道还没就绪，这次选择没发出去');
        return;
      }
      ui.screen = 'playing';
      lastNow = 0;
      acc = 0;
      return;
    }

    if (!world || world.state !== 'levelup') return;
    const ok = SIM.chooseLevelUp(world, index);
    if (!ok) {
      console.log('[game] 升级选择被拒绝，下标=' + index);
      return;
    }
    ui.pendingLevels = world.pendingLevels;
    // 还有攒着的升级次数时 sim 会再开一次面板，这里跟着切
    ui.screen = world.state === 'levelup' ? 'levelup' : 'playing';
    if (ui.screen === 'playing') {
      lastNow = 0;
      acc = 0;
    }
  }

  function isLocked(c) {
    // 游客只能玩猎魔人（方案 2.7）；账号用户全解锁
    if (isGuest) return !c.guestAllowed;
    return false;
  }

  // 角色卡片上的三个数值：全部**从角色定义现算**，不写死。
  //
  // 【为什么不写死】原来选择界面上是 100 / 120 / 200 三个常量，8 个角色长得一模一样，
  // 而且和实际数值都对不上（真血量是 120）。选角色的页面如果不显示真实差异，
  // 那「8 个角色各有取舍」这件事在玩家眼里就等于不存在 —— 他只能靠 desc 那一行字猜。
  //
  // 输出指数 = 伤害倍率 ÷ 冷却倍率：冷却越小出手越快，所以是「除以」不是「乘」。
  // 它是个指数不是真实 DPS（真实 DPS 还要算武器基础值、投射物数、命中率），
  // 用在卡片上只是为了横向比较谁打得更凶。
  function charStats(c) {
    const C = window.VS && window.VS.CONST;
    const P = (C && C.PLAYER) || { hp: 120, speed: 120 };
    const m = (c && c.mods) || {};
    return {
      hp: Math.round(P.hp * (m.hp || 1)),
      speed: Math.round(P.speed * (m.speed || 1)),
      dps: Math.round(((m.dmg || 1) / (m.cd || 1)) * 100)
    };
  }

  function weaponName(id) {
    const def = C.WEAPON_MAP[id];
    return def ? def.name : id;
  }

  // ============================================================
  // 战况记录（原「悬浮提示」）
  // ============================================================
  //
  // ★这里原来是一条 2.4 秒就删掉的居中 toast。玩家反馈「文字一会就不见了，
  //   没法知道之前具体发生了什么」—— 提示本身是可回看的信息，不该烧掉。
  //   现在：只追加不自动删除（超过 LOG_KEEP 才丢最旧的），带局内时间戳，
  //   最新一条在最上面，右下角面板可滚动回看；折叠时标题栏仍显示最新一条。

  const LOG_KEEP = 80;

  function logClock() {
    const n = Math.max(0, Math.floor(hud.time || 0));
    const m = Math.floor(n / 60);
    const s = n % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function pushToast(text, isBoss) {
    // unshift：最新一条在最上面，打开面板第一眼就能看到「刚刚发生了什么」。
    ui.logs.unshift({ id: ++toastSeq, text: String(text || ''), boss: !!isBoss, at: logClock() });
    if (ui.logs.length > LOG_KEEP) ui.logs.length = LOG_KEEP;
  }

  function toggleLog() {
    ui.logOpen = !ui.logOpen;
  }

  // 悬赏令的当前视图。独立成函数，让 computed 与调试句柄共用同一份口径 ——
  // ★调试句柄里不能再写一个同名 getter 去读自己，那会无限递归。
  function currentBountyView() {
    if (!ui.bountyId || !CODEX) return null;
    const def = CODEX.bountyOf(ui.bountyId);
    if (!def) return null;
    const live = { kills: hud.kills || 0, wave: hud.wave || 0, time: hud.time || 0 };
    const v = CODEX.bountyValue(def, live);
    return {
      id: def.id, name: def.name, desc: def.desc,
      need: def.need, value: v, reward: def.reward,
      pct: Math.round(v / def.need * 100),
      met: CODEX.bountyMet(def, live)
    };
  }

  // 悬赏达标的局内即时反馈：走 pushToast 真入口，战况里能回看，
  // 而不是画一个两秒就消失的居中提示。★只播一次，靠本局标记而非存档。
  function tickBounty() {
    if (!ui.bountyId || !CODEX || ui.screen !== 'playing' || bountyDoneAnnounced) return;
    const def = CODEX.bountyOf(ui.bountyId);
    if (!def) return;
    const live = { kills: hud.kills || 0, wave: hud.wave || 0, time: hud.time || 0 };
    if (!CODEX.bountyMet(def, live)) return;
    bountyDoneAnnounced = true;
    pushToast('悬赏达成：' + def.name + '！结算另得 ' + def.reward + ' 灵玉');
    console.log('[bounty] 达成 ' + def.id + '，局内已播一次提示');
  }

  // ============================================================
  // 剧情节拍横条
  // ============================================================
  //
  // 【为什么用 setTimeout 定时隐藏，而不是「按时间差算剩余显示时长」】
  // 后者的问题是玩家一暂停，界面时间就停在那儿不动（或者反过来，
  // 靠 Date.now() 算的话定时器照走，回来时早没了）。
  // 定时器方案的表现是「暂停多久，回来还能再读 4 秒」——
  // 剧情文本是给人读的，不该被玩家按暂停的时间吃掉。
  let storyLineTimer = 0;
  // 节拍横条停留时长。给 6 秒而不是 3~4 秒 ——
  // 这是一句要读的叙事文本，不是「怪来了」那种即时提示，
  // 读不完就消失等于没播（而它一条只播一次）。
  const STORY_LINE_MS = 6000;

  function showStoryLine(line) {
    if (!line) return;
    ui.storyLine = line;
    // 剧情节拍逐字显现。★挂在 showStoryLine 而不是事件入口：
    //   联机的 story 事件由 WS 直接回调这里，不走 applyEvent，挂事件上会漏。
    //   nextTick 之后才接管 .sb-text，免得被 Vue 紧接着的 text patch 抹掉。
    if (UIFX) {
      UIFX.clearStory();
      Vue.nextTick(function () { UIFX.typeStory(line); });
    }
    if (storyLineTimer) clearTimeout(storyLineTimer);
    storyLineTimer = setTimeout(function () {
      ui.storyLine = '';
      if (UIFX) UIFX.clearStory();
      storyLineTimer = 0;
    }, STORY_LINE_MS);
  }

  // ============================================================
  // 事件消费：把 sim 产生的事件翻译成界面动作
  // ============================================================

  // 单机：从 sim 的事件队列取；联机：服务端按座位分好推过来。
  // 两条路的处理逻辑合成 applyEvent()。
  function consumeEvents() {
    const events = SIM.takeEvents(world);
    for (let i = 0; i < events.length; i++) applyEvent(events[i]);
  }

  function applyEvent(e) {
    // 音效与界面补间都挂在事件入口：单机从 sim 队列取、联机从服务端推，
    // 两条路都会经过这里，所以只写一次就两边都有。
    if (SFX) SFX.onEvent(e);
    if (UIFX) UIFX.onEvent(e);
    if (e.type === 'wave') {
      // 每 5 波报一次，免得刷屏
      if (e.wave % 5 === 0) pushToast('第 ' + e.wave + ' 波来袭', false);
    } else if (e.type === 'boss') {
      // ★用事件里带来的名字，不再写死「血月领主」——
      //   剧情模式的 Boss 叫蚩尤/九婴/烛龙/女娲，写死会全部显示成「血月领主」。
      //   （这个事件里sim 已经走过 nameTable，见 spawnWave。）
      pushToast((e.name || '首领') + '降临！', true);
    } else if (e.type === 'affix') {
      // 变异怪第一次出现（每种词缀每局一次，见 sim 的 noteAffixSeen）。
      // 【为什么必须播报】光环颜色是**唯一的**信息载体，不说明的话玩家只会觉得
      // 「这只怪怎么突然打不动 / 怎么追得上我」，把它当成 bug 而不是玩法。
      pushToast('变异怪「' + (e.name || '') + '」出现：' + (e.hint || ''), true);
    } else if (e.type === 'story') {
      // 剧情节拍：顶部横条淡入，4 秒后自动淡出。
      // ★用 setTimeout 而不是「按时间差隐藏」—— 暂停时计时器照跑，
      //   玩家暂停 10 秒回来发现节拍早没了，那才是真问题。
      //   这里换成「重新触发时先清掉上一个定时器」，暂停不影响它的可见时长。
      showStoryLine(e.line);
    } else if (e.type === 'challenger') {
      // 挑战者（第三十四轮）：它是**可选的一段战斗**，所以提示必须说清两件事 ——
      // 「它来了」和「打它有什么好处」。只说前者的话，玩家会把它当成一只普通精英，
      // 于是永远不知道掉头去收它是有回报的（那这个机制就白做了）。
      pushToast('挑战者现身：击杀必得宝箱', true);
    } else if (e.type === 'challenger_down') {
      pushToast('击败' + (e.name || '挑战者') + '！宝箱已掉落', true);
    } else if (e.type === 'summoner') {
      // 山魈（第四十一轮）：它是全项目唯一**不追你**的精英，靠「远远地召妖」施压。
      // 【为什么提示里必须说「它在远处」】第一版只写了「山魈现身」，实测玩家会往身前找，
      //   找不到就以为提示错了 —— 它其实在两百多像素外绕着走。
      //   说清位置 + 说清「先点掉它」，「追还是拖」这个选择才成立。
      pushToast((e.name || '山魈') + '现身：它在远处召妖，先点掉它', true);
    } else if (e.type === 'summoner_down') {
      pushToast('击杀' + (e.name || '山魈') + '！妖群不再增援', true);
    } else if (e.type === 'healer') {
      // 回春巫（第五十五轮）：全项目第一只「给同类回血」的怪。
      // 【为什么提示必须说「先点掉它」】玩家对「我打的血怎么又满了」没有预设，
      //   第一次遇到只会以为掉帧或bug。说清「它在给别的怪回血 + 先点掉它」，
      //   「先打谁」这个新决策才成立（否则这一整件玩法是隐形的）。
      pushToast((e.name || '回春巫') + '现身：它在给妖物回血，先绕过去点掉它', true);
    } else if (e.type === 'healer_cast') {
      // 施法那一刻的即时反馈：让「我刚打残的那几只又站起来了」有明确因果。
      // ★用"又被回满"这种略带紧迫的口径，但没有责备（与收摊/折翼同一族语气）。
      pushToast((e.name || '回春巫') + '为 ' + (e.n || 1) + ' 只妖物续了命', true);
    } else if (e.type === 'twins') {
      // 双生妖（第四十五轮）：这条提示是整套规则的**说明书**。
      // 【为什么必须把「先打死一只会站起来」写在出现的那一刻】
      //   玩家对「受伤/满血/复活」这三种状态没有预设，第一只倒下时如果没有提示，
      //   他只会以为「这游戏卡了」。写在它出现的同一刻，才有机会改变打法（先压血线）。
      const TW = C.TWINS || { delaySec: 6 };
      pushToast((e.name || '双生妖') + '现身：两只必须 ' +
        (e.delaySec || TW.delaySec) + ' 秒内一起收掉，先倒的会站起来', true);
    } else if (e.type === 'twin_half') {
      // 已经倒了一只：倒计时与「还差几只」一起给，玩家不用自己数秒
      pushToast('双生妖倒下一只！' + (e.left || 1) + ' 只需在 ' +
        (e.delaySec || 6) + ' 秒内收掉，否则它会复生', true);
    } else if (e.type === 'twin_slain') {
      pushToast('双生同命已解！宝箱与金币已掉落', true);
    } else if (e.type === 'twin_revive') {
      // 失败分支：说清「是它站起来了」，而不是「又刷了一只」——
      // 这两种说法对玩家的下一步动作完全相反（一个该补刀，一个该跑）。
      pushToast((e.name || '双生妖') + '复生了：同命已断，它变回普通精英', false);
    } else if (e.type === 'devourer') {
      // 饕餮（第四十七轮）：全项目第一个**会拿走你东西**的机制，所以这条提示
      // 必须把「它在偷什么」和「多久之内收掉它」一次说清 ——
      // 只说「饕餮现身」的话，玩家会把它当成又一只精英，等发现地上的球没了已经来不及。
      // ★数字从 const.js 现算：表一调，提示跟着变。
      const DV = C.DEVOURER || { holdSec: 38, eatCap: 14 };
      pushToast((e.name || '饕餮') + '现身：它在吞地上的精魄，' +
        (e.holdSec || DV.holdSec) + ' 秒内不收掉就钻地跑掉', true);
    } else if (e.type === 'devourer_down') {
      // 打死它：说清「吐回来了多少」—— 不然玩家不知道自己刚才那一趟回头到底值不值。
      pushToast('击杀' + (e.name || '饕餮') + '！吐出 ' + (e.exp || 0) + ' 点精魄' +
        (e.gold ? ('、' + e.gold + ' 枚金币') : ''), true);
    } else if (e.type === 'devourer_flee') {
      // 失败分支：说清「它带走了多少」，而且**不用责备的语气** ——
      // 这一段本来就是「你没空回头」，播一条「你输了」只会让人烦。
      pushToast((e.name || '饕餮') + '吞了 ' + (e.eaten || 0) + ' 份精魄钻地跑了', false);
    } else if (e.type === 'boon') {
      // 歧路双碑（第四十八轮）：全项目第一个**奖励之间互斥**的点位。
      // 【提示条必须把「只能取一座」写在最前面】它是两块并排站着、都发光的碑，
      //   玩家的本能是"两个都走过去" —— 不说清的话，他会在取完第一座、
      //   回头发现第二座没了之后，认定这是丢东西的 bug，而不是规则。
      // ★数字全部从 const.js 现算：表一调，提示跟着变。
      const BN = C.BOON || { lifeSec: 20, maxRounds: 5, options: [] };
      const n0 = (BN.options[0] && BN.options[0].name) || '兵主碑';
      const n1 = (BN.options[1] && BN.options[1].name) || '玄龟碑';
      const h0 = (BN.options[0] && BN.options[0].hint) || '';
      const h1 = (BN.options[1] && BN.options[1].hint) || '';
      pushToast('歧路双碑：' + n0 + '（' + h0 + '）或 ' + n1 + '（' + h1 +
        '）—— 只能取一座，另一座会碎（第 ' + (e.round || 1) + '/' + (e.maxRounds || BN.maxRounds) +
        ' 组，' + (e.sec || BN.lifeSec) + ' 秒）', true);
    } else if (e.type === 'boon_taken') {
      // 取走一座：两件事必须同框 ——「拿到了什么」和「失去了什么」。
      // 只播前者的话，碎掉的那一座在玩家的账本里等于没存在过。
      pushToast('取「' + (e.label || '石碑') + '」（第 ' + (e.level || 1) + ' 层）' +
        ((e.healed || 0) > 0 ? '，回复 ' + e.healed + ' 点生命' : '') +
        '；' + (e.other || '另一座') + '已碎', true);
    } else if (e.type === 'bell') {
      // 镇妖钟（第四十九轮）：全项目第一个**牵引**类机制。
      // 【提示条必须说清三件事】①它是踩上去敲的、②敲了会发生什么（妖群转向钟）、
      //   ③它是有时限的（不敲就没了）。
      // 只说「镇妖钟立于此处」的话，玩家会以为它是一座能领东西的神龛 ——
      // 走到跟前发现没反应（钟要踩上去才响），回头就再也不看了。
      // ★数字全部从 const.js 现算：表一调，提示跟着变。
      const BL = C.BELL || { lifeSec: 26, ringSec: 7, radius: 460 };
      pushToast('镇妖钟现世：走过去踩一下，' + (e.ringSec || BL.ringSec) +
        ' 秒内周围妖物尽赴钟下（' + (e.lifeSec || BL.lifeSec) + ' 秒内不敲则自散）', true);
    } else if (e.type === 'bell_toll') {
      // 钟响：这是全项目唯一一次「妖群整体转向」，必须让玩家当场意识到
      // 「它们不冲我来了」—— 不说的话，玩家只会觉得怪突然都不追了，像卡了。
      // ★同时说清"钟声管多大范围"：圈外那些怪照旧冲你，这一点不写清楚会显得机制随机。
      const BL = C.BELL || { ringSec: 7, radius: 460 };
      pushToast((e.name ? e.name + ' 敲响镇妖钟' : '钟声起') + '！半径 ' +
        (e.radius || BL.radius) + ' 内的妖物尽赴钟下，' +
        (e.sec || BL.ringSec) + ' 秒后回身', true);
    } else if (e.type === 'merge_pair') {
      // 影傀浮现：这两只**不理你**，只往彼此身上走。不说清楚的话，玩家会以为
      // 「刷了两只卡住的怪」—— 而它整段玩法的前提是玩家看懂"它们正在合体"。
      // ★只播一次（事件本身每对只发一条），不按"每只影傀一条"播 —— 那样会刷屏。
      const MG = C.MERGE || { fuseSec: 1.4, rewardChest: 2 };
      pushToast('影傀成对浮现：它们只朝彼此靠拢，贴住 ' + MG.fuseSec +
        ' 秒便合体为「' + (MG.name || '罔两') + '」。趁现在点掉一只，还是放它们合体去赌 ' +
        MG.rewardChest + ' 个宝箱？', true);
    } else if (e.type === 'wangliang') {
      // 合体成功：必须点明"你赌的那一把已经发生了"，否则玩家只会看到多了一只怪。
      const MG = C.MERGE || { rewardChest: 2 };
      pushToast('两只影傀合成「' + (MG.name || '罔两') + '」！血 ' + (e.hp || 0) +
        '，击破可得 ' + (e.chest || MG.rewardChest) + ' 个宝箱', true);
    } else if (e.type === 'wangliang_down') {
      pushToast((e.name || '罔两') + '伏诛，双份宝箱落地', true);
    } else if (e.type === 'escort') {
      // 精卫衔石（第五十一轮）：全项目第一个**会离开你**的目标。
      // 【这条提示必须一次说清三件事】①她是谁（不是你的人，也不是怪）；
      //   ②她会往哪儿去（"朝那边飞"—— 玩家得知道该跟哪个方向）；
      //   ③她会被妖物打死、打死了什么都没有。
      // 只说「精卫现身」的话，玩家会把她当成一只白色的小怪，抬手就是一发 ——
      // 而武器打不到她（她是 pickups），于是更困惑。
      // ★数字全部从 const.js 现算：表一调，提示跟着变。
      const ES = C.ESCORT || { hp: 240, speed: 68, rewardChest: 2 };
      pushToast('精卫衔石而起：护她飞到终点可得 ' + ES.rewardChest +
        ' 只宝箱；妖物会扑她（' + (e.hp || ES.hp) + ' 点血），她不等你', true);
    } else if (e.type === 'escort_done') {
      // 成功：说清"宝箱落在她落下的地方"—— 玩家得走回去拿（宝箱不被磁石吸）。
      pushToast((e.name || '精卫') + '衔石填海，' + (e.chest || 2) + ' 只宝箱落在她落下的地方', true);
    } else if (e.type === 'escort_lost') {
      // 失败：**不用责备的语气**。这一整段的代价就是"你没跟上"，
      // 再补一句"你输了"只会让人烦（与饕餮跑掉那条同一个口径）。
      pushToast((e.name || '精卫') + '折翼，石沉于此', false);
    } else if (e.type === 'chest_drop') {
      // 宝箱是「要专门走过去拿」的（不被磁石吸），所以必须明确告诉玩家它掉了、
      // 而且是谁掉的 —— 否则很容易走开之后才发现漏了一个免费升级。
      pushToast((e.name || '首领') + '掉落了宝箱，走过去拾取', true);
    } else if (e.type === 'chest_open') {
      pushToast('开箱！免费升级一次', true);
    } else if (e.type === 'shrine') {
      // 上古神龛（第三十五轮）：神龛是「走过去就生效」的，没有面板也没有二次确认 ——
      // 所以**这条提示是玩家唯一的反馈**，必须说清「拿到了什么」，
      // 否则他只知道屏幕闪了一下，不知道自己的伤害/血量变了。
      // 满层时也要播报，但说法不同：不说的话玩家会以为祝福白领了。
      if (e.full) {
        pushToast('「' + (e.shrineName || '神龛') + '」已满 ' + (e.level || 0) + ' 层，不再叠加', false);
      } else {
        pushToast((e.shrineName || '上古神龛') + '：' + (e.hint || ''), true);
      }
    } else if (e.type === 'rage') {
      // 血怒（第三十八轮）：连杀换来的临时爆发。
      // 【必须说清三件事】它开了、强多少、还剩多久 —— 玩家正要在这一瞬间决定
      // 「往怪堆里冲还是先退」。只说一句「血怒」的话，8 秒还是 3 秒全靠猜。
      // ★倍率从 const.js 现算，不写死百分比：表一调，提示就跟着变。
      const RG = C.RAGE || { dmgMul: 1.3, speedMul: 1.12, durationSec: 8 };
      pushToast('血怒！伤害 +' + Math.round((RG.dmgMul - 1) * 100) + '%、移速 +' +
        Math.round((RG.speedMul - 1) * 100) + '%（' + (e.sec || RG.durationSec) + ' 秒）', true);
    } else if (e.type === 'moon') {
      // 赤月天象（第三十九轮）。
      // 【为什么开始与结束都要播报】天幕是渐变的，玩家未必盯着屏幕边缘；
      //   而这件事**改变了整张图的规则**（怪更快、更密，但经验更高）——
      //   不说的话，玩家只会觉得「这一波莫名其妙被追上了」。
      // ★三个数字全部从 const.js 现算，不写死百分比：表一调，提示跟着变。
      const BM = C.BLOOD_MOON || { name: '赤月', mobSpeedMul: 1.2, countMul: 1.3, expMul: 1.3 };
      if (e.on) {
        pushToast((e.name || BM.name) + '临空：妖物疾行 +' + Math.round((BM.mobSpeedMul - 1) * 100) +
          '%、灵息 +' + Math.round((BM.expMul - 1) * 100) + '%（约 ' + (e.left || '') + ' 秒）', true);
      } else {
        pushToast((e.name || BM.name) + '西沉，妖物复归寻常', false);
      }
    } else if (e.type === 'meteor') {
      // 陨星（第四十轮）：全项目第一个**会伤到自己人**的事件，所以提示必须
      // 把「它砸哪」和「你该干什么」一次说清 —— 只说「陨星来了」的话，
      // 玩家会站在原地看天上，然后被砸中并认为这是随机伤害。
      // ★数字全部从 const.js 现算：表一调，提示跟着变。
      const MT = C.METEOR || { warnSec: 1.8, radius: 130, playerHpPct: 0.12 };
      pushToast('陨星天降：' + MT.warnSec + ' 秒后砸向妖群最密处，快出圈（半径 ' +
        MT.radius + '）', true);
    } else if (e.type === 'ley') {
      // 地脉灵泉（第四十二轮）：全项目第一个**请玩家停下来**的点位。
      // 提示条必须把三件事一次说清：站在哪、站多久、换来什么 ——
      // 只说「灵泉涌出」的话，玩家会以为走过去就自动领（那是神龛的语义）。
      // ★数字全部从 const.js 现算：表一调，提示跟着变。
      const LY = C.LEYLINE || { name: '地脉灵泉', chargeSec: 2, burstRadius: 300, healPct: 0.15 };
      pushToast((LY.name || '地脉灵泉') + '涌出：站进圈内 ' + LY.chargeSec +
        ' 秒唤醒（中途离开会回落），冲击半径 ' + LY.burstRadius +
        '、回复 ' + Math.round(LY.healPct * 100) + '% 生命', true);
    } else if (e.type === 'ley_burst') {
      // 爆发单独一条：与「涌出」隔了 2 秒以上，挂在同一条事件上会让人以为提示条在重复。
      const LY2 = C.LEYLINE || { burstRadius: 300 };
      pushToast('地脉冲击：半径 ' + LY2.burstRadius + ' 内妖物受创并被定住', false);
    } else if (e.type === 'pact') {
      // 血祭坛（第四十三轮）：全项目第一个**要你先付账**的点位。
      // 【提示条必须把「付什么」写在最前面】只说「血祭坛浮现」的话，玩家会把它当成
      //   又一座白给的神龛，踩上去发现血上限少了，第一反应是「这玩法在阴我」。
      //   把它写成一条明码标价的交易（掉多少 / 换多少 / 需要多少血），
      //   「踩不踩」才是一个玩家自己做的决定。
      // ★数字全部从 const.js 现算：表一调，提示跟着变。
      const BP = C.BLOODPACT || { name: '血祭坛', hpCostPct: 0.14, dmg: 0.18, minHpPct: 0.7, lifeSec: 18 };
      pushToast((BP.name || '血祭坛') + '浮现：踩上去以 ' + Math.round(BP.hpCostPct * 100) +
        '% 生命上限换 +' + Math.round(BP.dmg * 100) + '% 伤害（需 ' +
        Math.round(BP.minHpPct * 100) + '% 以上生命，' + (e.sec || BP.lifeSec) + ' 秒后沉没）', true);
    } else if (e.type === 'pact_taken') {
      // 成交：必须报「少了多少」与「还剩几层」—— 这是玩家确认「刚才那一下真的生效了」
      // 的唯一反馈（血上限的变化在战斗里根本看不出来）。
      const BP2 = C.BLOODPACT || { stackMax: 2 };
      pushToast('血契成立（' + (e.level || 1) + '/' + (e.stackMax || BP2.stackMax) +
        '）：生命上限 ' + (e.maxBefore || '?') + ' → ' + (e.maxAfter || '?') +
        '，伤害提升', true);
    } else if (e.type === 'pact_deny') {
      // 血气不足：要说清「差多少」和「祭坛还在」—— 否则玩家会以为它被自己踩没了。
      const BP3 = C.BLOODPACT || { minHpPct: 0.7 };
      pushToast('血气不足（当前 ' + Math.round((e.hpPct || 0) * 100) + '%，需 ' +
        Math.round((e.needPct || BP3.minHpPct) * 100) + '%），血祭坛仍在原地', false);
    } else if (e.type === 'pact_full') {
      const BP4 = C.BLOODPACT || { stackMax: 2 };
      pushToast('血契已满 ' + (e.stackMax || BP4.stackMax) + ' 层，不能再签', false);
    } else if (e.type === 'market') {
      // 大人之市（第五十二轮）：全项目第一个**找你要钱**的点位。
      // 【提示条必须把「三件事」一次说清】卖什么、多少钱（以及比商店便宜多少）、
      //   多久收摊 —— 少任何一条，这个决定都做不完整：
      //   · 不说卖什么：玩家得跑到摊子前才知道，白跑一趟；
      //   · 不说多便宜：他不知道值不值得现在花（而"现在花还是攒着"就是这一件的全部）；
      //   · 不说多久：他会按"回头再买"来规划，回来发现摊子没了。
      // ★数字全部从事件里带来（sim 现算）：表一调，提示跟着变。
      const save = (e.listPrice && e.price && e.listPrice > e.price)
        ? ('（商店价 ' + e.listPrice + '）') : '';
      pushToast((C.MARKET ? C.MARKET.name : '大人之市') + '开市：' +
        (e.itemName || '一件山货') + ' ' + (e.price || '?') + ' 金' + save +
        '，走上去就成交，' + (e.sec || 24) + ' 秒后收摊', true);
    } else if (e.type === 'market_bought') {
      // 成交：必须报「花了多少 / 还剩多少」—— 这是玩家确认"钱真的花出去了"的唯一反馈
      // （金币余额在顶栏上，但战斗里没人会去盯它）。
      pushToast('买下「' + (e.itemName || '山货') + '」，花 ' + (e.price || 0) +
        ' 金，余额 ' + (e.gold === undefined ? '?' : e.gold) + ' 金', true);
    } else if (e.type === 'market_deny') {
      // 拒绝：三种理由必须分开说，否则玩家不知道"该怎么办"。
      //   ★一律普通提示（false）：它是"没买成"，不是奖励，不该用强调色。
      if (e.reason === 'hp_full') {
        pushToast('血是满的，' + (e.itemName || '这件货') + '现在用不上，摊子仍在原地', false);
      } else if (e.reason === 'no_gold') {
        pushToast('还差 ' + (e.lack || 0) + ' 金才能买下「' + (e.itemName || '这件货') +
          '」，摊子仍在原地', false);
      } else {
        pushToast('买不了「' + (e.itemName || '这件货') + '」：' +
          (e.reason || '现在不行') + '，摊子仍在原地', false);
      }
    } else if (e.type === 'market_gone') {
      // 收摊：★不责备玩家（与饕餮跑掉、精卫折翼同一个口径）——
      //   只是把"这一次错过了"说清楚，别写成"你没抓住机会"。
      pushToast('大人之市收摊了', false);
    } else if (e.type === 'cauldron') {
      // 炼魂鼎（第五十三轮）：全项目第一个**拿成长换生存**的点位。
      // 【提示条必须说清"代价是经验、回报是血、多久消失"】少说代价，玩家会以为
      //   又是一口白给回血井，残血时无脑踩、白白倒退一截升级进度。
      // ★数字全部从事件里带来（sim 现算）：表一调，提示跟着变。
      pushToast((C.CAULDRON ? C.CAULDRON.name : '炼魂鼎') + '现世：投入约 ' +
        Math.round((e.expCostPct || 0.35) * 100) + '% 的升级修为，换回 ' +
        Math.round((e.healPct || 0.30) * 100) + '% 气血；' +
        (e.sec || 22) + ' 秒后消散', true);
    } else if (e.type === 'cauldron_taken') {
      // 成交：报"花了多少修为 / 回了多少血 / 还剩多少经验"——修为花出去是看不见的，
      //   不报的话玩家只看到血涨了，完全不知道自己刚刚牺牲了一次升级。
      pushToast('投入 ' + (e.expCost || 0) + ' 点修为，回 ' + (e.hpGain || 0) +
        ' 点气血（现 ' + (e.hp === undefined ? '?' : e.hp) + '/' +
        (e.maxHp === undefined ? '?' : e.maxHp) + '），余 ' +
        (e.expLeft === undefined ? '?' : e.expLeft) + ' 修为', true);
    } else if (e.type === 'cauldron_deny') {
      // 拒绝：两种理由分开说，一律普通提示（false）——它是"没炼成"，不是奖励。
      //   ★都要带上"鼎仍在原地"，否则玩家以为错过了、其实还能回来再试。
      if (e.reason === 'hp_full') {
        pushToast('血是满的，不必白白折损修为；炼魂鼎仍在原地', false);
      } else if (e.reason === 'no_exp') {
        pushToast('修为不足（需攒够 ' + (e.need || 0) + ' 点，现 ' +
          (e.exp || 0) + ' 点），炼魂鼎仍在原地', false);
      } else {
        pushToast('现在炼不了：' + (e.reason || '时机未到') + '，炼魂鼎仍在原地', false);
      }
    } else if (e.type === 'cauldron_gone') {
      // 消散：★不责备玩家（与收摊/折翼/饕餮跑掉同一个口径）
      pushToast('炼魂鼎散去了', false);
    } else if (e.type === 'bounty_start') {
      // 猎妖悬赏（第五十四轮）：全项目第一条"系统给你一个限时目标"。
      // 【为什么必须一次说全三件事】场上不会出现任何新物件，玩家唯一的信息就是这句话 ——
      //   少说秒数就不知道有多急，少说只数就不知道要打多少，少说奖励就没有去打的动机。
      pushToast((C.BOUNTY ? C.BOUNTY.name : '猎妖悬赏') + '：' + (e.sec || 0) +
        ' 秒内击杀 ' + (e.need || 0) + ' 只妖物，达成赏宝箱与金币', true);
    } else if (e.type === 'bounty_half') {
      // 过半：没有实时进度条，这是玩家唯一能看到"自己快完成了"的一句。
      pushToast('悬赏过半：已击杀 ' + (e.killed || 0) + ' 只，还差 ' +
        (e.left || 0) + ' 只', true);
    } else if (e.type === 'bounty_done') {
      // 达成：报清"打了多少 / 掉了什么"——奖励落在最后一击那只怪的尸体处，
      //   顺带把方位说清楚，省得玩家以为奖励进背包了、满地图找箱子。
      pushToast('悬赏达成！击杀 ' + (e.killed || 0) + ' 只，宝箱与金币已落在妖物倒下处', true);
    } else if (e.type === 'bounty_fail') {
      // 到期：★不责备玩家（与精卫折翼/大市收摊同一个口径）——
      //   只说"还差几只"这个事实，别写成"你没抓住机会"。
      pushToast('悬赏到期：还差 ' + (e.left || 0) + ' 只，赏金散去', false);
    } else if (e.type === 'serenity_start') {
      // 守心劫（第五十六轮）：全项目第一条"克制型"目标——不给你东西、也不催你打，
      //   只要求你别挨打。★必须一次说清"多久别受伤 / 成了给什么"，
      //   否则玩家会全场照常贴脸输出，白白破功也不知道规则。
      pushToast((C.SERENITY ? C.SERENITY.name : '守心劫') + '：' + (e.sec || 0) +
        ' 秒内不受伤，守住赏宝箱与金币', true);
    } else if (e.type === 'serenity_done') {
      // 守住：报清"多久没挨打 / 掉了什么 / 落点"，与悬赏达成同一口径。
      pushToast('守心劫成！' + (e.sec || 0) + ' 秒未伤分毫，宝箱与金币已落在脚下', true);
    } else if (e.type === 'serenity_broken') {
      // 破功：★不责备玩家（与悬赏到期/折翼/收摊同一个口径）——
      //   只陈述"受了伤、这次没守住"这个事实，别写成"你太不小心"。
      pushToast('守心劫破：受了伤，赏金散去', false);
    } else if (e.type === 'glean_start') {
      // 拾荒令（第五十七轮）：全项目第一条"限时收集"目标——场上不会多任何东西，
      //   场上本来就有的精魄球/金币就是目标。★必须一次说清"多久 / 捡几份 / 给什么"，
      //   否则玩家不知道"原来捡东西也算玩法"，会照常打怪而错过窗口。
      pushToast((C.GLEAN ? C.GLEAN.name : '拾荒令') + '：' + (e.sec || 0) +
        ' 秒内捡起 ' + (e.need || 0) + ' 份精魄或金币，达成赏宝箱与金币', true);
    } else if (e.type === 'glean_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快捡够了"的进度反馈。
      pushToast('拾荒令过半：已捡 ' + (e.got || 0) + ' 份，还差 ' +
        (e.left || 0) + ' 份', true);
    } else if (e.type === 'glean_done') {
      // 达成：报清"捡了多少 / 掉了什么 / 落点"，与悬赏/守心达成同一口径。
      pushToast('拾荒令成！捡得 ' + (e.got || 0) + ' 份，宝箱与金币已落在脚下', true);
    } else if (e.type === 'glean_fail') {
      // 到期：★不责备玩家（与悬赏到期/守心破功/折翼/收摊同一口径）——
      //   只陈述"还差几份"这个事实，别写成"你捡得太慢"。
      pushToast('拾荒令到期：还差 ' + (e.left || 0) + ' 份，赏金散去', false);
    } else if (e.type === 'forge_start') {
      // 破军令（第五十八轮）：全项目第一条"限时伤害量"目标——场上不多放任何东西，
      //   打出的每一发真实伤害都算数（天火/灵泉这类世界伤害不算）。★必须一次说清
      //   "多久 / 打多少 / 给什么"，否则玩家不知道"打伤害也算玩法"，会白错窗口。
      //   ★用"集火厚血目标"点出与其它三件的区别：补刀残血小怪凑不够数。
      pushToast((C.ONSLAUGHT ? C.ONSLAUGHT.name : '破军令') + '：' + (e.sec || 0) +
        ' 秒内打出 ' + (e.need || 0) + ' 点伤害，集火强敌，达成赏宝箱与金币', true);
    } else if (e.type === 'forge_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快打够了"的进度反馈。
      pushToast('破军令过半：已打 ' + (e.got || 0) + ' 点，还差 ' +
        (e.left || 0) + ' 点', true);
    } else if (e.type === 'forge_done') {
      // 达成：报清"打了多少 / 掉了什么 / 落点"，与悬赏/守心/拾荒达成同一口径。
      pushToast('破军令成！打出 ' + (e.got || 0) + ' 点伤害，宝箱与金币已落在脚下', true);
    } else if (e.type === 'forge_fail') {
      // 到期：★不责备玩家（与悬赏到期/守心破功/拾荒落空同一口径）——
      //   只陈述"还差几点伤害"这个事实，别写成"你打得太慢"。
      pushToast('破军令到期：还差 ' + (e.left || 0) + ' 点伤害，赏金散去', false);
    } else if (e.type === 'stride_start') {
      // 逐日步（第五十九轮）：全项目第一条"限时走位距离"目标——场上不多放任何东西，
      //   你脚下真实挪过的每一像素都算数（传送门瞬移不算）。★必须一次说清
      //   "多久 / 走多远 / 给什么"，否则玩家不知道"走路也算玩法"，会白错窗口。
      pushToast((C.STRIDE ? C.STRIDE.name : '逐日步') + '：' + (e.sec || 0) +
        ' 秒内走满 ' + (e.need || 0) + ' 步距，边走边打，达成赏宝箱与金币', true);
    } else if (e.type === 'stride_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快走够了"的进度反馈。
      pushToast('逐日步过半：已行 ' + (e.got || 0) + ' 步距，还差 ' +
        (e.left || 0) + ' 步距', true);
    } else if (e.type === 'stride_done') {
      // 达成：报清"走了多少 / 掉了什么 / 落点"，与前四件达成同一口径。
      pushToast('逐日步成！行 ' + (e.got || 0) + ' 步距，宝箱与金币已落在脚下', true);
    } else if (e.type === 'stride_fail') {
      // 到期：★不责备玩家（与前四件同一口径）——
      //   只陈述"还差多远"这个事实，别写成"你走得太慢"。
      pushToast('逐日步到期：还差 ' + (e.left || 0) + ' 步距，赏金散去', false);
    } else if (e.type === 'mend_start') {
      // 养元诀（第六十轮）：全项目第一条"限时治愈量"目标——场上不多放任何东西，
      //   掉血之后真正回进血条的每一分都算（满血吃红心不算）。★必须一次说清
      //   "多久 / 回多少 / 给什么"，否则玩家不知道"回血也算玩法"，会白错窗口。
      //   ★用"满血空吃不计数"点出与前五件的区别：要先掉血、再真的回。
      pushToast((C.MEND ? C.MEND.name : '养元诀') + '：' + (e.sec || 0) +
        ' 秒内真回 ' + (e.need || 0) + ' 点气血，先受伤再回血，满血空吃不算，达成赏宝箱与金币', true);
    } else if (e.type === 'mend_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快回够了"的进度反馈。
      pushToast('养元诀过半：已回 ' + (e.got || 0) + ' 点，还差 ' +
        (e.left || 0) + ' 点', true);
    } else if (e.type === 'mend_done') {
      // 达成：报清"回了多少 / 掉了什么 / 落点"，与前五件达成同一口径。
      pushToast('养元诀成！回气血 ' + (e.got || 0) + ' 点，宝箱与金币已落在脚下', true);
    } else if (e.type === 'mend_fail') {
      // 到期：★不责备玩家（与前五件同一口径）——
      //   只陈述"还差几点气血"这个事实，别写成"你回得太少"。
      pushToast('养元诀到期：还差 ' + (e.left || 0) + ' 点气血，赏金散去', false);
    } else if (e.type === 'thunder_start') {
      // 惊雷诀（第六十一轮）：全项目第一条"限时暴击次数"目标——场上不多放任何东西，
      //   只有真暴击（日轮烙印堆起来的暴击率）才算数，普通命中不算。★必须一次说清
      //   "多久 / 暴击几次 / 给什么"，并点明"要堆暴击"，否则玩家不带日轮烙印
      //   会白错一整轮（暴击率 0 时一次都拿不到）。
      pushToast((C.THUNDER ? C.THUNDER.name : '惊雷诀') + '：' + (e.sec || 0) +
        ' 秒内暴击 ' + (e.need || 0) + ' 次（需堆日轮烙印），达成赏宝箱与金币', true);
    } else if (e.type === 'thunder_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快暴击够了"的进度反馈。
      pushToast('惊雷诀过半：已暴击 ' + (e.got || 0) + ' 次，还差 ' +
        (e.left || 0) + ' 次', true);
    } else if (e.type === 'thunder_done') {
      // 达成：报清"暴击几次 / 掉了什么 / 落点"，与前六件达成同一口径。
      pushToast('惊雷诀成！暴击 ' + (e.got || 0) + ' 次，宝箱与金币已落在脚下', true);
    } else if (e.type === 'thunder_fail') {
      // 到期：★不责备玩家（与前六件同一口径）——
      //   只陈述"还差几次暴击"这个事实，别写成"你暴击太少"。
      pushToast('惊雷诀到期：还差 ' + (e.left || 0) + ' 次暴击，赏金散去', false);
    } else if (e.type === 'peril_start') {
      // 履险诀（第六十二轮）：全项目第一条"限时低血存活"目标——场上不多放任何东西，
      //   只有血量低于三成（阈值从事件带过来，表一调文案跟着变）的那段时间才算数。
      //   ★必须一次说清"多久 / 血线 / 撑几秒 / 给什么"，并点明"要卖血但别死"，
      //   否则玩家满血站着等，会白错一整轮（满血一秒都不算）。
      const ratio = Math.round((e.ratio || (C.PERIL ? C.PERIL.lowRatio : 0.3)) * 100);
      pushToast((C.PERIL ? C.PERIL.name : '履险诀') + '：' + (e.sec || 0) +
        ' 秒内血量低于 ' + ratio + '% 时累计撑满 ' + (e.need || 0) +
        ' 秒（要卖血，但别死），达成赏宝箱与金币', true);
    } else if (e.type === 'peril_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快撑够了"的进度反馈。
      pushToast('履险诀过半：已在低血线撑 ' + (e.got || 0) + ' 秒，还差 ' +
        (e.left || 0) + ' 秒', true);
    } else if (e.type === 'peril_done') {
      // 达成：报清"撑了多久 / 掉了什么 / 落点"，与前七件达成同一口径。
      pushToast('履险诀成！低血撑 ' + (e.got || 0) + ' 秒，宝箱与金币已落在脚下', true);
    } else if (e.type === 'peril_fail') {
      // 到期：★不责备玩家（与前七件同一口径）——
      //   只陈述"还差几秒"这个事实，别写成"你血太多/太脆"。
      pushToast('履险诀到期：还差 ' + (e.left || 0) + ' 秒低血时间，赏金散去', false);
    } else if (e.type === 'dew_start') {
      // 饮露诀（第六十三轮）：目标制零实体第九件——场上不多放任何东西，
      //   只数窗口内"捡到且真回进血条"的红心颗数。
      //   ★必须一次说清"多久 / 几颗 / 给什么"，并点明"满血吃掉不算"——
      //   否则玩家满血站着把地上的红心全捡了，会白错一整轮（满血吃心一颗都不计）。
      pushToast((C.DEW ? C.DEW.name : '饮露诀') + '：' + (e.sec || 0) +
        ' 秒内捡到 ' + (e.need || 0) + ' 颗真正回血的红心（满血吃掉不算），达成赏宝箱与金币', true);
    } else if (e.type === 'dew_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快捡够了"的进度反馈。
      pushToast('饮露诀过半：已捡 ' + (e.got || 0) + ' 颗回血红心，还差 ' +
        (e.left || 0) + ' 颗', true);
    } else if (e.type === 'dew_done') {
      // 达成：报清"捡了几颗 / 掉了什么 / 落点"，与前八件达成同一口径。
      pushToast('饮露诀成！捡满 ' + (e.got || 0) + ' 颗回血红心，宝箱与金币已落在脚下', true);
    } else if (e.type === 'dew_fail') {
      // 到期：★不责备玩家（与前八件同一口径）——
      //   只陈述"还差几颗"这个事实，别写成"你血太多/红心太少"。
      pushToast('饮露诀到期：还差 ' + (e.left || 0) + ' 颗回血红心，赏金散去', false);
    } else if (e.type === 'streak_start') {
      // 连斩令（第六十四轮）：目标制零实体第十件——场上不多放任何东西，
      //   只数窗口内"间隔不超过 gapSec 的连续击杀"。
      //   ★必须一次说清"多久 / 连几只 / 断链规则 / 给什么"，并点明"停手太久会清零"——
      //   否则玩家按悬赏的"累计"思路慢慢打，整轮都会卡在断链上白错。
      pushToast((C.STREAK ? C.STREAK.name : '连斩令') + '：' + (e.sec || 0) +
        ' 秒内连斩 ' + (e.need || 0) + ' 只，两次击杀间隔超过 ' + (e.gap || 0) +
        ' 秒就断链重来，连成赏宝箱与金币', true);
    } else if (e.type === 'streak_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快连成了"的进度反馈。
      pushToast('连斩令过半：已连斩 ' + (e.got || 0) + ' 只，还差 ' +
        (e.left || 0) + ' 只（别停手！）', true);
    } else if (e.type === 'streak_done') {
      // 达成：报清"连了几只 / 掉了什么 / 落点"，与前九件达成同一口径。
      pushToast('连斩令成！连斩 ' + (e.got || 0) + ' 只不失手，宝箱与金币已落在脚下', true);
    } else if (e.type === 'streak_fail') {
      // 到期：★不责备玩家——只陈述"最多连到几只、还差几只"这个事实。
      pushToast('连斩令到期：最长连斩 ' + (e.got || 0) + ' 只，还差 ' +
        (e.left || 0) + ' 只，赏金散去', false);
    } else if (e.type === 'bestiary_start') {
      // 降妖录（第六十五轮）：目标制零实体第十一件——场上不多放任何东西，
      //   只数窗口内"击杀的不同妖种数"（同种重复杀只算一种）。
      //   ★必须一次说清"多久 / 杀几种 / 去重规则 / 给什么"，并点明"重复杀同种不算"——
      //   否则玩家按悬赏的"累计"思路站桩刷一群小怪，整轮都会卡在种类数上白错。
      pushToast((C.BESTIARY ? C.BESTIARY.name : '降妖录') + '：' + (e.sec || 0) +
        ' 秒内击杀 ' + (e.need || 0) + ' 种不同妖物（同种重复杀不算），达成赏宝箱与金币', true);
    } else if (e.type === 'bestiary_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"快杀够种类"的进度反馈。
      pushToast('降妖录过半：已收录 ' + (e.got || 0) + ' 种妖物，还差 ' +
        (e.left || 0) + ' 种', true);
    } else if (e.type === 'bestiary_done') {
      // 达成：报清"收了几种 / 掉了什么 / 落点"，与前几件达成同一口径。
      pushToast('降妖录成！收录 ' + (e.got || 0) + ' 种妖物，宝箱与金币已落在脚下', true);
    } else if (e.type === 'bestiary_fail') {
      // 到期：★不责备玩家——只陈述"还差几种"这个事实。
      pushToast('降妖录到期：还差 ' + (e.left || 0) + ' 种妖物，赏金散去', false);
    } else if (e.type === 'shoot_start') {
      // 射日诀（第六十七轮）：目标制零实体第十二件——场上不多放任何东西，
      //   只数窗口内"离玩家至少 minDist 的击杀"。
      //   ★必须一次说清"多久 / 几只 / 距离门槛 / 给什么"，并点明"贴脸补刀不算"——
      //   否则玩家按悬赏的"杀掉就算"思路贴身打，整轮都会在近战里白错。
      pushToast((C.SHOOT ? C.SHOOT.name : '射日诀') + '：' + (e.sec || 0) +
        ' 秒内在 ' + (e.minDist || 0) + ' 步开外击杀 ' + (e.need || 0) +
        ' 只妖物（贴脸补刀不算），达成赏宝箱与金币', true);
    } else if (e.type === 'shoot_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"远射快够了"的进度反馈。
      pushToast('射日诀过半：远距击杀 ' + (e.got || 0) + ' 只，还差 ' +
        (e.left || 0) + ' 只（拉开距离！）', true);
    } else if (e.type === 'shoot_done') {
      // 达成：报清"远射几只 / 掉了什么 / 落点"，与前几件达成同一口径。
      pushToast('射日诀成！远距击杀 ' + (e.got || 0) + ' 只，宝箱与金币已落在脚下', true);
    } else if (e.type === 'shoot_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('射日诀到期：还差 ' + (e.left || 0) + ' 只远距击杀，赏金散去', false);
    } else if (e.type === 'general_start') {
      // 斩将令（第六十八轮）：目标制零实体第十三件——场上不多放任何东西，
      //   只数窗口内"精英及以上妖物（石魁/逐寇/巫傩/魃母/首领等）"的击杀。
      //   ★必须点明"小怪不算"——否则玩家按悬赏的思路一路清小怪，整轮白错。
      pushToast((C.GENERAL ? C.GENERAL.name : '斩将令') + '：' + (e.sec || 0) +
        ' 秒内斩杀 ' + (e.need || 0) +
        ' 只精英妖物（小怪不算），达成赏宝箱与金币', true);
    } else if (e.type === 'general_half') {
      // 过半：没有实时进度条，这一句是玩家唯一能看到"将首要够了"的进度反馈。
      pushToast('斩将令过半：已斩 ' + (e.got || 0) + ' 员大将，还差 ' +
        (e.left || 0) + ' 只', true);
    } else if (e.type === 'general_done') {
      // 达成：报清"斩了几将 / 掉了什么 / 落点"，与前十二件达成同一口径。
      pushToast('斩将令成！斩杀 ' + (e.got || 0) + ' 只精英，宝箱与金币已落在脚下', true);
    } else if (e.type === 'general_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('斩将令到期：还差 ' + (e.left || 0) + ' 只精英未斩，赏金散去', false);
    } else if (e.type === 'evade_start') {
      // 避锋诀（第六十九轮）：目标制零实体第十四件——只数"本来会扣血、
      //   却被无敌帧挡下"的那一下。★点明"升级定格不算"：玩家会以为弹面板
      //   那几秒白吃攻击也算数，结果整轮都卡在这个误解上（与降妖录/斩将令同坑）。
      pushToast((C.EVADE ? C.EVADE.name : '避锋诀') + '：' + (e.sec || 0) +
        ' 秒内靠无敌帧挡下 ' + (e.need || 0) + ' 次攻击（升级选卡定格不算），达成赏宝箱与金币', true);
    } else if (e.type === 'evade_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"快挡够"的反馈。
      pushToast('避锋诀过半：已挡下 ' + (e.got || 0) + ' 次，还差 ' +
        (e.left || 0) + ' 次（受伤后贴着怪群走！）', true);
    } else if (e.type === 'evade_done') {
      // 达成：报清"挡下几次 / 掉了什么 / 落点"，与前十三件同一口径。
      pushToast('避锋诀成！挡下 ' + (e.got || 0) + ' 次攻击，宝箱与金币已落在脚下', true);
    } else if (e.type === 'evade_fail') {
      // 到期：★不责备玩家——只陈述"还差几次"这个事实。
      pushToast('避锋诀到期：还差 ' + (e.left || 0) + ' 次没挡下，赏金散去', false);
    } else if (e.type === 'temper_start') {
      // 淬骨诀（第七十轮）：目标制零实体第十五件——只数窗口内"真扣进血条"的伤害。
      //   ★必须一次说清"多久 / 挨多少 / 给什么"，并点明"无敌帧挡下不算、别把自己挨死"——
      //   否则玩家按守心劫的思路一味躲，整轮都在白等；或者一味冲，赏金没拿到人先倒了。
      pushToast((C.TEMPER ? C.TEMPER.name : '淬骨诀') + '：' + (e.sec || 0) +
        ' 秒内承受 ' + (e.need || 0) + ' 点真伤（无敌帧挡下不算，别把自己挨死），达成赏宝箱与金币', true);
    } else if (e.type === 'temper_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"快挨够"的反馈。
      pushToast('淬骨诀过半：已承受 ' + (e.got || 0) + ' 点真伤，还差 ' +
        (e.left || 0) + ' 点（贴着怪群走，但留神血条！）', true);
    } else if (e.type === 'temper_done') {
      // 达成：报清"挨了多少 / 掉了什么 / 落点"，与前十四件同一口径。
      pushToast('淬骨诀成！承受 ' + (e.got || 0) + ' 点真伤，宝箱与金币已落在脚下', true);
    } else if (e.type === 'temper_fail') {
      // 到期：★不责备玩家——只陈述"还差多少"这个事实。
      pushToast('淬骨诀到期：还差 ' + (e.left || 0) + ' 点真伤，赏金散去', false);
    } else if (e.type === 'swarm_start') {
      // 妖潮诀（第七十一轮）：目标制零实体第十六件——只数"身边同时围着够多活怪"的秒数。
      //   ★必须一次说清"多久 / 要几只怪围着 / 撑几秒 / 给什么"，并点明要"往怪堆里扎"——
      //   否则玩家按射日诀的思路一味拉开距离，整轮都在白等（与淬骨诀同一类误解）。
      pushToast((C.SWARM ? C.SWARM.name : '妖潮诀') + '：' + (e.sec || 0) +
        ' 秒内被至少 ' + (e.mobs || 0) + ' 只妖物围住累计 ' + (e.need || 0) +
        ' 秒（往怪堆里扎，别拉远），达成赏宝箱与金币', true);
    } else if (e.type === 'swarm_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"快撑够"的反馈。
      pushToast('妖潮诀过半：已在怪潮中撑 ' + (e.got || 0) + ' 秒，还差 ' +
        (e.left || 0) + ' 秒（往怪最密的地方站！）', true);
    } else if (e.type === 'swarm_done') {
      // 达成：报清"撑了几秒 / 掉了什么 / 落点"，与前十五件同一口径。
      pushToast('妖潮诀成！身陷怪潮撑满 ' + (e.got || 0) + ' 秒，宝箱与金币已落在脚下', true);
    } else if (e.type === 'swarm_fail') {
      // 到期：★不责备玩家——只陈述"还差几秒"这个事实。
      pushToast('妖潮诀到期：还差 ' + (e.left || 0) + ' 秒没撑住，赏金散去', false);
    } else if (e.type === 'hunt_start') {
      // 猎变诀（第七十二轮）：目标制零实体第十七件——只数窗口内"亲手击杀带词缀的
      //   变异妖（狂暴/坚壁/分裂，脚下带彩色环）"。★必须一次说清三件事，并点明
      //   "普通怪与分裂小怪不算、天火砸死不算"——否则玩家按悬赏思路一路清小怪，
      //   或站着等陨星白送，整轮都在白等（与斩将令同一类误解）。
      pushToast((C.HUNT ? C.HUNT.name : '猎变诀') + '：' + (e.sec || 0) +
        ' 秒内亲手猎杀 ' + (e.need || 0) +
        ' 只带词缀的变异妖（脚下带光环的那种；普通怪与天火砸死不算），达成赏宝箱与金币', true);
    } else if (e.type === 'hunt_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"变异妖快杀够"的反馈。
      pushToast('猎变诀过半：已猎 ' + (e.got || 0) + ' 只变异妖，还差 ' +
        (e.left || 0) + ' 只（专挑带光环的下手！）', true);
    } else if (e.type === 'hunt_done') {
      // 达成：报清"猎了几只 / 掉了什么 / 落点"，与前十六件同一口径。
      pushToast('猎变诀成！猎杀 ' + (e.got || 0) + ' 只变异妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'hunt_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('猎变诀到期：还差 ' + (e.left || 0) + ' 只变异妖未猎，赏金散去', false);
    } else if (e.type === 'venge_start') {
      // 寻仇诀（第七十三轮）：目标制零实体第十八件——只数窗口内"被几种不同妖物
      //   各咬中一次（按妖种去重）"。★必须一次说清三件事，并点明
      //   "同种咬几口只记一次、技能伤害不算"——否则玩家站着被一种怪反复咬，
      //   以为快成了，结果整轮白等（与猎变诀同一类误解）。
      pushToast((C.VENGE ? C.VENGE.name : '寻仇诀') + '：' + (e.sec || 0) +
        ' 秒内被 ' + (e.need || 0) +
        ' 种不同妖物各咬中一次（同种只记一次，技能伤害不算），达成赏宝箱与金币', true);
    } else if (e.type === 'venge_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"仇家记了一半"的反馈。
      pushToast('寻仇诀过半：已记下 ' + (e.got || 0) + ' 种仇家，还差 ' +
        (e.left || 0) + ' 种（往没打过你的怪那边换位置！）', true);
    } else if (e.type === 'venge_done') {
      // 达成：报清"记了几种 / 掉了什么 / 落点"，与前十七件同一口径。
      pushToast('寻仇诀成！记下 ' + (e.got || 0) + ' 种仇家，宝箱与金币已落在脚下', true);
    } else if (e.type === 'venge_fail') {
      // 到期：★不责备玩家——只陈述"还差几种"这个事实。
      pushToast('寻仇诀到期：还差 ' + (e.left || 0) + ' 种仇家没记全，赏金散去', false);
    } else if (e.type === 'ascend_start') {
      // 登云诀（第七十四轮）：目标制零实体第十九件——只数窗口内"靠吃经验球真实
      //   升几级"。★必须一次说清三件事，并点明"宝箱白送的免费升级不算"——
      //   否则玩家白等开箱，还以为那些级数已经算进去了（与寻仇诀同一类误解）。
      pushToast((C.ASCEND ? C.ASCEND.name : '登云诀') + '：' + (e.sec || 0) +
        ' 秒内真实升 ' + (e.need || 0) +
        ' 级（多清怪多捡精魄，开箱白送的级不算），达成赏宝箱与金币', true);
    } else if (e.type === 'ascend_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"升了一半"的反馈。
      pushToast('登云诀过半：已升 ' + (e.got || 0) + ' 级，还差 ' +
        (e.left || 0) + ' 级（快去捡地上的大精魄！）', true);
    } else if (e.type === 'ascend_done') {
      // 达成：报清"升了几级 / 掉了什么 / 落点"，与前十八件同一口径。
      pushToast('登云诀成！连升 ' + (e.got || 0) + ' 级，宝箱与金币已落在脚下', true);
    } else if (e.type === 'ascend_fail') {
      // 到期：★不责备玩家——只陈述"还差几级"这个事实。
      pushToast('登云诀到期：还差 ' + (e.left || 0) + ' 级没升上去，赏金散去', false);
    } else if (e.type === 'unseal_start') {
      // 启匣诀（第七十五轮）：目标制零实体第二十件——只数窗口内"自己亲手开的宝箱"。
      // ★一次说清三件事，并点明"队友开的 / 捡精魄金币都不算"——否则玩家
      //   以为一路捡东西就够了，结果整轮白等（与寻仇诀/登云诀同一类误解）。
      pushToast((C.UNSEAL ? C.UNSEAL.name : '启匣诀') + '：' + (e.sec || 0) +
        ' 秒内亲手开 ' + (e.need || 0) +
        ' 个宝箱（走过去就开，队友开的不算），达成赏宝箱与金币', true);
    } else if (e.type === 'unseal_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"开了一半"的反馈。
      pushToast('启匣诀过半：已开 ' + (e.got || 0) + ' 个箱，还差 ' +
        (e.left || 0) + ' 个（地上的宝箱别落下！）', true);
    } else if (e.type === 'unseal_done') {
      // 达成：报清"开了几个 / 掉了什么 / 落点"，与前十九件同一口径。
      pushToast('启匣诀成！开了 ' + (e.got || 0) + ' 个宝箱，宝箱与金币已落在脚下', true);
    } else if (e.type === 'unseal_fail') {
      // 到期：★不责备玩家——只陈述"还差几个"这个事实。
      pushToast('启匣诀到期：还差 ' + (e.left || 0) + ' 个宝箱没开，赏金散去', false);
    } else if (e.type === 'yongjin_start') {
      // 涌金诀（第七十六轮）：目标制零实体第二十一件——只数窗口内"自己捡的金币面额"。
      // ★一次说清：多久 / 挣多少 / 怎么算；点明"按入账面额、不按枚数"，
      //   免得玩家以为捡几枚就行（拾荒令按份数，两件同场口径必须分清）。
      pushToast((C.YONGJIN ? C.YONGJIN.name : '涌金诀') + '：' + (e.sec || 0) +
        ' 秒内自己捡的金币累计入账 ' + (e.need || 0) +
        ' 点（按面额算，队友捡的不算），达成赏宝箱与金币', true);
    } else if (e.type === 'yongjin_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"挣了一半"的反馈。
      pushToast('涌金诀过半：已入账 ' + (e.got || 0) + ' 点金币，还差 ' +
        (e.left || 0) + ' 点（地上的金币别落下！）', true);
    } else if (e.type === 'yongjin_done') {
      // 达成：报清"挣了多少 / 掉了什么 / 落点"，与前二十件同一口径。
      pushToast('涌金诀成！入账 ' + (e.got || 0) + ' 点金币，宝箱与金币已落在脚下', true);
    } else if (e.type === 'yongjin_fail') {
      // 到期：★不责备玩家——只陈述"还差多少"这个事实。
      pushToast('涌金诀到期：还差 ' + (e.left || 0) + ' 点金币没挣够，赏金散去', false);
    } else if (e.type === 'juling_start') {
      // 聚灵诀（第七十七轮）：目标制零实体第二十二件——只数窗口内"自己吃的经验面额"。
      // ★一次说清：多久 / 吸多少 / 怎么算；点明"按入账面额、不按颗数"，
      //   免得玩家以为捡几颗球就行（拾荒令按份数、登云诀按升级次数，三件同场口径必须分清）。
      pushToast((C.JULING ? C.JULING.name : '聚灵诀') + '：' + (e.sec || 0) +
        ' 秒内自己捡的精魄累计入账 ' + (e.need || 0) +
        ' 点修为（按面额算，队友捡的不算），达成赏宝箱与金币', true);
    } else if (e.type === 'juling_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"吸了一半"的反馈。
      pushToast('聚灵诀过半：已入账 ' + (e.got || 0) + ' 点修为，还差 ' +
        (e.left || 0) + ' 点（地上的精魄别落下！）', true);
    } else if (e.type === 'juling_done') {
      // 达成：报清"吸了多少 / 掉了什么 / 落点"，与前二十一件同一口径。
      pushToast('聚灵诀成！入账 ' + (e.got || 0) + ' 点修为，宝箱与金币已落在脚下', true);
    } else if (e.type === 'juling_fail') {
      // 到期：★不责备玩家——只陈述"还差多少"这个事实。
      pushToast('聚灵诀到期：还差 ' + (e.left || 0) + ' 点修为没吸够，赏金散去', false);
    } else if (e.type === 'onehit_start') {
      // 崩山诀（第七十八轮）：目标制零实体第二十三件——只数窗口内"一击打死的满血妖"。
      // ★一次说清：多久 / 秒几只 / 怎么算；点明"先削血的补刀、天火砸死、灼烧磨死都不算"，
      //   免得玩家以为一路磨血就行（破军令按累计伤害，两件同场口径必须分清）。
      pushToast((C.ONEHIT ? C.ONEHIT.name : '崩山诀') + '：' + (e.sec || 0) +
        ' 秒内一击秒杀 ' + (e.need || 0) +
        ' 只满血妖（补刀/天火/灼烧不算），达成赏宝箱与金币', true);
    } else if (e.type === 'onehit_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"秒了一半"的反馈。
      pushToast('崩山诀过半：已一击秒杀 ' + (e.got || 0) + ' 只满血妖，还差 ' +
        (e.left || 0) + ' 只（盯着血满的妖一发带走！）', true);
    } else if (e.type === 'onehit_done') {
      // 达成：报清"秒了几只 / 掉了什么 / 落点"，与前二十二件同一口径。
      pushToast('崩山诀成！一击秒杀 ' + (e.got || 0) + ' 只满血妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'onehit_fail') {
      // 到期：★不责备玩家——只陈述"还差多少"这个事实。
      pushToast('崩山诀到期：还差 ' + (e.left || 0) + ' 只满血妖没一击带走，赏金散去', false);
    } else if (e.type === 'retaliate_start') {
      // 反击诀（第八十轮）：目标制零实体第二十四件——第一次把"挨打"和"还手"接起来。
      // ★一次说清：多久 / 挨打后有几秒 / 要杀几只 / 怎么算；点明"队友挨打不算、
      //   天火白送不算"，免得玩家拿守心劫/淬骨诀的口径来套。
      pushToast((C.RETALIATE ? C.RETALIATE.name : '反击诀') + '：' + (e.sec || 0) +
        ' 秒内挨打后 ' + (e.after || 0) + ' 秒亲手击杀 ' + (e.need || 0) +
        ' 只妖（队友挨打/天火白送不算），达成赏宝箱与金币', true);
    } else if (e.type === 'retaliate_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"还手了一半"的反馈。
      pushToast('反击诀过半：已反击 ' + (e.got || 0) + ' 只，还差 ' +
        (e.left || 0) + ' 只（挨打后要马上还手！）', true);
    } else if (e.type === 'retaliate_done') {
      // 达成：报清"还手几只 / 掉了什么 / 落点"，与前二十三件同一口径。
      pushToast('反击诀成！反击 ' + (e.got || 0) + ' 只妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'retaliate_fail') {
      // 到期：★不责备玩家——只陈述"还差多少"这个事实。
      pushToast('反击诀到期：还差 ' + (e.left || 0) + ' 只妖没反击回来，赏金散去', false);
    } else if (e.type === 'taga_start') {
      // 踏罡诀（第八十一轮）：目标制零实体第二十五件——第一次问"你去过哪儿"。
      // ★一次说清：多久 / 每个方位站多久 / 四个方位都算 / 怎么算；
      //   点明"贴着中心不算"，免得玩家拿逐日步的走距离口径来套。
      pushToast((C.TAGA ? C.TAGA.name : '踏罡诀') + '：' + (e.sec || 0) +
        ' 秒内到东、南、西、北四方各站 ' + (e.need || 0).toFixed(1) +
        ' 秒（贴着中心不算），四方走遍赏宝箱与金币', true);
    } else if (e.type === 'taga_half') {
      // 过半：没有实时进度条，这句是玩家唯一能看出"走了两方"的反馈。
      pushToast('踏罡诀过半：已踏 ' + (e.got || 0) + ' / 4 方，还差 ' +
        (e.left || 0) + ' 方', true);
    } else if (e.type === 'taga_done') {
      // 达成：报清"几方 / 掉了什么 / 落点"，与前二十四件同一口径。
      pushToast('踏罡诀成！四方踏遍，宝箱与金币已落在脚下', true);
    } else if (e.type === 'taga_fail') {
      // 到期：★不责备玩家——只陈述"还差多少方"这个事实。
      pushToast('踏罡诀到期：还差 ' + (e.left || 0) + ' 方没踏到，赏金散去', false);
    } else if (e.type === 'still_start') {
      // 磐石诀（第八十二轮）：目标制零实体第二十六件——第一次把"站着不动"变成目标。
      // ★一次说清：多久 / 站稳几秒 / 挪多远重来 / 达成给什么；
      //   点明"升级定格不算"，免得玩家以为选升级那几秒能白蹭进度。
      pushToast((C.STILL ? C.STILL.name : '磐石诀') + '：' + (e.sec || 0) +
        ' 秒内原地站稳 ' + (e.need || 0) + ' 秒（挪出 ' + (e.radius || 0) +
        ' 像素就重来，升级定格不算），成则赏宝箱与金币', true);
    } else if (e.type === 'still_half') {
      // 过半：连续量的唯一进度反馈，一句带过，不刷屏。
      pushToast('磐石诀过半：已站稳 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 秒，还差 ' + (e.left || 0) + ' 秒（别挪窝）', true);
    } else if (e.type === 'still_done') {
      // 达成：报清"站了几秒 / 掉了什么 / 落点"，与前二十五件同一口径。
      pushToast('磐石诀成！站稳 ' + (e.got || 0) + ' 秒，宝箱与金币已落在脚下', true);
    } else if (e.type === 'still_fail') {
      // 到期：★不责备玩家——只陈述"还差多少秒"这个事实。
      pushToast('磐石诀到期：还差 ' + (e.left || 0) + ' 秒没站稳，赏金散去', false);
    } else if (e.type === 'chain_start') {
      // 连珠诀（第八十三轮）：目标制零实体第二十七件——第一次数"捡得连不连贯"。
      // ★一次说清：多久 / 连捡几份 / 哪几类算 / 隔多久断链 / 达成给什么；
      //   点明"满血红心不算"，免得玩家拿拾荒令"捡一份算一份"的口径来套。
      pushToast((C.CHAIN ? C.CHAIN.name : '连珠诀') + '：' + (e.sec || 0) +
        ' 秒内连捡 ' + (e.need || 0) + ' 份精魄/金币/真回血红心/宝箱，间隔超过 ' +
        (e.gap || 0) + ' 秒就重来（满血白吃红心不算），成则赏宝箱与金币', true);
    } else if (e.type === 'chain_half') {
      // 进度反馈：整数份逐次 +1，标记位保证只播一次。
      pushToast('连珠诀过半：已连 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 份，还差 ' + (e.left || 0) + ' 份（别停手）', false);
    } else if (e.type === 'chain_done') {
      // 达成：报清份数与落点，与前二十六件同一口径。
      pushToast('连珠诀成！连捡 ' + (e.got || 0) + ' 份，宝箱与金币已落在脚下', true);
    } else if (e.type === 'chain_fail') {
      // 到期：★不责备玩家——只陈述"最好成绩还差多少"这个事实。
      pushToast('连珠诀到期：最好成绩连了 ' + (e.got || 0) + ' 份，还差 ' +
        (e.left || 0) + ' 份，赏金散去', false);
    } else if (e.type === 'melee_start') {
      // 陷阵诀（第八十四轮）：目标制零实体第二十八件——与射日诀正好相反，
      //   ★一次说清"多久 / 贴多近 / 几只 / 远射与天火白送都不算"；
      //   否则玩家按射日诀的"拉开距离"思路打，整轮都会在远射里白错。
      pushToast((C.MELEE ? C.MELEE.name : '陷阵诀') + '：' + (e.sec || 0) +
        ' 秒内在 ' + (e.maxDist || 0) + ' 步内亲手击杀 ' + (e.need || 0) +
        ' 只妖物（远射与天火白送不算），达成赏宝箱与金币', true);
    } else if (e.type === 'melee_half') {
      // 过半：整数次逐次 +1，标记位保证只播一次。
      pushToast('陷阵诀过半：贴身击杀 ' + (e.got || 0) + ' 只，还差 ' +
        (e.left || 0) + ' 只（贴上去补刀！）', true);
    } else if (e.type === 'melee_done') {
      // 达成：报清贴身杀了几只与落点，与前二十七件同一口径。
      pushToast('陷阵诀成！贴身击杀 ' + (e.got || 0) + ' 只，宝箱与金币已落在脚下', true);
    } else if (e.type === 'melee_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('陷阵诀到期：还差 ' + (e.left || 0) + ' 只贴身击杀，赏金散去', false);
    } else if (e.type === 'arsenal_start') {
      // 百兵诀（第八十五轮）：目标制零实体第二十九件——第一次数"换了几件兵器"。
      // ★一次说清：多久 / 几种武器 / 同种杀再多只算一种 / 反伤与环境白送不算。
      pushToast((C.ARSENAL ? C.ARSENAL.name : '百兵诀') + '：' + (e.sec || 0) +
        ' 秒内用 ' + (e.need || 0) + ' 种不同兵器亲手击杀妖物（同种杀再多只算一种，' +
        '荆棘反伤与天火白送不算），达成赏宝箱与金币', true);
    } else if (e.type === 'arsenal_half') {
      // 过半：整数种数逐次 +1，标记位保证只播一次。
      pushToast('百兵诀过半：已用 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 种兵器，还差 ' + (e.left || 0) + ' 种（换把武器打！）', true);
    } else if (e.type === 'arsenal_done') {
      // 达成：报清用了几种武器与落点，与前二十八件同一口径。
      pushToast('百兵诀成！用 ' + (e.got || 0) + ' 种兵器清妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'arsenal_fail') {
      // 到期：★不责备玩家——只陈述"还差几种"这个事实。
      pushToast('百兵诀到期：还差 ' + (e.left || 0) + ' 种兵器没用上，赏金散去', false);
    } else if (e.type === 'hex_start') {
      // 伏魔诀（第八十六轮）：目标制零实体第三十件——第一次问"有没有上控制再打"。
      // ★一次说清：多久 / 几只 / 什么算（眩晕·冰寒·烙印·灼烧任一种在身）/ 白送不算。
      pushToast((C.HEX ? C.HEX.name : '伏魔诀') + '：' + (e.sec || 0) +
        ' 秒内亲手击杀 ' + (e.need || 0) + ' 只带异常状态的妖物（眩晕·冰寒·烙印·灼烧任一即可，' +
        '天火与灼烧磨死不算），达成赏宝箱与金币', true);
    } else if (e.type === 'hex_half') {
      // 过半：整数次逐次 +1，标记位保证只播一次。
      pushToast('伏魔诀过半：已伏 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 只带状态妖物，还差 ' + (e.left || 0) + ' 只（先上控制再打！）', true);
    } else if (e.type === 'hex_done') {
      // 达成：报清伏了几只与落点，与前二十九件同一口径。
      pushToast('伏魔诀成！伏 ' + (e.got || 0) + ' 只带状态妖物，宝箱与金币已落在脚下', true);
    } else if (e.type === 'hex_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('伏魔诀到期：还差 ' + (e.left || 0) + ' 只带状态妖物，赏金散去', false);
    } else if (e.type === 'crush_start') {
      // 裂石诀（第八十七轮）：目标制零实体第三十一件——第一次问「这一下有多重」。
      // ★一次说清：多久 / 几次 / 单次伤害门槛 / 溢出不算 / 白送不算。
      pushToast((C.CRUSH ? C.CRUSH.name : '裂石诀') + '：' + (e.sec || 0) +
        ' 秒内打出 ' + (e.need || 0) + ' 次 ' + (e.needDmg || 0) +
        ' 点以上真伤（按实际扣血算，溢出不算；天火与荆棘反伤不算），达成赏宝箱与金币', true);
    } else if (e.type === 'crush_half') {
      // 过半：整数次逐次 +1，标记位保证只播一次。
      pushToast('裂石诀过半：重击 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 次，还差 ' + (e.left || 0) + ' 次（把伤害打到一击上！）', true);
    } else if (e.type === 'crush_done') {
      // 达成：报清重击次数与落点，与前三十件同一口径。
      pushToast('裂石诀成！打出 ' + (e.got || 0) + ' 次重击，宝箱与金币已落在脚下', true);
    } else if (e.type === 'crush_fail') {
      // 到期：★不责备玩家——只陈述"还差几次"这个事实。
      pushToast('裂石诀到期：还差 ' + (e.left || 0) + ' 次重击（每次须 ' +
        (e.needDmg || 0) + ' 点真伤），赏金散去', false);
    } else if (e.type === 'evolve_start') {
      // 化形诀（第八十八轮）：目标制零实体第三十二件——第一次问「有没有练到化形」。
      // ★一次说清：多久 / 几只 / 只认真进化或组合兵器打出 / 基础与白送不算。
      pushToast((C.EVOLVE ? C.EVOLVE.name : '化形诀') + '：' + (e.sec || 0) +
        ' 秒内用进化或组合兵器亲手击杀 ' + (e.need || 0) +
        ' 只妖物（基础兵器、荆棘反伤与天火白送都不算），达成赏宝箱与金币', true);
    } else if (e.type === 'evolve_half') {
      // 过半：整数次逐次 +1，标记位保证只播一次。
      pushToast('化形诀过半：化形击杀 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 只，还差 ' + (e.left || 0) + ' 只（把化形兵器打出来！）', true);
    } else if (e.type === 'evolve_done') {
      // 达成：报清化形击杀数与落点，与前三十一件同一口径。
      pushToast('化形诀成！化形兵器清了 ' + (e.got || 0) +
        ' 只妖物，宝箱与金币已落在脚下', true);
    } else if (e.type === 'evolve_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('化形诀到期：还差 ' + (e.left || 0) + ' 只化形兵器击杀，赏金散去', false);
    } else if (e.type === 'finish_start') {
      // 补刀诀（第八十九轮）：目标制零实体第三十三件——第一次问「能不能收掉残血妖」。
      // ★一次说清：多久 / 几只 / 什么算（出手前血量≤上限 25%）/ 白送不算。
      pushToast((C.FINISH ? C.FINISH.name : '补刀诀') + '：' + (e.sec || 0) +
        ' 秒内亲手收掉 ' + (e.need || 0) + ' 只残血妖物（出手前血量≤上限 ' +
        (e.hpPct || 25) + '%，满血秒杀、天火、反伤与灼烧磨死都不算），达成赏宝箱与金币', true);
    } else if (e.type === 'finish_half') {
      // 过半：整数次逐次 +1，标记位保证只播一次。
      pushToast('补刀诀过半：已收 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 只残血妖物，还差 ' + (e.left || 0) + ' 只（先磨后收！）', true);
    } else if (e.type === 'finish_done') {
      // 达成：报清补刀数与落点，与前三十二件同一口径。
      pushToast('补刀诀成！收掉 ' + (e.got || 0) + ' 只残血妖物，宝箱与金币已落在脚下', true);
    } else if (e.type === 'finish_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('补刀诀到期：还差 ' + (e.left || 0) + ' 只残血妖物，赏金散去', false);
    } else if (e.type === 'momentum_start') {
      // 乘胜诀（第九十轮）：目标制零实体第三十四件——第一次问「你正在爆发吗」。
      // ★一次说清：多久 / 几只 / 必须在血怒爆发期 / 触发血怒那一刀与白送都不算。
      pushToast((C.MOMENTUM ? C.MOMENTUM.name : '乘胜诀') + '：' + (e.sec || 0) +
        ' 秒内在血怒爆发期亲手击杀 ' + (e.need || 0) +
        ' 只妖物（每次血怒约 ' + (e.rageSec || 8) +
        ' 秒，触发血怒那一刀、天火、反伤与灼烧磨死都不算），达成赏宝箱与金币', true);
    } else if (e.type === 'momentum_half') {
      // 过半：整数次逐次 +1，标记位保证只播一次。
      pushToast('乘胜诀过半：爆发期击杀 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 只，还差 ' + (e.left || 0) + ' 只（趁血怒还没结束！）', true);
    } else if (e.type === 'momentum_done') {
      // 达成：报清爆发期击杀数与落点，与前三十三件同一口径。
      pushToast('乘胜诀成！爆发期清了 ' + (e.got || 0) +
        ' 只妖物，宝箱与金币已落在脚下', true);
    } else if (e.type === 'momentum_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('乘胜诀到期：还差 ' + (e.left || 0) + ' 只爆发期击杀，赏金散去', false);
    } else if (e.type === 'purge_start') {
      // 涤尘诀（第九十一轮）：目标制零实体第三十五件——第一次问「结束时脚下干净吗」。
      // ★一次说清：多久 / 允许留几只 / 只认到期那一刻 / 中途清空不算。
      pushToast((C.PURGE ? C.PURGE.name : '涤尘诀') + '：' + (e.sec || 0) +
        ' 秒后清点脚下 ' + (e.radius || 300) + 'px 内活妖，不超过 ' +
        (e.need || 0) + ' 只才算（中途清空不算，最后一刻被围也不算），达成赏宝箱与金币', true);
    } else if (e.type === 'purge_done') {
      // 达成：报清到期实测只数与落点，与前三件同一口径。
      pushToast('涤尘诀成！到期脚下只剩 ' + (e.got || 0) + ' 只活妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'purge_fail') {
      // 到期：★不责备玩家——只陈述"多了几只"这个事实。
      pushToast('涤尘诀到期：脚下还多 ' + (e.over || 0) + ' 只活妖，赏金散去', false);
    } else if (e.type === 'vigor_start') {
      // 守盈诀（第九十二轮）：目标制零实体第三十六件——第一次问「血线守住了吗」。
      // ★一次说清：多久 / 守多少秒 / 门槛是当前血上限的多少 / 掉下去还能补回来。
      pushToast((C.VIGOR ? C.VIGOR.name : '守盈诀') + '：' + (e.sec || 0) +
        ' 秒内血量不低于当前上限 ' + Math.round((e.ratio || 0.85) * 100) +
        '% 累计 ' + (e.need || 0) + ' 秒（第 ' + (e.round || 1) +
        ' 轮，掉线下可以喝药补回来），达成赏宝箱与金币', true);
    } else if (e.type === 'vigor_half') {
      // 过半：连续量一帧跨过半程是常事，标记位保证只播一次。
      pushToast('守盈诀过半：高血守住 ' + (e.got || 0) + ' / ' + (e.need || 0) +
        ' 秒，还差 ' + (e.left || 0) + ' 秒（别掉出上限 ' +
        Math.round((C.VIGOR ? C.VIGOR.highRatio : 0.85) * 100) + '%！）', true);
    } else if (e.type === 'vigor_done') {
      // 达成：报清守住秒数与落点，与前三件同一口径。
      pushToast('守盈诀成！高血守住 ' + (e.got || 0) +
        ' 秒，宝箱与金币已落在脚下', true);
    } else if (e.type === 'vigor_fail') {
      // 到期：★不责备玩家——只陈述"还差几秒"这个事实。
      pushToast('守盈诀到期：还差 ' + (e.left || 0) + ' 秒高血，赏金散去', false);
    } else if (e.type === 'edge_start') {
      // 锋芒诀（第九十三轮）：目标制零实体第三十七件——第一次问「兵器练满了几件」。
      // ★一次说清：多久 / 要几件满级 / 只认到期那一刻 / 中途满级又换掉不算。
      pushToast((C.EDGE ? C.EDGE.name : '锋芒诀') + '：' + (e.sec || 0) +
        ' 秒后清点你自己的兵器槽，满级至少 ' + (e.need || 0) +
        ' 件才算（第 ' + (e.round || 1) +
        ' 轮；只认到期那一刻，中途满级又换掉不算），达成赏宝箱与金币', true);
    } else if (e.type === 'edge_done') {
      // 达成：报清到期实测件数与落点，与前三十六件同一口径。
      pushToast('锋芒诀成！到期有 ' + (e.got || 0) +
        ' 件兵器练满，宝箱与金币已落在脚下', true);
    } else if (e.type === 'edge_fail') {
      // 到期：★不责备玩家——只陈述"还差几件"这个事实。
      pushToast('锋芒诀到期：还差 ' + (e.left || 0) + ' 件满级兵器，赏金散去', false);
    } else if (e.type === 'hoard_start') {
      // 积金诀（第九十四轮）：目标制零实体第三十八件——第一次问「净攒了多少金币」。
      // ★一次说清：多久 / 要净攒多少 / 旧存款不算 / 花掉的要先赚回来。
      pushToast((C.HOARD ? C.HOARD.name : '积金诀') + '：' + (e.sec || 0) +
        ' 秒内攒下 ' + (e.need || 0) + ' 枚金币才算（第 ' + (e.round || 1) +
        ' 轮；只认净攒，开窗时兜里已有的不算，花掉的要先赚回来），达成赏宝箱与金币', true);
    } else if (e.type === 'hoard_done') {
      // 达成：报清净攒额与落点，与前面三十七件同一口径。
      pushToast('积金诀成！净攒 ' + (e.got || 0) +
        ' 枚金币，宝箱与金币已落在脚下', true);
    } else if (e.type === 'hoard_fail') {
      // 到期：★不责备玩家——只陈述"还差几枚"这个事实。
      pushToast('积金诀到期：还差 ' + (e.left || 0) + ' 枚金币，赏金散去', false);
    } else if (e.type === 'relay_start') {
      // 轮兵诀（第九十五轮）：目标制零实体第三十九件——第一次问「换手节奏」。
      // ★一次说清：多久 / 要换几次手 / 只认真武器相邻命中 / 单武器刷再多也不算。
      pushToast((C.RELAY ? C.RELAY.name : '轮兵诀') + '：' + (e.sec || 0) +
        ' 秒内换用兵器命中 ' + (e.need || 0) + ' 次才算（第 ' + (e.round || 1) +
        ' 轮；相邻两次命中得是不同的真兵器，只用一把刷不算，天火与反伤不算），达成赏宝箱与金币', true);
    } else if (e.type === 'relay_done') {
      // 达成：报清实测换手数与落点，与前三十八件同一口径。
      pushToast('轮兵诀成！换手 ' + (e.got || 0) +
        ' 次，宝箱与金币已落在脚下', true);
    } else if (e.type === 'relay_fail') {
      // 到期：★不责备玩家——只陈述"还差几次"这个事实。
      pushToast('轮兵诀到期：还差 ' + (e.left || 0) + ' 次换手，赏金散去', false);
    } else if (e.type === 'zonekill_start') {
      // 借势诀（第九十六轮）：目标制零实体第四十件——第一次问「在哪收尾」。
      // ★一次说清：多久 / 要在圈里收几只 / 哪几类不算 —— 否则玩家会以为随便杀也算。
      pushToast((C.ZONEKILL ? C.ZONEKILL.name : '借势诀') + '：' + (e.sec || 0) +
        ' 秒内在地面圈里亲手收掉 ' + (e.need || 0) +
        ' 只妖才算（第 ' + (e.round || 1) +
        ' 轮；圈要还在生效，天火/反伤/灼烧磨死都不算），达成赏宝箱与金币', true);
    } else if (e.type === 'zonekill_half') {
      // 过半：只报进度，用普通提示，别和达成混成同一件事。
      pushToast('借势诀：已在圈内收掉 ' + (e.got || 0) + '/' + (e.need || 0) + ' 只', false);
    } else if (e.type === 'zonekill_done') {
      // 达成：报清圈内收尾数与落点，与前三十九件同一口径。
      pushToast('借势诀成！圈内收掉 ' + (e.got || 0) +
        ' 只，宝箱与金币已落在脚下', true);
    } else if (e.type === 'zonekill_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('借势诀到期：还差 ' + (e.left || 0) + ' 只圈内收尾，赏金散去', false);
    } else if (e.type === 'ember_start') {
      // 余烬诀（第九十七轮）：目标制零实体第四十一件——第一次奖励「让火收尾」。
      // ★一次说清四件事：多久 / 要烧死几只 / 只认真火 / 达成给什么。
      pushToast((C.EMBER ? C.EMBER.name : '余烬诀') + '：' + (e.sec || 0) +
        ' 秒内让冥火把 ' + (e.need || 0) + ' 只妖物烧死才算（第 ' + (e.round || 1) +
        ' 轮；必须带幽冥火轮的灼烧，自己补刀/天火/反伤都不算），达成赏宝箱与金币', true);
    } else if (e.type === 'ember_half') {
      // 过半：只报进度，用普通提示，别和达成混成同一件事。
      pushToast('余烬诀：已烧死 ' + (e.got || 0) + '/' + (e.need || 0) + ' 只', false);
    } else if (e.type === 'ember_done') {
      // 达成：报清烧死数与落点，与前四十件同一口径。
      pushToast('余烬诀成！烧死 ' + (e.got || 0) +
        ' 只，宝箱与金币已落在脚下', true);
    } else if (e.type === 'ember_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('余烬诀到期：还差 ' + (e.left || 0) + ' 只被烧死，赏金散去', false);
    } else if (e.type === 'sweep_start') {
      // 扫庭诀（产品第 99 轮）：目标制零实体第四十二件——第一次问「妖王在场时先清杂兵」。
      // ★一次说清四件事：多久 / 要清几只 / 妖王必须在场 / 达成给什么。
      pushToast((C.SWEEP ? C.SWEEP.name : '扫庭诀') + '：' + (e.sec || 0) +
        ' 秒内趁妖王还站着清掉 ' + (e.need || 0) + ' 只杂妖才算（第 ' + (e.round || 1) +
        ' 轮；杀妖王本体不算，妖王一倒/天火/反伤/灼烧也不算），达成赏宝箱与金币', true);
    } else if (e.type === 'sweep_half') {
      // 过半：只报进度，用普通提示，别和达成混成同一件事。
      pushToast('扫庭诀：已在妖王眼前清掉 ' + (e.got || 0) + '/' + (e.need || 0) + ' 只杂妖', false);
    } else if (e.type === 'sweep_done') {
      // 达成：报清杂妖数与落点，与前面四十一件同一口径。
      pushToast('扫庭诀成！妖王眼前清掉 ' + (e.got || 0) +
        ' 只杂妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'sweep_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('扫庭诀到期：还差 ' + (e.left || 0) + ' 只杂妖，赏金散去', false);
    } else if (e.type === 'intercept_start') {
      // 截妖诀（产品第 100 轮）：目标制零实体第四十三件——第一次给妖物计「出生年龄」。
      // ★一次说清四件事：多久 / 出生几秒内 / 要收几只 / 达成给什么。
      pushToast((C.INTERCEPT ? C.INTERCEPT.name : '截妖诀') + '：' + (e.sec || 0) +
        ' 秒内抢在妖物出生 ' + (e.fresh || 6) + ' 秒内、用真兵器收掉 ' +
        (e.need || 0) + ' 只才算（第 ' + (e.round || 1) +
        ' 轮；等它走近、天火/反伤/灼烧都不算），达成赏宝箱与金币', true);
    } else if (e.type === 'intercept_half') {
      // 过半：只报进度，用普通提示，别和达成混成同一件事。
      pushToast('截妖诀：已趁早收掉 ' + (e.got || 0) + '/' + (e.need || 0) + ' 只新妖', false);
    } else if (e.type === 'intercept_done') {
      // 达成：报清截妖数与落点，与前面四十二件同一口径。
      pushToast('截妖诀成！趁早收掉 ' + (e.got || 0) +
        ' 只新妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'intercept_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('截妖诀到期：还差 ' + (e.left || 0) + ' 只刚刷出来的妖，赏金散去', false);
    } else if (e.type === 'lone_start') {
      // 独行诀（产品第 101 轮）：目标制零实体第四十四件——第一次奖励「把落单的妖点掉」。
      // ★一次说清四件事：多久 / 多近算落单 / 要收几只 / 达成给什么。
      pushToast((C.LONE ? C.LONE.name : '独行诀') + '：' + (e.sec || 0) +
        ' 秒内收掉 ' + (e.need || 0) + ' 只落单的妖（身边 ' + (e.radius || 150) +
        ' 内有别的妖就不算），达成赏宝箱与金币（第 ' + (e.round || 1) + ' 轮；天火/反伤/灼烧不算）', true);
    } else if (e.type === 'lone_half') {
      // 过半：只报进度，用普通提示，别和达成混成同一件事。
      pushToast('独行诀：已收掉 ' + (e.got || 0) + '/' + (e.need || 0) + ' 只落单妖', false);
    } else if (e.type === 'lone_done') {
      // 达成：报清独行数与落点，与前面四十三件同一口径。
      pushToast('独行诀成！收掉 ' + (e.got || 0) +
        ' 只落单妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'lone_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('独行诀到期：还差 ' + (e.left || 0) + ' 只落单妖，赏金散去', false);
    } else if (e.type === 'concert_start') {
      // 合兵诀（产品第 102 轮）：目标制零实体第四十五件——第一次奖励「换兵器配合」。
      // ★一次说清四件事：多久 / 同一只妖要吃几种真兵器 / 要收几只 / 达成给什么。
      pushToast((C.CONCERT ? C.CONCERT.name : '合兵诀') + '：' + (e.sec || 0) +
        ' 秒内让同一只妖先吃 ' + (e.sources || 2) + ' 种真兵器、再亲手收掉 ' +
        (e.need || 0) + ' 只才算（第 ' + (e.round || 1) +
        ' 轮；天火/反伤/灼烧不算），达成赏宝箱与金币', true);
    } else if (e.type === 'concert_half') {
      // 过半：只报进度，用普通提示，别和达成混成同一件事。
      pushToast('合兵诀：已合兵收掉 ' + (e.got || 0) + '/' + (e.need || 0) + ' 只妖', false);
    } else if (e.type === 'concert_done') {
      // 达成：报清合兵数与落点，与前面四十四件同一口径。
      pushToast('合兵诀成！用两种兵器合收 ' + (e.got || 0) +
        ' 只妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'concert_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('合兵诀到期：还差 ' + (e.left || 0) + ' 只合兵斩获，赏金散去', false);
    } else if (e.type === 'forms_start') {
      // 万象诀（产品第 103 轮）：目标制零实体第四十六件——第一次奖励「打法广度」。
      // ★一次说清四件事：多久 / 要几种形态 / 只认到期那一刻 / 达成给什么。
      //   ★同一形态多把只算一种，组合技/被动/队友都不算，避免玩家误会成"多带几把就行"。
      pushToast((C.FORMS ? C.FORMS.name : '万象诀') + '：' + (e.sec || 0) +
        ' 秒后清点你自己的兵器槽，至少有 ' + (e.need || 0) +
        ' 种不同攻击形态才算（第 ' + (e.round || 1) +
        ' 轮；同一形态多把只算一种，组合技/被动/队友不算；只认到期那一刻），达成赏宝箱与金币', true);
    } else if (e.type === 'forms_done') {
      // 达成：报清形态数与落点，与前面四十五件同一口径。
      pushToast('万象诀成！凑齐 ' + (e.got || 0) +
        ' 种攻击形态，宝箱与金币已落在脚下', true);
    } else if (e.type === 'forms_fail') {
      // 到期：★不责备玩家——只陈述"还差几种"这个事实。
      pushToast('万象诀到期：还差 ' + (e.left || 0) + ' 种攻击形态，赏金散去', false);
    } else if (e.type === 'synergy_start') {
      // 同心诀（产品第 104 轮）：目标制零实体第四十七件——第一次只奖励组合技收妖。
      // ★一次说清：多久 / 要几只 / 只认真组合技 / 达成给什么；
      //   基础兵器、进化兵器、天火白送、反伤、灼烧都不算，别让玩家误会平A也能交差。
      pushToast((C.SYNERGY ? C.SYNERGY.name : '同心诀') + '：' + (e.sec || 0) +
        ' 秒内用组合技亲手收掉 ' + (e.need || 0) + ' 只妖（第 ' + (e.round || 1) +
        ' 轮；只认组合技，基础兵器/进化兵器/天火/反伤/灼烧都不算），达成赏宝箱与金币', true);
    } else if (e.type === 'synergy_done') {
      // 达成：报清收妖数与落点，与同族逐条对齐。
      pushToast('同心诀成！用组合技收掉 ' + (e.got || 0) +
        ' 只妖，宝箱与金币已落在脚下', true);
    } else if (e.type === 'synergy_fail') {
      // 到期：★不责备玩家——只陈述"还差几只"这个事实。
      pushToast('同心诀到期：还差 ' + (e.left || 0) +
        ' 只组合技斩获，赏金散去', false);
    } else if (e.type === 'foundation_start') {
      // 筑基诀（产品第 105 轮）：目标制零实体第四十八件——第一次奖励「被动广度」。
      // ★一次说清四件事：多久 / 要几种被动 / 只认到期那一刻 / 达成给什么。
      //   重复被动只算一种，兵器/组合技/队友都不算，别让玩家误会堆等级就行。
      pushToast((C.FOUNDATION ? C.FOUNDATION.name : '筑基诀') + '：' + (e.sec || 0) +
        ' 秒后清点你自己的被动格，至少有 ' + (e.need || 0) +
        ' 种不同被动才算（第 ' + (e.round || 1) +
        ' 轮；重复被动只算一种，兵器/组合技/队友不算；只认到期那一刻），达成赏宝箱与金币', true);
    } else if (e.type === 'foundation_done') {
      // 达成：报清被动种数与落点，与同族逐条对齐。
      pushToast('筑基诀成！凑齐 ' + (e.got || 0) +
        ' 种被动，宝箱与金币已落在脚下', true);
    } else if (e.type === 'foundation_fail') {
      // 到期：★不责备玩家——只陈述"还差几种"这个事实。
      pushToast('筑基诀到期：还差 ' + (e.left || 0) +
        ' 种被动，赏金散去', false);
    } else if (e.type === 'resurge_start') {
      // 回春诀（产品第 106 轮）：目标制零实体第四十九件——第一次奖励「救回来」。
      // ★一次说清：多久 / 低血线 / 安全线 / 要救回几次 / 达成给什么；
      //   高血一路满不算、同一段低血只算一次，别让玩家误会站着也能刷。
      pushToast((C.RESURGE ? C.RESURGE.name : '回春诀') + '：' + (e.sec || 0) +
        ' 秒内跌到 ' + Math.round((e.low || 0.3) * 100) + '% 血以下再回到 ' +
        Math.round((e.high || 0.7) * 100) + '% 以上 ' + (e.need || 0) +
        ' 次才算（第 ' + (e.round || 1) +
        ' 轮；同一段低血只算一次，高血一路满不算），达成赏宝箱与金币', true);
    } else if (e.type === 'resurge_done') {
      // 达成：报清救回次数与落点，与同族逐条对齐。
      pushToast('回春诀成！救回 ' + (e.got || 0) +
        ' 次，宝箱与金币已落在脚下', true);
    } else if (e.type === 'resurge_fail') {
      // 到期：★不责备玩家——只陈述"还差几次"这个事实。
      pushToast('回春诀到期：还差 ' + (e.left || 0) +
        ' 次救回，赏金散去', false);
    } else if (e.type === 'lantern') {
      // 引魂灯（第四十六轮）：全项目第一个**要求一条路线**的点位（一次三盏、散在三个方向）。
      // 【提示条必须一次说清四件事】几盏、往哪走、多久、点齐给什么 ——
      //   只说「引魂灯亮起」的话，玩家会以为地上只有一盏，走到那一盏就停下，
      //   然后看着另外两盏在视野外悄悄熄灭（而"没拿到"不会有任何惩罚提示）。
      //   「走过去就点着」也必须说：它是唯一一个**不停留**的点位，
      //   玩家刚从灵泉那边过来，很容易以为要站桩。
      // ★数字全部从 const.js 现算：表一调，提示跟着变。
      const LN = C.LANTERN || { count: 3, lifeSec: 26, chest: 2, startSec: 0 };
      pushToast('引魂灯亮起：' + (e.count || LN.count) + ' 盏散在三个方向，走过去就点亮，'
        + (e.sec || LN.lifeSec) + ' 秒内点齐得 ' + LN.chest + ' 个宝箱', true);
    } else if (e.type === 'lantern_lit') {
      // 点着一盏：只报进度。★用 false（普通提示）—— 它不是奖励，是"还差几盏"的路标，
      //   用强调色会把它和"点齐"那一下混成同一件事。
      const left = e.left || 0;
      pushToast('引魂灯 ' + (e.lit || 1) + '/' + (e.total || 3) + '：还差 ' + left + ' 盏', false);
    } else if (e.type === 'lantern_done') {
      // 点齐：三段信息缺一不可 —— 拿到了什么（宝箱/金币）、脚下那一下是什么（冲击）。
      // 不说冲击的话，玩家会以为「齐了只是掉东西」，于是下次不会靠这一步清身边的怪。
      pushToast('三灯齐亮！冲击荡开 ' + (e.chest || 0) + ' 个宝箱与金币已落地', true);
    } else if (e.type === 'levelup') {
      ui.screen = 'levelup';
      ui.pendingLevels = (e.pendingLevels !== undefined) ? e.pendingLevels
        : (ONLINE ? 1 : world.pendingLevels);
    } else if (e.type === 'dead') {
      // 单机：阵亡就是这一局的结局，切结算界面。
      // 联机：世界照常跑，倒计时结束会自动复活 —— 界面不切屏，
      //       只靠 hud.reviveLeft 浮出一层「N 秒后复活」，别把战场挡住。
      if (!ONLINE) ui.screen = 'result';
      console.log('[game] 玩家阵亡，等级=' + hud.level + ' 击杀=' + hud.kills +
        (ONLINE ? '（' + (e.reviveIn || 0) + ' 秒后复活）' : ''));
    } else if (e.type === 'revive') {
      pushToast('你已复活，注意走位', false);
      console.log('[game] 复活，本局已倒下 ' + (e.deaths || 0) + ' 次');
    } else if (e.type === 'timeout') {
      // ★剧情关专属：时间到但首领还没打完。
      //   这个事件必须与 'won' 分开 —— 复用 'won' 会让玩家看到「通 关」两个字，
      //   可他明明没打倒首领。它是这一关唯一的失败条件，得说清楚。
      if (!ONLINE) ui.screen = 'result';
      console.log('[story] 时间到，首领「' + (hud.bossName || '首领') + '」未被击败 → 未通过');
    } else if (e.type === 'won') {
      if (!ONLINE) ui.screen = 'result';
      // ★剧情模式：通关要**先记进度再切结算屏**。
      //   顺序反了的话结算屏上的「下一关」按钮会因为「进度还没写」而判成未解锁。
      //   记进度只在单机（联机没有剧情：modId 恒为 vanilla，storyStage 为 null）。
      if (storyStage && STORY) {
        const isNew = STORY.markCleared(modId, realStageId, e.time || world.time);
        console.log('[story] 第 ' + storyStage.no + ' 关「' + storyStage.name + '」通关' +
          (isNew ? '（首次）' : '（重打）'));
      }
      console.log('[game] 通关，等级=' + hud.level + ' 击杀=' + hud.kills);
    } else if (e.type === 'ally_join') {
      pushToast((e.name || '队友') + ' 加入了战斗', false);
    } else if (e.type === 'ally_left') {
      pushToast((e.name || '队友') + ' 离开了战斗', false);
    } else if (e.type === 'auto_choose') {
      // 升级面板放太久被服务端代选了（防「卡面板 = 永久无敌」那招）。
      // 【必须顺手把面板收掉】不清的话服务端已经代选完了、面板却还挂在屏幕上，
      // 玩家再点一下才发现「点了没用」（服务端那边他早就不在升级态了）。
      // 如果还有待选的等级，服务端随后会再推一个 levelup 事件，面板会重新弹出来。
      if (ui.screen === 'levelup') ui.screen = 'playing';
      pushToast('超时未选，系统已替你选', false);
    }
  }

  // ============================================================
  // HUD 同步
  // ============================================================

  // 单机：HUD 自己算；联机：服务端下发。两条路最终都汇进 applyHud()，
  // 界面逻辑只维护一份 —— 这也是「服务端用同一份 getHud」带来的便宜。
  function syncHud() {
    applyHud(SIM.getHud(world));
  }

  // ============================================================
  // 山海榜：局外成长（第三十六轮）
  // ============================================================

  // 把山海谱的等级折成 sim 认识的纯数值。没点过任何天赋时返回 null，
  // 让世界对象保持干净（也方便对比「有天赋 / 没天赋」的两种行为）。
  function metaBonus() {
    if (!PROGRESS || !CODEX) return null;
    const b = CODEX.talBonus(PROGRESS.talentLevels());
    if (!b.hp && !b.dmgMul && !b.speedMul && !b.pickupMul && !b.cdMul && !b.gold) return null;
    return {
      hp: b.hp, dmgMul: b.dmgMul, speedMul: b.speedMul,
      pickupMul: b.pickupMul, cdMul: b.cdMul, gold: b.gold
    };
  }

  // 本局入账（单机 + 剧情）。★同一局只能算一次 ——
  // 结算屏每帧都在，重复调用会把灵玉与图鉴计数翻好几倍。
  // 用 ui.runExtra.ready 当哨兵；startMatch 时重置。
  function settleRun() {
    if (ONLINE || !world || !world.player || ui.runExtra.ready) return;
    const sum = SIM.runSummary(world, world.player);

    // 局志要显示「角色 / 地图 / 难度」的名字，sim 只给 id —— 这里从 hud 补上。
    // ★必须用 hud 的名字而不是自己拼：剧情模式的名字来自关卡的 nameTable
    //   （同一只妖在不同章节叫法不同），拼错了图鉴与局志就对不上。
    sum.charName = hud.charName || '';
    sum.mapName = hud.mapName || '';
    sum.diffName = hud.diffName || '';
    sum.state = hud.state === 'won' ? 'won' : (hud.state === 'failed' ? 'failed' : 'dead');
    // 悬赏令 id 随结算一起交给存档层；联机 / 剧情分支里 runBountyId 本来就是空串。
    sum.bountyId = runBountyId;

    // 伤害构成：把 id 翻成中文名并算占比。
    // ★占比用「本局总伤害」当分母，而不是「列表里最大的一项」——
    //   否则「前几项占比加起来才 60%」看着像丢数据。
    const total = sum.dmgDealt || 1;
    const list = [];
    for (let i = 0; i < sum.dmgList.length; i++) {
      const one = sum.dmgList[i];
      list.push({
        src: one.src,
        name: CODEX ? CODEX.srcLabel(one.src) : one.src,
        dmg: one.dmg,
        pct: Math.max(1, Math.round(one.dmg / total * 100))
      });
    }

    // ★只留前 7 项，其余并成「其它」：后期武器 + 组合技能有十几项，
    //   全列出来会把结算面板顶出手机屏幕（而这个面板必须能在一屏内看完）。
    if (list.length > 7) {
      let rest = 0;
      for (let i = 7; i < list.length; i++) rest += list[i].dmg;
      list.length = 7;
      list.push({
        src: 'other',
        name: '其它',
        dmg: rest,
        pct: Math.max(1, Math.round(rest / total * 100))
      });
    }

    // 存档入账（灵玉、图鉴、武器精通、成就）。PROGRESS 缺失时降级为空结果，
    // 结算页只是不显示那两块，不会因为存档层没加载上而报错。
    const r = PROGRESS ? PROGRESS.settle(sum) : { jade: 0, newAch: [] };

    ui.runExtra = {
      ready: true,
      jade: r.jade || 0,
      newAch: r.newAch || [],
      dmgList: list,
      total: sum.dmgDealt,
      // 今日试炼 / 山海周历 / 山海月令 / 逐日誓的达成回执，
      // 只在这条分支里填；联机结算分支永远留空。
      daily: r.daily || null,
      weekly: r.weekly || null,
      season: r.season || null,
      streak: r.streak || null,
      bestiary: r.bestiary || null,
      comeback: r.comeback || null,
      duel: r.duel || null,
      bounty: r.bounty || null
    };
    console.log('[codex] 本局入账：灵玉 +' + (r.jade || 0) +
      '，伤害来源 ' + list.length + ' 项，新成就 ' + ((r.newAch || []).length) + ' 个');
  }


  // 联机局的局志（第三十七轮 · 我的档案要能算准「总对局」）。
  // 【为什么也要记】以前只有单机会入账，玩家打完联机回到大厅，档案里一局都没多，
  //   看起来像「战绩坏了」。这里只记局志与累计（击杀/金币/时长），
  //   **不发灵玉、不判成就** —— 那条成长线属于单机与剧情（见 progress.settle 的 opts.online）。
  // 【数据从哪来】联机时 HUD 是服务端下发的，结算那一下还没被清掉，
  //   所以 hud 里的数字就是这一局的最终值；伤害构成与图鉴明细服务端不下发，只能空着。
  function settleOnlineRun() {
    if (!ONLINE || ui.runExtra.ready || ui.spectating) return;
    if (!hud.time && !hud.kills) return;      // 还没收到过 HUD，别记一条全 0 的假局
    const sum = {
      kills: hud.kills || 0,
      gold: hud.gold || 0,
      level: hud.level || 0,
      wave: hud.wave || 0,
      time: hud.time || 0,
      dmgDealt: hud.dmgDealt || 0,
      weapons: hud.weapons || [],
      combos: (hud.combos || []).length,
      charName: hud.charName || '',
      mapName: hud.mapName || '',
      diffName: hud.diffName || '',
      won: hud.state === 'won',
      state: hud.state === 'won' ? 'won' : 'dead',
      campaign: false
    };
    const r = PROGRESS ? PROGRESS.settle(sum, { online: true }) : null;
    ui.runExtra = {
      ready: true,
      jade: 0,
      newAch: [],
      dmgList: [],
      total: sum.dmgDealt,
      // 联机结算不读日课 / 周历 / 月令 / 逐日誓 / 妖谱初见 / 归山礼 / 斗将台回执（联机局都不算）
      daily: null,
      weekly: null,
      season: null,
      streak: null,
      bestiary: null,
      comeback: null,
      duel: null,
      online: true
    };
    console.log('[codex] 联机局已记入局志：击杀 ' + sum.kills + '、波次 ' + sum.wave +
      '（联机不发灵玉）', r ? '' : '（存档层没加载上）');
  }


  // 调试用的「界面预览」窗口：在这之前 HUD 用脚本塞进去的那份数据，
  // 忽略服务端下发。存在的理由很实际 —— 想看一眼「阵亡倒计时」这种界面，
  // 只能站着等怪把自己打死；而如果只是塞一份假 HUD，服务端 10Hz 的真 HUD
  // 下一拍就把它覆盖回去了，界面根本来不及显示（自动化会偶发失败）。
  // 只有 ?debug=1 下的 VS_GAME.fakeHud 能设置它，而且到点自动失效。
  let hudPreviewUntil = 0;

  function applyHud(h) {
    if (Date.now() < hudPreviewUntil) return;
    hud.state = h.state;
    hud.wave = h.wave;
    hud.level = h.level;
    hud.exp = h.exp;
    hud.expNext = h.expNext;
    hud.hp = h.hp;
    hud.maxHp = h.maxHp;
    hud.kills = h.kills;
    hud.gold = h.gold;
    hud.dmgDealt = h.dmgDealt;
    hud.mobCount = h.mobCount;
    hud.charName = h.charName;

    // 难度：整局不变，只在变了的时候写响应式（每帧写一遍会让 HUD 白重渲染）
    const did = h.diffId || '';
    if (did !== hud.diffId) hud.diffId = did;
    const dnm = h.diffName || '';
    if (dnm !== hud.diffName) hud.diffName = dnm;
    const msec = h.matchSec || 0;
    if (msec && msec !== hud.matchSec) hud.matchSec = msec;

    // 阵亡倒计时：活着时恒为 0，只有真在数秒时才写响应式 ——
    // 不然每帧往上写一遍，复活倒计时那层会被无谓地重渲染。
    const rv = h.reviveLeft || 0;
    if (rv !== hud.reviveLeft) hud.reviveLeft = rv;
    const dt2 = h.deaths || 0;
    if (dt2 !== hud.deaths) hud.deaths = dt2;

    // 金币余额与商店状态。**同样按「变了才写」**——
    // shopGold 在单机里每帧都会从 getHud 回来，无脑写会让整个暂停面板每帧重渲染，
    // 而暂停面板里恰好还放着商店与角色数据两块（重渲染代价不小）。
    const sg = h.shopGold || 0;
    if (sg !== hud.shopGold) hud.shopGold = sg;
    const bs = h.buffStacks || 0;
    if (bs !== hud.buffStacks) hud.buffStacks = bs;
    // 角色详细数据：按签名比对（属性变动很频繁——每次升级都变，
    // 但也不该每帧重建对象）
    const d = h.detail;
    if (d) {
      const dsig = [d.maxHp, d.armor, d.speed, d.dmgMul, d.cdMul, d.rangeMul,
        d.pickupMul, d.expMul, d.goldMul, d.crit, d.exec, d.regen, d.killHeal, d.thorns].join(',');
      if (dsig !== lastDetailSig) {
        lastDetailSig = dsig;
        hud.detail = d;
      }
    }

    // ---------- 剧情字段（第十五轮）----------
    // ★★这里是一个**逐字段白名单**，而白名单的坑是「加了字段忘了加进来」——
    //   表现是模板里读到 undefined：章节标不显示、卷尾是空的，而**不报错**。
    //   （同一个坑在这个项目里出现过三次：emitRoom 的头像 / 难度 / 地图。）
    //   所以凡是 getHud 新增的剧情字段，必须同时在这里补一行。
    //   这些值在一关之内是常量，用签名比对写一次就够，不必每帧赋。
    const campSig = (h.modId || '') + '|' + (h.campaign ? 1 : 0) + '|' + (h.stageNo || 0) + '|' +
      (h.stageName || '') + '|' + (h.mapName || '') + '|' + (h.coda || '') + '|' +
      (h.bossName || '') + '|' + (h.stageWaveTotal || 0) + '|' +
      (h.ended ? 1 : 0) + '|' + (h.timeout ? 1 : 0);
    if (campSig !== lastStorySig) {
      lastStorySig = campSig;
      hud.modId = h.modId || 'vanilla';
      // ★地图名走服务端/世界给的（已经过名字表），**不要**再用 world.map.name ——
      //   那是数据表本名，剧情模式下会显示成「血色回廊」而不是「血霞回廊」。
      hud.mapName = h.mapName || hud.mapName || '';
      hud.campaign = !!h.campaign;
      hud.stageNo = h.stageNo || 0;
      hud.stageName = h.stageName || '';
      hud.epigraph = h.epigraph || '';
      hud.coda = h.coda || '';
      hud.bossName = h.bossName || '';
      hud.stageWaveTotal = h.stageWaveTotal || 0;
      // ★这两个必须在这里赋 —— 它们的值进了上面的签名，如果只进签名不赋值，
      //   以后有人读 hud.ended 会永远拿到初始的 false（**不报错**，只是恒假）。
      //   收尾那一刻它俩会跟着 state 一起变，所以写在这里就够。
      hud.ended = !!h.ended;
      hud.timeout = !!h.timeout;
    }

    // 倒计时只在整秒变化时才写响应式（见上面 lastSec 的说明）
    const secNow = Math.floor(h.time);
    if (secNow !== lastSec) {
      lastSec = secNow;
      hud.time = h.time;
      hud.timeLeft = h.timeLeft;
    }

    // 数组类型按签名比对后再赋值：每帧无脑替换会让 Vue 一直重渲染槽位列表
    const sig = h.weapons.map(function (x) { return x.id + x.level; }).join(',') + '|' +
      h.passives.map(function (x) { return x.id + x.level; }).join(',') + '|' +
      // 组合技也进签名：它和武器一样是持续输出源，解锁/升级时要刷新槽位列表
      (h.combos || []).map(function (x) { return x.id + x.level; }).join(',');
    if (sig !== lastSlotSig) {
      lastSlotSig = sig;
      hud.weapons = h.weapons;
      hud.passives = h.passives;
      hud.combos = h.combos || [];
    }

    // 关卡名：整关不变，变了才写响应式（与难度同一个处理）
    const sn = h.stageName || '';
    if (sn !== hud.stageName) hud.stageName = sn;

    // 升级候选只在面板出现时才需要同步
    if (h.state === 'levelup' && h.choices !== lastChoices) {
      lastChoices = h.choices;
      hud.choices = h.choices;
    }

    // Boss 血条：血量每帧都在动，但只有「名字 + 血量」真变了才值得写响应式
    const b = h.boss;
    const bSig = b ? (b.name + '#' + b.hp + '/' + b.maxHp) : '';
    if (bSig !== lastBossSig) {
      lastBossSig = bSig;
      hud.boss = b;
    }

    // 赤月天象（第三十九轮）。
    // ★★这一段是**必须补的白名单**：getHud 加了字段、applyHud 不补，
    //   表现就是「天幕永远不出现」，而且一句错都不报（本项目同一个坑踩过三次：
    //   emitRoom 的头像 / 难度 / 地图）。所以新字段一律在这里显式读一遍。
    // 只在翻转时写响应式：天幕的开关是 class，每帧无脑写会让整层反复重渲染。
    const moonNow = h.moon ? 1 : 0;
    if (moonNow !== (ui.moonOn ? 1 : 0)) {
      ui.moonOn = moonNow === 1;
    }
    // 剩余秒数按 0.1 秒对齐（服务端就是这么发的），变了才写。
    const ml = moonNow ? (h.moonLeft || 0) : 0;
    if (ml !== ui.moonLeft) ui.moonLeft = ml;

    // 调试浮层只在 ?debug=1 时存在；非调试下这四个响应式赋值纯属浪费，
    // 它们每帧都变，会把整块调试面板跟着重渲染一次。
    if (DEBUG) {
      ui.tick = world.tick;
      ui.fps = renderer.getFps();
      ui.drawn = renderer.stat.drawn;
      ui.total = renderer.stat.total;
      ui.drawMs = renderer.stat.drawMs;
    }
    // 自己该升级了：把面板推出来。
    // 单机的待选次数挂在世界对象上；联机时 world 是快照拼出来的、没有这个字段，
    // 就先按 1 次算 —— 选完服务端会把新的 hud 再推过来，面板会跟着续上。
    if (h.state === 'levelup') {
      ui.pendingLevels = (h.pendingLevels !== undefined) ? h.pendingLevels
        : (ONLINE ? 1 : world.pendingLevels);
    }
  }

  // ============================================================
  // 主循环
  // ============================================================

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (!world) return;

    renderer.tickFps(now);

    // ---------------- 联机：世界不在这里推进 ----------------
    // 本机只做两件事：上行方向、把最近一帧快照画出来。逻辑全在服务端。
    if (ONLINE) {
      if (net.state === 'playing') sendInput(now);

      if (net.snap && net.snap.players && net.snap.players.length) {
        const w = applySnap(net.snap);
        // 插值：快照里的 px/py 就是上一 tick 的位置，按「距收到这一帧过了多久 ÷
        // 期望间隔」在两者之间插。快照 20Hz、渲染 60fps，不插值会有明显的 20Hz 抖动。
        const alpha = Math.min(1, (now - net.snapAt) / net.snapInterval);
        renderer.draw(w, alpha, input);
      } else {
        // 还没收到第一帧快照：刷新一下输入免得按键状态卡住，画面留黑即可
        input.update();
      }

      ui.netSnaps = net.snapCount;
      ui.netKb = Math.round(net.snapBytes / 1024);
      // 重连提示：只在状态真的变了才写响应式（每帧写会把顶栏重渲染 60 次）
      if (ui.netReconnecting !== net.reconnecting) ui.netReconnecting = net.reconnecting;
      if (ui.netRetry !== net.retry) ui.netRetry = net.retry;
      if (DEBUG) {
        ui.tick = net.snap ? net.snap.tick : 0;
        ui.fps = renderer.getFps();
        ui.drawn = renderer.stat.drawn;
        ui.total = renderer.stat.total;
        ui.drawMs = renderer.stat.drawMs;
      }
      return;   // 联机不走下面那套固定步长逻辑
    }

    // 只有「进行中」才推进逻辑；暂停 / 升级面板 / 结算都冻结世界
    // ★结算入账放在这里：屏幕刚切到 result 的那一帧算一次（settleRun 内部有哨兵）。
    //   放在事件处理里要写三处（阵亡 / 通关 / 未通过），漏一处就少一次入账。
    if (ui.screen === 'result' && !ui.runExtra.ready) settleRun();

    const running = ui.screen === 'playing' && world.state === 'playing';

    if (running) {
      if (lastNow === 0) lastNow = now;
      let dt = now - lastNow;
      lastNow = now;

      // 切标签页回来时 dt 可能是几秒，直接钳住
      if (dt > 250) dt = 250;

      // ★★倍速就改在这一行：把「这一帧经过的真实时间」乘上倍速再累加。
      //   世界时间因此走得更快 —— 倒计时、波次、升级节奏、怪的行动全都跟着快，
      //   也就是「整体速度加快、时间也变快」。
      //
      //   【为什么乘在这里，而不是改 STEP_MS】STEP_MS 是逻辑的**固定步长**（1/20 秒），
      //   动它等于把每一步的物理量都改掉（移动距离、攻击间隔、击退距离全乱）。
      //   乘在「时间入口」上，逻辑层一步没变，只是单位真实时间内跑的步数变多。
      //   这也保证了「加速后手感一致、只是快」——而不是变成另一个游戏。
      const speed = gameSpeed();
      acc += dt * speed;
      let steps = 0;
      // ★补帧上限只按倍速**小幅放宽**（+speed），不要乘倍数放大：
      //   60fps 下 ×4 每帧也只需要 4×16.7/50 ≈ 1.33 步，+speed 完全够；
      //   若写成 MAX_CATCHUP_STEPS * speed（×4 = 20 步），一帧最多能跑
      //   1 秒游戏时间，卡顿时的峰值反而更危险。掉帧追不上时就让游戏时间落后一点，
      //   这是合理的降级（感觉是「加速没那么明显」），而不是卡死。
      const maxSteps = MAX_CATCHUP_STEPS + speed;
      while (acc >= STEP_MS && steps < maxSteps) {
        SIM.step(world, input.update());
        acc -= STEP_MS;
        steps += 1;
        // 中途弹出升级面板就停，本帧不再继续推进
        if (world.state !== 'playing') break;
      }
      // 补步到上限说明严重掉帧，把欠账清掉
      if (steps >= maxSteps) acc = 0;
    } else {
      // 非运行态仍要刷新输入，否则松手后键盘状态会卡住
      input.update();
      lastNow = 0;
    }

    consumeEvents();

    // ---------- 状态收敛保险（单机）----------
    // 【为什么必须有这一层】
    // 「世界要不要推进」用的是 running = (screen==='playing' && world.state==='playing')，
    // 而「该显示哪个面板」用的是各面板自己的 screen 值。
    // 这是**两套判断**：只要上游某条路径改了 world.state 却漏了同步 screen
    // （或反过来），玩家看到的就是「游戏停住了，但屏幕上没有任何界面」——
    // 除了刷新页面没有别的出路。用户报障的「按暂停会暂停、但没有弹出暂停面板」
    // 正是这个症状。
    //
    // 这里做一次兜底：**世界不推进时，必须有一个可见面板**。
    // 一旦发现世界停了而界面还停在 playing，立刻补上正确的面板，
    // 并往 console 留一条取证日志（这样下次真出问题，能直接看出是哪条路径漏了同步，
    // 而不是只能靠用户描述猜）。★排查类日志用 console.warn 而不是 error：
    // 它是「自愈了但值得关注」，不是崩溃。
    if (world.state !== 'playing' && ui.screen === 'playing') {
      const want = world.state === 'levelup' ? 'levelup' : 'result';
      console.warn('[game] 世界已停（world.state=' + world.state +
        '）但界面停在 playing —— 已自动纠正为「' + want + '」。' +
        '若反复出现，请检查是哪条路径改了 world.state 却漏同步 ui.screen。');
      ui.screen = want;
      lastNow = 0;
      acc = 0;
    }

    // 插值系数：acc 在一步内的进度。暂停/结束时直接用 1 显示最终位置
    const alpha = running ? Math.max(0, Math.min(1, acc / STEP_MS)) : 1;
    renderer.draw(world, alpha, input);

    syncHud();
    // ★必须在 syncHud 之后：读的是这一帧刚同步的 HUD，否则达标提示会慢一拍。
    tickBounty();

    // 音效按「刚同步完的 hud」做差分：击杀 / 掉血 / 升级 / 捡钱。
    // ★只在真正在打的时候算，暂停与结算界面不建立基线，回来才不会误播一串。
    if (SFX) SFX.onFrame(hud, ui.screen === 'playing' && !ui.spectating);

    // 技能全练满后自动领补给。
    // ★必须放在 syncHud() **之后**：它读的是刚同步过来的 hud.choices，
    //   放前面会永远慢一帧 —— 表现是「面板先闪一下再消失」，看起来像 bug。
    maybeAutoSupply();
  }

  // ============================================================
  // 启动
  // ============================================================

  function boot() {
    const canvas = document.getElementById('game-canvas');

    renderer = createRenderer(canvas, { debug: DEBUG });
    renderer.resize();

    input = createInput(canvas);
    input.attach();
    input.onPause = function () {
      // 【图鉴优先】开着图鉴时 Esc 只收图鉴，不去动 screen。
      // 少了这一句，玩家连按两下 Esc 会发现「图鉴关了、菜单又开了」——
      // 一次按键干了两件事，手感上像是界面自己在乱动。
      if (ui.helpOpen) {
        closeHelp();
        return;
      }
      // 联机：Esc 只开/关那个「不冻结世界的菜单」，不能走暂停
      if (ONLINE) {
        if (ui.screen === 'playing' || ui.screen === 'menu') togglePause();
        return;
      }
      // 单机：升级面板与结算时不响应暂停，避免状态互相覆盖。
      //
      // ★★但必须**给反馈**，不能静默忽略 —— 这是用户报障的真正来源：
      //   「按暂停，会暂停，但没有弹出暂停面板」。
      //   实测复现：玩家在**升级三选一**打开时按 Esc（手机上则是点暂停按钮，
      //   但那时候按钮本来就不显示）——
      //     ① 世界早就被升级面板冻住了 → 玩家感到「确实暂停了」
      //     ② 屏幕上显示的是升级面板，不是暂停面板 → 「没有弹出暂停面板」
      //     ③ 而 onPause 直接 return，连个提示都没有 → 「按了没反应，是坏了吗」
      //   三件事叠起来就是那条报障。修法不是「让两个面板叠在一起」
      //   （项目踩过「叠成两层 UI」的坑），而是**明确告诉玩家为什么**。
      if (ui.screen === 'playing' || ui.screen === 'paused') {
        togglePause();
        return;
      }
      if (ui.screen === 'levelup') {
        pushToast('正在选择升级，选完就能暂停', false);
        console.log('[game] 暂停被忽略：当前在升级面板（世界已冻结，无需再暂停）');
      } else if (ui.screen === 'result') {
        pushToast('这一局已经结束了', false);
        console.log('[game] 暂停被忽略：当前在结算界面');
      }
    };
    input.onRestart = function () {
      if (ui.screen !== 'result' && ui.screen !== 'paused') return;
      // 联机不能「本地重开」：世界在服务端，本地重开等于自己单开一个新世界。
      // 正确姿势是回大厅重新进房。
      if (ONLINE) backToLobby();
      else restart();
    };

    // 调试句柄：加了 ?debug=1 才挂到 window 上，供人工在 console 里查状态，
    // 也供自动化脚本读取运行时数据。
    // 之所以必须自己暴露：Vue 的打包版里 app._instance 恒为 null，
    // 从 #hud.__vue_app__ 根本拿不到组件实例（typeof null === 'object'，很容易误判）。
    if (DEBUG) {
      window.VS_GAME = {
        ui: ui,
        hud: hud,
        // 战况记录的入口与上限：供自动化脚本验证「不消失 / 到上限丢最旧的」。
        // ★走 pushToast 这个真入口，别在测试里直接改 ui.logs —— 那样验不到
        //   「事件 → 文案 → 记录」这条真链路。
        pushLog: pushToast,
        logKeep: LOG_KEEP,
        // 联机时对外暴露的是「从快照拼出来的那个世界」，
        // 本地那个 world 在联机下只负责铺背景，tick 永远不动。
        get world() { return ONLINE ? onlineWorld : world; },
        // 渲染器也放出来：tools/renderbench.js 要直接批量调 draw() 量耗时
        get renderer() { return renderer; },
        // 节拍横条的调试入口：供自动化脚本（tools/storycheck.js）验证
        // 「节拍与 Boss 血条不重叠」。不暴露的话没法在断言里控制它出现的时间点 ——
        // 它只播一次、6 秒后消失，靠 sleep 去撞那个窗口是「看运气」的测试。
        // 与 fakeHud 同一个理由：测试要能主动制造状态，而不是等状态自己来。
        storyLine: function (line) { showStoryLine(line); },
        // tick 要看「真正在推进的那个世界」：联机在服务端推进，值在快照里，
        // 而本地那个 world.tick 永远是 0 —— 早先直接读 world.tick，导致联机下
        // 自动化断言看到 tick=0，误判成「世界没动」。
        get tick() { return ONLINE ? (onlineWorld ? onlineWorld.tick : 0) : (world ? world.tick : 0); },
        // ---- 联机调试字段（tools/roomcheck.js 等自动化脚本读这几个）----
        get online() { return ONLINE; },
        // ---- 观战调试字段（tools/netcheck.js 的 [13] 节读这几个）----
        get spectating() { return !!ui.spectating; },
        get followSlot() { return ui.followSlot; },
        get selfSlot() { return net.selfSlot; },
        // 最近这一帧快照自己带的 spectating 位。理论上应与上面 spectating 永远一致 ——
        // 不一致就说明二进制编码/解码的 flags 处理有问题。
        get snapSpectating() { return !!(net.snap && net.snap.spectating); },
        get players() { return (net.snap && net.snap.players) ? net.snap.players.length : 0; },
        // 开局名单（game_start 那一包的全量成员，含 name/slot/charId）。
        // 队友头顶名牌的昵称就是从它按 slot 关联到快照玩家上的，排查时先看这个。
        get roster() { return net.players || EMPTY_LIST; },
        // 快照里的玩家（含 applySnap 补上的 name），排查「昵称丢了」看这里
        get snapPlayers() { return (onlineWorld && onlineWorld.players) || EMPTY_LIST; },
        // 本帧队友（不含自己）的昵称列表。昵称不在每帧快照里，是 applySnap 从
        // 开局名单按 slot 补上的 —— 自动化断言靠它确认这一步真的做成了。
        get teamNames() {
          const list = (onlineWorld && onlineWorld.players) || EMPTY_LIST;
          const out = [];
          for (let i = 0; i < list.length; i++) {
            if (onlineWorld && list[i] === onlineWorld.self) continue;
            out.push(list[i].name || '');
          }
          return out;
        },
        get mobs() { return (net.snap && net.snap.mobs) ? net.snap.mobs.length : 0; },
        get snapCount() { return net.snapCount; },
        // ---- P2-5 二进制快照的观测字段（roomcheck/bintest 靠它们确认真的走了二进制）----
        get netBytes() { return net.snapBytes; },   // 累计收到的快照字节数
        get binFrames() { return net.binFrames; },  // 其中二进制帧数（=== snapCount 才算全走二进制）
        get binFail() { return net.binFail; },      // 解码失败帧数（必须恒为 0）
        get fps() { return renderer ? renderer.getFps() : 0; },
        get stat() { return renderer ? renderer.stat : { drawn: 0, total: 0 }; },
        get screen() { return ui.screen; },
        // 悬赏令只读快照（洗成纯对象，★CDP 直接读 Vue 代理会得到 {} 假红）
        get bountyView() {
          const v = currentBountyView();
          return v ? JSON.parse(JSON.stringify(v)) : null;
        },
        get bountyId() { return ui.bountyId; },
        get bountyDoneAnnounced() { return bountyDoneAnnounced; },
        // ---- 重连观测（自动化断言靠它们确认「断了自己接回来」）----
        get netState() { return net.state; },
        get netRetry() { return net.retry; },
        get netReconnecting() { return net.reconnecting; },
        get netWelcomed() { return net.welcomed; },
        // 直接驱动界面动作，便于脚本化验证
        start: startMatch,
        choose: choose,
        pause: togglePause,
        restart: restart,
        backToRoom: backToRoom,
        openShare: openShare,
        // 故意掐断连接，供自动化脚本验证重连（不这样做就得去杀服务进程）
        dropNet: function () { dropAndReconnect('调试句柄主动断开'); },
        // 把一份假的 HUD 打进来，用来预览「只有真死一次才会出现」的界面
        //（阵亡倒计时那一层）。没有它的话，自动化要验证那个界面就只能
        // 站着不动等怪把自己打死 —— 又慢又不稳。
        // ms 是预览窗口（默认 4 秒）：这段时间内忽略服务端 HUD，否则界面还没画出来
        // 就被真实 HUD 覆盖回去了。传 0 立刻恢复。
        fakeHud: function (patch, ms) {
          // 先把上一次的预览窗口放开再应用 —— 否则这次会被它自己挡回去
          // （踩过：第二次调用想恢复界面时，applyHud 被上一次的窗口拦掉，界面卡在预览态）
          hudPreviewUntil = 0;
          applyHud(Object.assign({}, hud, patch || {}));
          hudPreviewUntil = Date.now() + (ms === undefined ? 4000 : Number(ms) || 0);
        }
      };
      console.log('[game] 调试句柄已挂载：window.VS_GAME（可读 world/ui/hud，可调 start/choose/pause/restart）');
    }

    window.addEventListener('resize', function () {
      renderer.resize();
      // 视口变了，后续生成的怪要按新半径算
      if (world) world.spawnRadius = computeSpawnRadius();
    });

    // 切走标签页自动暂停，回来不会因为补帧瞬移
    document.addEventListener('visibilitychange', function () {
      // 联机不自动暂停：世界在服务端，切走再回来只是「已经打了一会儿」，
      // 本地弹个暂停面板纯属误导（而且那段进度也追不回来）。
      if (!ONLINE && document.hidden && ui.screen === 'playing') ui.screen = 'paused';
    });

    // 挂 Vue HUD
    createApp({
      data: function () {
        return {
          hud: hud,
          ui: ui,
          chars: C.CHARACTERS,
          nickname: nickname,
          isGuest: isGuest,
          showDebug: DEBUG
        };
      },
      computed: {
        // 血量百分比（至少要留 0.5% 让条形还看得见）
        hpPct: function () {
          if (!hud.maxHp) return '0%';
          const p = Math.max(0, Math.min(1, hud.hp / hud.maxHp));
          return (p * 100).toFixed(2) + '%';
        },
        expPct: function () {
          if (!hud.expNext) return '0%';
          const p = Math.max(0, Math.min(1, hud.exp / hud.expNext));
          return (p * 100).toFixed(2) + '%';
        },
        // 血量低于 30% 时界面转成「告急」配色（血条脉冲 + 屏幕四边泛红）
        // 观战者不看这一条：HUD 借的是被跟随那个人的血，被跟随的人快死了
        // 屏幕泛红会让人以为「我快死了」。那是别人的命，不是自己的。
        lowHp: function () {
          if (ui.spectating) return false;
          return hud.maxHp > 0 && hud.hp / hud.maxHp < 0.3;
        },
        // 最后一分钟把倒计时染红，给「快撑到了」的压迫感
        urgent: function () {
          return hud.timeLeft <= 60 && hud.state === 'playing';
        },
        // Boss 血条宽度
        bossPct: function () {
          const b = hud.boss;
          if (!b || !b.maxHp) return '0%';
          return (Math.max(0, Math.min(1, b.hp / b.maxHp)) * 100).toFixed(2) + '%';
        },
        // 倒计时 mm:ss，比正计时更符合「活到最后」的压迫感
        timeText: function () {
          const t = Math.max(0, Math.ceil(hud.timeLeft));
          const m = Math.floor(t / 60);
          const s = t % 60;
          return m + ':' + (s < 10 ? '0' + s : s);
        },
        // 界面状态暴露给模板用
        screen: function () { return ui.screen; },
        // 联机升级面板要不要「贴底悬浮」。
        // 单机：升级会冻结世界，全屏遮罩（带模糊）没问题，还能把注意力吸到面板上。
        // 联机：世界在服务端照跑，全屏遮罩会把战场盖死 —— 玩家只能盲选，
        //       怪从哪边来、自己还剩多少血都看不见（用户实测反馈的点）。
        //       所以联机时换成「底部半透明贴片 + 战场全程可见」。
        dockLevelUp: function () {
          return ui.online === true && ui.screen === 'levelup';
        },
        // 联机升级贴底面板占掉底部一大块（62vh）：战况记录若还贴在右下角会被盖住。
        // 简单抬高的办法是给它加 .lift —— 面板收起时记录回到原位。
        logLift: function () {
          return ui.online === true && ui.screen === 'levelup';
        },
        // 世界是否仍在推进。低血警示（屏幕泛红）与 Boss 血条属于「战场信息」，
        // 只有世界真的在动时才该显示 —— 单机暂停 / 结算时显示它们是误导。
        // 联机下升级面板开着世界也没停（这也是为什么联机升级面板不能盖住画面）。
        worldLive: function () {
          if (ui.online) {
            return ui.screen === 'playing' || ui.screen === 'menu' || ui.screen === 'levelup';
          }
          return ui.screen === 'playing';
        },
        // 山海悬赏令：HUD 实时进度。只读 hud 里现成的击杀 / 波次 / 秒数，
        // ★不改 sim、不进快照；模板只画这一份算好的纯对象，不在模板里调带参函数。
        bountyView: function () { return currentBountyView(); },
        // 赤月天幕（第三十九轮）。
        // ★与 worldLive 挂钩：单机暂停 / 结算时世界已经不动了，
        //   天幕还红着会让人以为「怪还在加速」。联机暂停不存在（世界停不下来），
        //   所以那边升级面板开着也照常显示 —— 这是真实战场信息。
        moonOn: function () {
          return !!ui.moonOn && this.worldLive;
        },
        // 联机阵亡中的等待态：这时候世界还在跑，界面只浮一层倒计时，不能盖住战场。
        // 观战者不显示：HUD 借的是被跟随者的状态，那人的「等待复活」不是观战者在等。
        deadWaiting: function () {
          return ui.online === true && hud.state === 'dead' && !ui.spectating;
        },
        // 复活倒计时（向上取整成整秒，读起来才像倒计时）
        reviveSecText: function () {
          return Math.max(0, Math.ceil(hud.reviveLeft || 0));
        },
        charId: function () { return ui.charId; },
        // 战况记录：模板只读这两个，不在模板里按下标取（见 ui.logs 注释）
        logs: function () { return ui.logs; },
        logLatest: function () { return ui.logs.length ? ui.logs[0] : null; },
        tick: function () { return ui.tick; },
        fps: function () { return ui.fps; },
        drawn: function () { return ui.drawn; },
        total: function () { return ui.total; },
        drawMs: function () { return ui.drawMs; },
        pendingLevels: function () { return ui.pendingLevels; },
        // 结算里的存活时长
        result: function () {
          const sec = Math.floor(hud.time);
          return { surviveText: formatSec(sec) };
        },
        // 结算里的全队战绩（联机才有内容；单机为空数组 → 那一块不显示）
        resultList: function () { return ui.resultList; },
        // 本局回顾（第三十六轮）：伤害构成 / 灵玉 / 新成就。
        // ★拆成几个 computed 而不是让模板写 ui.runExtra.xxx：
        //   模板里访问深层对象没问题，但这几个值在结算页是「有没有内容」的分支依据，
        //   单独拿出来更好读，也避免模板里出现 ?? 之类的判断（Vue 3 模板支持，
        //   但项目里统一不这么写，读起来更直）。
        runDmg: function () { return ui.runExtra.dmgList; },
        runJade: function () { return ui.runExtra.jade; },
        runDaily: function () { return ui.runExtra.daily; },
        runWeekly: function () { return ui.runExtra.weekly; },
        runSeason: function () { return ui.runExtra.season; },
        runStreak: function () { return ui.runExtra.streak; },
        runBestiary: function () { return ui.runExtra.bestiary; },
        runComeback: function () { return ui.runExtra.comeback; },
        runDuel: function () { return ui.runExtra.duel; },
        runBounty: function () { return ui.runExtra.bounty; },
        runAch: function () { return ui.runExtra.newAch; },
        runTotal: function () { return ui.runExtra.total; },
        // 「撑满了 N 分钟」里的 N。难度决定时长（18/20/22/25 分钟），
        // 不能再写死 20 —— 休闲局通关写成「撑满了 20 分钟」是明显的错。
        matchMinutes: function () {
          const sec = hud.matchSec || C.MATCH_SEC;
          return Math.round(sec / 60);
        },
        // 我是观众吗。模板据此把血条/经验/武器栏换成「观战中」。
        spectating: function () { return !!ui.spectating; },
        // ---------------- 技能图鉴 ----------------
        //
        // 【为什么持有情况能自动刷新】hud.weapons/passives/combos 三 个数组是响应式的，
        // 而 applyHud 只在 signature 变化时**替换**它们（不是每帧 mutate）。
        // 所以这里读它们的 .length 与内容，依赖关系成立，图鉴只在
        // 「升级 / 解锁 / 掉线接回进度」这几刻重算一次，不是每帧 54 条。
        helpGroups: function () {
          if (!SKILLBOOK) return [];
          const owned = { weapons: {}, passives: {}, combos: {} };
          const put = function (bag, list) {
            for (let i = 0; i < (list || []).length; i++) bag[list[i].id] = list[i].level;
          };
          put(owned.weapons, hud.weapons);
          put(owned.passives, hud.passives);
          put(owned.combos, hud.combos);
          return SKILLBOOK.markOwned(helpBase, owned);
        },
        // 当前分类。模板里 v-for 直接写 (helpGroup ? helpGroup.items : [])，
        // 就是为了在 helpGroups 为空（skillbook.js 没加载上）时不抛
        // 「Cannot read properties of undefined」——那会让整页白屏。
        helpGroup: function () {
          for (let i = 0; i < this.helpGroups.length; i++) {
            if (this.helpGroups[i].key === ui.helpTab) return this.helpGroups[i];
          }
          return this.helpGroups[0] || null;
        },
        // 图鉴按钮在哪些界面该出现。
        // 结算与「联机接入中」不出现：那两个界面玩家没在打，正看不到图鉴，
        // 顶上多一个按钮只会跟「返回大厅」抢注意力。
        canHelp: function () {
          return this.screen !== 'result' && this.screen !== 'connecting';
        },

        // ---------------- 槽位：已占用 + 空位一起画 ----------------
        // 【要解决的问题】武器/被动各有 6 格上限，界面原来只画「已经学了的」——
        //   玩家看到 3 个槽，不知道总共 6 格，也不知道还剩 3 格能学。
        //   补成定长列表后，空位会渲染成淡色空槽，「还有几个位置」一眼可见。
        // ★上限从 const 现取，不在模板里写死 6：以后调 SLOTS 界面自动跟着变。
        weaponSlots: function () {
          return padSlots(hud.weapons, window.VS.CONST.SLOTS.weapon);
        },
        passiveSlots: function () {
          return padSlots(hud.passives, window.VS.CONST.SLOTS.passive);
        },

        // ---------------- 剧情模式（第十五轮）-----------------
        // 全部从 shared/campaign.js 的关卡定义现算，改数据界面自动跟着变。
        // ★不用 Map 缓存：卷首页只在进关前渲染一次，
        //   每帧反复求值才会成为性能问题（名字表在 sim 侧已缓存，见 createWorld）。
        isCampaign: function () { return isCampaign; },
        campaignTotal: function () { return campaignTotal; },
        stageNo: function () { return storyStage ? (storyStage.no || 0) : 0; },
        // 剧情回顾：句子从 Ink 运行时逐章现读，不从 campaign.js 再抄一份。
        // ★ui.recapReady 是 Vue 的依赖信号 —— fetch 是异步的，不读它的话
        //   数据回来时 computed 不会重算，面板会一直停在「正在载入」。
        recapLines: function () {
          if (!ui.recapReady || !STORYLINES || !storyStage) return [];
          return STORYLINES.linesOf(storyStage.no || 1);
        },
        stageNameOf: function () { return storyStage ? storyStage.name : ''; },
        stageEpigraph: function () { return storyStage ? (storyStage.epigraph || '') : ''; },
        // 地图名走开局解析的名字表（剧情名，不是「血色回廊」而是「血霞回廊」）
        mapNameOf: function () {
          if (!storyStage) return '';
          const w = world;
          if (w && w.nameTable) return w.nameTable.map[storyStage.mapId] || storyStage.mapId;
          return CAMPAIGN.mapName(modId, storyStage.mapId);
        },
        // 时长取整到分钟（4 分钟而不是 240 秒 —— 卷首页要的是「这关打多久」）
        stageMinutes: function () {
          return storyStage ? Math.round(storyStage.matchSec / 60) : 0;
        },
        charNameOf: function () {
          if (!storyStage) return '';
          return CAMPAIGN.charName(modId, storyStage.startChar);
        },
        charDescOf: function () {
          if (!storyStage) return '';
          const def = window.VS.CONST.CHAR_MAP[storyStage.startChar];
          return def ? def.desc : '';
        },
        stageBossName: function () {
          if (!storyStage || !storyStage.boss) return '';
          // ★走 bossDisplayName 而不是 mobName：第五关的假身显示名是「空壳」，
          //   按 id 查会拿到「女娲」，把第六关的反转剧透掉。
          return CAMPAIGN.bossDisplayName(modId, storyStage);
        },
        // 难度按钮组（卷首页用）
        diffs: function () { return window.VS.CONST.DIFFICULTIES; },
        diffDescOf: function () {
          const d = window.VS.CONST.diffById(ui.diffId);
          return d ? d.desc : '';
        },
        // 结算页的「下一关」：最后一关时为 false（那时该显示的是「回到选关」）
        hasNextStage: function () {
          if (!storyStage) return false;
          return !!CAMPAIGN.nextStage(modId, realStageId);
        },

        // ---------------- 卷首页：换角色 ----------------
        // 关卡推荐角色（startChar）的 id —— 模板用它给那颗方块加「默认」标记
        storyCharDefault: function () {
          return storyStage ? storyStage.startChar : '';
        },
        // 玩家已主动换的角色（空 = 用默认）
        storyCharPicked: function () { return ui.charId || ''; },
        // 可选角色列表（带剧情名），供卷首页遍历。
        // ★★这里必须返回「已经算好名字的列表」，不能暴露一个 storyCharName(c)
        //   给模板调用 —— Vue 3 的 computed 是 getter，模板里带参数调用会直接抛
        //   `xxx is not a function`，而那是**渲染中断**：整页白屏、连 VS_GAME 都挂不上。
        //   实测踩过。凡是「按参数取值」的需求，一律先算成列表再遍历。
        storyChars: function () {
          const out = [];
          for (let i = 0; i < C.CHARACTERS.length; i++) {
            const c = C.CHARACTERS[i];
            out.push({
              id: c.id,
              name: CAMPAIGN.charName(modId, c.id),
              desc: c.desc
            });
          }
          return out;
        },
        storyCharPickedName: function () {
          if (!ui.charId) return '';
          return CAMPAIGN.charName(modId, ui.charId);
        },
        storyCharPickedDesc: function () {
          if (!ui.charId) return '';
          const def = window.VS.CONST.CHAR_MAP[ui.charId];
          return def ? def.desc : '';
        },
        // ---------------- 商店与角色数据 ----------------
        // 商店只在单机出现：联机世界停不下来，在暂停面板里购物是危险的半吊子
        canShop: function () { return !ui.online; },
        shopItems: function () { return SHOP_ITEMS; },

        // ---------------- 两段式商店：选择器的清单与状态 ----------------
        // ★这几条必须返回**算好的列表**，不能让模板调用 buildPickList(true) 这种带参形式 ——
        //   Vue 3 里 computed 是 getter，模板带参调用会直接抛 `xxx is not a function`，
        //   后果是渲染中断、整页白屏（项目踩过，campaigntest 有断言守）。
        pickOwnedList: function () { return buildPickList(true); },
        pickUnownedList: function () { return buildPickList(false); },
        // 选择器的标题与按钮文案：跟着模式与价格变，模板只做取值。
        pickTitle: function () {
          return ui.pick.mode === 'swap'
            ? '置换契约：先点要遗忘的，再点要换上的'
            : '血脉契约：点一件要习得的技能';
        },
        pickReady: function () {
          if (!ui.pick.open) return false;
          if (ui.pick.mode === 'swap') return !!(ui.pick.drop && ui.pick.pick);
          return !!ui.pick.pick;
        },
        pickBtnText: function () {
          const it = itemOf(ui.pick.itemId);
          const price = it ? it.price : 0;
          return (ui.pick.mode === 'swap' ? '确认置换' : '确认习得') + '（' + price + ' 金）';
        },
        // 底部的状态行：把「还差多少金币 / 下一步该点哪」「换的是什么」说清楚，
        // 否则玩家只看到一个灰掉的确认按钮，不知道该干什么。
        pickNote: function () {
          const it = itemOf(ui.pick.itemId);
          if (!it) return '';
          if (hud.shopGold < it.price) return '金币不够：还差 ' + (it.price - hud.shopGold) + ' 枚';
          if (ui.pick.mode === 'swap') {
            if (!ui.pick.drop) return '① 先点一件要遗忘的技能';
            if (!ui.pick.pick) return '② 再点一件要换上的技能';
            return '遗忘「' + skillName(ui.pick.drop) + '」→ 习得「' + skillName(ui.pick.pick) + '」';
          }
          if (!ui.pick.pick) return '点一件要习得的技能';
          return '将习得「' + skillName(ui.pick.pick) + '」（1 级）';
        },
        // 说明卡开没开（模板用它控制整块卡片的 v-if）
        slotCardOpen: function () { return !!ui.slotInfo || ui.mySkillsOpen; },
        // 「我的技能」列表：已拥有的武器（含进化形态）/ 被动 / 组合技。
        // 顺序固定为 武器 → 被动 → 组合技，和左下角槽位行的顺序一致。
        mySkills: function () {
          const out = [];
          const put = function (list, tagText) {
            for (let i = 0; i < (list || []).length; i++) {
              out.push({
                id: list[i].id,
                name: skillName(list[i].id),
                lv: list[i].level,
                tagText: tagText
              });
            }
          };
          put(hud.weapons, '武器');
          put(hud.passives, '被动');
          put(hud.combos, '组合技');
          return out;
        },
        // 三选一里只剩「补给」这一个兜底项 = 技能全练满了（sim 只在什么都给不出来时塞它）
        supplyOnly: function () {
          const ch = hud.choices;
          return !!(ch && ch.length === 1 && ch[0] && ch[0].type === 'fallback');
        },
        // 角色详细数据：把乘区换算成玩家看得懂的单位。
        // ★只显示**存在且非默认值**的项 —— 满屏「暴击 0% / 斩杀 0% / 反刺 0」是噪音，
        //   而玩家真正关心的是「我这次升级把什么点起来了」。
        //   up 标记表示它 > 1（或 > 0），界面据此高亮，让「变强了」这件事看得见。
        charDetail: function () {
          const d = hud.detail;
          if (!d) return [];
          const out = [];
          // 固定几项：它们是所有角色都有的，是这一屏的「基准线」
          out.push({ k: '血量上限', v: d.maxHp });
          out.push({ k: '护甲', v: d.armor });
          out.push({ k: '移速', v: d.speed });
          out.push({ k: '伤害倍率', v: '×' + d.dmgMul, up: d.dmgMul > 1 });
          out.push({ k: '冷却倍率', v: '×' + d.cdMul, up: d.cdMul < 1 });
          out.push({ k: '范围倍率', v: '×' + d.rangeMul, up: d.rangeMul > 1 });
          out.push({ k: '拾取范围', v: '×' + d.pickupMul, up: d.pickupMul > 1 });
          out.push({ k: '经验获取', v: '×' + d.expMul, up: d.expMul > 1 });
          out.push({ k: '金币获取', v: '×' + d.goldMul, up: d.goldMul > 1 });
          // 条件属性：只有真的点了才显示
          if (d.crit > 0) out.push({ k: '暴击率', v: d.crit + '%', up: true });
          if (d.exec > 0) out.push({ k: '残血斩杀', v: '+' + d.exec + '%', up: true });
          if (d.regen > 0) out.push({ k: '每秒回血', v: d.regen, up: true });
          if (d.killHeal > 0) out.push({ k: '击杀回血', v: d.killHeal, up: true });
          if (d.thorns > 0) out.push({ k: '反伤', v: d.thorns, up: true });
          return out;
        },
        // 我在跟谁的名字。观战界面上没有名字的话，玩家会不知道自己在看谁。
        followName: function () {
          const list = ui.netPlayers || [];
          for (let i = 0; i < list.length; i++) {
            if (list[i].slot === ui.followSlot) return list[i].name || ('座位 ' + ui.followSlot);
          }
          return '—';
        }
      },
      // 生命周期钩子：角色选择界面（单机入口）的立绘要按当前选择重画。
      // 【注意这个选项对象里曾经出现过两个 methods】后一个会整个覆盖前一个，
      // 于是「复制链接 / 邀请队友」那几个方法全部失效（点一下报「不是函数」）。
      // 现在全项目只有下面这一份 methods。
      mounted: function() {
        this.renderCharacterPortraits();
      },
      updated: function() {
        if (this.screen === 'select') {
          this.$nextTick(() => {
            this.renderCharacterPortraits();
          });
        }
      },
      methods: {
        renderCharacterPortraits: function() {
          const CP = window.VS && window.VS.CharacterPortraits;
          if (!CP || this.screen !== 'select') return;

          // Render portrait for each character
          this.chars.forEach(c => {
            const refName = 'portrait_' + c.id;
            const canvasArray = this.$refs[refName];
            if (canvasArray && canvasArray[0]) {
              const canvas = canvasArray[0];
              CP.renderPortrait(canvas, c.id, 160);
            }
          });
        },
        pickChar: pickChar,
        isLocked: isLocked,
        charStats: charStats,
        weaponName: weaponName,
        startMatch: startMatch,
        togglePause: togglePause,
        // ★这个必须挂：模板上的 @click="cycleSpeed" 只能访问 setup 返回的东西，
        //   忘了挂的表现是「按钮点了没反应，也不报错」—— 属于最难查的那类静默失效。
        cycleSpeed: cycleSpeed,
        restart: restart,
        backToLobby: backToLobby,
        backToRoom: backToRoom,
        choose: choose,
        openShare: openShare,
        closeShare: closeShare,
        copyShareLink: copyShareLink,
        cycleFollow: cycleFollow,
        // ---------------- 剧情模式（第十五轮）-----------------
        // 「下一关」：把本关进度已记、直接跳到下一关的 URL。
        // 【为什么用整页跳转而不是「就地重建世界」】
        // 每一关的地图、怪池、初始角色、时长全都不同 —— 就地重建要
        // 把 ui / hud / renderer / 音效 / 计时器全部重置一遍，
        // 任何一处漏掉就是「上一关的残留」。整页跳转是**唯一不会漏**的做法：
        // 换关本来就是「换一个世界」，重新加载是最贴切的语义。
        // 代价是几十毫秒的白屏，但玩家刚看完卷尾文字，感知不到。
        //
        // ★这里为什么用 replace 而不是 assign / nav.enterGame：
        //   逐关推进不该在历史栈里堆一串「第1关→第2关→第3关」。
        //   否则玩家通关后按返回键，会一路倒着重玩刚才打过的关卡 ——
        //   与「返回不关站」同一个毛病（历史栈乱长）。replace 把这一条换成新的，
        //   于是通关后按返回 = 回大厅（此时栈是 [大厅][当前关]）。
        nextStage: function () {
          if (!storyStage) return;
          const nx = CAMPAIGN.nextStage(modId, realStageId);
          if (!nx) {
            console.log('[story] 已是最后一关，没有下一关');
            return;
          }
          const NAV = window.VS && window.VS.NAV;
          const url = NAV ? NAV.gameUrl({ mod: modId, stage: nx.id, debug: DEBUG ? '1' : '' })
                          : '/game?mod=' + encodeURIComponent(modId) + '&stage=' + encodeURIComponent(nx.id);
          console.log('[story] 进入下一关 ' + nx.id + '「' + nx.name + '」 → ' + url);
          window.location.replace(url);
        },
        // 卷首页换角色：点一下切换，再点同一个等于取消（回到关卡默认）
        pickStoryChar: function (c) {
          ui.charId = (ui.charId === c.id) ? '' : c.id;
          console.log('[story] 换角色 → ' + (ui.charId || '（关卡默认）'));
        },
        // 这个角色是不是玩家主动选的（模板据此标高亮）
        isStoryCharPicked: function (c) {
          return ui.charId === c.id;
        },
        stopSpectate: stopSpectate,
        toggleHelp: toggleHelp,
        openHelp: openHelp,
        closeHelp: closeHelp,
        chooseHelp: chooseHelp,
        buy: buy,
        canBuy: canBuy,
        isMaxed: isMaxed,
        // 两段式商店
        openPick: openPick,
        closePick: closePick,
        pickChoose: pickChoose,
        confirmPick: confirmPick,
        // 技能说明卡
        onSlotsClick: onSlotsClick,
        toggleSlotsFold: toggleSlotsFold,
        toggleLog: toggleLog,
        showSkillInfo: showSkillInfo,
        openMySkills: openMySkills,
        closeSlotCard: closeSlotCard,
        openHelpFor: openHelpFor,
        // 升级自动领补给
        toggleAutoSupply: toggleAutoSupply,
        // 技能音效
        toggleSfx: toggleSfx,
        // 剧情回顾
        toggleRecap: toggleRecap
      }
    }).mount('#hud');

    // 剧情模式才去取 Ink 数据：自由模式 / 联机根本用不到，不发这次请求。
    if (isCampaign && STORYLINES) {
      STORYLINES.load().then(function (ok) { ui.recapReady = !!ok; });
    }
    // 音效要在第一次用户交互前把 Howl 实例建好（首次触摸解锁在 sfx.js 里）。
    if (SFX) SFX.init();
    // 界面增强层：脚本已加载但还没接线（浮层定位、面板补间、剧情打字机）。
    // 放在 mount 之后，此时模板里的 .panel / 剧情横条已经真实存在于 DOM。
    if (UIFX) UIFX.init();

    // 起渲染循环。先在角色选择阶段建一个世界铺背景，
    // 因为此时 screen 不是 playing，sim 不会推进，画面是静止的地图预览。
    // 联机模式下这个本地世界只用来铺背景，真正的画面来自服务端快照。
    world = buildWorld();
    rafId = requestAnimationFrame(loop);

    // 联机：循环起好就连服务器，握手后申请回到这一局
    if (ONLINE) {
      ui.netSlot = savedMatch.selfSlot !== undefined ? savedMatch.selfSlot : -1;
      connectOnline();
    }

    console.log('[game] 页面就绪 昵称=' + nickname + (isGuest ? '（游客）' : '（账号）') +
      (ONLINE ? ' 模式=联机 房间=' + roomCode : ' 模式=单机'));
  }

  // 秒数转人话
  function formatSec(sec) {
    const n = Math.max(0, Math.floor(sec));
    if (n < 60) return n + '秒';
    const m = Math.floor(n / 60);
    const s = n % 60;
    return m + '分' + (s < 10 ? '0' + s : s) + '秒';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
