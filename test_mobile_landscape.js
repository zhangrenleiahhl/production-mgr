// 守护：大屏「📱 手机横屏」模式 + 数据页不再被插画/徽章挡字（2026-11-08）
// 用法：node test_mobile_landscape.js
const fs = require('fs'), path = require('path');
const DIR = __dirname;
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? (pass++, console.log('  ✅ ' + m)) : (fail++, console.log('  ❌ ' + m + (x ? '  → ' + x : ''))); };
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');

console.log('【① 两块大屏：手机横屏入口与紧凑排版】');
for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const h = read(f);
  ok(h.indexOf('id="mbBtn"') >= 0, f + ' 顶栏有「📱 手机横屏」按钮');
  ok(h.indexOf('function mbAuto()') >= 0 && h.indexOf('function applyMb(on, save)') >= 0,
     f + ' 有自动识别与模式切换函数');
  ok(h.indexOf('q === "1"') >= 0 && h.indexOf('q === "0"') >= 0,
     f + ' 网址 ?mb=1 / ?mb=0 可强制开关');
  ok(h.indexOf('Math.min(window.innerWidth, window.innerHeight) <= 480') >= 0,
     f + ' 手机短边 ≤480px 自动进入（竖屏也识别，好弹旋转提示）');
  ok(h.indexOf('localStorage.setItem(MB_KEY') >= 0 && h.indexOf('MB_KEY = "dash_mobile_land_v1"') >= 0,
     f + ' 手动选择写进本机记忆');
  ok(h.indexOf('window.addEventListener("orientationchange"') >= 0,
     f + ' 旋转手机时重新判定');
  ok(h.indexOf('body.mb .wrap{padding:3px 6px 2px;}') >= 0 &&
     h.indexOf('body.mb .hud{padding:1px 5px;margin-bottom:2px;') >= 0,
     f + ' 手机档压紧 wrap 与顶栏');
  ok(h.indexOf('body.mb .ft{display:none;}') >= 0, f + ' 手机档隐藏页脚图例省高度');
  ok(h.indexOf('body.mb thead th{font-size:9px;') >= 0 &&
     h.indexOf('body.mb tbody td{padding:2px 5px;}') >= 0,
     f + ' 手机档表头与单元格收紧');
  ok(h.indexOf('body.mb .popcard .ctbl{font-size:15px;') >= 0,
     f + ' 工序变动弹窗同步缩小，不撑爆手机屏');
  ok(h.indexOf('Math.max(10, Math.min(14') >= 0 && h.indexOf(')) * z0;') >= 0,
     f + ' fitRows 手机档字号 10~14px × 缩放倍数（不再按大屏放大到 26px）');
  ok(h.indexOf('id="mbRotate"') >= 0 && h.indexOf('@media (orientation:portrait) and (max-width:900px)') >= 0,
     f + ' 竖屏拿手机时提示旋转');
  const av = h.match(/const APP_VER = "([^"]+)";/);
  ok(!!av && av[1] >= '20261108a',
     f + ' APP_VER ≥ 基线 20261108a（改版只许前进，不写死版本）', av ? av[1] : '?');
  ok(h.indexOf('festival-skin.js?v=20261106a&h=') >= 0,
     f + ' 节日皮肤引用仍带内容哈希（不写死）');
}

console.log('\n【② ver.json 版本联动】');
const v = JSON.parse(read('ver.json'));
ok(v.door >= '20261108a' && v.innr >= '20261108a',
   'door / innr ≥ 基线（门口屏离线期间版本可落后内部屏，不写死版本）',
   JSON.stringify([v.door, v.innr]));

console.log('\n【③ 数据页不再被插画与徽章挡字】');
const SK = read('festival-skin.js');
ok(SK.indexOf("var KEY_BG_ON = 'festival_skin_bg_on_v1'") >= 0 &&
   SK.indexOf("function bgVisible() { return lsGet(KEY_BG) !== '1'; }") >= 0,
   '★★ 2026-11-17 插画背景默认全屏开启：只有显式隐藏才关');
ok(SK.indexOf("'.fs-badge .fs-txt,.fs-badge .fs-x{display:none;}'") >= 0 &&
   SK.indexOf("'  width:30px;height:30px;padding:0;overflow:hidden;border-radius:50%;") >= 0,
   '★★ 右下角节日徽章默认收成 30px 小圆章，不再压最后几行数据');
ok(SK.indexOf("bgB.className = panelOpen ? 'fs-badge on' : 'fs-badge';") >= 0,
   '点开面板才展开完整胶囊，关闭面板自动收回');
ok(SK.indexOf('mask-image:linear-gradient(180deg,transparent 0%,transparent 66%') >= 0 &&
   SK.indexOf('mask-image:none!important;') >= 0,
   '旧渐入声明保留作降级，新增 !important 覆盖实现全屏铺开');
const ADM = read('皮肤管理.html');
ok(ADM.indexOf('🖼 插画背景：') >= 0, '管理页保留插画背景开关按钮');
ok(ADM.indexOf('全屏') >= 0, '管理页说明写清「全屏铺开、默认开启」');

console.log('\n【统计】通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
