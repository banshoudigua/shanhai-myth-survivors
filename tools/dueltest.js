// tools/dueltest.js —— 斗将台（第 113 轮 · 28 天一届的赛季挑战）纯逻辑回归
//
// 守什么：
//   ① 28 天一届，只数单人或剧情击败的挑战者；2/6/15 名跨阶各发一次
//   ② ★同一阶本届绝不重复发，换届整份清零（人数与已领阶都不带过去）
//   ③ ★联机局既不发奖也不写账本，回头单机的挑战者照常计数
//   ④ ★坏日期（含进位假日期）、早于起始日、脏人数/脏阶号都不白拿
//   ⑤ 面板只读 meta.duel 发放记录，看面板/改面板副本不污染账本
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

// D1：2026-01-05 ~ 2026-01-31（28 天）；D2 从 2026-02-02 起。
const C1A = '2026-01-05';
const C1B = '2026-01-10';
const C1C = '2026-01-20';
const C2A = '2026-02-02';
const C2B = '2026-02-10';
const BEFORE = '2026-01-04';
const BAD = '2026-02-30';

function run(extra) {
  const s = {
    kills: 0, wave: 0, gold: 0, time: 0, won: false, dmgDealt: 0,
    challengers: 0
  };
  if (extra) {
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) s[keys[i]] = extra[keys[i]];
  }
  return s;
}
function base(s) { return CODEX.jadeOf(s); }
// 一局灵玉 = 基础公式 + 所有局外系统回执。★断言必须对同源，
// 否则碰到日课/逐日誓/归山礼同时达标时会把「斗将台没发」误判成红。
function expected(r, s) {
  function v(x) { return x && x.reward ? x.reward : 0; }
  return base(s) + v(r.daily) + v(r.weekly) + v(r.season) + v(r.streak) +
    v(r.bestiary) + v(r.comeback) + v(r.duel);
}
function reset() { P.reset(); }
function jadeOfStore() {
  const raw = store['vs_meta'];
  return raw ? JSON.parse(raw).jade : -1;
}

console.log('=== 斗将台（赛季挑战）回归 ===');

// ---------- ① 赛季键与判据自洽 ----------
ok('赛季长度固定 28 天', CODEX.DUEL_CYCLE_DAYS === 28, CODEX.DUEL_CYCLE_DAYS);
ok('起始日固定 2026-01-05', CODEX.DUEL_EPOCH === C1A, CODEX.DUEL_EPOCH);
ok('三阶门槛依次为 2 / 6 / 15 名',
  CODEX.DUEL_TIERS.length === 3 && CODEX.DUEL_TIERS[0].need === 2 &&
  CODEX.DUEL_TIERS[1].need === 6 && CODEX.DUEL_TIERS[2].need === 15,
  CODEX.DUEL_TIERS);
ok('奖励递增且为正整数',
  CODEX.DUEL_TIERS[0].reward === 60 && CODEX.DUEL_TIERS[1].reward === 120 &&
  CODEX.DUEL_TIERS[2].reward === 240, CODEX.DUEL_TIERS);
ok('起始日属于第一届', CODEX.duelCycleOf(C1A) === 'D1', CODEX.duelCycleOf(C1A));
ok('第 28 天仍属第一届', CODEX.duelCycleOf('2026-02-01') === 'D1', CODEX.duelCycleOf('2026-02-01'));
ok('第 29 天进入第二届', CODEX.duelCycleOf(C2A) === 'D2', CODEX.duelCycleOf(C2A));
ok('跨年仍按 28 天连续推进', /^D\d+$/.test(CODEX.duelCycleOf('2027-01-02')));
ok('★早于起始日不给届号', CODEX.duelCycleOf(BEFORE) === '', CODEX.duelCycleOf(BEFORE));
ok('★非法与进位假日期不给届号', CODEX.duelCycleOf(BAD) === '' &&
  CODEX.duelCycleOf('bad') === '' && CODEX.duelCycleOf(null) === '');
ok('届号显示成中文第 N 届', CODEX.duelCycleLabel('D13') === '第 13 届' &&
  CODEX.duelCycleLabel('D1') === '第 1 届');
ok('★坏届号不显示中文标签', CODEX.duelCycleLabel('') === '' &&
  CODEX.duelCycleLabel('D0') === '' && CODEX.duelCycleLabel('ghost') === '');
ok('★1 名不够初阶', !CODEX.duelTierMet(CODEX.DUEL_TIERS[0], 1));
ok('2 名刚好过初阶', CODEX.duelTierMet(CODEX.DUEL_TIERS[0], 2));
ok('6 名过中阶、15 名过高阶',
  CODEX.duelTierMet(CODEX.DUEL_TIERS[1], 6) && CODEX.duelTierMet(CODEX.DUEL_TIERS[2], 15));
