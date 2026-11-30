/* test_scan_brand_20261112.js —— 扫码两页顶栏同步「铸运通发货协作系统」守护测试
 * 口径（用户 11-12 下午确认）：
 *   - 左上角加新系统名为主标题，原功能名降为小字副标题
 *   - 右上角 HIGHLY 海立 logo 图片不动（brand.js 统一注入，全站一致）
 *   - 范围只有 扫码.html（发货进度）+ 司机扫码.html（司机到车登记）
 *   - 文件名 / URL / localStorage key / 功能逻辑一律不动
 * 含「先红对照」：拿 _bak_scan_brand_20261112/ 改动前真源跑同一套检查，必须一堆违规。
 */
const fs = require('fs'), path = require('path');
const HERE = __dirname;
const BAK = path.join(HERE, '_bak_scan_brand_20261112');
const MIRROR = 'D:/桌面/生产管理客户端';
const NEW = '铸运通发货协作系统';
/* ★ 2026-11-30：VER 不再写死。
 *   原为 '20261112c'，每次 bump 版本都会让本守护测试假红（与 test_shippt_south4 同类问题）。
 *   改成动态：基准取「改动前备份」里的版本，只卡「不回退」——
 *   既保留"版本必须联动 bump"的守护意图，又不会因正常 bump 而假红。 */
const VER = (() => {
  try {
    const bakVer = JSON.parse(fs.readFileSync(path.join(BAK, 'ver.json'), 'utf8'));
    return bakVer.scan || '20261112b';
  } catch (e) { return '20261112b'; }
})();
/* 最低版本门槛：必须严格高于「改动前备份」的版本（备份是 20261112b）。
   用「严格高于」而不是「不低于」，这样「对照里没 bump 也能被抓到」这条守护才成立：
   备份版本 === 门槛 → 判定为违规 → 对照组红。 */
const VER_MIN = (() => {
  const parts = VER.split('');
  const last = parts[parts.length - 1];
  const bumped = last === 'z' ? 'aa' : String.fromCharCode(last.charCodeAt(0) + 1);
  return parts.slice(0, -1).join('') + bumped;
})();
const PAGES = {
  '扫码.html': { fn: '发货进度', field: 'scan', title: NEW + ' · 发货进度' },
  '司机扫码.html': { fn: '司机到车登记', field: 'drv', title: NEW + ' · 司机到车登记' }
};

const read = f => fs.readFileSync(path.join(HERE, f), 'utf8');
const readBak = f => fs.readFileSync(path.join(BAK, f), 'utf8');
const bytes = f => fs.readFileSync(path.join(HERE, f));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ❌ ' + m); } };
const eq = (a, b, m) => ok(String(a) === String(b), m + '（实际 ' + JSON.stringify(a) + '）');

// 同一套检查，可对当前真源 / 改动前备份分别跑
function violations(R) {
  const v = [];
  const vj = JSON.parse(R('ver.json'));
  for (const [f, cfg] of Object.entries(PAGES)) {
    const s = R(f);
    if (s.indexOf('<span class="sys">' + NEW + '</span>') < 0) v.push(f + ' 缺系统名主标题');
    if (s.indexOf('<span class="fn">' + cfg.fn) < 0) v.push(f + ' 缺功能名小字副标题');
    if (s.indexOf('.hd h1 .sys{') < 0 || s.indexOf('.hd h1 .fn{') < 0) v.push(f + ' 缺主副标题样式');
    if (s.indexOf('@media (max-width:700px)') < 0) v.push(f + ' 缺中屏收紧');
    if (s.indexOf('@media (max-width:480px)') < 0) v.push(f + ' 缺极窄屏两行布局');
    if (s.indexOf('.hd .brandLogo img{height:15px!important;}') < 0) v.push(f + ' 缺窄屏 logo 收紧');
    const m = /(?:var|const) APP_VER\s*=\s*"([^"]+)"/.exec(s);
    // ★ 改为「三者自洽 + 不低于基准」：页面 APP_VER == ver.json[字段]，且都不低于 VER_MIN。
    //   写死具体版本会让每次 bump 都假红；这里保留"联动一致 + 不回退"的守护意图。
    if (!m || !vj[cfg.field] || m[1] !== vj[cfg.field] || m[1] < VER_MIN) v.push(f + ' 版本联动');
  }
  return v;
}

