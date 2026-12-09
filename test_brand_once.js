/* test_brand_once.js —— logo 只出现一次（外壳顶栏 + iframe 子页不再重复）
 *
 * 背景：index.html / 生产管理客户端.html 是「外壳页」= 顶栏(.appbar) + <iframe id="frame">。
 *       外壳自己引 brand.js 往顶栏插一个 logo；iframe 里的子页（物料数据库.html /
 *       数据急救.html / 仪表盘.html ...）也各自引 brand.js，而这些子页没有「进顶栏」的
 *       分支 → 走"固定右上角"兜底 → 在外壳里就成了上下两个 logo（用户看到的"重复了"）。
 *
 * 修法：brand.js 开头加守卫 —— 被 iframe 嵌着（self !== top）时直接不插。子页单独打开照旧有。
 *
 * 本测试守两件事：
 *   ① 被 iframe 嵌着时，brand.js 一个都不插
 *   ② 单独打开（顶层）时照旧只插一个，且位置符合各页规则
 *
 * ★ jsdom 注意：不开 runScripts:'dangerously' 时，window.eval() 的上下文里没有 `window`
 *   标识符（会 ReferenceError）→ brand.js 顶部的 try/catch 守卫会把这个错吞掉、导致测试假红。
 *   所以这里一律用 dangerously 模式 + 最小容器 HTML（不加载真实页面，避免页面初始化脚本干扰）。
 */
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const DIR = 'C:/Users/zhangrl/WorkBuddy/2026-08-21-15-47-01/production-mgr/';
const read = f => fs.readFileSync(DIR + f, 'utf8');
const BRAND = read('brand.js');
// ★ 别写死 logo 脚本版本号：全站统一值从真源动态取（2026-11-12 改名时 v=3→4）
const CUR_V = (/brand\.js\?v=(\d+)/.exec(read('index.html')) || [,'0'])[1];

let pass = 0, fail = 0;
function eq(a, b, msg) {
  if (a === b) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; console.log('  ❌ ' + msg + '  期望=' + JSON.stringify(b) + ' 实际=' + JSON.stringify(a)); }
}
function ok(v, msg) { eq(!!v, true, msg); }

const PAGES = ['index.html', 'login.html', 'viewer.html', '仪表盘.html', '发货计划系统.html',
  '司机扫码.html', '扫码.html', '数据急救.html', '物料数据库.html', '物流大屏.html',
  '物流门口大屏.html', '生产管理客户端.html', '生成内部口令.html'];

/** 造一个最小页面：page 决定 brand.js 走哪条分支，bodyHtml 决定有没有容器 */
function mkpage(page, bodyHtml) {
  const dom = new JSDOM('<!doctype html><html><body>' + (bodyHtml || '') + '</body></html>', {
    url: 'https://example.com/' + encodeURIComponent(page),
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole()   // 静音：不干扰断言
  });
  return dom.window;
}

console.log('\n================ ① 源码守卫存在 ================');
ok(/window\.self\s*!==\s*window\.top/.test(BRAND), 'brand.js 里有「self !== top」守卫');
ok(/try\s*\{[^}]*window\.self\s*!==\s*window\.top[^}]*\}\s*catch/.test(BRAND), '守卫包在 try/catch 里（跨域不炸）');
ok(BRAND.indexOf('window.self !== window.top') < BRAND.indexOf('var SRC'),
  '守卫在所有插入逻辑之前（先判再插）');

console.log('\n================ ② 单独打开（顶层）：只插一个 ================');
['物料数据库.html', '数据急救.html'].forEach(p => {
  const w = mkpage(p, '');                        // 这些页没有顶栏
  eq(w.document.querySelectorAll('.brandLogo').length, 0, p + '：注入前 0 个');
  w.eval(BRAND);
  const els = w.document.querySelectorAll('.brandLogo');
  eq(els.length, 1, p + '：单独打开 → 恰好 1 个 logo');
  if (els.length === 1) {
    const el = els[0];
    eq(el.parentNode, w.document.body, p + '：无顶栏的页 → 挂到 body（右上角兜底）');
    const st = el.getAttribute('style') || '';
    ok(/position:fixed/.test(st), p + '：兜底 logo 用 fixed 定位');
    ok(/right:12px/.test(st) && /top:8px/.test(st), p + '：固定在右上角');
    eq(el.querySelectorAll('img').length, 1, p + '：logo 内只有 1 张图');
    eq(el.querySelector('img').getAttribute('alt'), '铸运通发货协作系统', p + '：alt 文案正确');
  }
});

