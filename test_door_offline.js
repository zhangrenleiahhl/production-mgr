// 守护「门口大屏独立断网 + 两屏自愈拉长到1小时」（2026-12-08）
const fs=require('fs'),path=require('path'),vm=require('vm');
const CAND=[process.env.PM_DIR||'',process.cwd(),'D:/桌面/生产管理客户端/'].filter(Boolean);
const DIR=CAND.find(d=>{try{return fs.existsSync(path.join(d,'cloud-pause.js'));}catch(e){return false;}});
if(!DIR){console.error('❌ 找不到目录');process.exit(2);}
let pass=0,fail=0;
function ok(c,m,e){if(c){pass++;console.log('  ✅ '+m);}else{fail++;console.log('  ❌ '+m+(e?'  → '+e:''));}}
function read(f){return{t:fs.readFileSync(path.join(DIR,f),'utf8'),b:fs.readFileSync(path.join(DIR,f))};}
function crlfOK(b){const c=(b.toString('binary').match(/\r\n/g)||[]).length,l=(b.toString('binary').match(/\n/g)||[]).length;return l-c===0;}

console.log('\n【① cloud-pause.js 按页面独立配置】');
const cp=read('cloud-pause.js');
ok(crlfOK(cp.b),'cloud-pause.js 纯 CRLF');
ok(cp.t.includes('PAGE_RULES'),'支持按页面独立规则');
ok(cp.t.includes('物流门口大屏.html'),'门口大屏单独规则存在');
ok(cp.t.includes('cloud_pause_off_door_v1'),'门口大屏独立恢复 key（不与订单/库存共用）');
ok(cp.t.includes('silent: true'),'门口大屏静默模式（无角标遮挡）');
ok(cp.t.includes('if (!SILENT)'),'只有非静默页才显示角标');
ok(cp.t.includes('var PAUSED = true;'),'全网默认仍暂停（订单/库存不受影响）');
ok(cp.t.includes('cloud_pause_off_v1'),'原订单/库存 key 仍在');
let syn=true;try{new vm.Script(cp.t);}catch(e){syn=false;console.log('    '+e.message);}
ok(syn,'cloud-pause.js 语法通过');

console.log('\n【② 门口大屏接入与断网】');
const door=read('物流门口大屏.html').t;
ok(door.indexOf('cloud-sync.js')<door.indexOf('cloud-pause.js'),'cloud-pause.js 在 cloud-sync.js 之后加载');
ok(door.includes('cloud-pause.js?v=20261208b'),'引用带版本号');
ok(door.includes('window.__CLOUD_PAUSED__ || document.fullscreenElement'),'离线时 verWatch 跳过（不发外网请求）');
ok(door.includes('本机缓存'),'状态栏有本机缓存文案（断网后正常显示）');
ok(door.includes('loadLocal()'),'断网时从本机缓存加载数据');
ok(door.includes('20261216c'),'APP_VER 已 bump');

console.log('\n【③ 两屏自愈周期 30分钟 → 1小时】');
for(const f of ['物流大屏.html','物流门口大屏.html']){
  const t=read(f).t;
  ok(t.includes('(Date.now() - lastForceProg) >= 3600000'),f+' 自愈周期 3600000ms（1小时）');
  ok(!t.includes('(Date.now() - lastForceProg) >= 1800000'),f+' 旧 1800000 已移除');
  ok(t.includes('每 1 小时'),f+' 注释同步');
  ok(crlfOK(read(f).b),f+' 纯 CRLF');
}

console.log('\n【④ 版本联动】');
const ver=JSON.parse(read('ver.json').t);
ok(ver.door==='20261216c'&&ver.innr==='20261216c','ver.json door/innr = 20261216c',ver.door+'/'+ver.innr);
ok(ver.ship==='20261215h'&&ver.scan==='20261221a'&&ver.drv==='20261215e','其它页面版本已按本轮 bump');

console.log('\n【⑤ 内部大屏仍联网】');
const inner=read('物流大屏.html').t;
ok(!inner.includes('cloud-pause.js'),'★ 内部大屏未引入暂停脚本（保持联网）');

console.log('\n结果：'+pass+' 通过 / '+fail+' 失败');
process.exit(fail?1:0);
