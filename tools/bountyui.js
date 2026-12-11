// tools/bountyui.js —— 山海悬赏令（第 116 轮）浏览器回归
//
// 守什么：
//   ① 大厅三张令真渲染、真能点选，选择落到调试句柄与 localStorage
//   ② ★山海榜日课页多出悬赏发放记录，面板读到的是纯对象不是 {}
//   ③ 单人局 HUD 真出现进度条，进度数字跟着 HUD 变，达标后飘一条战况记录
//   ④ ★手输 __proto__ 这种非法 id 不会画出悬赏条（原型键后门）
//
// 用法：node tools/bountyui.js [端口或域名] [宽] [高]

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { TMP, CHROME, splitShare, shareSuffix } = require('./env');
const CDP_PORT = 9389;
const PROFILE = TMP + '/vs_bounty_profile';
const SHOT = process.env.VS_BOUNTY_SHOT || (__dirname + '/vs_bounty_hud.png');

const APP_IN = String(process.argv[2] || 3031);
const SHARE_RAW = splitShare(APP_IN);
const LIVE = /^(https?:)?\/\//.test(SHARE_RAW.url);
const BASE = LIVE ? SHARE_RAW.url.replace(/\/$/, '') : ('http://127.0.0.1:' + APP_IN);
const SHARE = SHARE_RAW.code ? ('?sharecode=' + SHARE_RAW.code) : '';
const VW = Number(process.argv[3] || 1100);
const VH = Number(process.argv[4] || 900);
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
  console.log('=== 山海悬赏令界面回归（' + BASE + ' ' + VW + 'x' + VH + '）===');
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

  // ---------- ① 大厅选择 ----------
  await goto('/index.html?debug=1');
  await evalJS('window.VS_LOBBY.enterAsGuest("悬赏测试"); true');
  for (let i = 0; i < 30; i++) {
    const shown = await evalJS('!!document.querySelector(".battlefield")');
    if (shown) break;
    await sleep(250);
  }
  const lobby = await evalJS(`(function(){
    var opts = Array.prototype.slice.call(document.querySelectorAll('.bounty-opt'));
    return {
      count: opts.length,
      names: opts.map(function(o){ return (o.querySelector('.bo-name')||{}).innerText || ''; }),
      minH: opts.length ? Math.min.apply(null, opts.map(function(o){ return o.getBoundingClientRect().height; })) : 0,
      picked: window.VS_LOBBY ? window.VS_LOBBY.bountyId : '',
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  })()`);
  console.log('  大厅悬赏：' + JSON.stringify(lobby));
  ok('大厅三张悬赏令都渲染出来', lobby && lobby.count === 3, lobby && lobby.count);
  ok('三张令的中文名正确', lobby && lobby.names.join(',') === '斩妖令,守夜令,耐久令',
    lobby && lobby.names);
  ok('每张令触摸目标 ≥44px', lobby && lobby.minH >= 44, lobby && lobby.minH);
  ok('桌面无横向滚动', lobby && lobby.overflowX <= 1, lobby && lobby.overflowX);

  const clicked = await evalJS(`(function(){
    var opts = document.querySelectorAll('.bounty-opt');
    if (opts.length < 2) return false;
    opts[1].click();
    return true;
  })()`);
  await sleep(250);
  const picked = await evalJS(`(function(){
    return {
      id: window.VS_LOBBY.bountyId,
      on: Array.prototype.slice.call(document.querySelectorAll('.bounty-opt'))
            .map(function(o){ return o.classList.contains('on'); }),
      saved: localStorage.getItem('vs_bounty_pick') || ''
    };
  })()`);
  ok('★真点第二张令会切换选中态', clicked && picked.id === 'watch' &&
    picked.on.join(',') === 'false,true,false', picked);
  ok('选择写进本机偏好，下次进来还在', picked.saved === 'watch', picked.saved);

  // ---------- ② 山海榜发放记录 ----------
  await evalJS('window.VS_LOBBY.openHall("daily"); true');
  await sleep(500);
  const hall = await evalJS(`(function(){
    var L = window.VS_LOBBY.hall;
    var rows = Array.prototype.slice.call(document.querySelectorAll('.hall-body .hall-row.ach'));
    return {
      tab: L.tab,
      bounty: L.bounty,
      text: document.querySelector('.hall-body').innerText,
      rows: rows.length
    };
  })()`);
  console.log('  山海榜悬赏：' + JSON.stringify(hall && hall.bounty));
  ok('日课页仍只有原来的页签，没有新增第八之后的页签', hall && hall.tab === 'daily');
  ok('★面板读到真数据（三张令）不是 {}', hall && hall.bounty &&
    hall.bounty.options && hall.bounty.options.length === 3, hall && hall.bounty);
  ok('说明明写「联机不算也不写记录」', hall &&
    hall.text.indexOf('联机不算也不写记录') >= 0);
  ok('说明明写「剧情关不开放」', hall && hall.text.indexOf('剧情关不开放') >= 0);
  await evalJS('window.VS_LOBBY.closeHall(); true');

  // ---------- ③ 局内进度条 ----------
  await goto('/game.html?debug=1&bounty=watch');
  await evalJS('window.VS_GAME.start(); true');
  await sleep(700);
  await evalJS(`window.VS_GAME.fakeHud({ kills: 12, wave: 8, time: 100 }, 6000); true`);
  await sleep(600);
  const hud = await evalJS(`(function(){
    var el = document.querySelector('.bounty-strip');
    var G = window.VS_GAME;
    return {
      id: G.bountyId,
      view: G.bountyView,
      shown: !!el,
      text: el ? el.innerText : '',
      width: el ? (el.querySelector('.bs-fill')||{style:{}}).style.width : '',
      logs: G.ui.logs.map(function(x){ return x.text; })
    };
  })()`);
  console.log('  局内悬赏：' + JSON.stringify(hud));
  ok('非法参数之外的合法令被带进局内', hud && hud.id === 'watch', hud && hud.id);
  ok('★局内真出现悬赏进度条', hud && hud.shown === true, hud && hud.shown);
  ok('进度条读的是 HUD 现成波数（8 / 15）', hud && hud.view &&
    hud.view.value === 8 && hud.view.need === 15, hud && hud.view);
  ok('进度条宽度按百分比画', hud && hud.width === '53%', hud && hud.width);
  ok('文案写清「守夜令」与奖励', hud && hud.text.indexOf('守夜令') >= 0 &&
    hud.text.indexOf('15') >= 0);

  // 达标：继续推高波次，确认飘字只走一次真入口
  await evalJS(`window.VS_GAME.fakeHud({ kills: 12, wave: 15, time: 100 }, 6000); true`);
  await sleep(700);
  const done = await evalJS(`(function(){
    var G = window.VS_GAME;
    return {
      view: G.bountyView,
      announced: G.bountyDoneAnnounced,
      hits: G.ui.logs.filter(function(x){ return x.text.indexOf('悬赏达成') >= 0; }).length,
      text: (document.querySelector('.bounty-strip')||{}).innerText || ''
    };
  })()`);
  ok('达标后进度封顶', done && done.view && done.view.value === 15 && done.view.met === true);
  ok('★达标只播一条战况记录（不会每帧刷屏）', done && done.announced === true &&
    done.hits === 1, done && done.hits);
  ok('进度条文案切成「已达成」', done && done.text.indexOf('已达成') >= 0, done && done.text);

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  if (shot && shot.data) fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
  ok('局内悬赏截图已落盘', fs.existsSync(SHOT) && fs.statSync(SHOT).size > 5000);

  // ---------- ③b 结算页反馈：没达标给差额，今天已领过不诱导 ----------
  // ★这里直接塞真实回执形状（progress.settle 的 r.bounty），验的是模板渲染分支，
  //   不是靠等一局真结束撞时间窗。
  const mkExtra = (b) => ({
    ready: true, jade: 0, newAch: [], dmgList: [], total: 0,
    daily: null, weekly: null, season: null, streak: null,
    bestiary: null, comeback: null, duel: null, bounty: b
  });
  await evalJS(`(function(){
    window.VS_GAME.ui.screen = 'result';
    window.VS_GAME.ui.runExtra = ${JSON.stringify(mkExtra({
      id: 'hunt', name: '斩妖令', need: 60, progress: 30, remain: 30,
      reward: 0, justDone: false, met: false, done: false
    }))};
    return true;
  })()`);
  await sleep(350);
  const undone = await evalJS(`(function(){
    var el = document.querySelector('.run-reward');
    return { shown: !!el, text: el ? el.innerText : '' };
  })()`);
  ok('★没达标时结算页也出现（没有灵玉和成就也一样）', undone && undone.shown, undone);
  ok('★结算页写清差额与「再开一局」', undone && undone.text.indexOf('还差 30') >= 0 &&
    undone.text.indexOf('再开一局试试') >= 0, undone && undone.text);
  ok('★没达标不出现「今天已领过」的假事实', undone &&
    undone.text.indexOf('今天已领过') < 0, undone && undone.text);
  const resultShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const resultPath = __dirname + '/vs_bounty_result.png';
  if (resultShot && resultShot.data) fs.writeFileSync(resultPath, Buffer.from(resultShot.data, 'base64'));
  ok('结算差额提示截图已落盘', fs.existsSync(resultPath) && fs.statSync(resultPath).size > 5000);

  await evalJS(`(function(){
    window.VS_GAME.ui.runExtra = ${JSON.stringify(mkExtra({
      id: 'hunt', name: '斩妖令', need: 60, progress: 12, remain: 48,
      reward: 0, justDone: false, met: false, done: true
    }))};
    return true;
  })()`);
  await sleep(300);
  const claimed = await evalJS(`(function(){
    var el = document.querySelector('.run-reward');
    return el ? el.innerText : '';
  })()`);
  ok('★今天已领过时说真话，不再诱导再开一局', claimed &&
    claimed.indexOf('今天已领过，明天再来') >= 0 &&
    claimed.indexOf('再开一局') < 0, claimed);

  // ---------- ④ 不该发生：原型键不画条 ----------
  await goto('/game.html?debug=1&bounty=__proto__');
  await evalJS('window.VS_GAME.start(); true');
  await sleep(500);
  await evalJS(`window.VS_GAME.fakeHud({ kills: 999, wave: 99, time: 999 }, 5000); true`);
  await sleep(500);
  const bad = await evalJS(`(function(){
    var G = window.VS_GAME;
    return { id: G.bountyId, view: G.bountyView, shown: !!document.querySelector('.bounty-strip') };
  })()`);
  ok('★原型键 id 被洗干净', bad && bad.id === '', bad && bad.id);
  ok('★非法 id 不画悬赏条，数字再大也不画', bad && bad.view === null && bad.shown === false, bad);

  child.kill();
  console.log('PASS = ' + pass + '   FAIL = ' + fail);
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
