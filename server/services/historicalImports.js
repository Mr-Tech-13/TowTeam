import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, nowIso } from "../db/database.js";
import { createTow } from "./tows.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extractorPath = path.resolve(__dirname, "../scripts/extractPdfText.py");
const maxTextLength = 100_000;
const maxCandidates = 100;

function clean(value) {
  const text = String(value || "").trim();
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 92) end -= 1;
  return text.slice(0, end).trimEnd();
}

function titleName(value) {
  return clean(value).split(/\s+/).map((part) => part.toLowerCase().replace(/(^|[.'-])([a-z])/g, (_match, separator, letter) => `${separator}${letter.toUpperCase()}`)).join(" ");
}

function normalizeLocation(value) {
  return clean(value).toUpperCase().replace(/\s+/g, "");
}

function parseDate(value) {
  const match = clean(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseTimeRange(value) {
  const match = clean(value).match(/^(\d{1,2}):(\d{2})\s*(?:-|\s)\s*(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const values = match.slice(1).map(Number);
  if (values[0] > 23 || values[1] > 59 || values[2] > 23 || values[3] > 59) return null;
  return [`${String(values[0]).padStart(2, "0")}:${String(values[1]).padStart(2, "0")}`, `${String(values[2]).padStart(2, "0")}:${String(values[3]).padStart(2, "0")}`];
}

function parseRoute(value) {
  const match = clean(value).match(/^([A-Z0-9][A-Z0-9 ]{0,15}?)\s*-\s*([A-Z0-9][A-Z0-9 ]{0,15})$/i);
  if (!match || parseDate(value) || parseTimeRange(value)) return null;
  const from = normalizeLocation(match[1]);
  const to = normalizeLocation(match[2]);
  return from && to ? [from, to] : null;
}

const crewRolePattern = "(?:Tractor|Tow|Tug) Driver and Headset(?: Operator)?|LWW|Left Wing Walk(?:er)?|Wing Walker LH|LH Wing Walker|RWW|Right Wing Walk(?:er)?|Wing Walker RH|RH Wing Walker|Marshaller|Marshall|Marshal|Tractor Driver|Tow Driver|Tug Driver|Headset Operator|Headset|Other Team(?: Members)?";

function parseCrewRole(value) {
  const line = clean(value);
  const parenthesized = line.match(new RegExp(`^(${crewRolePattern})\\s*\\(([^()]+)\\)$`, "i"));
  const separated = parenthesized || line.match(new RegExp(`^(${crewRolePattern})\\s*[-:]\\s*(.+)$`, "i"));
  const match = separated || line.match(new RegExp(`^(${crewRolePattern})\\s+(.+)$`, "i"));
  if (!match) return null;
  const label = match[1].toLowerCase().replace(/\s+/g, " ");
  const name = titleName(match[2]);
  if (!name) return null;
  if (["lww", "left wing walk", "left wing walker", "wing walker lh", "lh wing walker"].includes(label)) return { field: "leftWingWalker", name };
  if (["rww", "right wing walk", "right wing walker", "wing walker rh", "rh wing walker"].includes(label)) return { field: "rightWingWalker", name };
  if (["marshaller", "marshall", "marshal", "other team", "other team members"].includes(label)) return { field: "otherTeamMembers", name };
  if (label.includes("driver and headset")) return { field: "driverAndHeadset", name };
  if (label === "headset" || label === "headset operator") return { field: "headsetOperator", name };
  return { field: "driver", name };
}

function localDateTimeToIso(dateText, timeText) {
  if (!dateText || !timeText) return "";
  const [year, month, day] = dateText.split("-").map(Number);
  const [hour, minute] = timeText.split(":").map(Number);
  let timestamp = Date.UTC(year, month - 1, day, hour, minute);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  for (let pass = 0; pass < 2; pass += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
    const represented = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    timestamp += Date.UTC(year, month - 1, day, hour, minute) - represented;
  }
  return new Date(timestamp).toISOString();
}

function warningsFor(data, inferredWarnings = []) {
  const warnings = [...inferredWarnings];
  const required = [
    ["airline", "Airline is missing."], ["aircraftType", "Aircraft type is missing."],
    ["tailNumber", "Aircraft registration is missing."], ["gate", "Tow from is missing."],
    ["towSpot", "Tow to is missing."], ["towDate", "Tow date is missing."],
    ["startTime", "Start time is missing."], ["endTime", "Finish time is missing."]
  ];
  for (const [field, message] of required) if (!clean(data[field])) warnings.push(message);
  return [...new Set(warnings)];
}

function parseBlock(block) {
  const lines = block.split(/\r?\n/).map(clean).filter(Boolean);
  const data = {
    airline: "", inboundFlightNumber: "", aircraftType: "", eta: "", gate: "", towSpot: "",
    tailNumber: "", driver: "", headsetOperator: "", leftWingWalker: "", rightWingWalker: "",
    otherTeamMembers: "", notes: "", towDate: "", startTime: "", endTime: ""
  };
  const warnings = [];
  const unclaimed = [];

  for (const line of lines) {
    const labeled = line.match(/^(Airline|Aircraft Reg|Aircraft Type|Date|Start Time|Finish Time|Tow from|Tow to|Tractor Driver|Wing Walker LH|Wing Walker RH|Headset Operator|Other team)\s*:\s*(.*)$/i);
    if (labeled) {
      const label = labeled[1].toLowerCase();
      const value = clean(labeled[2]);
      if (label === "airline") data.airline = value.toUpperCase();
      else if (label === "aircraft reg") data.tailNumber = value.toUpperCase();
      else if (label === "aircraft type") data.aircraftType = value;
      else if (label === "date") data.towDate = parseDate(value) || "";
      else if (label === "start time") data.startTime = /^\d{1,2}:\d{2}$/.test(value) ? value.padStart(5, "0") : "";
      else if (label === "finish time") data.endTime = /^\d{1,2}:\d{2}$/.test(value) ? value.padStart(5, "0") : "";
      else if (label === "tow from") data.gate = normalizeLocation(value);
      else if (label === "tow to") data.towSpot = normalizeLocation(value);
      else if (label === "tractor driver") data.driver = titleName(value);
      else if (label === "wing walker lh") data.leftWingWalker = titleName(value);
      else if (label === "wing walker rh") data.rightWingWalker = titleName(value);
      else if (label === "headset operator") data.headsetOperator = titleName(value);
      else if (label === "other team") data.otherTeamMembers = titleName(value);
      continue;
    }
    const crewRole = parseCrewRole(line);
    if (crewRole) {
      if (crewRole.field === "driverAndHeadset") data.driver = data.headsetOperator = crewRole.name;
      else data[crewRole.field] = crewRole.name;
      continue;
    }
    const tail = line.match(/\b(?:N\d{1,5}[A-Z]{0,2}|[A-Z0-9]{1,2}-[A-Z0-9]{2,5})\b/i);
    if (tail && !data.tailNumber) {
      data.tailNumber = tail[0].toUpperCase();
      if (data.tailNumber.startsWith("A6-")) {
        data.airline = "EK";
        warnings.push("Airline inferred as EK from the A6 registration.");
      }
      continue;
    }
    const date = parseDate(line);
    if (date) { data.towDate = date; continue; }
    const times = parseTimeRange(line);
    if (times) { [data.startTime, data.endTime] = times; continue; }
    const route = parseRoute(line);
    if (route) { [data.gate, data.towSpot] = route; continue; }

    unclaimed.push(line);
  }

  if (unclaimed.length) {
    if (!data.otherTeamMembers) data.otherTeamMembers = titleName(unclaimed.shift());
    if (unclaimed.length && !data.driver) data.driver = data.headsetOperator = titleName(unclaimed.shift());
    if (unclaimed.length) data.notes = unclaimed.join("\n");
    warnings.push("Unlabeled crew names were inferred from their position; verify their roles.");
  }

  data.fromLocation = data.gate;
  data.toLocation = data.towSpot;
  if (!data.airline && data.tailNumber.startsWith("A6-")) {
    data.airline = "EK";
    warnings.push("Airline inferred as EK from the A6 registration.");
  }
  data.parserWarnings = warningsFor(data, warnings);
  data.needsReview = data.parserWarnings.length > 0;
  return data;
}

export function validateHistoricalCandidate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid historical tow draft.");
  const data = { ...input };
  for (const [field, value] of Object.entries(data)) {
    if (typeof value === "string" && value.length > (field === "notes" ? 5000 : 500)) throw new Error(`${field} is too long.`);
  }
  const warnings = warningsFor(data, []);
  const start = localDateTimeToIso(data.towDate, data.startTime);
  let finish = localDateTimeToIso(data.towDate, data.endTime);
  if (start && finish && finish < start) finish = new Date(new Date(finish).getTime() + 86_400_000).toISOString();
  if (start && finish && finish <= start) warnings.push("Finish time must be after start time.");
  return { data, warnings: [...new Set(warnings)], start, finish };
}

export function parseHistoricalTowText(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Paste at least one historical tow summary.");
  if (text.length > maxTextLength) throw new Error("Historical import text is too large.");
  const blocks = text.trim().split(/\r?\n\s*\r?\n+/).map((block) => block.trim()).filter(Boolean);
  if (blocks.length > maxCandidates) throw new Error(`Import no more than ${maxCandidates} tows at once.`);
  return blocks.map(parseBlock);
}

export async function extractPdfText(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError("PDF data must be a binary buffer.");
  const pdfBytes = Buffer.from(buffer);
  if (pdfBytes.length < 5 || pdfBytes.length > 10 * 1024 * 1024 || !pdfBytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw new Error("Upload a valid PDF no larger than 10 MB.");
  }
  const child = spawn(options.pythonBin || process.env.PDF_PYTHON_BIN || "python3", [extractorPath], { stdio: ["pipe", "pipe", "pipe"] });
  const output = [];
  const errors = [];
  child.stdout.on("data", (chunk) => output.push(chunk));
  child.stderr.on("data", (chunk) => errors.push(chunk));
  child.stdin.end(pdfBytes);
  const exitCode = await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("PDF extraction timed out."));
    }, 15_000);
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(code);
    });
  });
  if (exitCode !== 0) throw new Error(Buffer.concat(errors).toString("utf8").trim() || "Unable to read that PDF.");
  const result = JSON.parse(Buffer.concat(output).toString("utf8"));
  if (!result.text?.trim()) throw new Error("No readable text or fillable fields were found in that PDF.");
  return result.text;
}

