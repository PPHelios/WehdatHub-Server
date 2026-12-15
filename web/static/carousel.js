// Loop the photo track and open details targeted by a unit-page link.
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
  Array.prototype.forEach.call(document.querySelectorAll(".car-track"), loop);
})();
