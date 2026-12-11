// tools/bondtest.js —— 同袍诀（产品第 115 轮）无头自检
//
// 同袍诀是第一个只在多人世界存在的局内互助机制：两个活人挨得够近，
// 残血的一方慢慢回血。它必须走 step() 入口验，不能直接调内部 tickBond ——
// 那样验不到「帧内位置 / 闸门 / 统计旁路」是否真的接上。
//
// 重点钉「不该发生的事」：
//   · 单机不触发、剧情关不触发、倒下的人不算同袍、距离差 1 像素也不算；
//   · 互助回血不许喂养元诀的统计入口（stats.healed / 事件计数）；
//   · 零随机（rngState 不变）、不推事件（不刷屏）、不超过血量上限；
//   · 渲染层只读已有快照字段，羁绊线用琥珀金而不是紫色。
//
// 用法：node tools/bondtest.js

const C = require('../shared/const.js');
const SIM = require('../shared/sim.js');
const FS = require('fs');
const PATH = require('path');

let pass = 0;
let fail = 0;

function ok(name, extra) {
  pass += 1;
  console.log('  PASS  ' + name + (extra ? '  (' + extra + ')' : ''));
}
function bad(name, detail) {
  fail += 1;
  console.log('  FAIL  ' + name + '  ->  ' + detail);
}
function expect(name, cond, detail) {
  if (cond) ok(name);
  else bad(name, detail || '断言不成立');
}
function near(a, b, eps) {
  return Math.abs(a - b) <= (eps === undefined ? 1e-6 : eps);
}

const ROSTER = ['hunter', 'nun', 'scholar', 'blacksmith'];

// 造一个「什么都不会发生」的多人世界：排期推远、武器清空、怪与掉落清空。
// ★只关掉干扰，不改同袍诀本身；所有验证都走 SIM.step()。
function quietWorld(n, opts) {
  opts = opts || {};
  const players = [];
  for (let i = 0; i < n; i++) {
    players.push({
      charId: ROSTER[i % ROSTER.length],
      connId: 'conn-bond-' + i,
      name: '同伴' + i,
      isGuest: false,
      slot: i
    });
  }
  const w = SIM.createWorld({
    players: players,
    selfSlot: 0,
    seed: opts.seed === undefined ? 20261209 : opts.seed,
    spawnRadius: 700,
    pauseAllOnLevelUp: false,
    modId: opts.modId || 'vanilla',
    stageId: opts.stageId || undefined
  });
  // 各种 xxxNextTick 一律推远：不靠硬编码清单，世界自己长出新排期也拦得住
  const keys = Object.keys(w);
  for (let i = 0; i < keys.length; i++) {
    if (/NextTick$/.test(keys[i])) w[keys[i]] = 1e9;
  }
  w.nextWaveTick = 1e9;
  for (let i = 0; i < w.players.length; i++) {
    const p = w.players[i];
    p.weapons.length = 0;
    p.combos.length = 0;
    p.passives.length = 0;
    p.attrs.regen = 0;
    p.attrs.crit = 0;
    p.expNext = 1e9;
    p.hp = p.maxHp;
  }
  w.mobs.length = 0;
  w.pickups.length = 0;
  w.projectiles.length = 0;
  w.effects.length = 0;
  w.events.length = 0;
  SIM.setSelf(w, w.players[0]);
  return w;
}

function still(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ mx: 0, my: 0 });
  return out;
}
function advance(w, ticks) {
  const input = still(w.players.length);
  for (let i = 0; i < ticks; i++) SIM.step(w, input);
}
function put(w, i, x, y) {
  const p = w.players[i];
  p.x = x; p.y = y; p.px = x; p.py = y;
}
function expectedHeal(ticks) {
  return C.BOND.healPerSec * C.DT * ticks;
}

console.log('[产品第 115 轮] 同袍诀：联机近身互助回血');
console.log('------------------------------------------');

