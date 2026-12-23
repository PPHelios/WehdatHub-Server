// tests/unit/assistant-market.test.js — Resale and Primary stay apart: what each wording and mode picks.
"use strict";

const Router = require("../../domain/assistantRouter");

const ask = (text, mode = "auto", previousContext = null) => Router.classifyAssistantQuery({ text, mode, previousContext });

describe("market picked in Auto", () => {
  test.each([
    ["شقق في زايد", "unit_search", "resale"],
    ["ready apartments in Zayed", "unit_search", "resale"],
    ["ready apartments with installments", "unit_search", "resale"],
    ["secondary apartments in Zayed", "unit_search", "resale"],
    ["شقة ريسيل في مشروع باديا", "unit_search", "resale"],
    ["شقة في مشروع بادية", "unit_search", "resale"],
    ["دور أولي في زايد", "unit_search", "resale"],
    ["مش ريسيل", "primary", "primary"],
    ["شقق off plan", "primary", "primary"],
    ["شقق من المطور", "primary", "primary"],
    ["شقق برايمري", "primary", "primary"],
    ["شقق على الخريطة", "unit_search", "resale"],
    ["مشروع بادية", "unit_search", "resale"],
  ])("%s → %s %s", (text, route, market) => expect(ask(text)).toMatchObject(route === "clarify" ? { route } : { route, market }));

  test.each(["apartments with installments", "شقق تحت الإنشاء", "شقق استلام 2028", "resale and primary apartments"])("%s asks which market", (text) =>
    expect(ask(text)).toMatchObject({ route: "clarify", clarifyKind: "market_choice" }));
});

describe("a mode is a lock", () => {
  test.each([
    ["primary apartments", "resale", "primary"],
    ["resale apartments", "primary", "resale"],
    ["units: resale", "primary", "resale"],
    ["وحدات: برايمري", "resale", "primary"],
  ])("%s in %s offers the other market", (text, mode, market) =>
    expect(ask(text, mode)).toMatchObject({ route: "clarify", clarifyKind: "switch_market", market }));
});

describe("follow-ups stay in their market", () => {
  const before = { job: "find_units", market: "resale", mode: "resale", originalQuery: "apartments under 9 million", maxPrice: 9000000 };

  test("a budget raise keeps the market", () =>
    expect(ask("زود الميزانية 500 الف", "auto", before)).toMatchObject({ route: "unit_search", market: "resale" }));

  test.each(["primary", "reports"])("%s never continues a Resale search", (mode) =>
    expect(ask("increase budget by 1m", mode, before)).not.toMatchObject({ route: "unit_search" }));

  test("a bare new budget asks for the whole search", () =>
    expect(ask("under 5 million", "auto", before)).toMatchObject({ route: "clarify", clarifyKind: "missing_context" }));
});
