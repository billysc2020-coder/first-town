"use strict";
const $ = (id) => document.getElementById(id);
const SCOPE = "https://www.googleapis.com/auth/drive";
const LS = "photoDrive.settings.v1";
const FOLDER_MIME = "application/vnd.google-apps.folder";

const defaults = Object.assign({ CLIENT_ID: "" }, window.APP_CONFIG || {});
let settings = Object.assign({ clientId: defaults.CLIENT_ID, folderId: "", folderName: "", auto: true },
  JSON.parse(localStorage.getItem(LS) || "{}"));
let token = null, tokenExp = 0, tokenClient = null;
let queue = [];      // {file, ui, state: wait|run|done|fail}
let running = false;

const saveSettings = () => localStorage.setItem(LS, JSON.stringify(settings));
function setStatus(t, cls = "") { const e = $("statusText"); e.textContent = t; e.className = cls; }
function ready() { return !!(settings.clientId && settings.folderId); }
function refreshInfo() {
  $("folderInfo").textContent = settings.folderId ? "保存先: " + (settings.folderName || settings.folderId) : "保存先フォルダ未設定（⚙から選択）";
  if (!ready()) setStatus("⚙から クライアントID と 保存先フォルダ を設定してください", "err");
  else if (!running && !queue.length) setStatus("「写真を選ぶ」を押してください");
}

/* ---------- Auth ---------- */
function initAuth() {
  if (tokenClient || !window.google || !google.accounts || !settings.clientId) return;
  tokenClient = google.accounts.oauth2.initTokenClient({ client_id: settings.clientId, scope: SCOPE, callback: () => {} });
}
window.__gsiLoaded = () => { initAuth(); refreshInfo(); };

function getToken(interactive) {
  return new Promise((resolve, reject) => {
    if (token && Date.now() < tokenExp - 30000) return resolve(token);
    initAuth();
    if (!tokenClient) return reject(new Error("Googleログインを初期化できません"));
    tokenClient.callback = (r) => {
      if (r.error) return reject(new Error(r.error_description || r.error));
      token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
      localStorage.setItem(LS + ".signedIn", "1");
      resolve(token);
    };
    tokenClient.error_callback = (e) => reject(new Error(e.type || "認証が中断されました"));
    tokenClient.requestAccessToken({ prompt: interactive && !localStorage.getItem(LS + ".signedIn") ? "consent" : "" });
  });
}

/* ---------- Upload (resumable, with progress) ---------- */
async function startSession(file, tk) {
  const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,webViewLink", {
    method: "POST",
    headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": file.type || "application/octet-stream", "X-Upload-Content-Length": String(file.size) },
    body: JSON.stringify({ name: file.name, parents: [settings.folderId] }) });
  if (!r.ok) {
    let m = r.status + ""; try { m = (await r.json()).error.message; } catch (_) {}
    if (r.status === 401) token = null;
    throw new Error(r.status === 404 ? "フォルダが見つかりません/権限がありません" : m);
  }
  return r.headers.get("Location");
}
function putFile(url, file, onProg) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProg(e.loaded / e.total);
    x.onload = () => (x.status >= 200 && x.status < 300) ? resolve(JSON.parse(x.responseText || "{}")) : reject(new Error("アップロード失敗 (" + x.status + ")"));
    x.onerror = () => reject(new Error("通信エラー"));
    x.send(file);
  });
}

function mkItem(file) {
  const div = document.createElement("div"); div.className = "item";
  const img = document.createElement("img"); img.className = "th"; img.loading = "lazy";
  img.src = URL.createObjectURL(file); img.onerror = () => { img.removeAttribute("src"); };
  const n = document.createElement("div"); n.className = "n";
  const nm = document.createElement("div"); nm.className = "nm"; nm.textContent = file.name;
  const st = document.createElement("div"); st.className = "st"; st.textContent = "待機中";
  n.append(nm, st); div.append(img, n); $("list").append(div);
  return { div, st };
}
function updateBar() {
  const total = queue.length, done = queue.filter((q) => q.state === "done").length, fail = queue.filter((q) => q.state === "fail").length;
  $("bar").hidden = !total; $("barIn").style.width = (total ? (done + fail) / total * 100 : 0) + "%";
  $("btnRetry").hidden = !fail || running;
  return { total, done, fail };
}

async function runQueue() {
  if (running) return;
  running = true;
  try { await getToken(true); }
  catch (e) { running = false; setStatus("ログイン失敗: " + e.message, "err"); return; }
  for (const q of queue) {
    if (q.state !== "wait") continue;
    q.state = "run"; q.ui.div.className = "item";
    const { total, done } = updateBar();
    setStatus(`保存中… ${done + 1} / ${total}`);
    try {
      const tk = await getToken(false);
      q.ui.st.textContent = "準備中…";
      const loc = await startSession(q.file, tk);
      const f = await putFile(loc, q.file, (p) => (q.ui.st.textContent = "アップロード " + Math.round(p * 100) + "%"));
      q.state = "done"; q.ui.div.className = "item done"; q.ui.st.textContent = "✔ 保存済み";
      if (f.webViewLink) { const a = document.createElement("a"); a.href = f.webViewLink; a.target = "_blank"; a.textContent = "開く"; q.ui.div.append(a); }
    } catch (e) {
      q.state = "fail"; q.ui.div.className = "item fail"; q.ui.st.textContent = "✖ " + e.message;
    }
    updateBar();
  }
  running = false;
  const { total, done, fail } = updateBar();
  setStatus(fail ? `${done} / ${total} 枚保存、${fail} 枚失敗` : `${total} 枚すべて保存しました`, fail ? "err" : "ok");
  if (!fail && navigator.vibrate) navigator.vibrate(80);
}

