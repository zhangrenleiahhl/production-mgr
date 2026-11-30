// 回归：折叠「当天前」不得连当天一起折叠（2026-11-30）
// 修复点：① getPastDates 边界 d<=today → d<today  ② allPastCollapsed 默认口径统一
//        ③ 一次性迁移清掉旧版误写入的「当天折叠」localStorage 状态
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const FILE = 'D:/桌面/生产管理客户端/发货计划系统.html';
const html = fs.readFileSync(FILE, 'utf8');
console.log('被测文件：' + FILE + '\n');

let pass = 0, fail = 0;
function ok(c, m, x) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m + (x ? ' → ' + x : '')); } }

const dstr = (off) => { const d = new Date(); d.setDate(d.getDate() + off); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const TODAY = dstr(0), PREV = dstr(-1), NEXT = dstr(1);

function boot(seedFold) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
  return new JSDOM(html, {
    url: 'https://example.com/发货计划系统.html?_t=1',
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.CloudSync = { ready: () => false, init: () => {}, setStatus: () => {}, bindStatus: () => {}, pull: () => Promise.resolve(null), pullAll: () => Promise.resolve(), push: () => {}, guard: () => {}, pullResult: () => ({ ok: false, value: null }) };
      w.confirm = () => true; w.prompt = () => '1'; w.alert = () => {};
      w.localStorage.setItem('shipping_draft_v1', JSON.stringify({ rows: [] }));
      // 模拟旧版「折叠当天前」把今天也写进折叠状态的脏数据
      if (seedFold) w.localStorage.setItem('shipping_fold_dates_v1', JSON.stringify(seedFold));
    },
  });
}
function addRow(w, date, cust) {
  const tr = w.eval('addRow({model:"ZZZ9", qty:"100"}, null, null, true)');
  tr.querySelector('[data-f="shipdate"]').value = date;
  tr.querySelector('[data-f="customer"]').value = cust || '测试客户';
  return tr;
}

console.log('=== ① getPastDates 只含当天之前，不含当天 ===');
{
  const w = boot().window;
  addRow(w, PREV); addRow(w, TODAY); addRow(w, NEXT);
  const past = w.eval('getPastDates()');
  ok(past.indexOf(PREV) >= 0, '昨天在「当天前」集合（' + PREV + '）');
  ok(past.indexOf(TODAY) < 0, '★ 今天不在「当天前」集合（' + TODAY + '）', JSON.stringify(past));
  ok(past.indexOf(NEXT) < 0, '明天不在「当天前」集合（' + NEXT + '）');
}

console.log('\n=== ② 一次性迁移：清掉旧版误写入的「当天折叠」状态 ===');
{
  const w = boot({ [TODAY]: 1, [PREV]: 1 }).window;
  w.eval('foldByDate()');
  const st = w.eval('getFoldState()');
  ok(st[TODAY] === undefined, '★ 历史写入的「今天=折叠」被清掉', JSON.stringify(st));
  ok(st[PREV] === 1, '历史日期（昨天）的折叠状态保留', JSON.stringify(st));
  ok(w.localStorage.getItem('shipping_today_fold_fix_v1') === '1', '迁移只做一次的标记已写入');
  // 迁移后用户手动折叠当天仍然有效
  w.eval('setFoldState("' + TODAY + '",1)');
  w.eval('foldByDate()');
  ok(w.eval('getFoldState()')['' + TODAY + ''] === 1, '迁移后仍可手动折叠当天（不剥夺原有能力）');
}

console.log('\n=== ③ 点「折叠当天前」：昨天折叠、当天/明天保留 ===');
{
  const w = boot().window;
  const rPrev = addRow(w, PREV), rToday = addRow(w, TODAY), rNext = addRow(w, NEXT);
  w.eval('sortRowsByDate(); reindex(); foldByDate();');
  const btn = w.document.getElementById('togglePast');
  ok(rPrev.classList.contains('date-fold-hidden'), '初始：昨天默认已折叠');
  ok(!rToday.classList.contains('date-fold-hidden'), '初始：当天可见');
  // 历史已全折叠 → 第一次点击是「展开」
  w.eval('togglePast()');
  ok(!rPrev.classList.contains('date-fold-hidden'), '第一次点击：昨天展开');
  ok(!rToday.classList.contains('date-fold-hidden'), '展开后：当天仍可见');
  ok(btn && /折叠当天前/.test(btn.textContent), '按钮文案切成「折叠当天前」', btn && btn.textContent);
  // 再点一次 → 折叠，关键验证：当天不能被一起折掉
  w.eval('togglePast()');
  ok(rPrev.classList.contains('date-fold-hidden'), '★ 第二次点击：昨天被折叠隐藏');
  ok(!rToday.classList.contains('date-fold-hidden'), '★ 折叠后：当天数据保留可见');
  ok(!rNext.classList.contains('date-fold-hidden'), '折叠后：明天不受影响');
  ok(w.eval('getFoldState()')[PREV] === 1, '昨天的折叠状态已持久化');
  ok(w.eval('getFoldState()')[TODAY] === undefined, '★ 当天没有被写入折叠状态');
  ok(btn && /展开当天前/.test(btn.textContent), '按钮文案切成「展开当天前」', btn && btn.textContent);
}

console.log('\n=== ④ allPastCollapsed 口径与默认折叠一致 ===');
{
  const w = boot().window;
  addRow(w, PREV); addRow(w, TODAY);
  w.eval('foldByDate()');
  ok(w.eval('allPastCollapsed()') === true, '默认状态下历史日期已全折叠（当天不参与判断）');
  w.eval('setFoldState("' + PREV + '",0); foldByDate()');
  ok(w.eval('allPastCollapsed()') === false, '手动展开昨天后判定为「未全折叠」');
}

console.log('\n========== 结果 ==========');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);   // JSDOM 定时器会让进程挂住，显式退出
