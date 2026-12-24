/* brand.js — 全站品牌角标（公司 logo）统一注入
 * 放置策略（按页面布局自动选择，绝不压住按钮/数据）：
 *  - 物流大屏 / 物流门口大屏 / 仪表盘：logo 进顶部 HUD 最右角，HUD 原内容整体左移让位
 *  - 发货计划系统 / index / 生产管理客户端：放进顶部导航栏最右侧
 *  - 扫码 / 司机扫码：放进深色顶栏第一行最右侧
 *  - viewer（发货员端）：放进顶部标题栏最右侧
 *  - 其余页面：固定右上角白色小圆标
 * 各模块 logo 高度按页面对比度/范围挑最合适的值（见 SIZE）。
 */
(function () {
  "use strict";
  // ★ 被外壳页（index.html / 生产管理客户端.html 的 <iframe id="frame">）嵌着时直接不插：
  //   外壳自己的顶栏已经插了一个，子页再插就会「重复成两个」
  //   （一个在外壳顶栏，一个固定在右上角叠在下面）。子页单独打开时不受影响，照旧会插。
  try { if (window.self !== window.top) return; } catch (e) { return; }
  var SRC = "logo.png?v=5";
  var page = "";
  try { page = decodeURIComponent(location.pathname.split("/").pop() || ""); }
  catch (e) { page = location.pathname.split("/").pop() || ""; }

  // 各模块 logo 高度（px），按页面范围挑最合适的
  var SIZE = {
    "物流大屏.html": 34, "物流门口大屏.html": 34, "仪表盘.html": 34,
    "发货计划系统.html": 26, "index.html": 26, "生产管理客户端.html": 26,
    "扫码.html": 20, "司机扫码.html": 20, "viewer.html": 24,
    "_default": 26
  };
  var H = SIZE[page] || SIZE._default;

  function mk(src) {
    var d = document.createElement("div");
    d.className = "brandLogo";
    d.setAttribute("style", "display:inline-flex;align-items:center;flex:0 0 auto;pointer-events:none;" +
      /* 2026-11-18 深蓝科技徽章 logo 自带圆角底：容器转透明，不再套白底片 */
      "background:transparent;border:0;border-radius:0;" +
      "padding:0;box-shadow:none;");
    var img = document.createElement("img");
    /* ★ 2026-12-24：槽位可用 data-brandlogo-src 指定别的图（浅色底页面用蓝白版海立 logo） */
    img.src = src || SRC;
    img.alt = "铸运通发货协作系统";
    img.setAttribute("style", "height:" + H + "px;width:auto;display:block;");
    d.appendChild(img);
    return d;
  }

  function appendLast(sel, ml, src) {
    var el = document.querySelector(sel);
    if (!el) return false;
    var b = mk(src);
    if (ml) b.setAttribute("style", b.getAttribute("style") + "margin-left:" + ml + ";");
    el.appendChild(b);
    return true;
  }

  function fixed(pos) {
    var b = mk();
    b.setAttribute("style", b.getAttribute("style") + "position:fixed;z-index:99990;pointer-events:none;" + pos);
    (document.body || document.documentElement).appendChild(b);
  }

  try {
    /* 2026-12-22 修正（外壳顶栏按 12 号设计稿排版）：
       ① 角标必须待在 #brandSlot 槽位里，不能落到 body 的 fixed 兜底分支
          （那会固定在右上角、压住铃铛/搜索框）。
       ② 「先找槽位、再看页面名」：不依赖文件名，外壳页被改名成副本
          （如 _preview_shell.html）时行为也一致。
       ③ 槽位带 data-brandlogo="off" 时表示该页面**明确不要**公司角标
          （浅色顶栏 + 深色霓虹角标 = 视觉打架，设计稿里也没有），此时彻底不插。 */
    var slot = document.querySelector("#brandSlot");
    if (slot) {
      if (slot.getAttribute("data-brandlogo") === "off") return;   /* 明确关掉 */
      /* 槽位可用 data-brandlogo-src 指定图片（浅色顶栏用蓝白版海立 logo，深色大屏用默认霓虹版） */
      if (appendLast("#brandSlot", null, slot.getAttribute("data-brandlogo-src"))) return;
    }
    if (page === "物流大屏.html" || page === "物流门口大屏.html" || page === "仪表盘.html") {
      // 大屏：logo 进顶部 HUD 最右角，原有 HUD 内容整体左移让位
      if (appendLast(".hud", "14px")) return;
    }
    if (page === "扫码.html" || page === "司机扫码.html") { if (appendLast(".hd .r1", "10px")) return; }
    else if (page === "viewer.html") { if (appendLast("header.top", "12px")) return; }
    else if (page === "发货计划系统.html" || page === "index.html" || page === "生产管理客户端.html") {
      if (appendLast("#appbar") || appendLast(".appbar")) return;
    }
    fixed("right:12px;top:8px;");
  } catch (e) { /* 角标注入失败不影响页面功能 */ }
})();
