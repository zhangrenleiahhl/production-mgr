// 回归：扫码页「推送失败却显示已同步」根治（2026-11-30）
// 用户报障：手机点了「货好」，界面显示"已同步✓"，但大屏一个多小时没反应。
// 根因：①拉取成功覆盖推送失败状态 ②pending+拉取波动卡死补传 ③verWatch 因 pending 永不重载。
const fs = require('fs');
const FILE = 'D:/桌面/生产管理客户端/扫码.html';
const html = fs.readFileSync(FILE, 'utf8');
console.log('被测：' + FILE + '\n');
const S = html.replace(/\r/g, '');
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m); } }

console.log('=== ① saveProg 推送失败提示明确化 ===');
ok(/⚠ 未上传 · 大屏暂不可见 · 正在重试/.test(S), 'push 失败时状态显示"⚠ 未上传·大屏暂不可见"');
ok(/但没传上云端！大屏暂时看不到，正在自动重试/.test(S), 'tip 明确告知"没传上云端，大屏看不到"');

console.log('\n=== ② kick 状态：pending 时不能显示"已同步✓" ===');
const pendingState = S.match(/else if \(isPending\(\)\)\{[\s\S]*?\n  \}\n  else setSync\("已同步 ✓/);
ok(!!pendingState, 'kick 拉取状态里 pending 分支在"已同步✓"之前');
if (pendingState) {
  ok(/有改动待补传 · 大屏暂不可见/.test(pendingState[0]), 'pending 时显示"待补传·大屏暂不可见"而非"已同步"');
}
// 顺序守护：pending 分支必须出现在 setSync("已同步") 之前
const iPend = S.indexOf('else if (isPending())');
const iSync = S.indexOf('else setSync("已同步 ✓');
ok(iPend >= 0 && iSync >= 0 && iPend < iSync, 'pending 判断早于"已同步✓"显示');

console.log('\n=== ③ 补传不再被拉取波动卡死 ===');
const needPush = (S.match(/const needPush = [^;]+;/) || [''])[0];
ok(/const needPush = \(cs && \(\(isPending\(\)\) \|\| autoN\)\) && !pushing;/.test(needPush),
   'needPush 去掉了 !bad 限制（拉取失败也照常补传）');
ok(!/&& !bad && \(\(isPending/.test(needPush), '没有残留的 !bad 卡补传条件');
// 补传成功后要清状态
ok(/if \(ok\) setSync\("已同步 ✓/.test(S), '补传成功后状态改回"已同步✓"');

console.log('\n=== ④ verWatch 不再因 pending 永不重载 ===');
const verLine = (S.match(/if \(SL\.verWatch\)[^\n]+/) || [''])[0];
ok(/if \(SL\.verWatch\) SL\.verWatch\(\{ field: "scan", pageVer: APP_VER \}\);/.test(verLine),
   'verWatch 已去掉 skip:()=>isPending()');
ok(!/skip:\s*\(\)\s*=>\s*isPending/.test(S), '源码里不再有 skip=isPending 阻止重载');

console.log('\n=== ⑤ 版本联动 ===');
const _mScanVer = S.match(/const APP_VER = "([0-9a-z]+)"/);
ok(_mScanVer && _mScanVer[1] >= '20261130a', '扫码页 APP_VER 不低于 20261130a（实际 ' + (_mScanVer && _mScanVer[1]) + '）');
const ver = JSON.parse(fs.readFileSync('D:/桌面/生产管理客户端/ver.json', 'utf8'));
ok(ver.scan >= '20261130a' && _mScanVer && ver.scan === _mScanVer[1],
   'ver.json.scan 不低于 20261130a 且与扫码页 APP_VER 一致（实际 ' + ver.scan + '）');

console.log('\n=== ⑥ 语法完整性 ===');
const blocks = (S.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || []).length;
ok(blocks >= 2, '内联 script 块数量正常（' + blocks + ' 个，逻辑大部在外部 scan-lib.js）');

console.log('\n===== test_scan_sync：' + pass + ' 通过 / ' + fail + ' 失败 =====');
process.exit(fail ? 1 : 0);
