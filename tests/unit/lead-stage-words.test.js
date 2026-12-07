// tests/unit/lead-stage-words.test.js — every stage word in the shared list is read as a stage move (the app keeps a copy of the same list).
"use strict";

const LeadCommand = require("../../services/leadCommand");
const { words } = require("../fixtures/leadStageWords.json");

test.each(words)("'move X to %s' is a stage move", (word) => {
  expect(LeadCommand.readCommand(`Move Omar Fathy to ${word}`)?.stage).toBeTruthy();
});
