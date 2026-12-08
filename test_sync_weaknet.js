/* ============================================================
 * 弱网/同步失败 端到端守护测试
 * 验证 2026-11-30 根治的三件事：
 *  ① CloudSync.push 在弱网挂起时会超时返回 false（不永久挂死）
 *  ② 页面 pushing 标志不会永久卡死，且不再谎报"已同步✓"
 *  ③ pending 待补传能自动重试成功；pending 时页面允许版本重载
 *  ④ 大屏状态条显示"云端 XX:XX:XX"（可观测性）
 * ============================================================ */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const MIRROR = 'D:/桌面/生产管理客户端';
const SRC = fs.existsSync(path.join(MIRROR, '发货计划系统.html'))
  ? MIRROR : __dirname;

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}
function head(t) { console.log('\n【' + t + '】'); }

/* ---------- 读源码 ---------- */
const R = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const cloudSrc = R('cloud-sync.js');
const scanSrc = R('扫码.html');
const drvSrc = R('司机扫码.html');
const boardSrc = R('物流大屏.html');
const doorSrc = R('物流门口大屏.html');

/* ============================================================
 * ① 引擎：push 硬超时
 * ============================================================ */
head('① 引擎 push 硬超时（根治弱网挂死）');
ok(/const NET_TIMEOUT_MS\s*=\s*\d+/.test(cloudSrc), '定义了网络超时常量 NET_TIMEOUT_MS');
ok(/function netTimeout\s*\(/.test(cloudSrc), '存在 netTimeout 工具（AbortController 真中止）');
ok(/abortSignal/.test(cloudSrc), '请求带 abortSignal，能真正取消而不是挂着');
ok(/withNetDeadline/.test(cloudSrc), '存在 withNetDeadline 兜底（Promise.race 到点必败）');

{
  // pullResult 必须在超时后返回 ok:false，而不是永远 pending
  const m = cloudSrc.match(/async function pullResult[\s\S]*?\n  \}/);
  ok(!!m, '能定位 pullResult 函数');
  if (m) {
    const body = m[0];
    ok(/netTimeout\s*\(|to\.signal/.test(body), 'pullResult 内部注入了超时/中止信号');
    ok(/reason:\s*aborted\s*\?\s*"timeout"/.test(body), '超时被识别为 timeout 原因（可观测）');
  }
  const m2 = cloudSrc.match(/async function push[\s\S]*?\n  \}/);
  ok(!!m2, '能定位 push 函数');
  if (m2) {
    const body = m2[0];
    ok(/to\.signal/.test(body) && /upsert/.test(body), 'push 的 upsert 带中止信号');
    ok(/aborted/.test(body), 'push 识别 AbortError 并按失败处理');
    ok(/上传超时/.test(body), 'push 超时给出明确文案');
    ok(!/const\s*\{ error \}\s*=\s*await client\.from\("app_data"\)\s*\n?\s*\.upsert/.test(body),
       '旧的裸 await upsert 已不存在（已包超时）');
  }
}

/* ============================================================
 * ② 页面：pushing 看门狗 + 不谎报
 * ============================================================ */
head('② 页面 pushing 看门狗 + 不谎报成功');
for (const [name, src] of [['扫码.html', scanSrc], ['司机扫码.html', drvSrc]]) {
  ok(/PUSH_STUCK_MS/.test(src), name + '：定义了 PUSH_STUCK_MS 卡死阈值');
  ok(/_armPushWatchdog/.test(src), name + '：存在上传看门狗 _armPushWatchdog');
  ok(/clearTimeout\(_pushTimer\); _pushTimer = 0;\s*\n\s*pushing = false;/.test(src),
     name + '：pushing 用 finally 语义复位（异常路径也归零）');
  // 关键：不再有 `if (pushing) { ... return true; }`
  const lieRe = /if\s*\(\s*pushing\s*\)\s*\{[^}]*return true;/;
  ok(!lieRe.test(src), name + '：★ 不再有「上传卡住却 return true」的谎报成功');
  ok(/大屏暂不可见/.test(src), name + '：状态文案明确提示「大屏暂不可见」');
}

