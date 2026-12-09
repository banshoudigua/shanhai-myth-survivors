// tools/comebacktest.js —— 归山礼（第 112 轮 · 久别回归奖励）纯逻辑回归
//
// 守什么：
//   ① 隔满 3 天没打单人或剧情，回来第一局 +40 灵玉；隔 1/2 天一分不给
//   ② 同一天多局只发一次，回执 / 余额 / 局志三处同源
//   ③ ★联机局既不发奖也不改账本（回头单机仍能领）
//   ④ ★上次日期在未来（改系统时间）、脏日期存档、非法 day 都不能白拿
//   ⑤ 面板只读发放记录 meta.comeback，不污染真实账本
//
// 为什么能在 Node 里跑：规则在 shared/codex.js（UMD），progress.js 的 IIFE
// 只依赖 window + localStorage —— 这里用假 localStorage 顶上，不开浏览器、
// 不碰服务端世界与快照协议。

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

const D0 = '2026-12-01';
const D1 = '2026-12-02';
const D2 = '2026-12-03';
const D3 = '2026-12-04';
const D5 = '2026-12-06';
const D6 = '2026-12-07';
const D10 = '2026-12-11';

function run(extra) {
  const s = {
    kills: 1, wave: 1, won: false, gold: 0, time: 5, dmgDealt: 0
  };
  if (extra) {
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) s[keys[i]] = extra[keys[i]];
  }
  return s;
}
function base(s) { return CODEX.jadeOf(s); }
// 一局灵玉 = 基础公式 + 各局外系统回执。★断言必须对同源，
// 否则碰到日课/周历/月令同时达标时会把「归山礼没发」误判成红。
function expected(r, s) {
  function v(x) { return x && x.reward ? x.reward : 0; }
  return base(s) + v(r.daily) + v(r.weekly) + v(r.season) + v(r.streak) +
    v(r.bestiary) + v(r.comeback);
}
function reset() { P.reset(); }
function jadeOfStore() {
  const raw = store['vs_meta'];
  return raw ? JSON.parse(raw).jade : -1;
}

console.log('=== 归山礼（久别回归奖励）回归 ===');

// ---------- ① 纯函数与判据自洽 ----------
ok('门槛固定为 3 天', CODEX.COMEBACK_GAP_DAYS === 3, CODEX.COMEBACK_GAP_DAYS);
ok('奖励固定 40 灵玉', CODEX.COMEBACK_JADE === 40, CODEX.COMEBACK_JADE);
ok('normalize 空输入得到空记录',
  CODEX.comebackNormalize(null).last === '' && CODEX.comebackNormalize(undefined).rewarded === '' &&
  CODEX.comebackNormalize({}).last === '');
ok('normalize 认合法日期',
  CODEX.comebackNormalize({ last: D0, rewarded: D3 }).last === D0 &&
  CODEX.comebackNormalize({ last: D0, rewarded: D3 }).rewarded === D3);
ok('★normalize 丢掉非法 / 进位假日期 / 非字符串',
  (function () {
    const st = CODEX.comebackNormalize({ last: '2026-02-30', rewarded: D3 });
    return st.last === '' && st.rewarded === D3 &&
      CODEX.comebackNormalize({ last: 20261201, rewarded: [] }).last === '';
  })());
ok('normalize 不改传入对象',
  (function () {
    const raw = { last: D0, rewarded: 'bad' };
    CODEX.comebackNormalize(raw);
    return raw.last === D0 && raw.rewarded === 'bad';
  })());
ok('★没有上次记录不算久别回归', !CODEX.comebackEligible(null, D3) &&
  !CODEX.comebackEligible({ last: '' }, D3));
ok('★今天日期非法不算回归', !CODEX.comebackEligible({ last: D0 }, '2026-02-30') &&
  !CODEX.comebackEligible({ last: D0 }, 'bad') && !CODEX.comebackEligible({ last: D0 }, null));
ok('隔 1 天不给奖', !CODEX.comebackEligible({ last: D0 }, D1));
ok('隔 2 天不给奖', !CODEX.comebackEligible({ last: D0 }, D2));
ok('隔满 3 天给奖', CODEX.comebackEligible({ last: D0 }, D3));
ok('隔 5 天也给奖', CODEX.comebackEligible({ last: D0 }, D5));
ok('★上次就是今天不算回归', !CODEX.comebackEligible({ last: D3 }, D3));
ok('★今天已经领过就不再领', !CODEX.comebackEligible({ last: D0, rewarded: D3 }, D3));
ok('★领奖日写着未来不算回归（改系统时间不能白拿）',
  !CODEX.comebackEligible({ last: D0, rewarded: '2026-12-10' }, D3));
