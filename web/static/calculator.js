// web/static/calculator.js — The payment calculator updates in place while the broker types: the form's values are sent
// to /app/payment/quote and the server's result part replaces the old one, so the figures, the warning and the Excel link
// are always the last ones asked for. Without script the form still works.
(function () {
  "use strict";
  var form = document.querySelector("form[data-calc]");
  var box = document.querySelector("[data-pay-result]");
  if (!form || !box || !window.fetch || !window.AbortController) return;
  var send = document.querySelector("[data-pay-create]");
  var prices = JSON.parse(form.getAttribute("data-prices") || "{}");
  var timer = null;
  var asking = null;

  function stale(on) {
    form.classList.toggle("is-busy", on);
    box.classList.toggle("is-stale", on);
    if (on && send) send.disabled = true;
  }

  // The send form and the address carry what is on screen.
  function apply() {
    var bar = box.querySelector("[data-pay-bar]");
    var state = bar.getAttribute("data-state");
    var field = document.querySelector("[data-pay-state]");
    if (field) field.value = state;
    if (send) {
      send.disabled = bar.getAttribute("data-ready") !== "1";
      send.lastChild.textContent = send.getAttribute(bar.getAttribute("data-approval") === "1" ? "data-approval" : "data-send");
    }
    history.replaceState(null, "", "/app/payment?" + state);
  }

  function update() {
    if (asking) asking.abort(); // a slower, older answer must never overwrite a newer one
    var mine = (asking = new AbortController());
    var query = new URLSearchParams(new FormData(form)).toString();
    stale(true);
    fetch("/app/payment/quote?" + query, { credentials: "same-origin", signal: mine.signal })
      .then(function (r) {
        if (!r.ok || r.redirected) throw new Error("quote " + r.status);
        return r.text();
      })
      .then(function (markup) {
        if (mine !== asking) return;
        var open = [].map.call(box.querySelectorAll("details"), function (d) { return d.open; });
        box.innerHTML = markup;
        [].forEach.call(box.querySelectorAll("details"), function (d, i) { if (open[i]) d.open = true; });
        stale(false);
        apply();
      })
      .catch(function (e) {
        if (e.name === "AbortError" || mine !== asking) return;
        window.location.assign("/app/payment?" + query);
      });
  }

  function changed(e) {
    var el = e.target;
    var other = el.getAttribute("data-clears");
    if (other && el.value) form.elements[other].value = "";
    if (el.name === "pu") {
      form.elements.price.value = prices[el.value] || "";
      form.elements.pu_was.value = el.value;
    }
    stale(true);
    clearTimeout(timer);
    timer = setTimeout(update, 250);
  }
  form.addEventListener("input", changed);
  form.addEventListener("change", function (e) {
    if (e.target.tagName === "SELECT" || e.target.type === "checkbox") changed(e);
  });
  // Choosing a plan, adding or removing an option reloads the form; Enter only recalculates.
  form.addEventListener("submit", function (e) {
    if (e.submitter && e.submitter.name) return;
    e.preventDefault();
    clearTimeout(timer);
    update();
  });
})();
