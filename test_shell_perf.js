// test_shell_perf.js —— 首页/子页加载性能守护（2026-11-09）
// 背景：原来每次切标签都给 iframe 加 _t=Date.now() 强制整页重载，且子页 <head> 还会再重定向一次，
//       387KB 的发货计划系统冷启动要下载/解析 2 遍（实测 837ms、4 个长任务累计 343ms）。
// 修法：双 iframe 常驻复用 + 会话戳 + 冷启动一次加载 + 外壳打开时跳过子页重定向。
// 本守护静态 + jsdom 行为双验，防止以后有人把 _t=Date.now() 加回来。
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? (pass++, console.log('  ✅ ' + m)) : (fail++, console.log('  ❌ ' + m + (x ? '  → ' + x : ''))); };
const read = n => fs.readFileSync(n, 'utf8');

const SHELL = read('index.html');
const SHIP = read('发货计划系统.html');

console.log('\n================ ① 静态：双 iframe 常驻复用 ================');
ok(/<iframe[^>]*id="frame"[^>]*src="about:blank"/.test(SHELL), '★ 主 iframe 初始不预载业务页（避免启动加载两次）');
ok(/<iframe[^>]*id="frame2"[^>]*class="frame hide"/.test(SHELL), '★ 第二个 iframe 初始隐藏(visibility)，承载其余 4 页');
ok(/function switchTo\(page\)\{[\s\S]{0,600}?isMain\(page\)\?frame:frame2/.test(SHELL), '★ switchTo 按页面分配主/辅 iframe');
ok(SHELL.indexOf('const reused=target.getAttribute("data-page")===page') >= 0 &&
   SHELL.indexOf('if(!reused)') >= 0, '★ 同一页绝不重新设置 src（切回来零重载）');
ok(SHELL.indexOf('function curFrame()') >= 0, '★ curFrame() 让清理/重载/备份钩子指向当前可见 iframe');
ok(SHELL.indexOf('if(reused){ try{ target.contentWindow.dispatchEvent(new Event("focus"))') >= 0,
   '★★ 复用时派发 focus：触发子页已有的「切回来刷新数据」，不会看到旧数据');
ok(SHELL.indexOf('function syncTabOnly(page)') >= 0 && SHELL.indexOf('syncTabOnly(hl)') >= 0,
   '★ load 回调只同步高亮，绝不 switchTo（防重载循环 + 手机版被误切回电脑版）');
ok(/\.frame\.hide\{visibility:hidden;pointer-events:none/.test(SHELL), '★★ 隐藏iframe用visibility保留布局树（切回不再是昂贵重建）');
ok(SHELL.indexOf('frame.addEventListener("load",onFrameLoad)') >= 0 &&
   SHELL.indexOf('frame2.addEventListener("load",onFrameLoad)') >= 0,
   '★ 两个 iframe 都绑定同一个 load 回调');
ok(SHELL.indexOf('w.location.search.indexOf("m=1")') >= 0, '★ 高亮同步保留 ?m=1 手机版识别');

console.log('\n================ ② 静态：会话戳代替强制时间戳 ================');
const SHELL_CODE = SHELL.replace(/\/\*[\s\S]*?\*\//g, '');   /* 注释里会提到这个历史写法，判据只看代码 */
ok(SHELL_CODE.indexOf('_t=Date.now()') < 0 && SHELL_CODE.indexOf('"_t="+Date.now()') < 0,
   '★★ 首页代码里不再有 _t=Date.now() 强制回源（本轮性能根因）');
ok(SHELL.indexOf('SHELL_VER') < 0, '★ 不用人工维护的固定版本戳（漏 bump 会全员旧缓存）');
ok(SHELL.indexOf('pm_shell_stamp') >= 0 && SHELL.indexOf('sessionStorage') >= 0,
   '★ 会话戳存 sessionStorage：新会话必回源、同会话可缓存');
ok(SHELL.indexOf('"_s="+SHELL_STAMP') >= 0, '★ iframe URL 用 _s= 会话戳');
ok(/switchTo\(start\);/.test(SHELL) && (SHELL.match(/switchTo\(start\)/g) || []).length === 1,
   '★ 冷启动只调用一次 switchTo（先算目标页再加载）');
ok(SHELL.indexOf('Math.min(innerWidth,innerHeight)<=480') >= 0, '★ 手机首次仍默认进「📱 手机版」');

console.log('\n================ ③ 静态：子页不再二次重定向 ================');
const shipVer = (/var APP_VER="([0-9a-z]+)"/.exec(SHIP) || [])[1] || '';
ok(shipVer >= '20261109c', '发货计划 APP_VER ≥ 基线 20261109c（实际 ' + shipVer + '）');
ok(/if\(\/\[\?&\]_s=\/\.test\(q\)\)return;/.test(SHIP), '★ 发货计划：外壳已带 _s= 时跳过 location.replace');
ok(SHIP.indexOf('location.replace(u+(u.indexOf("?")>=0?"&":"?")+"_t="+APP_VER)') >= 0,
   '★ 单独打开（无 _s=）仍保留原防缓存重定向');
/* ★ 2026-12-11 收藏夹秒开：防缓存重定向只在「版本真的变了」时做一次，
   同版本反复从收藏夹打开（URL 无 _t=）必须跳过重载，否则慢机要几分钟白屏。 */
ok(SHIP.indexOf('localStorage.getItem("ship_boot_ver")') >= 0 &&
   SHIP.indexOf('if(seen===APP_VER) return;') >= 0,
   '★★ 同版本从收藏夹打开跳过 location.replace（不再每次重载整页）');

ok(SHIP.indexOf('_t=Date.now()') < 0, '★ 发货页没有 Date.now() 时间戳');

console.log('\n================ ④ jsdom 行为：切页真的不重载 ================');
{
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('  [jsdom] ' + e.message); });
  const w = new JSDOM(SHELL, {
    url: 'https://example.com/production-mgr/', runScripts: 'dangerously',
    pretendToBeVisual: true, virtualConsole: vc
  }).window;
  const f = w.document.getElementById('frame'), f2 = w.document.getElementById('frame2');
  ok(!!f && !!f2, '两个 iframe 都在 DOM 里');
  const first = f.getAttribute('src') || '';
  ok(/发货计划系统(-lite)?\.html/.test(first) && /[?&]_s=\d+/.test(first),
     '冷启动主 iframe 已加载发货计划页且带会话戳', first);
  ok(f2.classList.contains('hide'), '辅 iframe 初始隐藏(visibility)');

  w.switchTo('物料数据库.html');
  const aux = f2.getAttribute('src') || '';
  ok(/^物料数据库\.html\?[^\s]*_s=\d+/.test(aux), '切到物料库：辅 iframe 带会话戳加载', aux);
  ok(!f2.classList.contains('hide') && f.classList.contains('hide'), '显示切到辅 iframe，主 iframe 保留不销毁');
  ok((f.getAttribute('src') || '') === first, '★★ 主 iframe 的 src 一点没动（发货计划页没有被重载/丢弃）');

  w.switchTo('发货计划系统.html');
  ok((f.getAttribute('src') || '') === first, '★★ 切回发货计划：src 未变，零重载（实测 529ms → 6ms）');
  ok(!f.classList.contains('hide') && f2.classList.contains('hide'), '显示切回主 iframe');

  for (let i = 0; i < 3; i++) w.switchTo('发货计划系统.html');
  ok((f.getAttribute('src') || '') === first, '★★ 连点当前标签 3 次：仍不重新设置 src');
  w.close();
}

console.log('\n================ ⑤ 探针与行尾 ================');
ok(fs.existsSync('tools/perf_probe.js') &&
   read('tools/perf_probe.js').indexOf('冷启动首页') >= 0, '真 Edge 性能探针在（可复测前后对比）');
for (const n of ['index.html', '发货计划系统.html']) {
  const b = fs.readFileSync(n);
  ok(b.indexOf(Buffer.from('\n')) >= 0 && (b.toString('binary').split('\n').length - 1) === (b.toString('binary').split('\r\n').length - 1),
     n + ' 保持 CRLF');
}

console.log('\n──────────────────────────────');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
