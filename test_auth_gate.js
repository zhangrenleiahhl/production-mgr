// 验证：全站门禁 + 登录域名（2026-09-23）
//   ① 门禁开关 LOGIN_REQUIRED 必须是 **true**（现网已开闸），且受保护页都真接了 Auth.guard()
//   ② 故意放行的 4 页：登录页本身、门口大屏、司机扫码、内部扫码（扫码页自己就是「手机号 + 密码」登录页，
//      再叠一层会把名单里还没建 Supabase 账号的人锁死）
//   ③ 账号域名：后台手动建的账号在 @neibu.local（实测能登录）；API 自助注册只认带真实顶级域的
//      @neibu.fhjd.com —— 登录要**两个都试**，并把上次成功的域名记住、下次优先
//   ④ 只有「账号或密码不对」才值得换域名重试；「没激活」这类换域名结果一样，不浪费请求
//
// ★ 三个坑（都实测踩过）：
//   · jsdom 的 userAgent 选项**不生效**（实测仍是 jsdom/24.1.3）→ 必须 beforeParse 里
//     defineProperty 覆盖，否则 guard() 的 jsdom 短路分支直接 return，测了个寂寞。
//   · jsdom 不会真跳转 → 只能在 **显式传入的 VirtualConsole** 的 jsdomError 里看到
//     「Not implemented: navigation」，`dom.virtualConsole` 收不到。
//   · Auth 内部会缓存 supabase 客户端 → 换假客户端必须换窗口（或改缓存），
//     否则请求记在旧窗口的数组里，看着像「一次都没发」。
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const DIR = 'D:/桌面/生产管理客户端/';
const authSrc = fs.readFileSync(DIR + 'auth.js', 'utf8');
const REAL_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const PAGE_URL = 'https://zhangrenleiahhl.github.io/production-mgr/发货计划系统.html';

console.log('被测文件：' + DIR + 'auth.js\n');

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✅ ' + m); } else { fail++; console.log('  ❌ ' + m); } }

// ---------------------------------------------------------------- 静态
console.log('【一】门禁开关与页面接线');

ok(/window\.LOGIN_REQUIRED\s*=\s*true;/.test(authSrc), '★ 门禁已开启（LOGIN_REQUIRED = true）');

const HREF_GUARD = '<script>if(window.Auth)Auth.guard();</script>';
const MUST_BLOCK = ['index.html', 'viewer.html', '发货计划系统.html',
  '物料数据库.html', '数据急救.html', '仪表盘.html', '生产管理客户端.html', '物流大屏.html'];
const MUST_FREE = ['login.html', '物流门口大屏.html', '司机扫码.html'];

MUST_BLOCK.forEach(f => {
  let h = '';
  try { h = fs.readFileSync(DIR + f, 'utf8'); } catch (e) { ok(false, f + ' 读取失败'); return; }
  /* ★ 2026-12-07：订单管理系统.html 自 11 月起用 try{ window.Auth && ... }catch(e){} 写法，
     功能等价（同样未登录跳登录页），旧测试只认字面串导致假红，这里两种写法都认。 */
  const TRY_GUARD = 'try{ window.Auth && window.Auth.guard(); }catch(e){}';
  ok(h.indexOf(HREF_GUARD) >= 0 || h.indexOf(TRY_GUARD) >= 0,
     '★ ' + f + ' 已接门禁（未登录会跳登录页）');
});
MUST_FREE.forEach(f => {
  let h = '';
  try { h = fs.readFileSync(DIR + f, 'utf8'); } catch (e) { ok(false, f + ' 读取失败'); return; }
  ok(h.indexOf(HREF_GUARD) < 0, '  ' + f + ' 故意放行（不挂门禁）');
});

// 扫码页：自己就是登录页（手机号 + 密码），不挂 guard（2026-09-23 口径）
(function () {
  const h = fs.readFileSync(DIR + '扫码.html', 'utf8');
  const live = h.split(/\r?\n/).filter(l => l.indexOf('Auth.guard()') >= 0 && !/^\s*<!--/.test(l));
  ok(live.length === 0, '★ 扫码.html 不挂全站门禁（2026-09-23 起它自己就是「手机号 + 密码」登录页，不必再绕一层）');
  ok(/id="uid"/.test(h) && /id="pwd"/.test(h) && /id="doLogin"/.test(h),
     '  它自己有登录表单（手机号 + 密码 + 登录按钮）');
  ok(/Auth\.login/.test(h), '  登录真的走 Supabase 账号（Auth.login），不再用本机口令表');
})();