ok('★字符串 / NaN / 负数 / Infinity 都不算人数',
  !CODEX.duelTierMet(CODEX.DUEL_TIERS[0], '2') &&
  !CODEX.duelTierMet(CODEX.DUEL_TIERS[0], NaN) &&
  !CODEX.duelTierMet(CODEX.DUEL_TIERS[0], -2) &&
  !CODEX.duelTierMet(CODEX.DUEL_TIERS[0], Infinity));
ok('★坏阶定义（没有 need）不算达标', !CODEX.duelTierMet({}, 99));

// ---------- ② 存档清洗与纯函数 ----------
ok('normalize 空输入得到空记录',
  CODEX.duelNormalize(null).cycle === '' && CODEX.duelNormalize(undefined).challengers === 0 &&
  CODEX.duelNormalize({}).claimed.length === 0);
ok('normalize 认合法届号与人数',
  (function () {
    const st = CODEX.duelNormalize({ cycle: 'D3', challengers: 7, claimed: [0, 1] });
    return st.cycle === 'D3' && st.challengers === 7 && st.claimed.length === 2;
  })());
ok('★normalize 丢坏届号（连人数与 claimed 一起洗掉）',
  (function () {
    const st = CODEX.duelNormalize({ cycle: 'ghost', challengers: 99, claimed: [0, 1, 2] });
    return st.cycle === '' && st.challengers === 0 && st.claimed.length === 0;
  })());
ok('★normalize 丢字符串 / 负数 / NaN / Infinity 人数',
  CODEX.duelNormalize({ cycle: 'D1', challengers: '15' }).challengers === 0 &&
  CODEX.duelNormalize({ cycle: 'D1', challengers: -3 }).challengers === 0 &&
  CODEX.duelNormalize({ cycle: 'D1', challengers: NaN }).challengers === 0 &&
  CODEX.duelNormalize({ cycle: 'D1', challengers: Infinity }).challengers === 0);
ok('人数向下取整并有上限，不会撑坏界面',
  CODEX.duelNormalize({ cycle: 'D1', challengers: 6.9 }).challengers === 6 &&
  CODEX.duelNormalize({ cycle: 'D1', challengers: 1e9 }).challengers === CODEX.DUEL_MAX);
ok('★normalize 丢小数 / 越界 / 重复 / 非数字阶号',
  (function () {
    const st = CODEX.duelNormalize({ cycle: 'D1', challengers: 15,
      claimed: [0, 0, 1, 1.5, 3, -1, '2', null, 2] });
    return JSON.stringify(st.claimed) === '[0,1,2]';
  })());
ok('★人数没到却标已领的矛盾阶被丢掉',
  (function () {
    const st = CODEX.duelNormalize({ cycle: 'D1', challengers: 3, claimed: [0, 1, 2] });
    return JSON.stringify(st.claimed) === '[0]';
  })());
ok('normalize 不改传入对象',
  (function () {
    const raw = { cycle: 'D1', challengers: 7, claimed: [1] };
    CODEX.duelNormalize(raw);
    return raw.cycle === 'D1' && raw.challengers === 7 && raw.claimed.length === 1;
  })());
ok('★settle 不改传入存档',
  (function () {
    const raw = { cycle: 'D1', challengers: 1, claimed: [] };
    CODEX.duelSettle(raw, 'D1', 5);
    return raw.challengers === 1 && raw.claimed.length === 0;
  })());
ok('★坏届号不推进也不发奖',
  (function () {
    const raw = { cycle: 'D1', challengers: 99, claimed: [] };
    const out = CODEX.duelSettle(raw, '', 99);
    return out.reward === 0 && out.cycle === 'D1' && out.challengers === 99;
  })());
ok('第一局 1 名挑战者只记人数不发奖',
  (function () {
    const out = CODEX.duelSettle(null, 'D1', 1);
    return out.cycle === 'D1' && out.challengers === 1 && out.reward === 0;
  })());
ok('累计到 2 名发初阶 60',
  (function () {
    const out = CODEX.duelSettle({ cycle: 'D1', challengers: 1 }, 'D1', 1);
    return out.reward === 60 && out.challengers === 2 && JSON.stringify(out.claimed) === '[0]';
  })());
ok('累计到 6 名只发中阶 120（初阶不重发）',
  (function () {
    const out = CODEX.duelSettle({ cycle: 'D1', challengers: 2, claimed: [0] }, 'D1', 4);
    return out.reward === 120 && JSON.stringify(out.claimed) === '[0,1]';
  })());
ok('累计到 15 名只发高阶 240',
  (function () {
    const out = CODEX.duelSettle({ cycle: 'D1', challengers: 6, claimed: [0, 1] }, 'D1', 9);
    return out.reward === 240 && JSON.stringify(out.claimed) === '[0,1,2]';
  })());
