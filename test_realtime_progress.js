/* 2026-11-10 事故守护：当天新增的发货，大屏里有、「发货进度」里没有，要刷新很多次才出现。
   根因（两处「发货进度」入口）：
     ① 发货计划系统内嵌「📱 发货进度」看板每 10s 只拉进度，显示的发货单来自本机发布记录，
        只靠 60s 一次 reconcileNow(false) 更新，且「戳没变就跳过 / 条数相等就 return」会把新单挡住；
     ② 扫码.html 用同源共享的 shipping_plans_stamp_v1 决定要不要下载全文，
        戳与内容是两次独立请求，错配后写进「新戳 + 旧内容」→ 之后永远跳过。
   修复：私有 applied 戳 + 强制校对 + 二次戳校验 + 5s/2s 探测 + storage 即时 + 兜底强拉。
   本守护脚本钉住这些行为，防止以后被改回去。
*/
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const crypto = require('crypto');

const DIR = 'D:/桌面/生产管理客户端/';
const SHIP = fs.readFileSync(DIR + '发货计划系统.html', 'utf8');
const SCAN = fs.readFileSync(DIR + '扫码.html', 'utf8');
const SCANLIB = fs.readFileSync(DIR + 'scan-lib.js', 'utf8');
const STAFFCFG = fs.readFileSync(DIR + 'staff-config.js', 'utf8');
const VER = fs.readFileSync(DIR + 'ver.json', 'utf8');

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m); } }
const tick = n => new Promise(r => setTimeout(r, n || 80));

const p = n => String(n).padStart(2, '0');
const d = new Date();
const TODAY = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
const row = c => ({ shipdate: TODAY, customer: c, model: 'M', qty: '10', ton: '1.0', logistics: '顺达物流' });
const rec = (id, c) => ({ id: id, no: 'F-' + id, date: TODAY, planner: '张三', publishedAt: TODAY + ' 09:00:00', rows: [row(c)] });
const S_OLD = '2026-11-09T01:00:00.000+00:00';
const S_NEW = '2026-11-10T01:00:00.000+00:00';

// =====================================================================
console.log('【① 静态：修复点都在，防止被改回去】');
{
  const verOf = s => (/var APP_VER="([0-9a-z]+)"/.exec(s) || /const APP_VER = "([0-9a-z]+)"/.exec(s) || [])[1] || '';
  const shipVer = verOf(SHIP), scanVer = verOf(SCAN);
  ok(shipVer >= '20261109c', '发货计划 APP_VER ≥ 基线（实际 ' + shipVer + '）');
  ok(scanVer >= '20261104a', '扫码页 APP_VER ≥ 基线（实际 ' + scanVer + '）');
  const vj = JSON.parse(VER);
  ok(vj.ship === shipVer, 'ver.json ship 与本页 APP_VER 一致（线上旧页 5 分钟内自动重载）');
  ok(vj.scan === scanVer, 'ver.json scan 与扫码页 APP_VER 一致');
  ok(SHIP.indexOf('PLAN_APPLIED_KEY') >= 0 && SHIP.indexOf('planProbe') >= 0, '看板有「私有已应用戳 + 计划戳探测」');
  ok(SHIP.indexOf('reconcileSafe') >= 0 && SHIP.indexOf('reconcileNow(manual, force)') >= 0, '校对支持强制模式且统一排队');
  ok(SHIP.indexOf('}, 10000)') >= 0 || /}, 10000\);/.test(SHIP), '看板轮询 10 秒（2026-12-09 省流量从 5 秒调回）');
  ok(SHIP.indexOf('}, 30000)') >= 0 || /}, 30000\);/.test(SHIP), '后台自动校对 30 秒（2026-12-09 从 20 秒调长）');
  ok(SHIP.indexOf('missing = cloudArr.some') >= 0, '条数相等不再直接跳过，改按 id 查缺');
  ok(SHIP.indexOf('addEventListener("storage"') >= 0, '同设备其它标签写数据 → storage 即时通知');
  ok(SCAN.indexOf('KEY_PLANS_APPLIED') >= 0, '扫码页有私有已应用戳（不再只信共享戳）');
  ok(SCAN.indexOf('function kick(force)') >= 0 && SCAN.indexOf('planSeq') >= 0, '扫码页拉取串行化 + 响应序号');
  ok(SCAN.indexOf('st2 === planStamp') >= 0, '全文下载后二次戳校验（防「新戳 + 旧内容」）');
  ok(SCAN.indexOf('cached = JSON.parse(localStorage.getItem(KEY_PLANS)') >= 0, '戳命中时也重读本机缓存');
  ok(SCAN.indexOf('addEventListener("storage"') >= 0 && SCAN.indexOf('600000') >= 0, '扫码页 storage 即时 + 10 分钟强拉兜底');
  for (const [n, s] of [['发货计划系统.html', SHIP], ['扫码.html', SCAN], ['ver.json', VER]])
    ok(fs.readFileSync(DIR + n, 'utf8').indexOf('\r\n') >= 0, n + ' 保持 CRLF');
}

