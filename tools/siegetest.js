// tools/siegetest.js —— 合围诀（产品第 117 轮）无头自检
//
// 合围诀是第二个只在联机世界存在的局内机制：一只怪同时落在两名活人的半径内，
// 脚步被压到 72%。必须走 SIM.step() 验，不能直接调内部 applySiege ——
// 那样验不到「算完血祭司光环之后、AI 写 vx/vy 之前」这条调用顺序。
//
// 重点钉「不该发生的事」：
//   · 单机 / 剧情 / 一人靠近 / 倒下的人 / Boss 一律不减速；
//   · 只改 mob.buffMul 乘区，不碰方向、不碰伤害、不吃随机、不推事件；
//   · 一人走开当帧立刻恢复，连帧不累积；三人同屏不叠加；
//   · 渲染层只读快照已有字段、用玉青而不是紫色、画在怪之下。
//
// 用法：node tools/siegetest.js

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
  console.log('  FAIL  ' + name +  '  ->  ' + detail);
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
// ★只关掉干扰，不改合围规则本身；所有验证都走 SIM.step()。
function quietWorld(n, opts) {
  opts = opts || {};
  const players = [];
  for (let i = 0; i < n; i++) {
    players.push({
      charId: ROSTER[i % ROSTER.length],
      connId: 'conn-siege-' + i,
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
    modId: opts.modId || 'vanilla',
    stageId: opts.stageId || undefined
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
function mob(w, id, x, y) {
  const m = SIM.spawnMob(w, id || 'corpse', x, y, 1, 0, 0);
  m.px = x; m.py = y;
  return m;
}

console.log('[产品第 117 轮] 合围诀：联机双人夹击减速');
console.log('------------------------------------------');

// ---------- 1. 参数表 ----------
console.log('[1] 参数表与跨层契约');
expect('SIEGE 表存在', !!C.SIEGE, JSON.stringify(C.SIEGE));
expect('夹击半径肉眼可辨（>60px）', C.SIEGE.radius > 60, 'radius=' + C.SIEGE.radius);
expect('夹击半径不至于覆盖全图（小于 300px）',
  C.SIEGE.radius < 300, 'radius=' + C.SIEGE.radius);
expect('减速乘区在 0~1 之间（是减速不是定身）',
  C.SIEGE.slowMul > 0 && C.SIEGE.slowMul < 1, 'slowMul=' + C.SIEGE.slowMul);
expect('减速幅度玩家能感知（最多降到 85%）',
  C.SIEGE.slowMul <= 0.85, 'slowMul=' + C.SIEGE.slowMul);
expect('压制环用玉青而不是紫/紫蓝',
  C.SIEGE.color === '#5fe0b0', 'color=' + C.SIEGE.color);

// ---------- 2. 不该触发 ----------
console.log('[2] 不该触发的场合');
const solo = quietWorld(1);
const soloM = mob(solo, 'corpse', 300, 200);
put(solo, 0, 200, 200);
advance(solo, 3);
expect('★单人世界怪不被合围（buffMul 恒为 1）', soloM.buffMul === 1,
  'buffMul=' + soloM.buffMul);

const story = quietWorld(2, { modId: 'myth', stageId: 'ch1' });
expect('剧情关确实挂上了 storyStage', !!story.storyStage, 'modId=' + story.modId);
const storyM = mob(story, 'corpse', 300, 200);
put(story, 0, 250, 200);
put(story, 1, 350, 200);
advance(story, 3);
expect('★★剧情《补天纪》里合围诀整份跳过', storyM.buffMul === 1,
  'buffMul=' + storyM.buffMul);

const lone = quietWorld(2);
const loneM = mob(lone, 'corpse', 300, 200);
put(lone, 0, 250, 200);
put(lone, 1, 900, 900);   // 第二个人离得远远的
advance(lone, 3);
expect('★只有一个人贴着怪不算合围', loneM.buffMul === 1,
  'buffMul=' + loneM.buffMul);

const deadAlly = quietWorld(2);
const deadM = mob(deadAlly, 'corpse', 300, 200);
put(deadAlly, 0, 250, 200);
put(deadAlly, 1, 350, 200);
deadAlly.players[1].alive = false;
advance(deadAlly, 3);
expect('★倒下的队友不参与夹击', deadM.buffMul === 1,
  'buffMul=' + deadM.buffMul);

const deadSelf = quietWorld(2);
const deadSelfM = mob(deadSelf, 'corpse', 300, 200);
put(deadSelf, 0, 250, 200);
put(deadSelf, 1, 350, 200);
deadSelf.players[0].alive = false;
advance(deadSelf, 3);
expect('★自己倒下时剩下的一个人也夹不住', deadSelfM.buffMul === 1,
  'buffMul=' + deadSelfM.buffMul);

const offByOne = quietWorld(2);
const offM = mob(offByOne, 'corpse', 300, 200);
put(offByOne, 0, 250, 200);
put(offByOne, 1, 300 + C.SIEGE.radius + 1, 200);  // 第二个刚好超出 1px
advance(offByOne, 1);
expect('★第二个玩家差 1 像素就夹不住', offM.buffMul === 1,
  'buffMul=' + offM.buffMul);

const boss = quietWorld(2);
const bossM = mob(boss, 'blood_lord', 300, 200);
put(boss, 0, 250, 200);
put(boss, 1, 350, 200);
advance(boss, 3);
expect('★★Boss 免合围（不能被两人站近就变成木桩）', bossM.buffMul === 1,
  'buffMul=' + bossM.buffMul);

const corpseDead = quietWorld(2);
const corpseDeadM = mob(corpseDead, 'corpse', 300, 200);
put(corpseDead, 0, 250, 200);
put(corpseDead, 1, 350, 200);
corpseDeadM.alive = false;
advance(corpseDead, 3);
expect('★尸体不再被重复减速', corpseDeadM.buffMul === 1,
  'buffMul=' + corpseDeadM.buffMul);

// ---------- 3. 真触发时精确、可恢复 ----------
console.log('[3] 触发时的精确乘区与恢复');
const siege = quietWorld(2);
const siegeM = mob(siege, 'corpse', 300, 200);
put(siege, 0, 250, 200);
put(siege, 1, 350, 200);
const rngBefore = siege.rngState;
const defSpeedBefore = siegeM.def.speed;
const hpBefore = siegeM.hp;
advance(siege, 1);
expect('两活人夹住时精确乘 0.72', near(siegeM.buffMul, C.SIEGE.slowMul),
  'buffMul=' + siegeM.buffMul);
expect('★不消耗随机数（rngState 不变）', siege.rngState === rngBefore,
  rngBefore + ' -> ' + siege.rngState);
expect('★不推事件刷屏', siege.events.length === 0, 'events=' + siege.events.length);
expect('★不改怪物定义表（def.speed 原样）',
  siegeM.def.speed === defSpeedBefore, defSpeedBefore + ' -> ' + siegeM.def.speed);
expect('★不扣怪的血（合围只限速不伤人）', siegeM.hp === hpBefore,
  hpBefore + ' -> ' + siegeM.hp);

const edge = quietWorld(2);
const edgeM = mob(edge, 'corpse', 300, 200);
put(edge, 0, 300 - C.SIEGE.radius, 200);
put(edge, 1, 300 + C.SIEGE.radius, 200);  // 圆边上仍然算夹住
advance(edge, 1);
expect('半径边界上仍然算合围', near(edgeM.buffMul, C.SIEGE.slowMul),
  'buffMul=' + edgeM.buffMul);

const three = quietWorld(3);
const threeM = mob(three, 'corpse', 300, 200);
put(three, 0, 250, 200);
put(three, 1, 350, 200);
put(three, 2, 310, 210);  // 第三个人也贴着：不能连乘两遍
advance(three, 1);
expect('★三人挤同一只怪也只减速一次（不叠加）',
  near(threeM.buffMul, C.SIEGE.slowMul), 'buffMul=' + threeM.buffMul);

const levelup = quietWorld(2);
const levelupM = mob(levelup, 'corpse', 300, 200);
put(levelup, 0, 250, 200);
put(levelup, 1, 350, 200);
levelup.players[1].state = 'levelup';  // 联机不停，选升级面板时仍算在场
advance(levelup, 1);
expect('同伴正在选升级面板时仍算合围', near(levelupM.buffMul, C.SIEGE.slowMul),
  'buffMul=' + levelupM.buffMul);

// ★「走开就断」：上一帧还夹着，这一帧把第二个人挪远，buffMul 立刻回 1。
const leaving = quietWorld(2);
const leaveM = mob(leaving, 'corpse', 300, 200);
put(leaving, 0, 250, 200);
put(leaving, 1, 350, 200);
advance(leaving, 2);
expect('先证明这两帧确实被夹住了', near(leaveM.buffMul, C.SIEGE.slowMul),
  'buffMul=' + leaveM.buffMul);
put(leaving, 1, 900, 900);
advance(leaving, 1);
expect('★★走开当帧立刻恢复（buffMul 每帧重置、不累积）', leaveM.buffMul === 1,
  'buffMul=' + leaveM.buffMul);

// 真实位移对照：同样 6 帧，合围那局走的路应该恰好是 72%。
function walked(n, siegeMode) {
  const w = quietWorld(n);
  const x = 600;
  const y = 200;
  const m = mob(w, 'corpse', x, y);
  if (siegeMode) {
    put(w, 0, x - 40, y - 20);
    put(w, 1, x - 40, y + 20);
  } else {
    put(w, 0, x - 40, y);
  }
  advance(w, 6);
  // ★比的是位移长度，不是 x 分量：夹击时 nearestPlayer 会选斜对面的那个人，
  //   怪走的是斜线，只看 x 会把方向差异误判成减速（首版踩过）。
  return Math.sqrt((m.x - x) * (m.x - x) + (m.y - y) * (m.y - y));
}
const freeDist = walked(1, false);
const slowDist = walked(2, true);
expect('先证明对照组真的在走（位移 > 0）', freeDist > 0, 'dist=' + freeDist);
expect('★★真实位移按 0.72 放慢（不是只改了内部数字）',
  near(slowDist / freeDist, C.SIEGE.slowMul, 0.02),
  freeDist + ' -> ' + slowDist);

// 血祭司加速光环：先加速再合围，两乘区相乘不互相覆盖。
const aura = quietWorld(2);
// 放在两人的半径之外，只给怪加速、自己不被合围（先证明乘区来源单一）
// 放在两人的夹击圈之外、怪的光环圈之内（距怪 172 < 180，距玩家 ≈179 > 175）：
// 只给怪加速、自己不被合围，乘区来源单一才好验。
const priest = mob(aura, 'blood_priest', 300, 200 + C.SIEGE.radius - 3);
const auraM = mob(aura, 'corpse', 300, 200);
put(aura, 0, 250, 200);
put(aura, 1, 350, 200);
advance(aura, 1);
expect('血祭司本帧确实给周围加速了（先证明有资格验叠加）',
  priest.buffMul === 1 && auraM.buffMul > 0,
  'priest=' + priest.buffMul + ' mob=' + auraM.buffMul);
expect('★★加速光环与合围相乘而不是覆盖（1.3×0.72）',
  near(auraM.buffMul, 1.3 * C.SIEGE.slowMul), 'buffMul=' + auraM.buffMul);

// ---------- 4. 确定性与源码契约 ----------
console.log('[4] 确定性与源码契约');
function buffOf(n, ticks) {
  const w = quietWorld(n);
  const m = mob(w, 'corpse', 300, 200);
  put(w, 0, 250, 200);
  put(w, 1, 350, 200);
  advance(w, ticks);
  return m.buffMul;
}
expect('同种子同位置两次结果逐位一致', buffOf(2, 7) === buffOf(2, 7));

const simSrc = FS.readFileSync(PATH.join(__dirname, '..', 'shared', 'sim.js'), 'utf8');
const callMatch = /^(\s*)applySiege\(w\);\s*$/m.exec(simSrc);
const callAt = callMatch ? callMatch.index : -1;
const auraAt = simSrc.indexOf('o.buffMul = Math.max');
const loopAt = simSrc.indexOf('多人要点：每只怪各自追');
expect('sim 里有 applySiege 函数', simSrc.indexOf('function applySiege') >= 0);
expect('★applySiege 真的被 updateMobs 调用（不是被注释掉）', callAt >= 0,
  'at=' + callAt);
expect('★★调用在血祭司加速之后、AI 循环之前',
  auraAt >= 0 && auraAt < callAt && callAt < loopAt,
  auraAt + ' < ' + callAt + ' < ' + loopAt);
expect('★sim 里只调用一次（不会逐帧重复乘）',
  (simSrc.match(/applySiege\(w\);/g) || []).length === 1);
const fnAt = simSrc.indexOf('function applySiege');
const fn = fnAt >= 0 ? simSrc.slice(fnAt, simSrc.indexOf('\n  }', fnAt)) : '';
expect('★★applySiege 函数体不碰随机流 / 事件 / 方向 / 血量',
  fn.indexOf('nextRand') < 0 && fn.indexOf('events.push') < 0 &&
  fn.indexOf('.vx') < 0 && fn.indexOf('.vy') < 0 &&
  fn.indexOf('.hp') < 0 && fn.indexOf('stats.') < 0, 'len=' + fn.length);
expect('函数体确实写的是 buffMul 乘区', fn.indexOf('buffMul *= rule.slowMul') >= 0);
expect('★Boss 豁免写在函数体里（不是靠测试环境凑出来）',
  fn.indexOf("m.def.kind === 'boss'") >= 0);

const constSrc = FS.readFileSync(PATH.join(__dirname, '..', 'shared', 'const.js'), 'utf8');
expect('★SIEGE 只定义一次（防两端表不一致）',
  (constSrc.match(/const SIEGE = \{/g) || []).length === 1);
expect('SIEGE 已挂到对外导出表', /CHALLENGER, BOND, SIEGE, SHRINES/.test(constSrc));

const renderSrc = FS.readFileSync(PATH.join(__dirname, '..', 'public', 'js', 'render.js'), 'utf8');
const drawAt = renderSrc.indexOf('function drawSiege');
const drawCall = /^(\s*)drawSiege\(w, alpha\);\s*$/m.exec(renderSrc);
const mobDraw = /^(\s*)drawMobs\(w, alpha\);\s*$/m.exec(renderSrc);
expect('渲染层有压制环函数', drawAt >= 0, 'at=' + drawAt);
expect('★压制环真的被主绘制调用（不是被注释掉）', !!drawCall,
  'at=' + (drawCall ? drawCall.index : -1));
expect('★★压制环画在怪之下（不糊住精灵）',
  !!drawCall && !!mobDraw && drawCall.index < mobDraw.index,
  (drawCall ? drawCall.index : -1) + ' < ' + (mobDraw ? mobDraw.index : -1));
const drawFn = drawAt >= 0
  ? renderSrc.slice(drawAt, renderSrc.indexOf('function drawBondLinks', drawAt)) : '';
expect('渲染层与 sim 共用同一张 SIEGE 表', drawFn.indexOf('C.SIEGE') >= 0);
expect('★★压制环明确使用玉青 rgba(95,224,176,',
  drawFn.indexOf('rgba(95,224,176,') >= 0);
expect('★渲染层不出现紫色/紫蓝',
  drawFn.indexOf('purple') < 0 && drawFn.indexOf('#8a') < 0 && drawFn.indexOf('#9b') < 0);
expect('压制环只读已有快照字段（位置 / def.r / alive）',
  drawFn.indexOf('.alive') >= 0 && drawFn.indexOf('.def.r') >= 0 &&
  drawFn.indexOf('.x') >= 0 && drawFn.indexOf('.y') >= 0);
expect('压制环不读内部 buffMul（表现层现算，不进协议）',
  drawFn.indexOf('buffMul') < 0);
expect('压制环带「合围」可见飘字', drawFn.indexOf('合围') >= 0);

console.log('------------------------------------------');
console.log('合围诀：' + pass + ' PASS / ' + fail + ' FAIL');
if (fail) process.exitCode = 1;
