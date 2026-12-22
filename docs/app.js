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

/* ---------- 書類の四隅の自動検出 ----------
   複数の手がかり（明暗・背景色との差・エッジ）から候補領域を作り、
   凸包 → 外接四角形 → 辺ごとの直線当てはめ で四隅を求め、
   「四角形らしさ・面積・辺にエッジがあるか」で採点して最良の候補を選ぶ。 */

function defaultQuad(w, h) {
  const mx = w * 0.08, my = h * 0.08;
  return [[mx, my], [w - mx, my], [w - mx, h - my], [mx, h - my]];
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / k;
      s += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / k;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// 大津の二値化しきい値（値は 0..255 に量子化済みの配列）
function otsuThreshold(q) {
  const hist = new Float64Array(256);
  for (let i = 0; i < q.length; i++) hist[q[i]]++;
  let total = q.length, sumAll = 0;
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
  return thr;
}

function quantize(a, hi) {
  const q = new Uint8Array(a.length), s = 255 / (hi || 1);
  for (let i = 0; i < a.length; i++) q[i] = Math.min(255, Math.max(0, a[i] * s));
  return q;
}

function percentile(a, p) {
  const c = Float32Array.from(a).sort();
  return c[Math.min(c.length - 1, Math.floor(c.length * p))];
}

// 3x3 の膨張(1)・収縮(0)
function morph(mask, w, h, dilate) {
  const t = new Uint8Array(mask.length), o = new Uint8Array(mask.length), v = dilate ? 1 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let r = mask[i];
    if (mask[x > 0 ? i - 1 : i] === v || mask[x < w - 1 ? i + 1 : i] === v) r = v;
    t[i] = r;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let r = t[i];
    if (t[y > 0 ? i - w : i] === v || t[y < h - 1 ? i + w : i] === v) r = v;
    o[i] = r;
  }
  return o;
}

// 画面の端につながっていない穴（文字など）を埋める
function fillHoles(mask, w, h) {
  const out = Uint8Array.from(mask), seen = new Uint8Array(mask.length), st = [];
  const push = i => { if (!mask[i] && !seen[i]) { seen[i] = 1; st.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (st.length) {
    const p = st.pop(), x = p % w, y = (p / w) | 0;
    if (x > 0) push(p - 1); if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w); if (y < h - 1) push(p + w);
  }
  for (let i = 0; i < out.length; i++) if (!mask[i] && !seen[i]) out[i] = 1;
  return out;
}

// 連結成分（面積の大きい順に最大 n 個）
function components(mask, w, h, n) {
  const seen = new Uint8Array(mask.length), comps = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    const st = [s], px = []; seen[s] = 1;
    while (st.length) {
      const p = st.pop(); px.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; st.push(p - 1); }
      if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; st.push(p + 1); }
      if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; st.push(p - w); }
      if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; st.push(p + w); }
    }
    if (px.length > w * h * 0.06) comps.push(px);
  }
  return comps.sort((a, b) => b.length - a.length).slice(0, n);
}

function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  lo.pop(); up.pop();
  return lo.concat(up);
}

const crossP = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function lineIntersect(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  return [a[0] + t * r[0], a[1] + t * r[1]];
}

// 凸多角形を、面積の増加が最小になる辺を消していき、外接する四角形にする
function enclosingQuad(hull) {
  let P = hull.slice();
  if (P.length < 4) return null;
  while (P.length > 4) {
    const m = P.length; let bi = -1, bx = null, ba = Infinity;
    for (let i = 0; i < m; i++) {
      const a = P[(i - 1 + m) % m], b = P[i], c = P[(i + 1) % m], d = P[(i + 2) % m];
      const X = lineIntersect(a, b, c, d);
      if (!X) continue;
      const cr = crossP(b, c, X);
      if (cr >= 0) continue;               // 外側でない＝無効
      const add = -cr / 2;
      if (add < ba) { ba = add; bi = i; bx = X; }
    }
    if (bi < 0) return null;
    const i = bi, j = (i + 1) % m, nP = [];
    for (let k = 0; k < m; k++) { if (k === i) nP.push(bx); else if (k !== j) nP.push(P[k]); }
    P = nP;
  }
  return P;
}

function orderQuad(q) {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const s = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let k = 0;
  for (let i = 1; i < 4; i++) if (s[i][0] + s[i][1] < s[k][0] + s[k][1]) k = i;
  return [s[k], s[(k + 1) % 4], s[(k + 2) % 4], s[(k + 3) % 4]];
}

function polyArea(q) {
  let a = 0;
  for (let i = 0; i < q.length; i++) { const p = q[i], n = q[(i + 1) % q.length]; a += p[0] * n[1] - n[0] * p[1]; }
  return Math.abs(a) / 2;
}

function isConvexQuad(q) {
  let sg = 0;
  for (let i = 0; i < 4; i++) {
    const z = crossP(q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
    if (Math.abs(z) < 1e-6) return false;
    if (!sg) sg = Math.sign(z); else if (Math.sign(z) !== sg) return false;
  }
  return true;
}

// 点群への直線当てはめ：RANSAC で外れ値（指・影・文字の縁）を除いてから全最小二乗で仕上げる
function fitLine(pts) {
  const n = pts.length;
  let seed = 7, bestIn = null;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let it = 0; it < 60; it++) {
    const a = pts[(rnd() * n) | 0], b = pts[(rnd() * n) | 0];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (L < 6) continue;
    const ins = pts.filter(p => Math.abs((p[0] - a[0]) * -dy + (p[1] - a[1]) * dx) / L < 1.6);
    if (!bestIn || ins.length > bestIn.length) bestIn = ins;
  }
  let use = bestIn && bestIn.length >= Math.min(8, n) ? bestIn : pts, line = null;
  for (let it = 0; it < 2; it++) {
    const mx = use.reduce((s, p) => s + p[0], 0) / use.length, my = use.reduce((s, p) => s + p[1], 0) / use.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of use) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), dx = Math.cos(th), dy = Math.sin(th);
    line = [[mx, my], [mx + dx, my + dy]];
    const keep = use.filter(p => Math.abs((p[0] - mx) * -dy + (p[1] - my) * dx) < 1.6);
    if (keep.length < 8 || keep.length === use.length) break;
    use = keep;
  }
  return line;
}

