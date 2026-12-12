// tools/archeryui.js —— 后羿射日（第 118 轮）浏览器回归
//
// 守什么：
//   ① /archery 真渲染、真能开弓；点击画布能射中金乌、分数跳动
//   ② ★三档目标真渲染，发奖后读回纯对象（不是 CDP 序列化成 {} 的假红）
//   ③ ★发奖走真实 VS_PROGRESS：高分到账、同档当天第二次不发、脏分不发
//   ④ ★大厅顶栏真有「射日」入口，链接指向 /archery
//
// 用法：node tools/archeryui.js [端口或域名] [宽] [高]

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { TMP, CHROME, splitShare, shareSuffix } = require('./env');
const CDP_PORT = 9392;
const PROFILE = TMP + '/vs_archery_profile';

const APP_IN = String(process.argv[2] || 3031);
const SHARE_RAW = splitShare(APP_IN);
const LIVE = /^(https?:)?\/\//.test(SHARE_RAW.url);
const BASE = LIVE ? SHARE_RAW.url.replace(/\/$/, '') : ('http://127.0.0.1:' + APP_IN);
const SHARE = SHARE_RAW.code ? ('?sharecode=' + SHARE_RAW.code) : '';
const VW = Number(process.argv[3] || 900);
const VH = Number(process.argv[4] || 800);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('  PASS  ' + name); }
  else { fail += 1; console.log('  FAIL  ' + name + (extra !== undefined ? ('  -> ' + extra) : '')); }
}
function proxyArgs() {
  const p = process.env.http_proxy || process.env.https_proxy ||
    process.env.HTTP_PROXY || process.env.HTTPS_PROXY;
  return (LIVE && p) ? ['--proxy-server=' + p] : ['--no-proxy-server'];
}