// ---------- 1. 表与口径 ----------
console.log('[1] 参数表');
expect('BOND 表存在', !!C.BOND, JSON.stringify(C.BOND));
expect('互助半径肉眼可辨（>60px）', C.BOND.radius > 60, 'radius=' + C.BOND.radius);
expect('互助半径不至于覆盖全图（<300px）', C.BOND.radius < 300, 'radius=' + C.BOND.radius);
expect('回血速度为正', C.BOND.healPerSec > 0, 'healPerSec=' + C.BOND.healPerSec);
expect('★互助回血弱于苔藓护符满级（不替代被动）',
  C.BOND.healPerSec < 2.5, 'healPerSec=' + C.BOND.healPerSec);
expect('羁绊线用琥珀金而不是紫/紫蓝',
  C.BOND.color === '#f2c14e', 'color=' + C.BOND.color);

// ---------- 2. 谁不该触发 ----------
console.log('[2] 不该触发的场合');
const solo = quietWorld(1);
solo.player.hp = 50;
put(solo, 0, 300, 300);
advance(solo, 40);
expect('★单人世界残血站着也不回血', solo.player.hp === 50, 'hp=' + solo.player.hp);

const story = quietWorld(2, { modId: 'myth', stageId: 'ch1' });
expect('剧情关确实挂上了 storyStage', !!story.storyStage, 'modId=' + story.modId);
put(story, 0, 300, 300);
put(story, 1, 320, 300);
story.players[0].hp = 40;
advance(story, 40);
expect('★★剧情《补天纪》里同袍诀一分血都不回', story.players[0].hp === 40,
  'hp=' + story.players[0].hp);

const far = quietWorld(2);
put(far, 0, 200, 200);
put(far, 1, 200 + C.BOND.radius + 1, 200);
far.players[0].hp = 40;
advance(far, 20);
expect('★距离刚好超出半径 1 像素就不回血', far.players[0].hp === 40,
  'hp=' + far.players[0].hp);

const deadAlly = quietWorld(2);
put(deadAlly, 0, 200, 200);
put(deadAlly, 1, 210, 200);
deadAlly.players[0].hp = 40;
deadAlly.players[1].alive = false;
advance(deadAlly, 20);
expect('★倒下的队友不算同袍', deadAlly.players[0].hp === 40,
  'hp=' + deadAlly.players[0].hp);

const deadSelf = quietWorld(2);
put(deadSelf, 0, 200, 200);
put(deadSelf, 1, 210, 200);
deadSelf.players[0].hp = 40;
deadSelf.players[0].alive = false;
advance(deadSelf, 20);
expect('★倒下的人自己也收不到互助回血', deadSelf.players[0].hp === 40,
  'hp=' + deadSelf.players[0].hp);

// ---------- 3. 真触发时精确回血 ----------
console.log('[3] 触发时按帧精确回血');
const nearW = quietWorld(2);
put(nearW, 0, 200, 200);
put(nearW, 1, 200 + C.BOND.radius - 5, 200);
nearW.players[0].hp = 40;
const rngBefore = nearW.rngState;
const healedBefore = nearW.players[0].stats.healed;
advance(nearW, 20);
expect('半径内残血的人按 1.6/s 回血',
  near(nearW.players[0].hp, 40 + expectedHeal(20)), 'hp=' + nearW.players[0].hp);
expect('★不消耗随机数（rngState 不变）', nearW.rngState === rngBefore,
  rngBefore + ' -> ' + nearW.rngState);
expect('★不写 stats.healed（不冒充养元诀回血）',
  nearW.players[0].stats.healed === healedBefore,
  healedBefore + ' -> ' + nearW.players[0].stats.healed);
expect('★不推事件刷屏', nearW.events.length === 0, 'events=' + nearW.events.length);

