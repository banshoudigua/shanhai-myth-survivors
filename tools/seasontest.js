// tools/seasontest.js —— 山海月令（第 109 轮 · 月常最佳纪录挑战）的纯逻辑回归
//
// 守什么：
//   ① 月键按本机日历日拆出 YYYY-MM，同月稳定选题、换月清零
//   ② 只记**本月单局最高纪录**（不累加），跨过一阶自动发灵玉
//   ③ ★同一阶本月只发一次，联机局数字全达标也一分不算、不写存档
//   ④ ★脏 summary / 跨月残留 / 手改 claimed 都不能白拿灵玉
//
// 和 dailytest / weeklytest 一样用假 localStorage 顶浏览器，规则在 shared/codex.js，
// 读写在 public/js/progress.js；不碰服务器世界、快照与协议。

const CODEX = require('../shared/codex.js');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('  PASS  ' + name); }
  else { fail += 1; console.log('  FAIL  ' + name + (extra !== undefined ? ('  -> ' + extra) : '')); }
}

// ---------- 假浏览器存档 ----------
const store = {};
global.window = {
  localStorage: {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem: function (k, v) { store[k] = String(v); },
    removeItem: function (k) { delete store[k]; }
  },
  VS: { CODEX: CODEX }
};
require('../public/js/progress.js');
const P = global.window.VS_PROGRESS;