ok('★三阶全领完后再多打也不发一分',
  CODEX.duelSettle({ cycle: 'D1', challengers: 15, claimed: [0, 1, 2] }, 'D1', 999).reward === 0);
ok('一局直接 15 名跨三阶，三份一起发',
  (function () {
    const out = CODEX.duelSettle(null, 'D1', 15);
    return out.reward === 420 && out.justDone.length === 3;
  })());
ok('★换届整份清零：人数与已领阶都不带过去',
  (function () {
    const out = CODEX.duelSettle({ cycle: 'D1', challengers: 15, claimed: [0, 1, 2] }, 'D2', 2);
    return out.cycle === 'D2' && out.challengers === 2 &&
      JSON.stringify(out.claimed) === '[0]' && out.reward === 60;
  })());
ok('同届内的多局人数累加',
  CODEX.duelSettle({ cycle: 'D1', challengers: 4 }, 'D1', 3).challengers === 7);
ok('★脏人数不进累计',
  CODEX.duelSettle({ cycle: 'D1', challengers: 1 }, 'D1', '5').challengers === 1 &&
  CODEX.duelSettle({ cycle: 'D1', challengers: 1 }, 'D1', NaN).challengers === 1 &&
  CODEX.duelSettle({ cycle: 'D1', challengers: 1 }, 'D1', -5).challengers === 1);
ok('小数人数只按整数部分累计',
  CODEX.duelSettle({ cycle: 'D1', challengers: 1 }, 'D1', 2.9).challengers === 3);
ok('同一输入算两次结果完全一致（零随机）',
  JSON.stringify(CODEX.duelSettle({ cycle: 'D1', challengers: 1 }, 'D1', 5)) ===
  JSON.stringify(CODEX.duelSettle({ cycle: 'D1', challengers: 1 }, 'D1', 5)));
ok('空记录与脏记录不会抛异常',
  CODEX.duelSettle(null, 'D1', 0).reward === 0 &&
  CODEX.duelSettle([], 'D1', 0).reward === 0);

// ---------- ③ 真实结算链路 ----------
reset();
const s1 = run({ challengers: 1 });
const r1 = P.settle(s1, { day: C1A });
ok('首局 1 名不发奖', r1.duel.reward === 0 && r1.duel.justDone.length === 0, r1.duel);
ok('首局写下本届与人数',
  P.meta.duel && P.meta.duel.cycle === 'D1' && P.meta.duel.challengers === 1, P.meta.duel);
ok('首局灵玉只按同源回执', r1.jade === expected(r1, s1), r1.jade + ' / ' + expected(r1, s1));

const s2 = run({ challengers: 1 });
const r2 = P.settle(s2, { day: C1B });
ok('累计 2 名跨初阶发 60', r2.duel.reward === 60 && r2.duel.justDone.length === 1, r2.duel);
ok('回执与总灵玉同源', r2.jade === expected(r2, s2), r2.jade + ' / ' + expected(r2, s2));
ok('余额按增量入账', P.meta.jade === jadeOfStore() && P.meta.totalJade === P.meta.jade);
ok('局志只记斗将台发了几颗灵玉', P.history()[0].duel === 60, P.history()[0].duel);

const sBig = run({ challengers: 99 });
const rBig = P.settle(sBig, { day: C1B });
ok('★同一天再来一局仍累人数，但已领阶不重发',
  rBig.duel.challengers === 101 && JSON.stringify(rBig.duel.justDone.map(function (t) { return t.name; })) ===
  '["中阶","高阶"]', rBig.duel);
ok('跨两阶回执 +360', rBig.duel.reward === 360, rBig.duel.reward);
ok('跨两阶的灵玉也同源', rBig.jade === expected(rBig, sBig), rBig.jade + ' / ' + expected(rBig, sBig));
ok('三阶全领后存档 claimed 是三阶',
  JSON.stringify(P.meta.duel.claimed) === '[0,1,2]', P.meta.duel);
const sFull = run({ challengers: 999 });
const rFull = P.settle(sFull, { day: C1C });
ok('★三阶领完后整届都不再发', rFull.duel.reward === 0 && rFull.jade === expected(rFull, sFull));

const sNext = run({ challengers: 2 });
const rNext = P.settle(sNext, { day: C2A });
ok('换届后从新届初阶重新发',
  rNext.duel.cycle === 'D2' && rNext.duel.reward === 60 &&
  JSON.stringify(P.meta.duel.claimed) === '[0]', rNext.duel);
ok('★上一届高阶不会带到新届白送', rNext.duel.justDone.length === 1, rNext.duel.justDone);
ok('新届灵玉同源', rNext.jade === expected(rNext, sNext));

