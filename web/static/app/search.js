// web/static/app/search.js — part of app.js (served joined, see web/appScript.js): voice search.
  // Voice search: the mic in a search box dictates into it and searches. Shown only where the browser can listen.
  // Tap once to start (mic turns red with a stop square), tap again to stop. The browser also ends a listen after a
  // pause; either way the text heard is searched once the browser has finished (onend), and the mic shows a spinner
  // only while that last result is being delivered.
  var Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  var VOICE_ERRORS = {
    "not-allowed": [ "Allow the microphone for this site, then try again.", "اسمح للمايك للموقع ده، وجرب تاني." ],
    "service-not-allowed": [ "Allow the microphone for this site, then try again.", "اسمح للمايك للموقع ده، وجرب تاني." ],
    "audio-capture": [ "No microphone found. Connect one or type.", "مفيش مايك متوصل. وصّل مايك أو اكتب." ],
    "network": [ "Speech service is unreachable. Type your search instead.", "خدمة الصوت مش متاحة دلوقتي. اكتب بحثك." ],
    "ai": [ "The AI couldn't write that down. Tap the mic again to use the phone's voice.", "الذكاء الاصطناعي مقدرش يكتبها. اضغط المايك تاني عشان صوت التليفون." ],
    "no-speech": [ "Couldn't hear you. Try again or type.", "مسمعناش كويس. جرب تاني أو اكتب." ]
  };
  function setMic(btn, state) {
    btn.classList.toggle("recording", state === "recording");
    btn.classList.toggle("busy", state === "busy");
    btn.setAttribute("aria-pressed", state === "recording" ? "true" : "false");
    if (state !== "recording") railOff(btn);
    labelAct(btn);
  }
  // The round button's name follows what it does now: voice (empty box), search (typed text) or send (recording).
  function labelAct(btn) {
    var form = btn.form || btn.closest("form");
    var input = form && form.querySelector("input[name=q]");
    var typed = !!(input && input.value.trim());
    if (form) form.classList.toggle("has-text", typed);
    btn.setAttribute("aria-label", btn.classList.contains("recording") ? btn.getAttribute("data-l-send") : typed ? btn.getAttribute("data-l-go") : btn.getAttribute("data-l-mic"));
  }
  // The recording rail (voice.js) replaces the input while a note is recorded; Esc or the bin throws it away.
  function railOn(btn, form, input) {
    var prev = input.value;
    form.classList.add("is-rec");
    btn._railCtl = window.WHRail.open({ parent: form, before: btn, send: false, onDiscard: function () { discardNote(btn, form, input, prev); } });
    btn.focus();
  }
  function railOff(btn) {
    var ctl = btn._railCtl;
    if (!ctl) return;
    btn._railCtl = null;
    ctl.close();
    (btn.form || btn.closest("form")).classList.remove("is-rec");
  }
  function discardNote(btn, form, input, prev) {
    var rec = btn._rec;
    var ctl = btn._railCtl;
    if (!rec || !ctl) return;
    btn._railCtl = null;
    btn._discard = !rec.abort; // a MediaRecorder cannot abort: its stop handler must then skip the upload
    btn._rec = null;
    if (rec.abort) { try { rec.abort(); } catch (_) {} } else { try { rec.stop(); } catch (_) {} }
    btn.classList.remove("recording");
    btn.setAttribute("aria-pressed", "false");
    ctl.discard(function () {
      form.classList.remove("is-rec");
      input.value = prev;
      labelAct(btn);
      input.focus();
      window.WHRail.announce(window.WHRail.text.gone);
    });
  }
  function pickType() {
    var types = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/mp4", "audio/webm"];
    for (var i = 0; i < types.length; i++) if (window.MediaRecorder && MediaRecorder.isTypeSupported(types[i])) return types[i];
    return "";
  }
  // The search box shows a spinner while a search is on its way (the page changes once the form is sent).
  function busyBox(form, on) {
    var box = form && form.querySelector(".searchbox");
    if (box) box.classList.toggle("busy", on);
  }
  function send(form) {
    busyBox(form, true);
    form.submit();
  }
  function reviewVoice(btn, input, text) {
    input.value = text;
    labelAct(btn);
    input.focus();
    window.WHRail.announce(EN ? "Review the transcript, then search." : "راجع الكلام، وبعدين ابحث.");
  }
  // Records a note and sends it to the server, which writes it down with the AI. Falls back to the phone's speech
  // when the server cannot (btn._phone is set, and the next tap uses the phone).
  function transcribe(btn, form, blob) {
    var data = new FormData();
    data.append("voice", blob, "note");
    var meta = document.querySelector('meta[name="csrf-token"]');
    setMic(btn, "busy");
    fetch(btn.getAttribute("data-voice-url"), { method: "POST", body: data, credentials: "same-origin", headers: { "X-CSRF-Token": meta ? meta.content : "" } })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (out) {
        setMic(btn, "idle");
        if (out.ok && out.j.q) {
          // Proof the voice note is already paid, so searching its words costs nothing more.
          var vt = form.querySelector("input[name=vt]") || form.appendChild(Object.assign(document.createElement("input"), { type: "hidden", name: "vt" }));
          vt.value = out.j.voiceToken || "";
          return reviewVoice(btn, form.querySelector("input[name=q]"), out.j.q);
        }
        if (out.j.fallback) btn._phone = true;
        toast(out.j.error || (EN ? VOICE_ERRORS["no-speech"][0] : VOICE_ERRORS["no-speech"][1]), true);
      })
      .catch(function () {
        setMic(btn, "idle");
        btn._phone = true;
        toast(EN ? VOICE_ERRORS.ai[0] : VOICE_ERRORS.ai[1], true);
      });
  }
  function recordNote(btn, form) {
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var type = pickType();
      var rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      var chunks = [];
      rec.ondataavailable = function (ev) { if (ev.data.size) chunks.push(ev.data); };
      rec.onstop = function () {
        btn._rec = null;
        stream.getTracks().forEach(function (t) { t.stop(); });
        if (btn._discard) { btn._discard = false; return; }
        transcribe(btn, form, new Blob(chunks, { type: rec.mimeType || type || "audio/webm" }));
      };
      btn._rec = rec;
      rec.start();
      setMic(btn, "recording");
      railOn(btn, form, form.querySelector("input[name=q]"));
    }).catch(function () {
      toast(EN ? VOICE_ERRORS["not-allowed"][0] : VOICE_ERRORS["not-allowed"][1], true);
    });
  }
  // The phone's own speech recognition, used when the AI path is not available.
  function listenPhone(btn, form, input) {
    var rec = new Speech();
    var heard = "";
    var failed = false;
    var timer = null;
    // Some browsers start listening but never send results or an end event. Give up after a while so the mic is not
    // stuck red or spinning, and say what to do.
    rec.guard = function (ms) {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (btn._rec !== rec) return;
        try { rec.abort(); } catch (_) {}
        btn._rec = null;
        setMic(btn, "idle");
        if (heard) reviewVoice(btn, input, heard);
        else toast(EN ? "Voice didn't respond. Check the mic, or type your search." : "الصوت مردش. اتأكد من المايك، أو اكتب بحثك.", true);
      }, ms);
    };
    rec.lang = EN ? "en-US" : "ar-EG";
    rec.interimResults = true;
    rec.continuous = false;
    btn._rec = rec;
    rec.onresult = function (ev) {
      var text = "";
      for (var i = 0; i < ev.results.length; i++) text += ev.results[i][0].transcript;
      heard = text.trim();
      input.value = text;
      rec.guard(10000);
    };
    rec.onerror = function (ev) {
      failed = true;
      var msg = VOICE_ERRORS[ev.error];
      if (msg) toast(EN ? msg[0] : msg[1], true);
    };
    rec.onend = function () {
      clearTimeout(timer);
      if (btn._rec !== rec) return;
      btn._rec = null;
      setMic(btn, "idle");
      if (failed) return;
      if (heard) reviewVoice(btn, input, heard);
      else toast(EN ? VOICE_ERRORS["no-speech"][0] : VOICE_ERRORS["no-speech"][1], true);
    };
    try {
      rec.start();
      setMic(btn, "recording");
      railOn(btn, form, input);
      rec.guard(12000);
    } catch (_) {
      btn._rec = null;
      toast(EN ? VOICE_ERRORS["no-speech"][0] : VOICE_ERRORS["no-speech"][1], true);
    }
  }
  function listen(btn) {
    if (btn._rec) {
      // Keep the recorder in a local: its end handler may clear btn._rec before stop() returns.
      var active = btn._rec;
      setMic(btn, "busy");
      active.stop();
      if (active.guard) active.guard(4000);
      return;
    }
    var form = btn.form || btn.closest("form");
    var input = form && form.querySelector("input[name=q]");
    if (!input) return;
    input.blur(); // dismiss the keyboard so the mic's state is what the user sees
    if (canRecord() && btn.getAttribute("data-voice-url") && !btn._phone) return recordNote(btn, form);
    btn._phone = false;
    listenPhone(btn, form, input);
  }
  function canRecord() {
    return !!(window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }
  // Enter (or the iPhone's blue Go key) searches the typed text. It never starts the mic. Arabic input composes with
  // isComposing, so Enter there only picks the word.
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.isComposing) return;
    var input = e.target.closest && e.target.closest("form[role=search] input[name=q]");
    if (!input) return;
    e.preventDefault();
    input.blur();
    if (input.value.trim()) { busyBox(input.form, true); if (input.form.requestSubmit) input.form.requestSubmit(); else send(input.form); }
  });
  // The round button: typed text searches (a normal submit); an empty box records. Its label follows the text.
  var mics = document.querySelectorAll("[data-mic]");
  for (var m = 0; m < mics.length; m++) {
    (function (btn) {
      var form = btn.form || btn.closest("form");
      var input = form && form.querySelector("input[name=q]");
      if (input) input.addEventListener("input", function () { labelAct(btn); });
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        if (!btn._rec && input && input.value.trim()) { busyBox(form, true); if (form.requestSubmit) form.requestSubmit(); else form.submit(); return; }
        if (btn.classList.contains("busy")) return;
        if (!btn._rec && btn.hasAttribute("data-ai-off")) return toast(document.body.getAttribute("data-ai-off-hint") || "", true);
        if (!btn._rec && !Speech && !canRecord()) return toast(EN ? "Voice is not supported here. Type your search." : "الصوت مش مدعوم هنا. اكتب بحثك.", true);
        if (btn._rec) window.WHRail.announce(window.WHRail.text.sent);
        listen(btn);
      });
    })(mics[m]);
  }
  // A voice file picked on the unit form runs the same "fill from a voice note" request as the record button.
  document.addEventListener("change", function (e) {
    var input = e.target;
    if (!input || !input.matches || !input.matches("[data-voice-file]")) return;
    var n = input.files ? input.files.length : 0;
    if (n > 5) { input.value = ""; toast(EN ? "Up to 5 voice notes at a time." : "لحد 5 فويس نوت في المرة.", true); return; }
    var per = Number(input.getAttribute("data-cost")) || 0;
    if (n > 1 && per) toast(EN ? n + " voice notes · " + n * per + " credits" : n + " فويس نوت · " + n * per + " رصيد", false);
    var box = input.closest("section") || input.form;
    var fill = box && box.querySelector('[data-ai="unit_fill"]');
    if (fill && window.htmx) htmx.trigger(fill, "click");
    else if (input.form) input.form.submit();
  });
  // The home page's mic opens search with ?voice=1. Listening never starts on page load: browsers ask for the
  // microphone then, on every visit and back-navigation. Focus the box and let the user tap the mic.
  var start = document.querySelector("[data-voice-start]");
  if (start) start.focus();
