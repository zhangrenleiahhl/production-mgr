/* ==========================================================================
 * 铸运通 · 实时天气组件  weather-widget.js
 * --------------------------------------------------------------------------
 * · 数据源：Open-Meteo（免费 / 无需密钥 / 支持跨域），按含山县坐标取实时天气
 * · 显示：晴天 / 阴天 / 多云 / 小雨 / 中雨 / 大雨 / 小雪 / 中雪 / 大雪 / 雷阵雨 / 雾
 * · 动态效果：纯 CSS keyframes（太阳旋转、云飘、雨滴下落、雪花飘落、闪电闪烁）
 * · 性能：粒子最多 12 个，动画只走 transform/opacity；每 10 分钟刷新一次
 * · 安全：只读网络，不写 localStorage / 不弹窗 / 失败静默降级为「天气 --」
 * · 用法：在页面底部引入本文件即可，组件自动找 .topbar 或 .hud 挂载
 * ========================================================================== */
(function () {
  "use strict";

  var LAT = 31.72, LON = 118.10, CITY = "含山县";
  var API = "https://api.open-meteo.com/v1/forecast?latitude=" + LAT + "&longitude=" + LON +
    "&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m" +
    "&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FShanghai&forecast_days=1";
  var REFRESH_MS = 10 * 60 * 1000;   // 10 分钟自动刷新
  var TIMEOUT_MS = 8000;

  // ---------- WMO 天气码 → 中文 + 类型 + 强度 ----------
  function codeMap(code) {
    code = Number(code);
    if (code === 0) return { name: "晴", kind: "sun", level: 0 };
    if (code === 1) return { name: "晴间多云", kind: "partly", level: 0 };
    if (code === 2) return { name: "多云", kind: "cloud", level: 0 };
    if (code === 3) return { name: "阴", kind: "overcast", level: 0 };
    if (code === 45 || code === 48) return { name: "雾", kind: "fog", level: 0 };
    if (code === 51 || code === 53 || code === 55 || code === 56 || code === 57 ||
        code === 61 || code === 80) return { name: "小雨", kind: "rain", level: 1 };
    if (code === 63 || code === 81) return { name: "中雨", kind: "rain", level: 2 };
    if (code === 65 || code === 82 || code === 66 || code === 67) return { name: "大雨", kind: "rain", level: 3 };
    if (code === 71 || code === 77 || code === 85) return { name: "小雪", kind: "snow", level: 1 };
    if (code === 73) return { name: "中雪", kind: "snow", level: 2 };
    if (code === 75 || code === 86) return { name: "大雪", kind: "snow", level: 3 };
    if (code === 95 || code === 96 || code === 99) return { name: "雷阵雨", kind: "storm", level: 3 };
    return { name: "多云", kind: "cloud", level: 0 };
  }

  // ---------- 样式（注入一次，不带业务页面样式） ----------
  var CSS = [
    ".wx-chip{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;",
    "  padding:2px 8px 2px 5px;border:1px solid rgba(56,200,216,.35);border-radius:999px;",
    "  background:rgba(56,200,216,.08);font:12px/1.2 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;",
    "  white-space:nowrap;user-select:none;cursor:pointer;color:#cfe9f2;transition:.2s;}",
    ".wx-chip:hover{background:rgba(56,200,216,.16);}",
    ".wx-chip.wx-light{color:#334155;border-color:#cbd5e1;background:#f6f8fa;}",
    ".wx-chip.wx-light:hover{background:#eef4f8;}",
    ".wx-chip.wx-sm{transform:scale(.9);transform-origin:center right;margin-left:-4px;margin-right:-4px;}",
    ".wx-ico{position:relative;width:30px;height:26px;flex:0 0 auto;overflow:hidden;}",
    ".wx-cloud{position:absolute;left:2px;top:10px;width:22px;height:9px;border-radius:9px;",
    "  background:linear-gradient(180deg,#e8f4f8,#a9c6d4);box-shadow:0 1px 2px rgba(0,0,0,.18);",
    "  animation:wxFloat 5s ease-in-out infinite;}",
    ".wx-cloud::before,.wx-cloud::after{content:'';position:absolute;border-radius:50%;background:inherit;}",
    ".wx-cloud::before{width:11px;height:11px;left:3px;top:-6px;}",
    ".wx-cloud::after{width:8px;height:8px;left:12px;top:-4px;}",
    "@keyframes wxFloat{0%,100%{transform:translateX(0)}50%{transform:translateX(3px)}}",
    ".wx-sun{position:absolute;left:9px;top:1px;width:13px;height:13px;border-radius:50%;",
    "  background:radial-gradient(circle at 35% 35%,#fff5b0,#ffc93c 60%,#f59e0b);",
    "  box-shadow:0 0 8px rgba(255,201,60,.85);}",
    ".wx-rays{position:absolute;left:6px;top:-2px;width:19px;height:19px;border-radius:50%;",
    "  background:repeating-conic-gradient(from 0deg,rgba(255,201,60,.95) 0deg 10deg,transparent 10deg 45deg);",
    "  -webkit-mask:radial-gradient(circle,transparent 0 7px,#000 8px 10px,transparent 11px);",
    "  mask:radial-gradient(circle,transparent 0 7px,#000 8px 10px,transparent 11px);",
    "  animation:wxSpin 12s linear infinite;}",
    "@keyframes wxSpin{to{transform:rotate(360deg)}}",
    ".wx-moon{position:absolute;left:10px;top:2px;width:13px;height:13px;border-radius:50%;",
    "  background:#e2e8f0;box-shadow:inset -4px -1px 0 0 #94a3b8,0 0 6px rgba(226,232,240,.5);}",
    ".wx-overcast{filter:saturate(.35) brightness(.82);}",
    ".wx-fog::after{content:'';position:absolute;left:0;right:0;bottom:1px;height:4px;border-radius:3px;",
    "  background:linear-gradient(90deg,transparent,rgba(200,220,230,.85),transparent);",
    "  animation:wxFog 4s ease-in-out infinite;}",
    "@keyframes wxFog{0%,100%{transform:translateX(-3px);opacity:.5}50%{transform:translateX(3px);opacity:1}}",
    ".wx-drop{position:absolute;top:17px;width:2px;height:7px;border-radius:2px;",
    "  background:linear-gradient(#7dd3fc,#0284c7);animation:wxRain .9s linear infinite;}",
    "@keyframes wxRain{0%{transform:translateY(-4px);opacity:0}25%{opacity:1}100%{transform:translateY(11px);opacity:0}}",
    ".wx-flake{position:absolute;top:17px;width:4px;height:4px;border-radius:50%;background:#fff;",
    "  box-shadow:0 0 2px rgba(255,255,255,.8);animation:wxSnow 2.6s linear infinite;}",
    "@keyframes wxSnow{0%{transform:translate(0,-4px);opacity:0}20%{opacity:1}",
    "  100%{transform:translate(5px,11px);opacity:0}}",
    ".wx-bolt{position:absolute;left:13px;top:17px;width:8px;height:11px;background:#fde047;",
    "  clip-path:polygon(45% 0,0 55%,40% 55%,25% 100%,100% 38%,55% 38%);",
    "  filter:drop-shadow(0 0 3px rgba(253,224,71,.9));animation:wxFlash 1.6s steps(1) infinite;}",
    "@keyframes wxFlash{0%,70%,100%{opacity:0}72%,78%{opacity:1}80%{opacity:.2}84%{opacity:1}}",
    ".wx-txt b{font-weight:700;}",
    ".wx-txt span{opacity:.72;margin-left:3px;}",
    "@media(max-width:700px){.wx-txt span{display:none;}}",
    "@media(prefers-reduced-motion:reduce){.wx-chip *{animation:none!important;}}"
  ].join("\n");

  function injectCSS() {
    if (document.getElementById("wx-widget-css")) return;
    var s = document.createElement("style");
    s.id = "wx-widget-css";
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  // ---------- 构造图标 DOM ----------
  function iconHTML(m) {
    var h = "";
    if (m.kind === "sun") {
      h += '<i class="wx-rays"></i><i class="wx-sun"></i>';
    } else if (m.kind === "partly") {
      h += '<i class="wx-rays"></i><i class="wx-sun"></i><i class="wx-cloud"></i>';
    } else if (m.kind === "cloud") {
      h += '<i class="wx-cloud"></i>';
    } else if (m.kind === "overcast") {
      h += '<i class="wx-cloud wx-overcast"></i>';
    } else if (m.kind === "fog") {
      h += '<i class="wx-cloud wx-fog"></i>';
    } else if (m.kind === "rain") {
      var n = m.level === 1 ? 4 : (m.level === 2 ? 8 : 12);
      h += '<i class="wx-cloud wx-overcast"></i>';
      for (var i = 0; i < n; i++) {
        h += '<i class="wx-drop" style="left:' + (4 + i * (20 / n)) + 'px;animation-delay:' +
          ((i * 0.13) % 0.9).toFixed(2) + 's"></i>';
      }
    } else if (m.kind === "snow") {
      var sn = m.level === 1 ? 4 : (m.level === 2 ? 7 : 10);
      h += '<i class="wx-cloud wx-overcast"></i>';
      for (var j = 0; j < sn; j++) {
        h += '<i class="wx-flake" style="left:' + (4 + j * (20 / sn)) + 'px;animation-delay:' +
          ((j * 0.31) % 2.6).toFixed(2) + 's"></i>';
      }
    } else if (m.kind === "storm") {
      h += '<i class="wx-cloud wx-overcast"></i><i class="wx-bolt"></i>';
      for (var k = 0; k < 6; k++) {
        h += '<i class="wx-drop" style="left:' + (4 + k * 3.3) + 'px;animation-delay:' +
          ((k * 0.17) % 0.9).toFixed(2) + 's"></i>';
      }
    }
    return h;
  }

  // ---------- 渲染 ----------
  var chip = null, hostEl = null, lastData = null, lastAt = 0, busy = false;

  function render(data) {
    if (!chip) return;
    var m = codeMap(data && data.weather_code);
    var cur = data || {};
    var t = (typeof cur.temperature_2m === "number") ? Math.round(cur.temperature_2m) + "°" : "--";
    var hi = cur.daily && cur.daily.temperature_2m_max && cur.daily.temperature_2m_max[0];
    var lo = cur.daily && cur.daily.temperature_2m_min && cur.daily.temperature_2m_min[0];
    var tip = CITY + " · " + m.name + " " + t;
    if (hi != null && lo != null) tip += "\n今日 " + Math.round(lo) + "° ~ " + Math.round(hi) + "°";
    if (typeof cur.apparent_temperature === "number") tip += "\n体感 " + Math.round(cur.apparent_temperature) + "°";
    if (typeof cur.relative_humidity_2m === "number") tip += "\n湿度 " + Math.round(cur.relative_humidity_2m) + "%";
    if (typeof cur.wind_speed_10m === "number") tip += "\n风速 " + Math.round(cur.wind_speed_10m) + " km/h";
    if (cur.time) tip += "\n观测 " + String(cur.time).replace("T", " ");
    tip += "\n点击立即刷新";
    chip.title = tip;
    chip.querySelector(".wx-ico").innerHTML = iconHTML(m);
    chip.querySelector(".wx-txt b").textContent = m.name;
    chip.querySelector(".wx-txt span").textContent = t;
    chip.classList.remove("wx-err");
  }

  function renderFail() {
    if (!chip) return;
    chip.title = CITY + " 天气暂时取不到（网络不可用）\n点击重试";
    chip.querySelector(".wx-ico").innerHTML = '<i class="wx-cloud wx-overcast"></i>';
    chip.querySelector(".wx-txt b").textContent = "天气 --";
    chip.querySelector(".wx-txt span").textContent = "";
  }

  // ---------- 拉取 ----------
  function load(force) {
    if (busy) return;
    if (!force && lastData && (Date.now() - lastAt) < REFRESH_MS) return;
    busy = true;
    var ctl = null, timer = null;
    try {
      if (window.AbortController) { ctl = new AbortController(); }
      timer = setTimeout(function () { if (ctl) ctl.abort(); }, TIMEOUT_MS);
      fetch(API, { cache: "no-store", signal: ctl ? ctl.signal : undefined })
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (d) {
          if (!d || !d.current) throw new Error("empty");
          lastData = d.current;
          if (d.daily) lastData.daily = d.daily;
          lastAt = Date.now();
          render(lastData);
        })
        .catch(function () { renderFail(); })
        .then(function () { clearTimeout(timer); busy = false; });
    } catch (e) {
      clearTimeout(timer); busy = false; renderFail();
    }
  }

  // ---------- 挂载 ----------
  function mount() {
    if (chip) return;
    injectCSS();
    var topbar = document.querySelector(".topbar");
    var hud = document.querySelector(".hud");
    hostEl = topbar || hud;
    if (!hostEl) return;

    chip = document.createElement("div");
    chip.className = "wx-chip" + (topbar ? " wx-light wx-sm" : "");
    chip.innerHTML = '<div class="wx-ico"></div><div class="wx-txt"><b>天气 --</b><span></span></div>';
    chip.addEventListener("click", function () { load(true); });
    chip.title = CITY + " 天气加载中…";

    if (topbar) {
      topbar.appendChild(chip);
    } else {
      var clock = hud.querySelector(".clock");
      if (clock) hud.insertBefore(chip, clock);
      else hud.appendChild(chip);
    }
    renderFail();
    load(false);
    setInterval(function () { load(false); }, REFRESH_MS);
  }

  function boot() {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
    else mount();
  }

  boot();

  // 暴露给控制台手动调试
  window.WeatherWidget = {
    refresh: function () { load(true); },
    city: CITY,
    map: codeMap
  };
})();