console.log('\n================ ③ 单独打开（有顶栏的页）：logo 进顶栏 ================');
['index.html', '生产管理客户端.html', '发货计划系统.html'].forEach(p => {
  const w = mkpage(p, '<div class="appbar"></div>');
  w.eval(BRAND);
  const els = w.document.querySelectorAll('.brandLogo');
  eq(els.length, 1, p + '：恰好 1 个 logo');
  if (els.length === 1) {
    eq(els[0].parentNode, w.document.querySelector('.appbar'), p + '：logo 挂在 .appbar 里');
    ok(!/position:fixed/.test(els[0].getAttribute('style') || ''), p + '：进顶栏的 logo 不是 fixed');
  }
});

console.log('\n================ ④ 被 iframe 嵌着：一个都不插 ================');
{
  const dom = new JSDOM('<!doctype html><html><body><div class="appbar" id="appbar"></div>' +
    '<iframe id="frame" src="about:blank"></iframe></body></html>',
    { url: 'https://example.com/index.html', runScripts: 'dangerously', virtualConsole: new VirtualConsole() });
  const w = dom.window;
  const iw = w.document.getElementById('frame').contentWindow;
  ok(iw, 'jsdom 给出了 iframe 的 contentWindow');
  eq(iw.eval('String(window.self!==window.top)'), 'true', 'iframe 内 self !== top（场景前提成立）');

  iw.eval(BRAND);
  eq(iw.document.querySelectorAll('.brandLogo').length, 0, 'iframe 内 brand.js 不插 logo');

  eq(w.eval('String(window.self!==window.top)'), 'false', '外层顶层 self === top（场景前提成立）');
  w.eval(BRAND);
  eq(w.document.querySelectorAll('.brandLogo').length, 1, '外壳顶层照常插 1 个');
  eq(w.document.querySelector('.brandLogo').parentNode, w.document.querySelector('.appbar'),
    '外壳那 1 个进的是 .appbar');
  eq(w.document.querySelectorAll('.brandLogo').length + iw.document.querySelectorAll('.brandLogo').length,
    1, '★ 外壳 + iframe 合计恰好 1 个 logo（本次修复的目标）');
}

console.log('\n================ ⑤ 壳内 4 个子页都被覆盖 ================');
{
  const SHELL_PAGES = ['发货计划系统.html', '仪表盘.html', '物料数据库.html', '数据急救.html'];
  const dom = new JSDOM('<!doctype html><html><body><div class="appbar"></div><iframe id="frame" src="about:blank"></iframe></body></html>',
    { url: 'https://example.com/index.html', runScripts: 'dangerously', virtualConsole: new VirtualConsole() });
  const iw = dom.window.document.getElementById('frame').contentWindow;
  // 守卫只看 self!==top，与页名无关，所以 5 个壳内子页逐一 eval 都能代表
  SHELL_PAGES.forEach(p => {
    iw.eval(BRAND);
    eq(iw.document.querySelectorAll('.brandLogo').length, 0, p + ' 在壳内 → iframe 里始终 0 个 logo');
  });
}

console.log('\n================ ⑥ 缓存版本号一致（全站统一） ================');
PAGES.forEach(p => {
  const d = read(p);
  const m = d.match(/brand\.js\?v=(\d+)/);
  ok(m, p + '：引用了 brand.js');
  if (m) eq(m[1], CUR_V, p + '：brand.js 版本号全站统一 = ' + CUR_V);
  eq(d.includes('brand.js?v=2'), false, p + '：没有残留旧版本号 v=2');
  eq(d.includes('brand.js?v=4'), false, p + '：没有残留旧版本号 v=4');
  eq(d.includes('brand.js?v=5'), false, p + '：没有残留旧版本号 v=5');
  eq(d.includes('brand.js?v=6'), false, p + '：没有残留旧版本号 v=6');
  eq(d.includes('brand.js?v=7'), false, p + '：没有残留旧版本号 v=7');
});

console.log('\n================ ⑦ 外壳页 / 子页身份确认 ================');
['index.html', '生产管理客户端.html'].forEach(p => {
  const d = read(p);
  ok(/<iframe[^>]*id="frame"/.test(d), p + '：含 <iframe id="frame">（外壳页）');
  ok(new RegExp('brand\\.js\\?v=' + CUR_V).test(d), p + '：外壳自己也引 brand.js（所以子页要跳过）');
  ok(/class="appbar"/.test(d), p + '：外壳自带 .appbar（logo 有地方可去）');
});
['物料数据库.html', '数据急救.html', '仪表盘.html'].forEach(p => {
  const d = read(p);
  eq(/<iframe[^>]*id="frame"/.test(d), false, p + '：自身不是外壳（没有嵌套 iframe）');
  eq(new RegExp('brand\\.js\\?v=' + CUR_V).test(d), true, p + '：仍引 brand.js（单独打开时要有 logo）');
});

console.log('\n========================================');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
process.exit(fail ? 1 : 0);