// =====================================================================
// 发货进度看板：jsdom 端到端
// =====================================================================
function bootShip(opts) {
  opts = opts || {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
  const pulls = [];
  const dom = new JSDOM(SHIP, {
    url: 'https://example.com/%E5%8F%91%E8%B4%A7%E8%AE%A1%E5%88%92%E7%B3%BB%E7%BB%9F.html?_t=1',
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.eval(SCANLIB);
      w.confirm = () => true; w.prompt = () => '1'; w.alert = () => {};
      const cloud = opts.cloud || [];
      w.CloudSync = {
        init: () => {}, ready: () => true, configured: () => true,
        setStatus: () => {}, bindStatus: () => {}, guard: () => {},
        pull: () => Promise.resolve(null),
        pullAll: () => Promise.resolve({ failed: [], ok: 0 }),
        pullStamp: () => Promise.resolve(opts.stamp === undefined ? S_NEW : opts.stamp),
        pullResult: k => {
          pulls.push(k);
          if (k === 'shipping_plans_v1') return Promise.resolve({ ok: true, value: cloud });
          if (k === 'shipping_progress_v1') return Promise.resolve({ ok: true, value: opts.prog || {} });
          return Promise.resolve({ ok: true, value: null });
        },
        push: () => Promise.resolve(true), autoPush: () => {}, lastPullFailed: () => false,
      };
      w.QRCode = function (el) { const cv = w.document.createElement('canvas'); cv.toDataURL = () => ''; el.appendChild(cv); };
      w.QRCode.CorrectLevel = { L: 1, M: 0, Q: 3, H: 2 };
      w.localStorage.setItem('shipping_plans_v1', JSON.stringify(opts.local || []));
      w.localStorage.setItem('shipping_draft_v1', JSON.stringify({ rows: [] }));
      if (opts.sharedStamp !== undefined) w.localStorage.setItem('shipping_plans_stamp_v1', opts.sharedStamp);
      if (opts.applied !== undefined) w.localStorage.setItem('shipping_plans_applied_ship_v1', opts.applied);
    },
  });
  dom.__pulls = pulls;
  return dom;
}
const boardTxt = w => (w.document.getElementById('pbBody') || { textContent: '' }).textContent;
const click = (w, el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));

