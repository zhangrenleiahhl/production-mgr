// 2026-12-21 发货进度页（扫码.html）新功能契约测试
//   ① 车辆取消 / 撤销取消 直接在手机端做（原来只能跑管理端看板）
//   ② 点卡片「明细」看这一车装的：型号 / 数量 / 订单号 / 箱数
//   ③ 版本联动（APP_VER 与 ver.json.scan 一致）
// 用 jsdom 真跑页面内联脚本，DOM 里点按钮验证。
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const MIRROR = 'D:/桌面/生产管理客户端/';
const html = fs.readFileSync(MIRROR + '扫码.html', 'utf8');
const SCANLIB = fs.readFileSync(MIRROR + 'scan-lib.js', 'utf8');
const STAFFCFG = fs.readFileSync(MIRROR + 'staff-config.js', 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m); } };
const eq = (a, b, m) => ok(String(a) === String(b), m + '（实际 ' + JSON.stringify(a) + '）');

function ymd(off){
  const d = new Date(); d.setDate(d.getDate() + off);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
const TODAY = ymd(0);
const CK = (c, d) => c + '|' + d;

const REC = {
  id: 9001, no: 'FH20261221-9999', planner: '测试计划员',
  rows: [
    { shipdate: TODAY, customer: '甲客户', model: '壳体_50A001-101M_球铁_毛坯件', qty: '6000', ton: '5.2', box: '6.7',
      orderno: 'PO-12345', delivery: '80700033', logistics: '贝业' },
    { shipdate: TODAY, customer: '甲客户', model: '盖板_22B-30 球墨', qty: '2000', ton: '2.1', box: '2.2',
      orderno: '/', delivery: '80700034', logistics: '贝业' },
    { shipdate: TODAY, customer: '乙客户', model: '测试件', qty: '100', ton: '1.0', box: '1',
      orderno: 'PO-999', delivery: '80700035', logistics: '贝业' },
  ],
};
const PROG0 = { i9001: {
  [CK('甲客户', TODAY)]: { s: 1, t: 1, car: 0, u: 1, by: '测试员', rv: 1 },
  [CK('乙客户', TODAY)]: { s: 2, t: 2, car: 1, ct: 3, u: 3, by: '测试员', rv: 2, cx: 1, cxv: 1 },
} };

function boot(opts){
  opts = opts || {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
  const pushed = [];
  const dom = new JSDOM(html, {
    url: 'https://example.com/扫码.html', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w){
      w.CloudSync = {
        init: () => {}, ready: () => true, configured: () => true, setStatus: () => {}, bindStatus: () => {},
        guard: () => {}, pull: () => Promise.resolve(null),
        pullResult: (k) => {
          if (k === 'shipping_plans_v1') return Promise.resolve({ ok: true, value: [REC] });
          if (k === 'shipping_progress_v1') return Promise.resolve({ ok: true, value: opts.prog !== undefined ? opts.prog : PROG0 });
          return Promise.resolve({ ok: true, value: null });
        },
        push: (k, v) => { pushed.push({ key: k, value: JSON.parse(JSON.stringify(v)) }); return Promise.resolve(true); },
      };
      w.eval(SCANLIB);
      w.eval(STAFFCFG);
      // 测试内直接给一个假会话，不拼任何真实凭据/签名
      w.ScanLib.staffSession = () => ({ id: 'tester', name: '测试员', phone: '', exp: Date.now() + 86400000, v: '' });
      w.ScanLib.staffName = () => '测试员';
      w.Auth = {
        getSession: () => ({ uid: 'u-test', email: 'tester@neibu.local', exp: 0 }),
        currentName: () => '', currentOp: () => 'tester',
        login: async () => ({ ok: false }), logout: async () => {}, guard: () => {},
        toEmail: id => String(id) + '@neibu.local',
      };
      w.confirm = () => true; w.alert = () => {};
    },
  });
  dom.__pushed = pushed;
  return dom;
}
const settle = () => new Promise(r => setTimeout(r, 80));
const cfOk = w => { const b = w.document.querySelector('.smkcf-mask .smkcf-yes'); if (b) b.onclick(); return !!b; };
const rowOf = (w, cust) => Array.from(w.document.querySelectorAll('.row')).find(r => r.textContent.indexOf(cust) >= 0);
const cellOf = (w, cust) => {
  const local = JSON.parse(w.localStorage.getItem('shipping_progress_v1') || '{}');
  return local.i9001 && local.i9001[CK(cust, TODAY)];
};

(async function main(){
  console.log('=== ① 静态结构：取消 / 撤销 / 明细 三件套都在 ===');
  {
    ok(/data-cxl="1"/.test(html), '未取消行有「车辆取消」按钮 data-cxl');
    ok(/data-uncxl="1"/.test(html), '已取消行有「撤销取消」按钮 data-uncxl');
    ok(/undo uncx/.test(html), '  撤销按钮用 uncx 样式（不再是 disabled）');
    ok(/data-detail="1"/.test(html), '卡片头有「明细」按钮 data-detail');
    ok(/class="dtltab"/.test(html) && /型号/.test(html) && /订单号/.test(html) && /箱数/.test(html),
       '明细表列：型号 / 数量 / 订单号 / 箱数');
    ok(/function cancelCar/.test(html) && /function uncancelCar/.test(html), 'cancelCar / uncancelCar 函数存在');
    ok(/function openDetail/.test(html), 'openDetail 函数存在');
    ok(/SL\.applyCarCancel\(PROG, rk, ck, who\(\)\)/.test(html), '取消走公共库 applyCarCancel（带操作人）');
    ok(/SL\.applyCarUncancel\(PROG, rk, ck, who\(\)\)/.test(html), '撤销走公共库 applyCarUncancel');
  }

  console.log('\n=== ② 车辆取消：点按钮 → 确认 → cx=1 / car 清 0 / 推云端 ===');
  {
    const dom = boot(); const w = dom.window;
    await settle();
    const row = rowOf(w, '甲客户');
    ok(!!row, '甲客户卡片渲染出来了');
    const cxl = row && row.querySelector('[data-cxl]');
    ok(!!cxl, '未取消行有「车辆取消」按钮');
    if (cxl){
      cxl.onclick(); await settle();
      ok(!!w.document.querySelector('.smkcf-mask'), '点取消 → 弹出确认框');
      ok(cfOk(w), '点「确定」'); await settle();
      const c = cellOf(w, '甲客户');
      eq(c && c.cx, 1, '★ 取消落盘 cx=1');
      eq(c && c.car, 0, '★ car 清 0（取消的车不算已到）');
      ok(c && (c.rv || 0) >= 2, '★ rv 自增（否则云端旧数据会合并掉）');
      const pushed = dom.__pushed.filter(x => x.key === 'shipping_progress_v1');
      ok(pushed.length >= 1, '★ 取消后调用 CloudSync.push 推云端');
      if (pushed.length) eq(pushed[pushed.length - 1].value.i9001[CK('甲客户', TODAY)].cx, 1, '  推上去的那份 cx=1');
      const again = rowOf(w, '甲客户');
      ok(!!again && /已取消/.test(again.textContent), '刷新后该行显示「已取消」');
      ok(!!again && !!again.querySelector('[data-uncxl]'), '  ↩ 变成可撤销取消');
    }
  }

  console.log('\n=== ③ 撤销取消：已取消行点 ↩ → cx 归 0 ===');
  {
    const dom = boot(); const w = dom.window;
    await settle();
    const row = rowOf(w, '乙客户');
    ok(!!row, '乙客户（已取消）卡片渲染出来了');
    const unc = row && row.querySelector('[data-uncxl]');
    ok(!!unc && !unc.disabled, '已取消行有可点的撤销按钮（不是 disabled）');
    if (unc){
      unc.onclick(); await settle();
      ok(cfOk(w), '点「确定」'); await settle();
      const c = cellOf(w, '乙客户');
      eq(c && c.cx, 0, '★ 撤销后 cx=0');
      ok(c && (c.rv || 0) >= 3, '★ rv 继续自增');
    }
  }

  console.log('\n=== ④ 点卡片看明细：型号 / 数量 / 订单号 / 箱数 ===');
  {
    const dom = boot(); const w = dom.window;
    await settle();
    const row = rowOf(w, '甲客户');
    const det = row && row.querySelector('[data-detail]');
    ok(!!det, '卡片头有「明细」按钮');
    if (det){
      det.onclick(); await settle();
      const modal = w.document.getElementById('detailModal');
      ok(/modal show/.test(modal.className), '点明细 → 弹层打开');
      const body = w.document.getElementById('detailBody');
      ok(/壳体_50A001-101M/.test(body.textContent), '★ 型号显示出来了');
      ok(/6000/.test(body.textContent), '★ 数量显示出来了');
      ok(/PO-12345/.test(body.textContent), '★ 订单号显示出来了');
      ok(/6\.7/.test(body.textContent), '★ 箱数显示出来了');
      ok(/80700034/.test(body.textContent), '★ orderno 为「/」时回退显示交货单号');
      ok(/合计/.test(body.textContent), '有合计行');
      ok(/FH20261221-9999/.test(body.textContent), '标题区显示单号');
      w.document.getElementById('detailClose').onclick();
      ok(!/show/.test(modal.className), '点关闭 → 弹层收起');
    }
  }

  console.log('\n=== ⑤ 版本联动 ===');
  {
    const mv = html.match(/const APP_VER = "([^"]+)"/);
    const ver = JSON.parse(fs.readFileSync(MIRROR + 'ver.json', 'utf8'));
    ok(!!mv && mv[1] === '20261221a', '扫码页 APP_VER = 20261221a（实际 ' + (mv && mv[1]) + '）');
    eq(ver.scan, mv && mv[1], 'ver.json.scan 与页面 APP_VER 一致（否则旧代码不自动升级）');
  }

  console.log('\n========== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ==========');
  // jsdom 里页面的 verWatch setInterval 会一直挂着 → 必须显式退出，否则全量 runner 超时误判
  process.exit(fail ? 1 : 0);
})();
