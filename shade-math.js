// Colour maths for Shade Cam (web). No browser code here, so it is tested with Node.
(function (root) {
  'use strict';
  function toLinear(c8) {
    var c = c8 / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  // Average of one box in one frame. data = RGBA bytes from a canvas.
  function patch(data) {
    var r = 0, g = 0, b = 0, clipped = 0, n = data.length / 4;
    for (var i = 0; i < data.length; i += 4) {
      if (data[i] >= 250 || data[i + 1] >= 250 || data[i + 2] >= 250) clipped++;
      r += toLinear(data[i]); g += toLinear(data[i + 1]); b += toLinear(data[i + 2]);
    }
    return { mean: [r / n, g / n, b / n], clipped: n ? clipped / n : 0 };
  }

  function f(t) { return t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116; }

  // Linear sRGB (white = 1,1,1) to CIE L*a*b*, D65
  function linearToLab(r, g, b) {
    var x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
    var y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
    var z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;
    var fx = f(x), fy = f(y), fz = f(z);
    return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
  }

  function deltaE2000(s, t) {
    var rad = Math.PI / 180, p25 = 6103515625;
    var cm = (Math.hypot(s.a, s.b) + Math.hypot(t.a, t.b)) / 2;
    var g = 0.5 * (1 - Math.sqrt(Math.pow(cm, 7) / (Math.pow(cm, 7) + p25)));
    var a1 = (1 + g) * s.a, a2 = (1 + g) * t.a;
    var c1 = Math.hypot(a1, s.b), c2 = Math.hypot(a2, t.b);
    var h1 = c1 === 0 ? 0 : Math.atan2(s.b, a1) / rad, h2 = c2 === 0 ? 0 : Math.atan2(t.b, a2) / rad;
    if (h1 < 0) h1 += 360;
    if (h2 < 0) h2 += 360;
    var dh = 0, hm = h1 + h2;
    if (c1 * c2 !== 0) {
      dh = h2 - h1;
      if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
      hm = Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : (h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2);
    }
    var dL = t.L - s.L, dC = c2 - c1, dH = 2 * Math.sqrt(c1 * c2) * Math.sin(dh / 2 * rad);
    var lm = (s.L + t.L) / 2, cp = (c1 + c2) / 2;
    var T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad)
          + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.20 * Math.cos((4 * hm - 63) * rad);
    var l50 = (lm - 50) * (lm - 50);
    var sl = 1 + 0.015 * l50 / Math.sqrt(20 + l50), sc = 1 + 0.045 * cp, sh = 1 + 0.015 * cp * T;
    var rc = 2 * Math.sqrt(Math.pow(cp, 7) / (Math.pow(cp, 7) + p25));
    var rt = -Math.sin(60 * Math.exp(-Math.pow((hm - 275) / 25, 2)) * rad) * rc;
    var x = dL / sl, y = dC / sc, z = dH / sh;
    return Math.sqrt(x * x + y * y + z * z + rt * y * z);
  }

  function direction(std, smp) {
    var parts = [];
    if (Math.abs(smp.L - std.L) >= 0.5) parts.push(smp.L < std.L ? 'Darker' : 'Lighter');
    if (Math.abs(smp.a - std.a) >= 0.5) parts.push(smp.a < std.a ? 'Greener' : 'Redder');
    if (Math.abs(smp.b - std.b) >= 0.5) parts.push(smp.b < std.b ? 'Bluer' : 'Yellower');
    return parts.length ? parts.join(', ') : 'Same';
  }

  // Rough guide only: a phone camera cannot resolve small differences.
  function verdict(de) {
    return de < 1.5 ? 'NO CLEAR DIFFERENCE' : de < 3 ? 'SMALL DIFFERENCE' : de < 6 ? 'CLEAR DIFFERENCE' : 'LARGE DIFFERENCE';
  }

  // frames: [{white, standard, sample}] of patch() results, one per camera frame.
  // Each frame's fabric is divided by that same frame's white paper, so a camera
  // that keeps adjusting its exposure (iPhone Safari) still gives a steady answer.
  // profile (optional) = the camera calibration, so both tabs give the same L a b.
  function compare(frames, profile) {
    if (!frames.length) return { problem: 'No picture from the camera.' };
    var n = frames.length, ratio = { standard: [0, 0, 0], sample: [0, 0, 0] }, clip = { white: 0, standard: 0, sample: 0 }, darkest = 1;
    frames.forEach(function (fr) {
      darkest = Math.min(darkest, fr.white.mean[0], fr.white.mean[1], fr.white.mean[2]);
      ['white', 'standard', 'sample'].forEach(function (k) { clip[k] += fr[k].clipped / n; });
      ['standard', 'sample'].forEach(function (k) {
        for (var c = 0; c < 3; c++) ratio[k][c] += Math.min(fr[k].mean[c] / Math.max(fr.white.mean[c], 1e-6), 1.3) / n;
      });
    });
    if (clip.white > 0.02) return { problem: 'White paper is too bright. Put the fabrics on a large white sheet, or reduce the light.' };
    if (clip.standard > 0.02 || clip.sample > 0.02) return { problem: 'Glare on the fabric. Change the angle of the light.' };
    if (darkest < 0.10) return { problem: 'Too dark, or no white paper in the top box.' };
    var bare = linearToLab.apply(null, ratio.standard).L > 97 && linearToLab.apply(null, ratio.sample).L > 97;
    var std = linearToLab.apply(null, profile ? applyProfile(profile, ratio.standard) : ratio.standard);
    var smp = linearToLab.apply(null, profile ? applyProfile(profile, ratio.sample) : ratio.sample);
    if (bare) return { problem: 'Both boxes look like the white paper. Place the fabrics.' };
    var de = deltaE2000(std, smp);
    return { standard: std, sample: smp, deltaE: de, direction: direction(std, smp), verdict: verdict(de) };
  }

  // Exposure value to use next; steps darker while the white paper is washed out or close to it.
  // White fabric and the white ground of a print can be brighter than the paper, so there must be room above it.
  function nextExposure(white, current, minimum, step) {
    var top = Math.max(white.mean[0], white.mean[1], white.mean[2]), lost = white.clipped > 0.005;
    if (!lost && top <= 0.70) return current;
    // washed out: a full step, because the real brightness is not known; otherwise only as much as needed
    return Math.max(minimum, current - Math.max(step || 0, lost ? 0.33 : Math.min(0.33, Math.log(top / 0.66) / Math.LN2)));
  }

  function swapAgrees(first, second) {
    return Math.abs(first - second) <= Math.max(0.7, 0.3 * Math.max(first, second));
  }

  // ---------- colour codes ----------
  var LIN = new Float64Array(256);
  for (var i8 = 0; i8 < 256; i8++) LIN[i8] = toLinear(i8);

  // Linear light 0..1 to a screen value 0..255 (not rounded)
  function toScreen(v) {
    v = v > 0 ? (v < 1 ? v : 1) : 0;
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  }

  function toHex(rgb) {
    return '#' + rgb.map(function (v) { return (v < 16 ? '0' : '') + v.toString(16); }).join('').toUpperCase();
  }

  function labToLinear(lab) {
    function g(t) { return t > 6 / 29 ? t * t * t : (116 * t - 16) * 27 / 24389; }
    var fy = (lab.L + 16) / 116;
    var x = 0.95047 * g(fy + lab.a / 500), y = g(fy), z = 1.08883 * g(fy - lab.b / 200);
    return [3.2404542 * x - 1.5371385 * y - 0.4985314 * z, -0.9692660 * x + 1.8760108 * y + 0.0415560 * z, 0.0556434 * x - 0.2040259 * y + 1.0572252 * z];
  }

  // HEX, RGB and L*a*b* of one colour. outside = too vivid for HEX/RGB, so the code is the nearest one.
  function describe(lin) {
    var rgb = lin.map(function (v) { return Math.round(toScreen(v)); }), lab = linearToLab(lin[0], lin[1], lin[2]);
    return { lin: lin, lab: lab, rgb: rgb, hex: toHex(rgb), outside: deltaE2000(lab, linearToLab(LIN[rgb[0]], LIN[rgb[1]], LIN[rgb[2]])) > 1.5 };
  }

  // What a person typed, as L*a*b*, or null. kind = 'hex', 'rgb' or 'lab'
  function parseColour(kind, text) {
    if (kind === 'hex') {
      var h = /^\s*#?([0-9a-f]{6})\s*$/i.exec(text);
      if (!h) return null;
      var n = parseInt(h[1], 16);
      return linearToLab(LIN[n >> 16], LIN[(n >> 8) & 255], LIN[n & 255]);
    }
    var v = (text.replace(/\u2212/g, '-').match(/-?\d+(\.\d+)?/g) || []).map(Number);
    if (v.length !== 3) return null;
    if (kind === 'rgb') {
      if (v.some(function (c) { return c < 0 || c > 255 || c % 1; })) return null;
      return linearToLab(LIN[v[0]], LIN[v[1]], LIN[v[2]]);
    }
    if (v[0] < 0 || v[0] > 100 || Math.abs(v[1]) > 128 || Math.abs(v[2]) > 128) return null;
    return { L: v[0], a: v[1], b: v[2] };
  }

  // ---------- reading the picture ----------
  // Positions are measured from the middle of the picture, in units of its short side.
  var GUIDE = { window: 0.22, sample: 0.16, ringIn: 0.27, ringOut: 0.44, chart: 0.29 };

  // 8-bit camera pictures to linear light. Several pictures are averaged. reuse = an earlier result to overwrite.
  function linearise(list, reuse) {
    var w = list[0].width, h = list[0].height, n = w * h;
    var im = reuse && reuse.w === w && reuse.h === h ? reuse : { w: w, h: h, lin: new Float32Array(n * 3), clip: new Uint8Array(n) };
    var lin = im.lin, clip = im.clip, share = 1 / list.length;
    lin.fill(0); clip.fill(0);
    list.forEach(function (p) {
      var d = p.data;
      for (var k = 0, i = 0, j = 0; k < n; k++, i += 4, j += 3) {
        lin[j] += LIN[d[i]] * share; lin[j + 1] += LIN[d[i + 1]] * share; lin[j + 2] += LIN[d[i + 2]] * share;
        if (d[i] >= 250 || d[i + 1] >= 250 || d[i + 2] >= 250) clip[k] = 1;
      }
    });
    return im;
  }

  // Average colour of a small square around (u, v)
  function cell(im, u, v, half) {
    var s = Math.min(im.w, im.h), cx = im.w / 2 + u * s, cy = im.h / 2 + v * s, e = half * s;
    var x0 = Math.max(0, Math.round(cx - e)), x1 = Math.min(im.w, Math.max(x0 + 1, Math.round(cx + e)));
    var y0 = Math.max(0, Math.round(cy - e)), y1 = Math.min(im.h, Math.max(y0 + 1, Math.round(cy + e)));
    var r = 0, g = 0, b = 0, c = 0, n = 0;
    for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) {
      var k = y * im.w + x, j = k * 3;
      r += im.lin[j]; g += im.lin[j + 1]; b += im.lin[j + 2]; c += im.clip[k]; n++;
    }
    return { u: u, v: v, rgb: [r / n, g / n, b / n], clip: c / n };
  }

  function solve(A, b) {
    var n = b.length, m = A.map(function (r, i) { return r.concat(b[i]); }), i, j, k, f;
    for (i = 0; i < n; i++) {
      var p = i;
      for (k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[p][i])) p = k;
      var t = m[i]; m[i] = m[p]; m[p] = t;
      if (Math.abs(m[i][i]) < 1e-14) return null;
      for (k = i + 1; k < n; k++) { f = m[k][i] / m[i][i]; for (j = i; j <= n; j++) m[k][j] -= f * m[i][j]; }
    }
    var x = [];
    for (i = n - 1; i >= 0; i--) { f = m[i][n]; for (j = i + 1; j < n; j++) f -= m[i][j] * x[j]; x[i] = f / m[i][i]; }
    return x;
  }

  function median(list) {
    var s = list.slice().sort(function (a, b) { return a - b; });
    return s[Math.floor(s.length / 2)];
  }

  // Weighted least squares; rows = basis values, y = wanted values
  function leastSquares(rows, y, w) {
    var n = rows[0].length, A = [], q = [], i, j, k;
    for (i = 0; i < n; i++) { A.push([]); q.push(0); for (j = 0; j < n; j++) A[i].push(i === j ? 1e-9 : 0); }
    for (k = 0; k < rows.length; k++) if (w[k] > 0) for (i = 0; i < n; i++) {
      q[i] += w[k] * rows[k][i] * y[k];
      for (j = 0; j < n; j++) A[i][j] += w[k] * rows[k][i] * rows[k][j];
    }
    return solve(A, q);
  }

  // Fits the same kind of surface to all three colours and ignores cells that do not belong
  // (a shadow, the fabric's edge, a mark on the paper). off[k] = how far cell k is from the surface.
  function robustSurface(rows, values) {
    var n = rows.length, mid = [0, 1, 2].map(function (c) { return median(values.map(function (v) { return v[c]; })); });
    var w = values.map(function (v) {
      var d = Math.max(Math.abs(v[0] / mid[0] - 1), Math.abs(v[1] / mid[1] - 1), Math.abs(v[2] / mid[2] - 1)) / 0.15;
      return 1 / (1 + d * d);
    }), fit = null, off = [];
    for (var pass = 0; pass < 14; pass++) {
      var next = [0, 1, 2].map(function (c) { return leastSquares(rows, values.map(function (v) { return v[c]; }), w); });
      if (next.indexOf(null) >= 0) return null;
      fit = next;
      off = rows.map(function (r, k) {
        var worst = 0;
        for (var c = 0; c < 3; c++) {
          var p = 0;
          for (var i = 0; i < r.length; i++) p += r[i] * fit[c][i];
          worst = Math.max(worst, Math.abs(values[k][c] / Math.max(p, 1e-6) - 1));
        }
        return worst;
      });
      var cut = 4.7 * Math.max(0.008, 1.48 * median(off));
      w = off.map(function (d) { var t = d / cut; return t < 1 ? (1 - t * t) * (1 - t * t) : 0; });
    }
    return { fit: fit, off: off, n: n };
  }

  // How much the lens darkens the picture at (u, v); 1 in the middle
  function shadeAt(shade, c, u, v) {
    if (!shade) return 1;
    var s = shade[c], q = u * u + v * v;
    return Math.exp(s[0] * u * u + s[1] * u * v + s[2] * v * v + s[3] * q * q);
  }

  // Washed-out paper: is it washed out everywhere, or does the light come from one side? The part that is
  // not washed out still shows how steeply the light changes.
  function tooBright(cells) {
    var rest = cells.filter(function (c) { return c.clip <= 0.02; });
    if (rest.length < cells.length * 0.15) return 'bright';
    var surface = robustSurface(rest.map(function (c) { return [1, c.u, c.v]; }), rest.map(function (c) { return c.rgb.map(function (v) { return Math.max(v, 1e-6); }); }));
    return surface && steepness(surface.fit) > 0.3 ? 'uneven' : 'bright';
  }
  // Change of light across the fabric window, as a share of the light in the middle
  function steepness(fit) { return Math.max.apply(null, fit.map(function (p) { return Math.hypot(p[1], p[2]) / Math.max(p[0], 1e-6); })) * 2 * GUIDE.window; }

  // Turns the white-paper cells into the light level at any point of the picture.
  // white (optional) = result of readWhite(): how the lens darkens, and the paper's tint at that time.
  function paperLight(cells, white0) {
    var shade = white0 && white0.shade;
    var white = cells.filter(function (c) { return c.clip <= 0.02; });
    if (white.length < cells.length * 0.9) return { problem: tooBright(cells), level: [0, 1, 2].map(function (i) { return median(cells.map(function (c) { return c.rgb[i]; })); }) };
    var values = white.map(function (c) { return c.rgb.map(function (v, i) { return Math.max(v, 1e-6) / shadeAt(shade, i, c.u, c.v); }); });
    var surface = robustSurface(white.map(function (c) { return [1, c.u, c.v]; }), values);
    if (!surface) return { problem: 'paper' };
    var f = surface.fit, level = f.map(function (p) { return p[0]; });
    var bright = 0.2126 * level[0] + 0.7152 * level[1] + 0.0722 * level[2];
    if (bright < 0.06) return { problem: 'dark', level: level };
    var tint = linearToLab(level[0] / bright * PAPER, level[1] / bright * PAPER, level[2] / bright * PAPER);
    if (Math.hypot(tint.a, tint.b) > 25) return { problem: 'paper', level: level };
    var seen = surface.off.filter(function (d) { return d < 0.06; }).length / white.length;
    // Paper is the brightest thing here, so cells well above the fitted level mean the fit is sitting on a table or fabric.
    var above = values.filter(function (v, k) {
      return [0, 1, 2].every(function (c) { return v[c] > 1.12 * (f[c][0] + f[c][1] * white[k].u + f[c][2] * white[k].v); });
    }).length / white.length;
    if (seen < 0.75 || above > 0.03) return { problem: 'paper', level: level, seen: seen };
    var slope = steepness(f);
    if (slope > 0.45) return { problem: 'uneven', level: level, slope: slope };
    var was = white0 && white0.tint;
    return {
      level: level, tint: tint, seen: seen, slope: slope, changed: !!was && Math.hypot(tint.a - was.a, tint.b - was.b) > 8,
      at: function (c, u, v) { return (f[c][0] + f[c][1] * u + f[c][2] * v) * shadeAt(shade, c, u, v); }
    };
  }

  function gridCells(im, half, n, keep) {
    var out = [], d = 2 * half / n;
    for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) {
      var u = -half + (i + 0.5) * d, v = -half + (j + 0.5) * d;
      if (keep(u, v)) out.push(cell(im, u, v, d / 2));
    }
    return out;
  }

  // Does white paper reach into the area that is measured? Looks from all four sides where the fabric begins.
  // A print may have a white ground or white stripes itself, so one white side is not enough: the hole in the paper
  // is square, and the other sides show how large it is. n = cells across the view, m = cells before the measured area.
  function paperInside(view, n, m) {
    function white(i) { return Math.min(view[3 * i], view[3 * i + 1], view[3 * i + 2]) > 0.9; }
    var from = [0, 1, 2, 3].map(function (side) {
      var deep = [];
      for (var row = Math.round(n * 0.3); row < n * 0.7; row++) {
        var d = 0;
        while (d < n && white(side === 0 ? row * n + d : side === 1 ? row * n + n - 1 - d : side === 2 ? d * n + row : (n - 1 - d) * n + row)) d++;
        deep.push(d);
      }
      return deep.sort(function (p, q) { return p - q; })[Math.floor(deep.length / 10)];
    });
    if (Math.max.apply(null, from) > n / 2) return false;       // nearly all white itself: white paper does no harm
    if (Math.min.apply(null, from) >= m) return true;           // too far away
    var size = Math.max(n - from[0] - from[1], n - from[2] - from[3]);
    return [[from[0], from[1]], [from[2], from[3]]].some(function (q) {
      var near = Math.min(q[0], q[1]), far = Math.max(q[0], q[1]);
      if (far < m) return false;
      if (near <= 1) return true;                               // the fabric goes on beyond the other side: moved sideways
      return n - size - near >= m || n - near - far >= size - 4;
    });
  }

  // One picture of fabric in the middle with white paper all around it.
  // ratio = fabric light divided by paper light, so it does not depend on the exposure.
  function readWindow(im, white) {
    var edge = GUIDE.ringIn + GUIDE.ringOut / 24;
    var light = paperLight(gridCells(im, GUIDE.ringOut, 24, function (u, v) { return Math.max(Math.abs(u), Math.abs(v)) > edge; }), white);
    if (light.problem) return { problem: light.problem, light: light };
    // the measured area is 48 cells wide, with 16 more on every side to see where the fabric ends
    var n = 48, more = 16, all = n + 2 * more, view = new Float32Array(all * all * 3), grid = new Float32Array(n * n * 3), sum = [0, 0, 0], clipped = 0, k = 0, g = 0;
    gridCells(im, GUIDE.sample * all / n, all, function () { return true; }).forEach(function (q, i) {
      var x = i % all - more, y = Math.floor(i / all) - more, inside = x >= 0 && y >= 0 && x < n && y < n;
      for (var c = 0; c < 3; c++) { var v = view[k++] = q.rgb[c] / light.at(c, q.u, q.v); if (inside) { grid[g++] = v; sum[c] += v; } }
      if (inside) clipped += q.clip;
    });
    var ratio = sum.map(function (v) { return v / (n * n); });
    // vivid orange or red can beat the paper in one colour, but not in overall brightness
    if (clipped / (n * n) > 0.01 || 0.2126 * ratio[0] + 0.7152 * ratio[1] + 0.0722 * ratio[2] > 1.15) return { problem: 'glare', light: light };
    if (paperInside(view, all, more)) return { problem: 'small', light: light };
    var same = Math.max(Math.abs(ratio[0] - 1), Math.abs(ratio[1] - 1), Math.abs(ratio[2] - 1)) < 0.05;
    return { ratio: ratio, grid: grid, n: n, light: light, warning: light.changed ? 'changed' : same ? 'same' : light.slope > 0.2 ? 'slope' : '' };
  }

  // A plain white sheet that fills the picture: learns how the lens darkens towards the edges.
  function readWhite(im) {
    var s = Math.min(im.w, im.h), d = 0.06, cells = [], hu = im.w / s / 2 - 0.04, hv = im.h / s / 2 - 0.04;
    for (var v = -hv; v <= hv; v += d) for (var u = -hu; u <= hu; u += d) cells.push(cell(im, u, v, d / 2));
    if (cells.filter(function (c) { return c.clip > 0.02; }).length > cells.length * 0.02) return { problem: tooBright(cells) };
    var rows = cells.map(function (c) { var q = c.u * c.u + c.v * c.v; return [1, c.u, c.v, c.u * c.u, c.u * c.v, c.v * c.v, q * q]; });
    var logs = cells.map(function (c) { return c.rgb.map(function (x) { return 10 + Math.log(Math.max(x, 1e-5)); }); });
    var surface = robustSurface(rows, logs);
    if (!surface) return { problem: 'sheet' };
    var f = surface.fit, level = f.map(function (p) { return Math.exp(p[0] - 10); });
    var bright = 0.2126 * level[0] + 0.7152 * level[1] + 0.0722 * level[2];
    if (bright < 0.06) return { problem: 'dark' };
    var tint = linearToLab(level[0] / bright * PAPER, level[1] / bright * PAPER, level[2] / bright * PAPER);
    if (Math.hypot(tint.a, tint.b) > 30) return { problem: 'sheet' };
    var worst = 0, wrong = 0, low = Infinity, high = 0;
    cells.forEach(function (c, k) {
      var fitted = 0;
      rows[k].forEach(function (r, i) { fitted += r * f[1][i]; });
      var ratio = Math.abs(Math.exp(logs[k][1] - fitted) - 1);
      worst = Math.max(worst, ratio);
      if (ratio > 0.08) wrong++;
      if (Math.max(Math.abs(c.u), Math.abs(c.v)) < GUIDE.ringOut) { low = Math.min(low, c.rgb[1]); high = Math.max(high, c.rgb[1]); }
    });
    if (wrong > cells.length * 0.04) return { problem: 'sheet' };
    if (low / high < 0.5) return { problem: 'uneven', even: low / high };
    return { shade: f.map(function (p) { return p.slice(3); }), level: level, tint: tint, even: low / high };
  }

  // ---------- camera calibration ----------
  // Plain copy paper reflects about 85 % of the light (L* about 94). It is the only fixed number used
  // when no known colours have been read.
  var PAPER = 0.85, LP = Math.log(PAPER);
  // 3 gains, contrast (2), stray light, 6 numbers that mix the colours
  var BASIC = [LP, LP, LP, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  var SPREAD = [0.2, 0.2, 0.2, 0.15, 0.05, 0.01, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3];

  // Fabric-to-paper ratio to the fabric's real colour (linear, D65 daylight)
  function applyProfile(p, r) {
    var t = [0, 1, 2].map(function (c) {
      var l = Math.log(Math.max((r[c] - p[5]) / (1 - p[5]), 1e-4));
      return Math.exp(p[c] + Math.exp(p[3]) * l + p[4] * l * l);
    });
    return [t[0] + p[6] * (t[1] - t[0]) + p[7] * (t[2] - t[0]), t[1] + p[8] * (t[0] - t[1]) + p[9] * (t[2] - t[1]), t[2] + p[10] * (t[0] - t[2]) + p[11] * (t[1] - t[2])];
  }

  function profileLab(p, r) { var c = applyProfile(p, r); return linearToLab(c[0], c[1], c[2]); }

  function profileErrors(p, points, weight) {
    var e = [];
    points.forEach(function (q, k) {
      var m = profileLab(p, q.ratio), t = q.lab, C = Math.hypot(t.a, t.b), x = C ? t.a / C : 1, y = C ? t.b / C : 0;
      var da = m.a - t.a, db = m.b - t.b, w = weight ? weight[k] : 1;
      e.push(w * (m.L - t.L), w * (da * x + db * y) / (1 + 0.045 * C), w * (db * x - da * y) / (1 + 0.015 * C));
    });
    for (var i = 0; i < p.length; i++) e.push((p[i] - BASIC[i]) / SPREAD[i]);
    return e;
  }

  function sumSquares(e) { var s = 0; for (var i = 0; i < e.length; i++) s += e[i] * e[i]; return s; }

  // Finds the calibration that makes the known colours read right. points = [{ratio, lab}]
  function fitProfile(points, start) {
    var p = (start || BASIC).slice(), weight = points.map(function () { return 1; });
    for (var round = 0; round < 3; round++) {
      var e = profileErrors(p, points, weight), best = sumSquares(e), damp = 0.01;
      for (var step = 0; step < 40; step++) {
        var J = p.map(function (v, i) { var q = p.slice(); q[i] += 1e-5; return profileErrors(q, points, weight).map(function (x, k) { return (x - e[k]) / 1e-5; }); });
        var A = J.map(function (a, i) { return J.map(function (b, j) { var s = 0; for (var k = 0; k < a.length; k++) s += a[k] * b[k]; return i === j ? s * (1 + damp) : s; }); });
        var x = solve(A, J.map(function (a) { var s = 0; for (var k = 0; k < a.length; k++) s -= a[k] * e[k]; return s; }));
        if (!x) break;
        var next = p.map(function (v, i) { return v + x[i]; }), en = profileErrors(next, points, weight), sum = sumSquares(en);
        if (sum < best) { var small = best - sum < 1e-7 * best; p = next; e = en; best = sum; damp = Math.max(damp / 5, 1e-8); if (small) break; }
        else { damp *= 6; if (damp > 1e9) break; }
      }
      // one damaged or shiny patch must not spoil the rest
      weight = points.map(function (q) { var d = deltaE2000(profileLab(p, q.ratio), q.lab) / 5; return 1 / Math.sqrt(1 + d * d); });
    }
    return p;
  }

  function average(list) { return list.reduce(function (a, b) { return a + b; }, 0) / list.length; }

  // Honest accuracy: each known colour is predicted by a calibration that never saw it.
  function checkProfile(points, p) {
    return average(points.map(function (q, k) {
      var rest = points.filter(function (x, i) { return i !== k; });
      return deltaE2000(profileLab(fitProfile(rest, p), q.ratio), q.lab);
    }));
  }

  // Colours taught one at a time only correct shades close to them, so one wrong entry cannot spoil the others.
  function teachShift(lab, taught, p) {
    var total = 0, L = 0, a = 0, b = 0;
    (taught || []).forEach(function (t) {
      var seen = profileLab(p, t.ratio), d = deltaE2000(lab, seen) / 10, k = Math.exp(-d * d);
      total += k; L += k * (t.lab.L - seen.L); a += k * (t.lab.a - seen.a); b += k * (t.lab.b - seen.b);
    });
    var s = 1 / Math.max(1, total);
    return { L: lab.L + L * s, a: lab.a + a * s, b: lab.b + b * s, used: total > 0.3 };
  }

  function corrected(lin, p, taught) {
    var fixed = teachShift(linearToLab(lin[0], lin[1], lin[2]), taught, p), out = describe(fixed.used ? labToLinear(fixed) : lin);
    out.taught = fixed.used;
    return out;
  }
  function colourOf(ratio, p, taught) { return corrected(applyProfile(p, ratio), p, taught); }

  // ---------- 24-colour chart ----------
  // Published L*a*b* (D50) of the ColorChecker Classic made after November 2014, row by row.
  var CHART = [[37.54, 14.37, 14.92], [64.66, 19.27, 17.5], [49.32, -3.82, -22.54], [43.46, -12.74, 22.72], [54.94, 9.61, -24.79], [70.48, -32.26, -0.37],
    [62.73, 35.83, 56.5], [39.43, 10.75, -45.17], [50.57, 48.64, 16.67], [30.1, 22.54, -20.87], [71.77, -24.13, 58.19], [71.51, 18.24, 67.37],
    [28.37, 15.42, -49.8], [54.38, -39.72, 32.27], [42.43, 51.05, 28.62], [81.8, 2.67, 80.41], [50.63, 51.28, -14.12], [49.57, -29.71, -28.32],
    [95.19, -1.03, 2.93], [81.29, -0.57, 0.44], [66.89, -0.75, -0.06], [50.76, -0.13, 0.14], [35.63, -0.46, -0.48], [20.64, 0.07, -0.46]];

  // L*a*b* under D50 to L*a*b* under D65 (Bradford)
  function d50ToD65(q) {
    function g(t) { return t > 6 / 29 ? t * t * t : (116 * t - 16) * 27 / 24389; }
    var fy = (q[0] + 16) / 116, x = 0.96422 * g(fy + q[1] / 500), y = g(fy), z = 0.82521 * g(fy - q[2] / 200);
    var X = (0.9555766 * x - 0.0230393 * y + 0.0631636 * z) / 0.95047, Y = -0.0282895 * x + 1.0099416 * y + 0.0210077 * z;
    var Z = (0.0122982 * x - 0.0204830 * y + 1.3299098 * z) / 1.08883;
    return { L: 116 * f(Y) - 16, a: 500 * (f(X) - f(Y)), b: 200 * (f(Y) - f(Z)) };
  }
  var CHART_LAB = CHART.map(d50ToD65);

  // Middle of patch (i across, j down) from the chart's four corners
  function patchAt(q, i, j, nx, ny) {
    var s = (i + 0.5) / nx, t = (j + 0.5) / ny;
    return [0, 1].map(function (k) { return (1 - t) * ((1 - s) * q[0][k] + s * q[1][k]) + t * ((1 - s) * q[2][k] + s * q[3][k]); });
  }

  // Finds the chart on the white paper by its dark frame. Returns its middle, size and turn, or null.
  function findChart(im, light) {
    var step = 0.008, reach = GUIDE.chart + 0.05, us = [], vs = [], u, v;
    for (v = -reach; v <= reach; v += step) for (u = -reach; u <= reach; u += step) {
      var q = cell(im, u, v, step / 2).rgb;
      if ((q[0] / light.at(0, u, v) + q[1] / light.at(1, u, v) + q[2] / light.at(2, u, v)) / 3 < 0.5) { us.push(u); vs.push(v); }
    }
    var n = us.length;
    if (n < 400) return null;
    function box(turn) {
      var co = Math.cos(turn), si = Math.sin(turn), x = new Float32Array(n), y = new Float32Array(n), lo = Math.floor(n * 0.004), hi = n - 1 - lo;
      for (var k = 0; k < n; k++) { x[k] = us[k] * co + vs[k] * si; y[k] = vs[k] * co - us[k] * si; }
      x.sort(); y.sort();
      var w = x[hi] - x[lo] + step, h = y[hi] - y[lo] + step, mx = (x[hi] + x[lo]) / 2, my = (y[hi] + y[lo]) / 2;
      return { turn: turn, w: w, h: h, u: mx * co - my * si, v: mx * si + my * co, area: w * h };
    }
    var best = box(0), t;
    for (t = -0.28; t <= 0.281; t += 0.02) { var b = box(t); if (b.area < best.area) best = b; }
    for (t = best.turn - 0.015; t <= best.turn + 0.0151; t += 0.005) { b = box(t); if (b.area < best.area) best = b; }
    var shape = Math.max(best.w, best.h) / Math.min(best.w, best.h);
    return shape > 1.15 && shape < 1.95 && Math.min(best.w, best.h) > 0.15 && n / (best.area / step / step) > 0.5 ? best : null;
  }

  // The 24-patch chart on white paper, anywhere inside the guide and either way round.
  function readChart(im, white) {
    var s = Math.min(im.w, im.h), edge = GUIDE.chart + 0.03;
    var light = paperLight(gridCells(im, GUIDE.ringOut, 25, function (u, v) { return Math.max(Math.abs(u), Math.abs(v)) > edge; }), white);
    if (light.problem) return { problem: light.problem === 'paper' ? 'chartpaper' : light.problem };
    var found = findChart(im, light);
    if (!found) return { problem: 'chart' };
    var wide = found.w > found.h, nx = wide ? 6 : 4, ny = wide ? 4 : 6, P = Math.min(found.w / nx, found.h / ny);

    // How uneven the patches look when the chart has corners q; smallest when every patch is well inside its square
    function cost(q) {
      var sum = 0, reach = P * 0.31;
      for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) {
        var m = patchAt(q, i, j, nx, ny), n = 0, a = [0, 0, 0], b = [0, 0, 0], c;
        for (var y = -2; y <= 2; y++) for (var x = -2; x <= 2; x++) {
          var px = Math.round(im.w / 2 + (m[0] + x / 2 * reach) * s), py = Math.round(im.h / 2 + (m[1] + y / 2 * reach) * s);
          if (px < 0 || py < 0 || px >= im.w || py >= im.h) return 99;
          var k = (py * im.w + px) * 3; n++;
          for (c = 0; c < 3; c++) { var e = Math.sqrt(im.lin[k + c]); a[c] += e; b[c] += e * e; }
        }
        var bad = 0;
        for (c = 0; c < 3; c++) bad = Math.max(bad, Math.sqrt(Math.max(0, b[c] / n - a[c] * a[c] / n / n)) / (a[c] / n + 0.08));
        sum += Math.min(bad, 0.4);
      }
      return sum / 24;
    }
    function corners(du, dv, w, h) {
      var co = Math.cos(found.turn), si = Math.sin(found.turn);
      return [[-w, -h], [w, -h], [-w, h], [w, h]].map(function (c) { var x = c[0] / 2 + du, y = c[1] / 2 + dv; return [found.u + x * co - y * si, found.v + x * si + y * co]; });
    }
    // The frame around the patches differs from chart to chart, so try several sizes inside it, then adjust each corner.
    var best = null, low = Infinity, sw, sh, du, dv, q, e;
    for (sw = 0.8; sw <= 1.001; sw += 0.04) for (sh = 0.8; sh <= 1.001; sh += 0.04) for (du = -0.3; du <= 0.301; du += 0.15) for (dv = -0.3; dv <= 0.301; dv += 0.15) {
      q = corners(du * P, dv * P, found.w * sw, found.h * sh); e = cost(q);
      if (e < low) { low = e; best = q; }
    }
    for (var step = 0.12 * P; step > 0.01 * P; step /= 2) for (var again = 0; again < 3; again++) for (var k = 0; k < 8; k++) [-step, step].forEach(function (move) {
      var t = best.map(function (c) { return c.slice(); }); t[k >> 1][k & 1] += move;
      var c2 = cost(t);
      if (c2 < low) { low = c2; best = t; }
    });

    var spots = [], rough = 0;
    for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) {
      var m = patchAt(best, i, j, nx, ny), one = cell(im, m[0], m[1], P * 0.2), parts = [];
      for (var y = -1; y <= 1; y += 2) for (var x = -1; x <= 1; x += 2) parts.push(cell(im, m[0] + x * P * 0.11, m[1] + y * P * 0.11, P * 0.09).rgb);
      var bad = Math.max.apply(null, [0, 1, 2].map(function (c) { var l = parts.map(function (p) { return Math.sqrt(p[c]); }); return (Math.max.apply(null, l) - Math.min.apply(null, l)) / (Math.sqrt(one.rgb[c]) + 0.08); }));
      if (bad > 0.12) rough++;
      spots.push({ u: m[0], v: m[1], i: i, j: j, clip: one.clip, ratio: one.rgb.map(function (a, c) { return a / light.at(c, m[0], m[1]); }) });
    }
    if (rough > 3) return { problem: 'chart', rough: rough };

    // Read it both ways round and keep the way that fits the published colours
    var ways = [0, 1].map(function (flip) {
      var points = spots.map(function (p) {
        var col = wide ? p.i : p.j, row = wide ? p.j : 3 - p.i;
        if (flip) { col = 5 - col; row = 3 - row; }
        return { ratio: p.ratio, lab: CHART_LAB[row * 6 + col], patch: row * 6 + col, u: p.u, v: p.v, clip: p.clip };
      });
      return { points: points, before: average(points.map(function (p) { return deltaE2000(profileLab(BASIC, p.ratio), p.lab); })) };
    }).sort(function (a, b) { return a.before - b.before; });
    var use = ways[0], good = use.points.filter(function (p) { return p.clip < 0.02; });
    if (use.before > 20 || ways[1].before < use.before * 1.3) return { problem: 'chart', before: use.before };
    if (good.length < 20) return { problem: 'glare' };
    var p = fitProfile(good), after = checkProfile(good, p);
    if (after > 6 || after > use.before) return { problem: 'chartfit', before: use.before, after: after };
    return { p: p, before: use.before, after: after, level: light.level, size: P, points: use.points };
  }

  // ---------- the colours of a print ----------
  // Lab bent so that plain distances are close to dE2000; quick enough for every cell of a picture
  function evenly(q) {
    var c = Math.hypot(q.a, q.b), k = c > 1e-6 ? Math.log(1 + 0.045 * c) / (0.045 * c) : 1;
    return [q.L, q.a * k, q.b * k];
  }

  // Cuts a picture into small cells and marks the "flat" ones: cells that lie inside an area of one colour.
  // Where two colours meet, the camera only sees their mix, and that is not a colour of the fabric.
  function study(pic, size) {
    var z = size || Math.max(2, Math.round(Math.max(pic.w, pic.h) / 260)), w = Math.floor(pic.w / z), h = Math.floor(pic.h / z), n = w * h;
    var raw = new Float32Array(3 * n), even = new Float32Array(3 * n), step = new Float32Array(n), flat = new Uint8Array(n), x, y, a, b, c, i, j;
    for (y = 0; y < h * z; y++) for (x = 0; x < w * z; x++) {
      i = 3 * (Math.floor(y / z) * w + Math.floor(x / z)); j = 3 * (y * pic.w + x);
      for (c = 0; c < 3; c++) raw[i + c] += pic.lin[j + c] / (z * z);
    }
    // softened over 3 x 3 cells, so that single yarns do not count
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var sum = [0, 0, 0], m = 0;
      for (b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) for (a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) { i = 3 * (b * w + a); sum[0] += raw[i]; sum[1] += raw[i + 1]; sum[2] += raw[i + 2]; m++; }
      var q = evenly(linearToLab(sum[0] / m, sum[1] / m, sum[2] / m)); i = 3 * (y * w + x);
      even[i] = q[0]; even[i + 1] = q[1]; even[i + 2] = q[2];
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var most = 0; i = 3 * (y * w + x);
      for (b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) for (a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) {
        j = 3 * (b * w + a); var dl = even[i] - even[j], da = even[i + 1] - even[j + 1], db = even[i + 2] - even[j + 2]; most = Math.max(most, dl * dl + da * da + db * db);
      }
      step[y * w + x] = Math.sqrt(most);
    }
    // a coarse cloth is never quite flat, so the limit follows its calmest fifth
    var calm = Array.prototype.slice.call(step).sort(function (p1, p2) { return p1 - p2; })[Math.floor(n / 5)], limit = Math.min(3, Math.max(2, 2.5 * calm));
    for (i = 0; i < n; i++) flat[i] = step[i] < limit ? 1 : 0;
    return { w: w, h: h, size: z, raw: raw, even: even, step: step, flat: flat, limit: limit };
  }

  // The colours of a patterned fabric: only those seen on their own somewhere, so never a mix of two.
  // s = study() of the picture. owner tells for every cell which colour it belongs to.
  function findColours(s) {
    var w = s.w, h = s.h, n = w * h, even = s.even, raw = s.raw, i, k;
    var cells = [], inside = [];
    for (i = 0; i < n; i++) { cells.push(i); if (s.flat[i]) inside.push(i); }
    var out = { colours: [], owner: null, flat: inside.length / n, blend: false, rest: false };   // blend: some colours run into each other; rest: the list is not all there is
    if (out.flat < 0.1) return out;       // too fine: nowhere is one colour seen on its own
    function apart(c, p) { var d0 = even[3 * c] - p[0], d1 = even[3 * c + 1] - p[1], d2 = even[3 * c + 2] - p[2]; return Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2); }
    function distance(p, q) { var x = p[0] - q[0], y = p[1] - q[1], z = p[2] - q[2]; return Math.sqrt(x * x + y * y + z * z); }   // Math.hypot is slow
    function beside(c, see) { var cx = c % w; if (cx > 0) see(c - 1); if (cx < w - 1) see(c + 1); if (c >= w) see(c - w); if (c < n - w) see(c + w); }

    // 1. Heaps of flat cells with about the same colour, counted in small boxes
    var Z = 1.25, N = 76, boxes = new Map(), used = [];
    inside.forEach(function (c) {
      var e0 = even[3 * c], e1 = even[3 * c + 1], e2 = even[3 * c + 2], id = (Math.round(e0 / Z) * 1000 + Math.round(e1 / Z) + N) * 1000 + Math.round(e2 / Z) + N, q = boxes.get(id);
      if (!q) { q = { id: id, n: 0, s: [0, 0, 0] }; boxes.set(id, q); used.push(q); }
      q.n++; q.s[0] += e0; q.s[1] += e1; q.s[2] += e2;
    });
    used.forEach(function (q) {
      q.at = q.s.map(function (v) { return v / q.n; }); q.heap = 0;
      for (var i0 = -1; i0 <= 1; i0++) for (var i1 = -1; i1 <= 1; i1++) for (var i2 = -1; i2 <= 1; i2++) { var o = boxes.get(q.id + (i0 * 1000 + i1) * 1000 + i2); if (o) q.heap += o.n; }
    });
    // how full the space between two heaps is: 0 = nothing between them, 1 = one long heap
    function between(m, p) {
      var ax = [p[0] - m[0], p[1] - m[1], p[2] - m[2]], d2 = ax[0] * ax[0] + ax[1] * ax[1] + ax[2] * ax[2], line = new Float32Array(14), soft = [];
      used.forEach(function (q) {
        var v0 = q.at[0] - m[0], v1 = q.at[1] - m[1], v2 = q.at[2] - m[2], t = (v0 * ax[0] + v1 * ax[1] + v2 * ax[2]) / d2;
        if (t > -0.25 && t < 1.25 && v0 * v0 + v1 * v1 + v2 * v2 - t * t * d2 < 9) line[1 + Math.floor((t + 0.25) * 8)] += q.n;
      });
      for (var q = 1; q < 13; q++) soft.push(line[q - 1] + 2 * line[q] + line[q + 1]);
      return Math.min.apply(null, soft.slice(4, 8)) / Math.max(1, Math.min(Math.max.apply(null, soft.slice(0, 4)), Math.max.apply(null, soft.slice(8, 12))));
    }
    var mids = [], done = [];
    used.sort(function (p, q) { return q.heap - p.heap; }).forEach(function (pk) {
      var at = pk.at;
      if (pk.heap < 5 || mids.length > 23 || mids.some(function (m) { return distance(m, at) < 5; }) || done.some(function (m) { return distance(m, at) < 3; })) return;
      for (var t = 0; t < 4; t++) {
        var sum = [0, 0, 0], m = 0;
        used.forEach(function (q) { if (distance(q.at, at) < 3) { sum[0] += q.s[0]; sum[1] += q.s[1]; sum[2] += q.s[2]; m += q.n; } });
        if (m) at = [sum[0] / m, sum[1] / m, sum[2] / m];
      }
      if (mids.some(function (m) { var d = distance(m, at); return d < 5 || d < 16 && between(m, at) > 0.6; })) done.push(at); else mids.push(at);
    });

    // 2. Each flat cell joins the nearest heap. Then the areas grow over the edges between them.
    var label = new Int16Array(n).fill(-1), owner, open;
    function nearest(c, limit) { var best = -1, low = limit; for (k = 0; k < mids.length; k++) { var d = apart(c, mids[k]); if (d < low) { low = d; best = k; } } return best; }
    var stray = 0;
    inside.forEach(function (c) { label[c] = nearest(c, 9); if (label[c] < 0) stray++; });
    if (stray > 0.08 * inside.length) out.blend = true;
    // An edge is where the light of both sides is half and half. Brightness for the eye would move it into the darker side.
    var glow = mids.map(function () { return [0, 0, 0, 0]; });
    inside.forEach(function (c) { var g = glow[label[c]]; if (g) { g[3]++; for (var j = 0; j < 3; j++) g[j] += raw[3 * c + j]; } });
    function off(c, l) { var g = glow[l], x = raw[3 * c] - g[0] / g[3], y = raw[3 * c + 1] - g[1] / g[3], z = raw[3 * c + 2] - g[2] / g[3]; return x * x + y * y + z * z; }
    owner = label.slice(); open = cells.filter(function (c) { return owner[c] < 0; });
    while (open.length) {
      var rest = [], set = [];
      open.forEach(function (c) { var best = -1, low = Infinity; beside(c, function (o) { if (owner[o] >= 0) { var d = off(c, owner[o]); if (d < low) { low = d; best = owner[o]; } } }); if (best < 0) rest.push(c); else set.push([c, best]); });
      if (!set.length) break;
      set.forEach(function (q) { owner[q[0]] = q[1]; });
      open = rest;
    }

    // 3. Two heaps that run into each other without an edge are one colour with light and shade on it
    var same = mids.map(function (m, l) { return l; }), edge = {}, touch = {};
    function root(l) { while (same[l] !== l) l = same[l]; return l; }
    cells.forEach(function (c) { beside(c, function (o) { if (o > c && owner[c] >= 0 && owner[o] >= 0 && owner[c] !== owner[o]) { var id = Math.min(owner[c], owner[o]) * 1000 + Math.max(owner[c], owner[o]); edge[id] = (edge[id] || 0) + 1; if (label[c] >= 0 && label[o] >= 0) touch[id] = (touch[id] || 0) + 1; } }); });
    Object.keys(touch).forEach(function (id) {
      var p = Math.floor(id / 1000), q = id % 1000;
      if (touch[id] < 0.5 * edge[id]) return;
      if (distance(mids[p], mids[q]) < 13) same[Math.max(root(p), root(q))] = Math.min(root(p), root(q)); else if (touch[id] > 20) out.blend = true;
    });
    cells.forEach(function (c) { if (owner[c] >= 0) owner[c] = root(owner[c]); if (label[c] >= 0) label[c] = root(label[c]); });

    // 4. The colour comes from the deepest and calmest cells of each area
    var depth = new Uint8Array(n);
    inside.forEach(function (c) { if (label[c] >= 0) depth[c] = 1; });
    for (var level = 1; level < 4; level++) inside.forEach(function (c) {
      if (depth[c] !== level) return; var ok = true;
      beside(c, function (o) { if (label[o] !== label[c] || depth[o] < level) ok = false; });
      if (ok) depth[c] = level + 1;
    });
    // In mixed yarns (tweed, melange) calm spots turn up by chance and are only a few cells wide; a printed area is solid.
    if (inside.filter(function (c) { return depth[c] > 1; }).length < 0.18 * inside.length) { out.blend = false; return out; }
    mids.forEach(function (m, l) {
      if (root(l) !== l) return;
      var group = inside.filter(function (c) { return label[c] === l; }), need = 4, best, own = 0, sum = [0, 0, 0];
      function deep(c) { return depth[c] >= need; }
      while (need > 1 && group.filter(deep).length < 12) need--;
      best = group.filter(deep).sort(function (p, q) { return s.step[p] - s.step[q]; }); best = best.slice(0, Math.max(6, Math.ceil(best.length / 2)));
      if (group.length < 8) return;      // a few stray cells are not a colour
      best.forEach(function (c) { for (var j = 0; j < 3; j++) sum[j] += raw[3 * c + j] / best.length; });
      cells.forEach(function (c) { if (owner[c] === l) own++; });
      var q = describe(sum); q.share = own / n;
      q.about = need === 1 && group.length < 25;   // a small detail, seen only just: its code is approximate
      q.label = l; out.colours.push(q);
    });
    out.colours.sort(function (p, q) { return q.share - p.share; });
    // Mixed again in their shares, the colours must give the average of the picture. If not, something is missing in the list.
    var all = out.colours.reduce(function (t, q) { return t + q.share; }, 0), mixed = [0, 0, 0], real = [0, 0, 0];
    out.colours.forEach(function (q) { for (var j = 0; j < 3; j++) mixed[j] += q.lin[j] * q.share / all; });
    for (i = 0; i < 3 * n; i++) real[i % 3] += raw[i] / n;
    out.rest = !all || deltaE2000(linearToLab(mixed[0], mixed[1], mixed[2]), linearToLab(real[0], real[1], real[2])) > (out.colours.length > 1 ? 2 : out.flat < 0.6 ? 4 : 2.5);
    var place = {}; out.colours.forEach(function (q, j) { place[q.label] = j; });
    out.owner = owner.map(function (l) { return place[l] === undefined ? -1 : place[l]; });
    return out;
  }

  // The colour of the area under the finger: cells next to each other with the same colour, and none of its neighbours.
  // x and y in pixels of the picture that was studied. about = a detail too small to be seen on its own.
  function areaAt(s, x, y) {
    var w = s.w, h = s.h, even = s.even, raw = s.raw, cx = Math.min(w - 1, Math.max(0, Math.floor(x / s.size))), cy = Math.min(h - 1, Math.max(0, Math.floor(y / s.size))), home = cy * w + cx;
    function apart(c, o) { return Math.hypot(even[3 * c] - even[3 * o], even[3 * c + 1] - even[3 * o + 1], even[3 * c + 2] - even[3 * o + 2]); }
    function nearby(reach, see) { for (var b = Math.max(0, cy - reach); b <= Math.min(h - 1, cy + reach); b++) for (var a = Math.max(0, cx - reach); a <= Math.min(w - 1, cx + reach); a++) see(b * w + a, Math.hypot(a - cx, b - cy)); }
    var start = -1, low = Infinity, other = -1, most = 0, list = [], seen = {}, about;
    // a finger is not exact: start at the calmest place close by that has the colour that was touched
    nearby(5, function (c, far) { if (s.flat[c] && far <= 5.5 && far + apart(c, home) < low) { low = far + apart(c, home); start = c; } });
    about = start < 0;
    if (!about && !s.flat[home]) {
      // on an edge the camera sees a mix of the two areas beside it; any other colour is a thin line or a dot
      nearby(6, function (c) { if (s.flat[c] && apart(c, start) > most) { most = apart(c, start); other = c; } });
      var p = 3 * start, q = 3 * (other < 0 ? start : other), worst = 8, spot = -1;
      nearby(1, function (c) {
        var top = 0, sum = 0, j; for (j = 0; j < 3; j++) { top += (raw[3 * c + j] - raw[p + j]) * (raw[q + j] - raw[p + j]); sum += Math.pow(raw[q + j] - raw[p + j], 2); }
        var t = sum ? Math.min(1, Math.max(0, top / sum)) : 0, mix = [0, 1, 2].map(function (j) { return raw[p + j] + t * (raw[q + j] - raw[p + j]); });
        var m = evenly(linearToLab(mix[0], mix[1], mix[2])), e = evenly(linearToLab(raw[3 * c], raw[3 * c + 1], raw[3 * c + 2])), off = Math.hypot(m[0] - e[0], m[1] - e[1], m[2] - e[2]);
        if (off > worst) { worst = off; spot = c; }
      });
      if (spot >= 0) { about = true; start = spot; list.push(spot); }
    }
    if (about && !list.length) { start = home; nearby(1, function (c) { list.push(c); }); }
    if (!about) {
      var sx = start % w, sy = Math.floor(start / w); list.push(start); seen[start] = 1;
      for (var i = 0; i < list.length; i++) [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
        var nx = list[i] % w + d[0], ny = Math.floor(list[i] / w) + d[1], o = ny * w + nx;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[o] || !s.flat[o] || Math.hypot(nx - sx, ny - sy) > 12 || apart(o, start) > 4) return;
        seen[o] = 1; list.push(o);
      });
    }
    var sum = [0, 0, 0]; list.forEach(function (c) { for (var j = 0; j < 3; j++) sum[j] += raw[3 * c + j] / list.length; });
    return { lin: sum, about: about || list.length < 8, x: (start % w + 0.5) * s.size, y: (Math.floor(start / w) + 0.5) * s.size };
  }

  // The measured area as a corrected picture in linear light.
  function windowPicture(im, reading, p) {
    var s = Math.min(im.w, im.h), size = Math.floor(2 * GUIDE.sample * s), x0 = Math.round(im.w / 2 - size / 2), y0 = Math.round(im.h / 2 - size / 2), out = new Float32Array(size * size * 3);
    for (var y = 0, k = 0; y < size; y++) for (var x = 0; x < size; x++) {
      var j = ((y0 + y) * im.w + x0 + x) * 3, u = (x0 + x + 0.5 - im.w / 2) / s, v = (y0 + y + 0.5 - im.h / 2) / s;
      var c = applyProfile(p, [im.lin[j] / reading.light.at(0, u, v), im.lin[j + 1] / reading.light.at(1, u, v), im.lin[j + 2] / reading.light.at(2, u, v)]);
      out[k++] = c[0]; out[k++] = c[1]; out[k++] = c[2];
    }
    return { w: size, h: size, lin: out };
  }

  // Multiplies a picture by a gain for red, green and blue
  function tint(pic, gain) { for (var i = 0; i < pic.lin.length; i++) pic.lin[i] *= gain[i % 3]; return pic; }

  // Linear picture to screen pixels (RGBA)
  function toPixels(pic) {
    var d = new Uint8ClampedArray(pic.w * pic.h * 4);
    for (var i = 0, j = 0; i < d.length; i += 4, j += 3) { for (var c = 0; c < 3; c++) d[i + c] = toScreen(pic.lin[j + c]); d[i + 3] = 255; }
    return d;
  }

  // Leaves out readings taken while the phone or the fabric moved. A hand that shakes a little over a bold
  // pattern moves every reading a bit, so the limit grows with the usual movement.
  function steady(ratios, p) {
    if (!ratios.length) return [];
    var lab = profileLab(p, [0, 1, 2].map(function (c) { return median(ratios.map(function (r) { return r[c]; })); }));
    var off = ratios.map(function (r) { return deltaE2000(profileLab(p, r), lab); }), limit = Math.min(6, Math.max(2, 3 * median(off)));
    return ratios.filter(function (r, i) { return off[i] < limit; });
  }

  // Average of several readings of the same spot, and how far apart they were (dE)
  function combine(ratios, p, taught) {
    var mean = [0, 1, 2].map(function (c) { return average(ratios.map(function (r) { return r[c]; })); });
    var out = colourOf(mean, p, taught), lab = profileLab(p, mean);
    out.ratio = mean;
    out.spread = Math.sqrt(average(ratios.map(function (r) { var d = deltaE2000(profileLab(p, r), lab); return d * d; })));
    return out;
  }

  // ---------- a sample against its approved fabric, colour by colour ----------
  // Smallest total cost when every row of a square table gets a column of its own (Hungarian method). out[row] = column
  function assign(cost) {
    var n = cost.length, u = new Float64Array(n + 1), v = new Float64Array(n + 1), p = new Int16Array(n + 1), way = new Int16Array(n + 1), out = [], i, j;
    for (i = 1; i <= n; i++) {
      var low = new Float64Array(n + 1).fill(Infinity), used = new Uint8Array(n + 1), at = 0;
      p[0] = i;
      do {
        var row = p[at], step = Infinity, next = 0; used[at] = 1;
        for (j = 1; j <= n; j++) if (!used[j]) {
          var c = cost[row - 1][j - 1] - u[row] - v[j];
          if (c < low[j]) { low[j] = c; way[j] = at; }
          if (low[j] < step) { step = low[j]; next = j; }
        }
        for (j = 0; j <= n; j++) if (used[j]) { u[p[j]] += step; v[j] -= step; } else low[j] -= step;
        at = next;
      } while (p[at]);
      do { var back = way[at]; p[at] = p[back]; at = back; } while (at);
    }
    for (j = 1; j <= n; j++) out[p[j] - 1] = j - 1;
    return out;
  }

  // Which colour of the sample belongs to which approved colour? Each is used once at most, and the pairs with the smallest
  // total difference win: in a print that came out darker all over, every shade then still meets its own partner.
  var FAR = 20;       // colours further apart than this (dE) are not one colour that changed, but two colours
  var AREA = 5;       // the share moves with the place that was read, so it only decides between close calls
  function pairUp(a, s) {
    var n = a.length, m = s.length, size = n + m;
    var off = a.map(function (p) { return s.map(function (q) { return deltaE2000(p.lab, q.lab); }); });
    if (n === 1 && m === 1) return [{ a: 0, s: 0, deltaE: off[0][0], near: false }];      // two plain fabrics always belong together
    // the extra rows and columns stand for "no partner"
    function solved(no) {
      var cost = [], total = 0, i, j;
      for (i = 0; i < size; i++) { cost.push([]); for (j = 0; j < size; j++) cost[i].push(i < n && j < m ? (no && no.a === i && no.s === j ? 1e6 : off[i][j] + AREA * Math.abs(a[i].share - s[j].share)) : i < n || j < m ? FAR / 2 : 0); }
      var partner = assign(cost); partner.forEach(function (j, i) { total += cost[i][j]; });
      return { partner: partner, total: total };
    }
    var best = solved(null), pairs = [];
    best.partner.slice(0, n).forEach(function (j, i) { if (j < m) pairs.push({ a: i, s: j, deltaE: off[i][j], near: false }); });
    // near: with other partners the total is almost as small, so nobody can say which colours belong together
    pairs.forEach(function (p) {
      var other = solved(p);
      p.near = other.total - best.total < 2 && (other.partner[p.a] < m || other.partner.indexOf(p.s) < n);
    });
    return pairs;
  }

  // One saved entry in the form the comparison needs. 2.0 saved one colour only; 2.1 added share, about and all colours of a
  // print; 2.2 added doubts (what made the reading less than sure) and the camera.
  function fabricOf(e) {
    var how = String(e.how || '').split(', '), doubts = (e.doubts || ['old']).slice(), print = !!e.colours;
    var colours = (e.colours || [e]).map(function (c) { return { hex: c.hex, lab: { L: c.lab[0], a: c.lab[1], b: c.lab[2] }, share: print ? (c.share || 0) / 100 : 1, about: !!c.about }; });
    if (how[0] === 'photo') doubts.push('photo'); else if (!/^white paper/.test(how[0])) doubts.push('white');
    if (how.length > 1) doubts.push('part');                        // only one spot, or one colour of a pattern, was saved
    if (print && colours.length === 1 && doubts.indexOf('rest') < 0) doubts.push('rest');
    if (colours.some(function (c) { return c.about; })) doubts.push('about');
    return { colours: colours, how: how[0], camera: e.camera, doubts: doubts, kind: print ? (colours.length > 1 ? 'colours' : 'main') : doubts.indexOf('fine') >= 0 ? 'average' : 'plain' };
  }

  // With one of these, no number in the comparison can be trusted. The others only forbid to call the two the same.
  var WEAK = ['photo', 'white', 'how', 'camera', 'changed', 'blend', 'kind', 'part'];
  // approved, sample = entries as they are saved. state: 'same' = every colour has its partner, shows no clear difference and
  // nothing speaks against either reading; 'likely' = no difference found, but there are doubts; 'unsure' = no answer possible;
  // 'differs' = at least one clear pair differs; 'other' = a colour has no partner. why = the doubts: { code, side }
  function compareFabrics(approved, sample) {
    var a = fabricOf(approved), s = fabricOf(sample), why = [], found = pairUp(a.colours, s.colours);
    function doubt(code, side) { why.push({ code: code, side: side || '' }); }
    function differ(d) { return verdict(d) !== verdict(0); }
    function rank(p) { return !differ(p.deltaE) ? 2 : p.about ? 1 : 0; }      // what the headline speaks about comes first
    var pairs = found.map(function (p) {
      var x = a.colours[p.a], y = s.colours[p.s];
      return { approved: x, sample: y, deltaE: p.deltaE, verdict: verdict(p.deltaE), direction: direction(x.lab, y.lab), about: x.about || y.about, near: p.near };
    }).sort(function (p, q) { return rank(p) - rank(q) || q.deltaE - p.deltaE; });
    function alone(list, side) { return list.filter(function (c, i) { return !found.some(function (p) { return p[side] === i; }); }); }
    var part = a.doubts.indexOf('part') >= 0, missing = alone(a.colours, 'a'), extra = alone(s.colours, 's');

    ['photo', 'white'].forEach(function (code) { if (a.doubts.indexOf(code) >= 0) doubt(code, 'approved'); if (s.doubts.indexOf(code) >= 0) doubt(code, 'sample'); });
    if (!why.length && a.how !== s.how) doubt('how');
    if (!why.length && a.camera && s.camera && a.camera !== s.camera) doubt('camera');
    // an average and a list of single colours are different things; a plain fabric goes with both, because there they are the same
    if (a.kind !== s.kind && (a.kind === 'main' || s.kind === 'main' || (a.kind !== 'plain' && s.kind !== 'plain'))) doubt('kind');
    [[a, 'approved'], [s, 'sample']].forEach(function (x) { x[0].doubts.forEach(function (code) { if (code !== 'photo' && code !== 'white') doubt(code, x[1]); }); });
    if (pairs.some(function (p) { return p.near; })) doubt('near');
    if (a.kind === 'colours' && s.kind === 'colours' && pairs.some(function (p) { return Math.abs(p.approved.share - p.sample.share) > 0.2; })) doubt('share');

    var sure = pairs.filter(function (p) { return !p.about; }), worst = sure.length ? sure[0] : null, left = missing.concat(part ? [] : extra);
    var state = why.some(function (w) { return WEAK.indexOf(w.code) >= 0; }) ? 'unsure' : left.some(function (c) { return !c.about; }) ? 'other'
      : worst && differ(worst.deltaE) ? 'differs' : !why.length ? 'same' : left.length || pairs.some(function (p) { return differ(p.deltaE); }) ? 'unsure' : 'likely';
    return { state: state, why: why, pairs: pairs, missing: missing, extra: part ? [] : extra, skipped: part ? extra : [],
      verdict: worst ? worst.verdict : '', count: worst ? sure.filter(function (p) { return p.verdict === worst.verdict; }).length : 0 };
  }

  var api = { toLinear: toLinear, patch: patch, linearToLab: linearToLab, deltaE2000: deltaE2000, direction: direction,
              verdict: verdict, compare: compare, nextExposure: nextExposure, swapAgrees: swapAgrees,
              GUIDE: GUIDE, PAPER: PAPER, BASIC: BASIC, CHART_LAB: CHART_LAB, toScreen: toScreen, labToLinear: labToLinear, describe: describe,
              parseColour: parseColour, linearise: linearise, readWindow: readWindow, readWhite: readWhite, readChart: readChart,
              applyProfile: applyProfile, profileLab: profileLab, fitProfile: fitProfile, checkProfile: checkProfile,
              corrected: corrected, colourOf: colourOf, steady: steady, combine: combine, study: study, findColours: findColours, areaAt: areaAt, shadeAt: shadeAt,
              windowPicture: windowPicture, toPixels: toPixels, tint: tint, pairUp: pairUp, compareFabrics: compareFabrics };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ShadeMath = api;
})(typeof self !== 'undefined' ? self : this);
