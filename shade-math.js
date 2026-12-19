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
  function compare(frames) {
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
    var std = linearToLab(ratio.standard[0], ratio.standard[1], ratio.standard[2]);
    var smp = linearToLab(ratio.sample[0], ratio.sample[1], ratio.sample[2]);
    if (std.L > 97 && smp.L > 97) return { problem: 'Both boxes look like the white paper. Place the fabrics.' };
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

  var api = { toLinear: toLinear, patch: patch, linearToLab: linearToLab, deltaE2000: deltaE2000, direction: direction,
              verdict: verdict, compare: compare, nextExposure: nextExposure, swapAgrees: swapAgrees };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ShadeMath = api;
})(typeof self !== 'undefined' ? self : this);
