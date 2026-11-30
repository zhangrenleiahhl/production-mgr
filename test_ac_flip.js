// 回归：型号待选列表「上翻优先」——不挡住下方编辑框（2026-11-30）
// 用户报障：在表格中部输入型号时，待选列表从输入框向下弹，盖住下面几行编辑框。
// 修复：默认上翻；上方不够时向上滚页面腾空间；仍不够才下弹并贴边。
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const FILE = 'D:/桌面/生产管理客户端/发货计划系统.html';
const html = fs.readFileSync(FILE, 'utf8');
console.log('被测：' + FILE + '\n');

let pass = 0, fail = 0;
function ok(c, m, x) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m + (x ? ' → ' + x : '')); } }

const vc = new VirtualConsole();
vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
const dom = new JSDOM(html, {
  url: 'https://example.com/发货计划系统.html?_t=acflip',
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) {
    w.CloudSync = { ready: () => false, init: () => {}, setStatus: () => {}, bindStatus: () => {}, pull: () => Promise.resolve(null), pullAll: () => Promise.resolve(), push: () => Promise.resolve(true), guard: () => {}, pullResult: () => Promise.resolve({ ok: false, value: null }), pullStamp: () => Promise.resolve(null), slimBaks: () => 0 };
    w.confirm = () => true; w.prompt = () => '1'; w.alert = () => {};
    w.localStorage.setItem('shipping_draft_v1', JSON.stringify({ rows: [] }));
  },
});
const w = dom.window, d = w.document;

Object.defineProperty(w, 'innerWidth', { value: 1000, configurable: true });
Object.defineProperty(w, 'innerHeight', { value: 640, configurable: true });

// 造一个假输入框 + 假列表，注入到页面脚本作用域的 acEl，再调 placeAC
function run(name, spec, expect) {
  const sc = d.scrollingElement || d.documentElement;
  Object.defineProperty(sc, 'scrollHeight', { value: spec.scrollHeight || 3000, configurable: true });
  Object.defineProperty(sc, 'clientHeight', { value: 640, configurable: true });
  const baseScroll = spec.scrollTop || 0;
  sc.scrollTop = baseScroll;

  const input = d.createElement('input');
  input.id = '__t_input';
  d.body.appendChild(input);
  // 真实浏览器里 scrollTop 减小 = 内容下移 = rect.top 变大；mock 要跟着变，否则测不出滚动效果
  input.getBoundingClientRect = () => {
    const dy = baseScroll - sc.scrollTop;
    const t = spec.top + dy, bt = spec.bottom + dy;
    return {
      left: spec.left || 230, top: t, bottom: bt,
      width: spec.width || 120, right: (spec.left || 230) + (spec.width || 120),
      height: bt - t,
    };
  };

  const ac = d.createElement('div');
  ac.id = '__t_ac'; ac.className = 'ac';
  Object.defineProperty(ac, 'offsetHeight', { value: spec.h, configurable: true });
  d.body.appendChild(ac);

  w.eval('acEl = document.getElementById("__t_ac")');
  w.eval('placeAC(document.getElementById("__t_input"))');

  const top = parseFloat(ac.style.top), left = parseFloat(ac.style.left);
  ok(Math.abs(top - expect.top) < 1, name + '：top=' + top + '（期望 ' + expect.top + '）');
  if (expect.left !== undefined) ok(Math.abs(left - expect.left) < 1, name + '：left=' + left + '（期望 ' + expect.left + '）');
  ac.remove(); input.remove();
}

console.log('=== ① 核心：中部输入时列表翻到上方，不挡下面编辑框 ===');
// 输入框 top=380，列表高 300 → 380-4-300=76（完全在输入框上方）
run('中部上翻', { top: 380, bottom: 404, h: 300, scrollTop: 0 }, { top: 76 });

console.log('\n=== ② 上方不够时向上滚页面腾空间（scrollTop 减小 = 输入框下移）===');
// 输入框 top=60，列表高 300，已向下滚过 400 → need=252，滚后 top=312 → 312-4-300=8
run('滚动腾空间', { top: 60, bottom: 84, h: 300, scrollTop: 400 }, { top: 8 });

console.log('\n=== ③ 顶格且无法再上滚 → 退化为向下弹 ===');
// 输入框 bottom=84，列表高 300，scrollTop=0（滚不动）→ 下弹 top=84+4=88，88+300=388 < 632
run('顶格下弹', { top: 60, bottom: 84, h: 300, scrollTop: 0 }, { top: 88 });

console.log('\n=== ④ 水平贴边保护 ===');
// 右边界：left=900,width=100 → w=340 → 900+340>992 → left=1000-8-340=652
run('右侧贴边', { left: 900, width: 100, top: 380, bottom: 404, h: 300, scrollTop: 0 }, { top: 76, left: 652 });
// 左边界：left=2 → left=8
run('左侧贴边', { left: 2, top: 380, bottom: 404, h: 300, scrollTop: 0 }, { top: 76, left: 8 });

console.log('\n=== ⑤ 底部有输入框时仍优先上翻 ===');
// 输入框 top=560（接近屏幕底），列表高 300 → 560-4-300=256（上方），不会挡下方
run('底部上翻', { top: 560, bottom: 584, h: 300, scrollTop: 0 }, { top: 256 });

console.log('\n=== ⑥ 源码守护 ===');
const S = html.replace(/\r/g, '');
ok(/function placeAC\(input\)\{/.test(S), '存在 placeAC 定位函数');
ok(/if\(h && rect\.top-gap-h >= edge\)/.test(S), '上方放得下时优先上翻');
ok(/sc\.scrollTop -= Math\.min\(need, canScrollUp\)/.test(S), '上滚页面腾空间（方向正确：scrollTop 减小）');
ok(!/sc\.scrollTop \+= Math\.min/.test(S), '未错误地向下滚（那会让输入框更靠顶、上方更挤）');
ok((S.match(/placeAC\(input\);/g) || []).length === 3, 'showAC 三处定位都走 placeAC');

console.log('\n===== test_ac_flip：' + pass + ' 通过 / ' + fail + ' 失败 =====');
process.exit(fail ? 1 : 0);
