// web/routes/join.js — Accepting an invite to another team (/app/join) and leaving a team (/app/leave-team). The rules are
// services/teamJoin.js; both end the current session, so the person signs in again with the same number.
"use strict";

const Kit = require("../views/kit");
const TeamJoin = require("../../services/teamJoin");
const Session = require("../session");
const { html } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");

const PROBLEMS = {
  invalid: ["الدعوة دي انتهت أو اتستخدمت. اطلب واحدة جديدة.", "This invite has expired or was used. Ask for a new one."],
  wrong_account: ["الدعوة دي لرقم تاني. ادخل بالرقم اللي اتدعى.", "This invite is for another number. Sign in with the number that was invited."],
  leave_first: ["إنت في فريق دلوقتي. سيب الفريق الأول من الإعدادات، وبعدين اطلب دعوة جديدة.", "You are on a team now. Leave it first from Settings, then ask for a new invite."],
  has_members: ["اشتراكك فيه أعضاء تانيين. كلّم الدعم عشان ننقلك.", "Your paid plan has other members. Contact support to move."],
  contact_support: ["كلّم الدعم عشان ننقلك.", "Contact support to move."],
  seats: ["مفيش مكان فاضي في الفريق دلوقتي.", "The team has no free seat right now."],
  units: ["وحداتك هتعدي حد الوحدات في باقة الفريق. ادخل من غير ما تنقلها، أو الفريق يرقّي باقته.", "Your units would pass the team plan's unit limit. Join without moving them, or ask the team to upgrade."],
  owner: ["مالك الشركة مينفعش يسيبها.", "The agency owner can't leave the agency."],
  not_found: ["الحساب مش موجود.", "Account not found."]
};
const problem = (code, lang) => Kit.notice({ tone: "bad", text: (PROBLEMS[code] || PROBLEMS.invalid)[lang === "en" ? 1 : 0] });

/** What changes, the move-or-keep choice and the two buttons. */
function offer(s, token, lang) {
  const names = s.members.map((m) => m.name).join(lang === "en" ? ", " : "، ");
  return html`${Kit.pageHeading({ title: L(lang, `انضم لفريق ${s.teamName}`, `Join ${s.teamName}`), glyph: "team" })}
<section class="ui-card stack" data-join>
  <p>${L(lang, "حسابك الحالي بيتقفل وإنت بتدخل الفريق بنفس الرقم.", "Your current account closes and you join the team with the same number.")}</p>
  ${s.members.length ? Kit.notice({ tone: "bad", text: L(lang, `فريقك هيتقفل، و${names} هيفقدوا الدخول.`, `Your team will be closed, and ${names} will lose access.`) }) : ""}
  ${s.paid ? Kit.notice({ tone: "bad", text: L(lang, "اشتراكك الحالي هيتلغي من غير استرداد. رصيدك الباقي بيتنقل للفريق.", "Your current subscription will be cancelled with no refund. Your remaining credits move to the team.") }) : ""}
  ${s.storeSubscription ? Kit.notice({ tone: "bad", text: L(lang, `عندك اشتراك شغال على ${s.storeSubscription.provider === "play_store" ? "Google Play" : "App Store"}. الانضمام للفريق مش هيلغيه تلقائيًا — لازم تلغيه من إعدادات المتجر عشان متتحاسبش تاني.`, `You have an active subscription on ${s.storeSubscription.provider === "play_store" ? "Google Play" : "the App Store"}. Joining this team will not cancel it automatically — cancel it in your store settings to avoid future charges.`) }) : ""}
  <form method="post" action="/app/join" class="stack">
    <input type="hidden" name="t" value="${token}">
    <fieldset class="stack"><legend>${L(lang, `بياناتك: ${s.units} وحدة و${s.leads} عميل`, `Your data: ${s.units} units and ${s.leads} clients`)}</legend>
      <label class="ui-setting-option"><input type="radio" name="choice" value="keep" checked><span>${L(lang, "خليها منفصلة", "Keep separate")}<small>${L(lang, "مفيش حاجة بتتنقل، وبترجعلك لو سبت الفريق.", "Nothing moves, and you get it back if you leave the team.")}</small></span></label>
      <label class="ui-setting-option"><input type="radio" name="choice" value="move"><span>${L(lang, "انقلها للفريق", "Move to the team")}<small>${L(lang, "بتبقى ملك الفريق وبتفضل معاه لو سبته. مينفعش ترجّعها.", "It becomes the team's and stays with them if you leave. This can't be undone.")}</small></span></label>
    </fieldset>
    <div class="row">
      ${Kit.button({ type: "submit", label: L(lang, "اقبل وانضم", "Accept and join"), name: "decision", value: "accept" })}
      ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "ارفض", "Decline"), name: "decision", value: "decline" })}
    </div>
  </form>
</section>`;
}

function register(web, { pool, page }) {
  const show = (req, res, body, status = 200) => page(req, res, { title: L(langOf(req), "دعوة الفريق", "Team invite"), nav: "settings", body }, status);

  web.get("/join", async (req, res) => {
    const lang = langOf(req);
    const token = String(req.query.t || "").slice(0, 80);
    const s = await TeamJoin.situation(pool, token, req.session.broker);
    return show(req, res, s.ok ? offer(s, token, lang) : problem(s.error, lang), s.ok ? 200 : 400);
  });

  web.post("/join", async (req, res) => {
    const lang = langOf(req);
    const token = String(req.body?.t || "").slice(0, 80);
    if (req.body?.decision === "decline") {
      const out = await TeamJoin.decline(pool, token, req.session.broker);
      return show(req, res, out.ok ? Kit.notice({ tone: "ok", text: L(lang, "رفضت الدعوة. مفيش حاجة اتغيرت.", "You declined. Nothing changed.") }) : problem(out.error, lang), out.ok ? 200 : 400);
    }
    const out = await TeamJoin.accept(pool, token, req.session.broker, { choice: req.body?.choice });
    if (!out.ok) return show(req, res, problem(out.error, lang), 409);
    Session.clearSessionCookie(res);
    return res.redirect(303, "/app/login");
  });

  web.get("/leave-team", (req, res) => {
    const lang = langOf(req);
    return show(req, res, html`${Kit.pageHeading({ title: L(lang, "سيب الفريق", "Leave the team"), glyph: "team" })}
<section class="ui-card stack" data-leave-team>
  <p>${L(lang, "دخولك للفريق هينتهي فورًا، والليدز المفتوحة بتاعتك هترجع للمدير.", "Your access ends at once, and your open leads go back to the manager.")}</p>
  <form method="post" action="/app/leave-team" class="row">
    ${Kit.button({ type: "submit", danger: true, label: L(lang, "أيوه، سيب الفريق", "Yes, leave the team") })}
    ${Kit.button({ href: "/app/settings", variant: "quiet", label: L(lang, "إلغاء", "Cancel") })}
  </form>
</section>`);
  });

  web.post("/leave-team", async (req, res) => {
    const out = await TeamJoin.leave(pool, req.session.broker);
    if (!out.ok) return show(req, res, problem(out.error, langOf(req)), 403);
    Session.clearSessionCookie(res);
    return res.redirect(303, "/app/login");
  });
}

module.exports = { register };
