"use strict";
const $ = (id) => document.getElementById(id);
const SCOPE = "https://www.googleapis.com/auth/drive"; // 既存フォルダへ保存するため
const LS = "driveCam.settings.v1";

const defaults = Object.assign({ CLIENT_ID: "", FOLDER: "", PREFIX: "photo" }, window.APP_CONFIG || {});
let settings = Object.assign({ clientId: defaults.CLIENT_ID, folder: defaults.FOLDER, prefix: defaults.PREFIX, auto: true },
  JSON.parse(localStorage.getItem(LS) || "{}"));

let stream = null, facing = "environment";
let token = null, tokenExp = 0, tokenClient = null;

function saveSettings() { localStorage.setItem(LS, JSON.stringify(settings)); }
function folderId() {
  const s = (settings.folder || "").trim();
  const m = s.match(/folders\/([\w-]+)/) || s.match(/[?&]id=([\w-]+)/);
  return m ? m[1] : (/^[\w-]{10,}$/.test(s) ? s : "");
}
function setStatus(t, cls = "") { const e = $("statusText"); e.textContent = t; e.className = cls; }
function refreshInfo() {
  $("folderInfo").textContent = folderId() ? "保存先フォルダ: " + folderId() : "保存先フォルダ未設定（⚙から設定）";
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
  $("inClient").value = settings.clientId; $("inFolder").value = settings.folder;
  $("inPrefix").value = settings.prefix; $("inAuto").checked = settings.auto;
  $("dlg").showModal();
};
$("btnCancel").onclick = () => $("dlg").close();
$("settingsForm").onsubmit = () => {
  const newClient = $("inClient").value.trim();
  if (newClient !== settings.clientId) { tokenClient = null; token = null; }
  settings.clientId = newClient; settings.folder = $("inFolder").value.trim();
  settings.prefix = ($("inPrefix").value.trim() || "photo").replace(/[\\/:*?"<>|]/g, "_");
  settings.auto = $("inAuto").checked;
  saveSettings(); initAuth(); updateReady();
};
document.addEventListener("visibilitychange", () => { if (!document.hidden && !stream?.active) startCamera(); });

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
initAuth(); updateReady(); startCamera();