(async function main() {

  console.log('\n【② 看板：别人刚发布的发货，打开看板自动出现（不用刷新很多次）】');
  {
    // 本机只有旧单；共享戳已被别的页面写成「新戳」（旧版会因此永远跳过下载）
    const dom = bootShip({
      local: [rec(1, '甲客户')],
      cloud: [rec(1, '甲客户'), rec(2, '当天新增发货')],
      sharedStamp: S_NEW, applied: S_OLD,
    });
    const w = dom.window;
    await tick(150);
    click(w, w.document.getElementById('progBoardBtn'));
    await tick(400);
    const txt = boardTxt(w);
    ok(txt.indexOf('当天新增发货') >= 0, '★ 新增发货自动出现在「发货进度」看板（旧版要反复刷新）');
    let n = 0; try { n = JSON.parse(w.localStorage.getItem('shipping_plans_v1') || '[]').length; } catch (e) {}
    ok(n >= 2, '云端新记录已合并落到本机（实际 ' + n + ' 条）');
    ok(w.localStorage.getItem('shipping_plans_applied_ship_v1') === S_NEW, '写入私有「已应用版本」戳');
    w.close();
  }

  console.log('\n【③ 看板：本机/云端条数相等但内容不同，仍要合并（旧版直接 return）】');
  {
    const dom = bootShip({
      local: [rec(1, '甲客户'), rec(3, '丙客户')],
      cloud: [rec(1, '甲客户'), rec(2, '乙客户')],
      sharedStamp: S_OLD, applied: S_OLD,
    });
    const w = dom.window;
    await tick(150);
    try { await w.eval('reconcileNow(false)'); } catch (e) { console.log('[jsdom] ' + e.message); }
    await tick(400);
    let arr = []; try { arr = JSON.parse(w.localStorage.getItem('shipping_plans_v1') || '[]'); } catch (e) {}
    ok(arr.length >= 3, '★ 云端独有的一条被合并进来（实际 ' + arr.length + ' 条）');
    ok(JSON.stringify(arr).indexOf('乙客户') >= 0, '乙客户（云端独有）已到本机');
    ok(JSON.stringify(arr).indexOf('丙客户') >= 0, '丙客户（本机独有）没被覆盖掉（只增不减）');
    w.close();
  }

  // =====================================================================
  // 扫码.html（现场发货进度页）：jsdom 端到端
  // =====================================================================
  function cfgStr(k) {
    const m = STAFFCFG.match(new RegExp('^\\s{2}' + k + '\\s*:\\s*"([^"]*)"', 'm'));
    return m ? m[1] : '';
  }
  const CFG_SALT = cfgStr('salt'), CFG_VER = cfgStr('ver');
  function sessOf(id) {
    const exp = Date.now() + 86400000;
    const tok = crypto.createHash('sha256').update(CFG_SALT + ':' + id + ':' + exp + ':' + CFG_VER + ':sess').digest('hex');
    return { id: id, name: id, exp: exp, v: CFG_VER, tok: tok };
  }

  function bootScan(opts) {
    opts = opts || {};
    const vc = new VirtualConsole();
    vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
    const calls = { full: 0, stamp: 0 };
    const dom = new JSDOM(SCAN, {
      url: 'https://example.com/%E6%89%AB%E7%A0%81.html',
      runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
      beforeParse(w) {
        w.eval(SCANLIB); w.eval(STAFFCFG);
        /* jsdom 里会话签名校验依赖宿主环境，直接钉住登录态，聚焦同步逻辑 */
        w.ScanLib.staffSession = () => ({ id: '测试员', name: '测试员' });
        w.ScanLib.staffName = () => '测试员';
        w.ScanLib.myOps = () => [];
        w.Auth = { login: async () => ({ ok: false }), getSession: () => null, currentName: () => '',
          currentOp: () => '', logout: async () => {}, guard: () => {}, toEmail: id => id + '@neibu.local' };
        w.confirm = () => true; w.alert = () => {};
        const cloud = opts.cloud || [];
        w.CloudSync = new Proxy({
          init: () => {}, ready: () => true, guard: () => {}, setStatus: () => {},
          pullStamp: (k) => {
            if (k !== 'shipping_plans_v1') return Promise.resolve('S_PROG');
            calls.stamp++;
            // opts.stampSeq: 按调用次序返回不同戳，用来模拟「下载期间云端又变了」
            if (opts.stampSeq && opts.stampSeq.length) return Promise.resolve(opts.stampSeq[Math.min(calls.stamp - 1, opts.stampSeq.length - 1)]);
            return Promise.resolve(opts.stamp === undefined ? S_NEW : opts.stamp);
          },
          pullResult: k => {
            if (k === 'shipping_plans_v1') { calls.full++; return Promise.resolve({ ok: true, value: cloud }); }
            if (k === 'shipping_progress_v1') return Promise.resolve({ ok: true, value: {} });
            return Promise.resolve({ ok: true, value: null });
          },
          push: () => Promise.resolve(true),
        }, { get(t, k) { return k in t ? t[k] : (() => Promise.resolve([])); } });
        w.localStorage.setItem('staff_session_v1', JSON.stringify(sessOf('测试员')));
        w.localStorage.setItem('shipping_plans_v1', JSON.stringify(opts.local || []));
        w.localStorage.setItem('shipping_plans_cnt_v1', String((opts.cloud || []).length));
        if (opts.sharedStamp !== undefined) w.localStorage.setItem('shipping_plans_stamp_v1', opts.sharedStamp);
        if (opts.applied !== undefined) w.localStorage.setItem('shipping_plans_applied_scan_v1', opts.applied);
      },
    });
    dom.__calls = calls;
    return dom;
  }
  const listTxt = w => (w.document.getElementById('list') || { textContent: '' }).textContent;

  console.log('\n【④ 扫码页：共享戳被别的页面写掉，仍能拉到云端新发货】');
  {
    const dom = bootScan({
      local: [rec(1, '甲客户')],
      cloud: [rec(1, '甲客户'), rec(2, '当天新增发货')],
      sharedStamp: S_NEW,          // 旧版：戳命中 → 永远跳过下载
      applied: S_OLD,              // 新版私有戳：和本机内容绑定，仍是旧版本
    });
    const w = dom.window;
    await tick(400);
    ok(listTxt(w).indexOf('当天新增发货') >= 0, '★ 新增发货自动出现在「发货进度」页');
    ok(dom.__calls.full >= 1, '确实下载了计划全文（不是靠旧缓存）');
    ok(w.localStorage.getItem('shipping_plans_applied_scan_v1') === S_NEW, '二次戳一致 → 写入私有已应用戳');
    w.close();
  }

  console.log('\n【⑤ 扫码页：戳与内容竞态时不落戳，下一轮自动重拉（自愈，不卡死）】');
  {
    const dom = bootScan({
      local: [rec(1, '甲客户')],
      cloud: [rec(1, '甲客户'), rec(2, '当天新增发货')],
      sharedStamp: S_OLD,
      stampSeq: [S_NEW, S_OLD, S_NEW],   // 第 2 次计划戳（下载后复查）与首次不一致 → 本次不落私有戳
    });
    const w = dom.window;
    await tick(400);
    const applied1 = w.localStorage.getItem('shipping_plans_applied_scan_v1');
    ok(!applied1, '★ 下载期间云端戳变了 → 不写「已应用」，避免新戳配旧内容');
    try { w.eval('kick(false)'); } catch (e) { console.log('[jsdom] ' + e.message); }
    await tick(400);
    ok(dom.__calls.full >= 2, '★ 下一轮自动再拉一次全文（不永久卡在旧内容）');
    w.close();
  }

  console.log('\n【⑥ 扫码页：同设备另一个标签写入新计划 → storage 事件即时生效】');
  {
    const dom = bootScan({
      local: [rec(1, '甲客户')], cloud: [rec(1, '甲客户')],
      sharedStamp: S_NEW, applied: S_NEW,
    });
    const w = dom.window;
    await tick(300);
    const before = listTxt(w);
    ok(before.indexOf('当天新增发货') < 0, '初始只有旧单');
    w.localStorage.setItem('shipping_plans_v1', JSON.stringify([rec(1, '甲客户'), rec(2, '当天新增发货')]));
    w.dispatchEvent(new w.StorageEvent('storage', { key: 'shipping_plans_v1' }));
    await tick(200);
    ok(listTxt(w).indexOf('当天新增发货') >= 0, '★ storage 事件后新发货立刻出现（毫秒级，不等轮询）');
    w.close();
  }

  console.log('\n──────────────────────────────');
  console.log('通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });
