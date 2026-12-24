// web/views/agencySettings.js — The agency's settings forms for the one Settings page (web/routes/settings.js): the dollar
// and euro rates, and the unit code letters. They post to the same routes as before
// (/app/usage/fx, /app/usage/agency); `ret` makes those routes come back to Settings.
"use strict";

const { html } = require("../html");
const Kit = require("./kit");

const { DEFAULT_RATE } = require("../../domain/fx");
const { L } = require("../../lib/copy");
const back = (ret) => (ret ? html`<input type="hidden" name="return" value="${ret}">` : "");

/** The dollar and euro rates: { lang, rates: { USD, EUR }, bad, ret, id }. */
function fxForm({ lang, rates = {}, bad = false, ret = null, id = null }) {
  return html`<form method="post" action="/app/usage/fx" class="ui-card stack" data-fx-rates data-savebar data-savebar-text="${L(lang, "في تغييرات لسه ما اتحفظتش", "Unsaved changes")}" data-savebar-save="${L(lang, "حفظ", "Save")}" data-savebar-discard="${L(lang, "تراجع", "Discard")}" data-savebar-leave="${L(lang, "في تغييرات ما اتحفظتش. تسيب الصفحة وتضيعها؟", "You have unsaved changes. Leave and lose them?")}" data-savebar-name="${L(lang, "سعر العملات", "Currency rates")}"${id ? html` id="${id}"` : ""}>${back(ret)}
  <h2>${L(lang, "أسعار العملات", "Currency rates")}</h2>
  ${bad ? html`<p class="bad" role="alert">${L(lang, "راجع رمز العملة وسعرها بالجنيه.", "Check the currency code and its rate in EGP.")}</p>` : ""}
  <p><strong>${L(lang, `السعر الافتراضي: الدولار أو اليورو بـ ${DEFAULT_RATE} جنيه.`, `Default rate: 1 USD or EUR = ${DEFAULT_RATE} EGP.`)}</strong> ${L(lang, "تقدر تغير السعر هنا.", "You can change the rate here.")}</p>
  <div class="ui-fields">
  <label>${L(lang, "الدولار (ج.م لكل دولار)", "USD (EGP per dollar)")} <input name="USD" inputmode="decimal" dir="ltr" placeholder="${DEFAULT_RATE}" value="${rates.USD ?? ""}" size="8"></label>
  <label>${L(lang, "اليورو (ج.م لكل يورو)", "EUR (EGP per euro)")} <input name="EUR" inputmode="decimal" dir="ltr" placeholder="${DEFAULT_RATE}" value="${rates.EUR ?? ""}" size="8"></label>
  </div>
  <details><summary>${L(lang, "اضبط سعر عملة تانية للعمولات", "Set another reference rate for commissions")}</summary>
    <label>${L(lang, "رمز العملة", "Currency code")} <input name="referenceCurrency" maxlength="3" placeholder="SAR" dir="ltr"></label>
    <label>${L(lang, "جنيه لكل دولار أو يورو", "EGP for 1 USD or EUR")} <input name="referenceRate" inputmode="decimal" dir="ltr"></label>
  </details>
  <div>${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ السعر", "Save rates") })}</div>
</form>`;
}

/** The unit code letters: { lang, codePrefix, ret, id }. */
function capsForm({ lang, codePrefix = "", ret = null, id = null, bad = false }) {
  return html`<form method="post" action="/app/usage/agency" class="ui-card stack" data-agency-caps data-savebar data-savebar-text="${L(lang, "في تغييرات لسه ما اتحفظتش", "Unsaved changes")}" data-savebar-save="${L(lang, "حفظ", "Save")}" data-savebar-discard="${L(lang, "تراجع", "Discard")}" data-savebar-leave="${L(lang, "في تغييرات ما اتحفظتش. تسيب الصفحة وتضيعها؟", "You have unsaved changes. Leave and lose them?")}" data-savebar-name="${L(lang, "حروف الأكواد", "Code letters")}"${id ? html` id="${id}"` : ""}>${back(ret)}
  <h2>${L(lang, "حروف أكواد الوحدات", "Unit code letters")}</h2>
  ${bad ? Kit.notice({ tone: "bad", text: L(lang, "ماتحفظش: الحروف لازم تكون من 1 لـ 4 حروف إنجليزي بس (زي NH)، من غير مسافات ولا رموز ولا حروف عربي.", "Not saved: use 1 to 4 English letters only (like NH), with no spaces, symbols or Arabic letters."), data: { "code-bad": "" } }) : ""}
  <label>${L(lang, "الحروف (مثال NH ← NH-V12)", "Letters (e.g. NH → NH-V12)")} <input name="code_prefix" maxlength="4" pattern="[A-Za-z]{1,4}" dir="ltr" value="${codePrefix}"${bad ? html` aria-invalid="true"` : ""}></label>
  <p class="muted">${L(lang, "للوحدات اللي بتتضاف من غير كود. الأكواد القديمة مش بتتغير.", "For units added without a code. Existing codes don't change.")}</p>
  <div>${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") })}</div>
</form>`;
}

module.exports = { fxForm, capsForm };
