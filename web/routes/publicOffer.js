// web/routes/publicOffer.js — The client's payment offer: /<agency-slug>/offer/<token>, its PDF, and the "book a showing"
// form. Rendered only from the offer's frozen, client-safe facts (services/paymentOffers.resolveByToken); noindex, no
// sign-in. Opens, PDFs and showing requests are counted by the service; the agency's own people are not counted.
"use strict";

const { commissionLines } = require("../../domain/offerCommission");
const express = require("express");
const Kit = require("../views/kit");
const V = require("../views/payment");
const Offers = require("../../services/paymentOffers");
const Leads = require("../../services/leads");
const Notifications = require("../../lib/notifications");
const Card = require("../../domain/leadCard");
const Describe = require("../../domain/describe");
const RateLimit = require("../../lib/rateLimit");
const { L } = require("../../lib/copy");
const Links = require("../../lib/links");
const OgCard = require("../../lib/ogCard");
const { RESERVED_SLUGS } = require("../../domain/slug");
const { carousel } = require("../views/carousel");
const { hidesAvatar } = require("../../domain/avatars");
const Session = require("../session");
const { securityHeaders, sameOrigin } = require("../security");
const { html, layout } = require("../html");
const { icon } = require("../icons");
const { formatFactItem, interestForm, ogTags, INTEREST_IP, INTEREST_LINK, PDF_IP } = require("./publicUnit");

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

const waLink = (contact, lang, title) =>
  contact?.phone ? `https://wa.me/${contact.phone.replace(/\D/g, "")}?text=${encodeURIComponent(`${L(lang, "استفسار عن عرض السداد", "About the payment offer")}: ${title}`)}` : null;

/** Who to call: the broker (their photo, or their initial) and the agency (its logo). */
function contactCard(contact, agency, lang, title, { faceless = false } = {}) {
  if (!contact) return "";
  const wa = waLink(contact, lang, title);
  return html`<section class="ui-card ui-notice info" data-offer-contact><h2>${icon("phone", 18)} ${L(lang, "للمعاينة والاستفسار", "For showings and details")}</h2>
  <p class="row">${contact.photo ? html`<img class="ui-avatar" src="${contact.photo}" alt="" width="32" height="32">` : faceless ? "" : html`<span class="ui-avatar" aria-hidden="true">${String(contact.name || agency.name || "").trim().slice(0, 1)}</span>`}<strong dir="auto">${contact.name || ""}</strong></p>
  ${agency.logo_url || (agency.name && agency.name !== contact.name) ? html`<p class="row">${agency.logo_url ? html`<img class="ui-avatar" src="${agency.logo_url}" alt="" width="32" height="32">` : ""}<span dir="auto">${agency.name || ""}</span></p>` : ""}
  <div class="row wrap">
    ${contact.phone ? Kit.button({ href: `tel:${contact.phone}`, label: html`<span dir="ltr">${contact.phone}</span>`, icon: "phone", variant: "quiet" }) : ""}
    ${wa ? Kit.button({ href: wa, label: "WhatsApp", icon: "send", attrs: { rel: "noopener" } }) : ""}
  </div></section>`;
}

const header = (agency) => html`<header class="row">
  ${agency.logo_url ? html`<img class="logo" src="${agency.logo_url}" alt="">` : ""}
  <strong>${agency.name || ""}</strong>
</header>`;

function typesList(types, lang, currency) {
  if (!types?.length) return "";
  const s = V.t(lang);
  return html`<div><h2>${s.unitTypes}</h2><dl class="pay-kv">${types.map((t) => {
    const unit = { property_type: t.type, bedrooms: t.rooms };
    const beds = Describe.bedsLabel(unit, lang);
    const area = t.area_min ? [...new Set([Math.round(t.area_min), Math.round(t.area_max)])].join("-") : "";
    return html`<div><dt>${[Describe.typeLabel(unit, lang), beds, area ? `${area} ${L(lang, "م²", "m²")}` : ""].filter(Boolean).join(" · ")}</dt><dd>${s.from} ${V.money(t.from, lang, currency)}</dd></div>`;
  })}</dl></div>`;
}

