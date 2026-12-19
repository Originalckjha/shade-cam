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

  // Exposure value to use next; steps darker while the white paper is washed out.
  function nextExposure(white, current, minimum, step) {
    var m = white.mean, tooBright = white.clipped > 0.005 || Math.max(m[0], m[1], m[2]) > 0.80;
    return tooBright ? Math.max(minimum, current - Math.max(step || 0, 0.33)) : current;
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

  // One picture of fabric in the middle with white paper all around it.
  // ratio = fabric light divided by paper light, so it does not depend on the exposure.
  function readWindow(im, white) {
    var edge = GUIDE.ringIn + GUIDE.ringOut / 24;
    var light = paperLight(gridCells(im, GUIDE.ringOut, 24, function (u, v) { return Math.max(Math.abs(u), Math.abs(v)) > edge; }), white);
    if (light.problem) return { problem: light.problem, light: light };
    var n = 48, grid = new Float32Array(n * n * 3), sum = [0, 0, 0], inner = [0, 0, 0], rim = 0, rimWhite = 0, clipped = 0, k = 0;
    gridCells(im, GUIDE.sample, n, function () { return true; }).forEach(function (q, i) {
      var r = q.rgb.map(function (v, c) { return v / light.at(c, q.u, q.v); });
      grid[k++] = r[0]; grid[k++] = r[1]; grid[k++] = r[2];
      sum[0] += r[0]; sum[1] += r[1]; sum[2] += r[2]; clipped += q.clip;
      var x = i % n, y = Math.floor(i / n);
      if (x < 3 || y < 3 || x >= n - 3 || y >= n - 3) { rim++; if (Math.min(r[0], r[1], r[2]) > 0.9) rimWhite++; }
      else { inner[0] += r[0]; inner[1] += r[1]; inner[2] += r[2]; }
    });
    var ratio = sum.map(function (v) { return v / (n * n); });
    // vivid orange or red can beat the paper in one colour, but not in overall brightness
    if (clipped / (n * n) > 0.01 || 0.2126 * ratio[0] + 0.7152 * ratio[1] + 0.0722 * ratio[2] > 1.15) return { problem: 'glare', light: light };
    if (rimWhite / rim > 0.2 && Math.min(inner[0], inner[1], inner[2]) / (n * n - rim) < 0.72) return { problem: 'small', light: light };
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

  function colourOf(ratio, p, taught) {
    var lab = profileLab(p, ratio), fixed = teachShift(lab, taught, p);
    var out = describe(fixed.used ? labToLinear(fixed) : applyProfile(p, ratio));
    out.taught = fixed.used;
    return out;
  }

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

  // ---------- main colours of a patterned fabric ----------
  // cells = linear RGB, three numbers each, in rows of "across". Returns the colours from largest to smallest share.
  function palette(cells, across) {
    var n = cells.length / 3, labs = [], i, k;
    for (i = 0; i < n; i++) labs.push(linearToLab(cells[3 * i], cells[3 * i + 1], cells[3 * i + 2]));
    function far(a, b) { var x = a.L - b.L, y = a.a - b.a, z = a.b - b.b; return x * x + y * y + z * z; }
    function mean(list) { var s = { L: 0, a: 0, b: 0 }; list.forEach(function (q) { s.L += q.L; s.a += q.a; s.b += q.b; }); return { L: s.L / list.length, a: s.a / list.length, b: s.b / list.length }; }
    var seeds = [mean(labs)], gap = labs.map(function (q) { return far(q, seeds[0]); });
    while (seeds.length < 9) {
      // the 98th percentile, not the farthest cell, so that single noisy cells do not become colours
      var cut = gap.slice().sort(function (a, b) { return a - b; })[Math.floor(n * 0.98)], pick = gap.findIndex(function (d) { return d >= cut; });
      if (cut < 16) break;
      var s = labs[pick]; seeds.push(s);
      gap = gap.map(function (d, j) { return Math.min(d, far(labs[j], s)); });
    }
    var group = [];
    for (var pass = 0; pass < 15; pass++) {
      group = seeds.map(function () { return []; });
      for (i = 0; i < n; i++) { var near = 0, dist = Infinity; for (k = 0; k < seeds.length; k++) { var d = far(labs[i], seeds[k]); if (d < dist) { dist = d; near = k; } } group[near].push(i); }
      group = group.filter(function (g) { return g.length; });
      seeds = group.map(function (g) { return mean(g.map(function (j) { return labs[j]; })); });
    }
    function merge(limit, small) {
      for (;;) {
        var a = -1, b = -1, low = limit;
        for (i = 0; i < seeds.length; i++) for (k = i + 1; k < seeds.length; k++) {
          if (small && Math.min(group[i].length, group[k].length) >= small) continue;
          var d = deltaE2000(seeds[i], seeds[k]); if (d < low) { low = d; a = i; b = k; }
        }
        if (a < 0) return;
        group[a] = group[a].concat(group[b]); group.splice(b, 1); seeds.splice(b, 1);
        seeds[a] = mean(group[a].map(function (j) { return labs[j]; }));
      }
    }
    function light(g) {
      var sum = [0, 0, 0];
      g.forEach(function (j) { for (var c = 0; c < 3; c++) sum[c] += cells[3 * j + c]; });
      return sum.map(function (v) { return v / g.length; });
    }
    merge(9);
    // Where two colours meet, the camera sees a thin line of their mix. That is not a colour of the fabric.
    var means = group.map(light), owner = new Int16Array(n);
    group.forEach(function (g, j) { g.forEach(function (q) { owner[q] = j; }); });
    var keep = group.filter(function (g, j) {
      var same = 0;
      g.forEach(function (q) {
        var x = q % across;
        if (x > 0 && owner[q - 1] === j) same++;
        if (x < across - 1 && owner[q + 1] === j) same++;
        if (q >= across && owner[q - across] === j) same++;
        if (q < n - across && owner[q + across] === j) same++;
      });
      if (same / g.length > 2.6) return true;
      return !means.some(function (a, ia) {
        return means.some(function (b, ib) {
          if (ia >= ib || ia === j || ib === j || group[ia].length < g.length || group[ib].length < g.length) return false;
          var top = 0, low = 0;
          for (var c = 0; c < 3; c++) { top += (means[j][c] - a[c]) * (b[c] - a[c]); low += (b[c] - a[c]) * (b[c] - a[c]); }
          var t = top / low, mix = a.map(function (v, c) { return v + t * (b[c] - v); });
          return t > 0.1 && t < 0.9 && deltaE2000(linearToLab(mix[0], mix[1], mix[2]), linearToLab(means[j][0], means[j][1], means[j][2])) < 7;
        });
      });
    });
    seeds = keep.map(function (g) { return mean(g.map(function (j) { return labs[j]; })); });
    group = keep;
    merge(16, n * 0.08);
    group = group.filter(function (g) { return g.length >= n * 0.04; });
    var total = group.reduce(function (a, g) { return a + g.length; }, 0);
    owner.fill(-1);
    group.forEach(function (g, j) { g.forEach(function (q) { owner[q] = j; }); });
    return group.map(function (g, j) {
      // take the colour from inside each area, away from its edges
      var core = g.filter(function (q) {
        var x = q % across;
        return (x === 0 || owner[q - 1] === j) && (x === across - 1 || owner[q + 1] === j) && (q < across || owner[q - across] === j) && (q >= n - across || owner[q + across] === j);
      });
      var out = describe(light(core.length >= Math.max(6, g.length * 0.12) ? core : g)); out.share = g.length / total; return out;
    }).sort(function (a, b) { return b.share - a.share; });
  }

  // The fabric window as a corrected picture in linear light. colour = the reading, so the picture matches its swatch.
  function windowPicture(im, reading, p, colour) {
    var s = Math.min(im.w, im.h), size = Math.floor(2 * GUIDE.window * s), x0 = Math.round(im.w / 2 - size / 2), y0 = Math.round(im.h / 2 - size / 2);
    var out = new Float32Array(size * size * 3), plain = applyProfile(p, reading.ratio);
    var tune = plain.map(function (v, c) { return colour && v > 0.002 && colour.lin[c] > 0 ? Math.min(3, colour.lin[c] / v) : 1; });
    for (var y = 0, k = 0; y < size; y++) for (var x = 0; x < size; x++) {
      var j = ((y0 + y) * im.w + x0 + x) * 3, u = (x0 + x + 0.5 - im.w / 2) / s, v = (y0 + y + 0.5 - im.h / 2) / s;
      var c = applyProfile(p, [im.lin[j] / reading.light.at(0, u, v), im.lin[j + 1] / reading.light.at(1, u, v), im.lin[j + 2] / reading.light.at(2, u, v)]);
      out[k++] = c[0] * tune[0]; out[k++] = c[1] * tune[1]; out[k++] = c[2] * tune[2];
    }
    return { w: size, h: size, lin: out };
  }

  // Linear picture to screen pixels (RGBA)
  function toPixels(pic, gain) {
    var d = new Uint8ClampedArray(pic.w * pic.h * 4), g = gain || [1, 1, 1];
    for (var i = 0, j = 0; i < d.length; i += 4, j += 3) { for (var c = 0; c < 3; c++) d[i + c] = toScreen(pic.lin[j + c] * g[c]); d[i + 3] = 255; }
    return d;
  }

  // Average colour inside a circle; x, y and radius in picture pixels
  function spot(pic, x, y, radius) {
    var sum = [0, 0, 0], n = 0;
    for (var b = Math.max(0, Math.floor(y - radius)); b <= Math.min(pic.h - 1, y + radius); b++) for (var a = Math.max(0, Math.floor(x - radius)); a <= Math.min(pic.w - 1, x + radius); a++) {
      if ((a - x) * (a - x) + (b - y) * (b - y) > radius * radius && n) continue;
      var j = (b * pic.w + a) * 3; sum[0] += pic.lin[j]; sum[1] += pic.lin[j + 1]; sum[2] += pic.lin[j + 2]; n++;
    }
    return n ? sum.map(function (v) { return v / n; }) : null;
  }

  // A picture as a small grid of cells for palette()
  function shrink(pic, across) {
    var k = pic.w / across, down = Math.max(1, Math.round(pic.h / k)), out = new Float32Array(across * down * 3), n = new Float32Array(across * down);
    for (var y = 0; y < pic.h; y++) for (var x = 0; x < pic.w; x++) {
      var q = Math.min(down - 1, Math.floor(y / k)) * across + Math.min(across - 1, Math.floor(x / k)), j = (y * pic.w + x) * 3;
      out[3 * q] += pic.lin[j]; out[3 * q + 1] += pic.lin[j + 1]; out[3 * q + 2] += pic.lin[j + 2]; n[q]++;
    }
    for (var i = 0; i < n.length; i++) for (var c = 0; c < 3; c++) out[3 * i + c] /= n[i] || 1;
    return out;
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

  var api = { toLinear: toLinear, patch: patch, linearToLab: linearToLab, deltaE2000: deltaE2000, direction: direction,
              verdict: verdict, compare: compare, nextExposure: nextExposure, swapAgrees: swapAgrees,
              GUIDE: GUIDE, PAPER: PAPER, BASIC: BASIC, CHART_LAB: CHART_LAB, toScreen: toScreen, labToLinear: labToLinear, describe: describe,
              parseColour: parseColour, linearise: linearise, readWindow: readWindow, readWhite: readWhite, readChart: readChart,
              applyProfile: applyProfile, profileLab: profileLab, fitProfile: fitProfile, checkProfile: checkProfile,
              colourOf: colourOf, steady: steady, combine: combine, palette: palette, shadeAt: shadeAt,
              windowPicture: windowPicture, toPixels: toPixels, spot: spot, shrink: shrink };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ShadeMath = api;
})(typeof self !== 'undefined' ? self : this);
