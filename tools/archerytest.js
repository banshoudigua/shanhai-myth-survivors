// tools/archerytest.js —— 后羿射日（第 118 轮 · 大厅小游戏）的纯逻辑回归
//
// 守什么：
//   ① 分数只认有限非负整数、封顶 9999 —— 手改 NaN / 负数 / 超大值刷不出奖
//   ② 三档按「今日最高分」发，每档当天只发一次，一次跨档把够得着的档补齐
//   ③ ★跨天整份重置：昨天的 claimed / best 不能白拿今天的灵玉
//   ④ ★联机一分不发也不写档；没跨档但刷新最高分仍记录
//   ⑤ 账本洗掉脏档号（原型键 / 越界 / 非整数 / 重复）与脏日期
//
// 为什么能在 Node 里跑：规则在 shared/codex.js（UMD），读写在 progress.js
// 的 IIFE 里只依赖 window + localStorage —— 这里用假 localStorage 顶上，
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
const P = global.window.VS_PROGRESS;

function dayShift(day, n) {
  const p = day.split('-');
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n));
  return d.toISOString().slice(0, 10);
}

const D1 = '2026-12-12';
const D2 = dayShift(D1, 1);
const G = CODEX.ARCHERY.tierGoals;
const J = CODEX.ARCHERY.tierJade;

function reset() {
  P.reset();
  P.meta.archery = null;
}

console.log('=== 后羿射日（道具规则） ===');

// ---------- 一、常量表 ----------
ok('一局时长为 30 秒', CODEX.ARCHERY.roundSec === 30, CODEX.ARCHERY.roundSec);
ok('三档门槛严格递增', G[0] < G[1] && G[1] < G[2], G);
ok('三档灵玉严格递增', J[0] < J[1] && J[2] > J[1], J);
ok('门槛与奖励等长', G.length === J.length && G.length === 3);
ok('金乌基础分 10 / 火冠 25', CODEX.ARCHERY.hitScore === 10 && CODEX.ARCHERY.perfectScore === 25);
ok('分数上限 9999 且高于最高档', CODEX.ARCHERY.scoreCap > G[2]);

// ---------- 二、分数去脏与封顶 ----------
ok('正常整数分原样', CODEX.archeryClampScore(123) === 123);
ok('小数向下取整', CODEX.archeryClampScore(59.9) === 59);
ok('负数当 0', CODEX.archeryClampScore(-5) === 0);
ok('NaN 当 0', CODEX.archeryClampScore(NaN) === 0);
ok('Infinity 当脏值归零（同 NaN 口径）', CODEX.archeryClampScore(Infinity) === 0);
ok('超大整数封顶', CODEX.archeryClampScore(999999) === CODEX.ARCHERY.scoreCap);
ok('字符串分数不算（防手改）', CODEX.archeryClampScore('200') === 0);
ok('null / undefined 当 0', CODEX.archeryClampScore(null) === 0 && CODEX.archeryClampScore(undefined) === 0);

// ---------- 三、达标判据 ----------
ok('刚到门槛算达标', CODEX.archeryTierMet(0, G[0]) === true);
ok('差 1 分不算', CODEX.archeryTierMet(0, G[0] - 1) === false);
ok('高档在低分下不达标', CODEX.archeryTierMet(2, G[1]) === false);
ok('高分三档都达标', CODEX.archeryTierMet(0, G[2]) && CODEX.archeryTierMet(1, G[2]) && CODEX.archeryTierMet(2, G[2]));
ok('字符串分数喂达标也不算', CODEX.archeryTierMet(0, String(G[2])) === false);
ok('越界档号不算', CODEX.archeryTierMet(3, G[2]) === false && CODEX.archeryTierMet(-1, G[2]) === false);
ok('小数档号不算', CODEX.archeryTierMet(0.5, G[2]) === false);

