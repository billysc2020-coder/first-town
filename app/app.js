'use strict';
/* スキャン補正PDF — 写真を四角形に補正して PDF にする（依存ライブラリなし） */

const MAX_SRC = 2600;   // 取り込み時の長辺上限(px)
const MAX_OUT = 2200;   // 補正後の長辺上限(px)

/* ---------- 幾何: 透視変換 ---------- */

// 単位矩形(0,0)-(W,H) → 四角形 quad[TL,TR,BR,BL] への射影行列(h0..h7)を解く
function solveHomography(W, H, q) {
  const dst = [[0, 0], [W, 0], [W, H], [0, H]];
  const A = [];
  for (let k = 0; k < 4; k++) {
    const [u, v] = dst[k], [x, y] = q[k];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c] || 1e-12;
    for (let j = c; j <= n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f) for (let j = c; j <= n; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map(r => r[n]);
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// 四角形の辺の長さから出力サイズを決める
function outputSize(q) {
  let W = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2;
  let H = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
  const s = Math.min(1, MAX_OUT / Math.max(W, H));
  return [Math.max(2, Math.round(W * s)), Math.max(2, Math.round(H * s))];
}

// 透視補正（逆写像 + バイリニア補間）。戻り値は canvas
function warpQuad(srcCanvas, q) {
  const [W, H] = outputSize(q);
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const src = srcCanvas.getContext('2d').getImageData(0, 0, sw, sh).data;
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const octx = out.getContext('2d');
  const img = octx.createImageData(W, H);
  const o = img.data;
  const h = solveHomography(W, H, q);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const d = h[6] * i + h[7] * j + 1;
      let x = (h[0] * i + h[1] * j + h[2]) / d;
      let y = (h[3] * i + h[4] * j + h[5]) / d;
      x = Math.min(sw - 1.001, Math.max(0, x));
      y = Math.min(sh - 1.001, Math.max(0, y));
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const p = (y0 * sw + x0) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const k = (j * W + i) * 4;
      for (let c = 0; c < 3; c++) {
        o[k + c] = src[p + c] * w00 + src[p + 4 + c] * w10 + src[p + sw * 4 + c] * w01 + src[p + sw * 4 + 4 + c] * w11;
      }
      o[k + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/* ---------- 画像フィルター ---------- */

function luminance(d, n) {
  const g = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  return g;
}

// 1%〜99% パーセンタイルを 0〜255 に引き伸ばす
function levels(g) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < g.length; i++) hist[g[i]]++;
  const lo = g.length * 0.01, hi = g.length * 0.99;
  let acc = 0, a = 0, b = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= lo) { a = v; break; } }
  acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= hi) { b = v; break; } }
  if (b - a < 16) { a = Math.max(0, a - 8); b = Math.min(255, a + 16); }
  return [a, b];
}

