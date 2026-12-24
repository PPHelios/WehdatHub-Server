// The shared web components (web/views/kit): the markup each option gives, escaping, and old markup kept for done pages.
"use strict";
const K = require("../../web/views/kit");
const UI = require("../../web/views/ui");

const s = (x) => String(x).replace(/<svg[^>]*>.*?<\/svg>/g, "[i]");

describe("kit.button", () => {
  test("form button, link, sizes and variants", () => {
    expect(s(K.button({ label: "Save" }))).toBe('<button type="submit" class="ui-btn">Save</button>');
    expect(s(K.button({ label: "Open", href: "/a?x=1&y=2", variant: "quiet", size: "sm", icon: "plus" }))).toBe('<a class="ui-btn quiet sm" href="/a?x=1&amp;y=2">[i]Open</a>');
    expect(s(K.button({ label: "Go", href: "/a", disabled: true }))).toBe('<a class="ui-btn" aria-disabled="true">Go</a>');
    expect(s(K.button({ label: "Wait", busy: true, type: "button" }))).toBe('<button type="button" class="ui-btn" disabled aria-busy="true">Wait</button>');
  });
  test("escapes text and attribute values", () => {
    expect(s(K.button({ label: "<b>", name: 'a"b', value: "<v>" }))).toBe('<button type="submit" class="ui-btn" name="a&quot;b" value="&lt;v&gt;">&lt;b&gt;</button>');
  });
  test("cls, data and attrs pass through; unsafe attributes are refused", () => {
    expect(s(K.button({ label: "x", cls: "wide", data: { save: true, id: 4 }, attrs: { "hx-post": "/p" } }))).toBe('<button type="submit" class="ui-btn wide" data-save data-id="4" hx-post="/p">x</button>');
    expect(() => K.button({ label: "x", attrs: { onclick: "a()" } })).toThrow();
    expect(() => K.button({ label: "x", attrs: { style: "color:red" } })).toThrow();
    expect(() => K.button({ label: "x", data: { "Bad Name": 1 } })).toThrow();
    expect(() => K.button({ label: "x", variant: "loud" })).toThrow();
  });
  test("confirm only on form buttons; confirmButton is small, quiet and red", () => {
    expect(() => K.button({ label: "x", href: "/a", confirm: "Sure?" })).toThrow();
    expect(() => K.confirmButton({ label: "Delete" })).toThrow();
    expect(s(K.confirmButton({ label: "حذف", confirm: "متأكد؟", name: "id", value: 7 }))).toBe('<button type="submit" class="ui-btn quiet danger sm" name="id" value="7" data-confirm="متأكد؟">حذف</button>');
  });
});

describe("kit.notice", () => {
  test("tones pick the screen-reader role", () => {
    expect(s(K.notice({ tone: "ok", text: "Saved" }))).toBe('<div class="ui-notice ok" role="status">[i]<div class="ui-notice-body"><p>Saved</p></div></div>');
    expect(s(K.notice({ tone: "bad", title: "تعذّر الحفظ", text: "حاول تاني" }))).toContain('role="alert"');
    expect(s(K.notice({ tone: "info", text: "x", live: false }))).not.toContain("role=");
    expect(() => K.notice({ tone: "red", text: "x" })).toThrow();
  });
});

describe("kit.pageHeading and kit.card", () => {
  test("old markup unchanged for pages already on the mint look", () => {
    expect(s(UI.pageHeading({ title: "Units", glyph: "units", actions: "<a>" }))).toBe('<header class="ui-page-heading"><div><h1>[i]Units</h1></div><div class="row wrap">&lt;a&gt;</div></header>');
    expect(s(UI.card({ title: "T", sub: "s", id: "c1", body: "b" }))).toBe('<section class="ui-card" id="c1"><div class="ui-card-head"><h2>T</h2><span class="ui-card-sub">s</span></div>b</section>');
    expect(s(UI.card({ body: "b" }))).toBe('<section class="ui-card">b</section>');
    expect(UI.pageHeading).toBe(K.pageHeading);
    expect(UI.card).toBe(K.card);
  });
  test("back link, meta, actions, tone, collapsible", () => {
    expect(s(K.pageHeading({ title: "Lead", back: { href: "/leads", label: "Leads" }, meta: "New" }))).toBe('<header class="ui-page-heading"><div><a class="ui-back" href="/leads">[i]Leads</a><h1>Lead</h1><div class="ui-page-meta">New</div></div></header>');
    expect(s(K.card({ title: "T", actions: "A", tone: "warn", as: "article", level: 3 }))).toBe('<article class="ui-card is-warn"><div class="ui-card-head"><h3>T</h3><div class="ui-card-actions">A</div></div></article>');
    expect(s(K.card({ title: "T", collapsible: true, open: true, body: "b", data: { x: 1 } }))).toBe('<details class="ui-card is-collapsible" data-x="1" open><summary class="ui-card-head"><h2>T</h2></summary>b</details>');
    expect(() => K.card({ as: "script" })).toThrow();
  });
});

