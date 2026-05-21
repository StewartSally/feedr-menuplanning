"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const CONFIG = {
  port: Number(process.env.PORT || 4173),
  host: process.env.HOST || "0.0.0.0",
  spreadsheetId:
    process.env.SPREADSHEET_ID || "1lOipZMcQ_gp6IeprBFsFDhxk4u1eN-En",
  fallbackGid: process.env.SHEET_GID || "277408911",
  timeZone: process.env.MENU_TIME_ZONE || "Europe/Amsterdam",
  dataFile: process.env.MENU_DATA_FILE || "",
  fetchTimeoutMs: Number(process.env.MENU_FETCH_TIMEOUT_MS || 20000),
};

const DIET_COLUMNS = new Set(["KOSHER", "HALAL", "VEGETARIAN", "VEGAN"]);
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function startServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url, `http://${req.headers.host}`);

      if (requestUrl.pathname === "/") {
        requestUrl.pathname = "/feedr-menuplanning";
        res.writeHead(302, {
          location: requestUrl.pathname + requestUrl.search,
          "cache-control": "no-store",
        });
        res.end();
        return;
      }

      if (requestUrl.pathname === "/api/menu") {
        await handleMenuRequest(requestUrl, res);
        return;
      }

      if (requestUrl.pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          source: CONFIG.dataFile ? "file" : "google-sheets",
          timeZone: CONFIG.timeZone,
        });
        return;
      }

      await serveStatic(requestUrl.pathname, res);
    } catch (error) {
      console.error(error);
      sendJson(res, 500, {
        ok: false,
        error: "Er ging iets mis bij het laden van het dagmenu.",
        detail: error.message,
      });
    }
  });

  server.listen(CONFIG.port, CONFIG.host, () => {
    const route = "/feedr-menuplanning";
    console.log(`Feedr menuplanning draait op http://localhost:${CONFIG.port}${route}`);
    for (const address of getLocalNetworkAddresses()) {
      console.log(`Netwerklink: http://${address}:${CONFIG.port}${route}`);
    }
  });

  return server;
}

function getLocalNetworkAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((details) => details && details.family === "IPv4" && !details.internal)
    .map((details) => details.address);
}

async function handleMenuRequest(requestUrl, res) {
  const requestedDate =
    requestUrl.searchParams.get("date") || getTodayIso(CONFIG.timeZone);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    sendJson(res, 400, {
      ok: false,
      error: "Gebruik een datum in de vorm YYYY-MM-DD.",
    });
    return;
  }

  const workbook = await loadWorkbook();
  const menu = findDailyMenu(workbook.sheets, requestedDate, CONFIG.timeZone);

  sendJson(res, 200, {
    ok: true,
    source: workbook.source,
    spreadsheetId: CONFIG.spreadsheetId,
    fetchedAt: new Date().toISOString(),
    timeZone: CONFIG.timeZone,
    ...menu,
  });
}

async function loadWorkbook() {
  if (CONFIG.dataFile) {
    const absolute = path.resolve(CONFIG.dataFile);
    const data = await fsp.readFile(absolute);
    const ext = path.extname(absolute).toLowerCase();
    if (ext === ".csv") {
      return {
        source: { type: "file", name: path.basename(absolute) },
        sheets: [{ name: path.basename(absolute, ext), rows: parseCsv(data.toString("utf8")) }],
      };
    }

    return {
      source: { type: "file", name: path.basename(absolute) },
      sheets: parseXlsx(data),
    };
  }

  const xlsxUrl = `https://docs.google.com/spreadsheets/d/${CONFIG.spreadsheetId}/export?format=xlsx&cacheBust=${Date.now()}`;
  const response = await fetchWithTimeout(xlsxUrl, CONFIG.fetchTimeoutMs);
  const contentType = response.headers.get("content-type") || "";
  const buffer = Buffer.from(await response.arrayBuffer());

  if (!response.ok || !buffer.subarray(0, 2).equals(Buffer.from("PK"))) {
    const sample = buffer.toString("utf8", 0, Math.min(buffer.length, 180));
    throw new Error(
      `Google Sheet kon niet als workbook worden gelezen (${response.status}, ${contentType}). ${sample}`,
    );
  }

  return {
    source: { type: "google-sheets", mode: "xlsx-export" },
    sheets: parseXlsx(buffer),
  };
}

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        "cache-control": "no-cache",
        pragma: "no-cache",
      },
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function serveStatic(requestPath, res) {
  const publicDir = path.join(__dirname, "public");
  const cleanPath = decodeURIComponent(requestPath.split("?")[0]);
  const relativePath = cleanPath === "/" ? "index.html" : cleanPath.replace(/^\/+/, "");
  const filePath = path.normalize(path.join(publicDir, relativePath));

  if (!filePath.startsWith(publicDir)) {
    sendText(res, 403, "Verboden");
    return;
  }

  try {
    const data = await fsp.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME_TYPES[ext] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(data);
  } catch (error) {
    if (error.code === "ENOENT") {
      const index = await fsp.readFile(path.join(publicDir, "index.html"));
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(index);
      return;
    }
    throw error;
  }
}

