// 守护：中文输入法组合期暂停全表重算（WPS 式流畅，2026-11-30）
// 用户报障：切换页面后点文本框打字卡、慢机更卡。根因=拼音每敲一个字母都跑全表 recalc+读 scrollHeight 强制重排。
// 修复：scheduleRefresh 在 _imeComposing 时只攒任务不排 rAF；compositionend 重新排一帧统一刷。
const fs = require('fs');
const FILE = 'D:/桌面/生产管理客户端/发货计划系统.html';
const html = fs.readFileSync(FILE, 'utf8');
console.log('被测文件：' + FILE + '\n');

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✅ ' + msg); } else { fail++; console.log('  ❌ ' + msg); } }

const S = html.replace(/\r/g, '');

// 1. 调度器里必须有 _imeComposing 标志声明
ok(/let _rq=0,\s*_rjobs=null,\s*_rqRAF=false,\s*_imeComposing=false/.test(S),
   '调度器声明了 _imeComposing 标志');

// 2. scheduleRefresh 在攒完任务后、排 rAF 前，必须判断 _imeComposing 提前 return
const schedBlock = (S.match(/function scheduleRefresh\(\)\{[\s\S]*?\n\}/) || [''])[0];
ok(/if\(_imeComposing\) return;/.test(schedBlock),
   'scheduleRefresh 组合期提前 return（只攒任务不排 rAF）');
// 顺序：_imeComposing 判断必须在 if(_rq) return 之前
const iIme = schedBlock.indexOf('if(_imeComposing) return;');
const iRq = schedBlock.indexOf('if(_rq) return;');
ok(iIme >= 0 && iRq >= 0 && iIme < iRq,
   '_imeComposing 判断在 rAF 去重判断之前');

// 3. 必须有 compositionstart / compositionend 监听（捕获阶段）
ok(/addEventListener\("compositionstart",\s*\(\)=>\{\s*_imeComposing=true;\s*\}\s*,\s*true\)/.test(S),
   'compositionstart 监听：置 _imeComposing=true');
const endBlock = (S.match(/addEventListener\("compositionend"[\s\S]*?\},\s*true\);/) || [''])[0];
ok(/_imeComposing=false/.test(endBlock), 'compositionend 监听：复位 _imeComposing=false');

// 4. ★关键边界：compositionend 不能直接调 flushRefresh（会因 !_rq 被挡掉），必须重新排帧
ok(/if\(_rjobs\s*&&\s*!_rq\)/.test(endBlock),
   'compositionend 仅在有攒任务且无在途帧时重排（避免 flushRefresh 被 !_rq 挡掉）');
ok(/requestAnimationFrame\(flushRefresh\)/.test(endBlock),
   'compositionend 重新排 requestAnimationFrame 统一刷');
ok(!/\bflushRefresh\(\);\s*\/\/.*一次性做掉/.test(endBlock),
   'compositionend 未错误地直接调用 flushRefresh()');

// 5. 输入法监听在 scheduleRefresh 定义之后（flushRefresh/调度器已就绪）
const iSched = S.indexOf('function scheduleRefresh()');
const iStart = S.indexOf('addEventListener("compositionstart"');
ok(iSched >= 0 && iStart > iSched, 'IME 监听注册在调度器定义之后');

// 6. ★ 2026-11-30 第二轮：物流索引预建（300行打字时 syncLogisticsAll 从 1686ms 降到 ~40ms）
ok(/function syncLogisticsAll\(\)\{[\s\S]*?const idx=\(L && L\.logisticsIndex && DB\.length\) \? L\.logisticsIndex\(DB\) : null;/.test(S),
   'syncLogisticsAll 只建一次物流索引');
ok(/forEach\(tr=>\{ if\(ensureLogistics\(tr, idx\)\) n\+\+; \}\)/.test(S),
   'ensureLogistics 接收预建索引（不再每行重建）');
ok(/function logisticsForCustomer\(customer, idx\)/.test(S) && /function logisticsForRow\(customer, model, idx\)/.test(S),
   'logisticsForCustomer/Row 支持可选预建索引');

// 7. ★ 测高停手防抖（fitTextarea 从逐字母 33 次降到停手 1 次）
ok(/function scheduleFitActive\(ta\)\{/.test(S), '存在 scheduleFitActive 防抖测高函数');
ok(/scheduleFitActive\(ta\); scheduleRefresh\(recalcLite, scheduleMerge, saveDraft\);/.test(S),
   'textarea input 走防抖测高，不再逐字母 fitActiveTextarea');
ok(/_fitActiveTimer=setTimeout\(\(\)=>\{[\s\S]*?if\(_imeComposing\) return;[\s\S]*?fitActiveTextarea\(\);[\s\S]*?\}, 180\)/.test(S),
   '测高 180ms 防抖且组合期不测');

// 8. ★ 合并单元格新增 IME 保护
const mergeBlock = (S.match(/function scheduleMerge\(\)\{[\s\S]*?\n\}/) || [''])[0];
ok(/if\(_imeComposing\) return;/.test(mergeBlock), 'scheduleMerge 组合期不排合并定时器');

// 9. ★ 2026-11-30 第三轮：型号栏 showAC 的 IME 保护（型号栏打字不再逐字母全库匹配+强制布局）
ok(/inp\.addEventListener\("input", \(\)=>\{ if\(_imeComposing\) return; showAC\(inp, tr, true\); \}\)/.test(S),
   '型号栏 input 组合期跳过 showAC（不再逐字母 matchDB 3000条+getBoundingClientRect）');
ok(/getAttribute\("data-f"\)==="model"[\s\S]*?typeof showAC==="function"\) showAC\(ae, row, true\)/.test(endBlock),
   'compositionend 补一次型号待选匹配（Enter/Tab 填入照常可用）');
ok(/if\(_imeComposing \|\| e\.isComposing \|\| e\.keyCode===229\) return;/.test(S),
   '待选 keydown 在输入法选字期直接忽略（Enter/方向键不误操作待选列表）');

// 10. ★ 2026-11-30 第四轮：型号待选列表智能定位（表格底部输入时不再被屏幕截断）
ok(/function placeAC\(input\)\{/.test(S), '存在 placeAC 智能定位函数');
ok((S.match(/placeAC\(input\);/g) || []).length === 3, 'showAC 三处定位都改走 placeAC（含空库/无匹配/有匹配）');
ok(/if\(h && rect\.top-gap-h >= edge\)/.test(S) && /top = rect\.top-gap-h;/.test(S), '★ 上翻优先：默认显示在输入框上方，不挡下方编辑框');
ok(/if\(left\+w>vw-edge\) left=Math\.max\(edge, vw-edge-w\)/.test(S), '水平方向不超出右边界');
ok(/top = Math\.max\(edge, vh-edge-h\);/.test(S), '退化为下弹时贴底保护，列表仍在视口内');
ok(/sc\.scrollTop -= Math\.min\(need, canScrollUp\)/.test(S), '上方不够时向上滚页面腾空间（方向正确）');

// 11. 语法完整性：内联 script 块数量正常（没被补丁破坏结构）
const blocks = (S.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || []).length;
ok(blocks >= 8, '内联 script 块数量正常（' + blocks + ' 个）');

console.log('\n===== test_ime_fluid：' + pass + ' 通过 / ' + fail + ' 失败 =====');
process.exit(fail ? 1 : 0);
