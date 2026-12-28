// web/routes/support.js — Broker Support & Suggestions pages (/app/support, /app/support/:id)
// plus the public login-page help submission (POST /app/login/help, rate-limited, no file uploads, privacy-safe).
"use strict";

const multer = require("multer");
const Support = require("../../services/support");
const View = require("../views/support");
const Kit = require("../views/kit");
const RateLimit = require("../../lib/rateLimit");
const Phone = require("../../domain/phone");
const SigninChannels = require("../../services/signinChannels");
const AuthView = require("./auth");
const Dash = require("../../services/dashboards");
const S = require("../session");
const { L } = require("../../lib/copy");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Support.MAX_ATTACHMENT_BYTES, files: 1 }
});

const langOf = (req) => (req.session?.broker?.preferred_lang === "en" ? "en" : req.lang === "en" ? "en" : "ar");

function fileFromReq(req) {
  if (!req.file || !req.file.buffer?.length) return null;
  return { bytes: req.file.buffer, mime: req.file.mimetype || null };
}

function errText(lang, code) {
  if (code === "body_required") return L(lang, "اكتب تفاصيل المشكلة أو رسالتك الأول.", "Please enter your message first.");
  if (code === "phone") return L(lang, "اكتب رقم موبايل مصري صحيح.", "Please enter a valid mobile number.");
  if (code === "email") return L(lang, "الإيميل مش صحيح.", "Please enter a valid email address.");
  if (code === "attachment_too_large") return L(lang, "الصورة أكبر من 5 ميجا. اختار صورة أصغر.", "Image exceeds 5 MB. Please choose a smaller one.");
  if (code === "attachment_type") return L(lang, "المرفق لازم يكون صورة PNG أو JPG أو WebP.", "Attachment must be a PNG, JPG, or WebP image.");
  return L(lang, "حصلت مشكلة. جرّب تاني.", "Something went wrong. Please try again.");
}

function handleUpload(req, res, next) {
  upload.single("attachment")(req, res, (err) => {
    if (err) req.uploadError = err.code === "LIMIT_FILE_SIZE" ? "attachment_too_large" : "attachment_type";
    next();
  });
}

/** Public login-page help submission (no session, no uploads, rate-limited, always privacy-safe). */
function registerPublic(web, { pool, page }) {
  web.post("/login/help", S.noStore, async (req, res) => {
    if (!S.verifyPreToken(req)) return S.staleToken(req, res);
    const lang = req.lang === "en" ? "en" : "ar";
    const ipGate = await RateLimit.hit(pool, `public_support:ip:${req.ip}`, RateLimit.LIMITS.publicSupportIp);
    const digits = Phone.normalizePhone(String(req.body?.phone || ""));
    const phoneGate = digits && /^20\d{10}$/.test(digits)
      ? await RateLimit.hit(pool, `public_support:phone:${digits}`, RateLimit.LIMITS.publicSupportPhone)
      : { allowed: true };
    if (!ipGate.allowed || !phoneGate.allowed) {
      const ch = await SigninChannels.channels(pool);
      const pre = S.issuePreToken(req, res);
      return page(req, res, {
        title: L(lang, "الدخول", "Sign in"),
        langSwitch: true,
        body: AuthView.loginForm({ pre, next: "/app/", lang, ch, helpError: L(lang, "محاولات كتير. استنى شوية وجرّب تاني.", "Too many attempts. Please wait a bit and try again.") })
      }, 429);
    }
    const r = await Support.createPublicTicket(pool, {
      phone: req.body?.phone,
      email: req.body?.email,
      subject: "Login help",
      body: req.body?.body,
      platform: "login"
    });
    const ch = await SigninChannels.channels(pool);
    const pre = S.issuePreToken(req, res);
    if (r.error) {
      return page(req, res, {
        title: L(lang, "الدخول", "Sign in"),
        langSwitch: true,
        body: AuthView.loginForm({ pre, next: "/app/", lang, ch, helpError: errText(lang, r.error) })
      }, 422);
    }
    return page(req, res, {
      title: L(lang, "الدخول", "Sign in"),
      langSwitch: true,
      body: AuthView.loginForm({ pre, next: "/app/", lang, ch, helpSaved: true })
    });
  });
}

