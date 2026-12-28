// web/static/app/places.js — part of app.js (served joined, see web/appScript.js): compound and area suggestions.
  // Place suggestions: compounds, their other names, areas and sub-zones in one list (GET /app/places/suggest).
  var placeTimer = null;
  document.addEventListener("input", function (e) {
    var input = e.target;
    if (!input || !input.matches || !input.matches("[data-place-suggest]")) return;
    var list = document.getElementById(input.getAttribute("data-list") || input.getAttribute("list"));
    var q = input.value.trim();
    if (!list || q.length < 2) return;
    clearTimeout(placeTimer);
    placeTimer = setTimeout(function () {
      fetch("/app/places/suggest?q=" + encodeURIComponent(q), { credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : { items: [] }; })
        .then(function (d) {
          list.innerHTML = "";
          window.__placeItems = d.items || [];
          window.__placeQ = q.toLowerCase();
          (d.items || []).forEach(function (it) {
            var o = document.createElement("option");
            o.value = it.label || it.name_en || it.name_ar;
            // Both names are searchable, so typing English finds an Arabic-shown place and the reverse.
            o.label = [it.path, it.name_en, it.name_ar].filter(Boolean).join(" · ");
            list.appendChild(o);
          });
          if (input.hasAttribute("data-suggest") && document.activeElement === input) showSuggest(input);
        })
        .catch(function () {});
    }, 200);
  });
  // Area and sub-zone boxes work like the compound box: a native suggestion list (datalist) that the browser filters as
  // you type. Its entries are the names and aliases of the areas (sub-zones: only those of the chosen area), and a name
  // or alias picks its area. The hidden select keeps the id the form sends.
  var normalizeArea = function (t) {
    return String(t || "").toLowerCase().replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, " ").trim();
  };
  var areaBoxOf = function (box) {
    var sel = box.form && box.form.querySelector('select[name="' + box.getAttribute("data-area-input") + '"]');
    var list = document.getElementById(box.getAttribute("data-list") || box.getAttribute("list") || "");
    return sel && list ? { sel: sel, list: list } : null;
  };
  var setAreaValue = function (sel, value) {
    // Only a real change is written: even an unchanged write to a form control while typing makes Chrome stop
    // refreshing the suggestion list under the box.
    if (sel.value === value) return;
    sel.value = value;
    // Setting the value from code fires no change event, but the review and the Save check listen for one.
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  };
  var areaTerms = function (opt) {
    return (opt.getAttribute("data-search") || "").split(" | ").concat(opt.textContent).map(function (t) { return t.trim(); }).filter(Boolean);
  };
  var areaIdFor = function (box) {
    var c = areaBoxOf(box);
    var typed = normalizeArea(box.value);
    if (!c || !typed) return "";
    var hits = Array.prototype.filter.call(c.sel.options, function (opt) {
      return opt.value && areaTerms(opt).some(function (t) { return normalizeArea(t) === typed; });
    });
    var hit = hits.filter(function (o) { return o.value === c.sel.value; })[0] || hits[0]; // keep the picked one among same names
    return hit ? hit.value : "";
  };
  // The suggestion list: every name and alias of the areas; for a sub-zone, only the chosen area's sub-zones.
  var fillAreaList = function (box) {
    var c = areaBoxOf(box);
    if (!c) return;
    var areaSel = box.form.querySelector('select[name="area_id"]');
    var under = c.sel.name === "subzone_id" && areaSel && areaSel.value ? areaSel.value : null;
    var seen = {};
    c.list.innerHTML = "";
    Array.prototype.forEach.call(c.sel.options, function (opt) {
      if (!opt.value || (under !== null && opt.getAttribute("data-parent") !== under)) return;
      areaTerms(opt).forEach(function (term) {
        if (seen[normalizeArea(term)]) return;
        seen[normalizeArea(term)] = true;
        var o = document.createElement("option");
        o.value = term;
        c.list.appendChild(o);
      });
    });
  };
  // A box with data-suggest shows its datalist as the app's own list, matching Arabic spellings and words in any order.
  var showSuggest = function (box) {
    var pop = box.parentNode.querySelector("[data-suggest-list]");
    var list = document.getElementById(box.getAttribute("data-list") || "");
    if (!pop || !list) return;
    var words = normalizeArea(box.value).split(" ").filter(Boolean);
    pop.innerHTML = "";
    Array.prototype.filter.call(list.options, function (o) {
      // A label that is only a unit count is not something to match.
      var text = normalizeArea(o.value + " " + (/^\d*$/.test(o.label) ? "" : o.label));
      return words.every(function (w) { return text.indexOf(w) >= 0; });
    }).slice(0, 8).forEach(function (o) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "ubox-opt"; b.setAttribute("role", "option");
      b.setAttribute("data-name", o.value); b.textContent = o.value;
      pop.appendChild(b);
    });
    pop.hidden = !pop.firstChild;
  };
  var suggestBox = function (e) {
    var box = e.target;
    if (!box || !box.matches || !box.matches("[data-suggest]")) return;
    // Take the datalist off the box so the browser's own list does not open over ours.
    if (box.hasAttribute("list")) { box.setAttribute("data-list", box.getAttribute("list")); box.removeAttribute("list"); }
    return box;
  };
  document.addEventListener("focusin", function (e) { var box = suggestBox(e); if (box) showSuggest(box); });
  document.addEventListener("input", function (e) { var box = suggestBox(e); if (box && !box.getAttribute("data-picking")) showSuggest(box); });
  document.addEventListener("focusout", function (e) {
    var box = suggestBox(e);
    if (box) setTimeout(function () { var pop = box.parentNode.querySelector("[data-suggest-list]"); if (pop) pop.hidden = true; }, 150);
  });
  document.addEventListener("keydown", function (e) {
    var box = e.key === "Escape" && suggestBox(e);
    if (box) box.parentNode.querySelector("[data-suggest-list]").hidden = true;
  });
  document.addEventListener("mousedown", function (e) {
    var opt = e.target && e.target.closest && e.target.closest("[data-suggest-list] .ubox-opt");
    if (!opt) return;
    e.preventDefault(); // keep the focus in the box
    var box = opt.closest("label").querySelector("[data-suggest]");
    box.value = opt.getAttribute("data-name");
    box.setAttribute("data-picking", "1");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
    box.removeAttribute("data-picking");
    opt.parentNode.hidden = true;
  });
  // The suggestions show as the app's own list (not the browser's datalist, which cannot be styled): the names and aliases of
  // the list that match what is typed, picked by click or Enter.
  var showAreaList = function (box) {
    var c = areaBoxOf(box);
    var pop = box.parentNode && box.parentNode.querySelector("[data-area-list]");
    if (!c || !pop) return;
    var typed = normalizeArea(box.value);
    var areaSel = box.form.querySelector('select[name="area_id"]');
    var under = c.sel.name === "subzone_id" && areaSel && areaSel.value ? areaSel.value : null;
    var opts = Array.prototype.filter.call(c.sel.options, function (o) { return o.value && (under === null || o.getAttribute("data-parent") === under); });
    var count = {};
    opts.forEach(function (o) { var k = normalizeArea(o.textContent); count[k] = (count[k] || 0) + 1; });
    // One row per place (an alias hit shows the main name); same-named places show their parent so they can be told apart.
    var hits = opts.filter(function (o) {
      return !typed || areaTerms(o).some(function (t) { return normalizeArea(t).indexOf(typed) >= 0; });
    }).slice(0, 8);
    pop.innerHTML = "";
    hits.forEach(function (o) {
      var b = document.createElement("button");
      var parent = o.parentNode && o.parentNode.label;
      b.type = "button"; b.className = "ubox-opt"; b.setAttribute("role", "option");
      b.setAttribute("data-id", o.value); b.setAttribute("data-name", o.textContent);
      b.textContent = o.textContent + (count[normalizeArea(o.textContent)] > 1 && parent ? " — " + parent : "");
      pop.appendChild(b);
    });
    pop.hidden = !hits.length;
  };
  document.addEventListener("mousedown", function (e) {
    var opt = e.target && e.target.closest && e.target.closest("[data-area-list] .ubox-opt");
    if (!opt) return;
    e.preventDefault(); // keep the focus in the box
    var box = opt.closest("label").querySelector("[data-area-input]");
    box.value = opt.getAttribute("data-name");
    var c = areaBoxOf(box);
    if (c) setAreaValue(c.sel, opt.getAttribute("data-id")); // by id: same-named places differ only by parent
    var pop = opt.parentNode;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
    pop.hidden = true;
  });
  document.addEventListener("focusout", function (e) {
    var box = e.target;
    if (!box || !box.matches || !box.matches("[data-area-input]")) return;
    setTimeout(function () { var pop = box.parentNode && box.parentNode.querySelector("[data-area-list]"); if (pop) pop.hidden = true; }, 150);
  });
  document.addEventListener("keydown", function (e) {
    var box = e.target;
    if (e.key === "Escape" && box && box.matches && box.matches("[data-area-input]")) { var pop = box.parentNode.querySelector("[data-area-list]"); if (pop) pop.hidden = true; }
  });
  document.addEventListener("input", function (e) {
    var box = e.target;
    if (!box || !box.matches || !box.matches("[data-area-input]")) return;
    showAreaList(box);
    var c = areaBoxOf(box);
    if (!c) return;
    var id = areaIdFor(box);
    setAreaValue(c.sel, id);
    box.setCustomValidity(!normalizeArea(box.value) || id ? "" : box.getAttribute("data-msg-pick") || "");
  });
  document.addEventListener("focusin", function (e) {
    if (e.target && e.target.matches && e.target.matches("[data-area-input]")) { fillAreaList(e.target); showAreaList(e.target); }
  });
  // Changing the area refills the sub-zone list and drops a sub-zone that belongs to another area.
  document.addEventListener("change", function (e) {
    var areaSel = e.target;
    if (!areaSel || areaSel.name !== "area_id" || !areaSel.form) return;
    var subSel = areaSel.form.querySelector('select[name="subzone_id"]');
    var subBox = areaSel.form.querySelector('input[data-area-input="subzone_id"]');
    if (!subSel || !subBox) return;
    fillAreaList(subBox);
    subBox.disabled = !areaSel.value; // sub-zone waits for an area
    var opt = subSel.selectedOptions[0];
    if (subSel.value && areaSel.value && opt && opt.getAttribute("data-parent") !== areaSel.value) {
      subBox.value = "";
      subBox.setCustomValidity("");
      setAreaValue(subSel, "");
    }
  });
  // A compound brings its own area (filled and locked); a compound or area the list does not know makes the area
  // mandatory and ticks "not in the list" so the new place goes to the approval queue with its area.
  // The list is read for the typed value itself: a change that comes before its suggestions arrived (fast typing, paste,
  // autofill) asks for them first, so a known compound is never taken for a new one.
  document.addEventListener("change", function (e) {
    var input = e.target;
    if (!input || !input.matches || !input.matches("[data-place-suggest]")) return;
    var typed = input.value.trim();
    if (typed.length >= 2 && window.__placeQ !== typed.toLowerCase() && window.fetch) {
      clearTimeout(placeTimer);
      fetch("/app/places/suggest?q=" + encodeURIComponent(typed), { credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : { items: [] }; })
        .catch(function () { return { items: [] }; })
        .then(function (d) {
          window.__placeItems = d.items || [];
          window.__placeQ = typed.toLowerCase();
          if (input.value.trim() === typed) input.dispatchEvent(new Event("change", { bubbles: true }));
        });
      return;
    }
    placeArea(input);
  });
  // Place box states: known place -> its area shown as one line (boxes stay hidden); unknown name -> a warning with close
  // matches and an "add as new" button; add-new opens a small part with the required area and the optional extras.
  function placeBits(input) {
    var form = input.form;
    var box = input.closest("[data-place]");
    if (!form || !box) return null;
    return {
      box: box, areaSel: form.querySelector('select[name="area_id"]'), subSel: form.querySelector('select[name="subzone_id"]'),
      areaInput: form.querySelector('input[data-area-input="area_id"]'),
      isNew: form.querySelector('input[name="compound_new"]'), panel: box.querySelector("[data-place-new]"),
      warn: box.querySelector("[data-place-warn]"), sum: box.querySelector("[data-place-summary]"), input: input
    };
  }
  function optText(sel) { return sel && sel.value && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : ""; }
  // A value set from code (a known compound fills its area) also shows in the visible box next to the select.
  function areaSync(sel) {
    var box = sel && sel.form && sel.form.querySelector('input[data-area-input="' + sel.name + '"]');
    if (!box) return;
    box.value = optText(sel);
    box.setCustomValidity("");
  }
  function placeShowSummary(b) {
    areaSync(b.areaSel);
    areaSync(b.subSel);
    var t = [optText(b.areaSel), optText(b.subSel)].filter(Boolean).join(" › ");
    b.sum.querySelector("[data-place-path]").textContent = t;
    b.sum.hidden = !t;
  }
  function placeOpenNew(b, open) {
    b.panel.hidden = !open;
    b.isNew.disabled = !open;
    if (open) { b.warn.hidden = true; b.sum.hidden = true; b.areaInput.setAttribute("required", "required"); } else { b.areaInput.removeAttribute("required"); }
  }
  function placeArea(input) {
    var b = placeBits(input);
    if (!b || !b.areaSel) return;
    var v = input.value.trim().toLowerCase();
    var hit = (window.__placeItems || []).filter(function (it) { return (it.name_en || "").toLowerCase() === v || (it.name_ar || "").toLowerCase() === v; })[0];
    b.warn.hidden = true;
    if (!v) { placeOpenNew(b, false); b.sum.hidden = true; return; }
    if (hit && hit.area_id) {
      placeOpenNew(b, false);
      b.areaSel.value = hit.area_id;
      if (b.subSel) b.subSel.value = hit.kind === "compound" || hit.subzone_id ? hit.subzone_id || "" : b.subSel.value;
      b.areaSel.dispatchEvent(new Event("change", { bubbles: true })); // same handler as a manual pick: enables and refills the sub-zone box
      placeShowSummary(b);
      return;
    }
    if (!b.panel.hidden) return; // the add-new part is already open for this name
    b.sum.hidden = true;
    var items = (window.__placeItems || []).slice(0, 3);
    b.warn.querySelector("[data-place-warn-text]").textContent = (b.box.getAttribute("data-msg-warn") || "").replace("%s", input.value.trim());
    var did = b.warn.querySelector("[data-place-did]");
    did.innerHTML = "";
    items.forEach(function (it) {
      var btn = document.createElement("button");
      btn.type = "button"; btn.className = "ui-btn quiet sm"; btn.setAttribute("data-place-pick", it.label || it.name_en || it.name_ar);
      btn.textContent = (it.label || it.name_en || it.name_ar) + (it.path ? " · " + it.path : "");
      did.appendChild(btn);
    });
    b.warn.hidden = false;
  }
  document.addEventListener("click", function (e) {
    var t = e.target && e.target.closest ? e.target.closest("[data-place-add],[data-place-cancel],[data-place-pick]") : null;
    if (!t) return;
    var box = t.closest("[data-place]");
    var input = box && box.querySelector("[data-place-suggest]");
    var b = input && placeBits(input);
    if (!b) return;
    if (t.hasAttribute("data-place-pick")) {
      input.value = t.getAttribute("data-place-pick");
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (t.hasAttribute("data-place-add")) {
      b.areaSel.value = ""; if (b.subSel) b.subSel.value = "";
      placeOpenNew(b, true);
      b.areaSel.focus();
    } else {
      placeOpenNew(b, false);
      b.warn.hidden = true;
      input.focus();
    }
  });
