/* Vanta capture runtime. Runs inside a sandboxed iframe before page scripts. */
(function vantaCapture() {
  var script = document.currentScript;
  var token = (script && script.dataset && script.dataset.token) || "";
  var mode = script && script.dataset && script.dataset.mode === "live" ? "live" : "capture";
  var hintW = Number((script && script.dataset && script.dataset.hintW) || 0);
  var hintH = Number((script && script.dataset && script.dataset.hintH) || 0);
  if (script) {
    script.removeAttribute("data-token");
    script.removeAttribute("data-snapdom-url");
  }

  var origRaf = window.requestAnimationFrame.bind(window);
  var origCancelRaf = window.cancelAnimationFrame.bind(window);
  var origSetTimeout = window.setTimeout.bind(window);
  var origClearTimeout = window.clearTimeout.bind(window);
  var origSetInterval = window.setInterval.bind(window);
  var origClearInterval = window.clearInterval.bind(window);
  var origPerfNow = Performance.prototype.now;
  var RealDate = Date;

  var captureMode = mode === "capture";
  var virtualNow = 0;
  var dateBase = RealDate.now();
  var sawRaf = false;
  var paused = false;
  var rafQueue = [];
  var heldRaf = [];
  var timers = [];
  var rafSerial = 1;
  var timerSerial = 1;
  var snapdom = null;
  var lastBackground = "#000000";
  var booted = false;

  if (captureMode) {
    var freeze = document.createElement("style");
    freeze.setAttribute("data-vanta", "freeze");
    freeze.textContent = "*,*::before,*::after{animation-play-state:paused !important;}";
    (document.head || document.documentElement).appendChild(freeze);
  }

  Performance.prototype.now = function vantaNow() {
    if (captureMode) return virtualNow;
    return origPerfNow.call(this);
  };

  function ClockDate() {
    var args = arguments;
    if (!new.target) {
      return captureMode ? new RealDate(dateBase + virtualNow).toString() : RealDate();
    }
    if (args.length === 0 && captureMode) return new RealDate(dateBase + virtualNow);
    if (args.length === 0) return new RealDate();
    if (args.length === 1) return new RealDate(args[0]);
    return new RealDate(args[0], args[1], args[2], args[3], args[4], args[5], args[6]);
  }
  ClockDate.now = function () {
    return captureMode ? Math.floor(dateBase + virtualNow) : RealDate.now();
  };
  ClockDate.parse = RealDate.parse;
  ClockDate.UTC = RealDate.UTC;
  ClockDate.prototype = RealDate.prototype;
  window.Date = ClockDate;

  window.requestAnimationFrame = function (callback) {
    if (!captureMode) {
      if (!paused) return origRaf(callback);
      var held = rafSerial++;
      heldRaf.push({ id: held, cb: callback });
      return held;
    }
    sawRaf = true;
    var id = rafSerial++;
    rafQueue.push({ id: id, cb: callback });
    return id;
  };
  window.cancelAnimationFrame = function (id) {
    if (!captureMode) {
      var h = heldRaf.findIndex(function (item) { return item.id === id; });
      if (h >= 0) heldRaf.splice(h, 1);
      return origCancelRaf(id);
    }
    var index = rafQueue.findIndex(function (item) { return item.id === id; });
    if (index >= 0) rafQueue.splice(index, 1);
  };

  window.setTimeout = function (callback, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var ms = Number(delay) || 0;
    if (!captureMode) return origSetTimeout.apply(window, arguments);
    var id = timerSerial++;
    timers.push({ id: id, at: virtualNow + ms, cb: callback, args: args, interval: false, every: 0 });
    return id;
  };
  window.setInterval = function (callback, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var ms = Number(delay) || 0;
    if (!captureMode) return origSetInterval.apply(window, arguments);
    var id = timerSerial++;
    timers.push({ id: id, at: virtualNow + ms, cb: callback, args: args, interval: true, every: ms });
    return id;
  };
  window.clearTimeout = function (id) {
    if (!captureMode) return origClearTimeout(id);
    var index = timers.findIndex(function (item) { return item.id === id; });
    if (index >= 0) timers.splice(index, 1);
  };
  window.clearInterval = function (id) {
    if (!captureMode) return origClearInterval(id);
    var index = timers.findIndex(function (item) { return item.id === id; });
    if (index >= 0) timers.splice(index, 1);
  };

  var snapdomPromise = null;
  var snapdomWaiters = [];
  var requestedSnapdom = false;

  function resolveSnapdomWaiters(promise) {
    var list = snapdomWaiters.splice(0, snapdomWaiters.length);
    for (var i = 0; i < list.length; i += 1) {
      list[i].resolve(promise);
    }
  }

  function rejectSnapdomWaiters(err) {
    var list = snapdomWaiters.splice(0, snapdomWaiters.length);
    for (var i = 0; i < list.length; i += 1) {
      list[i].reject(err);
    }
  }

  function installSnapdomSource(code) {
    if (snapdom) return;
    try {
      var blob = new Blob([code], { type: "text/javascript" });
      var url = URL.createObjectURL(blob);
      snapdomPromise = import(url)
        .then(function (mod) {
          URL.revokeObjectURL(url);
          snapdom = mod.snapdom;
          return snapdom;
        })
        .catch(function (err) {
          URL.revokeObjectURL(url);
          snapdomPromise = null;
          throw new Error((err && err.message) || "The frame renderer failed to load.");
        });
      resolveSnapdomWaiters(snapdomPromise);
    } catch (err) {
      rejectSnapdomWaiters(new Error((err && err.message) || "The frame renderer failed to initialize."));
    }
  }

  function loadSnapdom() {
    if (snapdom) return Promise.resolve(snapdom);
    if (snapdomPromise) return snapdomPromise;
    return new Promise(function (resolve, reject) {
      snapdomWaiters.push({ resolve: resolve, reject: reject });
      if (!requestedSnapdom) {
        requestedSnapdom = true;
        post({ type: "need-snapdom" });
      }
    });
  }

  function post(message, transfer) {
    try {
      parent.postMessage(Object.assign({ token: token }, message), "*", transfer || []);
    } catch (err) {
      parent.postMessage(
        { token: token, type: "error", message: (err && err.message) || "Could not send a frame." },
        "*",
      );
    }
  }

  function flushTimers(target) {
    var guard = 0;
    while (guard++ < 20000) {
      timers.sort(function (a, b) { return a.at - b.at; });
      var next = timers[0];
      if (!next || next.at > target + 0.01) break;
      virtualNow = next.at;
      var item = timers.shift();
      if (item.interval) {
        item.at = item.every > 0 ? virtualNow + item.every : target + 1;
        timers.push(item);
      }
      try {
        item.cb.apply(window, item.args || []);
      } catch (err) {
        /* Page exceptions should not abort the capture. */
      }
    }
    virtualNow = target;
  }

  function seekAnimations(time) {
    if (typeof document.getAnimations !== "function") return;
    var list = document.getAnimations({ subtree: true });
    for (var i = 0; i < list.length; i += 1) {
      try {
        list[i].pause();
        list[i].currentTime = time;
      } catch (err) {
        /* Some finished animations reject seeks. */
      }
    }
  }

  function stepTo(time) {
    flushTimers(time);
    virtualNow = time;
    var batch = rafQueue.splice(0, rafQueue.length);
    for (var i = 0; i < batch.length; i += 1) {
      try {
        batch[i].cb(virtualNow);
      } catch (err) {
        /* Keep stepping later frames. */
      }
    }
    flushTimers(time);
    seekAnimations(time);
    if (document.body) document.body.getBoundingClientRect();
  }

  function sizeFromCss() {
    var width = 0;
    var height = 0;
    for (var s = 0; s < document.styleSheets.length; s += 1) {
      var rules;
      try {
        rules = document.styleSheets[s].cssRules;
      } catch (err) {
        continue;
      }
      if (!rules) continue;
      for (var r = 0; r < rules.length; r += 1) {
        var rule = rules[r];
        if (!rule.style || !rule.selectorText) continue;
        if (!/body|:root|html/i.test(rule.selectorText)) continue;
        if (!/px$/i.test(rule.style.width) || !/px$/i.test(rule.style.height)) continue;
        width = parseFloat(rule.style.width);
        height = parseFloat(rule.style.height);
      }
    }
    if (width >= 2 && height >= 2) return { width: Math.round(width), height: Math.round(height) };
    return null;
  }

  function measureSize() {
    var fromCss = sizeFromCss();
    if (fromCss) return fromCss;
    if (hintW >= 2 && hintH >= 2) return { width: Math.round(hintW), height: Math.round(hintH) };
    var right = 0;
    var bottom = 0;
    var kids = document.body ? document.body.children : [];
    for (var i = 0; i < kids.length; i += 1) {
      var rect = kids[i].getBoundingClientRect();
      right = Math.max(right, rect.right);
      bottom = Math.max(bottom, rect.bottom);
    }
    return {
      width: Math.max(2, Math.ceil(right || document.documentElement.clientWidth || 1280)),
      height: Math.max(2, Math.ceil(bottom || document.documentElement.clientHeight || 720)),
    };
  }

  function readBackground() {
    var body = document.body ? getComputedStyle(document.body).backgroundColor : "";
    var root = getComputedStyle(document.documentElement).backgroundColor;
    function usable(value) {
      return value && value !== "transparent" && value !== "rgba(0, 0, 0, 0)";
    }
    if (usable(body)) return body;
    if (usable(root)) return root;
    return "#000000";
  }

  function scriptBlob() {
    var text = "";
    var nodes = document.querySelectorAll("script");
    for (var i = 0; i < nodes.length; i += 1) {
      if (nodes[i].src && nodes[i].src.indexOf("/capture/runtime.js") !== -1) continue;
      text += "\n" + (nodes[i].textContent || "");
    }
    return text;
  }

  function aspectOf(width, height) {
    var ratio = width / height;
    var presets = [
      ["16:9", 16 / 9],
      ["9:16", 9 / 16],
      ["1:1", 1],
      ["4:5", 4 / 5],
      ["3:4", 3 / 4],
      ["4:3", 4 / 3],
    ];
    for (var i = 0; i < presets.length; i += 1) {
      if (Math.abs(ratio - presets[i][1]) / presets[i][1] < 0.025) return presets[i][0];
    }
    return width + ":" + height;
  }

  function collectAnalysis() {
    var size = measureSize();
    var anims = typeof document.getAnimations === "function" ? document.getAnimations({ subtree: true }) : [];
    var cssAnimations = 0;
    var transitions = 0;
    var waapi = 0;
    var infinite = false;
    var durations = [];
    for (var i = 0; i < anims.length; i += 1) {
      var name = (anims[i].constructor && anims[i].constructor.name) || "";
      if (name.indexOf("Transition") !== -1) transitions += 1;
      else if (name.indexOf("CSS") !== -1) cssAnimations += 1;
      else waapi += 1;
      var timing = anims[i].effect && anims[i].effect.getTiming ? anims[i].effect.getTiming() : null;
      if (timing && timing.iterations === Infinity) infinite = true;
      if (timing && typeof timing.duration === "number" && isFinite(timing.duration)) durations.push(timing.duration);
    }
    var scripts = scriptBlob();
    var html = document.documentElement.innerHTML;
    if (/animation-iteration-count\s*:\s*[^;}{]*infinite/i.test(html) || /animation\s*:[^;}{]*\binfinite\b/i.test(html)) {
      infinite = true;
    }
    var warnings = [];
    var images = document.images ? Array.prototype.slice.call(document.images, 0, 16) : [];
    for (var p = 0; p < images.length; p += 1) {
      var img = images[p];
      var label = img.getAttribute("src") || "image";
      if (img.complete && img.naturalWidth === 0) {
        warnings.push("Could not load " + label + ".");
        continue;
      }
      if (/^https?:/i.test(img.src)) {
        try {
          var probe = document.createElement("canvas");
          probe.width = 1;
          probe.height = 1;
          var context = probe.getContext("2d", { willReadFrequently: true });
          context.drawImage(img, 0, 0, 1, 1);
          context.getImageData(0, 0, 1, 1);
        } catch (err) {
          warnings.push("CORS blocked " + label + ". It may render blank in the video. Host it with CORS or upload it as an asset.");
        }
      }
    }
    var limitations = [];
    if (/\bnew\s+(?:Shared)?Worker\s*\(/.test(scripts)) {
      limitations.push("Web Workers keep their own clock, so worker-driven motion cannot be frame-stepped.");
    }
    if (/Math\.random\s*\(/.test(scripts)) {
      limitations.push("Math.random() makes some scripted frames non-deterministic.");
    }
    if (/requestVideoFrameCallback\s*\(/.test(scripts)) {
      limitations.push("requestVideoFrameCallback is not virtualized and may not match the export clock.");
    }
    if (!anims.length && !sawRaf && !/requestAnimationFrame\s*\(/.test(scripts) && !document.querySelector("canvas")) {
      limitations.push("No animation was detected. The video holds this frame for the full duration.");
    }
    lastBackground = readBackground();
    return {
      width: size.width,
      height: size.height,
      background: lastBackground,
      aspect: aspectOf(size.width, size.height),
      cssAnimations: cssAnimations,
      infinite: infinite,
      transitions: transitions,
      waapi: waapi,
      usesRaf: sawRaf || /requestAnimationFrame\s*\(/.test(scripts),
      canvases: document.querySelectorAll("canvas").length,
      finiteDurationsMs: durations,
      limitations: limitations,
      warnings: warnings,
    };
  }

  function postReady() {
    post({ type: "ready", analysis: collectAnalysis() });
  }

  async function captureAt(time, index) {
    try {
      if (!snapdom) await loadSnapdom();
      stepTo(time);
      captureMode = false;
      var canvas;
      try {
        var root = document.body || document.documentElement;
        canvas = await snapdom.toCanvas(root, {
          dpr: 1,
          scale: 1,
          embedFonts: true,
          backgroundColor: lastBackground,
          cache: "soft",
          invalidate: true,
          engine: "svg",
          excludeStyleProps: function (prop) {
            return prop.indexOf("animation") === 0 || prop.indexOf("transition") === 0;
          },
        });
      } finally {
        captureMode = true;
      }
      var bitmap = await createImageBitmap(canvas);
      post({ type: "frame", index: index, bitmap: bitmap }, [bitmap]);
    } catch (err) {
      var message = (err && err.message) || "Frame capture failed.";
      if (/taint|security|insecure/i.test(message)) {
        message = "A frame could not be read because an external image is blocked by CORS.";
      }
      post({ type: "error", index: index, message: message });
    }
  }

  function setPaused(next) {
    paused = next;
    document.documentElement.classList.toggle("is-paused", next);
    if (typeof document.getAnimations === "function") {
      var list = document.getAnimations({ subtree: true });
      for (var i = 0; i < list.length; i += 1) {
        try {
          if (next) list[i].pause();
          else list[i].play();
        } catch (err) {
          /* Ignore animations that cannot change state. */
        }
      }
    }
    if (!next && heldRaf.length) {
      var batch = heldRaf.splice(0, heldRaf.length);
      for (var n = 0; n < batch.length; n += 1) origRaf(batch[n].cb);
    }
  }

  if (mode === "live") {
    var liveStyle = document.createElement("style");
    liveStyle.textContent = "html.is-paused *, html.is-paused *::before, html.is-paused *::after{animation-play-state:paused !important;}";
    (document.head || document.documentElement).appendChild(liveStyle);
  }

  window.addEventListener("message", function (event) {
    if (event.source !== parent) return;
    var data = event.data;
    if (!data || data.token !== token) return;
    if (data.type === "snapdom-source" && typeof data.code === "string") {
      installSnapdomSource(data.code);
    } else if (data.type === "snapdom-error") {
      requestedSnapdom = false;
      rejectSnapdomWaiters(new Error(data.message || "The frame renderer failed to load."));
    } else if (data.type === "capture") captureAt(Number(data.time) || 0, data.index);
    else if (data.type === "pause") setPaused(true);
    else if (data.type === "play") setPaused(false);
    else if (data.type === "remeasure" && booted) postReady();
  });

  function waitImages() {
    var images = document.images ? Array.prototype.slice.call(document.images) : [];
    var pending = images.map(function (img) {
      if (img.complete) return Promise.resolve();
      return new Promise(function (resolve) {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
    });
    var timeout = new Promise(function (resolve) { origSetTimeout(resolve, 8000); });
    return Promise.race([Promise.all(pending), timeout]);
  }

  function boot() {
    if (booted) return;
    origSetTimeout(async function () {
      try {
        if (captureMode) await loadSnapdom();
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        await waitImages();
        booted = true;
        postReady();
      } catch (err) {
        post({ type: "error", message: (err && err.message) || "The page failed to prepare." });
      }
    }, 20);
  }

  if (document.readyState === "complete") boot();
  else window.addEventListener("load", boot, { once: true });
})();