// ---------- ④ 联机与脏存档（钉「不该发生」） ----------
reset();
P.settle(run({ challengers: 1 }), { day: C1A });
const beforeOnline = JSON.stringify(P.meta.duel);
const big = run({ challengers: 999, kills: 9999, wave: 99, time: 9999, won: true });
const ro = P.settle(big, { online: true, day: C1B });
ok('★★联机局挑战者数字全达标也一分不发', ro.jade === 0 && ro.duel.reward === 0, ro);
ok('★★联机局不改本届人数与已领阶', JSON.stringify(P.meta.duel) === beforeOnline, P.meta.duel);
ok('★★联机局不写斗将台存档',
  (function () { return JSON.parse(store['vs_meta']).duel.challengers === 1; })());
const rs = P.settle(big, { day: C1B });
ok('★★联机先打过，回头单机的挑战者照常计数并发奖',
  rs.duel.reward === 420 && rs.jade === expected(rs, big), rs.duel);
ok('联机没污染局志的斗将台金额', P.history()[0].duel === 420);

reset();
const rBadDay = P.settle(run({ challengers: 99 }), { day: BAD });
ok('★非法结算日不发奖也不写届号', rBadDay.duel.reward === 0 &&
  P.meta.duel === null, rBadDay.duel);
const rBefore = P.settle(run({ challengers: 99 }), { day: BEFORE });
ok('★早于起始日不发奖', rBefore.duel.reward === 0 && P.meta.duel === null);

reset();
P.meta.duel = { cycle: 'ghost', challengers: 99, claimed: [0, 1, 2] };
const rDirtyCycle = P.settle(run({ challengers: 2 }), { day: C1A });
ok('★脏存档的坏届号不吞正常一局的初阶奖',
  rDirtyCycle.duel.reward === 60 && P.meta.duel.challengers === 2, rDirtyCycle.duel);

reset();
P.meta.duel = { cycle: 'D1', challengers: '99', claimed: [0, 1, 2] };
const rDirtyNums = P.settle(run({ challengers: 2 }), { day: C1A });
ok('★脏人数与矛盾阶不白拿后两阶',
  rDirtyNums.duel.reward === 60 && JSON.stringify(P.meta.duel.claimed) === '[0]', rDirtyNums.duel);

reset();
P.meta.duel = { cycle: 'D1', challengers: 5000, claimed: [] };
const rCap = P.settle(run({ challengers: 999999 }), { day: C1A });
ok('超大人数被夹到上限但奖励只按阶发',
  P.meta.duel.challengers === CODEX.DUEL_MAX && rCap.duel.reward === 420, rCap.duel);

reset();
ok('清档后斗将台记录为空', P.meta.duel === null && !P.duelTrialState(C1A).challengers);
ok('清档后本地存档整份移除', store['vs_meta'] === undefined && store['vs_codex'] === undefined);

// ---------- ⑤ 面板只读发放记录 ----------
reset();
const st0 = P.duelTrialState(C1A);
ok('空档状态：28 天 / 第一届 / 三阶 / 零人数',
  st0.day === C1A && st0.cycle === 'D1' && st0.cycleName === '第 1 届' &&
  st0.days === 28 && st0.challengers === 0 && st0.tiers.length === 3, st0);
ok('状态是纯对象，不是 Vue 代理',
  JSON.stringify(JSON.parse(JSON.stringify(st0))) === JSON.stringify(st0));
ok('★看面板本身不写账本', P.meta.duel === null);
const stNew = P.duelTrialState(C2A);
ok('★新届面板显示新届零进度，不沿用上届残留',
  stNew.cycle === 'D2' && stNew.challengers === 0 && stNew.claimedCount === 0, stNew);
P.meta.duel = { cycle: 'D1', challengers: 6, claimed: [0, 1] };
const stMid = P.duelTrialState(C1C);
ok('中途面板读到真人数与已领阶',
  stMid.cycle === 'D1' && stMid.challengers === 6 && stMid.claimedCount === 2, stMid);
ok('★改面板副本不会污染真实发放记录',
  (function () {
    stMid.challengers = 0;
    stMid.tiers[2].claimed = true;
    return P.meta.duel.challengers === 6 && P.meta.duel.claimed.length === 2;
  })());
const rState = P.settle(run({ challengers: 9 }), { day: C1C });
ok('状态与真实回执同源', rState.duel.reward === 240 && P.duelTrialState(C1C).claimedCount === 3);
ok('领完后面板显示三阶已领',
  (function () {
    const st = P.duelTrialState(C1C);
    return st.claimedCount === 3 && st.tiers[2].claimed && st.challengers === 15;
  })());

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