function rowToDraft(row) {
  if (!row) return null;
  return { ...row, data: JSON.parse(row.data), parserWarnings: JSON.parse(row.parserWarnings) };
}

export function listHistoricalDrafts() {
  return db.prepare("SELECT * FROM historicalTowImports ORDER BY createdAt DESC, id DESC").all().map(rowToDraft);
}

export function saveHistoricalCandidates(candidates, { sourceType, sourceName = "", sourceText = "", userId = null }) {
  const insert = db.prepare(`INSERT INTO historicalTowImports
    (sourceType, sourceName, sourceText, data, parserWarnings, createdBy)
    VALUES (?, ?, ?, ?, ?, ?)`);
  return db.transaction(() => candidates.map((candidate) => {
    const result = insert.run(sourceType, clean(sourceName).slice(0, 255), sourceText.slice(0, 10_000), JSON.stringify(candidate), JSON.stringify(candidate.parserWarnings || []), userId);
    return rowToDraft(db.prepare("SELECT * FROM historicalTowImports WHERE id = ?").get(result.lastInsertRowid));
  }))();
}

export function updateHistoricalDraft(id, input) {
  const existing = rowToDraft(db.prepare("SELECT * FROM historicalTowImports WHERE id = ?").get(id));
  if (!existing) return null;
  const { data, warnings } = validateHistoricalCandidate({ ...existing.data, ...input });
  data.parserWarnings = warnings;
  data.needsReview = warnings.length > 0;
  db.prepare("UPDATE historicalTowImports SET data = ?, parserWarnings = ?, updatedAt = ? WHERE id = ?")
    .run(JSON.stringify(data), JSON.stringify(warnings), nowIso(), id);
  return rowToDraft(db.prepare("SELECT * FROM historicalTowImports WHERE id = ?").get(id));
}