ok('★上次日期在未来不算回归（时间往回调不能接回旧资格）',
  !CODEX.comebackEligible({ last: '2026-12-20' }, D3) &&
  !CODEX.comebackEligible({ last: '2026-12-06' }, D5));
ok('跨月隔满 3 天能领', CODEX.comebackEligible({ last: '2026-11-29' }, '2026-12-02'));
ok('跨年隔满 3 天能领', CODEX.comebackEligible({ last: '2025-12-30' }, '2026-01-02'));
ok('第一局只记日期不给奖',
  (function () {
    const s = CODEX.comebackSettle(null, D0);
    return s.last === D0 && s.rewarded === '' && s.reward === 0;
  })());
ok('隔 2 天推进日期但不给奖',
  (function () {
    const s = CODEX.comebackSettle({ last: D0 }, D2);
    return s.last === D2 && s.reward === 0;
  })());
ok('隔满 3 天给 40 并记录领奖日',
  (function () {
    const s = CODEX.comebackSettle({ last: D0 }, D3);
    return s.reward === 40 && s.last === D3 && s.rewarded === D3;
  })());
ok('★settle 不改传入对象',
  (function () {
    const raw = { last: D0, rewarded: '' };
    CODEX.comebackSettle(raw, D3);
    return raw.last === D0 && raw.rewarded === '';
  })());
ok('★非法 day 不推进也不抹掉旧记录',
  (function () {
    const s = CODEX.comebackSettle({ last: D0, rewarded: D0 }, '2026-02-30');
    return s.last === D0 && s.rewarded === D0 && s.reward === 0;
  })());
ok('★同一天第二局不重发',
  CODEX.comebackSettle({ last: D0, rewarded: D3 }, D3).reward === 0);
ok('领过之后隔 3 天可再领一次',
  CODEX.comebackSettle({ last: D3, rewarded: D3 }, D6).reward === 40);
ok('同一输入算两次结果完全一致（零随机）',
  JSON.stringify(CODEX.comebackSettle({ last: D0 }, D3)) ===
  JSON.stringify(CODEX.comebackSettle({ last: D0 }, D3)));
ok('空记录与脏记录都不会抛异常',
  CODEX.comebackSettle(null, D0).reward === 0 &&
  CODEX.comebackSettle([], D0).reward === 0);

// ---------- ② 真实结算链路 ----------
reset();
const s0 = run();
const r0 = P.settle(s0, { day: D0 });
ok('第一局不发归山礼', r0.comeback.reward === 0 && !r0.comeback.justDone, r0.comeback);
ok('第一局写下上次归山日期', P.meta.comeback && P.meta.comeback.last === D0, P.meta.comeback);
ok('第一局灵玉只按基础公式', r0.jade === base(s0), r0.jade + ' / ' + base(s0));

const r0b = P.settle(run(), { day: D0 });
ok('★同一天第二局不重发（含回执）', r0b.comeback.reward === 0 && !r0b.comeback.justDone);
ok('★同一天第二局不补记领奖日', P.meta.comeback.rewarded === '');
ok('第二局日期仍停在今天', P.meta.comeback.last === D0);

const r1 = P.settle(run(), { day: D1 });
ok('隔 1 天不给奖', r1.comeback.reward === 0);
// ★日期不取连续三天，避免逐日誓在这个用例里也发奖、把余额断言搅浑（测机制隔离干扰）。
const r2 = P.settle(run(), { day: D3 });
ok('隔 2 天不给奖', r2.comeback.reward === 0);
ok('隔 2 天后上次日期被刷新到今天（不能攒着一起领）', P.meta.comeback.last === D3);

// ★上次日期已被 D3 那局刷新，所以隔满 3 天是 D6（12-07），不是 D5。
const s6 = run();
const r6 = P.settle(s6, { day: D6 });
ok('隔 3 天回执正好 +40', r6.comeback.reward === 40 && r6.comeback.justDone, r6.comeback);
ok('回执奖励与灵玉总数一致', r6.jade === expected(r6, s6), r6.jade + ' / ' + expected(r6, s6));
ok('余额与累计收入同步入账', P.meta.jade === base(s0) * 5 + 40 &&
  P.meta.totalJade === P.meta.jade, P.meta.jade + ' / ' + P.meta.totalJade);
ok('领奖日写进账本', P.meta.comeback.rewarded === D6 && P.meta.comeback.last === D6);
ok('本地存档也写进同一份记录',
  (function () {
    const raw = JSON.parse(store['vs_meta']);
    return raw.comeback && raw.comeback.rewarded === D6;
  })());
ok('局志只记归山礼发了多少钱', P.history()[0].comeback === 40, P.history()[0].comeback);

