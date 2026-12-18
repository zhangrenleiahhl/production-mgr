/* test_downloadwarm_20261217.js —— viewer 下载提速专项
 * ①xlsx script src 带 ?v=&h= 破缓存  ②首屏完成后后台预热（load 事件/readyState）
 * ③点击下载当帧给「正在生成…」反馈  ④finally 恢复按钮（含早退/异常）
 * ⑤VIEWER_VER / ver.json.viewer 一致且已 bump
 * 跑法：node test_downloadwarm_20261217.js */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = __dirname;
const MIRROR = "D:/桌面/生产管理客户端";
const html = fs.readFileSync(path.join(MIRROR, "viewer.html"), "utf8");
const ver = JSON.parse(fs.readFileSync(path.join(MIRROR, "ver.json"), "utf8"));
const NEW = "20261217a";
const libHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(MIRROR, "xlsx.full.min.js"))).digest("hex").slice(0, 8);

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log("  PASS " + m); } else { fail++; console.log("  FAIL " + m); } }

// ① 版本号 + 真实 hash
const m = html.match(/s\.src\s*=\s*"xlsx\.full\.min\.js\?v=([0-9a-zA-Z]+)&h=([0-9a-f]{8})"/);
ok(!!m, "xlsx script src 带 ?v=&h=");
ok(m && m[1] === NEW, "xlsx 版本号 = " + NEW + "（实际 " + (m ? m[1] : "无") + "）");
ok(m && m[2] === libHash, "xlsx h = 真实 sha256[:8]（" + libHash + "）");

// ② 预热
ok(/function warmXLSX\(\)/.test(html), "存在 warmXLSX() 后台预热函数");
ok(/requestIdleCallback\(go,\s*\{timeout:\s*\d+\}\)/.test(html), "预热走 requestIdleCallback（不阻塞首屏）");
ok(/else setTimeout\(go,\s*2500\)/.test(html), "无 requestIdleCallback 时 setTimeout 兜底");
ok(/window\.addEventListener\("load",\s*warmXLSX/.test(html) || /document\.readyState === "complete"\) warmXLSX\(\)/.test(html), "首屏完成后才启动预热");

// ③④ 按钮反馈 + finally 恢复
const bd = html.match(/async function batchDownload\(fmt\)\{([\s\S]*?)\n\}/);
ok(!!bd, "找到 batchDownload 函数体");
const body = bd ? bd[1] : "";
ok(/setBusy\(true\)/.test(body) && /正在生成 Excel/.test(body) && /正在生成 CSV/.test(body), "点击当帧设置「正在生成…」忙态");
ok(/btn\.disabled\s*=\s*!!on/.test(body), "忙态禁用按钮（防连点）");
ok(/finally\s*\{[\s\S]*?setBusy\(false\)/.test(body), "finally 恢复按钮（成功/失败/早退都恢复）");

// ⑤ 版本联动
const vm = html.match(/var VIEWER_VER\s*=\s*"([0-9a-zA-Z]+)"/);
ok(vm && vm[1] === NEW, "VIEWER_VER = " + NEW);
ok(ver.viewer === NEW, "ver.json.viewer = " + NEW);
ok(ver.cs === "20261217a", "ver.json.cs 保持 20261217a（未误改）");
ok(ver.ship === "20261215h" && ver.sl === "20261216c", "其它版本字段未被误改");

// ⑥ 真浏览器语义：点 Excel 时按钮先变忙态，再下载
(async function () {
  const vc = new VirtualConsole();
  const errors = [];
  vc.on("jsdomError", e => errors.push(e.message));
  const dom = new JSDOM(html, {
    url: "https://example.com/viewer.html", runScripts: "dangerously",
    pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.CloudSync = { init(){}, ready(){return true;}, setStatus(){}, bindStatus(){}, guard(){},
        pull(){return Promise.resolve(null);}, pullResult(){return Promise.resolve({ok:false,value:null});}, push(){return Promise.resolve(true);} };
      w.eval(fs.readFileSync(path.join(MIRROR, "scan-lib.js"), "utf8"));
      w.alert = () => {};
      w.URL.createObjectURL = () => "blob:x";
      w.localStorage.setItem("shipping_plans_v1", JSON.stringify([{ id: 1, no: "F-001", rows: [{ qty: "1" }] }]));
    },
  });
  const w = dom.window;
  await new Promise(r => setTimeout(r, 200));
  // 拦下载库：模拟「组件还没下完」——挂一个永不到Promise，看按钮是否立刻忙
  w.eval('window.__ensureHold = true; window.ensureXLSX = function(){ return new Promise(function(){ window.__held = true; }); };');
  const before = w.eval('document.getElementById("batchExcel").textContent');
  w.eval('document.querySelector(".rec-sel").checked = true; document.getElementById("batchExcel").click(); void 0;');
  const during = w.eval('document.getElementById("batchExcel").textContent');
  const disabled = w.eval('document.getElementById("batchExcel").disabled');
  ok(during.indexOf("正在生成") >= 0, "点击后按钮立刻变「正在生成…」（实际：" + during + "）");
  ok(disabled === true, "忙态按钮被禁用（防连点）");
  ok(before.indexOf("下载所选单") >= 0, "初始按钮文字正常：" + before);
  ok(errors.length === 0, "运行期无 jsdomError");

  console.log("\n" + (fail ? "❌ " : "✅ ") + "通过 " + pass + "，失败 " + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL " + e.message); process.exit(1); });
