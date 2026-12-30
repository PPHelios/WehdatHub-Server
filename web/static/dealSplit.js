// web/static/dealSplit.js — Live commission split math preview on /app/deals/new (no inline scripts).
(function () {
  var form = document.querySelector("form.deal-form");
  var box = document.querySelector("[data-split-preview]");
  if (!form || !box) return;

  var ar = document.documentElement.lang !== "en";
  var T = function (a, e) { return ar ? a : e; };
  var num = function (s) {
    var clean = String(s || "").replace(/[٠-٩]/g, function (d) { return "٠١٢٣٤٥٦٧٨٩".indexOf(d); }).replace(/[,٬\s]/g, "").replace(/٫/g, ".").toLowerCase();
    var m = clean.match(/^(\d+(?:\.\d+)?)(m|mn|million|مليون|k|ألف|الف)?$/);
    if (!m) return NaN;
    var v = Number(m[1]);
    if (!m[2]) return v;
    return /^(m|mn|million|مليون)$/.test(m[2]) ? v * 1e6 : v * 1e3;
  };
  var parsePctOrAmt = function (raw, base) {
    var s = String(raw || "").trim();
    if (!s) return null;
    if (/[%٪]/.test(s)) {
      var p = num(s.replace(/[%٪]/g, ""));
      return Number.isFinite(p) && base > 0 ? { pct: p, amount: Math.round((base * p) / 100) } : { invalid: true };
    }
    var a = num(s);
    return Number.isFinite(a) ? { pct: null, amount: Math.round(a) } : { invalid: true };
  };
  var fmt = function (n) { return Math.round(n).toLocaleString("en-US") + (ar ? " ج.م" : " EGP"); };
  var val = function (name) { var el = form.elements[name]; return el ? el.value : ""; };

  function update() {
    var price = num(val("price"));
    var comm = parsePctOrAmt(val("commission"), Number.isFinite(price) ? price : 0);
    var buyer = parsePctOrAmt(val("buyer_commission"), Number.isFinite(price) ? price : 0);
    var seller = parsePctOrAmt(val("seller_commission"), Number.isFinite(price) ? price : 0);
    var total = 0;
    if (buyer && !buyer.invalid) total += buyer.amount;
    if (seller && !seller.invalid) total += seller.amount;
    if (!total && comm && !comm.invalid) total = comm.amount;

    var splitPctRaw = String(val("split_pct") || "").replace(/[٠-٩]/g, function (d) { return "٠١٢٣٤٥٦٧٨٩".indexOf(d); }).replace(/[%٪\s]/g, "").replace(/٫/g, ".");
    var splitEl = form.elements.split_with;
    var hasColleague = Boolean(splitEl && splitEl.value);
    var splitPct = splitPctRaw === "" ? 0 : Number(splitPctRaw);
    var ext = parsePctOrAmt(val("external"), total);

    var warns = [];
    if (splitPctRaw !== "" && (!Number.isFinite(splitPct) || splitPct <= 0 || splitPct >= 100)) {
      warns.push(T("نسبة الزميل لازم تبقى أكبر من 0 وأقل من 100%.", "Colleague split % must be between 0 and 100."));
    }
    if (ext && !ext.invalid && total > 0 && ext.amount > total) {
      warns.push(T("نصيب البروكر الخارجي أكبر من إجمالي العمولة.", "External co-broker share exceeds total commission."));
    }
    if (total <= 0 && !warns.length) {
      box.hidden = true;
      box.textContent = "";
      return;
    }
    box.hidden = false;
    var extAmt = ext && !ext.invalid ? Math.min(total, Math.max(0, ext.amount)) : 0;
    var agencyShare = Math.max(0, total - extAmt);
    var colleagueAmt = hasColleague && Number.isFinite(splitPct) && splitPct > 0 && splitPct < 100 ? Math.floor((agencyShare * splitPct) / 100) : 0;
    var closerAmt = Math.max(0, agencyShare - colleagueAmt);
    var closerPct = hasColleague && Number.isFinite(splitPct) && splitPct > 0 && splitPct < 100 ? Math.round((100 - splitPct) * 100) / 100 : 100;

    var lines = [];
    lines.push(T("إجمالي العمولة: ", "Total commission: ") + fmt(total));
    if (extAmt > 0) lines.push(T("البروكر الخارجي: ", "External co-broker: ") + fmt(extAmt));
    lines.push(T("صافي الشركة: ", "Agency share: ") + fmt(agencyShare));
    if (hasColleague && splitPct > 0 && splitPct < 100) {
      lines.push(T("نصيب الزميل (", "Colleague (") + splitPct + "%): " + fmt(colleagueAmt));
      lines.push(T("نصيبك / اللي قفل (", "Closing broker (") + closerPct + "%): " + fmt(closerAmt));
    } else if (total > 0) {
      lines.push(T("نصيب اللي قفل (100%): ", "Closing broker (100%): ") + fmt(agencyShare));
    }

    box.className = warns.length ? "ui-notice warn stack" : "ui-notice info stack";
    box.textContent = "";
    warns.forEach(function (w) {
      var p = document.createElement("strong");
      p.textContent = w;
      box.appendChild(p);
    });
    if (total > 0) {
      var row = document.createElement("p");
      row.className = "ui-small";
      row.textContent = lines.join(" · ");
      box.appendChild(row);
    }
  }

  form.addEventListener("input", update);
  form.addEventListener("change", update);
  update();
})();
