import "./setup.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import "../db/migrate.js";
import { db } from "../db/database.js";
import { autofillActiveTowPapers } from "../services/activeTowPapers.js";
import { createTow } from "../services/tows.js";
import { getTowPaperDraft, saveTowPaperDraft } from "../services/towPaperDrafts.js";
import {
  commitHistoricalDraft,
  extractPdfText,
  parseHistoricalTowText,
  saveHistoricalCandidates,
  updateHistoricalDraft
} from "../services/historicalImports.js";

const examples = `A6-EXR
11/30/26
254D-245
17:37-17:45
LWW- R.Morales
RWW-H.Hurtado

A6-EXK
12/1/26
254D-245
12:39-12:50
LWW-C.Duval
RWW-A.Jones
Marshaller-C.Ballard

A6-EXO
12/2/2026
245-254D
12:27-12:43
LWW: Victor
RWW: Emmy
Marshaller: Brondon
Tractor driver and headset operator: Christian`;

test("parses labeled historical tow summaries", () => {
  const candidates = parseHistoricalTowText(examples);
  assert.equal(candidates.length, 3);
  assert.deepEqual(
    candidates.map(({ tailNumber, airline, gate, towSpot, towDate, startTime, endTime }) => ({ tailNumber, airline, gate, towSpot, towDate, startTime, endTime })),
    [
      { tailNumber: "A6-EXR", airline: "EK", gate: "254D", towSpot: "245", towDate: "2026-11-30", startTime: "17:37", endTime: "17:45" },
      { tailNumber: "A6-EXK", airline: "EK", gate: "254D", towSpot: "245", towDate: "2026-12-01", startTime: "12:39", endTime: "12:50" },
      { tailNumber: "A6-EXO", airline: "EK", gate: "245", towSpot: "254D", towDate: "2026-12-02", startTime: "12:27", endTime: "12:43" }
    ]
  );
  assert.equal(candidates[2].driver, "Christian");
  assert.equal(candidates[2].headsetOperator, "Christian");
  assert.equal(candidates[2].otherTeamMembers, "Brondon");
  assert.ok(candidates.every((candidate) => candidate.parserWarnings.includes("Aircraft type is missing.")));
});

test("infers unlabeled historical crew and requires review", () => {
  const [candidate] = parseHistoricalTowText(`A6-EXO
BRONdon
Christian
12:36 12:40
245 -254D
12/4/26`);
  assert.equal(candidate.otherTeamMembers, "Brondon");
  assert.equal(candidate.driver, "Christian");
  assert.equal(candidate.headsetOperator, "Christian");
  assert.ok(candidate.parserWarnings.some((warning) => warning.includes("Unlabeled crew")));
});

test("parses parenthesized and aliased crew roles into tow fields", () => {
  const [candidate] = parseHistoricalTowText(`A6-EXO
12/5/26
245-254D
13:10-13:22
LWW (R.MORALES)
RWW (H.HURTADO)
Marshall (C.BALLARD)
Headset (T.REED)
Tow Driver (M.DIAZ)`);
  assert.equal(candidate.leftWingWalker, "R.Morales");
  assert.equal(candidate.rightWingWalker, "H.Hurtado");
  assert.equal(candidate.otherTeamMembers, "C.Ballard");
  assert.equal(candidate.headsetOperator, "T.Reed");
  assert.equal(candidate.driver, "M.Diaz");
  assert.equal(candidate.notes, "");
  assert.ok(!candidate.parserWarnings.some((warning) => warning.includes("Unlabeled crew")));
});

test("parses plain and combined crew role formats before route detection", () => {
  const [candidate] = parseHistoricalTowText(`A6-EXR
12/6/26
254D-245
09:10-09:20
Left Wing Walker Alex Smith
Right Wing Walk: Jordan Lee
Tractor Driver and Headset Operator - Chris Jones`);
  assert.equal(candidate.leftWingWalker, "Alex Smith");
  assert.equal(candidate.rightWingWalker, "Jordan Lee");
  assert.equal(candidate.driver, "Chris Jones");
  assert.equal(candidate.headsetOperator, "Chris Jones");
  assert.equal(candidate.gate, "254D");
  assert.equal(candidate.towSpot, "245");
  assert.equal(candidate.notes, "");
});

