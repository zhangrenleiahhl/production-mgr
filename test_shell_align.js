// 验证框架页（index.html / 生产管理客户端.html）与发货计划页「对齐」：
// ① 导航标签一致（去掉已删的排产计划表死链，补上仪表盘/订单管理）
// ② 导航栏右侧补上「本机存储水位」+ 时钟
// ③ 导入备份改成「只增不减」+ 导入前先自动下载本机备份
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const FILE = 'D:/桌面/生产管理客户端/index.html';
const html = fs.readFileSync(FILE, 'utf8');

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✅ ' + msg); } else { fail++; console.log('  ❌ ' + msg); } }

let capturedName = '', capturedBlob = null, downloads = [];

function boot(seed, url) {
  capturedName = ''; capturedBlob = null; downloads = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
  const dom = new JSDOM(html, {
    url: url || 'https://zhangrenleiahhl.github.io/production-mgr/',
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.confirm = () => true; w.alert = () => {};
      w.URL.createObjectURL = b => { capturedBlob = b; return 'blob:test'; };
      w.URL.revokeObjectURL = () => {};
      try { w.HTMLAnchorElement.prototype.click = function () { capturedName = this.download || ''; downloads.push(this.download || ''); }; } catch (e) {}
      if (seed) seed(w);
    },
  });
  return dom.window;
}
const el = (w, id) => w.document.getElementById(id);
/* ★ 2026-11-09：框架页改双 iframe 常驻复用，断言要看「当前可见」的那个，不能写死 frame */
const curFrame = w => (el(w, 'frame2') && el(w, 'frame2').style.display !== 'none') ? el(w, 'frame2') : el(w, 'frame');
const curSrc = w => (curFrame(w).getAttribute('src') || '');
const txt = (w, id) => (el(w, id) ? el(w, id).textContent : '');

