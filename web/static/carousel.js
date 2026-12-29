// Loop the photo track, open photos full screen with zoom, and open details targeted by a unit-page link.
(function () {
  "use strict";
  function hashTarget() {
    try {
      return document.getElementById(decodeURIComponent(location.hash.slice(1)));
    } catch {
      return null;
    }
  }
  function openTarget() {
    var el = hashTarget();
    for (var d = el && el.closest && el.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
  }
  openTarget();
  window.addEventListener("hashchange", openTarget);

  function loop(track) {
    var slides = track.querySelectorAll(".car-slide");
    if (slides.length < 2) return;

    function edge(slide) {
      var copy = slide.cloneNode(true);
      copy.removeAttribute("id");
      copy.setAttribute("aria-hidden", "true");
      copy.inert = true;
      var image = copy.querySelector("img");
      if (image) image.loading = "eager";
      return copy;
    }

    // Matching end photos let native scrolling cross the seam in either direction.
    track.prepend(edge(slides[slides.length - 1]));
    track.append(edge(slides[0]));
    function jump(index, behavior) {
      var direction = getComputedStyle(track).direction === "rtl" ? -1 : 1;
      track.scrollTo({ left: direction * index * track.clientWidth, behavior: behavior || "instant" });
    }

    track.addEventListener("click", function (event) {
      var arrow = event.target.closest(".car-btn");
      if (!arrow || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      var slide = arrow.closest(".car-slide");
      var previous = arrow.classList.contains("car-prev");
      if (previous ? slide !== slides[0] : slide !== slides[slides.length - 1]) return;
      event.preventDefault();
      if (arrow === document.activeElement) track.focus({ preventScroll: true });
      jump(previous ? 0 : slides.length + 1, "auto");
    });

    track.addEventListener("keydown", function (event) {
      if (event.target !== track || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !track.clientWidth) return;
      event.preventDefault();
      var position = Math.round(Math.abs(track.scrollLeft) / track.clientWidth);
      if (position < 1 || position > slides.length) return;
      var rtl = getComputedStyle(track).direction === "rtl";
      var next = (event.key === "ArrowRight") !== rtl;
      jump(position + (next ? 1 : -1), "auto");
    });

    var target = hashTarget();
    var index = Math.max(0, Array.prototype.indexOf.call(slides, target));
    var thumbs = track.parentElement.querySelector(".car-thumbs");
    var selected;
    function selectThumbnail(current) {
      if (!thumbs) return;
      var thumb = thumbs.children[current];
      if (selected && selected !== thumb) selected.removeAttribute("aria-current");
      selected = thumb;
      thumb.setAttribute("aria-current", "true");
      if (thumbs.scrollWidth <= thumbs.clientWidth) return;
      // Only move the strip, never the page. Physical offsets work in either direction.
      var item = thumb.getBoundingClientRect(), strip = thumbs.getBoundingClientRect();
      thumbs.scrollLeft += item.left + item.width / 2 - strip.left - strip.width / 2;
    }
    var warmed = new WeakSet();
    function warm(current) {
      for (var offset = -2; offset <= 2; offset++) {
        var neighbor = (current + offset + slides.length) % slides.length;
        var image = slides[neighbor].querySelector("img");
        if (!image || warmed.has(image)) continue;
        warmed.add(image);
        image.loading = "eager";
        image.decode().catch(function () {}); // The image still renders normally if decoding fails.
      }
    }

    warm(index);
    jump(index + 1);
    selectThumbnail(index);

    var timer, touching = false;
    function settle() {
      if (touching || !track.clientWidth) return;
      var position = Math.abs(track.scrollLeft) / track.clientWidth;
      var current = (Math.round(position) - 1 + slides.length) % slides.length;
      warm(current);
      selectThumbnail(current);
      // A touch fling can stop fractionally short of the last snap point.
      if (position < 0.5) jump(slides.length);
      if (position >= slides.length + 0.5) jump(1);
    }
    function afterTouch() {
      touching = false;
      clearTimeout(timer);
      timer = setTimeout(settle, 160);
    }
    track.addEventListener("touchstart", function () { touching = true; }, { passive: true });
    track.addEventListener("touchend", afterTouch, { passive: true });
    track.addEventListener("touchcancel", afterTouch, { passive: true });
    track.addEventListener("scrollend", settle);
    if (thumbs && window.ResizeObserver) new ResizeObserver(settle).observe(thumbs);
    track.addEventListener("scroll", function () {
      clearTimeout(timer);
      timer = setTimeout(settle, 160);
    }, { passive: true });
  }
  // ---- Full screen: tap a photo to open it, swipe or use the arrows, pinch, double tap or scroll to zoom, pull down to close.
  function icon(d) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  }
  function make(tag, cls, label, d) {
    var el = document.createElement(tag);
    el.className = cls;
    if (tag === "button") el.type = "button";
    if (label) el.setAttribute("aria-label", label);
    if (d) el.append(icon(d));
    return el;
  }

  function viewer(car) {
    var photos = Array.prototype.map.call(car.querySelectorAll(".car-slide[id] img"), function (i) { return i.src; });
    if (!photos.length || !window.HTMLDialogElement) return;
    var track = car.querySelector(".car-track");
    var label = function (sel) { var el = car.querySelector(sel); return el ? el.getAttribute("aria-label") : ""; };
    var box, stage, count, strip, slides, at = 0, zoom = 1, x = 0, y = 0, fingers = new Map(), start = null, lastTap = 0, settleTimer, touching = false;
    var looping = photos.length > 1;

    function makeSlide(src) {
      var slide = make("div", "viewer-slide"), img = make("img", "");
      img.alt = "";
      img.draggable = false;
      img.dataset.src = src;
      slide.append(img);
      return slide;
    }

    function jumpStage(slot, behavior) {
      var dir = getComputedStyle(stage).direction === "rtl" ? -1 : 1;
      stage.scrollTo({ left: dir * slot * stage.clientWidth, behavior: behavior || "instant" });
    }

    function settleViewer() {
      if (!looping || touching || !stage.clientWidth) return;
      var pos = Math.abs(stage.scrollLeft) / stage.clientWidth;
      var current = (Math.round(pos) - 1 + photos.length) % photos.length;
      if (current !== at) { reset(); show(current); }
      if (pos < 0.5) jumpStage(photos.length, "instant");
      else if (pos >= photos.length + 0.5) jumpStage(1, "instant");
    }

    function build() {
      box = make("dialog", "viewer", car.getAttribute("aria-label"));
      stage = make("div", "viewer-stage");
      // Matching edge slides let native swiping loop seamlessly in either direction, like loop(track).
      if (looping) stage.append(makeSlide(photos[photos.length - 1]));
      photos.forEach(function (src) { stage.append(makeSlide(src)); });
      if (looping) stage.append(makeSlide(photos[0]));
      slides = stage.children;
      count = make("span", "viewer-count");
      var close = make("button", "viewer-btn viewer-close", car.dataset.close, "M6 6l12 12M18 6L6 18");
      close.addEventListener("click", function () { box.close(); });
      box.append(stage, close);
      if (looping) {
        var prev = make("button", "viewer-btn viewer-prev", label(".car-prev"), "M15 6l-6 6 6 6");
        var next = make("button", "viewer-btn viewer-next", label(".car-next"), "M9 6l6 6-6 6");
        prev.addEventListener("click", function () { go(at - 1); });
        next.addEventListener("click", function () { go(at + 1); });
        strip = make("div", "viewer-thumbs");
        photos.forEach(function (src, i) {
          var thumb = make("button", "", label('.car-thumbs a:nth-child(' + (i + 1) + ')')), img = make("img", "");
          img.src = src;
          img.alt = "";
          thumb.append(img);
          thumb.addEventListener("click", function () { go(i); });
          strip.append(thumb);
        });
        box.append(count, prev, next, strip);
      }
      document.body.append(box);
      box.addEventListener("close", function () {
        reset();
        document.documentElement.classList.remove("viewer-open");
        track.focus({ preventScroll: true });
        // The page's own photo follows the last one seen.
        var dir = getComputedStyle(track).direction === "rtl" ? -1 : 1;
        track.scrollTo({ left: dir * (looping ? at + 1 : 0) * track.clientWidth, behavior: "instant" });
      });
      box.addEventListener("keydown", function (e) {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        go(at + ((e.key === "ArrowRight") !== (getComputedStyle(box).direction === "rtl") ? 1 : -1));
      });
      stage.addEventListener("scroll", function () {
        if (!stage.clientWidth) return;
        var pos = Math.abs(stage.scrollLeft) / stage.clientWidth;
        var i = looping ? (Math.round(pos) - 1 + photos.length) % photos.length : Math.round(pos);
        if (i !== at) { reset(); show(i); }
        if (looping) {
          clearTimeout(settleTimer);
          settleTimer = setTimeout(settleViewer, 160);
        }
      }, { passive: true });
      stage.addEventListener("scrollend", settleViewer);
      stage.addEventListener("touchstart", function () { touching = true; }, { passive: true });
      stage.addEventListener("touchend", function () { touching = false; clearTimeout(settleTimer); settleTimer = setTimeout(settleViewer, 160); }, { passive: true });
      stage.addEventListener("touchcancel", function () { touching = false; clearTimeout(settleTimer); settleTimer = setTimeout(settleViewer, 160); }, { passive: true });
      stage.addEventListener("wheel", function (e) {
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey) return;
        e.preventDefault();
        scale(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY);
      }, { passive: false });
      stage.addEventListener("pointerdown", down);
      stage.addEventListener("pointermove", move);
      stage.addEventListener("pointerup", up);
      stage.addEventListener("pointercancel", up);
      window.addEventListener("resize", function () { if (box.open) { reset(); go(at, "instant"); } });
    }

    function image() { return slides[looping ? at + 1 : at].firstElementChild; }
    function draw(live) {
      var img = image();
      img.classList.toggle("is-live", Boolean(live));
      img.style.transform = zoom === 1 && !x && !y ? "" : "translate(" + x + "px," + y + "px) scale(" + zoom + ")";
      stage.classList.toggle("is-zoomed", zoom > 1);
    }
    function reset() { zoom = 1; x = y = 0; box.style.opacity = ""; draw(); }
    function clamp() {
      var img = image(), w = Math.max(0, (img.offsetWidth * zoom - stage.clientWidth) / 2), h = Math.max(0, (img.offsetHeight * zoom - stage.clientHeight) / 2);
      x = Math.min(w, Math.max(-w, x));
      y = Math.min(h, Math.max(-h, y));
    }
    // Zoom around a point of the screen, so what is under the fingers stays there.
    function scale(to, cx, cy, live) {
      var r = stage.getBoundingClientRect(), next = Math.min(5, Math.max(1, to));
      var px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
      x = px - (px - x) * next / zoom;
      y = py - (py - y) * next / zoom;
      zoom = next;
      if (zoom === 1) x = y = 0;
      clamp();
      draw(live);
    }
    function show(i) {
      at = i;
      var slot = looping ? i + 1 : i;
      for (var n = slot - 1; n <= slot + 1; n++) {
        var img = slides[n] && slides[n].firstElementChild;
        if (img && !img.src) img.src = img.dataset.src;
      }
      if (!strip) return;
      count.textContent = "\u2066" + (i + 1) + " / " + photos.length + "\u2069";
      Array.prototype.forEach.call(strip.children, function (t, n) { if (n === i) t.setAttribute("aria-current", "true"); else t.removeAttribute("aria-current"); });
      var item = strip.children[i].getBoundingClientRect(), r = strip.getBoundingClientRect();
      strip.scrollBy({ left: item.left + item.width / 2 - r.left - r.width / 2, behavior: "instant" });
    }
    function go(i, behavior) {
      var prevAt = at;
      var next = (i + photos.length) % photos.length;
      reset();
      var slot = looping ? next + 1 : next;
      if (looping && behavior !== "instant") {
        if (prevAt === 0 && i === -1) slot = 0;
        else if (prevAt === photos.length - 1 && i === photos.length) slot = photos.length + 1;
      }
      var far = Math.abs(next - prevAt) > 1 && slot === (looping ? next + 1 : next);
      show(next);
      jumpStage(slot, behavior || (far || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"));
      if (looping && (slot === 0 || slot === photos.length + 1)) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(settleViewer, 350);
      }
    }
    function spread() {
      var p = Array.from(fingers.values());
      return { d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y), x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
    }
    function down(e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size === 2) start = { pinch: spread(), zoom: zoom };
      else if (fingers.size === 1) start = { x: e.clientX, y: e.clientY, ox: x, oy: y };
      if (zoom > 1 || fingers.size === 2) stage.setPointerCapture(e.pointerId);
    }
    function move(e) {
      if (!fingers.has(e.pointerId) || !start) return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (start.pinch) {
        if (fingers.size < 2) return;
        var now = spread();
        scale(start.zoom * now.d / Math.max(1, start.pinch.d), now.x, now.y, true);
        return;
      }
      var dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (Math.hypot(dx, dy) > 8) start.moved = true;
      if (zoom > 1) { x = start.ox + dx; y = start.oy + dy; clamp(); draw(true); return; }
      if (e.pointerType === "mouse" || dy < 8 || dy < Math.abs(dx)) return;
      start.pull = dy;
      y = dy;
      box.style.opacity = String(Math.max(0.35, 1 - dy / 500));
      draw(true);
    }
    function up(e) {
      if (!fingers.delete(e.pointerId) || !start) return;
      if (start.pinch) { if (!fingers.size) { start = null; draw(); } return; }
      var s = start;
      start = null;
      if (s.pull > 110 && e.type === "pointerup") { box.close(); return; }
      if (zoom === 1) { reset(); }
      if (s.moved || e.type !== "pointerup") return;
      if (Date.now() - lastTap < 320) { lastTap = 0; if (zoom > 1) reset(); else scale(2.5, e.clientX, e.clientY); }
      else lastTap = Date.now();
    }

    function open(i) {
      if (!box) build();
      at = i;
      box.showModal();
      document.documentElement.classList.add("viewer-open");
      go(i, "instant");
    }
    function current() { return photos.length < 2 ? 0 : (Math.round(Math.abs(track.scrollLeft) / track.clientWidth) - 1 + photos.length) % photos.length; }
    var full = make("button", "car-btn car-full", car.dataset.full, "M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5");
    full.addEventListener("click", function () { open(current()); });
    car.append(full);
    track.addEventListener("click", function (e) { if (e.target.matches(".car-slide img")) open(current()); });
    track.addEventListener("keydown", function (e) { if (e.key === "Enter" && e.target === track) { e.preventDefault(); open(current()); } });
  }

  Array.prototype.forEach.call(document.querySelectorAll(".car-track"), loop);
  Array.prototype.forEach.call(document.querySelectorAll(".car"), viewer);
})();
