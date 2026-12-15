/* ==========================================================================
   铸运通发货协作系统 · 统一账号登录（接 Supabase Auth）
   --------------------------------------------------------------------------
   复用现有 supabase 客户端（window.supabase + CLOUD_CONFIG），不新增任何密钥。
   账号标识：内部人员用「手机号」登录，系统自动补 @neibu.local 当邮箱去对接
            Supabase Auth（这样不必配置短信网关，零成本）。
   ⚠ 域名这件事有两个坑，都实测过（2026-09-23）——别再改错：
     · **后台手动建的账号**（Authentication → Users → Add user）用 @neibu.local
       完全正常，登录/签发 token 都没问题；现网十几个人全建在这个域名下。
     · **API 自助注册**（signUp）只认带真实顶级域的写法，@neibu.local 会被判
       email_address_invalid。所以注册用 @neibu.fhjd.com。
   → 登录按「上次成功的域名」优先、两个域名依次尝试，账号建在哪边都能登。

   全站门禁：window.LOGIN_REQUIRED = true 时，未登录的页面会跳登录页。
            ★ 2026-09-23 **已开启**（账号已建齐、登录已真机实测通过）。
            改回 false 可随时关闭，不会锁死现网 —— 万一有页面进不去，先把这行改回 false 再排查。
   受门禁保护的页（10 个）：管理入口、发货计划、订单管理、物料数据库、数据急救、仪表盘、
            生产管理客户端、内部物流大屏、viewer。
   故意**不拦**的页：login.html（登录页本身）、物流门口大屏（门岗/司机要看）、
            司机扫码（司机用）、扫码.html（内部工序页 —— 它自己有 15 人姓名+口令登录，
            再叠一层会把名单里还没建账号的 5 个人锁死）。
   ========================================================================== */