// ---------- 四、账本清洗 ----------
ok('脏日期整份洗空', CODEX.archeryNormalize({ best: 500, claimed: [0, 1, 2] }, 'not-a-day').best === 0);
ok('合法空账本带当天日期', CODEX.archeryNormalize(null, D1).day === D1);
ok('跨天账本不沿用昨天的最高分', CODEX.archeryNormalize({ day: D1, best: 500, claimed: [0] }, D2).best === 0);
ok('跨天账本不沿用昨天的已领档', CODEX.archeryNormalize({ day: D1, best: 500, claimed: [0] }, D2).claimed.length === 0);
const dirty = CODEX.archeryNormalize({ day: D1, best: 300, claimed: [0, 0, 3, -1, '1', '__proto__', 2] }, D1);
ok('原型键 / 越界 / 非整数档号全洗掉', dirty.claimed.join(',') === '0,2', dirty.claimed);
ok('重复档号去重', dirty.claimed.length === 2);

// ---------- 五、发奖：不该发生的事 ----------
reset();
let r = CODEX.archeryAward(null, D1, G[0] - 1);
ok('★差一分不发奖', r.reward === 0 && r.gained.length === 0);
ok('★没达标不写最高分', r.state.best === G[0] - 1 && r.newBest === true);
reset();
r = CODEX.archeryAward(null, D1, G[2]);
ok('★一次打到最高档，三档奖励全给', r.reward === J[0] + J[1] + J[2], r.reward);
ok('★三档一次性标记已领', r.state.claimed.length === 3 && r.gained.length === 3);
ok('结算不改传入对象', (function () { const raw = { day: D1, best: 0, claimed: [] }; CODEX.archeryAward(raw, D1, G[2]); return raw.claimed.length === 0 && raw.best === 0; })());
r = CODEX.archeryAward(r.state, D1, G[2]);
ok('★★同一天再打满分不重复发奖', r.reward === 0 && r.gained.length === 0);
r = CODEX.archeryAward(r.state, D1, 50);
ok('★今天打得更差不白拿旧档奖励', r.reward === 0);
ok('★打得更差不覆盖今日最高分', r.best === G[2] && r.newBest === false);
const crossDay = CODEX.archeryAward({ day: D1, best: G[2], claimed: [0, 1, 2] }, D2, G[0]);
ok('★★跨天重打第一档重新发奖', crossDay.reward === J[0] && crossDay.gained.length === 1);
ok('跨天后不继承旧已领档', crossDay.state.claimed.join(',') === '0');
r = CODEX.archeryAward(null, 'bad-day', 9999);
ok('★脏日期不发奖也不记分', r.reward === 0 && r.best === 0 && r.state.day === '');
r = CODEX.archeryAward(null, D1, NaN);
ok('★NaN 分数不发奖', r.reward === 0);
r = CODEX.archeryAward(null, D1, 999999);
ok('★超大数按封顶分给最高档，不额外多发', r.reward === J[0] + J[1] + J[2]);

console.log('=== 后羿射日（存档接口） ===');

// ---------- 六、progress 接口 ----------
reset();
let st = P.archeryTrialState(D1);
ok('初始今日最高分为 0', st.best === 0);
ok('初始三档都没领', st.claimedCount === 0 && st.tiers.length === 3);
ok('面板读到的门槛与规则同源', st.tiers[2].need === G[2] && st.tiers[2].reward === J[2]);
const before = P.meta.jade;
let a = P.awardArchery(G[0], { day: D1 });
ok('打满第一档发 15 灵玉', a.reward === J[0]);
ok('灵玉入账', P.meta.jade === before + J[0]);
ok('写入当日账本', P.meta.archery && P.meta.archery.day === D1);
ok('刷新页读回已领档', P.archeryTrialState(D1).claimedCount === 1);
const jade2 = P.meta.jade;
a = P.awardArchery(G[0], { day: D1 });
ok('★★同档当天第二次不发奖', a.reward === 0 && P.meta.jade === jade2);
a = P.awardArchery(G[1], { day: D1 });
ok('补到第二档只发第二档的差额', a.reward === J[1] && a.gained.join(',') === '1');
a = P.awardArchery(G[0] - 1, { day: D1 });
ok('更低分不刷新最高分', a.newBest === false && P.meta.archery.best === G[1]);

