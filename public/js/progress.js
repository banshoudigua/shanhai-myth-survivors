// public/js/progress.js —— 「山海榜」的本地存档：图鉴 / 成就 / 山海谱天赋
//
// 为什么放 public/ 而不是 shared/：
//   它是**纯前端**的局外成长（localStorage），服务端不参与。
//   shared/ 放的是「两端必须一致」的东西（const/maps/sim/codex），
//   这份存档只属于这台浏览器，放进 shared/ 会误导后来的人以为服务端也会读。
//
// 两个存储键：
//   vs_codex = 累计战绩 + 图鉴 + 武器精通 + 已解锁成就
//   vs_meta  = 灵玉余额 + 山海谱天赋等级
// 分成两个键而不是一个大对象：结算只改 codex，天赋面板只改 meta，
// 两者分开写，不会因为「面板里点一下」把结算数据覆盖掉。
//
// 【约定】判定规则一律在 shared/codex.js，这里只做「读写 + 入账」。
//   同一份规则写在两处必然被忘（项目里踩过换行规则两处写的事故）。

(function (root) {
  const KEY_CODEX = 'vs_codex';
  const KEY_META = 'vs_meta';
  const CODEX = root.VS && root.VS.CODEX ? root.VS.CODEX : null;

  // ★这里必须用 try/catch：Web Storage 的两个方法都是**同步抛异常**的，
  //   没有回调形式 —— 隐私模式下 getItem 直接抛 SecurityError，
  //   配额满了 setItem 抛 QuotaExceededError。不接住的话整页脚本会断在存档这一步。
  //   （项目其它地方的约定是「不用 try/catch，改用 callback」，这是唯一没法照办的 API。）
  function readJson(key) {
    if (!root.localStorage) return null;
    try {
      const raw = root.localStorage.getItem(key);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : null;
    } catch (e) {
      return null;
    }
  }

  function writeJson(key, obj) {
    if (!root.localStorage) return false;
    try {
      root.localStorage.setItem(key, JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------- 默认结构 ----------
  function emptyCodex() {
    return {
      v: 1,
      runs: 0, wins: 0, kills: 0, gold: 0, dmg: 0, challengers: 0,
      bestWave: 0, bestKills: 0,
      bestLevel: 0,   // 单局最高等级（生涯）
      playSec: 0,     // 累计游玩秒数（单人 + 联机）
      mobs: {},       // { 怪 id: 击杀数 }  —— 图鉴
      weapons: {},    // { 武器 id: { u: 使用局数, w: 通关局数, best: 单局最高等级 } }
      ach: {},        // { 成就 id: 1 }
      chars: {},      // { 角色 id: 使用局数 }
      maps: {},       // { 地图 id: 使用局数 }
      // 每局明细（第三十七轮 · 局志）：最近 RUN_KEEP 局，最新的在**前面**。
      // ★为什么存本机而不是服务器：这游戏的库每次发布都可能回滚（见 server 的
      //   「会话不依赖库」），单人局也根本不上报；本机存档才是「一定算得准」的那份。
      history: []
    };
  }

  // 局志最多留多少局。再多也没人看，而且 localStorage 有 5MB 上限 ——
  // 一条记录约 300~700 字节，60 局撑死 40KB，留够余量。
  const RUN_KEEP = 60;

  function emptyMeta() {
    // daily = { day:'YYYY-MM-DD', id:'试炼 id', done:1 }，当天领过才有。
    // weekly = { week:'周一日期', kills, wave, wins, claimed:[阶号] }，本周累计与已领阶。
    // season = { month:'YYYY-MM', kills, wave, time, claimed:[阶号] }，本月单局最高纪录与已领阶。
    // streak = { last:'YYYY-MM-DD', days:连续天数, claimed:[阶号] }，逐日誓的连续记录。
    // bestiary = { claimed:[妖物 id] }，妖谱初见已经领过奖的妖物（第 111 轮）。
    // comeback = { last:'YYYY-MM-DD', rewarded:'YYYY-MM-DD' }，归山礼的上次结算日与领奖日（第 112 轮）。
    // duel = { cycle:'D13', challengers, claimed:[阶号] }，斗将台本届击败的挑战者与已领阶（第 113 轮）。
    // bounty = { day:'YYYY-MM-DD', id:'悬赏 id' }，山海悬赏令今天领过哪张（第 116 轮）。
    // archery = { day:'YYYY-MM-DD', best:今日最高分, claimed:[已领档号] }，后羿射日（第 118 轮）。
    // ★不把它们塞进 codex：它们是「奖励发放记录」，和战绩/图鉴是两笔账。
    return { v: 1, jade: 0, totalJade: 0, tal: {}, daily: null, weekly: null, season: null, streak: null, bestiary: null, comeback: null, duel: null, bounty: null, archery: null };
  }

  // 老存档 / 手改存档一律补齐到当前结构（缺字段补默认值，脏值当没有）
  function normCodex(raw) {
    const out = emptyCodex();
    if (!raw) return out;
    const nums = ['runs', 'wins', 'kills', 'gold', 'dmg', 'challengers', 'bestWave', 'bestKills',
      'bestLevel', 'playSec'];
    for (let i = 0; i < nums.length; i++) {
      const k = nums[i];
      if (typeof raw[k] === 'number' && raw[k] >= 0) out[k] = Math.floor(raw[k]);
    }
    const bags = ['mobs', 'weapons', 'ach', 'chars', 'maps'];
    for (let i = 0; i < bags.length; i++) {
      const k = bags[i];
      if (raw[k] && typeof raw[k] === 'object') out[k] = raw[k];
    }
    // 局志：老存档没有这个字段 → 空数组（不伪造历史）。
    if (raw.history && raw.history.length) out.history = raw.history.slice(0, RUN_KEEP);
    return out;
  }

  function normMeta(raw) {
    const out = emptyMeta();
    if (!raw) return out;
    if (typeof raw.jade === 'number' && raw.jade >= 0) out.jade = Math.floor(raw.jade);
    if (typeof raw.totalJade === 'number' && raw.totalJade >= 0) out.totalJade = Math.floor(raw.totalJade);
    if (raw.tal && typeof raw.tal === 'object') out.tal = raw.tal;
    // ★脏存档不沿用：日期格式不对 / done 不是 1 一律当没领过，
    // 否则手改一行就能把今天的试炼跳过（或永远领不到）。
    if (raw.daily && typeof raw.daily === 'object' &&
        typeof raw.daily.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.daily.day) &&
        raw.daily.done === 1) {
      out.daily = { day: raw.daily.day, id: raw.daily.id || '', done: 1 };
    }
    // 周进度：周键必须是合法日期，其余脏值交给 codex.weeklyNormalize 洗掉。
    // ★写坏一行 claimed / kills 不该让整份存档失效，更不该白拿灵玉。
    if (CODEX && raw.weekly && typeof raw.weekly === 'object' &&
        typeof raw.weekly.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.weekly.week)) {
      out.weekly = CODEX.weeklyNormalize(raw.weekly.week, raw.weekly);
    }
    // 月进度：月键必须是合法 YYYY-MM，其余脏值交给 codex.seasonNormalize 洗掉。
    // ★写坏一行 claimed / 最高纪录不该让整份存档失效，更不该白拿灵玉。
    if (CODEX && raw.season && typeof raw.season === 'object' &&
        typeof raw.season.month === 'string' && /^\d{4}-\d{2}$/.test(raw.season.month)) {
      out.season = CODEX.seasonNormalize(raw.season.month, raw.season);
    }
    // 逐日誓：日期与天数由 codex.streakNormalize 洗；★脏 claimed / 未来日期
    // 不该让整份存档失效，最多让自己从一天重新起算。
    if (CODEX && raw.streak && typeof raw.streak === 'object') {
      out.streak = CODEX.streakNormalize(raw.streak);
    }
    // 妖谱初见：claimed 只保留当前妖物表里的真实 id；脏值不会吞掉首见奖励。
    if (CODEX && raw.bestiary && typeof raw.bestiary === 'object') {
      out.bestiary = CODEX.bestiaryNormalize(raw.bestiary);
    }
    // 归山礼：只认合法的上次结算日 / 领奖日；坏日期当没有，绝不该白拿回归奖励。
    if (CODEX && raw.comeback && typeof raw.comeback === 'object') {
      out.comeback = CODEX.comebackNormalize(raw.comeback);
    }
    // 斗将台：届号 / 人数 / 已领阶交给 codex.duelNormalize 洗，
    // ★脏人数与矛盾 claimed 不会吞掉本届正常的挑战者奖励。
    if (CODEX && raw.duel && typeof raw.duel === 'object') {
      out.duel = CODEX.duelNormalize(raw.duel);
    }
    // 山海悬赏令：★脏日期 / 未知 id 交给 codex.bountyNormalize 洗掉，
    // 不能因为手改一行就把今天的悬赏资格吞掉，也不能白拿一次。
    if (CODEX && raw.bounty && typeof raw.bounty === 'object') {
      out.bounty = CODEX.bountyNormalize(raw.bounty);
    }
    // 后羿射日：★日期 / 最高分 / 已领档号交给 codex.archeryNormalize 洗，
    // 手改的脏档号与跨天残留都不该把今天的奖励吞掉，也不该白拿。
    if (CODEX && raw.archery && typeof raw.archery === 'object') {
      out.archery = CODEX.archeryNormalize(raw.archery, localDay());
    }
    return out;
  }

  // ---------- 读写 ----------
  const codex = normCodex(readJson(KEY_CODEX));
  const meta = normMeta(readJson(KEY_META));

  function saveCodex() { return writeJson(KEY_CODEX, codex); }
  function saveMeta() { return writeJson(KEY_META, meta); }

  // ---------- 每日试炼（第 107 轮）----------
  // 日期一律取**本机本地日**（玩家心里的「今天」），不是 UTC；
  // opts.day 只给回归脚本注入用，正常结算永远传 undefined。
  function localDay(day) {
    if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
    const d = new Date();
    const m = d.getMonth() + 1;
    const q = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (q < 10 ? '0' : '') + q;
  }

  // 当天的题 + 当天有没有领过。★只有 day 与 id 都对得上才算已完成：
  // 老存档、跨天残留、手改的未知 id 都不会把今天的奖励吞掉。
  function dailyTrialState(day) {
    const d = localDay(day);
    const def = CODEX ? CODEX.dailyTrialOf(d) : null;
    const st = meta.daily;
    const done = !!(st && st.day === d && st.done === 1 && def && st.id === def.id);
    return {
      day: d,
      id: def ? def.id : '',
      name: def ? def.name : '',
      desc: def ? def.desc : '',
      reward: CODEX ? CODEX.DAILY_JADE : 0,
      done: done
    };
  }

  // ---------- 山海周历（第 108 轮）----------
  // 本周目标 + 当前进度 + 每阶领没领。和 dailyTrialState 一样一次算成纯对象，
  // 模板只 v-for / 读字段，不在模板里调带参函数（项目踩过白屏）。
  function weeklyTrialState(day) {
    const d = localDay(day);
    const week = CODEX ? CODEX.weekKeyOf(d) : '';
    const goal = week ? CODEX.weeklyGoalOf(week) : null;
    const cur = CODEX && week ? CODEX.weeklyNormalize(week, meta.weekly) : null;
    const tiers = [];
    let claimedCount = 0;
    if (goal && cur) {
      for (let i = 0; i < goal.tiers.length; i++) {
        const t = goal.tiers[i];
        const claimed = cur.claimed.indexOf(i) >= 0;
        const progress = cur[goal.metric] || 0;
        if (claimed) claimedCount += 1;
        tiers.push({
          id: i,
          name: t.name,
          need: t.need,
          reward: t.reward,
          progress: progress,
          met: CODEX.weeklyTierMet(goal, t, cur),
          claimed: claimed
        });
      }
    }
    return {
      week: week,
      id: goal ? goal.id : '',
      name: goal ? goal.name : '',
      desc: goal ? goal.desc : '',
      metric: goal ? goal.metric : '',
      progress: cur ? (cur[goal.metric] || 0) : 0,
      tiers: tiers,
      claimedCount: claimedCount
    };
  }

  // ---------- 山海月令（第 109 轮）----------
  // 本月题目 + 单局最高纪录 + 每阶领没领。和 weeklyTrialState 一样一次算成纯对象，
  // 模板只 v-for / 读字段，不在模板里调带参函数（项目踩过白屏）。
  function seasonTrialState(day) {
    const d = localDay(day);
    const month = CODEX ? CODEX.monthKeyOf(d) : '';
    const goal = month ? CODEX.seasonGoalOf(month) : null;
    const cur = CODEX && month ? CODEX.seasonNormalize(month, meta.season) : null;
    const tiers = [];
    let claimedCount = 0;
    if (goal && cur) {
      for (let i = 0; i < goal.tiers.length; i++) {
        const t = goal.tiers[i];
        const claimed = cur.claimed.indexOf(i) >= 0;
        const best = cur[goal.metric] || 0;
        if (claimed) claimedCount += 1;
        tiers.push({
          id: i,
          name: t.name,
          need: t.need,
          reward: t.reward,
          progress: best,
          met: CODEX.seasonTierMet(goal, t, cur),
          claimed: claimed
        });
      }
    }
    return {
      month: month,
      id: goal ? goal.id : '',
      name: goal ? goal.name : '',
      desc: goal ? goal.desc : '',
      metric: goal ? goal.metric : '',
      best: (goal && cur) ? (cur[goal.metric] || 0) : 0,
      tiers: tiers,
      claimedCount: claimedCount
    };
  }

  // ---------- 逐日誓（第 110 轮）----------
  // 连续天数 + 三阶进度 + 断签提示，一次算成纯对象给模板读。
  // ★模板里不调带参函数（项目踩过白屏），也不在模板里推「昨天是哪天」。
  function streakTrialState(day) {
    const d = localDay(day);
    const cur = CODEX ? CODEX.streakNormalize(meta.streak) : { last: '', days: 0, claimed: [] };
    const tiers = [];
    let claimedCount = 0;
    let nextNeed = 0;
    if (CODEX) {
      for (let i = 0; i < CODEX.STREAK_TIERS.length; i++) {
        const t = CODEX.STREAK_TIERS[i];
        const claimed = cur.claimed.indexOf(i) >= 0;
        if (claimed) claimedCount += 1;
        if (!claimed && !nextNeed) nextNeed = t.need;
        tiers.push({
          id: i,
          name: t.name,
          need: t.need,
          reward: t.reward,
          days: cur.days,
          met: CODEX.streakTierMet(t, cur.days),
          claimed: claimed
        });
      }
    }
    const yesterday = CODEX ? CODEX.dayShift(d, -1) : '';
    const broken = cur.days > 0 && cur.last !== d && cur.last !== yesterday;
    return {
      day: d,
      last: cur.last,
      days: cur.days,
      nextNeed: nextNeed,
      tiers: tiers,
      claimedCount: claimedCount,
      broken: broken,
      todayDone: cur.last === d
    };
  }

  // ---------- 妖谱初见（第 111 轮）----------
  // 已领过首见奖励的妖物数 / 全表种数，一次算成纯对象给模板读。
  // ★这里只读 meta.bestiary（发放记录），不拿 codex.mobs 顶替：
  //   联机局也往 codex.mobs 里记击杀，但不能因此吃掉单机的首见奖励。
  function bestiaryTrialState() {
    const st = CODEX ? CODEX.bestiaryNormalize(meta.bestiary) : { claimed: [] };
    const total = CODEX ? CODEX.MOB_LIST.length : 0;
    const done = st.claimed.length;
    const per = CODEX ? CODEX.BESTIARY_JADE : 0;
    return {
      done: done,
      total: total,
      remain: Math.max(0, total - done),
      per: per,
      reward: done * per,
      claimed: st.claimed.slice()
    };
  }

  // ---------- 归山礼（第 112 轮）----------
  // 隔满 3 天没打单人或剧情，回来第一局自动发 40 灵玉，同一天只发一次。
  // ★这里只读 meta.comeback（发放记录），并一次算成纯对象给模板与回归读；
  //   模板里不调带参函数（项目踩过白屏），CDP 也拿不到 Vue 代理的空壳。
  function comebackTrialState(day) {
    const d = localDay(day);
    const st = CODEX ? CODEX.comebackNormalize(meta.comeback) : { last: '', rewarded: '' };
    return {
      day: d,
      last: st.last,
      rewarded: st.rewarded,
      need: CODEX ? CODEX.COMEBACK_GAP_DAYS : 3,
      reward: CODEX ? CODEX.COMEBACK_JADE : 0,
      ready: !!(CODEX && CODEX.comebackEligible(st, d)),
      done: st.rewarded === d
    };
  }

  // ---------- 斗将台（第 113 轮）----------
  // 28 天一届的赛季挑战，只数挑战者击败数；一次算成纯对象给模板与 CDP 读。
  // ★只读 meta.duel（发放记录），不在模板里调带参函数；换届时显示新届的 0 进度。
  function duelTrialState(day) {
    const d = localDay(day);
    const cycle = CODEX ? CODEX.duelCycleOf(d) : '';
    const st = CODEX ? CODEX.duelNormalize(meta.duel) : { cycle: '', challengers: 0, claimed: [] };
    const cur = cycle && st.cycle === cycle ? st : { cycle: cycle, challengers: 0, claimed: [] };
    const tiers = [];
    let claimedCount = 0;
    if (CODEX) {
      for (let i = 0; i < CODEX.DUEL_TIERS.length; i++) {
        const t = CODEX.DUEL_TIERS[i];
        const claimed = cur.claimed.indexOf(i) >= 0;
        if (claimed) claimedCount += 1;
        tiers.push({
          id: i,
          name: t.name,
          need: t.need,
          reward: t.reward,
          challengers: cur.challengers,
          met: CODEX.duelTierMet(t, cur.challengers),
          claimed: claimed
        });
      }
    }
    return {
      day: d,
      cycle: cycle,
      cycleName: CODEX ? CODEX.duelCycleLabel(cycle) : '',
      days: CODEX ? CODEX.DUEL_CYCLE_DAYS : 28,
      challengers: cur.challengers,
      tiers: tiers,
      claimedCount: claimedCount
    };
  }

  // ---------- 山海悬赏令（第 116 轮）----------
  // 面板只读发放记录，不读任何一局的击杀/波数 —— 手改图鉴或联机局都污染不了它。
  function bountyTrialState(day) {
    const d = localDay(day);
    const st = CODEX ? CODEX.bountyNormalize(meta.bounty) : { day: '', id: '' };
    const list = [];
    if (CODEX) {
      for (let i = 0; i < CODEX.BOUNTIES.length; i++) {
        const b = CODEX.BOUNTIES[i];
        list.push({ id: b.id, name: b.name, need: b.need, reward: b.reward,
          metric: b.metric, desc: b.desc });
      }
    }
    return {
      day: d,
      options: list,
      done: !!(st.day && st.day === d),
      claimedId: st.day === d ? st.id : ''
    };
  }

  // ---------- 后羿射日（第 118 轮 · 大厅小游戏）----------
  // 面板只读发放记录：今日最高分、三档门槛、每档今天领没领。
  // ★不读任何一局的战绩 —— 手改图鉴或联机局都污染不了它。
  function archeryTrialState(day) {
    const d = localDay(day);
    const st = CODEX ? CODEX.archeryNormalize(meta.archery, d) : { day: '', best: 0, claimed: [] };
    const tiers = [];
    let claimedCount = 0;
    if (CODEX) {
      for (let i = 0; i < CODEX.ARCHERY.tierGoals.length; i++) {
        const claimed = st.claimed.indexOf(i) >= 0;
        if (claimed) claimedCount += 1;
        tiers.push({
          id: i,
          need: CODEX.ARCHERY.tierGoals[i],
          reward: CODEX.ARCHERY.tierJade[i],
          met: st.best >= CODEX.ARCHERY.tierGoals[i],
          claimed: claimed
        });
      }
    }
    return {
      day: d,
      best: st.best,
      claimedCount: claimedCount,
      tiers: tiers,
      roundSec: CODEX ? CODEX.ARCHERY.roundSec : 30
    };
  }

  // 一局射日结束发奖。★走独立的 award 而不是 settle()：射日是大厅小游戏，
  // 不产生 runSummary、不算一局战斗、不写局志、不推成就，只发灵玉。
  // ★联机不参与（opts.online 时只算分不发奖，防开黑刷），与其余局外体系同口径。
  // ★不改传入对象；分数由 codex 封顶与去脏，同档当天只发一次。
  function awardArchery(score, opts) {
    const online = !!(opts && opts.online);
    const day = localDay(opts && opts.day);
    if (!CODEX) return { reward: 0, gained: [], best: 0, newBest: false, online: online };
    const res = CODEX.archeryAward(meta.archery, day, score);
    const noPay = online || !res.reward;
    if (!noPay) {
      meta.archery = res.state;
      meta.jade += res.reward;
      meta.totalJade += res.reward;
      saveMeta();
    } else if (!online && res.newBest) {
      // 没跨档但刷新了最高分也要记下来，否则「今日最高分」永远停在最早达标那局
      meta.archery = res.state;
      saveMeta();
    }
    return {
      reward: noPay ? 0 : res.reward,
      gained: noPay ? [] : res.gained,
      best: res.best,
      newBest: res.newBest,
      online: online
    };
  }

  // ---------- 累计上下文（成就判定用） ----------
  // mastered = 精通及以上的武器件数（lv >= 3，见 codex.js 的 MASTERY_STEPS）
  function totals() {
    let mobKinds = 0;
    const mobKeys = Object.keys(codex.mobs);
    for (let i = 0; i < mobKeys.length; i++) {
      if (codex.mobs[mobKeys[i]] > 0) mobKinds += 1;
    }
    let mastered = 0;
    const wKeys = Object.keys(codex.weapons);
    for (let i = 0; i < wKeys.length; i++) {
      const rec = codex.weapons[wKeys[i]];
      if (CODEX && rec && CODEX.masteryOf(rec).lv >= 3) mastered += 1;
    }
    return {
      kills: codex.kills,
      wins: codex.wins,
      runs: codex.runs,
      gold: codex.gold,
      challengers: codex.challengers,
      bestWave: codex.bestWave,
      bestKills: codex.bestKills,
      mobKinds: mobKinds,
      mastered: mastered
    };
  }

  // 已经解锁了哪些成就（数组，按表顺序）
  function unlockedList() {
    const out = [];
    if (!CODEX) return out;
    for (let i = 0; i < CODEX.ACHIEVEMENTS.length; i++) {
      const a = CODEX.ACHIEVEMENTS[i];
      if (codex.ach[a.id]) out.push(a.id);
    }
    return out;
  }

  // ---------- 结算入账 ----------
  // summary 由 game.js 从 sim 的 runSummary() 拿到，字段：
  //   kills, gold, level, wave, won, time, dmgDealt, dmgBy, killsBy,
  //   weapons:[{id,level}], combos, evolutions, shrineKinds, challengers,
  //   charId, mapId, campaign
  //
  // 返回 { jade, newAch:[成就定义], codex, meta }。
  // ★先把「本局」并进累计，再用累计 + 本局去判定成就 —— 顺序反了会出现
  //   「这一局明明达标了，但成就要等下一局才亮」。
  //
  // ★opts.online：联机局。联机世界由服务端推进、结算包也在服务端，
  //   这里**只记局志、不给灵玉与成就**（灵玉是单机/剧情的成长线，
  //   让联机也发就等于「开黑刷灵玉」；排行榜是另一套，走服务器）。
  function settle(summary, opts) {
    const s = summary || {};
    const online = !!(opts && opts.online);
    const before = totals();

    codex.runs += 1;
    codex.kills += s.kills || 0;
    codex.gold += s.gold || 0;
    codex.dmg += s.dmgDealt || 0;
    codex.challengers += s.challengers || 0;
    if ((s.wave || 0) > codex.bestWave) codex.bestWave = s.wave || 0;
    if ((s.kills || 0) > codex.bestKills) codex.bestKills = s.kills || 0;
    if (s.won) codex.wins += 1;

    // 图鉴：按怪种累计击杀
    const killsBy = s.killsBy || {};
    const mobIds = Object.keys(killsBy);
    for (let i = 0; i < mobIds.length; i++) {
      const id = mobIds[i];
      codex.mobs[id] = (codex.mobs[id] || 0) + killsBy[id];
    }

    // 妖谱初见：每种妖物第一次收掉发一次灵玉。★联机局既不发奖，也不把
    // 这次遭遇写进 claimed —— 回头单机第一次收掉同一种妖仍然算首见。
    const bestiary = { ids: [], reward: 0, done: false };
    if (!online && CODEX) {
      const found = CODEX.bestiaryDiscover(meta.bestiary, s.killsBy);
      if (found.reward) {
        meta.bestiary = { claimed: found.claimed };
        bestiary.ids = found.ids;
        bestiary.reward = found.reward;
        bestiary.done = true;
      } else if (!meta.bestiary) {
        meta.bestiary = CODEX.bestiaryNormalize(null);
      }
    }

    // 武器精通：只算「这一局带在身上的」；拿到了才 +1 使用局数
    const ws = s.weapons || [];
    for (let i = 0; i < ws.length; i++) {
      const id = ws[i].id;
      if (!id) continue;
      if (!codex.weapons[id]) codex.weapons[id] = { u: 0, w: 0, best: 0 };
      const rec = codex.weapons[id];
      rec.u = (rec.u || 0) + 1;
      if (s.won) rec.w = (rec.w || 0) + 1;
      if ((ws[i].level || 0) > (rec.best || 0)) rec.best = ws[i].level || 0;
    }

    if (s.charId) codex.chars[s.charId] = (codex.chars[s.charId] || 0) + 1;
    if (s.mapId) codex.maps[s.mapId] = (codex.maps[s.mapId] || 0) + 1;

    // 生涯汇总：最高等级 / 累计时长（我的档案要显示，不能只有「最高击杀」）
    if ((s.level || 0) > codex.bestLevel) codex.bestLevel = s.level || 0;
    codex.playSec += Math.max(0, Math.round(s.time || 0));

    // 灵玉（联机不发）
    let jade = 0;
    if (!online) {
      jade = CODEX ? CODEX.jadeOf(s) : 0;
      meta.jade += jade;
      meta.totalJade += jade;
    }

    if (bestiary.reward) {
      jade += bestiary.reward;
      meta.jade += bestiary.reward;
      meta.totalJade += bestiary.reward;
    }

    // 每日试炼：当天只发一次，联机局一律不发（与灵玉同口径）。
    // ★先检查已领记录再发，顺序反了会出现「同日第二局再送一份」。
    const dailyState = dailyTrialState(opts && opts.day);
    const dailyDef = CODEX ? CODEX.dailyTrialOf(dailyState.day) : null;
    const daily = {
      day: dailyState.day,
      id: dailyState.id,
      name: dailyState.name,
      reward: 0,
      done: dailyState.done,
      justDone: false
    };
    if (!online && !daily.done && dailyDef &&
        CODEX.dailyTrialMet(dailyDef, s)) {
      daily.reward = CODEX.DAILY_JADE;
      daily.justDone = true;
      daily.done = true;
      meta.daily = { day: dailyState.day, id: dailyDef.id, done: 1 };
      jade += daily.reward;
      meta.jade += daily.reward;
      meta.totalJade += daily.reward;
    }

    // 山海周历：本周累计只认单机/剧情。★先把本局并进累计，再逐阶发奖；
    // 已领的阶跳过，绝不因为同一局结算两次而重复发（顺序反了就会白送）。
    const weeklyState = weeklyTrialState(dailyState.day);
    const weeklyDef = CODEX && weeklyState.week ? CODEX.weeklyGoalOf(weeklyState.week) : null;
    let wk = CODEX ? CODEX.weeklyNormalize(weeklyState.week, meta.weekly) : null;
    const weekly = {
      week: weeklyState.week,
      name: weeklyState.name,
      justDone: [],
      reward: 0,
      done: false
    };
    if (!online && wk && weeklyDef && weeklyState.week) {
      const key = weeklyDef.metric;
      let add = 0;
      if (key === 'kills' || key === 'wave') add = s[key];
      else if (key === 'wins') add = s.won === true ? 1 : 0;
      // ★脏 summary 的字符串/负数/NaN 一律不加，避免手改一局把周目标刷满。
      if (typeof add === 'number' && isFinite(add) && add > 0) wk[key] += Math.floor(add);
      for (let i = 0; i < weeklyDef.tiers.length; i++) {
        const tier = weeklyDef.tiers[i];
        if (wk.claimed.indexOf(i) >= 0) continue;
        if (!CODEX.weeklyTierMet(weeklyDef, tier, wk)) continue;
        wk.claimed.push(i);
        weekly.justDone.push({ name: tier.name, need: tier.need, reward: tier.reward });
        weekly.reward += tier.reward;
      }
      meta.weekly = wk;
      weekly.done = wk.claimed.length > 0;
    }
    if (weekly.reward) {
      jade += weekly.reward;
      meta.jade += weekly.reward;
      meta.totalJade += weekly.reward;
    }

    // 山海月令：只记**本月单局最高纪录**，不是累计。★先把本局纪录并进去，
    // 再逐阶发奖；已领的阶跳过，绝不因为同一局结算两次而重复发。
    // 联机局不并纪录、不写存档、不发奖（与灵玉/日课/周历同口径）。
    const seasonState = seasonTrialState(dailyState.day);
    const seasonDef = CODEX && seasonState.month ? CODEX.seasonGoalOf(seasonState.month) : null;
    const season = {
      month: seasonState.month,
      name: seasonState.name,
      justDone: [],
      reward: 0,
      done: false
    };
    if (!online && CODEX && seasonDef && seasonState.month) {
      const sk = seasonDef.metric;
      // ★脏 summary 的字符串/负数/NaN 一律不并，避免手改一局把月纪录刷满。
      const val = s[sk];
      if (typeof val === 'number' && isFinite(val) && Math.floor(val) > 0) {
        let rec = CODEX.seasonNormalize(seasonState.month, meta.season);
        if (Math.floor(val) > rec[sk]) rec[sk] = Math.floor(val);
        meta.season = rec;
      } else if (!meta.season || meta.season.month !== seasonState.month) {
        // 本月第一局就算纪录全脏，也要把上月残留清掉，别留着跨月白送。
        meta.season = CODEX.seasonNormalize(seasonState.month, meta.season);
      }
      const st = CODEX.seasonNormalize(seasonState.month, meta.season);
      for (let i = 0; i < seasonDef.tiers.length; i++) {
        const tier = seasonDef.tiers[i];
        if (st.claimed.indexOf(i) >= 0) continue;
        if (!CODEX.seasonTierMet(seasonDef, tier, st)) continue;
        st.claimed.push(i);
        season.justDone.push({ name: tier.name, need: tier.need, reward: tier.reward });
        season.reward += tier.reward;
      }
      meta.season = st;
      season.done = st.claimed.length > 0;
    }
    if (season.reward) {
      jade += season.reward;
      meta.jade += season.reward;
      meta.totalJade += season.reward;
    }

    // 逐日誓：只看「连续几天来过」。★先把本局日期并进去再逐阶发奖；
    // 同一天第二局 streakAdvance 原样返回，天数不加、已领的阶也不重发。
    // 断签（含上次日期在未来）会清零重来，联机局一分不算也不写存档。
    const streak = {
      day: dailyState.day,
      days: 0,
      justDone: [],
      reward: 0,
      done: false,
      reset: false
    };
    if (!online && CODEX) {
      const beforeStreak = CODEX.streakNormalize(meta.streak);
      const next = CODEX.streakAdvance(beforeStreak, streak.day);
      streak.reset = beforeStreak.days > 0 && next.days === 1 && next.claimed.length === 0;
      streak.days = next.days;
      for (let i = 0; i < CODEX.STREAK_TIERS.length; i++) {
        const tier = CODEX.STREAK_TIERS[i];
        if (next.claimed.indexOf(i) >= 0) continue;
        if (!CODEX.streakTierMet(tier, next.days)) continue;
        next.claimed.push(i);
        streak.justDone.push({ name: tier.name, need: tier.need, reward: tier.reward });
        streak.reward += tier.reward;
      }
      meta.streak = next;
      streak.done = next.claimed.length > 0;
    }
    if (streak.reward) {
      jade += streak.reward;
      meta.jade += streak.reward;
      meta.totalJade += streak.reward;
    }

    // 归山礼：隔满 3 天没打单人或剧情，回来这一局额外给一次灵玉。
    // ★先判资格再推进账本：同一天第二局 last 已是今天，自然不再隔满 3 天。
    // ★联机局一分不算也不写账本，回头单机该拿的归山礼照样拿。
    const comeback = { day: dailyState.day, last: '', rewarded: '', reward: 0, justDone: false };
    if (!online && CODEX) {
      const prevComeback = CODEX.comebackNormalize(meta.comeback);
      const nextComeback = CODEX.comebackSettle(prevComeback, comeback.day);
      meta.comeback = { last: nextComeback.last, rewarded: nextComeback.rewarded };
      comeback.last = prevComeback.last;
      comeback.rewarded = nextComeback.rewarded;
      comeback.reward = nextComeback.reward;
      comeback.justDone = nextComeback.reward > 0;
    }
    if (comeback.reward) {
      jade += comeback.reward;
      meta.jade += comeback.reward;
      meta.totalJade += comeback.reward;
    }

    // 斗将台：28 天一届，只认单人或剧情击败的挑战者数。
    // ★联机局既不累计也不写档；换届整份清零，已领的阶绝不跨届沿用。
    const duelState = duelTrialState(dailyState.day);
    const duel = {
      cycle: duelState.cycle,
      challengers: 0,
      justDone: [],
      reward: 0,
      done: false
    };
    if (!online && CODEX && duelState.cycle) {
      const nextDuel = CODEX.duelSettle(meta.duel, duelState.cycle, s.challengers);
      meta.duel = { cycle: nextDuel.cycle, challengers: nextDuel.challengers, claimed: nextDuel.claimed };
      duel.challengers = nextDuel.challengers;
      duel.justDone = nextDuel.justDone;
      duel.reward = nextDuel.reward;
      duel.done = nextDuel.claimed.length > 0;
    }
    if (duel.reward) {
      jade += duel.reward;
      meta.jade += duel.reward;
      meta.totalJade += duel.reward;
    }

    // 山海悬赏令：★只认单人或剧情之外的「单人也分自由 / 剧情」——
    // 剧情关卡时长与波次都配平过，悬赏门槛不适配，整份跳过；
    // 联机同样不发也不写档。每天只发一次，达标才写账本。
    // done / remain 是给结算页用的：没达标要说「还差多少、还能再来一局」，
    // 今天已经领过就不能再说「再开一局试试」（那是假动机，玩家会白跑一趟）。
    const bounty = { id: s.bountyId || '', name: '', progress: 0, need: 0,
      remain: 0, reward: 0, justDone: false, met: false, done: false };
    if (!online && !s.campaign && CODEX && CODEX.bountyOf(bounty.id)) {
      const nextBounty = CODEX.bountySettle(meta.bounty, dailyState.day, bounty.id, s);
      bounty.name = nextBounty.def ? nextBounty.def.name : '';
      bounty.progress = nextBounty.progress;
      bounty.need = nextBounty.need;
      bounty.reward = nextBounty.reward;
      bounty.justDone = nextBounty.justDone;
      bounty.met = nextBounty.met;
      // ★读结算后的真实账本，而不是「本次有没有发奖」——
      // 今天先前那局领过时，本局 justDone=false 但 done=true。
      bounty.done = !!(meta.bounty && meta.bounty.day === dailyState.day);
      bounty.remain = Math.max(0, bounty.need - bounty.progress);
      // ★只有真发奖才写账本。不达标 / 脏档不写，保证「没领过」就是 null，
      // 面板侧另用 bountyNormalize 读，脏值不会把资格吞掉。
      if (nextBounty.reward) meta.bounty = nextBounty.state;
    }
    if (bounty.reward) {
      jade += bounty.reward;
      meta.jade += bounty.reward;
      meta.totalJade += bounty.reward;
    }

    // 成就：判定用「累计（已含本局）+ 本局」
    const after = totals();
    const ctx = { total: after, run: s };
    const newAch = [];
    if (CODEX) {
      for (let i = 0; i < CODEX.ACHIEVEMENTS.length; i++) {
        const a = CODEX.ACHIEVEMENTS[i];
        if (codex.ach[a.id]) continue;
        if (CODEX.achMet(a, ctx)) {
          codex.ach[a.id] = 1;
          newAch.push(a);
        }
      }
    }

    // ---------- 局志：这一局的全部最终数值 ----------
    // 只存**显示需要的东西**（名字而不是 id、伤害只留前 6 项、武器前 8 把）。
    // 一条 300~700 字节，60 局约 40KB —— 以后加字段别把 killsBy 全量塞进来。
    const names = CODEX ? CODEX : null;
    const dmgTop = [];
    const dl = s.dmgList || [];
    for (let i = 0; i < dl.length && i < 6; i++) {
      const id = dl[i].src || '';
      dmgTop.push([names ? names.srcLabel(id) : id, Math.round(dl[i].dmg || 0)]);
    }
    const wTop = [];
    const wl2 = s.weapons || [];
    for (let i = 0; i < wl2.length && i < 8; i++) {
      wTop.push([names ? names.srcLabel(wl2[i].id) : wl2[i].id, wl2[i].level || 0]);
    }
    const achNames = [];
    for (let i = 0; i < newAch.length; i++) achNames.push(newAch[i].name);

    let state = 'dead';
    if (s.won) state = 'won';
    else if (s.state) state = s.state;          // 'failed'（剧情时间到）/ 'dead'

    const entry = {
      t: Date.now(),
      mode: online ? 'online' : (s.campaign ? 'story' : 'solo'),
      won: s.won ? 1 : 0,
      state: state,
      char: s.charName || s.charId || '',
      map: s.mapName || s.mapId || '',
      diff: s.diffName || '',
      sec: Math.round(s.time || 0),
      wave: s.wave || 0,
      level: s.level || 0,
      kills: s.kills || 0,
      gold: s.gold || 0,
      dmg: Math.round(s.dmgDealt || 0),
      jade: jade,
      // 局志只记「这局领过哪道日课 / 周历 / 月令 / 逐日誓发了几阶 / 几只新妖 / 归山礼 / 斗将台发没发」，不存整份状态
      daily: daily.justDone ? daily.id : '',
      weekly: weekly.reward,
      season: season.reward,
      streak: streak.reward,
      bestiary: bestiary.reward,
      comeback: comeback.reward,
      duel: duel.reward,
      bounty: bounty.justDone ? bounty.id : '',
      ach: achNames,
      dmgList: dmgTop,
      weapons: wTop,
      combos: s.combos || 0,
      evos: s.evolutions || 0,
      shrines: s.shrineKinds || 0,
      challengers: s.challengers || 0
    };
    codex.history.unshift(entry);                 // 最新的在最前面
    if (codex.history.length > RUN_KEEP) codex.history.length = RUN_KEEP;

    saveCodex();
    saveMeta();
    return {
      jade: jade, newAch: newAch, before: before, codex: codex, meta: meta,
      daily: daily, weekly: weekly, season: season, streak: streak, bestiary: bestiary,
      comeback: comeback, duel: duel, bounty: bounty
    };
  }

  // ---------- 山海谱：买一级 ----------
  // 返回 { ok, reason, cost }。reason 是给界面直接显示的整句中文 ——
  // 只回 false 的话，玩家看到按钮变灰却不知道差什么（商店那边踩过同样的坑）。
  function buyTalent(id) {
    const def = CODEX ? CODEX.TALENT_MAP[id] : null;
    if (!def) return { ok: false, reason: '没有这个天赋' };
    let lv = meta.tal[id] || 0;
    if (lv >= def.max) return { ok: false, reason: '已经点满了' };
    const cost = CODEX.talCost(def, lv);
    if (cost === null) return { ok: false, reason: '已经点满了' };
    if (meta.jade < cost) return { ok: false, reason: '还差 ' + (cost - meta.jade) + ' 点灵玉' };
    meta.jade -= cost;
    meta.tal[id] = lv + 1;
    saveMeta();
    return { ok: true, reason: '', cost: cost };
  }

  // 传给 sim 的天赋快照（只传等级，不传余额 —— 世界不需要知道钱包）
  function talentLevels() {
    const out = {};
    const ids = Object.keys(meta.tal);
    for (let i = 0; i < ids.length; i++) {
      const lv = meta.tal[ids[i]];
      if (lv > 0) out[ids[i]] = lv;
    }
    return out;
  }

  // ---------- 生涯汇总（我的档案用） ----------
  // 与 totals() 的区别：totals 是给成就判定用的「够不够」，这里是给玩家看的
  // 「打成什么样」—— 多了胜率、场均击杀、最高等级、累计时长、天赋级数。
  function career() {
    const t = totals();
    let talTotal = 0;
    if (CODEX) {
      for (let i = 0; i < CODEX.TALENTS.length; i++) {
        let lv = meta.tal[CODEX.TALENTS[i].id] || 0;
        if (lv > CODEX.TALENTS[i].max) lv = CODEX.TALENTS[i].max;
        talTotal += lv;
      }
    }
    return {
      runs: codex.runs,
      wins: codex.wins,
      kills: codex.kills,
      gold: codex.gold,
      dmg: codex.dmg,
      playSec: codex.playSec,
      bestWave: codex.bestWave,
      bestKills: codex.bestKills,
      bestLevel: codex.bestLevel,
      challengers: codex.challengers,
      mobKinds: t.mobKinds,
      mastered: t.mastered,
      // 分母也一起给：界面要写「3 / 15」，模板里算不了（别在模板里查表）
      mobTotal: CODEX ? CODEX.MOB_LIST.length : 0,
      jade: meta.jade,
      jadeTotal: meta.totalJade,
      talTotal: talTotal,
      // 胜率按「局数」算；0 局时给 0，别显示 NaN
      winRate: codex.runs ? Math.round(codex.wins / codex.runs * 100) : 0,
      avgKills: codex.runs ? Math.round(codex.kills / codex.runs) : 0
    };
  }

  // 局志（最新的在前）。返回的就是存档里的数组，界面只读不写。
  function history() {
    return codex.history || [];
  }

  root.VS_PROGRESS = {
    codex: codex,
    meta: meta,
    RUN_KEEP: RUN_KEEP,
    saveCodex: saveCodex,
    saveMeta: saveMeta,
    totals: totals,
    career: career,
    history: history,
    unlockedList: unlockedList,
    settle: settle,
    dailyTrialState: dailyTrialState,
    weeklyTrialState: weeklyTrialState,
    seasonTrialState: seasonTrialState,
    streakTrialState: streakTrialState,
    bestiaryTrialState: bestiaryTrialState,
    comebackTrialState: comebackTrialState,
    duelTrialState: duelTrialState,
    bountyTrialState: bountyTrialState,
    archeryTrialState: archeryTrialState,
    awardArchery: awardArchery,
    buyTalent: buyTalent,
    talentLevels: talentLevels,
    // 调试用：清档（?reset=1 时由 lobby 调用，方便复现新号体验）
    reset: function () {
      root.localStorage.removeItem(KEY_CODEX);
      root.localStorage.removeItem(KEY_META);
      const c = emptyCodex();
      const m = emptyMeta();
      Object.keys(c).forEach(function (k) { codex[k] = c[k]; });
      Object.keys(m).forEach(function (k) { meta[k] = m[k]; });
    }
  };
})(window);
