// services/smartAttention.js — Deterministic, ranked Smart Attention insights built on top of services/today.js,
// services/targets.js, services/leases.js and services/dashboards.js. No AI calls, no DB writes. The only client detail is the
// name on a late commission, for those who record money.
// Every actionable insight maps 1:1 to a drill-down list with the same count, permissions and scope.
"use strict";

const Today = require("./today");
const Leads = require("./leads");
const Targets = require("./targets");
const Leases = require("./leases");
const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const { owedBy } = require("./commissionView");
const { amountsText } = require("../domain/dealMoney");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DAY = 24 * 3600 * 1000;
const OLD_AFTER_DAYS = 21;
const MIN_MONTH_DAYS_FOR_PACE = 5;
const PACE_GAP_PCT = 15;
const POSITIVE_TARGET_PCT = 80;
const BOTTLENECK_MIN_TOTAL = 4;
const BOTTLENECK_MIN_SHARE = 0.6;
const RESPONSE_MIN_OBS = 10;
const VOUCHED = "coalesce(confirmed_at, updated_at, created_at)";

const pick = (lang, ar, en) => (lang === "en" ? en : ar);

function scopeQuery({ brokerId = null, teamLeadId = null } = {}) {
  if (brokerId) return { broker: brokerId };
  if (teamLeadId) return { team: teamLeadId };
  return {};
}

function toQueryString(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return s ? `?${s}` : "";
}

function plural(lang, n, arOne, arTwo, arFew, arMany, enOne, enMany) {
  if (lang === "en") return `${n} ${n === 1 ? enOne : enMany}`;
  return require("../domain/arabicCount").arCount(n, arOne, arTwo, arFew, arMany);
}