head('③ pending 待补传不再被卡住');
{
  // 扫码.html：needPush 不得带 !bad
  const m = scanSrc.match(/const needPush\s*=\s*([^;]+);/);
  ok(!!m, '扫码.html 能定位 needPush');
  if (m) ok(!/!bad/.test(m[1]), '扫码.html：needPush 已去掉 !bad 限制（拉取波动不再阻断补传）', m[1]);
  ok(/else if\s*\(isPending\(\)\)/.test(scanSrc), '扫码.html：pending 时显示待补传而非「已同步✓」');

  // 司机扫码.html
  const m2 = drvSrc.match(/if\s*\(\s*cs\s*&&\s*isPending\(\)\s*&&\s*!pushing\s*\)/);
  ok(!!m2, '司机扫码.html 能定位补传条件', drvSrc.match(/if \(cs[^)]*isPending[^)]*\)/) ? drvSrc.match(/if \(cs[^)]*isPending[^)]*\)/)[0] : '未找到');
  if (m2) ok(!/!bad/.test(m2[0]), '司机扫码.html：补传已去掉 !bad 限制', m2[0]);
  ok(/else if\s*\(isPending\(\)\)/.test(drvSrc), '司机扫码.html：pending 时显示待补传而非「已同步✓」');
  ok(!/verWatch\(\{[^}]*skip:\s*\(\)\s*=>\s*isPending\(\)/.test(drvSrc),
     '司机扫码.html：★ verWatch 不再用 pending 阻止重载（旧代码死锁已解）');
  ok(!/verWatch\(\{[^}]*skip:\s*\(\)\s*=>\s*isPending\(\)/.test(scanSrc),
     '扫码.html：★ verWatch 不再用 pending 阻止重载');
}

head('④ 全站 cloud-sync.js 引用版本已 bump（否则浏览器吃缓存旧引擎）');
{
  const files = ['viewer.html', '发货计划系统.html', '司机扫码.html', '扫码.html',
                 '物料数据库.html', '物流大屏.html', '物流门口大屏.html',
                 '皮肤管理.html', '库存同步.html', '订单管理系统.html'];
  let allNew = true;
  for (const f of files) {
    const s = R(f);
    const vers = [...s.matchAll(/cloud-sync\.js\?v=([0-9a-z]+)/g)].map(x => x[1]);
    if (!vers.length) { console.log('     (无引用) ' + f); continue; }
    const bad = vers.filter(v => v !== '20261208a');
    if (bad.length) { allNew = false; console.log('     ⚠ ' + f + ' → ' + vers.join(',')); }
  }
  ok(allNew, '所有页面的 cloud-sync.js 引用版本统一为 20261208a');
}

head('⑤ 大屏可观测性：显示云端进度更新时间');
for (const [name, src] of [['物流大屏.html', boardSrc], ['物流门口大屏.html', doorSrc]]) {
  ok(/cloudProgAtTxt/.test(src), name + '：有 cloudProgAtTxt 云端时间变量');
  ok(/已同步 ✓ 云端 /.test(src), name + '：状态条显示「已同步 ✓ 云端 HH:MM:SS」');
  ok(/云端进度数据最后更新于/.test(src), name + '：悬停提示说明云端最后更新时间');
}

/* ============================================================
 * ⑥ 真实运行时验证：模拟弱网挂起 → push 必须超时返回 false
 * ============================================================ */
head('⑥ 运行时验证：模拟弱网挂起（真实执行 cloud-sync.js）');
{
  // 构造一个假 supabase client：upsert 永不返回（模拟弱网挂死）
  let upsertCalled = 0;
  const fakeSupabase = {
    createClient() {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        maybeSingle() { return builder; },
        abortSignal() { return builder; },
        upsert() {
          upsertCalled++;
          // 永不 settle —— 模拟请求挂死
          return new Promise(() => {});
        },
        then(onFulfilled, onRejected) {
          // select 路径也要能返回（这里只测 upsert 挂死）
          return new Promise(() => {}).then(onFulfilled, onRejected);
        }
      };
      return { from() { return builder; } };
    }
  };

  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(w) {
      w.supabase = fakeSupabase;
      w.CLOUD_CONFIG = { url: 'https://example.supabase.co', key: 'anon-key-test' };
    }
  });
  const w = dom.window;
  w.eval(cloudSrc);

  const CS = w.CloudSync;
  ok(!!CS, 'CloudSync 已加载');
  ok(CS.init() === true, 'init() 成功（客户端就绪）');

  // 注册护栏，强制走"先拉云端"路径（pullResult 会因挂死而超时）
  CS.guard('shipping_progress_v1', (a, b) => b);

  const t0 = Date.now();
  let result = null;
  const done = CS.push('shipping_progress_v1', { x: 1 })
    .then(r => { result = r; })
    .catch(e => { result = 'THREW:' + e; });

  // 等待超时窗口（引擎 12s，拉取护栏 15s）—— 给足 20s
  const waitMs = 20000;
  const check = new Promise(res => setTimeout(res, waitMs));
  Promise.race([done, check]).then(() => {
    const el = Date.now() - t0;
    ok(result === false, '★ 挂死的 push 最终返回 false（没有永久 pending）', 'result=' + result);
    ok(el < 19000, '★ 在超时窗口内就返回了（' + (el / 1000).toFixed(1) + 's），没有无限等待');
    ok(upsertCalled === 0, '护栏阶段拉云端就超时了，没走到 upsert（说明不会误覆盖云端）');
    console.log('\n通过 ' + pass + ' / 失败 ' + fail);
    if (fail) process.exit(1);
    process.exit(0);
  });
}
