/* ==========================================================================
 * theme-palette.js — 铸运通发货协作系统 · 全站配色主题库
 * --------------------------------------------------------------------------
 * 设计口径（2026-12-22）
 *  ① 默认主题 = 12 克莱因极简；其余 12 套配色存入主题库，用户可自行切换。
 *  ② 只改颜色，不改任何布局、尺寸、业务数据与交互逻辑。
 *  ③ 外壳页（index.html）顶栏提供「🎨 主题」入口与色卡弹层；子页不重复加入口，
 *     通过同源 localStorage + storage 事件实时同步，单独打开子页也继承当前主题。
 *  ④ 深色主题（01/02/07/10）在本身是深色的大屏/仪表盘上启用深色底与霓虹主色；
 *     在浅色业务页上自动使用同色系浅底高对比版本，保证录入表格清晰可读。
 *  ⑤ 零依赖、零外链、ES5 写法，兼容老电视浏览器；异常静默降级不白屏。
 * ========================================================================== */
(function () {
  'use strict';

  var VER = '20261228g';
  var KEY = 'theme_palette_v1';
  var DEFAULT_ID = '12';
  var STYLE_ID = 'theme-palette-vars';

  /* 每套主题：id / 名称 / 风格 / 深色标记 / 浅色页色板 / 深色页色板 */
  var THEMES = [
    { id:'01', name:'深空指挥舱', desc:'暗色科技 · 深空蓝', dark:true,
      light:{ bg:'#F2F7FC', card:'#FFFFFF', line:'#D5E4F2', txt:'#0B1C2E', muted:'#5B7691', brand:'#0077B6', brandD:'#005887', soft:'#E2F2FC', accent:'#00A8D8' },
      darkP:{ bg:'#060B14', card:'#0D1828', line:'#1B3555', txt:'#E8F6FF', muted:'#7C9AB8', brand:'#00D4FF', brandD:'#0099C4', soft:'#0B2438', accent:'#2E7CF6' } },
    { id:'02', name:'极光琉璃', desc:'暗色极光 · 蓝紫流光', dark:true,
      light:{ bg:'#F6F3FE', card:'#FFFFFF', line:'#E2DAF7', txt:'#1D1238', muted:'#736799', brand:'#5B4BD6', brandD:'#4635B8', soft:'#ECE6FF', accent:'#8B5CF6' },
      darkP:{ bg:'#050214', card:'#120C2A', line:'#2E2456', txt:'#F0ECFF', muted:'#A79CC9', brand:'#7DE9FF', brandD:'#42B8E8', soft:'#1B143C', accent:'#B79CFF' } },
    { id:'03', name:'精工钛白', desc:'浅色精工 · 蓝橙对比', dark:false,
      light:{ bg:'#F2F5F9', card:'#FFFFFF', line:'#DCE3EE', txt:'#0F172A', muted:'#64748B', brand:'#2563EB', brandD:'#1D4ED8', soft:'#E8F0FF', accent:'#EA580C' } },
    { id:'04', name:'薄荷电光', desc:'浅色清爽 · 薄荷青', dark:false,
      light:{ bg:'#ECFBF6', card:'#FFFFFF', line:'#CDEBE2', txt:'#0E2E2A', muted:'#5A817A', brand:'#00A884', brandD:'#00876B', soft:'#D8F5EC', accent:'#00B4E6' } },
    { id:'05', name:'珊瑚能量', desc:'浅色活力 · 珊瑚橙', dark:false,
      light:{ bg:'#FFF4EE', card:'#FFFFFF', line:'#F7DCD0', txt:'#3B1E17', muted:'#8C675B', brand:'#F06E52', brandD:'#D4553A', soft:'#FFE4D8', accent:'#F5A623' } },
    { id:'06', name:'星云紫境', desc:'浅色梦幻 · 紫粉渐层', dark:false,
      light:{ bg:'#F5F0FF', card:'#FFFFFF', line:'#E2D7F7', txt:'#251347', muted:'#76659B', brand:'#7C3AED', brandD:'#6528D7', soft:'#EAE0FF', accent:'#EC4899' } },
    { id:'07', name:'夜色霓虹', desc:'暗色霓虹 · 荧光绿青', dark:true,
      light:{ bg:'#F7FAF0', card:'#FFFFFF', line:'#DFEBCC', txt:'#1B2910', muted:'#6B7D55', brand:'#5C8A00', brandD:'#466A00', soft:'#EDF6D8', accent:'#009BB3' },
      darkP:{ bg:'#0B0F0A', card:'#141A11', line:'#2A3820', txt:'#EDFFCF', muted:'#97AB7E', brand:'#C6FF3D', brandD:'#9BD81F', soft:'#1C2813', accent:'#00E5FF' } },
    { id:'08', name:'晴空液态', desc:'浅色晴空 · 液态蓝', dark:false,
      light:{ bg:'#EAF6FF', card:'#FFFFFF', line:'#CFE7FA', txt:'#0A2A45', muted:'#5B7D98', brand:'#0099F7', brandD:'#007BD0', soft:'#D6EEFF', accent:'#00BFD9' } },
    { id:'09', name:'奶油摩卡', desc:'暖白柔和 · 焦糖鼠尾草', dark:false,
      light:{ bg:'#F2ECE3', card:'#F9F8F5', line:'#E2D9CD', txt:'#30241C', muted:'#766052', brand:'#C27C47', brandD:'#A66434', soft:'#EFE3D4', accent:'#599167' } },
    { id:'10', name:'黑金工业', desc:'暗色高级 · 香槟金', dark:true,
      light:{ bg:'#F8F5EE', card:'#FFFEFA', line:'#E8DFCE', txt:'#2B2418', muted:'#7C705C', brand:'#A67C1E', brandD:'#866114', soft:'#F3EAD8', accent:'#4F7391' },
      darkP:{ bg:'#191713', card:'#231F19', line:'#3A3327', txt:'#F5EDD8', muted:'#A79A7C', brand:'#E6BC4B', brandD:'#C99F32', soft:'#2E281D', accent:'#6B90A8' } },
    { id:'11', name:'莫兰迪雾蓝', desc:'低饱和 · 雾蓝玫瑰', dark:false,
      light:{ bg:'#F5F7F9', card:'#FFFFFF', line:'#DFE5EC', txt:'#23303E', muted:'#748697', brand:'#7896B0', brandD:'#5E7C97', soft:'#E8EEF3', accent:'#C89B96' } },
    { id:'12', name:'克莱因极简', desc:'默认主题 · 蓝红强对比', dark:false,
      light:{ bg:'#F3FAF8', card:'#FCFCFD', line:'#F1F2F4', txt:'#1D202A', muted:'#666C7D', brand:'#1249FD', brandD:'#0C2EA1', soft:'#EAF1FF', accent:'#C22B1E' } },
    { id:'13', name:'松墨东方', desc:'米白沉静 · 松墨朱砂', dark:false,
      light:{ bg:'#F7F5EE', card:'#FFFEFA', line:'#E2DDD0', txt:'#1E2B25', muted:'#6B7A70', brand:'#2A6B5B', brandD:'#1E5144', soft:'#E8EFE9', accent:'#C84B31' } }
  ];

  function byId(id) {
    for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === String(id)) return THEMES[i];
    return null;
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function pageName() { try { return decodeURIComponent((location.pathname || '').split('/').pop() || ''); } catch (e) { return ''; } }
  function qs(n) { try { var m = new RegExp('[?&]' + n + '=([^&#]*)').exec(location.search); return m ? decodeURIComponent(m[1]) : ''; } catch (e) { return ''; } }
  function isDarkScreen() { return /^(物流大屏|物流门口大屏|仪表盘|诊断-电视)\.html$/.test(pageName()); }
  /* ★ 2026-12-28e：3D 按钮「底色」（挤出硬边）除协作总览保留设计稿朱红外，全站统一青色 #1AD2D5。
     注意：--tp-accent 仍是各主题点缀色/业务状态色，不动它，另立 --tp-3d 专管 3D 底边。 */
  function isOverview() { return pageName() === '协作总览.html'; }
  function edgeColor() { return isOverview() ? '#C22B1E' : '#1AD2D5'; }
  function edgeVar() { return 'var(--tp-3d,' + edgeColor() + ')'; }
  function isShell() {
    if (qs('tp') === 'shell') return true;   /* 验收预览参数，生产页面不带此参数 */
    return /^index\.html$/.test(pageName()) && (function () { try { return window.self === window.top; } catch (e) { return true; } })();
  }

  var current = DEFAULT_ID;

  function varsCss(t) {
    var dark = isDarkScreen();
    var p = (dark && t.darkP) ? t.darkP : t.light;
    var b = p.brand, bd = p.brandD, ac = p.accent, bg = p.bg, cd = p.card, ln = p.line, tx = p.txt, mu = p.muted, sf = p.soft;
    /* 12 号：--tp-line 用设计稿的 #F1F2F4（卡片描边，薄荷底上刚好）；
       全局 --line / --line-2 略微加深到 #E6E9EE，避免白色输入框/表格线太淡看不清。 */
    var lnG = (t.id === '12') ? '#E6E9EE' : ln;
    var s = ':root{';
    /* 全站语义变量 */
    s += '--tp-bg:' + bg + ';--tp-card:' + cd + ';--tp-line:' + ln + ';--tp-txt:' + tx + ';--tp-muted:' + mu + ';--tp-brand:' + b + ';--tp-brand-d:' + bd + ';--tp-soft:' + sf + ';--tp-accent:' + ac + ';--tp-3d:' + edgeColor() + ';';
    /* ★ 2026-12-23 暗屏保护：物流大屏 / 物流门口大屏 / 仪表盘 / 诊断-电视
       这四个页面自身就是暗底，自带 --bg:#0a0e15、--txt:#f2f6fc（浅字）、
       --panel:rgba(...) 半透明玻璃、--cyan:#38c8d8（青）、--green:#3ddc97（绿）。
       之前把浅色业务页的色板一并下发过去，造成两处硬伤：
         ① --txt 被改成 #1D202A（深字）压暗底 → 顶部 KPI 数字与标签**隐形**；
         ② --green / --cyan 被改成朱红 #C22B1E → 业务状态色失真
            （“已完成”绿变朱红、“货好”青变朱红）。
       暗屏一律**不覆盖任何颜色变量**，只保留上面的 --tp-* 语义变量，
       保证大屏 100% 回到发布前的原配色。大屏本身也不用 var(--brand)，
       主色跟随没有意义，反而容易误伤业务状态色。 */
    if (!dark) {
      /* 外壳页与浅色业务页 */
      s += '--bg:' + bg + ';--brand:' + b + ';--brand-d:' + bd + ';--line:' + lnG + ';--txt:' + tx + ';--muted:' + mu + ';--soft:' + sf + ';';
      s += '--blue:' + b + ';--blue-d:' + bd + ';--ac:' + b + ';--cyan:' + ac + ';';
      /* 发货计划系统 / viewer / 扫码等页的专属变量 */
      s += '--bg-2:' + sf + ';--bg-3:' + bg + ';--line-2:' + lnG + ';--txt-2:' + tx + ';--muted-2:' + mu + ';--muted2:' + mu + ';';
      s += '--blue-bg:' + sf + ';--brand-2:' + bd + ';--card:' + cd + ';';
    }
    /* ---------- 外壳（工作台）专用变量 ----------
       设计稿 12 号：顶栏为近白半透明底 #FCFCFD .92 + 深色字 #1D202A，
       胶囊件浅灰底 #F1F2F4，左导航选中态为品牌蓝实心胶囊，
       徽章为浅灰底蓝字（提醒类为浅粉底 #FDF2F2 + 红字 #E98181）。
       其余 12 套主题按各自色板推导，保证切主题时顶栏始终「有字可读」。 */
    var abBg, abTxt, abMut, abPill, abLine, abCard, abFg, shSoft, sbTxt, bdBg, bdFg, bdWBg, bdWFg;
    if (t.id === '12') {
      abBg = 'rgba(252,252,253,.92)'; abTxt = '#1D202A'; abMut = '#666C7D';
      abPill = '#F1F2F4'; abLine = '#FCFCFD'; abCard = '#FCFCFD'; abFg = '#1249FD';
      shSoft = '#F1F2F4'; sbTxt = '#515563';
      bdBg = '#F1F2F4'; bdFg = '#1249FD'; bdWBg = '#FDF2F2'; bdWFg = '#E98181';
    } else {
      /* 其余主题：顶栏用各自页面底色，保留主题辨识度（不再是清一色白） */
      abBg = bg; abTxt = tx; abMut = mu; abPill = sf; abLine = ln; abCard = cd; abFg = b;
      shSoft = sf; sbTxt = tx;
      bdBg = sf; bdFg = b; bdWBg = sf; bdWFg = ac;
    }
    s += '--ab-bg:' + abBg + ';--ab-txt:' + abTxt + ';--ab-mut:' + abMut + ';--ab-pill:' + abPill + ';--ab-line:' + abLine + ';--ab-card:' + abCard + ';--ab-fg:' + abFg + ';';
    s += '--shell-soft:' + shSoft + ';--sb-txt:' + sbTxt + ';--bd-bg:' + bdBg + ';--bd-fg:' + bdFg + ';--bd-wbg:' + bdWBg + ';--bd-wfg:' + bdWFg + ';';
    s += '}';
    /* 外壳页顶栏、按钮、tabs 的轻量跟随（不动尺寸与布局） */
    if (!isShell() && !dark) {
      /* 业务页：旧版大量硬编码主色 #2563eb / #4472c4，用主题主色统一覆盖。
         只覆盖「品牌主色」类元素；绿=完成、红=异常、黄=提醒等业务状态色一律不动。
         ★ 暗屏（isDarkScreen）同样跳过：大屏是暗底高对比，不能被浅色主题的
           !important 覆盖规则改写（如表头底色、按钮底色会变成亮色块）。 */
      s += '.appbar .tab.active{background:' + b + '!important;color:#fff!important;}';
      s += '.appbar .tab{color:' + b + '!important;}';
      /* ★ 2026-12-23 修正：协作总览（设计稿 12 号）的主按钮是 class="wb-btn primary"，
         它用 --tp-brand/--tp-brand-d/--tp-accent 三个变量画「垂直渐变 + 朱红挤出边」的 3D 立体胶囊。
         这条 button.primary{background:...!important} 会把渐变拍平成纯色块（实测 bgImage=none），
         3D 效果全丢。协作总览本来就在用语义变量、主题色天然跟随，无需再被 !important 覆盖 →
         用 :not(.wb-btn) 排除。旧页面（viewer/发货计划/物料库/皮肤/账号）的 .btn-primary 照旧覆盖。 */
      /* ★ 2026-12-28e：主按钮底部挤出带统一青色（协作总览保留朱红设计稿） */
      s += '.btn-primary:not(.wb-btn),button.primary:not(.wb-btn){background:linear-gradient(180deg,' + b + ' 0%,' + b + ' 62%,' + bd + ' 84%,' + edgeVar() + ' 100%)!important;border-color:' + b + '!important;color:#fff!important;}';
      s += '.btn-primary:not(.wb-btn):hover,button.primary:not(.wb-btn):hover{background:linear-gradient(180deg,' + b + ' 0%,' + b + ' 58%,' + bd + ' 82%,' + edgeVar() + ' 100%)!important;border-color:' + bd + '!important;}';
      s += '.btn-ghost{color:' + b + '!important;border-color:' + b + '!important;}';
      s += '.tbl thead th,table.wtbl thead th{background:' + b + '!important;}';
      s += '.card h2::before{background:' + b + '!important;}';
      s += '.ac-item.active,.ac-item:hover{border-left-color:' + b + '!important;}';
      s += '.ac-code,.kpi-icon.blue{color:' + b + '!important;}';
      s += 'input:focus,textarea:focus,select:focus{border-color:' + b + '!important;}';
      s += '.row-check,#checkAll{accent-color:' + b + '!important;}';
    }
    if (isShell()) {
      /* ★ 2026-12-22 设计稿对齐：顶栏底色/文字色一律走 --ab-* 变量。
         旧写法 .appbar{background:cd} 会把顶栏刷成卡片白，而顶栏文字写死 #fff
         → 生产环境出现「白底白字、整条顶栏隐形」。现在改为按主题下发变量。 */
      s += '.appbar{background:var(--ab-bg,' + abBg + ');border-bottom-color:var(--ab-line,' + abLine + ');}';
      s += '.tab{background:' + shSoft + ';color:' + b + ';}.tab:hover{background:' + shSoft + ';filter:brightness(.96);}';
      s += '.tab.active{background:' + b + ';color:#fff;box-shadow:0 4px 12px ' + b + '40;}';
      s += '.btn-primary{background:' + b + ';border-color:' + b + ';color:#fff;}.btn-primary:hover{background:' + bd + ';}';
      s += '.bpanel{background:' + cd + ';border-color:' + lnG + ';}.bbtn{color:' + b + ';}';
      s += '.bbtn:hover{background:' + shSoft + ';}';
      s += '.skel{background:' + cd + ';}';
    }
    /* ★ 2026-12-28e 全站 3D 按钮「底色」统一青色 #1AD2D5（--tp-3d）：
       协作总览保留设计稿朱红 #C22B1E 不变；暗屏页不套；--tp-accent 点缀色不动。 */
    if (!isDarkScreen()) {
      var _btn = 'button:not(.wb-btn):not(.tp-btn):not(.tp-x):not(.tp-card):not(.tp-reset):not(.fold-btn),.btn:not(.wb-btn),.bbtn:not(.wb-btn),.tab:not(.wb-btn)';
      var _edge = edgeVar();
      var _glow = isOverview() ? 'rgba(194,43,30,.26)' : 'rgba(26,210,213,.26)';
      s += _btn + '{border-radius:11px!important;box-shadow:0 3px 0 ' + _edge + ',0 6px 12px rgba(15,23,42,.13);transition:transform .12s,box-shadow .12s,background-color .15s;}';
      s += _btn + ':hover{transform:translateY(-1px);box-shadow:0 4px 0 ' + _edge + ',0 8px 14px rgba(15,23,42,.16);}';
      s += _btn + ':active{transform:translateY(2px);box-shadow:0 1px 0 ' + _edge + ',0 2px 4px rgba(15,23,42,.12);}';
      s += '.btn-primary:not(.wb-btn),button.primary:not(.wb-btn){box-shadow:0 3px 0 ' + _edge + ',0 6px 12px ' + _glow + '!important;}';
      s += '.copy-code,.del-x,.ins-x{border-radius:6px!important;box-shadow:0 2px 0 ' + _edge + ',0 3px 6px rgba(15,23,42,.14);}';
      s += 'h1,h2,h3,h4,.doc-head .t,.card h2,.card .hd,.wb-card .hd,.topbar .title,.appbar .brand,.tbl thead th{font-weight:800!important;}';
    }
    return s;
  }

  function apply(id, silent) {
    var t = byId(id) || byId(DEFAULT_ID);
    current = t.id;
    var css = varsCss(t);
    var el = document.getElementById(STYLE_ID);
    if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.appendChild(el); }
    el.textContent = css;
    if (!silent) lsSet(KEY, t.id);
    syncPanel();
    return t.id;
  }

  function reset() { try { localStorage.removeItem(KEY); } catch (e) {} return apply(DEFAULT_ID, true); }

  /* ---------- 外壳页「🎨 主题」入口与色卡弹层 ---------- */
  function cssOnce() {
    if (document.getElementById('tp-ui-css')) return;
    var st = document.createElement('style');
    st.id = 'tp-ui-css';
    st.textContent =
      '.tp-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ab-line,#FCFCFD);border-radius:12px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;background:var(--ab-card,#FCFCFD);color:var(--ab-fg,#1249FD);white-space:nowrap;flex:0 0 auto;transition:.16s;box-shadow:0 3px 0 ' + edgeVar() + ',0 7px 10px rgba(71,75,87,.16);}' +
      '.tp-btn:hover{filter:brightness(.97);}' +
      '.tp-btn .wbi{display:block;}' +
      /* 非顶栏页（子页单独打开时）沿用浅色样式 —— 注意：注释行末尾不能带 "+"，
         否则会变成 "+ +" 被 JS 当成一元加号，字符串转成 NaN，污染后面整条 CSS 规则。 */
      'body:not(.wb-shell) .tp-btn{border-color:var(--line);background:var(--soft);color:var(--brand);box-shadow:none;}' +
      /* ★ 2026-12-22 工作台框架：顶栏改横向单行且 overflow:hidden，
         面板若用 absolute 会被裁掉 → 改 fixed，挂在视口右上。 */
      '.tp-panel{display:none;position:fixed;right:16px;top:60px;width:min(720px,calc(100vw - 32px));max-height:calc(100vh - 84px);overflow:auto;background:var(--card,#fff);border:1px solid var(--line);border-radius:14px;box-shadow:0 16px 42px rgba(15,23,42,.2);padding:16px 18px;z-index:600;}' +
      '.tp-panel.show{display:block;}' +
      '.tp-hd{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px;}' +
      '.tp-hd h3{margin:0;font-size:16px;font-weight:800;color:var(--txt);}' +
      '.tp-hd .tp-x{border:none;background:transparent;font-size:18px;color:var(--muted);cursor:pointer;padding:2px 6px;}' +
      '.tp-sub{font-size:12px;color:var(--muted);margin-bottom:12px;}' +
      '.tp-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;}' +
      '@media(max-width:640px){.tp-grid{grid-template-columns:repeat(2,1fr);}}' +
      '.tp-card{display:block;text-align:left;border:1.5px solid var(--line);border-radius:10px;padding:8px;background:var(--card,#fff);cursor:pointer;transition:.15s;}' +
      '.tp-card:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(15,23,42,.1);}' +
      '.tp-card.on{border-color:var(--brand);box-shadow:0 0 0 2px var(--soft);}' +
      '.tp-band{height:36px;border-radius:7px;display:flex;overflow:hidden;margin-bottom:7px;}' +
      '.tp-band i:first-child{width:26%;}.tp-band i:nth-child(2){flex:1;}.tp-band i:nth-child(3){width:18%;}' +
      '.tp-nm{font-size:12.5px;font-weight:700;color:var(--txt);line-height:1.3;}' +
      '.tp-ds{font-size:11px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.tp-tag{display:inline-block;margin-top:5px;padding:1px 6px;border-radius:999px;font-size:10px;font-weight:700;background:var(--soft);color:var(--brand);}' +
      '.tp-card.on .tp-tag{background:var(--brand);color:#fff;}' +
      '.tp-ft{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;padding-top:10px;border-top:1px dashed var(--line);font-size:11.5px;color:var(--muted);}' +
      '.tp-reset{border:1px solid var(--line);background:transparent;color:var(--brand);border-radius:7px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer;}';
    document.head.appendChild(st);
  }

  var panelEl = null;
  function syncPanel() {
    if (!panelEl) return;
    var cards = panelEl.querySelectorAll('.tp-card');
    for (var i = 0; i < cards.length; i++) {
      var on = cards[i].getAttribute('data-id') === current;
      cards[i].className = on ? 'tp-card on' : 'tp-card';
      var tag = cards[i].querySelector('.tp-tag');
      if (tag) tag.textContent = on ? '当前使用' : '点击切换';
    }
  }

  function buildPanel() {
    if (panelEl) return panelEl;
    cssOnce();
    var bar = document.querySelector('.appbar');
    if (!bar) return null;
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'tp-btn'; btn.id = 'tpThemeBtn';
    /* 设计稿：主题按钮 = 3D 调色盘图标 + 「主题」二字（不是 emoji） */
    var ico = '';
    try { if (window.WBIcons && window.WBIcons.palette) ico = window.WBIcons.palette(18); } catch (e) {}
    btn.innerHTML = ico + '<span>主题</span>';
    btn.title = '切换配色主题（默认 12 克莱因极简）';
    btn.onclick = function () { panelEl.classList.toggle('show'); };
    /* 设计稿顺序：主题按钮在「搜索框」左侧、铃铛右边 —— 优先插到 .topsearch 前面 */
    var host = document.querySelector('.topsearch') || document.getElementById('bellBtn');
    if (host && host.parentNode) host.parentNode.insertBefore(btn, host);
    else bar.appendChild(btn);

    panelEl = document.createElement('div');
    panelEl.className = 'tp-panel'; panelEl.id = 'tpThemePanel';
    var h = '<div class="tp-hd"><h3>配色主题库</h3><button type="button" class="tp-x" id="tpClose" title="关闭">×</button></div>';
    h += '<div class="tp-sub">默认 12 克莱因极简 · 其余 12 套备用，点选任意主题即刻切换，只改颜色，不影响数据与布局。</div><div class="tp-grid">';
    for (var i = 0; i < THEMES.length; i++) {
      var t = THEMES[i], p = t.light;
      h += '<button type="button" class="tp-card" data-id="' + t.id + '">';
      h += '<div class="tp-band"><i style="background:' + p.brand + '"></i><i style="background:' + p.bg + '"></i><i style="background:' + p.accent + '"></i></div>';
      h += '<div class="tp-nm">' + t.id + ' · ' + esc(t.name) + '</div>';
      h += '<div class="tp-ds">' + esc(t.desc) + '</div>';
      h += '<span class="tp-tag">点击切换</span></button>';
    }
    h += '</div><div class="tp-ft"><span>深色主题在业务页自动使用同色系浅底；大屏与仪表盘始终保持暗底高对比，不随主题改色。</span><button type="button" class="tp-reset" id="tpReset">恢复默认 12 号</button></div>';
    panelEl.innerHTML = h;
    /* 面板挂到 body：appbar 有 overflow:hidden，挂进去会被裁掉 */
    document.body.appendChild(panelEl);
    document.getElementById('tpClose').onclick = function () { panelEl.classList.remove('show'); };
    document.getElementById('tpReset').onclick = function () { reset(); };
    var cards = panelEl.querySelectorAll('.tp-card');
    for (var j = 0; j < cards.length; j++) {
      (function (c) { c.onclick = function () { apply(c.getAttribute('data-id')); }; })(cards[j]);
    }
    document.addEventListener('click', function (e) {
      if (!panelEl.classList.contains('show')) return;
      if (panelEl.contains(e.target) || (e.target && e.target.id === 'tpThemeBtn')) return;
      panelEl.classList.remove('show');
    });
    syncPanel();
    return panelEl;
  }

  /* ---------- 启动 ---------- */
  var saved = lsGet(KEY);
  if (saved && byId(saved)) current = saved;
  apply(current, true);
  if (isShell()) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildPanel);
    else buildPanel();
  }
  window.addEventListener('storage', function (e) {
    if (e && e.key === KEY && byId(e.newValue)) apply(e.newValue, true);
  });

  window.ThemePalette = {
    version: VER,
    themes: THEMES,
    current: function () { return current; },
    apply: apply,
    reset: reset,
    openPanel: function () { if (panelEl) panelEl.classList.add('show'); },
    isDarkScreen: isDarkScreen,
    isShell: isShell
  };
})();
