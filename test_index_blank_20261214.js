// 2026-12-14 首页白屏 + 省流量专项
// ① head 不再插入 document prefetch（避免与 iframe 重复下载 466KB）
// ② 骨架不再 10 秒无条件收起（慢网下露白屏），只在 pageReady 时收起
// ③ 会话戳 _s= 机制保留、switchTo 复用保留（秒开不回退）
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const FILE = 'D:/桌面/生产管理客户端/index.html';
const html = fs.readFileSync(FILE, 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m); } };
const code = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

console.log('=== ① 移除无效 prefetch（省一倍流量）===');
ok(!/rel\s*=\s*["']prefetch["']/.test(code) && !/\.rel="prefetch"/.test(code), '代码中不再有 document prefetch');
ok(!/link\.as="document"/.test(code), '不再 prefetch document 资源');
ok(code.indexOf('"_s="+SHELL_STAMP') >= 0, '会话戳 _s= 机制仍在（body 里生成）');
ok(code.indexOf('var shellOff = start.indexOf("发货计划系统.html")===0') >= 0, '首屏皮肤开关保留');

console.log('\n=== ② 骨架不再 10 秒无条件收起 ===');
ok(!/setTimeout\(\(\)=>\{ if\(skelLoading\) hideSkel\(\); \},10000\)/.test(code), '已删除 10 秒无条件 hideSkel');
ok(/setInterval\(\(\)=>\{[\s\S]{0,200}?pageReady\(skelFor\)\)\s*hideSkel\(\)/.test(code), '骨架只由 pageReady 轮询收起');
ok(/setTimeout\(\(\)=>\{ if\(skelLoading && skelMsg\).{0,120}网络较慢/.test(code), '8 秒给「网络较慢」文案提示');
ok(/setTimeout\(\(\)=>\{ if\(skelLoading && skelMsg\).{0,120}加载时间较长/.test(code), '45 秒给超时提示，但不收起');
ok(code.indexOf('if(reused){ try{ if(pageReady(target)) hideSkel(); }catch(e){} }') >= 0, '复用已就绪标签时主动收起残留骨架');

console.log('\n=== ③ 秒开机制不回退 ===');
ok(code.indexOf('const reused=target.getAttribute("data-page")===page') >= 0, '同一页不重设 src（零重载）');
ok(code.indexOf('if(!reused)') >= 0, '只有换页才重新设置 src');
ok(code.indexOf('if(reused){ try{ target.contentWindow.dispatchEvent(new Event("focus"))') >= 0, '复用派发 focus 刷新数据');
ok((code.match(/switchTo\(start\)/g) || []).length === 1, '冷启动只调用一次 switchTo');

console.log('\n=== ④ 真 jsdom 启动 ===');
const vc = new VirtualConsole();
vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) {} });
const dom = new JSDOM(html, {
  url: 'https://zhangrenleiahhl.github.io/production-mgr/',
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) { w.confirm = () => true; w.alert = () => {}; },
});
const w = dom.window;
setTimeout(() => {
  const f = w.document.getElementById('frame');
  const src = f && f.getAttribute('src') || '';
  ok(/发货计划系统(-lite)?\.html\?_s=\d+/.test(src), '首屏 iframe 已设会话戳地址：' + src.slice(0, 60));
  const links = [...w.document.querySelectorAll('link[rel=prefetch]')];
  ok(links.length === 0, '运行时 DOM 里没有 prefetch link（' + links.length + ' 个）');
  const sk = w.document.getElementById('skel');
  ok(!!sk, '骨架元素存在');
  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  w.close();
  process.exit(fail ? 1 : 0);
}, 200);
