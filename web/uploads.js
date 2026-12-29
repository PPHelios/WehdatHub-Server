// web/uploads.js — Multipart uploads in memory only (never on disk: the container's disk is not kept)
"use strict";

const multer = require("multer");
const { csrfAfterParse, staleToken } = require("./session");

const MB = 1024 * 1024;
// Voice notes are capped near 2 minutes by size (phones and browsers record at about 128-192 kbps).
const VOICE_MAX_BYTES = 3 * MB;
// Uploads are held in memory while they are read, so only a few run at once; the rest are told to try again in a moment.
// Two pools, so uploads that wait on the AI (voice notes and descriptions to read) never fill the slots of saves and imports:
// 5 at once in each. "files": the largest form (a project's 10 photos at 25 MB) is 250 MB, so 1.25 GB at worst (a unit save is at
// most 150 MB). "ai": a unit with its photos and 5 voice notes is at most 200 MB, so 1 GB at worst. Both together, with the app
// itself, stay inside the container's 3 GB. A small request (a form with no file, or under 256 KB) needs no slot,
// and one that brought no file gives its slot back as soon as it is read.
const slots = (env) => (Number(process.env[env]) > 0 ? Number(process.env[env]) : 5);
const SMALL = 256 * 1024;
const POOLS = { files: { max: slots("UPLOADS_IN_PARALLEL"), active: 0 }, ai: { max: slots("AI_UPLOADS_IN_PARALLEL"), active: 0 } };

// Refusals in the user's words. The app reads a code and a message; a browser gets a small page whose red notice the
// upload script (web/static/app.js) shows inside the form, so nothing typed is lost.
const REFUSALS = {
  busy: ["في تحميلات تانية دلوقتي. جرب تاني بعد ثواني.", "Busy with other uploads. Try again in a few seconds."],
  too_large: ["الملف أكبر من المسموح ({mb} ميجا). صغّره وجرب تاني.", "The file is larger than allowed ({mb} MB). Make it smaller and try again."],
  too_many_files: ["عدد الملفات أكتر من المسموح.", "Too many files."],
  wrong_type: ["نوع الملف ده مش مدعوم.", "Unsupported file type."],
  upload_failed: ["التحميل ما نجحش. جرب تاني.", "The upload failed. Try again."]
};

function refuse(req, res, status, key, mb) {
  const en = req.session?.broker?.preferred_lang === "en" || req.lang === "en";
  const message = REFUSALS[key][en ? 1 : 0].replace("{mb}", mb);
  if (String(req.originalUrl).startsWith("/api/")) return res.status(status).json({ error: key, message });
  return res.status(status).type("html").send(`<!doctype html><html lang="${en ? "en" : "ar"}" dir="${en ? "ltr" : "rtl"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${en ? "Upload" : "التحميل"}</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem"><p class="ui-notice bad" role="alert">${message}</p><p><a href="/app/">${en ? "Go back" : "ارجع"}</a></p></body></html>`);
}

/**
 * Express middleware for a set of file fields: [{ name, maxCount, maxMb, accept: RegExp }].
 * Files land in req.files[name] as buffers; a refused or oversized file answers 413/415.
 */
function uploads(fields, { maxMb = 10, fieldSizeKb = 256, pool = "files", onRefuse = null } = {}) {
  const slot = POOLS[pool];
  const accept = Object.fromEntries(fields.map((f) => [f.name, f.accept]));
  const mw = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * MB, files: fields.reduce((n, f) => n + f.maxCount, 0), fieldSize: fieldSizeKb * 1024, fields: 300 },
    fileFilter: (_req, file, cb) => {
      const re = accept[file.fieldname];
      if (re && !re.test(file.mimetype)) return cb(Object.assign(new Error(`Unsupported file type ${file.mimetype}`), { code: "UNSUPPORTED_TYPE" }));
      return cb(null, true);
    }
  }).fields(fields.map(({ name, maxCount }) => ({ name, maxCount })));
  return (req, res, next) => {
    // A small request holds little memory: it never waits for a slot.
    const size = Number(req.headers["content-length"]);
    const needsSlot = req.is("multipart/form-data") && !(size > 0 && size < SMALL);
    if (needsSlot && slot.active >= slot.max) return refuse(req, res.set("Retry-After", "5"), 503, "busy");
    if (needsSlot) slot.active++;
    let freed = !needsSlot;
    const free = () => {
      if (!freed) {
        freed = true;
        slot.active--;
      }
    };
    res.on("close", free);
    return mw(req, res, (err) => {
      // On success the slot is held until the answer is sent (the photos stay in memory while the handler works on them).
      if (!err && (req.files?.voice || []).some((f) => f.size > VOICE_MAX_BYTES)) {
        free();
        const message = req.session?.broker?.preferred_lang === "en" ? "The voice note is too long. Keep it under 2 minutes." : "الفويس طويل. خليه أقل من دقيقتين.";
        // The app reads a code and a message; the website shows `error` as it is.
        return res.status(413).json(String(req.originalUrl).startsWith("/api/") ? { error: "voice_too_long", message } : { error: message });
      }
      if (!err && !Object.values(req.files || {}).some((list) => list.length)) free(); // nothing held in memory
      if (!err) return csrfAfterParse(req) ? next() : staleToken(req, res);
      free();
      const tooMany = err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE";
      const status = err.code === "UNSUPPORTED_TYPE" ? 415 : err.code === "LIMIT_FILE_SIZE" || tooMany ? 413 : 400;
      const key = status === 415 ? "wrong_type" : err.code === "LIMIT_FILE_SIZE" ? "too_large" : tooMany ? "too_many_files" : "upload_failed";
      if (onRefuse) return onRefuse(req, res, { status, key, mb: maxMb });
      return refuse(req, res, status, key, maxMb);
    });
  };
}

const PHOTO = { name: "photos", maxCount: 15, accept: /^image\// };
const VOICE = { name: "voice", maxCount: 1, accept: /^(audio|video)\/(ogg|webm|mp4|mpeg|aac|wav|x-wav|x-m4a|m4a)/ };

/** The unit form takes up to 5 voice notes (each is read by the AI and costs its credits). */
const VOICE_MANY = { ...VOICE, maxCount: 5 };

module.exports = { MB, uploads, PHOTO, VOICE, VOICE_MANY };
