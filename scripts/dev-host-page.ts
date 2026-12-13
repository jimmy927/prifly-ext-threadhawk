/**
 * The outer page of the dev host: it acts as prifly's window. Every control has
 * a stable id, so a browser driver can find it: #frame (the iframe), #composer
 * (the message box that receives quotes), #dark, #narrow, #switch-away,
 * #switch-back, #stop, #start, #restart, #bad-token, #good-token, #dead-port,
 * #live-port, #session, #tool, #args, #run, #result, #confirms (each card has
 * .confirm-yes and .confirm-no), #views, #chip, #chip-click, #log.
 */

export const OUTER = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Threadhawk dev host</title>
<style>
  body{margin:0;font:13px system-ui;display:flex;flex-direction:column;height:100vh;background:#e8e8ee;color:#111}
  body.dark{background:#17171c;color:#ececf1}
  #bar{padding:6px 10px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;border-bottom:1px solid #aaa;background:#d6d6de}
  body.dark #bar{background:#26262e;border-color:#444}
  button,select,input,textarea{font:inherit}
  #main{flex:1;display:flex;min-height:0}
  #left{flex:1;display:flex;flex-direction:column;min-width:0}
  #stage{flex:1;display:flex;justify-content:flex-start;min-height:0;background:#fff}
  body.dark #stage{background:#17171c}
  #frame{border:0;width:100%;height:100%}
  #stage.narrow #frame{width:420px;border-right:1px solid #888}
  #hidden{display:none;padding:16px;color:#666}
  #side{width:380px;overflow:auto;padding:8px;border-left:1px solid #aaa;background:#ececf2;font-size:12px}
  body.dark #side{background:#1e1e25;border-color:#444}
  #side h4{margin:10px 0 4px}
  #side pre{white-space:pre-wrap;word-break:break-all;margin:0;background:rgba(0,0,0,.06);padding:4px}
  .card{border:1px solid #888;border-radius:6px;padding:6px;margin:4px 0;background:#fff;color:#111}
  #composer{width:100%;box-sizing:border-box;height:46px}
  #status{padding:3px 10px;background:#cfcfd8;border-top:1px solid #aaa}
  body.dark #status{background:#26262e;border-color:#444}
</style></head><body>
<div id="bar" data-mockup-control><b>Mockup control (prifly's side)</b>
  <label>session <input id="session" size="8" value="s1"></label>
  <button id="switch-away">switch away</button><button id="switch-back">switch back</button>
  <button id="stop">stop the extension</button><button id="start">start the extension</button>
  <button id="restart">restart the extension</button>
  <button id="bad-token">wrong token</button><button id="good-token">right token</button>
  <button id="dead-port">dead port</button><button id="live-port">live port</button>
  <label><input id="dark" type="checkbox"> dark</label>
  <label><input id="narrow" type="checkbox"> 420 px</label>
</div>
<div id="main"><div id="left">
  <div id="stage"><iframe id="frame" title="Threadhawk"></iframe><div id="hidden">The view is hidden: its frame is destroyed.</div></div>
  <div id="status"><span id="chip">chip: none</span> <button id="chip-click">click the chip</button></div>
</div>
<div id="side">
  <h4>Message box (quotes)</h4><textarea id="composer" placeholder="prifly-quote lands here"></textarea>
  <h4>Confirm cards</h4><div id="confirms"></div>
  <h4>Call a tool</h4>
  <select id="tool"></select> <button id="run">run</button>
  <textarea id="args" rows="5" style="width:100%;box-sizing:border-box">{}</textarea>
  <pre id="result"></pre>
  <h4>Shown views</h4><pre id="views"></pre>
  <h4>Log</h4><pre id="log"></pre>
</div></div>
<script>
const $ = (id) => document.getElementById(id);
const frame = $("frame");
let shownSince = null, away = false, lastSrc = "";
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) }).then((r) => r.json());
const session = () => $("session").value.trim() || "s1";
function look() { if (frame.contentWindow) frame.contentWindow.postMessage({ type: "prifly-look", dark: $("dark").checked, tokens: {} }, "*"); }
function mount(since) {
  const dark = $("dark").checked ? "dark" : "light";
  frame.src = "/extension-view/threadhawk/queue/" + encodeURIComponent(session()) + "/index.html?v=" + since + "&session=" + encodeURIComponent(session()) + "&theme=" + dark;
  frame.hidden = false; $("hidden").style.display = "none"; shownSince = since;
}
frame.addEventListener("load", look);
window.addEventListener("message", (e) => {
  if (e.source !== frame.contentWindow) return;
  const d = e.data;
  if (d && d.type === "prifly-quote" && typeof d.text === "string") $("composer").value += (($("composer").value ? " " : "") + d.text);
});
$("dark").onchange = () => { document.body.classList.toggle("dark", $("dark").checked); look(); };
$("narrow").onchange = () => $("stage").classList.toggle("narrow", $("narrow").checked);
$("switch-away").onclick = () => { away = true; frame.removeAttribute("src"); frame.src = "about:blank"; frame.hidden = true; $("hidden").style.display = "block"; shownSince = null; };
$("switch-back").onclick = async () => { away = false; const s = await (await fetch("/__state")).json(); const v = s.views[session()]; if (v) mount(v.since + "-" + Date.now()); };
for (const [id, action] of [["stop","stop"],["start","start"],["restart","restart"],["bad-token","badToken"],["good-token","goodToken"],["dead-port","deadPort"],["live-port","livePort"]]) $(id).onclick = () => post("/__control", { action });
$("chip-click").onclick = async () => { const r = await post("/__chip-click"); $("log").textContent = "chip click: " + JSON.stringify(r) + "\\n" + $("log").textContent; };
$("run").onclick = async () => {
  let args = {}; try { args = JSON.parse($("args").value || "{}"); } catch (e) { $("result").textContent = "bad JSON"; return; }
  $("result").textContent = "…";
  const r = await post("/__tool", { name: $("tool").value, args, session: session() });
  $("result").textContent = r.ok ? r.text : "ERROR: " + r.error;
};
let renderedConfirms = "";
async function refresh() {
  const s = await (await fetch("/__state")).json();
  if ($("tool").options.length === 0) for (const n of s.tools) $("tool").add(new Option(n, n));
  const key = JSON.stringify(s.confirms.map((c) => c.id));
  if (key !== renderedConfirms) {
    renderedConfirms = key; $("confirms").innerHTML = "";
    for (const c of s.confirms) {
      const div = document.createElement("div"); div.className = "card"; div.dataset.id = c.id;
      const t = document.createElement("div"); t.innerHTML = "<b></b><div class=sum></div><pre class=content></pre><pre class=details></pre>";
      t.querySelector("b").textContent = c.spec.title; t.querySelector(".sum").textContent = c.spec.summary;
      t.querySelector(".content").textContent = c.spec.content || ""; t.querySelector(".details").textContent = c.spec.details || "";
      if (c.spec.allow) { const a = document.createElement("div"); a.className = "allow"; a.textContent = "Always allow: " + c.spec.allow.label; t.append(a); }
      const yes = document.createElement("button"); yes.className = "confirm-yes"; yes.textContent = "Confirm";
      const no = document.createElement("button"); no.className = "confirm-no"; no.textContent = "Cancel";
      yes.onclick = () => post("/__confirm", { id: c.id, yes: true }); no.onclick = () => post("/__confirm", { id: c.id, yes: false });
      div.append(t, yes, no); $("confirms").append(div);
    }
  }
  $("views").textContent = JSON.stringify(s.views, null, 1) + "\\nopened: " + JSON.stringify(s.opened) + "\\nstarted: " + JSON.stringify(s.started);
  $("chip").textContent = "chip: " + (s.chip ? s.chip.label + " [" + s.chip.tone + "] " + s.chip.details.join(" / ") : "none");
  $("log").textContent = s.logs.join("\\n");
  const v = s.views[session()];
  // A new showing remakes the frame (unless the view is hidden).
  if (v && !away && (shownSince === null || String(shownSince).split("-")[0] !== String(v.since))) mount(String(v.since));
}
setInterval(refresh, 400); refresh();
</script></body></html>`;
