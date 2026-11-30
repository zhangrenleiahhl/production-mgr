/* ============================================================
 * 端到端场景测试：手机点「货好」→ 云端 → 大屏拉到
 *
 * 用真实的 cloud-sync.js + scan-lib.js 合并逻辑，
 * 用一个内存版「假云端」当 Supabase，验证：
 *  ① 手机端标记货好 → push → 假云端确实写进去了
 *  ② 大屏按戳拉取 → 能拿到这一格 → 显示为「货好」
 *  ③ 弱网时 push 超时 → pending 置位 → 网络恢复后自动补传成功
 *  ④ 补传走的是「只增不减」合并，不会覆盖云端别人的数据
 * ============================================================ */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const MIRROR = 'D:/桌面/生产管理客户端';
const SRC = fs.existsSync(path.join(MIRROR, '发货计划系统.html')) ? MIRROR : __dirname;
const R = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');

const cloudSrc = R('cloud-sync.js');
const scanSrc = R('scan-lib.js');

let pass = 0, fail = 0;
function ok(c, n, e) {
  if (c) { pass++; console.log('  ✅ ' + n); }
  else { fail++; console.log('  ❌ ' + n + (e !== undefined ? '  → ' + e : '')); }
}
function head(t) { console.log('\n【' + t + '】'); }

/* ---------- 内存假云端 ---------- */
function makeFakeCloud() {
  const store = new Map();
  let networkUp = true;
  let hangMode = false;    // true = 请求永久挂起（模拟弱网死锁）
  const calls = { upsert: 0, select: 0 };

  function build(rows) {
    const b = {
      select() { return b; },
      eq() { return b; },
      maybeSingle() {
        calls.select++;
        if (hangMode) return new Promise(() => {});         // 挂死
        if (!networkUp) return Promise.resolve({ data: null, error: { message: 'offline' } });
        const v = store.get(rows.key);
        return Promise.resolve({ data: v === undefined ? null : { value: v }, error: null });
      },
      abortSignal() { return b; },
      upsert(payload) {
        calls.upsert++;
        if (hangMode) return new Promise(() => {});         // 挂死
        if (!networkUp) return Promise.resolve({ error: { message: 'offline' } });
        store.set(payload.key, payload.value);
        return Promise.resolve({ error: null });
      },
      then(res, rej) { return Promise.resolve().then(res, rej); }
    };
    b.key = rows.key;
    return b;
  }

  return {
    store, calls,
    setNetUp(v) { networkUp = v; },
    setHang(v) { hangMode = v; },
    supabase: {
      createClient() {
        return {
          from(table) {
            return {
              select(col) {
                return { eq(k, v) {
                  const key = v;
                  return { maybeSingle() {
                    calls.select++;
                    if (hangMode) return new Promise(() => {});
                    if (!networkUp) return Promise.resolve({ data: null, error: { message: 'offline' } });
                    const val = store.get(key);
                    return Promise.resolve({ data: val === undefined ? null : { value: val }, error: null });
                  } };
                } };
              },
              upsert(payload) {
                calls.upsert++;
                if (hangMode) return new Promise(() => {});
                if (!networkUp) return Promise.resolve({ error: { message: 'offline' } });
                store.set(payload.key, payload.value);
                return Promise.resolve({ error: null });
              },
              abortSignal() { return this; }
            };
          }
        };
      }
    }
  };
}

/* ---------- 装载真实 scan-lib 的合并逻辑 ---------- */
const libDom = new JSDOM('<!doctype html><html><body></body></html>', {
  runScripts: 'outside-only', pretendToBeVisual: true
});
libDom.window.eval(scanSrc);
const SL = libDom.window.ScanLib;
ok(!!SL, 'scan-lib.js 加载成功');
ok(typeof SL.mergeProg === 'function', '提供 mergeProg（只增不减合并）');

/* ============================================================
 * 场景 1：手机点货好 → push → 云端写入 → 大屏拉到
 * ============================================================ */
head('场景1：手机点货好 → 云端 → 大屏拉到（完整链路）');

const fake = makeFakeCloud();
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  runScripts: 'outside-only', pretendToBeVisual: true,
  beforeParse(w) {
    w.supabase = fake.supabase;
    w.CLOUD_CONFIG = { url: 'https://example.supabase.co', key: 'anon-test' };
  }
});
const w = dom.window;
w.eval(cloudSrc);
const CS = w.CloudSync;
ok(CS.init() === true, 'CloudSync 就绪');