function offerBody(resolved, { lang, base, interest, team }) {
  const s = V.t(lang);
  const { agency, contact, snapshot: o, offer } = resolved;
  if (resolved.revoked) {
    return html`<article class="ui-card stack" data-public-offer="revoked">
    ${header(agency)}
    ${Kit.pageHeading({ title: L(lang, "العرض ده مبقاش متاح", "This offer is no longer available"), glyph: "card" })}
    <p>${L(lang, "تواصل معانا عشان نبعتلك آخر سعر.", "Contact us for the latest price.")}</p>
    ${contactCard(contact || (agency.phone ? { name: agency.name, phone: agency.phone } : null), agency, lang, "")}
  </article>`;
  }
  // A role that shows no photo (domain/avatars) gets no initial either, as on the PDF.
  const faceless = hidesAvatar(resolved.row.broker?.role);
  if (resolved.unavailable) {
    return html`<article class="ui-card stack" data-public-offer="${offer.id}" data-offer-unavailable="true">
    ${header(agency)}
    ${Kit.pageHeading({ title: L(lang, "الوحدة دي مبقتش متاحة", "This unit is no longer available"), glyph: "card" })}
    ${Kit.notice({ tone: "warn", data: { "offer-unavailable": true }, text: L(lang, "الوحدة دي مبقتش متاحة. اسألنا عن وحدات مشابهة.", "This unit is no longer available. Ask us about similar units.") })}
    ${contactCard(contact || (agency.phone ? { name: agency.name, phone: agency.phone } : null), agency, lang, "", { faceless })}
    ${team ? html`<p class="muted ui-small" data-team-view>${L(lang, "فتحة من حساب الشركة: مش بتتحسب.", "Opened by your own team: not counted.")}</p>` : ""}
  </article>`;
  }
  const project = o.project;
  return html`<article class="ui-card stack" data-public-offer="${offer.id}">
  ${header(agency)}
  ${Kit.pageHeading({ title: o.title, description: offer.client_name ? L(lang, `عرض سداد لـ ${offer.client_name}`, `Payment offer for ${offer.client_name}`) : s.offer })}
  ${carousel(resolved.photos, lang)}
  <p class="price"><strong>${V.money(o.price, lang, o.currency)}</strong></p>
  <p class="muted ui-small">${V.fill(s.priceAt, { d: V.day(o.price_date) })}</p>
  ${commissionLines(o, lang).map((line) => html`<p data-commission><strong dir="auto">${line}</strong></p>`)}
  ${interest ? html`<p>${Kit.button({ href: "#interest", label: L(lang, "احجز معاينة", "Book a showing"), icon: "calendar" })}</p>` : ""}
  ${o.specs.length ? html`<ul class="facts">${o.specs.map((f) => formatFactItem(f, lang))}</ul>` : ""}
  ${o.features.length ? html`<ul class="tags">${o.features.map((f) => html`<li>${f}</li>`)}</ul>` : ""}
  ${o.summary ? html`<p dir="auto">${o.summary}</p>` : ""}
  ${o.delivery || o.place ? html`<p>${[o.place, o.delivery ? `${L(lang, "التسليم", "Delivery")}: ${o.delivery}` : ""].filter(Boolean).join(" · ")}</p>` : ""}
  ${o.code ? html`<p class="muted">${L(lang, "كود الوحدة", "Unit code")}: <span dir="ltr">${o.code}</span></p>` : ""}
  ${project ? html`<div><h2 dir="auto">${project.name}</h2>${project.developer ? html`<p class="muted" dir="auto">${project.developer}</p>` : ""}${project.highlights.length ? html`<ul>${project.highlights.map((l) => html`<li dir="auto">${l}</li>`)}</ul>` : ""}</div>` : ""}
  ${typesList(o.types, lang, o.currency)}
  ${o.options.map((opt, i) => Kit.card({ title: html`<bdi>${opt.title || (o.options.length > 1 ? V.fill(s.option, { n: i + 1 }) : s.plans)}</bdi>`, data: { "offer-option": i }, body: V.resultDetails(opt.result, lang, { name: `offer${i}` }) }))}
  <p>${Kit.button({ href: `${base}/schedule.pdf`, label: s.pdf, variant: "quiet", icon: "book", data: { "offer-pdf": true } })}</p>
  ${contactCard(contact, agency, lang, o.title, { faceless })}
  ${interest ? interestForm({ lang }, interest) : ""}
  ${V.disclaimerText(lang)}
  ${team ? html`<p class="muted ui-small" data-team-view>${L(lang, "فتحة من حساب الشركة: مش بتتحسب.", "Opened by your own team: not counted.")}</p>` : ""}
</article>`;
}

