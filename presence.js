/* ============================================================
   铸运通发货协作系统 · 真实在线人数（协作总览「● N 人在线」）
   ------------------------------------------------------------
   口径：每个登录用户一行 app_data（key = online_p_<uid>，value = {t,n}），
         心跳每 3 分钟一次，8 分钟内有过心跳算「在线」，按用户去重（同人多标签只算 1 人）。
   省流量：
     · 只有顶层窗口跑网络；工作台 iframe 内零请求，只读本机缓存 + storage 事件。
     · 读只在「协作总览」可见时每秒级（60s）发一次 GET；其它标签 0 次读。
     · 心跳 180s 一次、6s 硬超时，页面隐藏时暂停，绝不拖慢主界面。
     · 12 人 × 8 小时 ≈ 1 万次小请求 ≈ 10MB/天，远低于 100MB/天预算。
   不改动 cloud-sync.js / ver.json 其它字段，避免全站版本联动。
   ============================================================ */
window.OnlinePresence = (function () {
  'use strict';
  var CFG = window.CLOUD_CONFIG || {};
  var LS_CACHE = 'online_presence_v1';
  var LS_UID = 'online_uid_v1';
  var PREFIX = 'online_p_';
  var HEARTBEAT_MS = 180000;     // 3 分钟上报一次心跳
  var READ_MS = 60000;           // 协作总览可见时 60 秒刷一次人数
  var TTL_MS = 480000;           // 8 分钟内有心跳算在线（容忍 2 次丢包）
  var FETCH_TIMEOUT_MS = 6000;
  var started = false;
  var lastPingAt = 0;
  var bound = [];

  var isFrame = (function () {
    try { return window.top !== window.self; } catch (e) { return false; }
  })();

  function configured() {
    return !!(CFG.url && CFG.key && CFG.url.indexOf('YOUR-PROJECT') < 0 && CFG.key.indexOf('YOUR-ANON') < 0);
  }
  function apiUrl(q) {
    return String(CFG.url).replace(/\/+$/, '') + '/rest/v1/app_data' + (q ? '?' + q : '');
  }
  function headers(extra) {
    var h = { apikey: CFG.key, 'Authorization': 'Bearer ' + CFG.key };
    if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k]; } }
    return h;
  }
  function timedFetch(url, opt, ms) {
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var o = opt || {};
    if (ctl) o.signal = ctl.signal;
    var timer = setTimeout(function () { try { if (ctl) ctl.abort(); } catch (e) {} }, ms || FETCH_TIMEOUT_MS);
    var guard = new Promise(function (_, rej) {
      setTimeout(function () { rej(new Error('presence-timeout')); }, (ms || FETCH_TIMEOUT_MS) + 50);
    });
    guard.catch(function () {});      // 永不产生 unhandledRejection
    return Promise.race([fetch(url, o), guard]).then(function (r) {
      clearTimeout(timer);
      return r;
    }, function (e) {
      clearTimeout(timer);
      return null;
    });
  }

  /* 用户标识：优先登录会话 uid（同一人多标签只算 1 人），未登录则用本机匿名 id */
  function identity() {
    var uid = '', name = '';
    try {
      var s = JSON.parse(localStorage.getItem('auth_session_v1') || 'null');
      if (s && (s.uid || s.email)) {
        uid = String(s.uid || s.email);
        name = String(s.name || s.email || '');
      }
    } catch (e) {}
    if (!uid) {
      try { uid = localStorage.getItem(LS_UID) || ''; } catch (e) {}
      if (!uid) {
        uid = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        try { localStorage.setItem(LS_UID, uid); } catch (e) {}
      }
    }
    return { key: PREFIX + uid.replace(/[^A-Za-z0-9_-]/g, '_'), name: name };
  }

  function readCache() {
    try {
      var o = JSON.parse(localStorage.getItem(LS_CACHE) || 'null');
      return (o && typeof o.n === 'number') ? o : null;
    } catch (e) { return null; }
  }
  function writeCache(o) {
    try { localStorage.setItem(LS_CACHE, JSON.stringify(o)); } catch (e) {}
    applyAll();
  }
  function applyAll() {
    var c = readCache();
    if (!c) return;
    var txt = '<span class="ldot"></span>' + c.n + ' 人在线';
    var title = c.names && c.names.length ? ('当前在线：' + c.names.join('、')) : '当前在线人数（3 分钟心跳 / 8 分钟有效）';
    for (var i = 0; i < bound.length; i++) {
      var el = bound[i];
      if (!el) continue;
      if (el.innerHTML !== txt) el.innerHTML = txt;
      if (el.title !== title) el.title = title;
    }
  }
  function bind(el) {
    if (!el || bound.indexOf(el) >= 0) return;
    bound.push(el);
    applyAll();
  }

  /* 上报自己的心跳（单行 upsert，不读不合并 → 多人并发零冲突） */
  async function heartbeat() {
    if (!configured() || document.hidden) return false;
    var id = identity();
    var row = { key: id.key, value: { t: Date.now(), n: id.name }, updated_at: new Date().toISOString() };
    var r = await timedFetch(apiUrl(''), {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(row)
    }, FETCH_TIMEOUT_MS);
    lastPingAt = Date.now();
    return !!(r && r.ok && r.status < 300);
  }

  /* 拉取全部在线行，按 8 分钟 TTL + 用户去重算出人数，写进本机缓存 */
  async function refreshCount() {
    if (!configured() || document.hidden) return 0;
    var r = await timedFetch(apiUrl('select=key,value&key=like.' + PREFIX + '*'),
      { headers: headers() }, FETCH_TIMEOUT_MS);
    if (!r || !r.ok) {
      /* 云端暂不可达：至少知道自己在线，不给空白 */
      var old = readCache();
      if (!old || (Date.now() - (old.at || 0)) > TTL_MS) writeCache({ n: 1, names: [], at: Date.now() });
      return 1;
    }
    var rows = null;
    try { rows = await r.json(); } catch (e) {}
    if (!Array.isArray(rows)) return (readCache() || {}).n || 1;
    var now = Date.now(), seen = {}, names = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row || typeof row.key !== 'string' || row.key.indexOf(PREFIX) !== 0) continue;
      var v = row.value;
      if (!v || !v.t || (now - Number(v.t)) > TTL_MS) continue;
      var uid = row.key.slice(PREFIX.length);
      if (seen[uid]) continue;
      seen[uid] = 1;
      if (v.n && names.indexOf(v.n) < 0) names.push(String(v.n));
    }
    var n = Object.keys(seen).length;
    if (n < 1) n = 1;                  // 自己一定在线
    writeCache({ n: n, names: names, at: now });
    return n;
  }

  function wantRead() {
    try {
      if (window.SB_CUR_PAGE && window.SB_CUR_PAGE.indexOf('协作总览.html') >= 0) return true;
    } catch (e) {}
    return String(location.pathname || '').indexOf('协作总览.html') >= 0;
  }
  function activeCheck() {
    if (document.hidden) return;
    var now = Date.now();
    if (now - lastPingAt > HEARTBEAT_MS - 5000) heartbeat();
    if (wantRead()) refreshCount();
  }

  /* iframe 里也监听本机缓存：外壳负责联网，子页只负责把人数显示出来 */
  window.addEventListener('storage', function (e) {
    if (!e || e.key === LS_CACHE) applyAll();
  });

  function start() {
    if (started || isFrame || !configured()) return;
    started = true;
    /* 首屏后 1.2s 再发第一个请求，不跟页面/表格渲染抢带宽 */
    setTimeout(function () { heartbeat().then(function () { if (wantRead()) refreshCount(); }); }, 1200);
    setInterval(function () { heartbeat(); }, HEARTBEAT_MS);
    setInterval(function () { if (wantRead()) refreshCount(); }, READ_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) activeCheck(); });
    window.addEventListener('focus', function () {
      /* 切标签壳内 focus 触发；30 秒内重复触发直接忽略，避免请求风暴 */
      if (Date.now() - lastPingAt > 30000) activeCheck();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  return { bind: bind, getOnline: function () { var c = readCache(); return c ? c.n : 0; },
           heartbeat: heartbeat, refreshCount: refreshCount,
           constants: { heartbeat: HEARTBEAT_MS, read: READ_MS, ttl: TTL_MS, prefix: PREFIX } };
})();
