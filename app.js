const TIME_ZONE = "Europe/Amsterdam";
const state = {
  selectedDate: "",
  followToday: true,
  lastRenderedToday: "",
  refreshTimer: null,
  dailyTimer: null,
};

const elements = {
  statusDot: document.querySelector("#statusDot"),
  statusText: document.querySelector("#statusText"),
  dateInput: document.querySelector("#dateInput"),
  previousDay: document.querySelector("#previousDay"),
  nextDay: document.querySelector("#nextDay"),
  todayButton: document.querySelector("#todayButton"),
  menuDate: document.querySelector("#menuDate"),
  menuMeta: document.querySelector("#menuMeta"),
  clock: document.querySelector("#clock"),
  summaryStrip: document.querySelector("#summaryStrip"),
  messageArea: document.querySelector("#messageArea"),
  menuSections: document.querySelector("#menuSections"),
  summaryTemplate: document.querySelector("#summaryTemplate"),
  sectionTemplate: document.querySelector("#sectionTemplate"),
  itemTemplate: document.querySelector("#itemTemplate"),
};

init();

function init() {
  const params = new URLSearchParams(window.location.search);
  state.selectedDate = params.get("date") || getTodayIso();
  state.followToday = !params.has("date") || params.get("date") === getTodayIso();
  elements.dateInput.value = state.selectedDate;

  elements.previousDay.addEventListener("click", () => moveDay(-1));
  elements.nextDay.addEventListener("click", () => moveDay(1));
  elements.todayButton.addEventListener("click", () => {
    state.followToday = true;
    setSelectedDate(getTodayIso());
  });
  elements.dateInput.addEventListener("change", () => {
    state.followToday = elements.dateInput.value === getTodayIso();
    setSelectedDate(elements.dateInput.value);
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshIfDateChanged();
  });

  updateClock();
  window.setInterval(updateClock, 1000);
  window.setInterval(refreshIfDateChanged, 30000);
  state.refreshTimer = window.setInterval(() => loadMenu(state.selectedDate), 15 * 60 * 1000);
  scheduleLocalMidnightRefresh();
  loadMenu(state.selectedDate);
}

async function loadMenu(date) {
  setStatus("loading", "Laden");
  elements.messageArea.hidden = true;

  try {
    const response = await fetch(`/api/menu?date=${encodeURIComponent(date)}`, {
      cache: "no-store",
    });
    const payload = await response.json();

    if (!response.ok || !payload.ok) {
      throw new Error(payload.error || "Menu kon niet worden geladen.");
    }

    renderMenu(payload);
    setStatus("ready", "Actueel");
  } catch (error) {
    setStatus("error", "Niet geladen");
    renderError(error);
  }
}

function renderMenu(payload) {
  elements.menuDate.textContent = capitalize(payload.displayDate);
  elements.menuMeta.textContent = payload.found
    ? `${payload.itemCount} items · ${payload.sheetName} · opgehaald ${formatTime(payload.fetchedAt)}`
    : `Geen menu gevonden · opgehaald ${formatTime(payload.fetchedAt)}`;

  elements.summaryStrip.replaceChildren();
  elements.menuSections.replaceChildren();

  if (!payload.found) {
    const dates = payload.availableDates || [];
    const nearest = findNearestDate(dates, payload.date);
    elements.messageArea.textContent = nearest
      ? `Voor ${toDutchDate(payload.date)} staat geen menu klaar. Dichtstbijzijnde beschikbare dag: ${toDutchDate(nearest.date)}.`
      : `Voor ${toDutchDate(payload.date)} staat geen menu klaar.`;
    elements.messageArea.hidden = false;
    return;
  }

  for (const section of payload.sections) {
    const summary = elements.summaryTemplate.content.firstElementChild.cloneNode(true);
    summary.querySelector("strong").textContent = section.items.length;
    summary.querySelector("span").textContent = section.name;
    elements.summaryStrip.append(summary);
  }

  for (const section of payload.sections) {
    const sectionNode = elements.sectionTemplate.content.firstElementChild.cloneNode(true);
    sectionNode.querySelector("h3").textContent = section.name;
    sectionNode.querySelector("span").textContent = `${section.items.length} ${section.items.length === 1 ? "item" : "items"}`;
    const grid = sectionNode.querySelector(".item-grid");

    for (const item of section.items) {
      grid.append(renderItem(item));
    }

    elements.menuSections.append(sectionNode);
  }
}

