// web/uploads.js — Multipart uploads in memory only (never on disk: Render's disk is ephemeral)
"use strict";

const multer = require("multer");
const { csrfAfterParse, staleToken } = require("./session");

const MB = 1024 * 1024;
// Voice notes are capped near 2 minutes by size (phones and browsers record at about 128-192 kbps).
const VOICE_MAX_BYTES = 3 * MB;
// Uploads are held in memory while they are read, so only a few run at once; the rest are told to try again in a moment.
// Two pools, so uploads that wait on the AI (voice notes and descriptions to read) never fill the slots of saves and imports:
// "files" 16 uploads of up to 15 photos at 10 MB is about 2.4 GB at worst; "ai" 16 reads of up to 5 voice notes at 3 MB is
// about 0.25 GB; both inside the OCI server's 12 GB. A small request (a form with no file, or under 256 KB) needs no slot,
// and one that brought no file gives its slot back as soon as it is read.
const slots = (env) => (Number(process.env[env]) > 0 ? Number(process.env[env]) : 16);
const SMALL = 256 * 1024;
const POOLS = { files: { max: slots("UPLOADS_IN_PARALLEL"), active: 0 }, ai: { max: slots("AI_UPLOADS_IN_PARALLEL"), active: 0 } };

/**
 * Express middleware for a set of file fields: [{ name, maxCount, maxMb, accept: RegExp }].
 * Files land in req.files[name] as buffers; a refused or oversized file answers 413/415.
 */
function uploads(fields, { maxMb = 10, fieldSizeKb = 256, pool = "files" } = {}) {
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
    // It still goes through the same checks below, so a wrong file type or size answers 415/413 as before.
    const small = !req.is("multipart/form-data") || (size > 0 && size < SMALL);
    if (!small && slot.active >= slot.max) return res.status(503).set("Retry-After", "5").send("Busy with other uploads — try again in a few seconds.");
    if (!small) slot.active++;
    let freed = small; // a small request took no slot, so it has none to give back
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
      const status = err.code === "UNSUPPORTED_TYPE" ? 415 : err.code === "LIMIT_FILE_SIZE" || err.code === "LIMIT_FILE_COUNT" ? 413 : 400;
      return res.status(status).send(err.code === "UNSUPPORTED_TYPE" ? err.message : `Upload refused (${err.code || err.message})`);
    });
  };
}

const PHOTO = { name: "photos", maxCount: 15, accept: /^image\// };
const VOICE = { name: "voice", maxCount: 1, accept: /^(audio|video)\/(ogg|webm|mp4|mpeg|aac|wav|x-wav|x-m4a|m4a)/ };

/** The unit form takes up to 5 voice notes (each is read by the AI and costs its credits). */
const VOICE_MANY = { ...VOICE, maxCount: 5 };

module.exports = { MB, uploads, PHOTO, VOICE, VOICE_MANY };