describe("kit fields", () => {
  test("filter-bar form keeps its markup", () => {
    expect(String(UI.field("From", UI.kv([])))).toMatch(/^<label class="ui-field"><span>From<\/span>/);
    expect(UI.field).toBe(K.field);
  });
  test("text, select, textarea, checkbox", () => {
    expect(s(K.textInput({ name: "n", label: "الاسم", required: true, error: "مطلوب", width: "sm" }))).toBe('<label class="ui-field w-sm"><span>الاسم <b class="ui-req" aria-hidden="true">*</b></span><input type="text" value="" name="n" required aria-invalid="true"><small class="field-error is-on" role="alert">مطلوب</small></label>');
    expect(s(K.select({ name: "s", label: "S", options: [[1, "One"], [2, "Two"]], value: "2" }))).toContain('<option value="2" selected>Two</option>');
    expect(s(K.textarea({ name: "t", label: "T", value: "<x>", rows: 2, width: "full" }))).toBe('<label class="ui-field w-full"><span>T</span><textarea rows="2" name="t">&lt;x&gt;</textarea></label>');
    expect(s(K.checkbox({ name: "c", label: "C", checked: true }))).toBe('<label class="ui-check"><input type="checkbox" name="c" value="1" checked><span>C</span></label>');
    expect(() => K.textInput({ name: "p", label: "P", type: "tel" })).toThrow();
    expect(() => K.textInput({ name: "p", label: "P", width: "xl" })).toThrow();
    expect(K.phoneField).toBe(require("../../web/views/phoneHelp").phoneField);
  });
  test("form actions", () => {
    expect(s(K.formActions({ primary: K.button({ label: "Save" }), secondary: [K.button({ label: "Cancel", href: "/", variant: "quiet" })], align: "end" }))).toBe('<div class="ui-form-actions is-end"><button type="submit" class="ui-btn">Save</button><a class="ui-btn quiet" href="/">Cancel</a></div>');
  });
});

describe("kit lists and pages", () => {
  test("pager: nothing for one page, both directions in the middle", () => {
    expect(K.pager({ page: 1, pages: 1, link: String, lang: "en" })).toBe("");
    const p = s(K.pager({ page: 2, pages: 3, link: (n) => `/l?page=${n}`, lang: "ar" }));
    expect(p).toBe('<nav class="ui-pager" data-pager="" aria-label="الصفحات"><a class="ui-btn quiet sm is-prev" href="/l?page=1">[i]السابق</a><span class="ui-muted">2 / 3</span><a class="ui-btn quiet sm is-next" href="/l?page=3">[i]التالي</a></nav>');
    expect(s(K.pager({ page: 3, pages: 3, link: String, lang: "en" }))).not.toContain("is-next");
  });
  test("emptyState: one look, retry optional", () => {
    expect(s(K.emptyState({ lang: "en", text: "No leads", total0: true }))).toBe('<div class="ui-guidance" data-empty><p data-total="0">No leads</p><button type="button" class="ui-btn quiet" data-retry>Try again</button></div>');
    expect(s(K.emptyState({ lang: "ar", text: "x", title: "T", icon: "inbox", retry: false }))).toBe('<div class="ui-guidance" data-empty>[i]<strong>T</strong><p>x</p></div>');
  });
  test("tag and chip", () => {
    expect(s(K.tag({ text: "Hot", tone: "bad" }))).toBe('<span class="ui-pill bad">Hot</span>');
    expect(s(K.chip({ text: "All", href: "/x", current: true, count: 0 }))).toBe('<a class="ui-chip" href="/x" aria-current="page">All <b>0</b></a>');
    expect(s(K.chip({ text: "Rent", pressed: true, name: "f", value: "rent" }))).toBe('<button type="button" class="ui-chip" aria-pressed="true" name="f" value="rent">Rent</button>');
  });
  test("choice, icon button, file button and menu", () => {
    expect(s(K.choice({ name: "kind", value: "buyer", checked: true, text: "Buyer" }))).toBe('<label class="ui-choice"><input type="radio" name="kind" value="buyer" checked><span>Buyer</span></label>');
    expect(() => K.choice({ type: "select", name: "x", value: "y", text: "z" })).toThrow();
    expect(s(K.iconButton({ label: "Remove", glyph: "trash", data: { remove: true } }))).toBe('<button type="button" class="ui-icon-btn" data-remove aria-label="Remove">[i]</button>');
    expect(() => K.iconButton({ glyph: "trash" })).toThrow();
    expect(s(K.fileButton({ label: "Upload", note: "(2)", input: "" }))).toBe('<label class="ui-btn quiet">Upload <span class="muted">(2)</span></label>');
    expect(s(K.menu({ label: "More", items: "" }))).toBe('<details class="ui-menu"><summary class="ui-btn quiet">[i] More</summary><div class="ui-menu-list"></div></details>');
  });
  test("errorPage", () => {
    expect(s(K.errorPage({ code: 404, title: "Not found", text: "Gone", action: "A", reportLink: { href: "/help", label: "Help" } }))).toBe('<section class="ui-error-page" data-error-page="404">[i]<p class="ui-error-code">404</p><h1>Not found</h1><p>Gone</p><div class="ui-form-actions is-center">A<a class="ui-btn quiet" href="/help">Help</a></div></section>');
  });
});
