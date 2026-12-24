// 铸运通发货协作系统 PWA Service Worker
// ★★ 2026-12-18 根治「发货系统进去卡」：全站本地缓存，第一次下载、之后秒开。
// 背景：本项目此前 sw.js 从未被注册（死文件），全靠 GitHub Pages 的 max-age=600，
//   10 分钟缓存一过就整份重下（1MB 资源 + 1 个 36 秒的 122KB 文件）→ 每次进去都卡。
//
// 三条铁律（哪条破了都会出事故，改动前先读）：
//   ① 跨域请求（supabase.co / open-meteo 等）一律不拦截 —— 云同步/天气/登录直走网络。
//   ② 任何「版本/破缓存」信号必须直走网络且绝不写缓存：
//      ver.json、带 _vr / _t / _s / _r / _= 参数的请求。
//      verWatch 靠 ver.json?_=<时间戳>(cache:no-store) 自检版本，一旦被缓存 → 永不升级
//      （2026-10-30 大屏事故）；带 _vr 的是它强制回源拿新 HTML 的通道，绝对不能挡。
//   ③ 静态脚本 URL 都带 ?v=版本号&h=内容哈希，缓存 key 用「完整 URL」：
//      版本一变 URL 就变 → key 自动不同 → 天然不串版（2026-09-24 旧 scan-lib 事故的根治）。
//
// 缓存策略：
//   - HTML：network-first + 2500ms 超时；超时/断网回退缓存（升级及时，弱网仍有秒开兜底）。
//     注意 HTML 不预热缓存，只在成功拿到后写入，避免卡住旧版。
//   - 静态 JS/CSS/图片：cache-first（命中即秒开，零网络； miss 才下载并缓存）。
//
//   - HTML：network-first + 2500ms 超时；超时/断网回退缓存。
//     ★ 2026-12-24：900ms → 2500ms。原来 900ms 太短，弱网/抖动时常常直接回退**旧缓存**，
//       客户电脑上就一直跑着旧界面（比如左导航还留着早就删掉的「车辆调度」），光刷新刷不出来。
//       放宽到 2.5s 后，弱网最多多等 1.6s 就能拿到新版；首次访问（无缓存）依旧耐心等网络，
//       不会白屏。另外 CACHE 版本号一并升级，activate 时清掉旧缓存里的旧 HTML 兜底条目。
const CACHE = "zytd-v6-20261224";

self.addEventListener("install", e => { self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// 是否「必须直走网络」的版本/破缓存信号
function mustNetwork(u){
  if (/\/ver\.json(?:[?#]|$)/.test(u.pathname)) return true;
  var q = u.search;
  return /[?&]_(vr|t|s|r|d)=/.test(q) || /[?&]_=/.test(q);
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch(_) { return; }
  if (url.origin !== location.origin) return;       // ① 跨域直走网络
  if (mustNetwork(url)) return;                     // ② 版本/破缓存信号直走网络，不读不写
  /* ★ 2026-12-18 收藏夹直达提速：用户收藏的是老 URL「发货计划系统.html」(470KB 全内联)。
     SW 可拦截顶层导航；在网络层直接 302 到 lite 版（96KB + 可缓存 ship-core.js），
     收藏 URL 一字不改，点开即走快路，与首页标签栏完全对齐。
     ① 必须在 mustNetwork 之后：带 _vr/_t/_s 的升级信号一律放行，绝不挡自动升级。
     ② 中文 pathname 在 URL 里是 %E5%8F%91... 编码，必须 decodeURIComponent 后才能比对。
     ③ 只挺顶层导航(req.mode==='navigate')；非导航/静态资源不受影响。 */
  try {
    var dpath = decodeURIComponent(url.pathname);
    if (req.mode === 'navigate' && dpath.endsWith('/' + '发货计划系统' + '.html')) {
      var lite = new URL(url.href);
      lite.pathname = dpath.replace(/(\/发货计划系统)\.html$/, '$1-lite.html');
      if (!/[?&]_s=/.test(lite.search)) lite.search += (lite.search ? '&' : '?') + '_s=1';
      e.respondWith(Response.redirect(lite.href, 302));
      return;
    }
  } catch (_) {}


  const accept = req.headers.get("accept") || "";
  const isHtml = url.pathname.endsWith(".html") || accept.includes("text/html");

  if (isHtml){
    // HTML：有缓存→network-first + 短超时（慢网秒开兜底，升级仍及时）；
    //       无缓存→耐心等网络（★ 首次访问绝不能 2500ms 超时白屏）。
    e.respondWith((async () => {
      const cached = await caches.match(req);
      if (!cached){
        try {
          const resp = await fetch(req);
          if (resp && resp.ok){
            const c = await caches.open(CACHE);
            c.put(req, resp.clone());
          }
          return resp;
        } catch (_) { return Response.error(); }
      }
      try {
        const resp = await Promise.race([
          fetch(req),
          new Promise((_, rej) => setTimeout(() => rej(new Error("html-timeout")), 2500))
        ]);
        if (resp && resp.ok){
          const c = await caches.open(CACHE);
          c.put(req, resp.clone());
        }
        return resp;
      } catch (_) {
        return cached;   // 有缓存兜底，慢网秒开
      }
    })());
    return;
  }

  // 静态资源（JS/CSS/图片）：cache-first，key=完整 URL（版本戳天然隔离）
  e.respondWith((async () => {
    const cached = await caches.match(req);
    if (cached) return cached;
    try {
      const resp = await fetch(req);
      if (resp && resp.ok){
        const c = await caches.open(CACHE);
        c.put(req, resp.clone());
      }
      return resp;
    } catch (_) {
      return Response.error();
    }
  })());
});
