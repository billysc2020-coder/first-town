// 自動検出の精度ベンチ。合成した難しい場面で、旧版(5f98aa8)と現行の四隅の誤差を比較する。
// 実行: npm i -g playwright 済みの環境で  NODE_PATH=$(npm root -g) node tools/bench-detect.js
// 使い方: node bench.js  （docs/app.js の detectQuad と、git の旧版 detectQuadOld を比較）
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), cp = require('child_process');
const root = path.join(__dirname, '..', 'docs');
const srv = http.createServer((q, r) => { const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, {'content-type': f.endsWith('.js')?'text/javascript':f.endsWith('.html')?'text/html':'application/octet-stream'}); r.end(d); } }); }).listen(8768);
const old = cp.execSync(`git -C ${path.join(__dirname, '..')} show 5f98aa8:docs/app.js`).toString();
const oldFn = old.slice(old.indexOf('function detectQuad('), old.indexOf('/* ---------- OCR')).replace('function detectQuad(', 'function detectQuadOld(');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 390, height: 780 } });
  p.on('pageerror', e => console.log('PAGEERR', e.message));
  await p.goto('http://localhost:8768/');
  await p.addScriptTag({ content: oldFn });
  const res = await p.evaluate(() => { globalThis.__dbg = true;
    let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const W = 1200, H = 900;
    const cases = {
      '暗い机': { bg: '#2e2a26', paper: '#f2efe6' },
      '明るい机(白い紙)': { bg: '#cfcac0', paper: '#f7f6f2' },
      '木目の机': { bg: 'wood', paper: '#f3f0e8' },
      '紙に強い影': { bg: '#6b5f52', paper: '#efece2', shadow: true },
      '指が写り込む': { bg: '#3a332c', paper: '#f4f1e8', finger: true },
      '低コントラスト(弱い影)': { bg: '#c4bfb4', paper: '#eceae2', shadow: 0.12 },
      '低コントラスト(極端)': { bg: '#b9b4aa', paper: '#e9e6dd', shadow: true },
      '書類が下にはみ出す(木の机)': { bg: 'wood', paper: '#dfe0dc', cut: true },
      '照明ムラの木の机+はみ出す書類': { bg: 'wood', paper: '#cfd1cc', cut: true, glare: true },
      '机の反射の筋+青みの紙': { bg: 'wood', paper: '#dfe3ea', streaks: true, glare: true },
      '背景ノイズ+汚れ': { bg: 'noise', paper: '#efe9d8', stain: true },
    };
    function scene(o) {
      const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
      if (o.bg === 'wood') { x.fillStyle = '#8a6a48'; x.fillRect(0, 0, W, H); for (let i = 0; i < 160; i++) { x.strokeStyle = `rgba(${40+rnd()*60|0},${25+rnd()*40|0},10,.35)`; x.lineWidth = 1 + rnd() * 3; x.beginPath(); const y0 = rnd() * H; x.moveTo(0, y0); x.bezierCurveTo(W * .3, y0 + rnd() * 40 - 20, W * .6, y0 + rnd() * 40 - 20, W, y0 + rnd() * 30 - 15); x.stroke(); } }
      else if (o.bg === 'noise') { x.fillStyle = '#7d8a7a'; x.fillRect(0, 0, W, H); for (let i = 0; i < 2500; i++) { x.fillStyle = `rgba(${rnd()*255|0},${rnd()*255|0},${rnd()*255|0},.35)`; x.fillRect(rnd() * W, rnd() * H, 6 + rnd() * 30, 2 + rnd() * 10); } }
      else { x.fillStyle = o.bg; x.fillRect(0, 0, W, H); }
      if (o.glare) { const g = x.createLinearGradient(0, H * .75, W * .9, 0); g.addColorStop(0, 'rgba(255,225,170,0)'); g.addColorStop(.6, 'rgba(255,225,170,.35)'); g.addColorStop(1, 'rgba(255,230,180,.6)'); x.fillStyle = g; x.fillRect(0, 0, W, H); }
      // ランダムな透視四角形
      const cx = W / 2 + (rnd() - .5) * 80, cy = H / 2 + (rnd() - .5) * 60, rw = 330 + rnd() * 90, rh = 270 + rnd() * 80;
      const j = () => (rnd() - .5) * 120;
      const q = o.cut ? [[240 + j() / 6, 230 + j() / 6], [1000 + j() / 6, 215 + j() / 6], [1030 + j() / 6, 1150], [225 + j() / 6, 1150]] : [[cx - rw + j(), cy - rh + j()], [cx + rw + j(), cy - rh + j()], [cx + rw + j(), cy + rh + j()], [cx - rw + j(), cy + rh + j()]];
      x.save(); x.shadowColor = 'rgba(0,0,0,.35)'; x.shadowBlur = 25; x.fillStyle = o.paper;
      x.beginPath(); q.forEach((p, i) => i ? x.lineTo(...p) : x.moveTo(...p)); x.closePath(); x.fill(); x.restore();
      x.save(); x.beginPath(); q.forEach((p, i) => i ? x.lineTo(...p) : x.moveTo(...p)); x.closePath(); x.clip();
      // 文字
      x.fillStyle = '#222'; for (let i = 0; i < 14; i++) { x.fillRect(q[0][0] + 60 + (i%3)*10, q[0][1] + 70 + i * 38, 350 + rnd() * 250, 9); }
      if (o.shadow) { const g = x.createLinearGradient(q[0][0], q[0][1], q[2][0], q[2][1]); g.addColorStop(0, 'rgba(0,0,0,0)'); const a = o.shadow === true ? 1 : o.shadow; g.addColorStop(.55, `rgba(0,0,0,${.08*a})`); g.addColorStop(1, `rgba(0,0,0,${.42*a})`); x.fillStyle = g; x.fillRect(0, 0, W, H); }
      if (o.stain) { for (let i = 0; i < 6; i++) { x.fillStyle = 'rgba(120,90,50,.25)'; x.beginPath(); x.ellipse(cx + (rnd()-.5)*rw, cy + (rnd()-.5)*rh, 25 + rnd()*50, 20 + rnd()*40, 0, 0, 7); x.fill(); } }
      x.restore();
      if (o.streaks) { // 机の木目に映った反射: 紙の上辺から写真の上端へ伸びる低彩度の明るい帯
        x.fillStyle = 'rgba(214,218,224,.9)';
        for (const sx of [q[0][0] + 70, q[0][0] + 230]) { x.beginPath(); x.moveTo(sx, 0); x.lineTo(sx + 38, 0); x.lineTo(sx + 60, q[0][1] + 8); x.lineTo(sx + 22, q[0][1] + 8); x.closePath(); x.fill(); }
      }
      if (o.finger) { x.fillStyle = '#c99a7a'; x.beginPath(); const e = rnd() < .5 ? q[0] : q[2]; x.ellipse(e[0] + (e === q[0] ? -20 : 20), e[1] + (e === q[0] ? 60 : -60), 40, 95, e === q[0] ? .3 : .3, 0, 7); x.fill(); }
      // ノイズ
      const id = x.getImageData(0, 0, W, H), d = id.data; for (let i = 0; i < d.length; i += 4) { const n = (rnd() - .5) * 14; d[i] += n; d[i+1] += n; d[i+2] += n; } x.putImageData(id, 0, 0);
      if (o.cut) { // 画像の外にはみ出した下側の角は、画像の下端との交点を正解とする
        const at = (a, b) => [a[0] + (b[0] - a[0]) * ((H - 1 - a[1]) / (b[1] - a[1])), H - 1];
        return { c, q: [q[0], q[1], at(q[1], q[2]), at(q[0], q[3])] };
      }
      return { c, q };
    }
    const err = (a, q) => a.reduce((s, p, i) => s + Math.hypot(p[0] - q[i][0], p[1] - q[i][1]), 0) / 4;
    const out = {};
    for (const [name, o] of Object.entries(cases)) {
      const r = { oldE: [], newE: [] };
      for (let k = 0; k < 12; k++) {
        const s = scene(o);
        r.oldE.push(err(detectQuadOld(s.c).quad, s.q));
        const dn = detectQuad(s.c); r.newE.push(err(dn.quad, s.q)); if (r.newE[r.newE.length-1] > 25) (r.dbg = r.dbg || []).push(`found=${dn.found} ` + (dn.cands||[]).map(c => `m${c.mi} sc${c.score.toFixed(2)} af${c.af.toFixed(2)} rect${c.rect.toFixed(2)} es${c.es.toFixed(2)} err${err(c.quad, s.q).toFixed(0)}`).join(' | '));
      }
      out[name] = r;
    }
    return out;
  });
  const ok = v => v < 25; // 25px(画像長辺1200の約2%)以内なら「ほぼ正解」
  console.log('場面'.padEnd(14), '旧: 平均誤差px / 成功率', '   新: 平均誤差px / 成功率');
  let to = 0, tn = 0, n = 0;
  for (const [k, r] of Object.entries(res)) {
    const m = a => a.reduce((x, y) => x + y, 0) / a.length;
    const so = r.oldE.filter(ok).length, sn = r.newE.filter(ok).length; to += so; tn += sn; n += r.oldE.length;
    console.log(k.padEnd(14), m(r.oldE).toFixed(1).padStart(7), `${so}/${r.oldE.length}`.padStart(8), '   ', m(r.newE).toFixed(1).padStart(7), `${sn}/${r.newE.length}`.padStart(8));
  }
  for (const [k, r] of Object.entries(res)) if (r.dbg && (k==='指が写り込む'||k.startsWith('低コントラスト'))) console.log(k, '\n  '+r.dbg.slice(0,4).join('\n  '));
  console.log('合計成功率', `旧 ${to}/${n}`, `新 ${tn}/${n}`);
  await b.close(); srv.close();
})();
