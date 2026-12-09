// 守护「云端同步暂停开关」（2026-12-08，Supabase 额度超限应急止血）
// ① 静态：脚本 CRLF / 语法 / 两页都在 cloud-sync.js 之后引用 / 版本号已 bump
// ② 行为：默认暂停时 pullResult/push/pull/pullAll 全离线、ready=false、角标存在；
//         点恢复后真实方法还原；本机恢复标记优先于全局开关；不删任何 localStorage 数据
const fs = require('fs'), path = require('path'), vm = require('vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const CAND = [process.env.PM_DIR || '', process.cwd(), 'D:/桌面/生产管理客户端/'].filter(Boolean);
const DIR = CAND.find(d => { try { return fs.existsSync(path.join(d, 'cloud-pause.js')); } catch (e) { return false; } });
if (!DIR) { console.error('❌ 找不到 cloud-pause.js，候选：' + CAND.join(' | ')); process.exit(2); }
const JS = fs.readFileSync(path.join(DIR, 'cloud-pause.js'), 'utf8');
const RAW = fs.readFileSync(path.join(DIR, 'cloud-pause.js'));

let pass = 0, fail = 0;
function ok(c, m, extra) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m + (extra ? '  → ' + extra : '')); } }

console.log('\n【① 静态检查】');
const crlf = (RAW.toString('binary').match(/\r\n/g) || []).length;
const lfAll = (RAW.toString('binary').match(/\n/g) || []).length;
ok(lfAll - crlf === 0, 'cloud-pause.js 纯 CRLF 行尾', 'CRLF=' + crlf + ' bareLF=' + (lfAll - crlf));
let syntaxOK = true; try { new vm.Script(JS, { filename: 'cloud-pause.js' }); } catch (e) { syntaxOK = false; console.log('    ' + e.message); }
ok(syntaxOK, '脚本语法可被 vm.Script 解析');
ok(/var PAUSED = true;/.test(JS), '★ 默认全网暂停（应急止血状态）');
ok(/cloud_pause_off_v1/.test(JS), '本机恢复标记有独立 key');
ok(!/localStorage\.clear|removeItem\([^)]*LS_|removeItem\("shipping/.test(JS), '★ 不清空、不删任何业务数据');

console.log('\n【② 已删除两页 / 暂停脚本仍在】');
for (const f of ['订单管理系统.html', '库存同步.html']) {
  ok(!fs.existsSync(path.join(DIR, f)), f + ' 已删除（2026-12-09 用户要求）');
}
ok(JS.indexOf('cloud_pause_off_door_v1') >= 0, '门口大屏静默离线规则保留');

console.log('\n【③ 行为：默认暂停】');
function makeDom(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!doctype html><html><body><div class="cloud-pill">已同步</div></body></html>',
    { url: 'https://example.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  if (opts.resumeFlag) w.localStorage.setItem('cloud_pause_off_v1', '1');
  let netCalls = 0;
  const realResult = () => { netCalls++; return Promise.resolve({ ok: true, value: [], reason: '' }); };
  w.CloudSync = {
    init() {}, ready: () => true, configured: () => true,
    pullResult: realResult, pull: realResult, pullStamp: realResult,
    push: () => { netCalls++; return Promise.resolve(true); },
    autoPush() {}, pullAll: (k, after) => { netCalls++; if (after) after(); return Promise.resolve({ ok: 1, failed: [] }); },
    bindStatus() {}, setStatus() {}, guard() {}, slimBaks() {}, retryAll: () => Promise.resolve(1),
    lastPullFailed: () => false, lastErrorText: () => ''
  };
  w.confirm = () => true;
  w.eval(JS);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return { w, dom, calls: () => netCalls };
}

(async () => {
  {
    const { w, calls } = makeDom();
    ok(w.__CLOUD_PAUSED__ === true, '默认进入暂停态');
    ok(w.CloudSync.ready() === false, 'ready() 返回 false（调用方不进联网分支）');
    const r = await w.CloudSync.pullResult('any_key');
    ok(r.ok === false && r.reason === 'cloud-paused', 'pullResult 离线且 reason=cloud-paused');
    ok(await w.CloudSync.pull('any_key') === null, 'pull 返回 null');
    ok(await w.CloudSync.pullStamp('any_key') === null, 'pullStamp 返回 null');
    ok(await w.CloudSync.push('k', {}) === false, 'push 返回 false');
    let afterCalled = false;
    const a = await w.CloudSync.pullAll(['a', 'b'], () => { afterCalled = true; });
    ok(afterCalled && a.failed.length === 2 && a.ok === 0, 'pullAll 全部标记失败但回调仍执行（不卡页面）');
    ok(calls() === 0, '★ 全程零次真实云端请求');
    ok(!!w.document.querySelector('[data-cloud-pause="1"]'), '右上角恢复角标已显示');
    ok(w.localStorage.getItem('cloud_pause_off_v1') === null, '暂停态不写任何标记');
  }

  console.log('\n【④ 行为：本机恢复】');
  {
    const { w, calls } = makeDom({ resumeFlag: true });
    ok(w.__CLOUD_PAUSED__ === false, '本机恢复标记优先，进入非暂停态');
    ok(w.CloudSync.ready() === true, 'ready() 还原为真实方法');
    const r = await w.CloudSync.pullResult('k');
    ok(r && r.ok === true, 'pullResult 是真实方法（能取到数据）');
    ok(!w.document.querySelector('[data-cloud-pause="1"]'), '恢复后不显示暂停角标');
  }

  console.log('\n【⑤ 行为：控制台函数】');
  {
    const { w } = makeDom();
    ok(typeof w.cloudPauseOff === 'function' && typeof w.cloudPauseOn === 'function' && typeof w.cloudPauseState === 'function',
      '暴露 cloudPauseOff / On / State 三个控制台函数');
  }

  console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
