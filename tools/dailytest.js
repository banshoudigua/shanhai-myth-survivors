// tools/dailytest.js —— 每日试炼（局外日课）的纯逻辑回归
//
// 守什么（第 107 轮新增）：
//   ① 三道题按本机日期确定性选题，不消耗随机、不出现未知 id
//   ② 单机/剧情达标才发 25 灵玉，当天只发一次，换日自动刷新
//   ③ ★联机局哪怕数字全达标也不发（和灵玉同口径）
//   ④ ★没达标 / 脏存档 / 只改某一个数字，都不能白拿
//
// 为什么能在 Node 里跑：规则在 shared/codex.js（UMD），读写在 progress.js
// 的 IIFE 里只依赖 window + localStorage —— 这里用假 localStorage 顶上。
// 不需要开浏览器，也不碰服务端世界与快照协议。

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
// progress.js 是浏览器 IIFE，没有 module.exports；真正的句柄挂在 window 上。
const P = global.window.VS_PROGRESS;

function dayShift(day, n) {
  const p = day.split('-');
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n));
  return d.toISOString().slice(0, 10);
}

const D1 = '2026-12-07';
const D2 = dayShift(D1, 1);

// 一局的结算汇总：只放判定要读的字段，数字都从题面取。
function runOf(def, met) {
  const s = { kills: 0, wave: 0, won: false, gold: 0, time: 0, dmgDealt: 0 };
  if (met) {
    if (def.metric === 'kills') s.kills = def.need;
    else if (def.metric === 'wave') s.wave = def.need;
    else s.won = true;
  }
  return s;
}

// 找一道指定 metric 的题（日期范围是确定的，不靠当天刚好抽到什么）。
// fromOffset 用来找「严格晚于 D1」的某道题，避免跨天测试抽到同一天假绿。
function findDay(metric, fromOffset) {
  const start = fromOffset || 0;
  for (let i = start; i < start + 120; i++) {
    const day = dayShift(D1, i);
    if (CODEX.dailyTrialOf(day).metric === metric) return day;
  }
  return '';
}

function reset() {
  P.reset();
  P.meta.daily = null;
  P.codex.history.length = 0;
}

console.log('=== 每日试炼（局外日课）回归 ===');

// ---------- ① 题面与选题 ----------
const trials = CODEX.DAILY_TRIALS;
ok('三道日课都在表里', trials.length === 3, trials.length);
ok('★三道题 id 不重复', trials[0].id !== trials[1].id && trials[1].id !== trials[2].id &&
  trials[0].id !== trials[2].id);
ok('每道题都有中文名与说明', trials.every(function (t) {
  return !!t.name && /[\u4e00-\u9fa5]/.test(t.name) && /[\u4e00-\u9fa5]/.test(t.desc);
}));
ok('★三道题的 metric 都只认已知字段', trials.every(function (t) {
  return t.metric === 'kills' || t.metric === 'wave' || t.metric === 'win';
}));
ok('奖励固定 25 灵玉', CODEX.DAILY_JADE === 25, CODEX.DAILY_JADE);
const pick1 = CODEX.dailyTrialOf(D1);
ok('★同一天反复选题结果一致（无随机）',
  pick1.id === CODEX.dailyTrialOf(D1).id && pick1.id === CODEX.dailyTrialOf(D1).id);
let allKnown = true;
let seen = {};
for (let i = 0; i < 120; i++) {
  const t = CODEX.dailyTrialOf(dayShift(D1, i));
  if (!t || !t.id) allKnown = false;
  seen[t ? t.id : '?'] = 1;
}
ok('★连续 120 天都抽到表里真实存在的题', allKnown);
ok('三道题在轮换里都会出现', Object.keys(seen).length === 3, Object.keys(seen).join(','));
ok('换题不需要等到整点（按日期变）', CODEX.dailyTrialOf(D1).id !== '' && !!CODEX.dailyTrialOf(D2));

// ---------- ② 达标判据本身（钉「不该发生」） ----------
const slay = trials[0];
const wave = trials[1];
const win = trials[2];
ok('★击杀题差一只不算', !CODEX.dailyTrialMet(slay, { kills: slay.need - 1 }));
ok('击杀题刚好达标算', CODEX.dailyTrialMet(slay, { kills: slay.need }));
ok('★击杀题传字符串数字不算', !CODEX.dailyTrialMet(slay, { kills: String(slay.need) }));
ok('★击杀题负数不算', !CODEX.dailyTrialMet(slay, { kills: -999 }));
ok('★波次题拿击杀凑不算', !CODEX.dailyTrialMet(wave, { kills: 99999, wave: 0 }));
ok('波次题刚好达标算', CODEX.dailyTrialMet(wave, { wave: wave.need }));
ok('★通关题字符串 true 不算', !CODEX.dailyTrialMet(win, { won: 'true' }));
ok('★通关题只差没通关不算', !CODEX.dailyTrialMet(win, { wave: 999, kills: 9999, won: false }));
ok('通关题真通关算', CODEX.dailyTrialMet(win, { won: true }));
ok('★未知 metric 不算', !CODEX.dailyTrialMet({ id: 'x', metric: 'ghost', need: 1 }, { ghost: 999 }));

