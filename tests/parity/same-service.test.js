// tests/parity/same-service.test.js — The website's action and the app's API call for the same thing reach the same
// service function, so the rules can't drift apart (app parity plan, step 3). Add a shared action here when both get it.
"use strict";

const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const src = (file) => fs.readFileSync(path.join(root, file), "utf8");

// [what, the website's file, the API's file, the service call both must make]
const SHARED = [
  ["add a lead", "web/routes/leads.js", "api/leads.js", "Leads.captureLead("],
  ["claim a lead", "web/routes/leads.js", "api/leads.js", "Leads.claimLead("],
  ["assign a lead", "web/routes/leads.js", "api/leads.js", "Leads.assignLead("],
  ["flag a lead for a manager", "web/routes/leads.js", "api/leads.js", "Leads.flagForManager("],
  ["mark contacted", "web/routes/leads.js", "api/leads.js", "Leads.markContacted("],
  ["move the stage", "web/routes/leads.js", "api/leads.js", "Leads.setStage("],
  ["add a note", "web/routes/leads.js", "api/leads.js", "Leads.addNote("],
  ["set a follow-up", "web/routes/leads.js", "api/leads.js", "Leads.setFollowUp("],
  ["finish a follow-up", "web/routes/leads.js", "api/leads.js", "Leads.completeFollowUp("],
  ["postpone a follow-up a day", "web/routes/leads.js", "api/leads.js", "Leads.postponeFollowUp("],
  ["book a showing", "web/routes/leads.js", "api/viewings.js", "Viewings.schedule("],
  ["record a deal", "web/routes/deals.js", "api/deals.js", "Deals.createDeal("],
  ["sign or change a deal", "web/routes/deals.js", "api/deals.js", "Deals.updateDeal("],
  ["paste a portal enquiry", "web/routes/portalEnquiries.js", "api/deals.js", "Enquiries.paste("],
  ["assign a portal enquiry", "web/routes/portalEnquiries.js", "api/deals.js", "Enquiries.assign("],
  ["the owner's portal alerts switch", "web/routes/settings.js", "api/settings.js", "setAlerts("],
  ["the language switch", "web/routes/settings.js", "api/auth.js", "setLanguage("],
  ["the 60-days line in match alerts", "web/routes/settings.js", "api/settings.js", "setQuietLine("],
  ["the notification choices", "web/routes/settings.js", "api/notificationSettings.js", "saveChoices("]
];

test.each(SHARED)("%s: the website and the API both call the same service", (what, web, api, call) => {
  expect(src(web)).toContain(call);
  expect(src(api)).toContain(call);
});
