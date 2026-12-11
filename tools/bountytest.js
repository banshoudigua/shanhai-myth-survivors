// tools/bountytest.js —— 山海悬赏令（第 116 轮）纯逻辑回归
//
// 守什么：
//   ① 三张悬赏固定，玩家开局前选一张，达标只看本局现成统计轴
//   ② ★同一天只发一次，换一张令也不重复发；联机 / 剧情一分不算也不写档
//   ③ ★脏日期、未知 id、原型键、字符串数字都不白拿资格
//   ④ ★面板只读发放记录，改面板副本不污染真实账本
//   ⑤ 回执 / 余额 / 累计收入 / 存档 / 局志五处同源
//
// 为什么能在 Node 里跑：规则在 shared/codex.js（UMD），progress.js 的 IIFE
// 只依赖 window + localStorage —— 这里用假 localStorage 顶上，不开浏览器、
// 不碰服务端世界与快照协议。

const CODEX = require('../shared/codex.js');
const fs = require('node:fs');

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

const D1 = '2026-12-10';
const D2 = '2026-12-11';
const D3 = '2026-12-12';
const BAD = '2026-02-30';

function run(extra, opts) {
  const s = {
    kills: 0, wave: 0, gold: 0, time: 0, won: false, dmgDealt: 0,
    challengers: 0, bountyId: ''
  };
  if (extra) {
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) s[keys[i]] = extra[keys[i]];
  }
  return P.settle(s, opts);
}
function base(s) { return CODEX.jadeOf(s); }
// 一局灵玉 = 基础公式 + 所有局外回执。★断言必须对同源，
// 否则其它局外系统同时达标时会把「悬赏没发」误判成假红。
function expected(r, s) {
  function v(x) { return x && x.reward ? x.reward : 0; }
  return base(s) + v(r.daily) + v(r.weekly) + v(r.season) + v(r.streak) +
    v(r.bestiary) + v(r.comeback) + v(r.duel) + v(r.bounty);
}
function reset() { P.reset(); }
function metaOfStore() { return JSON.parse(store['vs_meta'] || '{}'); }
function bountyOfStore() { return metaOfStore().bounty || null; }

console.log('=== 山海悬赏令（开局选目标 + 局内进度）回归 ===');

// ---------- ① 表与纯函数 ----------
ok('三张悬赏固定', CODEX.BOUNTIES.length === 3, CODEX.BOUNTIES.length);
ok('悬赏 id 依次为 hunt / watch / endure',
  CODEX.BOUNTIES[0].id === 'hunt' && CODEX.BOUNTIES[1].id === 'watch' &&
  CODEX.BOUNTIES[2].id === 'endure');
ok('三张令的目标分别是击杀 / 波数 / 存活秒数',
  CODEX.BOUNTIES[0].metric === 'kills' && CODEX.BOUNTIES[1].metric === 'wave' &&
  CODEX.BOUNTIES[2].metric === 'time');
ok('门槛 60 杀 / 15 波 / 300 秒',
  CODEX.BOUNTIES[0].need === 60 && CODEX.BOUNTIES[1].need === 15 &&
  CODEX.BOUNTIES[2].need === 300);
ok('三张令奖励都是 20 灵玉',
  CODEX.BOUNTIES.every(function (b) { return b.reward === 20; }));
ok('每张令都有中文名与说明',
  CODEX.BOUNTIES.every(function (b) { return /[\u4e00-\u9fa5]/.test(b.name) && /[\u4e00-\u9fa5]/.test(b.desc); }));
ok('bountyOf 能按 id 取回定义', CODEX.bountyOf('hunt') === CODEX.BOUNTIES[0]);
ok('★原型键与未知 id 都不是悬赏',
  CODEX.bountyOf('__proto__') === null && CODEX.bountyOf('toString') === null &&
  CODEX.bountyOf('constructor') === null && CODEX.bountyOf('') === null &&
  CODEX.bountyOf(null) === null);
ok('进度只认有限非负数字', CODEX.bountyValue(CODEX.BOUNTIES[0], { kills: 30 }) === 30 &&
  CODEX.bountyValue(CODEX.BOUNTIES[0], { kills: '30' }) === 0 &&
  CODEX.bountyValue(CODEX.BOUNTIES[0], { kills: NaN }) === 0 &&
  CODEX.bountyValue(CODEX.BOUNTIES[0], { kills: -1 }) === 0 &&
  CODEX.bountyValue(CODEX.BOUNTIES[0], { kills: Infinity }) === 0);
