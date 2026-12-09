// tools/booktest.js —— 妖谱初见（第 111 轮 · 图鉴收藏一次性奖励）纯逻辑回归
//
// 守什么：
//   ① 只有当前妖物表里的真实 id、正有限击杀数才算首次收录
//   ② 同一种妖物一辈子只发一次；手改存档里的未知 id / 重复 id 不能白拿或多拿
//   ③ ★联机局既不发奖，也不占首次名额（回头单机第一次收掉同一种妖仍给奖）
//   ④ 奖励真进 meta.jade / totalJade / 局志，且回执与余额一致
//   ⑤ 状态面板读的是发放记录 meta.bestiary，不是 codex.mobs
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

const D1 = '2026-12-08';
const ID1 = CODEX.MOB_LIST[0].id;
const ID2 = CODEX.MOB_LIST[1].id;
const ID3 = CODEX.MOB_LIST[2].id;

function kb(pairs) {
  const out = {};
  for (let i = 0; i < pairs.length; i++) out[pairs[i][0]] = pairs[i][1];
  return out;
}
function run(killsBy, extra) {
  const s = {
    kills: 20, wave: 1, won: false, gold: 0, time: 5, dmgDealt: 0,
    killsBy: killsBy || {}
  };
  if (extra) {
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) s[keys[i]] = extra[keys[i]];
  }
  return s;
}
function base(s) { return CODEX.jadeOf(s); }
function reset() { P.reset(); }
function jadeOfStore() {
  const raw = store['vs_meta'];
  return raw ? JSON.parse(raw).jade : -1;
}

console.log('=== 妖谱初见（图鉴收藏一次性奖励）回归 ===');

// ---------- ① 表与纯函数自洽 ----------
ok('每次首见奖励固定 6 灵玉', CODEX.BESTIARY_JADE === 6, CODEX.BESTIARY_JADE);
ok('妖物表非空且以表为准', CODEX.MOB_LIST.length === 21, CODEX.MOB_LIST.length);
ok('★表里每只妖都算已知 id', CODEX.MOB_LIST.every(function (m) { return CODEX.bestiaryKnown(m.id); }));
ok('★未知 id 不算已知妖物',
  !CODEX.bestiaryKnown('ghost') && !CODEX.bestiaryKnown('') && !CODEX.bestiaryKnown(123) &&
  !CODEX.bestiaryKnown('corpse '));
ok('★★原型键不算已知妖物（防 hasOwnProperty 后门）',
  !CODEX.bestiaryKnown('toString') && !CODEX.bestiaryKnown('__proto__') &&
  !CODEX.bestiaryKnown('constructor'));
ok('normalize 空输入得到空记录',
  CODEX.bestiaryNormalize(null).claimed.length === 0 &&
  CODEX.bestiaryNormalize(undefined).claimed.length === 0 &&
  CODEX.bestiaryNormalize({}).claimed.length === 0);
ok('★normalize 不认非数组的 claimed',
  CODEX.bestiaryNormalize({ claimed: ID1 }).claimed.length === 0);
ok('★normalize 丢掉未知 id / 非字符串 / 重复 id',
  JSON.stringify(CODEX.bestiaryNormalize({ claimed: [ID1, 'ghost', ID1, 7, null, 'toString'] }).claimed) ===
  JSON.stringify([ID1]));
ok('normalize 不改传入对象',
  (function () {
    const raw = { claimed: [ID1, 'ghost', ID1] };
    CODEX.bestiaryNormalize(raw);
    return raw.claimed.length === 3 && raw.claimed[1] === 'ghost';
  })());
ok('★discover 没有 killsBy 不给奖',
  CODEX.bestiaryDiscover(null, null).reward === 0 &&
  CODEX.bestiaryDiscover(null, undefined).reward === 0 &&
  CODEX.bestiaryDiscover(null, {}).reward === 0);
ok('一只已知妖首见给 6 灵玉并记录 id',
  (function () {
    const d = CODEX.bestiaryDiscover(null, kb([[ID1, 3]]));
    return d.reward === 6 && d.ids.length === 1 && d.ids[0] === ID1 &&
      d.claimed.length === 1 && d.claimed[0] === ID1;
  })());
ok('两只已知妖首见给 12 灵玉',
  CODEX.bestiaryDiscover(null, kb([[ID1, 1], [ID2, 2]])).reward === 12);
ok('★已领过的妖再出现不给第二份',
  (function () {
    const d = CODEX.bestiaryDiscover({ claimed: [ID1] }, kb([[ID1, 999]]));
    return d.reward === 0 && d.ids.length === 0;
  })());
ok('★混合场景只给没领过的那份',
  (function () {
    const d = CODEX.bestiaryDiscover({ claimed: [ID1, 'ghost'] }, kb([[ID1, 5], [ID2, 5]]));
    return d.reward === 6 && d.ids.length === 1 && d.ids[0] === ID2;
  })());
