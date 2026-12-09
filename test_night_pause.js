// 守护「大屏夜间 23:00–7:00 不刷新」（2026-12-08）
const fs = require('fs'), path = require('path');
const CAND = [process.env.PM_DIR || '', process.cwd(), 'D:/桌面/生产管理客户端/'].filter(Boolean);
const DIR = CAND.find(d => { try { return fs.existsSync(path.join(d, '物流大屏.html')); } catch (e) { return false; } });
if (!DIR) { console.error('❌ 找不到目录'); process.exit(2); }
let pass = 0, fail = 0;
function ok(c, m, e) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m + (e ? '  → ' + e : '')); } }
function read(f) { return { t: fs.readFileSync(path.join(DIR, f), 'utf8'), b: fs.readFileSync(path.join(DIR, f)) }; }
function crlfOK(b) { const s = b.toString('binary'); return (s.match(/\n/g) || []).length === (s.match(/\r\n/g) || []).length; }

console.log('\n【① 夜间时段函数：23:00–7:00】');
for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const t = read(f).t;
  const m = t.match(/function nightPaused\(\)\{[\s\S]*?\n\}/);
  ok(!!m, f + ' 找到 nightPaused 函数');
  if (!m) continue;
  let fn;
  try { fn = new Function('Date', m[0] + '\nreturn nightPaused;'); } catch (e) { ok(false, f + ' 函数语法', e.message); continue; }
  const at = (h, mi) => fn(function FakeDate() { this.getHours = () => h; this.getMinutes = () => mi; })();
  const cases = [[22, 59, false], [23, 0, true], [23, 30, true], [23, 59, true],
                 [0, 0, true], [3, 0, true], [6, 59, true], [7, 0, false], [12, 0, false]];
  for (const [h, mi, want] of cases) ok(at(h, mi) === want, `${f} ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')} → ${want ? '暂停' : '刷新'}`);
  ok(!t.includes('h === 23 && m >= 30') && !t.includes('h === 7 && m < 30'), f + ' 旧 23:30/7:30 分支已移除');
}

console.log('\n【② 夜间绝不发云端请求（含开机/重载场景）】');
for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const t = read(f).t;
  ok(t.includes('window.CloudSync && CloudSync.ready() && !nightPaused()'), f + ' pull 内夜间强制走本地缓存（仍会渲染，不发请求）');
  ok(t.includes('if (nightPaused()){ setSync('), f + ' 轮询夜间直接跳过');
  ok(t.includes('if (!nightPaused()) pull();'), f + ' online 事件夜间不刷新');
  ok(t.includes('!document.hidden && !nightPaused()'), f + ' 可见性/焦点/返页事件夜间不刷新');
  ok(t.includes('skip: () => !!(nightPaused()'), f + ' 版本自检夜间跳过（无外网请求）');
}

console.log('\n【③ 慢键戳查询降频：30秒一次，进度仍5秒】');
for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const t = read(f).t;
  const wantSlow = f.indexOf('门口') >= 0 ? '(pollN % 10 === 0)' : '(pollN % 6 === 0)';
  ok(t.includes('const checkSlow = ' + wantSlow + ';'), f + ' 计划/物料戳降频（内部屏5s×6轮/门口屏离线保持10轮）');
  ok(t.includes('if (!checkSlow){ skipA = true; okA = true; skipDb = true; }'), f + ' 非查询轮次跳过全文拉取且状态保持正常');
  ok(t.includes('if (checkSlow && CloudSync.pullStamp && RECORDS.length)'), f + ' 计划戳受 checkSlow 控制');
  ok(t.includes('if (checkSlow && CloudSync.pullStamp && DB.length)'), f + ' 物料戳受 checkSlow 控制');
  ok(t.includes('CloudSync.pullStamp(SL.KEY_PROG)'), f + ' 进度戳仍每轮查（实时性不变）');
}

console.log('\n【④ 夜间不重载，清内存挪到 7:05】');
for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const t = read(f).t;
  ok(t.includes('d.getHours() === 7 && d.getMinutes() === 5'), f + ' 自动重载 7:05（白天）');
  ok(!t.includes('d.getHours() === 4 && d.getMinutes() < 1'), f + ' 旧 4 点重载已移除');
}

console.log('\n【⑤ 文案与版本】');
for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const { t, b } = read(f);
  ok(t.includes('夜间 23:00–7:00 暂停省流量'), f + ' 顶部说明文案已更新');
  ok(t.includes('🌙 夜间 23:00–7:00 省流量 · 已暂停刷新'), f + ' 状态栏文案已更新');
  ok(!t.includes('23:30–7:30'), f + ' 旧文案无残留');
  ok(t.includes('const APP_VER = "' + (f.indexOf('门口') >= 0 ? '20261208d' : '20261209a') + '";'), f + ' APP_VER 已按本轮改动 bump');
  ok(crlfOK(b), f + ' 纯 CRLF');
}
const ver = JSON.parse(read('ver.json').t);
ok(ver.innr === '20261209a' && ver.door === '20261208d', 'ver.json innr/door = 20261209a/20261208d');

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