ok('进度封顶在 need，不会画出超过 100% 的条',
  CODEX.bountyValue(CODEX.BOUNTIES[0], { kills: 9999 }) === 60);
ok('小数向下取整', CODEX.bountyValue(CODEX.BOUNTIES[1], { wave: 8.9 }) === 8);
ok('★缺字段 / 空 live 都不算进度',
  CODEX.bountyValue(CODEX.BOUNTIES[0], null) === 0 &&
  CODEX.bountyValue(CODEX.BOUNTIES[0], {}) === 0 &&
  CODEX.bountyValue(null, { kills: 99 }) === 0);
ok('刚好达标算完成', CODEX.bountyMet(CODEX.BOUNTIES[0], { kills: 60 }));
ok('差一只不算完成', !CODEX.bountyMet(CODEX.BOUNTIES[0], { kills: 59 }));
ok('★字符串 / NaN / 负数 / Infinity 都不算完成',
  !CODEX.bountyMet(CODEX.BOUNTIES[0], { kills: '60' }) &&
  !CODEX.bountyMet(CODEX.BOUNTIES[0], { kills: NaN }) &&
  !CODEX.bountyMet(CODEX.BOUNTIES[0], { kills: -60 }) &&
  !CODEX.bountyMet(CODEX.BOUNTIES[0], { kills: Infinity }));
ok('★坏定义不算完成', !CODEX.bountyMet({}, { kills: 999 }) && !CODEX.bountyMet(null, { kills: 999 }));

// ---------- ② 账本清洗与资格 ----------
ok('空账本归一化为空日期 / 空 id',
  CODEX.bountyNormalize(null).day === '' && CODEX.bountyNormalize({}).id === '');
ok('合法账本原样读出',
  CODEX.bountyNormalize({ day: D1, id: 'hunt' }).day === D1 &&
  CODEX.bountyNormalize({ day: D1, id: 'hunt' }).id === 'hunt');
ok('★非法日期整份洗掉', CODEX.bountyNormalize({ day: BAD, id: 'hunt' }).day === '');
ok('★未知 id 洗掉但保留合法日期',
  CODEX.bountyNormalize({ day: D1, id: '__proto__' }).day === D1 &&
  CODEX.bountyNormalize({ day: D1, id: '__proto__' }).id === '');
ok('★非法日期下即使 id 合法也不留',
  CODEX.bountyNormalize({ day: 'bad', id: 'watch' }).id === '');
ok('normalize 不改传入对象', (function () {
  const raw = { day: BAD, id: 'hunt' };
  CODEX.bountyNormalize(raw);
  return raw.day === BAD && raw.id === 'hunt';
})());
ok('今天没领过就有资格', CODEX.bountyEligible(null, D1, 'hunt'));
ok('★今天领过就没资格', CODEX.bountyEligible({ day: D1, id: 'hunt' }, D1, 'hunt') === false);
ok('★今天领过别的令也没资格', CODEX.bountyEligible({ day: D1, id: 'watch' }, D1, 'hunt') === false);
ok('★隔天有资格', CODEX.bountyEligible({ day: D1, id: 'hunt' }, D2, 'hunt'));
ok('★非法日期 / 未知 id 不给资格',
  CODEX.bountyEligible(null, BAD, 'hunt') === false &&
  CODEX.bountyEligible(null, D1, 'toString') === false);
ok('settle 不达标不发奖', CODEX.bountySettle(null, D1, 'hunt', { kills: 59 }).reward === 0);
ok('settle 不达标不写日期',
  CODEX.bountySettle(null, D1, 'hunt', { kills: 59 }).state.day === '');
ok('settle 达标发 20 并写日期', (function () {
  const r = CODEX.bountySettle(null, D1, 'hunt', { kills: 60 });
  return r.reward === 20 && r.state.day === D1 && r.state.id === 'hunt';
})());
ok('settle 不改传入对象', (function () {
  const raw = { day: D2, id: 'watch' };
  CODEX.bountySettle(raw, D1, 'hunt', { kills: 999 });
  return raw.day === D2 && raw.id === 'watch';
})());
ok('同输入两次结果一致（零随机）', (function () {
  const a = CODEX.bountySettle(null, D1, 'endure', { time: 301 });
  const b = CODEX.bountySettle(null, D1, 'endure', { time: 301 });
  return a.reward === b.reward && a.state.day === b.state.day && a.state.id === b.state.id;
})());

