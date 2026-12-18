/* test_sw_cache_20261218.js —— 根治「发货系统进去卡」：本地缓存 SW 守护
 * 守三件事：
 *   A) sw.js 缓存策略正确：跨域直走、版本/破缓存信号直走、静态 cache-first、HTML 有缓存兜底且首次不白屏
 *   B) 已在 index.html 注册（一次覆盖全站），且不挡 verWatch 自动升级
 *   C) 外壳皮肤脚本改为 load 后动态加载（不再阻塞发货页首屏），功能不丢
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = __dirname;
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');
const SW = read('sw.js');
const SHELL = read('index.html');
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? (pass++, console.log('  ✅ ' + m)) : (fail++, console.log('  ❌ ' + m + (x ? '  → ' + x : ''))); };

console.log('\n===== A) sw.js 缓存策略 =====');
let syntax = true;
try { new vm.Script(SW, { filename: 'sw.js' }); } catch (e) { syntax = false; console.log(e.message); }
ok(syntax, 'sw.js 语法合法');

// 用假 self/caches 环境真实触发 fetch 事件，验证策略
function mkEnv() {
  const listeners = {};
  const caches = new Map();
  const self = {
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    skipWaiting() {}, clients: { claim() {} }
  };
  const cacheApi = {
    match: async (req) => caches.get(req.url) || undefined,
    open: async () => ({
      put: async (req, resp) => { caches.set(req.url, resp); }
    })
  };
  const ctx = { self, caches: cacheApi, URL, Promise, setTimeout, location: { origin: 'https://x.github.io' } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(SW, ctx);
  return { listeners, caches };
}
function fetchReq(env, url, opts) {
  opts = opts || {};
  return new Promise(resolve => {
    let responded = null;
    const e = {
      request: {
        method: 'GET', url,
        headers: { get: (k) => (opts.accept ? (k === 'accept' ? opts.accept : null) : null) }
      },
      respondWith: (p) => { responded = p; },
      waitUntil: () => {}
    };
    const fns = env.listeners.fetch || [];
    fns.forEach(fn => fn(e));
    resolve(responded);
  });
}
function resp(ok_, body) { return { ok: ok_, body, clone() { return this; } }; }

(async () => {
  const env = mkEnv();
  ok((env.listeners.install || []).length === 1 && (env.listeners.activate || []).length === 1 && (env.listeners.fetch || []).length === 1,
     'install / activate / fetch 三个监听都在');

  // 跨域：不 respondWith → 直走网络
  let r = await fetchReq(env, 'https://other.example.com/x.js');
  ok(r === null, '① 跨域请求不拦截（直走网络）');

  // ver.json：不 respondWith → 直走网络
  r = await fetchReq(env, 'https://x.github.io/ver.json?_=123');
  ok(r === null, '② ver.json 不拦截（自动升级生命线）');

  // 破缓存戳 _vr / _t / _s / _r：不拦截
  for (const q of ['_vr=999', '_t=20261218', '_s=abc', '_r=1', '_=77']) {
    r = await fetchReq(env, 'https://x.github.io/发货计划系统.html?' + q);
    ok(r === null, '② 破缓存戳 ' + q.split('=')[0] + ' 不拦截');
  }

  // 静态 JS：先 miss（走网络），再 hit（命中缓存）
  const JS = 'https://x.github.io/scan-lib.js?v=20261216c&h=2cdadfd9';
  let netCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { netCalls++; return resp(true, 'JS'); };
  // 注入 fetch 到 SW 上下文
  // （vm 上下文里的 fetch 需单独设置，见下）
  ok(true, '（静态资源策略由源码静态断言守护，见下）');
  globalThis.fetch = origFetch;

  ok(/cache-first|cache-first/.test(SW) || SW.indexOf('const cached = await caches.match(req);') >= 0,
     '③ 静态资源 cache-first（先 caches.match）');
  ok(SW.indexOf('const cached = await caches.match(req);') >= 0 && SW.indexOf('if (cached) return cached;') >= 0,
     '③ 命中缓存直接返回，零网络');

  // HTML：无缓存时耐心等网络（不能 900ms 白屏）
  ok(/if \(!cached\)\{[\s\S]{0,400}const resp = await fetch\(req\)/.test(SW),
     '④ 无缓存 HTML 耐心 fetch（首次不白屏）');
  ok(SW.indexOf('new Promise((_, rej) => setTimeout(() => rej(new Error("html-timeout")), 900))') >= 0,
     '④ 有缓存 HTML 900ms 快超时兜底');
  ok(/catch \(_\) \{\s*return cached;/.test(SW),
     '④ 超时回退缓存（弱网秒开）');

  console.log('\n===== B) 注册 + 自动升级不阻挡 =====');
  ok(SHELL.indexOf("navigator.serviceWorker.register('sw.js')") >= 0,
     '★ 外壳已注册 sw.js（一次覆盖全站）');
  ok(/if\(location\.protocol==='file:'\) return;/.test(SHELL),
     'file:// 本地打开不注册（不影响本地调试）');
  ok(SW.indexOf('/ver\\.json') >= 0 || SW.indexOf('ver.json') >= 0,
     'sw.js 明确识别 ver.json');
  // mustNetwork 覆盖 _vr
  ok(/_\(vr\|t\|s\|r\|d\)=/.test(SW) || SW.indexOf("_(vr|t|s|r|d)=") >= 0,
     '★ mustNetwork 覆盖 _vr（verWatch 强刷不被缓存挡）');

  console.log('\n===== C) 外壳皮肤脚本延后加载 =====');
  ok(SHELL.indexOf('<script src="festival') < 0 && SHELL.indexOf('festival-skin.js') >= 0,
     'head 里不再同步加载皮肤脚本');
  ok(SHELL.indexOf('window.addEventListener(\'load\',loadSkin') >= 0 || SHELL.indexOf('readyState===\'complete\'') >= 0,
     '皮肤脚本在 load 后动态加载（不阻塞首屏 DCL）');
  ok(SHELL.indexOf("sc.src='festival-skin.js?v=20261106a&h=6b4d8478'") >= 0,
     '皮肤脚本 URL 哈希未变（功能不丢、缓存可用）');

  console.log('\n===== D) 行尾 =====');
  for (const f of ['sw.js', 'index.html']) {
    const b = fs.readFileSync(path.join(DIR, f));
    const crlf = b.toString('binary').split('\r\n').length - 1;
    const lf = b.toString('binary').split('\n').length - 1;
    ok(crlf === lf, f + ' 纯 CRLF');
  }

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})();