ok('★discover 不改传入的存档与 killsBy',
  (function () {
    const raw = { claimed: [] };
    const kills = kb([[ID1, 2]]);
    CODEX.bestiaryDiscover(raw, kills);
    return raw.claimed.length === 0 && kills[ID1] === 2;
  })());
ok('奖励只按种类数算，与击杀多少无关',
  CODEX.bestiaryDiscover(null, kb([[ID1, 1]])).reward ===
  CODEX.bestiaryDiscover(null, kb([[ID1, 9999]])).reward);
ok('★两个顺序的结算拿到同一份奖励（无随机、不看遍历顺序）',
  (function () {
    const a = CODEX.bestiaryDiscover(null, kb([[ID1, 1], [ID2, 1], [ID3, 1]]));
    const b = CODEX.bestiaryDiscover(null, kb([[ID3, 1], [ID2, 1], [ID1, 1]]));
    return a.reward === 18 && b.reward === 18 && a.ids.slice().sort().join() === b.ids.slice().sort().join();
  })());
ok('★字符串击杀数不算首见',
  CODEX.bestiaryDiscover(null, kb([[ID1, '5']])).reward === 0);
ok('★0 / 负数 / NaN / Infinity 击杀数都不算首见',
  CODEX.bestiaryDiscover(null, kb([[ID1, 0]])).reward === 0 &&
  CODEX.bestiaryDiscover(null, kb([[ID1, -7]])).reward === 0 &&
  CODEX.bestiaryDiscover(null, kb([[ID1, NaN]])).reward === 0 &&
  CODEX.bestiaryDiscover(null, kb([[ID1, Infinity]])).reward === 0);
ok('★不足一只的小数不算首见', CODEX.bestiaryDiscover(null, kb([[ID1, 0.9]])).reward === 0);
ok('超过一只的小数按一只算，不重复发', CODEX.bestiaryDiscover(null, kb([[ID1, 1.9]])).reward === 6);
ok('★未知妖物 id 给再多击杀也不发奖',
  CODEX.bestiaryDiscover(null, kb([['ghost', 100000], ['__proto__', 100000]])).reward === 0);
ok('★killsBy 是数组时没有已知 id，不发奖',
  CODEX.bestiaryDiscover(null, [3, 5, 7]).reward === 0);

// ---------- ② 单机结算链路 ----------
reset();
const s1 = run(kb([[ID1, 3], [ID2, 1]]));
const r1 = P.settle(s1, { day: D1 });
ok('两只在同局首见，回执正好 +12',
  r1.bestiary.reward === 12 && r1.bestiary.ids.length === 2 && r1.bestiary.done, r1.bestiary);
ok('★回执奖励与灵玉总数一致', r1.jade === base(s1) + 12, r1.jade + ' / ' + base(s1));
ok('余额与累计收入同步入账', P.meta.jade === base(s1) + 12 && P.meta.totalJade === base(s1) + 12,
  P.meta.jade + ' / ' + P.meta.totalJade);
ok('发放记录真的写进存档', P.meta.bestiary && P.meta.bestiary.claimed.length === 2,
  JSON.stringify(P.meta.bestiary));
ok('存档里也是同一份记录',
  (function () {
    const raw = JSON.parse(store['vs_meta']);
    return raw.bestiary && raw.bestiary.claimed.length === 2;
  })());
ok('局志只记这一局发了几只的钱', P.history()[0].bestiary === 12, P.history()[0].bestiary);

const s2 = run(kb([[ID1, 50], [ID2, 50]]));
const r2 = P.settle(s2, { day: D1 });
ok('★★同一种妖物再打多少只都不重发',
  r2.bestiary.reward === 0 && r2.bestiary.ids.length === 0, r2.bestiary);
ok('★重发时灵玉只按基础公式算', r2.jade === base(s2), r2.jade + ' / ' + base(s2));
ok('重复结算不改变已领名单',
  P.meta.bestiary.claimed.length === 2 && P.meta.bestiary.claimed.indexOf(ID1) >= 0);

const s3 = run(kb([[ID3, 1], ['ghost', 999]]));
const r3 = P.settle(s3, { day: D1 });
ok('新妖首见给奖、未知妖一分不给', r3.bestiary.reward === 6 && r3.bestiary.ids.length === 1,
  r3.bestiary);
ok('第三只妖写进名单，未知 id 不写',
  P.meta.bestiary.claimed.length === 3 && P.meta.bestiary.claimed.indexOf('ghost') < 0);
ok('★只给一份钱的回执与余额对得上',
  r3.jade === base(s3) + 6 && P.meta.jade === jadeOfStore());

reset();
const s4 = run(kb([[ID1, '5'], [ID2, 0], [ID3, -3]]));
const r4 = P.settle(s4, { day: D1 });
ok('★脏击杀数在真实结算里也不发奖',
  r4.bestiary.reward === 0 && r4.jade === base(s4), r4.bestiary);