/** Authenticated broker support pages. */
function register(web, { pool, page }) {
  S.allowMultipart(/^\/support(\/\d+\/reply)?$/);
  web.get("/support", async (req, res) => {
    const lang = langOf(req);
    const { items } = await Support.listForBroker(pool, req.session.broker.id);
    const notice = req.query.sent === "1"
      ? Kit.notice({ tone: "ok", text: L(lang, "طلبك وصلنا وهنرد عليك هنا ويوصلك إشعار.", "We received your request. We'll reply here and send you a notification.") })
      : null;
    return page(req, res, {
      title: L(lang, "الدعم والاقتراحات", "Support & Suggestions"),
      nav: "settings",
      body: View.brokerHome({ items, lang, csrf: req.session.csrf, notice })
    });
  });

  web.post("/support", handleUpload, async (req, res) => {
    const lang = langOf(req);
    // Note: verifyCsrf already ran on urlencoded; for multipart we re-check req.body._csrf cleanly.
    if (!S.csrfAfterParse(req)) return S.staleToken(req, res);
    const gate = await RateLimit.hit(pool, `support_write:${req.session.broker.id}`, RateLimit.LIMITS.supportWriteBroker);
    if (!gate.allowed) {
      const { items } = await Support.listForBroker(pool, req.session.broker.id);
      return page(req, res, {
        title: L(lang, "الدعم والاقتراحات", "Support & Suggestions"),
        nav: "settings",
        body: View.brokerHome({ items, lang, csrf: req.session.csrf, formError: L(lang, "محاولات كتير. استنى شوية.", "Too many requests. Please wait a bit.") })
      }, 429);
    }
    const r = req.uploadError
      ? { error: req.uploadError }
      : await Support.createTicket(pool, {
          broker: req.session.broker,
          subject: req.body?.subject,
          category: req.body?.category,
          body: req.body?.body,
          platform: "web",
          source: "web",
          attachment: fileFromReq(req)
        });
    if (r.error) {
      const { items } = await Support.listForBroker(pool, req.session.broker.id);
      return page(req, res, {
        title: L(lang, "الدعم والاقتراحات", "Support & Suggestions"),
        nav: "settings",
        body: View.brokerHome({ items, lang, csrf: req.session.csrf, formError: errText(lang, r.error) })
      }, 422);
    }
    return res.redirect(303, `/app/support/${r.ticket.id}?sent=1`);
  });

  web.get("/support/:id", async (req, res) => {
    const lang = langOf(req);
    const out = await Support.getForBroker(pool, req.session.broker.id, req.params.id);
    if (!out) {
      return page(req, res, {
        title: L(lang, "غير موجود", "Not found"),
        body: Kit.errorPage({ code: 404, title: L(lang, "الطلب غير موجود", "Ticket not found"), text: "", action: Kit.button({ href: "/app/support", label: L(lang, "رجوع للدعم", "Back to Support"), variant: "quiet", size: "sm" }) })
      }, 404);
    }
    const notice = req.query.sent === "1"
      ? Kit.notice({ tone: "ok", text: L(lang, "تم إرسال رسالتك.", "Your message was sent.") })
      : null;
    return page(req, res, {
      title: `#${out.ticket.id} ${out.ticket.subject}`,
      nav: "settings",
      body: View.brokerThread({ ticket: out.ticket, messages: out.messages, lang, csrf: req.session.csrf, notice })
    });
  });

  web.post("/support/:id/reply", handleUpload, async (req, res) => {
    const lang = langOf(req);
    if (!S.csrfAfterParse(req)) return S.staleToken(req, res);
    const r = req.uploadError
      ? { error: req.uploadError }
      : await Support.addBrokerReply(pool, req.session.broker, req.params.id, {
          body: req.body?.body,
          attachment: fileFromReq(req)
        });
    if (r.error === "not_found") return res.status(404).send("Not found");
    if (r.error) {
      const out = await Support.getForBroker(pool, req.session.broker.id, req.params.id);
      if (!out) return res.status(404).send("Not found");
      return page(req, res, {
        title: `#${out.ticket.id} ${out.ticket.subject}`,
        nav: "settings",
        body: View.brokerThread({ ticket: out.ticket, messages: out.messages, lang, csrf: req.session.csrf, formError: errText(lang, r.error) })
      }, 422);
    }
    return res.redirect(303, `/app/support/${r.ticket.id}?sent=1`);
  });

  web.get("/support/:id/attachments/:msgId", async (req, res) => {
    const att = await Support.getAttachment(pool, {
      ticketId: req.params.id,
      messageId: req.params.msgId,
      brokerId: req.session.broker.id,
      isOwner: Dash.isOwner(req.session.broker)
    });
    if (!att) return res.status(404).send("Not found");
    return res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).type(att.mime).send(att.bytes);
  });
}

module.exports = { register, registerPublic, publicRoutes: { register: registerPublic } };