test("parses labeled fields extracted from a fillable tow paper", () => {
  const [candidate] = parseHistoricalTowText(`Airline: EK
Aircraft Reg: A6-EXO
Aircraft Type: A380-800
Date: 12/02/26
Start Time: 12:27
Finish Time: 12:43
Tow from: 245
Tow to: 254D
Tractor Driver: Christian
Wing Walker LH: Victor
Wing Walker RH: Emmy
Headset Operator: Christian
Other team: Brondon`);
  assert.equal(candidate.airline, "EK");
  assert.equal(candidate.aircraftType, "A380-800");
  assert.equal(candidate.gate, "245");
  assert.equal(candidate.towSpot, "254D");
  assert.equal(candidate.driver, "Christian");
  assert.deepEqual(candidate.parserWarnings, []);
});

test("extracts fillable tow paper values from an uploaded PDF", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const form = pdf.getForm();
  const fields = {
    Airline: "EK", "Aircraft Reg": "A6-EXO", "Aircraft Type": "A380-800", Date: "12/02/26",
    "Start Time": "12:27", "Finish Time": "12:43", "Tow from": "245", "Tow to": "254D"
  };
  for (const [name, value] of Object.entries(fields)) form.createTextField(name).setText(value);
  const text = await extractPdfText(Buffer.from(await pdf.save()));
  const [candidate] = parseHistoricalTowText(text);
  assert.equal(candidate.tailNumber, "A6-EXO");
  assert.equal(candidate.aircraftType, "A380-800");
  assert.equal(candidate.gate, "245");
  assert.equal(candidate.towSpot, "254D");
});

test("PDF extraction rejects non-buffer values before inspecting them", async () => {
  const hostile = { get length() { throw new Error("Unexpected property access."); } };
  for (const value of [null, undefined, "pdf", [], new Uint8Array(8), hostile, { type: "Buffer", data: [] }]) {
    await assert.rejects(() => extractPdfText(value), TypeError);
  }
});

test("reviewed historical draft commits as a completed tow", () => {
  const [candidate] = parseHistoricalTowText(examples);
  const [draft] = saveHistoricalCandidates([candidate], { sourceType: "text", sourceText: examples });
  const reviewed = updateHistoricalDraft(draft.id, { ...candidate, aircraftType: "A380-800" });
  assert.deepEqual(reviewed.parserWarnings, []);

  const tow = commitHistoricalDraft(draft.id);
  assert.equal(tow.status, "completed");
  assert.equal(tow.gate, "254D");
  assert.equal(tow.towSpot, "245");
  assert.equal(tow.towStartedAt, "2026-11-30T22:37:00.000Z");
  assert.equal(tow.towCompletedAt, "2026-11-30T22:45:00.000Z");
  assert.equal(tow.towPaperCompletedAt, tow.towCompletedAt);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM historicalTowImports WHERE id = ?").get(draft.id).count, 0);
});

test("reviewed historical draft can remain active pending paperwork", () => {
  const [candidate] = parseHistoricalTowText(examples);
  const [draft] = saveHistoricalCandidates([candidate], { sourceType: "text", sourceText: examples });
  updateHistoricalDraft(draft.id, { ...candidate, aircraftType: "A380-800" });
  const tow = commitHistoricalDraft(draft.id, "pending");
  assert.equal(tow.status, "tow_completed");
  assert.ok(tow.setupStartedAt);
  assert.ok(tow.towStartedAt);
  assert.ok(tow.towCompletedAt);
  assert.equal(tow.towPaperCompletedAt, "");
});

test("bulk autofill updates active papers without completing tows", () => {
  const first = createTow({ airline: "MX", aircraftType: "A220-300", gate: "30A", towSpot: "254D" });
  const second = createTow({ airline: "EK", aircraftType: "A380-800", gate: "254D", towSpot: "245" });
  const completed = createTow({ airline: "EK", aircraftType: "A380-800", gate: "245", towSpot: "254D", status: "completed", towPaperCompletedAt: new Date().toISOString() });
  const firstDraft = getTowPaperDraft(first.id);
  saveTowPaperDraft(first.id, { revision: firstDraft.revision, state: { ...firstDraft.state, answers: { 0: "no" } } }, null);

  const result = autofillActiveTowPapers(null);
  assert.ok(result.total >= 2);
  assert.equal(getTowPaperDraft(first.id).state.answers[0], "no");
  assert.equal(Object.keys(getTowPaperDraft(second.id).state.answers).length, 25);
  assert.equal(getTowPaperDraft(completed.id).revision, 0);
  assert.equal(db.prepare("SELECT status FROM tows WHERE id = ?").get(first.id).status, "planned");
});
