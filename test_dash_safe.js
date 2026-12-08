// 验证：物流门口大屏 · 保密版（物流门口大屏.html）
// ---------------------------------------------------------------------------
// ★ 这一屏存在的唯一理由就是"保密"，所以本文件的核心只有一件事：
//   证明「数据里明明有客户名，但屏幕上一个字都不显示」。
//   因此断言全部从**整页渲染结果**上查（outerHTML / textContent），而不是只看
//   某个字段有没有被引用 —— 后者漏得掉"换个地方又渲染出来"这种情况。
//
//   ① 整页任何位置（表格、页脚、标题、标签属性、<title>）都不出现客户名
//      —— 包括"查不到代码"这条最容易漏的路径
//   ② 送达方那一列显示的是「送达方代码」，三级来源依次生效
//   ②-b 单号独占一列；后面的计划员姓名**真名显示**（2026-09-23 老板要求恢复姓名，打码已删）
//   ③ 整页没有物流列、不出现任何承运公司名
//   ④ ★ 没有物料库时照样不显示名字（只是全部显示占位）—— 最关键的一条
//   ⑤ 只读（门岗改不了进度）、排序与 KPI 沿用 scan-lib 的同一份口径
//   ⑥ 内部看板（物流大屏.html）那一屏仍带名称，但已写明「勿摆门口」
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const MIRROR = 'D:/桌面/生产管理客户端/';
const FILE = MIRROR + '物流门口大屏.html';
const SCANLIB = fs.readFileSync(MIRROR + 'scan-lib.js', 'utf8');
const html = fs.readFileSync(FILE, 'utf8');
const INNER = fs.readFileSync(MIRROR + '物流大屏.html', 'utf8');

console.log('被测文件：' + FILE + '\n');

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m); } }
const eq = (a, b, m) => ok(String(a) === String(b), m + '（实际：' + JSON.stringify(a) + '）');

