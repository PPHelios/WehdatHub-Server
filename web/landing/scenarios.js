"use strict";

const { html, raw } = require("../html");

// Each row pairs the example with the app screen that supports the workflow.
const examples = [
  ["clients", ["عملاء بيدوّروا في زايد", "Clients looking in Zayed"], ["اسأل", "Ask"],
    ["مين من عملائي بيدوّر على شقة ٣ نوم في زايد؟", "Which of my clients want a three-bedroom flat in Zayed?"],
    ["ندى سامي، ٣ نوم في زايد، لحد ٦ مليون جنيه", "Nada Samy, three bedrooms in Zayed, up to EGP 6M"],
    ["راجع طلب العميل قبل ما تبعتله أي وحدة.", "Check the saved request before sending a listing."]],
  ["project", ["نظام سداد مشروع", "Project payment plan"], ["اسأل", "Ask"],
    ["نظام السداد المسجّل لمشروع وادي النخيل إيه؟", "What payment plan is on file for Palm Valley?"],
    ["مقدم ١٠٪ وتقسيط على ٦ سنين", "10% down, installments over six years"],
    ["الإجابة من بيانات المشروع اللي شركتك دخلتها. لو المعلومة مش متسجّلة، المساعد هيقولك.", "This answer uses the project records your agency entered. If the terms are missing, the assistant says so."]],
  ["today", ["أولويات النهارده", "Today's priorities"], ["اسأل", "Ask"],
    ["وراي إيه النهارده؟", "What's due today?"],
    ["٣ متابعات متأخرة ومعاينتين، أول واحدة الساعة ١١ الصبح", "3 overdue follow-ups and 2 viewings, starting at 11 am"],
    ["شوف المتابعات والمعاينات المسجّلة عندك.", "See the follow-ups and viewings on your schedule."]],
  ["viewing", ["الخطوة بعد المعاينة", "After a viewing"], ["ملف العميل", "Client record"],
    ["مريم عجبها تقسيم الشقة وعايزة تتفاوض على السعر.", "Mariam liked the layout and wants to negotiate the price."],
    ["سجّل نتيجة المعاينة وحدّد متابعة يوم ١١ مايو", "Record the viewing outcome and set a follow-up for 11 May"],
    ["كلّم المالك في السعر قبل ما ترد على مريم.", "Check the price with the owner before calling Mariam back."]],
  ["team", ["الشغل واقف فين؟", "Where is the team stuck?"], ["لوحة الفريق", "Team dashboard"],
    ["عايز تعرف مين محتاج مساعدة في متابعة العملاء.", "You want to see who needs help following up with clients."],
    ["٤ من ٦ ليدز من غير خطوة جاية عند كريم", "Karim has 4 of the 6 leads with no next step"],
    ["راجع عملاء كريم واتفق معاه على ميعاد للمتابعة مع كل واحد.", "Review Karim’s leads and agree on the next call for each client."]],
  ["target", ["وصلنا لفين في التارجت؟", "Are we on pace?"], ["التارجت", "Targets"],
    ["نص الشهر عدى. وصلنا لفين من تارجت الصفقات؟", "It's halfway through the month. How close are we to our deals target?"],
    ["صفقتين من ٨، يعني ٢٥٪ من التارجت", "2 of 8 deals, 25% of target"],
    ["عدّى ٥٠٪ من الشهر. راجع الصفقات اللي اتحسبت وفاضلك ٦ عشان توصل للتارجت.", "Half the month has passed. Review the counted deals. You need six more to reach your target."]],
];

const destinations = { clients: "client-search", project: "project-questions", today: "daily-priorities", viewing: "after-viewing", team: "team-bottlenecks", target: "target-pace" };
const label = (tag, [ar, en]) => html`<${raw(tag)} data-en="${en}">${ar}</${raw(tag)}>`;

function scenarios(assets) {
  return String(html`<section id="smart-demos" aria-labelledby="scenario-heading">
    <header class="scenario-heading">
      <p class="eb" data-en="Interactive examples with sample data">أمثلة تفاعلية ببيانات للتجربة</p>
      <h2 class="gx-t" id="scenario-heading" data-en="Ask the AI assistant. See what needs attention.">اسأل المساعد الذكي وشوف إيه محتاج متابعة</h2>
      <p class="st-p" data-en="Pick a situation to see how you’d handle it in Wehdat Hub.">اختار موقف من يوم شغلك وشوف هتتصرف فيه إزاي على وحدات هب.</p>
    </header>
    <div class="scenario-layout">
      <div class="scenario-options" role="group" aria-labelledby="scenario-heading">
        ${examples.map(([id, title], index) => html`<button type="button" aria-pressed="${index === 0 ? "true" : "false"}" aria-controls="scenario-${id}">${label("span", title)}</button>`)}
      </div>
      <div class="scenario-results" aria-live="polite">
        ${examples.map(([id, , screen, prompt, result, detail], index) => html`<article id="scenario-${id}" class="scenario-result"${index ? raw(" hidden") : ""}>
          <header>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/></svg>
            ${label("strong", screen)}
          </header>
          <div class="scenario-body">
            <div class="scenario-text">
              <div class="scenario-prompt">${label("p", prompt)}</div>
              <div class="scenario-answer">${label("h3", result)}${label("p", detail)}</div>
              <a class="scenario-link" href="/features/${destinations[id]}" data-lhref="/features/${destinations[id]}" data-en="See how it works">شوف التفاصيل</a>
            </div>
            <img class="scenario-screen" loading="lazy" width="1200" height="630" alt="" data-screen-ar="${assets.url('landing/guides/' + destinations[id] + '-ar.webp')}" data-screen-en="${assets.url('landing/guides/' + destinations[id] + '-en.webp')}">
          </div>
        </article>`)}
      </div>
    </div>
  </section>`);
}

module.exports = { scenarios };