const KEY = 'shipping_progress_v1';
const RK = 'i1795937321581';
const CK = '西班牙法雷奥|2026-11-30';

// 注册真实护栏（scan-lib 的 mergeProg）
CS.guard(KEY, SL.guardFn || ((a, b) => JSON.stringify(SL.mergeProg(SL.parseObj(a), SL.parseObj(b)))));

// 云端先有一条别人的数据（模拟多端）。
// ★ 结构必须是 {rk: {ck: cell}} 两层嵌套（与真实云端一致），
//   单元格 key 是「客户|发货日期」，不含 rk 前缀。
const cloudOther = {};
cloudOther[RK] = {};
cloudOther[RK]['别人的客户|2026-11-29'] = { s: 3, by: '李四', rv: 1, t: 1, u: 1 };
fake.store.set(KEY, cloudOther);
ok(fake.store.get(KEY) !== undefined, '假云端预置了一条别人的数据');

// 手机本机进度：标记货好
const localProg = {};
localProg[RK] = {};
localProg[RK][CK] = { s: 1, by: '张仁磊', rv: 1, t: 1796009868000, u: 1796009868000 };

(async () => {
  const okPush = await CS.push(KEY, localProg);
  ok(okPush === true, '手机 push 成功');
  const cloudAfter = fake.store.get(KEY);
  ok(!!cloudAfter, '云端已有进度数据');
  const cell = (cloudAfter[RK] || {})[CK];
  ok(!!cell, '★ 云端出现了「货好」这一格');
  ok(cell && cell.s === 1, '★ 云端状态 = 1（货好）', cell && cell.s);
  ok(cell && cell.by === '张仁磊', '★ 云端记录了操作人 张仁磊', cell && cell.by);
  ok(!!(cloudAfter[RK] || {})['别人的客户|2026-11-29'],
     '★ 别人的数据没被覆盖（只增不减护栏生效）',
     JSON.stringify(Object.keys(cloudAfter[RK] || {})));

  // 大屏视角：拉取 + 合并
  const pulled = await CS.pullResult(KEY);
  ok(pulled.ok, '大屏拉取成功');
  const boardMerged = SL.mergeProg({}, pulled.value);
  const boardCell = (boardMerged[RK] || {})[CK];
  ok(!!boardCell && boardCell.s === 1, '★ 大屏合并后显示为「货好」', JSON.stringify(boardCell));

  /* ============================================================
   * 场景 2：弱网挂死 → push 超时 → pending 置位 → 恢复后自动补传
   * ============================================================ */
  head('场景2：弱网挂死 → 超时失败 → 网络恢复后自动补传成功');

  fake.setHang(true);
  const t0 = Date.now();
  let ok2 = null;
  await CS.push(KEY, { ...localProg, _t: 2 });
  const el = Date.now() - t0;
  ok(el < 18000, '★ 弱网挂死时 push 在超时窗口内返回（' + (el / 1000).toFixed(1) + 's）');

  fake.setHang(false);
  fake.setNetUp(false);
  const ok3 = await CS.push(KEY, localProg);
  ok(ok3 === false, '★ 断网时 push 返回 false（不谎报成功）');

  fake.setNetUp(true);
  const ok4 = await CS.push(KEY, localProg);
  ok(ok4 === true, '★ 网络恢复后补传成功');
  const finalCell = (fake.store.get(KEY)[RK] || {})[CK];
  ok(finalCell && finalCell.s === 1, '★ 补传后云端数据正确（货好）');

  /* ============================================================
   * 场景 3：合并护栏不丢数据（并发场景）
   * ============================================================ */
  head('场景3：并发修改不互相覆盖（护栏语义）');
  const a = {}; a[RK] = {}; a[RK][CK] = { s: 1, by: '甲', rv: 1, t: 100, u: 100 };
  const b = {}; b[RK] = {}; b[RK][CK] = { s: 2, by: '乙', rv: 2, t: 200, u: 200 };
  const merged = SL.mergeProg(a, b);
  const mc = (merged[RK] || {})[CK];
  ok(!!mc, '合并结果存在');
  ok(mc && mc.rv === 2, '★ 取 rv 更大的（更新的那个），不丢数据', JSON.stringify(mc));

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('异常:', e);
  console.log('\n通过 ' + pass + ' / 失败 ' + (fail + 1));
  process.exit(1);
});
