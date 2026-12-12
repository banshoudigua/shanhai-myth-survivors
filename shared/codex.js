// shared/codex.js —— 「山海榜」的纯数据与判定：山海谱天赋 / 成就 / 图鉴 / 武器精通
//
// 为什么单独一个 shared 文件：
//   ① 天赋的加成必须**前后端同源**（单机在浏览器里算，以后若要联机放开也只改传参）；
//   ② 成就是「声明式条件」，能被 Node 里的回归脚本直接跑，不用开浏览器。
// 写法与 const.js / maps.js 一致：UMD，Node require 拿到对象，浏览器挂 VS.CODEX。
//
// 【约定】本文件不碰 DOM、不碰 localStorage —— 存档读写在 public/js/progress.js。
//   这样 tools/progresstest.js 才能在 Node 里直接验证判定逻辑。

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./const.js'));
  } else {
    root.VS = root.VS || {};
    root.VS.CODEX = factory(root.VS.CONST);
  }
})(typeof self !== 'undefined' ? self : this, function (C) {

  // ============================================================
  // 一、山海谱（局外天赋树）
  // ============================================================
  //
  // 【设计原则】只给「舒适度」，不给「上限伤害」以外的暴击式成长：
  //   · 生命 / 移速 / 拾取 / 开局金币 → 让新手活下来，不改变打法；
  //   · 伤害 / 冷却 → 有感，但每级只有 5% / 4%，且**单机与剧情生效**，
  //     联机一律不传（服务端不认客户端天赋，见 game.js 的开局参数）。
  //
  // per 里的键和 sim 的 attrs 一一对应，加新节点前先确认 recalcAttrs 里读它：
  //   hp        生命上限（绝对值，和神龛的 hp 同一位置汇总）
  //   speedMul  移速倍率
  //   pickupMul 拾取倍率
  //   dmgMul    伤害倍率
  //   cdMul     冷却乘区（负数 = 更快）
  //   gold      开局金币（不是可花余额 shopGold 的直接来源，见 makePlayer）
  // 【上限为什么从 3 提到 8】老存档六项全满只要 18 级 / 1330 灵玉，
  //   老玩家一两天的产出就点完了，之后灵玉只剩数字没有去处。
  //   提到 8 级（48 级总量）并给后段陡一点的价，让「每天攒一点」重新有意义；
  //   仍只是舒适度成长（+40% 伤害 / -32% 冷却上限），且只在单机与剧情生效。
  // ★costs 长度必须与 max 一致：talCost 按下标取价，短了会在半路返回 null
  //   「假装满级」——老版本 3 项就是这个坑，补价时别只加 max。
  const TALENTS = [
    { id: 'vigor', name: '炼气', desc: '生命上限 +12', per: { hp: 12 }, max: 8, costs: [30, 60, 120, 200, 320, 500, 750, 1100] },
    { id: 'stride', name: '疾行', desc: '移速 +6%', per: { speedMul: 0.06 }, max: 8, costs: [30, 60, 120, 200, 320, 500, 750, 1100] },
    { id: 'hand', name: '引灵', desc: '拾取范围 +15%', per: { pickupMul: 0.15 }, max: 8, costs: [25, 50, 100, 170, 270, 420, 630, 920] },
    { id: 'purse', name: '聚宝', desc: '开局金币 +20', per: { gold: 20 }, max: 8, costs: [25, 50, 100, 170, 270, 420, 630, 920] },
    { id: 'blade', name: '利刃', desc: '伤害 +5%', per: { dmgMul: 0.05 }, max: 8, costs: [40, 80, 160, 260, 420, 650, 950, 1400] },
    { id: 'focus', name: '凝神', desc: '技能冷却 -4%', per: { cdMul: -0.04 }, max: 8, costs: [40, 80, 160, 260, 420, 650, 950, 1400] }
  ];

  const TALENT_MAP = {};
  for (let i = 0; i < TALENTS.length; i++) TALENT_MAP[TALENTS[i].id] = TALENTS[i];

  // 某一级的价钱（levels 是「已有几级」）。满级返回 null，界面据此禁用按钮。
  function talCost(def, level) {
    if (!def || level >= def.max) return null;
    const arr = def.costs || [];
    return arr[level] === undefined ? null : arr[level];
  }

  // 把「{id: 等级}」折成一份加成。表里没有的 id、超上限的等级一律夹掉 ——
  // 老存档或手改过的存储不能让玩家凭空多出属性。
  function talBonus(levels) {
    const out = { hp: 0, speedMul: 0, pickupMul: 0, dmgMul: 0, cdMul: 0, gold: 0, used: 0 };
    if (!levels) return out;
    for (let i = 0; i < TALENTS.length; i++) {
      const def = TALENTS[i];
      let lv = levels[def.id] || 0;
      if (lv < 0) lv = 0;
      if (lv > def.max) lv = def.max;
      if (!lv) continue;
      out.used += lv;
      const per = def.per || {};
      const keys = ['hp', 'speedMul', 'pickupMul', 'dmgMul', 'cdMul', 'gold'];
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        if (per[key]) out[key] += per[key] * lv;
      }
    }
    return out;
  }

  // 已花掉的灵玉（用于大厅显示「累计修行」）
  function talSpent(levels) {
    let sum = 0;
    for (let i = 0; i < TALENTS.length; i++) {
      const def = TALENTS[i];
      let lv = (levels && levels[def.id]) || 0;
      if (lv > def.max) lv = def.max;
      for (let j = 0; j < lv; j++) sum += (def.costs[j] || 0);
    }
    return sum;
  }

  // ============================================================
  // 二、成就（声明式条件，便于 Node 直接跑）
  // ============================================================
  //
  // 条件分两类：
  //   total  累计维度的下限（codes 里的累计统计）
  //   run    单局维度的下限（本局 summary）
  // 判定就是「每个键都达标」，不需要给每条成就写一个函数 —— 那样没法测。
  const ACHIEVEMENTS = [
    { id: 'first_blood', name: '初次猎杀', desc: '累计击杀 1 只怪', total: { kills: 1 } },
    { id: 'kill_500', name: '小有斩获', desc: '累计击杀 500 只怪', total: { kills: 500 } },
    { id: 'kill_5000', name: '尸山血海', desc: '累计击杀 5000 只怪', total: { kills: 5000 } },
    { id: 'wave_10', name: '站稳脚跟', desc: '单局撑到第 10 波', run: { wave: 10 } },
    { id: 'wave_20', name: '久战不倒', desc: '单局撑到第 20 波', run: { wave: 20 } },
    { id: 'gold_500', name: '满载而归', desc: '单局赚到 500 金币', run: { gold: 500 } },
    { id: 'level_30', name: '修行有成', desc: '单局升到 30 级', run: { level: 30 } },
    { id: 'combo_5', name: '万象归一', desc: '单局解锁 5 个组合技', run: { combos: 5 } },
    { id: 'evolve_1', name: '兵器进化', desc: '单局完成一次武器进化', run: { evolutions: 1 } },
    { id: 'shrine_3', name: '三祝齐临', desc: '单局领到三种神龛祝福', run: { shrineKinds: 3 } },
    { id: 'challenger_1', name: '逐日者', desc: '累计击败 1 名挑战者', total: { challengers: 1 } },
    { id: 'win_1', name: '初平裂隙', desc: '通关一次', total: { wins: 1 } },
    { id: 'win_5', name: '补天者', desc: '通关 5 次', total: { wins: 5 } },
    { id: 'mob_10', name: '见多识广', desc: '图鉴收录 10 种妖物', total: { mobKinds: 10 } },
    // ★阈值在下面 MOB_LIST 建好之后回填 —— 写死一个数字的话，
    //   一旦表里的怪少于这个数，这条成就永远解不开（且不会报错，只会静默失效）。
    { id: 'mob_all', name: '博物志', desc: '图鉴全收录', total: { mobKinds: 0 } },
    { id: 'master_1', name: '一器通神', desc: '把一件武器练到「精通」', total: { mastered: 1 } }
  ];

  const ACH_MAP = {};
  for (let i = 0; i < ACHIEVEMENTS.length; i++) ACH_MAP[ACHIEVEMENTS[i].id] = ACHIEVEMENTS[i];

  // 一条成就是否达标：ctx = { total: {...}, run: {...} }
  function achMet(ach, ctx) {
    if (!ach) return false;
    const bag = { total: (ctx && ctx.total) || {}, run: (ctx && ctx.run) || {} };
    const groups = ['total', 'run'];
    for (let g = 0; g < groups.length; g++) {
      const need = ach[groups[g]];
      if (!need) continue;
      const have = bag[groups[g]];
      const keys = Object.keys(need);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if ((have[k] || 0) < need[k]) return false;
      }
    }
    return true;
  }

  // ============================================================
  // 三、图鉴 / 武器精通
  // ============================================================
  //
  // 图鉴条目直接从 const.js 的 MOBS 派生，不手写清单 ——
  // 手写的清单会在「加了一只怪但忘了加图鉴」时静默漏掉（项目踩过同类问题）。
  // 【为什么把属性也搬进来】图鉴详情要显示「这只怪强在哪」，而这些数字
  //   本来就在 const.js 的 MOBS 上。派生成一份纯数据（不手写第二份），
  //   改怪的属性时图鉴自动跟着变 —— 手写副本迟早会出现「面板写 12、实际 15」。
  //   派生一条中文「特性」描述，让玩家看懂 aura / charger / summoner 这些字段
  //   到底意味着什么，而不是把 camelCase 直接摆到玩家面前。
  function mobTrait(d) {
    const t = [];
    if (d.kind === 'charger' && d.chargeMul) t.push('周期性冲锋（×' + d.chargeMul + '）');
    if (d.kind === 'buffer' && d.auraSpeedMul) t.push('光环：周围妖物移速 ×' + d.auraSpeedMul);
    if (d.kind === 'buffer' && d.auraHpMul) t.push('光环：周围妖物生命 ×' + d.auraHpMul);
    if (d.kind === 'boss' && d.auraDot) t.push('贴身灼烧：每 ' + d.auraTickSec + ' 秒 ' + d.auraDot + ' 点');
    if (d.kind === 'summoner') t.push('保持距离，召唤妖群');
    if (d.kind === 'devourer') t.push('吞食地上精魄');
    if (d.kind === 'healer') t.push('为周围妖物疗伤');
    if (d.twins) t.push('成对出现，同命相连');
    if (d.mergeSoul) t.push('两只靠近会合体');
    if (d.wangliang) t.push('倒影随行，难以分辨');
    if (d.wobble) t.push('走位飘忽');
    if (d.knockResist) t.push('抗击退 ' + Math.round(d.knockResist * 100) + '%');
    if (d.challenger) t.push('击败必掉宝箱');
    return t.length ? t.join(' · ') : '寻常近身妖物';
  }

  const MOB_LIST = [];
  for (let i = 0; i < C.MOBS.length; i++) {
    const d = C.MOBS[i];
    MOB_LIST.push({
      id: d.id,
      name: d.name || d.id,
      // tier: small/swift/elite/commander/boss/normal —— 图鉴按档位分组显示
      tier: d.tier || 'normal',
      challenger: !!d.challenger,
      // 详情用：基础属性直接从 def 读，视觉图片按 id 对应 tools/mobthumbs.js 产物
      hp: d.hp || 0,
      speed: d.speed || 0,
      dmg: d.dmg || 0,
      r: d.r || 0,
      kind: d.kind || 'melee',
      trait: mobTrait(d)
    });
  }

  // tier 的中文显示名。图鉴列表里只给「精怪 / 妖王」挂标签，
  // 详情面板里则完整显示全部档位（含寻常/迅捷/统领）。
  const TIER_LABEL = {
    normal: '寻常妖物', small: '寻常妖物', swift: '迅捷妖物',
    elite: '精怪', commander: '妖将', boss: '妖王'
  };
  const KIND_LABEL = {
    melee: '近身', charger: '冲锋', buffer: '光环', boss: '首领',
    summoner: '召唤', devourer: '吞噬', healer: '疗愈', merge: '合体'
  };

  // 「图鉴全收录」的阈值跟着 MOBS 表走（见 ACHIEVEMENTS 里 mob_all 的注释）
  for (let i = 0; i < ACHIEVEMENTS.length; i++) {
    if (ACHIEVEMENTS[i].id === 'mob_all') ACHIEVEMENTS[i].total.mobKinds = MOB_LIST.length;
  }

  // 武器精通等级：靠「使用次数 + 通关次数」两条腿走，纯看场次会让挂机也能刷满。
  //   Lv0 未识 → Lv1 初识(用过 1 次) → Lv2 熟稔(5 次) → Lv3 精通(15 次) → Lv4 大成(15 次 + 3 次通关)
  const MASTERY_STEPS = [
    { lv: 0, name: '未识', uses: 0, wins: 0 },
    { lv: 1, name: '初识', uses: 1, wins: 0 },
    { lv: 2, name: '熟稔', uses: 5, wins: 0 },
    { lv: 3, name: '精通', uses: 15, wins: 0 },
    { lv: 4, name: '大成', uses: 15, wins: 3 }
  ];

  // rec = { uses, wins, best }（best = 单局最高等级）
  function masteryOf(rec) {
    const uses = (rec && rec.uses) || 0;
    const wins = (rec && rec.wins) || 0;
    let hit = MASTERY_STEPS[0];
    for (let i = 0; i < MASTERY_STEPS.length; i++) {
      const s = MASTERY_STEPS[i];
      if (uses >= s.uses && wins >= s.wins) hit = s;
    }
    // 下一档要多少（界面显示「还差几次」）
    let next = null;
    for (let i = 0; i < MASTERY_STEPS.length; i++) {
      if (MASTERY_STEPS[i].lv === hit.lv + 1) { next = MASTERY_STEPS[i]; break; }
    }
    return {
      lv: hit.lv,
      name: hit.name,
      uses: uses,
      wins: wins,
      best: (rec && rec.best) || 0,
      nextUses: next ? Math.max(0, next.uses - uses) : 0,
      nextWins: next ? Math.max(0, next.wins - wins) : 0
    };
  }

  // 伤害来源的中文名（结算页的「伤害构成」用）。
  // 特殊来源（不属于任何武器）单独给名字，避免结算里出现一串英文 id。
  const SRC_LABEL = {
    thorns: '反伤',
    other: '其它',
    '': '其它',
    // 第四十轮：陨星是「世界造成」的伤害，不属于任何武器。
    // ★不写这一条的话，结算页的伤害构成里会出现一条叫 `meteor` 的英文
    //   （srcLabel 查不到武器表就原样返回 id），看起来像少了翻译。
    meteor: '陨星',
    // 第四十二轮：地脉灵泉。同一条理由 —— 不写这里，结算页会出现一条叫 `ley` 的英文。
    ley: '地脉'
  };

  function srcLabel(id) {
    if (SRC_LABEL[id] !== undefined) return SRC_LABEL[id];
    const w = C.WEAPON_MAP[id];
    return w ? (w.name || id) : (SRC_LABEL[id] || id);
  }

  // 一局该给多少灵玉。规则要一句话说得清，玩家才不会觉得在抽奖：
  //   击杀 / 8 + 波次 × 2 + 通关 40
  // 普通一局（20 波、300 击杀、没通关）≈ 37 + 40 = 77，够点一到两级天赋。
  function jadeOf(summary) {
    const s = summary || {};
    const kills = s.kills || 0;
    const wave = s.wave || 0;
    const win = s.won ? 40 : 0;
    return Math.max(1, Math.floor(kills / 8) + wave * 2 + win);
  }

  // ============================================================
  // 五、每日试炼（第 107 轮 · 局外日课）
  // ============================================================
  // 为什么判定放 shared/codex.js、存档放 progress.js：
  //   和天赋/成就同一条纪律 —— 规则只有一份，Node 回归能直接跑，
  //   浏览器端不用再抄一遍。服务端不读这份存档，所以不放 shared/sim。
  //
  // 三道题只看**单局结算汇总**（kills / wave / won），不引入新事件、
  // 不改对局循环；按本地日期确定性选题，不消耗任何随机流。
  const DAILY_JADE = 25;
  const DAILY_TRIALS = [
    { id: 'slay', name: '斩妖试炼', desc: '单局击杀 150 只妖', metric: 'kills', need: 150 },
    { id: 'wave', name: '渡劫试炼', desc: '单局撑过 10 波妖潮', metric: 'wave', need: 10 },
    { id: 'win', name: '问鼎试炼', desc: '单局通关一次', metric: 'win', need: 1 }
  ];

  // 日期字符串直接折整数取模。★不用 Date.now/随机：同一天任何设备、任何时刻
  // 打开都是同一道题，跨天自动换题；手改系统时间也算那个日期的题，不额外惩罚。
  function dailyHash(day) {
    let h = 0;
    const s = String(day || '');
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 48 && c <= 57) h = (h * 10 + (c - 48)) % 1000003;
    }
    return h;
  }

  function dailyTrialOf(day) {
    return DAILY_TRIALS[dailyHash(day) % DAILY_TRIALS.length];
  }

  // 达标判定。★只认这一局的真实数字：字符串、负数、未知 metric 一律不算，
  // 防止脏存档/手改 summary 白拿灵玉。
  function dailyTrialMet(def, summary) {
    if (!def || !def.metric) return false;
    const s = summary || {};
    if (def.metric === 'win') return s.won === true;
    if (def.metric !== 'kills' && def.metric !== 'wave') return false;
    const v = s[def.metric];
    return typeof v === 'number' && v >= def.need;
  }

  // ============================================================
  // 六、山海周历（第 108 轮 · 周常挑战）
  // ============================================================
  // 日课管「今天回来打一局」，周历管「这周多打几局」：按本机自然周
  // （周一到周日）累计单局战果，跨过一阶就自动发一次灵玉。
  // ★规则继续只放 shared/codex.js，发放记录放 progress.js 的 vs_meta.weekly；
  //   服务端不读这份存档，所以不放 shared/sim.js，也不进快照/协议。
  // ★只认单人与剧情结算：联机局一分不算（与灵玉/日课同口径）。
  const WEEKLY_GOALS = [
    {
      id: 'hunt', name: '猎妖周', desc: '本周累计击杀妖物', metric: 'kills',
      tiers: [
        { id: 0, name: '初阶', need: 300, reward: 30 },
        { id: 1, name: '中阶', need: 900, reward: 60 },
        { id: 2, name: '高阶', need: 2000, reward: 100 }
      ]
    },
    {
      id: 'ferry', name: '渡劫周', desc: '本周累计妖潮波数（每局波数相加）', metric: 'wave',
      tiers: [
        { id: 0, name: '初阶', need: 20, reward: 30 },
        { id: 1, name: '中阶', need: 60, reward: 60 },
        { id: 2, name: '高阶', need: 120, reward: 100 }
      ]
    },
    {
      id: 'mend', name: '补天周', desc: '本周累计通关次数', metric: 'wins',
      tiers: [
        { id: 0, name: '初阶', need: 1, reward: 40 },
        { id: 1, name: '中阶', need: 3, reward: 80 },
        { id: 2, name: '高阶', need: 6, reward: 150 }
      ]
    }
  ];

  // 周键用「本周周一的 YYYY-MM-DD」。调用方给的是本机日历日，
  // 这里一律按 UTC 解析字符串算星期，避免服务端/浏览器时区差把周界挪一天。
  // ★非法日期（含 2 月 30 日这种会被 Date 自动进位的）返回空串，
  //   让调用方彻底不发奖，而不是悄悄按相邻周结算。
  function weekKeyOf(day) {
    const s = String(day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const ms = Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
    const d = new Date(ms);
    if (!isFinite(ms) || d.toISOString().slice(0, 10) !== s) return '';
    const back = (d.getUTCDay() + 6) % 7;   // 周一 = 0 天回退，周日 = 6 天回退
    return new Date(ms - back * 86400000).toISOString().slice(0, 10);
  }

  // 与日课同一套「日期折整数」取模：同一周永远是同一道题，不消耗随机流。
  function weeklyHash(week) {
    let h = 0;
    const s = String(week || '');
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 48 && c <= 57) h = (h * 10 + (c - 48)) % 1000003;
    }
    return h;
  }

  function weeklyGoalOf(week) {
    return WEEKLY_GOALS[weeklyHash(week) % WEEKLY_GOALS.length];
  }

  // 一阶是否达标：★只认数字进度，字符串 / NaN / 负数都不算。
  function weeklyTierMet(goal, tier, progress) {
    if (!goal || !tier || !goal.metric) return false;
    // ★metric 必须在本表的三个已知键里：手改一个 {metric:'ghost'} 的题，
    //   光看 progress[metric] 是数字就发奖的话等于开了后门。
    if (goal.metric !== 'kills' && goal.metric !== 'wave' && goal.metric !== 'wins') return false;
    const v = progress ? progress[goal.metric] : 0;
    return typeof v === 'number' && isFinite(v) && v >= tier.need;
  }

  // 把存档里的周进度洗成当前周的一份干净状态。
  // ★周键不一致 = 上周残留，整份清零（已领的阶绝不跨周沿用）；
  //   脏数字夹到 0，claimed 只留合法阶号且去重 —— 手改存档最多让自己少拿。
  function weeklyNormalize(week, raw) {
    const out = { week: week || '', kills: 0, wave: 0, wins: 0, claimed: [] };
    if (!week || !raw || typeof raw !== 'object' || raw.week !== week) return out;
    const keys = ['kills', 'wave', 'wins'];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = raw[k];
      if (typeof v === 'number' && isFinite(v) && v > 0) out[k] = Math.floor(v);
    }
    const goal = weeklyGoalOf(week);
    const max = goal ? goal.tiers.length : 0;
    const arr = Array.isArray(raw.claimed) ? raw.claimed : [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v) continue;
      if (v < 0 || v >= max || out.claimed.indexOf(v) >= 0) continue;
      out.claimed.push(v);
    }
    return out;
  }

  // ============================================================
  // 七、山海月令（第 109 轮 · 月常最佳纪录挑战）
  // ============================================================
  // 日课看「今天这一局」，周历看「这周加起来多少」，月令看「这个月最好的一局」：
  // 按本机自然月（YYYY-MM）确定性选一道题，只记录**单局最高纪录**（不累加），
  // 跨过一阶自动发一次灵玉，同一阶本月只发一次，换月自动清零。
  // ★规则继续只放 shared/codex.js，发放记录放 progress.js 的 vs_meta.season；
  //   服务端不读这份存档，所以不放 shared/sim.js，也不进快照/协议。
  // ★只认单人与剧情结算：联机局一分不算（与灵玉/日课/周历同口径）。
  const SEASON_GOALS = [
    {
      id: 'slay', name: '斩月令', desc: '本月单局最高击杀', metric: 'kills',
      tiers: [
        { id: 0, name: '初阶', need: 250, reward: 60 },
        { id: 1, name: '中阶', need: 500, reward: 120 },
        { id: 2, name: '高阶', need: 900, reward: 200 }
      ]
    },
    {
      id: 'tide', name: '渡月令', desc: '本月单局最高妖潮波数', metric: 'wave',
      tiers: [
        { id: 0, name: '初阶', need: 15, reward: 60 },
        { id: 1, name: '中阶', need: 25, reward: 120 },
        { id: 2, name: '高阶', need: 40, reward: 200 }
      ]
    },
    {
      id: 'endure', name: '守月令', desc: '本月单局最长存活秒数', metric: 'time',
      tiers: [
        { id: 0, name: '初阶', need: 300, reward: 60 },
        { id: 1, name: '中阶', need: 600, reward: 120 },
        { id: 2, name: '高阶', need: 900, reward: 200 }
      ]
    }
  ];

  // 月键就是本机日历日的前七位。★严格校验日期：2 月 30 日这种进位假日期不给键，
  // 免得手改系统时间后跨月结算落到不存在的月份上。
  function monthKeyOf(day) {
    const s = String(day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const ms = Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
    const d = new Date(ms);
    if (!isFinite(ms) || d.toISOString().slice(0, 10) !== s) return '';
    return s.slice(0, 7);
  }

  // 与日课/周历同款「日期折整数」取模，但初值与步进不同：
  // 同一个月永远同一道题，跨月自动换；零随机，不消耗任何 nextRand。
  function seasonHash(month) {
    let h = 17;
    const s = String(month || '');
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 48 && c <= 57) h = (h * 10 + (c - 48) + 17) % 1000003;
    }
    return h;
  }

  function seasonGoalOf(month) {
    return SEASON_GOALS[seasonHash(month) % SEASON_GOALS.length];
  }

  // 一阶是否达标：★只认数字最高纪录，字符串 / NaN / 负数都不算。
  function seasonTierMet(goal, tier, best) {
    if (!goal || !tier || !goal.metric) return false;
    // ★metric 必须在本表的三个已知键里：手改一个 {metric:'ghost'} 的题，
    //   光看 best[metric] 是数字就发奖等于开了后门。
    if (goal.metric !== 'kills' && goal.metric !== 'wave' && goal.metric !== 'time') return false;
    const v = best ? best[goal.metric] : 0;
    return typeof v === 'number' && isFinite(v) && v >= tier.need;
  }

  // 把存档里的月进度洗成当前月的一份干净状态。
  // ★月键不一致 = 上月残留，整份清零（已领的阶绝不跨月沿用）；
  //   脏数字夹到 0，claimed 只留合法阶号且去重 —— 手改存档最多让自己少拿。
  function seasonNormalize(month, raw) {
    const out = { month: month || '', kills: 0, wave: 0, time: 0, claimed: [] };
    if (!month || !raw || typeof raw !== 'object' || raw.month !== month) return out;
    const keys = ['kills', 'wave', 'time'];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = raw[k];
      if (typeof v === 'number' && isFinite(v) && v > 0) out[k] = Math.floor(v);
    }
    const goal = seasonGoalOf(month);
    const max = goal ? goal.tiers.length : 0;
    const arr = Array.isArray(raw.claimed) ? raw.claimed : [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v) continue;
      if (v < 0 || v >= max || out.claimed.indexOf(v) >= 0) continue;
      out.claimed.push(v);
    }
    return out;
  }

  // ============================================================
  // 八、逐日誓（第 110 轮 · 连续逐日挑战）
  // ============================================================
  // 日课看「今天这一局」，周历看「这周累计多少」，月令看「本月最好一局」，
  // 逐日誓只看一件事：**有没有一天接一天地回来**。每天单人或剧情打一局算
  // 逐日一天，连续 3 / 7 / 15 天各发一次灵玉；断一天就整份清零重新起算。
  // ★与前三个日历玩法最大的区别：不按日期选题、没有任何随机，只有一条线。
  // ★规则继续只放 shared/codex.js，发放记录放 progress.js 的 vs_meta.streak；
  //   服务端不读这份存档，所以不放 shared/sim.js，也不进快照/协议。
  const STREAK_TIERS = [
    { id: 0, name: '三日报', need: 3, reward: 30 },
    { id: 1, name: '七日誓', need: 7, reward: 60 },
    { id: 2, name: '半月祭', need: 15, reward: 120 }
  ];
  // 连续天数留个宽上限：防止手改存档塞一个超大整数把界面撑坏。
  const STREAK_MAX_DAYS = 9999;

  // 严格校验本机日历日。非法日期（含 2 月 30 日这种被 Date 进位的假日期）返回 false。
  function dayValid(day) {
    const s = String(day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const ms = Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
    if (!isFinite(ms)) return false;
    return new Date(ms).toISOString().slice(0, 10) === s;
  }

  // 日期加减整数天，仍按 UTC 算（避开本机时区让「昨天」挪一天）；非法输入返回空串。
  function dayShift(day, n) {
    if (!dayValid(day)) return '';
    const ms = Date.UTC(Number(String(day).slice(0, 4)), Number(String(day).slice(5, 7)) - 1,
      Number(String(day).slice(8, 10)));
    const step = typeof n === 'number' && isFinite(n) ? Math.floor(n) : 0;
    return new Date(ms + step * 86400000).toISOString().slice(0, 10);
  }

  // 一阶是否达标：★只认数字天数，字符串 / NaN / 负数都不算。
  function streakTierMet(tier, days) {
    if (!tier || typeof days !== 'number' || !isFinite(days)) return false;
    return days >= tier.need;
  }

  // 把存档洗成干净状态：非法日期不沿用、脏天数夹到 0，
  // claimed 只留合法整数阶号且去重 —— 手改存档最多让自己少拿。
  function streakNormalize(raw) {
    const out = { last: '', days: 0, claimed: [] };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.last === 'string' && dayValid(raw.last)) out.last = raw.last;
    if (typeof raw.days === 'number' && isFinite(raw.days) && raw.days > 0) {
      out.days = Math.min(STREAK_MAX_DAYS, Math.floor(raw.days));
    }
    const arr = Array.isArray(raw.claimed) ? raw.claimed : [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v) continue;
      if (v < 0 || v >= STREAK_TIERS.length || out.claimed.indexOf(v) >= 0) continue;
      // ★连一天都没到过却标记「已领这一阶」是矛盾存档（手改/半截写入），
      //   绝不能让它把正常一局的奖励吞掉。
      if (STREAK_TIERS[v].need > out.days) continue;
      out.claimed.push(v);
    }
    return out;
  }

  // 一局结算推进一天。★三条硬规矩：
  //   ① 同一天再来一局 → 原样返回（一天只算一天，也绝不重置）；
  //   ② 上次正好是昨天 → 天数 +1；
  //   ③ 其余情况（断签 / 上次在未来 / 首次）→ 从 1 天起算并清空已领阶，
  //      不让「断签后回去几天」或改系统时间把旧连击接回来。
  function streakAdvance(cur, day) {
    const s = streakNormalize(cur);
    if (!dayValid(day)) return s;
    if (s.last === day) return s;
    if (s.last && dayShift(s.last, 1) === day) {
      s.days = Math.min(STREAK_MAX_DAYS, s.days + 1);
    } else {
      s.days = 1;
      s.claimed = [];
    }
    s.last = day;
    return s;
  }

  // ============================================================
  // 九、妖谱初见（第 111 轮 · 图鉴收藏一次性奖励）
  // ============================================================
  // 日课 / 周历 / 月令 / 逐日誓都按日历发奖，妖谱初见完全不看日期：
  // 一种妖物这辈子第一次被收掉，就发一次灵玉；同一种再收多少只都不给第二份。
  // ★记录在 vs_meta.bestiary.claimed（只有单人或剧情才写），联机局既不发
  //   也不占首次名额 —— 先在联机遇到某妖，回头单机第一次击杀照样有奖。
  // ★规则是纯函数，服务端不读这份存档，不进快照、不改协议。
  const BESTIARY_JADE = 6;

  // 只认当前 MOBS 表里的真实 id。★用 hasOwnProperty 而不是 MOB_MAP[id]，
  // 否则 'toString' / '__proto__' 这些原型键会被当成已知妖物白拿灵玉。
  function bestiaryKnown(id) {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(C.MOB_MAP, id);
  }

  // 把存档里的 claimed 洗成干净状态：未知 id、非字符串、重复项一律丢掉。
  // 手改存档最多让自己少拿，绝不会多拿。
  function bestiaryNormalize(raw) {
    const out = { claimed: [] };
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.claimed)) return out;
    for (let i = 0; i < raw.claimed.length; i++) {
      const id = raw.claimed[i];
      if (!bestiaryKnown(id) || out.claimed.indexOf(id) >= 0) continue;
      out.claimed.push(id);
    }
    return out;
  }

  // 本局首次收录判定。★只认表内 id + 正有限数的击杀，不修改传入对象、
  // 不消耗任何随机流；返回新claimed / 新收录 id / 本次奖励，交给 progress 入账。
  function bestiaryDiscover(raw, killsBy) {
    const st = bestiaryNormalize(raw);
    const ids = [];
    if (!killsBy || typeof killsBy !== 'object') {
      return { claimed: st.claimed, ids: ids, reward: 0 };
    }
    const keys = Object.keys(killsBy);
    for (let i = 0; i < keys.length; i++) {
      const id = keys[i];
      if (!bestiaryKnown(id) || st.claimed.indexOf(id) >= 0) continue;
      const n = killsBy[id];
      if (typeof n !== 'number' || !isFinite(n) || Math.floor(n) < 1) continue;
      st.claimed.push(id);
      ids.push(id);
    }
    return { claimed: st.claimed, ids: ids, reward: ids.length * BESTIARY_JADE };
  }

  // ============================================================
  // 十、归山礼（第 112 轮 · 久别回归奖励）
  // ============================================================
  // 日课/周历/月令/逐日誓奖励「天天来」，妖谱初见奖励「收集」，
  // 归山礼奖励的是「隔了几天又回来」：上次单人或剧情结算到今天隔满 3 天，
  // 回来第一局额外给 40 灵玉，同一天只发一次；联机局既不发也不改记录。
  // ★与逐日誓正相反：逐日誓怕断签，归山礼只在真断过之后给一次安慰，
  //   两件事共用一套合法日期判定，但账本完全分开。
  // ★规则是纯函数，服务端不读这份存档，不进快照、不改协议。
  const COMEBACK_GAP_DAYS = 3;
  const COMEBACK_JADE = 40;

  // 存档只留两件事实：上次单机/剧情是哪天、哪天领过归山礼。
  // 非法日期一律丢掉 —— 手改坏存档最多让自己少拿，不会白拿。
  function comebackNormalize(raw) {
    const out = { last: '', rewarded: '' };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.last === 'string' && dayValid(raw.last)) out.last = raw.last;
    if (typeof raw.rewarded === 'string' && dayValid(raw.rewarded)) out.rewarded = raw.rewarded;
    return out;
  }

  // 是否有资格领归山礼。★三条硬规矩：
  //   ① 今天/上次日期必须合法；② last + 3 天 <= 今天（上次在未来也算没隔满）；
  //   ③ 今天已经领过就不再领（同一天多局只有第一局给）。
  function comebackEligible(cur, day) {
    const st = comebackNormalize(cur);
    if (!dayValid(day) || !st.last) return false;
    if (st.rewarded === day || st.rewarded > day) return false;
    return dayShift(st.last, COMEBACK_GAP_DAYS) <= day;
  }

  // 一局结算推进记录。★不改传入对象，返回新账本与本次奖励；
  // 日期非法时原样返回，绝不因为一个坏 day 把旧记录抹掉。
  function comebackSettle(cur, day) {
    const st = comebackNormalize(cur);
    if (!dayValid(day)) return { last: st.last, rewarded: st.rewarded, reward: 0 };
    const reward = comebackEligible(st, day) ? COMEBACK_JADE : 0;
    st.last = day;
    if (reward) st.rewarded = day;
    return { last: st.last, rewarded: st.rewarded, reward: reward };
  }

  // ============================================================
  // 十一、斗将台（第 113 轮 · 赛季挑战）
  // ============================================================
  // 日课看今天、周历看本周、月令看本月最佳、逐日誓看连续天数、
  // 妖谱初见看首见、归山礼看久别重逢；斗将台只看一件事：
  // **这个赛季打掉了多少名「挑战者」**。挑战者是自由模式里定时出现的精英，
  // runSummary().challengers 已经是现成口径，不需要给 sim 增加任何字段。
  // ★赛季按本机日历日算，28 天一届；不按日期选题、零随机。
  // ★规则继续只放 shared/codex.js，发放记录放 progress.js 的 vs_meta.duel；
  //   服务端不读这份存档，不进快照、不改协议、不触 applySnap() 四处契约。
  const DUEL_CYCLE_DAYS = 28;
  const DUEL_EPOCH = '2026-01-05';
  const DUEL_MAX = 9999;
  const DUEL_TIERS = [
    { id: 0, name: '初阶', need: 2, reward: 60 },
    { id: 1, name: '中阶', need: 6, reward: 120 },
    { id: 2, name: '高阶', need: 15, reward: 240 }
  ];

  // 赛季键形如 D13。★早于起始日或日期非法一律返回空串，
  //   免得改系统时间到很久以前还能按「负数届」白拿奖励。
  function duelCycleOf(day) {
    if (!dayValid(day)) return '';
    const t = Date.UTC(Number(String(day).slice(0, 4)), Number(String(day).slice(5, 7)) - 1,
      Number(String(day).slice(8, 10)));
    const e = Date.UTC(2026, 0, 5);
    const n = Math.floor((t - e) / (DUEL_CYCLE_DAYS * 86400000));
    return n >= 0 ? ('D' + (n + 1)) : '';
  }

  function duelCycleLabel(cycle) {
    const m = /^D([1-9]\d*)$/.exec(String(cycle || ''));
    return m ? ('第 ' + Number(m[1]) + ' 届') : '';
  }

  // 一阶是否达标：★只认数字，字符串 / NaN / 负数都不算。
  function duelTierMet(tier, challengers) {
    if (!tier || !(tier.need > 0)) return false;
    return typeof challengers === 'number' && isFinite(challengers) && challengers >= tier.need;
  }

  // 把存档洗成当前结构：坏届号整份当新档；脏人数夹到 0；
  // claimed 只留合法整数阶号并去重，★「人数没到却已领」的矛盾阶丢掉。
  function duelNormalize(raw) {
    const out = { cycle: '', challengers: 0, claimed: [] };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.cycle !== 'string' || !/^D[1-9]\d*$/.test(raw.cycle)) return out;
    out.cycle = raw.cycle;
    if (typeof raw.challengers === 'number' && isFinite(raw.challengers) && raw.challengers > 0) {
      out.challengers = Math.min(DUEL_MAX, Math.floor(raw.challengers));
    }
    const arr = Array.isArray(raw.claimed) ? raw.claimed : [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v) continue;
      if (v < 0 || v >= DUEL_TIERS.length || out.claimed.indexOf(v) >= 0) continue;
      if (DUEL_TIERS[v].need > out.challengers) continue;
      out.claimed.push(v);
    }
    return out;
  }

  // 一局结算推进赛季。★换届整份清零，绝不把上一届的人数与已领阶带过去；
  // 只认正有限整数，不改传入对象，零随机。
  function duelSettle(raw, cycle, challengers) {
    const st = duelNormalize(raw);
    const none = { cycle: st.cycle, challengers: st.challengers, claimed: st.claimed,
      reward: 0, justDone: [] };
    if (!/^D[1-9]\d*$/.test(String(cycle || ''))) return none;
    if (st.cycle !== cycle) {
      st.cycle = cycle;
      st.challengers = 0;
      st.claimed = [];
    }
    if (typeof challengers === 'number' && isFinite(challengers) && challengers > 0) {
      st.challengers = Math.min(DUEL_MAX, st.challengers + Math.floor(challengers));
    }
    const justDone = [];
    let reward = 0;
    for (let i = 0; i < DUEL_TIERS.length; i++) {
      const tier = DUEL_TIERS[i];
      if (st.claimed.indexOf(i) >= 0) continue;
      if (!duelTierMet(tier, st.challengers)) continue;
      st.claimed.push(i);
      justDone.push({ name: tier.name, need: tier.need, reward: tier.reward });
      reward += tier.reward;
    }
    return { cycle: st.cycle, challengers: st.challengers, claimed: st.claimed,
      reward: reward, justDone: justDone };
  }

  // 山海悬赏令（第 116 轮）：玩家在开局前从三张悬赏里挑一张，本局带着一个
  // 明确目标打。★与前七套局外体系的分界是「玩家主动选目标 + 局内实时进度」：
  // 日/周/月/逐日/归山/斗将都是结算后自动算，悬赏令是开局前选、局中看着打。
  // 每天最多领一次悬赏灵玉，防止同一张令反复刷；联机局不算也不写档；
  // 剧情《补天纪》关卡时长与波次是配平过的，悬赏令整份跳过。
  // 规则继续只放 shared/codex.js（Node 可直接验），账本放 progress.js 的
  // vs_meta.bounty；不进快照、不改协议、不触 applySnap() 四处契约。
  const BOUNTIES = [
    { id: 'hunt', name: '斩妖令', metric: 'kills', need: 60, reward: 20, desc: '单局击败 60 只妖物' },
    { id: 'watch', name: '守夜令', metric: 'wave', need: 15, reward: 20, desc: '单局撑到第 15 波' },
    { id: 'endure', name: '耐久令', metric: 'time', need: 300, reward: 20, desc: '单局存活满 5 分钟' }
  ];

  // ★按表逐项比对，不用对象查表：__proto__ / toString 之流的字符串不能冒充悬赏。
  function bountyOf(id) {
    for (let i = 0; i < BOUNTIES.length; i++) {
      if (BOUNTIES[i].id === id) return BOUNTIES[i];
    }
    return null;
  }

  // 局内进度：只认有限非负数字，封顶在 need（HUD 的百分比不会超过 100%）。
  function bountyValue(def, live) {
    if (!def) return 0;
    const n = live ? live[def.metric] : 0;
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return 0;
    return Math.min(def.need, Math.floor(n));
  }

  function bountyMet(def, live) {
    if (!def || !(def.need > 0) || !live) return false;
    const n = live[def.metric];
    return typeof n === 'number' && isFinite(n) && n >= def.need;
  }

  // 账本只记「哪天领过哪张令」。★脏日期 / 未知 id 一律洗掉，
  // 手改存档不能把今天的悬赏资格吞掉，也不能白拿一次。
  function bountyNormalize(raw) {
    const out = { day: '', id: '' };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.day === 'string' && dayValid(raw.day)) out.day = raw.day;
    if (out.day && bountyOf(raw.id)) out.id = raw.id;
    return out;
  }

  // 同一天只发一次；日期非法、未知悬赏、今天已领都直接拒绝。
  function bountyEligible(raw, day, id) {
    if (!dayValid(day) || !bountyOf(id)) return false;
    return bountyNormalize(raw).day !== day;
  }

  // 一局结算：不达标时原样保留旧账本；达标才写「今天已领这张令」。
  // 不改传入对象，零随机，不消耗 nextRand。
  function bountySettle(raw, day, id, live) {
    const st = bountyNormalize(raw);
    const def = bountyOf(id);
    const none = { state: st, def: def, progress: def ? bountyValue(def, live) : 0,
      need: def ? def.need : 0, reward: 0, met: false, justDone: false };
    if (!def || !bountyEligible(raw, day, id)) return none;
    if (!bountyMet(def, live)) return none;
    const next = { day: day, id: id };
    return { state: next, def: def, progress: def.need, need: def.need,
      reward: def.reward, met: true, justDone: true };
  }

  // ============================================================
  // 十二、后羿射日（第 118 轮 · 大厅互动小游戏）
  // ============================================================
  // 前十一套局外体系全是「结算后自动算」，玩家不亲手玩任何东西；
  // 这一套反过来：大厅里一个真正能玩的小游戏——30 秒内点落飞过的金乌，
  // 单局得分刷新「今日最高分」，三档目标当天各发一次灵玉。
  //
  // ★为什么规则放这里：计分/达标/发奖必须能被 Node 直接验（不开浏览器），
  //   存档读写仍在 progress.js —— 与前面十一套同一条纪律。
  // ★为什么按「今日最高分」而不是累计：累计分可以被反复点刷，最高分只认
  //   单次上限，玩家每次都要「再开一局」才可能改写，正好补 D（目标动机）。
  // ★零随机：目标出现的位置/时刻由页面自己的 LCG 算，规则层只认喂进来的分数；
  //   服务端不读这份存档、不进快照、不改协议，联机玩家不参与（大厅本地娱乐）。
  const ARCHERY = {
    roundSec: 30,            // 一局 30 秒
    hitScore: 10,            // 射中一只金乌的基础分
    perfectScore: 25,        // 射中带火冠的金乌（少见）额外多给分
    tierGoals: [60, 120, 200], // 三档门槛（今日最高分）
    tierJade: [15, 30, 60],    // 三档灵玉
    scoreCap: 9999           // 单次分数上限：手改/异常喂分也封顶，杜绝刷奖
  };

  // 只认「有限、非负、整数化并封顶」的分数。NaN / Infinity / 负数 / 字符串
  // 一律当 0 —— 手改存档或调试喂脏值都不该凭空拿到奖励。
  function archeryClampScore(raw) {
    if (typeof raw !== 'number' || !isFinite(raw) || raw < 0) return 0;
    return Math.min(Math.floor(raw), ARCHERY.scoreCap);
  }

  // 某档是否已达标：★只认数字分数，字符串 "200" 不算（防手改）。
  function archeryTierMet(tierIndex, score) {
    if (!Number.isInteger(tierIndex) || tierIndex < 0 || tierIndex >= ARCHERY.tierGoals.length) return false;
    const s = archeryClampScore(score);
    return s >= ARCHERY.tierGoals[tierIndex];
  }

  // 账本：{ day:'YYYY-MM-DD', best:今日最高分, claimed:[已领档号] }
  // ★best 与 claimed 都按天归零，跨天必须整份刷新；脏档号（原型键/越界/非整数）
  // 一律洗掉 —— 手改 claimed 塞满三档也不能白拿跨天的灵玉。
  function archeryNormalize(raw, day) {
    const out = { day: '', best: 0, claimed: [] };
    if (!dayValid(day)) return out;
    out.day = day;
    if (!raw || typeof raw !== 'object') return out;
    if (raw.day === day) {
      out.best = archeryClampScore(raw.best);
      if (Array.isArray(raw.claimed)) {
        for (let i = 0; i < raw.claimed.length; i++) {
          const t = raw.claimed[i];
          if (Number.isInteger(t) && t >= 0 && t < ARCHERY.tierGoals.length &&
              out.claimed.indexOf(t) < 0) out.claimed.push(t);
        }
      }
    }
    return out;
  }

  // 结算一次游戏得分：返回 { state, gained:[新达标档号], reward, best, newBest }。
  // ★不动传入对象、零随机。★同一档当天只发一次（claimed 去重）；
  // ★分数没超过今日最高分时仍可能补领「之前没领过、但新分数够得着」的档——
  //   但绝不会重复发已领过的档；这样「今天又打了一局但更差」不会白拿，
  //   「今天第一次打到 200」会把 60/120/200 三档一次性补齐。
  function archeryAward(raw, day, score) {
    const st = archeryNormalize(raw, day);
    const s = archeryClampScore(score);
    const gained = [];
    let reward = 0;
    if (!dayValid(day)) return { state: st, gained: gained, reward: 0, best: 0, newBest: false };
    const newBest = s > st.best;
    if (newBest) st.best = s;
    for (let i = 0; i < ARCHERY.tierGoals.length; i++) {
      if (st.claimed.indexOf(i) >= 0) continue;   // 今天领过这一档
      if (s >= ARCHERY.tierGoals[i]) {
        st.claimed.push(i);
        gained.push(i);
        reward += ARCHERY.tierJade[i];
      }
    }
    return { state: st, gained: gained, reward: reward, best: st.best, newBest: newBest };
  }

  return {
    TALENTS, TALENT_MAP, talCost, talBonus, talSpent,
    ACHIEVEMENTS, ACH_MAP, achMet,
    MOB_LIST, TIER_LABEL, KIND_LABEL,
    MASTERY_STEPS, masteryOf,
    srcLabel, jadeOf,
    DAILY_JADE, DAILY_TRIALS, dailyTrialOf, dailyTrialMet,
    WEEKLY_GOALS, weekKeyOf, weeklyHash, weeklyGoalOf, weeklyTierMet, weeklyNormalize,
    SEASON_GOALS, monthKeyOf, seasonHash, seasonGoalOf, seasonTierMet, seasonNormalize,
    STREAK_TIERS, STREAK_MAX_DAYS, dayValid, dayShift,
    streakTierMet, streakNormalize, streakAdvance,
    BESTIARY_JADE, bestiaryKnown, bestiaryNormalize, bestiaryDiscover,
    COMEBACK_GAP_DAYS, COMEBACK_JADE, comebackNormalize, comebackEligible, comebackSettle,
    DUEL_CYCLE_DAYS, DUEL_EPOCH, DUEL_MAX, DUEL_TIERS,
    duelCycleOf, duelCycleLabel, duelTierMet, duelNormalize, duelSettle,
    BOUNTIES, bountyOf, bountyValue, bountyMet, bountyNormalize, bountyEligible, bountySettle,
    ARCHERY, archeryClampScore, archeryTierMet, archeryNormalize, archeryAward
  };
});