const s6b = run();
const r6b = P.settle(s6b, { day: D6 });
ok('★回归当天第二局一分不发', r6b.comeback.reward === 0 && r6b.jade === expected(r6b, s6b));
ok('★回归当天第二局不动领奖日', P.meta.comeback.rewarded === D6);
ok('第二局局志归山礼为 0', P.history()[0].comeback === 0);

const r7 = P.settle(run(), { day: '2026-12-08' });
ok('领奖后再隔 1 天不发', r7.comeback.reward === 0);
const r10 = P.settle(run(), { day: D10 });
ok('领奖后再隔满 3 天可再领一次',
  r10.comeback.reward === 40 && P.meta.comeback.rewarded === D10, r10.comeback);
ok('两次奖励都进累计收入', P.meta.totalJade === P.meta.jade);

// ---------- ③ 联机与脏存档（钉「不该发生」） ----------
reset();
P.settle(run(), { day: D0 });
const beforeOnline = JSON.stringify(P.meta.comeback);
const big = run({ kills: 9999, wave: 99, time: 9999, won: true });
const ro = P.settle(big, { online: true, day: D3 });
ok('★★联机局数字全达标也一分不发', ro.jade === 0 && ro.comeback.reward === 0, ro);
ok('★★联机局不改上次归山日期（不消耗回归资格）',
  JSON.stringify(P.meta.comeback) === beforeOnline, P.meta.comeback);
ok('★★联机局不写领奖日',
  P.meta.comeback.rewarded === '' &&
  (function () { return JSON.parse(store['vs_meta']).comeback.rewarded === ''; })());
const rs = P.settle(big, { day: D3 });
ok('★★联机先打过，回头单机的第一局照领归山礼',
  rs.comeback.reward === 40 && rs.jade === expected(rs, big), rs.comeback);
ok('联机没污染局志的归山礼金额', P.history()[0].comeback === 40);

reset();
P.settle(run(), { day: D0 });
const rBadDay = P.settle(run(), { day: '2026-02-30' });
ok('★非法结算日不发奖也不抹掉旧日期',
  rBadDay.comeback.reward === 0 && P.meta.comeback.last === D0, P.meta.comeback);
const rFuture = P.settle(run(), { day: '2026-11-20' });
ok('★结算日往回调不发奖（上次日期变成未来）',
  rFuture.comeback.reward === 0 && P.meta.comeback.last === '2026-11-20');

reset();
P.meta.comeback = { last: '2026-02-30', rewarded: 'bad' };
const rDirty = P.settle(run(), { day: D3 });
ok('★脏存档的最后日期不沿用，当新号处理不发奖', rDirty.comeback.reward === 0);
ok('脏存档被洗干净', P.meta.comeback.last === D3 && P.meta.comeback.rewarded === '');

reset();
P.meta.comeback = { last: D0, rewarded: '2026-12-10' };
ok('★存档里未来领奖日不发奖',
  P.settle(run(), { day: D3 }).comeback.reward === 0);

reset();
P.meta.comeback = { last: D0, rewarded: D3 };
ok('★存档里今天已领就不重复发', P.settle(run(), { day: D3 }).comeback.reward === 0);

reset();
ok('清档后归山礼记录为空', P.meta.comeback === null && !P.comebackTrialState().ready);
ok('清档后本地存档整份移除', store['vs_meta'] === undefined && store['vs_codex'] === undefined);

// ---------- ④ 面板只读发放记录 ----------
reset();
const st0 = P.comebackTrialState(D0);
ok('空档状态：3 天门槛 / 40 灵玉 / 未就绪',
  st0.day === D0 && st0.need === 3 && st0.reward === 40 &&
  !st0.ready && !st0.done && st0.last === '', st0);
ok('状态是纯对象，不是 Vue 代理',
  JSON.stringify(JSON.parse(JSON.stringify(st0))) === JSON.stringify(st0));
P.meta.comeback = { last: D0, rewarded: '' };
const stReady = P.comebackTrialState(D3);
ok('隔满 3 天后状态显示可领', stReady.ready && !stReady.done && stReady.last === D0, stReady);
ok('★看面板本身不改账本', P.meta.comeback.last === D0 && P.meta.comeback.rewarded === '');
ok('★改面板副本不会污染真实发放记录',
  (function () {
    stReady.ready = false;
    stReady.last = '';
    return P.comebackTrialState(D3).ready && P.meta.comeback.last === D0;
  })());
const rState = P.settle(run(), { day: D3 });
ok('状态与真实回执同源', rState.comeback.reward === 40 && P.comebackTrialState(D3).done);
ok('领完后面板显示今日已领、不再可领',
  (function () {
    const st = P.comebackTrialState(D3);
    return st.done && !st.ready && st.rewarded === D3;
  })());

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
