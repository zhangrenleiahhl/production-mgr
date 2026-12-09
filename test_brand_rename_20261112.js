/* test_brand_rename_20261112.js —— 全站改名「铸运通发货协作系统」守护测试
 * 口径：只改显示文案 + 注释/文档；文件名、URL、localStorage key 一律不动。
 * 含「先红对照」：拿 _bak_brand_20261112/ 改动前的真源跑同一套检查，必须一堆违规。
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const HERE = __dirname;
const BAK = path.join(HERE, '_bak_brand_20261112');
const NEW = '铸运通发货协作系统', SHORT = '铸运通协作';
// ★ 别写死 APP_VER：11-12 下午扫码两页单独 bump 到 20261112c，只卡「不低于改名基线」
const VER_MIN = '20261112b';
const read = f => fs.readFileSync(path.join(HERE, f), 'utf8');
const readBak = f => fs.readFileSync(path.join(BAK, f), 'utf8');
const bytes = f => fs.readFileSync(path.join(HERE, f));
// ★ 对照必须用「当前」皮肤文件的哈希，不能拿备份自己的哈希算（否则旧文件自己跟自己比＝假绿）
const CUR_HASH = crypto.createHash('sha256').update(bytes('festival-skin.js')).digest('hex').slice(0, 8);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.log('  ❌ ' + m); } };
const eq = (a, b, m) => ok(String(a) === String(b), m + '（实际 ' + JSON.stringify(a) + '）');

const TITLES = {
  'index.html': NEW,
  'login.html': NEW + ' · 登录',
  '生产管理客户端.html': NEW,
  '发货计划系统.html': NEW,
  'scan.html': NEW + ' · 发货进度',
  'viewer.html': NEW + ' · 发货计划查看（发货员端）',
  '仪表盘.html': NEW + ' · 智能指挥中心',
  '司机扫码.html': NEW + ' · 司机到车登记',
  '扫码.html': NEW + ' · 发货进度',
  '数据急救.html': NEW + ' · 数据急救工具',
  '数据透析.html': NEW + ' · 数据透析',
  '物料数据库.html': NEW + ' · 物料主数据库',
  '物流大屏.html': NEW + ' · 物流进度大屏（内部看板）',
  '物流门口大屏.html': NEW + ' · 物流进度大屏（门口 · 保密）',
  '生成内部口令.html': NEW + ' · 生成内部口令',
  '皮肤管理.html': NEW + ' · 节日皮肤管理',
  '诊断-电视.html': NEW + ' · 电视浏览器诊断',
  '账号管理.html': NEW + ' · 账号管理'
};
const LOGO_PAGES = ['index.html', '生产管理客户端.html', '发货计划系统.html'];
const PWA_PAGES = ['viewer.html', '发货计划系统.html', '司机扫码.html',
  '扫码.html', '物料数据库.html', '账号管理.html'];
const VER_MAP = {
  '发货计划系统.html': 'ship', '扫码.html': 'scan', '司机扫码.html': 'drv',
  '物流大屏.html': 'innr', '物流门口大屏.html': 'door'
};

// 同一套「显示文案」检查，可对当前真源 / 改动前备份分别跑
function violations(R) {
  const v = [];
  for (const f of Object.keys(TITLES)) {
    const m = /<title>(.*?)<\/title>/.exec(R(f));
    if (!m || m[1] !== TITLES[f]) v.push(f + ' 主 title');
  }
  for (const f of LOGO_PAGES) {
    if (R(f).indexOf('<span class="dot"></span>' + NEW) < 0) v.push(f + ' 顶栏 logo');
  }
  if (R('login.html').indexOf('海立铸运通') >= 0) v.push('login 旧品牌');
  if (R('login.html').indexOf('发货管理平台') >= 0) v.push('login 旧副标题');
  if (R('login.html').indexOf('<div class="t1">' + NEW + '</div>') < 0) v.push('login 主标题');
  const mj = JSON.parse(R('manifest.json'));
  if (mj.name !== NEW) v.push('manifest name');
  if (mj.short_name !== SHORT) v.push('manifest short_name');
  for (const f of PWA_PAGES) {
    if (R(f).indexOf('content="' + SHORT + '"') < 0) v.push(f + ' 主屏名称');
  }
  if (R('festival-skin.js').indexOf("ctx.fillText('" + NEW + " · ' + p.t.n") < 0) v.push('导出 PNG 落款');
  if (R('brand.js').indexOf('img.alt = "' + NEW + '"') < 0) v.push('brand.js logo alt');
  const H = CUR_HASH;
  for (const f of Object.keys(TITLES)) {
    if (f === 'scan.html') continue;              // 纯跳板页不引 festival-skin.js
    if (R(f).indexOf('&h=' + H) < 0) v.push(f + ' 皮肤 hash');
  }
  const vj = JSON.parse(R('ver.json'));
  for (const [f, key] of Object.entries(VER_MAP)) {
    const m = /(?:var|const) APP_VER\s*=\s*"([^"]+)"/.exec(R(f));
    if (!m || m[1] !== vj[key] || m[1] < VER_MIN) v.push(f + ' 版本联动');
  }
  return v;
}

(async () => {
  console.log('=== ① 19 个页面浏览器标签统一带新系统名 ===');
  for (const [f, t] of Object.entries(TITLES)) {
    const m = /<title>(.*?)<\/title>/.exec(read(f));
    eq(m && m[1], t, f + ' 主 <title>');
  }
  ok(read('index.html').indexOf('<title>' + NEW + '</title>') >= 0, '首页标签就是系统名本身');
  ok(read('发货计划系统.html').indexOf('<title>' + NEW + '</title>') >= 0, '主表标签就是系统名本身');

  console.log('=== ② 顶栏 / 登录页 / PWA 可见文案 ===');
  for (const f of LOGO_PAGES) {
    ok(read(f).indexOf('<span class="dot"></span>' + NEW) >= 0, f + ' 顶栏 logo 文案');
  }
  const LG = read('login.html');
  ok(LG.indexOf('alt="' + NEW + '"') >= 0, '登录页 logo alt');
  ok(LG.indexOf('<div class="t1">' + NEW + '</div>') >= 0, '登录页主标题');
  ok(LG.indexOf('发货协作 · 账号登录') >= 0, '登录页副标题');
  ok(LG.indexOf('海立铸运通') < 0 && LG.indexOf('发货管理平台') < 0, '登录页无旧品牌残留');
  const MJ = JSON.parse(read('manifest.json'));
  eq(MJ.name, NEW, 'PWA 安装名');
  eq(MJ.short_name, SHORT, 'PWA 主屏短名');
  ok(MJ.description.indexOf('发货协作') >= 0, 'PWA 描述同步');
  eq(MJ.start_url, './发货计划系统.html', '★ 文件名/入口 URL 保持不变');
  for (const f of PWA_PAGES) {
    ok(read(f).indexOf('content="' + SHORT + '"') >= 0, f + ' 主屏名称');
  }

  console.log('=== ③ 导出 PNG 落款 + 18 页皮肤 hash 联动 ===');
  const FS = read('festival-skin.js');
  ok(FS.indexOf("ctx.fillText('" + NEW + " · ' + p.t.n") >= 0, '导出 PNG 右下落款用新系统名');
  ok(FS.indexOf('海立铸运通') < 0, '皮肤脚本无旧品牌');
  const H = crypto.createHash('sha256').update(bytes('festival-skin.js')).digest('hex').slice(0, 8);
  let hashPages = 0;
  for (const f of Object.keys(TITLES)) {
    if (f === 'scan.html') continue;
    const s = read(f);
    ok(s.indexOf('festival-skin.js?v=') >= 0 && s.indexOf('&h=' + H) >= 0,
      f + ' 皮肤引用带最新 &h=' + H);
    if (s.indexOf('&h=' + H) >= 0) hashPages++;
  }
  eq(hashPages, Object.keys(TITLES).filter(f => f !== 'scan.html').length, '★ 现存页面 hash 全部同步（已删订单管理页）');

  console.log('=== ④ 版本联动（旧页面 5 分钟内自动重载） ===');
  const VJ = JSON.parse(read('ver.json'));
  for (const [f, key] of Object.entries(VER_MAP)) {
    const m = /(?:var|const) APP_VER\s*=\s*"([^"]+)"/.exec(read(f));
    eq(m && m[1], VJ[key], f + ' APP_VER 与 ver.json 对应字段一致');
    ok(m && m[1] >= VER_MIN, f + ' 版本不低于改名基线 ' + VER_MIN);
  }

  console.log('=== ⑤ 文件名 / URL / 链接一个没动 ===');
  ok(read('index.html').indexOf('data-page="发货计划系统.html"') >= 0, '首页 tab 仍指向原文件名');
  ok(read('发货计划系统.html').indexOf('href="index.html"') >= 0, '主表 logo 仍链回 index.html');
  for (const f of Object.keys(TITLES)) ok(fs.existsSync(path.join(HERE, f)), f + ' 文件仍在');

  console.log('=== ⑥ 注释 / 说明文档旧品牌清理 ===');
  ok(read('design-tokens.css').indexOf(NEW + ' · production-mgr') >= 0, 'design-tokens 注释');
  ok(read('auth.js').indexOf(NEW + ' · 统一账号登录') >= 0, 'auth.js 注释');
  ok(read('sw.js').indexOf('// ' + NEW + ' PWA') >= 0, 'sw.js 注释');
  const BJ = read('brand.js');
  ok(BJ.indexOf('img.alt = "' + NEW + '"') >= 0, 'brand.js logo 替代文字用新系统名（图片本身不变）');
  ok(BJ.slice(0, BJ.indexOf('*/')).indexOf('海立') < 0, 'brand.js 文件头注释去掉旧品牌');
  ok(read('15人建账号清单.md').indexOf('# ' + NEW) >= 0, '账号清单文档标题');
  ok(read('账号登录与APP部署说明.md').indexOf('# ' + NEW) >= 0, 'APP 部署说明标题');
  ok(read('账号登录与APP部署说明.md').indexOf('"' + SHORT + '"图标') >= 0, '部署说明里主屏图标名同步');
  // 含明文口令的账号清单是 .md，PUB_EXT 不含 .md → 绝不会被发布到公开仓库
  const DEP = read('deploy_progress.py');
  const extBlock = /PUB_EXT\s*=\s*\{([\s\S]*?)\}/.exec(DEP);
  ok(extBlock && extBlock[1].indexOf('".md"') < 0,
    '部署脚本 PUB_EXT 不含 .md（含明文口令的账号清单不会被推到公开仓库）');

  console.log('=== ⑦ 守护测试写死断言已同步（防下次改动假红） ===');
  ok(read('test_analyze.js').indexOf('/<title>数据透析/') < 0, 'test_analyze 不再写死 title 前缀');
  ok(read('test_shell_align.js').indexOf('logo 文案是「' + NEW + '」') >= 0, 'test_shell_align 用新文案');
  ok(read('test_festival_skin.js').indexOf('海立铸运通') < 0, 'test_festival_skin 不再写死旧落款');
  ok(read('test_dash_scroll_20261110.js').indexOf("VER.scan === '20261110a'") < 0,
    'test_dash_scroll 不再写死 scan 版本');
  ok(read('test_cust_merge_clip_20261112.js').indexOf("eq(VER.door, '20261110b'") < 0,
    'test_cust_merge_clip 不再写死大屏版本');
  ok(read('test_brand_once.js').indexOf("'" + NEW + "'") >= 0,
    'test_brand_once 的 logo alt 断言同步新名');

  console.log('=== ⑦b 公共 logo 脚本版本全站统一 ===');
  let v4 = 0;
  for (const f of Object.keys(TITLES)) {
    const s = read(f);
    ok(s.indexOf('brand.js?v=3') < 0 && s.indexOf('brand.js?v=4') < 0 && s.indexOf('brand.js?v=5') < 0 && s.indexOf('brand.js?v=6') < 0 && s.indexOf('brand.js?v=7') < 0, f + ' 无残留旧 logo 版本 v=3/v=4/v=5/v=6/v=7');
    if (s.indexOf('brand.js?v=8') >= 0) v4++;
  }
  ok(v4 >= 10, v4 + ' 个页面引用新 logo 版本 v=5');

  console.log('=== ⑦c 长名字排版防护（真 Edge 量到首页窄屏会折行） ===');
  for (const f of LOGO_PAGES) {
    ok(read(f).indexOf('white-space:nowrap;flex:0 0 auto;') >= 0,
      f + ' 顶栏 logo 不压缩 / 不折行');
  }
  ok(read('login.html').indexOf('@media (max-height:520px)') >= 0,
    '登录页矮屏改为顶部对齐 + 可滚动（844×390 品牌标题不再被裁）');

  console.log('=== ⑧ 行尾未被改坏（与改动前逐文件同模式） ===');
  for (const f of Object.keys(TITLES).concat(['manifest.json', 'festival-skin.js', 'ver.json'])) {
    const a = bytes(f).toString('utf8'), old = fs.readFileSync(path.join(BAK, f));
    const wasCrlf = old.indexOf(Buffer.from('\r\n')) >= 0, isCrlf = a.indexOf('\r\n') >= 0;
    ok(wasCrlf === isCrlf, f + ' 行尾模式与改动前一致');
    ok(isCrlf ? a.replace(/\r\n/g, '').indexOf('\n') < 0 : a.indexOf('\r\n') < 0,
      f + ' 无孤立 LF/CR');
  }

  console.log('=== ⑨ ★ 先红对照：改动前的真源必须被这套检查抓出来 ===');
  const nowBad = violations(read);
  const oldBad = violations(readBak);
  eq(nowBad.length, 0, '当前真源零违规' + (nowBad.length ? '：' + nowBad.join('、') : ''));
  ok(oldBad.length >= 30, '改动前真源违规 ' + oldBad.length + ' 处（对照必须红）');
  ok(oldBad.some(x => /主 title/.test(x)), '对照能抓到旧浏览器标签');
  ok(oldBad.some(x => /皮肤 hash/.test(x)), '对照能抓到旧皮肤 hash');
  ok(readBak('login.html').indexOf('海立铸运通') >= 0, '对照里登录页确实是旧品牌');
  ok(readBak('index.html').indexOf('white-space:nowrap;flex:0 0 auto;') < 0,
    '对照：改动前没有长名字防折行 CSS');

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})();
