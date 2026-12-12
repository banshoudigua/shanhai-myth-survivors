// tools/aidtest.js —— 扶危诀 AID（产品第 120 轮）无头自检
//
// 扶危诀是第三个只在联机世界生效的协作机制：活着的队友站进阵亡者救援半径内，
// 复活倒计时按倍速走。必须走 SIM.step() 验 —— 直接调 aidSpeedFor 验不到
// 「倒计时乘区真的接进了 step 第 6.5 段」这条调用链。
//
// 重点钉「不该发生的事」：
//   · 单机（不开复活）根本不复活；单人世界 / 队友在半径外 / 队友也倒着 → 一律 1 倍速；
//   · 只改倒计时速度：revivePlayer 本体（位置不动 / 半血 / 无敌 / 事件）一行不动；
//   · 两个救援者不叠加；走开当帧恢复 1 倍速；零随机、不推杂事件；
//   · 渲染层只读快照已有字段、用互助金而不是紫色、画在 drawSiege 之后 drawMobs 之前。
//
// 用法：node tools/aidtest.js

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
  return Math.abs(a - b) <= (eps === undefined ? 1e-9 : eps);
}

const ROSTER = ['hunter', 'nun', 'scholar', 'blacksmith'];
const DT = C.DT || 1 / C.TICK_HZ;

