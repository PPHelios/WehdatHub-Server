// tests/unit/lead-next-action.test.js — Priority rules for deterministic lead next actions.
"use strict";

const NextAction = require("../../domain/leadNextAction");

const now = new Date("2026-12-21T10:00:00.000Z");
const hours = (h) => new Date(now.getTime() + h * 3600 * 1000).toISOString();

describe("leadNextAction.forLead", () => {
  test("closed stages return closure summaries", () => {
    expect(NextAction.forLead({ stage: "won" }, { now })).toMatchObject({ code: "closed", tone: "ok", action: null });
    expect(NextAction.forLead({ stage: "lost", lost_reason: "price" }, { now, lang: "en" })).toMatchObject({ code: "closed", reason: "Reason: price", action: null });
    expect(NextAction.forLead({ stage: "junk" }, { now })).toMatchObject({ code: "closed", action: null });
  });

  test("priority order: overdue > reschedule > viewing outcome > upcoming viewing > scheduled call > first contact > no answer > interested > stage guidance", () => {
    // 1. Overdue follow-up beats everything else.
    expect(NextAction.forLead(
      { stage: "new", follow_up_status: "open", follow_up_kind: "call", next_follow_up_at: hours(-2) },
      { viewing: { status: "reschedule", starts_at: hours(4) }, now }
    ).code).toBe("overdue_follow_up");

    // 2. Client reschedule beats upcoming viewing & first contact.
    expect(NextAction.forLead(
      { stage: "new" },
      { viewing: { status: "reschedule", starts_at: hours(4), client_note: "evening please" }, now }
    )).toMatchObject({ code: "viewing_reschedule", reason: "evening please" });

    // 3. Past open viewing awaits outcome.
    expect(NextAction.forLead(
      { stage: "viewing" },
      { viewing: { status: "confirmed", starts_at: hours(-1) }, now }
    ).code).toBe("viewing_outcome");

    // 4. Upcoming viewing beats scheduled call.
    expect(NextAction.forLead(
      { stage: "viewing", follow_up_status: "open", follow_up_kind: "call", next_follow_up_at: hours(2) },
      { viewing: { status: "confirmed", starts_at: hours(5) }, now }
    ).code).toBe("upcoming_viewing");

    // 5. Upcoming scheduled call.
    expect(NextAction.forLead(
      { stage: "interested", follow_up_status: "open", follow_up_kind: "call", next_follow_up_at: hours(3) },
      { now }
    ).code).toBe("scheduled_follow_up");

    // 6. New lead awaiting first contact.
    expect(NextAction.forLead({ stage: "new", last_contact_at: null }, { now }).code).toBe("first_contact");

    // 7. Unanswered, busy, or call_later awaiting retry.
    expect(NextAction.forLead({ stage: "new", last_contact_at: hours(-3), last_call_outcome: "no_answer" }, { now }).code).toBe("retry_no_answer");
    expect(NextAction.forLead({ stage: "new", last_contact_at: null, last_call_outcome: "busy" }, { now }).code).toBe("retry_no_answer");
    expect(NextAction.forLead({ stage: "contacted", last_contact_at: hours(-3), last_call_outcome: "call_later" }, { now, lang: "en" })).toMatchObject({ code: "retry_no_answer", title: "Call client back as requested" });

    // 8. Interested lead without follow-up.
    expect(NextAction.forLead({ stage: "interested", last_contact_at: hours(-3) }, { now }).code).toBe("interested_follow_up");

    // 9. Stage guidance for other active stages.
    expect(NextAction.forLead({ stage: "negotiation", last_contact_at: hours(-3) }, { now, lang: "en" })).toMatchObject({ code: "stage_guidance", title: "Follow up on offer" });
  });

  test("completed viewing (explicit showingAt: null) does not resurface, while reschedule still does", () => {
    expect(NextAction.forLead(
      { stage: "viewing", last_contact_at: hours(-3) },
      { viewing: { status: "confirmed", starts_at: hours(-2) }, showingAt: null, now }
    ).code).toBe("stage_guidance");

    expect(NextAction.forLead(
      { stage: "viewing", last_contact_at: hours(-3) },
      { viewing: { status: "reschedule", starts_at: hours(4), client_note: "tomorrow" }, showingAt: null, now }
    ).code).toBe("viewing_reschedule");
  });
});