console.log('\n【二】账号域名（两个都试，上次成功的优先）');
ok(/INTERNAL_DOMAINS\s*=\s*\[\s*"@neibu\.local"\s*,\s*"@neibu\.fhjd\.com"\s*\]/.test(authSrc),
   '★ 域名清单：[@neibu.local（现网账号所在）, @neibu.fhjd.com]');
ok(/SIGNUP_DOMAIN\s*=\s*"@neibu\.fhjd\.com"/.test(authSrc),
   '★ 注册用带真实顶级域的 @neibu.fhjd.com（API 注册不认 .local）');
ok(/function domOrder\(\)/.test(authSrc) && /localStorage\.getItem\(DOM_LS\)/.test(authSrc),
   '★ domOrder：上次登录成功的域名排最前，少一次无谓请求');
ok(/email:\s*toEmail\(identifier,\s*SIGNUP_DOMAIN\)/.test(authSrc),
   '  signup 真的用了 SIGNUP_DOMAIN');
ok(/if \(msg !== "账号或密码错误"\) return \{ ok: false, msg: msg \};/.test(authSrc),
   '★ 只有「账号或密码错误」才换域名重试（没激活/格式错不浪费请求）');

// ---------------------------------------------------------------- 动态
function mkWin(opts) {
  opts = opts || {};
  const vc = new VirtualConsole();
  const errs = [];
  // ★ 存**原始错误对象**（不是字符串）：断言时要取 e.message / e.type
  vc.on('jsdomError', e => errs.push(e));
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: PAGE_URL,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) { Object.defineProperty(w.navigator, 'userAgent', { value: REAL_UA, configurable: true }); }
  });
  const w = dom.window;
  w.CLOUD_CONFIG = { url: 'https://fake.supabase.co', key: 'fake-key' };
  w.__attempts = [];
  if (opts.acceptFor !== undefined || opts.rejectMsg !== undefined) {
    w.supabase = {
      createClient: () => ({
        auth: {
          signInWithPassword: async ({ email }) => {
            w.__attempts.push(email);
            if (opts.acceptFor && email.indexOf(opts.acceptFor) >= 0) {
              return { data: { user: { id: 'u1', email: email, user_metadata: {} } }, error: null };
            }
            return { data: {}, error: { message: opts.rejectMsg || 'Invalid login credentials' } };
          },
          signOut: async () => ({})
        }
      })
    };
  }
  return { w: w, dom: dom, errs: errs };
}

