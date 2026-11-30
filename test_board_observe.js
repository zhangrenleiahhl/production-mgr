/* ============================================================
 * 大屏可观测性验证：状态条「已同步 ✓ 云端 HH:MM:SS」必须随云端数据更新而变化
 * 目的：下次再出现"手机点了大屏不动"，看一眼大屏顶部就能判断
 *       —— 是云端真没收到（时间停住），还是大屏自己坏了（时间在走但内容不对）。
 * ============================================================ */
const fs = require('fs');
const path = require('path');

const MIRROR = 'D:/桌面/生产管理客户端';
const SRC = fs.existsSync(path.join(MIRROR, '发货计划系统.html')) ? MIRROR : __dirname;
const R = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, n, e) => {
  if (c) { pass++; console.log('  ✅ ' + n); }
  else { fail++; console.log('  ❌ ' + n + (e !== undefined ? '  → ' + e : '')); }
};

console.log('\n【大屏云端时间可观测性】');

for (const f of ['物流大屏.html', '物流门口大屏.html']) {
  const s = R(f);
  console.log('\n--- ' + f + ' ---');

  // 1) 变量声明
  ok(/let cloudProgAt = 0;/.test(s), '声明 cloudProgAt（云端时间戳）');
  ok(/let cloudProgAtTxt = "";/.test(s), '声明 cloudProgAtTxt（显示文本）');

  // 2) pullStamp 结果写入时间 —— 必须在 skip 判断之前/之外，确保每轮都更新
  const stampBlock = s.match(/const st2 = await withTimeout\(CloudSync\.pullStamp\(SL\.KEY_PROG\)[^]*?\n\s*\}/);
  ok(!!stampBlock, '能定位 pullStamp 逻辑块');
  if (stampBlock) {
    ok(/Date\.parse\(st2\)/.test(stampBlock[0]), '★ 用 Date.parse 解析云端 updated_at');
    ok(/cloudProgAt = ts/.test(stampBlock[0]), '★ 写入 cloudProgAt');
    ok(/cloudProgAtTxt = new Date\(ts\)/.test(stampBlock[0]), '★ 写入可显示文本');
    // 关键：时间记录不能被 skipProg 条件挡住
    const timePart = stampBlock[0];
    const skipLine = timePart.split('\n').find(l => /skipProg = true/.test(l)) || '';
    const timeLineIdx = timePart.split('\n').findIndex(l => /cloudProgAt = ts/.test(l));
    const skipIdx = timePart.split('\n').findIndex(l => /skipProg = true/.test(l));
    ok(timeLineIdx >= 0 && (skipIdx < 0 || timeLineIdx < skipIdx),
       '★ 云端时间在 skip 判断之前记录（戳未变时也能知道云端最后更新时间）');
  }

  // 3) 状态条显示
  ok(/setSync\("已同步 ✓ 云端 " \+ cloudProgAtTxt, "ok"\)/.test(s),
     '★ 状态条显示「已同步 ✓ 云端 HH:MM:SS」');
  ok(/云端进度数据最后更新于/.test(s), '★ 悬停提示写明云端最后更新时间');
  ok(/未上传成功/.test(s), '★ 提示语点明"停住不动=手机端未上传成功"（给出行动指引）');

  // 4) 显示分支必须排在"网络波动"之后、"普通已同步"之前
  const idxCloud = s.indexOf('else if (cloudProgAtTxt)');
  const idxDegraded = s.indexOf('else if (degraded)');
  const idxPlain = s.indexOf('else { setSync("已同步 ✓ " + t, "ok")');
  ok(idxDegraded >= 0 && idxCloud > idxDegraded, '云端时间分支排在「网络波动」之后（波动时不误导）');
  ok(idxPlain >= 0 && idxCloud < idxPlain, '云端时间分支排在普通「已同步」之前（优先生效）');
}

/* ============================================================
 * 关键行为验证：用真实的 Date.parse 确认云端时间格式可解析
 * ============================================================ */
console.log('\n【云端时间格式可解析性】');
{
  // Supabase updated_at 格式：2026-11-30T04:27:21.949444+00:00
  const samples = [
    '2026-11-30T04:27:21.949444+00:00',
    '2026-11-30T04:27:21.949444Z',
    '2026-11-30T12:27:21.949444+08:00'
  ];
  for (const smp of samples) {
    const ts = Date.parse(smp);
    ok(!isNaN(ts), '可解析：' + smp, String(ts));
  }
  const ts = Date.parse('2026-11-30T04:27:21.949444+00:00');
  const txt = new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  ok(/^\d{2}:\d{2}:\d{2}$/.test(txt), 'toLocaleTimeString 输出 HH:MM:SS 格式：' + txt);
}

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
