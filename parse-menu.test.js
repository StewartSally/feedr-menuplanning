"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseCsv, findDailyMenu, normalizeDateCell, sectionForItem } = require("../server");

const fixture = fs.readFileSync(path.join(__dirname, "../fixtures/sample-menu.csv"), "utf8");
const rows = parseCsv(fixture);
const menu = findDailyMenu([{ name: "Mei 2026", rows }], "2026-05-19", "Europe/Amsterdam");

assert.equal(normalizeDateCell("5/19/2026"), "2026-05-19");
assert.equal(normalizeDateCell("19-05-2026"), "2026-05-19");
assert.equal(sectionForItem("Dish 1"), "Warme gerechten");
assert.equal(sectionForItem("Sandwich Vegan"), "Sandwiches");

assert.equal(menu.found, true);
assert.equal(menu.date, "2026-05-19");
assert.equal(menu.itemCount, 8);
assert.equal(menu.sections.length, 4);
assert.equal(menu.sections[0].name, "Warme gerechten");
assert.equal(menu.sections[0].items.length, 3);
assert.equal(menu.sections[1].name, "Sandwiches");
assert.equal(menu.sections[1].items.length, 3);

const veganDish = menu.items.find((item) => item.name === "Chili sin carne with rice" && item.type === "Dish 3");
assert.ok(veganDish);
assert.ok(veganDish.diets.includes("VEGAN"));
assert.ok(veganDish.allergens.includes("GLUTEN"));

const missing = findDailyMenu([{ name: "Mei 2026", rows }], "2026-05-21", "Europe/Amsterdam");
assert.equal(missing.found, false);
assert.ok(missing.availableDates.some((entry) => entry.date === "2026-05-19"));

console.log("Parser tests passed");
