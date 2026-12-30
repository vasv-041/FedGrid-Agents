import type { Express } from 'express';
import { requireAuth, type AuthRequest } from './middleware/auth.ts';
import {
  getCloudOverview,
  getOrCreateUser,
  listDatasets,
  listDemoUsers,
  listSimulationRunsForOwner,
  listStationBays,
  listStationSlots,
  listStations,
  seedSampleCloudData,
  updateSlotBookingStatus,
} from './db/cloudData.ts';

const SAFE_ID_RE = /^[a-zA-Z0-9_\-]{1,128}$/;

export function registerCloudRoutes(app: Express): void {
  app.get('/api/cloud/overview', async (_req, res) => {
    try {
      const overview = await getCloudOverview();
      res.json(overview);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load database overview.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cloud/stations', async (_req, res) => {
    try {
      const rows = await listStations();
      res.json({ stations: rows });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load stations.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cloud/stations/:stationId/bays', async (req, res) => {
    const stationId = String(req.params.stationId || '');
    if (!SAFE_ID_RE.test(stationId)) {
      res.status(400).json({ error: 'Invalid station ID.' });
      return;
    }
    try {
      const rows = await listStationBays(stationId);
      res.json({ bays: rows });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load station bays.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cloud/stations/:stationId/slots', async (req, res) => {
    const stationId = String(req.params.stationId || '');
    if (!SAFE_ID_RE.test(stationId)) {
      res.status(400).json({ error: 'Invalid station ID.' });
      return;
    }
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
    try {
      const rows = await listStationSlots(stationId, statusFilter);
      res.json({ slots: rows });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load charging slots.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/cloud/slots/:slotId/status', requireAuth, async (req: AuthRequest, res) => {
    const slotId = String(req.params.slotId || '');
    if (!SAFE_ID_RE.test(slotId)) {
      res.status(400).json({ error: 'Invalid slot ID.' });
      return;
    }
    const status = req.body?.status;
    if (status !== 'available' && status !== 'booked') {
      res.status(400).json({ error: 'Status must be available or booked.' });
      return;
    }
    try {
      const userName = req.user?.name || req.user?.email || 'Signed-in Driver';
      const updated = await updateSlotBookingStatus(slotId, status, userName);
      if (!updated) {
        res.status(404).json({ error: 'Charging slot not found.' });
        return;
      }
      res.json({ slot: updated });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to update slot status.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cloud/demo-users', async (_req, res) => {
    try {
      const rows = await listDemoUsers();
      res.json({ users: rows });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load demo users.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cloud/datasets', async (_req, res) => {
    try {
      const rows = await listDatasets();
      res.json({ datasets: rows });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load datasets.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cloud/simulation-runs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const runs = await listSimulationRunsForOwner(req.user!.uid);
      res.json({ runs });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to load simulation runs.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/cloud/sync-user', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = await getOrCreateUser(
        req.user!.uid,
        req.user!.email || '',
        req.user!.name,
        req.user!.picture || null
      );
      res.json({ user });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to sync user.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/cloud/seed', requireAuth, async (req: AuthRequest, res) => {
    try {
      await getOrCreateUser(
        req.user!.uid,
        req.user!.email || '',
        req.user!.name,
        req.user!.picture || null
      );
      const overview = await seedSampleCloudData(req.user!.uid);
      res.json({ overview });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to seed sample data.';
      res.status(500).json({ error: message });
    }
  });
}