function findDailyMenu(sheets, isoDate, timeZone = CONFIG.timeZone) {
  const availableDates = [];

  for (const sheet of sheets) {
    const headerMap = buildHeaderMap(sheet.rows);

    for (let rowIndex = 0; rowIndex < sheet.rows.length; rowIndex += 1) {
      const row = sheet.rows[rowIndex];
      const rowDate = findDateInRow(row);
      if (rowDate) {
        availableDates.push({
          date: rowDate,
          sheetName: sheet.name,
          row: rowIndex + 1,
        });
      }

      if (rowDate !== isoDate) {
        continue;
      }

      const dayLabel = cleanText(row[2]) || weekdayName(isoDate, timeZone);
      const items = [];

      for (let scan = rowIndex + 1; scan < sheet.rows.length; scan += 1) {
        const entryRow = sheet.rows[scan];
        if (findDateInRow(entryRow)) {
          break;
        }
        if (isHeaderRow(entryRow)) {
          continue;
        }

        const itemType = cleanText(entryRow[2]);
        const name = cleanText(entryRow[4]);
        const ingredients = cleanText(entryRow[5]);

        if (!itemType || !name || /^extra$/i.test(itemType) && !name) {
          continue;
        }

        const tags = collectMarkers(entryRow, headerMap);
        items.push({
          id: `${sheet.name}-${scan}-${itemType}`,
          type: itemType,
          section: sectionForItem(itemType),
          name,
          ingredients,
          diets: tags.diets,
          allergens: tags.allergens,
        });
      }

      return {
        found: true,
        date: isoDate,
        displayDate: displayDate(isoDate, timeZone),
        weekday: dayLabel,
        sheetName: sheet.name,
        row: rowIndex + 1,
        itemCount: items.length,
        sections: groupItems(items),
        items,
        availableDates: [],
      };
    }
  }

  return {
    found: false,
    date: isoDate,
    displayDate: displayDate(isoDate, timeZone),
    weekday: weekdayName(isoDate, timeZone),
    itemCount: 0,
    sections: [],
    items: [],
    availableDates: nearestAvailableDates(availableDates, isoDate),
  };
}

function buildHeaderMap(rows) {
  const headerMap = new Map();
  for (const row of rows) {
    for (let index = 0; index < row.length; index += 1) {
      const label = normalizeHeader(row[index]);
      if (label && (DIET_COLUMNS.has(label) || looksLikeAllergen(label))) {
        headerMap.set(index, label);
      }
    }
  }
  return headerMap;
}

function collectMarkers(row, headerMap) {
  const diets = [];
  const allergens = [];
  for (const [index, label] of headerMap.entries()) {
    if (!hasMarker(row[index])) {
      continue;
    }
    if (DIET_COLUMNS.has(label)) {
      diets.push(label);
    } else {
      allergens.push(label);
    }
  }
  return { diets, allergens };
}

function groupItems(items) {
  const order = ["Warme gerechten", "Sandwiches", "Salades", "Soep", "Extra"];
  return order
    .map((section) => ({
      name: section,
      items: items.filter((item) => item.section === section),
    }))
    .filter((section) => section.items.length > 0);
}

function sectionForItem(itemType) {
  if (/^dish\b/i.test(itemType) || /^warm/i.test(itemType)) return "Warme gerechten";
  if (/^sandwich/i.test(itemType)) return "Sandwiches";
  if (/^salad/i.test(itemType)) return "Salades";
  if (/^soup/i.test(itemType)) return "Soep";
  return "Extra";
}

function isHeaderRow(row) {
  const text = row.map(cleanText).join(" ").toLowerCase();
  return (
    text.includes("full name of the dish") ||
    text.includes("example dish") ||
    text.includes("ingredients kosher halal")
  );
}

function findDateInRow(row) {
  for (const cell of row.slice(0, 4)) {
    const date = normalizeDateCell(cell);
    if (date) {
      return date;
    }
  }
  return null;
}