reset();
const allIds = CODEX.MOB_LIST.map(function (m) { return m.id; });
const sAll = run(kb(allIds.map(function (id) { return [id, 1]; })));
const rAll = P.settle(sAll, { day: D1 });
ok('全图鉴一次收齐按 21 种发奖',
  rAll.bestiary.reward === allIds.length * 6 && rAll.bestiary.ids.length === allIds.length,
  rAll.bestiary.reward);
ok('★全收齐后再打一局一分不发',
  (function () {
    const again = P.settle(sAll, { day: D1 });
    return again.bestiary.reward === 0 && again.jade === base(sAll);
  })());

// ---------- ③ 联机与脏存档（钉「不该发生」） ----------
reset();
const on1 = run(kb([[ID1, 8], [ID2, 8]]));
const ro = P.settle(on1, { online: true, day: D1 });
ok('★★联机局数字全达标也一分不发', ro.jade === 0 && ro.bestiary.reward === 0, ro);
ok('★★联机局不写首见记录（不占名额）',
  P.meta.bestiary === null &&
  (function () { const raw = JSON.parse(store['vs_meta']); return raw.bestiary === null; })());
ok('★★联机图鉴已有击杀，首见面板仍是 0 种（面板只读发放记录）',
  P.codex.mobs[ID1] > 0 && P.bestiaryTrialState().done === 0 &&
  P.bestiaryTrialState().total === 21, P.bestiaryTrialState());
const so = run(kb([[ID1, 1]]));
const ro2 = P.settle(so, { day: D1 });
ok('★★联机先遇到过，回头单机第一次收掉仍给奖',
  ro2.bestiary.reward === 6 && ro2.bestiary.ids[0] === ID1, ro2.bestiary);
ok('联机局已经记进图鉴，但发奖账本只认单机',
  P.codex.mobs[ID1] > 0 && P.meta.bestiary.claimed.length === 1);

reset();
P.settle(run(kb([[ID1, 1]])), { day: D1 });
const claimedBefore = P.meta.bestiary.claimed.slice();
const ro3 = P.settle(run(kb([[ID2, 9], [ID3, 9]])), { online: true, day: D1 });
ok('★联机局不改变已发奖的名单',
  ro3.bestiary.reward === 0 &&
  JSON.stringify(P.meta.bestiary.claimed) === JSON.stringify(claimedBefore));

reset();
P.meta.bestiary = { claimed: ['ghost', ID1, ID1, 'toString', 7, null] };
const dirty = P.settle(run(kb([[ID1, 9], [ID2, 9]])), { day: D1 });
ok('★脏存档里的未知 id / 重复 id 不吞正常首见',
  dirty.bestiary.reward === 6 && dirty.bestiary.ids.length === 1 && dirty.bestiary.ids[0] === ID2,
  dirty.bestiary);
ok('清洗后名单只剩真实 id 且去重',
  JSON.stringify(P.meta.bestiary.claimed) === JSON.stringify([ID1, ID2]));

reset();
const noKb = P.settle(run(null), { day: D1 });
ok('没有 killsBy 的一局不发首见奖', noKb.bestiary.reward === 0 && noKb.jade === base(run(null)));

reset();
const arrKb = P.settle({ kills: 20, wave: 1, killsBy: [1, 2, 3] }, { day: D1 });
ok('★killsBy 结构不对也不发奖', arrKb.bestiary.reward === 0);

reset();
P.reset();
ok('清档后首见记录为空', P.meta.bestiary === null && P.bestiaryTrialState().done === 0);
ok('清档后本地存档整份移除（不存在旧首见记录）',
  store['vs_meta'] === undefined && store['vs_codex'] === undefined);

// ---------- ④ 状态面板读的是发放记录 ----------
reset();
const st0 = P.bestiaryTrialState();
ok('空档状态：0 / 21 种，每种 6 灵玉',
  st0.done === 0 && st0.total === 21 && st0.remain === 21 && st0.per === 6 && st0.reward === 0, st0);
P.settle(run(kb([[ID1, 1], [ID2, 1]])), { day: D1 });
const st2 = P.bestiaryTrialState();
ok('已领两只后状态面板同步',
  st2.done === 2 && st2.remain === 19 && st2.reward === 12 && st2.claimed.length === 2, st2);
ok('状态是纯对象，不是 Vue 代理',
  JSON.stringify(JSON.parse(JSON.stringify(st2))) === JSON.stringify(st2));
ok('★改面板里的 claimed 不污染真实发放记录与后续发奖',
  (function () {
    st2.claimed.length = 0;
    const r = P.settle(run(kb([[ID3, 1]])), { day: D1 });
    return r.bestiary.reward === 6 && P.meta.bestiary.claimed.length === 3;
  })());
ok('状态数与回执数同源',
  P.bestiaryTrialState().done === P.meta.bestiary.claimed.length);

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
