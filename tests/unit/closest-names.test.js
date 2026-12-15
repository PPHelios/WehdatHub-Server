// "Did you mean" names: Egyptian spellings that the exact matcher misses must still be offered.
"use strict";

const { closestNames, pickBrokers } = require("../../domain/assistantRouter");

const people = ["جوزيف عادل", "جنى أنور", "Youssef Adel", "جاسمين فؤاد", "بيتر رامي", "مي عاطف", "ضحى سيد", "أبو بكر علي", "منى جمال"].map((name, i) => ({ id: `p${i}`, name }));

test.each([
  ["Joseph", "جوزيف عادل"], ["Jana", "جنى أنور"], ["Jasmine", "جاسمين فؤاد"], ["Peter", "بيتر رامي"],
  ["Mai", "مي عاطف"], ["Doha", "ضحى سيد"], ["Abubakr", "أبو بكر علي"], ["mona performing", "منى جمال"]
])("%s offers %s", (asked, name) => {
  expect(closestNames(people, asked).map((p) => p.name)).toContain(name);
});

test("a shared family name is not enough", () => expect(closestNames(people, "Tarek Adel")).toEqual([]));

test("nothing close offers nothing", () => expect(closestNames(people, "Zzyx")).toEqual([]));

test("a tapped person wins over the typed words", () => expect(pickBrokers(people, "Joseph", "p0")).toEqual([people[0]]));
