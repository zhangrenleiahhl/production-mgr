// 验证：导航栏「本机存储水位」实时统计 + 归档失败不再静默
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const FILE = 'D:/桌面/生产管理客户端/发货计划系统.html';
const html = fs.readFileSync(FILE, 'utf8');
const LIMIT = 5242880;

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✅ ' + msg); } else { fail++; console.log('  ❌ ' + msg); } }

function boot() {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
  const dom = new JSDOM(html, {
    url: 'https://example.com/发货计划系统.html?_t=1',
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.CloudSync = { ready: () => false, init: () => {}, setStatus: () => {}, bindStatus: () => {}, pull: () => Promise.resolve(null),
        pullAll: () => Promise.resolve(), push: () => {}, guard: () => {}, pullResult: () => ({ ok: false, value: null }) };
      w.confirm = () => true; w.prompt = () => '1'; w.alert = () => {};
      w.localStorage.setItem('shipping_db_v1', JSON.stringify([
        { model: 'M1', code: 'C1', customer: '客户甲' },
        { model: 'M1', code: 'C1', customer: '客户乙' },
      ]));
    },
  });
  return dom;
}
const el = (w, id) => w.document.getElementById(id);
const txt = (w, id) => (el(w, id) ? el(w, id).textContent : '');

(async () => {
  // ========== 场景 1：水位组件存在且首次渲染成功 ==========
  console.log('\n【场景1】页面加载后导航栏水位组件已渲染');
  {
    const w = boot().window;
    ok(!!el(w, 'storeMeter'), '水位组件 #storeMeter 存在');
    ok(el(w, 'storeMeter').closest('.appbar'), '水位组件挂在顶部导航栏里');
    ok(!!el(w, 'storePct'), '百分比元素存在');
    ok(!!el(w, 'storeBar'), '进度条元素存在');
    ok(/^[\d.]+%$/.test(txt(w, 'storePct')), '百分比已渲染出数值：' + txt(w, 'storePct'));
    ok(el(w, 'storeBar').style.width !== '', '进度条宽度已设置：' + el(w, 'storeBar').style.width);
    w.close();
  }

  // ========== 场景 2：统计口径与实际 localStorage 一致 ==========
  console.log('\n【场景2】统计结果 = 真实 localStorage 占用量（key+value 字符数）');
  {
    const w = boot().window;
    // 手动算一遍
    let manual = 0;
    for (let i = 0; i < w.localStorage.length; i++) {
      const k = w.localStorage.key(i);
      manual += k.length + (w.localStorage.getItem(k) || '').length;
    }
    const r = w.storageBreakdown();
    ok(r.used === manual, `used 与实际一致（${r.used} 单位）`);
    ok(r.limit === LIMIT, '配额基准为 5,242,880 字符');
    const pctShown = parseFloat(txt(w, 'storePct'));
    ok(Math.abs(pctShown - r.used / LIMIT * 100) < 0.06, `页面显示 ${pctShown}% ≈ 实际 ${(r.used/LIMIT*100).toFixed(2)}%`);
    ok(Math.abs(parseFloat(el(w, 'storeBar').style.width) - Math.max(0.8, r.used / LIMIT * 100)) < 0.01,
      '进度条宽度与占用一致（占用极低时保底 0.8% 可视宽度）');
    // 明细里最大的一项是物料库
    ok(r.byKey[0].k === 'shipping_db_v1', '明细排序：占用最大的键 = 物料库');
    w.close();
  }

  // ========== 场景 3：写入数据后水位自动刷新（无需等定时器） ==========
  console.log('\n【场景3】通过 safeSet 写入后，水位立即刷新');
  {
    const w = boot().window;
    const before = parseFloat(txt(w, 'storePct'));
    // 写入约 100K 字符
    w.eval('safeSet("__big_test__", "x".repeat(100000))');
    const after = parseFloat(txt(w, 'storePct'));
    ok(after > before, `写入 100K 字符后水位上升：${before}% → ${after}%`);
    const expect = (before + 100000 / LIMIT * 100);
    ok(Math.abs(after - expect) < 0.5, '上升幅度与写入量吻合（约 +1.9%）');
    w.close();
  }

  // ========== 场景 4：水位分级配色（60% 黄 / 85% 红） ==========
  console.log('\n【场景4】占用偏高/告急时切换配色');
  {
    const w = boot().window;
    ok(el(w, 'storeBar').className === '', '空间充足 → 蓝色（无额外 class）');
    // 灌到约 70%
    w.eval('safeSet("__fill__", "x".repeat(' + Math.round(LIMIT * 0.7) + '))');
    ok(el(w, 'storeBar').className === 'warn', '占用 ≥60% → 黄色告警（class=warn）');
    ok(el(w, 'storePct').className === 'pct warn', '百分比文字同步变黄');
    // 灌到约 90%（注：safeSet 后的自动刷新有 1.2 秒节流，这里直接调统计函数验证配色分级）
    w.eval('safeSet("__fill__", "x".repeat(' + Math.round(LIMIT * 0.9) + '))');
    w.eval('updateStorageMeter()');
    ok(el(w, 'storeBar').className === 'danger', '占用 ≥85% → 红色告急（class=danger）');
    ok(txt(w, 'storePct').endsWith('%'), '数值仍正常显示：' + txt(w, 'storePct'));
    w.close();
  }

  // ========== 场景 5：悬停明细列出各模块占用 ==========
  console.log('\n【场景5】悬停明细包含各模块中文名与百分比');
  {
    const w = boot().window;
    w.eval('safeSet("shipping_plans_v1", JSON.stringify({no:"FH1",rows:[],id:1}))');
    w.eval('updateStorageMeter()');
    const pop = el(w, 'storePop').innerHTML;
    ok(el(w, 'storeMeter').querySelector('.pop'), '明细浮层存在于组件内');
    ok(pop.includes('本机存储占用'), '标题正确');
    ok(pop.includes('物料库'), '列出「物料库」');
    ok(pop.includes('发布记录'), '列出「发布记录」');
    ok(pop.includes('合计'), '有合计行');
    ok(pop.includes('空间充足'), '低占用时给出"空间充足"提示');
    // CSS 里应有 hover 显示规则
    ok(/\.appbar \.store:hover \.pop\{display:block;\}/.test(html), 'CSS 含 hover 展开规则');
    w.close();
  }

  // ========== 场景 6：归档写入失败不再静默（本次一并修的第 2 件事） ==========
  console.log('\n【场景6】空间不足时，归档失败必须弹提示（原来静默吞掉）');
  {
    const w = boot().window;
    // 拦截 archive 键的写入，模拟配额已满
    w.eval(`
      const _orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k, v){
        if(k === 'shipping_plans_archive_v1'){ const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
        return _orig.call(this, k, v);
      };
    `);
    el(w, 'toast').textContent = '';
    w.archiveRecs([{ id: 9001, no: 'FH-OLD', rows: [] }, { id: 9002, no: 'FH-OLD2', rows: [] }]);
    const t = txt(w, 'toast');
    ok(t.includes('无法转入归档'), '弹出明确提示：' + t.slice(0, 40));
    ok(t.includes('2 条'), '提示里带上了受影响条数');
    ok(t.includes('备份'), '提示引导用户去导出备份');
    w.close();
  }

  // ========== 场景 7：归档正常时照常写入，且不误报 ==========
  console.log('\n【场景7】空间充足时归档正常写入、不误弹提示');
  {
    const w = boot().window;
    el(w, 'toast').textContent = '';
    w.archiveRecs([{ id: 8001, no: 'FH-A', rows: [] }]);
    w.archiveRecs([{ id: 8002, no: 'FH-B', rows: [] }]);
    const arch = JSON.parse(w.localStorage.getItem('shipping_plans_archive_v1') || '[]');
    ok(arch.length === 2, '归档区累计写入 2 条');
    ok(txt(w, 'toast') === '', '未误弹任何提示');
    ok(parseFloat(el(w, 'storeBar').style.width) > 0, '水位同步更新（进度条宽度已重算）');
    w.close();
  }

  // ========== 场景 8：归档本地热缓存上限 80 条（2026-11-30 存储满根治） ==========
  console.log('\n【场景8】归档区本地只保留最新 80 条（云端全量由 syncArchive 保住）');
  {
    const w = boot().window;
    const many = Array.from({ length: 620 }, (_, i) => ({ id: 10000 + i, no: 'FH' + i, rows: [] }));
    w.archiveRecs(many);
    const arch = JSON.parse(w.localStorage.getItem('shipping_plans_archive_v1') || '[]');
    ok(arch.length === 80, '归档本地裁到 80 条（实际 ' + arch.length + '）');
    ok(arch[0].id === 10619, '保留的是最新一条（id=10619，按 id 倒序排最前）');
    w.close();
  }

  // ========== 场景 9：safeSet 普通失败仍给通用提示（quiet 不破坏原行为） ==========
  console.log('\n【场景9】safeSet 默认失败会提示；传入 quiet 时交给调用方');
  {
    const w = boot().window;
    w.eval(`
      const _o = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k, v){
        if(k === '__boom__'){ const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
        return _o.call(this, k, v);
      };
    `);
    el(w, 'toast').textContent = '';
    const okQuiet = w.eval('safeSet("__boom__", "1", true)');
    ok(okQuiet === false, 'quiet 模式返回 false');
    ok(txt(w, 'toast') === '', 'quiet 模式不自己弹提示（由调用方给更具体信息）');
    const okLoud = w.eval('safeSet("__boom__", "1")');
    ok(okLoud === false, '默认模式返回 false');
    ok(txt(w, 'toast').includes('本地存储写入失败'), '默认模式弹出通用提示');
    w.close();
  }

  // ========== 场景 10：连续写入时节流会补刷，水位不会停在旧值 ==========
  console.log('\n【场景10】连续写入 → 节流生效且最终补刷（不会永久停在旧值）');
  {
    const w = boot().window;
    w.eval('safeSet("__a__", "x".repeat(200000))');       // 第一次：立即刷新
    const mid = parseFloat(txt(w, 'storePct'));
    w.eval('safeSet("__b__", "x".repeat(200000))');       // 第二次：被节流，但排队补刷
    const rightAfter = parseFloat(txt(w, 'storePct'));
    ok(rightAfter === mid, '第二次写入被节流（避免频繁全量统计）');
    await new Promise(r => setTimeout(r, 1500));
    const later = parseFloat(txt(w, 'storePct'));
    ok(later > mid, `节流窗口结束后自动补刷：${mid}% → ${later}%`);
    ok(Math.abs(later - (mid * 2)) < 1.5, '补刷后数值等于两次写入之和');
    w.close();
  }

  console.log(`\n${'='.repeat(52)}\n通过 ${pass} 项，失败 ${fail} 项\n${'='.repeat(52)}`);
  process.exit(fail ? 1 : 0);
})();
