const LS_DB = "shipping_db_v1";

const LS_REC = "shipping_plans_v1";

const LS_DRAFT = "shipping_draft_v1";   // 未发布明细自动草稿，刷新/重开不丢

const LS_ARCHIVE = "shipping_plans_archive_v1"; // 超出保留上限的老发布记录 → 归档（不再直接丢弃）

const LS_SNAP = "shipping_snapshots_v1";        // 关键操作前的自动快照（滚动保留最近 3 份）

const LS_CT = "shipping_custton_v1";            // 客户吨位手动修改值

const LS_DEL = "shipping_plans_del_v1";         // 已删除发布记录的 id 墓碑（防止被别的端同步时"复活"）

const BACKUP_KEYS = [LS_DB, LS_REC, LS_ARCHIVE, LS_DEL, LS_DRAFT, LS_CT, "shipping_fold_dates_v1", "shipping_show_folded_v1"];

const $ = id => document.getElementById(id);

const esc = s => String(s==null?"":s).replace(/[&<>"]/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;"}[c]));



// ===================== 存储安全层 =====================

// ① 写入不再静默失败：localStorage 可能因「空间满 / 被浏览器禁用」写入失败，

//    旧写法 try/catch 吞掉异常，用户以为存上了其实没存 → 统一走 safeSet，失败必提示。

// ② 关键操作自动快照：发布 / 删除记录 / 导入备份 / 云端覆盖 之前先留一份，随时可回滚。

// ③ 超量归档：发布记录超过 200 条时，老记录转入归档区而不是被丢弃。

let _quotaWarned = false;

function safeSet(key, val, quiet){

  try{

    localStorage.setItem(key, val);

    try{ if(window.touchStorageMeter) touchStorageMeter(); }catch(_){}   // 写入后刷新导航栏水位

    return true;

  }

  catch(e){

    if(!quiet && !_quotaWarned){

      _quotaWarned = true;

      try{ toast("⚠ 本地存储写入失败（空间可能已满），请立即到「数据备份」导出文件"); }catch(_){}

    }

    return false;

  }

}

function getSnapshots(){ try{ return JSON.parse(localStorage.getItem(LS_SNAP)) || []; }catch(e){ return []; } }

// 关键操作前留快照。最多 3 份、总体积约 500K 以内；快照本身写不下就安静放弃，绝不影响主流程。

// ★ 2026-10-26 起：发布/删除/清理重复这类操作改存「差量快照」（只记这次动了哪几条），体积从 700K 降到几 KB。

function snapshot(key, tag, delta){

  try{

    const cur = localStorage.getItem(key);

    if(cur == null) return;

    const list = getSnapshots();

    // ★ 差量快照（2026-10-26）：只记「这一次操作新增/移除了哪几条」，体积只有几 KB。

    //   以前「发布前」存的是整份发布记录（700K），几份就吃掉 1M+ —— 存储反复爆满的大头之一。

    //   delta = { add:[这次新增的记录], remove:[这次移除的记录] }；恢复 = 撤掉 add、放回 remove。

    if(delta && delta.mode === "delta"){

      const d = { add:(delta.add||[]), remove:(delta.remove||[]) };

      const dj = JSON.stringify(d);

      list.unshift({ key:key, tag:(tag||"自动"), at:new Date().toISOString(), size:dj.length, mode:"delta", data:dj });

    }

    else list.unshift({ key:key, tag:(tag||"自动"), at:new Date().toISOString(), size:cur.length, data:cur });

    const picked = []; let total = 0;

    for(const s of list){

      if(picked.length >= 3) break;

      if(picked.length > 0 && total + s.size > 500000) break;

      picked.push(s); total += s.size;

    }

    if(!picked.length) return;

    let arr = picked;

    for(let i=0;i<3 && arr.length;i++){

      try{ localStorage.setItem(LS_SNAP, JSON.stringify(arr)); return; }

      catch(e){ if(arr.length <= 1) return; arr = arr.slice(1); }

    }

  }catch(e){}

}

// 恢复到某份自动快照（0 = 最近一份）。恢复前会把「当前数据」也存成一份快照，可再退回来。

async function restoreSnapshot(idx){

  const list = getSnapshots(), s = list[idx|0];

  if(!s){ try{ toast("没有可用的自动快照"); }catch(e){} return false; }

  const when = String(s.at||"").replace("T"," ").slice(0,19);

  // ★ 差量快照 = 精确撤销那一次操作（撤掉这次新增的、放回这次移除的），其它记录一项都不动

  if(s.mode === "delta"){

    let d=null; try{ d=JSON.parse(s.data); }catch(e){ d=null; }

    if(!d){ try{ toast("这份快照无法恢复"); }catch(e){} return false; }

    const adds = Array.isArray(d.add) ? d.add : [];

    const rms  = Array.isArray(d.remove) ? d.remove : [];

    if(!await askConfirm("确定撤销「"+(s.tag||"自动")+"」这一次操作？\n（会撤掉这次新增的 "+adds.length+" 条，把这次移除的 "+rms.length+" 条放回来）\n其它记录一项都不动。\n当前数据会先自动备份一份，可再次恢复。", { title:"撤销这一次操作？", okText:"确定撤销", cancelText:"取消" })) return false;

    snapshot(s.key, "恢复前");

    const addKeys = new Set(adds.map(recKeyOf).filter(Boolean));

    const next = loadRec().filter(r => { const k=recKeyOf(r); return !(k && addKeys.has(k)); });

    const have = new Set(next.map(recKeyOf).filter(Boolean));

    rms.forEach(r => { const k=recKeyOf(r); if(!k || have.has(k)) return; have.add(k); next.push(r); });

    next.sort((a,b)=>(Number(b&&b.id)||0)-(Number(a&&a.id)||0));

    safeSet(s.key, JSON.stringify(next));

    // 放回来的记录原来被打过「删除墓碑」，不摘掉的话下次同步又会被删一遍

    try{ unmarkDeleted(rms.map(r=>r&&r.id).filter(x=>x!=null)); }catch(e){}

    if(window.CloudSync){ markPending(true); flushRec(false); }

    try{ toast("已撤销「"+(s.tag||"自动")+"」，正在刷新…"); }catch(e){}

    setTimeout(()=>location.reload(), 700);

    return true;

  }

  if(!await askConfirm("确定恢复到 "+when+" 的自动快照？\n（快照内容："+(s.tag||"自动")+" · "+(s.key||"")+"）\n当前数据会先自动备份一份，可再次恢复。", { title:"恢复到自动快照？", okText:"确定恢复", cancelText:"取消" })) return false;

  snapshot(s.key, "恢复前");

  safeSet(s.key, s.data);

  if(window.CloudSync){

    // 恢复发布记录后走「合并推送」（只增不减）：恢复本来就是为了找回不见的记录，整份覆盖会把云端别的计划冲掉。

    // 下面 700ms 就会刷新页面，所以先记「待补传」再推 —— 推送被打断也不会留下"本机有、云端没有"的不一致。

    if(s.key === LS_REC){ markPending(true); flushRec(false); }

    else { let v=s.data; try{ v=JSON.parse(v); }catch(e){} CloudSync.push(s.key, v); }

  }

  try{ toast("已恢复到 "+when+"，正在刷新…"); }catch(e){}

  setTimeout(()=>location.reload(), 700);

  return true;

}

// ===== 无损瘦身（2026-11-24）=====
// 归档区每行 20 个字段，大量为空串。存储时省掉空串/null，读取时补回默认值。
// ★ 关键：对外仍是「裸数组」，所有页面 JSON.parse 后 .length/.map/Array.isArray 全部照常工作，
//   读取方本就用 (r.f||"") / num(r.f) 兜底缺字段，零感知。云端协议不动（推送完整对象）。
// ★ pack 幂等：对已精简的数据再 pack 一次结果不变，无需格式标记。
const ARCH_ROW_FIELDS = ["shipdate","customer","code","model","qty","shippt","unit","perbox",
  "ton","tonManual","delivery","box","boxManual","cwt","cwtDeleted","remark",
  "logistics","orderno","logisticsManual","noCar"];
const ARCH_REC_OPT = ["planner","operator","operatedAt","publishedAt","sumQty","sumTon","sumBox","sumSubTon","custTon","fingerprint"];
function _archPackObj(o){
  if(!o || typeof o !== "object") return o;
  const r = {};
  for(const k in o){ if(o[k] !== "" && o[k] !== null && o[k] !== undefined) r[k] = o[k]; }
  return r;
}
function packArchive(arr){
  if(!Array.isArray(arr)) return arr;
  return arr.map(rec=>{
    if(!rec || !Array.isArray(rec.rows)) return rec;
    const out = _archPackObj(rec);
    out.rows = rec.rows.map(r=>_archPackObj(r));
    return out;
  });
}
function unpackArchive(arr){
  if(!Array.isArray(arr)) return arr;
  return arr.map(rec=>{
    if(!rec || !Array.isArray(rec.rows)) return rec;
    const out = {};
    for(const k of ARCH_REC_OPT) out[k] = (k === "custTon" ? {} : "");
    for(const k in rec) out[k] = rec[k];
    out.rows = rec.rows.map(r=>{
      const row = {};
      for(const f of ARCH_ROW_FIELDS) row[f] = (f === "noCar" ? false : "");
      for(const k in r) row[k] = r[k];
      return row;
    });
    return out;
  });
}
function archiveStr(arr){ try{ return JSON.stringify(packArchive(arr)); }catch(e){ return JSON.stringify(arr); } }
function loadArchive(){ try{ return unpackArchive(JSON.parse(localStorage.getItem(LS_ARCHIVE)) || []); }catch(e){ return []; } }

// ★ 归档区「本地热缓存」上限（2026-11-30 存储满根治）：
//   归档是历史发布记录 + 删除留档，云端有「只增不减」护栏（最多 600 条）永久保全，
//   数据急救.html / 看板都从云端读全量 → 本地只需留最近若干条即可，删的是本地副本，历史一条不丢。
//   本地每条约 3.6K，500 条≈1.8M（占满 35% 额度）；裁到 80 条≈290K，一次释放约 1.5M。
const LOCAL_ARCHIVE_KEEP = 80;

// 统一的「本地归档写入」：先按 id 倒序保留最近 LOCAL_ARCHIVE_KEEP 条再写本地。
// 所有写本地归档的路径都走这里，保证本地永远是热缓存；推云端仍用未裁剪的全量数组。
function setLocalArchive(arr){
  if(!Array.isArray(arr)) return false;
  // ★ 必须按 id 倒序取「最新」的 N 条：archiveRecs 把新记录 append 在末尾，
  //   直接 slice(0,N) 会留下最老的、把刚归档的新记录全裁掉（测试抓到）。
  const keep = arr.length > LOCAL_ARCHIVE_KEEP
    ? arr.slice().sort((x,y)=>((Number(y&&y.id)||0)-(Number(x&&x.id)||0))).slice(0, LOCAL_ARCHIVE_KEEP)
    : arr;
  return safeSet(LS_ARCHIVE, archiveStr(keep));
}

function archiveRecs(recs){   // 超出上限的老记录转入归档区（归档区最多 500 条），避免"静默丢数据"

  if(!recs || !recs.length) return;

  const a = loadArchive().concat(recs);

  // ★ 这里以前用裸 setItem + try/catch 吞异常：空间满时归档会「静默失败」，记录真丢且用户毫不知情。

  //   改走 safeSet（quiet：提示信息自己给，更具体），失败必须让用户看见。

  const ok = setLocalArchive(a);   // ★ 本地只留最近 80 条热缓存（云端全量由 syncArchive 保住）

  if(!ok){

    try{ toast("⚠ 本机空间不足，" + recs.length + " 条较早的发布记录无法转入归档，请立即到「数据备份」导出文件"); }catch(e){}

  }

}



// ===================== 发布记录"只增不减"合并 =====================

// 背景：发布记录以前是「谁最后写谁覆盖整份列表」。只要有一端拿的是稍早的旧副本

// （例如发货员端 30 秒才拉一次、或拉取失败退回本地旧数据），它一保存就会把期间

// 新发布的计划整份盖掉 —— 本地和云端同时消失。改成按 id 取并集后就不可能再丢。

function loadDeletedIds(){ try{ const a=JSON.parse(localStorage.getItem(LS_DEL)); return Array.isArray(a)?a:[]; }catch(e){ return []; } }

function markDeleted(id){

  if(id == null) return;

  const a = loadDeletedIds(), s = String(id);

  if(!a.some(x=>String(x)===s)) a.push(s);

  try{ localStorage.setItem(LS_DEL, JSON.stringify(a.slice(-800))); }catch(e){}

}

// ★ 撤销删除时要把「删除墓碑」摘掉，否则下次同步/合并又会把这条当"已删"过滤掉

function unmarkDeleted(ids){

  if(!ids || !ids.length) return 0;

  const a = loadDeletedIds(), set = new Set(ids.map(String));

  const out = a.filter(x => !set.has(String(x)));

  const n = a.length - out.length;

  if(n){ try{ localStorage.setItem(LS_DEL, JSON.stringify(out)); }catch(e){} }

  return n;

}

function recKeyOf(r){ return (r && r.id != null) ? ("i"+r.id) : (r && r.no ? ("n"+r.no) : null); }

// base=云端（底） extra=本地（优先）。两边都有的记录 —— 就地复用本地对象（保住调用方持有的引用），

// 只把客户吨位覆盖表做并集，这样两边各自改的吨位都不会丢。

function mergeRecords(base, extra){

  const map = new Map();

  (base||[]).forEach(r=>{ if(r && r.no!=null) r.no=fixPlanNo(r.no, recShipDate(r)); const k=recKeyOf(r); if(k) map.set(k,r); });

  (extra||[]).forEach(r=>{

    if(r && r.no!=null) r.no=fixPlanNo(r.no, recShipDate(r));

    const k=recKeyOf(r); if(!k) return;

    const b = map.get(k);

    if(b && r){

      try{

        r.custTon = Object.assign({}, b.custTon||{}, r.custTon||{});

        if(b.sumSubTon && !r.sumSubTon) r.sumSubTon = b.sumSubTon;

      }catch(e){}

    }

    map.set(k, r);

  });

  const del = new Set(loadDeletedIds().map(String));

  let out = [...map.values()].filter(r=>!(r && r.id != null && del.has(String(r.id))));

  out.sort((x,y)=>((Number(y && y.id)||0) - (Number(x && x.id)||0)));   // 置顶最新的

  if(out.length > 200){ archiveRecs(out.slice(200)); out = out.slice(0,200); }

  return out;

}



// ===================== 安全推送：先跟云端合并，再上传 =====================

// 以前发布/删除是「把本机这份清单整份推上云」。如果这台电脑是刚用的（本机只有刚发布的

// 那一条），或者开机拉取还没跑完，这一推就把云端上别人的计划全盖掉了 —— 表现就是

// 「新人员一发布，其他几条被删了」。

// 现在统一走这里：拉云端 → 按 id 合并（只增不减、剔除墓碑）→ 写回本机 → 再推合并结果。

// ★ 拉不到云端就绝不推送（那只说明网络不通，不能拿本机这份"可能不完整"的清单去覆盖）。

const LS_PENDING = "shipping_plans_pending_v1";   // 有改动还没推上云（本机私有标记，不参与同步/备份）

function markPending(on){ try{ on ? localStorage.setItem(LS_PENDING,"1") : localStorage.removeItem(LS_PENDING); }catch(e){} }

function isPending(){ try{ return localStorage.getItem(LS_PENDING)==="1"; }catch(e){ return false; } }

// 进度（发货进度看板）也一样：网络抖一下没推上去，得记着下一轮补传，

// 否则用户看到"已预约"，10 秒后又被云端旧数据盖回去，像是改动自己丢了。

const LS_PENDP = "shipping_prog_pending_v1";

function markPenP(on){ try{ on ? localStorage.setItem(LS_PENDP,"1") : localStorage.removeItem(LS_PENDP); }catch(e){} }

function isPenP(){ try{ return localStorage.getItem(LS_PENDP)==="1"; }catch(e){ return false; } }

async function flushRec(silent, prPre){

  const run = () => doFlushRec(silent, prPre);

  __flushChain = __flushChain.then(run, run);      // 串行化：连点两次发布也不会互相盖

  return __flushChain;

}

let __flushChain = Promise.resolve();

// ===================== 归档区同步：先拉云端 → 合并（只增不减）→ 再推 =====================

// 背景：归档区（超出 200 条上限的老记录 + 被删除的记录）以前是「整份 push 到云端」，而且**只推不拉**。

// 于是任何一台「归档比较少」的电脑（比如从没删过东西、归档是空的）一推，

// 就把云端上别的电脑积累的归档整份冲掉 —— 被删的记录从此再也找不回来。

// ★ 2026-09-24 实测：云端删除墓碑已有 45 个，而云端归档只剩 2 条（还是 9/10 的）。

// 现在改成和发布记录一样的「只增不减」：拉云端 → 按 id 并集（本机优先）→ 推合并结果；

// 拉不到云端就**绝不推送**（不能拿本机这份可能不完整的归档去覆盖云端更全的那份）。

let __archChain = Promise.resolve();

/* ★ 规范化比较（2026-12-10）：
   PostgreSQL 的 jsonb 会重排对象 key，所以「逐字节比较」永远判不出「内容相同」→ 跳过上传永远不生效。
   必须用 canonStr（递归排序 key 后再比）。
   ★ 而且必须校验返回值：老引擎 / 测试桩里 CloudSync.canonStr 可能不存在或不返回字符串，
     这时若直接用它的结果比较，两个 undefined 会「相等」→ 误判内容没变 → 跳过上传 → 数据不同步。 */
function cloudNormOf(v){
  const s = (typeof v === "string") ? v : JSON.stringify(v);
  try{
    if (window.CloudSync && typeof CloudSync.canonStr === "function"){
      const r = window.CloudSync.canonStr(s);
      if (typeof r === "string") return r;
    }
  }catch(e){}
  return s;
}

/* ★★★ 2026-12-10 省流量根治（W3）：归档区 2.39MB（线上 348KB）。
   以前每次 flushRec 都做两件重活：
     ① pullResult(LS_ARCHIVE) 拉整份归档（348KB）
     ② CloudSync.push(LS_ARCHIVE, out) → 走合并护栏 → 护栏**又拉一遍**云端归档（再 348KB）
   一次校对 = 约 700KB，30 秒一轮 → 一天就是上百 MB，而且归档几乎从不真变。
   现在：
     · 先查归档戳（1.3KB）。戳没变 + 本机没有新归档条目 → 整轮跳过（不拉不推）。
     · 真要同步时，用 pushDirect 直写（我们已经自己拉过并合并过了，不必让护栏再拉一遍）。
     · 内容与云端一致时也跳过 upsert（免得白改云端戳，连累全站其它端重下计划）。 */
const ARCH_STAMP_KEY = "shipping_archive_stamp_v1";        // 上次同步完成时的云端归档戳
const ARCH_LOCAL_MAXID = "shipping_archive_local_maxid_v1"; // 上次同步时本机归档的最大 id

function archMaxId(arr){
  let m = 0;
  (Array.isArray(arr) ? arr : []).forEach(function(r){ const v = Number(r && r.id)||0; if (v > m) m = v; });
  return m;
}

function syncArchive(){

  const run = async () => {

    if(!window.CloudSync || !CloudSync.ready()) return false;

    const mine = loadArchive();
    const mineMaxId = archMaxId(mine);

    /* ① 先查戳（1.3KB）：云端归档没变 且 本机也没新增归档条目 → 本轮无事可做 */
    let archStamp = null;
    try{
      if (CloudSync.pullStampFresh) archStamp = await CloudSync.pullStampFresh(LS_ARCHIVE);
      else if (CloudSync.pullStamp) archStamp = await CloudSync.pullStamp(LS_ARCHIVE);
    }catch(e){ archStamp = null; }

    let knownStamp = null, knownMaxId = 0;
    try{ knownStamp = localStorage.getItem(ARCH_STAMP_KEY) || null; }catch(e){}
    try{ knownMaxId = parseInt(localStorage.getItem(ARCH_LOCAL_MAXID) || "0", 10) || 0; }catch(e){}

    if (archStamp && knownStamp === archStamp && mineMaxId <= knownMaxId) return true;  // 无变化

    /* ② 真有变化 → 拉整份归档（348KB，只在真变时发生） */
    let got = false, cloud = null;

    try{ const pr = await CloudSync.pullResult(LS_ARCHIVE); if(pr && pr.ok){ got = true; cloud = pr.value; } }catch(e){}

    let cloudArr = [];

    try{ cloudArr = (typeof cloud === "string") ? (JSON.parse(cloud)||[]) : (Array.isArray(cloud)?cloud:[]); }catch(e){ cloudArr = []; }

    const map = new Map();

    cloudArr.forEach(r=>{ if(r && r.no!=null) r.no = fixPlanNo(r.no, recShipDate(r)); const k = recKeyOf(r); if(k) map.set(k, r); });

    mine.forEach(r=>{ const k = recKeyOf(r); if(k) map.set(k, r); });     // 本机优先：刚删进来的新归档必须留住

    let out = [...map.values()].sort((x,y)=>((Number(y && y.id)||0) - (Number(x && x.id)||0)));

    if(out.length > 500) out = out.slice(0, 500);

    // ★ 写本地只留最近 80 条（热缓存，省空间）；推云端仍用完整 out（全量历史不被裁）。
    //   out 已按 id 倒序（最新在前），setLocalArchive 内部再裁一次，幂等。
    setLocalArchive(out);

    if(!got) return false;                        // 没拉到 → 只写本机，不推（避免冲掉云端更全的归档）

    /* ③ 本地精确复刻护栏的合并结果（护栏 = union(云端, 本地) 后 slice(-600)）。
          以前 push 走护栏 → 护栏会**再拉一遍** 2.39MB（线上 348KB），
          一次校对白烧 348KB×2。这里我们自己算出同样的结果，改用 pushDirect 直写，
          数据与护栏完全一致，却只拉一次。 */
    const m2 = new Map();
    cloudArr.forEach(r=>{ const k = recKeyOf(r); if(k) m2.set(k, r); });
    out.forEach(r=>{ const k = recKeyOf(r); if(k) m2.set(k, r); });
    const mergedArch = [...m2.values()].slice(-600);

    /* ④ 内容与云端一致 → 绝不 upsert（免得白改云端戳，连累全站其它端重下计划）。
          比较前先按 id 倒序排序：云端存的是「并集插入顺序」，本机算的是「id 倒序」，
          同一批数据顺序可能不同，直接比字符串会误判成「变了」。 */
    const byIdDesc = (a)=> (Array.isArray(a)?a.slice():[]).sort((x,y)=>((Number(y&&y.id)||0)-(Number(x&&x.id)||0)));
    const mergedNorm = cloudNormOf(byIdDesc(mergedArch));
    const cloudNorm  = cloudNormOf(byIdDesc(cloudArr));
    if (mergedNorm === cloudNorm){
      try{ if (archStamp){ localStorage.setItem(ARCH_STAMP_KEY, archStamp); localStorage.setItem(ARCH_LOCAL_MAXID, String(mineMaxId)); } }catch(e){}
      return true;
    }

    /* ⑤ 直写（不走护栏）：合并结果已由我们自己算好，护栏再拉一遍纯属浪费。 */
    let ok = false;
    try{
      if (window.CloudSync && typeof CloudSync.pushDirect === "function"){
        const r = await CloudSync.pushDirect(LS_ARCHIVE, mergedArch);
        /* r === undefined 表示这台设备上的引擎没有 pushDirect（老引擎/桩）→ 回退走护栏 push */
        ok = (r !== undefined && r !== null) ? !!r : await CloudSync.push(LS_ARCHIVE, mergedArch);
      }else{
        ok = await CloudSync.push(LS_ARCHIVE, mergedArch);
      }
    }catch(e){ ok = false; }

    /* ⑤ 记下本次同步的云端戳（push 后云端戳已变，必须拿真值），下轮才能正确跳过 */
    if (ok){
      let st2 = archStamp;
      try{ if (CloudSync.pullStampFresh) st2 = await CloudSync.pullStampFresh(LS_ARCHIVE) || archStamp; }catch(e){}
      try{ if (st2){ localStorage.setItem(ARCH_STAMP_KEY, st2); localStorage.setItem(ARCH_LOCAL_MAXID, String(mineMaxId)); } }catch(e){}
    }

    return ok;

  };

  __archChain = __archChain.then(run, run);

  return __archChain;

}

async function doFlushRec(silent, prPre){

  if(!window.CloudSync || !CloudSync.ready()){ markPending(true); return false; }

  let cloud = null;

  // ★ 用 pullResult 拿「本次拉取自己的结果」。

  //   以前用引擎的 lastPullFailed 判断——那是全局共享状态，页面上任何一个

  //   别的拉取（60 秒自动校对、切回前台、发货员端轮询…）成功都会把它刷成 false。

  //   于是「这次我没拉到」被误判成「云端真的没有这条」→ 拿本机那份不完整的清单推上去，

  //   把云端上别人发布的计划整份盖掉。而且只在恰好有并发拉取成功时才发生 —— 所以是「有时候」。

  // ★★ 2026-12-10 省流量：调用方（自动校对）刚拉过同一份云端计划 → 直接复用那份结果，
  //   不要再拉一遍 922KB。以前一轮校对要拉两遍（自己一遍 + flushRec 一遍）= 1.8MB。

  let pr = null;

  if (prPre && typeof prPre === "object" && typeof prPre.ok !== "undefined"){

    pr = prPre;

  }else{

    try{ pr = await CloudSync.pullResult(LS_REC); }catch(e){ pr = null; }

  }

  if(!pr || !pr.ok){ markPending(true); return false; }    // 拉不到 → 只记一笔待补传，绝不覆盖云端

  cloud = pr.value;

  if(cloud === null) cloud = [];                           // 云端确实还没有这条（首次使用）→ 以本机为准建起来

  let cloudArr = [], localArr = [];

  try{ cloudArr = (typeof cloud==="string") ? (JSON.parse(cloud)||[]) : (Array.isArray(cloud)?cloud:[]); }catch(e){ cloudArr = []; }

  try{ localArr = loadRec(); }catch(e){ localArr = []; }

  let merged = null;

  try{ merged = mergeRecords(cloudArr, localArr); }catch(e){ merged = null; }

  if(!merged){ markPending(true); return false; }        // 合并出错 → 宁可不推，也不拿本机这份去覆盖

  const mergedStr = JSON.stringify(merged);

  if(mergedStr !== JSON.stringify(localArr)){            // 云端独有的记录先落到本机

    safeSet(LS_REC, mergedStr);

    try{ renderRecords(); }catch(e){}
    try{ if(typeof progOpen !== "undefined" && progOpen) renderBoard(); }catch(e){}

  }

  let ok = false;

  /* ★★★ 2026-12-10 根治「全站自激重下计划」（W5）：
     upsert 一定会刷新云端 updated_at → 云端戳一变，
     扫码页 / 司机页 / 大屏 / 看板 全部判定「云端变了」→ 各自重下 116KB 计划全文。
     计划一天也变不了几次，却被反复 upsert（每次校对都推一遍）→ 戳一直变 → 全站一直重下。
     现在：合并结果与云端**内容完全一致**时直接跳过 upsert（ok=true，本机已是最新）。
     ★ 比较必须用规范化串（canonStr）：PostgreSQL jsonb 会重排对象 key，
       逐字节比较永远不相等 → 跳过永远不生效（这正是以前踩的坑）。 */
  const mergedNorm = cloudNormOf(merged);
  const cloudNorm  = cloudNormOf(cloudArr);
  if (mergedNorm === cloudNorm){
    ok = true;                                  // 内容没变 → 绝不 upsert（戳保持稳定）
  }else{
    try{ ok = await CloudSync.push(LS_REC, merged); }catch(e){ ok = false; }
  }

  try{ CloudSync.push(LS_DEL, loadDeletedIds()); }catch(e){}       // 墓碑一起同步，删掉的不会被别的端"复活"

  try{ await syncArchive(); }catch(e){}   // 归档一起同步（★ 必须"先拉再合并"，别整份覆盖，见 syncArchive 注释）

  markPending(!ok);

  if(!ok && !silent){ try{ toast("⚠ 没能同步到云端，已存本机，稍后自动补传"); }catch(e){} }

  return ok;

}



const PLAN_APPLIED_KEY = "shipping_plans_applied_ship_v1";  /* ★ 2026-11-10：本页私有、和「本机发布记录内容」绑定的云端版本戳 */

// ===================== 与云端"校对并同步"（人工一键 / 每 20 秒自动） =====================

// 作用：把云端的删除墓碑并过来 → 双向合并（只增不减）→ 本机补全 → 推回云端。

// 只要两边条数不一致（例如本机有记录没传上去），就会被发现并追平 —— 避免"编辑器和发货员看到的不是同一份"。

async function reconcileNow(manual, force){

  if(!window.CloudSync || !CloudSync.ready()){

    if(manual){ try{ toast("这个页面没有连上云端，请刷新后重试（或看右上角状态）"); }catch(e){} }

    return false;

  }

  let cloud = null;

  let pr2 = null;                                  // ★ 同上：用 pullResult 取本次结果，不用全局共享状态

  /* 省流量（2026-10-12）：自动校对先查「计划戳」，没变就只并墓碑、不下载计划全文（每次几百 KB，60 秒一轮很可观） */

  let recStamp = null;

  /* ★ 性能（2026-10-19）：墓碑探针与计划戳并行发起（原来先等戳再拉墓碑，白等一个往返）。
     墓碑在「戳没变 / 戳变了」两条路径里都要用，提前并行拉好，两条路共用同一个 promise。 */
  /* ★ 省流量（2026-12-08）：墓碑全文每 20 秒必拉太费（3.4KB×1800轮/天）；
     改成先查墓碑戳（48B），戳没变就不下载全文。墓碑本身极少变，只有删除记录时更新。
     强制同步(manual/force)或查不到戳时仍拉全文，保证不漏合并别人的删除。 */
  /* ★★★ 省流量（2026-12-10）：墓碑戳 + 计划戳原来是**串行两次请求**（先 await 墓碑戳、
     再 await 计划戳），白等一个往返且多发一次请求（每次出站约 1.3KB）。
     现在合成一次 pullStamps([墓碑, 计划])：1 个请求、1 个往返，
     且走 cloud-sync 的跨标签共享缓存（同机多开标签时 0 请求）。 */
  let pDelCloud;
  let dStamp = null;
  if(CloudSync.pullStamps){
    try{
      const m = await Promise.race([
        CloudSync.pullStamps([LS_DEL, LS_REC]),
        new Promise(r=>setTimeout(()=>r(null), 6000))
      ]);
      if(m){
        dStamp = m[LS_DEL] || null;
        recStamp = m[LS_REC] || null;
      }
    }catch(e){}
  }else{
    /* 老引擎兜底：没有 pullStamps 就退回逐个查（行为不变） */
    if(CloudSync.pullStamp){
      try{ dStamp = await Promise.race([ CloudSync.pullStamp(LS_DEL), new Promise(r=>setTimeout(()=>r(null), 6000)) ]); }catch(e){}
      try{ recStamp = await CloudSync.pullStamp(LS_REC); }catch(e){ recStamp = null; }
    }
  }
  if(CloudSync.pullStamp){
    const cached = localStorage.getItem("shipping_del_stamp_v1");
    if(dStamp && cached === dStamp && !manual && !force){
      pDelCloud = Promise.resolve(null);   // 戳没变：墓碑全文跳过（本地已合并过）
    }else{
      pDelCloud = CloudSync.pull(LS_DEL).then(function(v){
        if(dStamp && v !== null){ try{ localStorage.setItem("shipping_del_stamp_v1", dStamp); }catch(e){} }
        return v;
      }, function(){ return null; });
    }
  }else{
    pDelCloud = CloudSync.pull(LS_DEL).then(function(v){ return v; }, function(){ return null; });
  }

  /* ★★ 2026-12-10 治「整份拉 922KB 变成每 20 秒一次」：
     共享戳 shipping_plans_stamp_v1 会被扫码页/司机页/看板改写，
     别人改一次 → 这里就判定「云端变了」→ 整份拉 922KB 计划（实测几十秒一轮，几 GB/天）。
     改用本页私戳 PLAN_APPLIED_KEY（只跟「本机已应用的那份内容」绑定），
     共享戳只写不读，别人怎么改都不影响本页的跳过判断。 */
  let appliedShip = null;
  try{ appliedShip = localStorage.getItem(PLAN_APPLIED_KEY); }catch(e){}
  if(!manual && !force && recStamp && !isPending() && appliedShip === recStamp && !(window.ScanLib && window.ScanLib.planCacheSuspect && window.ScanLib.planCacheSuspect())){

    try{

      const cd2 = await pDelCloud;

      if(cd2 && Array.isArray(cd2) && cd2.length){

        const mine2 = loadDeletedIds(), set2 = new Set(mine2.map(String));

        cd2.forEach(x=>{ if(!set2.has(String(x))){ set2.add(String(x)); mine2.push(x); } });

        try{ localStorage.setItem(LS_DEL, JSON.stringify(mine2.slice(-800))); }catch(e){}

      }

    }catch(e){}

    /* ★ 2026-12-10：短路也要把私戳续上。私戳不落 → 永远是 null → 只能靠共享戳兜底，
       而共享戳会被别的页面改写 → 私戳的保护形同虚设（实测 shipApplied=null）。
       recStamp 就是云端当前戳，也就是「本机已应用的那份内容」对应的戳。 */
    try{ localStorage.setItem(PLAN_APPLIED_KEY, recStamp); localStorage.setItem("shipping_plans_stamp_v1", recStamp); }catch(e){}

    return true;                                   // 计划没变：本轮无事可做（墓碑已并）

  }

  try{ pr2 = await CloudSync.pullResult(LS_REC); }catch(e){ pr2 = null; }

  /* ★★ 2026-12-10：拉过全文后把**私戳**也落上（原来只落共享戳）。
     不落私戳的话，下一轮 2342 行的短路条件（私戳 === recStamp）永远不成立 →
     每轮都重拉 922KB 计划全文（实测 20~30 秒一轮，一天几 GB）。 */
  if(pr2 && pr2.ok && recStamp){
    try{ localStorage.setItem("shipping_plans_stamp_v1", recStamp); localStorage.setItem(PLAN_APPLIED_KEY, recStamp); }catch(e){}
  }

  if(!pr2 || !pr2.ok){

    if(manual){ try{ toast("暂时连不上云端，请稍后再试"); }catch(e){} }

    return false;

  }

  cloud = pr2.value;

  if(cloud === null) cloud = [];                   // 云端确实还没有这条

  const cloudArr = Array.isArray(cloud) ? cloud : [];

  if(window.ScanLib && window.ScanLib.notePlanCloud) window.ScanLib.notePlanCloud(cloudArr.length);

  const before = loadRec().length;

  // 先把云端的墓碑并到本机（取并集），否则会把别人删掉的记录又推回去

  try{

    const cd = await pDelCloud;

    if(cd && Array.isArray(cd) && cd.length){

      const mine = loadDeletedIds(), set = new Set(mine.map(String));

      cd.forEach(x=>{ if(!set.has(String(x))){ set.add(String(x)); mine.push(x); } });

      try{ localStorage.setItem(LS_DEL, JSON.stringify(mine.slice(-800))); }catch(e){}

    }

  }catch(e){}

  /* ★ 2026-11-10：条数相等 ≠ 内容一致。A 端新增 1 条、B 端删 1 条时条数仍相等，
     以前直接 return，会把别人刚发布的发货计划永远挡在本机之外（大屏有、看板没有）。
     改成按 id 查「云端有、本机没有」，缺一条就继续合并。 */
  if(!manual && !force && !isPending()){
    try{
      const mineK = new Set(loadRec().map(function(r){ return String((r && (r.id != null ? r.id : r.no)) || ""); }));
      const missing = cloudArr.some(function(r){ return r && !mineK.has(String((r.id != null ? r.id : r.no) || "")); });
      if(!missing) return true;
    }catch(e){}
  }

  /* ★ 2026-12-10 省流量：把刚拉到的云端计划（pr2）直接交给 flushRec 复用，
     不要再拉一遍 922KB（以前一轮校对拉两遍 = 1.8MB，20~30 秒一轮就是几 GB/天）。 */
  const ok = await flushRec(true, pr2);

  if(manual){

    const after = loadRec().length;

    try{ toast("校对完成：本机 " + before + " 条 ｜ 云端 " + cloudArr.length + " 条 ｜ 合并后 " + after + " 条"

      + (ok ? " · 已同步到云端 ✓" : " · 未上传，已记待补传（稍后自动重试）")); }catch(e){}

  }

  /* ★ 2026-12-09 止血：flushRec 已 push 计划/墓碑/归档 → 云端 updated_at 变成新戳。
     以前这里回写 push 前读到的 recStamp（旧戳）→ 30 秒自动校对下一轮必然判定「云端变了」
     → 整份拉+整份推（计划925KB+归档2.5MB+墓碑 ≈6MB/轮，30~80 秒一轮 ≈100MB/小时）。
     push 成功后重读云端真戳再写回两个 key，戳稳定后发货页/大屏/扫码/viewer 全部跳过全文。 */
  if(ok){
    let stampAfter = null;
    /* ★ 必须拿**真值**（2026-12-10）：push 之后云端戳已经变了，
       走共享缓存会拿到 push 之前的旧戳 → 下一轮又判定「云端变了」→ 自激回归。
       所以用 pullStampFresh 强制绕过缓存读云端此刻的真实戳。 */
    try{
      const fr = (CloudSync.pullStampFresh ? CloudSync.pullStampFresh(LS_REC) : CloudSync.pullStamp(LS_REC));
      stampAfter = await Promise.race([ fr, new Promise(r=>setTimeout(()=>r(null),6000)) ]);
    }catch(e){}
    const useStamp = stampAfter || recStamp;
    try{ if(useStamp){ localStorage.setItem(PLAN_APPLIED_KEY, useStamp); localStorage.setItem("shipping_plans_stamp_v1", useStamp); } }catch(e){}
  }
  try{ if(typeof progOpen !== "undefined" && progOpen) renderBoard(); }catch(e){}

  return ok;

}

/* ★ 2026-11-10：自动校对统一排队。5 秒探测 / 20 秒校对 / 切回前台 可能同时触发，
   并发 reconcile 会重复拉全文、重复 push，写库和流量都放大；超时 30s 防止弱网把链挂死。 */
let __recChain = Promise.resolve();
function reconcileSafe(manual, force){
  const run = () => {
    let t = 0;
    const guard = new Promise(res => { t = setTimeout(() => res(false), 30000); });
    return Promise.race([
      Promise.resolve().then(() => reconcileNow(manual, force)),
      guard
    ]).catch(() => false).finally(() => clearTimeout(t));
  };
  __recChain = __recChain.then(run, run);
  return __recChain;
}

/* ★ 2026-11-10 实时协作核心：
   以前「发货进度」看板每 10 秒只拉进度(shipping_progress_v1)，可显示的发货单来自本机
   发布记录(shipping_plans_v1)，只靠 60 秒一次的云端校对更新 —— 大屏 3 秒就看到新发货，
   看板却要等很久甚至一直不出现。现在每 10 秒探一次计划戳：只要云端版本 ≠ 本机已应用
   版本，立刻强制校对全文并重画。戳查不到（弱网）时每 2 分钟强制全文兜底，任何错配都自愈。 */
let planProbeBusy = false, lastPlanForce = 0;
async function planProbe(batch){
  if(planProbeBusy) return;
  planProbeBusy = true;
  try{
    if(!(window.CloudSync && CloudSync.ready())) return;
    let st = null;
    try{
      if (batch && typeof batch.then === "function"){
        const m = await Promise.race([
          batch,
          new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 6000))
        ]);
        st = (m && m[LS_REC]) || null;
      }else if (typeof CloudSync.pullStamp === "function"){
        st = await Promise.race([
          CloudSync.pullStamp(LS_REC),
          new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 6000))
        ]);
      }else return;
    }catch(e){ st = null; }
    let applied = null; try{ applied = localStorage.getItem(PLAN_APPLIED_KEY); }catch(e){}
    const due = !st ? (Date.now() - lastPlanForce > 120000) : (applied !== st);
    if(!due) return;
    lastPlanForce = Date.now();
    await reconcileSafe(false, true);
    /* ★ 2026-12-09 省流量根治：force 校对内部会 push 计划 → 云端戳变成新值；
       reconcileNow 里写入的 PLAN_APPLIED_KEY 是 push 之前拿到的旧戳。
       不补这一下，下一轮 probe 必然判定「别人改了」→ 每轮整份推送
       （计划 925KB + 归档 2.5MB + 两次合并拉取 ≈ 6MB），一天能白烧几百 MB。 */
    let st2 = null;
    /* ★ 必须拿**真值**（2026-12-10）：这里要的是 push 之后云端此刻的真实戳，
       走共享缓存会拿到 push 之前的旧值 → 判定「云端又变了」→ 每轮整份推送自激。
       所以用 pullStampFresh 强制绕过缓存。 */
    try{
      const fr = (CloudSync.pullStampFresh ? CloudSync.pullStampFresh(LS_REC) : CloudSync.pullStamp(LS_REC));
      st2 = await Promise.race([ fr, new Promise(r=>setTimeout(()=>r(null), 6000)) ]);
    }catch(e){}
    if (st2){ try{ localStorage.setItem(PLAN_APPLIED_KEY, st2); }catch(e){} }
    try{ if(typeof progOpen !== "undefined" && progOpen) renderBoard(); }catch(e){}
  } finally{ planProbeBusy = false; }
}

/* ★★★ 省流量（2026-12-10）：planProbe 的周期 20s → 30s，与 reconcileNow 对齐。
   两者查的是**同一个键**（LS_REC 计划戳），周期对齐后必然落在同一个 10 秒缓存窗口里
   → 同机多开标签时后查的那个直接 0 请求复用。
   实时性不受影响：reconcileNow 本身也在查同一个戳、也会在戳变化时拉全文，
   「发现别人改了计划」的能力完全保留。 */
setInterval(()=>{ try{ if(!document.hidden) reconcileSafe(false); }catch(e){} }, 30000);   // 2026-12-09：20s->30s（免费版 5GB 流量：戳请求按次计费，30s 足够）

document.addEventListener("visibilitychange", ()=>{ try{ if(!document.hidden){ reconcileSafe(false); planProbe(); } }catch(e){} });



// ===================== 清理「内容完全相同」的重复发布记录 =====================

// 同一批货被发了两次（单号不同、内容一模一样）时，只保留最新的一条，重复的转入归档并打删除墓碑。

function findDupRecs(){

  const seen = new Set(), dups = [];

  loadRec().forEach(r=>{

    const f = r && r.fingerprint;

    if(!f) return;                                   // 老记录没有指纹，不动它

    // ★ 分组键带上"计划员"：内容相同但由不同人发布，很可能是两笔真实业务

    //   （同一客户/同一型号的正常重复发货），绝不能当成"重复记录"删掉。

    const key = String(r.planner||"") + "\u0000" + f;

    if(seen.has(key)) dups.push(r); else seen.add(key);

  });

  return dups;

}

async function cleanDupRecs(){

  const dups = findDupRecs();

  if(!dups.length){ try{ toast("没有发现重复的发布记录"); }catch(e){} return; }

  const lines = dups.map(r=>"· "+(r.no||"?")+((window.ScanLib&&window.ScanLib.planNameOf(r))?("（"+window.ScanLib.planNameOf(r)+"）"):"")+"　"+(r.publishedAt||"")).join("\n");

  if(!await askConfirm("发现 "+dups.length+" 条【同一计划员】内容完全相同的重复记录：\n\n"+lines+"\n\n将保留最新的一条，这几条重复的转入归档（可从备份文件或自动快照取回）。\n\n确定清理吗？", { title:"清理重复记录？", okText:"确定清理", cancelText:"取消" })) return;

  snapshot(LS_REC, "清理重复前", {mode:"delta", add:[], remove:dups});

  const dupIds = new Set(dups.map(r=>String(r.id)));

  dups.forEach(r=>{ if(r && r.id!=null) markDeleted(r.id); });

  archiveRecs(dups);

  safeSet(LS_REC, JSON.stringify(loadRec().filter(r=>!(r && r.id!=null && dupIds.has(String(r.id))))));

  try{ renderRecords(); }catch(e){}

  flushRec(true);

  toast("已清理 "+dups.length+" 条重复记录（已归档，可恢复）");

}



// 顶部导航栏动态时钟（精确到秒）

(function(){

  function pad(n){return String(n).padStart(2,"0");}

  function updateClock(){

    const clock=$("clock"); if(!clock) return;

    const now=new Date();

    const dateEl=clock.querySelector(".date");

    const timeEl=clock.querySelector(".time");

    const ds=now.getFullYear()+"/"+pad(now.getMonth()+1)+"/"+pad(now.getDate());

    const ts=pad(now.getHours())+":"+pad(now.getMinutes())+":"+pad(now.getSeconds());

    if(dateEl && dateEl.textContent!==ds) dateEl.textContent=ds;   // ★ 值没变就不动 DOM

    if(timeEl && timeEl.textContent!==ts) timeEl.textContent=ts;

  }

  if($("clock")){

    updateClock();

    // ★ 性能：① 对齐到整秒触发（原来固定 1 秒一次的漂移会累积成重复渲染）；

    //          ② 切到后台就不再跑（后台标签页每秒刷时钟纯属浪费）。

    let __clockTimer=0;

    const tick=()=>{

      clearTimeout(__clockTimer);

      if(document.hidden) return;

      updateClock();

      __clockTimer=setTimeout(tick, 1000-(Date.now()%1000)+5);

    };

    tick();

    document.addEventListener("visibilitychange", ()=>{ if(!document.hidden) tick(); });

  }

})();

// ===================== 「非本系统」占用识别 =====================

// 浏览器是按「网址」分配存储额度的，不按页面 —— 同一个网址下别的工具（答题助手、

// 自动排产系统…）的数据会和发货系统挤在同一份额度里。下面把不属于本套系统的键挑出来，

// 让用户一眼看清是谁在占地方。★ 清理永远「先导出备份、再删除」，绝不静默清数据。

const OWN_KEY_PREFIX = ["shipping_", "order_mgmt_", "omg_"];  // ★ omg_=订单管理系统（含南区库库存），不可当外来清理

const OWN_KEYS = ["last_client_tab", "last_backup", "auto_backup", "cloud_stamp_cache_v1"];

const FOREIGN_KEEP_DEFAULT = { "auto_sched_v2": 1 };   // 可能还在别的工具里用着 → 默认不勾

const LEGACY_KEYS = { "shipping_schedule_v1": 1 };     // 旧版排产表功能已删除，数据属于残留

// 冗余留底：云端来数据覆盖本机前，cloud-sync 会先把本机旧值存一份到 key+"__bak"；

// 云端数据明显偏少被拒绝时，把云端那份存到 key+"__cloud"。体积和主键一样大。

// 能删（不影响运行），但删掉就失去"那次覆盖"的回退底 → 默认不勾。

// ★ 冗余留底的识别口径（2026-10-26）

//   以前是一张写死的名单（REDUNDANT_KEYS），漏掉了 shipping_plans_archive_v1_bak、

//   shipping_db_v1_cloud 等变体 → 清理面板认不出它们，用户「清完没几天又满」。

//   现在改成「后缀 + 基础键属于本系统」，与 数据急救.html 的 rBaseOf 完全同一口径。

const REDUNDANT_SUFFIX = /(__bak|_bak|__cloud|_cloud)$/;

function redundantBaseOf(k){

  if(typeof k !== "string") return null;

  const m = k.match(REDUNDANT_SUFFIX);

  return m ? k.slice(0, k.length - m[0].length) : null;

}

function isRedundantKey(k){

  const b = redundantBaseOf(k);

  if(!b) return false;

  if(OWN_KEYS.indexOf(b) >= 0) return true;

  return OWN_KEY_PREFIX.some(p => b.indexOf(p) === 0);

}

// 留底的中文名：基础键名 + 「覆盖留底 / 被拒的云端旧数据」

function redundantLabelOf(k){

  const b = redundantBaseOf(k); if(!b) return ("未知： " + k);

  const base = STORE_LABELS[b] || b;

  return base + (/cloud$/.test(k) ? " · 被拒的云端旧数据" : " · 覆盖留底");

}

const FOREIGN_LABELS = {

  "shipping_schedule_v1":"旧版排产表 · 残留数据",

  "auto_sched_v2":"生产自动排产系统 · 存档",

  "answer_helper_bank_v2":"答题助手 · 题库",

  "answer_helper_floating_pos":"答题助手 · 悬浮窗位置",

  "answer_helper_first_run_v2":"答题助手 · 使用提示",

  "shipping_db_v1__bak":"物料库 · 覆盖留底",

  "shipping_db_v1_bak":"物料库 · 覆盖留底",

  "shipping_db_v1__cloud":"物料库 · 被拒的云端旧数据",

  "shipping_db_v1_cloud":"物料库 · 被拒的云端旧数据",

  "shipping_plans_v1__bak":"发布记录 · 覆盖留底",

  "shipping_plans_v1_bak":"发布记录 · 覆盖留底",

  "shipping_plans_v1__cloud":"发布记录 · 被拒的云端旧数据",

  "shipping_plans_v1_cloud":"发布记录 · 被拒的云端旧数据"

};

function isOwnKey(k){

  if(LEGACY_KEYS[k]) return false;      // 旧版残留 → 可清理

  if(isRedundantKey(k)) return false;   // 冗余留底 → 可清理

  if(OWN_KEYS.indexOf(k) >= 0) return true;

  return OWN_KEY_PREFIX.some(p => k.indexOf(p) === 0);

}

function storeSizeText(n){ return n >= 1024 ? (n/1024).toFixed(0) + " K" : String(n); }

function foreignEntries(){

  const out = [];

  try{

    for(let i=0;i<localStorage.length;i++){

      const k = localStorage.key(i); if(!k) continue;

      if(isOwnKey(k)) continue;

      const n = k.length + (localStorage.getItem(k)||"").length;

      if(n <= 0) continue;

      const red = isRedundantKey(k);

      out.push({ k:k, n:n, label:FOREIGN_LABELS[k] || redundantLabelOf(k),

        kind: red ? "redundant" : "foreign",

        keep: !!FOREIGN_KEEP_DEFAULT[k] });   // ★ 留底不再默认不勾：它现在只存「会丢的那几条」，量很小，清掉才是真腾空间

    }

  }catch(e){}

  out.sort((a,b)=>b.n-a.n);

  return out;

}

// 把要清掉的键原样打包成 JSON 下载 —— 数据急救.html 可直接导入还原

function downloadStoreBackup(items){

  const obj = { __meta:{ exportedAt:new Date().toISOString(), from:"发货计划系统 · 清理非本系统占用" } };

  items.forEach(o=>{ try{ obj[o.k] = localStorage.getItem(o.k); }catch(e){} });

  try{

    const d = new Date(), p = n => String(n).padStart(2,"0");

    const name = "存储备份_" + d.getFullYear() + p(d.getMonth()+1) + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes()) + ".json";

    const blob = new Blob([JSON.stringify(obj)], { type:"application/json" });

    const a = document.createElement("a");

    a.href = URL.createObjectURL(blob); a.download = name;

    document.body.appendChild(a); a.click(); document.body.removeChild(a);

    setTimeout(()=>{ try{ URL.revokeObjectURL(a.href); }catch(e){} }, 8000);

    return name;

  }catch(e){ return ""; }

}

async function openForeignClean(){

  const items = foreignEntries();

  if(!items.length){ try{ toast("没有发现非本系统的占用，很干净"); }catch(e){} return; }

  const overlay = document.createElement("div"); overlay.className = "modal-overlay";

  overlay.innerHTML = `

    <div class="modal-box" style="min-width:430px;max-width:580px">

      <div class="modal-title">清理占用空间的数据

        <div style="font-weight:400;font-size:13px;color:#6b7280;margin-top:5px;line-height:1.6">

          两类：①<b>外来</b> —— 同一个网址下别的工具（答题助手、排产系统…），它们和发货系统挤在同一份额度里；②<b>留底</b> —— 云端数据覆盖本机前自动存下的旧副本。

          <b>留底现在只存「会被覆盖掉的那几条」</b>（以前存整份，体积和主数据一样大，是「清完没几天又满」的元凶），所以量很小、可以放心清。清理前都会先导出备份文件。

        </div>

      </div>

      <div id="fcRed" style="margin-top:8px;font-size:12.5px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:7px 10px;line-height:1.6"></div>

      <div id="fcList" style="max-height:300px;overflow:auto;border:1px solid #eef2f7;border-radius:8px;padding:2px 12px"></div>

      <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:13px;color:#6b7280;margin-top:10px">

        <span>勾选项合计可释放</span><b id="fcSum" style="color:#1f2328;font-size:14px;font-variant-numeric:tabular-nums">—</b>

      </div>

      <div style="font-size:12px;color:#94a3b8;margin-top:6px;line-height:1.6">

        点「备份并清理」会先把勾选项导出成 JSON 存到你电脑（浏览器下载栏），再删除。

        万一以后要恢复，打开 <b>数据急救.html</b> 导入那个文件即可。

      </div>

      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">

        <button type="button" class="btn btn-line" id="fcCancel">取消</button>

        <button type="button" class="btn btn-danger" id="fcOk">备份并清理</button>

      </div>

    </div>`;

  document.body.appendChild(overlay);

  const listEl = overlay.querySelector("#fcList"), sumEl = overlay.querySelector("#fcSum");

  const redItems = items.filter(o=>o.kind==="redundant");

  const redSum = redItems.reduce((s,o)=>s+o.n,0);

  const redEl = overlay.querySelector("#fcRed");

  if(redEl) redEl.innerHTML = redItems.length

    ? ("留底 <b>"+redItems.length+" 项</b> · 可释放 <b>"+storeSizeText(redSum)+" 字符</b>　（留底＝云端覆盖本机前自动存下的旧副本，现在只存「会丢的那几条」）")

    : "";

  listEl.innerHTML = items.map((o,i)=>`

    <label style="display:flex;align-items:center;gap:9px;padding:8px 0;border-bottom:1px solid #f4f6f9;font-size:13px;cursor:pointer">

      <input type="checkbox" data-i="${i}" ${o.keep?"":"checked"} style="margin:0;flex:none">

      <span style="flex:1;min-width:0;color:#1f2328"><span style="display:inline-block;margin-right:5px;padding:1px 5px;border-radius:4px;background:#fef3c7;color:#b45309;font-size:11px;font-weight:700;vertical-align:1px">${o.kind==="redundant"?"留底":"外来"}</span>${esc(o.label)}${o.kind==="redundant"?'<span style="color:#b45309;font-size:12px">（删掉就不能回退那一次覆盖）</span>':(o.keep?'<span style="color:#b45309;font-size:12px">（可能还在用，默认没勾）</span>':'')}</span>

      <b style="color:#64748b;font-variant-numeric:tabular-nums">${storeSizeText(o.n)}</b>

    </label>`).join("");

  const refreshSum = ()=>{

    let s = 0;

    overlay.querySelectorAll("input[type=checkbox]").forEach(cb=>{ if(cb.checked) s += items[+cb.dataset.i].n; });

    sumEl.textContent = storeSizeText(s) + " 字符";

  };

  refreshSum();

  listEl.addEventListener("change", refreshSum);

  const close = ()=>{ if(overlay.parentNode) overlay.parentNode.removeChild(overlay); };

  overlay.querySelector("#fcCancel").onclick = close;

  overlay.querySelector("#fcOk").onclick = async ()=>{

    const picked = [];

    overlay.querySelectorAll("input[type=checkbox]").forEach(cb=>{ if(cb.checked) picked.push(items[+cb.dataset.i]); });

    if(!picked.length){ try{ toast("没有勾选任何项"); }catch(e){} return; }

    const sum = picked.reduce((s,o)=>s+o.n, 0);

    if(!await askConfirm("即将清理以下 " + picked.length + " 项，共 " + storeSizeText(sum) + " 字符：\n\n"

      + picked.map(o=>"· " + o.label + "（" + storeSizeText(o.n) + "）").join("\n")

      + "\n\n确定后会先自动导出备份文件到你的下载目录，再删除。\n发货系统自己的数据不受影响。\n\n确定清理吗？", { title:"清理占用空间？", okText:"确定清理", cancelText:"取消" })) return;

    const fname = downloadStoreBackup(picked);

    let ok = 0;

    picked.forEach(o=>{ try{ localStorage.removeItem(o.k); ok++; }catch(e){} });

    try{ invalidateStoreCache(); updateStorageMeter(); }catch(e){}   // 键被删了 → 缓存的统计必须作废，否则水位不动

    close();

    try{ toast("已清理 " + ok + " 项，释放约 " + storeSizeText(sum) + " 字符" + (fname ? "；备份已下载：" + fname : "")); }catch(e){}

  };

}



// ===================== 本机存储水位（导航栏实时监控） =====================

// 浏览器给每个站点约 5,242,880 个字符的存储额度，而且是按「字符数」算，不是字节数。

// 这里直接遍历 localStorage 统计真实占用（不估算）——物料库是最大头，一眼看出还能装多少。

const STORE_LIMIT = 5242880;

const STORE_LABELS = {

  "shipping_db_v1":"物料库",

  "shipping_db_v1_bak":"物料库 · 覆盖留底",

  "shipping_db_v1__bak":"物料库 · 覆盖留底",

  "shipping_db_v1_cloud":"物料库 · 被拒的云端旧数据",

  "shipping_db_v1__cloud":"物料库 · 被拒的云端旧数据",

  "shipping_plans_v1_bak":"发布记录 · 覆盖留底",

  "shipping_plans_v1__bak":"发布记录 · 覆盖留底",

  "shipping_plans_v1_cloud":"发布记录 · 被拒的云端旧数据",

  "shipping_plans_v1__cloud":"发布记录 · 被拒的云端旧数据",

  "shipping_plans_v1":"发布记录",

  "shipping_plans_archive_v1":"归档区",

  "shipping_snapshots_v1":"自动快照",

  "shipping_draft_v1":"未发布草稿",

  "shipping_plans_del_v1":"删除墓碑",

  "shipping_custton_v1":"客户吨位",

  "shipping_modelcust_v1":"送达方记忆",

  "shipping_schedule_v1":"旧版排产表残留",

  "auto_sched_v2":"自动排产系统",

  "order_mgmt_data_v1":"订单管理系统",
  "omg_bom_v2":"订单管理系统 · 物料数据",
  "omg_bom_safeline":"订单管理系统 · 安全线",
  "omg_bom_pwd":"订单管理系统 · 解锁密码",
  "omg_bom_code_hidden":"订单管理系统 · 编码列状态",
  "omg_bom_hide_past":"订单管理系统 · 过期显示",
  "omg_nancloud_last":"订单管理系统 · 云端同步时间"

};

// ★ 性能：全量统计要遍历所有键、把每个值整个读出来（几百万字符的备份键尤其贵）。

//   结果缓存起来，只有真的发生写入/删除才失效 —— 这样 3 秒一次的定时刷新几乎零成本。

let __storeCache=null;

function invalidateStoreCache(){ __storeCache=null; }

function storageBreakdown(){

  // 键的数量变了（别的页面删了键）也要重算 —— 这条判据几乎零成本，能兜住"外部删除"

  if(__storeCache && __storeCache.n === localStorage.length) return __storeCache;

  let used = 0; const byKey = [];

  try{

    for(let i=0;i<localStorage.length;i++){

      const k = localStorage.key(i); if(!k) continue;

      const n = k.length + (localStorage.getItem(k)||"").length;

      used += n; byKey.push({ k:k, n:n });

    }

  }catch(e){}

  byKey.sort((a,b)=>b.n-a.n);

  __storeCache = { used:used, limit:STORE_LIMIT, byKey:byKey, n:localStorage.length };

  return __storeCache;

}

// ★ 无损瘦身：把旧版留下的「等大留底」压成差集

//   （不会丢任何一条，只是去掉与主键重复的部分；差集为空时整个留底键直接删掉）

function slimStoreBaks(){

  try{ if(window.CloudSync && window.CloudSync.slimBaks) return (window.CloudSync.slimBaks()||0); }catch(e){}

  return 0;

}

// ★ 自动收敛（2026-10-26）：占用高的时候自动做「无损瘦身」，不让它悄悄涨到爆满

//   ① 留底瘦身：旧版留下的等大留底压成差集（不会丢任何一条，只是去掉与主键重复的部分）

//   ② 快照收缩：只保留最近 1 份自动快照

//   两步都只动冗余、不动主数据，用户不会有任何损失。

function autoConvergeStore(pct){

  if(pct < 78) return 0;

  let freed = slimStoreBaks();

  // ★ 归档区热缓存裁剪（最大头）：本地归档经 syncArchive 并集后一定是云端的子集，
  //   裁掉的是本地重复副本，云端永久保留全量，数据急救可从云端找回 → 不丢一条历史。
  try{
    const rawArch = localStorage.getItem(LS_ARCHIVE);
    if(rawArch){
      const arr = JSON.parse(rawArch);
      if(Array.isArray(arr) && arr.length > LOCAL_ARCHIVE_KEEP){
        const before = rawArch.length;
        const keep = arr.slice().sort((x,y)=>((Number(y&&y.id)||0)-(Number(x&&x.id)||0))).slice(0, LOCAL_ARCHIVE_KEEP);
        const after = archiveStr(keep).length;
        if(after < before){ safeSet(LS_ARCHIVE, archiveStr(keep)); freed += (before-after); }
      }
    }
  }catch(e){}

  try{

    const list = getSnapshots();

    if(list.length > 1){

      const before = (localStorage.getItem(LS_SNAP)||"").length;

      localStorage.setItem(LS_SNAP, JSON.stringify(list.slice(0,1)));

      const after = (localStorage.getItem(LS_SNAP)||"").length;

      freed += Math.max(0, before-after);

    }

  }catch(e){}

  if(freed > 0) invalidateStoreCache();

  return freed;

}

// ★ 一键深度清理：先自动无损瘦身，再打开清理面板让用户勾选

function deepCleanStore(){

  let freed = 0;

  try{ freed = autoConvergeStore(100) || 0; }catch(e){}

  invalidateStoreCache();

  try{ updateStorageMeter(); }catch(e){}

  const fe = foreignEntries();

  const msg = freed>0 ? ("已自动瘦身，释放 "+storeSizeText(freed)+" 字符；历史归档完整保留在云端，可在「数据急救」找回") : "";

  if(!fe.length){ try{ toast(msg ? (msg+"，本机已无其它可清理项") : "本机存储已很干净，没有可清理的项"); }catch(e){} return; }

  try{ if(msg) toast(msg); }catch(e){}

  openForeignClean();

}

function updateStorageMeter(){

  const el = $("storeMeter"); if(!el) return;

  let r = storageBreakdown();

  // ★ 首次进页面：把旧版留下的「等大留底」自动压成差集（无损，一条都不少，只是去掉与主键重复的部分）

  //   用户机器上「清完没几天又满」的元凶就是这些等大副本，必须主动瘦掉，不能等它涨到 78% 才动

  if(!window.__slimOnce){

    window.__slimOnce = true;

    if(slimStoreBaks() > 0){ invalidateStoreCache(); r = storageBreakdown(); }

    // ★ 归档区无损瘦身：幂等 pack（省空字段），条数不变 + 确实变小才写回
    try{
      const rawArch = localStorage.getItem(LS_ARCHIVE);
      if(rawArch){
        const arr = JSON.parse(rawArch);
        if(Array.isArray(arr)){
          // ★ 首次进页面就按热缓存裁剪（本地留最近 80 条；云端全量由 syncArchive 保住，历史不丢）
          const sorted = arr.slice().sort((x,y)=>((Number(y&&y.id)||0)-(Number(x&&x.id)||0)));
          const keep = sorted.slice(0, LOCAL_ARCHIVE_KEEP);
          const slim = archiveStr(keep);
          if(slim.length < rawArch.length){
            safeSet(LS_ARCHIVE, slim);
            invalidateStoreCache(); r = storageBreakdown();
          }
        }
      }
    }catch(e){}

  }

  let pct = Math.min(100, r.used / r.limit * 100);

  // ★ 占用 ≥78% 自动收敛（无损瘦身：只动冗余，不动主数据），瘦完再算一次水位

  if(pct >= 78){

    const _freed = autoConvergeStore(pct);

    if(_freed > 0){ invalidateStoreCache(); r = storageBreakdown(); pct = Math.min(100, r.used / r.limit * 100); }

  }

  const cls = pct >= 85 ? "danger" : (pct >= 60 ? "warn" : "");

  // ★ 数值没变就直接返回：原来每 3 秒无条件重建浮层 HTML、改进度条宽度（无谓的样式重算）

  const sig = r.used + "|" + r.byKey.length + "|" + (r.byKey[0]?r.byKey[0].n:0);

  if(el._storeSig === sig) return;

  el._storeSig = sig;

  const bar = $("storeBar"), pctEl = $("storePct"), pop = $("storePop");

  if(bar){ bar.style.width = Math.max(0.8, pct).toFixed(2)+"%"; bar.className = cls; }

  if(pctEl){ pctEl.textContent = pct.toFixed(1)+"%"; pctEl.className = "pct "+cls; }

  if(pop){

    const fmt = n => n >= 1024 ? (n/1024).toFixed(0)+" K" : String(n);

    const rows = r.byKey.filter(o=>o.n>0).slice(0,6)

      .map(o=>`<div class="li"><span>${STORE_LABELS[o.k]||FOREIGN_LABELS[o.k]||(isRedundantKey(o.k)?redundantLabelOf(o.k):esc(o.k))}${isOwnKey(o.k)?"":`<span class="tagf">${isRedundantKey(o.k)?"留底":"外来"}</span>`}</span><b>${fmt(o.n)} 字符 · ${(o.n/r.limit*100).toFixed(1)}%</b></div>`).join("");

    const tip = pct>=85 ? "已自动收缩归档区（历史归档在云端，可到「数据急救」找回）；仍偏高，建议导出备份"

              : pct>=60 ? "占用偏高，归档已自动瘦身，历史在云端可找回"

              : "空间充足，可放心使用";

    const fe = foreignEntries(), feSum = fe.reduce((s,o)=>s+o.n,0);

    const act = fe.length ? `<div class="act"><button type="button" data-store-act="clean-foreign">清理可释放占用 ${fe.length} 项 · ${fmt(feSum)}</button></div>` : "";

    const deep = pct>=90 ? `<div class="act"><button type="button" data-store-act="deep-clean">⚡ 一键深度清理（自动收缩快照与留底）</button></div>` : "";

    pop.innerHTML = `<div class="hd">本机存储占用</div>${rows||'<div class="li"><span>暂无数据</span><b>—</b></div>'}

      <div class="li total"><span>合计</span><b>${(r.used/1024).toFixed(0)} K 字符 / 上限约 5,120 K</b></div>

      <div class="ft">${tip}</div>${act}${deep}`;

  }

  el.title = "本机存储占用 " + pct.toFixed(1) + "%（鼠标悬停看明细）";

}

try{ updateStorageMeter(); }catch(e){}

// ★ 性能：原来固定每 3 秒无条件全量统计一次，而且切到后台标签页也照跑。

//   现在：① 后台不跑；② 平时用缓存（几乎零成本），每约 21 秒才真正重算一次，

//         以防同一个网址下别的页面/工具改了存储而本页不知道；③ 数据一变立即刷新（touchStorageMeter）。

let __storeSweep = 0;

setInterval(()=>{

  if(document.hidden) return;                       // 后台标签页不做任何事

  if((++__storeSweep % 7) === 0) invalidateStoreCache();

  try{ updateStorageMeter(); }catch(e){}

}, 3000);

// 从后台切回前台：立刻校正一次（后台期间可能被别处改动过）

document.addEventListener("visibilitychange", ()=>{

  if(!document.hidden){ invalidateStoreCache(); try{ updateStorageMeter(); }catch(e){} }

});

// 浮层里的「清理」按钮用事件委托绑定：浮层内容每次刷新都会重建，直接绑会丢

(function(){

  const pop = $("storePop"); if(!pop) return;

  pop.addEventListener("click", e=>{

    const t = e.target;

    const btn = (t && t.closest) ? t.closest("[data-store-act]") : null;

    const _act = btn.getAttribute("data-store-act");

    if(_act === "clean-foreign"){ e.preventDefault(); openForeignClean(); }

    else if(_act === "deep-clean"){ e.preventDefault(); deepCleanStore(); }

  });

})();

// 数据变动时也立即刷新（节流 1.2 秒，避免高频写入时反复全量统计）

// 注意「尾部补一次」：连续写入（发布 → 删除 → 归档）时如果只做前向节流，

// 后几次改动会被直接丢掉、水位停在旧值上，直到 3 秒定时器才追上。这里补一个尾调用。

let __storeTick = 0, __storeTimer = 0;

function touchStorageMeter(){

  invalidateStoreCache();          // 有写入 → 缓存的统计作废，下次刷新才真正重算

  const now = Date.now();

  if(now - __storeTick >= 1200){

    __storeTick = now;

    try{ updateStorageMeter(); }catch(e){}

    return;

  }

  if(__storeTimer) return;                      // 已有待补的刷新 → 不重复排队

  __storeTimer = setTimeout(()=>{

    __storeTimer = 0; __storeTick = Date.now();

    try{ updateStorageMeter(); }catch(e){}

  }, 1200 - (now - __storeTick));

}

// 顶部吸附位置：工具栏钉在导航栏下方，表头再钉在工具栏下方（高度变化时自动重算）

/* ★ 节流：ResizeObserver 在表格重排/自适应时会连续触发十几次，
   每次都读 offsetHeight（强制同步布局）→ 累计几十毫秒。改成 rAF 合并，一帧只算一次。 */
let __topbarRaf=0;
function syncTopbarOffset(){
  if(__topbarRaf) return;
  __topbarRaf=requestAnimationFrame(function(){
    __topbarRaf=0;
    const ab=$("appbar"), tb=document.querySelector(".topbar");
    if(!tb) return;
    const ah = ab ? ab.offsetHeight : 0;
    tb.style.top = ah + "px";
    // --head-top = 导航栏高度 + 工具栏高度，供 .tbl thead th 的 sticky 使用
    document.documentElement.style.setProperty("--head-top", (ah + tb.offsetHeight) + "px");
  });
}

syncTopbarOffset();

window.addEventListener("resize", syncTopbarOffset);

window.addEventListener("load", syncTopbarOffset);

// ★ 2026-12-28e：窗口/iframe 宽度变化后重测发货点等下拉文字，必要时自动缩小字号
window.addEventListener("resize", ()=>{ try{ autoFitSelectText(); }catch(e){} });

window.addEventListener("load", ()=>{ try{ autoFitSelectText(); }catch(e){} });

// 窗口尺寸变了 → 列宽跟着变，已算好的 textarea 高度不再适用（长文本会被截断）→ 去抖后全量重测

let __rszT=0;

window.addEventListener("resize", ()=>{

  clearTimeout(__rszT);

  __rszT=setTimeout(()=>{
    /* ★ 2026-12-25：工作台「折叠导航 / 专注模式」引起的 iframe 尺寸变化不做全量 textarea 重测。
       200 行表格实测：resize 后 fitTextareas() 全表量高度阻塞主线程 2.4 秒，Chrome 直接弹
       「页面无响应」。外壳切换前会给 <html> 打 data-shell-resize 标记，这里跳过重测；
       列宽由 CSS 自动适配，高度按内容差量在后续编辑时补测。用户真实拖窗口仍走完整重测。 */
    /* 读到标记即消费掉：慢机上外壳切换本身可能耗时 >900ms，
       若等外壳定时撤标记，子页回调反而迟到、标记已失效 → 依旧触发全量重测。 */
    if(document.documentElement.hasAttribute("data-shell-resize")){
      document.documentElement.removeAttribute("data-shell-resize");
      return;
    }
    invalidateFitCache(); fitTextareas();
  }, 160);

});

if(window.ResizeObserver){

  const ro=new ResizeObserver(()=>syncTopbarOffset());

  const ab=$("appbar"); if(ab) ro.observe(ab);

  const tb=document.querySelector(".topbar"); if(tb) ro.observe(tb);

}

// 发货点单选下拉选项（汽零铸造 / 汽零机加工 / 北区 / 昆山衍咏 / 南区4号车间）—— 每个发货点一种颜色（SHIPPT_COLOR 一处定义）

const SHIPPT_COLOR={

  "汽零铸造":  ["#b45309","#fffbeb"],   // [文字色, 底色] 琥珀

  "汽零机加工":["#0369a1","#eff6ff"],   // 天蓝

  "北区":      ["#15803d","#f0fdf4"],   // 绿

  "昆山衍咏":  ["#7c3aed","#f5f3ff"],   // 紫

  "南区4号车间":["#be185d","#fdf2f8"]   // 玫红

};

function shipptOptions(val){

  const v=(val&&val!=="/")?String(val):"";

  const opts=["汽零铸造","汽零机加工","北区","昆山衍咏","南区4号车间"];

  let html='<option value=""></option>';

  opts.forEach(o=>{ html+=`<option value="${esc(o)}"${v===o?" selected":""}>${esc(o)}</option>`; });

  return html;

}

// 把发货点颜色同步到下拉框上（值 → data-pt 属性，CSS 按属性上色）。

// ★ 粘贴/还原/带出等路径是直接 .value= 写入的，不触发 change 事件，所以必须在

//   writeDraftNow（所有写路径的必经点）里统一刷一遍，别只挂在 change 上。

function syncShipptColors(root){

  (root||document).querySelectorAll('select[data-f="shippt"]').forEach(sel=>{

    const v=(sel.value||"").trim();

    if(sel.dataset.pt!==v) sel.dataset.pt=v;

  });

  autoFitSelectText(root);

}

/* ★ 2026-12-28e：表格下拉（发货点等）选中文字超出可用宽度时自动逐级缩小字号，
   保证「南区4号车间」这类长文案完整显示、不被原生箭头裁掉，也不越出单元格。
   CSS 基准 10px，每次先归位再量，最低 7px；不改动单元格宽度与配色。 */
function autoFitSelectText(root){

  try{

    const cv=autoFitSelectText._cv||(autoFitSelectText._cv=document.createElement("canvas").getContext("2d"));

    (root||document).querySelectorAll('.tbl td select').forEach(sel=>{

      sel.style.fontSize="";

      const opt=sel.options[sel.selectedIndex];

      const txt=((opt&&opt.text)||sel.value||"").trim();

      if(!txt||txt==="/") return;

      const cs=getComputedStyle(sel);

      const avail=sel.clientWidth-parseFloat(cs.paddingLeft||0)-parseFloat(cs.paddingRight||0)-2; // 自绘箭头已占 padding-right，再留 2px 呼吸边距

      if(avail<=0) return;

      let sz=parseFloat(cs.fontSize)||10;

      cv.font=cs.fontWeight+" "+sz+"px "+cs.fontFamily;

      if(cv.measureText(txt).width+2<=avail) return;

      const base=sz;

      for(let k=0;k<8&&sz>7;k++){

        sz=Math.max(7,sz-0.5);

        cv.font=cs.fontWeight+" "+sz+"px "+cs.fontFamily;

        if(cv.measureText(txt).width+2<=avail) break;

      }

      sel.style.fontSize=sz+"px";

      sel.title=sz<base?(txt+"（发货点）"):"发货点";

    });

  }catch(e){}

}



// ===================== 物料库（与物料数据库页共享 localStorage） =====================

let DB = loadDB();

function loadDB(){ try{ return JSON.parse(localStorage.getItem(LS_DB)) || []; }catch(e){ return []; } }

function updateDbStatus(){

  const el=$("dbStatus");

  if(!el) return;

  if(!DB.length) el.innerHTML="库空，<a href=\"物料数据库.html\" target=\"_blank\" style=\"color:var(--brand)\">去导入</a>";

  else el.textContent="库 "+DB.length+" 条";

}

// 从物料库页面切回时刷新，保证待选最新

window.addEventListener("focus", ()=>{

  if(window.CloudSync && CloudSync.ready()){

    // ★ 云端物料库到位后要把表里空着物流的行补一次：页面刚打开时本地库可能是旧的/空的，

    //   那一刻建的行带不出物流；等库真到了再带一遍，否则一直空到用户手动重开页面为止

    CloudSync.pull(LS_DB).then(v=>{ if(v!==null){ localStorage.setItem(LS_DB, JSON.stringify(v)); DB=loadDB(); updateDbStatus(); syncLogisticsAll(); } });

  } else { DB = loadDB(); updateDbStatus(); }

});



// ===================== 型号模糊待选（自动带出） =====================

let acEl=null, acList=[], acActive=-1, acRow=null, acTyped=false, acSnap=null, lastApplied=null;   // acTyped：待选是否由用户主动输入触发；acSnap：打开待选前的整行快照；lastApplied：最近一次「物料带出」前的快照（供 Esc 整行撤销）

function closeAC(){ if(acEl){ acEl.remove(); acEl=null; } acList=[]; acActive=-1; acTyped=false; }

/* ★ 2026-11-30：型号待选列表智能定位。
   ① 原来是固定往下弹（rect.bottom+4），在表格底部输入时列表超出屏幕底边被截断；
   ② 后来加了「下方不够才上翻」，但在表格中部输入仍往下弹，盖住下面几行待编辑的编辑框。
   ★ 现在改为「上翻优先」：列表默认显示在输入框上方，绝不挡住下方待编辑单元格；
     上方空间不够时先把页面向下滚一点腾出空间（表格还有下方内容时可行），仍不够才向下弹，
     并保证左右/上下都不超出视口（position:fixed 用视口坐标）。 */
function placeAC(input){
  if(!acEl || !input) return;
  let rect=input.getBoundingClientRect();
  const vw=window.innerWidth, vh=window.innerHeight;
  const w=Math.max(rect.width, 340);
  const h=acEl.offsetHeight || 0;
  const gap=4, edge=8;
  let left=rect.left;
  if(left+w>vw-edge) left=Math.max(edge, vw-edge-w);
  if(left<edge) left=edge;

  let top;
  if(h && rect.top-gap-h >= edge){
    // 上方放得下 → 直接上翻，不挡下面任何编辑框
    top = rect.top-gap-h;
  } else if(h){
    // 上方不够 → 试着把页面「向上」滚一点（输入框随内容下移），腾出上方空间。
    // 注意方向：scrollTop 减小 = 内容下移 = 输入框 rect.top 变大 = 上方空间变大；反过来只会更挤。
    const need = h+gap+edge-rect.top;
    try{
      const sc = document.scrollingElement || document.documentElement;
      const canScrollUp = Math.max(0, sc.scrollTop);
      if(need>0 && canScrollUp>0){
        sc.scrollTop -= Math.min(need, canScrollUp);
        rect = input.getBoundingClientRect();   // 滚动后重算位置
      }
    }catch(e){}
    if(rect.top-gap-h >= edge){
      top = rect.top-gap-h;
    } else {
      // 实在腾不出上方空间（输入框已在页面底部且无法再滚）→ 向下弹并贴边保证完整可见
      top = rect.bottom+gap;
      if(top+h > vh-edge) top = Math.max(edge, vh-edge-h);
    }
  } else {
    top = rect.bottom+gap;
  }
  acEl.style.left=left+"px"; acEl.style.top=top+"px"; acEl.style.width=w+"px";
}

// 记录整行会被「物料带出」改写的字段，供按 Esc 时恢复原数据

function snapRow(row){

  if(!row) return null;

  const g=f=>(row.querySelector(`[data-f="${f}"]`)?.value)||"";

  const lgEl=row.querySelector('[data-f="logistics"]');

  // 物流的「手填」标记也一起快照：撤销后要让手填状态一并回到原样，

  // 否则撤销回一个自动带出的值却被当成手填，客户再改它就不跟了

  return { row, model:g("model"), code:g("code"), unit:g("unit"), perbox:g("perbox"), customer:g("customer"), remark:g("remark"), logistics:g("logistics"),

           logisticsManual:!!(lgEl&&lgEl.dataset.manual==="1") };

}

function restoreRowSnap(){

  if(!acSnap || !acSnap.row || !acSnap.row.parentNode) return false;

  const row=acSnap.row;

  const set=(f,v)=>{ const el=row.querySelector(`[data-f="${f}"]`); if(el) el.value=v||""; };

  set("model",acSnap.model); set("code",acSnap.code); set("unit",acSnap.unit);

  set("perbox",acSnap.perbox); set("customer",acSnap.customer); set("remark",acSnap.remark); set("logistics",acSnap.logistics);

  const lgEl2=row.querySelector('[data-f="logistics"]');

  if(lgEl2){ if(acSnap.logisticsManual) lgEl2.dataset.manual="1"; else delete lgEl2.dataset.manual; }

  recalc(); mergeCustomerCells(); fitTextareas();

  acSnap=null;

  return true;

}

// 记录可编辑框聚焦时的原始值，供按 Esc 恢复（隐藏字段无需记录）

function trackOrig(el){

  if(!el || el.type==="hidden") return;

  el.addEventListener("focus", ()=>{ if(el.dataset.orig===undefined) el.dataset.orig=el.value; });

  el.addEventListener("blur", ()=>{ delete el.dataset.orig; });

}

function matchDB(q){

  q=q.trim().toLowerCase();

  if(!q) return [];                                  // 空输入不匹配任何物料：避免把整库当成待选项被误填入行

  return DB.filter(r =>

    (r.model||"").toLowerCase().includes(q) ||

    (r.code||"").toLowerCase().includes(q) ||

    (r.customer||"").toLowerCase().includes(q)).slice(0,8);

}

// 待选项优先顺序：含「机加工」=1 > 含「毛坯」=2 > 含「粗抛」=3 > 其他=4；任一字段（型号/编码/客户）命中即取该优先级，数字越小越靠前

function rankPriority(r){

  const fields=[r.model,r.code,r.customer];

  let p=4;

  for(const f of fields){

    const s=(f||"").toString();

    if(s.includes("机加工")) return 1;       // 数字越小越靠前，命中最高级直接返回

    if(s.includes("毛坯") && p>2) p=2;

    if(s.includes("粗抛") && p>3) p=3;

  }

  return p;

}

// 某型号（或编码）在物料库里对应的不同客户集合（用于提示多客户）

function customersForModel(model, code){

  const set=new Set();

  matchDb(model, code).forEach(r=>{ const cu=(r.customer||"").trim(); if(cu) set.add(cu); });

  return [...set];

}

function showAC(input, row, typed){

  acRow=row; closeAC();

  // 型号栏为空时不弹待选：否则按 Tab/Enter 会把物料库第一条误填进整行（客户列被莫名填上）

  if(!(input.value||"").trim()) return;

  acTyped=!!typed;                    // 只有用户打字唤出的待选才允许被填入，单纯聚焦路过时不填入

  if(!DB.length){

    acEl=document.createElement("div"); acEl.className="ac";

    acEl.innerHTML=`<div class="ac-item" style="color:var(--muted)">物料库为空，请先导入或打开「物料数据库」添加</div>`;

    document.body.appendChild(acEl);

    const rect=input.getBoundingClientRect();

    placeAC(input);

    return;

  }

  acList=matchDB(input.value);

  // 待选项优先顺序：含「机加工」=P1 > 含「毛坯」=P2 > 含「粗抛」=P3 > 其他=P4（数字越小越靠前，Array.sort 稳定同级保持原顺序）

  acList.sort((a,b)=>rankPriority(a)-rankPriority(b));

  if(!acList.length){

    acEl=document.createElement("div"); acEl.className="ac";

    acEl.innerHTML=`<div class="ac-item" style="color:var(--muted)">无匹配物料：${esc(input.value)}</div>`;

    document.body.appendChild(acEl);

    const rect=input.getBoundingClientRect();

    placeAC(input);

    return;

  }

  acEl=document.createElement("div"); acEl.className="ac";

  acList.forEach((r,idx)=>{

    const it=document.createElement("div"); it.className="ac-item"+(idx===0?" active":"");

    it.innerHTML=`<span class="ac-model">${esc(r.model||"-")}</span> <span class="ac-code">${esc(r.code||"")}</span>`+

      `<span class="ac-meta">${esc(r.customer||"")} ｜ ${esc(r.unit)||""}kg/件 ｜ ${esc(r.perbox)||""}件/箱</span>`;

    it.addEventListener("mousedown", e=>{ e.preventDefault(); applyDb(row, r); closeAC(); });

    acEl.appendChild(it);

  });

  document.body.appendChild(acEl);

  acActive=0;

  const rect=input.getBoundingClientRect();

  placeAC(input);

}

function applyDb(row, r){

  lastApplied={ row, snap: acSnap || snapRow(row) };   // 记录带出前的整行数据，带出后按 Esc 可整行撤销

  row.querySelector('[data-f="model"]').value=r.model||"";

  row.querySelector('[data-f="code"]').value=r.code||"";

  const _uDb=row.querySelector('[data-f="unit"]'), _pDb=row.querySelector('[data-f="perbox"]');

  if(_uDb){ _uDb.value=r.unit||""; if(r.unit) _uDb.dataset.for=r.model||""; else delete _uDb.dataset.for; }   // 标记单重属于哪个型号

  if(_pDb){ _pDb.value=r.perbox||""; if(r.perbox) _pDb.dataset.for=r.model||""; else delete _pDb.dataset.for; }

  // 避免物料库中客户与型号相同（常见导入错位）时把型号填进客户列

  row.querySelector('[data-f="customer"]').value=(r.customer && r.customer!==r.model)?r.customer:"";

  row.querySelector('[data-f="remark"]').value=r.remark||"";

  const lgInpDb=row.querySelector('[data-f="logistics"]');

  if(lgInpDb){ delete lgInpDb.dataset.manual; lgInpDb.value=r.logistics||""; }   // 物流随物料/客户带出（带出来的就是自动值 → 清掉手填标记）

  ensureLogistics(row);                                                          // 该条物料本身没写物流 → 按客户兜底再带一次

  recalc(); mergeCustomerCells(); toast("已带出："+(r.model||r.code));  /* ★ 2026-11-14：mergeCustomerCells 内部已做全表 fitTextareas，删掉紧随的重复测高 */

  // 一个型号发多个客户：带出后提示用户确认/修改

  const cs=customersForModel(r.model, r.code);

  if(cs.length>1){

    const inp=row.querySelector('[data-f="customer"]');

    toast("⚠ 型号 "+(r.model||r.code)+" 发往 "+cs.length+" 个客户，已带出「"+(r.customer||"")+"」；如需修改请在客户列直接调整");

    inp.classList.add("flash"); setTimeout(()=>inp.classList.remove("flash"), 2600);

  }

  // 自动聚焦到发货数量，避免光标跳到客户列

  setTimeout(()=>{ const q=row.querySelector('[data-f="qty"]'); if(q){ q.focus(); q.select(); } }, 10);

}

// 按「客户」从物料库反查物流：取该客户**出现次数最多**的那个物流。

// ★ 口径只此一份 —— 实现已搬进 scan-lib.logisticsIndex / logisticsOf，

//   内部看板给老单实时补物流也调同一份，免得两个页面算出不同答案。

function logisticsForCustomer(customer, idx){

  const c=(customer||"").trim();

  if(!c || !DB.length) return "";

  const L=window.ScanLib;                      // 用 window.ScanLib 而不是 SLB：

  if(!L || !L.logisticsIndex) return "";       // SLB 是后面才 const 的，早调会踩 TDZ

  return L.logisticsOf(c, idx || L.logisticsIndex(DB));   // ★ 2026-11-30：可复用预建索引，全表同步时只建一次

}

// ★★ 物流自动带出的**唯一口径** —— 所有「行进入系统」的路径都必须过这里：

//    建行(addRow) / 草稿恢复 / 撤回恢复 / 粘贴(fillDbFieldsForRow) / 客户被带出(applyCustomerToRow) / 云端物料库到位

//    规则：① 手填过（data-manual=1）→ 一个字都不动，人工永远优先

//          ② 物料库里查得到 → 写上

//          ③ 查不到 → 保持原样（**绝不清空**：宁可不带，也不能把人工/历史值抹成空）

function ensureLogistics(tr, idx){

  const lgInp=tr && tr.querySelector && tr.querySelector('[data-f="logistics"]');

  if(!lgInp) return false;

  if(lgInp.dataset.manual==="1") return false;

  const cust=(tr.querySelector('[data-f="customer"]')||{}).value||"";

  const model=(tr.querySelector('[data-f="model"]')||{}).value||"";

  let lg=logisticsForCustomer(cust, idx);

  if(!lg) lg=logisticsForRow(cust, model, idx);   // 名字写法对不上 → 按型号认人

  if(!lg || String(lgInp.value==null?"":lgInp.value).trim()===lg) return false;

  lgInp.value=lg;

  return true;

}

// 全表按客户重带一次物流，返回补了多少行（云端物料库到位、发布前兜底时用）

function syncLogisticsAll(){

  let n=0;

  try{

    /* ★ 2026-11-30 性能：原来每行 ensureLogistics 都各自 logisticsIndex(DB) 全库重建索引，
       300 行 × 几千条物料库 = 1.7 秒卡顿。这里预建一次传给每行，结果完全一致、只建一次。 */
    const L=window.ScanLib;
    const idx=(L && L.logisticsIndex && DB.length) ? L.logisticsIndex(DB) : null;

    [...$("tbody").children].filter(isDataRow).forEach(tr=>{ if(ensureLogistics(tr, idx)) n++; });

  }catch(e){}

  return n;

}

// 客户名在库里对不上时，用「型号」认人（该型号在库里只挂一个客户）—— 取代码就是这么认的

function logisticsForRow(customer, model, idx){

  const L=window.ScanLib;

  const md=String(model||"").trim();

  if(!L || !L.logisticsIndex || !L.logisticsOfRow || !md) return "";

  return L.logisticsOfRow({customer:customer||"", models:[md]}, idx || L.logisticsIndex(DB));   // ★ 复用预建索引

}

// 客户列变更时自动带出物流（手填过则不覆盖）

function autoFillLogistics(tr){ ensureLogistics(tr); }

/* ==========================================================================

   一天一家公司发 2 车（2026-09-20 定稿口径 v3：连在一起=同一车）

   --------------------------------------------------------------------------

   现场场景：同一天同一家发好几车（中间隔着别家 / 分开放），光看客户名分不出

   是哪一车 → 客户名末尾自动挂「（第二车）」/「（第三车）」…。



   ★ 车号**只看同一天**，绝不跨日期累计（按日期全局累计会闹出「当天就一车

     却挂第五车」的笑话，2026-09-20 现场反馈）：

     · **连在一起的行 = 同一车**：表格里相邻的同「客户+发货日期」行，哪怕

       发货点不同、装的是不同型号，都算同一车 → 一律不挂后缀；

     · **跨行了才编下一车**：同客户同日期的另一块，中间隔着别家客户（或空行/

       没填日期的行）→ 按当天块数挂「（第二车）」「（第三车）」…；

     · 不同日期各自从第一车算起，互不相干。



   ★ 后缀只加在**名字**上，认人一律回基名（scan-lib.custBase）：

     查物料编码 / 物流 / 送达方代码，第二车跟第一车完全一样；

     而分组（合并单元格、客户吨位、大屏一行）用全名 → 两车各自独立、各自算吨位。

   ★ 只认末尾的「第X车／X车」括号后缀，客户名本来就带括号的不受影响

     （例：宁波泰友（宁波甬微进仓）不是车号）。

   ★ 加错了随时删：把后缀删掉，这一行会被记住（存进草稿、跨刷新保留），

     系统不再给它自动挂 —— 同一车装多个型号的常规用法就靠这个。

   ========================================================================== */

let __carBusy=false;

function carBase(n){ const L=window.ScanLib; return (L&&L.custBase)?L.custBase(n):String(n==null?"":n).trim(); }

function carNo(n){ const L=window.ScanLib; return (L&&L.carNoOf)?L.carNoOf(n):1; }

function custName(base,n){ const L=window.ScanLib; return (L&&L.custWithCar)?L.custWithCar(base,n):String(base==null?"":base).trim(); }

function carField(tr,f){ const el=tr.querySelector('[data-f="'+f+'"]'); return el?String(el.value||"").trim():""; }

// 重新判定某一行是这一天的第几车（只在真的变了才动 DOM）

// ★ 车号口径（2026-09-20 定稿 v3）：车号**只看同一天**，绝不跨日期累计。

//   · **连在一起（表格里相邻）的同「基名+发货日期」行 = 同一车**——发货点不同、

//     型号不同都不拆，一律不挂后缀；

//   · 中间隔着别家客户（或空行/没填日期的行）才拆成新块 → 按当天块数挂后缀；

//   · **不同日期各自从第一车算起** —— 客户在这个月已经发过几次货，跟今天这车没关系。

// 全表算一遍「每一行是第几车」，返回 Map(tr → 车号)。syncCarSuffix / carFixAll 共用，口径唯一。

function carNumsAll(){

  const L=window.ScanLib; const map=new Map();

  if(!L||!L.custBase) return map;

  const cnt={};                        // base|date → 该客户当天已见到的块数

  let runKey=null;                     // 当前连续块键（中间隔别家/空行/缺日期都会打断）

  [...$("tbody").children].filter(isDataRow).forEach(tr=>{

    const v=carField(tr,"customer");

    const b=v?carBase(v):"";

    const d=b?carField(tr,"shipdate"):"";

    let num=1;

    if(b&&d){

      const k=b+"|"+d;

      if(k!==runKey){                  // 新的一块 → 该客户当天块数 +1

        runKey=k;

        cnt[k]=(cnt[k]||0)+1;

      }

      num=cnt[k];

    } else runKey=null;

    map.set(tr,num);

  });

  return map;

}

// 这一行是第几车（单行查询入口；批量修正请走 carNumsAll，避免每行重算全表）

function carNumOf(tr){

  return carNumsAll().get(tr)||1;

}

function syncCarSuffix(tr){

  if(__carBusy) return false;

  const inp=(tr&&tr.querySelector)?tr.querySelector('[data-f="customer"]'):null;

  if(!inp) return false;

  const cur=String(inp.value||"").trim();

  const base=carBase(cur); if(!base) return false;  // 空名字不处理

  let want;

  if(tr.dataset.carPin==="1") want=base;           // 用户明确不要后缀

  else { const n=carNumOf(tr); want=(n>1)?custName(base,n):base; }

  if(cur===want) return false;

  __carBusy=true;

  try{ inp.value=want; inp.dataset.carPrev=want; inp.dataset.autoCar=(want!==base?"1":"0"); } finally { __carBusy=false; }

  return true;

}

// 兜底修正（粘贴 / 删除 / 撤回 / 改日期之后）：按当天分块重排车号，孤儿后缀自动摘掉

function carFixAll(){

  const L=window.ScanLib; if(!L||!L.custBase) return 0;

  const nums=carNumsAll();

  let n=0;

  [...$("tbody").children].filter(isDataRow).forEach(tr=>{

    const inp=tr.querySelector('[data-f="customer"]'); if(!inp) return;

    const cur=String(inp.value||"").trim();

    const base=carBase(cur); if(!base) return;      // 空名字不处理

    let want;

    if(tr.dataset.carPin==="1") want=base;          // 豁免行 → 永远不挂

    else {

      const num=nums.get(tr)||1;

      want = num>1 ? custName(base,num) : base;

    }

    if(cur!==want){ inp.value=want; inp.dataset.carPrev=want; inp.dataset.autoCar=(want!==base?"1":"0"); n++; }

  });

  return n;

}

// 用户手动改了客户名。只有「把后缀那一截删掉」才算「这行不要后缀」（永久记住，跟草稿一起存）：

//   ★ 判据是「新值 = 旧值的基名」——即被删掉的正好是「（第N车）」。

//     不能只看「改完没后缀」：那样「全选删掉再手打原名」「先清空再输入」都会被误判成

//     「用户主动放弃后缀」，于是这一行被钉上 carPin，以后改回这家也永远加不了后缀

//     （现场反馈的「手写的客户不跳第二车」就是这条踩出来的）。

//   ★ 反过来，用户把名字改成**另一家客户**了 → 旧的豁免作废，重新交给 carTick 判定。

function carManualEdit(tr){

  const inp=tr.querySelector('[data-f="customer"]');

  if(!inp) return;

  const prev=inp.dataset.carPrev||"";

  const cur=String(inp.value||"").trim();

  if(inp.dataset.autoCar==="1" && carNo(prev)>1 && cur===carBase(prev)) tr.dataset.carPin="1";   // 只是删了后缀

  else if(tr.dataset.carPin==="1" && cur && carBase(cur)!==carBase(prev)) delete tr.dataset.carPin;  // 换成别家了

  inp.dataset.carPrev=cur;

  delete inp.dataset.autoCar;

}

// 送达方定下来 → 判定车号 + 兜底修正；有变化就重建合并格、存草稿（并提示一次）

function carTick(tr){

  let hit=false;

  if(tr && syncCarSuffix(tr)){

    hit=true;

    const now=String(tr.querySelector('[data-f="customer"]').value||"").trim();

    if(carNo(now)>1 && tr.dataset.carPin!=="1"){

      const tail=now.slice(carBase(now).length);

      toast("同一天分开发货（中间隔着别家），已自动排为 "+tail+"；若其实是同一车的不同型号，把后缀删掉即可（删掉后不再自动加）");

    }

  }

  if(carFixAll()>0) hit=true;

  if(hit){ mergeCustomerCells(); saveDraft(); }

  return hit;

}

function autoResizeTa(ta){ fitTextarea(ta); }

// 统一匹配物料库：型号 / 物料编码

// ★ 型号和编码都有时，必须「两者都一致」；都对不上（常见于改过型号、编码还是旧物料的）

//   就退回「只按型号」查——绝不用「或」把两个不同物料的客户/单重混进来

//   （「或」是备选里冒出无关送达方的根源：编码撞上别的物料，那条记录的客户也被算进来了）

function matchDb(model, code){

  const mk=(model||"").trim().toLowerCase(), ck=(code||"").trim().toLowerCase();

  const byModel=mk?DB.filter(r=>(r.model||"").trim().toLowerCase()===mk):[];

  if(mk && ck){

    const both=byModel.filter(r=>(r.code||"").trim().toLowerCase()===ck);

    if(both.length) return both;                       // 型号+编码完全一致 → 最准

    if(byModel.length) return byModel;                 // 编码对不上 → 以型号为准

    return DB.filter(r=>(r.code||"").trim().toLowerCase()===ck);

  }

  if(mk) return byModel;

  if(ck) return DB.filter(r=>(r.code||"").trim().toLowerCase()===ck);

  return [];

}

// 按型号（或物料编码）从物料库反查送达方集合：同型号可能发多个送达方

function customersForModelExactly(model, code){

  const set=[];

  matchDb(model, code).forEach(r=>{

    const cu=(r.customer||"").trim();

    if(cu && !set.includes(cu)) set.push(cu);

  });

  return set;

}

// 多送达方选择弹窗（队列化，避免多行同时弹多个）

let custModalQueue=[]; let custModalOpen=false;

function chooseCustomerModal(customers, model, cb){

  custModalQueue.push({customers, model, cb});

  if(!custModalOpen) processCustModalQueue();

}

function processCustModalQueue(){

  if(!custModalQueue.length){ custModalOpen=false; return; }

  custModalOpen=true;

  const {customers, model, cb}=custModalQueue.shift();

  const overlay=document.createElement("div"); overlay.className="modal-overlay";

  const box=document.createElement("div"); box.className="modal-box";

  const title=document.createElement("div"); title.className="modal-title";

  title.textContent=`型号「${model}」在物料库中发往 ${customers.length} 个送达方，请选择：`;

  box.appendChild(title);

  const hint=document.createElement("div");

  hint.style.cssText="font-size:12px;color:#6b7280;margin:-6px 0 10px;";

  hint.textContent="（本次选择自动用于本型号的所有行，一个型号只需确认一次）";

  box.appendChild(hint);

  const list=document.createElement("div"); list.className="modal-list";

  customers.forEach(cu=>{

    const b=document.createElement("button"); b.className="modal-opt"; b.textContent=cu;

    b.onclick=()=>{ if(overlay.parentNode) overlay.parentNode.removeChild(overlay); cb(cu); processCustModalQueue(); };

    list.appendChild(b);

  });

  box.appendChild(list);

  const skip=document.createElement("button"); skip.className="modal-skip"; skip.textContent="跳过（不填送达方）";

  skip.onclick=()=>{ if(overlay.parentNode) overlay.parentNode.removeChild(overlay); cb(null); processCustModalQueue(); };

  box.appendChild(skip);

  overlay.appendChild(box);

  document.body.appendChild(overlay);

}

// 已确认过的「型号 → 送达方」记忆：一个型号只确认一次，且跨刷新保留（存本机）

const MODEL_CUST_KEY="shipping_modelcust_v1";

let modelCustChoice={};

try{ modelCustChoice=JSON.parse(localStorage.getItem(MODEL_CUST_KEY)||"{}")||{}; }catch(e){ modelCustChoice={}; }

function rememberModelCust(model, cust){

  const m=(model||"").trim(); if(!m||!cust) return;

  modelCustChoice[m]=cust;

  try{ localStorage.setItem(MODEL_CUST_KEY, JSON.stringify(modelCustChoice)); }catch(e){}

}

// 本次会话内被「跳过」的型号：不再重复弹窗（不存本机，刷新后重置）

const modelCustSkip={};

// 等待选择的「型号 → 行」列表：同型号多行只弹一次，选定后统一应用到所有这些行

let pendingModelRows={};

function applyCustomerToRow(tr, cust, overwrite){

  const custInp=tr.querySelector('[data-f="customer"]');

  if(!custInp) return;

  // ★ 记住改之前的客户与旧车组的时效要求：换了车才知道该把哪一个值带过去

  const _oldKey=remarkKeyOf(tr);

  const _oldVals=remarkScan(remarkPeersByKey(_oldKey,tr)).vals;

  // 换客户名时把这行的车号原样带回来（原本是第二车就别写成第一车），随后由 carTick 复核

  if(overwrite===true || !custInp.value.trim()) custInp.value=custName(cust, carNo(custInp.value));   // 粘贴并确认选择时允许覆盖；其余情况保留已有手填值

  autoFillLogistics(tr);

  // 型号/物料已填时，自动带出客户后聚焦到发货数量列

  const modelInp=tr.querySelector('[data-f="model"]');

  const codeInp=tr.querySelector('[data-f="code"]');

  if((modelInp&&modelInp.value.trim()) || (codeInp&&codeInp.value.trim())){

    setTimeout(()=>{ const q=tr.querySelector('[data-f="qty"]'); if(q){ q.focus(); q.select(); } }, 10);

  }

  carTick(tr);        // 送达方带出来了 → 判定这一天的第几车

  // ★ 改型号带出了新客户 → 换车了：时效要求跟着新车组同步（旧车组继承来的值要换成新车组的）

  remarkAdoptNewCar(tr,_oldKey,_oldVals);

}

// 根据当前行的型号自动带出送达方：唯一则直接填入；多个则弹窗选择

// opts.force = true：粘贴批量数据时使用——只要该型号有 2 个以上送达方，就重新询问一次

//                  （无视本机记忆、无视本次「跳过」、无视行里残留的旧值；同型号只弹一个窗）

// opts.respectFilled = true：这次粘贴的内容里自带「送达方」列 → 以粘贴进来的值为准，不再多问

function autoFillCustomerByModel(tr, opts){

  const force=!!(opts&&opts.force);

  const respectFilled=!!(opts&&opts.respectFilled);

  const modelInp=tr.querySelector('[data-f="model"]');

  const custInp=tr.querySelector('[data-f="customer"]');

  if(!modelInp||!custInp) return;

  const model=(modelInp.value||"").trim();

  if(!model) return;

  const code=(tr.querySelector('[data-f="code"]')?.value||"").trim();

  const custs=customersForModelExactly(model, code);

  if(!custs.length) return;

  const filled=(custInp.value||"").trim();

  const filledBase=carBase(filled);

  const filledIsCandidate=!!filled && custs.some(c=>carBase(c).toLowerCase()===filledBase.toLowerCase());   // 行里已是一个有效候选 → 视为已确认

  if(!force){

    // 手动逐格录入：行里已有送达方 → 不再打扰（重复询问的根源就在这里）

    if(filled){

      if(filledIsCandidate && !modelCustChoice[model]) rememberModelCust(model, filledBase);

      return;

    }

    if(custs.length===1){ applyCustomerToRow(tr, custs[0]); return; }

    const remembered=modelCustChoice[model];

    if(remembered && custs.includes(remembered)){ applyCustomerToRow(tr, remembered); return; }   // 已确认过 → 直接沿用，不再弹窗

    if(modelCustSkip[model]) return;                                                              // 本型号本次已选「跳过」→ 不再询问

  }else{

    if(custs.length===1){ applyCustomerToRow(tr, custs[0]); return; }   // 唯一送达方无需选择

    if(respectFilled && filled) return;                                // 粘贴内容自带送达方列且写了值 → 以粘贴为准

    // 其余情况（空着 / 只是被旧记忆或残留带出来的）→ 一律重新询问一次

  }

  if(pendingModelRows[model]){ pendingModelRows[model].push(tr); return; }   // 正在等待本型号的选择 → 本行排队，不重复弹窗

  pendingModelRows[model]=[tr];

  chooseCustomerModal(custs, model, (chosen)=>{

    const rows=pendingModelRows[model]||[]; delete pendingModelRows[model];

    if(!chosen){ modelCustSkip[model]=1; return; }   // 跳过：本次会话不再重复询问

    rememberModelCust(model, chosen);                // 记住选择（跨刷新保留），后续手动录入同型号不再询问

    rows.forEach(r=>applyCustomerToRow(r, chosen, true));   // 粘贴场景需覆盖旧值，确保选择真实生效

    recalc(); mergeCustomerCells(); saveDraftNow();

  });

}

// 按型号/物料编码取物料库中所有候选记录

function dbRecordsForModel(model, code){

  return matchDb(model, code);

}

// 从物料库带出「物料编码 + 单重 + 每箱件数」：

// 单重(kg/件) → 产品重量T；每箱件数 → 箱数 → 箱重T；客户吨位 = 产品重量T + 箱重T 由合并逻辑汇总

// 单重/每箱件数的「来源型号」标记（data-for）：复制行改了型号、新型号又查不到物料库时，
// 上一行残留的单重绝不能拿来算这个型号的吨位（2026-10-18 事故：复制功能把 119.8t/22.5t 串到别的客户行）。
// 标记对得上（历史行的型号就是当初记单重的型号）→ 保留；对不上 → 清空，吨位/箱数重算为空，等补物料库或手填。
function clearStaleUnitFor(tr, model){
  const u=tr.querySelector('[data-f="unit"]');
  if(!u) return;
  if(!(u.value||"").trim()) return;
  if((u.dataset.for||"")===(model||"")) return;
  u.value="";
  const p=tr.querySelector('[data-f="perbox"]'); if(p) p.value="";
  delete u.dataset.for;
}

function fillDbFieldsForRow(tr){

  const modelInp=tr.querySelector('[data-f="model"]');

  const codeInp=tr.querySelector('[data-f="code"]');

  if(!modelInp) return;

  const model=(modelInp.value||"").trim();

  const code=(codeInp?.value||"").trim();

  if(!model && !code){ clearStaleUnitFor(tr, ""); return; }

  // ★ 型号在行上时只按型号查库：编码可能是复制行残留的（属于别的物料），
  //   按编码兜底会把别家的单重/每箱件数冒充本行型号（2026-10-18 吨位串行事故根源之一）
  const recs=model ? dbRecordsForModel(model, "") : dbRecordsForModel("", code);

  if(!recs.length){
    clearStaleUnitFor(tr, model);
    // 残留编码若是别的物料的 → 一并清掉，免得物流/送达方反查继续被它带偏
    if(model && code && codeInp && DB.some(x=>(x.code||"").trim().toLowerCase()===code.toLowerCase())) codeInp.value="";
    return;
  }

  // 多条候选：优先与当前行送达方一致的，其次本型号已记住的选择，最后首条

  const cust=(tr.querySelector('[data-f="customer"]')?.value||"").trim();

  let r=(cust && recs.find(x=>carBase(x.customer).toLowerCase()===carBase(cust).toLowerCase()))||null;   // 「（第二车）」也认原客户

  if(!r && model){ const rm=modelCustChoice[model]; if(rm) r=recs.find(x=>(x.customer||"").trim()===rm)||null; }

  if(!r) r=recs[0];

  if(codeInp){

    const cur=(codeInp.value||"").trim();

    if(!cur){

      codeInp.value=r.code||"";                     // 空 → 按型号带出

    }else if(model){

      // 已填的编码若与本行型号不是同一个物料（改了型号、编码还是旧的）→ 以型号为准纠正，

      // 否则这行会「型号 A + 编码 B」，反查客户/单重时把 B 的客户也带出来，备选里就冒出无关送达方

      const mk=model.toLowerCase(), ck=cur.toLowerCase();

      const exact=DB.some(x=>(x.model||"").trim().toLowerCase()===mk && (x.code||"").trim().toLowerCase()===ck);

      if(!exact){

        const codes=[...new Set(DB.filter(x=>(x.model||"").trim().toLowerCase()===mk)

                                 .map(x=>(x.code||"").trim()).filter(Boolean))];

        if(codes.length===1 && codes[0]!==cur){     // 该型号只有一个编码才敢改，多个编码时不猜

          codeInp.value=codes[0];

          toast("已按型号纠正物料编码："+cur+" → "+codes[0]);

        }

      }

    }

  }

  const setH=(f,v)=>{ const el=tr.querySelector(`[data-f="${f}"]`); if(el) el.value=(v==null?"":String(v)); };

  setH("unit", r.unit);        // 单重 kg/件

  setH("perbox", r.perbox);    // 每箱件数

  { const _uDb=tr.querySelector('[data-f="unit"]'), _pDb=tr.querySelector('[data-f="perbox"]');

    if(_uDb){ if(r.unit) _uDb.dataset.for=model; else delete _uDb.dataset.for; }

    if(_pDb){ if(r.perbox) _pDb.dataset.for=model; else delete _pDb.dataset.for; } }

  ensureLogistics(tr);         // ★ 物流同源带出（粘贴/改型号回填物料字段时一起带，别让物流列空着）

}

function moveAC(d){

  if(!acEl) return;

  const items=acEl.querySelectorAll(".ac-item");

  acActive=(acActive+d+items.length)%items.length;

  items.forEach((it,i)=>it.classList.toggle("active", i===acActive));

  items[acActive].scrollIntoView({block:"nearest"});

}

document.addEventListener("click", e=>{ if(acEl && !acEl.contains(e.target)) closeAC(); });

document.addEventListener("keydown", e=>{

  if(!acEl) return;

  if(_imeComposing || e.isComposing || e.keyCode===229) return;   // ★ 2026-11-30：拼音选字期的 Enter/方向键交给输入法，绝不误操作待选列表

  if(e.key==="ArrowDown"){ e.preventDefault(); moveAC(1); }

  else if(e.key==="ArrowUp"){ e.preventDefault(); moveAC(-1); }

  // 只有「用户打字唤出的待选」才允许 Enter/Tab 填入；单纯聚焦弹出的待选仅作提示，Tab 只关闭并跳格，绝不改数据

  else if(e.key==="Enter"){ if(acTyped && acList.length && acActive>=0){ e.preventDefault(); applyDb(acRow, acList[acActive]); } closeAC(); }

  else if(e.key==="Tab"){ if(acTyped && acList.length && acActive>=0){ e.preventDefault(); applyDb(acRow, acList[acActive]); } closeAC(); }

  else if(e.key==="Escape"){ const done=restoreRowSnap(); closeAC(); if(done) toast("已恢复原数据"); }

});

// Esc（无待选面板时）：把当前正在编辑的单元格恢复成聚焦时的值

document.addEventListener("keydown", e=>{

  if(e.key!=="Escape" || acEl) return;

  const el=e.target;

  // 刚带出过数据（焦点已被移到数量列）：Esc 整行撤销到带出前

  if(lastApplied && lastApplied.row && el && el.closest && el.closest("tr")===lastApplied.row){

    const s=lastApplied.snap;

    const set=(f,v)=>{ const x=lastApplied.row.querySelector(`[data-f="${f}"]`); if(x) x.value=v||""; };

    set("model",s.model); set("code",s.code); set("unit",s.unit); set("perbox",s.perbox); set("customer",s.customer); set("remark",s.remark); set("logistics",s.logistics);

    const lgEl3=lastApplied.row.querySelector('[data-f="logistics"]');

    if(lgEl3){ if(s.logisticsManual) lgEl3.dataset.manual="1"; else delete lgEl3.dataset.manual; }

    lastApplied=null;

    recalc(); mergeCustomerCells(); fitTextareas(); saveDraftNow();

    toast("已恢复原数据");

    return;

  }

  if(!el || !el.dataset || el.dataset.orig===undefined) return;

  el.value=el.dataset.orig; delete el.dataset.orig;

  recalc(); mergeCustomerCells(); fitTextareas(); saveDraftNow();

  el.blur(); toast("已恢复原数据");

});



// ===================== 发货计划单 =====================

function todayStr(){ const d=new Date(); d.setDate(d.getDate()+1); return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); }

function realTodayStr(){ const d=new Date(); return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); }

$("shipDate").value=todayStr();

function genPlanNo(){ const d=$("shipDate").value||todayStr(); const p=s=>String(s).padStart(2,"0"); const ymd=d.split("-"); return "FH"+ymd[0]+p(+ymd[1])+p(+ymd[2])+"-"+String(Math.floor(Math.random()*9000)+1000); }

$("planNo").value=genPlanNo();

// 单号里嵌着「发货日期」+ 4 位流水。历史上出过两种脏单号，都在这里一次修正：

//   ① 旧版页面生成的缺横杠单号：FH202609153955 → FH20260915-3955

//   ② 日期段跟实际发货日期对不上的（2026-09-16 用户反馈）：录计划时表头日期还没改成

//      实际发货日期就生成了单号，出现「FH20260915-xxxx 却 9/16 发货」。给了真实发货日期

//      就把日期段对齐过去（流水号保持不变，单号仍能唯一标识这批货）。

// 所有「读取 / 合并 / 发布」路径都过这道修正：脏单号只要被碰到一次就永久修好，

// 管理端打开后会随校对同步把修好的单号推上云端，发货员端 / 大屏 / 扫码页跟着显示正确。

function ymdOfDate(v){ const m=String(v==null?"":v).trim().match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? (m[1]+m[2]+m[3]) : ""; }

function fixPlanNo(no, shipdate){

  if(no==null) return no;                                // null/undefined 原样返回（显示层自己有兜底）

  let s = String(no);

  const m = s.match(/^(FH\d{8})(\d{4})$/);

  if(m) s = m[1] + "-" + m[2];                          // ① 补横杠

  const ymd = ymdOfDate(shipdate);                       // ② 日期段对齐真实发货日期

  if(ymd && /^FH\d{8}-\d{4}$/.test(s) && s.slice(2,10) !== ymd) s = "FH" + ymd + s.slice(10);

  return s;

}



function addRow(data={}, refRow=null, beforeRow=null, skipRefresh=false){

  /* ★ 通用撤销（2026-11-05）：addRow 本体**不**压撤销栈 ——
     它还被「启动铺行 / 读草稿 / 粘贴 / 导入记录 / 撤销还原」调用，
     那些都不是用户的编辑动作。撤销快照只在用户真的点了加行时，
     由工具栏「＋ 添加」和行内「＋」这两个入口各自压一次。 */

  const tb=$("tbody"); const tr=document.createElement("tr"); const idx=tb.children.length+1;

  const _q=parseFloat(data.qty), _u=parseFloat(data.unit), _p=parseFloat(data.perbox);

  const boxManual=(data.boxManual===true||data.boxManual==="1");
  const _boxAuto=(_q>0&&_p>0)?(Math.round((_q/_p)*10)/10).toFixed(1):'';
  const _boxFb=(data.box!==undefined&&data.box!==null&&data.box!=='/'&&String(data.box).trim()!=='')?String(data.box).trim():'';
  const boxVal=boxManual?_boxFb:(_boxAuto||_boxFb);

  // 产品重量T：默认按 数量×单重÷1000 自动；可手填（tonManual 标记）；无单重的历史行保留原 ton 值兜底

  const tonManual=(data.tonManual===true||data.tonManual==="1");

  const _tonFb=(data.ton&&data.ton!=='/'&&String(data.ton).trim()!=='')?String(data.ton).trim():'';

  const tonAuto=(_q>0&&_u>0)?(_q*_u/1000).toFixed(1):'';

  const tonVal=tonManual?_tonFb:(tonAuto||_tonFb);

  // 箱子重量T：始终按 箱数×0.07 自动；仅支持「删除 / 恢复」，不允许手填数字

  const _boxNum=(boxVal!==''&&!isNaN(parseFloat(boxVal)))?parseFloat(boxVal):0;

  const cwtDeleted=!!data.cwtDeleted;

  const cwtVal=cwtDeleted?'':(_boxNum>0?(_boxNum*0.07).toFixed(1):'');

  const cwtBtnHtml=cwtDeleted

    ? '<button type="button" class="cwt-toggle" title="点击恢复（按箱数重新计算）">↺</button>'

    : (cwtVal?'<button type="button" class="cwt-toggle" title="点击删除">×</button>':'');

  tr.innerHTML=`

    <td class="col-idx num-cell">${idx}</td>

    <td class="col-check"><input type="checkbox" class="row-check"></td>

    <td class="col-shipdate"><input type="date" data-f="shipdate" value="${esc(data.shipdate ?? $("shipDate").value)}" placeholder="/"></td>

    <td class="col-customer"><textarea data-f="customer" placeholder="/" rows="1">${esc(data.customer)}</textarea></td>

    <td><textarea data-f="model" placeholder="/" rows="1">${esc(data.model)}</textarea></td>

    <td><input data-f="qty" type="text" inputmode="decimal" value="${esc(data.qty)}" placeholder="/" title="支持算式：10*20、100/4、10*(20+5)，失焦自动算出结果"></td>

    <td class="col-shippt"><select data-f="shippt" title="发货点" data-pt="${esc((data.shippt||"").trim())}">${shipptOptions(data.shippt)}</select></td>

    <td class="col-delivery"><textarea data-f="delivery" placeholder="/" rows="1">${esc(data.delivery)}</textarea></td>

    <td class="col-box"><div class="box-wrap"><input data-f="box" type="number" min="0" step="0.1" value="${esc(boxVal)}" placeholder="/" class="box-in${boxManual?' edited':''}"${boxManual?' data-manual="1"':''} title="箱数由 数量÷每箱件数 自动计算；可直接修改，修改会询问确认"><button type="button" class="box-reset" title="恢复自动带出">↺</button></div></td>

    <td class="col-remark"><textarea data-f="remark" placeholder="/" rows="1">${esc(data.remark)}</textarea></td>

    <td class="col-cwt num-cell"><span class="cwt-val">${esc(cwtVal)}</span><input type="hidden" data-f="cwt" value="${esc(cwtVal)}"${cwtDeleted?' data-deleted="1"':''}>${cwtBtnHtml}</td>

    <td class="col-ton num-cell"><div class="ton-wrap"><input type="text" class="ton-in${tonManual?' edited':''}" data-f="ton" inputmode="decimal" value="${esc(tonVal)}"${tonManual?' data-manual="1"':''} title="产品重量T：默认按 数量×单重÷1000 自动，可直接修改"><button type="button" class="ton-reset" title="恢复自动带出">↺</button></div></td>

    <td class="col-subton num-cell"></td>

    <td class="col-logistics"><input data-f="logistics" value="${esc(data.logistics)}"${((data.logisticsManual===true||data.logisticsManual==="1")?' data-manual="1"':'')} placeholder="/" title="按「客户」自动带出（取自物料数据库），也可手动修改"></td>

    <td class="col-order"><textarea data-f="orderno" placeholder="/" rows="1" title="客户订单号（可选，部分客户需填写）">${esc(data.orderno)}</textarea></td>
    <td class="col-code"><div class="code-wrap"><textarea data-f="code" placeholder="/" rows="1" title="物料编码（支持粘贴/编辑，也可点右侧按钮复制）">${esc(data.code)}</textarea><button type="button" class="copy-code" title="复制物料编码" aria-label="复制物料编码">⧉</button></div></td>

    <td class="col-act"><button class="ins-x" title="在下方插入一行">＋</button><button class="del-x" title="删除">✕</button><input type="hidden" data-f="unit" value="${esc(data.unit)}"${(data.unit&&data.unit!=="/"&&data.model)?` data-for="${esc(data.model)}"`:''}><input type="hidden" data-f="perbox" value="${esc(data.perbox)}"${(data.perbox&&data.perbox!=="/"&&data.model)?` data-for="${esc(data.model)}"`:''}></td>`;

  tr.querySelector(".del-x").onclick=()=>delRow(tr);

  const rc=tr.querySelector(".row-check");

  if(rc) rc.addEventListener("change", (ev)=>onRowCheck(tr, ev));

  const spSel=tr.querySelector('[data-f="shippt"]');

  if(spSel){ spSel.addEventListener("change", ()=>{ spSel.dataset.pt=(spSel.value||"").trim(); carTick(tr); saveDraft(); }); gCellUndoHook(spSel); }

  /* ★ 行内「＋」：用户点了 → 先压一张「加行前」整表快照，之后 Ctrl+Z 能把这一行撤掉 */
  tr.querySelector(".ins-x").onclick=()=>{ gPushUndo("添加 1 行"); addRow({shipdate:tr.querySelector('[data-f="shipdate"]').value}, tr); saveDraftNow(); };

  tr.querySelectorAll("input").forEach(inp=>{

    inp.addEventListener("keydown", onCellKey);

    trackOrig(inp);
    if(inp.type!=="hidden" && inp.type!=="checkbox") gCellUndoHook(inp);


    if(inp.dataset.f==="shipdate"){

      inp.addEventListener("input", ()=>scheduleRefresh(recalc, saveDraft, styleShipdate));

      // ★ 包一层行锚定：重排/折叠后把这一行钉回屏幕原位置，画面不跳（2026-09-30）
      inp.addEventListener("change", ()=>withRowAnchored(tr, inp, ()=>{ carTick(tr); sortRowsByDate(); reindex(); foldByDate(); saveDraft(); styleShipdate(); }));

    } else if(inp.dataset.f==="qty"){

      inp.addEventListener("input", ()=>{ liveBoxFromQty(tr); scheduleRefresh(recalcLite, saveDraft); });   // 打字时箱数第一时间跟随数量

      inp.addEventListener("change", ()=>{   // 失焦/回车时把算式换成结果：10*20 → 200

        const r=evalQtyExpr(inp.value);

        if(r!==null&&r!=="") inp.value=r;

        liveBoxFromQty(tr);
        recalc(); saveDraft();

      });

    } else if(inp.dataset.f==="logistics"){

      inp.addEventListener("input", ()=>{   // 物流：手填则标记，清空则恢复自动带出

        if(inp.value.trim()==="") delete inp.dataset.manual;

        else inp.dataset.manual="1";

        saveDraft();

      });

    } else if(inp.dataset.f==="ton"){   // 产品重量T：手填则标记，清空则恢复自动带出

      inp.addEventListener("input", ()=>{

        if(inp.value.trim()==="") delete inp.dataset.manual;

        else inp.dataset.manual="1";

        scheduleRefresh(recalcLite, saveDraft);

      });

    } else if(inp.dataset.f==="box"){   // 箱数：手填阶段不触发 recalc —— recalc 未标 manual 时会把箱数冲回自动值，导致根本输不进去

      inp.addEventListener("input", ()=>saveDraft());

    } else if(inp.dataset.f!=="ton"){   // 其余可编辑列

      inp.addEventListener("input", ()=>scheduleRefresh(recalcLite, saveDraft));

    }

  });



  // 箱子重量T：仅「删除 / 恢复」按钮，不允许手填数字

  const cwtToggle=tr.querySelector(".cwt-toggle");

  if(cwtToggle){

    cwtToggle.addEventListener("click", ()=>{

      const cwtInp=tr.querySelector('[data-f="cwt"]');

      if(cwtInp.dataset.deleted==="1") delete cwtInp.dataset.deleted;   // 恢复 → 重新按箱数自动计算

      else { cwtInp.dataset.deleted="1"; cwtInp.value=""; }             // 删除 → 立即清空，不再自动带出

      recalc(); mergeCustomerCells(); saveDraftNow();

    });

  }

  // 产品重量T：↺ 恢复按钮 → 清除手填，重新按 数量×单重÷1000 自动带出

  const tonReset=tr.querySelector(".ton-reset");

  if(tonReset){

    tonReset.addEventListener("mousedown", e=>e.preventDefault());   // 避免输入框失焦

    tonReset.addEventListener("click", ()=>{

      const tonInp=tr.querySelector('[data-f="ton"]');

      // ★ 自动带出 = 数量×单重÷1000。没有单重就算不出来 —— 这时不能把值清掉（点一下丢一个数）

      const qEl=tr.querySelector('[data-f="qty"]'), uEl=tr.querySelector('[data-f="unit"]');

      if(!(qtyNum(qEl?qEl.value:"")>0 && (parseFloat(uEl?uEl.value:"")||0)>0)){

        toast("这行没有「单重」，算不出自动值；请先补单重，或直接手填产品重量T");

        return;

      }

      if(tonInp) delete tonInp.dataset.manual;

      recalc(); mergeCustomerCells(); saveDraftNow();

      toast("已恢复产品重量T自动带出 ✓");

    });

  }

  // 箱数：可手填，保存前询问确认；↺ 恢复自动带出
  const boxInp0=tr.querySelector('[data-f="box"]');
  if(boxInp0){
    boxInp0.addEventListener("change", ()=>{
      if(boxInp0.dataset.manual==="1") return;                 // 已手填过，不再询问
      const qEl=tr.querySelector('[data-f="qty"]'), pEl=tr.querySelector('[data-f="perbox"]');
      const q=parseFloat(qEl?qEl.value:"")||0, p=parseFloat(pEl?pEl.value:"")||0;
      const auto=(q>0&&p>0)?Math.round((q/p)*10)/10:0;
      const autoStr=auto>0?auto.toFixed(1):"";
      if(boxInp0.value==="" || boxInp0.value===autoStr) return; // 没改或用回自动值
      const _SL=window.ScanLib;
      if(_SL && _SL.uiConfirm) _SL.uiConfirm("把箱数从自动值 "+autoStr+" 改为 "+boxInp0.value+"？\n确认后将不再随数量自动跳。", ()=>{
        boxInp0.dataset.manual="1"; boxInp0.classList.add("edited");
        recalc(); saveDraftNow(); toast("箱数已改为手动："+boxInp0.value);
      }, { title:"修改箱数", icon:"🧮", cancelText:"取消", okText:"确认修改", onCancel:()=>{
        delete boxInp0.dataset.manual; boxInp0.classList.remove("edited");
        recalc(); saveDraftNow();
      } });
    });
  }
  const boxReset0=tr.querySelector(".box-reset");
  if(boxReset0){
    boxReset0.addEventListener("mousedown", e=>e.preventDefault());
    boxReset0.addEventListener("click", ()=>{
      const bi=tr.querySelector('[data-f="box"]');
      const qEl=tr.querySelector('[data-f="qty"]'), pEl=tr.querySelector('[data-f="perbox"]');
      if(!(parseFloat(qEl?qEl.value:"")>0 && (parseFloat(pEl?pEl.value:"")||0)>0)){
        toast("这行没有「每箱件数」，算不出自动值；请先补每箱件数，或直接手填箱数"); return;
      }
      if(bi){ delete bi.dataset.manual; bi.classList.remove("edited"); }
      recalc(); saveDraftNow(); toast("已恢复箱数自动带出 ✓");
    });
  }

  tr.querySelectorAll("textarea").forEach(ta=>{

    ta.addEventListener("keydown", onCellKey);

    trackOrig(ta);
    gCellUndoHook(ta);


    ta.addEventListener("input", ()=>{ scheduleFitActive(ta); scheduleRefresh(recalcLite, scheduleMerge, saveDraft); });   // ★ 2026-11-30：测高改停手防抖，打字时不逐字母强制重排

  });

  tr.querySelector('[data-f="customer"]').addEventListener("input", ()=>{   // 手动删掉「（第二车）」→ 这一行不再自动挂后缀

    carManualEdit(tr);

    autoFillLogistics(tr); scheduleRefresh(scheduleMerge, saveDraft);

  });

  tr.querySelector('[data-f="customer"]').addEventListener("change", ()=>{   // 手动改送达方 → 记为该型号的选择，后续不再重复询问

    const m=(tr.querySelector('[data-f="model"]')?.value||"").trim();

    const cu=(tr.querySelector('[data-f="customer"]').value||"").trim();

    const base=carBase(cu);

    if(m&&base){                                  // ★ 按基名比：「（第二车）」也算这个型号的老客户

      const code=(tr.querySelector('[data-f="code"]')?.value||"").trim();

      if(customersForModelExactly(m, code).some(c=>carBase(c).toLowerCase()===base.toLowerCase())) rememberModelCust(m, base);

    }

    carTick(tr);                                  // 送达方定下来了 → 判定这是这一天的第几车

  });

  tr.querySelector('[data-f="remark"]').addEventListener("input", ()=>{

    // ★ 改的是「合并格」（代表整组）→ 同步整组：编辑页所见 = 落库 = 发布 = 查看页，

    //   不会再出现「只改到首行、别的行还留着旧值」的不同步（改型号合并后同样同步）。

    const _R=rowRefs(tr);

    const _v=_R.remark?String(_R.remark.value):"";

    if(_R.cellRemark && _R.cellRemark.classList.contains("merged-cell") && _R.cellRemark.rowSpan>1){

      const _fol=remarkFollowers(tr);

      for(let i=0;i<_fol.length;i++){

        const Rx=rowRefs(_fol[i]);

        if(!Rx.remark) continue;

        if(String(Rx.remark.value||"")===_v) continue;

        Rx.remark.value=_v;

      }

    }

    scheduleRefresh(scheduleMerge, saveDraft);

  });

  ["model"].forEach(k=>{

    const inp=tr.querySelector(`[data-f="${k}"]`);

    inp.addEventListener("focus", ()=>{ acSnap=snapRow(tr); lastApplied=null; if(DB.length) showAC(inp, tr, false); });   // 聚焦即记录整行快照，供 Esc 恢复；路过聚焦只提示不自动填

    inp.addEventListener("input", ()=>{ if(_imeComposing) return; showAC(inp, tr, true); });   // ★ 2026-11-30：拼音候选期不逐字母全库匹配（showAC 每次 matchDB 3000条+强制布局），选完字 compositionend 补一次；Enter/Tab 填入不受影响

    inp.addEventListener("change", ()=>{ fillDbFieldsForRow(tr); scheduleRefresh(recalcLite, scheduleMerge, saveDraft); autoFillCustomerByModel(tr); });  /* ★ 2026-11-14 编辑提速：型号变化不改发货日期分组，无需全量 foldByDate；客户合并交给 120ms 防抖（与 input 路径口径一致），避免回车确认连锁跑 2 轮全表折叠+合并+测高 */   // ★ 失焦先按物料库刷新单重/编码/物流（查不到则清残留单重）→ 立即重算 → 再带送达方

  });

  // 物料编码复制按钮

  const copyBtn=tr.querySelector(".copy-code");

  if(copyBtn) copyBtn.onclick=()=>copyToClipboard(tr.querySelector('[data-f="code"]').value||"", copyBtn);

  if(beforeRow && beforeRow.parentNode===tb) beforeRow.before(tr);

  else if(refRow && refRow.parentNode===tb) refRow.after(tr);

  else {

    // 默认（添加行）：按发货日期升序插入到正确位置，不放到最后

    // ★ 性能：原来每插入一行都要对已有行逐个 querySelector 取日期（行数一多就是 O(n²) 次深搜，

    //   批量加载 100+ 行时是主要耗时）。改用行引用缓存后，循环里基本没有 DOM 查询。

    const nd=(tr.querySelector('[data-f="shipdate"]')||{}).value||"";

    let inserted=false;

    const list=tb.children;

    for(let k=0;k<list.length;k++){

      const r=list[k];

      if(r.classList.contains("subtotal")) continue;

      const rs=rowRefs(r).shipdate;

      const rd=rs?(rs.value||""):"";

      if(rd && rd>nd){ r.before(tr); inserted=true; break; }

    }

    if(!inserted) tb.appendChild(tr);

  }

  // ★ 物流按客户自动带出：全表所有行都从这里诞生（手动加行 / 草稿恢复 / 撤回恢复 / 粘贴补行），

  //   挂在这一处就全覆盖。这一步必须在写草稿之前（下面 saveDraftNow 才存得到带出来的物流）。

  if(data.noCar===true||data.noCar==="1") tr.dataset.carPin="1";   // 用户明确不要「第N车」后缀（跟草稿一起存）

  ensureLogistics(tr);

  if(!skipRefresh){ reindex(); recalc(); fitTextareas(); updateCheckAll(); styleShipdate(); markRowStates(); }

  return tr;   // 返回新建的行（粘贴/批量添加时需要拿到它）

}

function renumberVisible(){   // 对可见行做全局连续编号（折叠/筛选隐藏行跳过）

  let idx=0;

  const kids=$("tbody").children;

  for(let i=0;i<kids.length;i++){

    const tr=kids[i];

    if(tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")) continue;

    const c=rowRefs(tr).colIdx;                     // ★ 复用行引用，省掉逐行 querySelector

    if(c){ const t=String(++idx); if(c.textContent!==t) c.textContent=t; }

  }

}

function reindex(){

  [...$("tbody").querySelectorAll("tr.subtotal")].forEach(tr=>tr.remove());

  renumberVisible();

  $("rowCount").textContent=[...$("tbody").children].filter(isDataRow).length+" 行"; foldByDate();

}

// ===================== 客户吨位：手动修改覆盖值 =====================

// ★ 2026-09-24 用户改口径：吨位按「车」算 —— 一个客户同一天（同一辆车）只有一个吨位，

//   走几个发货点都合成这一个数；同一天发第二车时，第二车的客户名带「（第二车）」后缀，

//   与日期一起构成不同的 key → 第二车单独一个吨位。所以 key = 「客户|发货日期」（客户名含车次后缀）。

//   发布时打包进 rec.custTon，发货员端 / 大屏 / 扫码页自动同步。

// 兼容旧数据：老版三段 key（客户|发货日期|发货点）是「按发货点各改各的」——

//   现在把各区域的值相加（手改值优先、否则该区域自动小计）= 该车合计，计划员改过的数不会丢。

const CT_KEY="shipping_custton_v1";

function loadCT(){ try{ return JSON.parse(localStorage.getItem(CT_KEY))||{}; }catch(e){ return {}; } }

function saveCT(o){

  try{ localStorage.setItem(CT_KEY, JSON.stringify(o)); }catch(e){}

  try{ if(window.CloudSync) CloudSync.autoPush(CT_KEY); }catch(e){}

}

// 主 key：客户（含「（第二车）」车次后缀）+ 发货日期 —— 一辆车一个吨位

function ctKeyOf(cust,date){ return String(cust==null?"":cust).trim()+"|"+String(date==null?"":date).trim(); }

// 旧三段 key（客户|日期|发货点）：只在读旧数据、折算旧值时用

function ctPtKey(cust,date,pt){ return ctKeyOf(cust,date)+"|"+String(pt==null?"":pt).trim(); }

function _ctNum(o,k){ if(o[k]===undefined||o[k]===null||String(o[k]).trim()==="") return null; const v=parseFloat(o[k]); return isNaN(v)?null:v; }

// 清掉某个「客户|日期」下所有旧三段 key（手改 / 恢复时把旧口径的数据一并归位，不让旧值复活）

function ctDropLegacy(o,cust,date){

  const pre=ctKeyOf(cust,date)+"|";

  Object.keys(o).forEach(k=>{ if(k.indexOf(pre)===0) delete o[k]; });

}

// 返回手动覆盖值；没改过返回 null。

// ptAuto（可选）= 本车各发货点的自动小计 { 发货点: 吨位 }，用来把旧三段值无损折算成本车合计。

function ctOverride(cust,date,ptAuto){

  const o=loadCT();

  const v=_ctNum(o,ctKeyOf(cust,date));

  if(v!==null) return v;

  if(ptAuto){

    let s=0, any=false;

    Object.keys(ptAuto).forEach(pt=>{

      const v3=_ctNum(o,ctPtKey(cust,date,pt));

      if(v3!==null){ s+=v3; any=true; } else s+=ptAuto[pt];

    });

    if(any) return s;        // 旧口径各区域相加 = 本车合计（改版前屏幕上显示的就是这个数）

  }

  return null;

}

// 提交一次修改（已在调用处做过校验与确认）

function commitSubTon(inp){

  const cust=inp.dataset.cust||"", date=inp.dataset.date||"", pt=inp.dataset.pt||"";

  const old=inp.dataset.shown||"";

  const nv=String(inp.value).trim();

  gPushUndo("改客户吨位");

  const o=loadCT(), k=ctKeyOf(cust,date);

  if(nv==="") delete o[k];               // 清空 = 恢复自动合计

  else o[k]=parseFloat(nv);

  ctDropLegacy(o,cust,date);             // 旧三段 key 一并清掉：这辆车从此只认一个数（旧值不许复活）

  saveCT(o);

  if(typeof recalc==="function") recalc();

  // ★ foldByDate 有「行内容没变就短路」的指纹捷径，改吨位不会推翻它 → 这里补一次合并重建，

  //   否则「清空恢复自动合计」后格子还停在旧输入值上不刷新

  if(typeof mergeCustomerCells==="function") mergeCustomerCells();

  if(typeof toast==="function") toast(nv===""?"已恢复自动合计 ✓":"客户吨位已修改 ✓");

}

// 绑定一个客户吨位输入框的交互：回车确认、Esc 放弃、右键撤回

function bindSubTonInput(inp){

  if(!inp || inp.dataset.bound==="1") return;

  inp.dataset.bound="1";

  inp.addEventListener("keydown",e=>{

    if(e.key==="Enter"){ e.preventDefault(); inp.blur(); }

    else if(e.key==="Escape"){ inp.value=inp.dataset.shown||""; inp.blur(); }

  });

  inp.addEventListener("change",()=>{

    const old=inp.dataset.shown||"";

    let nv=String(inp.value).trim();

    if(nv===old) return;                                  // 没改，忽略

    if(nv!=="" && !/^-?\d+(\.\d+)?$/.test(nv)){            // 非法输入

      const _SL0=window.ScanLib;

      if(_SL0 && _SL0.uiAlert){ _SL0.uiAlert("客户吨位只能填数字（可带小数点），请重新填写。",{title:"格式不对",icon:'⚠️'}); }

      else { askAlert("客户吨位只能填数字（可带小数点），请重新填写。", { title:"格式不对", icon:"⚠️" }); }

      inp.value=old; return;

    }

    const cust=inp.dataset.cust||"";

    const newTxt=(nv===""?"（清空，恢复自动合计）":nv);

    const msg="客户："+cust+"\n原值："+old+"\n新值："+newTxt+"\n\n说明：只更新这一辆车（同客户+同日期）：几个发货点合起来就是这一个数，\n第二车（客户名带「（第二车）」）单独算；并同步到导出、打印与发货员端。";

    const _SL=window.ScanLib;

    if(_SL && _SL.uiConfirm){        // 蓝白确认弹窗（与箱数修改同一套）

      _SL.uiConfirm(msg, function(){ commitSubTon(inp); }, { title:"确认修改客户吨位？", icon:'⚖️', okText:"确认修改", cancelText:"取消", onCancel:function(){ inp.value=old; } });

      return;

    }

    if(!confirm("确认修改客户吨位？\n\n"+msg)){ inp.value=old; return; }   // 兜底

    commitSubTon(inp);

  });

  inp.addEventListener("contextmenu",e=>{

    const cust=inp.dataset.cust||"", date=inp.dataset.date||"";

    // 本车手改值 or 旧三段值，有任一就允许撤回

    const _o=loadCT(), _p=ctKeyOf(cust,date);

    if(!(_ctNum(_o,_p)!==null || Object.keys(_o).some(k=>k.indexOf(_p+"|")===0))) return;

    e.preventDefault();

    const undoMsg="撤回【"+cust+"】的客户吨位修改，恢复为系统自动合计？";

    const undoDo=function(){

      const o=loadCT(); delete o[ctKeyOf(cust,date)]; ctDropLegacy(o,cust,date); saveCT(o);

      if(typeof recalc==="function") recalc();

      if(typeof mergeCustomerCells==="function") mergeCustomerCells();   // 短路捷径会跳过合并，补一次

      if(typeof toast==="function") toast("已恢复自动合计 ✓");

    };

    const _SL2=window.ScanLib;

    if(_SL2 && _SL2.uiConfirm){ _SL2.uiConfirm(undoMsg, undoDo, { title:"撤回吨位修改", icon:'↩️', okText:"撤回", cancelText:"取消" }); return; }

    if(confirm(undoMsg)) undoDo();

  });

}



// 「↺ 恢复」小按钮：把手填的客户吨位恢复为系统自动带出的值

function bindSubTonReset(btn, cust, date, pt, autoTxt){

  if(!btn) return;

  // 按下时不要让输入框失焦（否则会先弹「修改确认」框，变成两次弹窗）

  btn.addEventListener("mousedown", e=>e.preventDefault());

  btn.addEventListener("click", ()=>{

    const wrap=btn.closest(".subton-wrap");

    const inp=wrap && wrap.querySelector(".subton-in");

    if(inp) inp.value=inp.dataset.shown||"";        // 丢弃未提交的编辑，避免重复确认

    const resetMsg="恢复【"+cust+"】的客户吨位为系统自动带出？\n\n当前值："+(inp?inp.dataset.shown:"")+"\n恢复后："+autoTxt;

    const _SL3=window.ScanLib;

    if(_SL3 && _SL3.uiConfirm){        // 蓝白确认弹窗（与箱数修改同一套）

      _SL3.uiConfirm(resetMsg, function(){

        const o=loadCT(); delete o[ctKeyOf(cust,date)]; ctDropLegacy(o,cust,date); saveCT(o);

        if(typeof recalc==="function") recalc();

        if(typeof mergeCustomerCells==="function") mergeCustomerCells();   // 短路捷径会跳过合并，补一次

        if(typeof toast==="function") toast("已恢复自动带出 ✓");

      }, { title:"恢复自动吨位", icon:'↩️', okText:"恢复", cancelText:"取消" });

      return;

    }

    if(!confirm(resetMsg)) return;

    const o=loadCT(); delete o[ctKeyOf(cust,date)]; ctDropLegacy(o,cust,date); saveCT(o);

  if(typeof recalc==="function") recalc();

  if(typeof mergeCustomerCells==="function") mergeCustomerCells();   // 短路捷径会跳过合并，补一次

  if(typeof toast==="function") toast("已恢复自动带出 ✓");

  });

}



/* ★ 改日期时「屏幕不要跳」（2026-09-30 用户要求）
   改完发货日期要按日期重排 + 重新折叠，整张表会整体挪位；视口不动 → 视线里正在改的那一行跑掉了、
   要重新找。更隐蔽的是重排会把带焦点的输入框在 DOM 里搬位置，浏览器为「照顾焦点」会自己滚动一下。
   这里在重排前后夹一层锚定：先记住这行在屏幕上的位置，重排后按差值把页面滚回去 —— 视觉上纹丝不动。
   另外两点收尾：① 改成当天及之前的日期会被默认折叠藏起来，顺手把它所在日期展开（跟粘贴日期同一口径），
   保证人还看得见自己刚改的行；② 焦点用 preventScroll 补回来，不让浏览器为它再滚一次。 */
function withRowAnchored(tr, focusEl, fn){
  const r0 = (tr && tr.isConnected) ? tr.getBoundingClientRect().top : null;
  fn();
  if(r0 == null || !tr || !tr.isConnected) return;
  if(tr.classList.contains("date-fold-hidden")){
    const d = ((rowRefs(tr).shipdate || {}).value || "").trim();
    if(d && getFoldState()[d] !== 0){ setFoldState(d, 0); foldByDate(); }
  }
  if(tr.classList.contains("date-fold-hidden") || tr.classList.contains("filter-hidden")) return;
  const dy = tr.getBoundingClientRect().top - r0;          // 行被搬了多远，页面就反向滚多远
  if(Math.abs(dy) > 0.5) window.scrollBy(0, dy);
  if(focusEl && focusEl.isConnected && document.activeElement !== focusEl){
    try{ focusEl.focus({ preventScroll:true }); }catch(e){ focusEl.focus(); }
  }
}

function sortRowsByDate(){   // 按发货日期升序重新排列数据行（客户吨位合并在 recalc 中重建）

  const tb=$("tbody");

  const rows=[...tb.children].filter(isDataRow);

  rows.sort((a,b)=>{

    const da=a.querySelector('[data-f="shipdate"]')?.value||"";

    const db=b.querySelector('[data-f="shipdate"]')?.value||"";

    return da<db?-1:(da>db?1:0);

  });

  rows.forEach(r=>tb.appendChild(r));

}

// 自适应高度的缓存失效开关：列宽/可用宽度可能变了（窗口缩放、出现滚动条等）→ 下次全量重测。

// 不这么做的话，窄窗口下量出的「一行高度」会被缓存住，窗口拉宽/拉窄后长文本就一直被截断。

let __fitEpoch=1, __fitSeen=0;
let _fitDefer=0, _fitSoonPend=0, _fitSoonTas=[];

function invalidateFitCache(){ __fitEpoch++; __fontFitCache.clear(); }

// 「（第二车）」后缀会让客户名一下子长一截：固定宽的格子里放不下就折行，

// 行高从 31px 顶到 43px，整张表的节奏就乱了。这里按内容把字号缩一档（最低 12px），

// 只要缩完能放回一行就缩；缩到 12px 还放不下（超长公司名 / 窄屏）就不缩，

// 照旧交给 fitTextarea 折行 —— 宁可折行，绝不裁字。

// 字号自适应是 (val, box) 的纯函数（同列 CSS 完全一致，仅依赖文字与可用宽度）。
// 全局缓存：重复的客户名/型号只测量一次，省掉大量强制重排；视觉等价不受影响。
const __fontFitCache = new Map();
const __fontFitKey = (t, box, val) => t + " " + box + " " + val;

const CUST_FS_BASE=14;          // ★ 跟 .tbl td textarea 的 font-size 保持一致

const CUST_FS_MIN=11.5;         // 缩到这个字号仍放不下 → 回原字号折行（绝不裁字）

const CUST_ONE_LINE=27;         // 单行的 scrollHeight 上限（min-height:26px + 1px 余量）

// 「（第二车）」后缀会让客户名一下子长一截：固定宽的格子里放不下就折行，行高从 31px 顶到 43px，

// 整张表的节奏就乱了。这里逐档试字号，能回到一行就缩一档；缩到下限还放不下就回原字号照旧折行。

// ★ 用**真实排版反馈**（设字号 → 读 scrollHeight）而不是「先算文字宽度再决定」：

//   预算宽度跟 textarea 实际排版差 1~2px（字距、字体回退、浏览器内部内边距），

//   在「刚好卡边」的地方会算出「放得下」而实际折行 —— 这个坑实测踩过两次。

function custFontFor(ta){

  const val=(ta.value||"").trim();

  const box=ta.clientWidth-8;                   // 没有布局盒（折叠 / 被合并隐藏）时 ≈ 0

  if(!val || box<=10) return 0;

  const __k=__fontFitKey('c', box, val);
  const __c=__fontFitCache.get(__k);
  if(__c!==undefined) return __c;

  // ★ 先关掉过渡再量：`.tbl td textarea` 上有 `transition:.15s`（focus 边框渐变用的），

  //   它连 font-size 一起做成了 150ms 动画 —— 设完字号立刻读 scrollHeight，

  //   读到的是**过渡中间态**（字号几乎还停在旧值），表现为「怎么降都还是两行」。

  ta.style.transition="none";

  ta.style.fontSize="";

  ta.style.height="auto";

  let out=0;

  if(ta.scrollHeight>CUST_ONE_LINE){            // 折行了 → 逐档降字号，直到回到一行

    for(let fs=CUST_FS_BASE-0.5; fs>=CUST_FS_MIN-0.01; fs-=0.5){

      ta.style.fontSize=fs+"px";

      ta.style.height="auto";

      if(ta.scrollHeight<=CUST_ONE_LINE){ out=Math.round(fs*10)/10; break; }

    }

    if(!out) ta.style.fontSize="";              // 缩到底仍折行 → 回原字号

  }

  ta.style.transition="";

  __fontFitCache.set(__k, out);

  return out;

}

/* ★ 型号 / 客户订单号：一行放不下 → 自动缩小字号挤成一行（2026-10-30）。

   与客户名 custFontFor 同一套路：折行了就逐档降字号（0.5px 步进），

   缩到 ONE_FS_MIN 仍放不下 → 回原字号折行（绝不裁字）。 */

/* 型号/订单号字号缓存已并入 __fontFitCache（按 类型+列宽+文字） */

const ONE_FS_MIN=9;             // 缩到 9px 仍放不下 → 回原字号折行

function oneLineFontFor(ta){

  const val=(ta.value||"").trim();

  const box=ta.clientWidth-8;                   // 没有布局盒（折叠/隐藏）时 ≈ 0

  if(!val || box<=10) return 0;

  const __k=__fontFitKey('o', box, val);
  const __c=__fontFitCache.get(__k);
  if(__c!==undefined) return __c;

  ta.style.transition="none";                   // 先关过渡再量（同 custFontFor 的教训）

  ta.style.fontSize="";

  ta.style.height="auto";

  let out=0;

  if(ta.scrollHeight>CUST_ONE_LINE){            // 折行了 → 逐档降字号，直到回到一行

    for(let fs=CUST_FS_BASE-0.5; fs>=ONE_FS_MIN-0.01; fs-=0.5){

      ta.style.fontSize=fs+"px";

      ta.style.height="auto";

      if(ta.scrollHeight<=CUST_ONE_LINE){ out=Math.round(fs*10)/10; break; }

    }

    if(!out) ta.style.fontSize="";              // 缩到底仍折行 → 回原字号折行

  }

  ta.style.transition="";

  __fontFitCache.set(__k, out);

  return out;

}

function applyOneLineFont(ta){

  const fs=oneLineFontFor(ta), v=fs?fs+"px":"";

  if(ta.style.fontSize!==v) ta.style.fontSize=v;

}

/* ★★ 性能（2026-11-25）：批量版「客户名 / 型号 / 订单号」字号自适应。

   原版每个 textarea 各自「设字号 → 读 scrollHeight → 再设字号 → 再读…」，
   读一次 scrollHeight 就是一次**强制同步布局**（浏览器必须把整张 300 行的表重排一遍）。
   300 行 × 3 列 × 最多 5 档 = 几千次强制重排 → 实测一次全量 fitTextareas 要 1000ms+，
   打字时更会拖到 1 秒以上（这是「最近有点卡」的最大单一来源）。

   这里改成**按档位批量试**：同一档位下先把所有候选格一起设好，再统一读一次 scrollHeight。
   强制重排次数从「行数×列数×档数」降到「档数」（5 次左右），最终每个格子拿到的字号
   与原版逐个试出来的**完全相同**（逐档从大到小，取第一个能放回一行的档位）。

   返回 Map：ta → 目标字号（0 = 不缩，用原字号）。 */
function batchFontFor(list, isCust){

  const out=new Map();

  if(!list || !list.length) return out;

  const min=isCust?CUST_FS_MIN:ONE_FS_MIN;

  const cand=[];

  for(let i=0;i<list.length;i++){

    const ta=list[i];

    const val=(ta.value||"").trim();

    const box=ta.clientWidth-8;

    if(!val || box<=10){ out.set(ta,0); continue; }

    const __k=__fontFitKey(isCust?'c':'o', box, val);

    const __c=__fontFitCache.get(__k);

    if(__c!==undefined){ out.set(ta,__c); continue; }

    ta.style.transition="none";

    ta.style.fontSize="";

    ta.style.height="auto";

    cand.push([ta, val, box, __k]);

  }

  if(!cand.length) return out;

  // 统一读一次：挑出折行的（此处发生 1 次强制重排）
  const overflow=[];

  for(let i=0;i<cand.length;i++){

    const c=cand[i];

    if(c[0].scrollHeight>CUST_ONE_LINE) overflow.push(c);

    else { out.set(c[0],0); __fontFitCache.set(c[3],0); }

  }

  // 逐档批量试：每档只发生 1 次强制重排（原来每格一次）
  let fs=CUST_FS_BASE-0.5;

  while(overflow.length && fs>=min-0.01){

    for(let i=0;i<overflow.length;i++){

      const ta=overflow[i][0];

      ta.style.fontSize=fs+"px";

      ta.style.height="auto";

    }

    const still=[];

    for(let i=0;i<overflow.length;i++){

      const c=overflow[i];

      if(c[0].scrollHeight<=CUST_ONE_LINE){ const v=Math.round(fs*10)/10; out.set(c[0],v); __fontFitCache.set(c[3],v); }

      else still.push(c);

    }

    overflow.length=0;

    for(let i=0;i<still.length;i++) overflow.push(still[i]);

    fs-=0.5;

  }

  // 缩到底仍折行 → 回原字号（与原版一致：out=0）
  for(let i=0;i<overflow.length;i++){

    const c=overflow[i];

    out.set(c[0],0);

    __fontFitCache.set(c[3],0);

  }

  for(let i=0;i<list.length;i++){

    const ta=list[i];

    if(ta.style.transition==="none") ta.style.transition="";

  }

  return out;

}

function fitTextarea(ta){

  if(!ta) return;

  if(ta.dataset.f==="customer"){               // 客户名：先定字号，再量高度（字号会影响换行）

    const __m=batchFontFor([ta], true);

    const fs3=__m.get(ta)||0, v3=fs3?fs3+"px":"";

    if(ta.style.fontSize!==v3) ta.style.fontSize=v3;

  }
else if(ta.dataset.f==="model"||ta.dataset.f==="orderno"){   // 型号/订单号：放不下自动缩字号

    const __m=batchFontFor([ta], false);

    const fs3=__m.get(ta)||0, v3=fs3?fs3+"px":"";

    if(ta.style.fontSize!==v3) ta.style.fontSize=v3;

}


  ta.style.height="auto";

  const raw=ta.scrollHeight;

  // ★ 元素此刻没有布局盒（被折叠、被合并隐藏、所在列被隐藏）→ scrollHeight 恒为 0，

  //   这个结果不能信、更不能缓存：一旦缓存住，它重新显示时会因为「值没变」被永久跳过，

  //   长文本就只显示第一行（如「杭州鑫洲制冷设备有限公司」只看到「杭州鑫洲制冷设备有限」）。

  if(raw===0){ ta._fitVal=undefined; ta.style.height="26px"; return; }

  ta._fitVal=ta.value;                 // 与全量版共享缓存，避免下次全量测量时又白测一遍

  const h=Math.max(26,raw+2);   /* ★ 2026-11-12：border-box 下 clientHeight=height-2（上下各 1px 边框），故统一 +2 保证 scrollHeight<=clientHeight；桌面单行 raw=24 → 仍是 26px，视觉零变化 */

  ta.style.height=h+"px";

  // 合并单元格：同时给 td 设最小高度，让 rowspan 组随内容撑开

  const td=ta.closest("td");

  if(td && td.rowSpan>1) td.style.height=(h+4)+"px";

}

// 批量自适应高度：读写分离（先统一置 auto → 统一读 scrollHeight → 统一写回），

// 把 N 次「强制同步布局」压到 1~2 次，折叠展开后几百行也不卡

let __bootPending=true, __bootSyncDone=false;   /* 只在顶层同步启动阶段跳过全表测高 */

function fitTextareas(force, only){

  /* ★ 2026-12-29c：删除行等「纯结构变更」（行内容/列宽都没变）时跳过全表量高。
     849 行 / 5094 textarea 实测一次全量 fitTextareas ≈ 576ms，点「删除」后主线程阻塞、
     表现为「点半天没反应」。textarea 高度只由自身文字决定，删行不改变任何文字，无需重测。 */
  if(document.documentElement.hasAttribute("data-skip-fit")) return;

  if(__bootPending && !__bootSyncDone && !only) return;

  // ★ only（2026-11-06）：只测传入的 textarea。撤销/恢复时新行只有几个格，

  //   没必要把整表都扫一遍；更重要的是别把「读 scrollHeight 触发整表重排」放在点击的同步路径里。

  //   不传 only 时行为和原来完全一致。

  // ★ 性能：原来是无条件全表测量。120 行的表里光 textarea 就有 500+ 个，

  //   每个都要「写 height:auto → 读 scrollHeight」——而读 scrollHeight 会强制浏览器同步重排，

  //   一次调用就是几百次强制布局，是最大的一处卡顿源。

  //   实际上 textarea 的高度只由它自己的文字决定：内容没变就不需要重新测量。

  //   最常做的「改数量 / 改箱数」根本不碰 textarea，所以这里能整段跳过（一次布局都不做）。

  const tas=(only && only.length) ? only : $("tbody").querySelectorAll("textarea");

  if(!tas.length) return;

  // ★ 延迟模式（撤销/恢复专用，2026-11-06）：这期间任何测高都只登记、不真的读 scrollHeight。

  //   读一次高度会强制整张 150 行表格重排（实测 100ms+），不能放在点击的同步路径里。

  if(_fitDefer){

    for(let i=0;i<tas.length;i++){

      const ta=tas[i];

      if(force || ta._fitVal!==ta.value || !ta.style.height){

        if(!ta.style.height) ta.style.height="26px";   // 先给默认高度，画面不跳

        ta._fitVal=ta.value;

        _fitSoonTas.push(ta);

      }

    }

    scheduleFitIdle();

    return;

  }

  // 列宽变过（窗口缩放/滚动条出现）→ 这一轮全量重测，否则旧高度会一直沿用

  force = !!force || __fitEpoch!==__fitSeen;

  if(force) __fitSeen=__fitEpoch;

  let anyChanged=force;

  if(!anyChanged){

    for(let i=0;i<tas.length;i++){ const ta=tas[i]; if(ta._fitVal!==ta.value){ anyChanged=true; break; } }

  }

  if(!anyChanged) return;

  // 只测量真正需要的那几行（首次 / 文字变了 / 强制全量）

  const dirty=[];

  for(let i=0;i<tas.length;i++){

    const ta=tas[i];

    if(force || ta._fitVal!==ta.value || !ta.style.height){ ta._fitVal=ta.value; dirty.push(ta); }

  }

  if(!dirty.length) return;

  /* ★★ 性能（2026-11-25）：把「当前根本没渲染」的格子挑出来，先落地、不测。

     折叠行 / 筛选隐藏行 / 合并隐藏格里的 textarea，读 scrollHeight 恒为 0，
     但**每一次读取都会逼浏览器整表同步重排**。300 行里折叠掉 150 行时，
     每次按键就是 882 次强制布局 —— 全是白做的（测出来必然是 0）。

     判定「是否在渲染」只查行内样式和行 class（都不触发重排）：
       · td 的内联 style.display === 'none'  → 合并隐藏的格
       · tr 带 filter-hidden / date-fold-hidden → 筛选隐藏 / 按日期折叠
       · textarea 自身内联 display:none
     隐藏的格子按原版的**最终状态**直接落地（字号复位、height=26px、_fitVal 失效），
     跳过 scrollHeight 读取 —— 结果与原版逐格一致，但一次布局都不做。 */

  const __vis=[], __hid=[];

  for(let i=0;i<dirty.length;i++){

    const ta=dirty[i];

    let hidden=false;

    if(ta.style.display==="none") hidden=true;

    else{

      const td=ta.closest("td");

      if(td && td.style.display==="none") hidden=true;

      else{

        const tr=ta.closest("tr");

        if(tr && (tr.classList.contains("filter-hidden") || tr.classList.contains("date-fold-hidden"))) hidden=true;

      }

    }

    if(hidden) __hid.push(ta); else __vis.push(ta);

  }

  // 隐藏的格子：与原版最终状态一致，但**不读 scrollHeight**
  for(let i=0;i<__hid.length;i++){

    const ta=__hid[i];

    const f=ta.dataset.f;

    // 原版对隐藏格：custFontFor / oneLineFontFor 都因「没有布局盒」返回 0 → 字号复位成默认
    if(f==="customer" || f==="model" || f==="orderno"){ if(ta.style.fontSize!=="") ta.style.fontSize=""; }

    ta._fitVal=undefined;

    if(ta.style.height!=="26px") ta.style.height="26px";

  }

  if(!__vis.length) return;

  // 客户名：先按内容定字号（能缩回一行就缩），再统一量高度 —— 顺序不能反，

  // 否则量到的高度是「还没缩字号」那份，缩完又要重排一次。

  // ★★ 性能（2026-11-25）：原来逐格调 custFontFor / applyOneLineFont（每格几次强制重排），

  //   现在按列分组批量试字号 —— 强制重排次数从「行数×列数×档数」降到「档数」。

  //   最终每格拿到的字号与原版完全一致（已用逐格等价性比对验证）。

  const __custDirty=[], __oneDirty=[];

  for(let i=0;i<__vis.length;i++){

    const ta0=__vis[i];

    if(ta0.dataset.f==="customer") __custDirty.push(ta0);

    else if(ta0.dataset.f==="model"||ta0.dataset.f==="orderno") __oneDirty.push(ta0);

  }

  if(__custDirty.length){

    const __m=batchFontFor(__custDirty, true);

    __custDirty.forEach(ta=>{ const v=__m.get(ta); const s=v?v+"px":""; if(ta.style.fontSize!==s) ta.style.fontSize=s; });

  }

  if(__oneDirty.length){

    const __m=batchFontFor(__oneDirty, false);

    __oneDirty.forEach(ta=>{ const v=__m.get(ta); const s=v?v+"px":""; if(ta.style.fontSize!==s) ta.style.fontSize=s; });

  }

  // 读写分离：先批量写 auto，再批量读高度（这样浏览器只会做一次布局）

  for(let i=0;i<__vis.length;i++) __vis[i].style.height="auto";

  const raw=[];

  for(let i=0;i<__vis.length;i++) raw.push(__vis[i].scrollHeight);

  for(let i=0;i<__vis.length;i++){

    const ta=__vis[i];

    // ★ 没有布局盒（折叠/合并/隐藏列 → display:none）时 scrollHeight 恒为 0：

    //   这次测量作废，缓存清掉（不留 0 的结果），等它重新显示时自然会再测一次。

    //   老代码把 26px 缓存住 → 展开后因为「值没变」被跳过 → 长文本只显示一行被截断。

    if(raw[i]===0){ ta._fitVal=undefined; if(ta.style.height!=="26px") ta.style.height="26px"; continue; }

    const h=Math.max(26, raw[i]+2);   /* ★ 2026-11-12：同上，批量版保持一致 */

    const v=h+"px";

    if(ta.style.height!==v) ta.style.height=v;

    const td=ta.closest("td");

    if(td && td.rowSpan>1){ const tv=(h+4)+"px"; if(td.style.height!==tv) td.style.height=tv; }

  }

}

// —— 性能优化：输入时的全表刷新合批。打字会连续触发 recalc / 合并 / 折叠 / 高亮等多轮全表遍历，

//    用微任务队列合并成一次执行，重复调用只跑一遍。

/* ★★ 2026-11-10 输入提速：单格 fitTextarea 要读 scrollHeight（强制重排整张 150 行表），

   原来每敲一个键同步做一次，实测 40ms。挪到 rAF 合批后连续打字只在下一帧量一次，

   同步 input handler 只剩改值；显示结果完全一致（只晚一帧调整框高）。 */

let _fitActiveTa=null, _fitActiveTimer=0;

function fitActiveTextarea(){

  const ta=_fitActiveTa; _fitActiveTa=null;

  if(ta && ta.isConnected) fitTextarea(ta);

}

/* ★ 2026-11-30 打字流畅：测高/缩字号是「读 scrollHeight 强制重排」的重活（300行下单个中文长文本格 83ms），
   逐字母跑就是卡顿主因。改成停手 180ms 后才测一次；输入法组合期即使到点也不测，等 compositionend 再排。 */
function scheduleFitActive(ta){
  _fitActiveTa=ta;
  clearTimeout(_fitActiveTimer);
  _fitActiveTimer=setTimeout(()=>{
    _fitActiveTimer=0;
    if(_imeComposing) return;
    fitActiveTextarea();
  }, 180);
}

/* ★ 打字期间不重建合并单元格：mergeCustomerCells 每次把 150 行 × 3 格的

   display / rowSpan / height 全部复位，等于每敲一个字把整张表布局弄脏一次。

   视觉分组晚 120ms 更新看不出来；数值合计 / KPI 仍在 recalc 里即时算。 */

var _mergeT=0, _mergePending=false;

function scheduleMerge(){

  _mergePending=true;

  if(_imeComposing) return;   // ★ 2026-11-30：输入法组合期不排合并定时器，等 compositionend 统一排（300行下每次合并 227ms）

  clearTimeout(_mergeT);

  _mergeT=setTimeout(function(){ _mergeT=0; if(_mergePending){ _mergePending=false; mergeCustomerCells(); } }, 120);

}

function flushMerge(){

  if(_mergeT){ clearTimeout(_mergeT); _mergeT=0; }

  if(_mergePending){ _mergePending=false; mergeCustomerCells(); }

}

function recalcLite(){ recalc(true, true); }   // 具名包装：便于合批调度器按引用去重

// 数量改动 -> 箱数第一时间按「数量÷每箱件数」(保留一位小数) 重算；箱数只读，不手改
function liveBoxFromQty(tr){
  if(!tr || !isDataRow(tr)) return;
  const R=rowRefs(tr); if(!R || !R.qty || !R.box) return;
  const qty=qtyNum(R.qty.value);
  const perbox=parseFloat(R.perbox.value)||0;
  const boxInput=R.box;
  const autoBox=(qty>0 && perbox>0)?Math.round((qty/perbox)*10)/10:0;   // 保留一位小数
  if(boxInput.dataset.manual!=="1") setValIfChanged(boxInput, autoBox>0?autoBox.toFixed(1):"");
  const box=parseFloat(boxInput.value)||0;
  const cwtInput=R.cwt;
  if(cwtInput){
    const autoCwt=box>0?(box*0.07).toFixed(2):"";
    if(cwtInput.dataset.deleted==="1") setValIfChanged(cwtInput, "");
    else setValIfChanged(cwtInput, autoCwt);
    const cwtShow=R.cwtShow; if(cwtShow){ const t=cwtInput.value||""; if(cwtShow.textContent!==t) cwtShow.textContent=t; }
  }
}


let _rq=0, _rjobs=null, _rqRAF=false, _imeComposing=false;   /* _imeComposing: 输入法组合期暂停重算（WPS 式流畅，2026-11-30） */

function flushRefresh(){

  if(!_rq) return;

  if(typeof cancelAnimationFrame==="function" && _rqRAF) cancelAnimationFrame(_rq); else clearTimeout(_rq);

  _rq=0; _rqRAF=false;

  const j=_rjobs; _rjobs=null;

  if(j) j.forEach(f=>{ try{ f(); }catch(e){} });

}

function scheduleRefresh(){

  for(let i=0;i<arguments.length;i++){

    if(!_rjobs) _rjobs=new Set();

    _rjobs.add(arguments[i]);

  }

  /* ★ 2026-11-30 WPS 式流畅：中文输入法组合期（打拼音、选候选字）暂停重算。
     浏览器在 composition 期间每敲一个字母都派发 input，原来每次都跑全表 recalc + 读 scrollHeight
     强制重排，慢机/300 行下就是「打字卡」。打字过程只攒任务，选完字 compositionend 时统一刷一次。
     显示结果完全一致：只是把中间态的多次重算合并成选字后的一次。 */
  if(_imeComposing) return;

  if(_rq) return;

  if(typeof requestAnimationFrame==="function"){ _rqRAF=true; _rq=requestAnimationFrame(flushRefresh); }

  else { _rqRAF=false; _rq=setTimeout(flushRefresh, 16); }

}

/* ★ 2026-11-30 输入法组合期监听：组合期间 _imeComposing=true，scheduleRefresh 只攒任务不跑；
   选完字（compositionend）统一 flushRefresh 一次——和 WPS 一样，拼音上屏前不做无谓的重排。 */
document.addEventListener("compositionstart", ()=>{ _imeComposing=true; }, true);
document.addEventListener("compositionend", ()=>{
  _imeComposing=false;
  if(_fitActiveTa){ clearTimeout(_fitActiveTimer); _fitActiveTimer=setTimeout(()=>{ _fitActiveTimer=0; fitActiveTextarea(); }, 30); }   // 组合结束补一次测高
  /* 组合期 scheduleRefresh 只攒任务、没排 rAF（_rq=0），此时直接调 flushRefresh 会被 !_rq 挡掉。
     所以这里重新排一帧，让攒下的重算/测高/保存走正常合批路径一次性做掉。 */
  if(_rjobs && !_rq){
    if(typeof requestAnimationFrame==="function"){ _rqRAF=true; _rq=requestAnimationFrame(flushRefresh); }
    else { _rqRAF=false; _rq=setTimeout(flushRefresh, 16); }
  }
  if(typeof _mergePending!=="undefined" && _mergePending){ clearTimeout(_mergeT); _mergeT=setTimeout(function(){ _mergeT=0; if(_mergePending){ _mergePending=false; mergeCustomerCells(); } }, 60); }   // 组合结束后补一次合并
  /* ★ 2026-11-30：型号栏拼音候选期跳过了 showAC，选完字这里补一次匹配，保证待选列表/Enter填入照常可用。
     只处理当前聚焦的型号 textarea，避免动到别的格子。 */
  try{
    const ae=document.activeElement;
    if(ae && ae.getAttribute && ae.getAttribute("data-f")==="model" && ae.value && ae.value.trim()){
      const row=ae.closest("tr");
      if(row && typeof showAC==="function") showAC(ae, row, true);
    }
  }catch(e){}
}, true);

// ===================== 误删撤回 + WPS 式单元格导航 =====================

let undoStack=[];
// ===================== WPS 风格通用撤销 / 恢复 =====================


// ★ 设计：整表快照式。每个「编辑动作」在动手之前把「当前整表 + 客户吨位」拍一张快照压栈，

//   撤销 = 恢复这张快照；恢复 = 把快照再放回去。

//   这样任何编辑动作（加行 / 删行 / 粘贴 / 改单元格 / 改日期 / 改吨位 / 导入记录）都能撤销，

//   不像旧的 undoStack 只能撤「删掉的行」。

//   快照里 rows 是 collectRowData() 的 20 字段行数据，和 writeDraftNow()/rec.rows 完全同构。


let gUndoStack=[];   // [{label, rows:[行字段数组], ct:{客户吨位对象}}]


let gRedoStack=[];   // 恢复栈（新操作会清空它 —— WPS 语义）


const G_UNDO_MAX=30;   // ★ 撤销/恢复最多 30 步（2026-11-06 用户口径：先试 10 步，随后改回 30 步）；两个栈共用此上限


let pendingCellSnap=null;   // ★ 单元格编辑：当前聚焦控件的「改前整表快照」


let pendingCellOld="";       // ★ 单元格编辑：聚焦时的原值（用来判断内容是不是真变了）


let pendingCellOwner=null;   // ★ 这张快照是给哪个控件拍的（防止张冠李戴）


let gPasteSnap=null;         // ★ 粘贴：动手之前拍的快照（粘贴会改表，得在改之前拍）


const G_COL_LABEL={shipdate:"发货日期", customer:"送达方", code:"物料编码", model:"型号", qty:"发货数量",


  shippt:"发货点", unit:"单重", perbox:"每箱件数", ton:"产品重量T", box:"箱数", cwt:"箱重T",


  delivery:"交货单", remark:"时效要求", logistics:"物流", orderno:"客户订单号"};


// 拍一张「当前整表 + 当前客户吨位」的快照


function takeTableSnapshot(label){


  return { label: label||"编辑", rows: allRows().map(collectRowData), ct: loadCT() };


}


// 动手之前调用：把「当前状态」压进撤销栈。

//   snapOverride 非空时用它当快照（改前状态已知的场合：单元格编辑、粘贴）。


function gPushUndo(label, snapOverride){


  let st=null;


  try{ st=snapOverride || takeTableSnapshot(label); }catch(e){ return; }


  if(st && label) st.label=label;


  try{ gUndoStack.push(st); }catch(e){ return; }


  if(gUndoStack.length>G_UNDO_MAX) gUndoStack.shift();


  gRedoStack.length=0;   // ★ WPS 语义：一旦有了新操作，之前的「恢复」就作废了


  updateUndoBtn(); updateRedoBtn();


}


// 整表恢复：把快照放回表格（★ 只重建真正变化的行，其余行原样复用）


// ★ 性能（2026-11-06）：撤销/恢复不再整表重建。
//   旧做法：删光所有行 → 按快照重新 addRow 一遍。150 行 = 150 次 DOM 创建 + 1800 次事件绑定，
//   而且所有 textarea 都变成"新的"，fitTextareas 被迫全表量高度（强制同步重排）——实测一次撤销 280ms。
//   新做法：给每行算一个「内容签名」，内容没变的行直接复用原来的 DOM（事件、折叠态、筛选态、
//   文本框高度缓存全都在），只重建真正变化的少数几行；顺序变了也只是把已有行挪一下位置。
const G_ROW_FIELDS=["shipdate","customer","code","model","qty","shippt","unit","perbox",
  "ton","tonManual","delivery","box","boxManual","cwt","cwtDeleted","remark",
  "logistics","orderno","logisticsManual","noCar"];

function _sigVal(v){
  if(v===undefined||v===null) return "~";
  if(v===true||v===1||v==="1"||v==="true") return "T";
  if(v===false||v===0||v==="0"||v==="false"||v==="") return "F";
  return "S"+String(v);
}
function rowDataSig(r){
  if(!r) return "";
  let out="";
  for(let i=0;i<G_ROW_FIELDS.length;i++) out+=_sigVal(r[G_ROW_FIELDS[i]])+"\u0001";
  return out;
}

// ★ 撤销/恢复专用：新行的文本框先给默认高度（画面不跳），精确高度等浏览器空闲再量。
//   量高度要读 scrollHeight，会强制整表重排；放在点击的同步路径里就是 100ms+ 的"点了没反应"。
// 把所有待量高度的格子攒成一批，等浏览器空闲时一次量完（去重，连续撤销不会排一堆任务）
function scheduleFitIdle(){
  if(!_fitSoonTas.length || _fitSoonPend) return;
  _fitSoonPend=1;
  const run=()=>{
    _fitSoonPend=0;
    const list=_fitSoonTas; _fitSoonTas=[];
    if(_fitDefer){ for(let i=0;i<list.length;i++) _fitSoonTas.push(list[i]); scheduleFitIdle(); return; }
    try{ fitTextareas(true, list); }catch(e){}
  };
  if(typeof window.requestIdleCallback==="function") window.requestIdleCallback(run,{timeout:300});
  else if(typeof window.requestAnimationFrame==="function") window.requestAnimationFrame(()=>setTimeout(run,0));
  else setTimeout(run,0);
}

// 新建的行：先给默认高度（画面不跳），登记到空闲队列等精确校正
function scheduleFitRows(trs){
  try{
    for(let i=0;i<trs.length;i++){
      if(!trs[i]) continue;
      const ts=trs[i].querySelectorAll("textarea");
      for(let k=0;k<ts.length;k++){
        const ta=ts[k];
        if(!ta.style.height) ta.style.height="26px";   // 与页面默认行高一致，先稳住画面
        ta._fitVal=ta.value;                            // 别让以后任何一次全表 fit 把它当"新元素"
        _fitSoonTas.push(ta);
      }
    }
    scheduleFitIdle();
  }catch(e){}
}

function restoreTableSnapshot(st){
  if(!st) return;
  const tb=$("tbody");
  [...tb.children].filter(tr=>!isDataRow(tr)).forEach(tr=>tr.remove());   // 清掉小计行 / 隔离带

  const want=st.rows||[];
  const cur=[...tb.children].filter(isDataRow);

  // ① 按内容签名把现有行放进池子；签名相同 = 行里的每个字段都一样，可以直接复用 DOM
  const pool=new Map();
  for(let i=0;i<cur.length;i++){
    const sig=rowDataSig(collectRowData(cur[i]));
    const q=pool.get(sig);
    if(q) q.push(cur[i]); else pool.set(sig,[cur[i]]);
  }

  // ② 目标快照里每一行：能复用就复用，复用不了才新建
  const out=new Array(want.length); let made=0; const fresh=[];
  for(let i=0;i<want.length;i++){
    const q=pool.get(rowDataSig(want[i]));
    if(q&&q.length){ out[i]=q.shift(); }
    else { out[i]=addRow(want[i], null, null, true); made++; fresh.push(out[i]); }
  }

  // ③ 没被复用的旧行删掉（新建的行本来就不在 cur 里，不受影响）
  const keep=new Set();
  for(let i=0;i<out.length;i++) if(out[i]) keep.add(out[i]);
  for(let i=0;i<cur.length;i++) if(!keep.has(cur[i]) && cur[i].parentNode===tb) cur[i].remove();

  // ④ 按快照顺序摆好：从后往前，位置本来就对的就不动（避免无谓的 DOM 移动）
  let anchor=null;
  for(let i=out.length-1;i>=0;i--){
    const tr=out[i]; if(!tr) continue;
    if(anchor===null){ if(tb.lastElementChild!==tr) tb.appendChild(tr); }
    else if(tr.nextElementSibling!==anchor) tb.insertBefore(tr, anchor);
    anchor=tr;
  }

  // ⑤ 客户吨位：内容没变就不写盘、不触发云端 autoPush
  try{ if(st.ct){ const now=loadCT(); if(JSON.stringify(now)!==JSON.stringify(st.ct)) saveCT(st.ct); } }catch(e){}

  // ⑥ 刷新链：★ 不再强制清 __foldSig。
  //   旧版整表重建后所有折叠按钮 / 合并格都没了，才必须清指纹逼 foldByDate 重画一遍；
  //   现在未变的行是复用原 DOM 的，按钮和 rowSpan 都还在。让指纹自己判断：
  //   分组没变 → 短路不重排（这是提速的关键）；改了客户/日期/行数 → 指纹变，自动全量刷新。
  //   强行清指纹会让 150 行的合并单元格全部重建，读一次高度就触发整表重排，实测多花 140ms。
  // ★ 整条刷新链放进「测高延迟模式」：改客户名/加行时 foldByDate 会重算合并单元格，
  //   它内部那次全表 fitTextareas 曾经让恢复一步慢到 138ms。现在全部只登记、空闲时统一量。
  _fitDefer=1;
  try{
    reindex(); recalc(); styleShipdate(); markRowStates();
    carFixAll(); mergeCustomerCells();   // ★ 无条件重建：先摘孤儿后缀，再清残留合并格（车号没变也要重建，否则列错位）
    try{ if(isFilterActive()) applyFilter(); else foldByDate(); }catch(e){}
  }finally{ _fitDefer=0; }
  if(fresh.length) scheduleFitRows(fresh);   // 新行也一并登记，空闲时精确校正
  saveDraftNow(); updateCheckAll(); updateUndoBtn(); updateRedoBtn();
}

// 撤销一步


function gUndo(){


  const st=gUndoStack.pop();


  if(!st){ toast("没有可撤销的操作"); return; }


  gRedoStack.push(takeTableSnapshot(st.label));   // ★ 撤销前的当前状态 → 恢复栈


  if(gRedoStack.length>G_UNDO_MAX) gRedoStack.shift();


  undoStack.length=0;   // ★ 整表快照已经把删除恢复干净了，旧栈留着会重复插行


  restoreTableSnapshot(st);


  toast("已撤销："+(st.label||"上一步"));


}


// 恢复一步


function gRedo(){


  const st=gRedoStack.pop();


  if(!st){ toast("没有可恢复的操作"); return; }


  gUndoStack.push(takeTableSnapshot(st.label));   // ★ 恢复前的当前状态 → 撤销栈


  if(gUndoStack.length>G_UNDO_MAX) gUndoStack.shift();


  undoStack.length=0;


  restoreTableSnapshot(st);


  toast("已恢复："+(st.label||"上一步"));


}


// 恢复按钮的可用状态


function updateRedoBtn(){ const b=$("redoBtn"); if(b){ b.disabled=gRedoStack.length===0; b.title="恢复上一步（还可恢复 "+gRedoStack.length+"/"+G_UNDO_MAX+" 步，Ctrl+Y / Ctrl+Shift+Z）"; } }


// 撤销按钮的可用状态：通用栈和旧撤回栈都空了才灰


function updateUndoBtn(){ const b=$("undoBtn"); if(b){ const n=gUndoStack.length+undoStack.length; b.disabled=(n===0); b.title="撤销上一步（还可撤销 "+n+"/"+G_UNDO_MAX+" 步，Ctrl+Z）"; } }


// ★ 单元格编辑钩子：给可编辑控件（input / textarea / select）用。

//   聚焦时记一张「改前整表快照」；失焦（change）且内容确实变了才压栈。

//   绝不在 input 事件上压栈 —— 打字过程会连着触发，会压一堆垃圾快照。


function gCellUndoHook(el){


  if(!el) return;


  el.addEventListener("focus", ()=>{


    try{ pendingCellSnap=takeTableSnapshot("改单元格"); pendingCellOld=el.value; pendingCellOwner=el; }catch(e){}


  });


  el.addEventListener("change", ()=>{


    try{


      if(!pendingCellSnap) return;


      if(pendingCellOwner && pendingCellOwner!==el) return;   // ★ 这张快照不是给这个控件拍的 → 不压栈


      if(el.value===pendingCellOld) return;                     // ★ 内容没真变 → 不压栈


      const snap=pendingCellSnap; pendingCellSnap=null; pendingCellOwner=null;


      const nm=G_COL_LABEL[el.dataset.f]||el.dataset.f||"单元格";


      gPushUndo("改「"+nm+"」", snap);                          // ★ 压「改前」快照


    }catch(e){}


  });


}


const EDITABLE_COLS=[3,4,5,6,7,8,9,10,12,14,15,16];   // 可编辑列的 nth-child 列号（跳过 #/✓/箱重T/客户吨位/操作；12=产品重量T 14=物流 15=客户订单号 16=物料编码）

function collectRowData(tr){

  // ★ 性能：撤回需要在删除每行前快照一次，原来一次 15 次 querySelector；改用行引用缓存

  const R=rowRefs(tr);

  const g=f=>R[f]?R[f].value:"";

  const tonI=R.ton, boxI=R.box, cwtI=R.cwt;

  return {

    shipdate:g("shipdate"), customer:g("customer"), code:g("code"), model:g("model"),

    qty:g("qty"), shippt:g("shippt"), unit:g("unit"), perbox:g("perbox"),

    ton:tonI?tonI.value:"", tonManual:(tonI&&tonI.dataset.manual==="1"),

    delivery:g("delivery"), box:boxI?boxI.value:"", boxManual:(boxI&&boxI.dataset.manual==="1"),

    cwt:cwtI.value, cwtDeleted:(cwtI.dataset.deleted==="1"),

    remark:g("remark"),

    // ★★ 物流值本身也必须在这份字段表里！原来漏了这一项：

    //    发布时读不到 → 记录里物流变成 "/"（2026-09-23 实测踩到）；

    //    撤回时也读不到 → 只能靠 addRow 再按客户自动带一次，手填过的物流就串了。

    logistics:g("logistics"),

    orderno:g("orderno"),   // 客户订单号（可选，部分客户需填写）

    // ★ 手填物流标记也要带上：撤回/发布都走这一份字段表，缺了它「手填的物流」会被自动带出冲掉

    logisticsManual:!!(R.logistics&&R.logistics.dataset.manual==="1"),

    noCar:tr.dataset.carPin==="1"      // 撤回恢复时别把「不要后缀」弄丢

  };

}

function visibleRows(){ return [...$("tbody").children].filter(r=>!r.classList.contains("subtotal")&&!r.classList.contains("isolation-band")&&!r.classList.contains("date-fold-hidden")&&!r.classList.contains("filter-hidden")&&!r.classList.contains("date-fold-placeholder")); }

function allRows(){ return [...$("tbody").children].filter(r=>!r.classList.contains("subtotal")&&!r.classList.contains("isolation-band")&&!r.classList.contains("date-fold-placeholder")); }   // 全部数据行（含折叠隐藏），用于删除/撤回等结构性操作

async function delRow(tr){

  if(!tr || !tr.parentNode) return;

  const list=allRows();

  const idx=list.indexOf(tr);

  if(idx<0) return;

  const model=tr.querySelector('[data-f="model"]')?.value?.trim()||"";

  const customer=tr.querySelector('[data-f="customer"]')?.value?.trim()||"";

  if(!await askConfirm(`确认删除第 ${idx+1} 行${model?"（型号："+model+"）":""}？\n删除后可通过「撤回」按钮或 Ctrl+Z 恢复。`, { title:"删除这一行？", okText:"删除", cancelText:"取消" })) return;

  gPushUndo("删除 1 行");

  const data=collectRowData(tr);

  /* ★ 2026-12-29d：点击路径只做「立刻看得见」的事 —— 行马上消失、提示马上出，
     全表重活（重编号/重算/合并单元格/写盘）挪到空闲时段异步跑。
     实测：849 行真实数据在 10 倍慢的办公机上，这堆重活要 3~4 秒，全同步跑就是「点半天没反应」。 */
  tr.remove();
  toast("已删除 1 行，可点「撤回」恢复");





  scheduleHeavy(function(){
    reindex(); recalc();
    carFixAll(); mergeCustomerCells();    // ★ 无条件重建：车号没变时也清残留合并格
    updateCheckAll(); updateUndoBtn();
    try{ fitTextareas(false, [...$("tbody").querySelectorAll('textarea[data-f="customer"]')]); }catch(e){}
    saveDraftNow();
  });

}

function undo(){

  const item=undoStack.pop();

  if(!item){ toast("没有可撤回的操作"); return; }

  if(item.positions && item.positions.length){

    // 批量删除（删空行）：按原行号从小到大回插，恢复到原来的位置

    [...item.positions].sort((a,b)=>a.atIndex-b.atIndex).forEach(p=>{

      const list=allRows();

      addRow(p.data, null, list[p.atIndex]||null, true);

    });

  } else {

    const list=allRows();

    const ref=list[item.atIndex]||null;

    item.rows.forEach(d=>{ addRow(d, null, ref, true); });

  }

  reindex(); recalc();

  carFixAll(); mergeCustomerCells();   // ★ 无条件重建：撤回后行顺序变了，合并格必须重算

  styleShipdate(); fitTextareas(); saveDraftNow(); updateCheckAll(); updateUndoBtn();

  toast("已撤回删除，恢复 "+(item.positions?item.positions.length:item.rows.length)+" 行");

}

// ===================== 一键删除空白行 =====================

// 空白行判定：这些「计划员会填」的列全空 = 空白行

// （发货日期默认带明天、箱重/产品重量T 是自动计算、物流是自动带出，都不算内容）

const BLANK_FIELDS=["customer","model","qty","shippt","delivery","remark","code"];

function rowIsBlank(tr){

  if(!tr) return false;

  // 手动改过的产品重量T / 箱数 / 物流 视为有内容

  const manual=["ton","box","logistics"];

  for(const f of manual){

    const el=tr.querySelector(`[data-f="${f}"]`);

    if(el && el.dataset.manual==="1" && String(el.value).trim()!=="") return false;

  }

  return BLANK_FIELDS.every(f=>{

    const el=tr.querySelector(`[data-f="${f}"]`);

    return !el || String(el.value||"").trim()==="";

  });

}

async function cleanEmptyRows(){

  const list=allRows();

  const blanks=list.filter(rowIsBlank);

  if(!blanks.length){ toast("没有空白行，当前数据都是有效的 ✓"); return; }

  if(!await askConfirm(`检测到 ${blanks.length} 行空白行（送达方、型号、发货数量等全都没填），确认一键删除？\n\n删除后可通过「撤回」按钮或 Ctrl+Z 一次性恢复。`, { title:"一键删除空白行？", okText:"删除", cancelText:"取消" })) return;

  gPushUndo("删除 "+blanks.length+" 行空白行");

  const positions=blanks.map(tr=>({data:collectRowData(tr), atIndex:list.indexOf(tr)}));

  blanks.forEach(tr=>tr.remove());
  toast(`已删除 ${blanks.length} 行空白行，可点「撤回」恢复`);

  /* ★ 2026-12-29d：同上 —— 全表重活异步，别挡住用户 */
  scheduleHeavy(function(){
    reindex(); recalc();
    carFixAll(); mergeCustomerCells();
    updateCheckAll(); updateUndoBtn();
    try{ fitTextareas(); }catch(e){}
    saveDraftNow();
  });







}





// ===================== 多选批量删除 =====================

let lastCheckRow=null;   // Shift 连选的锚点（上一次勾选的那行）

function checkedRows(){   // 当前所有勾选中的数据行（含被折叠/筛选隐藏的行：用户勾了就算数）

  return allRows().filter(tr=>{ const R=rowRefs(tr); return R.rowCheck && R.rowCheck.checked; });

}

function updateDelCheckedBtn(){   // 按钮跟着勾选数量走：没勾=灰掉，勾了=亮起并显示数量

  const b=$("delCheckedBtn"); if(!b) return;

  const n=checkedRows().length;

  b.disabled = n===0;

  b.textContent = n ? ("🗑 批量删除("+n+")") : "🗑 批量删除";

}

function onRowCheck(tr, ev){

  const R=rowRefs(tr), box=R.rowCheck;

  if(!box){ updateCheckAll(); return; }

  if(ev && ev.shiftKey && lastCheckRow && lastCheckRow!==tr && lastCheckRow.parentNode){

    const rows=visibleRows();                       // Shift 连选只在当前看得见的行之间生效

    const a=rows.indexOf(lastCheckRow), b=rows.indexOf(tr);

    if(a>=0 && b>=0){

      const v=box.checked, from=Math.min(a,b), to=Math.max(a,b);

      for(let i=from;i<=to;i++){ const Bi=rowRefs(rows[i]).rowCheck; if(Bi) Bi.checked=v; }

    }

  }

  if(box.checked) lastCheckRow=tr;

  updateCheckAll();

}

function delCheckedRows(){

  const list=allRows();

  const sel=list.filter(tr=>{ const R=rowRefs(tr); return R.rowCheck && R.rowCheck.checked; });

  if(!sel.length){ toast("请先勾选要删除的行（表格最左边「✓」列的小方框）"); return; }

  const names=sel.slice(0,3).map(tr=>{ const c=rowRefs(tr).customer; const v=(c?c.value:"").trim(); return v||"（没填送达方）"; });

  const msg="确认删除勾选的 "+sel.length+" 行？\n\n"

    +names.join("、")+(sel.length>3 ? (" 等共 "+sel.length+" 行") : "")

    +"\n\n删除后可通过「撤回」按钮（或 Ctrl+Z）一次性恢复。";

  const go=()=>{

    gPushUndo("删除 "+sel.length+" 行");

    const positions=sel.map(tr=>({data:collectRowData(tr), atIndex:list.indexOf(tr)}));   // 先记位置，再删

    sel.forEach(tr=>tr.remove());
    toast("已删除 "+sel.length+" 行，可点「撤回」恢复");





    /* ★ 2026-12-29d：同上 —— 全表重活异步，别挡住用户 */
    scheduleHeavy(function(){
      reindex(); recalc();
      carFixAll(); mergeCustomerCells();    // ★ 无条件重建：车号没变时也清残留合并格
      updateCheckAll(); updateUndoBtn();
      try{ fitTextareas(); }catch(e){}
      saveDraftNow();
    });

  };

  const SL=window.ScanLib;

  if(SL && SL.uiConfirm) SL.uiConfirm(msg, go, {title:"批量删除", okText:"删除", cancelText:"取消"});

  else go();

}

// ===================== 勾选批量修改发货日期 =====================
function updateBatchDateBtn(){
  const b=$("batchDateBtn"); if(!b) return;
  const n=checkedRows().length;
  b.disabled = n===0;
  b.textContent = n ? ("📅 批量改日期("+n+")") : "📅 批量改日期";
}

function batchEditShipDate(){
  const sel=checkedRows();
  if(!sel.length){ toast("请先勾选要改发货日期的行（✓ 列）"); return; }
  const dates=[...new Set(sel.map(tr=>{ const v=(tr.querySelector('[data-f="shipdate"]')?.value||"").trim(); return v; }))].filter(Boolean).sort();
  const cur = dates.length ? dates[0] : (($("shipDate") && $("shipDate").value)||"");
  const SL=window.ScanLib;
  const html='<div style="padding:4px 2px"><label style="display:block;margin-bottom:8px;color:#374151;font-size:14px">统一改为发货日期</label><input type="date" class="smkcf-inp" id="bdDate" value="'+esc(cur)+'" style="width:100%;height:38px;font-size:15px"></div>';
  const onOk=(fw)=>{
    const nv=(fw.querySelector("#bdDate")?.value||"").trim();
    if(!nv) return "请选择一个发货日期";
    gPushUndo("批量改发货日期");

    sel.forEach(tr=>{ const inp=tr.querySelector('[data-f="shipdate"]'); if(inp) inp.value=nv; });
    sel.forEach(tr=>{ try{ carTick(tr); }catch(e){} });
    sortRowsByDate(); reindex(); foldByDate(); recalc(); saveDraft(); styleShipdate(); updateCheckAll();
    toast("已将 "+sel.length+" 行发货日期改为 "+nv);
    return "";
  };
  if(SL && SL.uiForm){
    SL.uiForm("批量修改发货日期（已勾选 "+sel.length+" 行"+(dates.length?("，当前含日期："+dates.join("、")):"")+"）", html, onOk, { title:"批量改发货日期", icon:'📅', okText:"确定修改", cancelText:"取消" });
  } else {
    const nv=prompt("将勾选的 "+sel.length+" 行发货日期统一改为（YYYY-MM-DD）：", cur);
    if(nv && nv.trim()){
      const v=nv.trim();
      gPushUndo("批量改发货日期");

      sel.forEach(tr=>{ const inp=tr.querySelector('[data-f="shipdate"]'); if(inp) inp.value=v; });
      sel.forEach(tr=>{ try{ carTick(tr); }catch(e){} });
      sortRowsByDate(); reindex(); foldByDate(); recalc(); saveDraft(); styleShipdate(); updateCheckAll();
      toast("已将 "+sel.length+" 行发货日期改为 "+v);
    }
  }
}

function findCell(tr, colNum){

  const td=tr.children[colNum-1];

  if(!td) return null;

  if(td.style.display==="none") return null;

  const el=td.querySelector("input,textarea");

  return el||null;

}

function navigateFrom(el, ci, dCol, dRow){

  const rows=visibleRows();

  const tr=el.closest("tr");

  const rIdx=rows.indexOf(tr);

  if(rIdx<0) return;

  let newCi=ci+dCol, newRi=rIdx+dRow;

  if(newRi<0||newRi>=rows.length) return;          // 行越界：不导航

  const targetRow=rows[newRi];

  let target=findCell(targetRow, EDITABLE_COLS[newCi]);

  if(!target){                                    // 目标列被合并隐藏：就近找同行可见单元格

    for(let off=1; off<EDITABLE_COLS.length; off++){

      const a=EDITABLE_COLS[newCi-off], b=EDITABLE_COLS[newCi+off];

      if(a){ const t=findCell(targetRow,a); if(t){ target=t; break; } }

      if(b){ const t=findCell(targetRow,b); if(t){ target=t; break; } }

    }

  }

  if(target){ target.focus(); try{ if(target.select) target.select(); }catch(_){} }

}

function onCellKey(e){

  if(!e.target || !e.target.closest) return;

  // 回车仅确认当前单元格并离开，不再下移；textarea 中 Shift+Enter 保留默认换行

  if(e.key==="Enter"){

    if(e.shiftKey) return;

    e.preventDefault();

    e.target.blur();

    return;

  }

  let dCol=0, dRow=0, handled=false;

  if(e.key==="ArrowUp"){ dRow=-1; handled=true; }

  else if(e.key==="ArrowDown"){ dRow=1; handled=true; }

  else if(e.key==="Tab"){ dCol=e.shiftKey?-1:1; handled=true; }

  else if(e.key==="ArrowLeft"){ dCol=-1; handled=true; }

  else if(e.key==="ArrowRight"){ dCol=1; handled=true; }

  if(!handled) return;

  if(acEl) return;                                // 自动补全打开时交给它处理

  e.preventDefault();

  const ci=EDITABLE_COLS.indexOf(e.target.closest("td").cellIndex+1);

  if(ci<0) return;

  navigateFrom(e.target, ci, dCol, dRow);

}

function unmergeRow(tr){

  // 取消单行的客户/时效要求/客户吨位合并（★ 复用行引用缓存，不再逐列 querySelector）

  const R=rowRefs(tr);

  const cells=[R.cellCustomer, R.cellRemark, R.cellSubton];

  for(let i=0;i<cells.length;i++){

    const c=cells[i];

    // ★ 性能（2026-11-26）：全部加「变化才写」守卫 —— 无谓的 style/rowSpan/class 写
    //   会让浏览器重算这一格的样式，合并/取消合并时是每格一次。
    if(c){
      if(c.style.display==="none") c.style.display="";
      if(c.rowSpan!==1) c.rowSpan=1;
      if(c.classList.contains("merged-cell")) c.classList.remove("merged-cell");
      if(c.classList.contains("remark-diff")) c.classList.remove("remark-diff");
      if(c.hasAttribute("title")) c.removeAttribute("title");
      if(c.style.height) c.style.height="";
    }

  }

}

// ===================== 「时效要求」组内一致性（2026-10-26）=====================

// 背景：过去「时效要求」与「客户」一起做 rowspan 合并，组内只显示首行的值：

//   ① 组内各行本来不同的到货要求被合并掩盖，肉眼看不出来（同一客户同一天、不同交货单，到货时间可以不同）；

//   ② 改合并格只写到首行 → 其余行还留着旧值 → 编辑页 / 发布 / 查看页 三处对不上（容易出错）。

// 现在口径（与发布端 remarkMap 完全一致）：

//   · 组内各行时效要求一致 → 合并成一格显示；改这格 = 改整组（同步写回全组）；

//     组内空行也补成同一个值 → 编辑页所见 = 落库 = 发布 = 查看页。

//   · 组内出现不同的到货要求 → 绝不合并，逐行显示各自真值 + 橙色标记提示核对。

//   · 换车（客户变了）→ 时效要求跟着新车组同步：继承旧车组的值跟着走，单独填的保留。

let __remarkMap={};             // key（客户|发货日期）→ 组内全部数据行（DOM 顺序，含折叠/筛选隐藏行）

let __remarkPrev=new Map();     // 行 → 上一轮的车组上下文 {key, val}：换车时判断「这值是不是继承来的」

let __remarkFilled=false;       // 本轮是否补写过空值（补空后要落盘，保证「编辑页所见 = 落库」）

function remarkKeyOf(tr){

  const R=rowRefs(tr);

  const cust=((R.customer&&R.customer.value)||"").trim();

  const date=((R.shipdate&&R.shipdate.value)||"").trim();

  return (cust&&date)?(cust+"|"+date):"";

}

// 组内全部数据行（同一客户+同一发货日期 = 同一辆车）

function remarkRowsByKey(key){

  if(!key) return [];

  return __remarkMap[key]||[];

}

// 实时按 key 找同组行（不看缓存）：给「换车同步」用

function remarkPeersByKey(key, self){

  const out=[];

  if(!key) return out;

  const kids=[...$("tbody").children].filter(isDataRow);

  for(let i=0;i<kids.length;i++){

    if(kids[i]===self) continue;

    if(remarkKeyOf(kids[i])===key) out.push(kids[i]);

  }

  return out;

}

// 扫一组行的时效要求 → {vals:各不相同的非空值, first:首个非空值}

function remarkScan(rows){

  const vals=[]; let first="";

  for(let i=0;i<rows.length;i++){

    const R=rowRefs(rows[i]);

    const v=((R.remark&&R.remark.value)||"").trim();

    if(!v||v==="/") continue;

    if(vals.indexOf(v)<0) vals.push(v);

    if(!first) first=v;

  }

  return {vals:vals, first:first};

}

// 只把组内「空」的行补成同一个值，绝不覆盖已有的不同值（与发布端 remarkMap 兜底同口径）

function remarkFillEmpty(rows,V){

  if(!V) return false;

  let ch=false;

  for(let i=0;i<rows.length;i++){

    const R=rowRefs(rows[i]);

    if(!R.remark) continue;

    const cur=(R.remark.value||"").trim();

    if(cur && cur!=="/") continue;

    if(cur===V) continue;

    R.remark.value=V; ch=true;

  }

  if(ch) __remarkFilled=true;

  return ch;

}

// 被合并格代表的那一整组（改合并格 = 改整组，折叠/筛选隐藏的行一起改）

function remarkFollowers(tr){

  const key=remarkKeyOf(tr);

  if(!key) return [];

  return remarkPeersByKey(key, tr);

}

// 换车同步（通用路径：客户一变就生效，改型号/手动改客户都走这里）

//   本行空 → 取新车组的值；本行是继承旧车组的值 → 换成新车组的值；本行是单独填的 → 保留

function remarkAdoptMoved(tr, newKey, prev){

  const peers=remarkPeersByKey(newKey, tr);

  if(!peers.length) return;

  const s=remarkScan(peers);

  if(s.vals.length!==1 || !s.first) return;   // 新组本身就五花八门/没填 → 不动，留给用户核对

  const R=rowRefs(tr);

  if(!R.remark) return;

  const cur=((R.remark.value||"").trim());

  if(cur && cur!=="/"){

    if(!prev || !prev.val || cur!==prev.val) return;   // 本行是单独填的 → 保留

  }

  if(cur===s.first) return;

  R.remark.value=s.first;

}

// 换车同步（applyCustomerToRow 路径：改型号自动带出客户时）

function remarkAdoptNewCar(tr, oldKey, oldVals){

  const newKey=remarkKeyOf(tr);

  if(!newKey || newKey===oldKey) return;

  const peers=remarkPeersByKey(newKey, tr);

  if(!peers.length) return;

  const s=remarkScan(peers);

  if(s.vals.length!==1 || !s.first) return;

  const R=rowRefs(tr);

  if(!R.remark) return;

  const cur=((R.remark.value||"").trim());

  if(cur && cur!=="/"){

    if(!oldKey || !oldVals || oldVals.length===0 || oldVals.indexOf(cur)<0) return;   // 单独填的 → 保留

  }

  if(cur===s.first) return;

  R.remark.value=s.first;

}

let __merging = false;

// ★ 性能（2026-11-25）：合并态复位小工具。

//   原版 merge 是「先全清、再按组重设」；性能改造去掉了「先全清」，

//   于是每种角色（多行组首行 / 单行组 / 空客户行 / 被隐藏行）都必须**显式**

//   写出自己的目标状态。漏掉任何一种，都会残留上一轮的 display:none ——

//   表现为「该显示的没显示」、客户吨位少算（吨位是合并格显示的，隐藏就不计）。

function __soloMergeCell(td){

  if(!td) return;

  if(td.style.display==="none") td.style.display="";

  if(td.rowSpan!==1) td.rowSpan=1;

  if(td.classList.contains("merged-cell")) td.classList.remove("merged-cell");

  if(td.style.height) td.style.height="";

}

function __soloRemarkCell(td){

  if(!td) return;

  if(td.style.display==="none") td.style.display="";

  if(td.rowSpan!==1) td.rowSpan=1;

  if(td.classList.contains("merged-cell")) td.classList.remove("merged-cell");

  if(td.classList.contains("remark-diff")) td.classList.remove("remark-diff");

  if(td.hasAttribute("title")) td.removeAttribute("title");

  if(td.style.height) td.style.height="";

}

// 吨位格：原版单行组也会加 merged-cell，所以这里**不能**摘掉它

function __soloSubtonCell(td){

  if(!td) return;

  if(td.style.display==="none") td.style.display="";

  if(td.rowSpan!==1) td.rowSpan=1;

  if(td.style.height) td.style.height="";

}

function mergeCustomerCells(){

  if(typeof _mergeT!=="undefined" && _mergeT){ clearTimeout(_mergeT); _mergeT=0; }

  if(typeof _mergePending!=="undefined") _mergePending=false;

  if(__merging) return;          // 防止同步 input.value 触发 input 事件导致死循环

  __merging = true;

  try {

  // 按「客户+发货日期」分组，合并客户、时效要求、客户吨位合计三列；基于全部数据行合并

  const allRows=[...$("tbody").children].filter(isDataRow);

  // ★ 「时效要求」组索引（同一客户+同一发货日期 = 同一辆车）：与发布端 remarkMap 同范围（全部数据行）

  __remarkMap={};

  for(let i=0;i<allRows.length;i++){

    const k=remarkKeyOf(allRows[i]);

    if(!k) continue;

    if(!__remarkMap[k]) __remarkMap[k]=[];

    __remarkMap[k].push(allRows[i]);

  }

  // ★ 换车同步：这一行换到了另一辆车（客户变了）→ 时效要求跟着新车组走

  //   （继承旧车组的值 → 换成新车组的值；单独填的 → 保留；新车组五花八门 → 不动，只标差异让用户核对）

  for(let i=0;i<allRows.length;i++){

    const tr=allRows[i];

    const k=remarkKeyOf(tr);

    if(!k) continue;

    const _prev=__remarkPrev.get(tr);

    if(!_prev || !_prev.key || _prev.key===k) continue;

    remarkAdoptMoved(tr, k, _prev);

  }

  // ★ 组内空行按「组内首个非空值」补齐（= 发布端 remarkMap 兜底口径）

  //   → 编辑页所见 = 落库 = 发布 = 查看页，不会再出现「这里空、那里有值」的错位

  for(const _k in __remarkMap){

    const _grp=__remarkMap[_k];

    const _s=remarkScan(_grp);

    if(_s.first) remarkFillEmpty(_grp, _s.first);

  }

  // 1) 记录每行要处理的三个合并格

  // ★★ 性能（2026-11-25）：原来这里是「先把全部数据行的合并状态清空，再按分组重新设置」。

  //   300 行时每轮 merge 要写 4800+ 次 style、3000+ 次 rowspan/class —— 每次样式写都让浏览器

  //   重算样式并重排整张表，这是「打字越打越卡」的第一来源（实测打字中位 169ms、最大 886ms）。

  //   现在改成：分组逻辑算出每格**应该**是什么状态，只在与现状不同时才写。

  //   显示结果逐格完全相同（已用等价性脚本按 td 逐个比对过），样式写入降到约 1/6。

  const __custCells=[], __remarkCells=[], __subCells2=[];

  // ★★ 性能（2026-11-26）：group-end 的「现状集」与「目标集」，用于差异写。
  //   __geNow = DOM 现状（读，不写）；__geWant = 本轮可见分组的组尾行。
  const __geNow=new Set(), __geWant=new Set();

  allRows.forEach(tr=>{

    // ★★ 性能（2026-11-26）：这里原来是对每行做 classList.remove("group-end")，
    //   后面再给组尾行 add 回来 —— **净效果为零**（最终 class 一模一样），
    //   但 Blink 的 DOMTokenList.add() 即使 token 已存在也会重写 class 属性，
    //   于是每轮 merge 白写 3646 次 tr[class]，每次把该行 17 个 td 及其全部后代
    //   标记为「样式需重算」→ 一次 merge 约 6.2 万次元素重算（实测多花约 470ms）。
    //   改成：这里只**读**现状（contains 不会触发 mutation），把差异写推迟到分组之后统一做。
    if(tr.classList.contains("group-end")) __geNow.add(tr);

    const R=rowRefs(tr);

    __custCells.push(R.cellCustomer||null);

    __remarkCells.push(R.cellRemark||null);

    __subCells2.push(R.cellSubton||null);

  });

  // 2) 只合并当前可见的数据行（排除筛选隐藏 + 折叠隐藏），否则 rowSpan 会按隐藏行数撑出幽灵行，导致下方整表错位

  const rows=allRows.filter(tr=>!tr.classList.contains("filter-hidden")&&!tr.classList.contains("date-fold-hidden"));

  let i=0;

  while(i<rows.length){

    const first=rows[i];

    const Rf=rowRefs(first);

    const cust=(Rf.customer?.value||"").trim();

    const date=(Rf.shipdate?.value||"").trim();

    const pt=(Rf.shippt?.value||"").trim();

    if(!cust){

      // ★ 空客户行不合并，但**必须复位合并态**（原版靠「先全清」兜底）

      __soloMergeCell(Rf.cellCustomer);

      __soloRemarkCell(Rf.cellRemark);

      __soloMergeCell(Rf.cellSubton);

      i++; continue;

    }  // 空客户不合并

    const key=cust+"|"+date;

    let j=i+1;

    while(j<rows.length){

      const R2=rowRefs(rows[j]);

      const cust2=(R2.customer?.value||"").trim();

      const date2=(R2.shipdate?.value||"").trim();

      if(cust2+"|"+date2!==key) break;

      j++;

    }

    const len=j-i;

    // 3) 计算该车合计吨位（只要客户非空就显示合计，即使吨位为0）

    //    ★ 同一辆车走几个发货点都合成这一个数；ptAuto 记下各发货点的小计，供旧口径数据折算

    let subTon=0; const ptAuto={};

    for(let k=i;k<j;k++){

      const Rk=rowRefs(rows[k]);

      const t=(parseFloat(Rk.ton?.value)||0)+(parseFloat(Rk.cwt?.value)||0);

      const pt=(Rk.shippt?.value||"").trim();

      ptAuto[pt]=(ptAuto[pt]||0)+t; subTon+=t;

    }

    const subCell=Rf.cellSubton;

    if(subCell){

      // 客户吨位可手动修改：有覆盖值用覆盖值，否则用自动合计。

      // ★ 覆盖值按「车」生效：客户（含车次后缀）+ 日期 = 一个数，几个发货点合成同一个吨位

      const ov=ctOverride(cust,date,ptAuto);

      const shown=(ov!==null?ov:subTon).toFixed(1);

      const autoTxt=subTon.toFixed(1);

      // 值与上次完全一样则跳过 innerHTML 重建（重建 input + 重新绑事件是这里的大头）

      // ★ 额外校验 firstChild：万一内容被别处清空，不能被缓存标记骗过去而不重建

      // ★ 注意：跳过重建时**不能**提前 continue —— 下面「合并隐藏后续行」的逻辑必须照跑，

      //   否则第二行及以后的格子不会被隐藏（表现为"该合并的没合并"）。

      const reusable = (subCell._key===cust+"|"+date && subCell._val===shown

                        && subCell._ov===(ov!==null?1:0) && subCell.firstChild);

      if(!reusable){

        subCell._key=cust+"|"+date; subCell._val=shown; subCell._ov=(ov!==null?1:0);

        subCell.innerHTML='<span class="subton-wrap">'

          +'<input type="text" class="subton-in'+(ov!==null?' edited':'')+'" value="'+esc(shown)+'"'

          +' data-cust="'+esc(cust)+'" data-date="'+esc(date)+'" data-pt="'+esc(pt)+'" data-shown="'+esc(shown)+'" inputmode="decimal"'

          +' title="可直接修改，回车确认（只影响这一辆车）">'

          // 手填过才显示「↺ 恢复」小按钮，位置与样式同「箱子重量T」那一列

          +(ov!==null?'<button type="button" class="subton-reset" title="恢复自动带出（'+esc(autoTxt)+'）">↺</button>':'')

          +'</span>';

        // ★ 一次查询取全（原来是 2 次 querySelector，每组重建都要付一次）

        const parts=subCell.querySelectorAll("input,button");

        let sIn=null, sRs=null;

        for(let q=0;q<parts.length;q++){ if(parts[q].classList.contains("subton-in")) sIn=parts[q]; else sRs=parts[q]; }

        subCell._subtonIn=sIn;                 // 同步缓存，供 recalc 读取时免查询

        bindSubTonInput(sIn);

        bindSubTonReset(sRs, cust, date, pt, autoTxt);

      }

      if(!subCell.classList.contains("merged-cell")) subCell.classList.add("merged-cell");

    }

    // ★ 单行组不合并：客户格 / 时效格复位为独立显示

    //   （吨位格 subCell 保留 merged-cell —— 原版单行组也是加上的，不能动）

    if(len===1){

      __soloMergeCell(Rf.cellCustomer);

      __soloRemarkCell(Rf.cellRemark);

      __soloSubtonCell(Rf.cellSubton);

    }



    if(len>1){



      const c=Rf.cellCustomer, r=Rf.cellRemark;



      // ★ 性能（2026-11-25）：只在目标值与现状不同才写。

      //   ★ 但「显示 / 高度 / merged-cell」必须显式复位 —— 原版靠「先把所有行清空合并态」

      //     隐式提供，这里不补就会残留上一轮的 display:none（该显示的没显示、吨位少算）。



      if(c){

        if(c.style.display==="none") c.style.display="";

        if(c.rowSpan!==len) c.rowSpan=len;

        if(!c.classList.contains("merged-cell")) c.classList.add("merged-cell");

        if(c.style.height) c.style.height="";

      }



      if(subCell){

        if(subCell.style.display==="none") subCell.style.display="";

        if(subCell.rowSpan!==len) subCell.rowSpan=len;

        if(subCell.style.height) subCell.style.height="";

      }



      // ★★ 「时效要求」：**整组**一致才合并（改这一格 = 改整组）；不一致就逐行显示各自真值（绝不掩盖差异）



      const _key=remarkKeyOf(rows[i]);



      const _grp=remarkRowsByKey(_key);



      const _scan=remarkScan(_grp.length?_grp:rows.slice(i,j));



      const _bSame=(_scan.vals.length<=1);



      const _bTip="本组各行时效要求不一致，已逐行显示，请核对后统一";



      if(r){



        if(r.style.display==="none") r.style.display="";



        if(r.style.height) r.style.height="";



        if(_bSame){



          if(r.rowSpan!==len) r.rowSpan=len;



          if(!r.classList.contains("merged-cell")) r.classList.add("merged-cell");



          if(r.classList.contains("remark-diff")) r.classList.remove("remark-diff");



          if(r.hasAttribute("title")) r.removeAttribute("title");



        }else{



          if(r.rowSpan!==1) r.rowSpan=1;



          if(r.classList.contains("merged-cell")) r.classList.remove("merged-cell");



          if(!r.classList.contains("remark-diff")) r.classList.add("remark-diff");



          if(r.title!==_bTip) r.title=_bTip;



        }



      }



      for(let k=i+1;k<j;k++){



        const Rk2=rowRefs(rows[k]);



        const c2=Rk2.cellCustomer, r2=Rk2.cellRemark, s2=Rk2.cellSubton;



        if(c2){

          if(c2.style.display!=="none") c2.style.display="none";

          if(c2.rowSpan!==1) c2.rowSpan=1;

          if(c2.classList.contains("merged-cell")) c2.classList.remove("merged-cell");

          if(c2.style.height) c2.style.height="";

        }



        if(r2){

          if(_bSame){

            if(r2.style.display!=="none") r2.style.display="none";

            if(r2.rowSpan!==1) r2.rowSpan=1;

            if(r2.classList.contains("merged-cell")) r2.classList.remove("merged-cell");

            if(r2.classList.contains("remark-diff")) r2.classList.remove("remark-diff");

            if(r2.hasAttribute("title")) r2.removeAttribute("title");

            if(r2.style.height) r2.style.height="";

          }else{

            if(r2.rowSpan!==1) r2.rowSpan=1;

            if(r2.style.display==="none") r2.style.display="";

            if(r2.classList.contains("merged-cell")) r2.classList.remove("merged-cell");

            if(!r2.classList.contains("remark-diff")) r2.classList.add("remark-diff");

            if(r2.title!==_bTip) r2.title=_bTip;

            if(r2.style.height) r2.style.height="";

          }

        }



        if(s2){

          if(s2.style.display!=="none") s2.style.display="none";

          if(s2.rowSpan!==1) s2.rowSpan=1;

          if(s2.classList.contains("merged-cell")) s2.classList.remove("merged-cell");

          if(s2.style.height) s2.style.height="";

        }



      }



    }

    __geWant.add(rows[j-1]);   // ★ 差异写：先只记目标，等分组结束后统一比对（见下）

    i=j;

  }

  /* 2.5) ★★ group-end 差异写（2026-11-26）
     原版这里是「先把所有行 remove 掉、再给组尾 add 回来」，最终效果 = 只有可见分组的组尾行带 group-end。
     但 Blink 的 classList.add/remove 都会**真的重写 class 属性**（即使值没变），
     3644 行时每轮 merge 白写 3646 次 → 约 6.2 万次元素样式重算（实测多花约 470ms）。

     现在改成「只写与现状不同」：
       · 现状有、本轮不是组尾 → remove（真的会变）
       · 本轮是组尾、现状没有 → add（真的会变）
       · 其余（绝大多数行）→ 一个字节都不写
     稳态下（分组没变）= 0 次 class 写。最终 class 字符串与原版逐行完全一致。 */
  __geNow.forEach(function(tr){
    if(__geWant.has(tr)) return;
    tr.classList.remove("group-end");
    __geNow.delete(tr);
  });
  __geWant.forEach(function(tr){
    if(__geNow.has(tr)) return;
    tr.classList.add("group-end");
    __geNow.add(tr);
  });

  /* 3) 把「不在可见分组里」的行复位

     ★ 性能（2026-11-25）：同样只写差异 —— 这些行上一轮可能是合并态（被 display:none 盖住），
     现在该显示自己的值，但绝大多数属性本来就对，只改真正变了的。 */

  const __visibleSet=new Set(rows);

  for(let i=0;i<allRows.length;i++){

    const tr=allRows[i];

    if(__visibleSet.has(tr)) continue;      // 已在上面按组处理过

    const c=__custCells[i], r=__remarkCells[i], s=__subCells2[i];

    if(c){

      if(c.style.display==="none") c.style.display="";

      if(c.rowSpan!==1) c.rowSpan=1;

      if(c.classList.contains("merged-cell")) c.classList.remove("merged-cell");

      if(c.style.height) c.style.height="";

    }

    if(r){

      if(r.style.display==="none") r.style.display="";

      if(r.rowSpan!==1) r.rowSpan=1;

      if(r.classList.contains("merged-cell")) r.classList.remove("merged-cell");

      if(r.classList.contains("remark-diff")) r.classList.remove("remark-diff");

      if(r.hasAttribute("title")) r.removeAttribute("title");

      if(r.style.height) r.style.height="";

    }

    if(s){

      if(s.style.display==="none") s.style.display="";

      if(s.rowSpan!==1) s.rowSpan=1;

      if(s.classList.contains("merged-cell")) s.classList.remove("merged-cell");

      if(s.style.height) s.style.height="";

    }

  }

  /* ★★ 2026-12-29d：合并后原本要**全表**重测 textarea 高度（849 行 ≈ 5094 个格子）。
     慢机上光这一步就要 2~3 秒 —— 而且它藏在 merge 里，页面一打开 / 打个字 / 折叠一下
     就会触发，用户点任何东西都是「半天没反应」。
     现在：只登记真正受合并影响的 2 列（客户名 / 备注），空闲时段再测；
     点击路径不再被全表量高挡住，框高晚一帧到位，肉眼无感。 */
  try{
    const __affTas=$("tbody").querySelectorAll('textarea[data-f="customer"],textarea[data-f="remark"]');
    for(let i=0;i<__affTas.length;i++){
      const ta=__affTas[i];
      if(!ta.style.height) ta.style.height="26px";
      ta._fitVal=undefined;      // 标记为待重测
      _fitSoonTas.push(ta);
    }
    scheduleFitIdle();
  }catch(e){}

  // 记录本轮每行的「车组上下文」：下一轮若这一行换了车，就知道它的值是不是继承来的

  __remarkPrev.clear();

  // ★ 性能（2026-11-25）：原来每行都调 remarkScan(整组) —— 组里 30 行就是 30×30 次扫描，
  //   300 行 O(n²) ≈ 9000 次。改成按 key 缓存组内首个值，每组只扫一次。

  const __grpFirst={};

  for(let i=0;i<allRows.length;i++){

    const tr=allRows[i];

    const k=remarkKeyOf(tr);

    let gv="";

    if(k){

      if(__grpFirst[k]===undefined){

        const _g=remarkRowsByKey(k);

        const _s=_g.length?remarkScan(_g):{first:""};

        __grpFirst[k]=_s.first||"";

      }

      gv=__grpFirst[k];

    }

    __remarkPrev.set(tr, {key:k, val:gv});

  }

  // 补写过空值 → 立刻落盘（保证「编辑页所见 = 落库」，不留半截状态）

  if(__remarkFilled){ __remarkFilled=false; saveDraft(); }

  } finally { __merging = false; }

}



const FOLD_STATE_KEY="shipping_fold_dates_v1";

const SHOW_FOLDED_KEY="shipping_show_folded_v1";

function getFoldState(){ try{ return JSON.parse(localStorage.getItem(FOLD_STATE_KEY))||{}; }catch(e){ return {}; } }

function setFoldState(date,collapsed){ const s=getFoldState(); s[date]=collapsed?1:0; localStorage.setItem(FOLD_STATE_KEY,JSON.stringify(s)); }

// ★ 一次性迁移：旧版「折叠当天前」按钮会把当天也写进折叠状态，导致当天数据被藏起来。
//   这里清掉「当前这一天」的历史折叠记录，让当天回到默认展开；只做一次，不影响用户之后手动折叠其它日期。
const TODAY_FOLD_FIX_KEY="shipping_today_fold_fix_v1";
function migrateTodayFoldState(){
  try{
    if(localStorage.getItem(TODAY_FOLD_FIX_KEY)) return;
    const st=getFoldState(), td=realTodayStr();
    if(st[td]!==undefined){ delete st[td]; localStorage.setItem(FOLD_STATE_KEY,JSON.stringify(st)); }
    localStorage.setItem(TODAY_FOLD_FIX_KEY,"1");
  }catch(e){}
}

function getShowFolded(){ try{ return localStorage.getItem(SHOW_FOLDED_KEY)==="1"; }catch(e){ return false; } }

function setShowFolded(show){ try{ localStorage.setItem(SHOW_FOLDED_KEY, show?"1":"0"); }catch(e){} }

// 折叠隐藏某行时同步取消其勾选，确保折叠日期不会被全选/发布带入

function hideFoldedRow(tr){ tr.classList.add("date-fold-hidden"); const b=tr.querySelector(".row-check"); if(b) b.checked=false; }



let __foldSig=null;   // 折叠指纹：输入完全没变就整段跳过（见下面的说明）

/* ★ 行列高亮 + 按天分组留白（WPS 风格）—— 2026-09-30 续
   · 行列高亮用 outline 画在 td 上：不会被「输入框铺满整格」盖住，也不抢「当前编辑格」紫色描边。
   · 按天分组：用「间距」区分（每天第一行顶部留一条中性浅灰空白带），不画线、不涂色，避免彩色干扰。
     分组边界只标记 day-first，间距带由 CSS 画在 tr.day-first > td 上。 */
function paintDayBands(){
  const tb=$("tbody"); if(!tb) return;
  const kids=tb.children;
  for(let i=0;i<kids.length;i++){
    const tr=kids[i];
    if(!isDataRow(tr)) continue;                       // 隔离带/小计行不参与分组
    if(tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")) continue;
    const d = rowRefs(tr).shipdate ? (rowRefs(tr).shipdate.value||"") : "";
    const prev = kids[i-1];
    const prevSame = prev && isDataRow(prev) && !prev.classList.contains("date-fold-hidden") && !prev.classList.contains("filter-hidden")
                    && (rowRefs(prev).shipdate ? rowRefs(prev).shipdate.value : "") === d;
    tr.classList.toggle("day-first", !prevSame);       // 发货日期一变 -> 新的一天 -> 第一行顶部加间距带

    // 每个日期第一行：注入「一键勾选本日」开关（取消 day-first 时清掉，避免错位残留）
    const _cell = tr.querySelector("td.col-check");
    if(_cell){
      if(tr.classList.contains("day-first")){
        if(!_cell.querySelector(".day-check")){
          const _dc=document.createElement("input");
          _dc.type="checkbox"; _dc.className="day-check"; _dc.title="一键勾选本日期全部行";
          _dc.onchange=()=>{ setDateChecked(tr, _dc.checked); updateCheckAll(); };
          _cell.insertBefore(_dc, _cell.firstChild);
        }
      } else {
        const _ex=_cell.querySelector(".day-check"); if(_ex) _ex.remove();
      }
    }
  }
}

/* 取某日期首行所在分组的全部数据行（含首行，直到下一个 day-first 或表尾） */
function dateGroupRows(dayFirstTr){
  const out=[dayFirstTr];
  let n=dayFirstTr.nextElementSibling;
  while(n && isDataRow(n) && !n.classList.contains("day-first")){ out.push(n); n=n.nextElementSibling; }
  return out;
}
/* 一键勾选/取消本日期全部可见行 */
function setDateChecked(dayFirstTr, v){
  dateGroupRows(dayFirstTr).forEach(tr=>{
    if(tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")) return;
    const R=rowRefs(tr); if(R.rowCheck) R.rowCheck.checked=v;
  });
}

/* ★ 按天间距带颜色：用户自选（2026-09-30 续）—— 存在本机、下次自动用 */
const DAY_GAP_KEY = "DAY_GAP_COLOR";
function applyDayGapColor(c){
  if(!c) return;
  document.documentElement.style.setProperty("--day-gap", c);
  try{ localStorage.setItem(DAY_GAP_KEY, c); }catch(e){}
}
(function initDayGapColor(){
  const inp = document.getElementById("dayGapColor");
  let saved = "";
  try{ saved = localStorage.getItem(DAY_GAP_KEY) || ""; }catch(e){}
  if(saved && /^#[0-9a-fA-F]{6}$/.test(saved)){
    /* ★ 2026-12-25d：历史默认纯黑间距带会在表头下沿形成明显黑线闪烁，旧会话里的过暗色自动柔化 */
    var _gr=parseInt(saved.slice(1,3),16),_gg=parseInt(saved.slice(3,5),16),_gb=parseInt(saved.slice(5,7),16);
    if((_gr+_gg+_gb)/3 < 70){ saved="#E6ECF8"; try{ localStorage.setItem(DAY_GAP_KEY, saved); }catch(e){} }
    document.documentElement.style.setProperty("--day-gap", saved);
    if(inp) inp.value = saved;
  }
  if(inp){
    inp.addEventListener("input", function(){ applyDayGapColor(inp.value); });
    inp.addEventListener("change", function(){ applyDayGapColor(inp.value); });
  }
})();

let __hlTr=null, __hlCells=[];
function clearCross(){
  if(__hlTr){ __hlTr.classList.remove("row-active"); __hlTr=null; }
  __hlCells.forEach(c=>c.classList.remove("col-active")); __hlCells=[];
  const th=document.querySelector(".tbl thead tr"); if(th) th.querySelectorAll("th.col-active").forEach(c=>c.classList.remove("col-active"));
}
function setCross(inp){
  const td = inp.closest && inp.closest("td"); if(!td) return;
  const tr = td.closest("tr"); if(!tr) return;
  const ci = td.cellIndex;
  tr.classList.add("row-active"); __hlTr=tr;
  const tb=$("tbody");
  if(tb){ tb.querySelectorAll("tr").forEach(r=>{ const c=r.cells && r.cells[ci]; if(c){ c.classList.add("col-active"); __hlCells.push(c); } }); }
  const th=document.querySelector(".tbl thead tr"); if(th && th.cells[ci]){ th.cells[ci].classList.add("col-active"); __hlCells.push(th.cells[ci]); }
}
(function bindCrosshair(){
  const tb=$("tbody"); if(!tb) return;
  tb.addEventListener("focusin", e=>{
    const inp = e.target.closest && e.target.closest("input,textarea,select,button"); if(!inp) return;
    clearCross(); setCross(inp);
  });
  tb.addEventListener("focusout", e=>{ if(!e.relatedTarget || !tb.contains(e.relatedTarget)) clearCross(); });
})();


function foldByDate(){

  migrateTodayFoldState();   // ★ 清掉旧版「当天前」按钮误写的当天折叠状态（一次性）

  // ★ 性能：这段是「改日期 / 筛选 / 加删行」时最重的一环 —— 原来每行要查 2 次

  //   （.col-shipdate、.fold-btn），120 行就是 240+ 次深搜，还要整组重建折叠按钮。

  //   这里先算一个指纹：各行发货日期的排列顺序 + 折叠状态 + 显示模式 + 筛选态 + 明日边界。

  //   指纹完全没变说明折叠结果一定是现在这样，直接返回（打字改数量之类的场景本就不走这里）。

  const sigParts=[];

  {

    const ks=$("tbody").children;

    for(let i=0;i<ks.length;i++){

      const t=ks[i];

      if(!isDataRow(t)) continue;

      const R=rowRefs(t);

      // 指纹必须包含「客户 + 发货日期」：分组是按这两列做的，

      // 只放日期的话「改了客户」会被误判成没变化而整段跳过，导致合并逻辑不执行。

      const c=R.customer?R.customer.value:"";

      const d=R.shipdate?R.shipdate.value:"";

      sigParts.push(c+"\u0001"+d);

    }

  }

  const __sig = sigParts.join("|") + "~" + JSON.stringify(getFoldState()) + "~" + (getShowFolded()?1:0)

              + "~" + (isFilterActive()?1:0) + "~" + todayStr();

  if(__sig===__foldSig) return;

  __foldSig=__sig;



  // 清理旧的折叠标记与按钮（隔离带位置由末尾的 renderIsolationBand 负责校正，这里不再删了重建）

  const kids=$("tbody").children;

  for(let i=0;i<kids.length;i++){

    const tr=kids[i];

    if(!isDataRow(tr)) continue;

    // ★ 性能（2026-11-26）：同上 —— 一行一次 remove 三个 token = 三次无谓的样式失效。
    if(tr.classList.contains("date-fold-hidden")) tr.classList.remove("date-fold-hidden");
    if(tr.classList.contains("has-folded")) tr.classList.remove("has-folded");
    if(tr.classList.contains("has-expanded")) tr.classList.remove("has-expanded");

    const sd=rowRefs(tr).cellShipdate;          // ★ 复用行引用，省掉逐行 querySelector

    if(sd){

      if(sd.classList.contains("date-expanded")) sd.classList.remove("date-expanded");
      if(sd.classList.contains("date-collapsed")) sd.classList.remove("date-collapsed");

      const btn=sd.querySelector(".fold-btn");  // 只在单元格内找，搜索范围比整行小一个数量级

      if(btn) btn.remove();

      sd.style.display=""; sd.rowSpan=1;

    }

  }



  const groups=[];

  let cur=null;

  for(let i=0;i<kids.length;i++){

    const tr=kids[i];

    if(!isDataRow(tr)){ if(cur) cur.rows.push(tr); continue; }

    const d=rowRefs(tr).shipdate ? (rowRefs(tr).shipdate.value||"") : "";

    if(!cur||cur.date!==d){ cur={date:d, rows:[tr]}; groups.push(cur); }

    else cur.rows.push(tr);

  }



  const today=realTodayStr();

  const state=getFoldState();

  const showFolded=getShowFolded();

  const foldedDates=[];



  groups.forEach(g=>{

    if(!g.rows.length) return;

    const first=g.rows[0];

    const sd=rowRefs(first).cellShipdate;      // ★ 复用行引用

    if(!sd) return;



    let collapsed=state[g.date];

    if(collapsed===undefined) collapsed=(g.date<today);  // 当天及之后默认展开，仅「当天之前」默认折叠

    else collapsed=!!collapsed;



    const btn=document.createElement("button");

    btn.type="button"; btn.className="fold-btn";

    btn.textContent=collapsed?"▶":"▼"; btn.title=collapsed?"展开":"折叠";

    btn.onclick=(e)=>{ e.stopPropagation(); toggleDateFold(g.date); };

    sd.insertBefore(btn, sd.firstChild);

    sd.classList.add(collapsed?"date-collapsed":"date-expanded");

    first.classList.add(collapsed?"has-folded":"has-expanded");



    if(collapsed){

      foldedDates.push(g.date);

      if(showFolded){

        // 保留第一行作为折叠控制，方便单独展开

        for(let k=1;k<g.rows.length;k++) hideFoldedRow(g.rows[k]);

      }else{

        // 截图模式：折叠的日期整组隐藏，入口改到「发货明细」标题处

        g.rows.forEach(tr=>hideFoldedRow(tr));

      }

    }

  });



  // 在「发货明细」标题右侧渲染折叠日期入口

  const fd=$("foldedDates");

  fd.innerHTML="";

  if(!showFolded && foldedDates.length){

    // 按要求：不再渲染「当天之前」的折叠展开入口（当天之前默认折叠，想展开点工具栏「当天前」）

    const future=foldedDates.filter(d=>d>today);

    if(future.length){

      const b=document.createElement("button");

      b.type="button"; b.className="folded-date-btn";

      b.textContent="▶ 当天之后已折叠";

      b.title="展开 "+future.join("、");

      b.onclick=()=>{ future.forEach(d=>setFoldState(d,0)); foldByDate(); fitTextareas(); };

      fd.appendChild(b);

    }

  }



  // 3) 先合并所有数据行，再取消被折叠隐藏行的合并，避免 rowSpan 撑出空白

  mergeCustomerCells();

  groups.forEach(g=>{

    if(!g.rows.length) return;

    let collapsed=state[g.date];

    if(collapsed===undefined) collapsed=(g.date<today);  // 当天及之后默认展开，仅「当天之前」默认折叠

    else collapsed=!!collapsed;

    if(collapsed){

      if(showFolded){

        // 保留第一行作为折叠控制；只取消后续隐藏行的合并

        for(let k=1;k<g.rows.length;k++) unmergeRow(g.rows[k]);

      }else{

        // 整组隐藏：取消该组所有行的合并

        g.rows.forEach(tr=>unmergeRow(tr));

      }

    }

  });



  // 行数只统计可见行（同时排除筛选隐藏）

  // ★ 性能：原来是 filter + 分配新数组，这里改成一次循环计数

  let visible=0;

  const kk=$("tbody").children;

  for(let i=0;i<kk.length;i++){

    const tr=kk[i];

    if(tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")||tr.classList.contains("isolation-band")) continue;

    visible++;

  }

  $("rowCount").textContent=visible+" 行";

  renumberVisible();  // 折叠状态变化后重新编号，保证可见行序号始终连续

  updateCheckAll();   // 折叠会取消隐藏行勾选，刷新表头全选框状态

  updatePastButton(); // 同步「当天之前」按钮文字

  markRowStates();   // 刷新滞后/之后计划高亮

  renderIsolationBand();   // 在「明日」计划之后插入视觉隔离带（隔离其后计划）

  paintDayBands();
}


function toggleDateFold(date){

  flushRefresh();

  const state=getFoldState();

  setFoldState(date, state[date]?0:1);

  foldByDate();

  fitTextareas();

}



// 一键折叠/展开「当天之前」所有日期的分组

function getPastDates(){

  const today=realTodayStr();

  const set=new Set();

  [...$("tbody").children].forEach(tr=>{

    if(!isDataRow(tr)) return;

    const d=tr.querySelector('[data-f="shipdate"]')?.value||"";

    if(d) set.add(d);

  });

  return [...set].filter(d=>d<today).sort();   // ★ 当天不参与「当天前」折叠，保留当天数据

}

function allPastCollapsed(){

  const dates=getPastDates();

  if(!dates.length) return true;

  const state=getFoldState();

  const today=realTodayStr();

  return dates.every(d=>{ const c=state[d]===undefined?(d<today):!!state[d]; return !!c; });  // 与 foldByDate 默认口径一致

}

function togglePast(){

  const collapse=!allPastCollapsed();   // 还有展开的就全部折叠，已全折叠则全部展开

  getPastDates().forEach(d=>setFoldState(d, collapse?1:0));

  foldByDate(); fitTextareas();

}

function updatePastButton(){

  const btn=$("togglePast"); if(!btn) return;

  const collapsed=allPastCollapsed();

  btn.textContent= collapsed ? "展开当天前" : "折叠当天前";

  btn.title= collapsed ? "一键展开当天之前的计划" : "一键折叠当天之前的计划";

}



// ===================== 筛选（客户 / 型号 / 发货日期） =====================

function isFilterActive(){ return !!((($("filterCustomer").value||"").trim()) || (($("filterModel").value||"").trim()) || ($("filterDate").value||"")); }

// 数据行判定：排除「客户小计」与「隔离区分隔带」这类非数据行（避免被统计/导出/合并当成普通计划行）

function isDataRow(tr){ return tr && !tr.classList.contains("subtotal") && !tr.classList.contains("isolation-band"); }

// 在「明日」计划组之后插入视觉隔离带，隔离其后（后天及以后）的计划；数据不变，纯展示

function renderIsolationBand(){

  // ★ 性能：原来是「先删掉所有隔离带，再插一条」——每次折叠/筛选都产生 DOM 增删与重排。

  //   现在先算出位置，已经贴在正确位置就什么都不做（直接复用现有节点）。

  const filterOn=isFilterActive();

  const tomorrow=todayStr();                                                     // 系统里 todayStr()=日历明天=用户的“明日”

  const kids=$("tbody").children;

  let lastTomorrow=null, hasAfter=false;

  for(let i=0;i<kids.length;i++){

    const tr=kids[i];

    if(!isDataRow(tr)) continue;

    const d=rowRefs(tr).shipdate?(rowRefs(tr).shipdate.value||""):"";

    if(d===tomorrow) lastTomorrow=tr;

    else if(d>tomorrow) hasAfter=true;

  }

  // 筛选状态下不显示分隔带；明日组被折叠/筛选隐藏时隔离带会悬空 → 也不显示

  const need = !filterOn && !!lastTomorrow && hasAfter

    && !lastTomorrow.classList.contains("date-fold-hidden")

    && !lastTomorrow.classList.contains("filter-hidden");

  const cur=$("tbody").querySelector("tr.isolation-band");

  if(need){

    if(cur && cur.previousElementSibling===lastTomorrow) return;   // 已在正确位置 → 不重建

    if(cur) cur.remove();

    const tr=document.createElement("tr"); tr.className="isolation-band";

    const td=document.createElement("td"); td.colSpan=14; td.className="isolation-cell";

    td.innerHTML='<span class="isolation-label">隔离区 · 明日之后</span>';

    tr.appendChild(td); lastTomorrow.after(tr);

  }else if(cur){

    const all=$("tbody").querySelectorAll("tr.isolation-band");

    for(let i=all.length-1;i>=0;i--) all[i].remove();              // 兜底：清掉所有残留

  }

}

function applyFilter(){

  const cust=($("filterCustomer").value||"").trim().toLowerCase();

  const model=($("filterModel").value||"").trim().toLowerCase();

  const date=$("filterDate").value||"";

  const active=!!(cust||model||date);

  let shown=0, total=0;

  const fkids=$("tbody").children;

  for(let i=0;i<fkids.length;i++){

    const tr=fkids[i];

    if(!isDataRow(tr)) continue;

    total++;

    const R=rowRefs(tr);                                        // ★ 复用行引用（原来每行 3 次 querySelector）

    const trCust=(R.customer?R.customer.value:"").trim().toLowerCase();

    const trModel=(R.model?R.model.value:"").trim().toLowerCase();

    const trDate=(R.shipdate?R.shipdate.value:"")||"";

    const match=(!cust || trCust.includes(cust)) &&

                (!model || trModel.includes(model)) &&

                (!date || trDate===date);

    if(match){

      // 匹配即显示：有筛选时穿透显示（同时清筛选隐藏与折叠隐藏）；
      // 无筛选时折叠交回 foldByDate 管理，不误清 date-fold-hidden（否则清除筛选后折叠显示与状态分叉）。
      if(active) tr.classList.remove("filter-hidden","date-fold-hidden");
      else tr.classList.remove("filter-hidden");

      shown++;

    }else{

      tr.classList.add("filter-hidden");

    }

  }

  const hint=$("filterCount");

  if(hint) hint.textContent=active?`显示 ${shown}/${total} 行`:"";

  recalc();                 // 重新计算吨位/箱数；recalc 内部按筛选状态决定：无筛选→恢复折叠，有筛选→保持穿透显示并刷新合并/编号

  updateCheckAll();

  let visible=0;

  const vkids=$("tbody").children;

  for(let i=0;i<vkids.length;i++){

    const tr=vkids[i];

    if(tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")||tr.classList.contains("isolation-band")) continue;

    visible++;

  }

  $("rowCount").textContent=visible+" 行";

  renderIsolationBand();   // 筛选结束后刷新隔离带（筛选态下自动隐藏）

}

function clearFilter(){

  $("filterCustomer").value="";

  $("filterModel").value="";

  $("filterDate").value="";

  applyFilter();

  /* ★ 2026-12-28f：清除筛选后折叠恢复会让页面高度骤减、滚动条被夹到顶部；
     改为与刷新一致的自动定位（明天分组居中），不再跳到最前面。 */
  try{ locateShipDay(true); }catch(e){}

}



function evalQtyExpr(v){   // 发货数量支持算式：10*20 → 200；支持 + - * / × ÷ 和括号

  const s=String(v==null?"":v).trim().replace(/×/g,"*").replace(/÷/g,"/");

  if(s==="") return "";

  if(/^[0-9]+(\.[0-9]+)?$/.test(s)) return s;                 // 纯数字原样返回

  if(!/^[0-9+\-*/().\s]+$/.test(s)) return null;              // 含非法字符 → 不处理

  try{

    const r=Function('"use strict";return ('+s+')')();

    if(typeof r!=="number"||!isFinite(r)) return null;

    return Number.isInteger(r)?String(r):String(Math.round(r*100)/100);

  }catch(e){ return null; }                                   // 残缺算式（如 10*）→ 不处理

}

// 快路径：绝大多数数量是纯数字，直接 parseFloat，避免每行都 new Function 编译算式（全表重算的主要开销）

const PURE_NUM=/^\d+(\.\d+)?$/;

function qtyNum(v){          // 取数量数值：能算就按算式算，算不了退回 parseFloat

  if(v==null) return 0;

  const s=String(v).trim();

  if(PURE_NUM.test(s)) return parseFloat(s);

  const e=evalQtyExpr(s);

  return parseFloat(e!==null&&e!==""?e:s)||0;

}

// 只在值真的变化时才写 DOM（程序化赋值虽不触发事件，但仍会让浏览器重排，全表逐字写入是卡顿源之一）

function setValIfChanged(el, v){ if(el && el.value!==v) el.value=v; }

// 行内元素引用缓存：recalc / 合并 / 草稿 每次都要全表逐行 querySelector，行多时开销巨大。

// 行结构创建后不再变动，缓存一次即可；节点被替换（isConnected=false）时自动重建。

// ★ 性能要点：原来是 18 次 querySelector（每次都深搜整行子树，约 40+ 节点），

//   现在改成「1 次 querySelectorAll 取全部字段 + 1 次遍历单元格取带类名的容器」，约 5 次调用。

function rowRefs(tr){

  let c=tr._refs;

  if(c && c.qty && c.qty.isConnected) return c;

  const R = tr._refs = {

    shipdate:null, customer:null, code:null, model:null, qty:null, unit:null, perbox:null,

    ton:null, box:null, cwt:null, remark:null, logistics:null, shippt:null, delivery:null, orderno:null,

    tonReset:null, boxReset:null, cwtShow:null, cwtTog:null,

    cellShipdate:null, cellCustomer:null, cellRemark:null, cellSubton:null, colIdx:null,

    rowCheck:null

  };

  // ① 一次拿全部 [data-f] 字段

  const fs = tr.querySelectorAll("[data-f]");

  for(let i=0;i<fs.length;i++){ const el=fs[i], f=el.dataset.f; if(f && (f in R)) R[f]=el; }

  // ② 一次扫单元格，取带类名的容器 / 按钮（避免逐行多次深搜）

  const kids = tr.children;

  for(let i=0;i<kids.length;i++){

    const td=kids[i], cl=td.classList;

    if(cl.contains("col-shipdate")) R.cellShipdate=td;

    else if(cl.contains("col-customer")) R.cellCustomer=td;

    else if(cl.contains("col-remark")) R.cellRemark=td;

    else if(cl.contains("col-subton")) R.cellSubton=td;

    else if(cl.contains("col-idx")) R.colIdx=td;

    else if(cl.contains("col-check")) R.rowCheck=td.querySelector("input");

    else if(cl.contains("col-cwt")){ R.cwtShow=td.querySelector(".cwt-val"); R.cwtTog=td.querySelector(".cwt-toggle"); }

    else if(cl.contains("col-ton")) R.tonReset=td.querySelector(".ton-reset");
    else if(cl.contains("col-box")) R.boxReset=td.querySelector(".box-reset");

  }

  return R;

}

// skipFold=true：本次不重跑折叠（改数量/箱数/吨位不会改变日期分组，省掉一整轮全表折叠+高亮+隔离带重排）

function recalc(skipFold, deferMerge){

  let sq=0,st=0,sb=0,scwt=0;

  // ★ 性能：原来这一趟遍历完，updateKPIs 还要再遍历一趟全表。

  //   现在同一趟里把「顶部 KPI（行数/件数/吨位/勾选数）」也一起算好，省掉一整轮遍历。

  let kpiRows=0, kpiQty=0, kpiTon=0, kpiChecked=0;

  const kids=$("tbody").children;

  for(let ti=0; ti<kids.length; ti++){

    const tr=kids[ti];

    if(!isDataRow(tr)) continue;   // 跳过客户小计行 / 隔离带，避免非数据行读取 data-f 字段报错

    const R=rowRefs(tr);

    const qty=qtyNum(R.qty.value);

    const unit=parseFloat(R.unit.value)||0;

    const perbox=parseFloat(R.perbox.value)||0;

    // 产品重量T：未手填时按 数量×单重/1000 自动计算；手填(manual)保留；无单重保留既有值兜底

    const tonInput=R.ton;

    const autoTon=(qty>0&&unit>0)?qty*unit/1000:0;

    if(tonInput.dataset.manual!=="1") setValIfChanged(tonInput, autoTon>0?autoTon.toFixed(1):"");

    const tonReset=R.tonReset;

    if(tonReset){

      const m=tonInput.dataset.manual==="1";

      const d=m?"":"none";

      if(tonReset.style.display!==d) tonReset.style.display=d;

      tonInput.classList.toggle("edited", m);

    }

    const ton=parseFloat(tonInput.value)||0;

    // 箱数：始终按「数量÷每箱件数」(保留一位小数) 自动带出，不手改

    const boxInput=R.box;

    const autoBox=(qty>0&&perbox>0)?Math.round((qty/perbox)*10)/10:0;

    if(boxInput.dataset.manual!=="1") setValIfChanged(boxInput, autoBox>0?autoBox.toFixed(1):"");

    const boxReset=R.boxReset;

    if(boxReset){

      const bm=boxInput.dataset.manual==="1";

      const d=bm?"":"none";

      if(boxReset.style.display!==d) boxReset.style.display=d;

      boxInput.classList.toggle("edited", bm);

    }

    const box=parseFloat(boxInput.value)||0;

    // 箱子重量T：按 箱数×0.07 自动；保留 2 位小数；被「删除」的行保持空，不自动带出

    const cwtInput=R.cwt;

    const autoCwt=box>0?(box*0.07).toFixed(2):"";

    if(cwtInput.dataset.deleted==="1") setValIfChanged(cwtInput, "");   // 已删除：保持空

    else setValIfChanged(cwtInput, autoCwt);                            // 未删除：按箱数自动计算

    const cwtShow=R.cwtShow;

    if(cwtShow){ const t=cwtInput.value||""; if(cwtShow.textContent!==t) cwtShow.textContent=t; }

    const cwtTog=R.cwtTog;

    if(cwtTog){

      let d="", txt="", title="";

      if(cwtInput.dataset.deleted==="1"){ d=""; txt="↺"; title="点击恢复（按箱数重新计算）"; }

      else if(cwtInput.value){ d=""; txt="×"; title="点击删除"; }

      else { d="none"; }   // 无箱数、也无值：不显示按钮

      if(cwtTog.style.display!==d) cwtTog.style.display=d;

      if(d!=="none"){

        if(cwtTog.textContent!==txt) cwtTog.textContent=txt;

        if(cwtTog.title!==title) cwtTog.title=title;

      }

    }

    const cwt=parseFloat(cwtInput.value)||0;

    // 表尾合计只统计当前可见行（被折叠或筛选隐藏的行不计入）

    if(!tr.classList.contains("date-fold-hidden") && !tr.classList.contains("filter-hidden")){

      sq+=qty; st+=ton; sb+=box; scwt+=cwt;

      kpiRows++; kpiQty+=qty; kpiTon+=ton;

      if(R.rowCheck && R.rowCheck.checked) kpiChecked++;

    }

  }

  $("sumQty").textContent=sq;

  $("sumTon").textContent=st.toFixed(1);

  $("sumBox").textContent=(sb>0)?sb.toFixed(1):"/";

  $("sumCwt").textContent=scwt>0?scwt.toFixed(1):"/";

  // 有筛选时不再重新折叠（否则会把刚穿透显示的折叠行又折回去）；改为保持穿透显示并刷新合并/编号

  if(skipFold && !isFilterActive()){ if(deferMerge) scheduleMerge(); else mergeCustomerCells(); }

  else if(!isFilterActive()){ foldByDate(); }

  else { renumberVisible(); if(deferMerge) scheduleMerge(); else mergeCustomerCells(); markRowStates(); }

  // 客户吨位合计：只累加当前可见的分组合计单元格（合并后每个组只显示一个）

  // ★ 性能：不再用 `$("tbl").querySelectorAll(".col-subton")` + 每格 closest() 向上找行，

  //   改为遍历行、用行引用直接取该行的合计格（合并后只有组首格可见，实际取值次数远小于行数）。

  let sst=0, subCells=0;

  const kids2=$("tbody").children;

  for(let ti=0; ti<kids2.length; ti++){

    const tr=kids2[ti];

    if(!isDataRow(tr)) continue;

    const cell=rowRefs(tr).cellSubton;

    if(!cell || cell.style.display==="none") continue;          // 被 rowSpan 合并覆盖的格子

    if(tr.classList.contains("date-fold-hidden") || tr.classList.contains("filter-hidden")) continue;

    subCells++;

    // ★ 缓存该格子里的输入框引用（原来是每次都 querySelector，每个合并组一次）

    let inp=cell._subtonIn;

    if(!inp || !inp.isConnected) inp=cell._subtonIn=cell.querySelector(".subton-in");

    sst+=parseFloat(inp?inp.value:cell.textContent)||0;

  }

  $("sumSubTon").textContent=subCells?(sst>0?sst.toFixed(1):"0.0"):"/";

  writeKPIs(kpiRows, kpiQty, kpiTon, kpiChecked);   // 直接用上面那趟遍历的结果，不再单独再扫一遍全表

}

function syncDocHead(){

  const d=$("shipDate").value;

  if(d){

    const [y,m,day]=d.split("-");

    $("docTitle").textContent=`${+m}月${+day}发货计划`;

  }

}

// ===================== 草稿自动保存（刷新/重开页面不丢未发布数据） =====================

// —— 性能优化：草稿写入防抖。打字时每敲一个字都全量序列化 + 同步写 localStorage 是主要卡顿源，

//    改成停手 250ms 后写一次；关页面/切后台前强制 flush，保证不丢数据。

let _draftTimer=0, _draftDirty=false;

function flushDraft(){ if(!_draftDirty) return; _draftDirty=false; clearTimeout(_draftTimer); _draftTimer=0; writeDraftNow(); }

window.addEventListener("beforeunload", flushDraft);

document.addEventListener("visibilitychange", ()=>{ if(document.hidden) flushDraft(); });

window.addEventListener("pagehide", flushDraft);   // 手机切走/回退/关标签：pagehide 比 beforeunload 更可靠

function saveDraft(){

  if(!_draftDirty) updateOpStatus(true);   // 状态条立刻变「正在保存…」：保存看得见，不用猜

  _draftDirty=true;

  clearTimeout(_draftTimer);

  _draftTimer=setTimeout(()=>{ _draftTimer=0; if(_draftDirty){ _draftDirty=false; writeDraftNow(); } }, 250);

}

/* ★★ 2026-12-29d：慢机不卡死 —— 全表「重活」统一调度器
   大表（849 行 ≈ 1.3 万个输入框）里，任何全表动作（重编号 / 重算 / 合并单元格 / 写盘）
   在办公机（比本机慢 8~12 倍）要 2~4 秒。之前这些全部同步跑在点击回调里，
   用户看到的就是「点半天没反应」——弹窗关不掉、按钮按下去没回音。
   现在：点击路径只做「立刻看得见」的小动作（移除那一行 + 立刻出提示），
   全表重活丢到空闲时段异步跑；慢机上照样会算，但绝不再挡住用户点下一次。 */
let __heavyTimer=0, __heavyFns=[];
function scheduleHeavy(fn){
  __heavyFns.push(fn);
  if(__heavyTimer) return;
  const run=()=>{
    __heavyTimer=0;
    const fns=__heavyFns; __heavyFns=[];
    for(let i=0;i<fns.length;i++){ try{ fns[i](); }catch(e){ try{ console.error(e); }catch(_){} } }
  };
  if(window.requestIdleCallback) window.requestIdleCallback(run,{timeout:600});
  else setTimeout(run,16);
}

function saveDraftNow(){ _draftDirty=false; clearTimeout(_draftTimer); _draftTimer=0; writeDraftNow(); }

// ===================== 责任到人：记录当前操作人（接统一登录） =====================

// 取登录人姓名：优先用统一登录会话 auth_session_v1（auth.js 写入），

// 兼容旧的「内部人员码」会话 staff_session_v1；都没登录则返回空串。

function currentOperator(){

  try{ const a=localStorage.getItem("auth_session_v1"); if(a){ const o=JSON.parse(a); if(o&&o.name) return o.name; } }catch(e){}

  try{ const s=localStorage.getItem("staff_session_v1"); if(s){ const o=JSON.parse(s); if(o&&o.name) return o.name; } }catch(e){}

  return "";

}

function _fmtOpTime(ts){

  if(!ts) return "";

  const d=new Date(ts); if(isNaN(d.getTime())) return "";

  const p=n=>String(n).padStart(2,"0");

  return d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate())+" "+p(d.getHours())+":"+p(d.getMinutes())+":"+p(d.getSeconds());

}

// 相对时间（刚刚 / 3 分钟前）：状态条看着是活的，不会被误当成"时间没动 / 保存有延迟"

function _relTime(ts){

  const d=new Date(ts); if(isNaN(d.getTime())) return "";

  const s=Math.max(0,Math.round((Date.now()-d.getTime())/1000));

  if(s<10) return "刚刚";

  if(s<60) return s+" 秒前";

  if(s<3600) return Math.floor(s/60)+" 分钟前";

  return Math.floor(s/3600)+" 小时前";

}

// 顶部状态条：当前登录人 + 保存状态（正在保存 / 已自动保存 HH:MM:SS（刚刚） / 保存失败）

// ★ 2026-09-22：原来只显示「末次保存 HH:MM」，用户看到 13:40 会以为"保存卡住了、有延迟"——

//   其实那是"最后一次真正落盘"的时刻。现在：①秒级精度 + 相对时间；②打字瞬间先显示「正在保存…」；

//   ③写盘失败立刻红字告警（不再静默）。未登录也照样记时间，状态条不再是死的。

function updateOpStatus(pending){

  const el=document.getElementById("opStatus"); if(!el) return;

  const op=currentOperator();

  if(!op){ el.textContent="（未登录 · 修改不记录到人，开通门禁后自动记录）"; el.style.color="#b45309"; return; }

  const ts=window.__lastEditAt;

  let tail;

  if(pending) tail='<span style="color:#b45309">正在保存…</span>';

  else if(window.__lastSaveFailed) tail='<span style="color:#dc2626">⚠ 本机保存失败！请立即用顶部「数据备份」导出文件</span>';

  else if(ts) tail="已自动保存 "+_fmtOpTime(ts)+"（"+_relTime(ts)+"）";

  else if(window.__lastEditor) tail="本机草稿：最近保存人 "+esc(window.__lastEditor);

  else tail="还没有改动";

  el.innerHTML="当前登录：<b>"+esc(op)+"</b> ｜ "+tail;

  el.style.color="#2563eb";

}

// 每 20 秒刷一次相对时间（"刚刚"→"1 分钟前"），状态条始终是活的

setInterval(()=>{ try{ updateOpStatus(_draftDirty); }catch(e){} }, 20000);

setTimeout(()=>{ try{ updateOpStatus(); }catch(e){} }, 400);

function writeDraftNow(){

  try{

    syncShipptColors();   // 发货点颜色跟随值（粘贴/还原/带出等不走 change 的路径也在这里刷到）

    // ★ 性能：原来是「每行 12 次 querySelector」—— 打字停手 250ms 就写一次草稿，

    //   120 行就是 1440 次查询，是打字卡顿的最大单一来源。改用行引用缓存后降到 0 次。

    const rows=[];

    const kids=$("tbody").children;

    for(let i=0;i<kids.length;i++){

      const tr=kids[i];

      if(!isDataRow(tr)) continue;

      const R=rowRefs(tr);

      const tonI=R.ton, boxI=R.box, cwtI=R.cwt;

      rows.push({

        shipdate:R.shipdate.value,

        customer:R.customer.value,

        code:R.code?R.code.value:"",

        model:R.model.value,

        qty:R.qty.value,

        shippt:R.shippt?R.shippt.value:"",

        unit:R.unit.value,

        perbox:R.perbox.value,

        ton:tonI.value, tonManual:(tonI.dataset.manual==="1"),

        delivery:R.delivery?R.delivery.value:"",

        box:boxI.value, boxManual:(boxI.dataset.manual==="1"),

        cwt:cwtI.value, cwtDeleted:(cwtI.dataset.deleted==="1"),

        remark:R.remark?R.remark.value:"",

        logistics:R.logistics?R.logistics.value:"",

        orderno:R.orderno?R.orderno.value:"",   // ★ 客户订单号也要存草稿（漏了刷新页面就没了）

        // ★ 手填标记必须一起存：重开页面后标记若丢了，自动带出会把人工填的物流冲掉

        logisticsManual:!!(R.logistics&&R.logistics.dataset.manual==="1"),

        // ★ 「这行不要第N车后缀」也要存：否则刷新后系统又把「（第二车）」挂回来

        noCar:tr.dataset.carPin==="1"

      });

    }

    if(!rows.length && !$("shipDate").value){ localStorage.removeItem(LS_DRAFT); return; }

    const _op=currentOperator();

    // ★ 无论是否登录都记时间：状态条要能立刻反映"刚刚存过"

    window.__lastEditAt=Date.now();

    if(_op) window.__lastEditor=_op;

    const _ok=safeSet(LS_DRAFT, JSON.stringify({date:$("shipDate").value,no:$("planNo").value,rows,

      __lastEditor:_op, __lastEditAt:_op?new Date(window.__lastEditAt).toISOString():""}));

    window.__lastSaveFailed=!_ok;   // 写盘失败 → 红字告警，绝不静默

    updateOpStatus();

  }catch(e){}

}

function loadDraft(){ try{ const d=JSON.parse(localStorage.getItem(LS_DRAFT)); if(d){ if(d.__lastEditor) window.__lastEditor=d.__lastEditor; if(d.__lastEditAt) window.__lastEditAt=d.__lastEditAt; } return d||null; }catch(e){ return null; } }

function clearDraft(){ try{ localStorage.removeItem(LS_DRAFT); }catch(e){} }

$("shipDate").addEventListener("input",()=>{ syncDocHead(); $("planNo").value=genPlanNo(); saveDraft(); foldByDate(); });



// ===================== 发布：文本存档 + 同步到发货员链接（不再截图下载） =====================

/* ★ 统一确认弹窗：优先用全站统一的「淡蓝半透明 + 背景模糊」弹窗（SL.uiConfirm），
   不可用时才退回浏览器原生 confirm。返回 Promise<boolean>，调用点用 await。
   （浏览器原生 confirm 是白底系统弹窗，样式不可控、也和全站观感不一致） */
function askConfirm(msg, opt){
  return new Promise(function(res){
    var S = window.ScanLib;
    if(S && S.uiConfirm){
      var o = Object.assign({}, opt||{});
      o.onCancel = function(){ res(false); };
      try{ S.uiConfirm(String(msg==null?"":msg), function(){ res(true); }, o); }catch(e){ res(false); }
      return;
    }
    var ok = false; try{ ok = window.confirm(String(msg==null?"":msg)); }catch(e){ ok = false; }
    res(ok);
  });
}

/* ★ 统一提示弹窗：优先用全站统一的「淡蓝半透明 + 背景模糊」弹窗（SL.uiAlert），
   不可用时才退回浏览器原生 alert。返回 Promise，调用点用 await。 */
function askAlert(msg, opt){
  return new Promise(function(res){
    var S = window.ScanLib;
    if(S && S.uiAlert){
      var o = Object.assign({}, opt||{});
      try{ S.uiAlert(String(msg==null?"":msg), o); }catch(e){}
      res(true);
      return;
    }
    try{ window.alert(String(msg==null?"":msg)); }catch(e){}
    res(true);
  });
}

function toast(msg){ const t=$("toast"); t.textContent=msg; t.classList.add("show"); clearTimeout(t._t); t._t=setTimeout(()=>t.classList.remove("show"),2200); }

// 复制到剪贴板（优先 navigator.clipboard，老环境/iframe/本地文件回退到 execCommand）

function copyToClipboard(text, btn, onResult){

  const ok=()=>{

    if(btn){
      const o=btn.textContent;
      /* ★ 图标型按钮（如物料编码的 ⧉，18×18 小方块）放不下「已复制」三个字 → 换成 ✓ 图标 */
      const isIcon=(o==="\u29c9"||o==="\u2713"||o==="\u29c9\u29c9");
      btn.textContent = isIcon ? "\u2713" : "已复制";
      btn.classList.add("copied");
      if(isIcon){ const ot=btn.title; btn.title="已复制物料编码";
        setTimeout(()=>{ btn.title=ot; },1200); }
      setTimeout(()=>{ btn.textContent=o; btn.classList.remove("copied"); },1200);
    }

    if(onResult) onResult(true);

    else toast("已复制 ✓");

  };

  const fail=(reason)=>{ if(onResult) onResult(false, reason); else toast("复制失败："+(reason||"请重试")); };

  if(navigator.clipboard && navigator.clipboard.writeText){

    navigator.clipboard.writeText(text).then(ok).catch(()=>fallbackCopy(text, ok, fail));

  } else fallbackCopy(text, ok, fail);

}

function fallbackCopy(text, onOk, onFail){

  let ok=false;

  try{

    const ta=document.createElement("textarea"); ta.value=text; ta.setAttribute("readonly",""); ta.style.cssText="position:fixed;top:-1000px;left:-1000px;opacity:0;";

    document.body.appendChild(ta); ta.focus(); ta.select();

    ok=document.execCommand("copy");

    document.body.removeChild(ta);

  }catch(e){ ok=false; }

  if(ok) onOk&&onOk(); else onFail&&onFail("浏览器阻止了剪贴板写入");

}

// ===== 发货日期解析（宽容版）=====

// 把从 Excel / 别的系统复制来的各种日期写法，统一成 yyyy-mm-dd；认不出来返回 null。

// 认不出来时调用方「不覆盖、不补默认值」，绝不会把日期偷偷改成别的日子。

// 支持：2026-9-14 / 2026/9/14 / 2026.9.14 / 2026年9月14日 / 9月14日 / 9/14 / 9-14 / 20260914

//       带时间的（2026/9/14 0:00、2026-09-14 12:30:00）、带括注的（2026/9/14(周一)）、Excel 日期序列号（如 46265）

function parseDateLoose(v){

  let s=String(v==null?"":v).trim();

  if(!s) return null;

  s=s.replace(/[（(][^)）]*[)）]/g,"").trim();                    // 去掉 “(周一)” 之类的括注

  const pad=n=>String(n).padStart(2,"0");

  const build=(y,m,d)=>{

    y=+y; m=+m; d=+d;

    if(!(y>=1900&&y<=2999)||m<1||m>12||d<1||d>31) return null;

    const dt=new Date(y,m-1,d);

    if(dt.getFullYear()!==y||dt.getMonth()!==m-1||dt.getDate()!==d) return null;   // 挡掉 2月30日 这类假日期

    return y+"-"+pad(m)+"-"+pad(d);

  };

  let m;

  // ① 带年份：2026-9-14 / 2026/9/14 / 2026.9.14 / 2026年9月14日（后面允许跟时间等多余内容）

  if((m=s.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/))) return build(m[1],m[2],m[3]);

  if((m=s.match(/^(\d{4})(\d{2})(\d{2})$/))) return build(m[1],m[2],m[3]);        // ② 20260914

  // ③ 不带年份：9/14、9-14、9.14、9月14日 → 按「今年」；比今天早半年以上（跨年，如 12月里填 1/5）→ 算明年

  if((m=s.match(/^(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/))){

    const now=new Date(); const y=now.getFullYear();

    const out=build(y,m[1],m[2]); if(!out) return null;

    const diff=(now-new Date(y,+m[1]-1,+m[2]))/86400000;

    return diff>180?build(y+1,m[1],m[2]):out;

  }

  // ④ Excel 日期序列号：单元格没设成日期格式时，复制出来就是这种 5 位数

  if(/^\d{5}$/.test(s)){

    const n=+s;

    if(n>=40000&&n<=65000){

      const dt=new Date(Date.UTC(1899,11,30)+n*86400000);

      return build(dt.getUTCFullYear(),dt.getUTCMonth()+1,dt.getUTCDate());

    }

  }

  return null;

}

// 复制过来的内容是不是「发货日期」（含 Excel 各种写法 / 序列号）

function isDateLike(v){ return parseDateLoose(v)!==null; }

// 读一行的「客户吨位」：合并单元格里只有首行有值，被合并隐藏的行向上找同组首行

function rowSubtonText(tr){

  const cell=tr.querySelector(".col-subton");

  let inp=cell?cell.querySelector(".subton-in"):null;

  if(!inp && cell && cell.style.display==="none"){

    const cust=(tr.querySelector('[data-f="customer"]')?.value||"").trim();

    const date=(tr.querySelector('[data-f="shipdate"]')?.value||"").trim();

    let p=tr.previousElementSibling;

    while(p){

      const pc=(p.querySelector('[data-f="customer"]')?.value||"").trim();

      const pd=(p.querySelector('[data-f="shipdate"]')?.value||"").trim();

      if(pc!==cust || pd!==date) break;                       // 走出本合并组 → 不再向上找

      const hit=p.querySelector(".col-subton .subton-in");

      if(hit){ inp=hit; break; }

      p=p.previousElementSibling;

    }

  }

  return inp?(inp.value||"").trim():(cell?(cell.textContent||"").trim():"");

}

// 一行 → 按 PASTE_COLS 顺序取全部列的值（与粘贴逻辑同一套列顺序，所以复制出来的内容可直接粘回表格还原整行）

function readRowCells(tr){

  // ★ 复制走新口径（14 列，含「客户订单号」）；粘回来时 pastePlan 会按列数自动切回对应口径
  return PASTE_COLS_V2.map(f=>{

    if(f==="subton") return rowSubtonText(tr).replace(/[\t\r\n]+/g," ");

    const el=tr.querySelector(`[data-f="${f}"]`);

    if(!el) return "";

    return String(el.value==null?"":el.value).trim().replace(/[\t\r\n]+/g," ");

  });

}

// 复制勾选行的「整行全部信息」（制表符分隔：可直接粘回表格，也可粘到 Excel）

function copyModelCode(){

  const rows=[...$("tbody").children].filter(tr=>isDataRow(tr)&&!tr.classList.contains("date-fold-placeholder"))

                                    .filter(tr=>{ const c=tr.querySelector(".row-check"); return !!(c&&c.checked); });

  if(!rows.length){ toast("请先勾选要复制的行（✓ 列）"); return; }

  const lines=[];

  const __ri=PASTE_COLS_V2.indexOf("remark");   // ★ 复制时剔除「时效要求」：避免把上期旧内容（如「17吨16号到货」）原样带进新计划；粘回来该列为空，由使用者填最新值

  rows.forEach(tr=>{

    if(rowIsBlank(tr)) return;               // 空行（与「删空行」同一套判定）→ 跳过

    const __cells=readRowCells(tr);

    if(__ri>=0) __cells[__ri]="";

    lines.push(__cells.join("\t"));

  });

  if(!lines.length){ toast("勾选的行都是空白行，没有可复制的信息"); return; }

  copyToClipboard(lines.join("\n"), this, (ok, err)=>{

    if(ok) toast("已复制 "+lines.length+" 行的整行信息（"+PASTE_COLS_V2.length+" 列）✓");

    else toast("复制失败："+(err||"请重试")+"，可尝试按 Ctrl+C 手动复制");

  });

}

$("copyModelCode").onclick=copyModelCode;
$("batchDateBtn").onclick=batchEditShipDate;

// 内容指纹：把勾选行的关键字段归一化后排序拼接再哈希，用于发布前与已发布记录比对（与行顺序无关）

function fingerprintRows(rows){

  const norm = r => [r.shipdate,r.customer,r.code,r.model,r.qty,r.shippt,r.ton,r.box,r.cwt,r.delivery,r.remark,r.logistics]

    .map(v=>(v==null?"":String(v)).trim()).join("");

  const parts = rows.map(norm).sort();

  const s = parts.join("|");

  let h=0; for(let i=0;i<s.length;i++){ h=(h*31 + s.charCodeAt(i))>>>0; }

  return h.toString(36);

}

/* ★ 客户禁发日（2026-11-11 老板要求）：上海佳喆 每周二、周六没人收货，
   这两天的发货计划一律不允许发布。判据只认「本次勾选行的发货日期」，
   命中即整次禁止发布（不是只提示）。将来加客户，只在 NO_RECEIVE_RULES 里加一行。 */
var NO_RECEIVE_RULES = [
  { key:"佳喆", name:"上海佳喆", days:[2,6], why:"没人收货" }
];
var WEEK_CN = ["周日","周一","周二","周三","周四","周五","周六"];

/* YYYY-MM-DD → 0=周日…6=周六；也兼容 2026/11/10、2026.11.10、2026年11月10日。
   ★ 必须用本地 new Date(y,mo-1,d) 构造：new Date("2026-11-10") 按 UTC 解析，
     东八区早上会偏一天，周二能被算成周一。假日期（2/30）返回 -1，不参与拦截。 */
function weekdayOfYmd(s){
  const m=/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(String(s==null?"":s).trim());
  if(!m) return -1;
  const y=+m[1], mo=+m[2], d=+m[3];
  if(!(y>=2000&&y<=2100&&mo>=1&&mo<=12&&d>=1&&d<=31)) return -1;
  const dt=new Date(y,mo-1,d);
  if(dt.getFullYear()!==y||dt.getMonth()!==mo-1||dt.getDate()!==d) return -1;
  return dt.getDay();
}

/* 客户名归一化后按关键字命中规则：带「（第二车）」、带空格、带其它括号备注都算同一家。
   ★ 不用精确相等：现场客户名带车次后缀 / 备注是常态，漏一个就等于规则失效。 */
function noReceiveRuleOf(cust){
  const s=String(cust==null?"":cust).replace(/[\s\u3000]+/g,"");
  if(!s) return null;
  for(let i=0;i<NO_RECEIVE_RULES.length;i++) if(s.indexOf(NO_RECEIVE_RULES[i].key)>=0) return NO_RECEIVE_RULES[i];
  return null;
}

/* rows 只传「本次勾选、要发布的行」（未勾选的行不参与判断）。
   返回 {rule,date,week,cust,count} 或 null。 */
function noReceiveHit(rows){
  const hit={rule:null,date:"",week:"",cust:"",count:0};
  const list=rows||[];
  for(let i=0;i<list.length;i++){
    const tr=list[i];
    const cust=(tr.querySelector('[data-f="customer"]')?.value||"").trim();
    const rule=noReceiveRuleOf(cust);
    if(!rule) continue;
    const date=(tr.querySelector('[data-f="shipdate"]')?.value||"").trim();
    const wd=weekdayOfYmd(date);
    if(wd<0||rule.days.indexOf(wd)<0) continue;
    if(!hit.rule){ hit.rule=rule; hit.date=date; hit.week=WEEK_CN[wd]; hit.cust=cust; }
    hit.count++;
  }
  return hit.rule?hit:null;
}

/* ★ 节假日前置确认（2026-11-11 老板要求）：每周五、周六，以及法定节假日前一天
   发布发货计划时，发布弹窗要问一句「明天是节假日，是否确定发布」。
   口径（已用 AskUserQuestion 确认）：
     ① 按「本次勾选行的发货日期」判断，不看发布当天；
     ② 所有客户都生效（上海佳喆周二/周六的禁发规则仍优先硬拦）；
     ③ 明天是国务院安排的调休补班日 → 不提醒（要上班，有人收货）。
   假期表直接复用全站 FestivalSkin.holidays（国办放假通知，2026 / 2027），
   ★ 不在这里另抄一份：每年 11 月国务院公布次年安排后，只补 festival-skin.js 一处。
   点「确定发布」＝照常发布，点「取消」＝本次不发布、表格数据不动。 */
var HOLIDAY_NAMES = { yuandan:"元旦", chunjie:"春节", qingming:"清明", laodong:"劳动节", duanwu:"端午", zhongqiu:"中秋", guoqing:"国庆" };
var HOLIDAY_EVE_DAYS = [5,6];   // 周五、周六（周日的明天是周一，不提醒）

/* 假期表可能还没加载（festival-skin.js 是 defer）；取不到时周五/周六规则照常生效，
   只是少了「法定假期前一天」这一半 —— 绝不因为取不到就抛错把发布打断。 */
function holidayTable(){
  try{ return (window.FestivalSkin && window.FestivalSkin.holidays) || {}; }catch(e){ return {}; }
}

/* YYYY-MM-DD → 次日 YYYY-MM-DD；本地构造，避开 new Date("...") 的 UTC 偏移；跨月跨年自动进位。 */
function nextYmd(s){
  const m=/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(String(s==null?"":s).trim());
  if(!m) return "";
  const y=+m[1], mo=+m[2], d=+m[3];
  const dt=new Date(y,mo-1,d);
  if(dt.getFullYear()!==y||dt.getMonth()!==mo-1||dt.getDate()!==d) return "";
  dt.setDate(dt.getDate()+1);
  const p=n=>String(n).padStart(2,"0");
  return dt.getFullYear()+"-"+p(dt.getMonth()+1)+"-"+p(dt.getDate());
}

/* 查某天在放假表里的身份：{ workday, holiday:{name,from,to} }。
   一段假期 = [节日id, 放假起, 放假止, 调休上班日数组]；
   调休日可能挂在别的节日条目下，所以全表扫完再返回。 */
function dayCalendar(ymd){
  const k=String(ymd||""), y=k.slice(0,4), md=k.slice(5);
  const list=holidayTable()[+y]||[];
  let hol=null, work=false;
  for(let i=0;i<list.length;i++){
    const it=list[i];
    if(md>=it[1]&&md<=it[2]) hol={ name:HOLIDAY_NAMES[it[0]]||it[0], from:y+"-"+it[1], to:y+"-"+it[2] };
    const wd=it[3]||[];
    for(let j=0;j<wd.length;j++) if(md===wd[j]) work=true;
  }
  return { workday:work, holiday:hol };
}

/* rows = 本次勾选、要发布的行。返回 {date,week,next,nextWeek,reason,kind} 或 null。 */
function holidayEveHit(rows){
  const list=rows||[];
  for(let i=0;i<list.length;i++){
    const date=(list[i].querySelector('[data-f="shipdate"]')?.value||"").trim();
    const wd=weekdayOfYmd(date);
    const next=nextYmd(date);
    if(wd<0||!next) continue;
    const cal=dayCalendar(next);
    const first=!!(cal.holiday && cal.holiday.from===next);   // 明天 = 某个法定假期第 1 天
    if(!first && cal.workday) continue;                       // 明天调休补班 → 不提醒
    const weekend=HOLIDAY_EVE_DAYS.indexOf(wd)>=0;            // 发货日是周五 / 周六
    if(!weekend && !first) continue;
    const nw=weekdayOfYmd(next);
    const nextWeek=WEEK_CN[nw<0?0:nw];
    let reason="", kind="";
    if(cal.holiday && (first || weekend)){
      kind="holiday";
      const span=first
        ? "【"+cal.holiday.name+"】假期第 1 天（"+cal.holiday.from.slice(5)+" ~ "+cal.holiday.to.slice(5)+"）"
        : "【"+cal.holiday.name+"】假期内（"+cal.holiday.from.slice(5)+" ~ "+cal.holiday.to.slice(5)+"）";
      reason=weekend ? "是"+nextWeek+"，也是"+span : "是"+span;
    } else {
      kind="weekend";
      reason="是"+nextWeek+"（周末休息日）";
    }
    return { date:date, week:WEEK_CN[wd], next:next, nextWeek:nextWeek, reason:reason, kind:kind };
  }
  return null;
}

/* 文案压成 3 行：手机横屏 844×390 下公共弹窗正文区偏矮（2026-11-11 真 Edge 实测）。 */
function holidayEveMessage(hit, rowCount){
  return "本次勾选 "+rowCount+" 行，发货日期 "+hit.date+"（"+hit.week+"）。\n"
    + "明天 "+hit.next+" "+hit.reason+"，收货方可能不上班，请确认这批货是否照常发。\n"
    + "【确定发布】＝照常发布　【取消】＝不发布，表格数据不变。";
}

async function publish(){

  flushRefresh();   // 先把待处理的全表刷新跑完，确保发布读到的是最新值

  flushMerge();     // 打字后 120ms 内直接点发布，也要先把合并单元格/时效组落到最新

  syncLogisticsAll();   // ★ 发布前兜底：物流空着但客户能查到的行，此刻补上（手填过的一律不动）

  const allTrs=[...$("tbody").children].filter(isDataRow);

  if(!allTrs.length){ toast("请先添加发货明细"); return; }

  // 发布前必须勾选确认：仅发布已勾选的行

  const checkedTrs=allTrs.filter(tr=>tr.querySelector(".row-check")?.checked);

  if(!checkedTrs.length){ toast("发布前请先勾选要发布的行（✓ 列）"); return; }

  // ★ 一次只发布同一天的计划（2026-10-19 用户要求）：勾选了 2 个以上不同发货日期 → 禁止发布并弹窗提醒
  {
    const _dts = new Set(checkedTrs.map(tr => {
      const _d = (tr.querySelector('[data-f="shipdate"]')?.value || "").trim();
      return _d;
    }).filter(Boolean));
    if(_dts.size > 1){
      const _list = [..._dts].sort();
      const _msg="一次只能发布【同一天】的发货计划。\n\n本次勾选了 "+checkedTrs.length+" 行，却涉及 "+_dts.size+" 个发货日期：\n\n  "+_list.join("\n  ")+"\n\n请只勾选同一天的行再发布；\n若想把不同日期的行统一改到同一天，可先点工具栏「📅 批量改日期」再发布。";
      const _SL=window.ScanLib;
      if(_SL && _SL.uiAlert) _SL.uiAlert(_msg, { title:"不能发布：日期不一致", icon:"🚫", okText:"知道了" });
      else askAlert(_msg, { title:"不能发布：日期不一致", icon:"🚫", okText:"知道了" });
      return;
    }
  }

  // ★ 客户禁发日：上海佳喆 周二 / 周六没人收货 → 整次禁止发布（2026-11-11 老板要求）
  {
    const _nr=noReceiveHit(checkedTrs);
    if(_nr){
      const _ttl="不能发布：" + _nr.rule.name + " " + _nr.week + _nr.rule.why;
      /* 文案压成 4 行：手机横屏 390px 高时公共弹窗正文区只有 ~200px，
         排太开会让「怎么改」和「本次发布没有执行」要滚动才看得到（2026-11-11 真 Edge 实测）。 */
      const _msg="【" + _nr.rule.name + "】每周二、周六" + _nr.rule.why + "，不允许发布发货计划。\n"
        + "本次勾选了 " + checkedTrs.length + " 行，其中有 " + _nr.count + " 行是【" + _nr.cust + "】，发货日期 " + _nr.date + "（" + _nr.week + "）。\n"
        + "怎么改：① 把发货日期改到周一 / 三 / 四 / 五 / 日；② 或取消勾选这些行，先发布其他客户的计划。\n"
        + "本次发布没有执行，表格数据没有改动。";
      const _SLN=window.ScanLib;
      if(_SLN && _SLN.uiAlert) _SLN.uiAlert(_msg, { title:_ttl, icon:"🚫", okText:"知道了" });
      else askAlert(_msg, { title:_ttl, icon:"🚫", okText:"知道了" });
      return;
    }
  }



  // ===== 必填项校验：送达方 / 时效要求 / 客户吨位 必须填写才能发布 =====

  // 计算各合并区域的客户吨位（与表格显示一致：手动覆盖值优先，否则自动合计 产品重量T+箱重T）。

  // ★ 按「车」算：客户（含车次后缀）+ 日期 → 一个吨位；几个发货点合起来算一个数

  const subMap={};

  const subByTr=new Map();     // 每一行 → 所属车辆的客户吨位

  const ptAutoByCar={};        // 「客户|日期」→ 各发货点的小计（打包 custTon 时复用）

  const visRows=[...$("tbody").children].filter(isDataRow)

    .filter(tr=>!tr.classList.contains("filter-hidden")&&!tr.classList.contains("date-fold-hidden"));

  (function(){

    let i=0;

    while(i<visRows.length){

      const first=visRows[i];

      const cust=(first.querySelector('[data-f="customer"]')?.value||"").trim();

      const date=(first.querySelector('[data-f="shipdate"]')?.value||"").trim();

      if(!cust){ i++; continue; }

      const key=cust+"|"+date;

      let j=i+1;

      while(j<visRows.length){

        const c2=(visRows[j].querySelector('[data-f="customer"]')?.value||"").trim();

        const d2=(visRows[j].querySelector('[data-f="shipdate"]')?.value||"").trim();

        if(c2+"|"+d2!==key) break;

        j++;

      }

      let subTon=0; const ptAuto={};

      for(let k=i;k<j;k++){

        const t=(parseFloat(visRows[k].querySelector('[data-f="ton"]')?.value)||0)+(parseFloat(visRows[k].querySelector('[data-f="cwt"]')?.value)||0);

        const pt=(visRows[k].querySelector('[data-f="shippt"]')?.value||"").trim();

        ptAuto[pt]=(ptAuto[pt]||0)+t; subTon+=t;

      }

      const ov=ctOverride(cust,date,ptAuto);

      const val=ov!==null?ov:subTon;

      subMap[ctKeyOf(cust,date)]=val;

      ptAutoByCar[key]=ptAuto;

      for(let k=i;k<j;k++) subByTr.set(visRows[k],val);

      i=j;

    }

  })();

  // 兼容合并单元格：按「送达方|发货日期」取组内首个非空时效要求作为该组合规值

  // ★ 与编辑页完全同口径：全表同一个 key 的所有行一起看（不再只看连续的一段，也不受折叠/筛选隐藏影响）

  const remarkMap={};

  (function(){

    const _allRows=[...$("tbody").children].filter(isDataRow);

    for(let i=0;i<_allRows.length;i++){

      const cust=(_allRows[i].querySelector('[data-f="customer"]')?.value||"").trim();

      const date=(_allRows[i].querySelector('[data-f="shipdate"]')?.value||"").trim();

      if(!cust){ continue; }

      const key=cust+"|"+date;

      if(remarkMap[key]!==undefined) continue;

      let remark="";

      for(let k=0;k<_allRows.length;k++){

        const c2=(_allRows[k].querySelector('[data-f="customer"]')?.value||"").trim();

        const d2=(_allRows[k].querySelector('[data-f="shipdate"]')?.value||"").trim();

        if(c2+"|"+d2!==key) continue;

        const v=(_allRows[k].querySelector('[data-f="remark"]')?.value||"").trim();

        if(v && v!=="/"){ remark=v; break; }

      }

      remarkMap[key]=remark;

    }

  })();



  const miss=[];

  checkedTrs.forEach((tr,idx)=>{

    const cust=(tr.querySelector('[data-f="customer"]')?.value||"").trim();

    const shipdate=(tr.querySelector('[data-f="shipdate"]')?.value||"").trim();

    const key=cust+"|"+shipdate;

    // 优先读当前行 input；若为空则取合并组的首个非空值

    let remark=(tr.querySelector('[data-f="remark"]')?.value||"").trim();

    if(!remark || remark==="/") remark=remarkMap[key]||"";

    const msgs=[];

    if(!cust||cust==="/") msgs.push("送达方未填");

    if(!remark||remark==="/") msgs.push("时效要求未填");

    // ★ 按本行所属车辆取客户吨位（同客户同日期 = 同车，一个数）

    let st=subByTr.get(tr);

    if(st===undefined) st=subMap[ctKeyOf(cust,shipdate)];

    if(st===undefined||st===""||isNaN(parseFloat(st))||parseFloat(st)<=0) msgs.push("客户吨位为空或为0（请填产品重量T/箱重T，或手动填客户吨位）");

    if(msgs.length) miss.push("第"+(idx+1)+"行【"+(cust||"空")+"】："+msgs.join("、"));

  });

  if(miss.length){

    toast("⚠ 必填项未填，无法发布");

    await askAlert("以下必填项未填写，请补全后再发布：\n\n"+miss.slice(0,15).join("\n")+(miss.length>15?"\n…等共 "+miss.length+" 处":""), { title:"必填项未填写", icon:"⚠️", okText:"知道了" });

    return;

  }

  // ★ 防呆（2026-10-18 复制串行事故）：时效要求里「X号到货」早于发货日期——

  //   多半是复制上期计划带来的旧内容（如 10-18 的计划还写着「16号到货」），到货不可能早于发货。

  //   非阻断：确认框让用户核对，可「仍要发布」或「取消回去改」。

  const __staleRemark=[];

  checkedTrs.forEach((tr,idx)=>{

    const shipdate=(tr.querySelector('[data-f="shipdate"]')?.value||"").trim();

    let remark=(tr.querySelector('[data-f="remark"]')?.value||"").trim();

    if(!remark||remark==="/") remark=remarkMap[((tr.querySelector('[data-f="customer"]')?.value||"").trim()+"|"+shipdate)]||"";

    const sm=/(\d{1,2})\s*号/.exec(remark), dm=/(\d{4})-(\d{1,2})-(\d{1,2})/.exec(shipdate);

    if(!sm||!dm) return;

    const shipDay=parseInt(dm[3],10), rDay=parseInt(sm[1],10), diff=shipDay-rDay;

    if(diff>0&&diff<25) __staleRemark.push("第"+(idx+1)+"行 「"+remark+"」（发货 "+dm[1]+"-"+dm[2]+"-"+dm[3]+"）");

  });

  if(__staleRemark.length){

    const __okStale=await askConfirm("发现 "+__staleRemark.length+" 行时效要求里的到货日期早于发货日期，多半是复制上期计划带来的旧内容：\n\n"+__staleRemark.slice(0,10).join("\n")+(__staleRemark.length>10?"\n…等共 "+__staleRemark.length+" 行":"")+"\n\n「确定」＝核对无误仍要发布　　「取消」＝先回去改时效要求", { title:"时效要求里的日期有问题", okText:"仍要发布", cancelText:"取消" });

    if(!__okStale){ toast("已停止发布：请先把时效要求里的旧到货日期改掉"); return; }

  }



  const f=v=>{ v=(v==null?"":String(v).trim()); return v===""?"/":v; };

  const rows=checkedTrs.map(tr=>{

    // ★★ 一份口径：一行有哪些字段，一律由 collectRowData 决定（撤回 / 草稿 / 发布 共用同一份），

    //     绝不在这里另抄一张字段表 —— 少抄一个字段，值就会在别处静默丢掉。

    //     2026-09-23 事故：这里漏了 unit（单重）+ tonManual（是否手填），

    //     导入重编时 recalc 以为「产品重量T 该按 数量×单重/1000 自动算」，单重又查不到 → 整列被清成空。

    const b=collectRowData(tr);

    const cust=f(b.customer);

    const shipdate=f(b.shipdate);

    const key=(cust==="/"?"":cust)+"|"+(shipdate==="/"?"":shipdate);

    let remark=f(b.remark);

    if(remark==="/") remark=remarkMap[key]||"/";

    return {

      shipdate,

      customer:cust,

      code:f(b.code),

      model:f(b.model),

      qty:f(b.qty),

      shippt:f(b.shippt),

      unit:b.unit,

      perbox:f(b.perbox),

      ton:b.ton, tonManual:!!b.tonManual,

      box:b.box, boxManual:!!b.boxManual,

      cwt:b.cwt, cwtDeleted:!!b.cwtDeleted,

      delivery:f(b.delivery),

      remark,

      logistics:f(b.logistics), logisticsManual:!!b.logisticsManual,

      orderno:f(b.orderno),          // ★ 客户订单号：部分客户有订单号，必须跟着记录走（漏了发布出去就没了）

      noCar:!!b.noCar

    };

  });

  // ===== 内容防重：与已发布记录比对，完全相同则提醒确认 =====

  const fp = fingerprintRows(rows);

  const dup = loadRec().filter(r=>r.fingerprint && r.fingerprint===fp);

  if(dup.length){

    const nos = dup.map(r=>r.no).join("、");

    if(!await askConfirm("⚠ 这批内容与已发布的计划单（"+nos+"）完全相同。\n\n确定要再次发布吗？\n（如为修改后重发，请先改动内容或换一个单号）", { title:"内容与已发布的单完全相同", okText:"仍然发布", cancelText:"取消" })) return;

  }

  if(rows.some(r=>!r.model || !r.qty) && !await askConfirm("存在「型号」或「数量」为空行，仍要发布？", { title:"有型号或数量为空的行", okText:"仍然发布", cancelText:"取消" })) return;

  /* ★ 节假日前置确认（2026-11-11 老板要求）：命中周五/周六/法定假期前一天时，
     把这道「最后确认」换成「明天是节假日」提醒；仍只弹一次窗 ——
     点「确定发布」照常发布，点「取消」本次不发布、表格数据不变。 */
  const _he=holidayEveHit(checkedTrs);
  const _pubMsg=_he ? holidayEveMessage(_he, rows.length) : "确认发布已勾选的 "+rows.length+" 行？";
  const _pubOpt=_he ? { title:"明天是节假日，确定发布吗？", icon:"📅", okText:"确定发布", cancelText:"取消" }
                    : { title:"确认发布", okText:"发布", cancelText:"取消" };
  if(!await askConfirm(_pubMsg, _pubOpt)) return;

  // ===== 内容防重（第二道）：同日同计划员、内容与已有单基本相同 → 提供「替换旧单」 =====

  // 2026-10-19 事故：同一批货 70 秒内发了两次（第一版多贴了几行错的，删掉重发），
  // 两份单并存云端，大屏成对显示重复。上面的指纹比对只认「一模一样」，改过再发就漏网 ——
  // 这里按行签名（送达方|型号|数量|发货点）算重叠度（Jaccard ≥75%），让发布人选「替换」或「并存」。

  const _sigOf=r=>[r.customer,r.model,r.qty,r.shippt].map(v=>String(v==null?"":v).trim()).join("|");

  const _newSigs=new Set(rows.map(_sigOf).filter(s=>s!=="|||"));

  let _similar=[];

  if(_newSigs.size){

    const _dates=new Set(rows.map(r=>String(r.shipdate||"").trim()).filter(Boolean));

    _dates.add(String(($("shipDate").value||"")).trim());

    const _me=(($("planner")?.value||"").trim()) || (window.ScanLib && window.ScanLib.planNameOf({operator:currentOperator()})) || (window.ScanLib && window.ScanLib.staffName && window.ScanLib.staffName()) || "";

    if(_me){

      loadRec().forEach(r=>{

        if(!r || r.id==null || !r.rows) return;

        if(String(r.planner||"")!==String(_me)) return;        // 只拦同一计划员（不同人发同样货＝两笔真实业务，绝不拦）

        if(!_dates.has(String(r.date||"").trim())) return;     // 只拦同一天的

        const _old=new Set(r.rows.map(_sigOf).filter(s=>s!=="|||"));

        if(!_old.size) return;

        let _inter=0; _newSigs.forEach(s=>{ if(_old.has(s)) _inter++; });

        const _union=_old.size+_newSigs.size-_inter;

        if(_union && _inter/_union>=0.75) _similar.push({rec:r,hit:_inter,oldN:_old.size});

      });

    }

  }

  if(!dup.length && _similar.length){    // 指纹完全相同的上面已经问过了，这里只管「改过再发」的近似重复

    const _lines=_similar.map(s=>"· "+(s.rec.no||"?")+"（"+(s.rec.date||"")+" 发布，"+s.oldN+" 行，其中 "+s.hit+" 行与本次相同）").join("\n");

    if(await askConfirm("⚠ 发现已发布的单与本次内容基本相同（同一天、同一计划员）：\n\n"+_lines+"\n\n再发布会两份并存，大屏会成对显示重复。\n\n【确定】＝替换：这几张旧单转入归档（可找回），只保留这次这份\n【取消】＝不替换", { title:"发现近似重复的单", okText:"替换旧单", cancelText:"不替换" })){

      snapshot(LS_REC, "发布替换近似重复单前", {mode:"delta", add:[], remove:_similar.map(s=>s.rec)});

      const _ids=new Set(_similar.map(s=>String(s.rec.id)));

      archiveRecs(_similar.map(s=>s.rec));                                            // 先归档（可找回）

      _similar.forEach(s=>{ if(s.rec && s.rec.id!=null) markDeleted(s.rec.id); });   // 打墓碑：别的端合并时不复活

      safeSet(LS_REC, JSON.stringify(loadRec().filter(r=>!(r && r.id!=null && _ids.has(String(r.id))))));

      try{ if(window.CloudSync) flushRec(false); }catch(e){}                          // 删除立刻同步（与「删除发布记录」同一套路）

    }

    else if(!await askConfirm("不替换旧单、两份并存发布吗？\n（两份都会上大屏，各显示一条；若只是想改几行，请取消后回表格改完再发）", { title:"两份并存发布？", okText:"两份并存", cancelText:"取消" })) return;

  }



  // 把本次发布涉及的「客户吨位」手动修改打包进记录，发货员端自动同步显示

  // ★ 按「车」（客户|日期）打包，与表格显示完全一致；第二车靠客户名后缀各算各的

  // ★ 旧三段 key（按发货点各改各的）在这里顺手折算成本车一个数写进去 —— 旧值不丢，也把旧口径洗掉

  const _raw=v=>String(v==null||v==="/"?"":v).trim(), custTon={};

  rows.forEach(r=>{

    const cu=_raw(r.customer), da=_raw(r.shipdate);

    if(!cu||!da) return;

    const ov=ctOverride(cu,da,ptAutoByCar[cu+"|"+da]);

    if(ov!==null) custTon[ctKeyOf(cu,da)]=ov;

  });



  // ===== 送达方代码（门口大屏保密显示用）=====

  // 现场涉及保密：门口那块大屏不能出现送达方名称，只能用「送达方代码」。

  // 所以在**发布这一刻**就把代码刻进每条明细（写成 custcode 字段）——

  //   ① 之后门口大屏在任意一台电脑上都能显示代码，不依赖那台机器同步过物料库；

  //   ② 日后改物料库/换型号，也不会改写已经发出去的单（记录自带当时的那份代码）。

  // 查不到代码的行**不写**这个字段：大屏会显示「未编代码」占位，

  // 绝不回落到客户名 —— 保密不能因为"查不到"就漏出名字。

  {

    // ★ 取码口径必须和大屏/司机页**完全一致** —— 直接把 scan-lib 那套拿来用，

    //   绝不在发布这条路上再写第二份。旧版是按「型号的第一条」取，而型号是多客户

    //   共用的（一条型号对应好几个客户、好几个代码），于是把 A 客户的代码刻到了

    //   B 客户的行上（实测 50 行里刻错 11 行）。

    const CIDX=(window.ScanLib && window.ScanLib.codeIndex) ? window.ScanLib.codeIndex(DB) : null;

    const pickCode=(cu,mo)=>{

      if(!CIDX) return "";

      try{ return window.ScanLib.codeOf({customer:cu, models:mo?[mo]:[], rec:null}, CIDX) || ""; }catch(e){ return ""; }

    };

    const missing=[];

    rows.forEach(r=>{

      const cu=_raw(r.customer);

      const cc=pickCode(cu,_raw(r.model));

      if(cc) r.custcode=cc; else missing.push(cu||"（未填送达方）");

    });

    // 缺代码只提醒、不拦发布：急着发货不能被"代码还没编"卡住（大屏会显示占位）

    if(missing.length){

      const uniq=[...new Set(missing)];

      toast("⚠ "+missing.length+" 行的送达方还没编代码（门口大屏会显示「未编代码」）："+uniq.slice(0,3).join("、")+(uniq.length>3?" 等 "+uniq.length+" 个":""));

    }

  }



  // 汇总：只统计本次实际发布的行（不再用全局合计，避免把未勾选/其它计划也算进来）

  const _n = v => parseFloat(String(v==null||v==="/"?"":v).trim())||0;

  const sumQty = rows.reduce((a,r)=>a+_n(r.qty), 0);

  const sumTon = rows.reduce((a,r)=>a+_n(r.ton), 0);

  const sumBox = rows.reduce((a,r)=>a+_n(r.box), 0);

  const sumSubTon = rows.reduce((a,r)=>a+_n(r.ton)+_n(r.cwt), 0);

  // 存档文本数据

  // 单号日期段以「本次实际发布行的发货日期」为准：表头日期有时还停在昨天没改，

  // 直接拿表头日期生成就会出现「9/15 的单号发 9/16 的货」（2026-09-16 用户反馈的问题）。

  const pubShipDate = recShipDate({rows:rows, date:$("shipDate").value}) || $("shipDate").value;

  const rec={id:Date.now(),date:$("shipDate").value,no:fixPlanNo($("planNo").value, pubShipDate),

    planner:($("planner")?.value||"").trim() || (window.ScanLib && window.ScanLib.planNameOf({operator: currentOperator()})) || (window.ScanLib && window.ScanLib.staffName && window.ScanLib.staffName()) || "",

    operator:currentOperator(),

    operatedAt:new Date().toISOString(),

    publishedAt:new Date().toLocaleString("zh-CN"),rows,

    sumQty:sumQty||"0",sumTon:sumTon.toFixed(1),sumBox:sumBox>0?sumBox.toFixed(1):"/",

    sumSubTon:sumSubTon>0?sumSubTon.toFixed(1):"0.0",custTon,fingerprint:fp};

  snapshot(LS_REC, "发布前", {mode:"delta", add:[rec], remove:[]});   // 发布前留档（只记本次发布的这一条，体积几 KB；万一发错/发重可精确撤销）

  saveRec(rec); renderRecords();

  toast("已发布 ✓（单号 "+((window.ScanLib&&window.ScanLib.planNameOf(rec))?rec.no+" · "+window.ScanLib.planNameOf(rec):rec.no)+" · 共 "+rows.length+" 行）· 已同步到发货员链接");

  // 发布后自动取消勾选，避免顺手重复发布同一批

  [...$("tbody").querySelectorAll(".row-check")].forEach(b=>b.checked=false);

  updateCheckAll();

  $("planNo").value=genPlanNo(); syncDocHead();

  saveDraftNow();

  try{ if(window.__clientBackup) window.__clientBackup(); }catch(e){}

}



function styleShipdate(){

  // ★ 性能：原来每次都用 document.querySelectorAll 全局找日期框（还包含表外的元素），

  //   现在只遍历表格行、复用行引用；并记住上次的值，值没变就不碰 class（少触发样式重算）。

  const kids=$("tbody").children;

  for(let i=0;i<kids.length;i++){

    const inp=rowRefs(kids[i]).shipdate;

    if(!inp) continue;

    const v=(inp.value||"").trim();

    if(inp._sdv===v) continue;

    inp._sdv=v;

    if(v.includes("自提")) inp.classList.add("jinling");

    else inp.classList.remove("jinling");

  }

}

// 按发货日期标记行的状态：<边界=滞后(红)  >边界=之后(蓝)  边界当天=正常

function markRowStates(){

  const today=$("shipDate").value||todayStr();

  const kids=$("tbody").children;

  for(let i=0;i<kids.length;i++){

    const tr=kids[i];

    if(!isDataRow(tr)) continue;

    const d=rowRefs(tr).shipdate ? rowRefs(tr).shipdate.value : "";

    tr.classList.toggle("row-overdue", !!(d && d<today));

    tr.classList.toggle("row-future", !!(d && d>today));

  }

}

function updateCheckAll(){

  // 仅统计可见行（排除被折叠或筛选隐藏的行），否则隐藏行永远不勾选会让表头全选框恒为半选

  // ★ 性能：原来 querySelectorAll(".row-check") + 每个框 closest("tr") 向上找行；

  //   现在直接遍历行、用行引用缓存拿勾选框 —— 一次遍历同时刷新全选框与顶部 KPI。

  let rows=0, qty=0, ton=0, checked=0;

  const kids=$("tbody").children;

  for(let i=0;i<kids.length;i++){

    const tr=kids[i];

    if(!isDataRow(tr)) continue;

    if(tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")) continue;

    const R=rowRefs(tr);

    rows++;

    qty+=qtyNum(R.qty?R.qty.value:"");

    ton+=parseFloat(R.ton?R.ton.value:"")||0;

    if(R.rowCheck && R.rowCheck.checked) checked++;

  }

  const all=$("checkAll");

  if(all){

    all.checked = rows>0 && checked===rows;

    all.indeterminate = checked>0 && checked<rows;

  }

  writeKPIs(rows, qty, ton, checked);

  updateDelCheckedBtn();   // 勾选变化 → 同步「批量删除」按钮的可用状态与数量
  updateBatchDateBtn();   // 勾选变化 → 同步「批量改日期」按钮的可用状态与数量

  // 同步每个日期「一键勾选本日」框状态（可见行全勾=勾选，部分=半选，否则=空）
  for(let i=0;i<kids.length;i++){
    const tr=kids[i];
    if(!tr.classList.contains("day-first")) continue;
    const dc=tr.querySelector(".day-check"); if(!dc) continue;
    const grp=dateGroupRows(tr);
    let _t=0,_c=0;
    grp.forEach(r=>{
      if(r.classList.contains("date-fold-hidden")||r.classList.contains("filter-hidden")) return;
      const R=rowRefs(r);
      if(R.rowCheck){ _t++; if(R.rowCheck.checked) _c++; }
    });
    dc.checked = _t>0 && _c===_t;
    dc.indeterminate = _c>0 && _c<_t;
  }
}

// 只负责把 KPI 写进 DOM（数据由调用方给）—— recalc / updateCheckAll 都已遍历过，不必再扫全表

function writeKPIs(rows, qty, ton, checked){

  const kpiRows=$("kpiRows"), kpiQty=$("kpiQty"), kpiTon=$("kpiTon"), kpiChecked=$("kpiChecked");

  if(kpiRows) kpiRows.innerHTML=rows+'<span class="kpi-unit">行</span>';

  if(kpiQty) kpiQty.innerHTML=qty+'<span class="kpi-unit">件</span>';

  if(kpiTon) kpiTon.innerHTML=ton.toFixed(1)+'<span class="kpi-unit">t</span>';

  if(kpiChecked) kpiChecked.innerHTML=checked+'<span class="kpi-unit">行</span>';

}

// 独立计算版（供不走 recalc 的场合使用）；同样复用行引用缓存，避免逐行 querySelector

function updateKPIs(){

  let rows=0, qty=0, ton=0, checked=0;

  const kids=$("tbody").children;

  for(let i=0;i<kids.length;i++){

    const tr=kids[i];

    if(!isDataRow(tr)) continue;

    if(tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")) continue;

    const R=rowRefs(tr);

    rows++;

    qty+=qtyNum(R.qty?R.qty.value:"");

    ton+=parseFloat(R.ton?R.ton.value:"")||0;

    if(R.rowCheck && R.rowCheck.checked) checked++;

  }

  writeKPIs(rows, qty, ton, checked);

}

function saveRec(rec){

  let list=loadRec(); list.unshift(rec);

  // 超出上限的老记录转归档，而不是直接丢弃（归档内容随备份文件一起导出）

  if(list.length>200){ archiveRecs(list.slice(200)); list=list.slice(0,200); }

  let ok = safeSet(LS_REC, JSON.stringify(list));

  if(!ok){

    // 空间不足：把较早的一半先转入归档，保证最新记录一定能存下

    archiveRecs(list.slice(50));

    const keep = list.slice(0,50);

    ok = safeSet(LS_REC, JSON.stringify(keep));

    if(ok) toast("存储空间不足，较早记录已转入归档（导出备份可取回）");

  }

  // 发布是关键操作：立刻同步云端（不走 900ms 防抖）。走 flushRec —— 它会先拉云端、

  // 按 id 合并（只增不减）再上传，绝不会把本机这份不完整的清单整份盖到云端。

  // 这里不静默：万一没传上去必须让用户看见（否则就会出现"编辑器和发货员看到的不一样"）。

  if(window.CloudSync) flushRec(false);

  return ok;

}

function loadRec(){

  try{

    const a=JSON.parse(localStorage.getItem(LS_REC))||[];

    let fixedAny=false;

    a.forEach(function(r){ if(r && r.no!=null){ const v=fixPlanNo(r.no, recShipDate(r)); if(v!==r.no){ r.no=v; fixedAny=true; } } });

    if(fixedAny) markPending(true);   // 修到坏单号 → 标记待补传，启动校对就会把修好的推上云端（修完写回后不再触发）

    return a;

  }catch(e){ return []; }

}

// ===== 删除发布记录：密码保护 =====

const DEL_PWD_KEY="shipping_delpwd_v1", DEFAULT_DEL_PWD="123456";

function getDelPwd(){ try{ return localStorage.getItem(DEL_PWD_KEY)||DEFAULT_DEL_PWD; }catch(e){ return DEFAULT_DEL_PWD; } }

function setDelPwd(p){ try{ localStorage.setItem(DEL_PWD_KEY, String(p)); }catch(e){} }

function askDeletePwd(rec, onOk){

  const _SLD=window.ScanLib;

  if(_SLD && _SLD.uiForm){           // 蓝白弹窗（与全站确认框同一套）

    _SLD.uiForm(

      "单号："+(rec.no||"")+"（共 "+((rec.rows||[]).length)+" 行）。删除后可在「数据急救」页找回。",

      '<input type="password" placeholder="请输入删除密码" autocomplete="off">',

      function(f){

        const v=f.querySelector("input").value.trim();

        if(v!==getDelPwd()) return "密码错误，请重新输入";

        onOk(); return "";

      },

      { title:"删除发布记录需要密码", icon:'🔑', okText:"确定删除", cancelText:"取消" }

    );

    return;

  }

  const overlay=document.createElement("div"); overlay.className="modal-overlay";

  overlay.innerHTML=`

    <div class="modal-box" style="min-width:340px">

      <div class="modal-title">⚠ 删除发布记录需要密码<br><span style="font-weight:400;font-size:13px;color:#6b7280">单号：${esc(rec.no||"")}（共 ${(rec.rows||[]).length} 行）</span></div>

      <input type="password" class="modal-pwd" id="delPwdInp" placeholder="请输入删除密码" autocomplete="off">

      <div class="modal-err" id="delPwdErr"></div>

      <div class="modal-btns">

        <button type="button" class="modal-btn" id="delPwdCancel">取消</button>

        <button type="button" class="modal-btn primary" id="delPwdOk">确定删除</button>

      </div>

    </div>`;

  document.body.appendChild(overlay);

  const inp=overlay.querySelector("#delPwdInp"), err=overlay.querySelector("#delPwdErr");

  const close=()=>{ if(overlay.parentNode) overlay.parentNode.removeChild(overlay); };

  const submit=()=>{

    if(inp.value.trim()!==getDelPwd()){ err.textContent="密码错误，删除已取消，请重新输入"; inp.value=""; inp.focus(); return; }

    close(); onOk();

  };

  overlay.querySelector("#delPwdCancel").onclick=close;

  overlay.querySelector("#delPwdOk").onclick=submit;

  inp.onkeydown=e=>{ if(e.key==="Enter"){ e.preventDefault(); submit(); } };

  inp.focus();

}



// 取一份计划的「真实发货日期」：优先用明细行里的发货日期（第一行有值即采用），没有再退回计划顶部日期

function recShipDate(rec){

  const rows = rec.rows || [];

  for (const r of rows){ if (r && r.shipdate && String(r.shipdate).trim()) return String(r.shipdate).trim(); }

  return rec.date || "";

}

// 发布记录按发货日期分类：今天之前 / 今天 / 明天 / 明天之后（用 realTodayStr 真今天，todayStr() 是真明天）

function classifyRec(shipdate){

  const today = realTodayStr();

  const tmr   = todayStr();

  const s = String(shipdate == null ? "" : shipdate).trim();

  if (!s) return "future";

  if (s < today)        return "past";

  if (s === today)      return "today";

  if (s === tmr)        return "tomorrow";

  return "future";

}



function renderRecords(){

  const list=loadRec(); $("recCount").textContent=list.length+" 条";

  const dupBtn=$("dupCleanBtn");

  if(dupBtn){ const dn=findDupRecs().length; dupBtn.style.display=dn?"":"none"; dupBtn.textContent=dn?("⚠ 清理重复 "+dn):""; }

  const box=$("records"); box.innerHTML="";

  $("recEmpty").style.display=list.length?"none":"block";

  if(!list.length){ updateKPIs(); return; }

  // 分4区：今天之前/今天/明天/明天之后（折叠策略沿用 viewer 习惯，明天默认展开，其余折叠）

  const groups=[

    { key:"past",     label:"今天之前发货计划", collapsed:true  },

    { key:"today",    label:"今天发货计划",     collapsed:true  },

    { key:"tomorrow", label:"明天发货计划",     collapsed:false },

    { key:"future",   label:"明天之后发货计划", collapsed:true  }

  ];

  const buckets={ past:[], today:[], tomorrow:[], future:[] };

  list.forEach(rec=>buckets[classifyRec(recShipDate(rec))].push(rec));

  /* ★ 2026-12-15：退货（发布人=张敬明）在每个日期分组里都排到最后 —— 与大屏同一逻辑 */

  Object.keys(buckets).forEach(function(k){

    const arr=buckets[k];

    const isRet=function(r){ return !!(window.ScanLib && window.ScanLib.isRetRec(r)); };

    buckets[k]=arr.filter(function(r){ return !isRet(r); }).concat(arr.filter(isRet));

  });

  groups.forEach(g=>{

    const arr=buckets[g.key];

    if(!arr.length) return;

    const sec=document.createElement("div");

    sec.className="cat-sec cat-"+g.key+(g.collapsed?" collapsed":"");

    sec.innerHTML=`

      <div class="cat-head">

        <span class="cat-dot"></span>

        <span class="cat-title">${g.label}</span><b>(${arr.length})</b>

        <button type="button" class="cat-fold" data-fold>${g.collapsed?"▸ 展开":"▾ 折叠"}</button>

      </div>

      <div class="cat-body"></div>`;

    const body=sec.querySelector(".cat-body");

    arr.forEach(rec=>{

      const card=document.createElement("div"); card.className="rec"; card.dataset.rec=String(rec.id);   // 进度摘要就地刷新时用来找回记录

      /* ★ 2026-12-15：退货记录整卡标红 + 「退货」红章（判定唯一出处 ScanLib.isRetRec） */

      const _isRet=!!(window.ScanLib && window.ScanLib.isRetRec(rec));

      if(_isRet) card.className+=" is-ret";

      const noText=esc(rec.no||"")+((window.ScanLib&&window.ScanLib.planNameOf(rec))?` · ${esc(window.ScanLib.planNameOf(rec))}`:"")+(_isRet?` <span class="ret-tag">退货</span>`:"");

      card.innerHTML=`

        <div class="info"><b>${noText}</b><br>日期：${esc(rec.date||"")}${rec.maker?' ｜ 制单：'+esc(rec.maker):''}<br>

          共 ${(rec.rows||[]).length} 行 ｜ 数量 ${rec.sumQty} ｜ ${rec.sumTon}t ｜ 客户吨位 ${rec.sumSubTon||"/"}t ｜ ${rec.sumBox}箱<br>发布：${esc(rec.publishedAt||"")} ｜ 操作人：${esc(rec.operator||"未登录")}

          <div data-prog class="recprog"></div></div>

        <div class="acts">

          <button class="btn btn-line" data-act="reedit" title="把这单的明细行追加到上方表格（原有行一行都不动），改完点「发布」即可重新发布">✎ 导入重编</button>

          <button class="btn btn-line" data-act="codes" title="全厂只有两张码：内部人员码（要登录，推四道工序）和司机签到码（只勾车已到）">▣ 两个码</button>

          <button class="btn btn-line" data-act="csv">导出CSV</button>

          <button class="btn btn-danger" data-act="del">删除</button>

        </div>`;

      card.querySelector('[data-act="codes"]').onclick=()=>showCodes();

      card.querySelector('[data-act="reedit"]').onclick=()=>importRecToEditor(rec);

      card.querySelector('[data-act="csv"]').onclick=()=>exportRowsCsv(rec.rows||[], rec.no);

      card.querySelector('[data-act="del"]').onclick=()=>{

        askDeletePwd(rec, ()=>{

          snapshot(LS_REC, "删除记录前", {mode:"delta", add:[], remove:[rec]});   // 删除前自动留档（只记被删的这一条，几 KB；可在「数据急救」页精确撤销）

          // ★★ 删除前必须把这条记录写进「归档区」：归档才是长期留档（上限 500 条）。

          //    2026-09-24 实测事故：9/22 被删的 6 条记录，事后在自动快照里已经找不到，

          //    只有归档区/用户导出的备份文件能救回 —— 删了不写归档就等于真丢。

          archiveRecs([rec]);

          markDeleted(rec.id);              // 记墓碑：别的端合并时不会再把它"复活"

          const keep = loadRec().filter(r=>r.id!==rec.id);

          safeSet(LS_REC, JSON.stringify(keep));

          renderRecords();

          // 删除是关键操作，立刻同步（墓碑随 flushRec 一起推；合并时会剔除墓碑，删除在所有端都生效）

          if(window.CloudSync) flushRec(false);

          toast("已删除发布记录 "+(rec.no||"")+"（已存入归档，误删可在「数据急救」页「⑥ 找回被误删的发布记录」里找回来）");

        });

      };

      body.appendChild(card);

    });

    sec.querySelector("[data-fold]").onclick=()=>{

      sec.classList.toggle("collapsed");

      sec.querySelector("[data-fold]").textContent=sec.classList.contains("collapsed")?"▸ 展开":"▾ 折叠";

    };

    box.appendChild(sec);

  });

  updateKPIs();

}



// ===================== 发布记录 → 一键导回表格重新编辑 =====================

// 用途：翻到老单子想改一改再发一次，不用手动一行行敲回去。

// ★ 只新增、绝不删除：把这条记录的明细行**追加**进上方表格（按发货日期插到对应位置），

//   表格里原有的行一行都不动。想只要这一单，自己删掉多余的行即可。

// 安全：导入前先 snapshot(LS_DRAFT) 留档（可在「数据急救」页找回）；导完立刻写草稿，刷新/断网都不丢。

function importRecToEditor(rec){

  if(!rec || !(rec.rows||[]).length){ try{ toast("这条发布记录没有明细行，无法导入"); }catch(e){} return; }

  const rows=(rec.rows||[]).map(r=>{

    // ★ 老记录（2026-09-23 之前发的）里没有 unit / tonManual：

    //   这时只要记录里有产品重量值，就必须按「手填值」导进来，不能被当成"自动计算"。

    //   否则 recalc 会拿 数量×单重/1000 重算，而单重没存=0 → 值被清成空（用户看到的"没带过来"）。

    const rawTon=(r.ton==null?"":String(r.ton)).trim();

    const tNum=parseFloat(rawTon);

    const uNum=parseFloat(r.unit);

    //   记录里写的是什么就带什么（含 "0.0"；只有 ""/"-" 这种空值才不标）

    const keepTon=(r.tonManual===true||r.tonManual==="1") ||

                  (!(uNum>0) && rawTon!=="" && rawTon!=="/" && isFinite(tNum));

    return {

      shipdate:r.shipdate||"", customer:r.customer||"", code:r.code||"", model:r.model||"",

      qty:r.qty||"", shippt:r.shippt||"", unit:r.unit||"", perbox:r.perbox||"",

      ton:(rawTon==="/"?"":rawTon), tonManual:keepTon, delivery:r.delivery||"",

      box:r.box||"", cwt:r.cwt||"", cwtDeleted:!!r.cwtDeleted,

      remark:r.remark||"", logistics:r.logistics||"",

      orderno:r.orderno||"",          // ★ 客户订单号：从发布记录导回编辑器时也要带回来

      logisticsManual:(r.logisticsManual===true||r.logisticsManual==="1"),

      noCar:(r.noCar===true||r.noCar==="1")            // 手删过「（第二车）」后缀的行，导入后别被自动挂回来

    };

  });

  const tb=$("tbody");

  const before=[...tb.children].filter(isDataRow).length;   // 只用于提示，不做任何删除

  snapshot(LS_DRAFT, "导入发布记录");                        // 留档（「数据急救」页可找回）

  gPushUndo("导入发布记录");

  const d=recShipDate(rec)||todayStr();                     // 行里没写日期的，用这条记录自己的发货日期兜底

  let firstTr=null;

  rows.forEach(r=>{

    const tr=addRow(Object.assign({}, r, {shipdate:r.shipdate||d}), null, null, true);   // 只加行，不动任何已有行

    if(!firstTr) firstTr=tr;

  });

  reindex(); sortRowsByDate(); recalc(); foldByDate(); styleShipdate(); fitTextareas(true);

  saveDraftNow();

  try{ if(firstTr) firstTr.scrollIntoView({block:"center"}); }catch(e){}   // 直接看到新进来的那几行

  toast("已新增 "+rows.length+" 行（来源 "+(rec.no||"发布记录")+"），原有 "+before+" 行没动；改完点「发布」即可重新发布");

}



// ===================== 导出 =====================

function csvCell(v){ v=String(v==null?"":v); return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v; }

function rowsToCsv(rows){ 

  const head=["发货日期","送达方","型号","发货数量","发货点","箱重T","产品重量T","交货单","箱数","时效要求","物流","客户订单号"];

  const lines=[head.join(",")];

  rows.forEach(r=>lines.push([r.shipdate,r.customer,r.model,r.qty,r.shippt,r.cwt,r.ton,r.delivery,r.box,r.remark,r.logistics,r.orderno||""].map(csvCell).join(",")));

  return "﻿"+lines.join("\n");

}

function exportRowsCsv(rows, name){

  const blob=new Blob([rowsToCsv(rows)],{type:"text/csv;charset=utf-8"});

  const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=`发货计划_${name}.csv`; a.click();

}



// ===================== 其它按钮 =====================

$("addRow").onclick=()=>{ addRow(); saveDraftNow(); };
/* ★ 工具栏「＋ 添加」：点一下多一行，得能撤销。
   按钮原本的 onclick 字面量保持不变（语义仍是「加 1 行 + 存草稿」），
   撤销能力由下面这层包装补上 —— 点击前先压一张「加行前」的整表快照。 */
(function(){
  const btn=$("addRow"); if(!btn) return;
  const orig=btn.onclick; if(typeof orig!=="function") return;
  btn.onclick=function(){ try{ gPushUndo("添加 1 行"); }catch(e){} return orig.call(this); };
})();

/* ★ 「＋ 添加」右侧小三角：一次加 3 / 5 / 10 行。
   批量加行时用 skipRefresh 跳过每行的重复计算（reindex/recalc/fitTextareas），
   全部加完再统一算一次 —— 10 行时能快很多。
   addRow() 会按「发货日期升序」插到正确位置，所以连续调用即可排好序。 */
(function(){
  const caret=$("addRowCaret"), menu=$("addRowMenu");
  if(!caret||!menu) return;

  function closeMenu(){
    menu.classList.remove("show");
    caret.classList.remove("on");
    caret.setAttribute("aria-expanded","false");
  }
  function openMenu(){
    menu.classList.add("show");
    caret.classList.add("on");
    caret.setAttribute("aria-expanded","true");
  }

  caret.onclick=(e)=>{
    e.stopPropagation();
    menu.classList.contains("show") ? closeMenu() : openMenu();
  };

  menu.querySelectorAll("button[data-n]").forEach(b=>{
    b.onclick=(e)=>{
      e.stopPropagation();
      const n=Math.max(1, parseInt(b.getAttribute("data-n"),10)||1);
      closeMenu();
      // 逐行添加：日期/型号/客户等留空，用户自己填
      gPushUndo("添加 "+n+" 行");

      for(let i=0;i<n;i++) addRow({}, null, null, true);
      reindex(); recalc(); fitTextareas(); updateCheckAll(); styleShipdate(); markRowStates();
      saveDraftNow();
      toast("已添加 "+n+" 行"+(n===1?"":"（往下填日期、型号、数量即可）"));
    };
  });

  // 点别处 / 按 Esc → 收起菜单
  document.addEventListener("click",(e)=>{
    if(!menu.contains(e.target)&&e.target!==caret) closeMenu();
  });
  document.addEventListener("keydown",(e)=>{ if(e.key==="Escape") closeMenu(); });
  // 页面滚动时收起（否则菜单会脱离按钮飘着）
  window.addEventListener("scroll",()=>closeMenu(), true);
})();

$("checkAll").onchange=()=>{ const v=$("checkAll").checked; [...$("tbody").children].forEach(tr=>{ if(tr.classList.contains("subtotal")||tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden")) return; const b=tr.querySelector(".row-check"); if(b) b.checked=v; }); updateCheckAll(); };

$("publish").onclick=publish;

$("filterCustomer").oninput=applyFilter;

$("filterModel").oninput=applyFilter;

$("filterDate").onchange=applyFilter;

$("clearFilter").onclick=clearFilter;



function updateFoldedButton(){

  const show=getShowFolded();

  const btn=$("toggleFolded");

  btn.textContent=show?"隐藏折叠日期":"显示折叠日期";

  btn.title=show?"点击隐藏已折叠的历史日期":"截图时关闭，可彻底隐藏已折叠的历史日期";

}

$("toggleFolded").onclick=()=>{ setShowFolded(!getShowFolded()); updateFoldedButton(); foldByDate(); fitTextareas(); };

$("togglePast").onclick=()=>{ togglePast(); };



// ===================== 数据备份（本地文件 ↔ 网站互导） =====================

function exportBackup(){

  const data={};

  BACKUP_KEYS.forEach(k=>{ const v=localStorage.getItem(k); if(v!=null){ try{ data[k]=JSON.parse(v); }catch(e){ data[k]=v; } } });

  if(!Object.keys(data).length){ toast("没有可导出的数据"); return; }

  const blob=new Blob([JSON.stringify(data,null,2)], {type:"application/json"});

  const url=URL.createObjectURL(blob);

  const a=document.createElement("a"); a.href=url;

  const d=$("shipDate").value||todayStr();

  a.download="发货计划备份_"+d+".json";

  document.body.appendChild(a); a.click(); a.remove();

  setTimeout(()=>URL.revokeObjectURL(url),2000);

  toast("备份已导出（含草稿、发布记录、折叠状态）");

}

function importBackup(file){

  const reader=new FileReader();

  reader.onload=()=>{

    try{

      const data=JSON.parse(reader.result);

      // 导入会整片覆盖本机数据 → 先给每个将被覆盖的键留一份快照，导错可原样退回

      BACKUP_KEYS.forEach(k=>{ if(k in data) snapshot(k, "导入备份前"); });

      BACKUP_KEYS.forEach(k=>{ if(k in data){ const v=data[k]; safeSet(k, typeof v==="string"?v:JSON.stringify(v)); } });

      if(window.CloudSync){ BACKUP_KEYS.forEach(k=>{

        if(k === LS_REC){ markPending(true); flushRec(true); return; }     // 发布记录一律走"合并推送"，不整份覆盖云端（先记待补传，防止下面的刷新打断）

        let v=localStorage.getItem(k); if(v!=null){ try{v=JSON.parse(v);}catch(e){} CloudSync.push(k,v); }

      }); }

      toast("备份已导入，正在刷新…");

      setTimeout(()=>location.reload(),700);

    }catch(e){ toast("备份文件解析失败："+e.message); }

  };

  reader.readAsText(file);

}

$("undoBtn").onclick=()=>{ if(gUndoStack.length>0) gUndo(); else undo(); };   // ★ 优先通用撤销栈，没有再回退旧的「撤回删除行」
$("redoBtn").onclick=gRedo;


$("cleanEmptyBtn").onclick=cleanEmptyRows;

$("delCheckedBtn").onclick=delCheckedRows;

if($("dupCleanBtn")) $("dupCleanBtn").onclick=cleanDupRecs;

updateUndoBtn();
updateRedoBtn();


document.addEventListener("keydown", e=>{

  if(e.ctrlKey||e.metaKey){

    const ae=document.activeElement;

    if(ae && (ae.tagName==="INPUT"||ae.tagName==="TEXTAREA")) return;   // 让浏览器处理文本内撤销

    const k=(e.key||"").toLowerCase();

    if(k==="z" && !e.shiftKey){ e.preventDefault(); if(gUndoStack.length>0) gUndo(); else undo(); return; }

    if(k==="y" || (k==="z" && e.shiftKey)){ e.preventDefault(); gRedo(); return; }

  }

});



// ===================== 复制粘贴（Ctrl+V，从 Excel 等按列填入表格） =====================

// 展示列顺序（与表头/每行单元格 data-f 一一对应）；箱重T/产品重量T/客户吨位 为自动列，只占位不填充

// ★ 粘贴口径分两套：
//   PASTE_COLS     = 13 列老口径（没有「客户订单号」）
//   PASTE_COLS_V2  = 14 列新口径（物流 → 客户订单号 → 物料编码，与表格视觉顺序一致）
//   老 Excel 整行粘贴靠「片段长度」自动切回老口径 → 「物料编码」不会错位到「客户订单号」。
const PASTE_COLS=["shipdate","customer","model","qty","shippt","delivery","box","remark","cwt","ton","subton","logistics","code"];

const PASTE_COLS_V2=["shipdate","customer","model","qty","shippt","delivery","box","remark","cwt","ton","subton","logistics","orderno","code"];

// 按「落点列 + 片段长度」决定用哪套口径，并算出片段起点列号
function pastePlan(startField, maxCols){
  if(!startField){                                   // 整行粘贴：按列数判断（14 列＝新版）
    const cols=(maxCols>=PASTE_COLS_V2.length)?PASTE_COLS_V2:PASTE_COLS;
    return {cols:cols, start:0};
  }
  const oi=PASTE_COLS.indexOf(startField), ni=PASTE_COLS_V2.indexOf(startField);
  let cols=PASTE_COLS;
  if(ni>=0 && oi<0) cols=PASTE_COLS_V2;               // 「客户订单号」只在新版里
  else if(maxCols>PASTE_COLS.length) cols=PASTE_COLS_V2;   // 片段比老口径还长 → 必然含新列
  else if(oi>=0 && ni>=0 && oi!==ni){
    const oldSpan=PASTE_COLS.length-oi;               // 老口径从落点往右还剩几列
    if(maxCols>oldSpan) cols=PASTE_COLS_V2;           // 多出来的那一列就是「客户订单号」
  }
  let a=cols.indexOf(startField);
  if(a<0){ cols=PASTE_COLS_V2; a=cols.indexOf(startField); }
  if(a<0) a=0;
  return {cols:cols, start:a};
}

const PASTE_AUTO={cwt:1,ton:1,subton:1};

const PASTE_LABEL={shipdate:"发货日期",customer:"送达方",model:"型号",qty:"发货数量",shippt:"发货点",delivery:"交货单",box:"箱数",remark:"时效要求",logistics:"物流",orderno:"客户订单号",code:"物料编码"};

// 往单元格写值（下拉框自动补选项；箱数手填要打 manual 标记，避免被自动计算覆盖）

function pasteFill(tr,f,v){

  if(!tr||PASTE_AUTO[f]) return;

  const el=tr.querySelector(`[data-f="${f}"]`);

  if(!el) return;

  const val=(v==null?"":String(v)).trim();

  if(el.tagName==="SELECT"){

    if(!val) return;

    let hit=null;

    [...el.options].forEach(o=>{ if(o.value===val||o.textContent.trim()===val) hit=o; });

    if(!hit){ hit=document.createElement("option"); hit.value=val; hit.textContent=val; el.appendChild(hit); }

    el.value=hit.value;

    return;

  }

  if(f==="shipdate"){                                   // 日期：宽容解析（Excel 各种写法都认）；认不出来就跳过，不覆盖原值

    const d=parseDateLoose(val);

    if(!d) return;

    el.value=d;

    return;

  }

  el.value=val;

  // 手填语义：箱数、物流贴进来就是「人工值」，不许被自动计算 / 按客户自动带出覆盖；

  // 贴进来是空的 → 清掉标记，恢复自动（箱数按算式算、物流按客户带）

  if(f==="logistics"){ if(val==="") delete el.dataset.manual; else el.dataset.manual="1"; }   // 箱数只读自动，不手填

}

// 从「落点行」开始取 count 行（不够就自动补行）

// appendIfNoAnchor=true：没有落点行时在表格末尾「追加新行」（而不是覆盖最后一行）

function pasteTargetRows(anchorTr, count, appendIfNoAnchor){
  try{ gPasteSnap=takeTableSnapshot("粘贴 "+count+" 行"); }catch(e){ gPasteSnap=null; }   // ★ 改表之前拍快照


  const rows=allRows();

  let start=anchorTr?rows.indexOf(anchorTr):-1;

  if(start<0) start=appendIfNoAnchor?rows.length:rows.length-1;

  if(start<0) start=0;

  const out=[];

  for(let i=0;i<count;i++){

    let tr=rows[start+i];

    if(!tr){ tr=addRow({}, null, null, true); rows.push(tr); }

    out.push(tr);

  }

  return out;

}

// 粘贴进来的行：其它列按粘贴内容原样写入，但「发货日期」统一按表头发货日期给（表头默认=明天）。

// 用户口径：粘过来的数据一点不要动，日期自动改成明天 —— 粘一批行就是「这批货明天发」。

function applyPlanDateToRows(rows){

  const d=$("shipDate").value||todayStr();          // 表头默认就是明天；用户改过表头就跟着表头走

  rows.forEach(tr=>{ const el=tr.querySelector('[data-f="shipdate"]'); if(el) el.value=d; });

  return d;

}

// 粘贴进来的行必须看得见：把这些行所在的日期分组强制展开（只动折叠状态，绝不碰日期）

function expandPastedDateGroups(rows){

  const st=getFoldState(); const today=realTodayStr(); let hit=false;

  rows.forEach(tr=>{

    const el=tr.querySelector('[data-f="shipdate"]');

    const d=el?String(el.value||"").trim():"";

    const collapsed=(st[d]===1) || (st[d]===undefined && !(d>today));   // 显式折叠 或 默认折叠（当天及之前/空日期）

    if(collapsed){ st[d]=0; hit=true; }

  });

  if(hit){ localStorage.setItem(FOLD_STATE_KEY, JSON.stringify(st)); foldByDate(); fitTextareas(); }

  return hit;

}

// 粘贴后统一收尾：补物料库字段 → 重算 → 合并 → 存草稿 → 按型号带出送达方

// custPasted：这次粘贴的内容里是否自带「送达方」列（带了就以粘贴值为准）

function pasteFinish(rows, custPasted){

  if(gPasteSnap){ gPushUndo("粘贴 "+(rows&&rows.length||0)+" 行", gPasteSnap); gPasteSnap=null; }

  rows.forEach(tr=>fillDbFieldsForRow(tr));

  reindex(); recalc(); fitTextareas(); mergeCustomerCells(); saveDraftNow();

  // 粘贴进来的数据：型号有 2 个以上送达方 → 重新询问选择（不再被旧记忆/残留值静默跳过）

  rows.forEach(tr=>autoFillCustomerByModel(tr, {force:true, respectFilled:!!custPasted}));

  rows.forEach(tr=>ensureLogistics(tr));   // ★ 送达方是这之后才定下来的 → 物流必须在客户定完后再带一次

  carFixAll();                             // 粘贴可能带来重复车号 / 孤儿后缀 → 兜底修一次（不会主动编号）

  recalc(); mergeCustomerCells(); saveDraftNow();

}

function onTablePaste(e){

  const cd=e.clipboardData||window.clipboardData;

  if(!cd) return;

  const txt=cd.getData("text");

  if(!txt) return;

  const lines=txt.replace(/\r/g,"").split("\n").filter(r=>r.trim()!=="");

  if(!lines.length) return;

  const grid=lines.map(l=>l.split("\t").map(v=>v.trim()));

  // 有的来源（比如从本页勾选列开始框选复制）会多带一个「全空的勾选框列」→ 去掉最左全空列，免得整行数据整体错位

  while(grid.length && grid.every(r=>r.length>1 && (r[0]||"")==="")) grid.forEach(r=>r.shift());

  const maxCols=Math.max(...grid.map(r=>r.length));

  const cell=(e.target&&e.target.closest)?e.target.closest("[data-f]"):null;

  const startField=cell?cell.dataset.f:null;

  const tr0=(e.target&&e.target.closest)?e.target.closest("tr"):null;

  const finish=(rows,msg,custPasted,planDate)=>{

    pasteFinish(rows, !!custPasted);

    expandPastedDateGroups(rows);                        // 粘进来的行必须看得见（只展开折叠，不改日期）

    toast(planDate ? (msg+"；发货日期已设为 "+planDate+"（表头日期）") : msg);

  };



  // ⓪ 「整行」粘贴：首列是发货日期（或落点就在「发货日期」列且≥3列）→ 视为整行数据，从「发货日期」开始按列对齐

  //    这样「复制」按钮复制出来的内容（13 列）就能原样粘回表格，整行还原

  if(isDateLike(grid[0][0]) && (maxCols>=3 || startField==="shipdate" || !startField)){

    e.preventDefault();

    const rows=pasteTargetRows(tr0, grid.length, !tr0);

    const _pp=pastePlan(null, maxCols);                // ★ 整行粘贴永远从「发货日期」起 → 只按列数判口径（14 列新 / 13 列老）

    grid.forEach((vals,ri)=>{

      const tr=rows[ri];

      vals.forEach((v,ci)=>{ const f=_pp.cols[ci]; if(f) pasteFill(tr,f,v); });

    });

    const planDate=applyPlanDateToRows(rows);          // 其它列按粘贴原样，日期统一给表头日期（默认明天）

    sortRowsByDate();                                  // 按日期归位（同日期保持原有先后）

    const custPasted=_pp.cols.slice(0,maxCols).indexOf("customer")>=0;   // 粘贴区含「送达方」列 → 以粘贴值为准

    finish(rows, "已粘贴 "+grid.length+" 行（整行信息）", custPasted, planDate);

    return;

  }

  // ① 型号 / 发货数量（两列以内）：从当前行往下铺，第二列互为另一列

  if((startField==="model"||startField==="qty") && maxCols<=2){

    e.preventDefault();

    const rows=pasteTargetRows(tr0, grid.length);

    grid.forEach((vals,i)=>{

      const tr=rows[i];

      if(startField==="model"){

        pasteFill(tr,"model",vals[0]);

        if(vals[1]!==undefined) pasteFill(tr,"qty",vals[1]);   // 第二列视为发货数量

      } else {

        pasteFill(tr,"qty",vals[0]);

        if(vals[1]!==undefined) pasteFill(tr,"model",vals[1]); // 第二列视为型号

      }

    });

    finish(rows, "已粘贴 "+grid.length+" 行（型号/发货数量）");

    return;

  }

  // ② 物料编码：单列向下铺；两列时只取第一列

  if(startField==="code" && maxCols<=2){

    e.preventDefault();

    const rows=pasteTargetRows(tr0, grid.length);

    grid.forEach((vals,i)=>pasteFill(rows[i],"code",vals[0]));

    finish(rows, "已粘贴 "+grid.length+" 行（物料编码）");

    return;

  }

  // ③ 单列多行：向下填充「当前这一列」（只复制一列数据时用）

  if(maxCols<=1){

    if(!startField || !tr0 || lines.length<2 || PASTE_AUTO[startField]) return;   // 单行/没落点 → 交给浏览器默认粘贴

    const list=grid.map(r=>r[0]).filter(v=>v!=="");

    if(!list.length) return;

    e.preventDefault();

    const rows=pasteTargetRows(tr0, list.length);

    rows.forEach((tr,i)=>pasteFill(tr, startField, list[i]));

    finish(rows, "已粘贴 "+list.length+" 行到「"+(PASTE_LABEL[startField]||startField)+"」", startField==="customer");

    return;

  }

  // ④ 多列：以「落点所在列」为起点，向右按列填入，第一行落在当前行

  e.preventDefault();

  const _pp=pastePlan(startField, maxCols);            // ★ 落点 + 片段长度 → 选口径与起点列

  const a=_pp.start;

  const _pcols=_pp.cols;

  const custPasted=_pcols.slice(a, a+maxCols).indexOf("customer")>=0;   // 粘贴区含「送达方」列 → 以粘贴值为准

  const rows=pasteTargetRows(tr0, grid.length);

  grid.forEach((vals,ri)=>{

    const tr=rows[ri];

    vals.forEach((v,ci)=>{ const f=_pcols[a+ci]; if(f) pasteFill(tr,f,v); });

  });

  // 粘贴区覆盖了「发货日期」列 → 日期统一给表头日期（默认明天）；没覆盖就完全不碰日期

  const coversDate=_pcols.slice(a, a+maxCols).indexOf("shipdate")>=0;

  const planDate=coversDate?applyPlanDateToRows(rows):null;

  finish(rows, "已粘贴 "+grid.length+" 行", custPasted, planDate);

}

$("tbody").addEventListener("paste", onTablePaste);

// 表格外粘贴（焦点不在表格里，例如刚点过页面空白处）：整行数据自动追加到表尾，免得粘了没反应

function onDocPaste(e){

  if(e.defaultPrevented) return;

  const t=e.target;

  if(t && t.closest && t.closest("#tbl")) return;                       // 表格内已有专门处理

  if(t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName||"")) return;       // 正在别的输入框里粘贴 → 不打扰

  const cd=e.clipboardData||window.clipboardData; if(!cd) return;

  const txt=cd.getData("text"); if(!txt) return;

  const grid=txt.replace(/\r/g,"").split("\n").filter(r=>r.trim()!=="").map(l=>l.split("\t").map(v=>v.trim()));

  if(!grid.length) return;

  while(grid.length && grid.every(r=>r.length>1 && (r[0]||"")==="")) grid.forEach(r=>r.shift());   // 去掉最左全空列（勾选框列）

  const maxCols=Math.max(...grid.map(r=>r.length));

  if(maxCols<3 || !isDateLike(grid[0][0])) return;                       // 不像整行数据（首列不是日期）→ 放行

  e.preventDefault();

  const rows=pasteTargetRows(null, grid.length, true);                   // 末尾追加新行

  const custPasted=PASTE_COLS.slice(0,maxCols).indexOf("customer")>=0;

  grid.forEach((vals,ri)=>vals.forEach((v,ci)=>{ const f=PASTE_COLS[ci]; if(f) pasteFill(rows[ri],f,v); }));

  const planDate=applyPlanDateToRows(rows);          // 其它列按粘贴原样，日期统一给表头日期（默认明天）

  sortRowsByDate();

  pasteFinish(rows, custPasted);

  expandPastedDateGroups(rows);

  toast("已粘贴 "+grid.length+" 行（追加到表尾）；发货日期已设为 "+planDate+"（表头日期）");

}

document.addEventListener("paste", onDocPaste);

// ===================== 启动 =====================

// ★ 自动定位发货计划区域（2026-10-10，2026-11-11 重做）：打开页面时滚动到「明天」分组；没明天则今天；再没有则往后逐天找第一个有计划的日期。
//   ★ 2026-11-11 修复「刷新后不定位」：旧版只在开机跑一次，而且挂在 requestIdleCallback 分块测高长链的末尾。
//     ① 页面藏在首页 display:none 的 iframe 里时，表格没有布局尺寸，scrollIntoView 是空操作，唯一一次机会被白耗掉；
//        首页切回标签只切 display、派发 focus，不重载页面，于是永远停在顶部。
//     ② 明天分组被折叠时目标行是 display:none，scrollIntoView 同样无效（折叠状态跨刷新保留 → 每次刷新都失效）。
//     ③ 大表 150 行要分 30 块测高，定位被拖到 1.5s 之后；后台/隐藏标签里 RIC 甚至不触发。
//   现在：布局可见性守卫 + 可重入短轮询（成功即停）+ focus/可见性/尺寸变化补触发；用户一旦自己滚过就不再自动拉回。
var __locDone=false, __locUserMoved=false, __locTimer=0, __locTries=0;
function shipLocHidden(tr){ return !!(tr && tr.classList && (tr.classList.contains("date-fold-hidden")||tr.classList.contains("filter-hidden"))); }
function shipLocLayoutOk(){
  try{
    if(typeof window.__locLayoutOverride==="boolean") return window.__locLayoutOverride;   // 守护测试打桩：模拟藏在 iframe 里
    if(document.visibilityState==="hidden") return false;
    if(/jsdom/i.test(navigator.userAgent||"")) return true;      // jsdom 无排版引擎，只验调度逻辑
    const r=$("tbody") && $("tbody").getBoundingClientRect();
    return !!(r && r.width>0 && r.height>0);                      // 隐藏 iframe 里表格尺寸为 0 → 不许消耗这次机会
  }catch(e){ return true; }
}
function shipLocInView(first){
  if(typeof window.__locInViewOverride==="boolean") return window.__locInViewOverride;    // 守护测试打桩：模拟「没真滚到」
  if(/jsdom/i.test(navigator.userAgent||"")) return true;
  const r=first.getBoundingClientRect&&first.getBoundingClientRect();
  return !!(r && r.height>0 && r.top>-r.height && r.top<(window.innerHeight||900));
}
function locateShipDay(force){
  if(__locDone && !force) return false;
  if(__locUserMoved && !force) return false;
  if(!shipLocLayoutOk()) return false;
  const tb=$("tbody"); if(!tb) return false;
  const rows=[...tb.children].filter(isDataRow);
  if(!rows.length) return false;
  const have=new Set();
  rows.forEach(tr=>{ const v=rowRefs(tr).shipdate; const d=(v&&v.value)?String(v.value).trim():""; if(d) have.add(d); });
  if(!have.size) return false;
  const fmt=d=>(d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"));
  const today=realTodayStr(), tmr=todayStr();
  const cand=[tmr, today];                       // 优先：明天 → 今天
  const base=new Date(); base.setDate(base.getDate()+1);   // 明天为基准
  for(let off=1; off<=60; off++){ const d=new Date(base); d.setDate(d.getDate()+off); cand.push(fmt(d)); } // 往后逐天：后天、大后天…
  let target=null;
  for(const d of cand){ if(have.has(d)){ target=d; break; } }
  if(!target){ __locDone=true; return false; }   // 未来方向都没命中则不强行跳（停留在顶部）
  // ★ 目标日期整组被折叠/筛选藏住 → 只展开这一天，再定位到第一条可见行
  const anyVisible=rows.some(tr=>{ const v=rowRefs(tr).shipdate; return !!(v&&v.value&&String(v.value).trim()===target) && !shipLocHidden(tr); });
  if(!anyVisible){ try{ setFoldState(target,0); foldByDate(); }catch(e){} }
  const first=rows.find(tr=>{ const v=rowRefs(tr).shipdate; return !!(v&&v.value&&String(v.value).trim()===target) && !shipLocHidden(tr); });
  if(!first) return false;
  try{ first.scrollIntoView({block:"center"}); }catch(e){ return false; }
  /* ★ 判成功只认「目标行真的进了视口」：隐藏 iframe 里 scrollIntoView 会把滚动条挪几十像素，
     但表格还没布局、目标行仍在两千像素开外；拿 scrollY 变了当成功会白耗掉唯一一次机会。 */
  if(!shipLocInView(first)) return false;
  __locDone=true; return true;
}
function scheduleLocateShipDay(){
  clearTimeout(__locTimer);
  if(__locDone || __locUserMoved || __locTries>100) return;   // 20 秒窗口；首页 focus 事件会 rearm 重置计数
  __locTries++;
  __locTimer=setTimeout(function(){
    if(__locDone || __locUserMoved) return;
    try{ if(locateShipDay()) return; }catch(e){}
    scheduleLocateShipDay();
  }, 200);
}
function rearmLocateShipDay(){
  if(__locDone || __locUserMoved) return;
  __locTries=0;                     // 切回标签重新给足重试机会
  scheduleLocateShipDay();
}
// 用户一旦自己滚过/按了滚动键，就不再自动把页面拉回去
["wheel","touchstart"].forEach(function(ev){ try{ window.addEventListener(ev,function(){ __locUserMoved=true; },{passive:true,capture:true}); }catch(e){} });
try{ window.addEventListener("keydown",function(e){ if(/^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End)$/.test(e.key||"")) __locUserMoved=true; },{passive:true,capture:true}); }catch(e){}
// 首页双 iframe 常驻复用：切回只派发 focus、不重载 → 在这里补一次定位
try{ window.addEventListener("focus",rearmLocateShipDay); }catch(e){}
try{ document.addEventListener("visibilitychange",function(){ if(document.visibilityState!=="hidden") rearmLocateShipDay(); }); }catch(e){}
try{ window.addEventListener("resize",rearmLocateShipDay); }catch(e){}
try{ window.addEventListener("pageshow",rearmLocateShipDay); }catch(e){}

syncDocHead();

updateFoldedButton();

updatePastButton();

updateDbStatus();

if(!DB.length) toast("提示：物料库为空，请先到「物料数据库」页导入");

/* ★★ 2026-12-29f：大表加载提示 —— 慢机上铺 849 行（≈1.3 万个控件）要十几秒，
   这期间用户点哪儿都没回音，看起来就像"死机"。给一条明确提示，
   铺完自动消失 —— 用户知道在加载，就不会以为系统卡死。 */
(function(){
  try{
    const _d=loadDraft();
    const _n=((_d&&_d.rows)||[]).length;
    if(_n<200) return;
    const el=document.createElement("div");
    el.id="__bootTip";
    el.textContent="正在加载 "+_n+" 行数据，请稍候…";
    el.style.cssText="position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:99999;background:rgba(15,23,42,.9);color:#fff;font-size:12px;line-height:1.4;padding:7px 16px;border-radius:9px;box-shadow:0 6px 20px rgba(0,0,0,.28);pointer-events:none";
    document.body.appendChild(el);
    setTimeout(function(){ try{ el.remove(); }catch(e){} }, 40000);   // 兜底：最迟 40 秒消失
  }catch(e){}
})();

const _draft=loadDraft();

if(_draft && ((_draft.rows||[]).length || _draft.date)){

  if(_draft.date){

    // 草稿日期如果是当天或更早，默认改为当天+1天（计划明天及以后的 shipment）

    $("shipDate").value = (_draft.date <= realTodayStr()) ? todayStr() : _draft.date;

  }

  $("planNo").value=_draft.no||genPlanNo();

  (_draft.rows||[]).forEach(r=>addRow(r, null, null, true));

  syncDocHead();

  styleShipdate();

}else{

  addRow(); addRow();

}


// ★ 旧数据一次性修复（2026-09-20）：更早的版本把「第几车」按发货日期全局累计、

//   又按发货点拆块，挂错过一批「（第二车）/（第三车）」。页面打开时按现在的

//   「连在一起=同一车」口径兜底清一遍，错的后缀自动摘掉、并回写草稿，

//   之后任何一端刷新都会各自修好自己的表。

if(typeof carFixAll==="function" && carFixAll()>0){ recalc(); mergeCustomerCells(); saveDraftNow(); }

reindex(); recalc(); updateCheckAll(); styleShipdate(); markRowStates();   // 数据全部加载后再统一折叠/合并一次，确保最终状态正确

// ★ 性能（2026-09-20）：fitTextareas 要逐格量 scrollHeight（强制同步重排），是启动里最重的一步。

//   延到首帧之后再跑：表格先用默认高度立刻显示出来（打开更快），下一帧再把文本框高度调整到位。

//   用「有 rAF 就 rAF、没有就 setTimeout」的兜底写法（jsdom 里没有 rAF，不能直接调）。

__bootSyncDone=true;   /* 顶层同步启动流程结束：此后任何 fitTextareas 调用都照常执行 */

(window.requestAnimationFrame||function(fn){return setTimeout(fn,16);})(function(){

  __bootPending=false;

  scheduleLocateShipDay();   /* ★ 2026-11-11：首帧就开始尝试定位，成功即停；藏在 iframe 里会自己重试 */

  /* ★ 900 个格子一次性量完要 1.7s，会把首屏交互整个卡住。放到浏览器空闲时段

     分块测（每块 30 格），用户打开就能点、就能输入；每格最终高度与一次性测完

     完全一致。用户抢先编辑过的格子已带 _fitVal，轮到它时会自动跳过。 */

  const _bootTas=[...$("tbody").querySelectorAll("textarea")];

  let _bootI=0;

  window.__bootFitPending=true;

  const RIC=window.requestIdleCallback||function(fn){ return setTimeout(function(){ fn({timeRemaining:function(){return 8;},didTimeout:true}); },16); };

  function bootFitStep(){

    /* ★ 2026-12-29f：每批 30 → 15 格。慢机上单批量高要 50~100ms，
       15 格一批约 25~50ms，用户在这期间点任何东西都不会被整段卡住。 */
    const _end=Math.min(_bootI+15,_bootTas.length);

    try{ fitTextareas(false, _bootTas.slice(_bootI,_end)); }catch(e){}

    _bootI=_end;

    if(_bootI<_bootTas.length) RIC(bootFitStep,{timeout:200});

    else {
      window.__bootFitPending=false;
      try{ const _bt=document.getElementById("__bootTip"); if(_bt) _bt.remove(); }catch(e){}
      try{ locateShipDay(); }catch(e){}
    }

  }

  RIC(bootFitStep,{timeout:200});

});


// 计划员：首次设置无需密码，设置后自动锁定；再次修改需输入密码 123456

const PLANNER_KEY="shipping_planner_v1";

const PLANNER_PWD="123456";

const PLANNER_UNLOCK_SESS_KEY="shipping_planner_unlock_session_v1";

function plannerUnlockedThisSession(){

  try{ return sessionStorage.getItem(PLANNER_UNLOCK_SESS_KEY)==="1"; }catch(e){ return false; }

}

function markPlannerUnlocked(){

  try{ sessionStorage.setItem(PLANNER_UNLOCK_SESS_KEY,"1"); }catch(e){}

}

function applyPlannerLock(){

  const el=$("planner");

  const saved=(localStorage.getItem(PLANNER_KEY)||"").trim();

  el.value=saved;

  if(plannerUnlockedThisSession()){

    el.readOnly=false;

    el.title="当前页面已解锁，离开输入框自动保存";

  }else if(saved){

    el.readOnly=true;

    el.title="计划员已锁定，点击修改需输入密码";

  }else{

    el.readOnly=false;

    el.title="首次设置无需密码，设置后会自动锁定";

  }

}

try{ applyPlannerLock(); }catch(e){}

$("planner").addEventListener("focus", function(){

  if(this.readOnly && !plannerUnlockedThisSession()){

    const pwd=window.prompt("修改计划员需要密码：");

    if(pwd===PLANNER_PWD){

      this.readOnly=false;

      this.title="当前页面已解锁，离开输入框自动保存";

      markPlannerUnlocked();

    }else{

      this.blur();

      if(pwd!==null) toast("密码错误");

    }

  }

});

$("planner").addEventListener("blur", function(){

  const val=this.value.trim();

  try{ localStorage.setItem(PLANNER_KEY, val); }catch(e){}

  applyPlannerLock();

});

renderRecords();



// ===================== 云端同步 =====================

if(window.CloudSync){

  CloudSync.init();
  /* ★ 2026-12-15：整份进度低频补写（30 分钟一次），保证新设备兜底不 stale。 */
  setTimeout(function(){ try{ if (window.CloudSync && CloudSync.refreshWholeProg) CloudSync.refreshWholeProg(); }catch(e){} }, 8000);

  // 注意顺序：LS_DEL 必须排在 LS_REC 前面 —— 合并发布记录时要先用最新的墓碑剔除，

  // 否则会把别的端已经删掉的记录又合回来。

  const CLOUD_KEYS=[LS_DB, LS_DEL, LS_REC, LS_ARCHIVE];

  // 发布记录走「按 id 合并」而不是覆盖：云端已有 + 本地独有 = 并集，任何一端都不会因为一次同步而少记录

  const CLOUD_MERGE={};

  CLOUD_MERGE[LS_REC]=(localStr, cloudStr)=>{

    let a=[], b=[];

    try{ a=JSON.parse(localStr)||[]; }catch(e){ a=[]; }

    try{ b=JSON.parse(cloudStr)||[]; }catch(e){ b=[]; }

    return JSON.stringify(mergeRecords(b, a));

  };

  // 墓碑取并集：本地这次没记录到的删除不能因为"云端的那份更短"被抹掉

  CLOUD_MERGE[LS_DEL]=(localStr, cloudStr)=>{

    let a=[], b=[];

    try{ a=JSON.parse(localStr)||[]; }catch(e){ a=[]; }

    try{ b=JSON.parse(cloudStr)||[]; }catch(e){ b=[]; }

    const set=new Set((Array.isArray(a)?a:[]).map(String));

    (Array.isArray(b)?b:[]).forEach(x=>set.add(String(x)));

    return JSON.stringify([...set].slice(-800));

  };

  // 归档区也取并集：合并时超过 200 条的记录会转入归档，归档如果不跟着同步，

  // 别的端就会认为"这些记录被删掉了"（表现同样是"发布后别人记录少了"）。

  CLOUD_MERGE[LS_ARCHIVE]=(localStr, cloudStr)=>{

    const arr = v => { let a=[]; try{ a=JSON.parse(v)||[]; }catch(e){} return Array.isArray(a)?a:[]; };

    const map = new Map();

    arr(cloudStr).forEach(r=>{ const k=recKeyOf(r); if(k) map.set(k,r); });

    arr(localStr).forEach(r=>{ const k=recKeyOf(r); if(k) map.set(k,r); });   // 本地优先

    return JSON.stringify([...map.values()].slice(-600));

  };



  // ★★ 上传护栏（根治"别人发布把别人记录删了"）★★

  // 以前「不覆盖云端」全靠每个调用方自觉：发布要走安全通道、删除要走安全通道、恢复快照要走…

  // 只要漏掉一条路径（或者某个人的浏览器还在跑旧版页面 —— 旧版是直接 push 本机清单的），

  // 云端上别人的记录就被整份盖掉。现在把这件事下沉到同步引擎：

  // 任何一次 push 这些键，引擎都会「先拉云端 → 合并（只增不减、剔墓碑）→ 再上传」，

  // 拉不到云端就不推。哪怕有人直接 push 本机那几条，也只可能合并，不可能覆盖。

  try{

    CloudSync.guard(LS_REC,     CLOUD_MERGE[LS_REC]);

    CloudSync.guard(LS_DEL,     CLOUD_MERGE[LS_DEL]);

    CloudSync.guard(LS_ARCHIVE, CLOUD_MERGE[LS_ARCHIVE]);

  }catch(e){}

  const nav=document.querySelector('.topbar');

  const pill=document.createElement('span'); pill.id='cloudPill'; pill.className='cloud-pill';

  const btn=document.createElement('button'); btn.id='cloudSyncBtn'; btn.className='btn btn-ghost'; btn.textContent='☁ 同步'; btn.title='与云端校对并同步：两边合并（只增不减），并显示本机/云端/合并后的条数';

  if(nav){ const dbStatus=nav.querySelector('#dbStatus'); const anchor=dbStatus?dbStatus.nextSibling:null; nav.insertBefore(pill, anchor); nav.insertBefore(btn, pill.nextSibling); CloudSync.bindStatus(pill);

    // 手动点：拉云端 → 并墓碑 → 双向合并（只增不减）→ 推回云端，并明确报告条数，方便发现"哪一边少了"

    btn.onclick=()=>CloudSync.pullAll(CLOUD_KEYS, ()=>{ DB=loadDB(); updateDbStatus(); renderRecords(); syncLogisticsAll(); }, true, CLOUD_MERGE).then(()=>reconcileNow(true)); }

  if(CloudSync.ready()){

    CloudSync.pullAll(CLOUD_KEYS, ()=>{ DB=loadDB(); updateDbStatus(); renderRecords(); syncLogisticsAll(); }, false, CLOUD_MERGE).then(()=>{

      // ★ 启动时不再无条件「把本地回写云端」：万一某个键这次没拉到，回写就会用本机旧数据冲掉云端。

      //   改成：有待补传就补推；本机比云端多也补推（否则两边会长期不一致）。

      reconcileNow(false);

    });

  } else { CloudSync.setStatus('未配置云端','off'); }

}



/* ==================================================================

   发货进度（现场扫码 → 管理端实时看板）

   ------------------------------------------------------------------

   · 现场用手机扫「发货单上的二维码」→ 打开 扫码.html → 点一下推进一步工序

   · 进度存在云端 key = shipping_progress_v1（合并规则「只增不减」，见 scan-lib.js）

   · 这里：① 看板打开期间每 10 秒拉一次，实时显示

           ② 看板关着时每 60 秒拉一次，只更新发布记录卡上的进度摘要

   ================================================================== */

const SLB = window.ScanLib;

let PROG = {};

let progOpen = false, progTimer = 0;

let progQuery = "";          // 发货进度看板的模糊搜索关键词（空 = 不筛选）



/* ===== 发布人筛选（2026-10-23，与发货进度页同口径）=====

   发过计划的人（7 人计划交付岗 / 老板 / 计划员）打开看板默认只看自己发的单；

   下拉可切「全部 / 别人」，手动切换只在本次打开有效（重新打开弹窗回默认）。只影响显示。 */

const PB_PLAN_DELIVERY = ["陈昌平", "吴爱红", "贾春雷", "黄鑫", "周霞", "胡开龙", "赵兵"];

let pbPFilter = "", pbPFTouched = false, pbPFSig = "";

function pbMe(){ try { return currentOperator() || ""; } catch(e){ return ""; } }

function pbDefaultFilter(me, recs){

  if(!me) return "";

  if(PB_PLAN_DELIVERY.indexOf(me) >= 0) return me;

  const has = (recs || []).some(function(r){ return (SLB.planNameOf(r) || "") === me; });

  return has ? me : "";

}



function progStatsOf(rec){

  return SLB ? SLB.progStats(rec, PROG) : { total: 0, done: 0, car: 0, touched: 0, last: 0, step: 0 };

}



async function pullProg(batch){

  if(!SLB) return false;

  /* 先把本机那份合并进来：上一次推送没成功（网络抖）时，改动只在本机 ——

     直接拿云端覆盖会把它丢掉（表现：填完的预约刷新一下就没了）。

     mergeProg 是「rv 大者优先 + 只增不减」，本机的陈旧数据不会赢过云端的新数据。 */

  try{

    const local = JSON.parse(localStorage.getItem(SLB.KEY_PROG) || "null");

    if(local && typeof local === "object") PROG = SLB.mergeProg(PROG, local);

  }catch(e){}

  let ok = true;

  if(window.CloudSync && CloudSync.ready()){

    try{

      /* 省流量（2026-10-12）：先查进度戳，没变就不下载全文（看板常开 10 秒一轮很可观） */

      let skipProg = false, newProgStamp = null;

      if(CloudSync.pullStamp){

        try{

          /* ★ 省流量（2026-12-10）：batch 是本轮与 planProbe 一起批量查好的戳，
             直接复用 → 这一轮不用再单独发一次进度戳请求。 */
          let pst = null;
          if(batch && typeof batch.then === "function"){
            try{
              const m = await Promise.race([ batch, new Promise(r=>setTimeout(()=>r(null), 4000)) ]);
              pst = (m && m[SLB.KEY_PROG]) || null;
            }catch(e){ pst = null; }
          }
          if(!pst) pst = await CloudSync.pullStamp(SLB.KEY_PROG);

          if(pst){ if(localStorage.getItem("shipping_progress_stamp_v1") === pst){ skipProg = true; } else { newProgStamp = pst; } }

        }catch(e){}

      }

      if(skipProg){ ok = true; }

      else{

        const r = await CloudSync.pullResult(SLB.KEY_PROG);

        ok = r.ok;

        if(r.ok && r.value && typeof r.value === "object"){

          PROG = SLB.mergeProg(PROG, r.value);

          /* ★ 省流量（2026-12-10）：stale=1 是本机缓存兜底，不是云端最新 —— 不写戳 */
          if(newProgStamp && !r.stale){ try{ localStorage.setItem("shipping_progress_stamp_v1", newProgStamp); }catch(e){} }

        }

      }

    }catch(e){ ok = false; }

  } else {

    try{ const v = JSON.parse(localStorage.getItem(SLB.KEY_PROG) || "null"); if(v && typeof v === "object") PROG = SLB.mergeProg(PROG, v); }catch(e){}

  }

  try{ localStorage.setItem(SLB.KEY_PROG, JSON.stringify(PROG)); }catch(e){}

  /* 预约货好到点 → 落成真实数据（rv+1、留痕「预约货好」）。

     放在合并之后跑：本地刚拉回来的也行、别处推上来的也行，反正到点就变货好。

     顺带把「上次没推上去的改动」补传一次。两者都没有就别推，否则每 10 秒空推一趟。 */

  let autoN = 0;

  try{ autoN = SLB.applyReadyAuto(PROG, "") || 0; }catch(e){ autoN = 0; }

  if(autoN){ try{ localStorage.setItem(SLB.KEY_PROG, JSON.stringify(PROG)); }catch(e){} }

  if((autoN > 0 || isPenP()) && window.CloudSync && CloudSync.ready()){

    try{ markPenP(!(await CloudSync.push(SLB.KEY_PROG, PROG))); }catch(e){}

  }

  updateRecProg();

  if(progOpen) renderBoard();

  return ok;

}



// 改完进度（车辆取消 / 撤销 / 标记货好 / 预约时间）后：先落本机，再合并推上云端（走 guardFn）。

// 推上去后，内部大屏 / 司机页的下一轮拉取就会带上最新状态。

function pushProg(skipRender){

  try{ localStorage.setItem(SLB.KEY_PROG, JSON.stringify(PROG)); }catch(e){}

  if (window.CloudSync && CloudSync.ready()){

    markPenP(true);                       // 万一这次没推上去，下一轮拉取时自动补传

    Promise.resolve(CloudSync.push(SLB.KEY_PROG, PROG))

      .then(function(ok){ markPenP(!ok); }).catch(function(){});

  }

  updateRecProg();

  if (progOpen && !skipRender) renderBoard();

}

/* ★ 2026-12-15：点完「标记货好」立刻退出页面 —— pending 标志已先落盘，
   下次打开必定补传；这里在页面隐藏/退出时再尽力补推一次（best-effort）。
   针对「操作人点完没等刷新就退页面」的现场疑问：pending 机制本来就兜住了，
   这一层只是把等待时间再缩短一点。 */
function flushProgOnHide(){
  try{
    if (!isPenP()) return;
    if (!(window.CloudSync && CloudSync.ready())) return;
    Promise.resolve(CloudSync.push(SLB.KEY_PROG, PROG))
      .then(function(ok){ markPenP(!ok); }).catch(function(){});
  }catch(e){}
}
try{
  document.addEventListener("visibilitychange", function(){ if (document.hidden) flushProgOnHide(); });
  window.addEventListener("pagehide", flushProgOnHide);
}catch(e){}




// 发布记录卡上的进度摘要（就地刷新，不动别的）

function updateRecProg(){

  if(!SLB) return;

  const map = new Map(loadRec().map(function(r){ return [String(r.id), r]; }));

  document.querySelectorAll("#records .rec[data-rec]").forEach(function(card){

    const rec = map.get(card.dataset.rec);

    const el = card.querySelector("[data-prog]");

    if(!rec || !el) return;

    const st = progStatsOf(rec);

    if(!st.total){ el.textContent = ""; el.className = "recprog"; el.title = ""; }

    else if(!st.touched){

      el.textContent = "发货进度 未开始";

      el.className = "recprog";

      el.title = "现场还没有扫码。点「二维码」把码印到发货单上，现场扫一次就更新一道工序。";

    } else if(st.done === st.total){

      el.textContent = "发货进度 全部完成 ✓（" + st.done + "/" + st.total + "）";

      el.className = "recprog all";

      el.title = "全部客户已完成" + (st.last ? "　最后更新 " + SLB.fmtHM(st.last) : "");

    } else {

      el.textContent = "发货进度 已完成 " + st.done + "/" + st.total + " ｜ 车已到 " + st.car + "/" + st.total;

      el.className = "recprog run";

      el.title = "现场扫码实时更新" + (st.last ? "　最后更新 " + SLB.fmtHM(st.last) : "");

    }

  });

}



/* 发货进度看板显示哪些单（2026-09-19 收紧）：

   只看「今天」和「明天」两天 —— 以前是"最近 7 天"，单子一多就得翻半天才找到今天要发的。

   发货点要连着干两天，所以明天的一起放出来（明天的单在前，先装先走）。 */

function boardRecords(){

  const ok = {}; ok[realTodayStr()] = 1; ok[todayStr()] = 1;

  return loadRec()

    .filter(function(r){ const d = String(recShipDate(r) || "").slice(0, 10); return !d || ok[d]; })

    .sort(function(a, b){

      const x = String(recShipDate(a) || ""), y = String(recShipDate(b) || "");

      if(x !== y) return x < y ? -1 : 1;

      return (Number(b.id) || 0) - (Number(a.id) || 0);

    });

}



/* ================= 模糊搜索（2026-09-19） =================

   现场最常见的问法是「XX那个客户现在到哪一步了」，所以要能用**手边任何一条线索**定位：

   客户名 / 型号 / 物料编码 / 单号 / 物流 / 计划员 / 送达方代码，拼音首字母也认。

   匹配规则（每个空格分开的词都要命中 = AND）：

     ① 直接包含（不区分大小写、忽略空格）

     ② 顺序子序列："宁泰" 能搜到 "宁波泰友"，"bss" 能搜到 "Bosch"（像输入法那样跳着匹配）

   只在**同一行（客户）**内匹配，不是把整张表拼成一坨 —— 否则短词会乱命中。 */

function qNorm(s){ return String(s == null ? "" : s).toLowerCase().replace(/[\s\u3000]+/g, ""); }

function fuzzyHit(text, q){

  const t = qNorm(text);

  if(!t || !q) return false;

  if(t.indexOf(q) >= 0) return true;

  let i = 0;

  for(let k = 0; k < t.length && i < q.length; k++){ if(t.charAt(k) === q.charAt(i)) i++; }

  return i === q.length;                      // 顺序全都跳到了 → 模糊命中

}

function fuzzyAny(list, q){

  for(let i = 0; i < list.length; i++){ if(fuzzyHit(list[i], q)) return true; }

  return false;

}

// 把查询词切成一个个词（空格分隔，全角空格也算）

function qTerms(query){

  return String(query || "").split(/[\s\u3000]+/).map(qNorm).filter(Boolean);

}

// 这条明细（客户）身上能搜的东西：客户名 / 物流 / 型号 / 送达方代码

function groupHay(rec, g, codeMap){

  return [g.customer, g.logistics, (g.models || []).join(" "), codeMap[g.customer] || ""];

}

// 这张单身上能搜的东西：单号 / 计划员 / 发货日期 / 发布时刻

function recHay(rec){

  return [rec.no, SLB.planNameOf(rec), recShipDate(rec), rec.publishedAt];

}



/* ================= 是否货好 / 预约货好时间（2026-09-18） =================

   计划员在这里勾「货好」或填「预约货好时间」；时间一到，系统自己把这一格变成

   「货已好」—— 到点那一刻起，所有屏（内部大屏 / 门口大屏 / 内部码 / 本看板）

   看到的都是「货好」，不需要任何人点，也不用等到第二天有人开页面。

   真实数据由 applyReadyAuto() 落库（rv+1、留痕「预约货好」），本页每次拉取后跑一次。 */

function tsToInput(ts){

  if(!ts) return "";

  const d = new Date(ts);

  if(isNaN(d.getTime())) return "";

  const p = n => String(n).padStart(2, "0");

  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());

}

function inputToTs(v){

  if(!v) return 0;

  /* datetime-local 给的是本地时间串，但 iOS Safari 偶发会把无时区串当 UTC 解析，
     导致未来预约被误判成「已过去」→ 立即落成货好 → 预约看起来「消失」。
     这里手动按分量构造（new Date(y,mo,d,h,m) 一定是本地时区），彻底绕开时区坑。 */
  var m = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{1,2})/.exec(v);

  if(!m){

    var d = new Date(v);

    return isNaN(d.getTime()) ? 0 : d.getTime();

  }

  var dt = new Date(+m[1], (+m[2]) - 1, +m[3], +m[4], +m[5], 0, 0);

  return isNaN(dt.getTime()) ? 0 : dt.getTime();

}



/* ===== 预约货好时间：统一落盘入口（2026-09-26 修「点好一刷新就没了」） =====
   以前只听 change，而 datetime-local 要等输入框失焦才触发 change：
   ① 选完时间直接按 F5 → change 没来得及触发，预约只显示、从未落盘，一刷新就没；
   ② 看板自动重建时 keep 把值填回去再 focus()，之后失焦浏览器发现值没变也永远不补触发。
   现在补听 input：值选完整后 1.2 秒自动落盘（不用等失焦），重建恢复时也主动补存。 */

let pbrtTimer = null;

/* ===== 2026-11-12：刷新别把「预约货好时间」的日期选项刷没 =====
   看板每 5 秒（手动「刷新」、云端回调也一样）会重建整张表；原生日历是绑在
   input 节点上的，节点一被 innerHTML 冲掉日历立刻关闭，刚选好、还压在 1.2 秒
   防抖里没落盘的日期也会跟着变回旧值。
   定稿：① 这个输入框还聚焦着就先不重建 DOM（数据照拉、进度照存）；
        ② 离开输入框 / 点刷新时先把当前值立即落盘，再补上推迟的那次重建；
        ③ 焦点真丢了或超时，守卫自动解除，绝不把看板卡死。 */
let pbDateEdit = null;         // 正在编辑（日历可能开着）的预约时间输入框
let pbRenderPending = false;   // 编辑期间被推迟的重建
let pbDateEditAt = 0;          // 兜底：90 秒后自动解除守卫

function pbIsReadyInput(el){
  return !!(el && el.classList && el.classList.contains("pbrt"));
}
function pbEnterDateEdit(inp){
  if(!pbIsReadyInput(inp)) return;
  pbDateEdit = inp; pbDateEditAt = Date.now();
}
/* 把「当前还没落盘的那半截日期」立刻写进 PROG，不等防抖。
   skipRender=true 时只落库不重建，避免 renderBoard → commit → pushProg → renderBoard 递归。 */
function flushReadyCommit(inp, skipRender){
  clearTimeout(pbrtTimer); pbrtTimer = null;
  const el = inp || pbDateEdit || (pbIsReadyInput(document.activeElement) ? document.activeElement : null);
  if(!el || !el.isConnected) return;
  const v = String(el.value || "");
  if(v && !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v)) return;   // 半截值不落盘
  commitReadyTime(el, skipRender);
}
function pbLeaveDateEdit(inp){
  if(pbDateEdit && pbDateEdit !== inp) return;
  flushReadyCommit(inp || pbDateEdit, true);
  pbDateEdit = null; pbDateEditAt = 0;
  if(pbRenderPending){ pbRenderPending = false; renderBoard(); }
}

function findReadyInp(rk, ck){
  const body = $("pbBody"); if(!body) return null;
  return Array.prototype.filter.call(body.querySelectorAll("input.pbrt"), function(x){
    return x.getAttribute("data-rk") === rk && x.getAttribute("data-ck") === ck;
  })[0] || null;
}

function commitReadyTime(inp, skipRender){
  if(!inp || !SLB) return;
  const rk = inp.getAttribute("data-rk"), ck = inp.getAttribute("data-ck");
  const cust = inp.getAttribute("data-cust") || "该客户";
  const ts = inputToTs(inp.value);
  if (!ts){
    const r0 = SLB.applyReadyAt(PROG, rk, ck, 0, "");
    pushProg(skipRender);
    if(!r0 || r0.changed !== false) toast("已清空【" + cust + "】的预约货好时间");
    return;
  }
  const r = SLB.applyReadyAt(PROG, rk, ck, ts, "");
  if (r && r.changed === false) return;   // 值没变：不重复推、不重复弹（input 防抖路径靠它去重）
  pushProg(skipRender);
  toast("【" + cust + "】预约货好时间 " + SLB.fmtHM(ts) +
    (ts <= Date.now() ? "（时间已过，直接算货已好）" : "（到点自动变成货已好）"));
}

/* 值没选完整（打到一半）先不落盘 —— 只认完整的 YYYY-MM-DDTHH:MM，避免把半截时间存进去 */

function scheduleReadyCommit(inp){
  if(!inp || !SLB) return;
  const v = String(inp.value || "");
  if(!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v)) return;
  const rk = inp.getAttribute("data-rk"), ck = inp.getAttribute("data-ck");
  clearTimeout(pbrtTimer);
  pbrtTimer = setTimeout(function(){
    const el = findReadyInp(rk, ck) || inp;    // 期间看板重建过 → 找到重建后的那个框再存
    if(el && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(String(el.value || ""))) commitReadyTime(el);
  }, 1200);
}

function readyCellHtml(c, rk, key, cust){

  const raw = c.rs || 0;              // 数据里真实的工序值（判断能不能撤销要用它）

  // 「货好」是不是预约自动来的：还没落库 / 已落库（货好时间 = 预约时间）都算

  /* ★ 2026-12-14「车到自动货好」：车已到、数据里还没点货好 → 由 effS 派生成货好。
     ★ 同日用户改口径：**只有退货单**（c.isRet，发布人=张敬明）车到才自动货好；
       发货单恢复原行为 —— 车到了也显示「货待确认」+ 给「标记货好」按钮，让人手动点。
       看板不能一边显示「货已好」一边又给个「标记货好」按钮（点了没反应），这里单独标出来。 */
  const byCar = !!(c.isRet && c.car >= 1 && !c.cx && raw < 1 && c.s >= 1);

  const auto = byCar || (SLB.readyIsAuto ? SLB.readyIsAuto(c) : !!c.autoReady);

  const pill = byCar ? '<span class="rdy auto">货已好 · 车到自动</span>'

    : (auto ? '<span class="rdy auto">货已好 · 到点自动</span>'

    : (c.s >= 1 ? '<span class="rdy ok">货已好</span>' : '<span class="rdy wait">货待确认</span>'));

  let btn = "";

  if(byCar) btn = '<span class="lb">车到自动货好</span>';

  else if(raw < 1) btn = '<button type="button" class="pbrdy" data-rdy="1" data-rk="' + SLB.esc(rk) + '" data-ck="' + SLB.esc(key) + '" data-cust="' + SLB.esc(cust) + '">标记货好</button>';

  else if(raw === 1) btn = '<button type="button" class="pbrdy undo" data-rdy="0" data-rk="' + SLB.esc(rk) + '" data-ck="' + SLB.esc(key) + '" data-cust="' + SLB.esc(cust) + '">撤销货好</button>';

  else btn = '<span class="lb">已装货</span>';

  const hit = (c.rt || 0) > 0 && Date.now() >= (c.rt || 0);

  const rt = '<div class="rdytime"><span class="lb">预约</span>' +

    '<input type="datetime-local" class="pbrt' + (hit ? " hit" : "") + '" data-rk="' + SLB.esc(rk) + '" data-ck="' + SLB.esc(key) +

      '" data-cust="' + SLB.esc(cust) + '" value="' + tsToInput(c.rt) + '" title="预约货好时间：到点后系统自动把这一格变成「货已好」">' +

    ((c.rt || 0) > 0 ? '<button type="button" class="pbclr" data-clr="1" data-rk="' + SLB.esc(rk) + '" data-ck="' + SLB.esc(key) + '" data-cust="' + SLB.esc(cust) + '" title="清空预约">✕</button>' : '') +

    (c.rt && !hit && c.s < 1 ? '<span class="lb">到点自动货好</span>' : '') + '</div>';

  return '<div>' + pill + btn + '</div>' + rt;

}



// 这张单的送达方代码（发布那一刻刻在明细行上的那份，不用再查物料库）

function custCodeMap(rec){

  const m = {};

  ((rec && rec.rows) || []).forEach(function(r){

    const cu = String(r.customer == null ? "" : r.customer).trim();

    const cc = String(r.custcode == null ? "" : r.custcode).trim();

    if(cu && cc) m[cu] = cc;

  });

  return m;

}

// 「今天 / 明天」小标签：看板只放这两天，得让人一眼看出哪张是今天的

function dayLabel(rec){

  const d = String(recShipDate(rec) || "").slice(0, 10);

  if(!d) return { txt: "未填日期", cls: "none" };

  if(d === realTodayStr()) return { txt: "今天", cls: "today" };

  if(d === todayStr()) return { txt: "明天", cls: "tmr" };

  return null;

}



function renderBoard(){

  const body = $("pbBody");

  if(!body) return;

  /* ★ 2026-11-12：日历开着时绝不重建整张表（详见上方「刷新别把日期选项刷没」）。
     焦点还在这个输入框上 → 只记一次「待补渲染」，本次直接返回；数据仍由 pullProg
     拉回来并写进 PROG，等输入框失焦 / 点刷新时会先落盘再补渲染。 */
  if(pbDateEdit){
    if(!pbDateEdit.isConnected || document.activeElement !== pbDateEdit || Date.now() - pbDateEditAt >= 90000){
      flushReadyCommit(pbDateEdit, true);      // 焦点已丢 / 超时：先保住刚选的日期
      pbDateEdit = null; pbDateEditAt = 0; pbRenderPending = false;
    } else {
      pbRenderPending = true; return;
    }
  }

  /* 10 秒自动刷新会重建整张表：正在编辑的「预约货好时间」输入框要保住

     （守卫失效时的兜底：把值填回重建后的输入框）。 */

  const act = document.activeElement;

  const keep = (act && body.contains(act) && act.classList && act.classList.contains("pbrt"))

    ? { rk: act.getAttribute("data-rk"), ck: act.getAttribute("data-ck"), val: act.value } : null;

  const all = boardRecords();



  /* 发布人筛选：没手动切过就按默认规则（发过计划的人只看自己发的） */

  if(!pbPFTouched) pbPFilter = pbDefaultFilter(pbMe(), all);

  const pfNames = (function(){

    const ns = [];

    all.forEach(function(r){ const p = SLB.planNameOf(r) || ""; if(p && ns.indexOf(p) < 0) ns.push(p); });

    const me = pbMe();

    if(me && PB_PLAN_DELIVERY.indexOf(me) >= 0 && ns.indexOf(me) < 0) ns.unshift(me);

    return ns;

  })();

  const pfRecs = pbPFilter ? all.filter(function(r){ return (SLB.planNameOf(r) || "") === pbPFilter; }) : all;

  /* ★ 2026-12-15：退货单排到最后（与大屏同一逻辑：发货在前、退货统一沉底） */

  const _isRetRec=function(r){ return !!(SLB && SLB.isRetRec && SLB.isRetRec(r)); };

  const pfRecsSorted = pfRecs.filter(function(r){ return !_isRetRec(r); })
                          .concat(pfRecs.filter(function(r){ return _isRetRec(r); }));

  (function(){   /* 下拉只在选项变化时重建：10 秒自动刷新不打断点选 */

    const sel = $("pbPFilter"); if(!sel) return;

    const sig = pfNames.join("\u0001") + "\u0002" + pbPFilter + "\u0002" + pbMe();

    if(sig !== pbPFSig){

      pbPFSig = sig;

      const cnt = function(n){ return all.filter(function(r){ return (SLB.planNameOf(r) || "") === n; }).length; };

      sel.innerHTML = '<option value="">全部（' + all.length + ' 单）</option>' +

        pfNames.map(function(n){ return '<option value="' + SLB.esc(n) + '">' + SLB.esc(n) + '（' + cnt(n) + ' 单）</option>'; }).join("");

    }

    if(sel.value !== pbPFilter) sel.value = pbPFilter;

  })();

  const terms = qTerms(progQuery);

  const qx = $("pbSearchX");

  if(qx) qx.classList.toggle("on", !!String(progQuery || "").length);

  const hitEl = $("pbHit");

  const setHit = function(txt){

    if(!hitEl) return;

    hitEl.textContent = txt || "";

    hitEl.classList.toggle("on", !!txt);

  };

  if(!all.length){

    body.innerHTML = '<div class="pb-empty">今天和明天还没有已发布的发货单。<br>' +

      '先在下面「发布记录」里发布，现场就能扫码更新进度了。</div>';

    $("pbSum").textContent = ""; setHit("");

    return;

  }

  let doneAll = 0, totAll = 0, carAll = 0, doneRecs = 0, shownRecs = 0, matched = 0;

  const html = pfRecsSorted.map(function(rec){

    const codeMap = custCodeMap(rec);

    const hayRec = recHay(rec);

    // 单号 / 计划员 / 日期命中 → 这张单整个都摆出来（找"FH…-3655"就是要看它的全貌）

    const recAll = terms.length > 0 && terms.every(function(q){ return fuzzyAny(hayRec, q); });

    const gs = SLB.custGroups(rec).filter(function(g){

      if(!terms.length || recAll) return true;

      const hay = groupHay(rec, g, codeMap);

      return terms.every(function(q){ return fuzzyAny(hay, q); });

    });

    if(!gs.length) return "";

    shownRecs++; matched += gs.length;

    let d = 0, ca = 0;

    const rows = gs.map(function(g){

      const c = SLB.progOf(rec, g.key, PROG);

      if(c.s >= 3) d++;

      if(c.car) ca++;

      const rk = SLB.recKeyOf(rec);

      const cancelled = (c.cx || 0) ? true : false;

      const carHtml = cancelled ? '<span class="carx">已取消</span>'

        : (c.car ? '<span class="car on">✓ 已到</span>' : '<span class="car off">未到</span>');

      const btn = cancelled

        ? '<button type="button" class="pbcx undo" data-cx="undo" data-rk="' + SLB.esc(rk) + '" data-ck="' + SLB.esc(g.key) + '">撤销</button>'

        : '<button type="button" class="pbcx" data-cx="cancel" data-rk="' + SLB.esc(rk) + '" data-ck="' + SLB.esc(g.key) + '" data-cust="' + SLB.esc(g.customer) + '">车辆取消</button>';

      return "<tr><td>" + SLB.esc(g.customer) + "</td>" +

        "<td>" + SLB.esc(g.logistics || "/") + "</td>" +

        '<td class="n">' + (g.ton ? g.ton.toFixed(1) : "/") + "</td>" +

        '<td class="rdy-col">' + readyCellHtml(c, rk, g.key, g.customer) + "</td>" +

        "<td>" + SLB.progPill(c.s, c.car) + "</td>" +

        '<td class="car-col">' + carHtml + btn + "</td>" +

        '<td class="t">' + (c.u ? SLB.fmtHM(c.u) : "") + "</td></tr>";

    }).join("");

    const st = { total: gs.length, done: d, car: ca };

    doneAll += d; totAll += gs.length; carAll += ca;

    const full = st.total > 0 && st.done === st.total;

    if(full) doneRecs++;

    const dl = dayLabel(rec);

    return '<section class="pbone' + (full ? " full" : "") + (_isRetRec(rec) ? " is-ret" : "") + '">' +

      '<div class="ph"><div><b>' + SLB.esc(String(rec.no || "（无单号）")) + "</b>" +

        (dl ? ' <span class="daytag ' + dl.cls + '">' + dl.txt + "</span>" : "") +

        (SLB.planNameOf(rec) ? ' <span class="pl">' + SLB.esc(SLB.planNameOf(rec)) + "</span>" : "") +

        /* ★ 2026-12-15：退货红章（与大屏同一口径） */
        (_isRetRec(rec) ? ' <span class="ret-tag">退货</span>' : "") +

        '<div class="m">发货日期 ' + SLB.esc(SLB.pad(recShipDate(rec))) + " ｜ " + gs.length +

        " 个客户 ｜ 发布 " + SLB.esc(rec.publishedAt || "-") + "</div></div>" +

        '<div class="rt"><span class="pbstat' + (full ? " ok" : "") + '">已完成 ' + st.done + "/" + st.total +

        " ｜ 车已到 " + st.car + "/" + st.total + "</span></div></div>" +

      '<table class="pbt2"><thead><tr><th>客户</th><th>物流</th><th>吨位</th><th>是否货好 / 预约货好时间</th><th>发货进度</th><th>车辆</th><th>最后更新</th></tr></thead><tbody>' +

      rows + "</tbody></table></section>";

  }).filter(Boolean).join("");

  if(!html){

    body.innerHTML = '<div class="pb-empty">' +

      (pbPFilter && !String(progQuery || "").trim()

        ? '「' + SLB.esc(pbPFilter) + '」发的计划里，今天 / 明天没有要发的单。<br>点上面「只看」切回 <b>全部</b>，也能看别人发的。'

        : '今天和明天的发货单里，没有匹配「' + SLB.esc(String(progQuery).trim()) + '」的客户。<br>换个关键词试试，或者点搜索框右边的 ✕ 清空。') +

      '</div>';

    $("pbSum").textContent = ""; setHit("");

    return;

  }

  body.innerHTML = '<p class="pb-legend">是否货好：点「标记货好」直接置成货好；填「预约」时间后，' +

    '<b>时间一到系统自动变成「货已好」</b>（不用人点，晚上没人开页面也一样）　｜　' +

    '工序：货待确认 → 货好 → 装货中 → 已完成　｜　车辆：未到 / 已到 / 取消　｜　' +

    '<b>只显示今天和明天的发货单</b>；右上角搜索框可在这些单里按客户 / 型号 / 单号 / 物流 / 代码模糊找</p>' + html;

  $("pbSum").textContent = shownRecs + " 张单 ｜ 客户 " + totAll + " 个（已完成 " + doneAll + "，车已到 " + carAll + "）" +

    (doneRecs ? " ｜ " + doneRecs + " 张已全完成" : "") +

    (pbPFilter ? " ｜ 只看 " + pbPFilter + " 发的" : "");

  setHit(terms.length ? ("匹配 " + shownRecs + " 张单 · " + matched + " 个客户") : "");

  if(keep){

    const el = Array.prototype.filter.call(body.querySelectorAll("input.pbrt"), function(x){

      return x.getAttribute("data-rk") === keep.rk && x.getAttribute("data-ck") === keep.ck;

    })[0];

    if(el){ el.value = keep.val; el.focus(); scheduleReadyCommit(el); }   // ★ 重建恢复也补存：change 被吞时靠这里落盘

  }

}



// 不再给每张单单独出码（2026-09-16 用户要求）：全厂只有两张通用码 ——

// 「内部人员码」（要登录，推四道工序）和「司机签到码」（只勾车已到）。

// 两处入口调的都是 scan-lib 里同一个弹层，所以永远不会有第三个地址。

function showCodes(){

  if(!SLB){ toast("进度模块没加载出来，请按 Ctrl+F5 刷新页面"); return; }

  SLB.openCodesModal();

}



function openBoard(){

  const m = $("progBoard");

  if(!m) return;

  m.style.display = "flex";

  pbDateEdit = null; pbRenderPending = false;   // 重新打开：旧弹层的编辑态作废

  pbPFTouched = false;   // 重新打开弹窗 → 回到默认（只看自己）

  progOpen = true;

  renderBoard();

  $("pbSync").textContent = "正在拉取现场进度…";

  pullProg().then(function(ok){

    $("pbSync").textContent = ok ? ("已同步 · " + new Date().toLocaleTimeString("zh-CN"))

                                 : "⚠ 暂时连不上云端，显示的是上次数据";

  });

  /* ★ 2026-11-10：打开看板立刻强制校对一次云端发布记录，别人刚发的发货马上出现 */
  reconcileSafe(false, true).then(function(){ if(progOpen){ try{ renderBoard(); }catch(e){} } }).catch(function(){});

  clearInterval(progTimer);

  /* 2026-11-10：10s → 5s；进度 + 计划戳一起探，新增发货 5 秒内自动出现 */
  /* ★★★ 省流量（2026-12-10）：pullProg 要查进度戳、planProbe 要查计划戳 ——
     两个不同的键，但同一轮里背靠背发两个请求（各约 1.3KB 出站）。
     现在先一次性批量查两个戳（1 个请求），两边共用同一份结果 → 请求数减半。 */
  progTimer = setInterval(function(){
    if(progOpen && !document.hidden){
      let batch = null;
      try{ if(CloudSync.pullStamps) batch = CloudSync.pullStamps([SLB.KEY_PROG, LS_REC]); }catch(e){}
      pullProg(batch);
      planProbe(batch);
    }
  }, 30000);   // 2026-12-10：10s->20s->30s（省流量：与 reconcile 周期对齐，共用同一份戳缓存；看板实时性由大屏/扫码页承担）

}

function closeBoard(){

  const m = $("progBoard");

  flushReadyCommit(null, true);     // 关之前把还没落盘的日期存下来
  if(m) m.style.display = "none";

  pbDateEdit = null; pbRenderPending = false;

  progOpen = false;

  clearInterval(progTimer); progTimer = 0;

}



function bootProg(){

  if(!SLB){ console.warn("scan-lib.js 未加载，发货进度不可用"); return; }

  try{ if(window.CloudSync && CloudSync.guard) CloudSync.guard(SLB.KEY_PROG, SLB.guardFn); }catch(e){}

  const b = $("progBoardBtn"); if(b) b.onclick = openBoard;

  /* ★ 2026-11-10：同一台电脑另一个标签/窗口发布或同步了发货计划，
     storage 事件毫秒级通知，看板立刻跟上，不用等下一轮轮询。 */
  window.addEventListener("storage", function(e){
    if(!e || (e.key !== "shipping_plans_v1" && e.key !== "shipping_progress_v1")) return;
    try{ if(typeof progOpen !== "undefined" && progOpen){ pullProg(); planProbe(); } }catch(err){}
  });

  const cb = $("codesBtn"); if(cb) cb.onclick = showCodes;

  const c = $("pbClose"); if(c) c.onclick = closeBoard;

  const r = $("pbRefresh");

  if(r) r.onclick = function(){

    flushReadyCommit(null, true);   // ★ 点刷新前先把刚选好的日期立即落盘

    $("pbSync").textContent = "正在刷新…";

    pullProg().then(function(){ $("pbSync").textContent = "已同步 · " + new Date().toLocaleTimeString("zh-CN"); });

  };

  const m = $("progBoard");

  if(m) m.addEventListener("click", function(e){ if(e.target === m) closeBoard(); });

  /* 顶部模糊搜索：边打边筛。加 120ms 防抖 —— 每敲一个字就重建整张表，

     输入法组字时会一顿一顿的（尤其手机上）。 */

  const qin = $("pbSearch"), qclr = $("pbSearchX");

  let qTimer = 0;

  if(qin){

    qin.addEventListener("input", function(){

      clearTimeout(qTimer);

      qTimer = setTimeout(function(){ progQuery = qin.value || ""; renderBoard(); }, 120);

    });

    // 在搜索框里按 Esc = 清空搜索，不要把整个看板关掉（stopPropagation 拦住外层监听）

    qin.addEventListener("keydown", function(e){

      if(e.key !== "Escape") return;

      e.stopPropagation();

      if(qin.value){ qin.value = ""; progQuery = ""; renderBoard(); }

      else closeBoard();

    });

  }

  if(qclr) qclr.onclick = function(){

    if(qin) qin.value = "";

    progQuery = "";

    renderBoard();

    if(qin) qin.focus();

  };

  /* 发布人筛选下拉 */

  const pfSel = $("pbPFilter");

  if(pfSel) pfSel.addEventListener("change", function(){

    pbPFilter = pfSel.value || "";

    pbPFTouched = true;

    renderBoard();

  });



  // 发货进度看板里的「车辆取消 / 撤销」：点按钮 → 页面自绘确认弹窗 → 确定后写进度并推云端

  const pbBody = $("pbBody");

  /* ★ 2026-11-12：记住「正在选预约日期」的那个输入框。
     原生日历弹层里点日期时焦点可能瞬间离开又回来（relatedTarget=null），
     所以 focusout 不马上解除，等一拍看焦点是不是还在这个 input 上。 */
  if (pbBody) pbBody.addEventListener("focusin", function(e){ pbEnterDateEdit(e.target); }, true);
  if (pbBody) pbBody.addEventListener("focusout", function(e){
    const inp = e.target;
    if(!pbIsReadyInput(inp)) return;
    setTimeout(function(){
      if(inp.isConnected && document.activeElement === inp) return;
      pbLeaveDateEdit(inp);
    }, 0);
  }, true);

  if (pbBody) pbBody.addEventListener("click", function(e){

    const el = e.target;

    if (!el || !el.closest) return;

    const btn = el.closest("button.pbcx");

    // 「是否货好」：标记货好 / 撤销货好

    const rdy = el.closest("button.pbrdy");

    // 「预约货好时间」：清空

    const clr = el.closest("button.pbclr");

    if (rdy){

      const rk = rdy.getAttribute("data-rk"), ck = rdy.getAttribute("data-ck");

      const cust = rdy.getAttribute("data-cust") || "该客户";

      if (!SLB) return;

      if (rdy.getAttribute("data-rdy") === "1"){

        const r = SLB.applyReady(PROG, rk, ck, true, "");

        pushProg();

        toast(r && r.changed ? "已标记【" + cust + "】货已好" : "【" + cust + "】已经是货好了");

      } else {

        SLB.uiConfirm("把【" + cust + "】退回「货待确认」？\n\n同时会清掉预约货好时间 —— 不清的话时间已经过了，会立刻又自动变成「货已好」。", function(){

          const r = SLB.applyReady(PROG, rk, ck, false, "");

          if (!r || !r.changed){ toast(r && r.why ? "不能退回：" + r.why : "不用退回"); return; }

          pushProg();

          toast("已把【" + cust + "】退回货待确认");

        }, { title: "撤销货好" });

      }

      return;

    }

    if (clr){

      if (!SLB) return;

      const rk = clr.getAttribute("data-rk"), ck = clr.getAttribute("data-ck");

      const cust = clr.getAttribute("data-cust") || "该客户";

      SLB.applyReadyAt(PROG, rk, ck, 0, "");

      pushProg();

      toast("已清空【" + cust + "】的预约货好时间");

      return;

    }

    if (!btn) return;

    const rk = btn.getAttribute("data-rk"), ck = btn.getAttribute("data-ck"), mode = btn.getAttribute("data-cx");

    if (mode === "cancel"){

      const cust = btn.getAttribute("data-cust") || "该客户";

      if (!SLB || !SLB.uiConfirm){ toast("进度模块没加载，请按 Ctrl+F5 刷新"); return; }

      SLB.uiConfirm("确定取消【" + cust + "】的车辆吗？\n\n取消后，内部大屏该客户「车辆」栏会显示红字「取消」。", function(){

        SLB.applyCarCancel(PROG, rk, ck, "");

        pushProg();

        toast("已取消【" + cust + "】的车辆，内部大屏将显示红字「取消」");

      }, { title: "车辆取消" });

    } else {

      if (!SLB) return;

      SLB.applyCarUncancel(PROG, rk, ck, "");

      pushProg();

      toast("已撤销车辆取消");

    }

  });

  // 「预约货好时间」输入框：选完/改完立刻存下来并推云端（change + input 双保险）。

  // 留空 = 清掉预约。填的时间已经过了就直接算货已好（不留"半截状态"）。

  if (pbBody) pbBody.addEventListener("change", function(e){

    const inp = e.target;

    if (!inp || !inp.classList || !inp.classList.contains("pbrt")) return;

    clearTimeout(pbrtTimer);

    commitReadyTime(inp);

  });

  // ★ input：不等失焦。datetime-local 的 change 要等失焦才触发 —— 选完直接按 F5、
  //   或看板自动重建把 change 吞掉，预约就只显示不落盘（一刷新就没了）。
  //   现在值一选完整，1.2 秒后自动落盘。

  if (pbBody) pbBody.addEventListener("input", function(e){

    const inp = e.target;

    if (!inp || !inp.classList || !inp.classList.contains("pbrt")) return;

    pbEnterDateEdit(inp);   // 有些浏览器点日历图标不一定先触发 focusin
    scheduleReadyCommit(inp);

  });

  document.addEventListener("keydown", function(e){ if(e.key === "Escape" && progOpen) closeBoard(); });

  pullProg();

  setInterval(function(){ if(!document.hidden && !progOpen) pullProg(); }, 60000);

  document.addEventListener("visibilitychange", function(){ if(!document.hidden && !progOpen) pullProg(); });

}

// ★ 必须在 DOM 就绪后再初始化：看板的 DOM 排在脚本后面，直接调用的话

//   bootProg 里的 $("pbClose")/$("progBoard") 还是 null，关闭按钮会点不动。

if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootProg);

else bootProg();

if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", updateOpStatus);

else updateOpStatus();

// 线上版本自检：版本变了自动重载，别让编辑器跑旧代码（2026-10-15）
(function(){ if (window.ScanLib && window.ScanLib.verWatch) window.ScanLib.verWatch({ field: "ship", pageVer: APP_VER }); })();