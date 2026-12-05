import { listTows } from './tows.js';
import { getTowPaperDraft, saveTowPaperDraft } from './towPaperDrafts.js';
import { autofillChecklist } from './towPaperAutofill.js';

export function autofillActiveTowPapers(userId) {
  const tows = listTows({ status: 'active' });
  let updated = 0;
  let unchanged = 0;
  for (const tow of tows) {
    const current = getTowPaperDraft(tow.id);
    const state = autofillChecklist(tow, current.state);
    if (JSON.stringify(state) === JSON.stringify(current.state)) {
      unchanged += 1;
      continue;
    }
    saveTowPaperDraft(tow.id, { state, revision: current.revision }, userId);
    updated += 1;
  }
  return { total: tows.length, updated, unchanged };
}
