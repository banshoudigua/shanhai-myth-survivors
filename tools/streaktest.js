// tools/streaktest.js —— 逐日誓（第 110 轮 · 连续逐日挑战）的纯逻辑回归
//
// 守什么：
//   ① 每天单人或剧情一局算一天，连续 3 / 7 / 15 天各发一次灵玉
//   ② ★同一天再来几局都不增加天数、不重复发奖（这是「连续天数」不是「场次」）
//   ③ ★断一天整份清零（含已领阶），上次日期在未来也算断，绝不接回旧连击
//   ④ ★联机局数字全达标也一分不算、不写存档；脏存档/脏 summary 不能白拿
//
// 和 dailytest / weeklytest / seasontest 一样用假 localStorage 顶浏览器，
// 规则在 shared/codex.js，读写在 public/js/progress.js；不碰服务器世界、快照与协议。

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

const TIERS = CODEX.STREAK_TIERS;
const D0 = '2026-12-01';

function reset() {
  P.reset();
  P.meta.streak = null;
  P.codex.history.length = 0;
}

// 一局的结算汇总：逐日誓不看战果数字，只认「这一天打过一局」。
function runOf(amount) {
  return {
    kills: amount || 0,
    wave: 0,
    won: false,
    time: 0,
    gold: 0,
    dmgDealt: 0
  };
}

function settleAt(day, amount, opts) {
  const o = { day: day };
  if (opts && opts.online) o.online = true;
  return P.settle(runOf(amount), o);
}

function jadeShouldBe(r, amount) {
  return CODEX.jadeOf(runOf(amount)) + r.daily.reward + r.weekly.reward +
    r.season.reward + r.streak.reward;
}

function dayAdd(day, n) { return CODEX.dayShift(day, n); }

// 从 D0 连打 n 天（每天一局），返回最后一天的回执。
function playDays(n, start) {
  let r = null;
  const first = start || D0;
  for (let i = 0; i < n; i++) r = settleAt(dayAdd(first, i), 10);
  return r;
}

console.log('=== 逐日誓（连续逐日挑战）回归 ===');

// ---------- ① 表与日期工具 ----------
ok('逐日誓恰好三阶', TIERS.length === 3, TIERS.length);
ok('★三阶 id 不重复', TIERS[0].id !== TIERS[1].id && TIERS[1].id !== TIERS[2].id &&
  TIERS[0].id !== TIERS[2].id);
ok('每阶都有中文名', TIERS.every(function (t) { return /[\u4e00-\u9fa5]/.test(t.name); }));
ok('★三阶天数递增', TIERS[0].need < TIERS[1].need && TIERS[1].need < TIERS[2].need);
ok('★三阶奖励递增且为正数', TIERS[0].reward > 0 && TIERS[1].reward > TIERS[0].reward &&
  TIERS[2].reward > TIERS[1].reward);
ok('★阶号连续（界面按下标领奖）', TIERS.every(function (t, i) { return t.id === i; }));
ok('★逐日誓不按日期选题（不该出现 streakGoalOf）', typeof CODEX.streakGoalOf === 'undefined');
ok('★三阶门槛组合与日课/周历/月令都不相同（不是重复玩法）', [TIERS[0].need, TIERS[1].need, TIERS[2].need].join(',') !==
  CODEX.DAILY_TRIALS.map(function (d) { return d.need; }).join(',') &&
  CODEX.WEEKLY_GOALS.every(function (g) {
    return g.tiers.map(function (t) { return t.need; }).join(',') !==
      [TIERS[0].need, TIERS[1].need, TIERS[2].need].join(',');
  }) &&
  CODEX.SEASON_GOALS.every(function (g) {
    return g.tiers.map(function (t) { return t.need; }).join(',') !==
      [TIERS[0].need, TIERS[1].need, TIERS[2].need].join(',');
  }));
ok('连续天数上限大于最高一阶', CODEX.STREAK_MAX_DAYS > TIERS[2].need);
ok('合法日期通过校验', CODEX.dayValid(D0) && CODEX.dayValid('2024-02-29'));
ok('★非法格式不给过', !CODEX.dayValid('2026/12/01') && !CODEX.dayValid('2026-1-1') &&
  !CODEX.dayValid('') && !CODEX.dayValid(null));
ok('★2 月 30 日这种进位假日期不给过', !CODEX.dayValid('2026-02-30'));
ok('★跨月「昨天」算对（12-01 → 11-30）', CODEX.dayShift(D0, -1) === '2026-11-30');
ok('★跨年「明天」算对（12-31 → 01-01）', CODEX.dayShift('2026-12-31', 1) === '2027-01-01');
ok('闰年 2 月 29 日加一天是 3 月 1 日', CODEX.dayShift('2024-02-29', 1) === '2024-03-01');
ok('★非法日期的 dayShift 返回空串，不会算出「昨天」', CODEX.dayShift('2026-02-30', -1) === '' &&
  CODEX.dayShift('abc', 1) === '');