function addFiles(files) {
  for (const f of files) queue.push({ file: f, ui: mkItem(f), state: "wait" });
  updateBar();
  if (settings.auto) runQueue(); else setStatus(`${queue.length} 枚を選択中`);
}

/* ---------- Folder picker (Drive API) ---------- */
let pending = { id: "", name: "" };
let nav = [];
function showPending() { $("pickName").textContent = pending.id ? pending.name : "フォルダを選択…"; }
async function driveGet(q) {
  const tk = await getToken(true);
  let out = [], pt = "";
  do {
    const url = "https://www.googleapis.com/drive/v3/files?pageSize=200&orderBy=name&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=nextPageToken,files(id,name)&q="
      + encodeURIComponent(q) + (pt ? "&pageToken=" + pt : "");
    const r = await fetch(url, { headers: { Authorization: "Bearer " + tk } });
    if (!r.ok) { let m = r.status + ""; try { m = (await r.json()).error.message; } catch (_) {} throw new Error(m); }
    const j = await r.json(); out = out.concat(j.files || []); pt = j.nextPageToken || "";
  } while (pt);
  return out;
}
async function renderPicker() {
  const cur = nav[nav.length - 1];
  $("pickMsg").textContent = "";
  const cr = $("crumbs"); cr.textContent = "";
  nav.forEach((n, i) => {
    if (i) cr.append(" ＞ ");
    if (i < nav.length - 1) { const a = document.createElement("a"); a.href = "#"; a.textContent = n.name;
      a.onclick = (e) => { e.preventDefault(); nav = nav.slice(0, i + 1); renderPicker(); }; cr.append(a); }
    else cr.append(n.name);
  });
  $("btnPickOk").disabled = $("btnNewFolder").disabled = cur.id === "virtual" || cur.id === "shared";
  const list = $("folderList"); list.textContent = "読み込み中…";
  try {
    let items;
    if (cur.id === "virtual") items = [{ id: "root", name: "マイドライブ", icon: "🗂" }, { id: "shared", name: "共有アイテム", icon: "👥" }];
    else if (cur.id === "shared") items = await driveGet(`sharedWithMe and mimeType='${FOLDER_MIME}' and trashed=false`);
    else items = await driveGet(`'${cur.id}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`);
    list.textContent = "";
    if (!items.length) { const d = document.createElement("div"); d.className = "empty"; d.textContent = "サブフォルダはありません"; list.append(d); }
    items.forEach((f) => {
      const b = document.createElement("button"); b.type = "button"; b.textContent = (f.icon || "📁") + " " + f.name;
      b.onclick = () => { nav.push({ id: f.id, name: f.name }); renderPicker(); };
      list.append(b);
    });
  } catch (e) { list.textContent = ""; $("pickMsg").textContent = "読み込み失敗: " + e.message; }
}
$("btnPick").onclick = async () => {
  const cid = $("inClient").value.trim();
  if (!cid) return alert("先にクライアントIDを入力してください");
  if (cid !== settings.clientId) { settings.clientId = cid; tokenClient = null; token = null; saveSettings(); }
  initAuth();
  try { await getToken(true); } catch (e) { return alert("Googleログイン失敗: " + e.message); }
  nav = [{ id: "virtual", name: "場所" }];
  $("dlgPick").showModal(); renderPicker();
};
$("btnPickCancel").onclick = () => $("dlgPick").close();
$("btnPickOk").onclick = () => {
  pending = { id: nav[nav.length - 1].id, name: nav.slice(1).map((n) => n.name).join(" / ") };
  showPending(); $("dlgPick").close();
};
$("btnNewFolder").onclick = async () => {
  const name = prompt("新しいフォルダ名"); if (!name) return;
  try {
    const tk = await getToken(true);
    const r = await fetch("https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name", {
      method: "POST", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [nav[nav.length - 1].id] }) });
    if (!r.ok) throw new Error((await r.json()).error.message);
    const f = await r.json(); nav.push({ id: f.id, name: f.name }); renderPicker();
  } catch (e) { $("pickMsg").textContent = "作成失敗: " + e.message; }
};

/* ---------- Events ---------- */
$("btnChoose").addEventListener("click", (e) => { if (!ready()) { e.preventDefault(); $("btnSettings").click(); } });
$("fileInput").onchange = (e) => { const fs = [...e.target.files]; e.target.value = ""; if (fs.length) addFiles(fs); };
$("btnRetry").onclick = () => { queue.forEach((q) => { if (q.state === "fail") { q.state = "wait"; q.ui.st.textContent = "待機中"; q.ui.div.className = "item"; } }); runQueue(); };
$("btnSettings").onclick = () => {
  $("inClient").value = settings.clientId; $("inAuto").checked = settings.auto;
  pending = { id: settings.folderId, name: settings.folderName || settings.folderId }; showPending();
  $("dlg").showModal();
};
$("btnCancel").onclick = () => $("dlg").close();
$("settingsForm").onsubmit = () => {
  const c = $("inClient").value.trim();
  if (c !== settings.clientId) { tokenClient = null; token = null; }
  settings.clientId = c; settings.auto = $("inAuto").checked;
  if (pending.id) { settings.folderId = pending.id; settings.folderName = pending.name; }
  saveSettings(); initAuth(); refreshInfo();
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
initAuth(); refreshInfo();