// 各辺を、法線方向で勾配が最大の位置（＝本当の紙の縁）へ吸着させる
function snapQuad(q, mag, w, h, gt, R) {
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, nx = -uy, ny = ux, pts = [];
    for (let t = 0.1; t < 0.9; t += 1.5 / L) {
      const px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
      if (px < 3 || py < 3 || px > w - 4 || py > h - 4) continue;
      let bk = 0, bm = gt;
      for (let k = -R; k <= R; k++) {
        const x = Math.round(px + nx * k), y = Math.round(py + ny * k);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const m = mag[y * w + x] * (1 - 0.01 * Math.abs(k));   // 同程度なら元の位置に近い方
        if (m > bm) { bm = m; bk = k; }
      }
      if (bm > gt) pts.push([px + nx * bk, py + ny * bk]);
    }
    lines.push(pts.length >= 10 ? fitLine(pts) : [a, b]);
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const A = lines[(i + 3) % 4], B = lines[i];
    const X = lineIntersect(A[0], A[1], B[0], B[1]);
    if (!X || Math.hypot(X[0] - q[i][0], X[1] - q[i][1]) > R * 3.5) return q;
    out.push(X);
  }
  if (!isConvexQuad(out)) return q;
  const r = polyArea(out) / polyArea(q);
  return r > 0.8 && r < 1.2 ? out : q;
}

// 輪郭の点から、長くまっすぐな直線を RANSAC で4本探して四角形にする。
// 机の反射の筋・指などの短い突起は直線として選ばれないので、凸包では拾ってしまう突起に強い
function lineQuad(boundary, w, h) {
  let pts = boundary.filter(p => p[0] > 0 && p[1] > 0 && p[0] < w - 1 && p[1] < h - 1);
  const diag = Math.hypot(w, h), lines = [];
  let seed = 11;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let k = 0; k < 4; k++) {
    if (pts.length < 30) return null;
    let best = null;
    for (let it = 0; it < 220; it++) {
      const a = pts[(rnd() * pts.length) | 0], b = pts[(rnd() * pts.length) | 0];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
      if (L < diag * 0.15) continue;
      let c = 0;
      for (const p of pts) if (Math.abs((p[0] - a[0]) * -dy + (p[1] - a[1]) * dx) / L < 1.5) c++;
      if (!best || c > best.c) best = { a, b, c };
    }
    if (!best || best.c < diag * 0.12) return null;                 // 十分長い直線が無い
    const dx = best.b[0] - best.a[0], dy = best.b[1] - best.a[1], L = Math.hypot(dx, dy);
    const inl = pts.filter(p => Math.abs((p[0] - best.a[0]) * -dy + (p[1] - best.a[1]) * dx) / L < 1.5);
    const line = fitLine(inl);
    const ldx = line[1][0] - line[0][0], ldy = line[1][1] - line[0][1];
    lines.push({ line, ang: ((Math.atan2(ldy, ldx) % Math.PI) + Math.PI) % Math.PI });
    pts = pts.filter(p => Math.abs((p[0] - line[0][0]) * -ldy + (p[1] - line[0][1]) * ldx) > 3 * Math.hypot(ldx, ldy));
  }
  // 向きが近い2本ずつを向かい合う辺として組にする
  const dAng = (x, y) => { const d = Math.abs(x - y); return Math.min(d, Math.PI - d); };
  const pairings = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
  let bp = null, bc = Infinity;
  for (const pr of pairings) {
    const c = dAng(lines[pr[0][0]].ang, lines[pr[0][1]].ang) + dAng(lines[pr[1][0]].ang, lines[pr[1][1]].ang);
    if (c < bc) { bc = c; bp = pr; }
  }
  const corners = [];
  for (const i of bp[0]) for (const j of bp[1]) {
    const X = lineIntersect(lines[i].line[0], lines[i].line[1], lines[j].line[0], lines[j].line[1]);
    if (!X) return null;
    corners.push(X);
  }
  const q = orderQuad(corners);
  return isConvexQuad(q) ? q : null;
}

// 辺の近くの境界点に直線を当てはめ（外れ値を除去）、隣り合う直線の交点を新しい角にする
function refineQuad(q, boundary, w, h) {
  const diag = Math.hypot(w, h), near = diag * 0.03, lines = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    let pts = boundary.filter(p => {
      if (p[0] <= 0 || p[1] <= 0 || p[0] >= w - 1 || p[1] >= h - 1) return false; // 画面端は人工的な境界
      const t = ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / L;
      const dd = Math.abs((p[0] - a[0]) * -uy + (p[1] - a[1]) * ux);
      return t > 0.08 && t < 0.92 && dd < near;
    });
    if (pts.length < 8) { lines.push([a, b]); continue; }
    const line = fitLine(pts);
    lines.push(line);
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const A = lines[(i + 3) % 4], B = lines[i];
    const X = lineIntersect(A[0], A[1], B[0], B[1]);
    if (!X || Math.hypot(X[0] - q[i][0], X[1] - q[i][1]) > diag * 0.08) return q;
    out.push(X);
  }
  if (!isConvexQuad(out)) return q;
  const r = polyArea(out) / polyArea(q);
  return r > 0.85 && r < 1.15 ? out : q;
}

