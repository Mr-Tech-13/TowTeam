import { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileText, Save, Trash2, Upload } from "lucide-react";
import { api } from "../lib/api.js";
import { TowForm } from "./TowForm.jsx";

export function HistoricalTowImport({ airlines, language, onCommitted }) {
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState([]);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  async function load() {
    try { setDrafts(await api.listHistoricalImports()); }
    catch (loadError) { setError(loadError.message); }
  }

  useEffect(() => { void load(); }, []);

  function updateLocal(id, data) {
    setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, data } : draft));
  }

  async function importText() {
    setError(""); setStatus(""); setBusy(true);
    try {
      const created = await api.importHistoricalText(text);
      setText("");
      setDrafts((current) => [...created, ...current]);
      setStatus(`${created.length} historical tow${created.length === 1 ? "" : "s"} staged for review.`);
    } catch (importError) { setError(importError.message); }
    finally { setBusy(false); }
  }

  async function importPdf(file) {
    if (!file) return;
    setError(""); setStatus(""); setBusy(true);
    try {
      const created = await api.importHistoricalPdf(file);
      setDrafts((current) => [...created, ...current]);
      setStatus(`${created.length} tow${created.length === 1 ? "" : "s"} extracted from ${file.name}.`);
      if (fileRef.current) fileRef.current.value = "";
    } catch (importError) { setError(importError.message); }
    finally { setBusy(false); }
  }

  async function saveDraft(draft) {
    setError(""); setStatus("");
    try {
      const saved = await api.updateHistoricalImport(draft.id, draft.data);
      setDrafts((current) => current.map((item) => item.id === saved.id ? saved : item));
      setStatus(`Review saved for ${saved.data.tailNumber || `draft #${saved.id}`}.`);
      return saved;
    } catch (saveError) { setError(saveError.message); return null; }
  }

  async function commitDraft(draft, destination) {
    const saved = await saveDraft(draft);
    if (!saved || saved.parserWarnings.length) return;
    try {
      const tow = await api.commitHistoricalImport(saved.id, destination);
      setDrafts((current) => current.filter((item) => item.id !== saved.id));
      setStatus(destination === 'pending'
        ? `${tow.tailNumber || "Historical tow"} was added to Active Tows pending Tow Paper Complete.`
        : `${tow.tailNumber || "Historical tow"} was added to completed history and its tow paper is ready.`);
      await onCommitted?.();
    } catch (commitError) { setError(commitError.message); }
  }

  async function discardDraft(draft) {
    if (!window.confirm(`Discard the staged import for ${draft.data.tailNumber || `draft #${draft.id}`}?`)) return;
    try {
      await api.deleteHistoricalImport(draft.id);
      setDrafts((current) => current.filter((item) => item.id !== draft.id));
    } catch (deleteError) { setError(deleteError.message); }
  }

  return (
    <div className="panel historical-import-panel">
      <h2>Import Past Tows</h2>
      <p className="muted historical-intro">Paste completed tow summaries or upload text-based/fillable tow-paper PDFs. Imports remain staged until all required details are reviewed.</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      {status && <div className="notice">{status}</div>}
      <div className="historical-import-inputs">
        <div>
          <label>
            <span>Completed tow summaries</span>
            <textarea className="historical-paste" value={text} onChange={(event) => setText(event.target.value)} placeholder={"A6-EXR\n11/30/26\n254D-245\n17:37-17:45\nLWW- R.Morales\nRWW-H.Hurtado"} />
          </label>
          <button className="btn blue wide" disabled={busy || !text.trim()} onClick={() => void importText()} type="button"><FileText size={18} />Stage Text</button>
        </div>
        <div className="pdf-import-box">
          <Upload size={30} aria-hidden="true" />
          <strong>Upload tow paper PDF</strong>
          <span>Up to 10 MB. Scanned image-only PDFs need OCR before upload.</span>
          <input ref={fileRef} accept="application/pdf,.pdf" disabled={busy} onChange={(event) => void importPdf(event.target.files?.[0])} type="file" />
        </div>
      </div>

      {drafts.length > 0 && <div className="historical-drafts">
        <div className="section-head"><h3>Pending Review</h3><span>{drafts.length} staged</span></div>
        {drafts.map((draft) => (
          <article className="candidate historical-candidate" key={draft.id}>
            <div className="historical-candidate-head">
              <strong>{draft.data.tailNumber || `Draft #${draft.id}`}</strong>
              <span>{draft.sourceType === "pdf" ? draft.sourceName || "PDF" : "Pasted text"}</span>
            </div>
            <TowForm compact value={draft.data} airlines={airlines} language={language} onChange={(data) => updateLocal(draft.id, data)} />
            <div className="historical-time-grid">
              <label><span>Tow date</span><input type="date" value={draft.data.towDate || ""} onChange={(event) => updateLocal(draft.id, { ...draft.data, towDate: event.target.value })} /></label>
              <label><span>Start time (EST/EDT)</span><input type="time" value={draft.data.startTime || ""} onChange={(event) => updateLocal(draft.id, { ...draft.data, startTime: event.target.value })} /></label>
              <label><span>Finish time (EST/EDT)</span><input type="time" value={draft.data.endTime || ""} onChange={(event) => updateLocal(draft.id, { ...draft.data, endTime: event.target.value })} /></label>
            </div>
            {draft.parserWarnings?.length > 0 && <div className="warning-text"><strong>Review required</strong><ul>{draft.parserWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></div>}
            <div className="historical-actions">
              <button className="btn ghost" onClick={() => void discardDraft(draft)} type="button"><Trash2 size={18} />Discard</button>
              <button className="btn blue" onClick={() => void saveDraft(draft)} type="button"><Save size={18} />Save Review</button>
              <button className="btn teal" onClick={() => void commitDraft(draft, 'pending')} type="button"><Upload size={18} />Add to Pending</button>
              <button className="btn green" onClick={() => void commitDraft(draft, 'history')} type="button"><CheckCircle2 size={18} />Add to History</button>
            </div>
          </article>
        ))}
      </div>}
    </div>
  );
}