// ---------- ③ 三条题各跑一遍：未达标 / 达标 / 同日重复 ----------
for (let i = 0; i < trials.length; i++) {
  const def = trials[i];
  const day = findDay(def.metric);
  const miss = runOf(def, false);
  const hit = runOf(def, true);

  reset();
  let r = P.settle(miss, { day: day });
  ok('★[' + def.id + '] 没达标不发日课奖励', r.daily.justDone === false && r.daily.reward === 0);
  ok('★[' + def.id + '] 没达标不写已完成记录', P.meta.daily === null && r.jade === CODEX.jadeOf(miss),
    'jade=' + r.jade + ' base=' + CODEX.jadeOf(miss));

  reset();
  const beforeJade = P.meta.jade;
  r = P.settle(hit, { day: day });
  const base = CODEX.jadeOf(hit);
  ok('[' + def.id + '] 达标当局额外 +25 灵玉',
    r.daily.justDone === true && r.jade === base + CODEX.DAILY_JADE,
    'jade=' + r.jade + ' base=' + base);
  ok('[' + def.id + '] 灵玉余额与总收入同步入账',
    P.meta.jade === beforeJade + base + CODEX.DAILY_JADE &&
    P.meta.totalJade === beforeJade + base + CODEX.DAILY_JADE);
  ok('[' + def.id + '] 已完成状态与局志都记上',
    P.dailyTrialState(day).done === true && !!P.meta.daily &&
    P.meta.daily.day === day && P.meta.daily.id === def.id &&
    P.codex.history[0].daily === def.id);
  ok('[' + def.id + '] 结算回执带题名与奖励', r.daily.name === def.name && r.daily.reward === CODEX.DAILY_JADE);

  const jadeAfterFirst = P.meta.jade;
  const r2 = P.settle(hit, { day: day });
  // ★第 108 轮起结算还会累加「山海周历」，第二局可能刚好跨过周历的一阶；
  //   这里把周历那份单独减掉，断言仍然只钉「日课绝不重复发」。
  ok('★[' + def.id + '] 同一天第二局绝不重复发日课奖励',
    r2.daily.justDone === false && r2.daily.reward === 0 &&
    P.meta.jade === jadeAfterFirst + CODEX.jadeOf(hit) + r2.weekly.reward,
    'jade=' + P.meta.jade);
  ok('[' + def.id + '] 同日再结算仍显示已完成', r2.daily.done === true && P.codex.history[0].daily === '');
}

// ---------- ④ 联机 / 跨天 / 脏存档 ----------
const daySlay = findDay('kills');
const hitSlay = runOf(slay, true);
reset();
const onlineR = P.settle(hitSlay, { online: true, day: daySlay });
ok('★★联机局达标也一分灵玉不发', onlineR.jade === 0 && onlineR.daily.justDone === false &&
  onlineR.daily.reward === 0 && P.meta.jade === 0);
ok('★联机局不写日课完成记录（不能借联机刷题）',
  P.meta.daily === null && P.codex.history[0].daily === '');

reset();
P.settle(hitSlay, { day: D1 });
const dayNextSlay = findDay('kills', 1); // ★从明天开始找，保证真的换了日期
const nextHit = runOf(CODEX.dailyTrialOf(dayNextSlay), true);
const rNext = P.settle(nextHit, { day: dayNextSlay });
ok('换日可以再领一道（旧记录不沿用）',
  rNext.daily.justDone === true && !!P.meta.daily && P.meta.daily.day === dayNextSlay);
ok('★换日后旧日期记录被覆盖，不会留两条', dayNextSlay !== D1 && !!P.meta.daily &&
  P.meta.daily.day === dayNextSlay &&
  P.meta.daily.id === CODEX.dailyTrialOf(dayNextSlay).id);

reset();
P.meta.daily = { day: D1, id: slay.id, done: 0 };
const dirtyDone = P.settle(hitSlay, { day: D1 });
ok('★done 不是 1 的脏存档不算已完成', dirtyDone.daily.justDone === true);

reset();
P.meta.daily = { day: 'not-a-date', id: slay.id, done: 1 };
const dirtyDay = P.settle(hitSlay, { day: D1 });
ok('★脏日期存档不能吞掉今天的奖励', dirtyDay.daily.justDone === true);

reset();
P.meta.daily = { day: D1, id: 'ghost-trial', done: 1 };
const dirtyId = P.settle(hitSlay, { day: D1 });
ok('★未知题 id 的存档不能吞掉今天的奖励', dirtyId.daily.justDone === true);

const badState = P.dailyTrialState('not-a-date');
ok('★非法日期参数不会被当成今天',
  /^\d{4}-\d{2}-\d{2}$/.test(badState.day) && badState.day !== 'not-a-date', badState.day);
reset();
ok('★没有存档时今日状态是未完成', P.dailyTrialState(D1).done === false);

// ---------- ⑤ 玩家可见状态 ----------
reset();
const state = P.dailyTrialState(D1);
ok('今日状态带日期 / 题名 / 说明 / 奖励 / 未完成',
  state.day === D1 && state.name === CODEX.dailyTrialOf(D1).name &&
  state.desc === CODEX.dailyTrialOf(D1).desc && state.reward === 25 && state.done === false,
  JSON.stringify(state));
ok('新号为今天领过 0 次（存档没有残留）',
  P.meta.daily === null && store['vs_meta'] === undefined && store['vs_codex'] === undefined);

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exitCode = fail ? 1 : 0;