// 四角形の各辺にエッジ（明暗の変化）があるか。辺ごとの支持率の最小値・平均と、画面端に乗る辺の数を返す
function edgeSupport(q, mag, w, h, gt) {
  const per = []; let nBorder = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 4) return { min: 0, mean: 0, nBorder: 0 };
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    let tot = 0, hit = 0, onB = 0;
    for (let t = 0.05; t < 0.95; t += 1 / L) {
      const px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
      tot++;
      if (px < 3 || py < 3 || px > w - 4 || py > h - 4) { onB++; continue; }
      let best = 0;
      for (let k = -3; k <= 3; k++) {
        const x = Math.round(px - uy * k), y = Math.round(py + ux * k);
        if (x >= 0 && y >= 0 && x < w && y < h) best = Math.max(best, mag[y * w + x]);
      }
      if (best > gt) hit++;
    }
    if (onB > tot * 0.7) { nBorder++; per.push(0.55); }     // 画面端の辺は「紙が切れている」可能性があるので控えめに扱う
    else per.push(hit / Math.max(1, tot - onB));
  }
  return { min: Math.min(...per), mean: per.reduce((x, y) => x + y, 0) / 4, nBorder };
}

function detectQuad(srcCanvas) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const S = 360, sc = Math.min(1, S / Math.max(w, h));
  const sw = Math.max(16, Math.round(w * sc)), sh = Math.max(16, Math.round(h * sc)), n = sw * sh;
  const c = document.createElement('canvas');
  c.width = sw; c.height = sh;
  const cx = c.getContext('2d');
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(srcCanvas, 0, 0, sw, sh);
  const rgba = cx.getImageData(0, 0, sw, sh).data;
  let R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { R[i] = rgba[i * 4]; G[i] = rgba[i * 4 + 1]; B[i] = rgba[i * 4 + 2]; }
  R = boxBlur(R, sw, sh, 1); G = boxBlur(G, sw, sh, 1); B = boxBlur(B, sw, sh, 1);
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) gray[i] = (R[i] * 77 + G[i] * 150 + B[i] * 29) / 256;

  // 勾配の大きさ（Sobel）
  const mag = new Float32Array(n);
  for (let y = 1; y < sh - 1; y++) for (let x = 1; x < sw - 1; x++) {
    const i = y * sw + x;
    const gx = -gray[i - sw - 1] + gray[i - sw + 1] - 2 * gray[i - 1] + 2 * gray[i + 1] - gray[i + sw - 1] + gray[i + sw + 1];
    const gy = -gray[i - sw - 1] - 2 * gray[i - sw] - gray[i - sw + 1] + gray[i + sw - 1] + 2 * gray[i + sw] + gray[i + sw + 1];
    mag[i] = Math.hypot(gx, gy) / 4;
  }
  const gHi = percentile(mag, 0.98), gt = Math.max(4, gHi * 0.28);

  // 背景色（画像の縁の中央値）との色の差
  const ring = [];
  for (let x = 0; x < sw; x++) { ring.push(x, (sh - 1) * sw + x); }
  for (let y = 0; y < sh; y++) { ring.push(y * sw, y * sw + sw - 1); }
  const med = a => { const v = ring.map(i => a[i]).sort((p, q) => p - q); return v[v.length >> 1]; };
  const mr = med(R), mg = med(G), mb = med(B);
  const dist = new Float32Array(n);
  for (let i = 0; i < n; i++) dist[i] = Math.hypot(R[i] - mr, G[i] - mg, B[i] - mb);

  // 彩度（最大−最小）：白〜灰色の紙と、茶色・色付きの机を分けるのに有効
  const chroma = new Float32Array(n);
  for (let i = 0; i < n; i++) chroma[i] = Math.max(R[i], G[i], B[i]) - Math.min(R[i], G[i], B[i]);
  const cHi = percentile(chroma, 0.99) || 1, thC = otsuThreshold(quantize(chroma, cHi));
  const thG = otsuThreshold(quantize(gray, 255));
  const thD = otsuThreshold(quantize(dist, percentile(dist, 0.995)));
  const thE = Math.max(1, Math.round(otsuThreshold(quantize(mag, gHi)) * 0.6));
  const masks = [];
  const m1 = new Uint8Array(n), m2 = new Uint8Array(n), m3 = new Uint8Array(n), m4 = new Uint8Array(n), m5 = new Uint8Array(n), m6 = new Uint8Array(n), m7 = new Uint8Array(n);
  const dHi = percentile(dist, 0.995) || 1, eHi = gHi || 1;
  for (let i = 0; i < n; i++) {
    m1[i] = gray[i] > thG ? 1 : 0;
    m2[i] = m1[i] ? 0 : 1;
    m3[i] = dist[i] * 255 / dHi > thD ? 1 : 0;
    m4[i] = mag[i] * 255 / eHi > thE ? 1 : 0;
    m5[i] = mag[i] * 255 / eHi > thE * 0.45 ? 1 : 0;
    m6[i] = chroma[i] * 255 / cHi <= thC ? 1 : 0;
    m7[i] = m6[i] ? 0 : 1;
  }
  masks.push(morph(morph(m1, sw, sh, 0), sw, sh, 1), morph(morph(m2, sw, sh, 0), sw, sh, 1),
             morph(morph(m3, sw, sh, 0), sw, sh, 1),
             morph(morph(m4, sw, sh, 1), sw, sh, 1),  // エッジは膨張して輪郭を閉じる
             morph(morph(m5, sw, sh, 1), sw, sh, 1),  // 弱いエッジ（低コントラスト用）
             // 彩度の低い側／高い側。紙の細かい模様で欠けやすいので、閉じてから開く
             morph(morph(morph(morph(m6, sw, sh, 1), sw, sh, 0), sw, sh, 0), sw, sh, 1),
             morph(morph(morph(morph(m7, sw, sh, 1), sw, sh, 0), sw, sh, 0), sw, sh, 1));

  let best = null, bestScore = 0; const cands = [];
  for (const [mi, raw] of masks.entries()) {
    const mask = fillHoles(raw, sw, sh);
    for (const comp of components(mask, sw, sh, 3)) {
      const frac = comp.length / n;
      if (frac < 0.08 || frac > 0.97) continue;
      const inC = new Uint8Array(n);
      for (const p of comp) inC[p] = 1;
      const boundary = [];
      let tT = false, tB = false, tL = false, tR = false;
      for (const p of comp) {
        const x = p % sw, y = (p / sw) | 0;
        if (x === 0) tL = true; if (x === sw - 1) tR = true; if (y === 0) tT = true; if (y === sh - 1) tB = true;
        if (x === 0 || y === 0 || x === sw - 1 || y === sh - 1 || !inC[p - 1] || !inC[p + 1] || !inC[p - sw] || !inC[p + sw]) boundary.push([x, y]);
      }
      if (tT + tB + tL + tR >= 3) continue;
      // 四角形の作り方を2通り試す：凸包の外接四角形 / 輪郭の長い直線4本
      const bases = [];
      const eq = enclosingQuad(convexHull(boundary));
      if (eq) bases.push(orderQuad(eq));
      const lq = lineQuad(boundary, sw, sh);
      if (lq) bases.push(lq);
      for (let quad of bases) {
      if (!isConvexQuad(quad)) continue;
      quad = refineQuad(quad, boundary, sw, sh);
      quad = snapQuad(snapQuad(quad, mag, sw, sh, gt, Math.max(4, Math.round(Math.hypot(sw, sh) * 0.02))), mag, sw, sh, gt, 3);
      quad = quad.map(p => [Math.min(sw - 1, Math.max(0, p[0])), Math.min(sh - 1, Math.max(0, p[1]))]);
      if (!isConvexQuad(quad)) continue;
      const qa = polyArea(quad), af = qa / n;
      if (af < 0.1) continue;
      const rect = Math.min(1, comp.length / qa);                  // 領域が四角形をどれだけ埋めるか
      // 内角が極端でないか
      let angOk = 1;
      for (let i = 0; i < 4; i++) {
        const a = quad[(i + 3) % 4], b = quad[i], d = quad[(i + 1) % 4];
        const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [d[0] - b[0], d[1] - b[1]];
        const ang = Math.acos((v1[0] * v2[0] + v1[1] * v2[1]) / ((Math.hypot(...v1) * Math.hypot(...v2)) || 1)) * 180 / Math.PI;
        if (ang < 50 || ang > 130) angOk = 0.25;
      }
      const e = edgeSupport(quad, mag, sw, sh, gt), es = 0.6 * e.min + 0.4 * e.mean;
      const score = Math.sqrt(af) * Math.pow(rect, 4) * (0.12 + 0.88 * es) * angOk * (1 - 0.1 * e.nBorder);
      cands.push({ mi, score, af, rect, es, quad: quad.map(p => [p[0] / sc, p[1] / sc]) });
      if (score > bestScore) { bestScore = score; best = quad; }
      }
    }
  }
  if (!best || bestScore < 0.12) return { quad: defaultQuad(w, h), found: false };
  return { quad: best.map(p => [p[0] / sc, p[1] / sc]), found: true, score: bestScore, cands };
}