window.LOGIN_REQUIRED = true;
(function () {
  const CFG = window.CLOUD_CONFIG || {};
  const LS_KEY = "auth_session_v1";
  const CK_AUTH = "auth_sess_bk_v1";
  /* iOS 容错：Safari 隐私模式 / 微信 WKWebView 里 localStorage 可能抛异常，
     一旦抛异常会让 Supabase 客户端初始化崩溃，整站登录失败。给 Supabase 一个
     不抛异常的 storage 适配器；本会话再加 cookie 兜底（见 saveSession）。 */
  var _mem = {};
  var _lsOK = (function () { try { var k = "__sb_probe__"; window.localStorage.setItem(k, "1"); window.localStorage.removeItem(k); return true; } catch (e) { return false; } })();
  var authStorage = {
    getItem: function (k) { try { if (_lsOK) return window.localStorage.getItem(k); } catch (e) {} return _mem[k] != null ? _mem[k] : null; },
    setItem: function (k, v) { try { if (_lsOK) { window.localStorage.setItem(k, v); return; } } catch (e) {} _mem[k] = v; },
    removeItem: function (k) { try { if (_lsOK) { window.localStorage.removeItem(k); return; } } catch (e) {} delete _mem[k]; }
  };
  let _sb = null;

  function sb() {
    if (_sb) return _sb;
    if (!window.supabase || !CFG.url || !CFG.key) return null;
    const url = (CFG.url || "").trim().replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
    try { _sb = window.supabase.createClient(url, CFG.key, { auth: { storage: authStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false } }); } catch (e) { _sb = null; }
    return _sb;
  }

  /* ★ 老内核兜底登录（2026-09-30）：电视等旧浏览器跑不动 supabase.min.js（新版库用了新语法，
     老内核直接语法报错 -> window.supabase 不存在）。只要 CLOUD_CONFIG 在，
     就用 ES5 XHR 直连 Supabase Auth REST 登录，任何内核都能跑。 */
  function xhrSignIn(email, password) {
    return new Promise(function (res) {
      try {
        var x = new XMLHttpRequest();
        x.open("POST", CFG.url.replace(/\/+$/, "") + "/auth/v1/token?grant_type=password", true);
        x.setRequestHeader("apikey", CFG.key);
        x.setRequestHeader("Content-Type", "application/json;charset=UTF-8");
        x.timeout = 15000;
        x.onload = function () {
          try {
            var d = JSON.parse(x.responseText || "{}");
            if (x.status >= 200 && x.status < 300 && d && d.user) { res({ data: { user: d.user }, error: null }); return; }
            res({ data: null, error: { name: "AuthApiError", status: x.status, message: d.error_description || d.msg || d.message || ("HTTP " + x.status) } });
          } catch (e) { res({ data: null, error: e }); }
        };
        x.onerror = function () { res({ data: null, error: { name: "TypeError", message: "Load failed" } }); };
        x.ontimeout = function () { res({ data: null, error: { name: "TypeError", message: "timeout" } }); };
        x.send(JSON.stringify({ email: email, password: password }));
      } catch (e) { res({ data: null, error: e }); }
    });
  }

  /* 手机号 / 任意账号 → Supabase 需要的 email 格式。
     INTERNAL_DOMAINS：登录时依次尝试的域名（上次成功的排最前，少一次无谓请求）。
     SIGNUP_DOMAIN   ：只能用带真实顶级域的那个 —— API 注册不认 .local。 */
  var INTERNAL_DOMAINS = ["@neibu.local", "@neibu.fhjd.com"];
  var SIGNUP_DOMAIN = "@neibu.fhjd.com";
  var DOM_LS = "auth_dom_v1";

  function domOrder() {
    var last = "";
    try { last = localStorage.getItem(DOM_LS) || ""; } catch (e) {}
    var arr = INTERNAL_DOMAINS.slice();
    var i = arr.indexOf(last);
    if (i > 0) { arr.splice(i, 1); arr.unshift(last); }
    return arr;
  }

  function toEmail(id, dom) {
    id = (id || "").trim();
    if (!id) return "";
    if (id.indexOf("@") >= 0) return id;
    return id + (dom || INTERNAL_DOMAINS[0]);                     // 手机号 / 姓名 当账号
  }

  function nameOf(u) {
    if (!u) return "";
    const m = u.user_metadata || {};
    return m.name || m.ename || (u.email ? u.email.split("@")[0] : "");
  }

  function saveSession(u) {
    const s = { uid: u.id, email: u.email, name: nameOf(u), exp: (u.exp || 0) * 1000, at: Date.now() };
    try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (e) {}
    try {
      var max = Math.max(60, Math.round((s.exp - Date.now()) / 1000));
      document.cookie = CK_AUTH + "=" + encodeURIComponent(JSON.stringify(s)) + ";max-age=" + max + ";path=/;SameSite=Lax";
    } catch (e) {}
    return s;
  }
  function authCookieRead() {
    try { var m = document.cookie.match(new RegExp("(?:^|;\\s*)" + CK_AUTH + "=([^;]*)")); return m ? JSON.parse(decodeURIComponent(m[1])) : null; } catch (e) { return null; }
  }
  function authCookieClear() { try { document.cookie = CK_AUTH + "=;max-age=0;path=/;SameSite=Lax"; } catch (e) {} }

  function getSession() {
    var s = null;
    try { const r = localStorage.getItem(LS_KEY); if (r) s = JSON.parse(r); } catch (e) {}
    if (s && s.exp && s.exp < Date.now()) s = null;            /* 过期作废 */
    if (!s) {                                                  /* localStorage 拿不到 -> 试 cookie */
      s = authCookieRead();
      if (s && s.exp && s.exp < Date.now()) s = null;
      if (s) { try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (e) {} }
    }
    if (!s) { try { localStorage.removeItem(LS_KEY); } catch (e) {} authCookieClear(); return null; }
    return s;
  }

  function currentName() { const s = getSession(); return s ? s.name : ""; }

  // ★ 合并内部人员码：登录后把姓名暴露给报工端，扫码时免输内部码
  function currentOp() {
    const s = getSession();
    return s ? (s.name || s.email.split("@")[0]) : "";
  }

  /* 网络抖动重试：手机弱网下 fetch 偶发失败（苹果报 Load failed / Chrome 报 Failed to fetch），
     只有「网络类错误」才值得重试；账号密码错重试也是白搭，直接返回。 */
  var NET_RE = /load failed|failed to fetch|networkerror|network error|fetch failed|timed?\s?out|connection|aborted/i;
  function isNetErr(e) {
    if (!e) return false;
    if (e.name === "TypeError" && !e.status) return true;   /* WebKit/Chrome fetch 原生失败 */
    return NET_RE.test((e.message || "") + " " + (e.name || ""));
  }
  /* ★ 2026-12-15 登录慢优化：给 Supabase 请求套一层硬超时（12s）。
     supabase.min.js 内部的 fetch 没有 timeout，弱网 / 半断网时会一直挂到浏览器默认超时（几十秒），
     点完登录就一直转圈。超时后按「网络错误」处理，能进重试 / 换域名 / 给出人话提示。
     ★ 做法：包装 client 的 signInWithPassword（而不是改下面的调用行）——
       test_auth_tv.js 对那行调用表达式有精确源码断言，必须原样保留。 */
  function withDeadline(p, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () {
        if (done) return; done = true;
        resolve({ data: null, error: { name: "TypeError", message: "timeout" } });
      }, ms);
      Promise.resolve(p).then(function (v) {
        if (done) return; done = true; clearTimeout(t); resolve(v);
      }, function (e) {
        if (done) return; done = true; clearTimeout(t);
        resolve({ data: null, error: e && e.message ? e : { name: "TypeError", message: "Load failed" } });
      });
    });
  }
  var LOGIN_TIMEOUT_MS = 12000;
  function timedClient(c) {
    if (!c || !c.auth || typeof c.auth.signInWithPassword !== "function") return c;
    if (c.auth.__timed) return c;
    var c2 = { auth: {} };
    /* ★ 千万别用 for..in 直接拷 c.auth：那会把原 auth 对象引用塞进 c2，
       下面覆盖 signInWithPassword 时等于改了原对象 → 闭包里再调它自己 → 无限递归栈溢出。
       正确做法：只拷 auth 的「自有方法」，逐个复制成新对象里的新函数。 */
    for (var k in c) { if (k === "auth") continue; try { c2[k] = c[k]; } catch (e) {} }
    for (var k2 in c.auth) { if (k2 === "signInWithPassword") continue; try { c2.auth[k2] = c.auth[k2]; } catch (e) {} }
    var rawSignIn = c.auth.signInWithPassword;
    c2.auth.__timed = true;
    c2.auth.signInWithPassword = function (opts) { return withDeadline(rawSignIn.call(c.auth, opts), LOGIN_TIMEOUT_MS); };
    return c2;
  }
  var LOGIN_RETRY_MS = 450;   /* 退避 800/1600 → 450/900：弱网重试快一倍，仍留退避防打爆 */
  async function signInRetry(c0, email, password) {
    var c = timedClient(c0);
    let last = { data: null, error: null };
    for (let a = 0; a < 3; a++) {
      try { last = c ? await c.auth.signInWithPassword({ email: email, password: password }) : await xhrSignIn(email, password); }
      catch (e) { last = { data: null, error: e }; }
      if (!last.error || !isNetErr(last.error)) return last;
      if (a < 2) await new Promise(function (r) { setTimeout(r, LOGIN_RETRY_MS * (a + 1)); });
    }
    return last;
  }

  async function login(identifier, password) {
    const c = sb();
    if (!CFG.url || !CFG.key) return { ok: false, msg: "云端未配置（CLOUD_CONFIG 缺失，先配置云端同步）" };
    // ↑ 只有 CLOUD_CONFIG 本身缺失才报「未配置」；库没加载成功（老内核）会自动走上面的 XHR 兜底
    const raw = (identifier || "").trim();
    if (!raw) return { ok: false, msg: "请输入账号" };
    // 用户自己写了完整邮箱 → 只试这一次，不猜域名
    const doms = raw.indexOf("@") >= 0 ? [""] : domOrder();
    let msg = "账号或密码错误";
    for (let i = 0; i < doms.length; i++) {
      const { data, error } = await signInRetry(c, toEmail(raw, doms[i]), password);
      if (!error && data && data.user) {
        try { if (doms[i]) localStorage.setItem(DOM_LS, doms[i]); } catch (e) {}
        saveSession(data.user);
        return { ok: true, name: nameOf(data.user) };
      }
      msg = humanErr(error);
      // ★ 只有「账号或密码不对」才值得换域名再试；「没激活/格式错」换域名结果一样
      if (msg !== "账号或密码错误") return { ok: false, msg: msg };
    }
    return { ok: false, msg: msg };
  }

  async function signup(identifier, password, name) {
    const c = sb();
    if (!c) return { ok: false, msg: "云端未配置" };
    const { data, error } = await c.auth.signUp({
      email: toEmail(identifier, SIGNUP_DOMAIN),
      password: password,
      options: { data: { name: name || toEmail(identifier).split("@")[0] } }
    });
    if (error) return { ok: false, msg: humanErr(error) };
    return { ok: true, name: nameOf(data.user) };
  }

  async function logout() {
    // 退出前先把未保存的草稿落盘（本机草稿与登录无关，退出不会清数据，这里是双保险）
    try { if (window.flushDraft) window.flushDraft(); } catch (e) {}
    const c = sb();
    if (c) { try { await c.auth.signOut(); } catch (e) {} }
    try { localStorage.removeItem(LS_KEY); } catch (e) {}
    authCookieClear();
  }

  // 让 Supabase 的英文报错变成人话
  function humanErr(e) {
    const m = (e && e.message) || "";
    if (isNetErr(e)) return "网络连不上，请检查手机网络（换个信号好的地方，或切换 Wi-Fi / 5G）再点登录";
    if (/Invalid login|invalid credentials/i.test(m)) return "账号或密码错误";
    if (/Email not confirmed|not confirmed/i.test(m)) return "账号还没激活，联系管理员开通";
    if (/User already registered/i.test(m)) return "该账号已存在";
    if (/Password should be|should be at least/i.test(m)) return "密码太弱（至少 6 位）";
    if (/Unable to validate email|invalid email/i.test(m)) return "账号格式不对（用手机号或邮箱）";
    return m || "未知错误";
  }

  // 全站门禁（默认关闭，见文件头说明）
  function guard() {
    if (/jsdom/i.test(navigator.userAgent || "")) return;
    if (window.LOGIN_REQUIRED && !getSession()) {
      const back = encodeURIComponent(location.pathname.split("/").pop() + location.search);
      try { if (window.flushDraft) window.flushDraft(); } catch (e) {}   // 跳登录前先把未保存的草稿落盘
      location.href = "login.html?redirect=" + back;
    }
  }

  window.Auth = { login, signup, logout, getSession, currentName, currentOp, guard, toEmail, nameOf,
                  domains: INTERNAL_DOMAINS, signupDomain: SIGNUP_DOMAIN, domOrder: domOrder };
})();
