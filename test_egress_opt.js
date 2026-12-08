// 守护「三项省流量优化」（2026-12-08，Supabase 出站流量超限）
// ① 发货计划页：墓碑先查戳，戳没变不拉全文；两处消费 null 不炸
// ② 两个大屏：自愈强制全量 10 分钟 → 30 分钟
// ③ 扫码/司机页：进度全文 5 秒节流，force 不受限
// ④ 行尾 CRLF、语法、版本联动 ver.json
const fs = require('fs'), path = require('path'), vm = require('vm');

const CAND = [process.env.PM_DIR || '', process.cwd(), 'D:/桌面/生产管理客户端/'].filter(Boolean);
const DIR = CAND.find(d => { try { return fs.existsSync(path.join(d, '发货计划系统.html')); } catch (e) { return false; } });
if (!DIR) { console.error('❌ 找不到页面目录，候选：' + CAND.join(' | ')); process.exit(2); }

let pass = 0, fail = 0;
function ok(c, m, extra) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m + (extra ? '  → ' + extra : '')); } }
function read(f) { return { t: fs.readFileSync(path.join(DIR, f), 'utf8'), b: fs.readFileSync(path.join(DIR, f)) }; }
function crlfOK(b) { const c = (b.toString('binary').match(/\r\n/g) || []).length, l = (b.toString('binary').match(/\n/g) || []).length; return l - c === 0; }

const FILES = ['发货计划系统.html', '物流大屏.html', '物流门口大屏.html', '扫码.html', '司机扫码.html', 'ver.json'];
console.log('\n【① 行尾 / 语法 / 版本】');
for (const f of FILES) { const { b } = read(f); ok(crlfOK(b), f + ' 纯 CRLF'); }
const ver = JSON.parse(read('ver.json').t);
for (const k of ['ship', 'door', 'innr', 'scan', 'drv']) { const w=(k==='door'||k==='innr')?'20261208d':'20261208a'; ok(ver[k] === w, 'ver.json.' + k + ' = ' + w, ver[k]); }
for (const f of ['发货计划系统.html', '物流大屏.html', '物流门口大屏.html', '扫码.html', '司机扫码.html']) {
  const t = read(f).t;
  const w = (f.indexOf('大屏') >= 0) ? '20261208d' : '20261208a';
  ok(t.includes(w), f + ' 版本号已 bump 到 ' + w);
}

console.log('\n【② 发货计划页：墓碑戳查询】');
{
  const t = read('发货计划系统.html').t;
  ok(t.includes('CloudSync.pullStamp(LS_DEL)'), '墓碑先查戳 pullStamp(LS_DEL)');
  ok(t.includes('shipping_del_stamp_v1'), '墓碑戳有独立缓存 key（shipping_ 前缀，清理白名单覆盖）');
  ok(t.includes('cached === dStamp && !manual && !force'), '戳没变且非强制 → 跳过全文');
  ok(t.includes('pDelCloud = Promise.resolve(null)'), '跳过路径给出 null 占位，不破坏 await 链');
  ok(!/withTimeout\(CloudSync\.pullStamp\(LS_DEL\)/.test(t), '★ 不调用本页未定义的 withTimeout（防 ReferenceError）');
  ok((t.match(/if\(cd2 && Array\.isArray\(cd2\) && cd2\.length\)/g) || []).length === 1, '快速返回路径 null 守卫');
  ok((t.match(/if\(cd && Array\.isArray\(cd\) && cd\.length\)/g) || []).length === 1, '全文路径 null 守卫');
  ok(t.includes('if(dStamp && v !== null)'), '拉到全文才写戳（失败不写，下次仍重试）');
}

console.log('\n【③ 大屏：强制全量 10→30 分钟】');
for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const t = read(f).t;
  ok(/>= (1800000|3600000)/.test(t), f + ' 自愈周期已拉长（当前由 test_door_offline.js 守护 1 小时）');
  ok(!t.includes('(Date.now() - lastForceProg) >= 600000'), f + ' 旧 600000ms 已移除');
  ok(t.includes('小时'), f + ' 注释按当前周期同步');
}

console.log('\n【④ 扫码/司机页：进度全文 5 秒节流】');
for (const f of ['扫码.html', '司机扫码.html']) {
  const t = read(f).t;
  ok(t.includes('Date.now() - (window.__lastProgFullAt || 0) < 5000'), f + ' 5 秒节流生效');
  ok(t.includes('if (!force && Date.now()'), f + ' force（手动/兜底）不受节流限制');
  ok(t.includes('window.__lastProgFullAt = Date.now()'), f + ' 下载前打时间戳');
  ok(t.includes('function withTimeout'), f + ' withTimeout 已定义（节流代码依赖可用）');
}

console.log('\n【⑤ JS 语法（抽 script 块逐个 check）】');
for (const f of ['发货计划系统.html', '扫码.html', '司机扫码.html']) {
  const t = read(f).t;
  const blocks = [...t.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(s => s.trim());
  let bad = 0, msg = '';
  for (const s of blocks) { try { new vm.Script(s); } catch (e) { bad++; msg = e.message.slice(0, 120); } }
  ok(bad === 0, f + ' 全部内联脚本语法通过（' + blocks.length + ' 块）', msg);
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
