// tools/codextest.js —— 妖物图鉴「点开看立绘 + 属性」与山海谱高等级回归
//
// 守什么（用户报障：技能全满后灵玉没去处；怪物图鉴只能看名字）：
//   ① 六项天赋上限从 3 提到 8，价目数量配套，Lv8 加成按 8 级算
//   ② 图鉴 21 行都带真实立绘（naturalWidth > 0，不是碎图）
//   ③ 点某一行弹出详情：大图 + 四项属性 + 特性 + 击杀数都对
//   ④ 关闭按钮 / 点遮罩空白处都能关掉；打开另一只会切换内容
//   ⑤ 390px 窄屏无横向滚动，触摸目标 ≥44px
//
// 用法：node tools/codextest.js [端口或域名] [宽] [高]

const { spawn } = require('node:child_process');
const { TMP, CHROME, splitShare, shareSuffix } = require('./env');
const CDP_PORT = 9386;
const PROFILE = TMP + '/vs_codex_profile';

function proxyArgs(LIVE) {
  const p = process.env.http_proxy || process.env.https_proxy ||
    process.env.HTTP_PROXY || process.env.HTTPS_PROXY;
  return (LIVE && p) ? ['--proxy-server=' + p] : ['--no-proxy-server'];
}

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

async function main () {
  console.log('=== 妖物图鉴详情 + 天赋上限回归（' + BASE + ' ' + VW + 'x' + VH + '）===');
  if (!require('node:fs').existsSync(CHROME)) { console.log('!! 找不到无头浏览器'); process.exit(1); }

  const alive = await fetch(BASE + '/api/health' + (SHARE ? '?sharecode=' + SHARE_RAW.code : ''))
    .then(r => r.status === 200).catch(() => false);
  if (!alive) { console.log('!! 应用服务未就绪：' + BASE); process.exit(1); }

  const child = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + CDP_PORT,
    '--remote-allow-origins=*', '--window-size=' + VW + ',' + VH, 'about:blank'
  ].concat(proxyArgs(LIVE)), { stdio: 'ignore' });

  await sleep(2200);
  const tab = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json/new?about:blank', { method: 'PUT' })).json();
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
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r && r.result ? r.result.value : null;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: BASE + '/index.html?debug=1' + (SHARE ? '&sharecode=' + SHARE_RAW.code : '') });
  await sleep(2600);

  await evalJS('window.VS_LOBBY.enterAsGuest("图鉴测试"); true');
  for (let i = 0; i < 40; i++) {
    const shown = await evalJS('!!document.querySelector(".battlefield")');
    if (shown) break;
    await sleep(300);
  }

  // ---------- ① 天赋上限 ----------
  const tal = await evalJS(`(function(){
    var X = window.VS.CODEX; if (!X) return {err:'no codex'};
    var t = X.TALENTS;
    return {
      count: t.length,
      maxes: t.map(function(d){ return d.max; }),
      costsOk: t.every(function(d){ return d.costs && d.costs.length === d.max; }),
      rising: t.every(function(d){ for(var i=1;i<d.costs.length;i++) if(d.costs[i]<=d.costs[i-1]) return false; return true; }),
      bonus8: X.talBonus({hand:8}).pickupMul,
      bonus3: X.talBonus({hand:3}).pickupMul,
      spent8: X.talSpent({hand:8})
    };
  })()`);
  console.log('  天赋：' + JSON.stringify(tal));
  ok('六项天赋上限全部提到 8', tal && tal.count === 6 && tal.maxes.every(m => m === 8), tal && JSON.stringify(tal.maxes));
  ok('★每项价目条数与上限一致（不半路假满级）', tal && tal.costsOk, tal && tal.costsOk);
  ok('★价格逐级递增', tal && tal.rising, tal && tal.rising);
  ok('★Lv8 加成按 8 级算（1.2 = 8×15%）', tal && Math.abs(tal.bonus8 - 1.2) < 1e-9, tal && tal.bonus8);
  ok('Lv3 加成仍是 0.45（没被高等级挤掉）', tal && Math.abs(tal.bonus3 - 0.45) < 1e-9, tal && tal.bonus3);

  // ---------- ② 打开图鉴，等立绘全部加载 ----------
  await evalJS('window.VS_LOBBY.openHall("codex"); true');
  for (let i = 0; i < 20; i++) {
    const n = await evalJS(`(function(){
      var imgs=Array.prototype.slice.call(document.querySelectorAll('.mob-list .mob-mini'));
      return imgs.filter(function(i){return i&&i.complete&&i.naturalWidth>0;}).length;
    })()`);
    if (n >= 21) break;
    await sleep(250);
  }
  const list = await evalJS(`(function(){
    var rows=Array.prototype.slice.call(document.querySelectorAll('.mob-list .mob-row'));
    var imgs=rows.map(function(r){return r.querySelector('.mob-mini');});
    return {
      rows: rows.length,
      loaded: imgs.filter(function(i){return i&&i.complete&&i.naturalWidth>0;}).length,
      minH: rows.length ? Math.min.apply(null, rows.map(function(r){return r.getBoundingClientRect().height;})) : 0,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  })()`);
  console.log('  图鉴列表：' + JSON.stringify(list));
  ok('★21 行妖物全部列出', list && list.rows === 21, list && list.rows);
  ok('★21 张立绘全部真实加载（不是碎图）', list && list.loaded === 21, list && list.loaded);
  ok('每行触摸目标 ≥44px', list && list.minH >= 44, list && list.minH);
  ok('桌面无横向滚动', list && list.overflowX <= 1, list && list.overflowX);

  // ---------- ③ 点第一行（僵尸）开详情 ----------
  await evalJS(`(function(){ var r=document.querySelector('.mob-list .mob-row'); if(!r) return false; r.click(); return true; })()`);
  await sleep(400);
  const detail = await evalJS(`(function(){
    var card=document.querySelector('.mob-card'); if(!card) return {err:'no card'};
    var img=card.querySelector('.mob-portrait img');
    var stats=Array.prototype.slice.call(card.querySelectorAll('.mob-stat')).map(function(s){
      return {k:s.querySelector('span').innerText, v:s.querySelector('b').innerText};
    });
    return {
      d: window.VS_LOBBY.mobDetail,
      name: card.querySelector('.mob-name').innerText,
      imgLoaded: !!(img && img.complete && img.naturalWidth>0),
      stats: stats,
      trait: card.querySelector('.mob-trait-tx').innerText,
      closeH: card.querySelector('.mob-x').getBoundingClientRect().height
    };
  })()`);
  console.log('  详情（僵尸）：' + JSON.stringify(detail));
  ok('点行弹出详情浮层', detail && !detail.err, detail && detail.err);
  ok('★详情大图真实加载', detail && detail.imgLoaded, detail && detail.imgLoaded);
  ok('详情名字正确', detail && detail.name === '僵尸', detail && detail.name);
  ok('★四项属性齐全（生命12/移速42/伤害5/体型11）', detail && JSON.stringify(detail.stats) === JSON.stringify([
    {k:'生命',v:'12'},{k:'移速',v:'42'},{k:'伤害',v:'5'},{k:'体型',v:'11'}
  ]), detail && JSON.stringify(detail.stats));
  ok('特性文案非空', detail && detail.trait && detail.trait.length > 0, detail && detail.trait);
  ok('关闭按钮 ≥44px', detail && detail.closeH >= 44, detail && detail.closeH);
  ok('调试句柄读到同一条详情', detail && detail.d && detail.d.id === 'corpse', detail && JSON.stringify(detail.d));

  // ---------- ④ 关闭 / 切换 ----------
  await evalJS('window.VS_LOBBY.closeMob(); true');
  await sleep(250);
  ok('★关闭按钮把浮层收掉', await evalJS('!document.querySelector(".mob-card")'));

  // 点另一只怪（妖王·罗睺），看属性是否切换成大数字
  await evalJS(`(function(){
    var rows=Array.prototype.slice.call(document.querySelectorAll('.mob-list .mob-row'));
    for(var i=0;i<rows.length;i++) if(rows[i].innerText.indexOf('罗睺')>=0){ rows[i].click(); return true; }
    return false;
  })()`);
  await sleep(400);
  const boss = await evalJS(`(function(){
    var d=window.VS_LOBBY.mobDetail;
    return d ? {id:d.id, hp:d.hp, dmg:d.dmg, tier:d.tierFull, trait:d.trait} : null;
  })()`);
  console.log('  详情（罗睺）：' + JSON.stringify(boss));
  ok('★切换到另一只怪后属性跟着变', boss && boss.id === 'blood_lord' && boss.hp === 3200 && boss.dmg === 30, boss && JSON.stringify(boss));
  ok('Boss 档位与光环特性都在', boss && boss.tier === '妖王' && boss.trait.indexOf('灼烧') >= 0, boss && JSON.stringify(boss));

  // 点遮罩空白处关闭（不能用 @click.self，走手写 target 比对）
  await evalJS(`(function(){
    var mask=document.querySelector('.mob-mask'); if(!mask) return false;
    mask.click(); return true;
  })()`);
  await sleep(250);
  ok('★点遮罩空白处也能关闭', await evalJS('!document.querySelector(".mob-card")'));

  // ---------- ④b 每日试炼页签（第 107 轮）----------
  // ★钉「不该发生的事」：日课说明必须写清联机不算，不能出现「联机也算」。
  await evalJS('window.VS_LOBBY.openHall("daily"); true');
  await sleep(350);
  const daily = await evalJS(`(function(){
    var box = document.querySelector('.hall-box');
    if (!box) return { err: 'no hall' };
    var tabs = Array.prototype.slice.call(box.querySelectorAll('.hall-tab')).map(function(b){ return b.textContent.trim(); });
    var row = box.querySelector('.hall-body .hall-row.ach');
    var st = window.VS_PROGRESS ? window.VS_PROGRESS.dailyTrialState() : null;
    return {
      tabs: tabs,
      text: (box.textContent || '').replace(/\\s+/g, ' '),
      row: row ? row.textContent.replace(/\\s+/g, ' ').trim() : '',
      state: st
    };
  })()`);
  console.log('  日课：' + JSON.stringify(daily));
  ok('★山海榜多出「日课」页签且当前选中', daily && !daily.err &&
    daily.tabs.indexOf('日课') >= 0 &&
    // ★调试句柄只暴露 hall.tab（不是 hallTab 本体），读错位置会假红。
    (await evalJS('window.VS_LOBBY.hall.tab')) === 'daily', daily && JSON.stringify(daily.tabs));
  ok('★日课页渲染今天日期与题面', daily && daily.state &&
    daily.text.indexOf(daily.state.day) >= 0 && daily.text.indexOf(daily.state.name) >= 0 &&
    daily.text.indexOf(daily.state.desc) >= 0, daily && daily.row);
  ok('★日课奖励说明写清「联机局不算」', daily && daily.text.indexOf('联机局不算') >= 0 &&
    daily.text.indexOf('当天只发一次') >= 0, daily && daily.text);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_daily_tab.png', Buffer.from(s.data, 'base64'));
  });

  // ---------- ④c 山海周历页签（第 108 轮）----------
  // ★钉「不该发生的事」：说明必须写清联机不算、同一阶本周只发一次；
  //   同时验证打开页签时 hallWeekly 真的算好了（不是空壳）。
  await evalJS('window.VS_LOBBY.openHall("weekly"); true');
  await sleep(350);
  const weekly = await evalJS(`(function(){
    var box = document.querySelector('.hall-box');
    if (!box) return { err: 'no hall' };
    var tabs = Array.prototype.slice.call(box.querySelectorAll('.hall-tab')).map(function(b){ return b.textContent.trim(); });
    var body = box.querySelector('.hall-body');
    var rows = body ? Array.prototype.slice.call(body.querySelectorAll('.hall-row.ach')) : [];
    var st = window.VS_PROGRESS && window.VS_PROGRESS.weeklyTrialState ? window.VS_PROGRESS.weeklyTrialState() : null;
    var hall = window.VS_LOBBY.hall;
    return {
      tabs: tabs,
      text: (box.textContent || '').replace(/\\s+/g, ' '),
      rows: rows.map(function(r){ return r.textContent.replace(/\\s+/g, ' ').trim(); }),
      state: st,
      hallWeekly: hall.weekly
    };
  })()`);
  console.log('  周历：' + JSON.stringify(weekly));
  ok('★山海榜多出「周历」页签且本周数据一次算好', weekly && !weekly.err &&
    weekly.tabs.indexOf('周历') >= 0 &&
    (await evalJS('window.VS_LOBBY.hall.tab')) === 'weekly' &&
    weekly.hallWeekly && weekly.state && weekly.hallWeekly.week === weekly.state.week,
    weekly && JSON.stringify(weekly.tabs));
  ok('★周历页渲染本周日期 / 题名 / 三阶进度',
    weekly && weekly.state && weekly.state.tiers.length === 3 &&
    weekly.rows.length === 4 &&
    weekly.text.indexOf(weekly.state.week) >= 0 &&
    weekly.text.indexOf(weekly.state.name) >= 0 &&
    weekly.text.indexOf(weekly.state.desc) >= 0, weekly && JSON.stringify(weekly.rows));
  ok('★周历说明写清「联机局不算」「同一阶本周只发一次」',
    weekly && weekly.text.indexOf('联机局不算') >= 0 &&
    weekly.text.indexOf('同一阶本周只发一次') >= 0 &&
    weekly.text.indexOf('联机局也算') < 0, weekly && weekly.text);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_weekly_tab.png', Buffer.from(s.data, 'base64'));
  });

  // ---------- ④d 山海月令页签（第 109 轮）----------
  // ★钉「不该发生的事」：说明必须写清联机不算、同一阶本月只发一次；
  //   同时验证打开页签时 hallSeason 真的算好了（不是被 CDP 序列化成 {} 的空壳）。
  await evalJS('window.VS_LOBBY.openHall("season"); true');
  await sleep(350);
  const season = await evalJS(`(function(){
    var box = document.querySelector('.hall-box');
    if (!box) return { err: 'no hall' };
    var tabs = Array.prototype.slice.call(box.querySelectorAll('.hall-tab')).map(function(b){ return b.textContent.trim(); });
    var body = box.querySelector('.hall-body');
    var rows = body ? Array.prototype.slice.call(body.querySelectorAll('.hall-row.ach')) : [];
    var st = window.VS_PROGRESS && window.VS_PROGRESS.seasonTrialState ? window.VS_PROGRESS.seasonTrialState() : null;
    var hall = window.VS_LOBBY.hall;
    return {
      tabs: tabs,
      text: (box.textContent || '').replace(/\\s+/g, ' '),
      rows: rows.map(function(r){ return r.textContent.replace(/\\s+/g, ' ').trim(); }),
      state: st,
      hallSeason: hall.season
    };
  })()`);
  console.log('  月令：' + JSON.stringify(season));
  ok('★山海榜多出「月令」页签且本月数据一次算好', season && !season.err &&
    season.tabs.indexOf('月令') >= 0 &&
    (await evalJS('window.VS_LOBBY.hall.tab')) === 'season' &&
    season.hallSeason && season.state && season.hallSeason.month === season.state.month,
    season && JSON.stringify(season.tabs));
  ok('★月令页渲染本月日期 / 题名 / 三阶纪录',
    season && season.state && season.state.tiers.length === 3 &&
    season.rows.length === 4 &&
    season.text.indexOf(season.state.month) >= 0 &&
    season.text.indexOf(season.state.name) >= 0 &&
    season.text.indexOf(season.state.desc) >= 0, season && JSON.stringify(season.rows));
  ok('★月令说明写清「联机局不算」「同一阶本月只发一次」',
    season && season.text.indexOf('联机局不算') >= 0 &&
    season.text.indexOf('同一阶本月只发一次') >= 0 &&
    season.text.indexOf('联机局也算') < 0, season && season.text);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_season_tab.png', Buffer.from(s.data, 'base64'));
  });

  // ---------- ④e 逐日誓页签（第 110 轮）----------
  // ★钉「不该发生的事」：说明必须写清断签从头算、联机不算、同一天多局只算一天；
  //   同时验证打开页签时 hallStreak 真算出来了（不是被 CDP 序列化成 {} 的空壳）。
  await evalJS('window.VS_LOBBY.openHall("streak"); true');
  await sleep(350);
  const streak = await evalJS(`(function(){
    var box = document.querySelector('.hall-box');
    if (!box) return { err: 'no hall' };
    var tabs = Array.prototype.slice.call(box.querySelectorAll('.hall-tab')).map(function(b){ return b.textContent.trim(); });
    var body = box.querySelector('.hall-body');
    var rows = body ? Array.prototype.slice.call(body.querySelectorAll('.hall-row.ach')) : [];
    var st = window.VS_PROGRESS && window.VS_PROGRESS.streakTrialState ? window.VS_PROGRESS.streakTrialState() : null;
    var hall = window.VS_LOBBY.hall;
    return {
      tabs: tabs,
      text: (box.textContent || '').replace(/\\s+/g, ' '),
      rows: rows.map(function(r){ return r.textContent.replace(/\\s+/g, ' ').trim(); }),
      state: st,
      hallStreak: hall.streak
    };
  })()`);
  console.log('  逐日：' + JSON.stringify(streak));
  ok('★山海榜多出「逐日」页签且连续数据一次算好', streak && !streak.err &&
    streak.tabs.indexOf('逐日') >= 0 &&
    (await evalJS('window.VS_LOBBY.hall.tab')) === 'streak' &&
    streak.hallStreak && streak.state && streak.hallStreak.days === streak.state.days,
    streak && JSON.stringify(streak.tabs));
  ok('★逐日页渲染今天日期 / 连续天数 / 三阶门槛',
    streak && streak.state && streak.state.tiers.length === 3 &&
    // 第 112 轮起逐日页多了一行「归山礼」，从 4 行变 5 行。
    streak.rows.length === 5 &&
    streak.text.indexOf(streak.state.day) >= 0 &&
    streak.text.indexOf('连续 ' + streak.state.days + ' 天') >= 0 &&
    streak.text.indexOf(String(streak.state.tiers[2].need)) >= 0, streak && JSON.stringify(streak.rows));
  ok('★逐日说明写清「断一天就从头算」「联机局不算」「同一天多局只算一天」',
    streak && streak.text.indexOf('断一天就从头算') >= 0 &&
    streak.text.indexOf('联机局不算') >= 0 &&
    streak.text.indexOf('同一天多局只算一天') >= 0 &&
    streak.text.indexOf('联机局也算') < 0, streak && streak.text);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_streak_tab.png', Buffer.from(s.data, 'base64'));
  });

  // ---------- ④f 妖谱初见（第 111 轮）----------
  // ★钉「不该发生的事」：图鉴页要显示首见进度，但不能多挤出一个页签；
  //   说明必须写清联机不算、同种只发一次；调试句柄必须是真数据不是 {}。
  await evalJS('window.VS_LOBBY.openHall("codex"); true');
  await sleep(350);
  const book = await evalJS(`(function(){
    var box = document.querySelector('.hall-box');
    if (!box) return { err: 'no hall' };
    var tabs = Array.prototype.slice.call(box.querySelectorAll('.hall-tab')).map(function(b){ return b.textContent.trim(); });
    var body = box.querySelector('.hall-body');
    var rows = body ? Array.prototype.slice.call(body.querySelectorAll('.hall-row.ach')) : [];
    var hit = null;
    for (var i = 0; i < rows.length; i++) if (rows[i].textContent.indexOf('妖谱初见') >= 0) hit = rows[i];
    var st = window.VS_PROGRESS && window.VS_PROGRESS.bestiaryTrialState ? window.VS_PROGRESS.bestiaryTrialState() : null;
    var hall = window.VS_LOBBY.hall;
    return {
      tabs: tabs,
      text: (box.textContent || '').replace(/\\s+/g, ' '),
      row: hit ? hit.textContent.replace(/\\s+/g, ' ').trim() : '',
      state: st,
      debug: hall.bestiary
    };
  })()`);
  console.log('  妖谱初见：' + JSON.stringify(book));
  ok('★图鉴页新增「妖谱初见」进度行，页签数量符合当前版本', book && !book.err &&
    book.tabs.length === 8 && book.row.indexOf('妖谱初见') >= 0 && book.row.indexOf('6 灵玉') >= 0,
    book && JSON.stringify(book.tabs));
  ok('★调试句柄读到真首见进度（不是被 CDP 序列化成 {} 的空壳）', book && book.debug &&
    book.state && book.debug.total === 21 && book.debug.done === book.state.done &&
    book.debug.reward === book.state.reward, book && JSON.stringify(book.debug));
  ok('★说明写清「联机局不算」「只发一次」，没有反向文案', book &&
    book.text.indexOf('联机局不算') >= 0 && book.text.indexOf('只发一次') >= 0 &&
    book.text.indexOf('联机局也算') < 0, book && book.text);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_book_tab.png', Buffer.from(s.data, 'base64'));
  });

  // ---------- ④g 归山礼（第 112 轮）----------
  // ★钉「不该发生的事」：说明必须写清同一天只发一次、联机不算也不改记录；
  //   调试句柄必须是真数据不是 {}；挂在逐日页里，页签数量符合当前版本。
  await evalJS('window.VS_LOBBY.openHall("streak"); true');
  await sleep(350);
  const comeback = await evalJS(`(function(){
    var box = document.querySelector('.hall-box');
    if (!box) return { err: 'no hall' };
    var tabs = Array.prototype.slice.call(box.querySelectorAll('.hall-tab')).map(function(b){ return b.textContent.trim(); });
    var body = box.querySelector('.hall-body');
    var hit = null;
    if (body) {
      var rows = Array.prototype.slice.call(body.querySelectorAll('.hall-row.ach'));
      // 「归山礼」是这一节的标题，「久别重逢」才是行名。
      for (var i = 0; i < rows.length; i++) if (rows[i].textContent.indexOf('久别重逢') >= 0) hit = rows[i];
    }
    var st = window.VS_PROGRESS && window.VS_PROGRESS.comebackTrialState ? window.VS_PROGRESS.comebackTrialState() : null;
    var hall = window.VS_LOBBY.hall;
    return {
      tabs: tabs,
      text: (box.textContent || '').replace(/\\s+/g, ' '),
      row: hit ? hit.textContent.replace(/\\s+/g, ' ').trim() : '',
      state: st,
      debug: hall.comeback
    };
  })()`);
  console.log('  归山礼：' + JSON.stringify(comeback));
  ok('★逐日页新增「归山礼」进度行，页签数量符合当前版本', comeback && !comeback.err &&
    comeback.tabs.length === 8 && comeback.text.indexOf('归山礼') >= 0 &&
    comeback.row.indexOf('久别重逢') >= 0,
    comeback && JSON.stringify(comeback.tabs));
  ok('★调试句柄读到真归山礼状态（不是被 CDP 序列化成 {} 的空壳）', comeback && comeback.debug &&
    comeback.state && comeback.debug.reward === 40 && comeback.debug.need === 3 &&
    comeback.debug.day === comeback.state.day, comeback && JSON.stringify(comeback.debug));
  ok('★说明写清「同一天只发一次」「联机局不算也不改记录」，没有反向文案', comeback &&
    comeback.text.indexOf('同一天只发一次') >= 0 &&
    comeback.text.indexOf('联机局不算也不改记录') >= 0 &&
    comeback.text.indexOf('联机局也算') < 0, comeback && comeback.text);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_comeback_tab.png', Buffer.from(s.data, 'base64'));
  });

  // ---------- ④h 斗将台（第 113 轮）----------
  // ★钉「不该发生的事」：说明必须写清同一阶本届只发一次、联机不算；
  //   调试句柄必须是真数据不是 {}；新增页签后总数与当前版本一致。
  await evalJS('window.VS_LOBBY.openHall("duel"); true');
  await sleep(350);
  const duel = await evalJS(`(function(){
    var box = document.querySelector('.hall-box');
    if (!box) return { err: 'no hall' };
    var tabs = Array.prototype.slice.call(box.querySelectorAll('.hall-tab')).map(function(b){ return b.textContent.trim(); });
    var body = box.querySelector('.hall-body');
    var hit = null;
    if (body) {
      var rows = Array.prototype.slice.call(body.querySelectorAll('.hall-row.ach'));
      for (var i = 0; i < rows.length; i++) if (rows[i].textContent.indexOf('击败挑战者') >= 0) hit = rows[i];
    }
    var st = window.VS_PROGRESS && window.VS_PROGRESS.duelTrialState ? window.VS_PROGRESS.duelTrialState() : null;
    var hall = window.VS_LOBBY.hall;
    return {
      tabs: tabs,
      text: (box.textContent || '').replace(/\\s+/g, ' '),
      row: hit ? hit.textContent.replace(/\\s+/g, ' ').trim() : '',
      state: st,
      debug: hall.duel
    };
  })()`);
  console.log('  斗将台：' + JSON.stringify(duel));
  ok('★山海榜新增「斗将」页签，页面渲染出本届进度与三阶', duel && !duel.err &&
    duel.tabs.length === 8 && duel.tabs.indexOf('斗将') >= 0 &&
    duel.row.indexOf('击败挑战者') >= 0 && duel.text.indexOf('28 天一届') >= 0,
    duel && JSON.stringify(duel.tabs));
  ok('★调试句柄读到真斗将台状态（不是被 CDP 序列化成 {} 的空壳）', duel && duel.debug &&
    duel.state && duel.debug.days === 28 && duel.debug.tiers.length === 3 &&
    duel.debug.cycle === duel.state.cycle && duel.debug.cycleName === duel.state.cycleName,
    duel && JSON.stringify(duel.debug));
  ok('★说明写清「同一阶本届只发一次」「联机局不算」，没有反向文案', duel &&
    duel.text.indexOf('同一阶本届只发一次') >= 0 && duel.text.indexOf('联机局不算') >= 0 &&
    duel.text.indexOf('联机局也算') < 0, duel && duel.text);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_duel_tab.png', Buffer.from(s.data, 'base64'));
  });

  // ---------- ⑤ 390px 窄屏 ----------
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await evalJS('window.VS_LOBBY.openHall("codex"); true');
  await sleep(500);
  const tabsNarrow = await evalJS(`(function(){
    var ts=Array.prototype.slice.call(document.querySelectorAll('.hall-box .hall-tab'));
    var tops=ts.map(function(b){ return Math.round(b.getBoundingClientRect().top); });
    return { n: ts.length, span: tops.length ? (Math.max.apply(null,tops)-Math.min.apply(null,tops)) : 999 };
  })()`);
  ok('★390px 下八个山海榜页签仍在同一行（斗将没挤折行）',
    tabsNarrow && tabsNarrow.n === 8 && tabsNarrow.span <= 1, tabsNarrow && JSON.stringify(tabsNarrow));
  await evalJS(`(function(){ var r=document.querySelector('.mob-list .mob-row'); if(r) r.click(); return true; })()`);
  await sleep(300);
  const narrow = await evalJS(`(function(){
    var card=document.querySelector('.mob-card');
    return {
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cardW: card ? Math.round(card.getBoundingClientRect().width) : 0,
      portW: window.innerWidth,
      statsCols: card ? getComputedStyle(card.querySelector('.mob-stats')).gridTemplateColumns.split(' ').length : 0
    };
  })()`);
  console.log('  窄屏：' + JSON.stringify(narrow));
  ok('390px 窄屏无横向滚动', narrow && narrow.overflowX <= 1, narrow && narrow.overflowX);
  ok('详情卡不超出视口', narrow && narrow.cardW <= narrow.portW, narrow && JSON.stringify(narrow));
  ok('四项属性在窄屏仍是四列', narrow && narrow.statsCols === 4, narrow && narrow.statsCols);

  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_codex_narrow.png', Buffer.from(s.data, 'base64'));
  });
  await evalJS('window.VS_LOBBY.closeMob(); window.VS_LOBBY.closeHall(); true');
  await sleep(200);
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1, mobile: false });
  await evalJS('window.VS_LOBBY.openHall("codex"); true');
  await sleep(400);
  await evalJS(`(function(){ var r=document.querySelector('.mob-list .mob-row'); if(r) r.click(); return true; })()`);
  await sleep(300);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => {
    require('node:fs').writeFileSync(TMP + '/vs_codex_detail.png', Buffer.from(s.data, 'base64'));
  });

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  console.log('截图：' + TMP + '/vs_codex_detail.png, ' + TMP + '/vs_codex_narrow.png');
  ws.close(); child.kill();
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) { console.error(e); process.exit(1); });