function monthShift(month, n) {
  const p = month.split('-');
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

function dayOfMonth(month, day) {
  return month + '-' + (day < 10 ? '0' : '') + day;
}

function reset() {
  P.reset();
  P.meta.season = null;
  P.codex.history.length = 0;
}

// 一局的结算汇总：只给判定要读的字段。
function runOf(amount, won) {
  return {
    kills: amount,
    wave: amount,
    won: won === true,
    gold: 0,
    time: 0,
    dmgDealt: 0
  };
}

// 按题目需要的口径造一局。月令三题都是「单局最高纪录」，一局只给一个数字。
function goalRun(goal, amount) {
  const s = runOf(0, false);
  s[goal.metric] = amount;
  return s;
}

// 找一道指定 metric 的月令（从 2026-12 起算的 120 个月内一定有）。
function findMonth(metric) {
  for (let i = 0; i < 120; i++) {
    const month = monthShift('2026-12', i);
    if (CODEX.seasonGoalOf(month).metric === metric) return month;
  }
  return '';
}

console.log('=== 山海月令（月常最佳纪录挑战）回归 ===');

// ---------- ① 题面与月键 ----------
const goals = CODEX.SEASON_GOALS;
ok('三道月令都在表里', goals.length === 3, goals.length);
ok('★三道题 id 不重复', goals[0].id !== goals[1].id && goals[1].id !== goals[2].id &&
  goals[0].id !== goals[2].id);
ok('每道题都有中文名与说明', goals.every(function (g) {
  return !!g.name && /[\u4e00-\u9fa5]/.test(g.name) && /[\u4e00-\u9fa5]/.test(g.desc);
}));
ok('★三道题 metric 都只认已知的单局纪录字段', goals.every(function (g) {
  return g.metric === 'kills' || g.metric === 'wave' || g.metric === 'time';
}));
ok('每道题恰好三阶', goals.every(function (g) { return g.tiers.length === 3; }));
ok('★每道题的阶号连续且门槛递增', goals.every(function (g) {
  for (let i = 0; i < g.tiers.length; i++) {
    if (g.tiers[i].id !== i) return false;
    if (i && g.tiers[i].need <= g.tiers[i - 1].need) return false;
  }
  return true;
}));
ok('★每道题奖励都为正且逐阶变多', goals.every(function (g) {
  for (let i = 0; i < g.tiers.length; i++) {
    if (!(g.tiers[i].reward > 0)) return false;
    if (i && g.tiers[i].reward <= g.tiers[i - 1].reward) return false;
  }
  return true;
}));
ok('每阶都有中文名（结算页要显示）', goals.every(function (g) {
  return g.tiers.every(function (t) { return /[\u4e00-\u9fa5]/.test(t.name); });
}));
ok('★月令门槛与周历累计门槛不是同一套（两件玩法不重复）', goals.every(function (g) {
  return CODEX.WEEKLY_GOALS.every(function (wg) {
    return wg.metric !== g.metric || wg.tiers[0].need !== g.tiers[0].need;
  });
}));
ok('月键从日历日正确拆出', CODEX.monthKeyOf('2026-12-08') === '2026-12');
ok('★同一月不同日给出的月键一致', CODEX.monthKeyOf('2026-12-01') === CODEX.monthKeyOf('2026-12-31'));
ok('★跨月换键', CODEX.monthKeyOf('2027-01-01') === '2027-01');
ok('★非法日期不给月键', CODEX.monthKeyOf('not-a-date') === '');
ok('★进位出来的假日期不给月键', CODEX.monthKeyOf('2026-02-30') === '');
ok('★只给 YYYY-MM 也不算合法日历日', CODEX.monthKeyOf('2026-12') === '');

const monthA = '2026-12';
ok('★同一月反复选题结果一致（无随机）',
  CODEX.seasonGoalOf(monthA).id === CODEX.seasonGoalOf(monthA).id &&
  CODEX.seasonHash(monthA) === CODEX.seasonHash(monthA));
let monthSeen = {};
for (let i = 0; i < 120; i++) {
  const m = monthShift('2026-12', i);
  monthSeen[CODEX.seasonGoalOf(m).id] = 1;
}
ok('连续 120 个月都抽到表里真实存在的题', Object.keys(monthSeen).length > 0);
ok('三道题在轮换里都会出现', Object.keys(monthSeen).length === 3, Object.keys(monthSeen).join(','));

// ---------- ② 达标判据本身 ----------
const slay = goals[0];
const first = slay.tiers[0];
ok('★差一点不算', !CODEX.seasonTierMet(slay, first, { kills: first.need - 1 }));
ok('刚好达标算', CODEX.seasonTierMet(slay, first, { kills: first.need }));
ok('★字符串数字不算', !CODEX.seasonTierMet(slay, first, { kills: String(first.need) }));
ok('★NaN 不算', !CODEX.seasonTierMet(slay, first, { kills: NaN }));
ok('★负数不算', !CODEX.seasonTierMet(slay, first, { kills: -first.need }));
ok('★Infinity 不算', !CODEX.seasonTierMet(slay, first, { kills: Infinity }));
ok('★拿波数凑击杀不算', !CODEX.seasonTierMet(slay, first, { wave: 99999, kills: 0 }));
ok('★空纪录不算', !CODEX.seasonTierMet(slay, first, null));
ok('★未知 metric 的题不算', !CODEX.seasonTierMet({ id: 'x', metric: 'ghost' }, { need: 1 }, { ghost: 999 }));
ok('★高阶不能拿低阶的纪录凑', !CODEX.seasonTierMet(slay, slay.tiers[2], { kills: slay.tiers[0].need }));

// ---------- ③ 存档清洗 ----------
const cleaned = CODEX.seasonNormalize(monthA, {
  month: '2020-01', kills: 9999, wave: 9999, time: 9999, claimed: [0, 1, 2]
});
ok('★上月残留整份清零（已领的阶不跨月）',
  cleaned.month === monthA && cleaned.kills === 0 && cleaned.wave === 0 &&
  cleaned.time === 0 && cleaned.claimed.length === 0, JSON.stringify(cleaned));
const dirty = CODEX.seasonNormalize(monthA, {
  month: monthA, kills: -12, wave: '999', time: NaN, claimed: [0, 0, 3, '1', 1.5]
});
ok('★脏数字夹到 0', dirty.kills === 0 && dirty.wave === 0 && dirty.time === 0, JSON.stringify(dirty));
ok('★非法阶号/重复/字符串都进不了 claimed',
  dirty.claimed.length === 1 && dirty.claimed[0] === 0, JSON.stringify(dirty.claimed));
ok('空存档洗出来是本月零纪录',
  CODEX.seasonNormalize(monthA, null).month === monthA &&
  CODEX.seasonNormalize(monthA, null).claimed.length === 0);
ok('★合法小数纪录向下取整（不会拿 0.9 秒当一秒）',
  CODEX.seasonNormalize(monthA, { month: monthA, time: 10.9 }).time === 10);

// ---------- ④ 三道题各跑一遍：未达标 / 达标 / 重复 / 满阶 ----------
for (let gi = 0; gi < goals.length; gi++) {
  const goal = goals[gi];
  const month = findMonth(goal.metric);
  const day = dayOfMonth(month, 8);
  ok('[' + goal.id + '] 找到真实月令', !!month && CODEX.seasonGoalOf(month).id === goal.id, month);

  reset();
  let st = P.seasonTrialState(day);
  ok('[' + goal.id + '] 新号本月纪录为零且三阶未领',
    st.month === month && st.id === goal.id && st.tiers.length === 3 &&
    st.claimedCount === 0 && st.tiers.every(function (t) { return !t.claimed && !t.met; }), JSON.stringify(st));

  // ★核心反向场景：两局差一点的纪录加起来够门槛，也绝不发奖（因为只取最高）。
  const below = goalRun(goal, goal.tiers[0].need - 1);
  let r = P.settle(below, { day: day });
  ok('★[' + goal.id + '] 差一点结算不领阶',
    r.season.justDone.length === 0 && r.season.reward === 0 && !r.season.done);
  r = P.settle(below, { day: day });
  ok('★[' + goal.id + '] 两局差一点的纪录不累加（只留最高）',
    r.season.justDone.length === 0 && r.season.reward === 0 &&
    P.meta.season[goal.metric] === goal.tiers[0].need - 1, JSON.stringify(P.meta.season));
  ok('[' + goal.id + '] 没达标局志不记月令奖励', P.codex.history[0].season === 0);

  const hit1 = goalRun(goal, goal.tiers[0].need);
  const jadeBeforeHit = P.meta.jade;
  r = P.settle(hit1, { day: day });
  ok('[' + goal.id + '] 第一阶达标当局发奖',
    r.season.justDone.length === 1 && r.season.reward === goal.tiers[0].reward,
    JSON.stringify(r.season));
  ok('[' + goal.id + '] 本局灵玉 = 基础 + 日课 + 周历 + 月令，且余额按这份增量入账',
    r.jade === CODEX.jadeOf(hit1) + r.daily.reward + r.weekly.reward + r.season.reward &&
    P.meta.jade === jadeBeforeHit + r.jade, 'jade=' + r.jade);
  ok('[' + goal.id + '] 存档记下第一阶且局志也记上',
    P.meta.season.claimed.length === 1 && P.meta.season.claimed[0] === 0 &&
    P.codex.history[0].season === goal.tiers[0].reward);
  ok('[' + goal.id + '] 回执带阶名与门槛',
    r.season.name === goal.name && r.season.justDone[0].name === goal.tiers[0].name &&
    r.season.justDone[0].need === goal.tiers[0].need);

  const jadeBefore = P.meta.jade;
  const r2 = P.settle(hit1, { day: day });
  ok('★[' + goal.id + '] 同一局再结算绝不重复发第一阶',
    r2.season.justDone.length === 0 && r2.season.reward === 0 &&
    P.meta.jade === jadeBefore + CODEX.jadeOf(hit1) + r2.daily.reward + r2.weekly.reward,
    'jade=' + P.meta.jade);
  ok('[' + goal.id + '] 重复结算仍显示本月已领一阶',
    P.seasonTrialState(day).claimedCount === 1);

  // 纪录继续变好但还没到下一阶：不该多发一分。
  const better = goalRun(goal, goal.tiers[1].need - 1);
  const rBetter = P.settle(better, { day: day });
  ok('★[' + goal.id + '] 纪录变好但没跨下一阶就不另发奖',
    rBetter.season.justDone.length === 0 && rBetter.season.reward === 0 &&
    P.meta.season[goal.metric] === goal.tiers[1].need - 1);

  for (let ti = 1; ti < goal.tiers.length; ti++) {
    const rTier = P.settle(goalRun(goal, goal.tiers[ti].need), { day: day });
    ok('[' + goal.id + '] 第 ' + (ti + 1) + ' 阶达标后领到',
      rTier.season.justDone.length === 1 && rTier.season.reward === goal.tiers[ti].reward &&
      P.meta.season.claimed.indexOf(ti) >= 0, JSON.stringify(rTier.season));
  }
  ok('[' + goal.id + '] 三阶都领完状态是满了', P.seasonTrialState(day).claimedCount === 3);
  const r3 = P.settle(goalRun(goal, 99999), { day: day });
  ok('★[' + goal.id + '] 满阶之后再来一局一分月令奖励都不发',
    r3.season.justDone.length === 0 && r3.season.reward === 0, JSON.stringify(r3.season));
}

// ---------- ⑤ 联机 / 跨月 / 脏存档 ----------
const slayMonth = findMonth('kills');
const slayDay = dayOfMonth(slayMonth, 8);
reset();
const onlineR = P.settle(runOf(99999, true), { online: true, day: slayDay });
ok('★★联机局数字全达标也不发月令灵玉',
  onlineR.season.reward === 0 && onlineR.season.justDone.length === 0 && P.meta.jade === 0);
ok('★联机局连月纪录都不写（不能借开黑刷月令）',
  P.meta.season === null && P.codex.history[0].season === 0);

reset();
P.settle(runOf(CODEX.WEEKLY_GOALS[0].tiers[0].need + 1000, false), { day: slayDay });
const beforeMonth = JSON.stringify(P.meta.season);
reset();
P.settle(runOf(99999, false), { day: slayDay });
ok('前置：本月已经领到多阶', P.seasonTrialState(slayDay).claimedCount > 0, beforeMonth);
const nextMonth = monthShift(slayMonth, 1);
ok('★换月是真的换了月键', nextMonth !== slayMonth, nextMonth + ' vs ' + slayMonth);
const nextDay = dayOfMonth(nextMonth, 8);
const nextGoal = CODEX.seasonGoalOf(nextMonth);
const nextAmount = nextGoal.tiers[0].need;
// ★先只查状态、不结算：上月的高纪录与三阶已领必须整份清零。
const nextState = P.seasonTrialState(nextDay);
ok('★换月纪录清零且已领阶不带过去',
  nextState.month === nextMonth && nextState.best === 0 && nextState.claimedCount === 0,
  JSON.stringify(nextState));
const rNext = P.settle(goalRun(nextGoal, nextAmount), { day: nextDay });
ok('★上月已领的阶不会带到新月白送（只可能领到新月第一阶）',
  rNext.season.justDone.length === 1 && rNext.season.justDone[0].need === nextGoal.tiers[0].need &&
  P.meta.season.claimed.length === 1,
  JSON.stringify(rNext.season));
ok('★新月显示的是新目标纪录', P.seasonTrialState(nextDay).month === nextMonth &&
  P.seasonTrialState(nextDay).best === nextAmount);

reset();
P.meta.season = { month: slayMonth, kills: -1, wave: 'x', time: NaN, claimed: [3, '1', 1.5, -1] };
const dirtyState = P.seasonTrialState(slayDay);
ok('★脏存档的月纪录全为零', dirtyState.best === 0 && dirtyState.tiers.every(function (t) { return t.progress === 0; }),
  JSON.stringify(dirtyState.tiers));
ok('★脏存档的非法 claimed 不算已领', dirtyState.claimedCount === 0);
const dirtyR = P.settle(runOf(1, false), { day: slayDay });
ok('★脏存档不会吞掉正常一局的纪录', P.meta.season[CODEX.seasonGoalOf(slayMonth).metric] >= 1 &&
  dirtyR.season.reward === 0);

reset();
P.meta.season = { month: '2019-01', kills: 99999, wave: 99999, time: 99999, claimed: [0, 1, 2] };
const staleR = P.settle(runOf(1, false), { day: slayDay });
ok('★跨月残留的高纪录不能当局白拿奖', staleR.season.reward === 0 && staleR.season.justDone.length === 0);
ok('跨月残留被本月一份干净纪录覆盖', P.meta.season.month === slayMonth &&
  P.meta.season[CODEX.seasonGoalOf(slayMonth).metric] === 1);

reset();
const dirtySummary = { kills: '99999', wave: -5, time: NaN, won: 'true', gold: 0, dmgDealt: 0 };
const dirtySumR = P.settle(dirtySummary, { day: slayDay });
ok('★脏 summary 的字符串/负数/NaN 不进月纪录',
  dirtySumR.season.reward === 0 && P.meta.season.kills === 0 && P.meta.season.wave === 0 &&
  P.meta.season.time === 0, JSON.stringify(P.meta.season));

const badState = P.seasonTrialState('not-a-date');
ok('★非法日期参数按本机今天处理，不会算出空月令',
  /^\d{4}-\d{2}$/.test(badState.month) && badState.tiers.length === 3, JSON.stringify(badState));
reset();
ok('★新号存档里没有月令残留', P.meta.season === null && store['vs_meta'] === undefined);

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exitCode = fail ? 1 : 0;