const edge = quietWorld(2);
put(edge, 0, 200, 200);
put(edge, 1, 200 + C.BOND.radius, 200);  // 圆边上：算近身
edge.players[0].hp = 40;
advance(edge, 10);
expect('半径边界上仍然算同袍', near(edge.players[0].hp, 40 + expectedHeal(10)),
  'hp=' + edge.players[0].hp);

const full = quietWorld(2);
put(full, 0, 200, 200);
put(full, 1, 210, 200);
full.players[0].hp = full.players[0].maxHp;
advance(full, 40);
expect('★满血站一起不会溢出', full.players[0].hp === full.players[0].maxHp,
  'hp=' + full.players[0].hp);

const cap = quietWorld(2);
put(cap, 0, 200, 200);
put(cap, 1, 210, 200);
cap.players[0].hp = cap.players[0].maxHp - 0.01;
advance(cap, 40);
expect('★接近满血时只补到上限，不多给一分', cap.players[0].hp === cap.players[0].maxHp,
  'hp=' + cap.players[0].hp);

const both = quietWorld(3);
put(both, 0, 200, 200);
put(both, 1, 260, 200);
put(both, 2, 900, 900);   // 远处第三人：既不该帮别人，也不该被帮
both.players[0].hp = 30;
both.players[1].hp = 50;
both.players[2].hp = 60;
advance(both, 20);
expect('两个残血队友互相回血',
  near(both.players[0].hp, 30 + expectedHeal(20)) &&
  near(both.players[1].hp, 50 + expectedHeal(20)),
  both.players[0].hp + '/' + both.players[1].hp);
expect('★第三人离得远，一分血也不回', both.players[2].hp === 60,
  'hp=' + both.players[2].hp);

const levelup = quietWorld(2);
put(levelup, 0, 200, 200);
put(levelup, 1, 210, 200);
levelup.players[0].hp = 40;
levelup.players[1].state = 'levelup';  // 联机世界停不下来，同伴选升级时仍算在场
advance(levelup, 20);
expect('同伴正在选升级面板时仍然算同袍',
  near(levelup.players[0].hp, 40 + expectedHeal(20)),
  'hp=' + levelup.players[0].hp);

// ★钉住「移动后现算距离」的调用顺序：上一帧还挨着、这一帧走开就不该回血。
// 若把 tickBond 挪到 movePlayer 之前，这一步会白回一帧，玩家能感知到却说不清。
const stepping = quietWorld(2);
put(stepping, 0, 200, 200);
put(stepping, 1, 200 + C.BOND.radius - 3, 200);   // 只留 3px，一帧走 6px 必定拉开
stepping.players[0].hp = 40;
const steppingHp = stepping.players[0].hp;
const moveInput = still(2);
moveInput[1] = { mx: 1, my: 0 };
SIM.step(stepping, moveInput);
expect('确实走出了半径（先证明这一帧有资格不回血）',
  Math.abs(stepping.players[1].x - stepping.players[0].x) > C.BOND.radius,
  'gap=' + Math.abs(stepping.players[1].x - stepping.players[0].x));
expect('★★按走完这一帧后的位置判同袍（拉开就断）',
  stepping.players[0].hp === steppingHp,
  steppingHp + ' -> ' + stepping.players[0].hp);

// ---------- 4. 确定性与可复现 ----------
console.log('[4] 确定性与表现层契约');
function snapshotHp(n, ticks) {
  const w = quietWorld(n);
  put(w, 0, 200, 200);
  put(w, 1, 230, 200);
  if (n > 2) put(w, 2, 230, 240);
  w.players[0].hp = 40;
  advance(w, ticks);
  return w.players[0].hp;
}
const h1 = snapshotHp(2, 37);
const h2 = snapshotHp(2, 37);
expect('同种子同位置两次结果逐位一致', h1 === h2, h1 + ' vs ' + h2);