export function deleteHistoricalDraft(id) {
  return db.prepare("DELETE FROM historicalTowImports WHERE id = ?").run(id).changes > 0;
}

export function commitHistoricalDraft(id, destination = "history") {
  if (!['history', 'pending'].includes(destination)) throw new Error('Invalid historical import destination.');
  return db.transaction(() => {
    const draft = rowToDraft(db.prepare("SELECT * FROM historicalTowImports WHERE id = ?").get(id));
    if (!draft) return null;
    const { data, warnings, start, finish } = validateHistoricalCandidate(draft.data);
    if (warnings.length) {
      const error = new Error(warnings.join(" "));
      error.status = 400;
      throw error;
    }
    const pending = destination === 'pending';
    const wrTow = String(data.towSpot || '').toUpperCase().startsWith('WR');
    const tow = createTow({
      ...data,
      fromLocation: data.gate,
      toLocation: data.towSpot,
      status: pending ? "tow_completed" : "completed",
      needsReview: false,
      parserWarnings: [],
      setupStartedAt: start,
      goaaCalledAt: pending && wrTow ? start : "",
      goaaArrivalAt: pending && wrTow ? start : "",
      towStartedAt: start,
      towCompletedAt: finish,
      towPaperCompletedAt: pending ? "" : finish,
      notes: [data.notes, `Imported from historical ${draft.sourceType} record.`].filter(Boolean).join("\n")
    });
    db.prepare("DELETE FROM historicalTowImports WHERE id = ?").run(id);
    return tow;
  })();
}
