"use strict";
const $ = id => document.getElementById(id);
const LS = { get:(k,d)=>localStorage.getItem(k)||d, set:(k,v)=>localStorage.setItem(k,v) };
const cfg = () => ({
  clientId: LS.get("clientId", window.APP_CONFIG.CLIENT_ID),
  folderId: LS.get("folderId", window.APP_CONFIG.FOLDER_ID),
});
const SCOPE = "https://www.googleapis.com/auth/drive";

let files = [];          // {file, el, state}
let token = null, tokenExp = 0, tokenClient = null;

const say = (t, cls="") => { const m=$("msg"); m.textContent=t; m.style.color = cls==="ng"?"var(--ng)":cls==="ok"?"var(--ok)":"var(--fg)"; };

// ---- 設定 ----
$("cid").value = cfg().clientId; $("fid").value = cfg().folderId;
if (!cfg().clientId) $("settings").open = true;
$("save").onclick = () => {
  LS.set("clientId", $("cid").value.trim()); LS.set("folderId", $("fid").value.trim());
  tokenClient = null; token = null; say("設定を保存しました","ok");
};

// ---- 写真の選択 ----
function addFiles(list) {
  for (const f of list) {
    const el = document.createElement("div"); el.className="item";
    el.innerHTML = `<img><span class="st">待機</span><button class="rm">×</button><div class="bar"></div>`;
    el.querySelector("img").src = URL.createObjectURL(f);
    const entry = { file:f, el, state:"wait" };
    el.querySelector(".rm").onclick = () => { files = files.filter(x=>x!==entry); el.remove(); refresh(); };
    files.push(entry); $("grid").appendChild(el);
  }
  refresh();
}
function refresh() {
  const n = files.filter(x=>x.state!=="done").length;
  $("send").disabled = n===0;
  $("send").textContent = n ? `${n}枚をアップロード` : "アップロード";
}
$("cam").onchange = e => { addFiles(e.target.files); e.target.value=""; };
$("gal").onchange = e => { addFiles(e.target.files); e.target.value=""; };

// ---- Google 認証 ----
function getToken() {
  return new Promise((resolve, reject) => {
    if (token && Date.now() < tokenExp - 60000) return resolve(token);
    const { clientId } = cfg();
    if (!clientId) return reject(new Error("設定でOAuthクライアントIDを入力してください"));
    if (!window.google?.accounts?.oauth2) return reject(new Error("Google認証の読み込みに失敗しました(通信を確認)"));
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId, scope: SCOPE,
      callback: r => {
        if (r.error) return reject(new Error("ログイン失敗: " + r.error));
        token = r.access_token; tokenExp = Date.now() + r.expires_in*1000; resolve(token);
      },
      error_callback: e => reject(new Error("ログイン中断: " + (e.type||""))),
    });
    tokenClient.requestAccessToken({ prompt: token===null && !LS.get("authed","") ? "consent" : "" });
    LS.set("authed","1");
  });
}

// ---- アップロード(レジューム可能アップロード) ----
async function uploadOne(entry, tk) {
  const { file, el } = entry, { folderId } = cfg();
  const ts = new Date(file.lastModified || Date.now()).toISOString().replace(/[-:T]/g,"").slice(0,14);
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
  const name = `${ts}_${file.name.replace(/\.[^.]+$/,"")}.${ext}`;
  const init = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true", {
    method:"POST",
    headers:{ Authorization:`Bearer ${tk}`, "Content-Type":"application/json; charset=UTF-8",
              "X-Upload-Content-Type": file.type || "image/jpeg", "X-Upload-Content-Length": String(file.size) },
    body: JSON.stringify({ name, parents:[folderId] }),
  });
  if (!init.ok) throw new Error(`開始失敗 ${init.status}: ${(await init.text()).slice(0,120)}`);
  const url = init.headers.get("Location");
  await new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("Content-Type", file.type || "image/jpeg");
    x.upload.onprogress = e => { if (e.lengthComputable) el.querySelector(".bar").style.width = (e.loaded/e.total*100)+"%"; };
    x.onload = () => x.status<300 ? res() : rej(new Error(`送信失敗 ${x.status}`));
    x.onerror = () => rej(new Error("通信エラー"));
    x.send(file);
  });
}

$("send").onclick = async () => {
  $("send").disabled = true;
  let tk;
  try { tk = await getToken(); } catch (e) { say(e.message,"ng"); refresh(); return; }
  let ok=0, ng=0, lastErr="";
  for (const entry of files.filter(x=>x.state!=="done")) {
    const st = entry.el.querySelector(".st"); st.textContent="送信中"; entry.el.classList.remove("err");
    try {
      await uploadOne(entry, tk);
      entry.state="done"; entry.el.classList.add("done"); st.textContent="完了"; entry.el.querySelector(".bar").style.width="100%"; ok++;
    } catch (e) {
      if (e instanceof TypeError) e.message = "通信エラー(" + e.message + ")";
      entry.el.classList.add("err"); st.textContent="失敗"; ng++; lastErr=e.message; say(e.message,"ng");
      if (/401|403/.test(e.message)) token = null;
    }
  }
  say(ng ? `${ok}枚完了 / ${ng}枚失敗: ${lastErr}` : `✅ ${ok}枚をアップロードしました`, ng?"ng":"ok");
  refresh();
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(()=>{});
