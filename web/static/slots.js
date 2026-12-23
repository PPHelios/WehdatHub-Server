// A date picker and hour buttons for a date-time field. Booked hours are coloured; picking one says who it is with.
// The field stays the thing that is sent. A showing blocks one hour; a call is shown but blocks nothing.
(function () {
  "use strict";
  var ms = function (local) { return Date.parse(local + ":00Z"); };
  var two = function (n) { return (n < 10 ? "0" : "") + n; };
  document.querySelectorAll(".ui-date-field[data-slots]").forEach(function (box) {
    var data = JSON.parse(box.getAttribute("data-slots"));
    var input = box.querySelector("input[name=at]");
    // The save button may sit outside the form (form="…"), so look through everything the form owns.
    var save = Array.prototype.filter.call(input.form.elements, function (e) { return e.type === "submit"; }).pop();
    var saveText = save.textContent;
    var who = function (i) { return data.text[i.kind] + " · " + i.name; };
    var make = function (tag, cls, parent, text) {
      var el = document.createElement(tag);
      el.className = cls;
      if (text) el.textContent = text;
      parent.appendChild(el);
      return el;
    };
    // The browser's own date picker and the hour buttons together write the field that is sent.
    input.type = "hidden";
    input.closest("label").style.display = "none";
    var dayLabel = make("label", "", box);
    make("span", "", dayLabel, data.text.day);
    var date = make("input", "", dayLabel);
    date.type = "date";
    date.min = data.today;
    date.value = input.value.slice(0, 10);
    make("p", "muted ui-small", box, data.text.hour);
    var hours = make("div", "slot-grid", box);
    var details = make("div", "slot-details", box);
    details.setAttribute("aria-live", "polite");
    var render = function () {
      var day = input.value.slice(0, 10), hour = input.value.slice(11, 13);
      var chosen = [];
      hours.textContent = "";
      for (var h = 9; h <= 23; h++) {
        (function (hh) {
          var start = ms(day + "T" + hh + ":00");
          var here = data.items.filter(function (i) {
            var diff = ms(i.at) - start;
            return i.kind === "showing" ? Math.abs(diff) < 3600000 : diff >= 0 && diff < 3600000;
          });
          var taken = here.some(function (i) { return i.kind === "showing"; });
          var time = Number(hh) + ":00";
          var b = make("button", "slot" + (taken ? " is-showing" : here.length ? " is-call" : ""), hours, time);
          b.type = "button";
          b.value = hh;
          b.setAttribute("aria-pressed", hh === hour ? "true" : "false");
          if (here.length) b.setAttribute("aria-label", time + ", " + here.map(who).join(", "));
          b.addEventListener("click", function () {
            input.value = day + "T" + hh + ":00";
            render();
            // The buttons were rebuilt: keep the keyboard where it was.
            hours.querySelector('button[value="' + hh + '"]').focus();
          });
          if (hh === hour) chosen = here;
        })(two(h));
      }
      var clash = chosen.filter(function (i) { return i.kind === "showing"; });
      details.textContent = "";
      if (clash.length) make("p", "notice bad", details, data.text.taken + " " + clash.map(function (i) { return i.name; }).join("، ")).setAttribute("data-slot-taken", "");
      chosen.forEach(function (i) { if (i.kind === "call") make("p", "muted", details, who(i)); });
      save.textContent = clash.length ? data.text.anyway : saveText;
    };
    date.addEventListener("change", function () {
      if (!date.value) return;
      input.value = date.value + "T" + (input.value.slice(11, 16) || "11:00");
      render();
    });
    render();
  });
})();
