// web/views/support.js — Broker-facing Support & Suggestions views (list, new ticket form, conversation thread)
// and the logged-out Login-page help hint + collapsible form. Reuses Kit, UI, and existing design tokens.
"use strict";

const { html } = require("../html");
const Kit = require("./kit");
const UI = require("./ui");
const Support = require("../../services/support");
const { phoneField } = require("./phoneHelp");
const { L } = require("../../lib/copy");

const STATUS_TONE = { open: "warn", waiting_user: "info", snoozed: "neutral", resolved: "ok" };

const fmtDate = (v, lang) => {
  if (!v) return "";
  try {
    return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG", {
      timeZone: "Africa/Cairo",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(v));
  } catch {
    return String(v).slice(0, 16);
  }
};

const statusTag = (status, lang) => Kit.tag({
  text: Support.labelText(lang, Support.STATUS_LABELS_BROKER, status),
  tone: STATUS_TONE[status] || "neutral",
  data: { "support-status": status }
});

const categoryTag = (category, lang) => Kit.tag({
  text: Support.labelText(lang, Support.CATEGORY_LABELS, category),
  tone: "neutral"
});

/** Bilingual login-page hint + collapsible help form (no public WhatsApp needed, privacy-safe confirmation). */
function loginHelpSection({ pre, lang = "ar", saved = false, error = null }) {
  return html`<section class="auth-tip stack" data-login-help>
  <p class="muted ui-small">${L(
    lang,
    "مش عارف تدخل أو فيه مشكلة؟ ابعتلنا من هنا مباشرة وهنرجعلك على رقمك أو إيميلك.",
    "Trouble signing in? Send us a quick message right here and we'll reach back out to you."
  )}</p>
  ${saved ? Kit.notice({ tone: "ok", text: L(lang, "وصلتنا رسالتك وهنتواصل معاك قريب.", "We received your message and will get back to you soon.") }) : ""}
  ${error ? Kit.notice({ tone: "bad", text: error }) : ""}
  <details${error && !saved ? " open" : ""}>
    <summary>${L(lang, "محتاج مساعدة في الدخول؟", "Need help signing in?")}</summary>
    <form method="post" action="/app/login/help" class="stack support-login-form">
      <input type="hidden" name="_csrf" value="${pre}">
      ${phoneField(lang, { name: "phone", label: L(lang, "رقم الموبايل", "Mobile number"), required: true })}
      ${UI.field(L(lang, "الإيميل (اختياري)", "Email (optional)"), html`<input type="email" name="email" maxlength="160" dir="ltr" autocomplete="email">`)}
      ${UI.field(L(lang, "وصف المشكلة", "How can we help?"), html`<textarea name="body" rows="3" maxlength="2000" required placeholder="${L(lang, "مثلاً: الكود مش بيوصل أو الرقم محتاج تعديل...", "e.g. Code didn't arrive, wrong number...")}"></textarea>`)}
      ${Kit.button({ type: "submit", label: L(lang, "ابعت للدعم", "Send to Support"), variant: "quiet" })}
    </form>
  </details>
</section>`;
}

/** Broker Support home: Guide link at top, new request form, and ticket list. */
function brokerHome({ items, lang, csrf, notice = null, formError = null }) {
  const cats = Support.CATEGORIES.map((c) => html`<option value="${c}">${Support.labelText(lang, Support.CATEGORY_LABELS, c)}</option>`);
  return html`<div class="stack" data-support-home>
  ${Kit.pageHeading({
    title: L(lang, "الدعم والاقتراحات", "Support & Suggestions"),
    description: L(lang, "بنرد عليك هنا وهيجيلك إشعار أول ما نرد.", "We reply right here and send you a notification as soon as we answer."),
    actions: Kit.button({ href: "/app/guide", label: L(lang, "افتح دليل الاستخدام", "Open User Guide"), variant: "quiet", icon: "help", size: "sm" })
  })}
  ${notice || ""}
  ${formError ? Kit.notice({ tone: "bad", text: formError }) : ""}
  ${UI.card({
    title: L(lang, "طلب جديد", "New request"),
    id: "new-support-ticket",
    body: html`<form method="post" action="/app/support" enctype="multipart/form-data" class="stack" data-support-form>
      <input type="hidden" name="_csrf" value="${csrf}">
      <div class="support-form-row">
        ${UI.field(L(lang, "الموضوع", "Topic"), html`<select name="category">${cats}</select>`)}
        ${UI.field(L(lang, "عنوان مختصر", "Short subject"), html`<input type="text" name="subject" maxlength="160" placeholder="${L(lang, "مثلاً: مشكلة في إضافة صورة وحدة", "e.g. Trouble uploading unit photo")}">`)}
      </div>
      ${UI.field(L(lang, "التفاصيل", "Details"), html`<textarea name="body" rows="4" maxlength="4000" required placeholder="${L(lang, "احكيلنا إيه اللي حصل أو اقتراحك...", "Tell us what happened or share your suggestion...")}"></textarea>`)}
      ${UI.field(L(lang, "سكرين شوت (اختياري — PNG/JPG/WebP حتى 5MB)", "Screenshot (optional — PNG/JPG/WebP up to 5MB)"), html`<input type="file" name="attachment" accept="image/png,image/jpeg,image/webp">`)}
      <div>${Kit.button({ type: "submit", label: L(lang, "ابعت الطلب", "Send request"), icon: "send" })}</div>
    </form>`
  })}
  ${UI.card({
    title: L(lang, "طلباتك السابقة", "Your tickets"),
    id: "support-ticket-list",
    body: items.length
      ? html`<ul class="ui-inbox support-list">${items.map((t) => html`<li data-ticket-id="${t.id}">
          <a href="/app/support/${t.id}" class="support-row">
            <div class="support-row-main">
              <div class="row support-row-top">
                <span class="muted ui-small" dir="ltr">#${t.id}</span>
                <strong>${t.subject}</strong>
              </div>
              ${t.lastPreview ? html`<p class="muted ui-small support-preview">${t.lastPreview}</p>` : ""}
              <div class="row support-row-meta">
                ${statusTag(t.status, lang)}
                ${categoryTag(t.category, lang)}
                <span class="muted ui-small">${fmtDate(t.lastMessageAt, lang)}</span>
              </div>
            </div>
          </a>
        </li>`)}</ul>`
      : Kit.emptyState({ lang, icon: "chat", text: L(lang, "مفيش طلبات دعم لسه. لو احتجت أي مساعدة ابعتلنا من فوق.", "No support requests yet. Use the form above whenever you need a hand."), retry: false })
  })}
</div>`;
}

/** Single ticket conversation view for a signed-in broker. */
function brokerThread({ ticket, messages, lang, csrf, notice = null, formError = null }) {
  return html`<div class="stack" data-support-thread="${ticket.id}">
  ${Kit.pageHeading({
    title: html`<span dir="ltr">#${ticket.id}</span> ${ticket.subject}`,
    back: { href: "/app/support", label: L(lang, "الدعم والاقتراحات", "Support & Suggestions") },
    description: html`<span class="row">${statusTag(ticket.status, lang)} ${categoryTag(ticket.category, lang)}</span>`
  })}
  ${notice || ""}
  ${formError ? Kit.notice({ tone: "bad", text: formError }) : ""}
  ${UI.card({
    title: L(lang, "المحادثة", "Conversation"),
    body: html`<div class="support-thread">
      ${messages.map((m) => html`<article class="support-msg ${m.senderRole === "owner" ? "from-owner" : "from-user"}" data-msg="${m.id}">
        <div class="support-msg-head">
          <strong>${m.senderRole === "owner" ? L(lang, "فريق الدعم", "Support team") : L(lang, "أنت", "You")}</strong>
          <span class="muted ui-small">${fmtDate(m.createdAt, lang)}</span>
        </div>
        <p class="support-msg-body">${m.body}</p>
        ${m.hasAttachment && m.attachmentUrl ? html`<a class="support-att-link" href="${m.attachmentUrl}" target="_blank" rel="noopener"><img src="${m.attachmentUrl}" alt="${L(lang, "مرفق", "Attachment")}" class="support-att-img" loading="lazy"></a>` : ""}
      </article>`)}
    </div>`
  })}
  ${UI.card({
    title: L(lang, "اكتب رد", "Reply"),
    body: html`<form method="post" action="/app/support/${ticket.id}/reply" enctype="multipart/form-data" class="stack">
      <input type="hidden" name="_csrf" value="${csrf}">
      ${UI.field(L(lang, "رسالتك", "Your message"), html`<textarea name="body" rows="3" maxlength="4000" required></textarea>`)}
      ${UI.field(L(lang, "سكرين شوت (اختياري)", "Screenshot (optional)"), html`<input type="file" name="attachment" accept="image/png,image/jpeg,image/webp">`)}
      <div>${Kit.button({ type: "submit", label: L(lang, "ابعت الرد", "Send reply"), icon: "send" })}</div>
    </form>`
  })}
</div>`;
}

module.exports = { loginHelpSection, brokerHome, brokerThread, statusTag, categoryTag, fmtDate };
