/* ==========================================================================
   SECTION 08 — AUTO LAYOUT
   Every image is modelled as a "padded box": its outside footprint (frame + outside caption +
   rotation) grown by its own padding. For a frame aspect a' the box obeys W = α·H + β, where α and β
   come from a linearisation of Model.footprint (exact when there is no caption or rotation).
   Boxes are composed in slicing trees: rows, grids, masonry columns and random collages. Padded
   boxes touch, so the gap between two images is the sum of their facing paddings. The layout region
   is the content rect grown by the smallest padding on each side, so padding never pushes against
   the margins. Locked-position images are fixed obstacles; the free
   space around them is split into rectangles. Candidates are scored, then realised and checked
   against the real geometry: margins, padding conflicts and minimum size.
   ========================================================================== */
const AutoLayout = (() => {
  const DEF = { algo: 'rows', order: 'reading', mode: 'fill', valign: 'top', gridCols: 0, gridRows: 0, gridFill: false, cols: 0, seed: 1 };
  const ALGOS = ['rows', 'grid', 'masonry', 'collage'];
  const ALGO_LABEL = { rows: 'Rows', grid: 'Grid', masonry: 'Columns', collage: 'Collage' };
  const TOL = 0.5;
  // Layout = the order the images are placed in; the style then decides rows / columns / cells
  const ORDERS = [
    ['reading', 'Reading order', 'Keep the current order: left → right, top → bottom'],
    ['random', 'Random', 'A random order; 🔀 shuffles it again'],
  ];
  const st = { inited: false, base: null, res: null, liveCur: null, optsKey: '', applying: false, timer: null, statusEl: null };

  function opts() {
    const s = App.proj.settings;
    if (!s.al || typeof s.al !== 'object') s.al = {};
    for (const k in DEF) if (s.al[k] === undefined) s.al[k] = DEF[k];
    delete s.al.scope; // the old All / Selected / + Unplaced option was removed
    delete s.al.autoCrop; delete s.al.maxCrop; // the old Auto-crop / Max crop options were removed
    if (!ALGOS.includes(s.al.algo)) s.al.algo = DEF.algo; // the old 'Best' style was removed
    if (s.al.order === 'keep' || s.al.order === 'optimize') s.al.order = 'reading'; // the old Keep order / Optimize toggle
    if (!ORDERS.some(([v]) => v === s.al.order)) s.al.order = DEF.order;
    s.al.mode = 'fill'; s.al.valign = 'top'; // the Size and Vertical options were removed: always fill the page, start at the top
    return s.al;
  }

  /* ---------------- leaf model ---------------- */
  const sameCrop = (a, b) => a && b && ['x', 'y', 'w', 'h'].every(k => Math.abs(a[k] - b[k]) < 1e-4);
  function baseCrop(it) {
    if (it.autoCrop && it.autoCrop.set && sameCrop(it.crop, it.autoCrop.set)) return { ...it.autoCrop.base };
    return { ...(it.crop || { x: 0, y: 0, w: 1, h: 1 }) };
  }
  function fpRel(L, w, h) { const c = L.clone; c.x = 0; c.y = 0; c.w = w; c.h = h; return Model.footprint(c); }
  function linearize(L, w, h) {
    w = Math.max(w, 6); h = Math.max(h, 6);
    let p = 1, q = 0, r0 = 0, t = 0, u = 1, v0 = 0;
    if (L.decor) {
      const f0 = fpRel(L, w, h), dw = w * 0.02, dh = h * 0.02;
      const f1 = fpRel(L, w + dw, h), f2 = fpRel(L, w, h + dh);
      p = (f1.w - f0.w) / dw; t = (f1.h - f0.h) / dw; q = (f2.w - f0.w) / dh; u = (f2.h - f0.h) / dh;
      r0 = f0.w - p * w - q * h; v0 = f0.h - t * w - u * h;
    }
    L.p = p; L.q = q; L.t = t; L.u = u;
    L.r = r0 + L.pad.l + L.pad.r; L.v = v0 + L.pad.t + L.pad.b;
    return L;
  }
  function makeLeaf(it, proj) {
    const photo = App.photo(it.photoId);
    const base = baseCrop(it);
    const clone = deepClone(it); clone.crop = base;
    let a = photo && photo.w ? Model.cropAspect(clone, photo) : it.w / it.h;
    if (!isFinite(a) || a <= 0) a = 1;
    const L = {
      it, photo, base, a, clone, pad: Model.effPadding(it, proj), fixed: !!it.lockSize, feature: !!it.feature,
      minS: Model.minSizeOf(it, proj),
      decor: (Model.captionOn(it) && !String(it.caption.position).startsWith('overlay')) || !!it.rot,
    };
    if (L.fixed) { const f = fpRel(L, it.w, it.h); L.W0 = f.w + L.pad.l + L.pad.r; L.H0 = f.h + L.pad.t + L.pad.b; }
    // linearise around a size typical for the page; refined in pass 2 at the realised size
    const s0 = Math.max(it.w, it.h, 72);
    return linearize(L, a >= 1 ? s0 : s0 * a, a >= 1 ? s0 / a : s0);
  }
  /** α, β of a leaf for crop factor s (frame aspect a·s) */
  function ab(L, s) {
    if (L.fixed) return [L.W0 / L.H0, 0];
    const A = L.a * s, den = Math.max(L.t * A + L.u, 1e-6);
    const al = Math.max((L.p * A + L.q) / den, 1e-6);
    return [al, L.r - al * L.v];
  }
  /** frame size of a leaf inside its padded box */
  function frameIn(L, s, bw, bh) {
    if (L.fixed) return { w: L.it.w, h: L.it.h };
    const A = L.a * s;
    const h1 = (bh - L.v) / Math.max(L.t * A + L.u, 1e-6), h2 = (bw - L.r) / Math.max(L.p * A + L.q, 1e-6);
    const h = Math.min(h1, h2);
    return { w: A * h, h };
  }

  /* ---------------- slicing trees ---------------- */
  function evalT(n, L, P) {
    if (n.k === 'L') { const r = ab(L[n.i], P[n.i]); n.al = r[0]; n.be = r[1]; return n; }
    for (const c of n.c) evalT(c, L, P);
    if (n.k === 'H') { let a = 0, b = 0; for (const c of n.c) { a += c.al; b += c.be; } n.al = a; n.be = b; }
    else { let inv = 0, bi = 0; for (const c of n.c) { inv += 1 / c.al; bi += c.be / c.al; } n.al = 1 / inv; n.be = n.al * bi; }
    return n;
  }
  function place(n, x, y, W, H, out) {
    if (n.k === 'L') { out[n.i] = { x, y, w: W, h: H }; return; }
    if (n.k === 'H') { let cx = x; for (const c of n.c) { const cw = c.al * H + c.be; place(c, cx, y, cw, H, out); cx += cw; } }
    else { let cy = y; for (const c of n.c) { const ch = (W - c.be) / c.al; place(c, x, cy, W, ch, out); cy += ch; } }
  }
  function fitTree(root, R, valign, out) {
    let W = R.w, H = (R.w - root.be) / root.al;
    if (H > R.h) { H = R.h; W = root.al * R.h + root.be; }
    const x = R.x + (R.w - W) / 2;
    if (valign === 'spread' && root.k === 'V' && root.c.length > 1 && R.h - H > TOL) {
      const gap = (R.h - H) / (root.c.length - 1); let cy = R.y;
      for (const c of root.c) { const ch = (W - c.be) / c.al; place(c, x, cy, W, ch, out); cy += ch + gap; }
    } else place(root, x, valign === 'top' ? R.y : R.y + (R.h - H) / 2, W, H, out);
  }
  const leafN = i => ({ k: 'L', i });
  const node = (k, c) => c.length === 1 ? c[0] : { k, c };

  /** find s in [lo,hi] with f(s) = target for increasing f (clamped) */
  function bisect(f, lo, hi, target) {
    if (hi / lo < 1.0001) return lo;
    if (f(lo) >= target) return lo;
    if (f(hi) <= target) return hi;
    let a = Math.log(lo), b = Math.log(hi);
    for (let k = 0; k < 30; k++) { const m = (a + b) / 2; if (f(Math.exp(m)) < target) a = m; else b = m; }
    return Math.exp((a + b) / 2);
  }
  function setS(ids, L, P, s) { for (const i of ids) if (!L[i].fixed) P[i] = s; }

  /* ---------------- algorithms: each returns plans {run(L,P,out)} ---------------- */
  function rowsPlans(idx, R, L, o, sr) {
    const n = idx.length, plans = [];
    const A = [0], B = [0];
    idx.forEach((i, k) => { const r = ab(L[i], 1); A.push(A[k] + r[0]); B.push(B[k] + r[1]); });
    const Hrow = (i, j) => (R.w - (B[j] - B[i])) / (A[j] - A[i]);
    const kmax = Math.min(n, 20);
    for (let k = 1; k <= kmax; k++) {
      const target = R.h / k;
      // dp[r][j]: best over the first j items split into r rows; compact maximises the smallest row height
      const dp = [], cut = [];
      for (let r = 0; r <= k; r++) { dp.push(new Float64Array(n + 1).fill(o.mode === 'compact' ? -Infinity : Infinity)); cut.push(new Int32Array(n + 1)); }
      dp[0][0] = o.mode === 'compact' ? Infinity : 0;
      for (let r = 1; r <= k; r++) {
        for (let j = r; j <= n - (k - r); j++) {
          for (let i = r - 1; i < j; i++) {
            const prev = dp[r - 1][i];
            const h = Hrow(i, j);
            if (o.mode === 'compact') {
              if (prev === -Infinity || h <= 0) continue;
              const v = Math.min(prev, h);
              if (v > dp[r][j]) { dp[r][j] = v; cut[r][j] = i; }
            } else {
              if (prev === Infinity || h <= 0) continue;
              const v = prev + Math.log(h / target) ** 2;
              if (v < dp[r][j]) { dp[r][j] = v; cut[r][j] = i; }
            }
          }
        }
      }
      const fin = dp[k][n];
      if (!isFinite(fin) && o.mode !== 'compact') continue;
      if (o.mode === 'compact' && !(fin > 0)) continue;
      const rows = []; let j = n;
      for (let r = k; r >= 1; r--) { const i = cut[r][j]; rows.unshift(idx.slice(i, j)); j = i; }
      plans.push(o.mode === 'compact' ? rowsCompact(rows, R, o) : rowsFill(rows, R, o, sr));
    }
    return plans;
  }
  function rowsFill(rows, R, o, sr) {
    const tree = node('V', rows.map(r => node('H', r.map(leafN))));
    return {
      name: `${rows.length} rows`,
      run(L, P, out) {
        if (sr[1] > sr[0] + 1e-6) {
          const hs = rows.map(r => { let a = 0, b = 0; for (const i of r) { const x = ab(L[i], 1); a += x[0]; b += x[1]; } return (R.w - b) / a; });
          const tot = hs.reduce((s, v) => s + v, 0);
          rows.forEach((r, k) => {
            const h = hs[k] * R.h / tot;
            const s = bisect(s => { let w = 0; for (const i of r) { const x = ab(L[i], L[i].fixed ? 1 : s); w += x[0] * h + x[1]; } return w; }, sr[0], sr[1], R.w);
            setS(r, L, P, s);
          });
        }
        fitTree(evalT(tree, L, P), R, o.valign, out);
      },
    };
  }
  function rowsCompact(rows, R, o) {
    return {
      name: `${rows.length} rows`,
      run(L, P, out) {
        const rs = rows.map(r => { let a = 0, b = 0; for (const i of r) { const x = ab(L[i], P[i]); a += x[0]; b += x[1]; } return { r, a, b }; });
        let h = R.h / rows.length;
        for (const x of rs) h = Math.min(h, (R.w - x.b) / x.a);
        const block = h * rows.length;
        const gap = o.valign === 'spread' && rows.length > 1 ? (R.h - block) / (rows.length - 1) : 0;
        let y = o.valign === 'top' || gap ? R.y : R.y + (R.h - block) / 2;
        for (const x of rs) {
          let cx = R.x + (R.w - (x.a * h + x.b)) / 2;
          for (const i of x.r) { const v = ab(L[i], P[i]); const w = v[0] * h + v[1]; out[i] = { x: cx, y, w, h }; cx += w; }
          y += h + gap;
        }
      },
    };
  }

  function gridPlans(idx, R, L, o, sr) {
    const n = idx.length, plans = [];
    // Columns × Rows: 0 = automatic. Columns alone → rows as needed; Rows alone → columns as needed;
    // both → that grid, with extra rows added if it has too few cells for every image.
    const gc = o.gridCols > 0 ? Math.min(o.gridCols, n) : 0, gr = o.gridRows > 0 ? Math.min(o.gridRows, n) : 0;
    const cs = gc ? [gc] : gr ? [Math.ceil(n / gr)] : Array.from({ length: Math.min(n, 12) }, (_, k) => k + 1);
    const fillCells = o.gridFill;
    const range = fillCells ? [0.05, 20] : sr;
    for (const c of cs) {
      const r = Math.max(Math.ceil(n / c), gc ? gr : 0);
      plans.push({
        name: `${c} × ${r} grid`,
        run(L, P, out) {
          let cw = R.w / c, ch = R.h / r;
          if (o.mode === 'compact') {
            const as = idx.map(i => { const x = ab(L[i], 1); return (x[0] * 100 + x[1]) / 100; }).sort((a, b) => a - b);
            const ca = as[Math.floor(as.length / 2)];
            cw = Math.min(R.w / c, R.h / r * ca); ch = cw / ca;
          }
          // rows left empty (more cells than images) keep the cell size but aren't drawn: centre the rows in use
          const ru = Math.ceil(n / c), bw = c * cw, bh = ru * ch;
          const x0 = R.x + (R.w - bw) / 2;
          const gap = o.valign === 'spread' && ru > 1 ? (R.h - bh) / (ru - 1) : 0;
          const y0 = o.valign === 'top' || gap ? R.y : R.y + (R.h - bh) / 2;
          idx.forEach((i, k) => {
            const row = Math.floor(k / c), col = k % c;
            const inRow = Math.min(c, n - row * c);
            const cx = x0 + (c - inRow) * cw / 2 + col * cw, cy = y0 + row * (ch + gap);
            if (!L[i].fixed && range[1] > range[0] + 1e-6) P[i] = bisect(s => { const x = ab(L[i], s); return x[0] * ch + x[1]; }, range[0], range[1], cw);
            const x = ab(L[i], P[i]);
            const H = Math.min(ch, (cw - x[1]) / x[0]), W = x[0] * H + x[1];
            out[i] = { x: cx + (cw - W) / 2, y: cy + (ch - H) / 2, w: W, h: H };
          });
          if (!fillCells) growAboutCentres(idx, L, P, out, R);
        },
      });
    }
    return plans;
  }
  /**
   * Grid: grow every image about its cell centre, all at the same relative rate, until its padded box
   * touches another image's padded box or the edge of the layout region (so the gap stays = summed padding).
   * Event-driven: find the next contact, advance everyone to it, stop the images that touched; repeat.
   */
  function growAboutCentres(idx, L, P, out, B) {
    const m = idx.length, EPS = 1e-6;
    const cx = [], cy = [], w = [], h = [], rw = [], rh = [];
    idx.forEach((i, k) => {
      const b = out[i];
      cx[k] = b.x + b.w / 2; cy[k] = b.y + b.h / 2; w[k] = b.w; h[k] = b.h;
      if (L[i].fixed) { rw[k] = 0; rh[k] = 0; } else { rh[k] = b.h; rw[k] = ab(L[i], P[i])[0] * b.h; } // W = αH + β grows α·H₀ per unit t
    });
    for (let round = 0; round <= m; round++) {
      let best = Infinity, hits = [];
      const consider = (d, ks) => { if (d < best - EPS) { best = d; hits = [ks]; } else if (d <= best + EPS) hits.push(ks); };
      for (let k = 0; k < m; k++) {
        if (!(rw[k] > 0)) continue;
        const left = cx[k] - w[k] / 2 - B.x, right = B.x + B.w - cx[k] - w[k] / 2;
        const top = cy[k] - h[k] / 2 - B.y, bottom = B.y + B.h - cy[k] - h[k] / 2;
        consider(Math.max(0, Math.min(Math.min(left, right) / (rw[k] / 2), Math.min(top, bottom) / (rh[k] / 2))), [k]);
        for (let j = 0; j < m; j++) {
          if (j === k || (rw[j] > 0 && j < k)) continue; // each moving pair once
          const vx = (rw[k] + rw[j]) / 2, vy = (rh[k] + rh[j]) / 2;
          const gx = Math.abs(cx[k] - cx[j]) - (w[k] + w[j]) / 2, gy = Math.abs(cy[k] - cy[j]) - (h[k] + h[j]) / 2;
          const dx = gx <= EPS ? 0 : gx / vx, dy = gy <= EPS ? 0 : gy / vy;
          consider(Math.max(dx, dy), [k, j]);
        }
      }
      if (best === Infinity) break;
      for (let k = 0; k < m; k++) if (rw[k] > 0) { w[k] += rw[k] * best; h[k] += rh[k] * best; }
      for (const ks of hits) for (const k of ks) { rw[k] = 0; rh[k] = 0; }
      if (!rw.some(r => r > 0)) break;
    }
    idx.forEach((i, k) => { out[i] = { x: cx[k] - w[k] / 2, y: cy[k] - h[k] / 2, w: w[k], h: h[k] }; });
  }

  function masonryPlans(idx, R, L, o, sr) {
    const n = idx.length, plans = [];
    const Ks = o.cols > 0 ? [Math.min(o.cols, n)] : Array.from({ length: Math.min(n, 8) }, (_, k) => k + 1);
    for (const K of Ks) {
      const wc = R.w / K, cols = Array.from({ length: K }, () => []), hs = new Array(K).fill(0);
      for (const i of idx) {
        let m = 0; for (let k = 1; k < K; k++) if (hs[k] < hs[m] - 1e-9) m = k;
        const x = ab(L[i], 1); cols[m].push(i); hs[m] += (wc - x[1]) / x[0];
      }
      const used = cols.filter(c => c.length);
      if (used.length < K) continue;
      if (o.mode === 'compact') {
        plans.push({
          name: `${K} columns`,
          run(L, P, out) {
            let W = R.w / K;
            for (const col of cols) {
              let inv = 0, bi = 0; for (const i of col) { const x = ab(L[i], P[i]); inv += 1 / x[0]; bi += x[1] / x[0]; }
              W = Math.min(W, (R.h + bi) / inv);
            }
            const x0 = R.x + (R.w - K * W) / 2;
            cols.forEach((col, k) => {
              const hts = col.map(i => { const x = ab(L[i], P[i]); return (W - x[1]) / x[0]; });
              const tot = hts.reduce((a, b) => a + b, 0);
              const gap = o.valign === 'spread' && col.length > 1 ? (R.h - tot) / (col.length - 1) : 0;
              let y = o.valign === 'top' || gap ? R.y : R.y + (R.h - tot) / 2;
              col.forEach((i, j) => { out[i] = { x: x0 + k * W, y, w: W, h: hts[j] }; y += hts[j] + gap; });
            });
          },
        });
      } else {
        const tree = node('H', cols.map(c => node('V', c.map(leafN))));
        plans.push({
          name: `${K} columns`,
          run(L, P, out) {
            if (sr[1] > sr[0] + 1e-6) {
              for (const col of cols) {
                const s = bisect(s => { let h = 0; for (const i of col) { const x = ab(L[i], L[i].fixed ? 1 : s); h += (wc - x[1]) / x[0]; } return -h; }, sr[0], sr[1], -R.h);
                setS(col, L, P, s);
              }
            }
            fitTree(evalT(tree, L, P), R, o.valign, out);
          },
        });
      }
    }
    return plans;
  }

  function genTree(seq, T, rng, L) {
    if (seq.length === 1) return leafN(seq[0]);
    const horiz = rng() < 0.8 ? T >= 1 : T < 1;
    const wts = seq.map(i => L[i].feature ? 2.5 : 1), total = wts.reduce((a, b) => a + b, 0);
    let cut = null;
    if (seq.length > 2 && rng() < 0.7) {
      if (L[seq[0]].feature) cut = 1; else if (L[seq[seq.length - 1]].feature) cut = seq.length - 1;
    }
    if (cut == null) {
      const goal = total * (0.3 + 0.4 * rng());
      let acc = 0, best = 1, bd = Infinity;
      for (let k = 1; k < seq.length; k++) { acc += wts[k - 1]; const d = Math.abs(acc - goal); if (d < bd) { bd = d; best = k; } }
      cut = best;
    }
    const f = wts.slice(0, cut).reduce((a, b) => a + b, 0) / total;
    const A = seq.slice(0, cut), B = seq.slice(cut);
    return horiz ? { k: 'H', c: [genTree(A, T * f, rng, L), genTree(B, T * (1 - f), rng, L)] }
      : { k: 'V', c: [genTree(A, T / f, rng, L), genTree(B, T / (1 - f), rng, L)] };
  }
  function collagePlans(idx, R, L, o, sr, seed) {
    const plans = [], rng = mulberry32(seed * 7919 + idx.length);
    const count = idx.length <= 2 ? 4 : idx.length > 60 ? 60 : 120;
    for (let k = 0; k < count; k++) {
      const tree = genTree(idx, R.w / R.h, rng, L);
      plans.push({
        name: 'collage',
        run(L, P, out) {
          if (sr[1] > sr[0] + 1e-6) {
            const s = bisect(s => { setS(idx, L, P, s); evalT(tree, L, P); return tree.al * R.h + tree.be; }, sr[0], sr[1], R.w);
            setS(idx, L, P, s);
          }
          fitTree(evalT(tree, L, P), R, o.valign, out);
        },
      });
    }
    return plans;
  }

  /* ---------------- regions ---------------- */
  function freeRects(R, obs, transpose) {
    const tr = r => ({ x: r.y, y: r.x, w: r.h, h: r.w });
    if (transpose) return freeRects(tr(R), obs.map(tr), false).map(tr);
    const ys = [R.y, R.y + R.h];
    for (const o of obs) { ys.push(clamp(o.y, R.y, R.y + R.h), clamp(o.y + o.h, R.y, R.y + R.h)); }
    const yy = [...new Set(ys.map(v => round(v, 3)))].sort((a, b) => a - b);
    const open = [], done = [];
    for (let k = 0; k < yy.length - 1; k++) {
      const y0 = yy[k], y1 = yy[k + 1];
      if (y1 - y0 < 0.5) continue;
      const blk = obs.filter(o => o.y < y1 - 0.01 && o.y + o.h > y0 + 0.01).map(o => [Math.max(R.x, o.x), Math.min(R.x + R.w, o.x + o.w)]).filter(b => b[1] > b[0]).sort((a, b) => a[0] - b[0]);
      const free = []; let x = R.x;
      for (const [a, b] of blk) { if (a > x + 0.01) free.push([x, a]); x = Math.max(x, b); }
      if (R.x + R.w > x + 0.01) free.push([x, R.x + R.w]);
      const next = [];
      for (const [a, b] of free) {
        const m = open.find(r => Math.abs(r.x - a) < 0.5 && Math.abs(r.x + r.w - b) < 0.5 && Math.abs(r.y + r.h - y0) < 0.6);
        if (m) { m.h = y1 - m.y; next.push(m); open.splice(open.indexOf(m), 1); }
        else next.push({ x: a, y: y0, w: b - a, h: y1 - y0 });
      }
      done.push(...open); open.length = 0; open.push(...next);
    }
    done.push(...open);
    return done;
  }
  function regionsFor(R, obs, minDim) {
    if (!obs.length) return [R];
    const cands = [freeRects(R, obs, false), freeRects(R, obs, true)].map(list => list.filter(r => r.w >= minDim && r.h >= minDim));
    const big = l => l.reduce((m, r) => Math.max(m, r.w * r.h), 0);
    cands.sort((a, b) => (big(b) - big(a)) || (a.length - b.length));
    return cands[0].sort((a, b) => (a.y - b.y) || (a.x - b.x));
  }
  function distribute(order, regions, L) {
    if (regions.length === 1) return [order];
    const n = order.length, total = regions.reduce((s, r) => s + r.w * r.h, 0);
    const q = regions.map(r => n * r.w * r.h / total), cnt = q.map(Math.floor);
    let rest = n - cnt.reduce((a, b) => a + b, 0);
    q.map((v, k) => [v - Math.floor(v), k]).sort((a, b) => b[0] - a[0]).forEach(([, k]) => { if (rest > 0) { cnt[k]++; rest--; } });
    const out = []; let p = 0;
    for (const c of cnt) { out.push(order.slice(p, p + c)); p += c; }
    return out;
  }

  /* ---------------- ordering ---------------- */
  function readingOrder(items) {
    const arr = items.map(it => ({ it, cx: it.x + it.w / 2, cy: it.y + it.h / 2, h: it.h })).sort((a, b) => a.cy - b.cy);
    const rows = [];
    for (const a of arr) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(a.cy - row.cy) < 0.5 * Math.min(a.h, row.h)) row.list.push(a);
      else rows.push({ cy: a.cy, h: a.h, list: [a] });
    }
    return rows.flatMap(r => r.list.sort((a, b) => a.cx - b.cx).map(a => a.it));
  }
  /** the image order the chosen layout algorithm gives (indices into L, which is in reading order) */
  function permutations(base, L, o) {
    let p = base;
    if (base.length > 1) {
      if (o.order === 'random') p = seededShuffle(base, (o.seed || 1) * 131);
    }
    return [{ name: o.order || 'reading', p }];
  }
  function seededShuffle(base, seed) {
    const rng = mulberry32(seed), p = [...base];
    for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
    return p;
  }

  /* ---------------- scoring, realisation, validation ---------------- */
  function runCand(c, L, n) {
    const P = new Float64Array(n).fill(1), out = new Array(n);
    for (const pl of c.plans) pl.run(L, P, out);
    return { P, out };
  }
  function approx(c, ctx) {
    const { L, n, area } = ctx;
    const { P, out } = runCand(c, L, n);
    let cover = 0, sumS = 0, minR = Infinity, crop = 0, cnt = 0, fa = 0, fn = 0, oa = [], bad = false;
    for (let i = 0; i < n; i++) {
      const b = out[i]; if (!b) { bad = true; continue; }
      const f = frameIn(L[i], P[i], b.w, b.h);
      if (!(f.w > 1 && f.h > 1)) { bad = true; continue; }
      const A = f.w * f.h; cover += A;
      const sh = Math.min(f.w, f.h); sumS += sh;
      if (!L[i].fixed) { minR = Math.min(minR, sh / Math.max(L[i].minS, 1e-6)); crop += 1 - Math.min(P[i], 1 / P[i]); cnt++; }
      if (L[i].feature) { fa += A; fn++; } else oa.push(A);
    }
    if (bad) return { score: -Infinity, minR: 0 };
    const mean = oa.length ? oa.reduce((a, b) => a + b, 0) / oa.length : 1;
    const cv = oa.length > 1 ? Math.sqrt(oa.reduce((s, a) => s + (a - mean) ** 2, 0) / oa.length) / mean : 0;
    const featB = fn && oa.length ? clamp(fa / fn / mean - 1, 0, 2) * 0.08 : 0;
    const minShort = Math.min(...out.map((b, i) => { const f = frameIn(L[i], P[i], b.w, b.h); return Math.min(f.w, f.h); }));
    const score = cover / area - 0.2 * cv - 0.5 * (cnt ? crop / cnt : 0) + featB + 0.05 * minShort / (sumS / n);
    return { score, minR: cnt ? minR : Infinity };
  }
  function realizeOnce(c, L, n) {
    const { P, out } = runCand(c, L, n);
    const pos = [];
    for (let i = 0; i < n; i++) {
      const b = out[i], f = frameIn(L[i], P[i], b.w, b.h);
      const w = Math.max(f.w, 1), h = Math.max(f.h, 1);
      const fp = fpRel(L[i], w, h);
      const pw = fp.w + L[i].pad.l + L[i].pad.r, ph = fp.h + L[i].pad.t + L[i].pad.b;
      const fx = b.x + (b.w - pw) / 2 + L[i].pad.l, fy = b.y + (b.h - ph) / 2 + L[i].pad.t;
      pos.push({ x: fx - fp.x, y: fy - fp.y, w, h, s: L[i].fixed ? 1 : P[i] });
    }
    return pos;
  }
  function realize(c, ctx) {
    let pos = realizeOnce(c, ctx.L, ctx.n);
    if (ctx.L.some(l => l.decor && !l.fixed)) {
      const L2 = ctx.L.map((l, i) => l.decor && !l.fixed ? linearize(Object.assign({}, l), pos[i].w, pos[i].h) : l);
      pos = realizeOnce(c, L2, ctx.n);
    }
    return pos;
  }
  function validate(pos, ctx) {
    const { L, n, obstacles, page, proj } = ctx;
    const cr = Model.contentRect(page);
    const F = pos.map((p, i) => { const c = L[i].clone; c.x = p.x; c.y = p.y; c.w = p.w; c.h = p.h; return Model.footprint(c); });
    let margin = 0, conflict = 0, minFail = 0, minR = Infinity, minShort = Infinity;
    const sep = (A, pa, B, pb) => B.x - (A.x + A.w) >= pa.r + pb.l - TOL || A.x - (B.x + B.w) >= pb.r + pa.l - TOL ||
      B.y - (A.y + A.h) >= pa.b + pb.t - TOL || A.y - (B.y + B.h) >= pb.b + pa.t - TOL;
    for (let i = 0; i < n; i++) {
      const f = F[i];
      if (f.x < cr.x - TOL || f.y < cr.y - TOL || f.x + f.w > cr.x + cr.w + TOL || f.y + f.h > cr.y + cr.h + TOL) margin++;
      for (let j = i + 1; j < n; j++) if (!sep(f, L[i].pad, F[j], L[j].pad)) conflict++;
      for (const ob of obstacles) if (!sep(f, L[i].pad, ob.f, ob.pad)) conflict++;
      if (!L[i].fixed) {
        const sh = Math.min(pos[i].w, pos[i].h);
        minShort = Math.min(minShort, sh);
        minR = Math.min(minR, sh / Math.max(L[i].minS, 1e-6));
        if (sh < L[i].minS - TOL) minFail++;
      }
    }
    void proj;
    return { geomOK: !margin && !conflict, minOK: !minFail, margin, conflict, minFail, minR, minShort };
  }

  /* ---------------- main computation ---------------- */
  /**
   * compute a layout. Returns {ok, msg, cands:[{pos, its, algo, name, chk}], best, infeasible, items, ...}
   * newIds (optional): ids appended in this order after the reading order of the others
   */
  function compute(over = {}) {
    const proj = App.proj, o = Object.assign({}, opts(), over.opts || {});
    const t0 = performance.now();
    const movAll = proj.items.slice();
    const movables = movAll.filter(i => !i.lockPos);
    const lockedPos = movAll.filter(i => i.lockPos);
    if (!movables.length) {
      return { ok: false, msg: lockedPos.length ? 'All images are position-locked — nothing to arrange.' : 'No images on the page yet. Add photos from the Images tab.' };
    }
    const movSet = new Set(movables);
    // reading order (new ids appended in library order)
    let ordered;
    if (over.newIds && over.newIds.length) {
      const nid = new Set(over.newIds);
      ordered = readingOrder(movables.filter(i => !nid.has(i.id))).concat(over.newIds.map(id => movables.find(i => i.id === id)).filter(Boolean));
    } else if (over.orderIds) {
      // a fixed starting order (the order when the session began), so re-layouts don't drift
      const byId = new Map(movables.map(i => [i.id, i]));
      ordered = over.orderIds.map(id => byId.get(id)).filter(Boolean);
      const seen = new Set(ordered);
      ordered = ordered.concat(readingOrder(movables.filter(i => !seen.has(i))));
    } else ordered = readingOrder(movables);
    const n = ordered.length;
    const L = ordered.map(it => makeLeaf(it, proj));
    // region: content rect grown by the smallest padding on each side
    const cr = Model.contentRect(proj.page);
    const pm = { l: Math.min(...L.map(l => l.pad.l)), r: Math.min(...L.map(l => l.pad.r)), t: Math.min(...L.map(l => l.pad.t)), b: Math.min(...L.map(l => l.pad.b)) };
    const R = { x: cr.x - pm.l, y: cr.y - pm.t, w: cr.w + pm.l + pm.r, h: cr.h + pm.t + pm.b };
    const obstacles = proj.items.filter(i => !movSet.has(i)).map(it => ({ it, f: Model.footprint(it), pad: Model.effPadding(it, proj) }));
    const obsRects = obstacles.map(ob => ({ x: ob.f.x - ob.pad.l, y: ob.f.y - ob.pad.t, w: ob.f.w + ob.pad.l + ob.pad.r, h: ob.f.h + ob.pad.t + ob.pad.b }))
      .filter(r => r.x < R.x + R.w && r.x + r.w > R.x && r.y < R.y + R.h && r.y + r.h > R.y);
    const gmin = proj.settings.minSize;
    const regions = regionsFor(R, obsRects, Math.max(36, gmin * 0.5));
    if (!regions.length) return { ok: false, msg: 'Locked images leave no free space inside the margins.' };
    const area = regions.reduce((s, r) => s + r.w * r.h, 0);
    const sr = [1, 1]; // photos keep their own crop (no auto-crop)
    const ctx = { L, n, area, obstacles, page: proj.page, proj };
    const algos = o.algo === 'best' ? ALGOS : [o.algo];
    const perms = permutations(L.map((_, i) => i), L, o);
    const cands = [];
    for (const algo of algos) {
      for (const pm2 of perms) {
        const parts = distribute(pm2.p, regions, L);
        const perRegion = regions.map((Rg, k) => {
          const idx = parts[k];
          if (!idx.length) return [];
          const plans = algo === 'rows' ? rowsPlans(idx, Rg, L, o, sr) : algo === 'grid' ? gridPlans(idx, Rg, L, o, sr)
            : algo === 'masonry' ? masonryPlans(idx, Rg, L, o, sr) : collagePlans(idx, Rg, L, o, sr, (o.seed || 1) + k);
          return plans;
        });
        if (regions.length === 1) {
          for (const pl of perRegion[0]) cands.push({ algo, perm: pm2.name, name: pl.name, plans: [pl] });
        } else {
          // score each region's plans locally, then combine the k-th best of every region
          const ranked = perRegion.map((plans, k) => {
            if (!plans.length) return [];
            const sub = { L, n, area: regions[k].w * regions[k].h };
            return plans.map(pl => {
              const P = new Float64Array(n).fill(1), out = new Array(n); pl.run(L, P, out);
              let a = 0; for (const i of parts[k]) { const f = frameIn(L[i], P[i], out[i].w, out[i].h); a += f.w > 0 && f.h > 0 ? f.w * f.h : -1e9; }
              return { pl, s: a / sub.area };
            }).sort((x, y) => y.s - x.s);
          });
          for (let k = 0; k < 3; k++) {
            const pls = ranked.map(r => r.length ? r[Math.min(k, r.length - 1)].pl : null).filter(Boolean);
            if (pls.length) cands.push({ algo, perm: pm2.name, name: `${regions.length} areas`, plans: pls });
          }
        }
      }
    }
    for (const c of cands) Object.assign(c, approx(c, ctx));
    const usable = cands.filter(c => c.score > -Infinity);
    usable.sort((a, b) => ((b.minR >= 0.995) - (a.minR >= 0.995)) || (b.score - a.score));
    // realise lazily, collecting valid, distinct layouts
    const valid = [], tried = [], seen = new Set();
    const budget = Math.max(16, Math.min(60, Math.round(4000 / n)));
    const tryC = c => {
      if (c._real) return c;
      c.pos = realize(c, ctx); c.chk = validate(c.pos, ctx); c._real = true;
      tried.push(c);
      return c;
    };
    for (const c of usable) {
      if (tried.length >= budget || valid.length >= 12) break;
      tryC(c);
      if (c.chk.geomOK && c.chk.minOK) {
        const key = c.pos.map(p => `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.w)}`).join('|');
        if (!seen.has(key)) { seen.add(key); valid.push(c); }
      }
    }
    let infeasible = null, best = valid[0] || null, geomFail = false;
    if (!valid.length) {
      // find the largest minimum any geometry-valid layout reaches
      const byMin = [...usable].sort((a, b) => b.minR - a.minR).slice(0, 12);
      byMin.forEach(tryC);
      const geo = tried.filter(c => c.chk.geomOK).sort((a, b) => (b.chk.minR - a.chk.minR) || (b.score - a.score));
      if (geo.length) {
        const g = geo[0], u = App.units();
        const stepPt = u === 'cm' ? Units.fromUnit(0.05, 'cm') : Units.fromUnit(0.01, 'in');
        const Y = Math.floor(g.chk.minR * gmin / stepPt) * stepPt;
        const nonLocked = L.filter(l => !l.fixed).length;
        infeasible = { n: nonLocked, min: gmin, Y: Math.max(0, Y), msg: `${nonLocked} images can't all be ≥ ${Units.fmtL(gmin, u)}. Largest feasible minimum: ${Units.fmtL(Math.max(0, Y), u)}` };
        // best effort: highest-scoring geometry-valid layout
        best = geo.sort((a, b) => b.score - a.score)[0];
        valid.push(...geo.slice(0, 8));
      } else {
        geomFail = true;
        best = tried.sort((a, b) => (a.chk.conflict + a.chk.margin) - (b.chk.conflict + b.chk.margin) || b.score - a.score)[0] || null;
        if (best) valid.push(best);
      }
    }
    // the style can't meet the minimum: see whether another style can, and say so ('best' = try every style; internal only)
    if (infeasible && o.algo !== 'best' && !over._inner) {
      const alt = compute(Object.assign({}, over, { opts: Object.assign({}, over.opts || {}, { algo: 'best' }), _inner: true }));
      if (alt.ok && !alt.geomFail) {
        const a = alt.best.algo, u = App.units();
        if (!alt.infeasible) { infeasible.alt = a; infeasible.altMsg = `The ${ALGO_LABEL[a]} style can keep every image ≥ ${Units.fmtL(gmin, u)}`; }
        else if (alt.infeasible.Y > infeasible.Y + 1e-6) { infeasible.alt = a; infeasible.altMsg = `The ${ALGO_LABEL[a]} style reaches ${Units.fmtL(alt.infeasible.Y, u)}`; }
      }
    }
    const lockInfo = { pos: obstacles.filter(ob => ob.it.lockPos).length, size: L.filter(l => l.fixed).length, out: obstacles.length };
    return {
      ok: !!best, best, cands: valid, infeasible, geomFail, items: ordered, L, ctx, regions, R, lockInfo, o,
      ms: Math.round(performance.now() - t0), total: cands.length,
      msg: best ? '' : 'No layout could be found.',
    };
  }

  /* ---------------- applying ---------------- */
  function writeItem(it, L, p, o) {
    it.x = round(p.x, 3); it.y = round(p.y, 3);
    if (!L.fixed) { it.w = round(p.w, 3); it.h = round(p.h, 3); }
    if (L.fixed) return;
    if (Math.abs(p.s - 1) > 1e-4 && L.photo) {
      it.crop = Model.fitCrop(Object.assign({}, it, { crop: L.base }), L.photo, L.a * p.s, L.base);
      it.autoCrop = { base: L.base, set: { ...it.crop } };
    } else {
      it.crop = { ...L.base };
      delete it.autoCrop;
    }
  }
  function applyCand(res, c) {
    if (!res || !c) return;
    c.pos.forEach((p, i) => writeItem(res.items[i], res.L[i], p, res.o));
  }

  /* ---------------- live session ----------------
     While the Auto Layout tab is open, layouts are written straight onto the page. `base` is the
     state when the session started: Cancel puts it back, Apply turns everything since into one
     undo step. Re-layouts are written without their own undo step. */
  function movOrderIds() { return readingOrder(App.proj.items.filter(i => !i.lockPos)).map(i => i.id); }
  function arm() {
    clearTimeout(st.timer);
    st.res = null; st.liveCur = null;
    if (!App.proj) { st.base = null; renderStatus(); return; }
    // keep room on the undo stack so the session's steps never shift it
    const H = History, room = H.MAX - 80;
    if (H.undoStack.length > room) H.undoStack.splice(0, H.undoStack.length - room);
    History.seal();
    st.base = { cur: H.cur, undoLen: H.undoStack.length, redoLen: H.redoStack.length, orderIds: movOrderIds() };
    st.optsKey = optsKey();
    renderStatus(); drawSwap();
  }
  const dirty = () => !!(st.base && App.proj && History.cur !== st.base.cur);
  /** write a layout onto the page without an undo step of its own */
  function writeLive(res, c) {
    st.applying = true;
    try {
      applyCand(res, c);
      History.cur = History.snap(); History.lastKey = null; History.updateButtons();
      st.liveCur = History.cur;
      Bus.emit('changed', { full: true });
    } finally { st.applying = false; }
  }
  function relayout() {
    clearTimeout(st.timer);
    if (!App.proj || App.mode === 'crop') return;
    if (!st.base) arm();
    const res = compute({ orderIds: st.base.orderIds });
    st.res = res;
    if (res.ok) { res.cur = res.best; writeLive(res, res.best); }
    renderStatus(); drawSwap();
  }
  function scheduleRelayout() {
    clearTimeout(st.timer);
    st.timer = setTimeout(() => { if (Panels.tab === 'layout') relayout(); }, 120);
  }
  /** put the page back as it was when the session started */
  function cancel() {
    clearTimeout(st.timer);
    if (dirty()) {
      const b = st.base;
      History.undoStack.length = Math.min(History.undoStack.length, b.undoLen);
      History.redoStack = [];
      st.applying = true;
      try { History.apply(b.cur); } finally { st.applying = false; }
      PB.refresh();
    }
    arm();
  }
  /** keep what is on the page as one undo step */
  function keep(quiet) {
    if (!dirty()) return false;
    const H = History, b = st.base;
    H.undoStack.length = Math.min(H.undoStack.length, b.undoLen);
    H.undoStack.push(b.cur);
    H.cur = H.snap(); H.redoStack = []; H.lastKey = null;
    H.updateButtons();
    st.applying = true;
    try { Bus.emit('changed', {}); } finally { st.applying = false; }
    if (!quiet) toast('New layout applied. Ctrl+Z to undo.', 'ok');
    arm();
    return true;
  }
  function lowerMin(Y) {
    App.proj.settings.minSize = Y;
    History.seal(); History.commit('al-min'); History.seal();
    st.optsKey = optsKey();
    relayout();
    return apply(false);
  }
  async function apply(bestEffort) {
    if (!dirty()) return false;
    const res = st.res;
    // the computed layout is still on the page and can't meet the minimum: ask first
    if (res && res.ok && res.infeasible && !bestEffort && History.cur === st.liveCur) {
      const u = App.units(), inf = res.infeasible;
      const v = await Modal.choice('Minimum size can\'t be met', `<p>${escHtml(inf.msg)}.${inf.altMsg ? ' ' + escHtml(inf.altMsg) + '.' : ''}</p><p>You can apply this layout anyway, or lower the minimum image size.</p>`, [
        { label: 'Back', value: null },
        inf.alt ? { label: 'Switch to ' + ALGO_LABEL[inf.alt], value: 'alt' } : null,
        inf.Y > 0 ? { label: 'Lower minimum to ' + Units.fmtL(inf.Y, u), value: 'lower' } : null,
        { label: 'Apply anyway', value: 'best', cls: 'primary' },
      ].filter(Boolean));
      if (v === 'lower') return lowerMin(inf.Y);
      if (v === 'alt') { switchAlgo(inf.alt); return false; }
      if (v !== 'best') return false;
    }
    return keep();
  }
  function switchAlgo(a) {
    opts().algo = a;
    History.seal(); History.commit('al-algo'); History.seal();
    st.optsKey = optsKey(); PB.refresh(); relayout();
  }
  function shuffle() {
    const o = opts();
    o.seed = ((o.seed || 1) % 100000) + 1;
    o.order = 'random';
    st.optsKey = optsKey();
    History.seal(); History.commit('al-seed'); History.seal();
    PB.refresh(); relayout();
  }
  const optsKey = () => App.proj ? JSON.stringify(opts()) + '|' + App.proj.settings.minSize + '|' + JSON.stringify(App.proj.settings.padding) : '';

  /* ---------------- swap ---------------- */
  /** the canvas ⇄ Swap button: the same swap as everywhere else (Editor.swap handles the session) */
  function swapSel() { Editor.swap(); }
  /** after a change that is its own undo step (a swap), start the session afresh so it needs no Apply */
  function rebase() { if (st.base) arm(); }
  function drawSwap() {
    // reuse the button across redraws: replacing it between pointerdown and pointerup would eat the click
    let b = $('#al-swap');
    const s = (App.proj && App.mode !== 'crop') ? App.selItems() : []; // shown in every tab
    if (s.length !== 2) { if (b) b.remove(); return; }
    if (!b) {
      b = el('button', { id: 'al-swap', class: 'btn sm primary al-swap', text: '⇄ Swap' });
      b.addEventListener('pointerdown', e => e.stopPropagation());
      b.addEventListener('click', e => { e.stopPropagation(); swapSel(); });
    }
    const S = Canvas.S, c = s.map(it => ({ x: it.x + it.w / 2, y: it.y + it.h / 2 }));
    const locked = s.some(it => it.lockPos);
    b.dataset.tip = locked ? 'One of the images has its position locked' : 'Swap these two images';
    b.disabled = locked;
    b.style.left = (c[0].x + c[1].x) / 2 * S + 'px';
    b.style.top = (c[0].y + c[1].y) / 2 * S + 'px';
    const host = $('#overlayLayer');
    if (b.parentNode !== host) host.append(b); // z-index keeps it above the overlay
  }

  /** used by Add All to Page: arrange everything with current options; no commit (caller commits) */
  function quickApply(over = {}) {
    const res = compute({ newIds: over.newIds });
    if (!res.ok) return { note: res.msg };
    st.applying = true;
    try { applyCand(res, res.best); } finally { st.applying = false; }
    if (res.infeasible) return { note: res.infeasible.msg + ' — used best effort' };
    if (res.geomFail) return { note: 'some images overlap; arrange them manually' };
    return { note: '' };
  }

  /* ---------------- status / UI ---------------- */
  function updateButtons() {
    const d = dirty();
    $$('#al-buttons button').forEach(b => { b.disabled = !d; });
  }
  function renderStatus() {
    updateButtons();
    const box = st.statusEl; if (!box) return;
    box.innerHTML = '';
    const res = st.res, u = App.proj ? App.units() : 'in';
    if (!res) {
      box.append(el('div', { class: 'hint', text: 'Pick a style or layout to arrange the images. Drag an image to move it; select two images to swap them.' }));
      return;
    }
    if (!res.ok) { box.append(el('div', { class: 'warnbox', text: res.msg })); return; }
    const lines = [];
    const li = res.lockInfo;
    if (li.pos) lines.push(`${li.pos} position-locked image${li.pos > 1 ? 's stay' : ' stays'} put (arranged around).`);
    if (li.size) lines.push(`${li.size} size-locked image${li.size > 1 ? 's keep their' : ' keeps its'} size.`);
    if (lines.length) box.append(el('div', { class: 'hint', html: lines.join('<br>') }));
    if (res.infeasible) {
      const inf = res.infeasible;
      box.append(el('div', { class: 'warnbox col' }, el('div', { text: inf.msg + '.' + (inf.altMsg ? ' ' + inf.altMsg + '.' : '') }),
        el('div', { class: 'row wrap' },
          inf.alt ? PB.btn('Switch to ' + ALGO_LABEL[inf.alt], 'Use the ' + ALGO_LABEL[inf.alt] + ' style instead', () => switchAlgo(inf.alt), 'btn sm primary') : null,
          inf.Y > 0 ? PB.btn('Lower minimum to ' + Units.fmtL(inf.Y, u), 'Set the global minimum image size to the largest value that fits, then apply', () => lowerMin(inf.Y)) : null)));
    } else if (res.geomFail) {
      box.append(el('div', { class: 'warnbox', text: 'Couldn\'t place every image without overlaps inside the margins — locked images (or very large padding) leave too little room. Unlock some images, reduce padding, or arrange fewer images.' }));
    }
  }

  function buildUI() {
    const root = $('#tab-layout'); if (!root) return;
    root.innerHTML = '';
    PB.into('layout');
    const T = () => App.proj ? [opts()] : [];
    const TS = () => App.proj ? [App.proj.settings] : [];
    const set = k => (t, v) => { t[k] = v; };
    // clicking a style / algorithm (even the one already chosen) lays the page out
    const relayoutOnClick = node => { node.addEventListener('click', e => { if (e.target.closest('button')) scheduleRelayout(); }); return node; };
    st.statusEl = el('div', { class: 'col al-status' });
    const sides = [['t', 'Top'], ['r', 'Right'], ['b', 'Bottom'], ['l', 'Left']];
    const pads = sides.map(([k, lbl]) => PB.cell(lbl, { kind: 'px', key: 'gpad', targets: TS, tip: `Global ${lbl.toLowerCase()} padding in pixels (96 px = 1 in; negatives allowed)`,
      get: s => s.padding[k], set: (s, v) => { if (s.padLinked !== false) for (const [x] of sides) s.padding[x] = v; else s.padding[k] = v; } }));
    const padLink = PB.toggleBtn({ label: '🔗', icon: true, key: 'padLinked', targets: TS, tip: 'Link the four sides', get: s => s.padLinked !== false, set: (s, v) => { s.padLinked = v; } });
    const gridRow = PB.vis(el('div', { class: 'row wrap' },
      PB.num({ label: 'Columns', kind: 'num', key: 'al-gc', targets: T, min: 0, max: 12, step: 1, digits: 0, width: '60px', get: t => t.gridCols, set: (t, v) => { t.gridCols = Math.round(v); }, tip: 'Number of grid columns (0 = choose automatically)' }),
      PB.num({ label: 'Rows', kind: 'num', key: 'al-gr', targets: T, min: 0, max: 12, step: 1, digits: 0, width: '60px', get: t => t.gridRows, set: (t, v) => { t.gridRows = Math.round(v); }, tip: 'Number of grid rows (0 = choose automatically). Rows are added if there are too few cells for every image.' }),
      PB.check({ label: 'Fill cells (crop)', key: 'al-gf', targets: T, get: t => t.gridFill, set: set('gridFill'), tip: 'Crop each photo to fill its whole cell' })), () => App.proj && opts().algo === 'grid');
    const colRow = PB.vis(el('div', { class: 'row wrap' },
      PB.num({ label: 'Columns', kind: 'num', key: 'al-mc', targets: T, min: 0, max: 8, step: 1, digits: 0, width: '60px', get: t => t.cols, set: (t, v) => { t.cols = Math.round(v); }, tip: 'Number of columns (0 = choose automatically)' })), () => App.proj && opts().algo === 'masonry');
    const btnRow = el('div', { class: 'row wrap', id: 'al-buttons' },
      PB.btn('✔ Apply', 'Keep the new layout (one undo step)', () => apply(false), 'btn primary'),
      PB.btn('Cancel', 'Put the page back the way it was when you opened this tab (Esc)', () => cancel()));
    root.append(
      el('div', { class: 'col' },
        relayoutOnClick(PB.seg({ label: 'Style', key: 'al-algo', targets: T, get: t => t.algo, set: set('algo'), options: [['rows', 'Rows', 'Justified rows, like a photo album'], ['grid', 'Grid', 'Uniform grid of N × M cells'], ['masonry', 'Columns', 'Masonry columns'], ['collage', 'Collage', 'Mosaic collage — Featured ★ images get more space']] })),
        gridRow, colRow,
        (() => {
          const row = relayoutOnClick(PB.seg({ label: 'Layout', key: 'al-order', targets: T, get: t => t.order, set: set('order'), options: ORDERS }));
          row.append(PB.btn('🔀', 'Shuffle: the same layout with the images in a new random order', () => shuffle(), 'btn sm icon'));
          return row;
        })(),
        el('h3', null, 'Spacing'),
        el('div', { class: 'row', style: { alignItems: 'flex-end' } }, el('div', { class: 'grid4 grow' }, ...pads), el('span', { class: 'small muted', style: { paddingBottom: '6px' } }, 'px'), padLink),
        PB.num({ label: 'Minimum image size', kind: 'len', key: 'minSize', targets: TS, min: 0, get: s => s.minSize, set: (s, v) => { s.minSize = v; }, tip: 'No image (short side) may be smaller than this; Auto Layout and resizing respect it. Per-image minimums are set in the Selected tab.' }),
        st.statusEl, btnRow));
    renderStatus();
  }

  async function onLeave() {
    if (!dirty()) { st.base = null; st.res = null; drawSwap(); return; }
    const v = await Modal.choice('Keep the new layout?', '<p>You changed the layout in the Auto Layout tab but haven\'t applied it.</p>', [
      { label: 'Discard', value: 'discard', tip: 'Put the page back the way it was' },
      { label: 'Apply', value: 'apply', cls: 'primary', tip: 'Keep the new layout (one undo step)' },
    ]);
    if (Panels.tab === 'layout') return; // came back meanwhile
    if (v === 'apply') keep();
    else if (v === 'discard') cancel();
    else { Panels.show('layout'); return; }
    st.base = null; st.res = null; drawSwap();
  }

  function init() {
    if (st.inited) return;
    st.inited = true;
    if (App.proj) opts();
    buildUI();
    // keep the Swap button in place on zoom / redraws
    const orig = Canvas.drawAll.bind(Canvas);
    Canvas.drawAll = function (full) { orig(full); drawSwap(); };
    Bus.on('changed', (o = {}) => {
      if (st.applying || !App.proj) return;
      // undone past the start, or redone into a state from before the session: start afresh from here
      if (o.history && st.base && (History.undoStack.length < st.base.undoLen || History.redoStack.length < st.base.redoLen)) arm();
      const k = optsKey();
      if (k !== st.optsKey) { st.optsKey = k; if (Panels.tab === 'layout' && !o.history) scheduleRelayout(); }
      updateButtons(); drawSwap();
    });
    Bus.on('selection', () => drawSwap());
    Bus.on('live', () => drawSwap());
    Bus.on('tab', t => {
      if (t === 'layout') { if (!st.base || !dirty()) arm(); }
      else if (st.base) onLeave();
      drawSwap();
    });
    Bus.on('project:loaded', () => { st.base = null; st.res = null; if (App.proj) opts(); st.optsKey = optsKey(); PB.refresh('layout'); if (App.proj && Panels.tab === 'layout') arm(); else renderStatus(); });
    st.optsKey = optsKey();
    if (Panels.tab === 'layout') arm();
  }

  return {
    init, opts, compute, apply, applyCand, cancel, keep, quickApply, shuffle, swapSel, rebase, relayout,
    tryAnother: shuffle, cancelPreview: cancel,
    dirty, previewing: dirty, active: () => !!st.base, result: () => st.res, current: () => st.res && (st.res.cur || st.res.best),
    _internals: { readingOrder, freeRects, regionsFor, ab, linearize },
  };
})();