function applyFilter(canvas, mode) {
  if (mode === 'color') return canvas;
  const W = canvas.width, H = canvas.height, ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, W, H), d = img.data, n = W * H;
  const g = luminance(d, n);

  if (mode === 'bw') {
    // 積分画像による適応しきい値（影・照明ムラに強い）
    const S = W + 1, integ = new Float64Array(S * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += g[y * W + x];
        integ[(y + 1) * S + x + 1] = integ[y * S + x + 1] + row;
      }
    }
    const r = Math.max(8, Math.round(Math.max(W, H) / 40));
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
        const sum = integ[y1 * S + x1] - integ[y0 * S + x1] - integ[y1 * S + x0] + integ[y0 * S + x0];
        const mean = sum / ((x1 - x0) * (y1 - y0));
        const v = g[y * W + x] > mean * 0.88 ? 255 : 0;
        const k = (y * W + x) * 4;
        d[k] = d[k + 1] = d[k + 2] = v;
      }
    }
  } else {
    const [a, b] = levels(g);
    const scale = 255 / (b - a);
    for (let i = 0; i < n; i++) {
      const k = i * 4;
      if (mode === 'gray') {
        const v = (g[i] - a) * scale;
        d[k] = d[k + 1] = d[k + 2] = v;
      } else { // enhance: 色を残して白地を白く
        for (let c = 0; c < 3; c++) {
          let v = (d[k + c] - a) * scale;
          v = v < 0 ? 0 : v > 255 ? 255 : v;
          d[k + c] = 255 * Math.pow(v / 255, 1.25);
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/* ---------- 書類の四隅の自動検出 ---------- */

function defaultQuad(w, h) {
  const mx = w * 0.08, my = h * 0.08;
  return [[mx, my], [w - mx, my], [w - mx, h - my], [mx, h - my]];
}

function detectQuad(srcCanvas) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const S = 260, sc = Math.min(1, S / Math.max(w, h));
  const sw = Math.max(8, Math.round(w * sc)), sh = Math.max(8, Math.round(h * sc));
  const c = document.createElement('canvas');
  c.width = sw; c.height = sh;
  const cx = c.getContext('2d');
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(srcCanvas, 0, 0, sw, sh);
  const g = luminance(cx.getImageData(0, 0, sw, sh).data, sw * sh);

  // 大津の二値化
  const hist = new Float64Array(256);
  for (const v of g) hist[v]++;
  let total = g.length, sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let wB = 0, sumB = 0, best = -1, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const bv = wB * wF * (mB - mF) * (mB - mF);
    if (bv > best) { best = bv; thr = t; }
  }

  let bestComp = null, bestScore = 0;
  for (const bright of [true, false]) {
    const mask = new Uint8Array(sw * sh);
    for (let i = 0; i < mask.length; i++) mask[i] = (g[i] > thr) === bright ? 1 : 0;
    const seen = new Uint8Array(sw * sh);
    for (let s = 0; s < mask.length; s++) {
      if (!mask[s] || seen[s]) continue;
      // 連結成分（4近傍）を塗りつぶして外形の4極値を取る
      const stack = [s]; seen[s] = 1;
      let area = 0, tl = [0, 0, 1e9], br = [0, 0, -1e9], tr = [0, 0, -1e9], bl = [0, 0, 1e9];
      let tT = false, tB = false, tL = false, tR = false;
      while (stack.length) {
        const p = stack.pop(), x = p % sw, y = (p / sw) | 0;
        area++;
        if (x === 0) tL = true; if (x === sw - 1) tR = true;
        if (y === 0) tT = true; if (y === sh - 1) tB = true;
        const a = x + y, b = x - y;
        if (a < tl[2]) tl = [x, y, a];
        if (a > br[2]) br = [x, y, a];
        if (b > tr[2]) tr = [x, y, b];
        if (b < bl[2]) bl = [x, y, b];
        if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
        if (x < sw - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
        if (y > 0 && mask[p - sw] && !seen[p - sw]) { seen[p - sw] = 1; stack.push(p - sw); }
        if (y < sh - 1 && mask[p + sw] && !seen[p + sw]) { seen[p + sw] = 1; stack.push(p + sw); }
      }
      const frac = area / mask.length;
      const touches = tT + tB + tL + tR;
      if (frac < 0.12 || frac > 0.97 || touches >= 3) continue; // 背景や小さなゴミは除外
      const score = frac * (touches === 0 ? 1 : 0.7);
      if (score > bestScore) { bestScore = score; bestComp = [tl, tr, br, bl]; }
    }
  }
  if (!bestComp) return { quad: defaultQuad(w, h), found: false };
  const quad = bestComp.map(p => [p[0] / sc, p[1] / sc]);
  // 四辺の面積が極端に小さい（≒つぶれた）場合は失敗扱い
  const area = Math.abs(quad.reduce((s, p, i) => {
    const q = quad[(i + 1) % 4]; return s + p[0] * q[1] - q[0] * p[1];
  }, 0)) / 2;
  if (area < w * h * 0.08) return { quad: defaultQuad(w, h), found: false };
  return { quad, found: true };
}

/* ---------- PDF 生成（JPEG を埋め込む最小実装） ---------- */

async function canvasToJpeg(canvas, q = 0.88) {
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
  return new Uint8Array(await blob.arrayBuffer());
}

async function buildPdf(canvases, paper) {
  const enc = new TextEncoder();
  const chunks = [], offsets = [];
  let pos = 0;
  const push = d => { const b = typeof d === 'string' ? enc.encode(d) : d; chunks.push(b); pos += b.length; };
  const begin = id => { offsets[id] = pos; push(`${id} 0 obj\n`); };
  const n = canvases.length;
  const f = v => v.toFixed(2);

  push('%PDF-1.4\n');
  begin(1); push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2);
  push(`<< /Type /Pages /Count ${n} /Kids [${canvases.map((_, i) => `${5 + 3 * i} 0 R`).join(' ')}] >>\nendobj\n`);

  for (let i = 0; i < n; i++) {
    const cv = canvases[i], jpg = await canvasToJpeg(cv);
    const imgId = 3 + 3 * i, ctId = 4 + 3 * i, pgId = 5 + 3 * i;
    let pw, ph, x = 0, y = 0, dw, dh;
    if (paper === 'a4') {
      pw = 595.28; ph = 841.89;
      const s = Math.min(pw / cv.width, ph / cv.height);
      dw = cv.width * s; dh = cv.height * s; x = (pw - dw) / 2; y = (ph - dh) / 2;
    } else {
      pw = 595.28; ph = pw * cv.height / cv.width; dw = pw; dh = ph;
    }
    begin(imgId);
    push(`<< /Type /XObject /Subtype /Image /Width ${cv.width} /Height ${cv.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`);
    push(jpg); push('\nendstream\nendobj\n');
    const content = `q ${f(dw)} 0 0 ${f(dh)} ${f(x)} ${f(y)} cm /Im0 Do Q`;
    begin(ctId); push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
    begin(pgId);
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(pw)} ${f(ph)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${ctId} 0 R >>\nendobj\n`);
  }

  const xref = pos, total = 3 + 3 * n;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let id = 1; id < total; id++) push(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

/* ---------- アプリ本体（UI） ---------- */

if (typeof document !== 'undefined' && document.getElementById('home')) {
  const $ = id => document.getElementById(id);
  const pages = [];                // { src, quad, filter, out, thumb }
  let cur = null, editIndex = -1;  // 編集中の状態
  let view = { s: 1, ox: 0, oy: 0 };
  let drag = -1, previewing = false;

  const busy = async (fn) => {
    $('busy').classList.add('on');
    await new Promise(r => setTimeout(r, 30));
    try { return await fn(); } finally { $('busy').classList.remove('on'); }
  };
  const show = id => {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === id));
    if (id === 'editor') requestAnimationFrame(layout);
  };

  /* --- ホーム --- */
  function renderHome() {
    const grid = $('grid');
    grid.innerHTML = '';
    $('count').textContent = pages.length ? `${pages.length}ページ` : '';
    $('makePdf').disabled = !pages.length;
    if (!pages.length) {
      grid.innerHTML = '<div class="empty"><b>書類を撮影して、きれいなPDFに</b><br>下の「撮影」か「写真を選ぶ」から始めましょう<br>斜めに撮ってもOK。四隅を自動で補正します</div>';
      return;
    }
    pages.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'card';
      el.innerHTML = `<img alt=""><div class="row"><span>${i + 1}</span><span><button data-a="l">◀</button> <button data-a="r">▶</button> <button class="danger" data-a="d">🗑</button></span></div>`;
      el.querySelector('img').src = p.thumb;
      el.querySelector('img').onclick = () => openEditor(p, i);
      el.querySelector('[data-a=l]').onclick = () => { if (i > 0) { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; renderHome(); } };
      el.querySelector('[data-a=r]').onclick = () => { if (i < pages.length - 1) { [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]]; renderHome(); } };
      el.querySelector('[data-a=d]').onclick = () => { if (confirm('このページを削除しますか？')) { pages.splice(i, 1); renderHome(); } };
      grid.appendChild(el);
    });
  }

  async function loadFile(file) {
    const bmp = await createImageBitmap(file); // EXIFの向きを反映
    const s = Math.min(1, MAX_SRC / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    const cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close && bmp.close();
    return c;
  }

  async function onFiles(files) {
    for (const file of files) {
      let src;
      try { src = await busy(() => loadFile(file)); } catch (e) { alert('画像を読み込めませんでした'); continue; }
      const { quad, found } = await busy(() => detectQuad(src));
      const page = { src, quad, filter: 'enhance', out: null, thumb: null, isNew: true, found };
      await new Promise(res => openEditor(page, -1, res));
    }
  }
  $('cam').onchange = e => { onFiles([...e.target.files]); e.target.value = ''; };
  $('pick').onchange = e => { onFiles([...e.target.files]); e.target.value = ''; };

  /* --- エディタ --- */
  let editDone = null;
  function openEditor(page, index, done) {
    cur = { src: page.src, quad: page.quad.map(p => p.slice()), filter: page.filter, page };
    editIndex = index; editDone = done || null;
    previewing = false;
    $('preview').style.display = 'none'; $('edit').style.display = 'block';
    $('edPrev').textContent = '確認';
    $('edHint').textContent = page.found === false ? '自動検出できず：角をドラッグ' : '角をドラッグして調整';
    document.querySelectorAll('#filters .chip').forEach(b => b.classList.toggle('on', b.dataset.f === cur.filter));
    show('editor');
  }

  const cv = $('edit'), ctx = cv.getContext('2d');
  function layout() {
    if (!cur) return;
    const r = $('stage').getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    cv.width = r.width * dpr; cv.height = r.height * dpr;
    const pad = 28;
    const s = Math.min((r.width - pad * 2) / cur.src.width, (r.height - pad * 2) / cur.src.height);
    view = { s, ox: (r.width - cur.src.width * s) / 2, oy: (r.height - cur.src.height * s) / 2, dpr };
    draw();
  }
  const toScreen = p => [view.ox + p[0] * view.s, view.oy + p[1] * view.s];
  function draw() {
    if (!cur) return;
    const { dpr } = view;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(cur.src, view.ox, view.oy, cur.src.width * view.s, cur.src.height * view.s);
    const pts = cur.quad.map(toScreen);
    ctx.beginPath();
    // 外側を暗くする
    ctx.rect(0, 0, cv.width / dpr, cv.height / dpr);
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 3; i >= 0; i--) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fill('evenodd');
    ctx.beginPath();
    pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.closePath();
    ctx.strokeStyle = '#5aa9ff'; ctx.lineWidth = 2.5; ctx.stroke();
    pts.forEach(p => {
      ctx.beginPath(); ctx.arc(p[0], p[1], 13, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(90,169,255,.35)'; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
    });
  }
  function pointer(e) { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  cv.addEventListener('pointerdown', e => {
    const [x, y] = pointer(e);
    let best = -1, bd = 48;
    cur.quad.map(toScreen).forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = i; } });
    drag = best;
    if (drag >= 0) cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => {
    if (drag < 0) return;
    const [x, y] = pointer(e);
    cur.quad[drag] = [
      Math.min(cur.src.width, Math.max(0, (x - view.ox) / view.s)),
      Math.min(cur.src.height, Math.max(0, (y - view.oy) / view.s)),
    ];
    draw();
  });
  const endDrag = () => { drag = -1; };
  cv.addEventListener('pointerup', endDrag);
  cv.addEventListener('pointercancel', endDrag);
  window.addEventListener('resize', layout);

  // 凸四角形かどうか（ねじれ防止）
  function isConvex(q) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(z) < 1e-6) return false;
      if (!sign) sign = Math.sign(z); else if (Math.sign(z) !== sign) return false;
    }
    return true;
  }

  function render() {
    const warped = warpQuad(cur.src, cur.quad);
    return applyFilter(warped, cur.filter);
  }

  document.querySelectorAll('#filters .chip').forEach(b => b.onclick = async () => {
    cur.filter = b.dataset.f;
    document.querySelectorAll('#filters .chip').forEach(x => x.classList.toggle('on', x === b));
    if (previewing) await showPreview();
  });

  async function showPreview() {
    if (!isConvex(cur.quad)) { alert('四隅の順番がねじれています。位置を調整してください'); return false; }
    await busy(() => { $('preview').src = render().toDataURL('image/jpeg', 0.8); });
    $('edit').style.display = 'none'; $('preview').style.display = 'block';
    previewing = true; $('edPrev').textContent = '直す';
    return true;
  }
  $('edPrev').onclick = async () => {
    if (previewing) {
      previewing = false;
      $('preview').style.display = 'none'; $('edit').style.display = 'block';
      $('edPrev').textContent = '確認'; layout();
    } else await showPreview();
  };
  $('edAuto').onclick = async () => {
    if (previewing) $('edPrev').onclick();
    const r = await busy(() => detectQuad(cur.src));
    cur.quad = r.quad; draw();
    $('edHint').textContent = r.found ? '自動検出しました' : '検出できませんでした';
  };
  function closeEditor() { show('home'); renderHome(); if (editDone) { const d = editDone; editDone = null; d(); } }
  $('edCancel').onclick = closeEditor;
  $('edDone').onclick = async () => {
    if (!isConvex(cur.quad)) { alert('四隅の順番がねじれています。位置を調整してください'); return; }
    await busy(() => {
      const out = render();
      const t = document.createElement('canvas'), s = 360 / Math.max(out.width, out.height);
      t.width = Math.max(1, Math.round(out.width * s)); t.height = Math.max(1, Math.round(out.height * s));
      t.getContext('2d').drawImage(out, 0, 0, t.width, t.height);
      const p = cur.page;
      Object.assign(p, { quad: cur.quad, filter: cur.filter, out, thumb: t.toDataURL('image/jpeg', 0.7), found: true });
      if (editIndex >= 0) pages[editIndex] = p; else pages.push(p);
    });
    closeEditor();
  };

  /* --- PDF 出力 --- */
  $('makePdf').onclick = async () => {
    const blob = await busy(() => buildPdf(pages.map(p => p.out), $('paper').value));
    const name = `scan-${new Date().toISOString().slice(0, 10)}.pdf`;
    const file = new File([blob], name, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };

  renderHome();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