ok('dayShift 步长为 0 时原样返回', CODEX.dayShift(D0, 0) === D0);

// ---------- ② 达标判据本身 ----------
ok('★差一天不算', !CODEX.streakTierMet(TIERS[0], TIERS[0].need - 1));
ok('刚好到天数算', CODEX.streakTierMet(TIERS[0], TIERS[0].need));
ok('★字符串数字不算', !CODEX.streakTierMet(TIERS[0], String(TIERS[0].need)));
ok('★NaN 不算', !CODEX.streakTierMet(TIERS[0], NaN));
ok('★负数不算', !CODEX.streakTierMet(TIERS[0], -TIERS[0].need));
ok('★Infinity 不算', !CODEX.streakTierMet(TIERS[0], Infinity));
ok('★空值不算', !CODEX.streakTierMet(TIERS[0], null) && !CODEX.streakTierMet(TIERS[0], undefined));
ok('★高阶不能拿低阶天数凑', !CODEX.streakTierMet(TIERS[2], TIERS[0].need));
ok('★坏阶定义不算（没有 need 就不该发奖）', !CODEX.streakTierMet({}, 99999));

// ---------- ③ 存档清洗 ----------
ok('空存档洗出零天、无日期、无已领阶', (function () {
  const s = CODEX.streakNormalize(null);
  return s.days === 0 && s.last === '' && s.claimed.length === 0;
})());
ok('★非法 last 不沿用（手改日期不能接上连击）',
  CODEX.streakNormalize({ last: '2026-02-30', days: 5 }).last === '' &&
  CODEX.streakNormalize({ last: 'not-a-date', days: 5 }).last === '');
ok('合法 last 原样保留', CODEX.streakNormalize({ last: D0, days: 2 }).last === D0);
ok('★字符串天数夹到 0', CODEX.streakNormalize({ days: '15' }).days === 0);
ok('★NaN / 负数天数夹到 0', CODEX.streakNormalize({ days: NaN }).days === 0 &&
  CODEX.streakNormalize({ days: -8 }).days === 0);
ok('合法小数天数向下取整', CODEX.streakNormalize({ days: 7.9 }).days === 7);
ok('★超大天数被上限夹住', CODEX.streakNormalize({ days: 99999999 }).days === CODEX.STREAK_MAX_DAYS);
ok('★非法阶号/重复/小数/字符串都进不了 claimed', (function () {
  const s = CODEX.streakNormalize({ days: 15, claimed: [0, 0, 3, -1, '1', 1.5, null, 2] });
  return s.claimed.length === 2 && s.claimed[0] === 0 && s.claimed[1] === 2;
})());
ok('★天数没到过却标着已领的阶不算（矛盾存档不吞奖励）', (function () {
  const s = CODEX.streakNormalize({ days: 2, claimed: [0, 1] });
  return s.claimed.length === 0;
})());
ok('claimed 非数组时按空处理', CODEX.streakNormalize({ claimed: '012' }).claimed.length === 0);
ok('★未来的 last 会被保留，但由 advance 判为断签', CODEX.streakNormalize({
  last: dayAdd(D0, 5), days: 6
}).last === dayAdd(D0, 5));

// ---------- ④ 推进规则 ----------
const s0 = CODEX.streakAdvance(null, D0);
ok('首局从一天起算', s0.days === 1 && s0.last === D0 && s0.claimed.length === 0, JSON.stringify(s0));
ok('昨天的记录 +1 天', CODEX.streakAdvance({ last: D0, days: 2, claimed: [0] }, dayAdd(D0, 1)).days === 3);
ok('★同一天再来一局绝不增加天数（一天只算一天）', (function () {
  const before = { last: D0, days: 4, claimed: [0] };
  const a = CODEX.streakAdvance(before, D0);
  return a.days === 4 && a.last === D0 && a.claimed.length === 1;
})());
ok('★断一天整份从 1 天重来', (function () {
  const a = CODEX.streakAdvance({ last: D0, days: 9, claimed: [0, 1] }, dayAdd(D0, 2));
  return a.days === 1 && a.last === dayAdd(D0, 2) && a.claimed.length === 0;
})());
ok('★断签后已领的阶绝不接回来', !CODEX.streakAdvance({ last: D0, days: 9, claimed: [0, 1] },
  dayAdd(D0, 2)).claimed.length);
