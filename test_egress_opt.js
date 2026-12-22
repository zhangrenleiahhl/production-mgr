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

const FILES = ['发货计划系统.html', '物流大屏.html', '物流门口大屏.html', '扫码.html', '司机扫码.html', 'viewer.html', 'cloud-sync.js', 'ver.json'];
console.log('\n【① 行尾 / 语法 / 版本】');
for (const f of FILES) { const { b } = read(f); ok(crlfOK(b), f + ' 纯 CRLF'); }
const ver = JSON.parse(read('ver.json').t);
const WANT = {door:'20261216c', innr:'20261216c', ship:'20261215h', scan:'20261221a', drv:'20261215e', viewer:'20261217a'};
/* ★ 2026-12-15：两个大屏单独 bump（退货序号单独计数），其余页面仍停在 20261215b ——
   每个改动的页只 bump 自己，不做全站连坐。 */
for (const k of ['ship', 'door', 'innr', 'scan', 'drv', 'viewer']) { const w=WANT[k]; ok(ver[k] === w, 'ver.json.' + k + ' = ' + w, ver[k]); }
// 各页版本号一律跟 ver.json 对应字段比对（写死版本号会在每次合法 bump 后假红）
const PAGE_FIELD = { '发货计划系统.html': 'ship', '物流大屏.html': 'innr', '物流门口大屏.html': 'door',
                     '扫码.html': 'scan', '司机扫码.html': 'drv' };
for (const f of Object.keys(PAGE_FIELD)) {
  const t = read(f).t;
  const w = ver[PAGE_FIELD[f]];
  ok(t.includes(w), f + ' 版本号与 ver.json.' + PAGE_FIELD[f] + ' 一致（' + w + '）');
}
ok(read('viewer.html').t.includes('"20261217a"'), 'viewer.html 版本自检常量已 bump 到当前版本');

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

console.log('\n【⑥ 2026-12-09 请求数削减（每次响应头+CF cookie≈800B，按次计费）】');
{
  const cs = read('cloud-sync.js').t;
  ok(cs.includes('select("key,updated_at").in("key", keys)'), '进度双分片戳合并为一次 in 查询（请求数减半）');
  /* ★ 2026-12-15：逐字节比较其实一直没生效（jsonb 会重排 key，永远不相等）→
     每次进度推送都重写全部分片、戳全变、全员重下。改成规范化比较才真的「没变就不写」。 */
  ok(cs.includes('canon(merged) === canon(r.value)'), '分片内容没变不 upsert（规范化比较，jsonb 重排 key 也判得出没变）');
  ok(cs.includes('canonStr(merged) === canonStr(cloudStr)'), '★ 引擎层保险：规范化比较（jsonb重排也能识别相同内容）跳过 upsert');
  ok(cs.includes('function canon(') && cs.includes('function canonStr('), '★ canon/canonStr 规范化指纹函数存在（根治逐字节比较被 jsonb key 顺序骗过）');
  const scan = read('扫码.html').t, drv = read('司机扫码.html').t;
  ok(scan.includes('const POLL_MS = 8000;'), '扫码页 5s→8s（均衡档）');
  ok(drv.includes('const POLL_MS = 8000;'), '司机页 5s→8s（均衡档）');
  ok(scan.includes('planTick % 5 === 1'), '扫码页计划戳每5轮查一次');
  ok(drv.includes('slowTick % 5 === 1'), '司机页计划/物料戳每5轮查一次');
  ok(read('物流大屏.html').t.includes('const POLL_MS = 30000;'), '内部大屏保持 30s（本轮不动）');
  ok(read('viewer.html').t.includes('load(false), 60000'), 'viewer 30s→60s（均衡档）');
  const ship = read('发货计划系统.html').t;
  ok(ship.includes('reconcileSafe(false); }catch(e){} }, 30000)'), '发货页自动校对保持 30s');
  ok(ship.includes('}, 30000);   // 2026-12-10'), '发货页看板探测 20s→30s（与 reconcile 对齐，共用同一份戳缓存）');
  ok(ship.includes('localStorage.setItem(PLAN_APPLIED_KEY, st2)'), 'force 校对后重读云端戳，杜绝每轮整份自激推送');
  ok(ship.includes('localStorage.setItem("shipping_plans_stamp_v1", useStamp)'), '★ reconcileNow push 成功后重读真戳回写两个 key（切断30秒自激）');
}

console.log('\n【⑦ 2026-12-10 多键戳合并（一轮 3 个 GET → 1 个）】');
{
  const cs = read('cloud-sync.js').t;
  ok(cs.includes('async function pullStamps(keys)'), '引擎新增 pullStamps 批量戳接口');
  ok(cs.includes('select("key,updated_at").in("key", needKeys)'), '批量戳用一次 in 查询取回全部键（needKeys=缓存缺的键）');
  ok(cs.includes('pullStamps, push'), '批量接口已导出到 window.CloudSync');
  for (const f of ['物流大屏.html', 'viewer.html', '扫码.html', '司机扫码.html']){
    ok(read(f).t.includes('CloudSync.pullStamps('), f + ' 已改用批量戳查询');
  }
  ok(read('物流大屏.html').t.includes('const POLL_MS = 30000;'), '大屏频率仍 30s（你定的实时性不变）');
  ok(read('扫码.html').t.includes('const POLL_MS = 8000;'), '扫码频率仍 8s（现场实时性不变）');
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