/** Branded 1200×630 OG card spec for a client payment offer (solo-safe: falls back to broker name when agency has none). */
function offerOgSpec(resolved, lang) {
  const { agency, contact, snapshot: o, photos } = resolved;
  const s = V.t(lang);
  const priceText = o.price ? V.money(o.price, lang, o.currency) : "";
  const specs = (o.specs || [])
    .map((f) => String(f || "").replace(/^[\p{Extended_Pictographic}\u200d\ufe0f]+\s*/u, "").trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(" · ");
  const brand = agency.name || contact?.name || "";
  return {
    lang,
    title: o.title || s.offer,
    price: priceText,
    specs,
    badge: s.offer,
    brandName: brand,
    logoUrl: agency.logo_url || "",
    imageUrl: photos?.[0] || ""
  };
}

/** Mounts the offer pages on the app, before the unit pages. */
function mountPublic(app, { pool, assets }) {
  const send = (res, status, { lang = "ar", title, head = null, body }) =>
    res.status(status).type("html").send(String(layout({ assets: assets.url, lang, title, robots: "noindex, nofollow", scripts: false, manifest: false, head, body })));
  const notFound = (res) => send(res, 404, { title: "غير موجود", body: Kit.errorPage({ code: "404", title: "الصفحة غير موجودة", text: "Page not found.", glyph: "search" }) });
  const tooMany = (res, gate) => res.status(429).set("Retry-After", String(gate.retryAfterSec)).send("Too many requests");
  const skip = (req) => !SLUG.test(req.params.slug) || RESERVED_SLUGS.includes(req.params.slug);

  /** The offer behind the link, or null after the 404 or 429 is sent. */
  async function load(req, res) {
    res.set({ "X-Robots-Tag": "noindex, nofollow, noarchive", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" });
    const gate = await RateLimit.hit(pool, `public:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!gate.allowed) return void tooMany(res, gate);
    const resolved = await Offers.resolveByToken(pool, req.params.slug, String(req.params.token));
    if (!resolved) return void notFound(res);
    // The frozen texts are in the offer's own language, so the page is too.
    const lang = resolved.offer.lang;
    const base = `/${resolved.agency.slug}/offer/${encodeURIComponent(req.params.token)}`;
    return { resolved, lang, base };
  }

  const visitOf = (req) => ({ userAgent: req.get("user-agent"), viewerAgencyId: req.session?.agency?.id || null, ip: req.ip });

  function render(req, res, { resolved, lang, base }, interest = {}, status = null) {
    const team = req.session?.agency?.id === resolved.row.agency_id;
    const hidden = resolved.revoked || resolved.unavailable;
    const form = !team && !hidden && resolved.contact
      ? {
          action: `${base}#interest`,
          words: { title: L(lang, "احجز معاينة", "Book a showing"), button: L(lang, "احجز معاينة", "Book a showing"), sent: L(lang, "هنكلمك قريب نحدد ميعاد المعاينة.", "We'll call you soon to set a time."), consent: resolved.row.listing_id ? "" : L(lang, "لما تبعت، بتوافق إن الشركة تتواصل معاك بخصوص العرض ده وتحفظ اسمك ورقمك عشان المتابعة.", "By sending, you agree the agency may contact you about this offer and keep your name and number for that.") },
          ...interest
        }
      : null;
    const title = hidden ? V.t(lang).offer : `${V.t(lang).offer}: ${resolved.snapshot.title}`;
    let head = null;
    if (!hidden) {
      const spec = offerOgSpec(resolved, lang);
      const ogTitle = [resolved.snapshot.title, spec.price, spec.brandName].filter(Boolean).join(" · ");
      const offerUrl = Links.paymentOfferUrl(resolved.agency.slug, String(req.params.token));
      const ogImg = Links.offerOgImageUrl(resolved.agency.slug, String(req.params.token), OgCard.ogCardKey(spec));
      // Only the carousel script, as on the unit page.
      head = html`${ogTags({ title: ogTitle, description: spec.specs || V.t(lang).offer, imageUrl: ogImg, url: offerUrl, lang, siteName: spec.brandName })}<script src="${assets.url("carousel.js")}" defer></script>`;
    }
    return send(res, status || (hidden ? 410 : 200), {
      lang,
      title,
      head,
      body: offerBody(resolved, { lang, base, interest: form, team })
    });
  }

  // Branded 1200×630 OG preview card for a payment offer link.
  app.get("/:slug/offer/:token/og.jpg", securityHeaders, async (req, res, next) => {
    if (skip(req)) return next();
    const gate = await RateLimit.hit(pool, `public:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!gate.allowed) return tooMany(res, gate);
    const resolved = await Offers.resolveByToken(pool, req.params.slug, String(req.params.token));
    if (!resolved || resolved.revoked || resolved.unavailable) return notFound(res);
    const spec = offerOgSpec(resolved, resolved.offer.lang);
    try {
      const jpg = await OgCard.renderOgCard(spec);
      return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400", "X-Robots-Tag": "noindex, nofollow, noarchive" }).send(jpg);
    } catch (err) {
      console.warn("Offer OG card render failed:", err.message);
      if (spec.imageUrl) return res.redirect(302, spec.imageUrl);
      return notFound(res);
    }
  });

  app.get("/:slug/offer/:token/schedule.pdf", securityHeaders, Session.loadSession(pool), async (req, res, next) => {
    if (skip(req)) return next();
    const ctx = await load(req, res);
    if (!ctx) return undefined;
    if (ctx.resolved.revoked || ctx.resolved.unavailable) return notFound(res);
    const gate = await RateLimit.hit(pool, `pdf:ip:${req.ip}`, PDF_IP);
    if (!gate.allowed) return tooMany(res, gate);
    let rendered;
    try {
      rendered = await Offers.renderPdf(pool, ctx.resolved.row);
    } catch (err) {
      if (err?.code === "QUEUE_FULL") return res.status(503).set("Retry-After", "5").send("PDF generator is busy, please try again shortly");
      throw err;
    }
    const { filename, pdf } = rendered;
    await Offers.recordPdf(pool, ctx.resolved, visitOf(req)).catch((e) => console.warn("Offer PDF record failed:", e.message));
    return res.set({ "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${filename}"` }).send(pdf);
  });

  app.get("/:slug/offer/:token", securityHeaders, Session.loadSession(pool), async (req, res, next) => {
    if (skip(req)) return next();
    const ctx = await load(req, res);
    if (!ctx) return undefined;
    const sent = req.query.sent === "1";
    if (!sent) await Offers.recordOpen(pool, ctx.resolved, visitOf(req)).catch((e) => console.warn("Offer open record failed:", e.message));
    return render(req, res, ctx, { sent });
  });

  /** A showing request: on the offer's own lead when it has one, else a new lead for the broker who made the offer. */
  async function request(resolved, broker, values, lang) {
    const { row, snapshot } = resolved;
    const what = snapshot.code || snapshot.title;
    let lead = null;
    let target = broker;
    if (row.lead_id) lead = await Offers.leadOf(pool, row);
    const note = [`Client asked for a showing from the payment offer (${what})`, `${values.name} ${values.phone}`, values.message].filter(Boolean).join(": ");
    if (lead) {
      await Leads.addSystemNote(pool, lead, { text: note, code: snapshot.code }).catch((e) => console.warn("Showing note failed:", e.message));
    } else {
      const r = await Leads.captureLead(pool, broker, {
        phones: values.phone,
        name: values.name,
        lang,
        source: "Unit link",
        lawfulBasis: "consent",
        consentNote: `Showing form on the payment offer ${what} (sent under the contact notice)`,
        notes: [`${L(lang, "طلب معاينة من عرض السداد", "Asked for a showing from the payment offer")} ${what}`, values.message].filter(Boolean).join("\n"),
        allowErased: true
      });
      if (r.outcome === "invalid") return { error: "phone" };
      lead = r.lead || r.colleagueLead;
      if (lead && (r.outcome === "colleague" || r.outcome === "merged")) await Leads.addSystemNote(pool, lead, { text: note, code: snapshot.code }).catch((e) => console.warn("Showing note failed:", e.message));
    }
    if (!lead) return {};
    if (lead.assigned_broker_id && lead.assigned_broker_id !== broker.id) target = (await Leads.activeBrokerById(pool, lead.agency_id, lead.assigned_broker_id)) || broker;
    const ref = Card.refLabel(lead.ref);
    const en = target.preferred_lang === "en";
    await Notifications.notifyBroker(pool, target, {
      kind: "hot_client",
      // Cairo day: a second request on the same day for the same offer is one alert.
      dedupeKey: `offer_showing:${lead.id}:${row.id}:${new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date())}`,
      title: en ? `${Card.displayName(lead, "en")} (${ref}) asked for a showing: ${what}` : `${Card.displayName(lead, "ar")} (${ref}) طلب معاينة: ${what}`,
      body: [values.phone, values.message].filter(Boolean).join("\n"),
      url: `/app/leads/${ref}`,
      leadId: lead.id,
      listingId: row.listing_id
    }).catch((e) => console.warn("Showing alert failed:", e.message));
    return {};
  }

  app.post("/:slug/offer/:token", securityHeaders, sameOrigin(), express.urlencoded({ extended: false, limit: "8kb", parameterLimit: 20 }), Session.loadSession(pool), async (req, res, next) => {
    if (skip(req)) return next();
    const ctx = await load(req, res);
    if (!ctx) return undefined;
    const { resolved, lang, base } = ctx;
    if (resolved.revoked || resolved.unavailable) return render(req, res, ctx);
    const body = req.body || {};
    const values = { name: String(body.name || "").trim().slice(0, 60), phone: String(body.phone || "").trim().slice(0, 20), message: String(body.message || "").trim().slice(0, 500) };
    const done = () => res.redirect(303, `${base}?sent=1#interest`);
    const broker = resolved.row.broker?.is_active ? resolved.row.broker : await Leads.firstActiveManager(pool, resolved.row.agency_id);
    if (!broker) return render(req, res, ctx, { error: "no_contact", values }, 503);
    if (body.website) return done();
    if (!values.name) return render(req, res, ctx, { error: "name", values }, 400);
    if (values.phone.replace(/\D/g, "").length < 8) return render(req, res, ctx, { error: "phone", values }, 400);
    const byIp = await RateLimit.hit(pool, `interest:ip:${req.ip}`, INTEREST_IP);
    const byLink = byIp.allowed ? await RateLimit.hit(pool, `interest:link:offer:${resolved.row.id}`, INTEREST_LINK) : byIp;
    if (!byLink.allowed) return render(req, res, ctx, { error: "rate", values }, 429);
    const out = await request(resolved, broker, values, lang);
    if (out.error) return render(req, res, ctx, { error: out.error, values }, 400);
    await Offers.recordShowing(pool, resolved, visitOf(req)).catch((e) => console.warn("Offer showing record failed:", e.message));
    return done();
  });
}

module.exports = { mountPublic };