// ---------- ③ 发放链路 ----------
reset();
let r = run({ bountyId: 'hunt', kills: 60 }, { day: D1 });
ok('单局达标发 20 灵玉', r.bounty.reward === 20 && r.bounty.justDone, r.bounty);
ok('★达标回执 met 为真，不是靠 justDone 硬猜', r.bounty.met === true, r.bounty);
ok('回执带中文名 / 进度 / 门槛',
  r.bounty.name === '斩妖令' && r.bounty.progress === 60 && r.bounty.need === 60);
ok('★灵玉总额与所有回执同源', r.jade === expected(r, { kills: 60, bountyId: 'hunt' }), r.jade);
ok('余额与累计收入同时进账',
  P.meta.jade === r.jade && P.meta.totalJade === r.jade);
ok('存档写入发放账本', (function () {
  const st = bountyOfStore();
  return st && st.day === D1 && st.id === 'hunt';
})());
ok('局志记本局悬赏 id', P.history()[0].bounty === 'hunt');
ok('面板读到今日已领', P.bountyTrialState(D1).done === true &&
  P.bountyTrialState(D1).claimedId === 'hunt');

r = run({ bountyId: 'hunt', kills: 999 }, { day: D1 });
ok('★同一天同一张令不重发', r.bounty.reward === 0 && r.bounty.justDone === false);
r = run({ bountyId: 'watch', wave: 999 }, { day: D1 });
ok('★同一天换一张令也不发', r.bounty.reward === 0 && r.bounty.justDone === false);
ok('★换令不改已领记录', (function () {
  const st = bountyOfStore();
  return st.day === D1 && st.id === 'hunt';
})());
r = run({ bountyId: 'watch', wave: 15 }, { day: D2 });
ok('隔天换令照常发', r.bounty.reward === 20 && r.bounty.name === '守夜令');
r = run({ bountyId: 'endure', time: 300 }, { day: D3 });
ok('再隔一天第三张令也能发', r.bounty.reward === 20 && r.bounty.name === '耐久令');

reset();
r = run({ bountyId: 'endure', time: 299 }, { day: D1 });
ok('差一秒不发', r.bounty.reward === 0);
ok('★不达标不写发放账本', bountyOfStore() === null && P.bountyTrialState(D1).done === false);

// ---------- ③b 结算回执：没达标给差额，已领过不再诱导 ----------
reset();
r = run({ bountyId: 'hunt', kills: 30 }, { day: D1 });
ok('未达标回执带中文名 / 门槛 / 差额 / 未领标记', r.bounty.name === '斩妖令' &&
  r.bounty.need === 60 && r.bounty.progress === 30 && r.bounty.remain === 30 &&
  r.bounty.met === false && r.bounty.done === false, r.bounty);
ok('★没达标不给灵玉也不写账本，隔天还有机会', r.bounty.reward === 0 &&
  bountyOfStore() === null && CODEX.bountyEligible(null, D2, 'hunt'));

reset();
run({ bountyId: 'hunt', kills: 60 }, { day: D1 });
r = run({ bountyId: 'hunt', kills: 12 }, { day: D1 });
ok('★今天领过后再打，回执标 done 且不再诱导再开一局',
  r.bounty.done === true && r.bounty.justDone === false && r.bounty.reward === 0, r.bounty);
r = run({ bountyId: 'watch', wave: 2 }, { day: D1 });
ok('★今天领过后换令也不诱导（换令不发，done 仍为真）',
  r.bounty.done === true && r.bounty.reward === 0 && r.bounty.need === 15);
r = run({ bountyId: 'hunt', kills: 999 }, { day: D2 });
ok('隔天再打同令：done 清零且照常发奖', r.bounty.done === false &&
  r.bounty.justDone === true && r.bounty.reward === 20);

