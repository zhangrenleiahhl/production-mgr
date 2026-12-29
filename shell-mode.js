/* ==========================================================================
 * shell-mode.js — 工作台外壳「隐藏 / 折叠」增强（2026-12-24）
 * --------------------------------------------------------------------------
 * 需求：工作台增加隐藏和折叠功能，要流畅。
 *
 * ① 左导航折叠：192px ↔ 56px 图标条
 *    - 文字淡出、角标缩到图标右上角、底部吨位卡变成紧凑数字
 *    - 折叠态悬停图标 → 右侧弹出名称气泡
 *    - 侧栏右边缘有「拉手」，点一下就收 / 展开
 *    - ★ 2026-12-29b：恢复原视觉 —— 折叠时内容区跟着变宽 136px（表格同步变宽），
 *      仍保持「一次到位改宽、无逐帧过渡」，兼顾流畅与原视觉。
 * ② 顶栏沉浸（专注模式）：顶栏上滑收起，内容区铺满整屏
 *    - 鼠标移到屏幕最上沿 → 顶栏毛玻璃浮出（鼠标移开自动收回）
 *    - 顶栏右上留一个小把手，点了就展开
 * ③ 一键「专注模式」= 顶栏隐藏 + 左导航折叠
 * ④ 快捷键：Ctrl+B 折叠导航 / Ctrl+Shift+F 专注模式 / Esc 退出专注
 *    （子页 iframe 内也生效：同源，直接往子文档挂监听）
 * ⑤ 状态记 localStorage，刷新后保持
 *
 * ── 流畅性做法（本轮用真实 Chrome 实测过）──────────────────────────────
 *   · 全部用 CSS transition（不是 JS 逐帧改样式）
 *   · 实测「发货计划」重表格页里，maincol 宽度逐帧变化 = 60fps
 *     （每帧 16.5ms，只有开头 1~2 帧超预算）；纵向顶栏收起同样 60fps
 *   · 缓动统一 cubic-bezier(.22,1,.36,1)（easeOutQuint）：起步快、收尾稳
 *   · 动画期间给 stage 加 pointer-events:none，防止误点到 iframe 里
 *   · will-change 只在动画那 380ms 内挂，动画结束立刻撤（不长期占合成层）
 *   · 尊重 prefers-reduced-motion：直接瞬变，不做动画
 * ========================================================================== */