// 造一个「什么都不会发生」的多人世界：排期推远、武器清空、怪与掉落清空。
// opts.online = true 时开 reviveOnDeath（联机才开，见 server/game/match.js）。
// ★只关掉干扰，不改扶危规则本身；所有验证都走 SIM.step()。
function quietWorld(n, opts) {
  opts = opts || {};
  const players = [];
  for (let i = 0; i < n; i++) {
    players.push({
      charId: ROSTER[i % ROSTER.length],
      connId: 'conn-aid-' + i,
      name: '同伴' + i,
      isGuest: false,
      slot: i
    });
  }
  const w = SIM.createWorld({
    players: players,
    selfSlot: 0,
    seed: opts.seed === undefined ? 20261212 : opts.seed,
    spawnRadius: 700,
    pauseAllOnLevelUp: false,
    modId: 'vanilla',
    reviveOnDeath: !!opts.online
  });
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
// 按阵亡代码的同款字段把一个人放倒（hp 清零 / alive=false / 起倒计时），
// ★reviveLeft 的初值必须照抄真实死亡代码：不开复活的局就是 0（永远不自动站起）。
// 之后的所有推进都走真实 step：遗物清扫、倒计时、复活全走原路径。
function killAt(w, i, x, y) {
  const p = w.players[i];
  put(w, i, x, y);
  p.hp = 0;
  p.alive = false;
  p.state = 'dead';
  p.deaths = (p.deaths || 0) + 1;
  p.reviveLeft = w.reviveOnDeath ? C.PLAYER.reviveSec : 0;
  return p;
}

console.log('[产品第 120 轮] 扶危诀 AID：联机队友救援加速复活');
console.log('------------------------------------------');

// ---------- 1. 参数表与跨层契约 ----------
console.log('[1] 参数表与跨层契约');
expect('AID 表存在', !!C.AID, JSON.stringify(C.AID));
expect('救援半径肉眼可辨（>60px）', C.AID.radius > 60, 'radius=' + C.AID.radius);
expect('救援半径不至于覆盖全图（<300px）', C.AID.radius < 300, 'radius=' + C.AID.radius);
expect('倍速真在加速（>1）且不至于白送（<=3）',
  C.AID.speedMul > 1 && C.AID.speedMul <= 3, 'speedMul=' + C.AID.speedMul);
expect('救援环用互助金而不是紫/紫蓝', C.AID.color === '#f2c14e', 'color=' + C.AID.color);
// 复活本体契约一行不许动：5 秒 / 半血 / 无敌窗口
expect('复活等待仍是 5 秒', C.PLAYER.reviveSec === 5, 'reviveSec=' + C.PLAYER.reviveSec);
expect('复活仍只回一半血', C.PLAYER.reviveHpRatio === 0.5, 'ratio=' + C.PLAYER.reviveHpRatio);
expect('复活仍有无敌窗口', C.PLAYER.reviveInvulnSec > 0, 'invuln=' + C.PLAYER.reviveInvulnSec);

const constSrc = FS.readFileSync(PATH.join(__dirname, '../shared/const.js'), 'utf8');
const simSrc = FS.readFileSync(PATH.join(__dirname, '../shared/sim.js'), 'utf8');
const renderSrc = FS.readFileSync(PATH.join(__dirname, '../public/js/render.js'), 'utf8');
const pkg = JSON.parse(FS.readFileSync(PATH.join(__dirname, '../package.json'), 'utf8'));

expect('★AID 只定义一次（防两端表不一致）',
  (constSrc.match(/const AID = \{/g) || []).length === 1);
expect('AID 已挂到对外导出表', /\n\s*AID,/.test(constSrc));
// 零快照 / 协议改动的证据：reviveLeft 的快照广播保持原样（界面的「N 秒后复活」靠它）
expect('reviveLeft 快照广播仍在（零新增快照字段）',
  simSrc.indexOf('reviveLeft: p.alive ? 0 :') >= 0);
expect('package.json 已登记 aidtest', !!pkg.scripts.aidtest, pkg.scripts.aidtest || '缺');

// ---------- 2. 不该加速 ----------
console.log('[2] 不该加速的场景（全部走真实 step）');
{
  const w = quietWorld(2, { online: true });
  killAt(w, 0, 300, 200);
  put(w, 1, 300 + C.AID.radius + 1, 200);   // 队友差 1px 就是不够格
  advance(w, 20);                            // 1 秒
  expect('队友在半径外 → 1 倍速（1 秒后剩 4.0）',
    near(w.players[0].reviveLeft, 4.0), 'left=' + w.players[0].reviveLeft);
}
{
  const w = quietWorld(2, { online: true });
  killAt(w, 0, 300, 200);
  killAt(w, 1, 320, 200);                    // 队友也倒着，扶不了人
  advance(w, 20);
  expect('队友也阵亡 → 1 倍速',
    near(w.players[0].reviveLeft, 4.0), 'left=' + w.players[0].reviveLeft);
}
{
  const w = quietWorld(1, { online: true });
  killAt(w, 0, 300, 200);
  advance(w, 20);
  expect('单人世界没人可救 → 1 倍速',
    near(w.players[0].reviveLeft, 4.0), 'left=' + w.players[0].reviveLeft);
}
{
  const w = quietWorld(2);                   // 不开复活（单机默认）
  killAt(w, 0, 300, 200);
  advance(w, Math.round(C.PLAYER.reviveSec / DT) + 5);
  expect('★单机不开复活 → 永远不自动站起来',
    !w.players[0].alive && w.players[0].reviveLeft === 0,
    'alive=' + w.players[0].alive + ' left=' + w.players[0].reviveLeft);
}

// ---------- 3. 真加速与边界 ----------
console.log('[3] 真加速、边界与中途变化');
{
  const w = quietWorld(2, { online: true });
  killAt(w, 0, 300, 200);
  put(w, 1, 300 + C.AID.radius, 200);        // 圆边上仍然算够格（含等号）
  advance(w, 10);                            // 0.5 秒
  expect('边界上（恰好 130px）也加速：0.5 秒后剩 3.9',
    near(w.players[0].reviveLeft, 5 - 10 * DT * C.AID.speedMul),
    'left=' + w.players[0].reviveLeft);
}
{
  const w = quietWorld(3, { online: true });
  killAt(w, 0, 300, 200);
  put(w, 1, 300 + 100, 200);
  put(w, 2, 300 - 100, 200);                 // 两个救援者同时够格
  advance(w, 10);
  expect('两个救援者不叠加（仍是 2.2 倍速）',
    near(w.players[0].reviveLeft, 5 - 10 * DT * C.AID.speedMul),
    'left=' + w.players[0].reviveLeft);
}
{
  const w = quietWorld(2, { online: true });
  killAt(w, 0, 300, 200);
  put(w, 1, 300 + 100, 200);
  advance(w, 10);                            // 先被加速
  put(w, 1, 300 + C.AID.radius + 40, 200);   // 队友走开
  advance(w, 10);                            // 这 0.5 秒必须回到 1 倍速
  expect('走开当段恢复 1 倍速（3.9 - 0.5 = 3.4）',
    near(w.players[0].reviveLeft, 3.4, 1e-6), 'left=' + w.players[0].reviveLeft);
}

// ---------- 4. 复活本体行为不变 + 复活更快 ----------
console.log('[4] 复活本体不变、确实更快');
{
  const w = quietWorld(2, { online: true });
  killAt(w, 0, 300, 200);
  put(w, 1, 300 + 100, 200);
  const deadX = w.players[0].x;
  const deadY = w.players[0].y;
  let ticks = 0;
  while (!w.players[0].alive && ticks < 300) { SIM.step(w, still(2)); ticks++; }
  const p = w.players[0];
  expect('扶起后真的活着', p.alive === true, 'alive=' + p.alive);
  expect('复活位置不动（队友知道该去哪儿接应）',
    p.x === deadX && p.y === deadY, 'pos=' + p.x + ',' + p.y);
  expect('复活仍只回一半血',
    p.hp === Math.max(1, Math.round(p.maxHp * C.PLAYER.reviveHpRatio)), 'hp=' + p.hp);
  expect('复活仍有无敌窗口', p.invuln > 0, 'invuln=' + p.invuln);
  expect('复活事件仍照常推一条', w.events.some(function (e) { return e.type === 'revive'; }));
  expect('扶危下 50 ticks 内就站起来了（5 秒不用等满）', ticks <= 50, 'ticks=' + ticks);
}
{
  const w = quietWorld(2, { online: true });
  killAt(w, 0, 300, 200);
  put(w, 1, 300 + 500, 200);                 // 无队友在场，对照组
  let ticks = 0;
  while (!w.players[0].alive && ticks < 300) { SIM.step(w, still(2)); ticks++; }
  expect('无救援时按 5 秒整点复活（约 100 ticks）',
    ticks >= 98 && ticks <= 102, 'ticks=' + ticks);
}

// ---------- 5. 零随机与旁路 ----------
console.log('[5] 零随机与旁路');
{
  const w = quietWorld(2, { online: true });
  killAt(w, 0, 300, 200);
  put(w, 1, 300 + 100, 200);
  const rng = w.rngState;
  advance(w, 30);
  expect('加速期间不碰随机流', w.rngState === rng,
    'rng ' + rng + ' -> ' + w.rngState);
  expect('加速期间不推任何杂事件', w.events.length === 0, 'events=' + w.events.length);
  expect('不生成怪与掉落', w.mobs.length === 0 && w.pickups.length === 0);
}

// ---------- 6. sim 源码守护 ----------
console.log('[6] sim 源码守护');
{
  const start = simSrc.indexOf('function aidSpeedFor');
  const end = simSrc.indexOf('function revivePlayer', start);
  expect('aidSpeedFor 定义存在且在 revivePlayer 之前', start >= 0 && end > start);
  const body = simSrc.slice(start, end);
  expect('aidSpeedFor 函数体不碰随机 / 伤害 / 治疗 / 事件',
    !/nextRand|damageMob|healPlayer|events\.push/.test(body));
  expect('★倒计时乘区只接进一处（防别处误伤别的计时）',
    (simSrc.match(/reviveLeft -= dt \* aidSpeedFor\(w, p\);/g) || []).length === 1);
  expect('到点复活判定保持原样（revivePlayer 本体一行不动）',
    (simSrc.match(/if \(p\.reviveLeft <= 0\) revivePlayer\(w, p\);/g) || []).length === 1);
}

// ---------- 7. 渲染层静态守护 ----------
console.log('[7] 渲染层静态守护');
{
  const start = renderSrc.indexOf('function drawAid');
  const end = renderSrc.indexOf('function drawBondLinks', start);
  expect('drawAid 定义存在', start >= 0);
  expect('drawBondLinks 在其后（提取函数体用）', end > start);
  const body = renderSrc.slice(start, end);
  expect('drawAid 整个函数体只被调用一次',
    (renderSrc.match(/drawAid\(w, alpha\);/g) || []).length === 1);
  const callIdx = renderSrc.indexOf('drawAid(w, alpha);');
  const siegeIdx = renderSrc.indexOf('drawSiege(w, alpha);');
  const mobsIdx = renderSrc.indexOf('drawMobs(w, alpha);');
  expect('★画在 drawSiege 之后、drawMobs 之前（贴地不盖怪）',
    callIdx > siegeIdx && callIdx < mobsIdx,
    'call=' + callIdx + ' siege=' + siegeIdx + ' mobs=' + mobsIdx);
  expect('共用同一张 C.AID 表', body.indexOf('C.AID') >= 0);
  expect('互助金描边 rgba(242,193,78,…)', body.indexOf('rgba(242,193,78') >= 0);
  expect('飘字就是「扶危」二字', body.indexOf('扶危') >= 0);
  expect('只认 reviveLeft > 0 的倒下者（活着的人恒 0）',
    body.indexOf('reviveLeft > 0') >= 0 && body.indexOf('p.alive ||') >= 0);
  expect('函数体不读内部乘区 / 不造特效 / 不碰随机',
    !/buffMul|w\.effects|nextRand/.test(body));
  expect('函数体无紫/紫蓝',
    !/purple|violet|#a855f7|#7c4dff|#9c27b0|#8000ff|#8b5cf6/i.test(body));
}

console.log('------------------------------------------');
console.log('PASS ' + pass + ' / FAIL ' + fail);
process.exit(fail > 0 ? 1 : 0);
