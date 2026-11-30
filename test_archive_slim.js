// 回归：归档区本地热缓存裁剪 —— 存储满根治（2026-11-30）
// 口径：本地归档只留最近 LOCAL_ARCHIVE_KEEP 条；云端全量不裁；数据急救可从云端找回全部历史。
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const DIR = __dirname;
const FILE = 'D:/桌面/生产管理客户端/发货计划系统.html';
const RESCUE = 'D:/桌面/生产管理客户端/数据急救.html';
const html = fs.readFileSync(FILE, 'utf8');
console.log('被测：' + FILE + '\n');

let pass = 0, fail = 0;
function ok(c, m, x) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m + (x ? ' → ' + x : '')); } }

// 造 N 条归档记录（id 递增 = 越来越新），每条塞一个大 payload 模拟真实体积
function mkArchive(n, payloadLen) {
  const pad = 'x'.repeat(payloadLen || 3000);
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1, no: 'PL' + String(i + 1).padStart(5, '0'),
    shipdate: '2026-01-' + String((i % 28) + 1).padStart(2, '0'),
    customer: '客户' + i, rows: [{ shipdate: '2026-01-01', customer: '客户' + i, model: 'M' + i, qty: '100', pad: pad }],
  }));
}

function boot(seed) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) console.log('[jsdom] ' + e.message); });
  return new JSDOM(html, {
    url: 'https://example.com/发货计划系统.html?_t=slimtest',
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.CloudSync = { ready: () => false, init: () => {}, setStatus: () => {}, bindStatus: () => {}, pull: () => Promise.resolve(null), pullAll: () => Promise.resolve(), push: () => Promise.resolve(true), guard: () => {}, pullResult: () => Promise.resolve({ ok: false, value: null }), pullStamp: () => Promise.resolve(null), slimBaks: () => 0 };
      w.confirm = () => true; w.prompt = () => '1'; w.alert = () => {};
      w.localStorage.setItem('shipping_draft_v1', JSON.stringify({ rows: [] }));
      if (seed) seed(w);
    },
  });
}
const archOf = w => { try { return JSON.parse(w.localStorage.getItem('shipping_plans_archive_v1')) || []; } catch (e) { return []; } };

console.log('=== ① 常量与函数存在 ===');
{
  const w = boot().window;
  ok(w.eval('typeof LOCAL_ARCHIVE_KEEP') === 'number', 'LOCAL_ARCHIVE_KEEP 已定义（' + w.eval('LOCAL_ARCHIVE_KEEP') + '）');
  ok(w.eval('LOCAL_ARCHIVE_KEEP') === 80, '本地归档上限为 80 条');
  ok(w.eval('typeof setLocalArchive') === 'function', 'setLocalArchive 统一写入函数已定义');
}

console.log('\n=== ② setLocalArchive 裁剪到最近 N 条，保留最新的 ===');
{
  const w = boot().window;
  w.eval('window.__a = ' + JSON.stringify(mkArchive(200, 500)) + ';');
  const okSet = w.eval('setLocalArchive(window.__a)');
  const a = archOf(w);
  ok(okSet === true, 'setLocalArchive 写入成功');
  ok(a.length === 80, '本地归档被裁到 80 条（实际 ' + a.length + '）');
  ok(a[0].id === 200 && a[a.length - 1].id === 121, '保留的是最新的 80 条（121~200），旧 1~120 被裁', a[0].id + '~' + a[a.length - 1].id);
}

console.log('\n=== ③ archiveRecs 也走裁剪（新归档进来不撑爆本地） ===');
{
  const w = boot().window;
  w.localStorage.setItem('shipping_plans_archive_v1', JSON.stringify(mkArchive(100, 300)));
  // 真实场景：新转入的归档 id 比已有的大（101~130）
  const fresh = mkArchive(30, 300).map((r, i) => Object.assign({}, r, { id: 101 + i, no: 'PLnew' + i }));
  w.eval('archiveRecs(' + JSON.stringify(fresh) + ')');
  const a = archOf(w);
  ok(a.length === 80, 'archiveRecs 后本地仍 ≤80 条（实际 ' + a.length + '）');
  ok(a[0].id === 130, '新归档 id 最大排最前（130），刚归档的不被裁', String(a[0].id));
}

console.log('\n=== ④ 水位≥78% 自动收敛会裁归档、释放空间 ===');
{
  const w = boot(ww => {
    ww.__slimOnce = true;   // 跳过首屏裁剪，专测 autoConverge
    ww.localStorage.setItem('shipping_plans_archive_v1', JSON.stringify(mkArchive(300, 4000)));
  }).window;
  const before = w.localStorage.getItem('shipping_plans_archive_v1').length;
  const freed = w.eval('autoConvergeStore(95)');
  const after = w.localStorage.getItem('shipping_plans_archive_v1').length;
  ok(archOf(w).length === 80, '自动收敛把本地归档裁到 80 条');
  ok(after < before, '裁剪后本地体积变小（' + before + ' → ' + after + '）');
  ok(freed > 0, 'autoConvergeStore 报告释放了字符（' + freed + '）');
}

console.log('\n=== ⑤ 幂等：再裁一次不再变 ===');
{
  const w = boot(ww => {
    ww.__slimOnce = true;
    ww.localStorage.setItem('shipping_plans_archive_v1', JSON.stringify(mkArchive(300, 2000)));
  }).window;
  w.eval('autoConvergeStore(95)');
  const s1 = w.localStorage.getItem('shipping_plans_archive_v1');
  const f2 = w.eval('autoConvergeStore(95)');
  const s2 = w.localStorage.getItem('shipping_plans_archive_v1');
  ok(s1 === s2, '第二次裁剪内容完全一致（幂等）');
  ok(f2 === 0, '第二次释放量为 0（幂等，不再重复计算）', String(f2));
}

console.log('\n=== ⑥ 云端推送仍用全量（syncArchive 推的是未裁剪数组） ===');
{
  // 静态断言：syncArchive 里 push 用的是 out（全量），写本地用 setLocalArchive(out)
  ok(/setLocalArchive\(out\);[\s\S]{0,200}CloudSync\.push\(LS_ARCHIVE, out\)/.test(html),
    'syncArchive：写本地用裁剪版、推云端用完整 out（历史不丢）');
  ok(/CLOUD_MERGE\[LS_ARCHIVE\]=([\s\S]{0,500}?)slice\(-600\)/.test(html),
    '云端归档合并护栏仍在（最多 600 条全量）');
}

console.log('\n=== ⑦ 数据急救能从云端读全量归档（历史可找回） ===');
{
  const rescue = fs.readFileSync(RESCUE, 'utf8');
  ok(/fetchCloud\(ARCH_KEY, '读取云端归档', true\)/.test(rescue), '数据急救 rpReset 读云端归档');
  ok(/rpAdd\(v, '云端归档'\)/.test(rescue), '云端归档并入找回列表');
  ok(/rParse\(localStorage\.getItem\(ARCH_KEY\)\)/.test(rescue), '同时读本机归档');
}

console.log('\n=== ⑧ 首屏自动裁剪（__slimOnce 用 LOCAL_ARCHIVE_KEEP） ===');
{
  ok(/sorted\.slice\(0, LOCAL_ARCHIVE_KEEP\)/.test(html) && /safeSet\(LS_ARCHIVE, slim\)/.test(html),
    '首屏 __slimOnce 按 LOCAL_ARCHIVE_KEEP 裁剪本地归档');
}

console.log('\n========== 结果 ==========');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
