/* The campus ride on the front page: real J.N.N photos standing in 3D space, moved by the scroll.
   Two ways of drawing, no library: WebGL, and a plain 2D canvas wherever WebGL is missing, blocked or broken.
   index.html works fully without this file. */
(function () {
  var ride = document.getElementById("ride"), cv = document.getElementById("world");
  if (!ride || !cv) return;
  var calm = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);   // gentle: slow drift, nothing follows the mouse
  var stopped = false; try { stopped = localStorage.getItem("jnn_motion") === "stop"; } catch (e) {}
  var gl = null, g2 = null, dom = null, ua = navigator.userAgent;
  /* Safari on a Mac can run WebGL without an error and still show nothing on the screen (seen on macOS 15, Safari 27), and the page cannot notice it.
     So there the plain 2D way is used, kept in normal memory. The prepared photos stay in normal memory too, and if they still do not show, ordinary page pictures are moved instead (dom).
     ?draw=gl, 2d, soft or dom in the address picks a way by hand, for testing. */
  var macSafari = /Macintosh/.test(ua) && /Version\/[\d.]+.* Safari\//.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg/.test(ua) && !(navigator.maxTouchPoints > 1);
  var pick = (/[?&]draw=(gl|2d|soft|dom)/.exec(location.search) || [])[1] || (macSafari ? "soft" : "gl"), ms = 0;
  var N = 150, VS = "attribute vec3 p;attribute vec2 u;attribute vec4 d;uniform vec2 s;varying vec2 v;varying vec4 k;varying float z;void main(){v=u;k=d;z=-p.z;gl_Position=vec4(p.x*s.x,p.y*s.y,-p.z*.2-1.,-p.z);}",
    FS = "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nvarying vec2 v;varying vec4 k;varying float z;uniform sampler2D t;uniform vec3 bg;uniform float far;" +
      "float seg(vec2 p,vec2 a,vec2 b){vec2 q=p-a,r=b-a;return length(q-r*clamp(dot(q,r)/dot(r,r),0.,1.));}" +
      "void main(){vec2 a=vec2(1.6,1.),q=abs((v-.5)*a)-(a*.5-.07);float e=length(max(q,0.))+min(max(q.x,q.y),0.)-.07;float w=k.w;float al=1.-smoothstep(-w,w*.4,e);if(al<.01)discard;" +
      "float c=floor(k.x+.5);vec2 o=vec2(mod(c,3.),floor(c/3.));vec3 im=texture2D(t,(o+clamp(v,.004,.996))/3.).rgb;" +
      "vec2 m=(v-.5)*a;float tick=min(seg(m,vec2(-.17,-.01),vec2(-.04,.13)),seg(m,vec2(-.04,.13),vec2(.2,-.14)));" +
      "vec3 done=mix(vec3(.09,.47,.30),vec3(1.),1.-smoothstep(.035,.035+w,tick));vec3 open=vec3(.70,.08,.18);" +
      "vec3 col=k.y>=0.?mix(im,done,k.y):mix(im,open,-k.y);float f=clamp((z-6.)/far,0.,1.);gl_FragColor=vec4(mix(col,bg,f*f*.94),al*k.z);}";
  function sh(ty, src) { var x = gl.createShader(ty); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; }
  var S = 9, data = new Float32Array(N * 4 * S), U = {};
  function startGL() {
    if (pick !== "gl") return false;
    try { gl = cv.getContext("webgl", {alpha: false, antialias: false, powerPreference: "low-power"}) || cv.getContext("experimental-webgl"); } catch (e) {}
    if (!gl) return false;
    try {
      var pr = gl.createProgram();
      gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error("link");
      gl.useProgram(pr);
      var idx = new Uint16Array(N * 6); for (var i = 0; i < N; i++) for (var j = 0; j < 6; j++) idx[i * 6 + j] = [0, 1, 2, 2, 1, 3][j] + i * 4;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      [["p", 3, 0], ["u", 2, 3], ["d", 4, 5]].forEach(function (a) { var l = gl.getAttribLocation(pr, a[0]); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, a[1], gl.FLOAT, false, S * 4, a[2] * 4); });
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      ["s", "bg", "far"].forEach(function (n) { U[n] = gl.getUniformLocation(pr, n); });
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, im);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      cv.addEventListener("webglcontextlost", function () { if (gl) { start2D(); wake(); } });
      return true;
    } catch (e) { gl = null; return false; }
  }
  /* The plain way: every photo is prepared once with round corners, then moved, turned and scaled. */
  var tiles = null;
  function tile(w, h, paint) {
    var c = document.createElement("canvas"), x = pick === "soft" ? c.getContext("2d", {willReadFrequently: true}) : c.getContext("2d"), q = h * .07; c.width = w; c.height = h;
    x.beginPath(); x.moveTo(q, 0); x.arcTo(w, 0, w, h, q); x.arcTo(w, h, 0, h, q); x.arcTo(0, h, 0, 0, q); x.arcTo(0, 0, w, 0, q); x.closePath(); x.clip(); paint(x, w, h); return c;
  }
  /* The last way: the photos as ordinary parts of the page, moved with CSS. Every browser that shows pictures can do it. */
  function startDOM() {
    gl = g2 = null; cap = 1; W = H = 0; dom = [];
    var n = document.createElement("div"); n.id = "world"; n.setAttribute("aria-hidden", "true"); n.style.overflow = "hidden"; cv.parentNode.replaceChild(n, cv); cv = n;
    for (var i = 0; i < N; i++) {
      var e = document.createElement("div"), w = i < TUN ? 480 : 160, h = w / 1.6;
      e.style.cssText = "position:absolute;left:0;top:0;width:" + w + "px;height:" + h + "px;border-radius:" + h * .07 + "px;transform-origin:0 0;visibility:hidden;background:url(" + im.src + ") 0 0/300% 300% no-repeat";
      n.appendChild(e); dom.push({e: e, w: w, h: h, face: -1});
    }
    return true;
  }
  var TICKS = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 100'%3E%3Cpath d='M63 49 76 63 100 36' fill='none' stroke='%23fff' stroke-width='7.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")";
  function card(k, o, z, P) {
    var c = dom[k], s = c.e.style, f = cl((-o[2] - 6) / 38), face = Math.abs(o[8]) > .5 ? (o[8] > 0 ? 9 : 10) : o[7];
    if (c.face !== face) { c.face = face; s.background = face === 9 ? "#17784D " + TICKS + " center/100% 100%" : face === 10 ? "#B3142E" : "url(" + im.src + ") " + face % 3 * 50 + "% " + Math.floor(face / 3) * 50 + "%/300% 300% no-repeat"; }
    s.visibility = "visible"; s.zIndex = z; s.opacity = (o[6] * (1 - f * f * .94)).toFixed(3);
    s.transform = "matrix(" + [(P[2] - P[0]) / c.w, (P[3] - P[1]) / c.w, (P[4] - P[0]) / c.h, (P[5] - P[1]) / c.h, P[0], P[1]].map(function (v) { return v.toFixed(5); }).join(",") + ")";
  }
  function start2D() {
    if (pick === "dom") return startDOM();
    gl = null; cap = pick === "soft" ? 1 : 1.25; tiles = null; W = H = 0;
    var n = cv.cloneNode(false); cv.parentNode.replaceChild(n, cv); cv = n; g2 = pick === "soft" ? cv.getContext("2d", {alpha: false, willReadFrequently: true}) : cv.getContext("2d"); if (!g2) return startDOM();
    var iw = im.naturalWidth / 3, ih = im.naturalHeight / 3; tiles = [];
    for (var i = 0; i < 11; i++) (function (i) {
      var paint = function (x, w, h) {
        if (i < 9) return x.drawImage(im, i % 3 * iw + 1, Math.floor(i / 3) * ih + 1, iw - 2, ih - 2, 0, 0, w, h);
        x.fillStyle = i === 9 ? "#17784D" : "#B3142E"; x.fillRect(0, 0, w, h);
        if (i === 9) { x.strokeStyle = "#fff"; x.lineWidth = h * .075; x.lineCap = "round"; x.beginPath(); x.moveTo(w / 2 - h * .17, h * .49); x.lineTo(w / 2 - h * .04, h * .63); x.lineTo(w / 2 + h * .2, h * .36); x.stroke(); }
      };
      tiles.push([tile(512, 320, paint), tile(160, 100, paint)]);
    })(i);
    return true;
  }
  function flat(o, x0, y0, x1, y1, x2, y2, bg) {
    var f = cl((-o[2] - 6) / 38), al = o[6] * (1 - f * f * .94), big = Math.abs(x1 - x0) > 170 ? 0 : 1, turn = Math.abs(o[8]);
    function put(t, a) { if (a < .01) return; g2.globalAlpha = a; g2.setTransform((x1 - x0) / t.width, (y1 - y0) / t.width, (x2 - x0) / t.height, (y2 - y0) / t.height, x0, y0); g2.drawImage(t, 0, 0); }
    if (turn < .99) put(tiles[o[7]][big], al);
    if (turn > .01) put(tiles[o[8] > 0 ? 9 : 10][big], al * turn);
  }

  function rnd(n) { var x = Math.sin(n * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); }
  function cl(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function io(x) { x = cl(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
  function out(x) { x = cl(x); return 1 - Math.pow(1 - x, 4); }
  function mx(a, b, t) { return a + (b - a) * t; }
  var W = 0, H = 0, asp = 1, phone = false, dpr = 1, cap = 1.25, TAN = Math.tan(20 * Math.PI / 180);
  function size() {
    var w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return false;
    dpr = Math.min(window.devicePixelRatio || 1, cap); W = Math.round(w * dpr); H = Math.round(h * dpr);
    if (!dom && (cv.width !== W || cv.height !== H)) { cv.width = W; cv.height = H; if (gl) gl.viewport(0, 0, W, H); }
    asp = w / h; phone = asp < .9; return true;
  }
  /* four stops: 0 the ride through the campus, 1 one post, 2 many shares, 3 the wall that turns green */
  var TUN = 34, L = [], order = []; for (i = 0; i < N; i++) { L.push([0, 0, -50, 0, 0, 0, 0, 0, 0]); order.push(i); }
  function place(i, p, t, px, py) {
    var o = L[i], half = 10 * TAN, hw = half * asp, cx = phone ? 0 : hw * .42, cy = phone ? half * .36 : 0;
    var a = cl(p), b = cl(p - 1), c = cl(p - 2), x = 0, y = 0, z = -60, ry = 0, rx = 0, sc = 0, al = 0, cell = i % 9, st = 0;
    if (i < TUN) {                                                    // the ride
      var span = 40, d = ((i / TUN * span + t * .85 + p * 9) % span), g = i * 2.39996, r = (phone ? 1.7 : 3) + rnd(i) * (phone ? 1.1 : 2.1);
      z = -33 + d; x = Math.cos(g) * r * (phone ? .95 : 1.45); y = Math.sin(g) * r * (phone ? 1.5 : .8);
      sc = phone ? 1.35 : 2.3; ry = -x * .07; rx = y * .06; al = cl((d - 1) / 7) * cl((span - 1 - d) / 4);
    }
    var one = [cx, cy, 0, phone ? hw * 1.14 : Math.min(3.5, hw * .62)];
    if (i === 0) { var e = io(a * 1.1); x = mx(x, one[0], e); y = mx(y, one[1], e); z = mx(Math.min(z, -4), one[2], e); sc = mx(sc, one[3], e); ry = mx(ry, -.16 + Math.sin(t * .5) * .05, e); rx = mx(rx, Math.sin(t * .37) * .03, e); al = mx(al, 1, cl(e * 2)); }
    else if (i < TUN) { al *= 1 - cl(a * 1.5 - .1); }
    if (b > 0) {                                                      // one post becomes many
      var dl = i / N * .45, q = out((b - dl * .8) / .55), ph = Math.acos(1 - 2 * (i + .5) / N), th = i * 2.39996 + t * .12 + b * 1.1, R = phone ? Math.min(2.2, hw * 1.06) : 3.15;
      var X = one[0] + Math.sin(ph) * Math.cos(th) * R, Y = one[1] + Math.cos(ph) * R * .92, Z = -1.2 + Math.sin(ph) * Math.sin(th) * R;
      if (i === 0) { sc = mx(sc, phone ? .34 : .5, q); x = mx(x, X, q); y = mx(y, Y, q); z = mx(z, Z, q); ry *= 1 - q; }
      else { cell = 0; x = mx(one[0], X, q); y = mx(one[1], Y, q); z = mx(-.05, Z, q); sc = mx(one[3] * .3, phone ? .34 : .5, q); al = cl(q * 5); ry = (X - one[0]) * .18 * q; rx = -(Y - one[1]) * .14 * q; }
      al *= mx(1, .35 + .65 * cl((Z + 4.4) / 4), q);
    }
    if (c > 0) {                                                      // the wall
      var cols = phone ? 10 : 15, rows = N / cols, col = i % cols, row = Math.floor(i / cols), gw = phone ? hw * 1.86 / cols : Math.min(.56, hw * .98 / cols * 1.05), gh = gw * .66;
      var k = io((c - (col / cols * .22 + rnd(i + 9) * .12)) / .42), xx = one[0] + (col - (cols - 1) / 2) * gw, yy = one[1] - (row - (rows - 1) / 2) * gh;
      x = mx(x, xx, k); y = mx(y, yy, k); z = mx(z, 0, k); ry = mx(ry, 0, k) + (1 - k) * k * 5; rx = mx(rx, 0, k); sc = mx(sc, gw * .56, k); al = mx(al, 1, k);
      var late = rnd(i + 40) > .9, turn = cl((c - .52 - rnd(i + 3) * .26) / .1); st = late ? -turn : turn;
    }
    o[0] = x + px * (z + 12) * .03; o[1] = y + py * (z + 12) * .02; o[2] = z - 10; o[3] = ry; o[4] = rx; o[5] = sc; o[6] = al; o[7] = cell; o[8] = st;
  }
  var A = [.478, .043, .125], B = [.957, .965, .976], cur = 0, mxp = 0, myp = 0, tx = 0, ty = 0;
  function draw(p, t) {
    var g = io((p - 2.42) / .3), bg = [mx(A[0], B[0], g), mx(A[1], B[1], g), mx(A[2], B[2], g)];
    for (var i = 0; i < N; i++) place(i, p, t, mxp, myp);
    order.sort(function (a, b) { return L[a][2] - L[b][2]; });
    var n = 0, bx = 1 / (TAN * asp), by = 1 / TAN, P = [];
    if (dom) { cv.style.background = "rgb(" + bg.map(function (v) { return Math.round(v * 255); }).join(",") + ")"; }
    if (g2) { g2.setTransform(1, 0, 0, 1, 0, 0); g2.globalAlpha = 1; g2.fillStyle = "rgb(" + bg.map(function (v) { return Math.round(v * 255); }).join(",") + ")"; g2.fillRect(0, 0, W, H); }
    for (var k = 0; k < N; k++) {
      var o = L[order[k]]; if (o[6] < .01 || o[5] < .01 || o[2] > -.4) { if (dom) dom[order[k]].e.style.visibility = "hidden"; continue; }
      var cy = Math.cos(o[3]), sy = Math.sin(o[3]), cx = Math.cos(o[4]), sx = Math.sin(o[4]), soft = 1.6 * -o[2] * TAN / (o[5] * H / 2);
      for (var j = 0; j < 4; j++) {
        var u = j % 2, v = j >> 1, lx = (u - .5) * 1.6 * o[5], ly = (.5 - v) * o[5], y1 = ly * cx, z1 = ly * sx, q = (n * 4 + j) * S;
        if (g2 || dom) { var pz = Math.max(.3, -(o[2] - lx * sy + z1 * cy)); P[j * 2] = W / 2 * (1 + (o[0] + lx * cy + z1 * sy) * bx / pz); P[j * 2 + 1] = H / 2 * (1 - (o[1] + y1) * by / pz); continue; }
        data[q] = o[0] + lx * cy + z1 * sy; data[q + 1] = o[1] + y1; data[q + 2] = o[2] - lx * sy + z1 * cy;
        data[q + 3] = u; data[q + 4] = v; data[q + 5] = o[7]; data[q + 6] = o[8]; data[q + 7] = o[6]; data[q + 8] = soft;
      }
      if (dom) card(order[k], o, k, P);
      if (g2) flat(o, P[0], P[1], P[2], P[3], P[4], P[5]);
      n++;
    }
    if (g2 || dom) return;
    gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.s, bx, by); gl.uniform3fv(U.bg, bg); gl.uniform1f(U.far, 38);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data); gl.drawElements(gl.TRIANGLES, n * 6, gl.UNSIGNED_SHORT, 0);
  }
  /* where the scroll stands: each stop is reached when its words are in the middle of the screen */
  var says = [].slice.call(ride.querySelectorAll(".say"));
  function words(p) { for (var i = 0; i < says.length; i++) { var o = 1 - cl((Math.abs(p - i - 1) - .16) / .22); if (i === says.length - 1 && p > 3) o = 1; says[i].style.opacity = o; says[i].style.transform = "translateY(" + (p < i + 1 ? 1 - o : o - 1) * 28 + "px)"; } }
  var stops = [].slice.call(ride.querySelectorAll("[data-stop]"));
  function want() {
    var mid = window.innerHeight / 2, ys = stops.map(function (s) { var r = s.getBoundingClientRect(); return r.top + Math.min(r.height, window.innerHeight * 1.2) / 2 - mid; });
    if (ys[0] >= 0) return 0;
    for (var i = 1; i < ys.length; i++) if (ys[i] > 0) return i - 1 + cl(-ys[i - 1] / (ys[i] - ys[i - 1]));
    return stops.length - 1;
  }
  var run = 0, last = 0, clock = 0, slow = 0, seen = true, ready = false, frozen = null;
  function frame(now) {
    run = 0; if (ready && now - last < 29 && now >= last) return wake();        // 30 pictures a second are enough, and leave the computer free
    if (away || performance.now() - used > 4e4) return;
    if (!ready || stopped || !seen || document.hidden || !ride.offsetParent || !size()) return;
    var dt = Math.min(.1, (now - last) / 1000 || .016); last = now;
    if (dt > .05) { if (++slow > 12 && cap > .65) { cap = cap > 1 ? 1 : cap > .8 ? .8 : .65; slow = 0; } } else if (slow) slow--;
    clock += dt * (calm ? .35 : 1); var w = want(); cur += (w - cur) * (1 - Math.exp(-dt * 7)); mxp += (tx - mxp) * .05; myp += (ty - myp) * .05;
    var t0 = performance.now(); draw(cur, clock); ms += (performance.now() - t0 - ms) * .1; words(cur); wake();
  }
  /* Rests while another window is in front (the Google sign-in window needs the computer then), while somebody types, and after 40 seconds without any movement. */
  var away = false, used = performance.now();
  function back() { var was = performance.now() - used > 4e4; used = performance.now(); if (was && !away) { last = used; wake(); } }
  window.addEventListener("blur", function () { away = true; }); window.addEventListener("focus", function () { away = false; used = last = performance.now(); wake(); });
  document.addEventListener("focusin", function (e) { if (/INPUT/.test(e.target.tagName)) away = true; }); document.addEventListener("focusout", function (e) { if (/INPUT/.test(e.target.tagName)) { away = false; last = performance.now(); wake(); } });
  ["pointermove", "pointerdown", "scroll", "touchstart", "keydown"].forEach(function (n) { window.addEventListener(n, back, {passive: true}); });
  function wake() { if (!run && !frozen) run = requestAnimationFrame(frame); }
  window.WORLD = {how: function () { return dom ? "dom" : g2 ? (pick === "soft" ? "soft" : "2d") : gl ? "webgl" : ""; }, ms: function () { return Math.round(ms * 10) / 10; }, at: function (p, t) { frozen = 1; size(); mxp = myp = 0; draw(p, t || 3); words(p); }, wake: wake};
  if (!calm && window.matchMedia && matchMedia("(hover: hover)").matches) window.addEventListener("pointermove", function (e) { tx = -(e.clientX / innerWidth - .5) * 2; ty = (e.clientY / innerHeight - .5) * 2; }, {passive: true});
  if (window.IntersectionObserver) new IntersectionObserver(function (e) { seen = e[e.length - 1].isIntersecting !== false; if (seen) { last = performance.now(); wake(); } }).observe(ride);
  document.addEventListener("visibilitychange", wake); window.addEventListener("resize", wake); window.addEventListener("pageshow", wake); window.addEventListener("scroll", wake, {passive: true});
  function live(on) { ride.classList[on ? "add" : "remove"]("live"); if (!on) says.forEach(function (x) { x.style.opacity = ""; x.style.transform = ""; }); }
  /** Some graphics drivers accept everything and draw nothing. Look at the first picture; if it is empty, use the plain way. */
  function empty() {
    var px = new Uint8Array(W * 4), first = null;
    for (var k = 1; k < 8; k++) { if (gl) gl.readPixels(0, Math.floor(H * k / 8), W, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); else px = g2.getImageData(0, Math.floor(H * k / 8), W, 1).data; for (var i = 0; i < px.length; i += 28) { var v = px[i] + px[i + 1] * 2 + px[i + 2] * 3; if (first === null) first = v; else if (Math.abs(v - first) > 24) return false; } }
    return true;
  }
  function begin() {
    live(true); ready = true; cur = want(); last = performance.now(); size(); draw(cur, clock);
    if (gl) { var bad = true; try { bad = gl.getError() !== 0 || empty(); } catch (e) {} if (bad) { if (!start2D()) { ready = false; live(false); return; } size(); draw(cur, clock); } }
    if (g2 && pick === "soft") { var none = true; try { none = empty(); } catch (e) {} if (none) { startDOM(); size(); draw(cur, clock); } }
    words(cur); wake();
  }
  var btn = document.createElement("button"); btn.type = "button"; btn.className = "motion";
  function label() { btn.textContent = stopped ? "Play motion" : "Stop motion"; }
  btn.onclick = function () { stopped = !stopped; try { localStorage.setItem("jnn_motion", stopped ? "stop" : "play"); } catch (e) {} label(); if (stopped) live(false); else if (ready) { live(true); last = performance.now(); wake(); } else begin(); };
  var im = new Image(); im.onload = function () { if (!startGL() && !start2D()) return; label(); (ride.querySelector(".hero") || ride).appendChild(btn); if (!stopped) begin(); };
  im.src = Math.min(innerWidth, innerHeight) < 600 ? "img/campus-s.jpg" : "img/campus.jpg";
})();