async function countStaleUnits(pool, actor, { brokerId = null, teamLeadId = null, now = new Date() } = {}) {
  const args = [actor.agency_id, new Date(now.getTime() - OLD_AFTER_DAYS * DAY).toISOString()];
  let filter = "";
  if (brokerId) {
    filter = ` AND broker_id = $${args.push(brokerId)}`;
  } else if (teamLeadId) {
    filter = ` AND broker_id IN (SELECT id FROM brokers WHERE agency_id = $1 AND (id = $${args.push(teamLeadId)} OR team_lead_id = $${args.length}))`;
  } else if (!Authz.isManager(actor)) {
    filter = ` AND broker_id = $${args.push(actor.id)}`;
  }
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM listings
      WHERE ${Vis.units("listings")} AND agency_id = $1
        AND inventory_type IS DISTINCT FROM 'developer_model'
        AND ((status = 'active' AND ${VOUCHED} < $2)
          OR (status = 'archived' AND stale_hidden_at IS NOT NULL AND stale_asked_at >= ${VOUCHED}))${filter}`,
    args
  );
  return rows[0]?.n || 0;
}

/** Late commission for a caller without a loaded dashboard; null for someone who does not record money. */
async function lateCommission(pool, actor, ids, now) {
  const out = await require("./commissionView").view(pool, actor, { view: "late", ids, now });
  return out.error ? null : { count: out.counts.late, total: out.summary.late, deals: out.deals };
}

async function resolveScopeIds(pool, actor, { brokerId = null, teamLeadId = null } = {}) {
  if (!Authz.isManager(actor)) return { brokerId: null, teamLeadId: null, teamMemberIds: null };
  let validBroker = null;
  if (brokerId && UUID_RE.test(String(brokerId))) {
    const { rows } = await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND id = $2 AND is_active", [actor.agency_id, brokerId]);
    if (rows[0]) validBroker = rows[0].id;
  }
  let validTeamLead = null;
  let teamMemberIds = null;
  if (!validBroker && teamLeadId && UUID_RE.test(String(teamLeadId))) {
    const { rows } = await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND id = $2 AND lower(role) = 'team_lead'", [actor.agency_id, teamLeadId]);
    if (rows[0]) {
      validTeamLead = rows[0].id;
      const members = await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $2", [actor.agency_id, validTeamLead]);
      teamMemberIds = [validTeamLead, ...members.rows.map((r) => r.id)];
    }
  }
  return { brokerId: validBroker, teamLeadId: validTeamLead, teamMemberIds };
}

async function scopedAttentionCounts(pool, actor, now, { brokerId = null, teamLeadId = null, teamMemberIds = null } = {}) {
  const leadFilter = brokerId ? { brokerId } : teamLeadId ? { teamLeadId } : {};
  const [tabs, quiet] = await Promise.all([
    Leads.countTabs(pool, actor, leadFilter, {
      calls_today: Leads.HOME_CALL_TABS.calls_today,
      overdue_calls: Leads.HOME_CALL_TABS.overdue_calls,
      unassigned: { queue: "unassigned" },
      waiting: { queue: "waiting-over-1h" },
      viewings_today: Leads.HOME_CALL_TABS.viewings_today,
      overdue_viewings: Leads.HOME_CALL_TABS.overdue_viewings,
      uncontacted: { queue: "uncontacted" },
      no_next_step: { noNextStep: true },
      hot: Leads.HOME_CALL_TABS.hot,
      after_viewing: { afterViewing: true }
    }, { now }),
    teamMemberIds
      ? pool.query(
          `SELECT count(*)::int AS n FROM brokers b
            WHERE b.agency_id = $1 AND b.id = ANY($2::uuid[]) AND b.is_active AND b.role = 'broker'
              AND EXISTS (SELECT 1 FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id = b.id AND l.stage NOT IN ${require("../domain/leadStages").CLOSED_SQL})
              AND NOT EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = $1 AND e.broker_id = b.id AND e.undone_at IS NULL
                               AND e.created_at >= $3 AND e.kind = ANY($4::text[]))`,
          [actor.agency_id, teamMemberIds, new Date(now.getTime() - 48 * 3600 * 1000).toISOString(), require("../domain/discipline").UPDATE_EVENT_KINDS]
        ).then((r) => r.rows[0]?.n || 0)
      : Promise.resolve(0)
  ]);
  return { ...tabs, quiet_brokers: quiet };
}

async function findBrokerBottleneck(pool, actor, { teamMemberIds = null } = {}) {
  const args = [actor.agency_id];
  const scope = teamMemberIds ? ` AND l.assigned_broker_id = ANY($${args.push(teamMemberIds)}::uuid[])` : "";
  const { rows } = await pool.query(
    `SELECT l.assigned_broker_id AS broker_id, b.name, count(*)::int AS n
       FROM leads l JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id IS NOT NULL
        AND l.stage NOT IN ${require("../domain/leadStages").CLOSED_SQL}
        AND l.follow_up_status IS DISTINCT FROM 'open'${scope}
      GROUP BY 1, 2 ORDER BY 3 DESC, 2`,
    args
  );
  const total = rows.reduce((s, r) => s + r.n, 0);
  const top = rows[0];
  if (!top || total < BOTTLENECK_MIN_TOTAL || top.n < 3 || (top.n / total) < BOTTLENECK_MIN_SHARE) return null;
  return { brokerId: top.broker_id, name: top.name, count: top.n, total, sharePct: Math.round((top.n / total) * 100) };
}

async function countStaleMatchedUnits(pool, actor, { brokerId = null, teamMemberIds = null, now = new Date() } = {}) {
  const args = [actor.agency_id, new Date(now.getTime() - OLD_AFTER_DAYS * DAY).toISOString()];
  let filter = "";
  if (brokerId) filter = ` AND u.broker_id = $${args.push(brokerId)}`;
  else if (teamMemberIds) filter = ` AND u.broker_id = ANY($${args.push(teamMemberIds)}::uuid[])`;
  else if (!Authz.isManager(actor)) filter = ` AND u.broker_id = $${args.push(actor.id)}`;
  const { rows } = await pool.query(
    `SELECT count(DISTINCT u.id)::int AS n
       FROM listings u
       JOIN lead_matches m ON m.listing_id = u.id AND m.agency_id = u.agency_id
       JOIN leads l ON l.id = m.lead_id AND l.agency_id = u.agency_id AND l.stage NOT IN ${require("../domain/leadStages").CLOSED_SQL}
      WHERE ${Vis.units("u")} AND ${Vis.leads("l")} AND u.agency_id = $1
        AND u.inventory_type IS DISTINCT FROM 'developer_model'
        AND ((u.status = 'active' AND coalesce(u.confirmed_at, u.updated_at, u.created_at) < $2)
          OR (u.status = 'archived' AND u.stale_hidden_at IS NOT NULL AND u.stale_asked_at >= coalesce(u.confirmed_at, u.updated_at, u.created_at)))${filter}`,
    args
  ).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0]?.n || 0;
}

async function responseTimeTrend(pool, actor, { brokerId = null, teamMemberIds = null, now = new Date() } = {}) {
  const curStart = new Date(now.getTime() - 14 * DAY).toISOString();
  const prevStart = new Date(now.getTime() - 28 * DAY).toISOString();
  const args = [actor.agency_id, prevStart, curStart, now.toISOString()];
  let scope = "";
  if (brokerId) scope = ` AND l.assigned_broker_id = $${args.push(brokerId)}`;
  else if (teamMemberIds) scope = ` AND l.assigned_broker_id = ANY($${args.push(teamMemberIds)}::uuid[])`;
  else if (!Authz.isManager(actor)) scope = ` AND l.assigned_broker_id = $${args.push(actor.id)}`;
  const { rows } = await pool.query(
    `SELECT l.created_at >= $3::timestamptz AS current,
            count(*)::int AS n,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (coalesce(fc.at, l.last_contact_at) - l.created_at)) / 60) AS med
       FROM leads l
       LEFT JOIN LATERAL (SELECT min(e.created_at) AS at FROM lead_events e
                           WHERE e.lead_id = l.id AND e.agency_id = l.agency_id AND e.kind = 'contacted' AND e.undone_at IS NULL) fc ON true
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.created_at >= $2::timestamptz AND l.created_at < $4::timestamptz
        AND coalesce(fc.at, l.last_contact_at) >= l.created_at${scope}
      GROUP BY 1`,
    args
  );
  const cur = rows.find((r) => r.current);
  const prev = rows.find((r) => !r.current);
  if (!cur || !prev || cur.n < RESPONSE_MIN_OBS || prev.n < RESPONSE_MIN_OBS) return null;
  const curMin = Math.round(Number(cur.med));
  const prevMin = Math.round(Number(prev.med));
  if (curMin >= prevMin * 1.5 && curMin - prevMin >= 15) return { kind: "slower", curMin, prevMin, obs: cur.n };
  if (prevMin >= curMin * 1.3 && prevMin - curMin >= 10) return { kind: "faster", curMin, prevMin, obs: cur.n };
  return null;
}

/**
 * Computes ranked Smart Attention insights for `actor`.
 * `dashboard` (optional): reuse an already-fetched `Dash.agencyDashboard()` result to avoid duplicate queries.
 */
async function build(pool, actor, { scope = null, brokerId = null, teamLeadId = null, now = new Date(), dashboard = null, lang = null } = {}) {
  const userLang = lang || (actor?.preferred_lang === "en" ? "en" : "ar");
  const mode = actor?.workspace?.mode || "agency";
  const solo = mode === "solo";
  const checked = solo
    ? { brokerId: null, teamLeadId: null, teamMemberIds: null }
    : await resolveScopeIds(pool, actor, { brokerId, teamLeadId });
  const effectiveBrokerId = checked.brokerId;
  const effectiveTeamLeadId = checked.teamLeadId;
  const resolvedScope = solo ? "me" : (effectiveBrokerId ? "me" : effectiveTeamLeadId ? "team" : scope || (Authz.isManager(actor) ? "agency" : Authz.isTeamLead(actor) ? "team" : "me"));
  const sq = scopeQuery({ brokerId: effectiveBrokerId, teamLeadId: effectiveTeamLeadId });
  const isAgencyScope = !solo && !effectiveBrokerId && !effectiveTeamLeadId && Authz.isManager(actor);

  const lateIds = effectiveBrokerId ? [effectiveBrokerId] : checked.teamMemberIds;
  const [late, counts, staleUnits, staleMatched, bottleneck, respTrend, targetSummary, upcomingLeases] = await Promise.all([
    dashboard?.commission ? { count: dashboard.commission.counts.late, total: dashboard.commission.summary.late, deals: dashboard.commission.late } : lateCommission(pool, actor, lateIds, now),
    effectiveBrokerId || effectiveTeamLeadId
      ? scopedAttentionCounts(pool, actor, now, checked)
      : Today.attentionCounts(pool, actor, now, resolvedScope),
    dashboard?.units?.stale !== undefined ? Promise.resolve(dashboard.units.stale) : countStaleUnits(pool, actor, { brokerId: effectiveBrokerId, teamLeadId: effectiveTeamLeadId, now }),
    countStaleMatchedUnits(pool, actor, { brokerId: effectiveBrokerId, teamMemberIds: checked.teamMemberIds, now }),
    !solo && !effectiveBrokerId && (isAgencyScope || effectiveTeamLeadId)
      ? findBrokerBottleneck(pool, actor, { teamMemberIds: checked.teamMemberIds })
      : Promise.resolve(null),
    responseTimeTrend(pool, actor, { brokerId: effectiveBrokerId, teamMemberIds: checked.teamMemberIds, now }),
    // A filtered view has no target of its own: never show the viewer's beside someone else's numbers.
    effectiveBrokerId || effectiveTeamLeadId ? null : Targets.summary(pool, actor, { now, group: isAgencyScope }).catch(() => null),
    Leases.upcoming(pool, actor, { brokerId: effectiveBrokerId, teamLeadId: effectiveTeamLeadId, now }).catch(() => [])
  ]);
  const items = [];
  const push = ({ id, category, severity, priority, count = null, title, detail, actionLabel, href = null, screen = null, params = {} }) => {
    items.push({ id, category, severity, priority, count, title, detail, actionLabel, action: { href, screen, params } });
  };

  // --- Money: commission past its due date, longest first ---
  if (late?.count > 0) {
    const named = late.deals.slice(0, 2).map((d) => pick(userLang, `${owedBy(d, false)} ${amountsText(d.total)}، متأخرة ${d.daysLate} يوم`, `${owedBy(d, true)} ${amountsText(d.total)}, ${d.daysLate} ${d.daysLate === 1 ? "day" : "days"} late`));
    const lateParams = { kind: "money", view: "late", period: "all", ...sq };
    push({
      id: "late_commission",
      category: "money",
      severity: "critical",
      priority: 98 + Math.min(20, late.count),
      count: late.count,
      title: `${plural(userLang, late.count, "صفقة عمولتها متأخرة", "صفقتين عمولتهم متأخرة", "صفقات عمولتها متأخرة", "صفقة عمولتها متأخرة", "deal with late commission", "deals with late commission")} · ${amountsText(late.total)}`,
      detail: `${named.join(" · ")}${late.count > named.length ? pick(userLang, ` · و${late.count - named.length} كمان`, ` · and ${late.count - named.length} more`) : ""}.`,
      actionLabel: pick(userLang, "حصّل العمولة", "Collect commission"),
      href: `/app/commissions${toQueryString(lateParams)}`,
      screen: "Commissions",
      params: lateParams
    });
  }

  // --- Critical: immediate customer risk ---
  if (counts.overdue_viewings > 0) {
    push({
      id: "overdue_viewings",
      category: "risk",
      severity: "critical",
      priority: 100 + Math.min(20, counts.overdue_viewings),
      count: counts.overdue_viewings,
      title: plural(userLang, counts.overdue_viewings, "معاينة متأخرة ومحتاجة تحديث", "معاينتين متأخرين ومحتاجين تحديث", "معاينات متأخرة ومحتاجة تحديث", "معاينة متأخرة ومحتاجة تحديث", "overdue viewing needs an update", "overdue viewings need updates"),
      detail: pick(userLang, "ميعاد المعاينة عدى من غير تسجيل نتيجة أو خطوة جاية.", "Scheduled viewing time passed without a logged outcome or next step."),
      actionLabel: pick(userLang, "راجع المعاينات", "Review viewings"),
      href: `/app/leads${toQueryString({ tab: "overdue_viewings", ...sq })}`,
      screen: "LeadsList",
      params: { tab: "overdue_viewings", ...sq }
    });
  }

  if (!solo && counts.waiting > 0) {
    push({
      id: "waiting_over_1h",
      category: "risk",
      severity: "critical",
      priority: 95 + Math.min(20, counts.waiting),
      count: counts.waiting,
      title: plural(userLang, counts.waiting, "ليد مستني أول رد من أكتر من ساعة", "ليدين مستنيين أول رد من أكتر من ساعة", "ليدز مستنية أول رد من أكتر من ساعة", "ليد مستني أول رد من أكتر من ساعة", "lead waiting over 1h for first contact", "leads waiting over 1h for first contact"),
      detail: pick(userLang, "سرعة الرد بتفرق جداً في تحويل الليد لمعاينة وصفقة.", "Response speed directly impacts conversion to viewings and deals."),
      actionLabel: pick(userLang, "تابع أو وزّع", "Follow up or assign"),
      href: `/app/leads${toQueryString({ queue: "waiting-over-1h", ...sq })}`,
      screen: "LeadsList",
      params: { queue: "waiting-over-1h", ...sq }
    });
  }

  if (counts.after_viewing > 0) {
    push({
      id: "after_viewing",
      category: "risk",
      severity: "critical",
      priority: 90 + Math.min(15, counts.after_viewing),
      count: counts.after_viewing,
      title: plural(userLang, counts.after_viewing, "ليد بعد المعاينة من غير متابعة", "ليدين بعد المعاينة من غير متابعة", "ليدز بعد المعاينة من غير متابعة", "ليد بعد المعاينة من غير متابعة", "client has no follow-up after viewing", "clients have no follow-up after viewing"),
      detail: pick(userLang, "الليد شاف الوحدة ولسه متحددتش ليه خطوة جاية.", "These clients completed a viewing with no next step scheduled."),
      actionLabel: pick(userLang, "تابع الليدز", "Follow up"),
      href: `/app/leads${toQueryString({ tab: "after_viewing", ...sq })}`,
      screen: "LeadsList",
      params: { tab: "after_viewing", ...sq }
    });
  }

  if (counts.overdue_calls > 0) {
    push({
      id: "overdue_calls",
      category: "risk",
      severity: "critical",
      priority: 85 + Math.min(15, counts.overdue_calls),
      count: counts.overdue_calls,
      title: plural(userLang, counts.overdue_calls, "مكالمة متأخرة مع ليد نشط", "مكالمتين متأخرين مع ليدز نشطين", "مكالمات متأخرة مع ليدز نشطين", "مكالمة متأخرة مع ليد نشط", "overdue call with an active client", "overdue calls with active clients"),
      detail: pick(userLang, "عدى ميعاد المتابعة المحدد وممكن الليد يبرد أو يشتري من غيرك.", "Scheduled call time passed, risking lost momentum with active buyers."),
      actionLabel: pick(userLang, "راجع المكالمات", "Review calls"),
      href: `/app/leads${toQueryString({ tab: "overdue_calls", ...sq })}`,
      screen: "LeadsList",
      params: { tab: "overdue_calls", ...sq }
    });
  }

  // --- Warning: discipline, coverage, inventory, target pace ---
  if (!solo && !effectiveBrokerId && isAgencyScope && counts.unassigned > 0) {
    push({
      id: "unassigned",
      category: "team",
      severity: "warning",
      priority: 80 + Math.min(10, counts.unassigned),
      count: counts.unassigned,
      title: plural(userLang, counts.unassigned, "ليد من غير بروكر", "ليدين من غير بروكر", "ليدز من غير بروكر", "ليد من غير بروكر", "unassigned lead", "unassigned leads"),
      detail: pick(userLang, "ليدز وصلت ولسه محدش مستلمها أو بيتواصل معاها.", "Incoming leads have no owner assigned yet."),
      actionLabel: pick(userLang, "وزّع الليدز", "Assign leads"),
      href: "/app/leads?queue=unassigned",
      screen: "LeadsList",
      params: { queue: "unassigned" }
    });
  }

  if (!solo && !effectiveBrokerId && counts.quiet_brokers > 0) {
    push({
      id: "quiet_brokers",
      category: "team",
      severity: "warning",
      priority: 75 + Math.min(10, counts.quiet_brokers),
      count: counts.quiet_brokers,
      title: plural(userLang, counts.quiet_brokers, "بروكر من غير تحديث من 48 ساعة", "بروكرين من غير تحديث من 48 ساعة", "بروكرز من غير تحديث من 48 ساعة", "بروكر من غير تحديث من 48 ساعة", "broker with no updates in 48h", "brokers with no updates in 48h"),
      detail: pick(userLang, "عندهم ليدز مفتوحة ومفيش أي متابعة أو ملاحظة متسجلة آخر يومين.", "Holding active leads with zero logged updates over the past 48 hours."),
      actionLabel: pick(userLang, "راجع الفريق", "Review team"),
      href: `/app/dashboard${toQueryString({ ...sq })}#leaderboard`,
      screen: "Dashboard",
      params: { tab: "team", ...(effectiveTeamLeadId ? { scope: `team:${effectiveTeamLeadId}` } : {}) }
    });
  }

  if (counts.no_next_step > 0) {
    push({
      id: "no_next_step",
      category: "risk",
      severity: "warning",
      priority: 70 + Math.min(10, counts.no_next_step),
      count: counts.no_next_step,
      title: plural(userLang, counts.no_next_step, "ليد من غير خطوة جاية", "ليدين من غير خطوة جاية", "ليدز من غير خطوة جاية", "ليد من غير خطوة جاية", "client with no next step", "clients with no next step"),
      detail: pick(userLang, "ليدز مفتوحين ومفيش ليهم ميعاد متابعة جاي — ممكن يتنسوا.", "Open clients without a scheduled follow-up are easy to forget."),
      actionLabel: pick(userLang, "حدد الخطوة الجاية", "Set next steps"),
      href: `/app/leads${toQueryString({ tab: "no_next_step", ...sq })}`,
      screen: "LeadsList",
      params: { tab: "no_next_step", ...sq }
    });
  }

  if (staleUnits > 0) {
    const matchNote = staleMatched > 0
      ? pick(userLang, ` (${staleMatched} منها بتطابق طلبات ليدز شغالين).`, ` (${staleMatched} match active client requests).`)
      : "";
    push({
      id: "stale_units",
      category: "inventory",
      severity: "warning",
      priority: 60 + Math.min(10, staleUnits) + (staleMatched > 0 ? 5 : 0),
      count: staleUnits,
      title: plural(userLang, staleUnits, "وحدة محتاجة تأكيد توفر", "وحدتين محتاجين تأكيد توفر", "وحدات محتاجة تأكيد توفر", "وحدة محتاجة تأكيد توفر", "unit needs availability confirmation", "units need availability confirmation"),
      detail: pick(userLang, "عدى أكتر من 21 يوم من آخر تأكيد للوحدة أو السعر", "Over 21 days since last confirmation of availability or price") + (matchNote || "."),
      actionLabel: pick(userLang, "أكد الوحدات", "Confirm units"),
      href: `/app/units${toQueryString({ dashboard: "review", ...sq })}`,
      screen: "UnitsList",
      // `old` is what installed apps read.
      params: { dashboard: "review", ...sq, old: true }
    });
  }

  if (bottleneck) {
    push({
      id: "broker_bottleneck",
      category: "team",
      severity: "warning",
      priority: 78,
      count: bottleneck.count,
      title: pick(
        userLang,
        `${bottleneck.name} عنده ${bottleneck.count} من أصل ${bottleneck.total} ليد من غير خطوة جاية`,
        `${bottleneck.name} holds ${bottleneck.count} of ${bottleneck.total} leads with no next step`
      ),
      detail: pick(
        userLang,
        `${bottleneck.sharePct}% من الليدز اللي من غير متابعة متركزين عند شخص واحد.`,
        `${bottleneck.sharePct}% of leads missing a next step are concentrated with one broker.`
      ),
      actionLabel: pick(userLang, "راجع ليدز البروكر", "Review broker's leads"),
      href: `/app/leads${toQueryString({ tab: "no_next_step", broker: bottleneck.brokerId })}`,
      screen: "LeadsList",
      params: { tab: "no_next_step", broker: bottleneck.brokerId }
    });
  }

  if (respTrend) {
    push({
      id: respTrend.kind === "slower" ? "response_slower" : "response_faster",
      category: respTrend.kind === "slower" ? "team" : "positive",
      severity: respTrend.kind === "slower" ? "warning" : "positive",
      priority: respTrend.kind === "slower" ? 72 : 28,
      count: null,
      title: pick(
        userLang,
        respTrend.kind === "slower"
          ? `وقت الرد زاد من ${respTrend.prevMin} لـ ${respTrend.curMin} دقيقة`
          : `وقت الرد اتحسن من ${respTrend.prevMin} لـ ${respTrend.curMin} دقيقة`,
        respTrend.kind === "slower"
          ? `Response time slowed from ${respTrend.prevMin} to ${respTrend.curMin} min`
          : `Response time improved from ${respTrend.prevMin} to ${respTrend.curMin} min`
      ),
      detail: pick(
        userLang,
        `مقارنة آخر 14 يوم باللي قبلهم (على أساس ${respTrend.obs}+ ليد).`,
        `Comparing the last 14 days to the prior 14 days (${respTrend.obs}+ contacted leads).`
      ),
      actionLabel: solo ? null : pick(userLang, "راجع الأداء", "Review performance"),
      // A solo broker has no leaderboard to open: the insight stays as plain text.
      ...(solo ? {} : {
        href: `/app/dashboard${toQueryString({ days: 30, ...sq })}#leaderboard`,
        screen: "Dashboard",
        params: { tab: "team", ...(effectiveTeamLeadId ? { scope: `team:${effectiveTeamLeadId}` } : {}) }
      })
    });
  }

  // --- Money / Target pace (requires configured target + >= 5 days elapsed for shortfall warning) ---
  if (targetSummary && (targetSummary.target_commission || targetSummary.target_deals)) {
    const month = Targets.monthOf(now);
    const pct = targetSummary.target_commission
      ? Targets.pct(targetSummary.commission, targetSummary.target_commission)
      : Targets.pct(targetSummary.deals, targetSummary.target_deals);
    const elapsedPct = Math.round((month.dayOf / Math.max(1, month.days)) * 100);
    // The counted-deals list needs its period, or it answers with an error.
    const range = { from: month.start.toISOString(), to: now.toISOString() };
    if (pct !== null && pct >= POSITIVE_TARGET_PCT) {
      push({
        id: "target_ahead",
        category: "positive",
        severity: "positive",
        priority: 30,
        count: null,
        title: pick(userLang, `وصلت لـ ${pct}% من تارجت الشهر`, `Reached ${pct}% of monthly target`),
        detail: pick(userLang, `عدّى ${elapsedPct}% من الشهر وباقي ${targetSummary.daysLeft} يوم.`, `${elapsedPct}% of the month elapsed with ${targetSummary.daysLeft} days left.`),
        actionLabel: pick(userLang, "عرض التقدم", "View progress"),
        href: `/app/deals${toQueryString({ counted: 1, ...range })}`,
        screen: "Deals",
        params: { closedOnly: true, ...range }
      });
    } else if (pct !== null && month.dayOf >= MIN_MONTH_DAYS_FOR_PACE && pct < elapsedPct - PACE_GAP_PCT) {
      push({
        id: "target_behind",
        category: "money",
        severity: "warning",
        priority: 65,
        count: null,
        title: pick(userLang, `محقق ${pct}% من التارجت وعدّى ${elapsedPct}% من الشهر`, `${pct}% of target achieved with ${elapsedPct}% of month gone`),
        detail: pick(userLang, `الأداء متأخر عن وتيرة الشهر وباقي ${targetSummary.daysLeft} يوم.`, `Currently behind expected monthly pace with ${targetSummary.daysLeft} days left.`),
        actionLabel: pick(userLang, "راجع الصفقات", "Review deals"),
        href: `/app/deals${toQueryString({ counted: 1, ...range })}`,
        screen: "Deals",
        params: { closedOnly: true, ...range }
      });
    }
  }

  // --- Opportunity ---
  if (counts.hot > 0) {
    push({
      id: "hot_clients",
      category: "opportunity",
      severity: "opportunity",
      priority: 55 + Math.min(5, counts.hot),
      count: counts.hot,
      title: plural(userLang, counts.hot, "ليد مهتم جداً وقريب يقفل", "ليدين مهتمين جداً وقريبين يقفلوا", "ليدز مهتمين جداً وقريبين يقفلوا", "ليد مهتم جداً وقريب يقفل", "hot client ready to advance", "hot clients ready to advance"),
      detail: pick(userLang, "ليدز في مراحل اهتمام عالية يستاهلوا أولوية النهارده.", "High-intent clients worth prioritizing today."),
      actionLabel: pick(userLang, "افتح الليدز", "Open clients"),
      href: `/app/leads${toQueryString({ tab: "hot", ...sq })}`,
      screen: "LeadsList",
      params: { tab: "hot", ...sq }
    });
  }

  if (upcomingLeases?.length > 0) {
    push({
      id: "leases_ending",
      category: "opportunity",
      severity: "opportunity",
      priority: 45,
      count: upcomingLeases.length,
      title: plural(userLang, upcomingLeases.length, "عقد إيجار بيخلص خلال 90 يوم", "عقدين إيجار بيخلصوا خلال 90 يوم", "عقود إيجار بتخلص خلال 90 يوم", "عقد إيجار بيخلص خلال 90 يوم", "lease ending in the next 90 days", "leases ending in the next 90 days"),
      detail: pick(userLang, "فرصة تجديد مع المستأجر أو إعادة تسويق الوحدة مع المالك.", "Renewal or re-listing opportunity with current owners and tenants."),
      actionLabel: pick(userLang, "راجع العقود", "Review leases"),
      href: `/app/dashboard${toQueryString(sq)}#lease-ends`,
      screen: "Leases",
      params: { soon: true, ...sq }
    });
  }

  items.sort((a, b) => b.priority - a.priority);
  const allClear = items.every((i) => i.severity === "positive");
  return {
    scope: resolvedScope,
    allClear,
    total: items.length,
    top: items.slice(0, 3),
    items
  };
}

module.exports = { build, countStaleUnits, MIN_MONTH_DAYS_FOR_PACE, PACE_GAP_PCT, POSITIVE_TARGET_PCT, BOTTLENECK_MIN_TOTAL, BOTTLENECK_MIN_SHARE, RESPONSE_MIN_OBS };