function renderItem(item) {
  const node = elements.itemTemplate.content.firstElementChild.cloneNode(true);
  node.querySelector(".item-type").textContent = item.type;
  node.querySelector("h4").textContent = item.name;
  node.querySelector(".ingredients").textContent = item.ingredients || "Ingredienten nog niet ingevuld";

  const dietTags = node.querySelector(".diet-tags");
  for (const diet of item.diets || []) {
    const tag = document.createElement("span");
    tag.className = `tag ${diet.toLowerCase()}`;
    tag.textContent = labelForDiet(diet);
    dietTags.append(tag);
  }

  const allergens = node.querySelector(".allergens");
  for (const allergen of item.allergens || []) {
    const tag = document.createElement("span");
    tag.className = "allergen";
    tag.textContent = labelForAllergen(allergen);
    allergens.append(tag);
  }

  if (!allergens.children.length) {
    const tag = document.createElement("span");
    tag.className = "allergen";
    tag.textContent = "Geen allergenen gemarkeerd";
    allergens.append(tag);
  }

  return node;
}

function renderError(error) {
  elements.menuMeta.textContent = "Menu kon niet worden geladen";
  elements.summaryStrip.replaceChildren();
  elements.menuSections.replaceChildren();
  elements.messageArea.textContent = error.message;
  elements.messageArea.hidden = false;
}

function setSelectedDate(date) {
  if (!date) return;
  state.selectedDate = date;
  elements.dateInput.value = date;
  updateUrl(date);
  loadMenu(date);
}

function moveDay(delta) {
  const next = new Date(`${state.selectedDate}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + delta);
  state.followToday = false;
  setSelectedDate(next.toISOString().slice(0, 10));
}

function refreshIfDateChanged() {
  const today = getTodayIso();
  if (state.followToday && state.selectedDate !== today) {
    setSelectedDate(today);
    return;
  }

  if (state.followToday && state.lastRenderedToday !== today) {
    state.lastRenderedToday = today;
    loadMenu(today);
  }
}

function scheduleLocalMidnightRefresh() {
  if (state.dailyTimer) window.clearTimeout(state.dailyTimer);
  const now = new Date();
  const nextMidnight = new Date(now);
  nextMidnight.setHours(24, 0, 2, 0);
  state.dailyTimer = window.setTimeout(() => {
    refreshIfDateChanged();
    scheduleLocalMidnightRefresh();
  }, Math.max(1000, nextMidnight.getTime() - now.getTime()));
}

function updateClock() {
  elements.clock.textContent = new Intl.DateTimeFormat("nl-NL", {
    timeZone: TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
}

function setStatus(status, text) {
  elements.statusDot.className = `status-dot ${status === "ready" ? "ready" : status === "error" ? "error" : ""}`;
  elements.statusText.textContent = text;
}

function updateUrl(date) {
  const url = new URL(window.location.href);
  if (date === getTodayIso()) {
    url.searchParams.delete("date");
  } else {
    url.searchParams.set("date", date);
  }
  window.history.replaceState({}, "", url);
}

function getTodayIso() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatTime(iso) {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function toDutchDate(isoDate) {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: TIME_ZONE,
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(new Date(`${isoDate}T12:00:00Z`));
}

function findNearestDate(dates, targetDate) {
  if (!dates.length) return null;
  const target = new Date(`${targetDate}T12:00:00Z`).getTime();
  return dates
    .map((entry) => ({
      ...entry,
      distance: Math.abs(new Date(`${entry.date}T12:00:00Z`).getTime() - target),
    }))
    .sort((a, b) => a.distance - b.distance)[0];
}

function labelForDiet(value) {
  const labels = {
    KOSHER: "Kosher",
    HALAL: "Halal",
    VEGETARIAN: "Vega",
    VEGAN: "Vegan",
  };
  return labels[value] || value;
}

function labelForAllergen(value) {
  const labels = {
    CELERY: "Selderij",
    CRUSTACEANS: "Schaaldieren",
    LUPIN: "Lupine",
    MOLLUSCS: "Weekdieren",
    MUSTARD: "Mosterd",
    "SULPHUR DIOXIDE": "Sulfiet",
    EGGS: "Ei",
    FISH: "Vis",
    GLUTEN: "Gluten",
    MILK: "Melk",
    NUTS: "Noten",
    PEANUT: "Pinda",
    "SESAME SEEDS": "Sesam",
    SOYA: "Soja",
  };
  return labels[value] || value;
}

function capitalize(value) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}