(async function () {
  console.log('\n【三】登录逻辑（jsdom 里跑真函数 + 假 Supabase）');

  async function runLogin(acceptFor, rejectMsg, box) {
    const b = box || mkWin({ acceptFor: acceptFor, rejectMsg: rejectMsg });
    if (!b.w.Auth) b.w.eval(authSrc);
    const from = b.w.__attempts.length;
    const r = await b.w.Auth.login('13731980421', '31980421');
    return { w: b.w, r: r, attempts: b.w.__attempts.slice(from), all: b.w.__attempts };
  }

  // 场景 1：账号建在 .local（现网真实情况）→ 第一次就成功，只发 1 次请求
  let a = await runLogin('@neibu.local');
  ok(a.r.ok === true, '现网情况（账号在 @neibu.local）能登录成功');
  ok(a.attempts.length === 1 && a.attempts[0] === '13731980421@neibu.local',
     '★ 只请求 1 次，且用的是 @neibu.local（不是先试错域名）');
  ok(a.w.localStorage.getItem('auth_dom_v1') === '@neibu.local', '  记住成功的域名');

  // 场景 2：另一窗口、账号建在 .fhjd.com → 先试 .local 失败，再换域名成功
  a = await runLogin('@neibu.fhjd.com');
  ok(a.r.ok === true, '账号在 @neibu.fhjd.com 也能登录成功（自动换域名）');
  ok(a.attempts.length === 2 && a.attempts[1] === '13731980421@neibu.fhjd.com',
     '★ 两个域名依次尝试，第 2 个命中');
  ok(a.w.localStorage.getItem('auth_dom_v1') === '@neibu.fhjd.com', '  记住这次成功的域名');

  // 场景 3：★ 同一个窗口再登一次 → 上次成功的 .fhjd.com 应排最前
  a = await runLogin(null, null, { w: a.w });
  ok(a.attempts.length >= 1 && a.attempts[0] === '13731980421@neibu.fhjd.com',
     '★ 上次成功的域名下次排最前（实测顺序 ' + a.attempts.join(' → ') + '）');

  // 场景 4：两个域名都不对 → 提示"账号或密码错误"，共 2 次请求
  a = await runLogin(null);
  ok(a.r.ok === false && a.r.msg === '账号或密码错误', '密码不对 → 提示「账号或密码错误」');
  ok(a.attempts.length === 2, '  两个域名都试过（共 2 次请求）');

  // 场景 5：账号没激活 → 只请求 1 次就返回（换域名结果一样，别浪费）
  a = await runLogin(null, 'Email not confirmed');
  ok(a.attempts.length === 1, '★ 账号没激活 → 不换域名重试（只 1 次请求）');
  ok(/激活/.test(a.r.msg), '  提示人话：「' + a.r.msg + '」');

  // 场景 6：toEmail 的边界
  const box6 = mkWin({});
  box6.w.eval(authSrc);
  ok(box6.w.Auth.toEmail('boss@qq.com') === 'boss@qq.com', '★ 直接写邮箱 → 原样用（不拼内部域名）');
  ok(box6.w.Auth.toEmail('13731980421') === '13731980421@neibu.local', '  手机号 → 补 @neibu.local');
  ok(box6.w.Auth.toEmail('  ') === '', '  空白输入 → 空字符串（不拼出个野域名）');

  console.log('\n【四】门禁 guard 行为（没登录 → 跳登录页并先落盘草稿）');
  {
    const b = mkWin({});
    let flushed = false;
    b.w.flushDraft = function () { flushed = true; };
    b.w.eval(authSrc);
    ok(/jsdom/.test(b.w.navigator.userAgent) === false, '  （前置）测试环境 UA 已不是 jsdom，guard 不会短路');
    b.w.Auth.guard();
    ok(flushed === true, '★ 跳登录前先 flushDraft()（未保存的草稿不丢）');
    // ★ jsdom 会拦下跳转，但错误对象里**不带目标 URL**（type='not implemented'，只有 message），
    //   `location.href` 也重定义不了（Cannot redefine property）→ 目标地址只能用源码形状锁。
    ok(b.errs.some(e => /navigation/i.test(String(e && e.message))),
       '★ 真的触发了跳转（jsdom 报 not implemented: navigation）');
    ok(/location\.href\s*=\s*"login\.html\?redirect="\s*\+/.test(authSrc),
       '  跳转地址 = login.html?redirect=...（登录后回原页）');
    ok(/encodeURIComponent\(location\.pathname\.split\("\/"\)\.pop\(\)\s*\+\s*location\.search\)/.test(authSrc),
       '  redirect = 文件名 + 查询串（回跳落在正确页面）');
    // 有会话 → 不跳
    b.w.localStorage.setItem('auth_session_v1', JSON.stringify({ uid: 'u', email: 'a@b.c', name: '张仁磊' }));
    const before = b.errs.length;
    b.w.Auth.guard();
    ok(b.errs.length === before, '★ 已登录 → 不再跳转（不会来回弹）');
    // 会话过期 → 作废并重新拦
    b.w.localStorage.setItem('auth_session_v1', JSON.stringify({ uid: 'u', email: 'a@b.c', name: '张仁磊', exp: Date.now() - 1000 }));
    ok(b.w.Auth.getSession() === null, '★ 会话过期 → 自动作废（当场清掉）');
    const n2 = b.errs.length;
    b.w.Auth.guard();
    ok(b.errs.length > n2, '★ 会话过期后再打开 → 又会被拦到登录页');
  }

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})();
