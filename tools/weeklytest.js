// tools/weeklytest.js —— 山海周历（第 108 轮 · 局外周常挑战）的纯逻辑回归
//
// 守什么：
//   ① 周键按本机日历日折算到周一，同一周稳定选题、换周清零
//   ② 单人或剧情的累计达标才逐阶发灵玉，同一阶一周只发一次
//   ③ ★联机局哪怕数字全达标也一分不算、不写存档
//   ④ ★脏 summary / 跨周残留 / 手改 claimed 都不能白拿灵玉
//
// 和 dailytest 一样用假 localStorage 顶浏览器，规则在 shared/codex.js，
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

function dayShift(day, n) {
  const p = day.split('-');
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n));
  return d.toISOString().slice(0, 10);
}

function reset() {
  P.reset();
  P.meta.weekly = null;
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

// 按题目需要的口径造一局。wins 题一局只算一次通关。
function goalRun(goal, amount) {
  if (goal.metric === 'wins') return runOf(0, amount > 0);
  const s = runOf(0, false);
  s[goal.metric] = amount;
  return s;
}

// 找一道指定 metric 的周题（从 2026-12-07 起算的 120 周内一定有）。
function findWeek(metric) {
  for (let i = 0; i < 120; i++) {
    const day = dayShift('2026-12-07', i);
    const week = CODEX.weekKeyOf(day);
    if (CODEX.weeklyGoalOf(week).metric === metric) return week;
  }
  return '';
}

console.log('=== 山海周历（周常挑战）回归 ===');

// ---------- ① 题面与周键 ----------
const goals = CODEX.WEEKLY_GOALS;
ok('三道周常目标都在表里', goals.length === 3, goals.length);
ok('★三道题 id 不重复', goals[0].id !== goals[1].id && goals[1].id !== goals[2].id &&
  goals[0].id !== goals[2].id);
ok('每道题都有中文名与说明', goals.every(function (g) {
  return !!g.name && /[\u4e00-\u9fa5]/.test(g.name) && /[\u4e00-\u9fa5]/.test(g.desc);
}));
ok('★三道题 metric 都只认已知累计字段', goals.every(function (g) {
  return g.metric === 'kills' || g.metric === 'wave' || g.metric === 'wins';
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
ok('★周一当天的周键就是自己', CODEX.weekKeyOf('2026-12-07') === '2026-12-07', CODEX.weekKeyOf('2026-12-07'));
ok('★周日归到同一周的周一', CODEX.weekKeyOf('2026-12-13') === '2026-12-07', CODEX.weekKeyOf('2026-12-13'));
ok('★跨到下一周换键', CODEX.weekKeyOf('2026-12-14') === '2026-12-14', CODEX.weekKeyOf('2026-12-14'));
ok('★非法日期不给周键', CODEX.weekKeyOf('not-a-date') === '');
ok('★进位出来的假日期不给周键', CODEX.weekKeyOf('2026-02-30') === '');

const weekA = CODEX.weekKeyOf('2026-12-07');
ok('★同一周反复选题结果一致（无随机）',
  CODEX.weeklyGoalOf(weekA).id === CODEX.weeklyGoalOf(weekA).id &&
  CODEX.weeklyHash(weekA) === CODEX.weeklyHash(weekA));
let weekSeen = {};
for (let i = 0; i < 120; i++) {
  const w = CODEX.weekKeyOf(dayShift('2026-12-07', i * 7));
  weekSeen[CODEX.weeklyGoalOf(w).id] = 1;
}
ok('连续 120 周都抽到表里真实存在的题', Object.keys(weekSeen).length > 0);
ok('三道题在轮换里都会出现', Object.keys(weekSeen).length === 3, Object.keys(weekSeen).join(','));

// ---------- ② 达标判据本身 ----------
const hunt = goals[0];
const first = hunt.tiers[0];
ok('★差一只不算', !CODEX.weeklyTierMet(hunt, first, { kills: first.need - 1 }));
ok('刚好达标算', CODEX.weeklyTierMet(hunt, first, { kills: first.need }));
ok('★字符串数字不算', !CODEX.weeklyTierMet(hunt, first, { kills: String(first.need) }));
ok('★NaN 不算', !CODEX.weeklyTierMet(hunt, first, { kills: NaN }));
ok('★拿波数凑击杀不算', !CODEX.weeklyTierMet(hunt, first, { wave: 99999, kills: 0 }));
ok('★空进度不算', !CODEX.weeklyTierMet(hunt, first, null));
ok('★未知 metric 的题不算', !CODEX.weeklyTierMet({ id: 'x', metric: 'ghost' }, { need: 1 }, { ghost: 999 }));

// ---------- ③ 存档清洗 ----------
const cleaned = CODEX.weeklyNormalize(weekA, {
  week: '2020-01-06', kills: 9999, wave: 9999, wins: 99, claimed: [0, 1, 2]
});
ok('★上周残留整份清零（已领的阶不跨周）',
  cleaned.week === weekA && cleaned.kills === 0 && cleaned.wave === 0 &&
  cleaned.wins === 0 && cleaned.claimed.length === 0, JSON.stringify(cleaned));
const dirty = CODEX.weeklyNormalize(weekA, {
  week: weekA, kills: -12, wave: '999', wins: NaN, claimed: [0, 0, 3, '1', 1.5]
});
ok('★脏数字夹到 0', dirty.kills === 0 && dirty.wave === 0 && dirty.wins === 0, JSON.stringify(dirty));
ok('★非法阶号/重复/字符串都进不了 claimed',
  dirty.claimed.length === 1 && dirty.claimed[0] === 0, JSON.stringify(dirty.claimed));
ok('空存档洗出来是本周零进度',
  CODEX.weeklyNormalize(weekA, null).week === weekA &&
  CODEX.weeklyNormalize(weekA, null).claimed.length === 0);

// ---------- ④ 三道题各跑一遍：未达标 / 达标 / 重复 / 满阶 ----------
for (let gi = 0; gi < goals.length; gi++) {
  const goal = goals[gi];
  const week = findWeek(goal.metric);
  const day = dayShift(week, 2);
  ok('[' + goal.id + '] 找到真实周题', !!week && CODEX.weeklyGoalOf(week).id === goal.id, week);

  reset();
  let st = P.weeklyTrialState(day);
  ok('[' + goal.id + '] 新号本周进度为零且三阶未领',
    st.week === week && st.id === goal.id && st.tiers.length === 3 &&
    st.claimedCount === 0 && st.tiers.every(function (t) { return !t.claimed && !t.met; }), JSON.stringify(st));

  const below = goalRun(goal, goal.tiers[0].need - 1);
  let r = P.settle(below, { day: day });
  ok('★[' + goal.id + '] 差一点结算不领阶',
    r.weekly.justDone.length === 0 && r.weekly.reward === 0 && !r.weekly.done);
  ok('[' + goal.id + '] 差一点的进度已经累加',
    P.meta.weekly && P.meta.weekly[goal.metric] === goal.tiers[0].need - 1,
    P.meta.weekly && P.meta.weekly[goal.metric]);
  ok('★[' + goal.id + '] 没达标局志不记周历奖励', P.codex.history[0].weekly === 0);

  const hit1 = goalRun(goal, goal.tiers[0].need - (goal.metric === 'wins' ? 0 : goal.tiers[0].need - 1));
  const jadeBeforeHit = P.meta.jade;
  r = P.settle(hit1, { day: day });
  ok('[' + goal.id + '] 第一阶达标当局发奖',
    r.weekly.justDone.length === 1 && r.weekly.reward === goal.tiers[0].reward,
    JSON.stringify(r.weekly));
  ok('[' + goal.id + '] 本局灵玉 = 基础 + 日课 + 周历，且余额按这份增量入账',
    r.jade === CODEX.jadeOf(hit1) + r.daily.reward + r.weekly.reward &&
    P.meta.jade === jadeBeforeHit + r.jade, 'jade=' + r.jade);
  ok('[' + goal.id + '] 存档记下第一阶且局志也记上',
    P.meta.weekly.claimed.length === 1 && P.meta.weekly.claimed[0] === 0 &&
    P.codex.history[0].weekly === goal.tiers[0].reward);
  ok('[' + goal.id + '] 回执带阶名与门槛',
    r.weekly.name === goal.name && r.weekly.justDone[0].name === goal.tiers[0].name &&
    r.weekly.justDone[0].need === goal.tiers[0].need);

  const jadeBefore = P.meta.jade;
  const r2 = P.settle(hit1, { day: day });
  ok('★[' + goal.id + '] 同一局再结算绝不重复发第一阶',
    r2.weekly.justDone.length === 0 && r2.weekly.reward === 0 &&
    P.meta.jade === jadeBefore + CODEX.jadeOf(hit1) + r2.daily.reward,
    'jade=' + P.meta.jade);
  ok('[' + goal.id + '] 重复结算仍显示本周已领一阶',
    P.weeklyTrialState(day).claimedCount === 1);

  // 一路打到满阶：wins 题一局只加一次，所以多打几局。
  for (let ti = 1; ti < goal.tiers.length; ti++) {
    let guard = 0;
    while (P.weeklyTrialState(day).tiers[ti].progress < goal.tiers[ti].need && guard < 12) {
      const need = goal.metric === 'wins' ? 1 :
        goal.tiers[ti].need - P.weeklyTrialState(day).tiers[ti].progress;
      P.settle(goalRun(goal, need), { day: day });
      guard += 1;
    }
    ok('[' + goal.id + '] 第 ' + (ti + 1) + ' 阶达标后领到',
      P.weeklyTrialState(day).tiers[ti].claimed && P.meta.weekly.claimed.indexOf(ti) >= 0,
      JSON.stringify(P.meta.weekly));
  }
  ok('[' + goal.id + '] 三阶都领完状态是满了', P.weeklyTrialState(day).claimedCount === 3);
  const r3 = P.settle(goalRun(goal, goal.metric === 'wins' ? 1 : 999), { day: day });
  ok('★[' + goal.id + '] 满阶之后再来一局一分周奖励都不发', r3.weekly.justDone.length === 0,
    JSON.stringify(r3.weekly));
}

// ---------- ⑤ 联机 / 跨周 / 脏存档 ----------
const huntWeek = findWeek('kills');
const huntDay = dayShift(huntWeek, 1);
reset();
const onlineR = P.settle(runOf(99999, true), { online: true, day: huntDay });
ok('★★联机局数字全达标也不发周历灵玉',
  onlineR.weekly.reward === 0 && onlineR.weekly.justDone.length === 0 && P.meta.jade === 0);
ok('★联机局连周进度都不写（不能借开黑刷周目标）',
  P.meta.weekly === null && P.codex.history[0].weekly === 0);

reset();
P.settle(runOf(2500, false), { day: huntDay });
ok('前置：本周已经领到多阶', P.weeklyTrialState(huntDay).claimedCount > 0);
const nextWeek = CODEX.weekKeyOf(dayShift(huntWeek, 7));
ok('★换周是真的换了周键', nextWeek !== huntWeek, nextWeek + ' vs ' + huntWeek);
const nextDay = dayShift(nextWeek, 1);
const nextGoal = CODEX.weeklyGoalOf(nextWeek);
const nextAmount = nextGoal.metric === 'wins' ? 0 : 10;
const rNext = P.settle(goalRun(nextGoal, nextAmount), { day: nextDay });
ok('★换周进度清零，只算新局这点', P.meta.weekly.week === nextWeek &&
  P.meta.weekly[nextGoal.metric] === nextAmount && P.meta.weekly.claimed.length === 0);
ok('★上周已领的阶不会带到新周白送', rNext.weekly.justDone.length === 0 && rNext.weekly.reward === 0);
ok('★新周显示的是新目标进度', P.weeklyTrialState(nextDay).week === nextWeek &&
  P.weeklyTrialState(nextDay).progress === nextAmount);

reset();
P.meta.weekly = { week: huntWeek, kills: -1, wave: 'x', wins: NaN, claimed: [3, '1', 1.5, -1] };
const dirtyState = P.weeklyTrialState(huntDay);
ok('★脏存档的周进度全为零', dirtyState.progress === 0 && dirtyState.tiers.every(function (t) { return t.progress === 0; }),
  JSON.stringify(dirtyState.tiers));
ok('★脏存档的非法 claimed 不算已领', dirtyState.claimedCount === 0);
const dirtyR = P.settle(runOf(1, false), { day: huntDay });
ok('★脏存档不会吞掉正常一局的进度', P.meta.weekly.kills === 1 && dirtyR.weekly.reward === 0);

reset();
P.meta.weekly = { week: '2019-01-07', kills: 99999, wave: 99999, wins: 99, claimed: [0, 1, 2] };
const staleR = P.settle(runOf(1, false), { day: huntDay });
ok('★跨周残留的高进度不能当局白拿奖', staleR.weekly.reward === 0 && staleR.weekly.justDone.length === 0);
ok('跨周残留被本周一份干净进度覆盖', P.meta.weekly.week === huntWeek && P.meta.weekly.kills === 1);

reset();
const dirtySummary = { kills: '99999', wave: -5, won: 'true', gold: 0, time: 0, dmgDealt: 0 };
const dirtySumR = P.settle(dirtySummary, { day: huntDay });
ok('★脏 summary 的字符串/负数不进周进度',
  dirtySumR.weekly.reward === 0 && P.meta.weekly.kills === 0 && P.meta.weekly.wave === 0 &&
  P.meta.weekly.wins === 0, JSON.stringify(P.meta.weekly));

const badState = P.weeklyTrialState('not-a-date');
ok('★非法日期参数按本机今天处理，不会算出空周题',
  /^\d{4}-\d{2}-\d{2}$/.test(badState.week) && badState.tiers.length === 3, JSON.stringify(badState));
reset();
ok('★新号存档里没有周历残留', P.meta.weekly === null && store['vs_meta'] === undefined);

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exitCode = fail ? 1 : 0;
