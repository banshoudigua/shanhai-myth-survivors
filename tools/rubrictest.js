// tools/rubrictest.js —— 评分标准公开页回归
//
// ============================================================
// 这一页有两个会静默坏掉的地方，所以分两层测
// ============================================================
// ① 数据层（public/js/rubric-data.js）
//    - 权重之和必须恰好 1：改权重忘配平，加权总分口径就歪了，页面上却看不出。
//    - 每轮 total 必须等于「按其各维分数重算的加权值」：
//      手改总分注水（比如 62.5 写成 78）在页面上完全正常，只有重算才抓得住。
//    - 档位必须覆盖 0~100 无空洞：否则某些分数落不到任何一档，页面显示空档。
// ② 页面层（/rubric）
//    - 必须 200，且**不能**返回大厅页（别名配错时会「打得开但打开的是别的页」，
//      比 404 难查得多）。
//    - 大厅首页必须有入口链接：页面能打开但没人能找到 = 等于没做。
//
// 用法：node tools/rubrictest.js [端口]
// 注意：必须带端口跑（本机 3000 常被别的服务占着），例如 node tools/rubrictest.js 3031

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PORT = String(process.argv[2] || 3031);
const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;

function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('  PASS  ' + name);
    return;
  }
  fail++;
  console.log('  FAIL  ' + name + (detail === undefined ? '' : '  →  ' + JSON.stringify(detail)));
}

// 只发 GET，拿到完整正文；出错也 resolve，交给断言去判（不中断整轮）
function get(pathname) {
  return new Promise(function (resolve) {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname }, function (res) {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { body += c; });
      res.on('end', function () {
        resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: body });
      });
    });
    req.on('error', function (e) {
      resolve({ status: 0, type: '', body: '', err: String(e && e.message) });
    });
    req.setTimeout(6000, function () { req.destroy(); });
  });
}

// 在沙箱里跑数据文件，模拟浏览器给它的 window
function loadData() {
  const file = path.join(ROOT, 'public/js/rubric-data.js');
  const src = fs.readFileSync(file, 'utf8');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'rubric-data.js' });
  return sandbox.window.VS_RUBRIC;
}

// 按权重重算某一轮的分数（保留 1 位小数，与页面口径一致）
function rescore(R, scores) {
  let sum = 0;
  R.dims.forEach(function (d) {
    const v = typeof scores[d.code] === 'number' ? scores[d.code] : 0;
    sum += d.weight * v;
  });
  return Math.round(sum * 100) / 10;
}

function isDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