// 未跨档但刷新最高分：仍记录。当前 best=G[1](120)、前两档已领，
// 用 121 分（高于当前最高、但够不到第三档 G[2]）刷新最高分。
a = P.awardArchery(G[1] + 1, { day: D1 });
ok('没跨档的更高分也记为今日最高', a.newBest === true && P.meta.archery.best === G[1] + 1);
ok('没跨档不发灵玉', a.reward === 0);

// 联机不参与
reset();
const jade3 = P.meta.jade;
a = P.awardArchery(G[2], { day: D1, online: true });
ok('★★联机打满分一分不发', a.reward === 0 && P.meta.jade === jade3);
ok('★联机不写档', P.meta.archery === null);

// 跨天
a = P.awardArchery(G[2], { day: D1 });
ok('跨天前先打满三档', a.reward === J[0] + J[1] + J[2]);
a = P.awardArchery(G[0], { day: D2 });
ok('★跨天重新能领第一档', a.reward === J[0]);
ok('跨天最高分从头算', P.meta.archery.best === G[0]);

// 存档清洗回读
reset();
P.meta.archery = { day: D1, best: 99999, claimed: [0, 9, '__proto__', 1] };
P.saveMeta();
// 重新加载 progress 让 normMeta 走一遍
delete require.cache[require.resolve('../public/js/progress.js')];
require('../public/js/progress.js');
const P2 = global.window.VS_PROGRESS;
ok('★重载后超大最高分被清洗封顶', P2.meta.archery.best === CODEX.ARCHERY.scoreCap, P2.meta.archery.best);
ok('★重载后脏档号洗掉只剩合法档', P2.meta.archery.claimed.join(',') === '0,1', P2.meta.archery.claimed);

// ---------- 七、规则层零随机的静态守护 ----------
const fs = require('node:fs');
const path = require('node:path');
const codexSrc = fs.readFileSync(path.join(__dirname, '..', 'shared', 'codex.js'), 'utf8');
const awardBody = codexSrc.slice(codexSrc.indexOf('function archeryAward'), codexSrc.indexOf('return {', codexSrc.indexOf('function archeryAward')));
ok('★发奖函数不碰随机数', awardBody.indexOf('Math.random') < 0 && awardBody.indexOf('nextRand') < 0);
ok('发奖函数不改传入对象（无 state.day= 写入 raw）', awardBody.indexOf('raw.claimed.push') < 0 && awardBody.indexOf('raw.best =') < 0);

// ---------- 八、入口与页面的静态守护（页面能打开但没人能找到 = 等于没做）----------
const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const routerSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'api', 'router.js'), 'utf8');
const archeryHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'archery.html'), 'utf8');
const archeryJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'archery.js'), 'utf8');
ok('★大厅顶栏有射日入口且指向 /archery', indexSrc.indexOf('href="/archery"') >= 0 && indexSrc.indexOf('射日</a>') >= 0);
ok('★服务端有 /archery 路由别名（防刷新 404）', routerSrc.indexOf("'/archery': '/archery.html'") >= 0);
ok('★页面带 v-cloak（防未渲染先显示）', archeryHtml.indexOf('id="app" v-cloak') >= 0);
ok('★页面按依赖顺序引入 codex/progress/archery',
  archeryHtml.indexOf('/shared/codex.js') < archeryHtml.indexOf('/js/progress.js') &&
  archeryHtml.indexOf('/js/progress.js') < archeryHtml.indexOf('/js/archery.js'));
ok('★页面发奖走 VS_PROGRESS 不自行加灵玉',
  archeryJs.indexOf('P.awardArchery') >= 0 && archeryJs.indexOf('meta.jade +=') < 0);
ok('★金乌几何绘制非紫色（琥珀金）', archeryJs.indexOf("'#dfa426'") >= 0 && archeryJs.indexOf("'#f4c455'") >= 0);
ok('★返回大厅走 history API', archeryJs.indexOf('history.back()') >= 0 && archeryJs.indexOf('history.replace') < 0 && archeryJs.indexOf('location.replace') >= 0);

console.log('\nPASS = ' + pass + '   FAIL = ' + fail);
process.exit(fail ? 1 : 0);