function normalizeDateCell(value) {
  if (value === null || value === undefined || value === "") return null;

  if (typeof value === "number" && value > 20000 && value < 80000) {
    return excelSerialToIso(value);
  }

  const text = cleanText(value);
  if (!text) return null;

  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  }

  const slash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) {
    return `${slash[3]}-${slash[1].padStart(2, "0")}-${slash[2].padStart(2, "0")}`;
  }

  const dash = text.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (dash) {
    return `${dash[3]}-${dash[2].padStart(2, "0")}-${dash[1].padStart(2, "0")}`;
  }

  return null;
}

function parseXlsx(buffer) {
  const files = unzip(buffer);
  const workbookXml = readZipText(files, "xl/workbook.xml");
  const relsXml = readZipText(files, "xl/_rels/workbook.xml.rels");
  const sharedStringsXml = files.get("xl/sharedStrings.xml")
    ? readZipText(files, "xl/sharedStrings.xml")
    : "";
  const stylesXml = files.get("xl/styles.xml") ? readZipText(files, "xl/styles.xml") : "";

  const relationships = parseRelationships(relsXml);
  const sharedStrings = parseSharedStrings(sharedStringsXml);
  const dateStyleIndexes = parseDateStyleIndexes(stylesXml);
  const sheets = parseWorkbookSheets(workbookXml);

  return sheets
    .map((sheet) => {
      const target = relationships.get(sheet.relationshipId);
      if (!target) return null;
      const sheetPath = normalizeZipPath("xl", target);
      const sheetXml = readZipText(files, sheetPath);
      return {
        name: sheet.name,
        rows: parseWorksheet(sheetXml, sharedStrings, dateStyleIndexes),
      };
    })
    .filter(Boolean);
}

function unzip(buffer) {
  const entries = new Map();
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let pointer = buffer.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < entryCount; i += 1) {
    const signature = buffer.readUInt32LE(pointer);
    if (signature !== 0x02014b50) {
      throw new Error("Ongeldig XLSX-bestand: central directory ontbreekt.");
    }

    const compression = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const fileNameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localHeaderOffset = buffer.readUInt32LE(pointer + 42);
    const fileName = buffer.toString("utf8", pointer + 46, pointer + 46 + fileNameLength);

    const localNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (compression === 0) {
      data = Buffer.from(compressed);
    } else if (compression === 8) {
      data = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(`XLSX-compressie ${compression} wordt niet ondersteund.`);
    }

    entries.set(fileName, data);
    pointer += 46 + fileNameLength + extraLength + commentLength;
  }

  return entries;
}

function findEndOfCentralDirectory(buffer) {
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      return offset;
    }
  }
  throw new Error("Ongeldig XLSX-bestand: einde van zipbestand ontbreekt.");
}

function readZipText(files, name) {
  const file = files.get(name);
  if (!file) {
    throw new Error(`XLSX-onderdeel ontbreekt: ${name}`);
  }
  return file.toString("utf8");
}

function parseWorkbookSheets(xml) {
  return [...xml.matchAll(/<sheet\b([^>]*)\/?>/g)].map((match) => {
    const attrs = parseXmlAttributes(match[1]);
    return {
      name: attrs.name || attrs["name"] || "Sheet",
      relationshipId: attrs["r:id"],
    };
  });
}

function parseRelationships(xml) {
  const relationships = new Map();
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = parseXmlAttributes(match[1]);
    relationships.set(attrs.Id, attrs.Target);
  }
  return relationships;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const body = match[1];
    const textParts = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) =>
      decodeXml(part[1]),
    );
    strings.push(textParts.join(""));
  }
  return strings;
}

function parseDateStyleIndexes(xml) {
  const dateStyleIndexes = new Set();
  if (!xml) return dateStyleIndexes;

  const customFormats = new Map();
  for (const match of xml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const attrs = parseXmlAttributes(match[1]);
    customFormats.set(Number(attrs.numFmtId), attrs.formatCode || "");
  }

  const builtInDateFormats = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
  const cellXfsMatch = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (!cellXfsMatch) return dateStyleIndexes;

  let index = 0;
  for (const match of cellXfsMatch[1].matchAll(/<xf\b([^>]*)\/?>/g)) {
    const attrs = parseXmlAttributes(match[1]);
    const numFmtId = Number(attrs.numFmtId || 0);
    const formatCode = customFormats.get(numFmtId) || "";
    if (builtInDateFormats.has(numFmtId) || looksLikeDateFormat(formatCode)) {
      dateStyleIndexes.add(index);
    }
    index += 1;
  }

  return dateStyleIndexes;
}

function looksLikeDateFormat(formatCode) {
  const cleaned = formatCode
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*]/g, "")
    .toLowerCase();
  return /[ymd]/.test(cleaned) && !/[hs]/.test(cleaned);
}