const threeA = quietWorld(3);
put(threeA, 0, 200, 200);
put(threeA, 1, 230, 200);
put(threeA, 2, 260, 200);
threeA.players[0].hp = 40;
advance(threeA, 20);
expect('三个挨在一起也只按「有没有同伴」算，不按人数叠加',
  near(threeA.players[0].hp, 40 + expectedHeal(20)),
  'hp=' + threeA.players[0].hp);

const renderSrc = FS.readFileSync(PATH.join(__dirname, '..', 'public', 'js', 'render.js'), 'utf8');
const fnAt = renderSrc.indexOf('function drawBondLinks');
// ★按「整行就是调用」来找，不能用 indexOf 子串 —— 首版把注释掉的调用也算命中，
//   反向验证里删掉调用却照样全绿。判据修这里，不放宽实现。
const callMatch = /^(\s*)drawBondLinks\(w, alpha\);\s*$/m.exec(renderSrc);
const mateMatch = /^(\s*)drawTeammates\(w, alpha\);\s*$/m.exec(renderSrc);
const callAt = callMatch ? callMatch.index : -1;
const mateAt = mateMatch ? mateMatch.index : -1;
expect('渲染层有羁绊线函数', fnAt >= 0, 'at=' + fnAt);
expect('★羁绊线真的被主绘制调用（不是被注释掉）', callAt >= 0, 'at=' + callAt);
expect('★羁绊线画在角色之前，不会糊住角色', mateAt > callAt,
  callAt + ' < ' + mateAt);
const bondFn = fnAt >= 0 ? renderSrc.slice(fnAt, renderSrc.indexOf('function drawTeammates', fnAt)) : '';
expect('渲染层与 sim 共用同一张 BOND 表', bondFn.indexOf('C.BOND') >= 0);
expect('渲染层只读已有快照字段（位置 + 血量 + alive）',
  bondFn.indexOf('.alive') >= 0 && bondFn.indexOf('.maxHp') >= 0 &&
  bondFn.indexOf('.hp') >= 0 && bondFn.indexOf('.x') >= 0);
expect('★渲染层不出现紫色/紫蓝',
  bondFn.indexOf('purple') < 0 && bondFn.indexOf('#8a') < 0 && bondFn.indexOf('#9b') < 0);
expect('★★羁绊线明确使用琥珀金 rgba(242,193,78)',
  bondFn.indexOf('rgba(242,193,78,') >= 0);
expect('羁绊线带「同袍 +」可见飘字', bondFn.indexOf('同袍 +') >= 0);

const constSrc = FS.readFileSync(PATH.join(__dirname, '..', 'shared', 'const.js'), 'utf8');
expect('★BOND 只定义一次（防两处表不一致）',
  (constSrc.match(/const BOND = \{/g) || []).length === 1);
expect('BOND 已挂到对外导出表', /CHALLENGER, BOND, SHRINES/.test(constSrc));
const simSrc = FS.readFileSync(PATH.join(__dirname, '..', 'shared', 'sim.js'), 'utf8');
expect('★sim 只在 step 里调一次 tickBond',
  (simSrc.match(/tickBond\(w, dt\);/g) || []).length === 1);
const simBondAt = simSrc.indexOf('function tickBond');
const simBondFn = simBondAt >= 0
  ? simSrc.slice(simBondAt, simSrc.indexOf('\n  }', simBondAt)) : '';
expect('★★tickBond 函数体不碰养元统计入口与随机流',
  simBondFn.indexOf('onMendHeal') < 0 && simBondFn.indexOf('healPlayer') < 0 &&
  simBondFn.indexOf('nextRand') < 0, 'len=' + simBondFn.length);
expect('★sim 里没有把互助回血记进 stats.healed',
  simSrc.indexOf('stats.healed += gain') < 0 && simSrc.indexOf('healPlayer(w, gain)') < 0);

console.log('------------------------------------------');
console.log('同袍诀：' + pass + ' PASS / ' + fail + ' FAIL');
if (fail) process.exitCode = 1;
