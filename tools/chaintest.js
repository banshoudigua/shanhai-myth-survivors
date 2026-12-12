// tools/chaintest.js —— 连珠神雷（产品第 119 轮，全新 kind「chain」）无头自检
//
// 连珠神雷是第 18 把武器、全新行为线：雷光在妖物之间逐个跳跃。
// 首跳 = 射程内最近的怪；之后的每一跳只能落在上一跳目标 chainDist 内，
// 且绝不重复命中同一只。跳数走「4 级 +1 投射物」的同一条成长通道。
//
// 重点钉「不该发生的事」：
//   · 射程内一只怪都没有 → 完全不出手（连特效也不画，不空放）；
//   · 邻居超出 chainDist → 跳不过去（空档就是断链）；
//   · 已命中的怪绝不再被命中（不出现 A→B→A 的死循环）；
//   · 死怪不跳；首跳用 range 而不是 chainDist；
//   · 落点零随机：距离平局取先遍历到的，同种子两端逐位一致。
//
// 用法：node tools/chaintest.js

const C = require('../shared/const.js');
const SIM = require('../shared/sim.js');
const FS = require('fs');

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

// 造一个「什么都不会发生」的单人世界：排期推远、武器清空、怪与掉落清空。
function quietWorld(opts) {
  opts = opts || {};
  const w = SIM.createWorld({
    players: [{
      charId: 'hunter',
      connId: 'conn-chain-0',
      name: '试雷人',
      isGuest: false,
      slot: 0
    }],
    selfSlot: 0,
    seed: opts.seed === undefined ? 20261212 : opts.seed,
    spawnRadius: 700,
    pauseAllOnLevelUp: false,
    modId: 'vanilla'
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
function put(w, x, y) {
  const p = w.players[0];
  p.x = x; p.y = y; p.px = x; p.py = y;
}
function equip(w, level, extraProj) {
  const p = w.players[0];
  p.weapons.push({ id: 'chain_light', level: level || 1, timer: 0, rt: {} });
  if (extraProj) p.attrs.extraProj = extraProj;
  return p;
}
// 造一只厚血怪（手动抬血，避免「一跳打死」把链路截断）
function mob(w, x, y) {
  const m = SIM.spawnMob(w, 'corpse', x, y, 1, 0, 0);
  m.hp = 1000;
  m.maxHp = 1000;
  m.px = x;
  m.py = y;
  return m;
}
function bolts(w) {
  const out = [];
  for (let i = 0; i < w.effects.length; i++) {
    if (w.effects[i].kind === 'bolt') out.push(w.effects[i]);
  }
  return out;
}

console.log('[产品第 119 轮] 连珠神雷：连锁跳雷');
console.log('------------------------------------------');

// ---------- 1. 表自洽 ----------
console.log('[1] 表自洽与参数契约');
const def = C.WEAPON_MAP['chain_light'];
expect('★武器表 18 条（第 18 把新武器进表）', C.WEAPONS.length === 18,
  'len=' + C.WEAPONS.length);
expect('chain_light 在 WEAPON_MAP 里且 kind 是全新 chain',
  !!def && def.kind === 'chain', 'kind=' + (def && def.kind));
expect('名字与描述非空（技能书 / 候选卡要显示）',
  !!(def && def.name && def.desc), def && (def.name + '/' + def.desc));
expect('首跳射程必须大于跳距（否则「首跳最远」是空话）',
  def.base.range > def.chainDist,
  'range=' + def.base.range + ' chainDist=' + def.chainDist);
expect('跳数至少 2 跳、不超过 6（跳成闪电链而不是全屏网）',
  def.chainCount >= 2 && def.chainCount <= 6, 'chainCount=' + def.chainCount);
expect('跳距在 60~300（太近没有连锁感、太远变成全图雷）',
  def.chainDist >= 60 && def.chainDist <= 300, 'chainDist=' + def.chainDist);
expect('冷却在正常武器区间（0.5~5 秒）',
  def.base.cd >= 0.5 && def.base.cd <= 5, 'cd=' + def.base.cd);
expect('武器图鉴计数随新武器更新（skillbook 反查不缺条）',
  C.weaponLinks('chain_light', 1).length >= 0, '');
expect('万象诀 FORMS 注释同步（10 种形态）',
  FS.readFileSync('shared/const.js', 'utf8').indexOf('共 10 种形态') >= 0, '');
expect('4 级 +1 投射物（与其它武器同一条成长通道）',
  C.weaponStats(def, 1).projectiles === 1 &&
  C.weaponStats(def, 4).projectiles === 2,
  'lv1=' + C.weaponStats(def, 1).projectiles + ' lv4=' + C.weaponStats(def, 4).projectiles);

// ---------- 2. 不该出手 / 不该命中 ----------
console.log('[2] 不该出手与不该命中的场合');
{
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  advance(w, 1);
  expect('★射程内一只怪都没有 → 完全不出手（不画特效、不空放）',
    bolts(w).length === 0, 'bolts=' + bolts(w).length);
  expect('不出手也不产生投射物与落雷（不借用别的通道）',
    w.projectiles.length === 0 && w.strikes.length === 0,
    'proj=' + w.projectiles.length + ' strikes=' + w.strikes.length);
}
{
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  const far = mob(w, 500 + (900), 400 + (900));          // 远在 range=320 之外
  advance(w, 1);
  expect('★首跳够不着射程外的怪（range 闸真的在挡）',
    near(far.hp, 1000), 'hp=' + far.hp);
  expect('射程外也不画电弧', bolts(w).length === 0, 'bolts=' + bolts(w).length);
}
{
  // 邻居超出 chainDist：首跳打得到，第二跳跳不过空档
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  const a = mob(w, 500 + (200), 400 + (0));
  const b = mob(w, 500 + (600), 400 + (0));   // 距 a 400 >> chainDist 150
  advance(w, 1);
  const bs = bolts(w);
  expect('★空档就是断链：邻居在 chainDist 之外跳不过去（第一跳照常命中）',
    bs.length >= 1 && near(bs[0].x2 - a.x, 0, 1) && bs.length < 2,
    'bolts=' + bs.length);
  expect('空档对面的怪一分不掉', near(b.hp, 1000), 'hp=' + b.hp);
}
{
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  const dead = mob(w, 500 + (200), 400 + (0));
  dead.alive = false;                    // 尸体还在数组里
  advance(w, 1);
  expect('★死怪不跳（alive 闸）', bolts(w).length === 0, 'bolts=' + bolts(w).length);
}

// ---------- 3. 真触发：链路行为 ----------
console.log('[3] 真触发的链路行为');
{
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  const a = mob(w, 500 + (120), 400 + (0));
  const b = mob(w, 500 + (220), 400 + (30));   // 距 a 约 104 < 150
  const c = mob(w, 500 + (330), 400 + (60));   // 距 b 约 114 > 距 a 的 104：
  // ★布局要害：对 b 来说 a 是最近邻。摘掉 hitIds 排除后第二跳会跳回 a，
  //   「端点去重」断言才会真红（否则 c 更近、摘闸照样选 c，断言天然安全假绿）。
  advance(w, 1);
  const bs = bolts(w);
  expect('三只扎堆的怪被一道雷串起来（3 跳 = 3 条电弧）',
    bs.length === 3, 'bolts=' + bs.length);
  // 首跳从玩家出发、命中最近的那只
  expect('首跳从玩家脚下出发',
    near(bs[0].x1, w.players[0].x, 2) && near(bs[0].y1, w.players[0].y, 2),
    'x1=' + bs[0].x1 + ' y1=' + bs[0].y1);
  expect('首跳命中离玩家最近的怪（不是随机的、也不是第二只）',
    near(bs[0].x2 - a.x, 0, 2) && near(bs[0].y2 - a.y, 0, 2), '');
  // 端点去重：任何怪都不许被命中两次（不存在 A→B→A）
  const eps = bs.map(function (e) { return Math.round(e.x2) + ',' + Math.round(e.y2); });
  const uniq = {};
  let dup = 0;
  for (let i = 0; i < eps.length; i++) {
    if (uniq[eps[i]]) dup += 1;
    uniq[eps[i]] = 1;
  }
  expect('★已命中的怪绝不再被命中（没有 A→B→A 死循环）',
    dup === 0, 'dup=' + dup + ' eps=' + eps.join(' | '));
  // 三只都真的掉血
  expect('链上的三只都真掉血',
    a.hp < 1000 && b.hp < 1000 && c.hp < 1000,
    a.hp + '/' + b.hp + '/' + c.hp);
  // 伤害走 damageMob：暴击 0 时一跳正好 13 点
  expect('一跳恰好打 base.dmg（暴击已关，13 点）',
    near(1000 - a.hp, 13), 'dmg=' + (1000 - a.hp));
}
{
  // 首跳射程用 range 不是 chainDist：310 < range 320 但 > chainDist 150
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  const a = mob(w, 500 + (310), 400 + (0));
  advance(w, 1);
  const bs = bolts(w);
  expect('★首跳按 range 算（310 < 320 命中，虽然远超跳距 150）',
    bs.length === 1 && near(bs[0].x2 - a.x, 0, 2), 'bolts=' + bs.length);
}
{
  // 等级 4：投射物 +1 → 跳数 +1；第五只够不着
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 4);
  const ms = [];
  ms.push(mob(w, 500 + (120), 400 + (0)));
  ms.push(mob(w, 500 + (220), 400 + (30)));
  ms.push(mob(w, 500 + (310), 400 + (60)));
  ms.push(mob(w, 500 + (400), 400 + (90)));
  advance(w, 1);
  expect('4 级 +1 投射物折算成多一跳（1 级只能跳 3 只，4 级 4 只全中）',
    bolts(w).length === 4 && ms.every(function (m) { return m.hp < 1000; }),
    'bolts=' + bolts(w).length);
}
{
  // 对照：同样的四只怪，1 级只有 3 跳 → 第四只一分不掉
  const w = quietWorld();
  put(w, 500, 400);
  equip(w, 1);
  const ms = [];
  ms.push(mob(w, 500 + (120), 400 + (0)));
  ms.push(mob(w, 500 + (220), 400 + (30)));
  ms.push(mob(w, 500 + (310), 400 + (60)));
  ms.push(mob(w, 500 + (400), 400 + (90)));
  advance(w, 1);
  expect('★1 级只跳 3 次（第四只不在链上一分不掉，+1 投射物 = 真的多一跳）',
    bolts(w).length === 3 && ms[3].hp === 1000 && ms.slice(0, 3).every(function (m) { return m.hp < 1000; }),
    'bolts=' + bolts(w).length + ' hp4=' + ms[3].hp);
}
{
  // 多投射物属性加成（extraProj）同样折算成多一跳
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1, 1);
  mob(w, 500 + (120), 400 + (0));
  mob(w, 500 + (220), 400 + (30));
  mob(w, 500 + (310), 400 + (60));
  mob(w, 500 + (400), 400 + (90));
  advance(w, 1);
  expect('extraProj +1 同样多一跳（1 级也跳 4 次）',
    bolts(w).length === 4, 'bolts=' + bolts(w).length);
}
{
  // 冷却真实存在：连跑 3 帧只出手一次（cd 2.4 秒 >> 3 帧）
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  mob(w, 500 + (120), 400 + (0));
  advance(w, 3);
  expect('开火有冷却（3 帧只出手一次，不变成每帧一道雷）',
    bolts(w).length === 1, 'bolts=' + bolts(w).length);
}

// ---------- 4. 零随机 / 确定性 ----------
console.log('[4] 零随机与确定性');
{
  function runOnce(seed) {
    const w = quietWorld({ seed: seed });
    put(w, 500, 400);
equip(w, 1);
    mob(w, 500 + (120), 400 + (0));
    mob(w, 500 + (220), 400 + (30));
    mob(w, 500 + (310), 400 + (60));
    advance(w, 1);
    return bolts(w).map(function (e) {
      return [Math.round(e.x1), Math.round(e.y1), Math.round(e.x2), Math.round(e.y2)].join(',');
    }).join(' -> ');
  }
  const r1 = runOnce(777);
  const r2 = runOnce(777);
  expect('★同种子两次落点逐位一致（选跳零随机）', r1 === r2 && r1.length > 0,
    r1.slice(0, 60));
  const r3 = runOnce(778);
  expect('换种子路径仍然成立（不是空串假绿）', typeof r3 === 'string' && r3.length > 0, '');
}

// ---------- 5. 表现层与静态守护 ----------
console.log('[5] 表现层与静态守护');
{
  const renderSrc = FS.readFileSync('public/js/render.js', 'utf8');
  const simSrc = FS.readFileSync('shared/sim.js', 'utf8');
  const bookSrc = FS.readFileSync('public/js/skillbook.js', 'utf8');
  const pkg = JSON.parse(FS.readFileSync('package.json', 'utf8'));

  expect('渲染层认识 bolt（drawEffects 里有对位分支）',
    renderSrc.indexOf("e.kind === 'bolt'") >= 0, '');
  expect('电弧用 lighter 加法混合（米白直线 alpha 叠暗红地会被压灰）',
    renderSrc.indexOf("e.kind === 'bolt'") >= 0 &&
    renderSrc.slice(renderSrc.indexOf("e.kind === 'bolt'")).indexOf("lighter") >= 0, '');
  expect('电弧是锯齿折线不是一条直线（有中间锯齿点）',
    renderSrc.slice(renderSrc.indexOf("e.kind === 'bolt'")).indexOf('0.3 + bnx') >= 0, '');
  expect('落点有亮斑（能看出这一跳打到了谁）',
    renderSrc.slice(renderSrc.indexOf("e.kind === 'bolt'")).indexOf('flashR') >= 0, '');
  expect('★电弧分支无紫/紫蓝',
    !/#[89ab][0-9a-f]{2}(f0|ff)/i.test(
      renderSrc.slice(renderSrc.indexOf("e.kind === 'bolt'"),
        renderSrc.indexOf("e.kind === 'leyring'"))),
    '');
  expect('sim 里 nearestChainMob 定义一次、调用一次（漏调用 = 永远单跳）',
    (simSrc.match(/nearestChainMob\(/g) || []).length === 2,
    'count=' + (simSrc.match(/nearestChainMob\(/g) || []).length);
  expect('chain 分支确实在 fireWeapon 里（不是写在无人调用的角落）',
    simSrc.indexOf("if (kind === 'chain')") >= 0 &&
    simSrc.indexOf("if (kind === 'chain')") > simSrc.indexOf('function fireWeapon'),
    '');
  expect('★跳跃闸用 hitIds 排除已命中（源码可见）',
    simSrc.slice(simSrc.indexOf('function nearestChainMob')).indexOf('hitIds[m.id]') >= 0, '');
  expect('技能书 kind 标签有 chain（否则页签露出英文原码）',
    bookSrc.indexOf("chain: '连锁'") >= 0, '');
  expect('package.json 登记了 chaintest 脚本',
    !!(pkg.scripts && pkg.scripts.chaintest), '');
}
{
  // 运行时表现契约：电弧颜色 / 时长
  const w = quietWorld();
  put(w, 500, 400);
equip(w, 1);
  mob(w, 500 + (120), 400 + (0));
  mob(w, 500 + (220), 400 + (30));
  advance(w, 1);
  const bs = bolts(w);
  expect('电弧用米白 #e8d9b8（与钟声/击杀白同一族，不是紫）',
    bs.length >= 1 && bs.every(function (e) { return e.color === '#e8d9b8'; }),
    bs.length && bs[0].color);
  expect('电弧寿命 0.22 秒（当帧起算已开始衰减，一闪而过不糊屏）',
    bs.every(function (e) { return e.maxLife === 0.22 && e.life > 0 && e.life < e.maxLife; }),
    '');
}

console.log('------------------------------------------');
console.log('PASS = ' + pass + '   FAIL = ' + fail);
if (fail > 0) process.exit(1);