(function () {
  'use strict';

  var doc = document, root = doc.documentElement, body = doc.body;
  var appbar  = doc.querySelector('.appbar');
  var shell   = doc.querySelector('.shell');
  var sidenav = doc.querySelector('.sidenav');
  if (!appbar || !shell || !sidenav) return;

  var LS_NAV = 'wb_nav_min_v1';
  var LS_BAR = 'wb_bar_hidden_v1';

  var state = { nav: false, bar: false };
  var REDUCE = false;
  try { REDUCE = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* ===================== 样式 ===================== */
  var CSS = [
  '/* ===== 工作台外壳「隐藏 / 折叠」（shell-mode.js 注入）===== */',
  /* ★ 2026-12-25：shell 不做 margin-top 过渡！原来逐帧改 shell 高度 = 每帧触发发货计划大表格
     的 iframe resize（每帧 width/height 重算 + ResizeObserver + fitTextareas），慢机直接弹「页面无响应」。
     改成一次到位：顶栏上滑是纯合成层动画，iframe 只在同一帧收一次 resize（宽高一起变）。 */
  '.shell{position:relative;}',
  '/* ① 左导航折叠',
  '   ★ 性能要点（真实 Chrome 实测）：iframe「横向改宽」最贵 —— 每改一次内页要重排，',
  '     实测约 11ms/次；逐帧改宽会掉到 30fps。纵向改高很便宜（几毫秒）。',
  '     所以：侧栏「布局宽度恒定 192px」（绝对定位出流，内部排版永不重排），',
  '     收窄只用 clip-path（合成层动画，0 成本）；内容区宽度一次改到位（不写 transition）',
  '     → iframe 只重排一次，整段动画 60fps。 */',
  '@media (min-width:761px){',
  '  .sidenav{position:absolute;left:12px;top:12px;bottom:12px;width:192px;flex:none!important;',
  '    z-index:40;transition:clip-path .34s cubic-bezier(.22,1,.36,1);}',
  '  .shell.nav-min .sidenav{clip-path:inset(0 136px 0 0 round 20px);}',
  '  /* ★ 2026-12-29b：恢复原视觉 —— 折叠时内容区左边距 204px → 68px，表格跟着变宽 136px。',
  '     宽度一次到位（不写 transition），iframe 只收 1 次 resize；配合 data-shell-resize',
  '     跳过子页全量 fitTextareas，避免逐帧重排与「页面无响应」。 */',
  '  .maincol{margin-left:204px;}',
  '  .shell.nav-min .maincol{margin-left:68px;}',
  '  /* 折叠态：标题收起、文字淡出、角标挪到图标右上角、吨位卡收紧 */',
  '  .shell.nav-min .sidenav .sb-hd{max-height:0;padding-top:0;padding-bottom:0;opacity:0;}',
  '  .shell.nav-min .sidenav .sb-item .nm{opacity:0;}',
  '  .shell.nav-min .sidenav .sb-item .bd{top:-3px;right:calc(100% - 40px);min-width:17px;height:17px;',
  '    font-size:9.5px;padding:0 4px;line-height:1;}',
  '  .shell.nav-min .sidenav .sb-ft{width:40px;margin:0 8px 12px;padding:8px;display:flex;align-items:center;justify-content:center;}',
  '  .shell.nav-min .sidenav .sb-ft .ft-top{gap:0;}',
  '  .shell.nav-min .sidenav .sb-ft .ft-ic{width:24px;height:24px;}',
  '  .shell.nav-min .sidenav .sb-ft .k{display:none;}',
  '  .shell.nav-min .sidenav .sb-ft .bar{display:none;}',
  '  .shell.nav-min .sidenav .sb-ft .v{display:none;}',
  '}',
  '/* 角标改成绝对定位（折叠时要挪到图标角上，absolute 才能平滑过渡） */',
  '.sidenav .sb-item .bd{position:absolute;top:50%;right:8px;transform:translateY(-50%);',
  '  transition:right .34s cubic-bezier(.22,1,.36,1),top .34s cubic-bezier(.22,1,.36,1);}',
  '/* ★ 修一个老 bug：.bd 自己的 display:inline-flex 覆盖了 [hidden]{display:none}，',
  '   导致数量为 0 时角标也显示一个「0」 */',
  '.sidenav .sb-item .bd[hidden]{display:none!important;}',
  '.sidenav .sb-hd{transition:opacity .18s ease,max-height .34s cubic-bezier(.22,1,.36,1),padding .34s cubic-bezier(.22,1,.36,1);max-height:60px;overflow:hidden;}',
  '.sidenav .sb-item .nm{transition:opacity .16s ease .05s;}',
  '.sidenav .sb-ft{transition:margin .34s cubic-bezier(.22,1,.36,1),padding .34s cubic-bezier(.22,1,.36,1);}',
  '/* ② 顶栏沉浸：上滑收起 + shell 负 margin 补位（内容区铺满整屏，纵向改高很便宜） */',
  '.appbar{transition:transform .34s cubic-bezier(.22,1,.36,1);z-index:200;position:relative;}',
  'body.bar-hidden .appbar{transform:translateY(-100%);}',
  'body.bar-hidden .shell{margin-top:calc(-1 * var(--bar-h,65px));}',
  /* ★ 2026-12-25：去掉毛玻璃 blur —— 大表格 iframe 上叠全宽毛玻璃在集显/远程桌面
     会把渲染进程拖到「页面无响应」。纯色近白底 + 投影，视觉几乎一样，零合成开销。 */
  'body.bar-peek .appbar{transform:translateY(0);background:var(--ab-bg,rgba(252,252,253,.97));',
  '  box-shadow:0 8px 22px rgba(15,23,42,.14);}',
  '/* ③ 顶栏收起时的唤出把手（右上角小蓝条） */',
  '.bar-handle{position:fixed;top:0;right:20px;z-index:210;width:64px;height:12px;border-radius:0 0 9px 9px;',
  '  background:var(--brand,#1249FD);opacity:0;transform:translateY(-6px);cursor:pointer;',
  '  transition:opacity .22s ease,transform .22s cubic-bezier(.22,1,.36,1);}',
  'body.bar-hidden .bar-handle{opacity:.82;transform:translateY(0);}',
  'body.bar-hidden .bar-handle:hover{opacity:1;}',
  /* ★ 2026-12-25：peek 时不能 pointer-events:none —— 鼠标移到把手必先触发 y<=6 的 peek，
     一禁用把手就永远点不到（表现为「点右上蓝条没反应/卡死」）。保持可点，z-index 210 > appbar 200。 */
  'body.bar-peek .bar-handle{opacity:0;}',
  '/* ④ 侧栏拉手：鼠标靠近侧栏才明显（用 transform 跟随，不触发重排） */',
  '.nav-grip{position:absolute;left:196px;top:50%;transform:translateY(-50%);z-index:60;width:16px;height:54px;',
  '  border-radius:9px;background:var(--card,#FCFCFD);border:1px solid var(--line);cursor:pointer;',
  '  display:flex;align-items:center;justify-content:center;opacity:.35;',
  '  transition:transform .34s cubic-bezier(.22,1,.36,1),opacity .2s ease,box-shadow .2s ease;',
  '  box-shadow:0 2px 8px rgba(15,23,42,.10);}',
  '.nav-grip:hover{opacity:1;box-shadow:0 4px 14px rgba(15,23,42,.18);}',
  '.nav-grip .gr{width:5px;height:16px;border-left:1.6px solid var(--brand,#1249FD);border-right:1.6px solid var(--brand,#1249FD);',
  '  opacity:.55;border-radius:2px;}',
  '.shell.nav-min .nav-grip{transform:translateY(-50%) translateX(-136px);}',
  '/* ⑤ 折叠态气泡提示（跟随鼠标，避开侧栏 overflow:hidden 裁切） */',
  '.navtip{position:fixed;z-index:9000;pointer-events:none;background:#1D202A;color:#fff;',
  '  font-size:12.5px;font-weight:700;padding:7px 11px;border-radius:9px;white-space:nowrap;',
  '  box-shadow:0 12px 28px rgba(15,23,42,.30),0 2px 6px rgba(15,23,42,.18);',
  '  opacity:0;transform:translateY(-50%) scale(.94);transform-origin:left center;',
  '  transition:opacity .14s ease,transform .14s cubic-bezier(.22,1,.36,1);}',
  '.navtip.show{opacity:1;transform:translateY(-50%) scale(1);}',
  '.navtip::before{content:"";position:absolute;left:-4px;top:50%;margin-top:-4px;width:8px;height:8px;',
  '  background:#1D202A;border-radius:2px;transform:rotate(45deg);}',
  '.navtip .sub{display:block;font-size:11px;font-weight:600;color:rgba(255,255,255,.72);margin-top:2px;}',
  '/* ⑥ 顶栏新按钮（3D 阴影/悬停抬起由 theme-palette.js 全局按钮规则提供） */',
  '.appbar .sm-btn{position:relative;border:1px solid var(--ab-line,#FCFCFD);border-radius:12px;',
  '  background:var(--ab-pill,#F1F2F4);width:36px;height:36px;cursor:pointer;padding:0;flex:0 0 auto;',
  '  display:inline-flex;align-items:center;justify-content:center;}',
  '.appbar .sm-btn:hover{filter:brightness(.97);}',
  '.appbar .sm-btn.on{box-shadow:0 0 0 2px color-mix(in srgb,var(--ab-fg,#1249FD) 45%,transparent),',
  '  0 3px 0 rgba(15,23,42,.20),0 6px 12px rgba(15,23,42,.13)!important;}',
  '.appbar .sm-btn svg{display:block;}',
  '/* ⑦ 无动画（首屏直接进隐藏态 / 用户开了减弱动效） */',
  'body.no-anim .appbar,body.no-anim .shell,body.no-anim .sidenav,body.no-anim .sidenav .sb-hd,',
  'body.no-anim .sidenav .sb-item .nm,body.no-anim .sidenav .sb-item .bd,body.no-anim .sidenav .sb-ft,',
  'body.no-anim .nav-grip{transition:none !important;}',
  'html.reduce-motion .appbar,html.reduce-motion .shell,html.reduce-motion .sidenav,html.reduce-motion .sidenav .sb-hd,',
  'html.reduce-motion .sidenav .sb-item .nm,html.reduce-motion .sidenav .sb-item .bd,',
  'html.reduce-motion .sidenav .sb-ft,html.reduce-motion .nav-grip{transition:none !important;}'
  ].join('\n');

  function injectCss() {
    if (doc.getElementById('shellModeCss')) return;
    var st = doc.createElement('style');
    st.id = 'shellModeCss';
    st.type = 'text/css';
    st.appendChild(doc.createTextNode(CSS));
    (doc.head || doc.documentElement).appendChild(st);
  }

  /* ===================== 图标 ===================== */
  /* 沿用工作台 3D 图标的构造：圆角方块 + 品牌蓝渐变 + 白色浮雕符号 + 落地投影 */
  function tile(gradId, glyph, c1, c2) {
    return '<svg viewBox="0 0 22 22" width="20" height="20" aria-hidden="true">' +
      '<defs><linearGradient id="' + gradId + '" x1="0" y1="0" x2="0.35" y2="1">' +
      '<stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient></defs>' +
      '<g opacity="0.22"><ellipse cx="11" cy="19.6" rx="7.4" ry="1.25" fill="#1D202A"/></g>' +
      '<rect x="2.1" y="2.1" width="17.8" height="17.8" rx="6" fill="url(#' + gradId + ')"/>' +
      '<rect x="2.1" y="2.1" width="17.8" height="17.8" rx="6" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1"/>' +
      '<rect x="3.6" y="3.4" width="14.8" height="5" rx="3" fill="rgba(255,255,255,.22)"/>' +
      glyph + '</svg>';
  }
  var ICON_PANEL = tile('smG_panel',
    '<rect x="5.6" y="5.6" width="10.8" height="10.8" rx="2.6" fill="none" stroke="#fff" stroke-width="1.7"/>' +
    '<path d="M8.2 5.6h-0.0a2.6 2.6 0 0 0-2.6 2.6v5.6a2.6 2.6 0 0 0 2.6 2.6h0.0z" fill="#fff" opacity=".95"/>' +
    '<rect x="5.6" y="5.6" width="4.6" height="10.8" rx="2.3" fill="#fff" opacity=".95"/>', '#5B8BFF', '#1249FD');
  var ICON_FOCUS = tile('smG_focus',
    '<path d="M8.2 6.4H6.4v1.8M13.8 6.4h1.8v1.8M8.2 15.6H6.4v-1.8M13.8 15.6h1.8v-1.8" ' +
    'fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="11" cy="11" r="1.9" fill="#fff" opacity=".92"/>', '#5B8BFF', '#0B3BD6');
  var ICON_NAVOPEN = tile('smG_panelopen',
    '<rect x="5.6" y="5.6" width="10.8" height="10.8" rx="2.6" fill="none" stroke="#fff" stroke-width="1.7"/>' +
    '<path d="M16.4 6.4H15.6v1.8M15.6 13.8h.8v1.8" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/>', '#5B8BFF', '#1249FD');

  /* ===================== 工具 ===================== */
  function toast(msg) {
    try {
      if (window.PMShell && PMShell.toast) { PMShell.toast(msg); return; }
    } catch (e) {}
    try {
      var el = doc.getElementById('toast');
      if (!el) return;
      el.textContent = msg; el.classList.add('show');
      setTimeout(function () { el.classList.remove('show'); }, 1800);
    } catch (e) {}
  }

  /* 动画期间：禁用 iframe 指针 + 临时挂 will-change（动画结束立刻撤） */
  var guardTimer = null, wcTimer = null;
  function perfGuard(el, prop) {
    var stage = doc.querySelector('.stage');
    if (stage) {
      stage.style.pointerEvents = 'none';
      clearTimeout(guardTimer);
      guardTimer = setTimeout(function () { stage.style.pointerEvents = ''; }, 380);
    }
    if (el && prop) {
      el.style.willChange = prop;
      clearTimeout(wcTimer);
      wcTimer = setTimeout(function () { el.style.willChange = ''; }, 420);
    }
  }

  function syncBarH() {
    try { root.style.setProperty('--bar-h', appbar.offsetHeight + 'px'); } catch (e) {}
  }

  /* ★ 2026-12-25：告诉子页（发货计划表格）这次 iframe 尺寸变化来自外壳折叠/专注切换，
     跳过耗时的全量 textarea 重测（200 行表格实测会阻塞 2.4 秒 → Chrome 弹「页面无响应」）。
     标记保留 900ms：覆盖 340ms 动画 + 子页 160ms resize 去抖 + 余量；真实拖窗口不带标记，行为不变。 */
  var frameResizeTimer = null;
  function markFrameResize() {
    var fs = doc.querySelectorAll('iframe.frame');
    flagFrames(fs, true);
    clearTimeout(frameResizeTimer);
    frameResizeTimer = setTimeout(function () { flagFrames(fs, false); }, 3000);
  }
  function flagFrames(fs, on) {
    for (var i = 0; i < fs.length; i++) {
      try {
        var fd = fs[i].contentDocument;
        if (fd && fd.documentElement) {
          if (on) fd.documentElement.setAttribute('data-shell-resize', '1');
          else fd.documentElement.removeAttribute('data-shell-resize');
        }
      } catch (e) {}
    }
  }

  /* ===================== 状态 ===================== */
  function readState() {
    try {
      state.nav = localStorage.getItem(LS_NAV) === '1';
      state.bar = localStorage.getItem(LS_BAR) === '1';
    } catch (e) { state.nav = false; state.bar = false; }
  }
  function saveState() {
    try {
      localStorage.setItem(LS_NAV, state.nav ? '1' : '0');
      localStorage.setItem(LS_BAR, state.bar ? '1' : '0');
    } catch (e) {}
  }

  var navBtn = null, focusBtn = null, grip = null, handle = null, tip = null;

  function applyNav(silent) {
    shell.classList.toggle('nav-min', state.nav);
    if (navBtn) {
      navBtn.classList.toggle('on', state.nav);
      navBtn.title = state.nav ? '展开左侧导航（Ctrl+B）' : '折叠左侧导航（Ctrl+B）';
      navBtn.innerHTML = state.nav ? ICON_NAVOPEN : ICON_PANEL;
    }
    if (grip) grip.title = state.nav ? '展开左侧导航（Ctrl+B）' : '折叠左侧导航（Ctrl+B）';
    if (!silent) saveState();
  }

  function applyBar(silent) {
    body.classList.toggle('bar-hidden', state.bar);
    if (focusBtn) {
      focusBtn.classList.toggle('on', state.bar);
      focusBtn.title = state.bar ? '退出专注模式（Esc）' : '专注模式：收起顶栏与左导航（Ctrl+Shift+F）';
    }
    if (!silent) saveState();
    if (!state.bar) body.classList.remove('bar-peek');
  }

  function toggleNav() {
    markFrameResize();
    state.nav = !state.nav;
    perfGuard(sidenav, 'clip-path');
    applyNav();
    toast(state.nav ? '已折叠左侧导航 · Ctrl+B 展开' : '已展开左侧导航');
  }

  function toggleBar() {
    markFrameResize();
    state.bar = !state.bar;
    perfGuard(appbar, 'transform');
    applyBar();
  }

  /* 专注模式 = 顶栏隐藏 + 左导航折叠 */
  function toggleFocus() {
    markFrameResize();
    var on = !(state.bar && state.nav);
    state.bar = on; state.nav = on;
    perfGuard(appbar, 'transform');
    perfGuard(sidenav, 'clip-path');
    applyNav(); applyBar();
    toast(on ? '已进入专注模式 · Ctrl+Shift+F 或 Esc 退出' : '已退出专注模式');
  }

  /* ===================== 折叠态气泡 ===================== */
  function initTip() {
    tip = doc.createElement('div');
    tip.className = 'navtip';
    tip.hidden = true;
    body.appendChild(tip);
  }
  function showTip(item) {
    if (!tip || !state.nav) return;
    var nm = item.querySelector('.nm');
    var name = nm ? (nm.textContent || '').trim() : '';
    var sub = item.getAttribute('title') || '';
    if (!name) return;
    tip.innerHTML = sub && sub !== name
      ? esc(name) + '<span class="sub">' + esc(sub) + '</span>'
      : esc(name);
    var r = item.getBoundingClientRect();
    tip.style.left = (r.right + 12) + 'px';
    tip.style.top = (r.top + r.height / 2) + 'px';
    tip.hidden = false;
    requestAnimationFrame(function () { tip.classList.add('show'); });
  }
  function hideTip() {
    if (!tip) return;
    tip.classList.remove('show');
    setTimeout(function () { if (tip && !tip.classList.contains('show')) tip.hidden = true; }, 160);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  /* ===================== 快捷键 ===================== */
  function onKey(e) {
    if (e.key === 'Escape') {
      if (state.bar) { toggleBar(); e.preventDefault(); }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      var k = (e.key || '').toLowerCase();
      if (k === 'b' && !e.shiftKey) { toggleNav(); e.preventDefault(); }
      else if (k === 'f' && e.shiftKey) { toggleFocus(); e.preventDefault(); }
    }
  }

  /* 子页 iframe 内也要能触发（同源，直接往子文档挂监听） */
  function bindFrame(f) {
    if (!f) return;
    try {
      var d = f.contentDocument;
      if (!d) return;
      if (d.__shellModeBound) return;
      d.__shellModeBound = 1;
      d.addEventListener('keydown', onKey, true);
    } catch (e) {}
  }

  /* ===================== 顶栏唤出（沉浸模式）===================== */
  var peekTimer = null;
  function showPeek(hold) {
    body.classList.add('bar-peek');
    clearTimeout(peekTimer);
    if (!hold) peekTimer = setTimeout(function () { body.classList.remove('bar-peek'); }, 1500);
  }
  function hidePeek() { body.classList.remove('bar-peek'); }

  function initPeek() {
    doc.addEventListener('mousemove', function (e) {
      if (!state.bar) return;
      /* 鼠标在「展开把手」上时不触发 peek，否则把手立刻被顶栏盖住、点不到 */
      if (e.target && e.target.id === 'barHandle') return;
      if (e.clientY <= 6) { showPeek(false); }
      else if (e.clientY > 86) { clearTimeout(peekTimer); hidePeek(); }
    }, { passive: true });
    appbar.addEventListener('mouseenter', function () {
      if (!state.bar) return;
      showPeek(true);
    });
    appbar.addEventListener('mouseleave', function () {
      if (!state.bar) return;
      clearTimeout(peekTimer);
      peekTimer = setTimeout(hidePeek, 800);
    });
    /* 顶栏里有输入框时，聚焦也不该立刻收起 */
    appbar.addEventListener('focusin', function () { if (state.bar) showPeek(true); });
  }

  /* ===================== 组装 ===================== */
  function mkBtn(id, html, title) {
    var b = doc.createElement('button');
    b.type = 'button';
    b.id = id;
    b.className = 'sm-btn';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = html;
    return b;
  }

  function build() {
    /* 顶栏左侧：折叠导航 */
    navBtn = mkBtn('navToggleBtn', ICON_PANEL, '折叠左侧导航（Ctrl+B）');
    navBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleNav(); });
    var logoBox = doc.getElementById('wbLogo');
    if (logoBox && logoBox.parentNode) logoBox.parentNode.insertBefore(navBtn, logoBox.nextSibling);
    else appbar.insertBefore(navBtn, appbar.firstChild);

    /* 顶栏右侧：专注模式（插在主题按钮后面 → 搜索框前面） */
    focusBtn = mkBtn('focusBtn', ICON_FOCUS, '专注模式：收起顶栏与左导航（Ctrl+Shift+F）');
    focusBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleFocus(); });
    var host = doc.querySelector('.topsearch');
    if (host && host.parentNode) host.parentNode.insertBefore(focusBtn, host);
    else appbar.appendChild(focusBtn);

    /* 侧栏拉手 */
    grip = doc.createElement('div');
    grip.className = 'nav-grip';
    grip.id = 'navGrip';
    grip.title = '折叠左侧导航（Ctrl+B）';
    grip.innerHTML = '<span class="gr"></span>';
    grip.addEventListener('click', function () { toggleNav(); });
    shell.appendChild(grip);

    /* 顶栏收起时的唤出把手 */
    handle = doc.createElement('div');
    handle.className = 'bar-handle';
    handle.id = 'barHandle';
    handle.title = '展开顶栏（专注模式）· 快捷键 Ctrl+Shift+F';
    handle.addEventListener('click', function () {
      if (!state.bar) { toggleBar(); }
      else { showPeek(true); }
    });
    body.appendChild(handle);
  }

  function bindEvents() {
    doc.addEventListener('keydown', onKey, true);
    var frames = doc.querySelectorAll('iframe.frame');
    for (var i = 0; i < frames.length; i++) {
      (function (f) {
        f.addEventListener('load', function () { bindFrame(f); });
        try { bindFrame(f); } catch (e) {}
      })(frames[i]);
    }
    window.addEventListener('resize', function () { syncBarH(); });
    if (window.ResizeObserver) {
      try { new ResizeObserver(syncBarH).observe(appbar); } catch (e) {}
    }
    /* 折叠态：悬停导航项 → 气泡 */
    sidenav.addEventListener('mouseover', function (e) {
      if (!state.nav) return;
      var it = e.target.closest ? e.target.closest('.sb-item') : null;
      if (!it) return;
      showTip(it);
    });
    sidenav.addEventListener('mouseout', function (e) {
      var it = e.target.closest ? e.target.closest('.sb-item') : null;
      if (!it) return;
      var to = e.relatedTarget;
      if (to && it.contains(to)) return;
      hideTip();
    });
    sidenav.addEventListener('click', function () { hideTip(); }, true);
  }

  /* ===================== 启动 ===================== */
  function boot() {
    injectCss();
    initTip();
    readState();
    build();
    applyNav(true); applyBar(true);
    syncBarH();

    if (REDUCE) root.classList.add('reduce-motion');

    /* 首屏若本来就是隐藏态：先无动画定住，避免「先看见再消失」闪一下 */
    if (state.nav || state.bar) {
      body.classList.add('no-anim');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { body.classList.remove('no-anim'); });
      });
    }

    bindEvents();
    initPeek();

    /* 暴露给子页：协作总览等页面也能指挥外壳 */
    try {
      if (!window.PMShell) window.PMShell = {};
      window.PMShell.shellMode = {
        toggleNav: toggleNav,
        toggleBar: toggleBar,
        toggleFocus: toggleFocus,
        isNavMin: function () { return state.nav; },
        isBarHidden: function () { return state.bar; }
      };
    } catch (e) {}
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