ok('★上次日期在未来也算断签（改系统时间不能保住连击）', (function () {
  const a = CODEX.streakAdvance({ last: dayAdd(D0, 5), days: 14, claimed: [0, 1] }, D0);
  return a.days === 1 && a.claimed.length === 0 && a.last === D0;
})());
ok('★非法日期不推进、不清空已有连击', (function () {
  const a = CODEX.streakAdvance({ last: D0, days: 6, claimed: [0] }, '2026-02-30');
  return a.days === 6 && a.last === D0 && a.claimed.length === 1;
})());
ok('跨月连续仍 +1 天', CODEX.streakAdvance({ last: '2026-01-31', days: 2 },
  '2026-02-01').days === 3);
ok('跨年连续仍 +1 天', CODEX.streakAdvance({ last: '2026-12-31', days: 2 },
  '2027-01-01').days === 3);
ok('★天数到上限也不溢出', CODEX.streakAdvance({ last: D0, days: CODEX.STREAK_MAX_DAYS },
  dayAdd(D0, 1)).days === CODEX.STREAK_MAX_DAYS);
ok('★advance 不改传入对象（调用方别被偷偷改档）', (function () {
  const before = { last: D0, days: 2, claimed: [0] };
  const snap = JSON.stringify(before);
  CODEX.streakAdvance(before, dayAdd(D0, 1));
  return JSON.stringify(before) === snap;
})());

// ---------- ⑤ 发放链路 ----------
reset();
const fresh = P.streakTrialState(D0);
ok('新号逐日状态是零天、三阶未领、今天没算', fresh.day === D0 && fresh.days === 0 &&
  fresh.tiers.length === 3 && fresh.claimedCount === 0 && !fresh.todayDone && !fresh.broken,
  JSON.stringify(fresh));
ok('新号提示「下一阶还差」是第一阶天数', fresh.nextNeed === TIERS[0].need);

reset();
const r1 = settleAt(D0, 10);
ok('首局记一天且不当场发奖', r1.streak.days === 1 && r1.streak.reward === 0 &&
  r1.streak.justDone.length === 0 && P.meta.streak.last === D0, JSON.stringify(r1.streak));
ok('首局局志不记逐日奖励', P.codex.history[0].streak === 0);
ok('首局灵玉 = 基础 + 日课 + 周历 + 月令 + 逐日', r1.jade === jadeShouldBe(r1, 10));

const jadeBeforeDup = P.meta.jade;
const rDup = settleAt(D0, 99999);
ok('★★同一天第二局绝不增加天数', rDup.streak.days === 1 && P.meta.streak.days === 1,
  JSON.stringify(P.meta.streak));
ok('★★同一天第二局就算战果全达标也不发逐日灵玉',
  rDup.streak.reward === 0 && rDup.streak.justDone.length === 0 &&
  P.meta.jade === jadeBeforeDup + CODEX.jadeOf(runOf(99999)) +
  rDup.daily.reward + rDup.weekly.reward + rDup.season.reward);
ok('同一天第二局显示「今日已算」', P.streakTrialState(D0).todayDone === true &&
  P.streakTrialState(D0).days === 1);

const r2 = settleAt(dayAdd(D0, 1), 10);
ok('连续第二天天数 +1 且仍不发奖', r2.streak.days === 2 && r2.streak.reward === 0);
const jadeBeforeTier1 = P.meta.jade;
const r3 = settleAt(dayAdd(D0, 2), 10);
ok('连续第三天跨过第一阶发奖', r3.streak.days === 3 && r3.streak.reward === TIERS[0].reward &&
  r3.streak.justDone.length === 1 && r3.streak.justDone[0].name === TIERS[0].name,
  JSON.stringify(r3.streak));
ok('第一阶奖励按增量进余额与总收入', P.meta.jade === jadeBeforeTier1 + jadeShouldBe(r3, 10) &&
  P.meta.totalJade >= P.meta.jade);
ok('第一阶写进存档与局志', P.meta.streak.claimed.length === 1 &&
  P.meta.streak.claimed[0] === 0 && P.codex.history[0].streak === TIERS[0].reward);
ok('回执里灵玉总额含逐日那份', r3.jade === jadeShouldBe(r3, 10));
ok('第一阶领完后下一阶提示改成第二阶天数',
  P.streakTrialState(dayAdd(D0, 2)).nextNeed === TIERS[1].need);

const jadeAfterTier1 = P.meta.jade;
const r3dup = settleAt(dayAdd(D0, 2), 10);
ok('★领过第一阶后同日第二局绝不重发', r3dup.streak.reward === 0 &&
  r3dup.streak.days === 3 && P.meta.jade === jadeAfterTier1 + jadeShouldBe(r3dup, 10));
const r4 = settleAt(dayAdd(D0, 3), 10);
ok('第四天天数继续涨但不发奖', r4.streak.days === 4 && r4.streak.reward === 0);
const r7 = playDays(3, dayAdd(D0, 4));
ok('连续第七天跨过第二阶发奖', r7.streak.days === 7 && r7.streak.reward === TIERS[1].reward &&
  r7.streak.justDone.length === 1 && P.meta.streak.claimed.length === 2, JSON.stringify(r7.streak));
