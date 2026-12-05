import express from 'express';
import { requireSuperAdmin } from '../middleware/auth.js';
import { getSettings, updateSettings } from '../services/settings.js';
import { writeAudit } from '../services/audit.js';
import { faviconLimit, saveFavicon, resetFavicon } from '../services/favicon.js';
import { router as paperBackupRoutes } from './paperBackups.js';
import { router as nodeAdminRoutes } from './nodeAdmin.js';
import { autofillActiveTowPapers } from '../services/activeTowPapers.js';

export const router = express.Router();
router.use('/paper-backups', paperBackupRoutes);
router.use('/node-management', nodeAdminRoutes);
router.get('/public', (_req, res) => res.json(getSettings()));
router.get('/', (_req, res) => res.json(getSettings()));
router.post('/active-tow-papers/autofill', requireSuperAdmin, (req, res) => {
  if (!req.user.autofill && !req.user.canManageAutofill) return res.status(403).json({ error: 'Autofill permission required.' });
  try {
    const result = autofillActiveTowPapers(req.user.id);
    writeAudit(req.user, 'tow.paper_autofill_bulk', { entityType: 'tow', details: result });
    res.json(result);
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});
router.put('/favicon', requireSuperAdmin, express.raw({ type: ['image/png', 'application/octet-stream'], limit: faviconLimit }), (req, res) => {
  try {
    saveFavicon(req.body);
    writeAudit(req.user, 'settings.favicon_upload', { entityType: 'settings' });
    res.json(getSettings());
  } catch (error) { res.status(400).json({ error: error.message }); }
});
router.delete('/favicon', requireSuperAdmin, (req, res) => {
  resetFavicon();
  writeAudit(req.user, 'settings.favicon_reset', { entityType: 'settings' });
  res.json(getSettings());
});
router.use((error, _req, res, next) => {
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Upload a PNG file up to 256 KB.' });
  next(error);
});
router.put('/', requireSuperAdmin, (req, res) => {
  try {
    const before = getSettings();
    const after = updateSettings(req.body);
    writeAudit(req.user, 'settings.update', { entityType: 'settings', details: { before, after } });
    res.json(after);
  } catch (error) { res.status(400).json({ error: error.message }); }
});