// ★模板级守护：结算三条分支顺序写死，防止「已领过」被差额文案盖住白跑一趟。
const RESULT_HTML = fs.readFileSync(__dirname + '/../public/game.html', 'utf8');
const iJust = RESULT_HTML.indexOf('runBounty && runBounty.justDone');
const iDone = RESULT_HTML.indexOf('runBounty.need > 0 && runBounty.done');
const iRemain = RESULT_HTML.indexOf('悬赏令「{{ runBounty.name }}」还差');
ok('★结算页三条悬赏分支都在且顺序是 发奖→已领→差额',
  iJust > 0 && iDone > iJust && iRemain > iDone, [iJust, iDone, iRemain]);
ok('★已领过分支文案钉死「今天已领过，明天再来」',
  RESULT_HTML.indexOf('今天已领过，明天再来') > 0 &&
  RESULT_HTML.indexOf('再开一局试试') > RESULT_HTML.indexOf('今天已领过，明天再来'));
ok('★无灵玉无成就也能看到悬赏差额提示', (function () {
  const lines = RESULT_HTML.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('class="run-reward"') >= 0) {
      return lines[i].indexOf('(runBounty && runBounty.need > 0)') >= 0;
    }
  }
  return false;
})());
ok('差额文案不承诺当天发奖（bounty.reward 为 0）',
  RESULT_HTML.indexOf('再开一局试试') > 0 && RESULT_HTML.indexOf('再开一局试试 <b>') < 0);

// ---------- ④ 反向场景 ----------
reset();
r = run({ bountyId: 'hunt', kills: 999 }, { day: D1, online: true });
ok('★联机数字全达标也一分不发', r.bounty.reward === 0);
ok('★联机不写发放账本', bountyOfStore() === null);
ok('★联机回头单人第一局照发', run({ bountyId: 'hunt', kills: 60 }, { day: D1 }).bounty.reward === 20);

reset();
r = run({ bountyId: 'hunt', kills: 999, campaign: true }, { day: D1 });
ok('★剧情关不开放悬赏', r.bounty.reward === 0);
ok('★剧情关不写发放账本', bountyOfStore() === null);

reset();
r = run({ bountyId: 'toString', kills: 999 }, { day: D1 });
ok('★原型键 id 不发奖', r.bounty.reward === 0);
r = run({ bountyId: 'ghost', kills: 999 }, { day: D1 });
ok('★未知 id 不发奖', r.bounty.reward === 0);
r = run({ kills: 999 }, { day: D1 });
ok('★没选悬赏不发奖', r.bounty.reward === 0);
r = run({ bountyId: 'hunt', kills: '60' }, { day: D1 });
ok('★字符串击杀数不发奖', r.bounty.reward === 0);
r = run({ bountyId: 'hunt', kills: 60 }, { day: BAD });
ok('★进位假日期不发奖', r.bounty.reward === 0);
ok('★非法日期不写账本', bountyOfStore() === null);

reset();
window.localStorage.setItem('vs_meta', JSON.stringify({
  v: 1, jade: 0, totalJade: 0, tal: {},
  bounty: { day: BAD, id: 'hunt' }
}));
// 重新加载 progress 才能让假存档在模块初始化时被读进去。
delete require.cache[require.resolve('../public/js/progress.js')];
require('../public/js/progress.js');
const P2 = global.window.VS_PROGRESS;
ok('★脏存档日期被洗干净而不是吞掉资格', P2.bountyTrialState(D1).done === false);
const r2 = P2.settle({ kills: 60, bountyId: 'hunt', dmgDealt: 0 }, { day: D1 });
ok('★脏存档之后正常达标照发', r2.bounty.reward === 20);

// 面板只读发放记录：改副本不污染真实账本
reset();
run({ bountyId: 'hunt', kills: 60 }, { day: D1 });
const panel = P.bountyTrialState(D1);
panel.done = false;
panel.claimedId = '';
ok('★改面板副本后再结算仍不重发',
  run({ bountyId: 'hunt', kills: 999 }, { day: D1 }).bounty.reward === 0);
ok('★真实账本没被面板副本改掉', bountyOfStore().id === 'hunt');

// ---------- ⑤ 全档兼容 ----------
reset();
ok('清档后悬赏状态干净', P.bountyTrialState(D1).done === false &&
  P.bountyTrialState(D1).options.length === 3);
ok('未领时三张令都写「达成 +20 灵玉」', P.bountyTrialState(D1).options.every(function (b) {
  return b.reward === 20;
}));

console.log('PASS = ' + pass + '   FAIL = ' + fail);
process.exit(fail ? 1 : 0);
