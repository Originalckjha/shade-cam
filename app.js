// Shade Cam: camera and screens. All colour maths is in shade-math.js.
(function () {
  'use strict';
  var M = window.ShadeMath, VERSION = '2.2', G = M.GUIDE;
  var $ = function (id) { return document.getElementById(id); };
  var video = $('video'), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  var cam = { track: null, caps: {}, label: '', wb: false, ae: false, torch: false };
  var mode = 'colour', home = 'colour', busy = false;
  var whiteNow = false;          // white paper calibrated since the camera was started
  var now = null;                // the reading on the screen
  var pendingChart = null;

  var SAY = {
    bright: ['Too bright', 'The white paper is washed out. Fill the whole picture around the fabric with white paper, and avoid direct light.'],
    dark: ['Too dark', 'Add more light.'],
    paper: ['White paper not seen all around', 'Fill the space between the two boxes with white paper, without shadows.'],
    uneven: ['Light is uneven', 'Turn or move so that the light reaches all sides of the paper.'],
    glare: ['Too much light on the fabric', 'Tilt the phone a little or dim the light.'],
    small: ['Move the phone closer', 'White paper shows inside the fabric box. On a white print, move the fabric a little.'],
    sheet: ['Only white paper, please', 'A plain white sheet must fill the whole picture, without shadows.'],
    chart: ['Chart not found', 'Put the whole chart inside the box, on white paper, and hold the phone flat.'],
    chartpaper: ['White paper not seen around the chart', 'Lay the chart on a white sheet that shows on all sides.'],
    chartfit: ['The chart colours do not fit', 'Use a ColorChecker Classic with 24 colours, in even light and without glare.']
  };
  var CHANGED = 'The light has changed. Calibrate white again.';
  var NOTE = {
    changed: CHANGED,
    slope: 'The light is a little uneven.',
    same: 'The fabric looks the same as the paper. Is the fabric in the inner box?',
    fine: 'Fine pattern or mixed yarns: this is the average colour, as you see it from a distance.',
    blend: 'Some colours run into each other. Tap the picture to read one place.',
    about: 'This is a small detail, so its code is approximate.'
  };

  // ---------- small helpers ----------
  function load(key, other) { try { return JSON.parse(localStorage.getItem(key)) || other; } catch (e) { return other; } }
  function keep(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; /* private mode: nothing is kept */ } }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function text(id, t) { var el = $(id); if (el.textContent !== t) el.textContent = t; }
  function f1(v) { return (Math.round(v * 10) / 10 || 0).toFixed(1); }
  function labText(c) { return 'L ' + f1(c.lab.L) + '  a ' + f1(c.lab.a) + '  b ' + f1(c.lab.b); }
  function make(tag, cls, t) { var el = document.createElement(tag); if (cls) el.className = cls; if (t) el.textContent = t; return el; }
  function when(t) {
    var d = new Date(t), today = d.toDateString() === new Date().toDateString();
    return (today ? '' : d.toLocaleDateString() + ' ') + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // ---------- messages ----------
  var quietUntil = 0, heard = '', times = 0;
  function show(head, body, stay) { text('headline', head); text('detail', body || ''); heard = ''; if (stay) quietUntil = Date.now() + stay; }
  function words(code) {
    if (cam.ae && code === 'bright') return [SAY.bright[0], CHANGED];
    if (cam.ae && code === 'dark') return [SAY.dark[0], 'White paper must be in the picture. If the light has changed, calibrate white again.'];
    if (!whiteNow && code === 'bright' && cam.caps.exposureCompensation) return ['Calibrate white first', 'The white paper is washed out. Calibrating white makes the picture darker.'];
    if (cam.wb && code === 'bright') return [SAY.bright[0], 'The white paper is washed out. Fill the whole picture around the fabric with white paper. If the light has changed, calibrate white again.'];
    return SAY[code];
  }
  // Live messages change only after two readings in a row agree, so they do not flicker
  function tell(code, head, body, atOnce) {
    times = code === heard ? times + 1 : 1; heard = code;
    if ((atOnce || times > 1) && Date.now() > quietUntil) { text('headline', head); text('detail', body); }
  }

  // ---------- what is remembered on this phone ----------
  var cals = load('shadecam-cal', {}), taughtAll = load('shadecam-taught', []), saved = load('shadecam-colours', []);
  function cal() { return cals[cam.label] || {}; }
  function setCal(name, value) { var c = cal(); c[name] = value; cals[cam.label] = c; keep('shadecam-cal', cals); }
  function profile() { return cal().chart ? cal().chart.p : M.BASIC; }
  function taught() { return taughtAll.filter(function (t) { return t.camera === cam.label; }); }
  // A change of the paper's tint only means something while the white balance is locked
  function white() { var w = cal().white; return w ? { shade: w.shade, tint: whiteNow && cam.wb ? w.tint : null } : null; }

  // ---------- which parts of the page are visible ----------
  function refresh() {
    document.querySelectorAll('[data-in], [data-camera], [data-only]').forEach(function (el) {
      var d = el.dataset, on = true;
      if (d.in) on = d.in.split(' ').indexOf(mode) >= 0;
      if (d.only) on = on && d.only === mode;
      if ('camera' in d) on = on && !!cam.track;
      if ('nocamera' in d) on = on && !cam.track;
      if ('torch' in d) on = on && !!cam.caps.torch;
      el.hidden = !on;
    });
    $('tabcolour').setAttribute('aria-pressed', home !== 'compare');
    $('tabcompare').setAttribute('aria-pressed', home === 'compare');
    $('twins').hidden = mode !== 'compare' || !$('twins').dataset.ready;
    $('savedbox').hidden = !saved.length || (mode !== 'colour' && mode !== 'result');
    text('savedhead', 'Saved colours (' + saved.length + ')');
    text('take', mode === 'chart' ? 'Read the chart' : 'Save white');
    text('torch', cam.torch ? 'Torch: ON' : 'Torch: OFF');
    showState();
    showAbout();
  }

  // The small line at the bottom is for finding faults: what the camera can do, and what the page sees right now
  var sight = '', sightAt = 0;
  function showAbout() {
    var s = settings();
    text('about', 'Version ' + VERSION + (!cam.track ? '' : ' \u00b7 ' + cam.label + ' \u00b7 ' + video.videoWidth + ' \u00d7 ' + video.videoHeight +
      ' \u00b7 white balance ' + (cam.wb ? 'locked' : can('whiteBalanceMode', 'manual') ? 'automatic' : 'cannot be locked') +
      ' \u00b7 exposure ' + (cam.ae ? 'locked' : 'automatic') + (s.frameRate ? ' \u00b7 ' + Math.round(s.frameRate) + ' fps' : '') + (sight ? ' \u00b7 ' + sight : '')));
  }
  function seeing(code, what, level, share) {
    if (Date.now() < sightAt) return;
    sightAt = Date.now() + 1000;
    sight = what + ' ' + (level ? level.map(function (v) { return Math.round(M.toScreen(v)); }).join(' ') : '?') + (share === undefined ? '' : ', ' + Math.round(share * 100) + ' % seen') + ' \u00b7 ' + code;
    showAbout();
  }

  function showState() {
    var c = cal(), list = taught();
    $('caldot').className = $('whitedot').className = 'dot' + (whiteNow ? ' ok' : '');
    text('caltext', !whiteNow ? 'White paper not calibrated yet. Press Calibrate.' : c.chart ? 'Calibrated with white paper and colour chart.' : 'Calibrated with white paper. A colour chart makes it more exact.');
    text('whitetext', whiteNow ? 'Done at ' + when(c.white.t) : c.white ? 'Last done ' + when(c.white.t) + '. Do it again now.' : 'Not done yet');
    $('chartdot').className = 'dot' + (c.chart ? ' ok' : '');
    text('charttext', c.chart ? 'Read ' + when(c.chart.t) + '. Average error on the chart: dE ' + f1(c.chart.after) + ' (was ' + f1(c.chart.before) + ')' : whiteNow ? 'Not done (optional)' : 'Not done (optional). Calibrate white first.');
    $('gochart').disabled = !whiteNow;
    $('dropchart').hidden = !c.chart;
    text('taughtnote', list.length ? 'These correct readings of the same shade and shades close to it.' : 'None yet. After a reading, open "Know the exact colour?" to add one.');
    $('taughtlist').textContent = '';
    list.forEach(function (t) {
      var q = M.describe(M.labToLinear(t.lab)), row = make('div', 'item'), sw = make('i'), info = make('div'), del = make('button', '', 'Remove');
      sw.style.background = q.hex;
      info.appendChild(make('span', 'code', q.hex)); info.appendChild(make('small', '', labText(q)));
      del.onclick = function () { taughtAll.splice(taughtAll.indexOf(t), 1); keep('shadecam-taught', taughtAll); refresh(); };
      row.appendChild(sw); row.appendChild(info); row.appendChild(del); $('taughtlist').appendChild(row);
    });
  }

  function setMode(next) {
    mode = next;
    if (mode === 'colour' || mode === 'compare') home = mode;
    if (mode === 'colour' && !whiteNow && (cam.ae || cam.wb)) freeLight().then(refresh);   // left locked by a comparison
    refresh(); drawGuide(); fitStage();
    if (cam.track && video.paused) video.play().catch(function () {});
    window.scrollTo(0, 0);
    quietUntil = 0;
    if (mode === 'colour') {
      clearMeter();
      if (cam.track) show('Hold still...', '');
      else show('Cut a window in white paper', 'Cut a 9 \u00d7 9 cm square hole in the middle of a plain white A4 sheet and lay it on the fabric. Then start the camera.');
    }
    if (mode === 'compare') show(cam.track ? 'Camera ready' : 'Compare two fabrics', 'White sheet in the top box, approved fabric left, sample right. Then press MEASURE.');
    if (mode === 'white') show('Fill the picture with white paper', 'Use a plain sheet without a hole, in the light you will use for the fabric. Then press Save white.', 3000);
    if (mode === 'chart') show('Put the colour chart in the box', 'Lay it on a white sheet and hold the phone flat. It may lie either way round.', 3000);
  }

  // ---------- the picture and its boxes ----------
  var BOXES = { white: [0.30, 0.06, 0.70, 0.24], left: [0.08, 0.36, 0.46, 0.86], right: [0.54, 0.36, 0.92, 0.86] };   // compare: left, top, right, bottom

  function box(label, cls, b) {
    var el = make('div', 'box ' + cls);
    el.style.left = b[0] * 100 + '%'; el.style.top = b[1] * 100 + '%';
    el.style.width = (b[2] - b[0]) * 100 + '%'; el.style.height = (b[3] - b[1]) * 100 + '%';
    el.appendChild(make('span', '', label));
    $('guide').appendChild(el);
  }
  function drawGuide() {
    var vw = video.videoWidth || 3, vh = video.videoHeight || 4, s = Math.min(vw, vh);
    function middle(label, cls, half) { var x = half * s / vw, y = half * s / vh; box(label, cls, [0.5 - x, 0.5 - y, 0.5 + x, 0.5 + y]); }
    $('guide').textContent = '';
    if (mode === 'colour') { middle('WHITE PAPER', 'dashed', G.ringOut); middle('FABRIC', '', G.window); }
    if (mode === 'chart') { middle('WHITE PAPER', 'dashed', G.ringOut); middle('COLOUR CHART', '', G.chart); }
    if (mode === 'white') box('PLAIN WHITE PAPER', '', [0.02, 0.015, 0.98, 0.985]);
    if (mode === 'compare') { box('WHITE PAPER', 'under', BOXES.white); box('APPROVED', 'under', BOXES.left); box('SAMPLE', 'under', BOXES.right); }
  }
  function lightUp(good) { document.querySelectorAll('#guide .box').forEach(function (el) { el.classList.toggle('good', good); }); }

  // Gives the picture the camera's own shape, as large as fits, so it is never stretched.
  // The boxes are fractions of this same area, so they stay on the pixels that get measured.
  function fitStage() {
    var vw = video.videoWidth, vh = video.videoHeight, stage = $('stage'), room = $('wrap').clientWidth;
    var flat = window.matchMedia('(orientation: landscape) and (max-height: 500px)').matches;   // the same test as in the page's style
    stage.classList.toggle('idle', !cam.track || !vw);
    if (!cam.track || !vw) { stage.style.width = stage.style.height = ''; return; }
    if (!$('wrap').offsetParent) return;   // this part of the page is hidden now
    var share = { colour: 0.5, compare: 0.6 }[mode] || 0.56;
    var k = flat ? Math.min(window.innerWidth * 0.46 / vw, (window.innerHeight - 60) / vh) : Math.min(room / vw, Math.max(200, window.innerHeight * share) / vh);
    stage.style.width = Math.round(vw * k) + 'px';
    stage.style.height = Math.round(vh * k) + 'px';
  }
  function resized() { fitStage(); drawGuide(); refresh(); }
  var lastWidth = window.innerWidth;
  video.addEventListener('loadedmetadata', resized);
  video.addEventListener('resize', resized);  // the phone was turned, or the camera changed size
  window.addEventListener('orientationchange', function () { setTimeout(fitStage, 300); });
  window.addEventListener('resize', function () {
    if (window.innerWidth === lastWidth) return;  // height-only changes are the browser's toolbars
    lastWidth = window.innerWidth;
    fitStage();
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && cam.track) video.play().catch(function () {}); });

  // ---------- camera ----------
  // Settings go one at a time, because some browsers only look at the first. A phone that refuses one just keeps going.
  function setCamera(setting) {
    if (!cam.track || !cam.track.applyConstraints) return Promise.resolve(false);
    return Promise.race([
      cam.track.applyConstraints({ advanced: [setting] }).then(function () { return true; }, function () { return false; }),
      wait(2000).then(function () { return false; })
    ]);
  }
  function can(name, value) { var c = cam.caps[name]; return Array.isArray(c) ? c.indexOf(value) >= 0 : !!c; }
  function settings() { return cam.track && cam.track.getSettings ? cam.track.getSettings() : {}; }

  async function openCamera(id) {
    if (cam.track) { cam.track.onended = null; cam.track.stop(); cam.track = null; }
    whiteNow = false; smooth = null; lastDeltaE = null;
    var want = { width: { ideal: 1280 }, height: { ideal: 960 } };
    if (id) want.deviceId = { exact: id }; else want.facingMode = { ideal: 'environment' };
    var stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: want });
    video.srcObject = stream;
    await video.play();
    var track = stream.getVideoTracks()[0];
    cam = { track: track, caps: track.getCapabilities ? track.getCapabilities() : {}, label: track.label || 'camera', wb: false, ae: false, torch: false };
    track.onended = function () {
      cam.track = null; whiteNow = false;
      if (['result', 'choose', 'match'].indexOf(mode) < 0) setMode(home);
      show('Camera stopped', 'Press Start camera.');
    };
  }

  // iPhones with several lenses open a joined camera that can change lens, and so colour, by itself.
  // The plain back camera does not. Camera names are only known after the camera was allowed.
  async function pickLens() {
    var list = [], asked = load('shadecam-lens', '');
    try { list = (await navigator.mediaDevices.enumerateDevices()).filter(function (d) { return d.kind === 'videoinput' && d.label; }); } catch (e) { list = []; }
    function named(test) { return list.filter(function (d) { return test(d.label); })[0]; }
    var pick = (asked && named(function (l) { return l === asked; })) || named(function (l) { return /^back camera$/i.test(l); });
    if (pick && pick.label !== cam.label) { try { await openCamera(pick.deviceId); } catch (e) { await openCamera(null); } }
    $('lens').textContent = '';
    list.forEach(function (d) { var o = make('option', '', d.label); o.value = d.deviceId; o.selected = d.label === cam.label; $('lens').appendChild(o); });
    $('lensstep').style.display = list.length < 2 ? 'none' : '';
  }

  async function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      show('Camera not available', 'Open this page in Safari or Chrome, on an address that starts with https.');
      return;
    }
    $('start').disabled = true;
    show('Starting the camera...', 'Allow the camera if the phone asks.');
    try {
      await openCamera(null);
      await pickLens();
      setMode(mode);
    } catch (e) {
      show('Camera not started', e && e.name === 'NotAllowedError'
        ? 'Allow the camera for this page in the browser settings, then reload.'
        : 'The camera could not start (' + (e && e.name || 'error') + '). Close other apps using the camera and reload.');
    } finally { $('start').disabled = false; }
  }

  // The newest camera picture, with its short side scaled to "size" pixels
  function grab(size) {
    var vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    var k = Math.min(1, size / Math.min(vw, vh)), w = Math.round(vw * k), h = Math.round(vh * k);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.drawImage(video, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }
  function nextFrame() {
    return new Promise(function (done) {
      var t = setTimeout(done, 120);
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(function () { clearTimeout(t); done(); });
    });
  }
  async function collect(count, size) {
    var list = [];
    for (var i = 0; i < count; i++) {
      await nextFrame();
      var p = grab(size);
      if (p && (!list.length || (p.width === list[0].width && p.height === list[0].height))) list.push(p);
    }
    if (!list.length) throw new Error('No picture from the camera');
    return list;
  }

  // Lets the camera adapt to the white paper, darkens the picture while the paper is washed out (Android only),
  // then locks what the phone allows: white balance on iPhone, also the exposure on Android.
  async function settleLight(paper) {
    await freeLight();
    var ec = cam.caps.exposureCompensation, value = 0;
    if (ec && typeof ec.min === 'number') {
      await setCamera({ exposureCompensation: 0 });
      await wait(1200);                                              // a picture from before this change is darker and would look fine
      for (var i = 0; i < 12; i++) {
        var next = M.nextExposure(paper(), value, ec.min, ec.step);
        if (next === value) break;
        value = next;
        await setCamera({ exposureCompensation: value });
        await wait(600);
      }
    } else await wait(1200);
    if (can('exposureMode', 'manual')) await setCamera({ exposureMode: 'manual' });
    if (can('whiteBalanceMode', 'manual')) await setCamera({ whiteBalanceMode: 'manual' });
    await wait(500);
    cam.ae = settings().exposureMode === 'manual'; cam.wb = settings().whiteBalanceMode === 'manual';
  }
  async function freeLight() {
    cam.ae = cam.wb = false;
    if (can('exposureMode', 'continuous')) await setCamera({ exposureMode: 'continuous' });
    if (can('whiteBalanceMode', 'continuous')) await setCamera({ whiteBalanceMode: 'continuous' });
  }

  // Runs one camera job at a time and always gives the buttons back
  async function job(buttons, work) {
    if (busy || !cam.track) return;
    busy = true;
    buttons.forEach(function (b) { $(b).disabled = true; });
    try { await work(); }
    catch (e) { show('Something went wrong', (e && e.message || e) + '. Try again, or reload the page.', 5000); }
    finally { busy = false; buttons.forEach(function (b) { $(b).disabled = false; }); refresh(); }
  }

  // ---------- live view ----------
  var smooth = null, recent = [], printed = 0, buffer = null, bigBuffer = null, smallBuffer = null;

  function clearMeter() {
    smooth = null; recent = []; printed = 0;
    $('meterswatch').className = 'empty'; $('meterswatch').style.background = '';
    text('meterhex', '#------'); text('meterrgb', 'RGB -, -, -');
  }

  // A print or pattern has several colours, or one that is not the average of the whole (a ground with thin lines).
  // whole = L*a*b* of the average, with the same corrections as the colours in the list
  // calm = share of the cloth without texture: the colour of coarse mixed yarns is a little away from their average, too
  function isPattern(list, whole, calm) { return list.length > 1 || (list.length === 1 && M.deltaE2000(list[0].lab, whole) > (calm < 0.6 ? 4 : 2.5)); }
  function average(pic) { var m = [0, 0, 0], n = pic.lin.length; for (var k = 0; k < n; k++) m[k % 3] += pic.lin[k] * 3 / n; return m; }
  function stripes(list) {      // the colours next to each other, as wide as their share
    var at = 0, all = list.reduce(function (t, c) { return t + c.share; }, 0);
    return list.length < 2 ? list[0].hex : 'linear-gradient(90deg, ' + list.map(function (c) { var from = at; at += c.share / all * 100; return c.hex + ' ' + from.toFixed(1) + '% ' + at.toFixed(1) + '%'; }).join(', ') + ')';
  }

  function liveColour() {
    var p = grab(480);
    if (!p) return;
    buffer = M.linearise([p], buffer);
    var r = M.readWindow(buffer, white());
    lightUp(!r.problem);
    seeing(r.problem || r.warning || 'ok', 'paper', r.light.level, r.light.seen);
    if (r.problem) {
      clearMeter();
      var say = words(r.problem);
      tell(r.problem, say[0], say[1]);
      return;
    }
    var pr = profile(), lab = M.profileLab(pr, r.ratio);
    // two pictures in a row decide, so that the display does not jump between plain and print
    var found = M.findColours(M.study(M.windowPicture(buffer, r, pr)));
    printed = Math.max(-2, Math.min(2, printed + (isPattern(found.colours, lab, found.flat) || found.flat < 0.6 ? 1 : -1)));
    var print = printed > 0;
    var near = smooth && M.deltaE2000(M.profileLab(pr, smooth), lab) < (print ? 8 : 4);
    smooth = near ? smooth.map(function (v, i) { return 0.65 * v + 0.35 * r.ratio[i]; }) : r.ratio;
    recent = near ? recent.concat([lab]).slice(-6) : [lab];
    var c = M.colourOf(smooth, pr, taught()), mid = M.profileLab(pr, smooth);
    // a small movement changes the average of a bold print much more than that of a plain fabric
    var steady = recent.length > 4 && recent.every(function (q) { return M.deltaE2000(q, mid) < (print ? 4 : 1); }), note = print && r.warning === 'same' ? '' : r.warning;
    if (print) {
      var list = found.colours;
      $('meterswatch').className = list.length > 1 ? '' : 'empty'; $('meterswatch').style.background = list.length > 1 ? stripes(list) : '';
      text('meterhex', list.length > 1 ? 'Print' : 'Pattern'); text('meterrgb', 'Press READ COLOUR' + (list.length > 1 ? ' to see each colour' : ''));
    } else {
      $('meterswatch').className = ''; $('meterswatch').style.background = c.hex;
      text('meterhex', c.hex); text('meterrgb', 'RGB ' + c.rgb.join(', '));
    }
    tell((steady ? 'ready' : 'moving') + note, steady ? 'Ready. Press READ COLOUR' : 'Hold still...', NOTE[note] || (steady ? 'Keep the phone still for two seconds.' : 'Fabric in the inner box, white paper all around it.'));
  }

  function liveWhite() {
    var p = grab(200);
    if (!p) return;
    smallBuffer = M.linearise([p], smallBuffer);
    var why = M.readWhite(smallBuffer).problem;
    seeing(why || 'ok', 'sheet', M.patch(p.data).mean);
    if (why === 'bright' && cam.caps.exposureCompensation) why = '';   // Save white darkens the picture by itself
    lightUp(!why);
    if (why) tell(why, SAY[why][0], SAY[why][1]); else tell('good', 'Good. Press Save white', 'Use the same light as for the fabric, and keep the phone still.');
  }

  function liveChart() {
    var p = grab(360);
    if (!p) return;
    var c = M.readChart(M.linearise([p]), white()), why = c.problem;
    lightUp(!why);
    seeing('chart ' + (why || 'ok') + (c.rough === undefined ? '' : ', rough ' + c.rough) + (c.before === undefined ? '' : ', before ' + f1(c.before)), 'picture', M.patch(p.data).mean);
    if (why) tell(why, words(why)[0], words(why)[1], true); else tell('good', 'Chart found. Press Read the chart', 'Keep the phone still.', true);
  }

  function tick() {
    if (cam.track && !busy && !document.hidden) {
      try {
        if (mode === 'colour') liveColour();
        if (mode === 'white') liveWhite();
        if (mode === 'chart') liveChart();
      } catch (e) { show('Something went wrong', (e && e.message || e) + '. Reload the page.'); }
    }
    setTimeout(tick, mode === 'chart' ? 700 : 150);
  }

  // ---------- one measurement ----------
  function readColour() {
    return job(['read', 'gocal', 'torch'], async function () {
      show('Reading...', 'Hold the phone still.');
      var good = [], last = null, bad = {}, seen = {}, w = white(), pr = profile();
      for (var i = 0; i < 36; i++) {
        // 24 pictures, and a few more if the newest one was taken during a movement
        if (i >= 24 && (good.length < 15 || M.steady(good, pr).indexOf(last.r.ratio) >= 0)) break;
        await nextFrame();
        var p = grab(960);      // small motifs need all the detail the camera gives
        if (!p) continue;
        var im = M.linearise([p], bigBuffer), r = M.readWindow(im, w);
        if (r.problem) { bad[r.problem] = (bad[r.problem] || 0) + 1; bigBuffer = im; continue; }
        if (r.warning) seen[r.warning] = (seen[r.warning] || 0) + 1;
        good.push(r.ratio);
        bigBuffer = last ? last.im : null;   // keep the newest good picture, use the older one again
        last = { im: im, r: r };
      }
      sight = 'last reading: ' + good.length + ' good, ' + M.steady(good, pr).length + ' steady' + Object.keys(bad).map(function (k) { return ', ' + k + ' ' + bad[k]; }).join('');
      sightAt = Date.now() + 5000;   // stays readable for a moment
      if (good.length < 15) {
        var why = Object.keys(bad).sort(function (a, b) { return bad[b] - bad[a]; })[0], say = why ? words(why) : ['No picture', 'The camera gave no picture. Try again.'];
        show(say[0], say[1], 3500);
        return;
      }
      good = M.steady(good, pr);
      if (good.length < 15 || good.indexOf(last.r.ratio) < 0) { show('The picture moved', 'Hold the phone still until the colour is shown, and try again.', 3500); return; }
      var colour = M.combine(good, pr, taught()), warn = Object.keys(seen).filter(function (k) { return seen[k] > good.length / 2; })[0];
      var pic = M.windowPicture(last.im, last.r, pr);
      now = { from: 'camera', whole: colour, colour: colour, good: good, warning: warn || '', white: whiteNow, chart: !!cal().chart };
      lookAt(pic);
      if (now.pattern) now.warning = warn === 'same' ? '' : now.warning;
      else {     // the picture of a plain fabric gets the same fine correction as its code
        lookAt(M.tint(pic, average(pic).map(function (v, c) { return v > 0.002 && colour.lin[c] > 0 ? Math.min(3, colour.lin[c] / v) : 1; })), true);
      }
      showResult();
    });
  }

  // ---------- result ----------
  // Finds the colours in a picture and keeps everything needed to show them and to read single places
  // plain = known to be one colour; its picture already has every correction, so it must not be judged again
  function lookAt(pic, plain) {
    var look = M.study(pic), found = M.findColours(look), list = found.colours;
    if (now.from === 'camera') {      // a colour taught by the user corrects each colour of a print on its own
      list = list.map(function (c) { var q = M.corrected(c.lin, profile(), taught()); q.share = c.share; q.about = c.about; return q; });
    } else list = list.slice(0, 12);
    now.pic = pic; now.look = look; now.found = found; now.spot = now.pick = null; now.shown = false; now.kept = '';
    now.pattern = !plain && (now.from === 'photo' ? list.length > 1 : isPattern(list, now.whole.lab, found.flat));
    now.palette = now.pattern ? list : [];
  }

  function drawPicture() {
    var c = $('picture'), p = now.pic, d = M.toPixels(p), z = now.look.size, w = now.look.w, h = now.look.h;
    // a chosen colour stays bright, the rest of the fabric fades
    if (now.shown && now.pick !== null) for (var y = 0, i = 0; y < p.h; y++) for (var x = 0; x < p.w; x++, i += 4) {
      if (now.found.owner[Math.min(h - 1, Math.floor(y / z)) * w + Math.min(w - 1, Math.floor(x / z))] === now.pick) continue;
      for (var k = 0; k < 3; k++) d[i + k] = 142 + (d[i + k] - 142) * 0.2;
    }
    c.width = p.w; c.height = p.h;
    c.getContext('2d').putImageData(new ImageData(d, p.w, p.h), 0, 0);
  }
  function how(spot) {
    var used = now.pattern ? (spot ? [now.colour] : now.palette) : [now.whole || now.colour], taught = now.from === 'camera' && used.some(function (c) { return c.taught; });
    return (now.from === 'photo' ? 'photo' : now.white ? (now.chart ? 'white paper + chart' : 'white paper') : 'not calibrated') + (taught ? ' + taught colour' : '') + (spot ? ', one spot' : '');
  }
  // What makes this reading less than sure. It is saved with the codes, because a later comparison has to know it.
  function doubts() {
    var d = now.warning ? [now.warning] : [];
    if (now.pattern) { if (now.found.blend) d.push('blend'); if (now.found.rest) d.push('rest'); }
    else if (now.from === 'camera') { if (now.whole.spread > 1) d.push('moved'); if (now.found.flat < 0.6) d.push('fine'); }
    return d;
  }
  function percent(c) { return c.share < 0.01 ? 'under 1\u00a0%' : Math.round(c.share * 100) + '\u00a0%'; }

  function showCodes() {
    var c = now.colour, camera = now.from === 'camera', spot = !!now.spot, pattern = now.pattern, notes = [], ok = false;
    $('swatch').style.background = c.hex;
    text('hex', c.hex); text('rgb', c.rgb.join(', ')); text('labline', labText(c)); text('save', now.kept === saveKey() ? 'Saved' : saveName());
    $('bars').hidden = camera && pattern;      // a print shows its colours instead, so that all of them fit on the screen
    $('bars').textContent = '';
    [['R', '#b3181f'], ['G', '#0f6a2c'], ['B', '#1c46b0']].forEach(function (x, i) {
      var row = make('div', 'bar'), track = make('div'), fill = make('i');
      fill.style.width = c.rgb[i] / 2.55 + '%'; fill.style.background = x[1];
      track.appendChild(fill); row.appendChild(make('span', '', x[0])); row.appendChild(track); row.appendChild(make('b', 'num', String(c.rgb[i])));
      $('bars').appendChild(row);
    });
    text('swatchcap', spot ? 'This spot' : now.pick !== null ? 'Colour ' + (now.pick + 1) + ', ' + percent(c) + (camera ? '' : ' of the photo') : pattern ? 'Average of the pattern' : 'Whole area');
    $('mark').hidden = !spot;
    if (spot) { $('mark').style.left = now.spot[0] / now.pic.w * 100 + '%'; $('mark').style.top = now.spot[1] / now.pic.h * 100 + '%'; }
    $('spotrow').hidden = !camera || (!spot && now.pick === null);
    text('whole', pattern ? 'Average of the whole area' : 'Whole area');
    $('teachbox').hidden = !camera || spot || pattern;
    document.querySelectorAll('#chips button').forEach(function (b, i) { b.setAttribute('aria-pressed', i === now.pick); });
    if (camera) {
      ok = now.white && !now.warning && (pattern || now.whole.spread <= 1);
      // the average of a print moves with the pattern, so it says nothing about the hand
      if (!pattern) notes.push(now.whole.spread <= 1 ? 'Steady within dE ' + f1(now.whole.spread) + '.' : 'The reading moved by dE ' + f1(now.whole.spread) + '. Hold the phone steadier.');
      if (pattern ? now.found.blend : now.found.flat < 0.6) notes.push(pattern ? NOTE.blend : NOTE.fine);
      if (now.warning) notes.push(NOTE[now.warning]);
      notes.push(!now.white ? 'White paper was not calibrated.' : now.chart ? 'Calibrated with white paper and colour chart.' : 'Calibrated with white paper. A colour chart makes it more exact.');
      if (c.taught && !spot) notes.push('Corrected with a colour you taught.');
    } else {
      notes.push(now.paper ? 'Corrected with the white paper in the photo. Less exact than the live camera.' : 'Colours exactly as they are in the photo. The light in the photo is not corrected.');
    }
    if (c.about) notes.unshift(NOTE.about);
    if (c.outside) notes.push('This colour is more vivid than HEX and RGB can show. This is the nearest code.');
    $('qualitydot').className = 'dot' + (ok ? ' ok' : '');
    text('quality', notes.join(' '));
  }

  function showPalette() {
    var list = now.palette;
    $('palettebox').hidden = !now.pattern;
    text('palettehead', now.from === 'photo' ? 'Main colours in this photo' : list.length > 1 ? list.length + ' colours in this fabric' : 'Main colour of this fabric');
    $('chips').textContent = '';
    list.forEach(function (c, i) {
      var b = make('button'), sw = make('i');
      sw.style.background = c.hex;
      b.appendChild(sw); b.appendChild(make('span', 'code', c.hex)); b.appendChild(make('br')); b.appendChild(document.createTextNode(percent(c) + (c.about ? ', approx.' : '')));
      b.setAttribute('aria-label', 'Colour ' + (i + 1) + ', ' + c.hex + ', ' + percent(c));
      b.onclick = function () {      // a second tap shows the whole picture again
        now.shown = !(now.shown && now.pick === i); now.spot = null; now.pick = i; now.colour = c;
        drawPicture(); showCodes(); $('pair').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      };
      $('chips').appendChild(b);
    });
  }

  function showResult() {
    var photo = now.from === 'photo';
    $('pair').classList.toggle('photo', photo);
    $('pair').classList.toggle('print', !photo && now.pattern);
    $('whiterow').hidden = !photo; $('gomatch').hidden = photo;      // the light in a photo is not corrected, so it cannot be judged
    text('again', photo ? 'BACK TO CAMERA' : 'READ ANOTHER');
    text('shotcap', photo ? 'Tap the photo to read a spot' : now.pattern ? 'Tap any part of the print to read it' : 'Fabric. Tap to read one spot');
    $('name').value = ''; $('typed').value = ''; text('teachnote', ''); $('teachbox').open = false; showTyped();
    if (!photo && now.pattern) { now.pick = 0; now.colour = now.palette[0]; }
    drawPicture(); showPalette(); showCodes();
    setMode('result');
  }

  var pickWhite = false;
  // Reads the area under the finger, or around a place in the picture
  function readSpot(x, y) {
    var q = M.areaAt(now.look, x, y);
    now.spot = [q.x, q.y]; now.pick = null; now.shown = false;
    now.colour = now.from === 'camera' && now.pattern ? M.corrected(q.lin, profile(), taught()) : M.describe(q.lin);
    now.colour.about = q.about;
  }
  $('picture').onclick = function (e) {
    var b = $('picture').getBoundingClientRect(), p = now.pic, x = (e.clientX - b.left) / b.width * p.w, y = (e.clientY - b.top) / b.height * p.h;
    if (pickWhite) {
      pickWhite = false;
      var lin = M.areaAt(now.look, x, y).lin, at = now.spot || [p.w / 2, p.h / 2];
      if (Math.min(lin[0], lin[1], lin[2]) < 0.08) { text('shotcap', 'That spot is too dark to be white paper. Press the button and try again.'); return; }
      now.paper = true;
      lookAt(M.tint(p, lin.map(function (v) { return M.PAPER / v; })));
      readSpot(at[0], at[1]);
      showPalette();
      text('shotcap', 'White is set. Tap the photo to read a spot');
    } else readSpot(x, y);
    drawPicture(); showCodes();
  };
  $('whole').onclick = function () { now.spot = now.pick = null; now.shown = false; now.colour = now.whole; drawPicture(); showCodes(); };
  $('photowhite').onclick = function () { pickWhite = true; text('shotcap', 'Now tap the white paper in the photo'); $('shot').scrollIntoView({ block: 'center' }); };

  // ---------- a photo instead of the camera ----------
  $('photo').onclick = function () { if (busy) return; $('file').value = ''; $('file').click(); };
  $('file').onchange = function () {
    var file = $('file').files[0];
    if (!file) return;
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      var k = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      var x = c.getContext('2d', { willReadFrequently: true });
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      var im = M.linearise([x.getImageData(0, 0, c.width, c.height)]);
      pickWhite = false;
      now = { from: 'photo', warning: '' };
      lookAt(im);
      readSpot(im.w / 2, im.h / 2);
      showResult();
    };
    img.onerror = function () { URL.revokeObjectURL(url); show('Photo not opened', 'This file is not a picture the browser can read.', 4000); };
    img.src = url;
  };

  // ---------- copy, save, download ----------
  function copy(value, el) {
    function done(ok) {
      var was = el.dataset.was || el.textContent;
      el.dataset.was = was; el.textContent = ok ? 'Copied' : 'Not copied';
      clearTimeout(el.timer);
      el.timer = setTimeout(function () { el.textContent = was; delete el.dataset.was; }, 1200);
    }
    function old() {
      var t = make('textarea'), ok = false;
      t.value = value; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select();
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      t.remove(); done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(value).then(function () { done(true); }, old); else old();
  }
  $('copyhex').onclick = function () { copy(now.colour.hex, $('copyhex')); };
  $('copyrgb').onclick = function () { copy(now.colour.rgb.join(', '), $('copyrgb')); };

  // A print is saved with all its colours under one name, a tapped spot or a plain fabric with one
  function saveName() { return now.pattern && !now.spot ? 'Save ' + (now.palette.length > 1 ? 'all ' + now.palette.length + ' colours' : 'this colour') : now.spot ? 'Save this spot' : 'Save'; }
  function saveKey() { return now.spot ? now.spot.join() : 'all'; }      // looking at other colours of a saved print must not offer to save it again
  function entry(c) {
    return { hex: c.hex, rgb: c.rgb, lab: [c.lab.L, c.lab.a, c.lab.b].map(function (v) { return Math.round(v * 10) / 10; }), share: c.share === undefined ? '' : Math.round(c.share * 1000) / 10, about: !!c.about };
  }
  // The reading the way it is saved. spot = only the place that was tapped, otherwise the whole fabric
  function asEntry(spot) {
    var all = now.pattern && !spot, e = entry(all ? now.palette[0] : spot ? now.colour : now.whole);
    e.how = how(spot); e.doubts = doubts(); e.camera = now.from === 'camera' ? cam.label : '';
    e.spread = now.from === 'camera' && !now.pattern ? Math.round(now.whole.spread * 100) / 100 : '';
    if (all) e.colours = now.palette.map(entry);
    return e;
  }
  $('save').onclick = function () {
    if ($('save').textContent !== saveName()) return;   // this one is saved already
    var e = asEntry(!!now.spot);
    e.t = Date.now(); e.name = $('name').value.trim() || (e.colours ? 'Print ' : 'Colour ') + (saved.length + 1);
    saved.unshift(e); (now.mine = now.mine || []).push(e);
    saved = saved.filter(function (s, i) { return i < 500 || s.used; });      // a fabric that was used as the approved one stays
    now.kept = keep('shadecam-colours', saved) ? saveKey() : '';
    text('save', now.kept ? 'Saved' : 'Not kept');
    showSaved(); refresh();
  };
  $('name').oninput = function () { now.kept = ''; text('save', saveName()); };

  function showSaved() {
    $('savedlist').textContent = '';
    saved.forEach(function (s) {
      var row = make('div', 'item'), sw = make('i'), info = make('div'), cp = make('button', '', 'Copy'), del = make('button', '', '\u00d7');
      var codes = (s.colours || [s]).map(function (c) { return c.hex; }).join(', ');
      sw.style.background = s.colours ? stripes(s.colours) : s.hex;
      info.appendChild(make('b', '', s.name)); info.appendChild(make('br')); info.appendChild(make('span', 'code', codes));
      info.appendChild(make('small', '', (s.colours ? s.colours.length + ' colours' : 'RGB ' + s.rgb.join(', ')) + ' \u00b7 ' + when(s.t)));
      cp.onclick = function () { copy(codes, cp); };
      del.setAttribute('aria-label', 'Delete ' + s.name);
      del.onclick = function () {
        if (del.dataset.sure) { saved.splice(saved.indexOf(s), 1); keep('shadecam-colours', saved); showSaved(); refresh(); return; }
        del.dataset.sure = '1'; del.textContent = 'Delete?';
        setTimeout(function () { delete del.dataset.sure; del.textContent = '\u00d7'; }, 3000);
      };
      row.appendChild(sw); row.appendChild(info); row.appendChild(cp); row.appendChild(del); $('savedlist').appendChild(row);
    });
  }

  // ---------- compare with an approved fabric, colour by colour ----------
  // Why the page does not simply call the two the same. # = which fabric it is about
  var WHY = {
    photo: 'The colours of # come from a photo. Its light is not corrected, so this is only a rough guide.',
    white: 'White paper was not calibrated for #. Calibrate white and read again.',
    camera: 'The approved fabric was read with another camera lens. Read it again and save it.',
    kind: 'One was read colour by colour, the other only as an average or a main colour. Read both again from the same height.',
    changed: 'The light had changed for #. Calibrate white and read again.',
    blend: 'Some colours of # run into each other, so they have no single code.',
    part: 'Only one spot or colour of the approved fabric was saved. Read all of it and save it again.',
    old: 'The approved fabric was saved by an older version of this page, which kept less information. Read it again and save it.',
    rest: 'A small detail or a colour of # may be missing in the list.',
    about: 'Codes marked "approx." belong to small details and are not exact.',
    fine: 'Fine pattern or mixed yarns: only the average colour was compared, so one wrong colour can hide in it.',
    moved: 'The phone moved while # was read. Hold it steadier and read again.',
    slope: 'The light was a little uneven for #.',
    same: 'The colour of # is the same as the white paper. Was the fabric in the inner box?',
    near: 'Some colours are so close to each other that other pairs are possible too.',
    share: 'Some colours do not cover the same area in both. Read both at the same part of the design.'
  };
  function several(n, what) { return n + ' ' + what + (n === 1 ? '' : 's'); }

  function showChoice() {
    var mine = now.mine || [], list = saved.filter(function (s) { return mine.indexOf(s) < 0; }), find = list.length > 6 ? $('find').value.trim().toLowerCase() : '';
    $('find').hidden = list.length < 7;
    text('choosenote', (list.length ? 'Tap it in the list.' : 'No approved fabric is saved yet. Read the approved fabric, type its name and press Save. Then read the sample and come back here.') + (mine.length ? ' The reading on the screen is not in this list.' : ''));
    $('approvedlist').textContent = '';
    // the one used last comes first, because many samples are checked against the same fabric
    list.sort(function (p, q) { return (q.used || 0) - (p.used || 0) || q.t - p.t; }).forEach(function (s) {
      if (String(s.name).toLowerCase().indexOf(find) < 0) return;
      var b = make('button'), sw = make('i'), info = make('span');
      sw.style.background = s.colours ? stripes(s.colours) : s.hex;
      info.appendChild(make('b', '', s.name)); info.appendChild(make('small', '', (s.colours ? several(s.colours.length, 'colour') : s.hex) + ' \u00b7 ' + when(s.t)));
      b.onclick = function () { showMatch(s); };
      b.appendChild(sw); b.appendChild(info); $('approvedlist').appendChild(b);
    });
  }

  // One row: the approved colour on the left, the sample on the right. A colour without a partner has an empty side
  function matchRow(x, y, head, body, shares) {
    var row = make('div'), sides = make('div', 'sides'), p = make('p');
    [x, y].forEach(function (c) { var sw = make('i', c ? '' : 'empty'); if (c) sw.style.background = c.hex; sides.appendChild(sw); });
    [x, y].forEach(function (c) { sides.appendChild(make('span', c ? 'code' : '', c ? c.hex + (shares ? ' ' + percent(c) : '') + (c.about ? ' approx.' : '') : 'none')); });
    p.appendChild(make('b', '', head)); if (body) { p.appendChild(make('br')); p.appendChild(document.createTextNode(body)); }
    row.appendChild(sides); row.appendChild(p); $('matchlist').appendChild(row);
  }
  function plainWords(v) { return v.charAt(0) + v.slice(1).toLowerCase(); }

  function showMatch(s) {
    var sample = asEntry(false), r = M.compareFabrics(s, sample), n = r.pairs.length, gone = r.missing.length, more = r.extra.length, print = !!(s.colours || sample.colours), notes = [], said = {};
    s.used = Date.now(); keep('shadecam-colours', saved);
    $('matchdot').className = 'dot' + (r.state === 'same' ? ' ok' : '');
    text('matchhead', r.state === 'same' ? (n > 1 ? 'All ' + n + ' colours match' : plainWords(r.verdict))
      : r.state === 'likely' ? 'No difference found, but not sure'
      : r.state === 'differs' ? plainWords(r.verdict) + (n > 1 ? ' in ' + r.count + ' of ' + n + ' colours' : '')
      : r.state === 'other' ? (gone && more ? several(gone, 'colour') + ' not seen, ' + more + ' extra' : gone ? several(gone, 'colour') + ' not seen in the sample' : several(more, 'extra colour') + ' in the sample')
      : 'Not sure');
    text('matchwho', 'Approved: ' + s.name + ' (' + when(s.t) + ')');

    // with a good result this must be read first, in other cases it comes last
    var limits = print ? 'Not checked: lines and dots smaller than about 3\u00a0mm, and whether each colour is in the right place of the design.' : '';
    if (print && (r.state === 'same' || r.state === 'likely')) notes.push('Only ' + (n > 1 ? 'these ' + n + ' colours were' : 'this colour was') + ' compared. If you see more colours in the print, the result is not complete.');
    if (r.state === 'same' && print) notes.push(limits);
    var outside = gone || more ? 'Is a colour only outside the hole? Lay both fabrics flat, show the same part of the design and read again.' : '';
    if (outside && r.state === 'other') notes.push(outside);
    r.why.forEach(function (w) {
      if (said[w.code]) return; said[w.code] = true;
      var about = r.why.filter(function (q) { return q.code === w.code; });
      notes.push(w.code === 'how' ? 'The two were calibrated differently (approved: ' + s.how + ', sample: ' + sample.how + '). Read the approved fabric again and save it.'
        : (WHY[w.code] || 'There is a doubt about the reading of #. Read it again.').replace('#', about.length > 1 ? 'both fabrics' : w.side === 'approved' ? 'the approved fabric' : 'the sample'));
    });
    if (outside && r.state !== 'other') notes.push(outside);
    $('matchwhy').textContent = ''; notes.forEach(function (t) { $('matchwhy').appendChild(make('p', '', '\u2022 ' + t)); });

    $('matchlist').textContent = '';
    var top = make('div', 'sides'); top.appendChild(make('b', '', 'Approved')); top.appendChild(make('b', '', 'Sample')); $('matchlist').appendChild(top);
    r.missing.forEach(function (c) { matchRow(c, null, 'Missing', 'Not seen in the sample', print); });
    r.extra.forEach(function (c) { matchRow(null, c, 'Extra', 'Not in the approved fabric', print); });
    r.pairs.forEach(function (p) { matchRow(p.approved, p.sample, 'dE ' + f1(p.deltaE) + '  ' + plainWords(p.verdict), p.direction === 'Same' ? '' : 'Sample is: ' + p.direction, print); });
    r.skipped.forEach(function (c) { matchRow(null, c, 'Not compared', 'This colour was not saved for the approved fabric', print); });
    text('matchhint', (r.state === 'same' || !print ? '' : limits + ' ') + 'A phone camera cannot tell differences below about dE 1.5.');
    setMode('match');
  }

  $('gomatch').onclick = $('matchother').onclick = function () { $('find').value = ''; showChoice(); setMode('choose'); };
  $('find').oninput = showChoice;
  $('choosecancel').onclick = $('matchback').onclick = function () { setMode('result'); };
  $('matchagain').onclick = function () { setMode('colour'); };

  // A name that starts like a formula must stay text in Excel
  function cellText(v) { v = String(v); if (/^[=+\-@]/.test(v) && isNaN(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  async function saveFile(name, csv) {
    var file = new File(['\ufeff' + csv], name, { type: 'text/csv' });
    // A phone offers its share sheet (Files, WhatsApp, mail); a computer downloads
    if (/iPhone|iPad|Android/i.test(navigator.userAgent) && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    var a = make('a'); a.href = URL.createObjectURL(file); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }
  $('export').onclick = function () {
    var rows = [];
    saved.forEach(function (s) {
      (s.colours || [s]).forEach(function (c, i) {
        rows.push([new Date(s.t).toLocaleString('sv'), s.name, s.colours ? i + 1 : '', s.colours ? c.share : '', c.hex].concat(c.rgb, c.lab, [s.how + (c.about ? ', approximate' : ''), s.spread]).map(cellText).join(','));
      });
    });
    saveFile('shade-cam-colours.csv', 'time,name,colour of print,share %,HEX,R,G,B,L,a,b,calibration,steady within dE\n' + rows.join('\n') + '\n');
  };

  // ---------- teach one known colour ----------
  function showTyped() {
    var lab = M.parseColour($('kind').value, $('typed').value), sw = $('typedswatch');
    sw.className = lab ? '' : 'empty'; sw.style.background = lab ? M.describe(M.labToLinear(lab)).hex : '';
    $('teach').disabled = !lab;
    return lab;
  }
  $('typed').oninput = showTyped;
  $('kind').onchange = function () { $('typed').placeholder = { lab: '41.2  38.0  19.5', hex: '#963C3C', rgb: '150, 60, 60' }[$('kind').value]; showTyped(); };
  $('teach').onclick = function () {
    var lab = showTyped(), pr = profile(), old = now.whole.lin;
    if (!lab) return;
    var off = M.deltaE2000(lab, M.profileLab(pr, now.whole.ratio));
    if (off > 25) { text('teachnote', 'That is very different from what the camera sees (dE ' + f1(off) + '). Check the code and the fabric.'); return; }
    taughtAll.push({ t: Date.now(), camera: cam.label, ratio: now.whole.ratio, lab: lab });
    taughtAll = taughtAll.slice(-60);
    keep('shadecam-taught', taughtAll);
    now.whole = now.colour = M.combine(now.good, pr, taught());
    lookAt(M.tint(now.pic, old.map(function (v, c) { return v > 0.002 ? now.whole.lin[c] / v : 1; })), true);
    drawPicture(); showCodes(); refresh();
    text('teachnote', 'Taught. This shade was dE ' + f1(off) + ' off and now reads ' + now.whole.hex + '.');
  };

  // ---------- calibration ----------
  $('gocal').onclick = function () { setMode('calibrate'); };
  $('calback').onclick = function () { setMode(home); };
  $('gowhite').onclick = function () { setMode('white'); };
  $('gochart').onclick = $('retrychart').onclick = function () { setMode('chart'); };
  $('cancel').onclick = function () { setMode('calibrate'); };
  $('dropchart').onclick = function () { setCal('chart', null); refresh(); };
  $('lens').onchange = function () {
    var o = $('lens').selectedOptions[0], id = o.value, name = o.textContent;
    job(['lens', 'gowhite', 'calback'], async function () { await openCamera(id); keep('shadecam-lens', name); });
  };
  $('take').onclick = function () { if (mode === 'chart') takeChart(); else takeWhite(); };

  function takeWhite() {
    return job(['take', 'cancel'], async function () {
      show('Reading the white paper...', 'Keep the phone still.');
      await settleLight(function () { var p = grab(120); return M.patch(p ? p.data : new Uint8ClampedArray(4)); });
      var w = M.readWhite(M.linearise(await collect(10, 480)));
      if (w.problem) {
        whiteNow = false;
        await freeLight();
        show(SAY[w.problem][0], SAY[w.problem][1], 3500);
        return;
      }
      setCal('white', { t: Date.now(), shade: w.shade, tint: w.tint, even: w.even });
      whiteNow = true; smooth = null;
      setMode(home);
      show('White paper saved', home === 'compare' ? 'Now lay the two fabrics on the white sheet and press MEASURE.' : 'Now lay the paper with the hole on the fabric.', 2500);
    });
  }

  function takeChart() {
    return job(['take', 'cancel'], async function () {
      show('Reading the chart...', 'Keep the phone still.');
      var frames = await collect(8, 600);
      show('Working it out...', 'This takes a moment.');
      await wait(60);
      var c = M.readChart(M.linearise(frames), white());
      if (c.problem) { show(words(c.problem)[0], words(c.problem)[1], 3500); return; }
      pendingChart = c;
      text('chartverdict', c.after < 2.5 ? 'Good calibration' : c.after < 4 ? 'Usable calibration' : 'Weak calibration');
      text('chartnumbers', 'Average error on the 24 colours: dE ' + f1(c.before) + ' before, dE ' + f1(c.after) + ' after.' + (c.after < 4 ? '' : ' Try again with more even light and no glare.'));
      $('patches').textContent = '';
      c.points.slice().sort(function (a, b) { return a.patch - b.patch; }).forEach(function (p) {
        var el = make('i'), real = M.describe(M.labToLinear(p.lab)), read = M.describe(M.applyProfile(c.p, p.ratio));
        el.style.background = 'linear-gradient(135deg, ' + real.hex + ' 50%, ' + read.hex + ' 50%)';
        el.title = real.hex + ' reads ' + read.hex;
        $('patches').appendChild(el);
      });
      setMode('chartcheck');
    });
  }
  $('keepchart').onclick = function () {
    setCal('chart', { t: Date.now(), p: pendingChart.p, before: pendingChart.before, after: pendingChart.after });
    setMode(home);
    show('Colour chart saved', 'Readings now use it.', 2500);
  };

  // ---------- compare two fabrics side by side ----------
  var FRAMES = 8, KEY = 'shadecam-results', lastDeltaE = null;

  // The middle 60 % of a box, as pixels of the last picture taken
  function boxPixels(k) {
    var b = BOXES[k], mx = (b[2] - b[0]) * 0.2, my = (b[3] - b[1]) * 0.2, w = canvas.width, h = canvas.height;
    return ctx.getImageData(Math.round((b[0] + mx) * w), Math.round((b[1] + my) * h), Math.max(1, Math.round((b[2] - b[0] - 2 * mx) * w)), Math.max(1, Math.round((b[3] - b[1] - 2 * my) * h)));
  }
  // One camera frame -> patch for each box
  function grabBoxes() {
    if (!grab(360)) return null;
    var out = {};
    Object.keys(BOXES).forEach(function (k) { out[k] = M.patch(boxPixels(k).data); });
    return out;
  }
  // What lies in this box of the last picture: 'print', 'fine' (a fine pattern or mixed yarns) or '' (plain)
  function clothIn(k, white) {
    var pic = M.tint(M.linearise([boxPixels(k)]), white.mean.map(function (v) { return M.PAPER / Math.max(v, 0.01); })), found = M.findColours(M.study(pic));
    return isPattern(found.colours, M.describe(average(pic)).lab, found.flat) ? 'print' : found.flat < 0.6 ? 'fine' : '';
  }

  function measure(swapped) {
    return job(['measure', 'swap', 'gocal', 'torch'], async function () {
      show('Measuring...', 'Hold the phone still.');
      // the swap check, and a camera with calibrated white, keep the settings they have
      if (!swapped && !whiteNow) await settleLight(function () { return (grabBoxes() || { white: M.patch(new Uint8ClampedArray(4)) }).white; });
      var frames = [];
      for (var i = 0; i < FRAMES; i++) {
        var g = grabBoxes();
        if (g) frames.push({ white: g.white, standard: swapped ? g.right : g.left, sample: swapped ? g.left : g.right });
        await wait(120);
      }
      var r = M.compare(frames, profile());
      if (r.problem) { show('Cannot measure', r.problem); return; }
      // one more picture with all the detail the camera gives: in the small ones a print and a tweed look alike
      var light = frames[frames.length - 1].white, cloth = grab(960) ? clothIn('left', light) + ' ' + clothIn('right', light) : '', print = /print/.test(cloth), note;
      if (print) {
        lastDeltaE = null;
        note = 'This is a print. Only the average of the pattern was compared, so one wrong colour can hide in it. To compare every colour, read the approved fabric in "Read colour" and save it. Then read the sample there and press "Compare with approved".';
      } else if (swapped && lastDeltaE !== null) {
        note = M.swapAgrees(lastDeltaE, r.deltaE)
          ? 'Swap check OK: ' + f1(lastDeltaE) + ' and ' + f1(r.deltaE) + ' agree.'
          : 'UNEVEN LIGHT: ' + f1(lastDeltaE) + ' before, ' + f1(r.deltaE) + ' after the swap. Do not trust this result. Move to even light and start again.';
        lastDeltaE = null;
      } else {
        lastDeltaE = r.deltaE;
        note = 'Now swap the two fabrics and press SWAP CHECK.';
      }
      if (!print && /fine/.test(cloth)) note = 'Fine pattern or mixed yarns: the average colours were compared. ' + note;
      var two = [['Approved', r.standard], ['Sample', r.sample]].map(function (x) { var c = M.describe(M.labToLinear(x[1])); c.name = x[0]; return c; });
      two.forEach(function (c, i) {
        var fig = $('twins').children[i];
        fig.children[0].style.background = c.hex;
        fig.children[1].textContent = c.name + ' ' + c.hex + ', RGB ' + c.rgb.join(', ');
      });
      $('twins').dataset.ready = '1';
      show(print ? 'Print: average dE ' + f1(r.deltaE) : 'dE ' + f1(r.deltaE) + '  ' + r.verdict, (print ? '' : 'Sample is: ' + r.direction + '\n') + 'Approved ' + labText(two[0]) + '\nSample ' + labText(two[1]) + '\n' + note);
      record([new Date().toLocaleString('sv'), swapped ? 'swap check' : 'measure', r.deltaE.toFixed(2), print ? 'PRINT: average only' : r.verdict, r.direction.replace(/, /g, ' '),
        f1(r.standard.L), f1(r.standard.a), f1(r.standard.b), f1(r.sample.L), f1(r.sample.a), f1(r.sample.b)].join(','));
    }).then(function () { $('swap').disabled = lastDeltaE === null; });
  }
  function record(line) { try { localStorage.setItem(KEY, (localStorage.getItem(KEY) || '') + line + '\n'); } catch (e) { /* private mode: nothing is kept */ } }
  $('results').onclick = function () {
    var rows = '';
    try { rows = localStorage.getItem(KEY) || ''; } catch (e) { rows = ''; }
    if (!rows) { show('Nothing to save', 'Measure at least once first.'); return; }
    saveFile('shade-cam-results.csv', 'time,type,dE2000,verdict,sample is,std L,std a,std b,sample L,sample a,sample b\n' + rows);
  };

  // ---------- buttons ----------
  $('start').onclick = start;
  $('read').onclick = readColour;
  $('again').onclick = function () { setMode('colour'); };
  $('measure').onclick = function () { measure(false); };
  $('swap').onclick = function () { measure(true); };
  $('tabcolour').onclick = function () { if (!busy) setMode('colour'); };
  $('tabcompare').onclick = function () { if (!busy) setMode('compare'); };
  $('torch').onclick = function () {
    job(['torch', 'read', 'measure', 'gocal'], async function () {
      var on = !cam.torch;
      if (await setCamera({ torch: on })) cam.torch = on;
      // a different light needs a new white calibration
      whiteNow = false; smooth = null; lastDeltaE = null; $('swap').disabled = true;
      await freeLight();
    });
  };

  showSaved(); setMode('colour'); tick();
})();