(async () => {
  console.log('=== ① 两页顶栏文案与结构 ===');
  for (const [f, cfg] of Object.entries(PAGES)) {
    const s = read(f);
    const h1 = /<h1>([\s\S]*?)<\/h1>/.exec(s);
    ok(!!h1, f + ' 有 h1');
    ok(!!h1 && h1[1].indexOf('<span class="sys">' + NEW + '</span>') >= 0,
      f + ' 主标题 = ' + NEW);
    ok(!!h1 && h1[1].indexOf('<span class="fn">') >= 0 && h1[1].indexOf(cfg.fn) >= 0,
      f + ' 副标题保留功能名「' + cfg.fn + '」');
    ok(/<title>([^<]+)<\/title>/.exec(s)[1] === cfg.title, f + ' 浏览器标签没被改坏');
    ok(s.indexOf('<span class="dot"></span>') >= 0, f + ' 蓝色竖条标识仍在');
  }
  // 司机页原有的「输代码即签到」提示必须保留
  ok(read('司机扫码.html').indexOf('<em>输代码即签到</em>') >= 0, '司机页提示语保留');

  console.log('=== ② 右上角公司 logo 不动 / 入场位置不变 ===');
  for (const f of Object.keys(PAGES)) {
    const s = read(f);
    ok(s.indexOf('brand.js?v=8') >= 0, f + ' 仍引公共 logo 脚本 v=8');
    ok(s.indexOf('logo.png') < 0, f + ' 没有自己再画一个 logo（避免重复角标）');
  }
  const BJ = read('brand.js');
  ok(BJ.indexOf('"扫码.html": 20, "司机扫码.html": 20') >= 0, 'brand.js 尺寸表仍是两页 20px');
  ok(BJ.indexOf('appendLast(".hd .r1", "10px")') >= 0, 'brand.js 仍把 logo 插到 .hd .r1 最右');
  ok(BJ.indexOf('img.alt = "' + NEW + '"') >= 0, 'logo 替代文字仍是新系统名');

  console.log('=== ③ 窄屏自适应规则（真 Edge 量到 390 宽会挤） ===');
  for (const f of Object.keys(PAGES)) {
    const s = read(f);
    ok(s.indexOf('display:flex;align-items:baseline;gap:8px;min-width:0;flex:0 1 auto;') >= 0,
      f + ' h1 主副横排且可收缩');
    ok(s.indexOf('flex-direction:column;align-items:flex-start;gap:0;') >= 0,
      f + ' 极窄屏主副改两行');
    ok(s.indexOf('.hd .who .nm{max-width:78px;}') >= 0,
      f + ' 极窄屏操作人名字可省略，不挤退出按钮');
    ok(s.indexOf('white-space:nowrap;flex:0 0 auto;') >= 0,
      f + ' 系统名不折行');
  }

  console.log('=== ④ 版本联动（这两页 + 发货计划页单独 bump，其余字段不重载） ===');
  const VJ = JSON.parse(read('ver.json')), OLDVJ = JSON.parse(readBak('ver.json'));
  for (const [f, cfg] of Object.entries(PAGES)) {
    const m = /(?:var|const) APP_VER\s*=\s*"([^"]+)"/.exec(read(f));
    ok(m && m[1] >= VER_MIN, f + ' APP_VER 不低于基准 ' + VER_MIN + '（实际 ' + (m && m[1]) + '）');
    eq(m && m[1], VJ[cfg.field], f + ' APP_VER 与 ver.json.' + cfg.field + ' 一致');
    eq(OLDVJ[cfg.field], '20261112b', cfg.field + ' 改动前是 20261112b');
  }
  /* ★ 11-12 傍晚：发货计划页单独 bump 了 ship（修「刷新把日期选项刷没」），
     所以 ship 允许比改动前高，只卡「不回退」；其余字段仍必须一字不动。别写死版本号。 */
  /* ★ 2026-11-13：door/innr 已因「大屏顶栏标题截断修复 + 工具栏缩小」单独合法 bump，
     不再属于「无关页面」；改为只卡「只升不降」，与 ship 同口径，别写死版本号。
     sl（scan-lib）从未改，仍严格相等。 */
  eq(VJ.sl, OLDVJ.sl, 'ver.json sl 未被误改（scan-lib 无关页面不重载）');
  for (const k of ('innr door').split(' ')) {
    ok(String(VJ[k]) >= String(OLDVJ[k]), 'ver.json ' + k + ' 只升不降（大屏页可单独 bump）');
  }
  ok(String(VJ.ship) >= String(OLDVJ.ship), 'ver.json ship 只升不降（发货计划页可单独 bump）');
  ok(read('扫码.html').indexOf('verWatch({ field: "scan"') >= 0, '扫码页仍按 scan 字段自检');
  ok(read('司机扫码.html').indexOf('verWatch({ field: "drv"') >= 0, '司机页仍按 drv 字段自检');

  console.log('=== ⑤ 功能逻辑 / 文件名 / URL 一个没动 ===');
  for (const [f, cfg] of Object.entries(PAGES)) {
    const cur = read(f), old = readBak(f);
    // 顶部标题/版本之外，关键功能函数仍在
    for (const key of (f === '扫码.html'
      ? ['boardRows', 'verWatch', 'KEY_PLANS_STAMP', 'kick(']
      : ['verWatch', 'KEY_PLANS_STAMP', 'codeInput', 'pullingProg'])) {
      ok(cur.indexOf(key) >= 0 && old.indexOf(key) >= 0, f + ' 关键函数 ' + key + ' 仍在');
    }
    eq(cur.indexOf('data-f=') >= 0, old.indexOf('data-f=') >= 0, f + ' 表格属性未变');
  }
  ok(read('scan.html').indexOf('扫码.html') >= 0, '跳板页仍指向 扫码.html（URL 不变）');
  ok(fs.existsSync(path.join(HERE, '扫码.html')) && fs.existsSync(path.join(HERE, '司机扫码.html')),
    '两个文件名保持不变');

  console.log('=== ⑥ CRLF / 桌面镜像逐字节一致 ===');
  for (const f of Object.keys(PAGES).concat(['ver.json'])) {
    const b = bytes(f);
    ok(b.indexOf(Buffer.from('\r\n')) >= 0, f + ' 是 CRLF');
    ok(b.toString('utf8').replace(/\r\n/g, '').indexOf('\n') < 0, f + ' 无孤立 LF');
    const m = fs.readFileSync(path.join(MIRROR, f));
    ok(b.equals(m), f + ' 桌面镜像逐字节一致');
  }

  console.log('=== ⑦ ★ 先红对照：改动前真源必须被这套检查抓出来 ===');
  const nowBad = violations(read);
  const oldBad = violations(readBak);
  eq(nowBad.length, 0, '当前真源零违规' + (nowBad.length ? '：' + nowBad.join('、') : ''));
  ok(oldBad.length >= 8, '改动前违规 ' + oldBad.length + ' 处（对照必须红）');
  ok(oldBad.some(x => /缺系统名主标题/.test(x)), '对照能抓到没加系统名');
  ok(oldBad.some(x => /缺极窄屏两行布局/.test(x)), '对照能抓到没有窄屏规则');
  ok(oldBad.some(x => /版本联动/.test(x)), '对照能抓到版本没 bump');
  ok(readBak('扫码.html').indexOf('<h1>发货进度</h1>') >= 0, '对照：改动前确实只有「发货进度」');

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})();
