/* ============================================================
 * 云端同步临时暂停开关（Supabase 组织额度超限期间的应急止血）
 *
 * 背景：2026-12-08 Supabase 组织配额被打爆（Egress 13.5/5GB、日志 2.34/1GB），
 *       整个组织下所有项目被平台限流（HTTP 402），所有页面读写云端全部失败。
 *       在账单恢复前，先让「订单管理系统」「库存同步」两个页面不再发任何云端请求，
 *       本机数据照常查看/编辑，避免继续产生无效流量与日志。
 *
 * 设计：
 *   - 不删数据、不覆盖 localStorage、不碰业务代码，只在运行时把 CloudSync 的
 *     网络方法替换成离线桩（pullResult 返回 ok:false / reason:'paused'）。
 *   - 与 cloud-sync.js 完全解耦：只在它之后加载；CloudSync 没加载则什么都不做。
 *   - 右上角角标显示状态；点角标可「立即恢复」（清掉本机暂停标记并刷新页面）。
 *   - 恢复方式三种（任选其一）：
 *       ① 点页面右上角「☁ 已暂停」角标 → 确认 → 本机恢复并刷新；
 *       ② 控制台执行  window.cloudPauseOff()  → 本机恢复并刷新；
 *       ③ 想全网恢复：把本文件 PAUSED 改为 false 并重新发布（默认恢复）。
 *   - 恢复后 cloud-sync.js 原方法立即生效，无需改任何页面代码。
 * ============================================================ */
(function () {
  "use strict";

  // ★ 默认开关。true=暂停（应急止血）；账单解决后改成 false 重新发布即可全网恢复。
  var PAUSED = true;
  var KEY = "cloud_pause_off_v1";        // 本机点「恢复」后写入，优先级高于 PAUSED

  /* ★ 按页面细粒度配置（2026-12-08）：门口大屏单独断网，只留内部大屏联网。
     每页可配 { key, silent }：key=独立恢复标记，silent=不显示恢复角标（大屏不能被遮挡）。 */
  var PAGE_RULES = [
    { match: "物流门口大屏.html", key: "cloud_pause_off_door_v1", silent: true }
  ];
  var _here = "";
  try { _here = (location.pathname.split("/").pop() || ""); } catch (e) {}
  var _rule = null;
  for (var _i = 0; _i < PAGE_RULES.length; _i++) {
    try { if (decodeURIComponent(_here).indexOf(PAGE_RULES[_i].match) >= 0) { _rule = PAGE_RULES[_i]; break; } } catch (e) {}
  }
  if (_rule) KEY = _rule.key;
  var SILENT = !!(_rule && _rule.silent);

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  function shouldPause() {
    if (lsGet(KEY) === "1") return false;  // 本机显式恢复过
    return PAUSED;
  }

  var C = window.CloudSync;
  if (!C) return;                          // cloud-sync.js 未加载：不插手

  // 真实方法留底，供本机恢复时直接还原（避免必须刷新才能恢复）
  var real = {
    init: C.init, ready: C.ready, configured: C.configured,
    pull: C.pull, pullResult: C.pullResult, pullStamp: C.pullStamp,
    push: C.push, autoPush: C.autoPush, pullAll: C.pullAll,
    bindStatus: C.bindStatus, setStatus: C.setStatus, guard: C.guard,
    slimBaks: C.slimBaks, retryAll: C.retryAll,
    lastPullFailed: C.lastPullFailed, lastErrorText: C.lastErrorText
  };

  function offlineResult() { return Promise.resolve({ ok: false, value: null, reason: "cloud-paused" }); }
  function offlineNull() { return Promise.resolve(null); }
  function offlineFalse() { return Promise.resolve(false); }

  function installOffline() {
    C.pullResult = offlineResult;
    C.pull = offlineNull;
    C.pullStamp = offlineNull;
    C.push = offlineFalse;
    C.autoPush = function () {};
    C.ready = function () { return false; };          // 让调用方一眼看出离线，不进入联网分支
    C.pullAll = function (keys, after) {
      if (typeof after === "function") after();
      return Promise.resolve({ failed: (keys || []).slice(), ok: 0 });
    };
    C.retryAll = function () { return Promise.resolve(0); };
    C.setStatus = function (txt) {
      try {
        var el = document.querySelector(".cloud-pill");
        if (el) { el.textContent = "☁ 已暂停（本机模式）"; el.className = "cloud-pill warn"; }
      } catch (e) {}
    };
    try { C.setStatus("☁ 已暂停（本机模式）", "warn"); } catch (e) {}
    window.__CLOUD_PAUSED__ = true;
  }

  function restoreReal() {
    Object.keys(real).forEach(function (k) { C[k] = real[k]; });
    window.__CLOUD_PAUSED__ = false;
    try {
      var el = document.querySelector(".cloud-pill");
      if (el) { el.textContent = "云端同步已恢复"; el.className = "cloud-pill ok"; }
    } catch (e) {}
  }

  // ---------- 右上角角标 ----------
  var badge = null;
  function makeBadge() {
    if (badge || !document.body) return;
    badge = document.createElement("div");
    badge.setAttribute("data-cloud-pause", "1");
    badge.style.cssText = "position:fixed;right:12px;top:12px;z-index:2147483000;" +
      "padding:5px 11px;border-radius:14px;background:#7a4a00;color:#fff;font:12px/1.4 system-ui,sans-serif;" +
      "box-shadow:0 2px 10px rgba(0,0,0,.25);cursor:pointer;user-select:none;";
    badge.textContent = "☁ 云端同步已暂停 · 点此恢复";
    badge.title = "Supabase 额度超限，已暂停云端读写以止血。点击可在本机恢复。";
    badge.addEventListener("click", function () {
      if (window.confirm && !window.confirm("恢复本机的云端同步？\n\n恢复后会重新连接 Supabase；如额度尚未恢复，读写仍会失败。")) return;
      lsSet(KEY, "1");
      restoreReal();
      if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
      badge = null;
      try { location.reload(); } catch (e) {}
    });
    document.body.appendChild(badge);
  }

  function boot() {
    if (shouldPause()) {
      installOffline();
      if (!SILENT) {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", makeBadge);
        else makeBadge();
      }
    } else {
      restoreReal();
    }
  }

  // 暴露给用户/控制台：立即恢复（写本机标记 + 刷新）
  window.cloudPauseOff = function () {
    lsSet(KEY, "1");
    restoreReal();
    try { location.reload(); } catch (e) {}
  };
  window.cloudPauseOn = function () {
    lsDel(KEY);
    installOffline();
    try { location.reload(); } catch (e) {}
  };
  window.cloudPauseState = function () { return !!window.__CLOUD_PAUSED__; };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
