// 新增发货点「南区4号车间」专项回归（2026-11-20）—— 读 production-mgr 真源，不读旧镜像
// 覆盖：编辑器下拉选项 + SHIPPT_COLOR 配色 + CSS data-pt 规则 + shipptOptions 实际输出
//       + viewer 发货员端配色 + design-tokens 变量 + ver.json 版本号
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = __dirname;
let pass = 0, fail = 0;
let _mVer = null;  // 主编辑器 APP_VER，跨块共享
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; console.log('  ❌ ' + msg); }
}
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');
const NEW = '南区4号车间';

console.log('\n【1】主编辑器 发货计划系统.html：下拉选项 + 配色');
const editor = read('发货计划系统.html');
{
  ok(editor.includes('const opts=["汽零铸造","汽零机加工","北区","昆山衍咏","' + NEW + '"]'),
    'opts 数组含「' + NEW + '」');
  ok(editor.includes('"' + NEW + '":["#be185d","#fdf2f8"]'),
    'SHIPPT_COLOR 含「' + NEW + '」玫红配色（文字 #be185d / 底色 #fdf2f8）');
  ok(editor.includes('select[data-pt="' + NEW + '"]'),
    'CSS 有 data-pt="' + NEW + '" 上色规则');
  ok(editor.includes('发货点五色'), '注释已更新为「发货点五色」');
  _mVer = editor.match(/var APP_VER="([0-9a-z]+)"/);
  ok(_mVer && _mVer[1] >= '20261124a', 'APP_VER 不低于 20261124a（实际 ' + (_mVer && _mVer[1]) + '）');

  // 实际调用 shipptOptions，验证新选项真的出现在下拉里、且回显时能选中
  const fnMatch = editor.match(/function shipptOptions\(val\)\{[\s\S]*?\n\}/);
  ok(!!fnMatch, '能提取到 shipptOptions 函数体');
  if (fnMatch) {
    const ctx = {
      esc: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    };
    vm.createContext(ctx);
    vm.runInContext(fnMatch[0] + '\n;this.__fn = shipptOptions;', ctx);
    const htmlBlank = ctx.__fn('');
    const htmlPicked = ctx.__fn(NEW);
    ok(htmlBlank.includes('value="' + NEW + '">'), 'shipptOptions("")：下拉含「' + NEW + '」选项');
    ok(htmlPicked.includes('value="' + NEW + '" selected'), 'shipptOptions("' + NEW + '")：回显时该选项 selected');
    ok((htmlBlank.match(/<option /g) || []).length === 6, '下拉共 6 项（空 + 5 个发货点）');
  }
}

console.log('\n【2】viewer.html：发货员看单发货点列同套配色');
const viewer = read('viewer.html');
{
  ok(viewer.includes('"' + NEW + '":"#be185d"'), 'PT_COLOR 含「' + NEW + '」且文字色与主表一致');
  ok(viewer.includes('发货点五色'), '注释已更新为「发货点五色」');
}

console.log('\n【3】design-tokens.css + ver.json');
{
  const tokens = read('design-tokens.css');
  ok(tokens.includes('--c-pt-south4: #be185d'), 'design-tokens 新增 --c-pt-south4 玫红变量');
  ok(tokens.includes('发货点五色'), 'design-tokens 注释已更新为五色');
  const ver = JSON.parse(read('ver.json'));
  ok(ver.ship >= '20261124a' && _mVer && ver.ship === _mVer[1], 'ver.json ship 不低于 20261124a 且与 APP_VER 一致（实际 ' + ver.ship + '）');
}

console.log('\n========== 结果 ==========');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
