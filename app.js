"use strict";
const $ = (id) => document.getElementById(id);
const SCOPE = "https://www.googleapis.com/auth/drive"; // 既存フォルダへ保存するため
const LS = "driveCam.settings.v1";

const defaults = Object.assign({ CLIENT_ID: "", FOLDER: "", PREFIX: "photo" }, window.APP_CONFIG || {});
let settings = Object.assign({ clientId: defaults.CLIENT_ID, folder: defaults.FOLDER, folderId: "", folderName: "", prefix: defaults.PREFIX, auto: true },
  JSON.parse(localStorage.getItem(LS) || "{}"));

let stream = null, facing = "environment";
let token = null, tokenExp = 0, tokenClient = null;

function saveSettings() { localStorage.setItem(LS, JSON.stringify(settings)); }
function folderId() {
  if (settings.folderId) return settings.folderId;
  const s = (settings.folder || "").trim();
  const m = s.match(/folders\/([\w-]+)/) || s.match(/[?&]id=([\w-]+)/);
  return m ? m[1] : (/^[\w-]{10,}$/.test(s) ? s : "");
}
function setStatus(t, cls = "") { const e = $("statusText"); e.textContent = t; e.className = cls; }
function refreshInfo() {
  $("folderInfo").textContent = folderId() ? "保存先フォルダ: " + (settings.folderName || folderId()) : "保存先フォルダ未設定（⚙から選択）";
}

/* ---------- Camera ---------- */
async function startCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  $("camMsg").hidden = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing }, width: { ideal: 4032 }, height: { ideal: 3024 } }, audio: false });
    $("video").srcObject = stream;
    $("btnShutter").disabled = false;
  } catch (e) {
    $("btnShutter").disabled = true;
    $("camMsg").hidden = false;
    $("camMsg").textContent = "カメラを起動できません（" + (e.name || e) + "）。許可を確認するか、左下の 📁 ボタンで標準カメラを使ってください。";
  }
}

function snap() {
  const v = $("video"), c = $("canvas");
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext("2d").drawImage(v, 0, 0);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.92));
}

/* ---------- Auth ---------- */
function initAuth() {
  if (tokenClient || !window.google || !google.accounts || !settings.clientId) return;
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: settings.clientId, scope: SCOPE, callback: () => {} });
}
window.__gsiLoaded = () => { initAuth(); updateReady(); };

function getToken(interactive) {
  return new Promise((resolve, reject) => {
    if (token && Date.now() < tokenExp - 30000) return resolve(token);
    initAuth();
    if (!tokenClient) return reject(new Error("Googleログインを初期化できません（ネットワーク/クライアントID）"));
    tokenClient.callback = (r) => {
      if (r.error) return reject(new Error(r.error_description || r.error));
      token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
      localStorage.setItem(LS + ".signedIn", "1");
      resolve(token);
    };
    tokenClient.error_callback = (e) => reject(new Error(e.type || "認証が中断されました"));
    const signedBefore = localStorage.getItem(LS + ".signedIn");
    tokenClient.requestAccessToken({ prompt: interactive && !signedBefore ? "consent" : "" });
  });
}

/* ---------- Upload ---------- */
function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function upload(blob, name) {
  const fid = folderId();
  if (!fid) throw new Error("保存先フォルダが未設定です");
  const tk = await getToken(true);
  const meta = { name, parents: [fid], mimeType: blob.type || "image/jpeg" };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
  form.append("file", blob);
  const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true",
    { method: "POST", headers: { Authorization: "Bearer " + tk }, body: form });
  if (r.status === 401) { token = null; }
  if (!r.ok) {
    let msg = r.status + "";
    try { msg = (await r.json()).error.message; } catch (_) {}
    throw new Error(r.status === 404 ? "フォルダが見つかりません/権限がありません: " + msg : msg);
  }
  return r.json();
}

/* ---------- UI log ---------- */
function addItem(blob, name) {
  const div = document.createElement("div"); div.className = "item";
  const img = document.createElement("img"); img.src = URL.createObjectURL(blob);
  const n = document.createElement("span"); n.className = "n"; n.textContent = name + " …送信中";
  div.append(img, n); $("log").prepend(div);
  return { div, n };
}
async function send(blob, name, ui) {
  ui.div.querySelectorAll("button,a").forEach((e) => e.remove());
  ui.n.textContent = name + " …送信中";
  setStatus("Driveへ保存中…");
  try {
    const f = await upload(blob, name);
    ui.n.textContent = "✔ " + name;
    const a = document.createElement("a"); a.href = f.webViewLink; a.target = "_blank"; a.textContent = "開く";
    ui.div.append(a);
    setStatus("保存しました: " + name, "ok");
    if (navigator.vibrate) navigator.vibrate(60);
  } catch (e) {
    ui.n.textContent = "✖ " + name + " (" + e.message + ")";
    const b = document.createElement("button"); b.textContent = "再送";
    b.onclick = () => send(blob, name, ui);
    ui.div.append(b);
    setStatus("保存に失敗: " + e.message, "err");
  }
}
async function handle(blob) {
  const name = `${settings.prefix || "photo"}_${stamp()}.jpg`;
  const ui = addItem(blob, name);
  if (settings.auto) await send(blob, name, ui);
  else {
    ui.n.textContent = name + "（未送信）";
    const b = document.createElement("button"); b.textContent = "保存";
    b.onclick = () => send(blob, name, ui); ui.div.append(b);
  }
}