/* ---------- OCR（Tesseract.js を同梱・端末内で実行） ---------- */

const abs = p => new URL(p, document.baseURI).href;
let ocrWorker = null, ocrProgress = () => {};

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
    document.head.appendChild(s);
  });
}

async function getOcrWorker() {
  if (ocrWorker) return ocrWorker;
  if (!window.Tesseract) await loadScript(abs('vendor/tesseract.min.js'));
  ocrWorker = await Tesseract.createWorker('jpn+eng', 1, {
    workerPath: abs('vendor/worker.min.js'),
    corePath: abs('vendor'),
    langPath: abs('vendor/lang'),
    workerBlobURL: false,
    logger: m => { if (m.status === 'recognizing text') ocrProgress(m.progress); },
  });
  return ocrWorker;
}

async function stopOcr() {
  if (ocrWorker) { try { await ocrWorker.terminate(); } catch (e) {} ocrWorker = null; }
}

// 日本語は文字の間の余計な空白を除く
const CJK = '\\u3000-\\u9fff\\uff00-\\uffef';
const tidy = t => t.replace(new RegExp(`([${CJK}]) +(?=[${CJK}])`, 'g'), '$1').trim();

// 画像(Blob/canvas)を認識して [{text, x0,y0,x1,y1}] （画像のピクセル座標）を返す
async function recognizeLines(image) {
  const w = await getOcrWorker();
  const { data } = await w.recognize(image, {}, { blocks: true });
  let lines = data.lines;
  if (!lines && data.blocks) {
    lines = [];
    for (const b of data.blocks) for (const p of b.paragraphs || []) for (const l of p.lines || []) lines.push(l);
  }
  return (lines || [])
    .map(l => ({ text: tidy(l.text || ''), x0: l.bbox.x0, y0: l.bbox.y0, x1: l.bbox.x1, y1: l.bbox.y1 }))
    .filter(l => l.text && l.x1 > l.x0 && l.y1 > l.y0);
}

/* ---------- PDF 生成（JPEG + 透明テキスト層） ---------- */

const hex16 = s => { let o = ''; for (let i = 0; i < s.length; i++) o += s.charCodeAt(i).toString(16).padStart(4, '0'); return o; };

