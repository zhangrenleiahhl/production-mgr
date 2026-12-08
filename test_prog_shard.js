// 守护「进度数据按月分片」（2026-12-08）：繁忙月出站从~9.6GB降至<5GB，实时性不变
const fs=require('fs'),path=require('path'),vm=require('vm');
const CAND=[process.env.PM_DIR||'',process.cwd(),'D:/桌面/生产管理客户端/'].filter(Boolean);
const DIR=CAND.find(d=>{try{return fs.existsSync(path.join(d,'cloud-sync.js'));}catch(e){return false;}});
if(!DIR){console.error('找不到目录');process.exit(2);}
let pass=0,fail=0;
function ok(c,m,e){if(c){pass++;console.log('  ✅ '+m);}else{fail++;console.log('  ❌ '+m+(e?'  → '+e:''));}}
function read(f){return{t:fs.readFileSync(path.join(DIR,f),'utf8'),b:fs.readFileSync(path.join(DIR,f))};}
function crlf(f){const b=read(f).b;const c=(b.toString('binary').match(/\r\n/g)||[]).length,l=(b.toString('binary').match(/\n/g)||[]).length;return l-c===0;}
function syn(t){try{new vm.Script(t);return true;}catch(e){console.log('    '+e.message);return false;}}

console.log('\n【① cloud-sync.js 分片改造结构】');
const cs=read('cloud-sync.js');
ok(crlf('cloud-sync.js'),'cloud-sync.js 纯 CRLF');
ok(syn(cs.t),'cloud-sync.js 语法通过');
ok(cs.t.includes('const PROG_KEY = "shipping_progress_v1"'),'进度主键定义存在');
ok(cs.t.includes('async function pullResultRaw(key)'),'原始 pullResult 保留为 Raw');
ok(cs.t.includes('async function pullStampRaw(key)'),'原始 pullStamp 保留为 Raw');
ok(cs.t.includes('async function pushRaw(key, value)'),'原始 push 保留为 Raw');
ok(cs.t.includes('pullResultRaw(key), NET_TIMEOUT_MS'),'★ push 护栏拉的是整份（不是分片），防丢历史');
ok(cs.t.includes('function splitProgByMonth(prog)'),'按月拆分函数存在');
ok(cs.t.includes('async function pushShards(prog)'),'分片写入函数存在');
ok(cs.t.includes('ScanLib.mergeProg(r.value, part)'),'★ 分片合并复用 ScanLib.mergeProg（含墓碑）');
ok(cs.t.includes('if (!hasLocal) return pullResultRaw(PROG_KEY)'),'★ 新设备回退整份');
ok(cs.t.includes('rs.every(function(r){ return !r.value; })'),'分片未建立时回退整份');
ok(cs.t.includes('const cutoff = Date.now() - 45 * 24 * 3600 * 1000'),'★ 45天内有更新的历史格子额外进当月分片');
ok(cs.t.includes('Object.keys(shards)){'),'★ 写所有月份分片（历史分片完整保留）');

console.log('\n【② 拆分逻辑正确性（抽出函数实跑）】');
// 抽出辅助函数在沙箱里跑，验证按发货日期归月、格子不丢
const src=cs.t;
const a=src.indexOf('const PROG_KEY = "shipping_progress_v1";');
const b=src.indexOf('async function pushShards(prog)');
const frag=src.slice(a,b);
const sandbox={}; vm.createContext(sandbox);
vm.runInContext(frag+';this.splitProgByMonth=splitProgByMonth;this.monthOfCell=monthOfCell;this.recentMonths=recentMonths;this.mergeProgShards=mergeProgShards;',sandbox);
ok(sandbox.monthOfCell('上海海立|2026-09-15')==='2026-09','rk 日期归月正确（2026-09）');
ok(sandbox.monthOfCell('无日期的格子')==='','无日期格子归空（由调用方归当月）');
const prog={
  i1:{'A|2026-12-01':{s:1,u:1},'A|2026-11-02':{s:2,u:2}},
  i2:{'B|2026-10-15':{s:3,u:3}},
  i3:{'C|2026-12-20':{s:0,rv:5,bz:1}}
};
const sh=sandbox.splitProgByMonth(prog);
ok(!!sh['2026-12'] && !!sh['2026-12'].i1 && !!sh['2026-12'].i1['A|2026-12-01'],'12月格子归到12月分片');
ok(!!sh['2026-11'] && !!sh['2026-11'].i1 && !!sh['2026-11'].i1['A|2026-11-02'],'11月格子归到11月分片');
ok(!!sh['2026-10'] && !!sh['2026-10'].i2,'10月格子归到10月分片');
ok(sh['2026-12'].i3['C|2026-12-20'].bz===1,'★ 墓碑字段 bz 在分片中保留');
let cnt=0;Object.keys(sh).forEach(m=>Object.keys(sh[m]).forEach(o=>cnt+=Object.keys(sh[m][o]).length));
ok(cnt===4,'★ 拆分后格子总数不丢失（4个）',cnt);
const mg=sandbox.mergeProgShards(sh['2026-12'],sh['2026-11']);
ok(!!mg.i1['A|2026-12-01']&&!!mg.i1['A|2026-11-02'],'分片读回合并：同订单跨月格子都在');

console.log('\n【③ 版本联动（所有引用页 bump）】');
const pages=['发货计划系统.html','viewer.html','扫码.html','司机扫码.html','物料数据库.html','物流大屏.html','物流门口大屏.html','皮肤管理.html','订单管理系统.html','库存同步.html'];
let bumped=0;
pages.forEach(f=>{const t=read(f).t;if(t.includes('cloud-sync.js?v=20261208b'))bumped++;else console.log('   未bump:',f);});
ok(bumped===pages.length,'全部 '+pages.length+' 个页面引用已 bump 到 20261208b',bumped+'/'+pages.length);
ok(!read('发货计划系统.html').t.includes('cloud-sync.js?v=20261130a'),'发货页旧版本号已清除');

console.log('\n【④ 暂停页不受影响】');
const cp=read('cloud-pause.js').t;
ok(cp.includes('C.pullResult = offlineResult'),'暂停时 pullResult 被离线桩替换');
ok(cp.includes('C.push = offlineFalse'),'暂停时 push 被离线桩替换');
ok(!cs.t.includes('PROG_KEY')||cs.t.includes('async function push(key, value)'),'分片包装对外仍叫 push/pullResult（暂停桩可覆盖）');

console.log('\n【分片自愈：云端无分片时用本机缓存建立】');
ok(cs.t.includes('分片自愈'),'cloud-sync.js 含分片自愈逻辑');
ok(cs.t.includes('JSON.parse(local)'),'★ 用本机全量缓存建立分片');
ok(cs.t.includes('setTimeout(function(){ try{ pushShards(full); }catch(e){} }, 0)'),'★ 自愈后台异步，不阻塞本次读取');

console.log('\n结果：'+pass+' 通过 / '+fail+' 失败');
process.exit(fail?1:0);
