// web/views/kit/index.js — The shared web components. Pages build from these; a look change is made once, here.
// Rules: one options object per call, every component takes cls/data (and most take attrs), a new look is a new option,
// icons come from web/icons.js (never emoji), and only ui-* classes from static/ui.css.
"use strict";

const { button, confirmButton, iconButton, fileButton } = require("./button");
const { notice } = require("./notice");
const { pageHeading, card } = require("./heading");
const { field, textInput, select, textarea, checkbox, formActions } = require("./field");
const { pager, emptyState, tag, chip, choice } = require("./lists");
const { errorPage } = require("./errorPage");
const { menu, toggle } = require("./menu");
const { phoneField } = require("../phoneHelp");

module.exports = { button, confirmButton, iconButton, fileButton, notice, pageHeading, card, field, textInput, select, textarea, checkbox, phoneField, formActions, pager, emptyState, tag, chip, choice, errorPage, menu, toggle };
