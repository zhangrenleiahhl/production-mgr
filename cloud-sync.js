// ============================================================
//  云端同步引擎（Supabase）。未配置则自动降级为纯本地。
//  数据模型：一张表 app_data(key text, value jsonb, updated_at)
//  每个 localStorage 键 → 云端一行，最后写入者覆盖（适合单人/小团队）。
// ============================================================
window.CloudSync = (function () {
  const CFG = window.CLOUD_CONFIG || {};
  let client = null, ready = false, statusEl = null, timers = {};
  let lastErrorText = "";   // 最近一次失败的具体原因（红标悬停可见）
  const pushedKeys = new Set(); // 本会话推过的键（点红标一键重推）
  let pullErr = false;      // ⚠ 共享状态（会被并发拉取覆盖），仅为兼容旧调用方保留；新代码请用 pullResult
  let lastMergedProg = null;   // ★ 2026-12-15：最近一次「整份进度」护栏合并后的云端真值
  let progFailCount = 0, progNextTryAt = 0, progLastAttempt = null;   // ★ 进度推送退避（省流量护栏）
  let progPulledData = false;   // ★ 本次尝试是否真的下载过数据（决定要不要退避）
                              //   分片必须用它重建 —— 只读分片的设备本机没有整份真值，
                              //   拿本机那份写分片会把云端更新的格子盖回旧值（12-14 鑫洲那格就是这么丢的）

  function configured() {
    return CFG.url && CFG.key && CFG.url.indexOf("YOUR-PROJECT") < 0 && CFG.key.indexOf("YOUR-ANON") < 0;
  }

  function init() {
    if (!configured()) return false;
    try {
      if (window.supabase) {
        // 兼容复制了 /rest/v1/ 末尾的用户
        const url = (CFG.url || "").trim().replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
        client = window.supabase.createClient(url, CFG.key);
        ready = true;
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function setStatus(txt, cls) {
    if (statusEl) { statusEl.textContent = txt; statusEl.className = "cloud-pill " + (cls || ""); }
    if (cls !== "err") { lastErrorText = ""; if (statusEl) statusEl.title = ""; }
  }
  function setStatusErr(prefix, e) {
    lastErrorText = String((e && e.message) || e || "未知错误");
    setStatus(prefix, "err");
    if (statusEl) statusEl.title = prefix + " 原因：" + lastErrorText + "（点此立即重试上传）";
  }
  function bindStatus(el) {
    statusEl = el;
    if (el) el.addEventListener("click", function () {
      if (el.className.indexOf("err") >= 0) retryAll();
    });
  }

  // ★★ 规范化内容指纹（2026-12-10，根治 egress 自激）：
  //   PostgreSQL jsonb 会把对象 key 重排（实测云端顺序 ≠ 字典序），
  //   所以「内容完全相同」的两次写入 JSON.stringify 结果可能不同 → 逐字节比较失效，
  //   每次校对都判定「云端变了」→ 整份拉 + 整份推（计划747KB+归档2.1MB），一小时烧上百 MB。
  //   canon 递归把对象 key 排序（数组保序，业务顺序有意义），让语义一致的内容得到同一字符串。
  function canon(x){
    if (Array.isArray(x)) return "[" + x.map(canon).join(",") + "]";
    if (x && typeof x === "object"){
      const ks = Object.keys(x).sort();
      return "{" + ks.map(function(k){ return JSON.stringify(k) + ":" + canon(x[k]); }).join(",") + "}";
    }
    return JSON.stringify(x);
  }
  function canonStr(s){
    try { return canon(JSON.parse(s)); } catch(e) { return s; }   // 解析不了就退回原串比较，绝不误判为相同
  }

  // ★★ 网络请求硬超时（2026-11-30，根治"手机点了货好、大屏一个多小时没反应"）
  //   背景：手机在弱网/切网/信号盲区时，fetch 可能长时间挂起不返回也不报错。
  //   以前 push() 里的两次网络请求（先拉云端做合并护栏、再 upsert）都没有超时，
  //   一旦挂住 → push 的 Promise 永远不 settle → 调用方的 pushing 标志永远不复位
  //   → 后续所有上传都被"正在上传…"挡掉，页面显示的却是"已同步✓"（谎报）。
  //   现在：所有网络请求统一带超时 + AbortController 真中止，超时按失败处理，
  //   调用方立刻回到 false → 标记待补传 → 下一轮自动重试。
  const NET_TIMEOUT_MS = 12000;   // 单次请求超时（12s，弱网下够用又不至于卡死整条链）

  // 给任意 Promise 加一道「绝对到期」兜底：无论里面怎么挂，到点必定 reject。
  // 用于保护那些内部可能多层嵌套、无法逐层注入 abort 的调用链。
  function withNetDeadline(fn, ms) {
    let timer = 0;
    const guard = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("net-deadline")), ms || NET_TIMEOUT_MS); });
    guard.catch(function(){});      // ★ 兜底 promise 的 rejection 也要有人接（否则 unhandledRejection）
    return Promise.race([Promise.resolve().then(fn), guard])
      .catch((e) => ({ ok: false, value: null, reason: "timeout" }))
      .finally(() => clearTimeout(timer));
  }

  // 带超时 + 真中止的 fetch 包装。
  //   ★ 双保险设计（2026-11-30）：
  //     ① AbortController 真中止 —— 浏览器会真正取消请求，不留悬挂连接（首选路径）；
  //     ② Promise.race 兜底 —— 万一 abort 不生效（老浏览器/降级环境/某些 polyfill），
  //        到点仍然必定 reject，绝不让 await 永久挂住。
  //   只做 ① 是不够的：实测中 abort 在部分环境不触发，await 会继续挂着。
  function netTimeout(ms) {
    const ctl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    let timer = 0, settled = false;
    /* ★ guard 的 rejection 必须**永远有人接**：
       若底层请求先返回（race 赢了），guard 仍会在 ms 后 reject —— 那时没人 await 它
       ⇒ Node 报 unhandledRejection、整个页面/测试进程崩掉（2026-12-15 实测）。
       办法：给 guard 挂一个空的 catch（标记已处理），race 时照样能拿到 rejection。 */
    const guard = new Promise((_, rej) => {
      timer = setTimeout(() => {
        try { if (ctl) ctl.abort(); } catch (e) {}
        rej(new Error("net-timeout"));
      }, ms || NET_TIMEOUT_MS);
    });
    guard.catch(function(){});        // ← 永不成为 unhandledRejection
    return {
      signal: ctl ? ctl.signal : undefined,
      // 把 promise 与兜底竞速：无论底层是否响应 abort，到点必定结束
      race: (p) => Promise.race([Promise.resolve(p), guard]),
      done: () => { settled = true; clearTimeout(timer); }
    };
  }

  // ★ 单次拉取的"自带结果"（不依赖任何共享状态）
  //   以前用模块级变量 pullErr 记录成败，但页面上同时有多个拉取在跑（60 秒自动校对、
  //   发货员端 30 秒轮询、开机拉取…），A 的失败状态会被 B 的成功覆盖掉。
  //   后果很严重：调用方本来想判断"这次到底拉到没有"，结果被判成"云端真的没有这条"，
  //   于是把本机那份不完整的清单推上去，把云端别人的记录整份盖掉 —— 而且只在
  //   "恰好有并发拉取成功"时发生，所以表现是「有时候」。
  //   现在每次拉取都返回 {ok, value}，谁的结果就是谁的，不受别人影响。
  async function pullResultRaw(key) {
    if (!ready) return { ok: false, value: null, reason: "offline" };
    const to = netTimeout();
    try {
      let q = client.from("app_data").select("value").eq("key", key).maybeSingle();
      // ★ 能中止就真中止，避免弱网下请求无限挂着占住连接
      try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
      // ★ race 兜底：abort 万一不生效，到点也必定结束，绝不永久 pending
      const { data, error } = await to.race(q);
      if (error) return { ok: false, value: null, reason: error.message || "error" };
      return { ok: true, value: data ? data.value : null };    // ok=true 且 value=null ⇒ 云端确实还没有这条
    } catch (e) {
      const aborted = (e && (e.name === "AbortError" || e.message === "AbortError"));
      return { ok: false, value: null, reason: aborted ? "timeout" : String((e && e.message) || e) };
    } finally { to.done(); }
  }

  async function pull(key) {
    const r = await pullResult(key);
    pullErr = !r.ok;                       // 仅保留给旧调用方，新代码请用 pullResult
    return r.ok ? r.value : null;
  }
  /* 轻量探针：只查某个键的最后更新时间(几十字节)，不下载内容。
     手机弱网下用来判断「数据没变就不拉全文」，省流量省时间。 */
  async function pullStampRaw(key) {
    if (!ready) return null;
    const to = netTimeout();
    try {
      let q = client.from("app_data").select("updated_at").eq("key", key).maybeSingle();
      try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
      const { data, error } = await to.race(q);
      if (error) return null;
      return data ? (data.updated_at || null) : null;
    } catch (e) { return null; }
    finally { to.done(); }
  }

  // ★ 上传护栏（最后一道防线）
  //   只要给某个键注册了合并函数，push 之前一定会：先拉云端 → 与本次要推的值合并 → 再上传。
  //   意义：以前"不覆盖云端"全靠每个调用方自觉（发布走安全通道、删除走安全通道…），
  //   一旦漏掉一条路径（或者某个人的浏览器还跑着旧版页面，旧版是直接 push 本机清单的），
  //   云端上别人的记录就被整份盖掉了。护栏把这件事从"调用方负责"变成"引擎负责"：
  //   哪怕有人直接 push("shipping_plans_v1", 本机那几条)，也只会合并，不可能覆盖。
  //   拉不到云端时宁可不推（返回 false，由调用方记待补传）。
  const guards = {};
  function guard(key, mergeFn) { if (typeof mergeFn === "function") guards[key] = mergeFn; }

  async function pushRaw(key, value) {
    if (!ready) return false;
    pushedKeys.add(key);
    const g = guards[key];
    // 没有注册合并函数、但要推的是"空数组"时，也核对一次云端：
    // 本机空 + 云端非空 ⇒ 这台电脑只是还没拉到数据（新电脑 / 拉取失败），
    // 绝不能拿空数据把云端清掉 —— 物料库、发布记录都会这么丢。
    const checkEmpty = !g && Array.isArray(value) && value.length === 0;
    if (g || checkEmpty) {
      // ★ pullResult 内部已有 12s 硬超时，这里再加一道更宽的兜底，
      //   保证「先拉云端合并」这一步永远不会把整个 push 挂死。
      const r = await withNetDeadline(() => pullResultRaw(key), NET_TIMEOUT_MS + 3000);
      /* ★ 记录「这次真的下载到数据了吗」：只有真烧了流量才需要退避；
         纯网络不通（拉都没成功）→ 不烧流量 → 网络一恢复立刻补传，不该被退避挡住。 */
      progPulledData = !!(r && r.ok);
      if (!r || !r.ok) { setStatus("连不上云端，已存本机，稍后自动补传", "warn"); return false; }
      if (r.value !== null) {
        const cloudStr = (typeof r.value === "string") ? r.value : JSON.stringify(r.value);
        if (g) {
          let merged = null;
          try { merged = g(JSON.stringify(value), cloudStr); }   // 签名与 pullAll 的 merge 统一：(本地, 云端) => 合并结果
          catch (e) { merged = null; }
          if (typeof merged !== "string") { setStatus("合并校验未通过，已取消本次上传", "warn"); return false; }
          /* ★ 2026-12-15：记下「合并后的云端真值」并解析成对象。
             解析失败就宁可不传 —— 绝不能拿没合并的本机数据去盖云端。 */
          let mergedObj = null;
          try { mergedObj = JSON.parse(merged); } catch (e) { mergedObj = null; }
          if (!mergedObj || typeof mergedObj !== "object") { setStatus("合并结果解析失败，已取消本次上传", "warn"); return false; }
          if (key === PROG_KEY) lastMergedProg = mergedObj;
          // ★★ 2026-12-09 流量止血：合并结果与云端逐字节一致 → 内容没变，绝不 upsert。
          //   以前每次 upsert 都刷新 updated_at → 30 秒校对误判「云端变了」→ 整份拉+推（≈6MB/轮）
          //   自我循环，一小时烧掉上百 MB。跳过写入后戳稳定，所有端戳命中、不再拉全文。
          // ★ 2026-12-10：用规范化比较替代逐字节——jsonb 会重排 key，逐字节永远不等。
          if (canonStr(merged) === canonStr(cloudStr)) { setStatus("无变化，跳过上传", "ok"); return true; }
          value = mergedObj;
        } else {
          let ca = null;
          try { ca = JSON.parse(cloudStr); } catch (e) { ca = null; }
          if (Array.isArray(ca) && ca.length) { setStatus("云端还有数据，已阻止用空数据覆盖", "warn"); return false; }
        }
      }
    }
    setStatus("同步中…", "sync");
    // ★★ 上传本身也必须带超时（2026-11-30 根治点）：
    //   以前 upsert 无超时，弱网下这个 await 永远不返回 → push 永不 settle
    //   → 调用方 pushing 标志永久卡在 true → 后续所有上传都被"正在上传…"挡掉，
    //   而界面却显示"已同步✓"（现场误以为成功，大屏一个多小时没反应）。
    //   现在超时就返回 false，调用方立刻回到可重试状态。
    const to = netTimeout();
    try {
      let q = client.from("app_data")
        .upsert({ key: key, value: value, updated_at: new Date().toISOString() });
      try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
      // ★ race 兜底：abort 不生效时到点也必定结束，push 不会永久挂死
      const { error } = await to.race(q);
      if (error) { setStatusErr("同步失败", error); return false; }
      setStatus("已同步 ☁", "ok");
      return true;
    } catch (e) {
      const aborted = (e && (e.name === "AbortError" || e.message === "AbortError"));
      if (aborted) { setStatus("上传超时，已存本机，正在重试", "warn"); return false; }
      setStatusErr("同步失败", e); return false;
    }
    finally { to.done(); }
  }

  /* ★★ 直接写入（2026-12-10 省流量）：**不走**「先拉云端合并」的护栏。
     适用场景：调用方自己已经拉过云端、已经合并好、就是要写回这份合并结果。
     典型：发货计划系统的归档区（2.39MB）——它本来就必须「先拉再合并」，
     若再走护栏，一次 flushRec 会把归档**拉两遍**（自己一遍 + 护栏一遍），
     线上 348KB × 2 ≈ 700KB/次，30 秒一轮就是几十 MB/天。
     ⚠ 调用方必须自己保证「已经拉过云端并合并过」——否则会整份覆盖云端。
     ⚠ 也必须自己保证「拉不到云端就不推」（护栏的这条保护在这里没有）。 */
  async function pushDirect(key, value){
    if (!ready) return false;
    pushedKeys.add(key);
    const to = netTimeout();
    try {
      let q = client.from("app_data")
        .upsert({ key: key, value: value, updated_at: new Date().toISOString() });
      try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
      const { error } = await to.race(q);
      if (error) { setStatusErr("同步失败", error); return false; }
      setStatus("已同步 ☁", "ok");
      return true;
    } catch (e) {
      const aborted = (e && (e.name === "AbortError" || e.message === "AbortError"));
      if (aborted) { setStatus("上传超时，已存本机，正在重试", "warn"); return false; }
      setStatusErr("同步失败", e); return false;
    }
    finally { to.done(); }
  }

  // 改动后防抖上传（读取当前 localStorage 值）
  function autoPush(key) {
    if (!ready) return;
    clearTimeout(timers[key]);
    timers[key] = setTimeout(() => {
      let v; try { v = JSON.parse(localStorage.getItem(key)); } catch (e) { v = localStorage.getItem(key); }
      if (v !== null && v !== undefined) push(key, v);
    }, 900);
  }

  // 数组型数据的条数（非数组返回 -1）
  function arrLen(s) {
    try { const v = JSON.parse(s); return Array.isArray(v) ? v.length : -1; } catch (e) { return -1; }
  }

  // ★ 留底差集化（2026-10-26）
  //   以前：覆盖本机之前，把「本机整份旧值」原样存成 key+"__bak" —— 体积和主键一样大。
  //   发布记录 700K + 归档区 600K + 物料库 500K ≈ 1.8M 白占着额度，而且每次同步都重写一遍，
  //   所以「清完没几天又满」。
  //   现在：只留「本机有、下一份里没有」的那几条（通常 0~2 条），体积降到几百字符，
  //   回退能力一点不丢 —— 数据急救页的「并回」语义下，整份留底和差集留底结果完全等价。
  //
  //   键的取法：记录有 id 用 id、有单号用单号；都没有（物料库那种）就用整条内容。
  //   宁可多留（多留只是占点地方），也绝不能因为认不出同一条而漏留。
  function bakIdOf(x) {
    if (x && typeof x === "object") {
      if (x.id != null) return "i" + x.id;
      if (x.no != null && x.no !== "") return "n" + x.no;
      try { return "j" + JSON.stringify(x); } catch (e) {}
    }
    return "v" + String(x);
  }
  // 返回「本地有、下一份没有」的那些条；不是数组型数据时返回 null（调用方退回整份留底）
  function bakDiff(localStr, nextStr) {
    let a, b;
    try { a = JSON.parse(localStr); } catch (e) { return null; }
    try { b = JSON.parse(nextStr); } catch (e) { return null; }
    if (!Array.isArray(a) || !Array.isArray(b)) return null;
    const ids = new Set(b.map(bakIdOf));
    return a.filter(x => !ids.has(bakIdOf(x)));
  }
  // 写留底：只存「本机有、下一份里没有」的那些条。
  //   并且和旧留底**合并**（旧留底里现在仍然缺的也留着）——
  //   否则一次「没丢东西」的同步会把上一次真丢过的记录冲掉，回退能力就没了。
  function writeBak(key, localStr, nextStr) {
    try {
      const lost = bakDiff(localStr, nextStr);
      if (lost === null) { localStorage.setItem(key + "__bak", localStr); return; }   // 非数组型 → 整份
      const oldRaw = localStorage.getItem(key + "__bak");
      const prev = (oldRaw == null) ? [] : (bakDiff(oldRaw, nextStr) || []);
      const seen = new Set(), out = [];
      prev.concat(lost).forEach(x => {
        const id = bakIdOf(x);
        if (seen.has(id)) return;
        seen.add(id); out.push(x);
      });
      if (out.length) localStorage.setItem(key + "__bak", JSON.stringify(out));
      else { try { localStorage.removeItem(key + "__bak"); } catch (e) {} }
    } catch (e) {}
  }

  // ★ 留底瘦身（2026-10-26）
  //   用户机器上还留着旧版留下的「等大留底」（发布记录 700K + 归档区 600K + 物料库 500K ≈ 1.9M），
  //   那是「清完没几天又被同步写回来」的元凶。这里按新口径把它们重算一次：
  //   只留「旧留底里、现在仍然缺」的那几条 —— 在「并回」语义下与整份留底等价，
  //   不会少找回任何一条，但体积从几百 K 掉到几百字符。
  function slimBaks() {
    let saved = 0;
    let keys = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        // ★ 所有留底变体都要瘦身：__bak / _bak / __cloud / _cloud
        if (k && /(__bak|_bak|__cloud|_cloud)$/.test(k)) keys.push(k);
      }
    } catch (e) { return 0; }
    keys.forEach(k => {
      const base = k.replace(/(__bak|_bak|__cloud|_cloud)$/, "");
      if (!base || base === k) return;
      const cur = localStorage.getItem(base);
      const bak = localStorage.getItem(k);
      if (bak == null) return;
      const lost = bakDiff(bak, cur == null ? "" : cur);
      if (lost === null) return;                       // 不是数组型 → 不动
      const s = JSON.stringify(lost);
      if (lost.length === 0) {
        try { localStorage.removeItem(k); } catch (e) {}
        saved += bak.length;
      } else if (s.length < bak.length) {
        try { localStorage.setItem(k, s); } catch (e) { return; }
        saved += (bak.length - s.length);
      }
    });
    return saved;
  }

  // 拉取多个键，存在则写回 localStorage，结束后回调重渲染
  // ★ 防覆盖保护：云端数据明显少于本地时拒绝覆盖（例如云端被误清 / 另一台机器推了旧数据），
  //   并先把本地当前值备份成 key+"__bak"，任何一次覆盖都可回退。
  // force=true 表示用户手动点了「同步」，按用户意图强制以云端为准
  // merge={ key: (localStr, cloudStr) => mergedStr } 时该键走"合并"而不是"覆盖"（最安全，只增不减）
  async function pullAll(keys, after, force, merge) {
    try { slimBaks(); } catch (e) {}      // ★ 先把旧版留下的等大留底缩到最小（一次性迁移）
    if (!ready) { if (after) after(); return { failed: keys.slice(), ok: 0 }; }
    let keptLocal = false;
    const failed = [];
    /* ★ 性能（2026-10-19）：多个键并行拉取（原来是 for 里一路 await，4 个键白等 3 个往返）。
       每个键的合并/防覆盖/备份逻辑与原来完全一致，只是同时发起、各自落地。 */
    await Promise.all(keys.map(async (k) => {
      /* ★★★ 2026-12-16「一天 200MB」第三刀：页面每次打开/重载都会 pullAll 把
         计划(~984KB)+归档(~2.7MB)+物料库(~724KB)整份重下，即使云端戳根本没变。
         这里先花 ~1KB 查戳；本机有缓存且戳一致 ⇒ 整份正文 0 请求。
         force=true（数据急救/手动刷新）时照旧全量拉，不受影响。 */
      let cloudStamp = null, skipUnchanged = false;
      if (!force && k !== PROG_KEY){
        try {
          const local0 = localStorage.getItem(k);
          const known0 = localStorage.getItem(k + "__stamp");
          if (local0 && local0 !== "null" && known0){
            cloudStamp = await pullStamp(k);
            if (cloudStamp && cloudStamp === known0) skipUnchanged = true;
          }
        } catch (e) {}
      }
      if (skipUnchanged) return;
      const r0 = await pullResult(k);                          // ★ 用"自带结果"的拉取，避免并发拉取把失败状态洗掉
      if (!r0.ok) { failed.push(k); return; }                  // 这次真的没拉到 → 算失败（绝不据此覆盖本机）
      const v = r0.value;
      if (v === null) return;                                  // 云端确实还没有这条 → 不算失败
      const incoming = (typeof v === "string") ? v : JSON.stringify(v);
      const local = localStorage.getItem(k);
      if (local != null) {
        if (local === incoming) return;                        // 完全一致，省一次写
        // 合并模式：调用方自己决定怎么合（例如按 id 取并集），永不丢数据
        if (merge && typeof merge[k] === "function") {
          let merged = null;
          try { merged = merge[k](local, incoming); } catch (e) { merged = null; }
          if (typeof merged === "string" && merged !== local) {
            writeBak(k, local, merged);                     // ★ 只留「会丢的那几条」，不再留整份
            try { localStorage.setItem(k, merged); } catch (e) {}
          }
          return;
        }
        const ll = arrLen(local), cl = arrLen(incoming);
        if (!force && ll > 0 && cl >= 0 && cl * 100 < ll * 60) { // 云端不足本地的 60% → 判定为异常，保留本地
          // ★ 同样差集化：只存「云端有、本机没有」的那些条（「并回」语义下与整份等价）
          const _cd = bakDiff(incoming, local);
          try {
            if (_cd === null) localStorage.setItem(k + "__cloud", incoming);
            else if (_cd.length) localStorage.setItem(k + "__cloud", JSON.stringify(_cd));
            else localStorage.removeItem(k + "__cloud");
          } catch (e) {}
          keptLocal = true;
          return;
        }
        writeBak(k, local, incoming);                      // ★ 覆盖前留底：只留「会被覆盖掉的那几条」
      }
      try { localStorage.setItem(k, incoming); } catch (e) {}
      /* 记住这次拉取时看到的云端戳；下次戳相同就整段跳过（0 请求） */
      try { if (cloudStamp) localStorage.setItem(k + "__stamp", cloudStamp); } catch (e) {}
    }));
    if (keptLocal) setStatus("云端数据偏少，已保留本地", "warn");
    if (after) after();
    return { failed: failed, ok: keys.length - failed.length };
  }

  // 点状态标一键重推（诊断+自愈）：只重推本会话推过的键，push 内有护栏不会覆盖别人数据
  async function retryAll() {
    if (!ready) return 0;
    let ok = 0;
    for (const k of pushedKeys) {
      let v; try { v = JSON.parse(localStorage.getItem(k)); } catch (e) { v = localStorage.getItem(k); }
      if (v === null || v === undefined) continue;
      try { if (await push(k, v)) ok++; } catch (e) {}
    }
    if (ok) setStatus("已同步 ☁", "ok");
    return ok;
  }

  /* ===== 进度数据按月分片（2026-12-08）=====
     背景：进度全文 ~494KB，戳一变所有页面各自下载整份，是出站流量大头。
     做法：写入端照常写整份（兼容旧版页面 + 新设备兜底），额外按「客户|发货日期」
           把格子拆进 shipping_progress_m<YYYYMM>_v1 分片；
           读取端本机已有全量缓存时只读「当月+上月」两个分片（~50~200KB），
           新设备/分片缺失时自动回退整份。历史格子原地保留，不删除。
     ★ 合并逻辑完全复用 ScanLib.mergeProg（含 rv/rt/cx/bz 墓碑），这里不重写。 */
  const PROG_KEY = "shipping_progress_v1";
  const SHARD_PREFIX = "shipping_progress_m";
  function shardKey(ym){ return SHARD_PREFIX + ym.replace("-", "") + "_v1"; }
  function monthOfCell(rk){
    const m = /(\d{4})-(\d{2})/.exec(String(rk || ""));
    return m ? (m[1] + "-" + m[2]) : "";
  }
  function recentMonths(){
    const d = new Date(), out = [];
    for (let i = 0; i < 2; i++){
      const x = new Date(d.getFullYear(), d.getMonth() - i, 1);
      out.push(x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0"));
    }
    return out;
  }
  function splitProgByMonth(prog){
    const sh = {}, cur = recentMonths()[0];
    Object.keys(prog || {}).forEach(function(oid){
      const cells = prog[oid] || {};
      Object.keys(cells).forEach(function(rk){
        const ym = monthOfCell(rk) || cur;
        if (!sh[ym]) sh[ym] = {};
        if (!sh[ym][oid]) sh[ym][oid] = {};
        sh[ym][oid][rk] = cells[rk];
      });
    });
    return sh;
  }
  function mergeProgShards(a, b){
    const out = {};
    [a, b].forEach(function(obj){
      Object.keys(obj || {}).forEach(function(oid){
        if (!out[oid]) out[oid] = {};
        Object.keys(obj[oid] || {}).forEach(function(rk){ out[oid][rk] = obj[oid][rk]; });
      });
    });
    return out;
  }
  async function pushShards(prog){
    const shards = splitProgByMonth(prog);
    const months = recentMonths(), cur = months[0], prev = months[1];
    /* ★ 历史订单的近期改动也要让「只读当月+上月」的设备看到：
       9月发货的单在12月被点「货好」，格子本归9月分片，读端看不到。
       这里把最近45天内有更新(u)的格子额外复制一份进当前月分片。 */
    const cutoff = Date.now() - 45 * 24 * 3600 * 1000;
    Object.keys(prog || {}).forEach(function(oid){
      const cells = prog[oid] || {};
      Object.keys(cells).forEach(function(rk){
        const c = cells[rk];
        if (!c || (c.u || 0) < cutoff) return;
        const ym = monthOfCell(rk);
        if (ym === cur || ym === prev) return;      // 本来就在读端范围内
        if (!shards[cur]) shards[cur] = {};
        if (!shards[cur][oid]) shards[cur][oid] = {};
        shards[cur][oid][rk] = c;
      });
    });
    /* ★★ 2026-12-15 分片写入加固（根治「点了货好、大屏一直显示没好」）
       现场取证：12-14 21:03「杭州鑫洲制冷设备有限公司|2026-12-14」整份已是 s=1(货好)，
       而 12 月分片还停在 s=0(16:42 的旧值) —— 相差 4 小时 20 分且永不自愈。
       根因五条，全部在这里修掉：
         ① upsert 的 error 从不检查、异常被 catch(e){} 吞掉 → 分片写失败却当成功；
         ② 拉云端分片失败时 merged 退化成「只有本机数据」→ 拿本机数据盖掉云端，
            把别人（和自己）已上传的格子抹掉；
         ③ push() 只看整份结果就 return true → 手机端显示「已同步✓」、pending 被清、
            永远不重试，大屏（只读分片）永远看不到；
         ④ 分片比较用 JSON.stringify 逐字节 —— jsonb 会重排 key，永远不相等 →
            每次进度推送都重写全部 4 个月分片（≈417KB）→ 戳全变 → 全站重下；
         ⑤ 分片用「本机那一份」重建 —— 只读分片的设备本机没有整份真值，
            它写的分片会把云端更新的格子盖回旧值。
       另外只写读端看得见的月份（当月+上月）：历史分片冻结（整份始终保留全量历史，
       且 45 天副本已把近期改动复制进当月分片），每次推送省 ≈340KB。 */
    const failed = [];
    let pulled = false;
    const targets = Object.keys(shards).filter(function(ym){ return ym === cur || ym === prev; });
    for (const ym of targets){
      const sk = shardKey(ym), part = shards[ym] || {};
      let r = null;
      try{ r = await pullResultRaw(sk); } catch(e){ r = { ok:false, reason:String((e && e.message) || e) }; }
      if (!r || !r.ok){
        /* ★② 拉不到云端分片 ⇒ 绝不拿本机数据去盖云端。
           以前这里 merged=part，等于用本机那一份（可能很旧）覆盖整月分片，
           把别人已经上传的格子抹掉 —— 12-14 鑫洲那格就是这样丢的。 */
        failed.push(sk + "(拉取失败:" + ((r && r.reason) || "网络") + ")");
        continue;
      }
      let merged = part;
      if (r.value && typeof r.value === "object"){
        pulled = true;
        merged = (window.ScanLib && ScanLib.mergeProg) ? ScanLib.mergeProg(r.value, part) : mergeProgShards(r.value, part);
        /* ★ 2026-12-16：同样复查「本机动作更新却被云端 rv 压过」的格子 → 后写胜出 */
        merged = applyReassert(merged, r.value, part).data;
        /* ★④ 规范化比较（jsonb 重排 key，逐字节永远不等 → 每次都重写分片 → 戳全变 → 全站重下） */
        try{ if (canon(merged) === canon(r.value)) continue; }catch(e){}
      }
      const to = netTimeout();
      try{
        let q = client.from("app_data").upsert({ key: sk, value: merged, updated_at: new Date().toISOString() });
        try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
        const { error } = await to.race(q);
        /* ★① 分片写失败必须报出来，绝不静默吞掉 —— 否则大屏永远看不到这次改动 */
        if (error) { failed.push(sk + "(" + (error.message || "写入失败") + ")"); continue; }
      } catch (e) {
        failed.push(sk + "(" + String((e && e.message) || e) + ")");
      } finally { to.done(); }
    }
    return { ok: failed.length === 0, failed: failed, targets: targets, pulled: pulled };
  }

  async function pullResult(key){
    if (key !== PROG_KEY) return pullResultRaw(key);
    let local = null;
    try { local = localStorage.getItem(PROG_KEY); } catch (e) {}
    const hasLocal = !!local && local !== "{}" && local !== "null";
    if (!hasLocal) return pullResultRaw(PROG_KEY);   // 新设备：整份兜底（一次）
    const months = recentMonths();
    const shKeys = months.map(shardKey);
    /* ★ 2026-12-17：只拉「戳真的变了」的那一个月分片。
       以前每次进度戳变化，所有设备都把当月+上月两片全下（~40KB wire/设备）。
       戳本来就是同一次 in 查询拿到的，这里直接复用；没变的那个月用本机缓存顶上。 */
    const cStamp = stampFromCache(shKeys);
    const canReuse = cStamp.hitAll;
    const rs = await Promise.all(months.map(function(ym, idx){
      const sk = shKeys[idx];
      if (canReuse){
        try{
          const cs = localStorage.getItem(sk + "__shard_stamp");
          const cb = localStorage.getItem(sk + "__shard");
          if (cs && cb && cs === cStamp.value[sk]){
            const v = JSON.parse(cb);
            if (v && typeof v === "object") return { ok:true, value:v, cached:1 };
          }
        }catch(e){}
      }
      return pullResultRaw(sk);
    }));
    /* ★ 分片自愈（2026-12-08）：分片只在扫码/司机页写进度时才生成，
       发布后若无人点「货好」，所有设备一直回退整份 494KB，优化等于零。
       这里用本机已有的完整缓存一次性建立分片（写操作后台异步、不阻塞本次读取），
       下次读取就能走当月+上月小分片。多台设备同时建立也安全：pushShards 先拉云端再合并。 */
    if (rs.every(function(r){ return r.ok && !r.value; })){
      /* 分片全都「拉成功但没数据」= 云端还没建过分片（老设备 / 刚上线这套分片）。
         这里必须拉整份拿**云端真数据**（本机缓存可能比云端旧），
         并用整份在后台建立分片，下次就能走小分片。
         ★ 注意用 r.ok && 区分「拉失败」和「确实没数据」：
           拉失败的情况在下面用本机缓存兜底，绝不为了网络抖动去烧 511KB。 */
      try{
        const full = JSON.parse(local);
        if (full && typeof full === "object" && Object.keys(full).length){
          setTimeout(function(){ try{ pushShards(full); }catch(e){} }, 0);
        }
      }catch(e){}
      return pullResultRaw(PROG_KEY);
    }
    /* ★★★ 省流量根治（2026-12-10）：分片拉失败时**绝不退化成拉 511KB 整份**。
       以前 `rs.some(r => !r.ok)` 就整份兜底 —— 手机弱网下分片请求超时很正常，
       于是每隔几秒就白烧一次 511KB（线上 ~74KB），一天下来几百 MB。
       现在：分片失败 → 用本机缓存里那一月的分片顶上（进度只是慢一点，数据不丢）；
       本机也没有 → 才退回整份（一次性兜底）。
       ★ 返回值带 stale:1 表示「这是本机缓存兜底，不是云端最新」——
         调用方必须据此**不写进度戳**，否则会误以为已是最新、之后云端真变了也不再拉。 */
    const localSh = (function(){ try { return splitProgByMonth(JSON.parse(local || "{}")); }catch(e){ return null; } })();
    let allShardOk = true;
    rs.forEach(function(r, i){
      if (r.ok) return;
      const part = localSh ? localSh[months[i]] : null;
      if (part && Object.keys(part).length){ r.ok = true; r.value = part; r.stale = 1; }
      else allShardOk = false;
    });
    if (!allShardOk){
      /* 分片全拿不到 + 本机也没备份：只能整份兜底（新设备第一次）。
         ★ 本机有缓存时优先用缓存（stale），绝不为了「新鲜」烧 511KB。 */
      try { const v = JSON.parse(local); if (v && typeof v === "object" && Object.keys(v).length) return { ok: true, value: v, stale: 1 }; }catch(e){}
      return pullResultRaw(PROG_KEY);
    }
    /* 真拉到新分片就更新本机分片缓存 + 对应戳；下次同戳直接复用，0 请求 */
    rs.forEach(function(r, i){
      if (!r || !r.ok || r.stale || r.cached || !r.value || typeof r.value !== "object") return;
      try{
        const sk = shKeys[i];
        localStorage.setItem(sk + "__shard", JSON.stringify(r.value));
        if (canReuse && cStamp.value[sk]) localStorage.setItem(sk + "__shard_stamp", cStamp.value[sk]);
      }catch(e){}
    });
    let merged = {};
    rs.forEach(function(r){ if (r.value && typeof r.value === "object") merged = mergeProgShards(merged, r.value); });
    const stale = rs.some(function(r){ return r.stale; }) ? 1 : 0;
    return { ok: true, value: merged, stale: stale };
  }

  /* ★ 2026-12-09：进度分片原本查两片=两次 GET；每次 GET 的响应头+CF cookie 约 800B，
     比 48B 正文大十几倍，两个高频页面×2s 轮询就是流量大头。改成一次 in 查询同时取两片戳，
     请求数减半；正文从 48B 变约 150B，仍然远小于一次 HTTP 头开销。
     ★ 2026-12-10：单键也走共享缓存（同机多标签不再重复查同一个戳）。 */
  async function pullStamp(key){
    /* 共享缓存命中 → 0 请求 */
    const rawKeys = (key === PROG_KEY) ? recentMonths().map(shardKey) : [key];
    const c = stampFromCache(rawKeys);
    if (c.hitAll) return (key === PROG_KEY) ? progStampFrom(c.value) : (c.value[key] !== undefined ? c.value[key] : null);

    if (key !== PROG_KEY){
      const v = await pullStampRaw(key);
      /* 只缓存「查到了值」的；查不到（null）可能是网络问题，不写缓存 */
      if (v) { const raw = {}; raw[key] = v; writeStampCache(raw); }
      return v;
    }
    const keys = rawKeys;
    const to = netTimeout();
    try{
      let q = client.from("app_data").select("key,updated_at").in("key", keys);
      try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
      const { data, error } = await to.race(q);
      if (error) return pullStampRaw(PROG_KEY);
      const raw = {};
      (data || []).forEach(function(x){ if (x && x.key) raw[x.key] = x.updated_at || null; });
      const valid = Object.keys(raw).map(function(k){ return raw[k]; }).filter(Boolean).sort();
      if (valid.length) writeStampCache(raw);
      return valid.length ? valid[valid.length - 1] : pullStampRaw(PROG_KEY);
    }catch(e){ return pullStampRaw(PROG_KEY); }
    finally { to.done(); }
  }

  /* ★★★ 2026-12-10 戳共享缓存（流量根治第二刀）：
     实测每个戳查询请求出站 ≈1.3KB（正文只有 48–148B，其余全是 938B 响应头 + 291B
     Cloudflare __cf_bm cookie）。**流量 = 请求次数 × 1.3KB，与数据量无关**。
     全站约 6.6 万次/天 ≈ 96MB/天，与账单吻合。

     优化：戳（updated_at）是「全站所有页面都要问的同一个问题」——
     「云端数据变了吗？」。同一台电脑开多个标签（发货页 + 看板 + 大屏）时，
     每个标签各自发请求问同一件事，纯属重复消耗。

     这里把戳结果放进 localStorage 做跨标签共享：
       · 10 秒 TTL 内 → 直接复用别人查过的结果，0 请求
       · 任何标签查到新戳 → 写 localStorage → 其它标签 storage 事件即时获知
       · 失败不写缓存（下次照常重试，不会卡在错误状态）
       · 同标签并发调用合并成 1 个请求（Promise 去重）
     预期：同机多开标签的请求数降到 1/N，实时性不变（TTL 只有 10 秒，
     远小于各页 20–60 秒的轮询周期，不会拖慢数据刷新）。 */
  const STAMP_CACHE_KEY = "cloud_stamp_cache_v1";
  /* ★ 2026-12-17「一天 100MB」第三刀：自适应戳缓存。
     线上抓包：稳态开销几乎全在「请求次数 × ~1.3KB 响应头」，正文很小。
     原来固定 30s TTL ⇒ 每台电脑每分钟至少 2 次戳请求，全天几十万次。
     现在：云端戳最近 5 分钟动过（现场正在点货好）→ 60s，保证分钟级同步；
     连续 5 分钟没变化（ idle / 夜里）→ 300s，请求量降到 1/10。
     焦点/可见时页面仍会立刻触发一次拉取（各页已有监听），实时性不受损。 */
  const STAMP_TTL_MS = 60000;          // 活动期 60s（原 30s）
  const STAMP_TTL_IDLE_MS = 300000;    // 静止期 300s
  const STAMP_ACTIVE_WINDOW_MS = 300000; // 最近一次戳变化后 5 分钟内算「活动期」
  function stampTTL(){
    try{
      const o = JSON.parse(localStorage.getItem(STAMP_CACHE_KEY) || "null");
      if (o && o.chg && (Date.now() - o.chg) < STAMP_ACTIVE_WINDOW_MS) return STAMP_TTL_MS;
    }catch(e){}
    return STAMP_TTL_IDLE_MS;
  }
  let stampInflight = null;            // 同标签并发去重：{keys:"a|b", promise:Promise}
  let stampCacheMem = {};              // 本标签内存缓存（避免每次都读 localStorage）

  function readStampCache(){
    try{
      const raw = localStorage.getItem(STAMP_CACHE_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (!o || !o.m || typeof o.m !== "object") return null;
      if (!o.at || (Date.now() - o.at) > stampTTL()) return null;   // 过期（活动 60s / 静止 300s）
      return o;
    }catch(e){ return null; }
  }

  function writeStampCache(map){
    if (!map) return;
    /* ★ 合并而不是覆盖：不同标签查的是不同键（计划戳 / 进度戳 / 物料戳…），
       覆盖会把别的标签刚查到的戳冲掉 → 它下次还得重查，白白多发请求。
       这里合并成一个表，时间戳取「本次写入」的时刻。 */
    let prev = null;
    try { const raw = localStorage.getItem(STAMP_CACHE_KEY); if (raw) prev = JSON.parse(raw); }catch(e){}
    let merged = {};
    if (prev && prev.m && typeof prev.m === "object" && prev.at && (Date.now() - prev.at) <= stampTTL()){
      merged = prev.m;
    }
    /* ★ 戳真的变了才刷新「活动期」窗口：静止期拉长缓存，现场有动作又立刻缩回 60s */
    let changed = false;
    for (const k in map){ if (merged[k] !== map[k]) changed = true; merged[k] = map[k]; }
    const o = { at: Date.now(), m: merged, chg: changed ? Date.now() : ((prev && prev.chg) || 0) };
    stampCacheMem = o;
    try { localStorage.setItem(STAMP_CACHE_KEY, JSON.stringify(o)); }catch(e){}
  }

  /* 从缓存里取指定键的戳；返回 {hitAll, hitPart, value}
     hitAll=true → 全部命中，0 请求直接用
     hitPart    → 部分命中，调用方只需补查缺的键 */
  function stampFromCache(keys){
    const c = readStampCache();
    if (!c) return { hitAll:false, hitPart:false, value:{} };
    const out = {}, missing = [];
    for (const k of keys){
      if (k in c.m) out[k] = c.m[k]; else missing.push(k);
    }
    return { hitAll: !missing.length, hitPart: !!Object.keys(out).length, value:out, missing:missing };
  }

  /* 别的标签页查到了新戳 → 通过 storage 事件同步进本标签内存缓存 */
  function onStampCacheEvent(e){
    if (!e || e.key !== STAMP_CACHE_KEY) return;
    try{
      const o = JSON.parse(e.newValue || "null");
      if (o && o.m && o.at && (Date.now() - o.at) <= stampTTL()) stampCacheMem = o;
    }catch(e){}
  }
  if (typeof window !== "undefined" && window.addEventListener){
    try { window.addEventListener("storage", onStampCacheEvent); }catch(e){}
  }

  async function pullStamps(keys){
    if (!ready || !Array.isArray(keys) || !keys.length) return {};
    const uniq = [];
    keys.forEach(function(k){
      const list = (k === PROG_KEY) ? recentMonths().map(shardKey) : [k];
      list.forEach(function(x){ if (uniq.indexOf(x) < 0) uniq.push(x); });
      /* ★ 2026-12-15：进度键额外把「整份」的戳也一起查回来（同一个 in 查询，只多几十字节）。
         读端据此判断「分片是不是落后于整份」——整份戳明显比分片戳新，说明分片那次写失败了，
         读端就能拉整份真值自愈。返回的 map[键+"@whole"] 里就是整份的戳。 */
      if (k === PROG_KEY && uniq.indexOf(PROG_KEY) < 0) uniq.push(PROG_KEY);
    });
    if (!uniq.length) return {};

    /* ① 先看共享缓存：全部命中就 0 请求直接返回 */
    const c = stampFromCache(uniq);
    if (c.hitAll){
      return stampsMap(keys, c.value);
    }
    /* ①' 部分命中：只补查缺的键，命中过的直接复用（省掉整轮重查） */
    const needKeys = c.hitPart ? c.missing : uniq;
    if (!needKeys.length){
      return stampsMap(keys, c.value);
    }

    /* ② 同标签并发去重：已有请求在飞就等它，不重复发。
       ⚠ 只有「要查的键集合完全相同」才能复用同一个在飞请求 ——
       否则会拿到键对不上的结果。键不同就各发各的。 */
    if (stampInflight && stampInflight.keys === needKeys.join("|")) return stampInflight.promise;

    const myKeys = needKeys.join("|");
    let promise = null;
    promise = (async function(){
      const to = netTimeout();
      try{
        let q = client.from("app_data").select("key,updated_at").in("key", needKeys);
        try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
        const { data, error } = await to.race(q);
        if (error) throw error;
        const raw = {};
        (data || []).forEach(function(x){ if (x && x.key) raw[x.key] = x.updated_at || null; });
        /* 写共享缓存（合并写，不覆盖别人查到的键） */
        writeStampCache(raw);
        /* 本次要返回的完整结果 = 缓存里原有的 + 本次新查的 */
        const all = {};
        if (c.hitPart) for (const k in c.value) all[k] = c.value[k];
        for (const k in raw) all[k] = raw[k];
        return stampsMap(keys, all);
      }catch(e){
        const out = {};
        for (const k of keys) { try { out[k] = await pullStamp(k); } catch (e2) { out[k] = null; } }
        return out;
      }
      finally { to.done(); if (stampInflight && stampInflight.promise === promise) stampInflight = null; }
    })();
    stampInflight = { keys: myKeys, promise: promise };
    return promise;
  }

  /* 统一出图：进度键额外给出「整份」的戳（键名 + "@whole"），供读端判断分片是否落后 */
  function stampsMap(keys, all){
    const map = {};
    keys.forEach(function(k){
      map[k] = (k === PROG_KEY) ? progStampFrom(all) : (all[k] !== undefined ? all[k] : null);
      if (k === PROG_KEY){
        map[k + "@whole"] = (all[PROG_KEY] !== undefined ? all[PROG_KEY] : null);
        /* ★ 2026-12-17：把每个月分片的戳单独给出（同一次 in 查询，0 额外请求），
           读端据此只拉「真变了的那一个月」，不再每次都下 2 个分片。 */
        recentMonths().forEach(function(ym){
          const sk = shardKey(ym);
          map[k + "@" + ym] = (all[sk] !== undefined ? all[sk] : null);
        });
      }
    });
    return map;
  }

  /* 从原始分片戳里取进度键的最新戳（与 pullStamp(PROG_KEY) 语义一致） */
  function progStampFrom(raw){
    const pv = recentMonths().map(function(ym){ return raw[shardKey(ym)]; }).filter(Boolean).sort();
    return pv.length ? pv[pv.length - 1] : null;
  }

  /* ★ 强制绕过缓存拿真值（2026-12-10）：
     有一类场景**必须**拿到云端此刻的真实戳，不能用缓存里的旧值 ——
     比如 push 之后回读「云端现在的版本号」，用来判断自愈是否完成。
     拿到旧值 → 判定「云端又变了」→ 每轮整份推送（计划 925KB + 归档 2.5MB），
     一天白烧几百 MB（这正是 2026-12-09 踩过的坑）。
     用法：CloudSync.pullStampFresh(key)。 */
  async function pullStampFresh(key){
    if (key !== PROG_KEY){
      const v = await pullStampRaw(key);
      if (v) { const raw = {}; raw[key] = v; writeStampCache(raw); }   // 刷新共享缓存
      return v;
    }
    const keys = recentMonths().map(shardKey);
    const to = netTimeout();
    try{
      let q = client.from("app_data").select("key,updated_at").in("key", keys);
      try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
      const { data, error } = await to.race(q);
      if (error) return pullStampRaw(PROG_KEY);
      const raw = {};
      (data || []).forEach(function(x){ if (x && x.key) raw[x.key] = x.updated_at || null; });
      const valid = Object.keys(raw).map(function(k){ return raw[k]; }).filter(Boolean).sort();
      /* ★ 拿到真值后顺手刷新共享缓存：否则同机其它标签还拿着旧戳，
         会继续判定「云端变了」→ 反复拉全文。刷新后它们直接复用新戳。 */
      if (valid.length) writeStampCache(raw);
      return valid.length ? valid[valid.length - 1] : pullStampRaw(PROG_KEY);
    }catch(e){ return pullStampRaw(PROG_KEY); }
    finally { to.done(); }
  }

  /* ★ 2026-12-15 进度推送退避（省流量护栏）：
     分片失败现在会如实返回 false → 调用方 8 秒一轮自动重试。
     若分片一直写不进去，每轮都要「拉整份（gzip 后 ~85KB）+ 拉分片（~20KB×2）」，
     8 秒一轮 ≈ 2GB/天 —— 一天就能烧穿 5GB/月 的额度。
     这里给进度推送加退避：失败后 1 分钟 → 3 分钟 → 5 分钟（封顶）；
     ★「本机有新改动」时立即放行 —— 用户刚点的「货好」绝不能被退避挡住。 */
  const PROG_BACKOFF = [60000, 180000, 300000];
  /* 便宜够用的「数据变没变」指纹：只要能分辨新旧即可，不需要规范化指纹。
     canon() 要 38ms + 生成 417KB 字符串，正常路径上太贵；
     这里用 JSON.stringify(7ms) + 简易哈希，且只在「已经失败过」时才算。 */
  function progValueSig(v){
    let s = '';
    try { s = JSON.stringify(v) || ''; } catch(e){ s = String(v); }
    let h = 5381;
    for (let i = 0; i < s.length; i++){ h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; }
    return s.length + ':' + h;
  }
  function progBackoffNext(value){
    progFailCount = Math.min(progFailCount + 1, PROG_BACKOFF.length);
    progNextTryAt = Date.now() + PROG_BACKOFF[progFailCount - 1];
    try { progLastAttempt = progValueSig(value); } catch(e){}   // 记住失败时那份数据的指纹
  }
  /* ★★★ 2026-12-15 写端轻量化（治「昨天流量 190MB」）：
     一次「点货好」原本要付 1.4MB：
       ① pushRaw 护栏拉整份 529KB  ② upsert 整份 529KB
       ③ pushShards 拉 4 个月分片 547KB  ④ upsert 4 个分片 547KB
     而**所有读端（大屏/扫码/司机/看板）现在都只读分片**，
     整份只有「新设备首次兜底」和「旧版页面」才需要。
     ⇒ 写端不再无条件拉+推整份，改为：
        · 正常推送：只拉读窗口分片（当月+上月）→ 合并 → 只写分片
        · 整份：低频补写（默认 30 分钟一次），保证新设备兜底不读到太旧的整份
     这样一次点货好 ≈ 308KB（拉2片）+ 写2片，**省掉 1.1MB / 次**。
     ★ 关键安全点：分片合并仍然「先拉云端分片再合并」（rv 大者赢），
       绝不会拿本机旧数据盖掉云端 —— 12-14 鑫洲那格就是这么丢的。 */
  let progWholeAt = 0;
  const PROG_WHOLE_TTL = 30 * 60 * 1000;      // 整份低频补写周期
  /* ★★★ 2026-12-16「后写胜出」复查（现场事故修复）
     --------------------------------------------------------------------------
     合并规则是「rv 大者赢」，而 rv 是每台设备按**自己本机那一格**累加的：
       · 本机缓存落后（rv 小）时，它的真实新动作会被云端的高 rv **静默吞掉**
         —— 设备照样显示「已同步 ✓」，云端却根本没收到（现场：门口大屏 8 单已完成，
         内部大屏还是「货好」，两屏对不上）；
       · 云端格子一旦丢失，各设备只能重建 rv=1 的新格子，
         「后点的货好」反而盖掉了「先到的车」。
     这里在合并之后按**动作时间 u** 复查一遍：本机这一格的动作时间比云端新
     ⇒ 用「云端 rv + 1」重写它。后做的动作一定赢；陈旧本机永远盖不掉云端新状态。 */
  function applyReassert(merged, cloudView, local){
    try{
      const SL = (window.ScanLib || (typeof ScanLib !== "undefined" ? ScanLib : null));
      if (!SL || !SL.reassertProg) return { data: merged, count: 0 };
      const ra = SL.reassertProg(cloudView || {}, local || {});
      if (!ra || !ra.count || !ra.cells) return { data: merged, count: 0 };
      const out = merged || {};
      Object.keys(ra.cells).forEach(function(rk){
        out[rk] = out[rk] || {};
        Object.keys(ra.cells[rk]).forEach(function(ck){ out[rk][ck] = ra.cells[rk][ck]; });
      });
      return { data: out, count: ra.count };
    }catch(e){ return { data: merged, count: 0 }; }
  }

  async function pushProgLight(value, forceWhole){
    const months = recentMonths(), cur = months[0], prev = months[1];
    /* ★★ 写端自愈（保留 12-14 事故的修复能力）：
       分片落后于整份时（整份已写成功、分片写失败那次），必须用整份真值把分片拉回来。
       判断依据：整份戳比分片戳新（pullStamps 会同时给出这两个戳）——
       整份比分片新 ⇒ 分片落后 ⇒ 这次拉整份真值自愈（代价 529KB，但**只在落后时**付）。
       平时（整份不比分片新）⇒ 完全不碰整份，一次点击只付 308KB（拉 2 个读窗口分片）。
       ★ 这两条同时成立才既省流量又保留自愈。 */
    /* ① 先拉读窗口的两个分片（云端真值），失败就绝不写 */
    const cloud = {};
    let pulled = false;
    for (const ym of [cur, prev]){
      const sk = shardKey(ym);
      let r = null;
      try{ r = await pullResultRaw(sk); } catch(e){ r = { ok:false, reason:String((e && e.message) || e) }; }
      if (!r || !r.ok){
        /* 拉不到分片 ⇒ 宁可不推（返回 false，pending 保留、下一轮重试）。
           绝不能拿本机数据盖云端 —— 那会把别人已上传的格子抹掉。 */
        return { ok:false, failed:[sk + "(拉取失败:" + ((r && r.reason) || "网络") + ")"], pulled:false };
      }
      pulled = true;
      if (r.value && typeof r.value === "object") cloud[ym] = r.value;
    }
    /* ★★ 写端自愈（保留 12-14 事故的修复能力）：
       分片落后于整份时（那次整份写成功、分片写失败），必须用整份真值把分片拉回来。
       判断依据：整份戳比分片戳新 60 秒以上 ⇒ 分片落后 ⇒ 拉整份真值自愈。
       ★ 这一步**只在判定落后后才拉整份**（529KB），平时一次都不付；
         且判定用的戳查询与上面的分片拉取**合并成一次 in 查询**（正文几百字节），
         不额外增加请求数、不延长弱网超时。 */
    let truth = null;                 // 云端整份真值（仅在需要自愈时才拉）
    let stamps = null;                // ★ 2026-12-16：提到外层，整份保鲜判定复用，不再为判断而多拉 505KB
    try {
      stamps = await withNetDeadline(() => pullStamps([PROG_KEY]), 4000);
      const sw = stamps && stamps[PROG_KEY + "@whole"];
      const ss = stamps && stamps[PROG_KEY];
      if (sw && ss){
        const tw = Date.parse(sw), ts = Date.parse(ss);
        if (!isNaN(tw) && !isNaN(ts) && (tw - ts) > 60000){
          const r = await pullResultRaw(PROG_KEY);
          if (r && r.ok && r.value && typeof r.value === "object") truth = r.value;
        }
      }
    } catch(e){ truth = null; }
    /* ② 合并：本机数据 + 云端分片真值（rv 大者赢）
       ★ 若判定需要自愈（truth 非空），再把「整份真值」也合并进来 ——
         这样落后于分片的格子（12-14 鑫洲那格）会被真值纠正，当场自愈。
       合并顺序：云端整份真值 → 云端分片 → 本机（rv 大者赢，层层叠加不丢数据） */
    let mergedAll = {};
    const SL = (window.ScanLib || (typeof ScanLib !== "undefined" ? ScanLib : null));
    const localShards = splitProgByMonth(value || {});
    const truthShards = truth ? splitProgByMonth(truth) : null;
    let reassertCount = 0;
    for (const ym of [cur, prev]){
      const local = localShards[ym] || {};
      const cloudPart = cloud[ym] || {};
      const truthPart = (truthShards && truthShards[ym]) || {};
      let merged = local;
      if (Object.keys(cloudPart).length){
        merged = (SL && SL.mergeProg) ? SL.mergeProg(cloudPart, local) : mergeProgShards(cloudPart, local);
      }
      if (Object.keys(truthPart).length){
        merged = (SL && SL.mergeProg) ? SL.mergeProg(truthPart, merged) : mergeProgShards(truthPart, merged);
      }
      /* ★ 2026-12-16：合并完再复查一次「本机动作更新、却被云端 rv 压过」的格子
         → 用云端 rv+1 重写（后写胜出）。否则本机这次改动会被静默吞掉。 */
      let cloudView = cloudPart;
      if (Object.keys(truthPart).length){
        cloudView = (Object.keys(cloudPart).length)
          ? ((SL && SL.mergeProg) ? SL.mergeProg(truthPart, cloudPart) : mergeProgShards(truthPart, cloudPart))
          : truthPart;
      }
      const ra = applyReassert(merged, cloudView, local);
      merged = ra.data; reassertCount += ra.count;
      mergedAll[ym] = merged;
    }
    /* ③ 只写读窗口分片；内容没变就跳过（戳不乱变 → 全站不被迫重下） */
    const failed = [];
    let wrote = false;
    for (const ym of [cur, prev]){
      const sk = shardKey(ym), merged = mergedAll[ym] || {};
      const cloudPart = cloud[ym] || {};
      try{ if (canon(merged) === canon(cloudPart)) continue; }catch(e){}
      const to = netTimeout();
      try{
        let q = client.from("app_data").upsert({ key: sk, value: merged, updated_at: new Date().toISOString() });
        try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
        const { error } = await to.race(q);
        if (error) { failed.push(sk + "(" + (error.message || "写入失败") + ")"); continue; }
        wrote = true;
      } catch (e) {
        failed.push(sk + "(" + String((e && e.message) || e) + ")");
      } finally { to.done(); }
    }
    /* ④ 整份补写：只在「整份确实落后」时才做，保证新设备兜底不读到旧进度。
       读端只有「无本地缓存的新设备」才依赖整份；整份落后 ⇒ 新手机看到过期进度。
       但每次点击都重写整份 = 1.1MB/次（一半是 529KB 下行拉整份）→ 14 日流量爆掉的主因。
       折中（只在真需要时才付代价）：
         · 整份**缺本机刚写的格子**（rv 比本机小 / 缺失）→ 立刻补写
         · 整份已含最新、距上次补写 < 30 分钟 → 跳过（省流量）
         · 距上次补写 ≥ 30 分钟 → 补写一次（长期保鲜）
       效果：连续操作时**一次都不付**这 1.1MB；只有「整份落后」时才付。 */
    let wholeDone = false;
    let needWhole = !!forceWhole;
    /* ★★★ 2026-12-16「一天 200MB」第二刀：原实现每次点货好都无条件拉整份 505KB，
       只为判断「整份是不是缺了本机刚写的格子」。但整份戳/分片戳已在上面同一次查询里拿到，
       且整份每 30 分钟保鲜一次 —— 没落后、又刚保鲜过 ⇒ 整个判断跳过（0 请求）。
       只有「整份落后于分片」或「距上次补写 ≥30 分钟」才付这 505KB。 */
    let wholeSkip = false;
    if (!needWhole && progWholeAt && (Date.now() - progWholeAt) < PROG_WHOLE_TTL && stamps){
      try{
        const sw0 = stamps[PROG_KEY + "@whole"], ss0 = stamps[PROG_KEY];
        const tw0 = Date.parse(sw0), ts0 = Date.parse(ss0);
        if (!isNaN(tw0) && !isNaN(ts0) && tw0 >= ts0) wholeSkip = true;
      }catch(e){}
    }
    if (!needWhole && !wholeSkip){
      try{
        const wr = await pullResultRaw(PROG_KEY);
        const wv = (wr && wr.ok && wr.value && typeof wr.value === "object") ? wr.value : null;
        if (!wv){
          needWhole = true;                                   // 云端整份还没建 → 必须建
        }else{
          const ls = splitProgByMonth(value || {});
          let missing = false;
          for (const ym of [cur, prev]){
            const part = ls[ym] || {};
            for (const oid of Object.keys(part)){
              const cc = part[oid] || {};
              const wc = wv[oid] || {};
              for (const rk of Object.keys(cc)){
                const a = cc[rk], b = wc[rk];
                if (!b || (Number(b.rv)||0) < (Number(a.rv)||0)){ missing = true; break; }
              }
              if (missing) break;
            }
            if (missing) break;
          }
          if (missing) needWhole = true;
          else if (progWholeAt === 0) needWhole = true;       // 从没补写过 → 补一次
          else if ((Date.now() - progWholeAt) >= PROG_WHOLE_TTL) needWhole = true;
        }
        progWholeAt = Date.now();
      } catch(e){ needWhole = false; }
    }
    if (needWhole){
      try{
        /* 先拉整份合并出真值，再写整份 —— 护栏自己会做这次拉取 */
        const mergedWhole = await buildWholeTruth(value);
        /* ★ 内容与云端整份完全一致 ⇒ **绝不 upsert**（护栏 D）：
           upsert 一定刷新 updated_at → 整份戳一变 → 所有读端判定「云端变了」
           → 全站重下整份。这是 2026-12-09 踩过的坑（一天白烧几百 MB）。
           比较必须用规范化串（canon）：jsonb 会重排 key，逐字节永远判不出「没变」。 */
        if (mergedWhole){
          try{
            const wr2 = await pullResultRaw(PROG_KEY);
            const cur2 = (wr2 && wr2.ok && wr2.value && typeof wr2.value === "object") ? wr2.value : null;
            if (cur2 && canon(mergedWhole) === canon(cur2)){ needWhole = false; }
          } catch(e){}
        }
        if (mergedWhole && needWhole){
          const to = netTimeout();
          try{
            let q = client.from("app_data").upsert({ key: PROG_KEY, value: mergedWhole, updated_at: new Date().toISOString() });
            try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
            const { error } = await to.race(q);
            if (!error) wholeDone = true;
          } catch (e) {}
          finally { to.done(); }
        }
      } catch(e){}
    }
    return { ok: failed.length === 0, failed: failed, pulled: pulled, wrote: wrote, whole: wholeDone, reassert: reassertCount };
  }

  /* ★ 页面加载后的一次后台整份补写（30 分钟后每 30 分钟一次）。
     目的：让整份始终保持在 30 分钟内的新鲜度 —— 新设备兜底不会拿到很旧的整份，
     同时把整份的开销从「每次点击 1.1MB」摊薄到「30 分钟 1.1MB」。 */
  const WHOLE_LAST_KEY = "shipping_whole_refresh_at_v1";   // ★ 2026-12-16：跨刷新记住整份保鲜时间
  async function refreshWholeProg(){
    if (!ready) return false;
    /* ★ 页面反复打开/自动重载时，30 分钟内只保鲜一次 —— 以前每次加载都可能白拉 505KB 整份 */
    try {
      const last = Number(localStorage.getItem(WHOLE_LAST_KEY) || 0) || 0;
      if (Date.now() - last < PROG_WHOLE_TTL) return false;
    }catch(e){}
    let v = null;
    try { v = JSON.parse(localStorage.getItem(PROG_KEY) || "null"); } catch(e){ v = null; }
    if (!v || typeof v !== "object" || !Object.keys(v).length) return false;
    /* ★★ 只在「整份确实落后」时才付 529KB：
         · 距上次补写 < 30 分钟 → 直接跳过（页面反复刷新也不烧流量）
         · 整份戳 ≥ 分片戳（整份不比分片旧）→ 不需要补（内容已是最新）
       这样「每次打开页面都拉整份」的老毛病（≈1MB/次）彻底消失。 */
    try {
      const stamps = await withNetDeadline(() => pullStamps([PROG_KEY]), 4000);
      const sw = stamps && stamps[PROG_KEY + "@whole"];
      const ss = stamps && stamps[PROG_KEY];
      /* ★ 没拿到整份戳就绝不盲拉 505KB（之前戳查询缺整份键时会误判成「落后」） */
      if (!sw || !ss) return false;
      const tw = Date.parse(sw), ts = Date.parse(ss);
      if (!isNaN(tw) && !isNaN(ts) && tw >= ts) return false;   // 整份不比分片旧 → 无需补
    } catch(e){}
    progWholeAt = Date.now();
    try {
      const mergedWhole = await buildWholeTruth(v);
      if (!mergedWhole) return false;
      const to = netTimeout();
      try{
        let q = client.from("app_data").upsert({ key: PROG_KEY, value: mergedWhole, updated_at: new Date().toISOString() });
        try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
        const { error } = await to.race(q);
        if (error) return false;
      } finally { to.done(); }
      try { localStorage.setItem(WHOLE_LAST_KEY, String(Date.now())); }catch(e){}
      return true;
    } catch(e){ return false; }
  }

  /* 取云端整份 + 本机进度合并出「整份真值」——给整份低频补写用 */
  async function buildWholeTruth(value){
    let r = null;
    try { r = await pullResultRaw(PROG_KEY); } catch(e){ r = { ok:false }; }
    const cloudWhole = (r && r.ok && r.value && typeof r.value === "object") ? r.value : null;
    if (!cloudWhole) return null;
    const SL = (window.ScanLib || (typeof ScanLib !== "undefined" ? ScanLib : null));
    try {
      let merged = (SL && SL.mergeProg) ? SL.mergeProg(cloudWhole, value) : mergeProgShards(cloudWhole, value);
      /* ★ 2026-12-16：整份同样要复查「本机动作更新却被云端 rv 压过」的格子。
         否则整份落后于分片，大屏的读端自愈（repairShards）会把整份真值写回分片，
         刚补传上去的状态又被顶掉 —— 两屏又对不上。 */
      merged = applyReassert(merged, cloudWhole, value).data;
      return merged;
    } catch(e){ return null; }
  }

  async function push(key, value){
    if (key !== PROG_KEY) return pushRaw(key, value);
    /* 退避护栏：只在「已经失败过」时才算指纹（正常路径零开销）。
       老改动 + 退避窗口内 → 一个请求都不发（如实返回 false）；
       有新改动（用户刚点的货好）→ 立即放行，不受退避影响。 */
    if (progFailCount > 0){
      const sig = progValueSig(value);
      if (sig !== progLastAttempt){ progLastAttempt = sig; progNextTryAt = 0; }   // 新改动 → 立即放行
      else if (Date.now() < progNextTryAt) return false;
    }
    lastMergedProg = null;
    progPulledData = false;
    /* ★★★ 写端轻量化（2026-12-15）：不再无条件「拉整份 529KB + upsert 整份 529KB」。
       所有读端现在都只读分片，整份只是新设备兜底 → 整份改成低频补写（30 分钟一次）。
       一次点货好从 ~1.4MB 降到 ~308KB（拉 2 个读窗口分片）+ 写分片。
       ★ 分片依然「先拉云端真值再合并」（rv 大者赢）→ 绝不会盖掉云端更新的格子。 */
    let sr = null;
    try { sr = await pushProgLight(value, false); } catch(e){ sr = { ok:false, failed:[String((e && e.message) || e)], pulled:false }; }
    progPulledData = !!(sr && sr.pulled);
    if (!sr || !sr.ok){
      /* ★③ 分片没同步上去 ⇒ 绝不能返回 true。
         返回 true 会让手机端清掉 pending、状态条显示「已同步✓」，而大屏只读分片 →
         现场表现就是「我明明点了，大屏一个多小时没反应」，而且永远不重试。
         返回 false → pending 保留 → 下一轮（8 秒）自动重试，状态条如实提示。 */
      setStatusErr("分片未同步 · 大屏可能滞后", (sr && sr.failed && sr.failed[0]) || "分片上传失败");
      if (progPulledData || (sr && sr.pulled)) progBackoffNext(value);
      return false;
    }
    progFailCount = 0; progNextTryAt = 0; progLastAttempt = null;   // 成功 → 退避清零
    return true;
  }

  /* ★ 读端自愈（2026-12-15）：分片一旦落后、而写入端又没人再推，就永远落后。
     读端（大屏）低频拉一次整份真值 → 合并进本机 → 并把正确的分片写回云端，
     手机端和另一块屏也就跟着收敛。整份只在判定「分片落后」时才拉，不拖日常流量。 */
  async function repairShards(){
    if (!ready) return { ok:false, failed:["offline"], value:null };
    let r = null;
    try { r = await pullResultRaw(PROG_KEY); } catch(e){ return { ok:false, failed:[String((e && e.message) || e)], value:null }; }
    if (!r || !r.ok || !r.value || typeof r.value !== "object"){
      return { ok:false, failed:[((r && r.reason) || "整份为空")], value:null };
    }
    const sr = await pushShards(r.value);
    return { ok: !!(sr && sr.ok), failed: (sr && sr.failed) || [], value: r.value };
  }

  /* ★★ 2026-12-16「补传本机进度」：把本机缓存里「云端还没有的更新」重新推回云端。
     现场事故：门口那台电脑本机缓存比云端新（那 8 单「已完成」从未真正进云端）——
     大屏读云端就显示旧状态、读本机就显示新状态 ⇒ 两屏对不上。
     这里只补「本机动作时间(u)比云端新」的格子，并用 rv=云端rv+1 写回（后写必胜）。
     cloudView 可传调用方刚拉到的云端进度（省一次拉取）；不给就自己拉分片+整份。
     ★ 只写「读窗口」两个月（当月+上月），历史分片不动 —— 与分片写入口径一致。 */
  async function reassertLocalProg(cloudView){
    if (!ready) return { ok:false, count:0, reason:"云端未配置" };
    const SL = (window.ScanLib || (typeof ScanLib !== "undefined" ? ScanLib : null));
    if (!SL || !SL.reassertProg) return { ok:false, count:0, reason:"引擎版本过旧，请刷新页面" };
    let local = null;
    try { local = JSON.parse(localStorage.getItem(PROG_KEY) || "{}"); } catch(e){}
    if (!local || !Object.keys(local).length) return { ok:false, count:0, reason:"本机没有进度缓存" };
    const months = recentMonths();
    let view = cloudView;
    if (!view || typeof view !== "object" || !Object.keys(view).length){
      view = {};
      for (const ym of months){
        try{ const r = await pullResultRaw(shardKey(ym)); if (r && r.ok && r.value && typeof r.value === "object") view = mergeProgShards(view, r.value); }catch(e){}
      }
      try{ const r = await pullResultRaw(PROG_KEY); if (r && r.ok && r.value && typeof r.value === "object") view = mergeProgShards(view, r.value); }catch(e){}
    }
    const localSh = splitProgByMonth(local);
    const cloudSh = splitProgByMonth(view);
    let count = 0, failed = [];
    for (const ym of months){
      const localPart = localSh[ym] || {};
      const cloudPart = cloudSh[ym] || {};
      if (!Object.keys(localPart).length) continue;
      /* ★ 2026-12-17 流量根治：只写「真正需要补传」的那几格。
         旧做法把整个 mergeProg 并集写回：本机留着一个没有动作时间的旧格子，
         也会让整片 upsert → 戳不停变、全站反复重下分片。
         现在挑出两类合法格子：
           ① ra 判定「本机动作更新却被 rv 压过」→ 抬 rv 抢回；
           ② 本机 rv 已经比云端大（合并本来就赢、含撤回）→ 照本机写。
         其余本机残留（无动作时间、状态更差）一律不写 → 零空转。 */
      const ra = SL.reassertProg(cloudPart, localPart);
      const mergedAll = Object.keys(cloudPart).length ? SL.mergeProg(cloudPart, localPart) : localPart;
      const cells = {};
      let need = 0;
      Object.keys(localPart).forEach(function(rk){
        const L = localPart[rk] || {};
        Object.keys(L).forEach(function(ck){
          const lc = L[ck] || {};
          const cc = (cloudPart[rk] || {})[ck] || null;
          const rc = (ra && ra.cells && ra.cells[rk]) ? ra.cells[rk][ck] : null;
          if (rc){
            cells[rk] = cells[rk] || {}; cells[rk][ck] = rc; need++; return;
          }
          /* 本机 rv 已赢过云端，且动作时间不比云端旧 ⇒ 这是合法的新决定（含撤回） */
          if (cc && (Number(lc.rv) || 0) > (Number(cc.rv) || 0) &&
              (Number(lc.u) || 0) >= (Number(cc.u) || 0)){
            const mc = (mergedAll[rk] || {})[ck];
            if (mc){ cells[rk] = cells[rk] || {}; cells[rk][ck] = mc; need++; }
          }
        });
      });
      if (!need) continue;
      const merged = {};
      Object.keys(cloudPart).forEach(function(rk){ merged[rk] = Object.assign({}, cloudPart[rk]); });
      Object.keys(cells).forEach(function(rk){
        merged[rk] = merged[rk] || {};
        Object.keys(cells[rk]).forEach(function(ck){ merged[rk][ck] = cells[rk][ck]; });
      });
      try{ if (canon(merged) === canon(cloudPart)) continue; }catch(e){}
      let diff = 0;
      Object.keys(merged || {}).forEach(function(rk){
        const mc = merged[rk] || {}, cc2 = cloudPart[rk] || {};
        Object.keys(mc).forEach(function(ck){
          const a = mc[ck] || {}, b = cc2[ck] || null;
          if (!b || (Number(a.rv) || 0) !== (Number(b.rv) || 0) ||
              (a.s || 0) !== (b.s || 0) || (a.car || 0) !== (b.car || 0)) diff++;
        });
      });
      const sk = shardKey(ym);
      const to = netTimeout();
      try{
        let q = client.from("app_data").upsert({ key: sk, value: merged, updated_at: new Date().toISOString() });
        try { if (to.signal && q && typeof q.abortSignal === "function") q = q.abortSignal(to.signal); } catch (e) {}
        const { error } = await to.race(q);
        if (error) { failed.push(sk + "(" + (error.message || "写入失败") + ")"); continue; }
        count += diff;
      } catch(e){ failed.push(sk + "(" + String((e && e.message) || e) + ")"); }
      finally { to.done(); }
    }
    return { ok: failed.length === 0, count: count, failed: failed };
  }

  return {
    init, ready: () => ready, configured,
    refreshWholeProg: refreshWholeProg,
    pull, pullResult, pullStamp, pullStampFresh, pullStamps, push, pushDirect, autoPush, pullAll, bindStatus, setStatus, guard,
    repairShards,                            // ★ 2026-12-15：拉整份真值并把正确分片写回云端（读端自愈）
    reassertLocalProg,                       // ★ 2026-12-16：把本机更新的进度补传回云端（后写胜出）
    canonStr,                                 // ★ 规范化比较（jsonb 会重排 key，逐字节永远不等）
    slimBaks,                                   // ★ 留底瘦身（自动收敛用）
    lastPullFailed: () => pullErr,      // ⚠ 共享状态，并发拉取会互相覆盖，仅兼容旧代码；新代码用 pullResult
    retryAll, lastErrorText: () => lastErrorText
  };
})();