// 日期按"真实的今天"相对算：页面用系统当天，写死日期的话跑测试那天整片对不上
function ymdAgo(off){
  const d = new Date(); d.setDate(d.getDate() + off);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
const TODAY = ymdAgo(0);
console.log('（今天是 ' + TODAY + '）\n');

// 客户名故意取长且独特：一旦漏到屏幕上，字符串检索一定能抓到。
// 另配"前两个字"做更严的检索，防止只漏了一部分。
const CU = { a: '甲运输有限公司', b: '乙物资贸易中心', c: '丙重工集团股份', d: '丁科技发展有限' };
const CU2 = [CU.a, CU.b, CU.c, CU.d];
const CU_SHORT = ['甲运输', '乙物资', '丙重工', '丁科技'];
const LOGI = ['顺达物流', '安捷货运'];

// 物料库：只有乙的型号和丙的送达方名称各配了一条代码
const DBROWS = [
  { code: 'M1', model: 'AX-1', customer: CU.b, custcode: 'C2002', logistics: LOGI[0] },
  { code: 'M3', model: 'CX-3', customer: CU.c, custcode: 'C3003', logistics: LOGI[0] },
];

// 四条行分别验证「代码的三个来源 + 查不到」：
//   甲 = 记录里已经刻好 custcode（型号 AX-1 在库里其实对应 C2002，必须仍以记录为准）
//   乙 = 靠型号 AX-1 匹配到 C2002
//   丙 = 型号 ZZ-9 库里没有 → 退回按送达方名称匹配到 C3003
//   丁 = 两个都查不到 → 只能显示占位
const REC = { id: 9, no: 'F-009', planner: '张三', rows: [
  { shipdate: TODAY, customer: CU.a, model: 'AX-1', qty: '100', ton: '1.0', logistics: LOGI[0], custcode: 'C9001' },
  { shipdate: TODAY, customer: CU.b, model: 'AX-1', qty: '200', ton: '2.0', logistics: LOGI[1] },
  { shipdate: TODAY, customer: CU.c, model: 'ZZ-9', qty: '300', ton: '3.0', logistics: LOGI[0] },
  { shipdate: TODAY, customer: CU.d, model: 'NOPE', qty: '400', ton: '4.0', logistics: LOGI[1] },
]};
const T = 1757916000000;
const CK = (c, d) => c + '|' + d;
// 进度各不相同 → 排序结果完全确定（3+车到 / 2 / 1 / 0），不依赖中文排序规则
const PROG = { i9: {
  [CK(CU.a, TODAY)]: { s: 3, t: T, car: 1, ct: T, u: T, by: '管理员', rv: 5 },
  [CK(CU.b, TODAY)]: { s: 2, t: T, car: 0, ct: 0, u: T, by: '发货员', rv: 4 },
  [CK(CU.c, TODAY)]: { s: 1, t: T, car: 0, ct: 0, u: T, by: '发货员', rv: 3 },
  [CK(CU.d, TODAY)]: { s: 0, t: 0, car: 0, ct: 0, u: 0, by: '', rv: 0 },
}};

function boot(opts) {
  opts = opts || {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
  const pushed = [], guards = [], pulled = [];
  const dom = new JSDOM(html, {
    url: 'https://example.com/物流门口大屏.html',
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.CloudSync = {
        init: () => {}, ready: () => true, configured: () => true, setStatus: () => {}, bindStatus: () => {},
        guard: (k, fn) => { guards.push({ key: k, fn: fn }); },
        pull: () => Promise.resolve(null),
        pullResult: (k) => {
          pulled.push(k);
          if (k === 'shipping_plans_v1') return Promise.resolve({ ok: true, value: opts.records !== undefined ? opts.records : [REC] });
          if (k === 'shipping_progress_v1') return Promise.resolve({ ok: true, value: opts.prog !== undefined ? opts.prog : PROG });
          if (k === 'shipping_db_v1') return Promise.resolve({ ok: true, value: opts.db !== undefined ? opts.db : DBROWS });
          return Promise.resolve({ ok: true, value: null });
        },
        // ★ 大屏是只读的：这里一旦被调到就是 bug
        push: (k, v) => { pushed.push({ key: k, value: v }); return Promise.resolve(true); },
      };
      w.eval(SCANLIB);
      w.confirm = () => true; w.alert = () => {};
    },
  });
  dom.__pushed = pushed; dom.__guards = guards; dom.__pulled = pulled;
  // jsdom 的坑：beforeParse 里 document.documentElement 还是 null，
  // 全屏桩必须等 JSDOM 构造完再打（toggleFs 是点的时候才读，来得及）
  const w = dom.window;
  w.__fs = 0;
  w.document.documentElement.requestFullscreen = () => {
    w.__fs++; w.document.fullscreenElement = w.document.documentElement;
    w.document.dispatchEvent(new w.Event('fullscreenchange')); return Promise.resolve();
  };
  w.document.exitFullscreen = () => {
    w.__fs--; w.document.fullscreenElement = null;
    w.document.dispatchEvent(new w.Event('fullscreenchange')); return Promise.resolve();
  };
  w.__codesOpened = 0;
  // 「两个码」按钮已从这一屏移除（现场不需要它；打印码走管理端）。
  // 这里仍旧打桩，是为了万一将来它又被加回来，下面的断言能立刻发现。
  try { w.ScanLib.openCodesModal = () => { w.__codesOpened++; }; } catch(e){}
  return dom;
}
const settle = () => new Promise(r => setTimeout(r, 120));
const trs = (w) => Array.from(w.document.querySelectorAll('#tbody tr'));
const codesOf = (w) => trs(w).map(t => (t.querySelector('.cust') || { textContent: '' }).textContent.trim());
const kpi = (w, i) => { const k = w.document.querySelectorAll('#kpis .kpi')[i]; return { v: k.querySelector('b').textContent, l: k.querySelector('span').textContent, cls: k.className }; };

(async function main(){

  /* ============ 源码级：渲染路径上不许有客户名 ============ */
  console.log('【源码级：这一屏的渲染路径不许碰客户名】');
  ok(!/(esc|raw)\s*\(\s*r\.customer\s*\)/.test(html), '没有 esc(r.customer) / raw(r.customer) —— 客户名不会被写进页面');
  ok(!/\+\s*r\.customer\s*\+/.test(html), '没有直接把 r.customer 拼进字符串');
  // ★ 2026-10-19 rowHtml 多了行号参数 i（印序号用），正则要跟着改，否则取不到函数体、
  //   下面「rowHtml 里连 customer 都没出现」这条会假失败（body 为空当然匹配不到）
  const rowBody = (html.match(/function rowHtml\(r, i\)\{[\s\S]*?\n\}/) || [''])[0];
  ok(!!rowBody, '取到了 rowHtml 函数体（能查才说明下面那条断言是真的）');
  ok(rowBody && !/customer/i.test(rowBody), '★ rowHtml 里连 customer 这个词都没出现（渲染路径彻底隔绝客户名）');
  ok(!/class="logi/.test(html) && !/\.logi\b/.test(html), '内部看板那个「物流」徽章样式已整块移除');
  // ★ 只查 <thead> 区块：注释里出现"客户 / 送达方"是允许的（那是给人看的说明），
  //   真正要守的是"表头里有没有这一列"。用全文检索会把注释一起算进去，属于误报。
  const theadHtml = (html.match(/<thead>[\s\S]*?<\/thead>/) || [''])[0];
  ok(!!theadHtml, '取到了 <thead> 区块（能查才说明下面这条断言是真的）');
  ok(!/物流/.test(theadHtml), '表头里没有「物流」这一列');
  ok(!/客户/.test(theadHtml), '表头里没有「客户」字样（已换成「送达方代码」）');
  ok(/保密/.test(html) && /secbadge/.test(html), '页面里写明了这是保密版（顶部有徽章）');

  /* ============ ① 整页不出现送达方名称 ============ */
  console.log('\n【① 保密硬约束：整页任何位置都不出现送达方名称】');
  const dom = boot();
  await settle();
  const w = dom.window, d = w.document;
  eq(trs(w).length, 4, '4 行都在屏上（保密不影响显示）');
  const full = d.documentElement.outerHTML;
  CU2.forEach(n => ok(full.indexOf(n) < 0, '整页（含标签属性 / <title>）找不到「' + n + '」'));
  CU_SHORT.forEach(n => ok(full.indexOf(n) < 0, '  连前两个字都搜不到：「' + n + '」'));
  LOGI.forEach(n => ok(full.indexOf(n) < 0, '整页找不到承运公司「' + n + '」（物流列已去掉）'));
  ok(CU2.some(n => JSON.stringify(PROG).indexOf(n) >= 0), '（对照）进度数据里确实带着客户名 —— 所以上面的"找不到"是真的藏住了，不是没数据');

  /* ============ ② 送达方代码 + 三级来源 ============ */
  console.log('\n【② 送达方那一列显示代码；三级来源依次生效】');
  const ths = Array.from(d.querySelectorAll('#tbl thead th')).map(t => t.textContent.trim());
  eq(ths.length, 9, '表头 9 列（2026-10-19 最左边加序号列；2026-09-24 车辆列与工序更新列换位）');
  eq(ths.join(' / '), '序号 / 送达方代码 / 吨位 / 单号 / 工序 / 车辆 / 品一质保书 / 工序更新 / 车辆更新', '★ 列名与顺序（2026-10-19 最左边加序号列，与内部大屏一致）');
  const codes = codesOf(w);
  eq(codes[0], 'C9001', '① 记录里已经刻好的代码 C9001 直接显示（发布那一刻写进记录的那份）');
  eq(codes[1], 'C2002', '② 型号 AX-1 → 物料库查到 C2002');
  eq(codes[2], 'C3003', '③ 型号对不上时，按送达方名称查到 C3003');
  eq(codes[3], '未编代码', '④ 两处都查不到的 → 显示占位「未编代码」');
  eq(codes.filter(c => c === 'C2002').length, 1, '★ 记录里已有代码的行**不会**被物料库的值改写（记录优先，库里 AX-1 也是 C2002）');
  ok(!/C2002/.test(codes[0]) , '  第一行拿的是记录里的 C9001，不是库里的');

  /* ============ ②-b 单号另起一列，计划员姓名真名显示（2026-09-23 恢复姓名） ============ */
  console.log('\n【②-b 单号独立成一列；名字恢复显示（2026-09-24 用户要求）】');
  const noCells = Array.from(d.querySelectorAll('#tbody tr .no')).map(n => n.textContent.trim());
  eq(noCells.length, 4, '每行都有「单号」格');
  eq(noCells[0], 'F-009·张三', '★ 名字恢复显示（2026-09-24 用户要求）：单号后面跟着计划员');
  ok(noCells.every(t => t === 'F-009·张三'), '  四行格式一致（同一张计划，单号+计划员相同）');
  ok(d.documentElement.outerHTML.indexOf('张三') >= 0, '★ 计划员姓名恢复上屏（2026-09-24 用户要求；经手人真名仍在「工序更新」列）');
  ok(Array.from(d.querySelectorAll('#tbody tr')).every(t => !!t.children[6].querySelector('.bzoff, .bzon')), '★ 品一质保书列（第 7 格）：未确认/已备好 两态都在');
  ok(!/class="mk"/.test(html) && !/\.no \.mk\{/.test(html), '  打码星号的独立样式 .mk 已整块删掉');
  ok(!/class="star"/.test(html) && !/\.no \.star\{/.test(html), '★ 旧的「名字后面一律挂 *」写法也不存在');
  ok(rowBody.indexOf('r.planner') >= 0, '  源码级：rowHtml 输出 r.planner（2026-09-24 恢复显示）');
  ok(codes.every(c => c.indexOf('F-009') < 0 && c.indexOf('张') < 0), '★ 送达方代码列里再没有单号 / 人名（两件事彻底分开）');
  eq(Array.from(d.querySelectorAll('#tbody tr')).map(t => t.children.length).join(','), '9,9,9,9', '★ 每行都是 9 个格（与表头对上；2026-10-19 加序号列）');

  /* ②-c「工序更新 / 车辆更新」两列分家（2026-09-21）：
   门口列序（2026-10-19 加序号列）：序号(0) · 送达方代码(1) · 吨位(2) · 单号(3) · 工序(4)
     · 车辆(5) · 品一质保书(6) · 工序更新(7) · 车辆更新(8)
     工序更新只报四道工序的进度时间（经手人真名，2026-09-23 恢复姓名）；车辆更新只报司机签到（车到）。 */
  console.log('\n【②-c 工序更新只报工序；车辆更新只报司机签到】');
  const supds = Array.from(d.querySelectorAll('#tbody tr')).map(t => t.children[7].textContent.trim());
  const cupds = Array.from(d.querySelectorAll('#tbody tr')).map(t => t.children[8].textContent.trim());
  ok(supds.every(s => /工序|还没动/.test(s)), '  每行「工序更新」=「工序 时间·经手人」或「还没动」');
  ok(supds.every(s => s.indexOf('车到') < 0), '★ 「工序更新」里绝不出现「车到」（车辆信息分家了）');
  ok(cupds[0].indexOf('车到') === 0, '★ 车已到的行「车辆更新」= 车到 时间（司机扫码签到才有）');
  ok(cupds.slice(1).every(s => /还没签到/.test(s)), '  没签到的行显示「还没签到」');
  ok(cupds.every(s => s.indexOf('工序') < 0), '  「车辆更新」里绝不出现「工序」字样');
  ok(supds.join('|').indexOf('管理员') >= 0, '★ 门口屏「工序更新」里的经手人显示真名（管理员 不再打码，2026-09-23 恢复姓名）');
  ok(/TM_R_MIN = 0\.55[\s\S]*?function fitUpdFont/.test(html) && /td:nth-child\(8\),td:nth-child\(9\)/.test(html), '★ 时间两列自动缩字号（单行放得下，不换行不截断；2026-10-19 序号列插入后索引右移）');

  /* ============ ②-d 序号列（2026-10-19 用户要求：门口大屏也加） ============ */
  console.log('\n【②-d 序号列：只做行锚点，不泄露客户名】');
  const seqs = Array.from(d.querySelectorAll('#tbody tr td.idx .n')).map(n => n.textContent.trim());
  eq(seqs.join(','), '1,2,3,4', '★ 序号逐行递增（1..4，与表格顺序一致）');
  ok(Array.from(d.querySelectorAll('#tbody tr td.idx')).every(td => /^\s*\d+\s*$/.test(td.textContent)),
    '★ 序号格里只有数字（纯行锚点，不夹带任何别的信息）');
  ok(Array.from(d.querySelectorAll('#tbody tr td.idx')).every(td => td.className === 'idx'),
    '  序号格带 idx 类（样式与 nth-child 索引都靠它定位）');
  ok(!/idx[^>]*>[^<]*客户/.test(html), '★ 序号列名就叫「序号」，不含客户字样');
  ok(/tbody td\.idx \.n\{[^}]*ui-monospace/.test(html), '  序号是等宽字体（数字不串行）');
  ok(/tbody td\.idx \.n\{[^}]*line-height:1\.25/.test(html), '  ★ 胶囊高度受控（line-height 1.25）—— 顶高行会让 fitCodeFont 的代码字号再也放不大');
  ok(/tbody tr\.st0 td\.idx \.n\{/.test(html) && /tbody tr\.done td\.idx \.n\{/.test(html),
    '★ 序号胶囊跟着行状态换色（★ 注意 tbody 必须在 tr 前面：tbody 是 tr 的祖先，写成后代就永远选不中）');
  ok(!/tr\.st\d tbody td\.idx/.test(html) && !/tr\.done tbody td\.idx/.test(html),
    '★ 反向自检：不存在把 tbody 写在 tr 后面的选择器（那类写法永远不命中，2026-10-19 真浏览器实锤过）');
  const thIdx = d.querySelector('#tbl thead th.idx');
  ok(!!thIdx && thIdx.textContent.trim() === '序号', '  表头第一格是「序号」');
  const cols = (html.match(/<col style="width:([\d.]+)%">/g) || []).map(x => parseFloat(x.match(/([\d.]+)%/)[1]));
  eq(cols.length, 9, '  colgroup 有 9 个 col（与表头对上）');
  ok(Math.abs(cols.reduce((a, b) => a + b, 0) - 100) < 0.01, '  ★ 列宽合计仍 100%（浏览器才不会把多出来的宽度摊到某一列上）');
  eq(cols[0], 5, '  序号列 5% 窄列（不跟代码列抢地方）');
  ok(!rowBody.match(/customer/i), '  ★ 保密口径复查：加了序号列之后，rowHtml 里依然没有 customer');
  ok(Array.from(d.querySelectorAll('#tbody tr')).every(t => !t.children[0].textContent.match(/[\u4e00-\u9fa5]/)),
    '★ 序号列整列不含任何中文（渲染结果层面再验一次保密）');

  /* 打码已按老板要求移除（2026-09-23）：页面里不应再有任何打码函数 */
  ok(typeof w.maskName === 'undefined', '页面里已没有 maskName 函数（打码逻辑彻底删除）');
  ok(typeof w.maskNameHtml === 'undefined', '页面里已没有 maskNameHtml 函数');

  /* ============ ③ 排序 / 分色 / KPI 沿用同一份口径 ============ */
  console.log('\n【③ 排序、分色、KPI 与内部看板同一份口径（scan-lib）】');
  eq(trs(w).map(t => t.className.trim()).join(','), 'done,st2,st1,st0', '完成工序最多的置顶，四道工序四色');
  const rows = w.ScanLib.boardRows([REC], PROG);
  const st = w.ScanLib.boardStats(rows);
  eq(d.querySelectorAll('#kpis .kpi').length, 6, '正好 6 个 KPI');
  eq(kpi(w, 0).v, st.total, 'KPI 在屏计划 == boardStats.total');
  eq(kpi(w, 1).v, st.left, 'KPI 未完成 == boardStats.left');
  eq(String(kpi(w, 2).v), st.tonLeft.toFixed(1), 'KPI 未完成吨位 == boardStats.tonLeft');
  eq(kpi(w, 3).v, st.car + '/' + st.total, 'KPI 车已到 == boardStats.car/total');
  eq(kpi(w, 0).v, 4, '  在屏 4 趟');
  eq(kpi(w, 4).v, st.pct + '%', 'KPI 整体进度 == boardStats.pct');
  eq(kpi(w, 5).v, '10.0', '在屏吨位 = 1+2+3+4');

  /* ============ ④ 缺代码时页脚提醒 ============ */
  console.log('\n【④ 缺代码只提醒条数，不点名】');
  const ft = () => d.querySelector('.ft').textContent;
  ok(/1 条未编送达方代码/.test(ft()), '页脚提醒还有 1 条没编代码');
  ok(/物料数据库/.test(ft()), '  提醒里指了路（去物料数据库补）');
  ok(ft().indexOf(CU.d) < 0, '★ 提醒里只说条数，不写是哪家（这屏本来就不能出现名字）');
  ok(/送达方仅显示代码/.test(ft()) && /不显示物流/.test(ft()), '页脚写明「送达方仅显示代码 · 不显示物流」');

  /* ============ ⑤ 顶部保密徽章 ============ */
  console.log('\n【⑤ 顶部徽章：现场能一眼确认摆的是保密版】');
  const badge = d.querySelector('.secbadge');
  ok(!!badge, '有保密徽章');
  ok(/保密/.test(badge.textContent), '  徽章文字：' + badge.textContent.trim());
  ok(/代码/.test(ft()), '「送达方以代码显示」这句话在页脚也写着（头部那行副标题已删，见 2026-09-19 顶部压一行）');

  /* ============ ⑥ 只读 ============ */
  console.log('\n【⑥ 只读 —— 门岗改不了进度】');
  eq(d.querySelectorAll('[data-go]').length, 0, '没有工序按钮');
  eq(d.querySelectorAll('[data-car]').length, 0, '没有车辆按钮');
  eq(d.querySelectorAll('[data-undo]').length, 0, '没有撤回按钮');
  eq(d.querySelectorAll('#tbody button').length, 0, '表格里一个按钮都没有');
  eq(d.querySelectorAll('input, textarea, select, [contenteditable]').length, 0, '整页没有输入框 / 可编辑区');
  eq(d.querySelectorAll('[onclick]').length, 0, '没有内联 onclick');
  eq(dom.__pushed.length, 0, '★ 一次都没往云端推数据（只读）');
  eq(dom.__guards.length, 1, '注册了 1 条合并护栏（防止大屏的旧副本覆盖别人的进度）');
  eq(dom.__guards[0].key, 'shipping_progress_v1', '  护的是进度那个键');
  ok(dom.__pulled.indexOf('shipping_db_v1') >= 0, '拉取时顺带取了物料库（代码的来源之一）');
  const sBtnIds = Array.from(d.querySelectorAll('.ctrl button')).map(b => b.id);
  ok(sBtnIds.indexOf('fsBtn') >= 0 && sBtnIds.every(x => ['fsBtn','mbBtn'].indexOf(x) >= 0),
     '顶部只有全屏/手机横屏两个只读按钮（不写死按钮数）');
  eq(d.querySelectorAll('#codesBtn').length, 0, '★ 「两个码」按钮已从这一屏去掉（要打印码去管理端）');
  ok(!/openCodesModal/.test(html), '★ 源码里也完全不引用「两个码」弹层（连残留调用都没有）');
  /* 2026-09-19 用户要求：顶部整合成一行、可以缩小（原来 flex-wrap:wrap，笔记本
     175% 缩放时掉成 3 行）。这里守「不换行的写法」；真渲染换不换行由
     _winpack/_hud_probe.js（真 Chrome 量 top/裁剪）负责。 */
  const hudCss = (html.match(/\.hud\{[\s\S]*?\}/) || [''])[0];
  const hudCssIn = (INNER.match(/\.hud\{[\s\S]*?\}/) || [''])[0];
  ok(/flex-wrap:nowrap/.test(hudCss), '★ 顶部信息条 nowrap：永远一行（不靠掉行腾地方）');
  ok(/padding:5px clamp\(/.test(hudCss), '  内边距收小 + clamp 跟视口缩（原 8px 18px）');
  ok(/flex-wrap:nowrap/.test(hudCssIn), '  内部看板同款（两屏骨架一致）');
  ok(/max-width:1024px/.test(html) && /max-width:1024px/.test(INNER), '  窄屏兜底两档都在（≤1180 / ≤1024）');
  eq(d.querySelectorAll('#sub').length, 0, '★ 头部那行灰色副标题已删（顶部只留一行）');
  ok(/192 : 172/.test(html), '  字号自适应的预留高度跟着头部一起调小了（表格能多显示内容）');
  /* ★ 2026-09-17：屏幕一矮（1366×768）原来会整屏溢出要滚 —— 根因是那个写死的 172
     没把表头那一行算进去。改成量 .box 真实剩下的高度再扣表头。 */
  ok(/box\.clientHeight/.test(html), '★ 每行配额按 .box 真实剩余高度算（不再靠写死的 172 拍脑袋）');
  ok(/thead\.getBoundingClientRect\(\)\.height/.test(html), '★ 并且把那 37px 的表头扣掉（写死常数漏的就是它，矮屏会溢出）');

  /* ============ ⑥-b 送达方代码字号放大到最大（且绝不截断） ============ */
  console.log('\n【⑥-b 送达方代码：字号放到最大，但绝不被省略号截断】');
  ok(/\.cust\{[^}]*var\(--coder,1\.5\)/.test(html), '代码列字号 = 行基准 × --coder（默认 1.5 倍）');
  ok(/\.cust\{[^}]*ui-monospace/.test(html), '  仍是等宽字体（数字不会串行）');
  const fsBlk = (html.match(/body\.fs tbody td\{[^}]*\}[\s\S]{0,200}?body\.fs \.cust\{[^}]*\}/) || [''])[0];
  ok(/\.cust\{[^}]*1\.22/.test(fsBlk), '★ 全屏时代码也跟着放大（它自带 font-size，不跟着 td 走）');
  // ★ 注意：不能写 /.cust\{[^}]*\}/ —— 前面还有 "tr.done .cust{color:...}" 会先被匹配到，断言就假通过了
  ok(/line-height:1;/.test((html.match(/\.cust\{font-size[^}]*\}/) || [''])[0]), '★ 代码行高贴着字排（line-height:1，等宽数字没有下伸部，不会切字）');
  ok(/tbody td:nth-child\(2\)\{padding-top:2px;padding-bottom:2px;\}/.test(html),
    '★ 代码格上下内边距单独收紧（这一列永远是最高的，它的留白就是从字号嘴里抢走的行高；2026-10-19 加序号列后代码是第 2 格）');
  ok(/<col style="width:12%">/.test(html), '代码列 12% 宽（单号 11%→13% 加宽、品一质保书 12%→10% 收窄，2026-09-24 二调）');
  eq(d.documentElement.style.getPropertyValue('--coder'), '3.00', '★ 量不到真实排版时按最大档走（真机上会由实测值收窄）');
  ok(typeof w.fitCodeFont === 'function', '页面上能取到 fitCodeFont（字号是算出来的，不是写死的）');
  ok((html.match(/fitCodeFont\(\)/g) || []).length >= 4,
     'fitCodeFont ≥4 处被调用：渲染后 / 全屏 / 缩放 / 自身定义（含缩放联动，不写死次数）');
  ok(/CODE_R_MIN = 1[\s,]/.test(html), '  下限 1 倍（跟其他列一样大就不再缩了，再放不下就折行）');
  ok(/CODE_R_MAX = 3/.test(html), '  硬上限 3 倍（再大就是大字报，别的信息会被挤没）');
  ok(/rowOverflows/.test(html) && /--perrow/.test(html), '★ 除了"不许截断"，还卡了"一行不许高过配额"（否则整屏要滚，反而更难看清）');
  ok(/\.codewrap \.cust\{[^}]*overflow-wrap:anywhere/.test(html), '★ 缩到底还放不下的长代码改成折行（绝不让省略号吃掉一位数字）');
  // ★ 真去模拟"这一列塞不下"：把某一格报成溢出，看它会不会自动降档
  const codeTds = d.querySelectorAll('#tbody td:nth-child(2)');   // ★ 2026-10-19 加序号列后，代码是第 2 格
  eq(codeTds.length, 4, '  4 行都有代码格可量');
  Object.defineProperty(codeTds[0], 'scrollWidth', { value: 999, configurable: true });
  Object.defineProperty(codeTds[0], 'clientWidth', { value: 100, configurable: true });
  w.fitCodeFont();
  eq(d.documentElement.style.getPropertyValue('--coder'), '1.00', '★ 怎么试都塞不下 → 落到下限 1 倍（不当场截断糊弄过去）');
  ok(/\bcodewrap\b/.test(d.body.className), '★ 同时打开折行保险（宁可两行，也不丢字符）');
  Object.defineProperty(codeTds[0], 'scrollWidth', { value: 0, configurable: true });
  Object.defineProperty(codeTds[0], 'clientWidth', { value: 0, configurable: true });
  w.fitCodeFont();
  eq(d.documentElement.style.getPropertyValue('--coder'), '3.00', '  量出来塞得下，回到最大档（升回去也要会）');
  ok(!/\bcodewrap\b/.test(d.body.className), '  并且把折行保险撤掉（不影响常态排版）');

  /* ============ ⑥-c ★ 「字体还是没变大」的真凶：行数多到一屏放不下时，字号被压成和正文一样大 ============
     现场 30~40 行是常态，表格本来就靠自动滚动显示；可 fitRows 拿**总行数**去分高度，
     36 行时每行只分到 ~20px 配额，而 fitCodeFont 又拿 per 当"一行不许再高"的上限
     → --coder 被压到 1.00（探针实测 36 行时 15px，跟正文一模一样）。修法：给配额设下限。 */
  console.log('\n【⑥-c ★ 行数超过一屏时，代码字号不许被压扁】');
  ok(/const PER_MIN = Math\.min\(mb \? 20 : 40, avail \/ 12\)/.test(html),
    '★ 每行配额有下限（电脑 40px / 手机 20px，保证一屏至少还看得见 ~12 行）');
  ok(/Math\.max\(avail \/ Math\.max\(1, n\), PER_MIN\)/.test(html),
    '★ 行数超过一屏时按"下限"配额度，不再被总行数除成一个看不清的数（多出的高度交给已有的自动滚动）');
  ok(/for \(let up = r \+ CODE_R_STEP; up <= CODE_R_MAX/.test(html),
    '★ 定档后还会逐档往上顶 —— 两点解析解被"别的列撑起来的行高下限"压平了、偏保守，这样才吃满配额');
  ok(/height > per \+ 0\.25/.test(html),
    '★ 行高容差收到亚像素级（一行放宽 1px、15 行就白溢出 15px，会凭空多出一条滚动）');

  /* ============ ⑦ 没有物料库时 —— 最关键的一条 ============ */
  console.log('\n【⑦ ★ 没有物料库时，照样不显示名字（只是全部显示占位）】');
  const domNoDb = boot({ db: [] });
  await settle();
  const w2 = domNoDb.window, d2 = w2.document;
  const full2 = d2.documentElement.outerHTML;
  CU2.forEach(n => ok(full2.indexOf(n) < 0, '物料库为空时，整页仍找不到「' + n + '」'));
  CU_SHORT.forEach(n => ok(full2.indexOf(n) < 0, '  连前两个字都搜不到：「' + n + '」'));
  LOGI.forEach(n => ok(full2.indexOf(n) < 0, '  也找不到承运公司「' + n + '」'));
  const codes2 = codesOf(w2);
  eq(codes2[0], 'C9001', '记录里刻好代码的那条照旧显示 C9001（不依赖物料库）');
  eq(codes2.filter(c => c === '未编代码').length, 3, '其余 3 条全部显示「未编代码」占位，一个名字都没漏');
  eq(trs(w2).length, 4, '4 行照样上屏（保密不等于不显示）');
  ok(/3 条未编送达方代码/.test(d2.querySelector('.ft').textContent), '页脚提醒 3 条没编代码（提示管理员去补）');

  /* ============ ⑧ 空状态 / 断网 ============ */
  console.log('\n【⑧ 今天没有计划 → 空状态卡片；断网也不白屏】');
  const domEmpty = boot({ records: [{ id: 9, no: 'F-009', rows: [{ shipdate: '2026-01-01', customer: CU.a, model: 'AX-1', qty: '1', ton: '1.0', logistics: LOGI[0] }] }], prog: { i9: {} } });
  await settle();
  const de = domEmpty.window.document;
  eq(de.querySelectorAll('#tbody tr').length, 0, '0 行');
  eq(de.getElementById('tbl').style.display, 'none', '表格整个收起来');
  eq(de.getElementById('empty').style.display, 'flex', '空状态卡片显示出来');
  CU2.forEach(n => ok(de.documentElement.outerHTML.indexOf(n) < 0, '  空状态下也不出现「' + n + '」'));
  const domOff = boot({ records: [], prog: undefined });
  await settle();
  ok(/已同步|波动|未配置/.test(domOff.window.document.getElementById('sync').textContent), '拿不到云端数据时状态栏有提示（不白屏、不无提示）');
  ok(!!domOff.window.localStorage.getItem('shipping_progress_v1'), '把进度缓存到本机（断网也能先显示上次的）');

  /* ============ ⑨ 保留的现场功能 ============ */
  console.log('\n【⑨ 现场功能一个不少（全屏 / 自动滚动 / 凌晨重载）】');
  eq(d.getElementById('fsBtn').textContent.trim(), '⛶ 全屏显示', '全屏按钮在');
  d.getElementById('fsBtn').onclick();
  await settle();
  eq(w.__fs, 1, '点了会真的进全屏');
  ok(/\bfs\b/.test(d.body.className), '  进入全屏后 body 加 fs 类（字号再放大一档）');
  d.getElementById('fsBtn').onclick();
  await settle();
  eq(w.__fs, 0, '再点一次退出全屏');
  eq(w.__codesOpened, 0, '这一屏没有「两个码」入口，全程一次码都没弹过');
  ok(/function setupScroll/.test(html) && /SCROLL_SPEED\s*=\s*26/.test(html), '超出一屏自动慢速滚动（26px/秒）');
  ok(/getHours\(\) === 7 && d\.getMinutes\(\) === 5/.test(html), '早上 7:05 自动重载（夜间不刷新，长期挂着的大屏）');
  ok(/下限 15px|15, Math.min\(26/.test(html), '字号自适应仍保留下限 15px');
  ok(/^\d{2}:\d{2}:\d{2}$/.test(d.getElementById('clock').textContent), '时钟在走：' + d.getElementById('clock').textContent);

  /* ============ ⑩ 内部看板仍带名称，但已写明勿摆门口 ============ */
  console.log('\n【⑩ 内部看板（物流大屏.html）：仍带名称，但写明「勿摆门口」】');
  ok(/勿摆|请勿/.test(INNER) && /送达方名称/.test(INNER), '★ 页面上写明了「含送达方名称 · 勿摆物流门口」');
  ok(/物流门口大屏/.test(INNER), '  并且点名了门口该用哪一屏（物流门口大屏.html）');
  ok(/warnbadge/.test(INNER), '  顶部有琥珀色警示徽章（摆在门口会被一眼看出拿错屏）');
  ok(/客户/.test(INNER) && /送达方代码/.test(INNER) && /单号/.test(INNER), '（对照）内部看板显示「客户 / 送达方代码 / 单号」三列各自独立（与保密版只显代码、不显名不同）');

  console.log('\n================ 结果 ================');
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})();