function updateReady() {
  if (!settings.clientId || !folderId()) setStatus("⚙から クライアントID と フォルダ を設定してください", "err");
  else setStatus("撮影できます");
  refreshInfo();
}

/* ---------- Folder picker (Drive API) ---------- */
let pending = { id: "", name: "" };
let nav = []; // [{id,name}] 現在の階層（先頭は仮想ルート）
const FOLDER_MIME = "application/vnd.google-apps.folder";
function showPending() { $("pickName").textContent = pending.id ? pending.name : "フォルダを選択…"; }

async function driveGet(q, extra = "") {
  const tk = await getToken(true);
  let out = [], pageToken = "";
  do {
    const url = "https://www.googleapis.com/drive/v3/files?pageSize=200&orderBy=name&supportsAllDrives=true&includeItemsFromAllDrives=true"
      + "&fields=nextPageToken,files(id,name)&q=" + encodeURIComponent(q) + extra + (pageToken ? "&pageToken=" + pageToken : "");
    const r = await fetch(url, { headers: { Authorization: "Bearer " + tk } });
    if (!r.ok) { let m = r.status + ""; try { m = (await r.json()).error.message; } catch (_) {} throw new Error(m); }
    const j = await r.json(); out = out.concat(j.files || []); pageToken = j.nextPageToken || "";
  } while (pageToken);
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
  $("btnPickOk").disabled = cur.id === "virtual" || cur.id === "shared";
  $("btnNewFolder").disabled = $("btnPickOk").disabled;
  const list = $("folderList"); list.textContent = "読み込み中…";
  try {
    let items = [];
    if (cur.id === "virtual") {
      items = [{ id: "root", name: "マイドライブ", icon: "🗂" }, { id: "shared", name: "共有アイテム", icon: "👥" }];
    } else if (cur.id === "shared") {
      items = await driveGet(`sharedWithMe and mimeType='${FOLDER_MIME}' and trashed=false`);
    } else {
      items = await driveGet(`'${cur.id}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`);
    }
    list.textContent = "";
    if (!items.length) { const d = document.createElement("div"); d.className = "empty"; d.textContent = "サブフォルダはありません"; list.append(d); }
    items.forEach((f) => {
      const b = document.createElement("button"); b.type = "button";
      b.textContent = (f.icon || "📁") + " " + f.name;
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
  const cur = nav[nav.length - 1];
  pending = { id: cur.id === "root" ? "root" : cur.id, name: nav.slice(1).map((n) => n.name).join(" / ") };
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
$("btnShutter").onclick = async () => {
  if (!settings.clientId || !folderId()) return $("btnSettings").click();
  // 先にトークン確保（ポップアップはユーザー操作中に出す必要がある）
  if (settings.auto && !(token && Date.now() < tokenExp - 30000)) {
    try { await getToken(true); } catch (e) { return setStatus("ログイン失敗: " + e.message, "err"); }
  }
  const blob = await snap();
  handle(blob);
};
$("fileInput").onchange = (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  if (!settings.clientId || !folderId()) return $("btnSettings").click();
  handle(f);
};
$("btnFlip").onclick = () => { facing = facing === "environment" ? "user" : "environment"; startCamera(); };
$("btnSettings").onclick = () => {
  $("inClient").value = settings.clientId; pending = { id: folderId(), name: settings.folderName || folderId() }; showPending();
  $("inPrefix").value = settings.prefix; $("inAuto").checked = settings.auto;
  $("dlg").showModal();
};
$("btnCancel").onclick = () => $("dlg").close();
$("settingsForm").onsubmit = () => {
  const newClient = $("inClient").value.trim();
  if (newClient !== settings.clientId) { tokenClient = null; token = null; }
  settings.clientId = newClient;
  if (pending.id) { settings.folderId = pending.id; settings.folderName = pending.name; }
  settings.prefix = ($("inPrefix").value.trim() || "photo").replace(/[\\/:*?"<>|]/g, "_");
  settings.auto = $("inAuto").checked;
  saveSettings(); initAuth(); updateReady();
};
document.addEventListener("visibilitychange", () => { if (!document.hidden && !stream?.active) startCamera(); });

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
initAuth(); updateReady(); startCamera();