async function main() {
  console.log('== 评分标准公开页回归（端口 ' + PORT + '） ==');

  // ---------- ① 数据层 ----------
  const R = loadData();

  ok('数据文件挂出 window.VS_RUBRIC', !!R && typeof R === 'object');

  if (!R) {
    console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
    process.exit(1);
  }

  ok('★维度恰好 8 个（权重表改结构必须同步改页面）', Array.isArray(R.dims) && R.dims.length === 8, R.dims && R.dims.length);

  const codes = (R.dims || []).map(function (d) { return d.code; }).join('');
  ok('维度代号顺序为 A~H 且不重复', codes === 'ABCDEFGH', codes);

  // ★不该发生：改权重没配平。容差只留给浮点误差，不是给「差一点」开后门。
  const wSum = (R.dims || []).reduce(function (a, d) { return a + d.weight; }, 0);
  ok('★★权重之和恰好为 1.00（否则加权总分口径失真）', Math.abs(wSum - 1) < 1e-9, wSum);

  ok('每个维度都有名称/满分标准/低分典型/正权重',
    (R.dims || []).every(function (d) {
      return d.name && d.full && d.low && typeof d.weight === 'number' && d.weight > 0 && d.weight < 1;
    }));

  ok('每个维度的权重都是两位小数可读（0.05 的整数倍）',
    (R.dims || []).every(function (d) { return Math.abs(d.weight * 100 - Math.round(d.weight * 100)) < 1e-9; }));

  // 档位：阈值必须严格递减、末档到 0，且相邻两档之间不能有空档
  // ★这里判的是「区间连续」而不是「每档差 1」——85→70 是正常的阈值间距，
  //   真正的坏情况是 85→70 之后又从 40 起跳（70~41 落不到任何一档）。
  const bands = R.bands || [];
  let bandsOk = bands.length >= 3;
  for (let i = 0; i < bands.length; i++) {
    if (i === 0 && bands[i].min !== 85) bandsOk = false;
    // 必须严格递减，否则区间重叠或顺序反了
    if (i > 0 && bands[i].min >= bands[i - 1].min) bandsOk = false;
    // 上一档的下界减 1 就是本档上界；它必须 >= 本档下界，否则中间空一段
    if (i > 0 && bands[i - 1].min - 1 < bands[i].min) bandsOk = false;
    if (!bands[i].label || !bands[i].desc) bandsOk = false;
  }
  if (bands.length && bands[bands.length - 1].min !== 0) bandsOk = false;
  ok('★档位从 85 起严格递减到 0，覆盖 0~100 无空洞', bandsOk, bands.map(function (b) { return b.min; }));

  // 综合分
  const cd = (R.composite && R.composite.dims) || {};
  const cdOk = (R.dims || []).every(function (d) {
    return typeof cd[d.code] === 'number' && cd[d.code] >= 0 && cd[d.code] <= 10;
  });
  ok('当前综合分八维齐全且在 0~10 内', cdOk, cd);

  const compScore = rescore(R, cd);
  ok('★综合分落在 0~100（由八维加权算出，不是手填）', compScore >= 0 && compScore <= 100, compScore);

  // 逐轮记录
  const rounds = R.rounds || [];
  ok('至少有一条逐轮记录', rounds.length >= 1, rounds.length);

  ok('逐轮记录按轮次倒序（最新的在最上面）',
    rounds.every(function (r, i) { return i === 0 || rounds[i - 1].round > r.round; }),
    rounds.map(function (r) { return r.round; }));

  let scoreShapeOk = true;
  let totalHonestOk = true;
  let badRound = null;
  rounds.forEach(function (r) {
    const s = r.scores || {};
    const shape = (R.dims || []).every(function (d) {
      return typeof s[d.code] === 'number' && s[d.code] >= 0 && s[d.code] <= 10;
    });
    if (!shape) { scoreShapeOk = false; badRound = badRound || r.round; }
    // ★★不该发生：总分被手改注水。重算值与记录值必须一致（容差 0.05 只给四舍五入）。
    const calc = rescore(R, s);
    if (Math.abs(calc - r.total) > 0.05) { totalHonestOk = false; badRound = badRound || r.round; }
  });

  ok('★每轮八维分数齐全且在 0~10 内', scoreShapeOk, badRound);
  ok('★★每轮总分等于按其各维分数重算的加权值（防手改注水）', totalHonestOk, badRound);

  ok('每轮都有标题/日期/结论/强项/弱项/经验',
    rounds.every(function (r) {
      return r.name && isDateStr(r.date) && r.summary && r.strengths && r.weaknesses && r.lesson;
    }));

  // 规则：上限 8 条，且不许是空话
  const rules = R.rules || [];
  ok('★已生效规则 1~8 条（超过 8 条说明没做淘汰）', rules.length >= 1 && rules.length <= 8, rules.length);
  ok('每条规则都是可判定的长句（不少于 15 字）',
    rules.every(function (s) { return typeof s === 'string' && s.length >= 15; }));

  ok('更新时间是合法日期', isDateStr(R.updated), R.updated);
  ok('标题与简介非空', !!R.title && !!R.subtitle && !!R.intro);

  // ---------- ② 页面层 ----------
  const page = await get('/rubric');
  ok('/rubric 返回 200', page.status === 200, page.status + ' ' + (page.err || ''));

  const pageHtml = page.body || '';
  ok('/rubric 的 Content-Type 是 HTML', /text\/html/i.test(page.type), page.type);

  // ★★不该发生：别名配错，打 /rubric 却返回了大厅页（能打开、但打开的是别的页）
  ok('★★/rubric 返回的是评分页而不是大厅页（别名不许错配）',
    pageHtml.indexOf('评分标准 · 山海神话传') >= 0 && pageHtml.indexOf('局域网合作生存') < 0);

  ok('/rubric 正文不是 404 占位', pageHtml.indexOf('404 Not Found') < 0);

  ok('/rubric 引用了数据文件 rubric-data.js', pageHtml.indexOf('/js/rubric-data.js') >= 0);
  ok('/rubric 带 v-cloak（未渲染前不闪模板）', pageHtml.indexOf('v-cloak') >= 0);
  ok('/rubric 页面上有「评分维度」「已生效规则」两节',
    pageHtml.indexOf('评分维度') >= 0 && pageHtml.indexOf('已生效规则') >= 0);

  const direct = await get('/rubric.html');
  ok('/rubric.html 直连也能开（脚本与收藏用真实路径）', direct.status === 200, direct.status);

  const dataJs = await get('/js/rubric-data.js');
  ok('/js/rubric-data.js 返回 200 且含 VS_RUBRIC',
    dataJs.status === 200 && dataJs.body.indexOf('VS_RUBRIC') >= 0, dataJs.status);

  const home = await get('/');
  ok('★大厅首页有 /rubric 入口链接（页面能开但找不到 = 等于没做）',
    home.status === 200 && home.body.indexOf('href="/rubric"') >= 0, home.status);

  ok('大厅入口的文字是「评分标准」', home.body.indexOf('评分标准</a>') >= 0);

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
}

main();