// pages: [{ blob(JPEG), w, h, lines? }]
async function buildPdf(pages, paper) {
  const enc = new TextEncoder();
  const chunks = [], offsets = [];
  let pos = 0;
  const push = d => { const b = typeof d === 'string' ? enc.encode(d) : d; chunks.push(b); pos += b.length; };
  const begin = id => { offsets[id] = pos; push(`${id} 0 obj\n`); };
  const n = pages.length;
  const f = v => v.toFixed(2);
  const FIRST = 7; // 1:Catalog 2:Pages 3:Type0 4:CIDFont 5:Descriptor 6:ToUnicode, 以降ページ

  push('%PDF-1.4\n');
  begin(1); push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2);
  push(`<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${FIRST + 2 + 3 * i} 0 R`).join(' ')}] >>\nendobj\n`);
  // 非埋め込みの透明テキスト用フォント（描画されないので代替フォントで十分、検索・コピー用）
  begin(3); push('<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>\nendobj\n');
  begin(4); push('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /DW 1000 /CIDToGIDMap /Identity >>\nendobj\n');
  begin(5); push('<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>\nendobj\n');
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <0000> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end';
  begin(6); push(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream\nendobj\n`);

  for (let i = 0; i < n; i++) {
    const cv = { width: pages[i].w, height: pages[i].h }, jpg = new Uint8Array(await pages[i].blob.arrayBuffer());
    const imgId = FIRST + 3 * i, ctId = FIRST + 1 + 3 * i, pgId = FIRST + 2 + 3 * i;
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

    let content = `q ${f(dw)} 0 0 ${f(dh)} ${f(x)} ${f(y)} cm /Im0 Do Q`;
    const k = dw / cv.width;
    for (const l of pages[i].lines || []) {
      const fs = Math.max(2, (l.y1 - l.y0) * k * 0.85);
      const nat = l.text.length * fs;                 // DW=1000 → 1文字=1em
      const tz = Math.max(1, Math.min(1000, 100 * (l.x1 - l.x0) * k / nat));
      const tx = x + l.x0 * k, ty = y + dh - l.y1 * k + (l.y1 - l.y0) * k * 0.2;
      content += `\nBT 3 Tr /F1 ${f(fs)} Tf ${f(tz)} Tz 1 0 0 1 ${f(tx)} ${f(ty)} Tm <${hex16(l.text)}> Tj ET`;
    }
    const clen = enc.encode(content).length;
    begin(ctId); push(`<< /Length ${clen} >>\nstream\n${content}\nendstream\nendobj\n`);
    begin(pgId);
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(pw)} ${f(ph)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${ctId} 0 R >>\nendobj\n`);
  }

  const xref = pos, total = FIRST + 3 * n;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let id = 1; id < total; id++) push(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

/* ---------- ファイル保存 ----------
   優先順: ① 指定した保存先フォルダ(パソコン) → ② 公開ページのダウンロード機能 → ③ 共有シート(スマホ) → ④ 通常のダウンロード */

let saveDir = null;      // 保存先フォルダのハンドル（File System Access API）
let askTap = null;       // 「準備できました」ボタンを出して、タップを待つ（UI側で設定）

const DB = 'scanpdf', STORE = 'kv';
function idb(mode, fn) {
  return new Promise((res, rej) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => rej(open.error);
    open.onsuccess = () => {
      try {
        const tx = open.result.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => res(req && req.result); tx.onerror = () => rej(tx.error);
      } catch (e) { rej(e); }
    };
  });
}
const loadSaveDir = () => idb('readonly', st => st.get('dir')).catch(() => null);
const storeSaveDir = h => idb('readwrite', st => h ? st.put(h, 'dir') : st.delete('dir')).catch(() => {});

// 同名ファイルがあれば -1, -2… を付けて上書きを避ける
async function uniqueName(dir, name) {
  const dot = name.lastIndexOf('.'), base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 0; i < 1000; i++) {
    const cand = i ? `${base}-${i}${ext}` : name;
    try { await dir.getFileHandle(cand); } catch (e) { if (e.name === 'NotFoundError') return cand; throw e; }
  }
  return name;
}

async function writeToDir(files) {
  if (!saveDir) return false;
  let perm = await saveDir.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') perm = await saveDir.requestPermission({ mode: 'readwrite' });
  if (perm !== 'granted') return false;
  for (const f of files) {
    const fh = await saveDir.getFileHandle(await uniqueName(saveDir, f.name), { create: true });
    const w = await fh.createWritable(); await w.write(f.blob); await w.close();
  }
  return true;
}

async function saveFiles(files /* [{blob,name}] */) {
  // ① 保存先フォルダ
  if (saveDir) {
    try { if (await writeToDir(files)) return 'folder'; } catch (e) { console.warn('folder save failed', e); }
  }
  // ② Claude の公開ページ内ではダウンロード機能を使う
  if (window.claude && window.claude.use) {
    const dl = await window.claude.use('downloads').catch(() => null);
    if (dl) { for (const f of files) await dl.save({ filename: f.name, data: f.blob }); return 'saved'; }
  }
  // ③ 共有シート（iPhone では「“ファイル”に保存」「画像を保存」が選べる）
  const fl = files.map(f => new File([f.blob], f.name, { type: f.blob.type }));
  if (navigator.canShare && navigator.canShare({ files: fl })) {
    try { await navigator.share({ files: fl }); return 'shared'; }
    catch (e) {
      if (e.name === 'AbortError') return 'cancel';
      // 変換に時間がかかると、ブラウザが「ユーザー操作の直後ではない」として共有を拒否する。
      // その場合は確認画面を出し、そのボタンのタップで改めて共有を開く
      if (e.name === 'NotAllowedError' && askTap) {
        if (!(await askTap(files.length))) return 'cancel';
        try { await navigator.share({ files: fl }); return 'shared'; }
        catch (e2) { if (e2.name === 'AbortError') return 'cancel'; }
      }
    }
  }
  // ④ 通常のダウンロード
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    await new Promise(r => setTimeout(r, 300));
  }
  return 'downloaded';
}

/* ---------- アプリ本体（UI） ---------- */

if (typeof document !== 'undefined' && document.getElementById('home')) {
  const $ = id => document.getElementById(id);
  const pages = [];                // { src, quad, filter, out, thumb, ocr }
  let cur = null, editIndex = -1;
  let view = { s: 1, ox: 0, oy: 0, fit: 1, dpr: 1 };
  let drag = -1, grab = [0, 0], previewing = false;
  const ptrs = new Map();          // 押されているポインタ
  let pinch = null, panLast = null;

  let toastTimer;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3200);
  }
  const setBusy = m => { $('busyMsg').textContent = m || '処理中…'; };
  const busy = async (fn, msg) => {
    setBusy(msg);
    $('busy').classList.add('on');
    await new Promise(r => setTimeout(r, 30));
    try { return await fn(); } finally { $('busy').classList.remove('on'); }
  };
  const show = id => {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === id));
    if (id === 'editor') requestAnimationFrame(() => { layout(true); });
  };

  /* --- ホーム --- */
  function renderHome() {
    const grid = $('grid');
    grid.innerHTML = '';
    $('count').textContent = pages.length ? `${pages.length}ページ` : '';
    $('save').disabled = !pages.length;
    if (!pages.length) {
      grid.innerHTML = '<div class="empty"><b>書類を撮影して、きれいなPDFに</b><br>下の「撮影」「写真を選ぶ」「フォルダ」から始めましょう<br>斜めに撮ってもOK。四隅を自動で補正します</div>';
      return;
    }
    pages.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'card';
      el.innerHTML = `${p.found === false ? '<div class="warn">要確認</div>' : ''}<img alt=""><div class="row"><span>${i + 1}</span><span><button data-a="l">◀</button> <button data-a="r">▶</button> <button data-a="j">JPG</button> <button class="danger" data-a="d">🗑</button></span></div>`;
      el.querySelector('img').src = p.thumb;
      el.querySelector('img').onclick = () => openEditor(p, i);
      el.querySelector('[data-a=l]').onclick = () => { if (i > 0) { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; renderHome(); } };
      el.querySelector('[data-a=r]').onclick = () => { if (i < pages.length - 1) { [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]]; renderHome(); } };
      el.querySelector('[data-a=j]').onclick = () => exportJpeg([p], i);
      el.querySelector('[data-a=d]').onclick = () => { pages.splice(i, 1); renderHome(); toast('削除しました'); };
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

  const baseName = f => f.name.replace(/\.[^.]+$/, '');

  // 補正 → JPEG(Blob) と サムネイルにして保持する（canvas は残さない）
  async function finalizePage(p, src) {
    const out = applyFilter(warpQuad(src, p.quad), p.filter);
    const t = document.createElement('canvas'), k = 360 / Math.max(out.width, out.height);
    t.width = Math.max(1, Math.round(out.width * k)); t.height = Math.max(1, Math.round(out.height * k));
    t.getContext('2d').drawImage(out, 0, 0, t.width, t.height);
    p.blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.9));
    p.w = out.width; p.h = out.height; p.ocr = null;
    p.thumb = t.toDataURL('image/jpeg', 0.7);
  }

  async function onFiles(files) {
    for (const file of files) {
      let src;
      try { src = await busy(() => loadFile(file), '読み込み中…'); } catch (e) { toast('画像を読み込めませんでした'); continue; }
      const { quad, found } = await busy(() => detectQuad(src), '書類を検出中…');
      const page = { file, name: baseName(file), src, quad, filter: $('defFilter').value, found };
      await new Promise(res => openEditor(page, -1, res));
    }
  }

  // フォルダ内の画像をまとめて自動変換（検出できなかったものは「要確認」印を付ける）
  async function onFolder(all) {
    const isImg = f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|gif|heic|heif|avif)$/i.test(f.name);
    const files = all.filter(isImg).sort((a, b) =>
      (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, 'ja', { numeric: true }));
    if (!files.length) { toast('フォルダに画像がありませんでした'); return; }
    let ok = 0, review = 0, bad = 0;
    $('busy').classList.add('on');
    try {
      for (let i = 0; i < files.length; i++) {
        setBusy(`変換中… ${i + 1}/${files.length}枚\n${files[i].name}`);
        await new Promise(r => setTimeout(r, 20));            // 画面を更新させる
        try {
          const src = await loadFile(files[i]);
          const { quad, found } = detectQuad(src);
          const p = { file: files[i], name: baseName(files[i]), quad, filter: $('defFilter').value, found };
          await finalizePage(p, src);
          pages.push(p); ok++; if (!found) review++;
        } catch (e) { console.error(files[i].name, e); bad++; }
      }
    } finally { $('busy').classList.remove('on'); }
    renderHome();
    toast(`${ok}枚を変換しました` + (review ? `（${review}枚は四隅を検出できず「要確認」）` : '') + (bad ? `／${bad}枚は読み込めませんでした` : ''));
  }
  $('cam').onchange = e => { onFiles([...e.target.files]); e.target.value = ''; };
  $('pick').onchange = e => { onFiles([...e.target.files]); e.target.value = ''; };
  $('dir').onchange = e => { onFolder([...e.target.files]); e.target.value = ''; };

  /* --- エディタ（ズーム・パン・ルーペ） --- */
  let editDone = null;
  async function openEditor(page, index, done) {
    if (!page.src) {
      try { page.src = await busy(() => loadFile(page.file), '読み込み中…'); }
      catch (e) { toast('元の画像を読み込めませんでした'); if (done) done(); return; }
    }
    cur = { src: page.src, quad: page.quad.map(p => p.slice()), filter: page.filter, page };
    editIndex = index; editDone = done || null;
    previewing = false; drag = -1; ptrs.clear(); pinch = null; panLast = null;
    $('preview').style.display = 'none'; $('edit').style.display = 'block';
    $('zoombar').style.display = 'flex';
    $('edPrev').textContent = '確認';
    $('edHint').textContent = page.found === false ? '自動検出できず：角をドラッグ' : '角をドラッグ／ピンチで拡大';
    document.querySelectorAll('#filters .chip').forEach(b => b.classList.toggle('on', b.dataset.f === cur.filter));
    show('editor');
  }

  const cv = $('edit'), ctx = cv.getContext('2d');
  function layout(reset) {
    if (!cur) return;
    const r = $('stage').getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    cv.width = r.width * dpr; cv.height = r.height * dpr;
    const pad = 28;
    const fit = Math.min((r.width - pad * 2) / cur.src.width, (r.height - pad * 2) / cur.src.height);
    if (reset || !view.fit) view = { s: fit, ox: (r.width - cur.src.width * fit) / 2, oy: (r.height - cur.src.height * fit) / 2, fit, dpr };
    else view.dpr = dpr;
    view.w = r.width; view.h = r.height;
    draw();
  }
  const toScreen = p => [view.ox + p[0] * view.s, view.oy + p[1] * view.s];
  const toSrc = (x, y) => [(x - view.ox) / view.s, (y - view.oy) / view.s];

  // 指定した画面座標を固定したまま倍率を変える
  function zoomAt(cx_, cy_, factor) {
    const ns = Math.min(view.fit * 12, Math.max(view.fit * 0.6, view.s * factor));
    const k = ns / view.s;
    view.ox = cx_ - (cx_ - view.ox) * k; view.oy = cy_ - (cy_ - view.oy) * k; view.s = ns;
  }

  function draw() {
    if (!cur) return;
    const { dpr } = view;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur.src, view.ox, view.oy, cur.src.width * view.s, cur.src.height * view.s);
    const pts = cur.quad.map(toScreen);
    ctx.beginPath();
    ctx.rect(0, 0, cv.width / dpr, cv.height / dpr);
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 3; i >= 0; i--) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fill('evenodd');
    ctx.beginPath();
    pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.closePath();
    ctx.strokeStyle = '#5aa9ff'; ctx.lineWidth = 2; ctx.stroke();
    pts.forEach((p, i) => {
      ctx.beginPath(); ctx.arc(p[0], p[1], i === drag ? 5 : 12, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(90,169,255,.35)'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke();
    });
    if (drag >= 0) drawLoupe(pts[drag]);
  }

  // ドラッグ中の角を指で隠さないよう、拡大ルーペを別の場所に出す
  function drawLoupe(p) {
    const R = 62, mag = 3, W = view.w, H = view.h;
    // 基本は左上。ドラッグ中の角がその下にあるときだけ右上へ逃がす
    const inTopLeft = p[0] < R * 2 + 70 && p[1] < R * 2 + 70;
    const cx_ = inTopLeft ? W - R - 10 : R + 10;
    const cy_ = R + 10;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx_, cy_, R, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#000'; ctx.fillRect(cx_ - R, cy_ - R, R * 2, R * 2);
    const sc = view.s * mag, q = cur.quad[drag];
    ctx.drawImage(cur.src, cx_ - q[0] * sc, cy_ - q[1] * sc, cur.src.width * sc, cur.src.height * sc);
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx_, cy_, R, 0, Math.PI * 2);
    ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.lineWidth = 1.5; ctx.strokeStyle = '#ff4d4d';
    ctx.beginPath(); ctx.moveTo(cx_ - 14, cy_); ctx.lineTo(cx_ + 14, cy_); ctx.moveTo(cx_, cy_ - 14); ctx.lineTo(cx_, cy_ + 14); ctx.stroke();
  }

  function pointer(e) { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  const pinchState = () => {
    const [a, b] = [...ptrs.values()];
    return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  };

  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    const pt = pointer(e);
    ptrs.set(e.pointerId, pt);
    if (ptrs.size === 2) { drag = -1; panLast = null; pinch = pinchState(); draw(); return; }
    let best = -1, bd = 46;
    cur.quad.map(toScreen).forEach((p, i) => { const d = Math.hypot(p[0] - pt[0], p[1] - pt[1]); if (d < bd) { bd = d; best = i; } });
    drag = best;
    if (drag >= 0) { const sp = toScreen(cur.quad[drag]); grab = [sp[0] - pt[0], sp[1] - pt[1]]; panLast = null; }
    else panLast = pt;
    draw();
  });
  cv.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    const pt = pointer(e);
    ptrs.set(e.pointerId, pt);
    if (ptrs.size >= 2 && pinch) {
      const n = pinchState();
      zoomAt(pinch.c[0], pinch.c[1], n.d / pinch.d);
      view.ox += n.c[0] - pinch.c[0]; view.oy += n.c[1] - pinch.c[1];
      pinch = n; draw(); return;
    }
    if (drag >= 0) {
      const q = toSrc(pt[0] + grab[0], pt[1] + grab[1]);
      cur.quad[drag] = [Math.min(cur.src.width, Math.max(0, q[0])), Math.min(cur.src.height, Math.max(0, q[1]))];
    } else if (panLast) {
      view.ox += pt[0] - panLast[0]; view.oy += pt[1] - panLast[1]; panLast = pt;
    }
    draw();
  });
  const endPtr = e => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (ptrs.size === 0) { drag = -1; panLast = null; draw(); }
  };
  cv.addEventListener('pointerup', endPtr);
  cv.addEventListener('pointercancel', endPtr);
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const [x, y] = pointer(e);
    zoomAt(x, y, Math.exp(-e.deltaY * 0.0015)); draw();
  }, { passive: false });
  $('zIn').onclick = () => { zoomAt(view.w / 2, view.h / 2, 1.6); draw(); };
  $('zOut').onclick = () => { zoomAt(view.w / 2, view.h / 2, 1 / 1.6); draw(); };
  $('zFit').onclick = () => layout(true);
  window.addEventListener('resize', () => layout(false));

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

  const render = () => applyFilter(warpQuad(cur.src, cur.quad), cur.filter);

  document.querySelectorAll('#filters .chip').forEach(b => b.onclick = async () => {
    cur.filter = b.dataset.f;
    document.querySelectorAll('#filters .chip').forEach(x => x.classList.toggle('on', x === b));
    if (previewing) await showPreview();
  });

  async function showPreview() {
    if (!isConvex(cur.quad)) { toast('四隅の順番がねじれています。位置を調整してください'); return false; }
    await busy(() => { $('preview').src = render().toDataURL('image/jpeg', 0.8); }, '補正中…');
    $('edit').style.display = 'none'; $('zoombar').style.display = 'none'; $('preview').style.display = 'block';
    previewing = true; $('edPrev').textContent = '直す';
    return true;
  }
  $('edPrev').onclick = async () => {
    if (previewing) {
      previewing = false;
      $('preview').style.display = 'none'; $('edit').style.display = 'block'; $('zoombar').style.display = 'flex';
      $('edPrev').textContent = '確認'; layout(false);
    } else await showPreview();
  };
  $('edAuto').onclick = async () => {
    if (previewing) await $('edPrev').onclick();
    const r = await busy(() => detectQuad(cur.src), '書類を検出中…');
    cur.quad = r.quad; draw();
    $('edHint').textContent = r.found ? '自動検出しました' : '検出できませんでした';
  };
  function closeEditor() { if (cur && cur.page) cur.page.src = null; show('home'); renderHome(); if (editDone) { const d = editDone; editDone = null; d(); } }
  $('edCancel').onclick = closeEditor;
  $('edDone').onclick = async () => {
    if (!isConvex(cur.quad)) { toast('四隅の順番がねじれています。位置を調整してください'); return; }
    await busy(async () => {
      const p = cur.page;
      Object.assign(p, { quad: cur.quad, filter: cur.filter, found: true });
      await finalizePage(p, cur.src);
      if (editIndex >= 0) pages[editIndex] = p; else pages.push(p);
    }, '補正中…');
    closeEditor();
  };

  /* --- JPEG 保存 --- */
  const stamp = () => new Date().toISOString().slice(0, 10);
  async function exportJpeg(list, startIndex) {
    const files = [];
    await busy(async () => {
      for (let i = 0; i < list.length; i++) {
        const p = list[i], no = String((startIndex ?? i) + 1).padStart(2, '0');
        let name = p.name ? `${p.name}.jpg` : `scan-${stamp()}-${no}.jpg`;
        if (files.some(f => f.name === name)) name = name.replace(/\.jpg$/, `-${i + 1}.jpg`);   // 同名は連番で区別
        files.push({ blob: p.blob, name });
      }
    }, 'JPEGを作成中…');
    try { const r = await saveFiles(files); if (r !== 'cancel') toast(r === 'folder' ? `JPEG ${files.length}枚を「${saveDir.name}」に保存しました` : `JPEGを${files.length}枚保存しました`); }
    catch (e) { toast('保存できませんでした'); }
  }

  /* --- 保存（形式はラジオボタンで選択） --- */
  const fmt = () => document.querySelector('input[name=fmt]:checked').value;
  const syncFmt = () => { $('pdfOpts').style.display = fmt() === 'pdf' ? 'flex' : 'none'; $('save').textContent = fmt() === 'pdf' ? 'PDFで保存する' : 'JPEGで保存する'; };
  document.querySelectorAll('input[name=fmt]').forEach(r => r.onchange = syncFmt);
  $('save').onclick = () => fmt() === 'pdf' ? savePdf() : exportJpeg(pages);
  syncFmt();

  // 保存先フォルダ（パソコンの Chrome / Edge）。公開ページの枠内（claude.ai）では使えないので隠す
  const canPickDir = 'showDirectoryPicker' in window && !window.claude && window.top === window;
  if (canPickDir) {
    $('dirRow').style.display = 'flex';
    const showDir = () => { $('dirName').textContent = saveDir ? `「${saveDir.name}」` : '指定なし（ブラウザの保存先）'; $('clearDir').style.display = saveDir ? '' : 'none'; };
    $('pickDir').onclick = async () => {
      try { saveDir = await window.showDirectoryPicker({ id: 'scanpdf', mode: 'readwrite' }); storeSaveDir(saveDir); showDir(); toast(`保存先を「${saveDir.name}」にしました`); }
      catch (e) { if (e.name !== 'AbortError') toast('フォルダを選べませんでした'); }
    };
    $('clearDir').onclick = () => { saveDir = null; storeSaveDir(null); showDir(); };
    loadSaveDir().then(h => { if (h) { saveDir = h; } showDir(); });
    showDir();
  }

  // iPhone / iPad: 共有シートの使い方を案内
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) $('iosHint').style.display = 'block';

  // 共有シートが「操作の直後でない」と拒否されたとき、ボタンをタップしてもらう確認画面
  askTap = n => new Promise(res => {
    $('readyMsg').textContent = `${n}件のファイルができました。下のボタンを押して保存・共有してください。`;
    $('ready').classList.add('on');
    const done = v => { $('ready').classList.remove('on'); res(v); };
    $('readyGo').onclick = () => done(true);
    $('readyNo').onclick = () => done(false);
  });

  /* --- PDF 出力（OCR は任意） --- */
  async function savePdf() {
    const useOcr = $('ocr').checked;
    let blob;
    try {
      blob = await busy(async () => {
        if (useOcr) {
          try {
            for (let i = 0; i < pages.length; i++) {
              if (pages[i].ocr) continue;
              ocrProgress = p => setBusy(`文字を認識中… ${i + 1}/${pages.length}ページ ${Math.round(p * 100)}%`);
              setBusy(`文字認識の準備中… ${i + 1}/${pages.length}ページ`);
              pages[i].ocr = await recognizeLines(pages[i].blob);
            }
          } finally { await stopOcr(); }
        }
        setBusy('PDFを作成中…');
        return buildPdf(pages.map(p => ({ blob: p.blob, w: p.w, h: p.h, lines: useOcr ? p.ocr : null })), $('paper').value);
      }, '準備中…');
    } catch (e) {
      console.error(e);
      toast('文字認識に失敗しました。OCRをオフにして再試行してください');
      return;
    }
    try { const r = await saveFiles([{ blob, name: `scan-${stamp()}.pdf` }]); if (r !== 'cancel') toast(r === 'folder' ? `PDFを「${saveDir.name}」に保存しました` : 'PDFを保存しました'); }
    catch (e) { toast('保存をキャンセルしました'); }
  }

  // Claude の公開ページ内では学習データを配信できないため OCR は隠す（Pages 版で利用可）
  if (window.claude) $('ocr').closest('.ck').style.display = 'none';
  renderHome();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