function parseWorksheet(xml, sharedStrings, dateStyleIndexes) {
  const rows = [];
  for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowAttrs = parseXmlAttributes(rowMatch[1]);
    const rowIndex = Number(rowAttrs.r || rows.length + 1) - 1;
    const row = rows[rowIndex] || [];

    for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = parseXmlAttributes(cellMatch[1] || cellMatch[2]);
      const colIndex = columnIndexFromRef(attrs.r);
      row[colIndex] = parseCellValue(cellMatch[3] || "", attrs, sharedStrings, dateStyleIndexes);
    }

    rows[rowIndex] = row;
  }
  return Array.from({ length: rows.length }, (_, index) => rows[index] || []);
}

function parseCellValue(body, attrs, sharedStrings, dateStyleIndexes) {
  const type = attrs.t || "";
  const styleIndex = attrs.s === undefined ? null : Number(attrs.s);

  if (type === "inlineStr") {
    return [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((match) => decodeXml(match[1]))
      .join("");
  }

  const valueMatch = body.match(/<v>([\s\S]*?)<\/v>/);
  if (!valueMatch) return "";
  const raw = decodeXml(valueMatch[1]);

  if (type === "s") {
    return sharedStrings[Number(raw)] || "";
  }
  if (type === "b") {
    return raw === "1";
  }
  if (type === "str") {
    return raw;
  }

  const numberValue = Number(raw);
  if (Number.isFinite(numberValue)) {
    if (styleIndex !== null && dateStyleIndexes.has(styleIndex)) {
      return excelSerialToIso(numberValue);
    }
    return numberValue;
  }

  return raw;
}

function parseCsv(csvText) {
  const rows = [];
  let row = [];
  let value = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const char = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        value += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        value += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(value);
      value = "";
    } else if (char === "\n") {
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else if (char !== "\r") {
      value += char;
    }
  }

  row.push(value);
  if (row.some((cell) => cell !== "") || rows.length === 0) {
    rows.push(row);
  }

  return rows;
}

function parseXmlAttributes(attributeText) {
  const attrs = {};
  for (const match of attributeText.matchAll(/([\w:-]+)="([^"]*)"/g)) {
    attrs[match[1]] = decodeXml(match[2]);
  }
  return attrs;
}

function normalizeZipPath(base, target) {
  const combined = target.startsWith("/") ? target.slice(1) : `${base}/${target}`;
  const parts = [];
  for (const part of combined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function columnIndexFromRef(ref = "A1") {
  const letters = (ref.match(/[A-Z]+/i) || ["A"])[0].toUpperCase();
  let index = 0;
  for (const letter of letters) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

function excelSerialToIso(serial) {
  const utcMs = Math.round((serial - 25569) * 86400 * 1000);
  return new Date(utcMs).toISOString().slice(0, 10);
}

function getTodayIso(timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function displayDate(isoDate, timeZone) {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone,
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(new Date(`${isoDate}T12:00:00Z`));
}

function weekdayName(isoDate, timeZone) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
  }).format(new Date(`${isoDate}T12:00:00Z`));
}

function uniqueAvailableDates(entries) {
  const seen = new Set();
  return entries
    .filter((entry) => {
      if (seen.has(entry.date)) return false;
      seen.add(entry.date);
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

function nearestAvailableDates(entries, isoDate, limit = 5) {
  const target = new Date(`${isoDate}T12:00:00Z`).getTime();
  return uniqueAvailableDates(entries)
    .map((entry) => ({
      ...entry,
      distance: Math.abs(new Date(`${entry.date}T12:00:00Z`).getTime() - target),
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .map(({ distance, ...entry }) => entry);
}

function normalizeHeader(value) {
  return cleanText(value).replace(/\s+/g, " ").toUpperCase();
}

function looksLikeAllergen(label) {
  return [
    "CELERY",
    "CRUSTACEANS",
    "LUPIN",
    "MOLLUSCS",
    "MUSTARD",
    "SULPHUR DIOXIDE",
    "EGGS",
    "FISH",
    "GLUTEN",
    "MILK",
    "NUTS",
    "PEANUT",
    "SESAME SEEDS",
    "SOYA",
  ].includes(label);
}

function hasMarker(value) {
  return cleanText(value).length > 0;
}

function cleanText(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function decodeXml(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(text);
}

if (require.main === module) {
  startServer();
}

module.exports = {
  parseCsv,
  findDailyMenu,
  normalizeDateCell,
  sectionForItem,
  parseXlsx,
};