async function main() {
  console.log('=== 后羿射日界面回归（' + BASE + ' ' + VW + 'x' + VH + '）===');
  if (!fs.existsSync(CHROME)) { console.log('!! 找不到无头浏览器'); process.exit(1); }
  const alive = await fetch(BASE + '/api/health' + (SHARE ? '?sharecode=' + SHARE_RAW.code : ''))
    .then((r) => r.status === 200).catch(() => false);
  if (!alive) { console.log('!! 应用服务未就绪：' + BASE); process.exit(1); }

  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + CDP_PORT,
    '--remote-allow-origins=*', '--window-size=' + VW + ',' + VH, 'about:blank'
  ].concat(proxyArgs()), { stdio: 'ignore' });

  await sleep(2200);
  const tab = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json/new?about:blank',
    { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0; const pend = {};
  const send = (m, p) => new Promise((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => rej(new Error('timeout ' + m)), 20000);
    pend[i] = (r) => { clearTimeout(t); res(r); };
    ws.send(JSON.stringify({ id: i, method: m, params: p || {} }));
  });
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend[m.id]) { pend[m.id](m.result); delete pend[m.id]; }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  const evalJS = async (expression) => {
    const r = await send('Runtime.evaluate',
      { expression: expression, returnByValue: true, awaitPromise: true });
    return r && r.result ? r.result.value : null;
  };
  const goto = async (path) => {
    await send('Page.navigate', { url: BASE + path + shareSuffix(SHARE_RAW.code) });
    await sleep(1500);
  };

  await send('Page.enable');
  await send('Runtime.enable');

  // ---------- ① 射日页真渲染 ----------
  await goto('/archery' + SHARE);
  const ready = await evalJS(`(function(){
    return {
      title: document.querySelector('.ar-hero h1') ? document.querySelector('.ar-hero h1').textContent : '',
      canvas: !!document.querySelector('canvas.ar-canvas'),
      btn: !!document.querySelector('.ar-btn'),
      goals: document.querySelectorAll('.ar-goal').length,
      phase: window.VS_ARCHERY ? window.VS_ARCHERY.phase() : 'none',
      cloak: getComputedStyle(document.querySelector('#app')).display
    };
  })()`);
  ok('射日页标题渲染', ready && ready.title.indexOf('射日') >= 0, ready && ready.title);
  ok('画布存在', ready && ready.canvas === true);
  ok('开弓按钮存在', ready && ready.btn === true);
  ok('三档目标渲染', ready && ready.goals === 3, ready && ready.goals);
  ok('初始阶段是 ready', ready && ready.phase === 'ready', ready && ready.phase);
  ok('★v-cloak 已解除（#app 不是 none）', ready && ready.cloak !== 'none', ready && ready.cloak);

  // ---------- ② 真开弓 + 点击命中 ----------
  await evalJS(`document.querySelector('.ar-btn').click(); true`);
  await sleep(400);
  const playing = await evalJS('window.VS_ARCHERY.phase()');
  ok('点击开弓进入 playing', playing === 'playing', playing);

  // 找一只在场金乌，直接派发 pointerdown 到它的位置（走真实命中判定）
  await sleep(900);
  const hitRes = await evalJS(`(function(){
    var A = window.VS_ARCHERY;
    var birds = A.birds();
    var before = A.score();
    if (!birds.length) return { birds: 0, before: before, after: before };
    var box = A.canvasBox();
    var cv = document.querySelector('canvas.ar-canvas');
    var b = birds[0];
    var ev = new PointerEvent('pointerdown', {
      clientX: box.left + b.x, clientY: box.top + b.y, bubbles: true });
    cv.dispatchEvent(ev);
    return { birds: birds.length, before: before, after: A.score(), perfect: b.perfect };
  })()`);
  ok('场上有金乌在飞', hitRes && hitRes.birds > 0, hitRes);
  ok('★点击金乌真的加分', hitRes && hitRes.after > hitRes.before, hitRes);
  ok('命中加分符合金乌分值', hitRes && (hitRes.after - hitRes.before) === (hitRes.perfect ? 25 : 10), hitRes);

  // ---------- ③ 发奖走真实 progress，读回纯对象 ----------
  await evalJS(`window.VS_PROGRESS.reset(); window.VS_ARCHERY.award(60); true`);
  const st1 = await evalJS('window.VS_ARCHERY.state()');
  ok('★面板读到纯对象（best 不是 undefined / {}）', st1 && typeof st1.best === 'number', st1);
  ok('打满 60 分今日最高分为 60', st1 && st1.best === 60, st1);
  ok('第一档标记已领', st1 && st1.tiers[0].claimed === true, st1);

  const jade1 = await evalJS('window.VS_PROGRESS.meta.jade');
  ok('达标发 15 灵玉入账', jade1 === 15, jade1);

  // 同一档第二次不发
  const res2 = await evalJS(`window.VS_ARCHERY.award(60)`);
  const jade2 = await evalJS('window.VS_PROGRESS.meta.jade');
  ok('★★同档当天第二次 0 奖励', res2 && res2.reward === 0, res2);
  ok('★★同档第二次灵玉不增加', jade2 === 15, jade2);

  // 脏分不发
  const jadeBeforeBad = jade2;
  const bad = await evalJS(`window.VS_ARCHERY.award('9999')`);
  const jadeAfterBad = await evalJS('window.VS_PROGRESS.meta.jade');
  ok('★脏分字符串不发奖', bad && bad.reward === 0, bad);
  ok('★脏分不入账灵玉', jadeAfterBad === jadeBeforeBad, jadeAfterBad);

  // ---------- ④ 不该发生：大厅入口指向 /archery ----------
  await goto('/index.html' + SHARE);
  const entry = await evalJS(`(function(){
    var links = Array.prototype.slice.call(document.querySelectorAll('a.topbar-link'));
    var hit = links.filter(function(a){ return a.getAttribute('href') === '/archery'; });
    return { count: hit.length, text: hit.length ? hit[0].textContent.trim() : '' };
  })()`);
  ok('★大厅顶栏有射日入口', entry && entry.count === 1, entry);
  ok('入口文案是「射日」', entry && entry.text === '射日', entry && entry.text);

  // 截图留档
  await goto('/archery' + SHARE);
  await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }).then((r) => {
    if (r && r.data) fs.writeFileSync(__dirname + '/vs_archery.png', Buffer.from(r.data, 'base64'));
  });

  child.kill();
  console.log('PASS = ' + pass + '   FAIL = ' + fail);
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