(async () => {
  // ========== 场景 1：导航标签对齐 ==========
  console.log('\n【场景1】框架页导航与发货计划页对齐');
  {
    const w = boot();
    const tabs = [...w.document.querySelectorAll(".tab")].map(t => t.dataset.page);
    const must = ['发货计划系统.html','仪表盘.html','物料数据库.html','数据急救.html'];
    ok(tabs.length >= 5 && must.every(x => tabs.indexOf(x) >= 0),
       '★ 4 个基础标签齐全（允许后来新增「📱 手机版」等入口，不写死数量）');
    ok(tabs.filter(t => must.indexOf(t) >= 0).join(',') === must.join(','),
       '顺序与内容（忽略新增入口）：' + tabs.join(' / '));
    ok(tabs.indexOf('排产计划表.html') < 0, '★ 已删的「排产计划表」死链拿掉了');
    ok(w.document.body.innerHTML.indexOf('排产计划表') < 0, '页面上再也看不到「排产计划表」字样');
    ok(/📊 仪表盘/.test(w.document.body.textContent), '仪表盘入口在');
    ok(!/订单管理|库存同步/.test(w.document.querySelector('.tabs').textContent), '★ 已删除的订单管理 / 库存同步入口不在顶栏');
    ok(/铸运通发货协作系统/.test(w.document.querySelector('.logo').textContent), 'logo 文案是「铸运通发货协作系统」');
    ok(curSrc(w).indexOf('发货计划系统.html') >= 0, '默认打开发货计划页（外壳带会话戳）');
    // ★ 用户反馈"数据急救看不到在哪"（2026-09-22）：顶栏补一个常驻入口
    const rtab = [...w.document.querySelectorAll('.tab')].find(t => t.dataset.page === '数据急救.html');
    ok(!!rtab && /数据急救/.test(rtab.textContent), '★ 顶栏有「数据急救」入口：' + (rtab ? rtab.textContent.trim() : '缺失'));
    ok(!!rtab && /找回/.test(rtab.getAttribute('title') || ''), '入口带说明（找回误删/误覆盖）：' + (rtab ? rtab.getAttribute('title') : ''));
    w.switchTo('数据急救.html');
    ok(!/数据急救/.test(w.localStorage.getItem('last_client_tab') || ''), '★ 急救页只是工具页：不记入"上次打开的页"（下次打开还是发货计划）');
    ok(w.document.querySelector('.tab.active').dataset.page === '数据急救.html', '点了急救页，对应标签高亮');
    w.switchTo('物料数据库.html');
    ok(w.localStorage.getItem('last_client_tab') === '物料数据库.html', '业务页照旧记入"上次打开"');
    w.close();
  }

  // ========== 场景 2：水位元件真的算得出数 ==========
  console.log('\n【场景2】导航栏右侧的「本机存储」水位');
  {
    const w = boot(x => {
      x.localStorage.setItem('shipping_db_v1', JSON.stringify([{ model: 'M1', code: 'C1' }]));
      x.localStorage.setItem('shipping_plans_v1', 'x'.repeat(1000));
      x.localStorage.setItem('answer_helper_bank_v2', 'y'.repeat(2000));
      x.localStorage.setItem('auto_sched_v2', 'z'.repeat(500));
    });
    ok(!!el(w, 'storeMeter'), '水位元件存在');
    ok(!!el(w, 'storeBar') && !!el(w, 'storePct') && !!el(w, 'storePop'), '进度条 / 百分比 / 浮层都在');
    w.updateStorageMeter();
    const pct = parseFloat(txt(w, 'storePct'));
    ok(pct > 0 && pct < 100, '百分比算出来了：' + txt(w, 'storePct'));
    const barW = parseFloat(el(w, 'storeBar').style.width);
    // 占用极小时代码有保底可视宽度 0.8%，所以按 max(0.8, pct) 比
    ok(barW > 0 && barW <= Math.max(0.8, pct) + 0.01, '进度条宽度合理（' + el(w, 'storeBar').style.width + '，占用小时保底 0.8%）');
    ok(/本机存储占用/.test(el(w, 'storePop').innerHTML), '浮层标题是「本机存储占用」');
    ok(/物料库/.test(el(w, 'storePop').innerHTML), '明细用中文名「物料库」');
    ok(/自动排产系统/.test(el(w, 'storePop').innerHTML), '明细用中文名「自动排产系统」');
    ok((el(w, 'storePop').innerHTML.match(/tagf/g) || []).length === 2, '两个外来项都打了角标');
    ok(/清理可释放占用 2 项/.test(el(w, 'storePop').innerHTML), '有「清理可释放占用 2 项」按钮');
    ok(/空间充足/.test(el(w, 'storePop').innerHTML), '占用低时提示「空间充足」');
    w.close();
  }

  // ========== 场景 3：占用偏高时的分级提示 ==========
  console.log('\n【场景3】占用偏高 → 变黄并改提示语');
  {
    const w = boot(x => { x.localStorage.setItem('shipping_db_v1', 'a'.repeat(3400000)); });
    w.updateStorageMeter();
    const pct = parseFloat(txt(w, 'storePct'));
    ok(pct > 60 && pct < 85, '占用算到 ' + pct.toFixed(1) + '%');
    ok(/warn/.test(el(w, 'storePct').className), '百分比变黄（class 含 warn）');
    ok(/warn/.test(el(w, 'storeBar').className), '进度条变黄');
    ok(/占用偏高/.test(el(w, 'storePop').innerHTML), '提示语变成「占用偏高，建议导出备份并清理」');
    w.close();
  }

  // ========== 场景 4：点浮层里的清理按钮 → 交给 iframe 里的发货计划页 ==========
  console.log('\n【场景4】「清理」按钮委托给发货计划页（不重复写一套清理代码）');
  {
    const w = boot(x => { x.localStorage.setItem('answer_helper_bank_v2', 'y'.repeat(2000)); });
    let called = 0;
    const frame = el(w, 'frame');
    frame.contentWindow.openForeignClean = () => { called++; };
    el(w, 'storePop').querySelector('[data-store-act="clean-foreign"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    ok(called === 1, '★ 点一下就把发货计划页的清理面板叫起来了');
    ok(curSrc(w).indexOf('发货计划系统.html') >= 0, 'iframe 仍停在发货计划页');
    w.close();
  }

  // ========== 场景 5：时钟 ==========
  console.log('\n【场景5】导航栏时钟');
  {
    const w = boot();
    const d = txt(w, 'clock').replace(/\s+/g, ' ');
    ok(/\d{4}\/\d{2}\/\d{2}/.test(el(w, 'clock').querySelector('.date').textContent), '日期格式 年/月/日：' + el(w, 'clock').querySelector('.date').textContent);
    ok(/\d{2}:\d{2}:\d{2}/.test(el(w, 'clock').querySelector('.time').textContent), '时间精确到秒：' + el(w, 'clock').querySelector('.time').textContent);
    w.close();
  }

  // ========== 场景 6：切页带防缓存时间戳 ==========
  console.log('\n【场景6】切页带会话戳：新会话回源、同会话复用 iframe');
  {
    const w = boot();
    w.switchTo('物料数据库.html');
    const src = curSrc(w);
    ok(/^物料数据库\.html\?[^\s]*_s=\d+/.test(src), '★ iframe 地址带会话戳（新会话回源、同会话可复用）：' + src);
    ok(el(w, 'storeMeter') != null, '切页后水位还在');
    w.close();
  }

  // ========== 场景 7：历史遗留的失效标签不会把页面带跑偏 ==========
  console.log('\n【场景7】localStorage 里存着旧的「排产计划表.html」→ 不能照着它跳');
  {
    const w = boot(x => { x.localStorage.setItem('last_client_tab', '排产计划表.html'); });
    ok(curSrc(w).indexOf('发货计划系统.html') >= 0, '★ 失效标签被忽略，仍停在发货计划页');
    ok(w.document.querySelector('.tab.active').dataset.page === '发货计划系统.html', '高亮的仍是「发货计划」');
    w.close();
  }
  {
    const w = boot(x => { x.localStorage.setItem('last_client_tab', '物料数据库.html'); });
    ok(/^物料数据库\.html\?/.test(curSrc(w)), '有效记忆仍然生效（物料数据库）');
    w.close();
  }

  // ========== 场景 8：导入备份必须「只增不减」 ==========
  console.log('\n【场景8】导入备份：不再整份覆盖，只增不减');
  {
    const w = boot(x => {
      x.localStorage.setItem('shipping_plans_v1', JSON.stringify([{ id: 3, no: 'C' }, { id: 2, no: 'B' }]));
      x.localStorage.setItem('shipping_db_v1', JSON.stringify([{ model: 'M2' }]));
      x.localStorage.setItem('shipping_custton_v1', JSON.stringify({ '09-10|甲': 12 }));
    });
    const backup = {
      shipping_plans_v1: JSON.stringify([{ id: 2, no: 'B' }, { id: 1, no: 'A' }]),   // 备份里多一条老的
      shipping_db_v1: JSON.stringify([{ model: 'M1' }]),                             // 本机有 M2、备份有 M1
      shipping_custton_v1: JSON.stringify({ '09-10|甲': 20, '09-11|乙': 8 }),        // 对象：备份值优先
      shipping_draft_v1: JSON.stringify([{ model: 'DRAFT' }]),                       // 草稿（只在本机存在）
      __meta: { app: '发货计划系统' },
    };
    w.importBackup(new w.File([JSON.stringify(backup)], 'bak.json', { type: 'application/json' }));
    await new Promise(r => setTimeout(r, 120));

    const recs = JSON.parse(w.localStorage.getItem('shipping_plans_v1'));
    ok(recs.length === 3 && recs.map(r => r.id).join(',') === '3,2,1', '★ 发布记录并集：本机的 3、2 一条没丢，找回 1 → ' + recs.map(r => r.id).join(','));
    const db = JSON.parse(w.localStorage.getItem('shipping_db_v1'));
    ok(db.length === 2 && db.some(r => r.model === 'M1') && db.some(r => r.model === 'M2'), '★ 物料库并集：M1、M2 都在');
    const ct = JSON.parse(w.localStorage.getItem('shipping_custton_v1'));
    ok(ct['09-10|甲'] === 20, '客户吨位：备份里的值优先生效（12 → 20）');
    ok(ct['09-11|乙'] === 8, '客户吨位：备份里有、本机没有的项补回来了');
    ok(JSON.parse(w.localStorage.getItem('shipping_draft_v1')).length === 1, '未发布草稿也搬进来了');
    ok(/导入前本机备份_/.test(capturedName), '★ 导入前自动下载了本机备份：' + capturedName);
    ok(/已导入 4 项/.test(txt(w, 'toast')), '提示报出导入项数：' + txt(w, 'toast'));
    w.close();
  }

  // ========== 场景 9：本机原本没有的键 → 直接写入 ==========
  console.log('\n【场景9】本机没有的键正常写入；坏文件不乱写');
  {
    const w = boot();
    w.importBackup(new w.File([JSON.stringify({ shipping_db_v1: JSON.stringify([{ model: 'X' }]) })], 'a.json', { type: 'application/json' }));
    await new Promise(r => setTimeout(r, 120));
    ok(JSON.parse(w.localStorage.getItem('shipping_db_v1')).length === 1, '本机没有的键直接写进去');
    w.close();
  }
  {
    const w = boot(x => { x.localStorage.setItem('shipping_db_v1', 'KEEP'); });
    w.importBackup(new w.File(['{坏文件'], 'b.json', { type: 'application/json' }));
    await new Promise(r => setTimeout(r, 120));
    ok(w.localStorage.getItem('shipping_db_v1') === 'KEEP', '★ 坏文件：本机数据一点没动');
    ok(/格式错误/.test(txt(w, 'toast')), '提示「备份文件格式错误」');
    w.close();
  }

  // ========== 场景 10：导出/导入面板仍可用 ==========
  console.log('\n【场景10】数据备份面板');
  {
    const w = boot(x => {
      x.localStorage.setItem('shipping_db_v1', JSON.stringify([{ model: 'M1' }]));
      x.localStorage.setItem('last_client_tab', '发货计划系统.html');
    });
    el(w, 'backupBtn').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    ok(el(w, 'bpanel').classList.contains('show'), '点「数据备份」打开面板');
    ok(!!el(w, 'rescueBtn'), '★ 备份面板里也有「数据急救（找回误删）」按钮');
    el(w, 'rescueBtn').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    ok(!el(w, 'bpanel').classList.contains('show'), '点急救后面板收起');
    ok(/^数据急救\.html\?/.test(curSrc(w)), '★ iframe 切到数据急救页：' + curSrc(w));
    el(w, 'expBtn').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    ok(/发货计划备份_/.test(capturedName), '导出文件名：' + capturedName);
    ok(!el(w, 'bpanel').classList.contains('show'), '导出后面板收起');
    ok(/上次备份/.test(txt(w, 'lastBk')), '记录上次备份时间');
    w.close();
  }

  console.log('\n──────────────────────────────');
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