const r15 = playDays(8, dayAdd(D0, 7));
ok('连续第十五天跨过第三阶发奖', r15.streak.days === 15 && r15.streak.reward === TIERS[2].reward &&
  P.meta.streak.claimed.length === 3, JSON.stringify(r15.streak));
const r16 = settleAt(dayAdd(D0, 15), 99999);
ok('★三阶全领完之后再来一局一分不发', r16.streak.reward === 0 &&
  r16.streak.justDone.length === 0 && P.meta.streak.days === 16);
ok('满阶后界面没有下一阶提示', P.streakTrialState(dayAdd(D0, 15)).nextNeed === 0 &&
  P.streakTrialState(dayAdd(D0, 15)).claimedCount === 3);

// ---------- ⑥ 「连续」不是「累计」 ----------
reset();
playDays(7, D0);
const gapDay = dayAdd(D0, 14);   // 中间空了 7 天
ok('★断档前先看到 broken 提示（不是靠发奖才知道）',
  P.streakTrialState(gapDay).broken === true && P.streakTrialState(gapDay).days === 7,
  JSON.stringify(P.streakTrialState(gapDay)));
const rGap = settleAt(gapDay, 10);
ok('★隔了七天再打不算第十五天，也不白送第三阶',
  rGap.streak.days === 1 && rGap.streak.reward === 0 && !rGap.streak.done,
  JSON.stringify(rGap.streak));
ok('★断签把之前已领的两阶清空', P.meta.streak.claimed.length === 0 &&
  rGap.streak.reset === true);
ok('断签后状态不再显示 broken', P.streakTrialState(gapDay).broken === false);
const reAgain = playDays(2, dayAdd(gapDay, 1));
ok('★断签后要重新连满三天才能再领第一阶', reAgain.streak.reward === TIERS[0].reward &&
  reAgain.streak.days === 3 && P.meta.streak.claimed.length === 1, JSON.stringify(reAgain.streak));

// ---------- ⑦ 联机 / 脏数据 / 边界 ----------
reset();
const rOnline = settleAt(D0, 999999, { online: true });
ok('★★联机局战果全达标也不发逐日灵玉', rOnline.streak.reward === 0 &&
  rOnline.streak.justDone.length === 0 && P.meta.jade === 0);
ok('★联机局不写逐日存档（不能靠开黑刷连续天数）', P.meta.streak === null &&
  P.codex.history[0].streak === 0);
ok('联机回执明确留空', rOnline.streak.days === 0 && rOnline.streak.done === false);

reset();
P.meta.streak = { last: dayAdd(D0, -1), days: '999', claimed: [0, 1, 2, 3, '1'] };
ok('★脏存档的天数/阶号不算已达成', (function () {
  const st = P.streakTrialState(D0);
  return st.days === 0 && st.claimedCount === 0;
})(), JSON.stringify(P.streakTrialState(D0)));
const rDirty = settleAt(D0, 10);
ok('★脏存档不会吞掉今天这一局', P.meta.streak.days === 1 && P.meta.streak.last === D0 &&
  P.meta.streak.claimed.length === 0 && rDirty.streak.reward === 0,
  JSON.stringify(P.meta.streak));

reset();
P.meta.streak = { last: dayAdd(D0, 5), days: 2, claimed: [] };
const rFuture = settleAt(D0, 10);   // 上次日期在未来
ok('★上次日期在未来不接旧连击，也不发奖', rFuture.streak.days === 1 &&
  rFuture.streak.reward === 0 && P.meta.streak.claimed.length === 0);

reset();
const badDay = settleAt('2026-02-30', 10);
ok('★非法日历日不推进逐日誓', badDay.streak.reward === 0 && P.meta.streak.days === 0 &&
  P.meta.streak.last === '' && P.meta.streak.claimed.length === 0,
  JSON.stringify(P.meta.streak));
const badState = P.streakTrialState('not-a-date');
ok('★非法日期参数按本机今天处理，不会算出空状态',
  /^\d{4}-\d{2}-\d{2}$/.test(badState.day) && badState.tiers.length === 3,
  JSON.stringify(badState));

reset();
const dirtySummary = { kills: '99999', wave: -5, time: NaN, won: 'true', gold: 0, dmgDealt: 0 };
const rDirtySum = P.settle(dirtySummary, { day: D0 });
ok('★脏 summary 不会让同一天第二局多算一天', rDirtySum.streak.days === 1 &&
  rDirtySum.streak.reward === 0);
ok('★脏 summary 也不会多领一天份的逐日灵玉', rDirtySum.streak.justDone.length === 0);

reset();
ok('★清档后没有逐日誓残留', P.meta.streak === null && store['vs_meta'] === undefined);

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exitCode = fail ? 1 : 0;
