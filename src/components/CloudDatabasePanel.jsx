import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Database, LogOut, RefreshCw } from 'lucide-react';
import { useCloudAuth } from '../context/CloudAuthContext';
import { useApp } from '../context/AppContext';

const SLOT_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'available', label: 'Available' },
  { id: 'booked', label: 'Booked' },
  { id: 'charging', label: 'Charging' },
  { id: 'completed', label: 'Completed' },
];

const EXPLORER_TABS = [
  { id: 'stations', label: 'Stations & Bays' },
  { id: 'slots', label: 'Slots' },
  { id: 'users', label: 'Demo Users' },
  { id: 'datasets', label: 'Datasets' },
  { id: 'runs', label: 'Sim Runs' },
];

function formatCategory(cat) {
  return String(cat || 'hub').replace(/_/g, ' ');
}

export default function CloudDatabasePanel({ compact = false }) {
  const { authReady, user, signingIn, authError, signIn, signOut, authedFetch } = useCloudAuth();
  const { addToast } = useApp();

  const [overview, setOverview] = useState(null);
  const [stations, setStations] = useState([]);
  const [datasets, setDatasets] = useState([]);
  const [demoUsers, setDemoUsers] = useState([]);
  const [simRuns, setSimRuns] = useState([]);
  const [selectedStationId, setSelectedStationId] = useState('');
  const [stationBays, setStationBays] = useState([]);
  const [stationSlots, setStationSlots] = useState([]);
  const [slotFilter, setSlotFilter] = useState('all');
  const [activeTab, setActiveTab] = useState('stations');
  const [loading, setLoading] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [updatingSlotId, setUpdatingSlotId] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMessage('');
    try {
      const [ovRes, stnRes, dsRes, usrRes] = await Promise.all([
        fetch('/api/cloud/overview'),
        fetch('/api/cloud/stations'),
        fetch('/api/cloud/datasets'),
        fetch('/api/cloud/demo-users'),
      ]);
      if (!ovRes.ok || !stnRes.ok || !dsRes.ok || !usrRes.ok) {
        throw new Error('Could not load charging catalog.');
      }
      const [ovJson, stnJson, dsJson, usrJson] = await Promise.all([
        ovRes.json(),
        stnRes.json(),
        dsRes.json(),
        usrRes.json(),
      ]);
      setOverview(ovJson);
      const nextStations = Array.isArray(stnJson?.stations) ? stnJson.stations : [];
      setStations(nextStations);
      setDatasets(Array.isArray(dsJson?.datasets) ? dsJson.datasets : []);
      setDemoUsers(Array.isArray(usrJson?.users) ? usrJson.users : []);
      setSelectedStationId((prev) => {
        if (prev && nextStations.some((s) => s.id === prev)) return prev;
        return nextStations[0]?.id || '';
      });

      if (user) {
        const runsRes = await authedFetch('/api/cloud/simulation-runs');
        if (runsRes.ok) {
          const runsJson = await runsRes.json();
          setSimRuns(Array.isArray(runsJson?.runs) ? runsJson.runs : []);
        }
      } else {
        setSimRuns([]);
      }
    } catch {
      setErrorMessage('Could not load cloud charging data. Please refresh and try again.');
    } finally {
      setLoading(false);
    }
  }, [user, authedFetch]);

  const loadStationDetails = useCallback(async (stationId) => {
    if (!stationId) {
      setStationBays([]);
      setStationSlots([]);
      return;
    }
    setLoadingDetail(true);
    try {
      const [baysRes, slotsRes] = await Promise.all([
        fetch(`/api/cloud/stations/${encodeURIComponent(stationId)}/bays`),
        fetch(`/api/cloud/stations/${encodeURIComponent(stationId)}/slots`),
      ]);
      if (baysRes.ok) {
        const baysJson = await baysRes.json();
        setStationBays(Array.isArray(baysJson?.bays) ? baysJson.bays : []);
      }
      if (slotsRes.ok) {
        const slotsJson = await slotsRes.json();
        setStationSlots(Array.isArray(slotsJson?.slots) ? slotsJson.slots : []);
      }
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (selectedStationId) {
      loadStationDetails(selectedStationId);
    }
  }, [selectedStationId, loadStationDetails]);

  const filteredSlots = useMemo(() => {
    if (slotFilter === 'all') return stationSlots;
    return stationSlots.filter((s) => s.status === slotFilter);
  }, [stationSlots, slotFilter]);

  const handleSeed = async () => {
    let activeUser = user;
    if (!activeUser) {
      activeUser = await signIn();
      if (!activeUser) return;
    }
    setSeeding(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await authedFetch('/api/cloud/seed', { method: 'POST' });
      if (!res.ok) {
        throw new Error('Could not seed sample records.');
      }
      const data = await res.json();
      setOverview(data.overview);
      setStatusMessage(
        `Sample records ready: ${data.overview.stationCount} stations, ${data.overview.bayCount} bays, ${data.overview.demoUserCount} drivers, and personal simulation runs.`
      );
      addToast('success', 'Sample data updated', `${data.overview.stationCount} stations ready`);
      await loadData();
      if (selectedStationId) {
        await loadStationDetails(selectedStationId);
      }
    } catch {
      setErrorMessage('Could not seed sample records right now. Please try again.');
      addToast('error', 'Seed failed', 'Please retry');
    } finally {
      setSeeding(false);
    }
  };

  const handleToggleSlot = async (slot) => {
    let activeUser = user;
    if (!activeUser) {
      activeUser = await signIn();
      if (!activeUser) return;
    }
    const nextStatus = slot.status === 'available' ? 'booked' : 'available';
    setUpdatingSlotId(slot.id);
    setErrorMessage('');
    try {
      const res = await authedFetch(`/api/cloud/slots/${encodeURIComponent(slot.id)}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        throw new Error('Could not update slot.');
      }
      await Promise.all([loadStationDetails(selectedStationId), loadData()]);
      addToast(
        'success',
        nextStatus === 'booked' ? 'Slot booked' : 'Slot released',
        `${slot.bayLabel} · ${slot.slotStartLabel}`
      );
    } catch {
      setErrorMessage('Could not update that charging slot. Please try again.');
    } finally {
      setUpdatingSlotId('');
    }
  };

  return (
    <section className={`glass-panel firebase-sync-panel ${compact ? 'compact' : ''}`}>
      <div className="firebase-sync-head">
        <div>
          <h2 className="panel-title firebase-title-row">
            <Database size={17} aria-hidden="true" />
            Cloud SQL Catalog
          </h2>
          <p className="panel-subtitle">
            EV stations, bays, charging slots, demo drivers, datasets, and saved simulation runs.
          </p>
        </div>

        <div className="firebase-sync-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={loadData}
            disabled={loading || seeding}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="firebase-kpi-grid tabular">
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">EV stations</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.stationCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Bays</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.bayCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Demo users</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.demoUserCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Booked slots</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.bookedSlotCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Unbooked slots</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.availableSlotCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Completed</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.completedSlotCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Datasets</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.datasetCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Sim frames</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (overview?.frameCount ?? 0)}</strong>
        </div>
      </div>

      <div className="firebase-auth-bar">
        {!authReady ? (
          <span className="panel-subtitle">Checking sign-in…</span>
        ) : user ? (
          <div className="firebase-user-row">
            <span className="panel-subtitle">
              Signed in as <strong>{user.email || user.displayName}</strong>
            </span>
            <button type="button" className="btn btn-ghost" onClick={signOut} disabled={seeding}>
              <LogOut size={14} aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={signIn}
            disabled={signingIn || seeding}
          >
            <span>{signingIn ? 'Signing in…' : 'Sign in with Google'}</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-primary"
          onClick={handleSeed}
          disabled={seeding || signingIn || !authReady}
        >
          <Database size={15} aria-hidden="true" />
          <span>{seeding ? 'Adding sample runs…' : 'Sync My Sample Runs'}</span>
        </button>
      </div>

      {(authError || errorMessage) && (
        <div className="callout callout-danger firebase-alert" role="alert">
          {errorMessage || authError}
        </div>
      )}

      {statusMessage && (
        <div className="callout callout-success firebase-alert" role="status">
          {statusMessage}
        </div>
      )}

      <div className="firebase-explorer">
        <div className="firebase-explorer-head">
          <div className="firebase-tabs" role="tablist" aria-label="Cloud SQL data explorer">
            {EXPLORER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`firebase-tab ${activeTab === tab.id ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {(activeTab === 'stations' || activeTab === 'slots') && stations.length > 0 && (
            <label className="firebase-station-select">
              <span>Station</span>
              <select
                value={selectedStationId}
                onChange={(e) => setSelectedStationId(e.target.value)}
              >
                {stations.map((stn) => (
                  <option key={stn.id} value={stn.id}>
                    {stn.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {activeTab === 'stations' && (
          <div className="firebase-explorer-body">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Station</th>
                    <th>Type</th>
                    <th className="num">Bays</th>
                    <th className="num">Grid kW</th>
                    <th>Connectors</th>
                    <th className="num">Tariff</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {stations.map((stn) => (
                    <tr
                      key={stn.id}
                      className={`clickable-row ${stn.id === selectedStationId ? 'row-selected' : ''}`}
                      onClick={() => setSelectedStationId(stn.id)}
                    >
                      <td>{stn.name}</td>
                      <td className="firebase-cap">{formatCategory(stn.category)}</td>
                      <td className="num tabular">{stn.totalBays}</td>
                      <td className="num tabular">{stn.gridCapacityKw}</td>
                      <td>{Array.isArray(stn.connectorTypes) ? stn.connectorTypes.join(', ') : ''}</td>
                      <td className="num tabular">{stn.tariffPerKwh}/kWh</td>
                      <td className="firebase-cap">{stn.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedStationId && (
              <div className="firebase-bays-strip">
                <span className="firebase-kpi-label">
                  Physical bays ({loadingDetail ? 'loading…' : stationBays.length})
                </span>
                <div className="firebase-bay-grid">
                  {stationBays.map((bay) => (
                    <div key={bay.bayId} className="firebase-bay-item tabular">
                      <strong>{bay.label}</strong>
                      <span>
                        {bay.connectorType} · {bay.maxKw} kW
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'slots' && (
          <div className="firebase-explorer-body">
            <div className="firebase-filter-row">
              {SLOT_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`firebase-filter-btn ${slotFilter === f.id ? 'active' : ''}`}
                  onClick={() => setSlotFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {loadingDetail ? (
              <p className="panel-subtitle">Loading charging slots…</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Date / Window</th>
                      <th>Bay</th>
                      <th>Connector</th>
                      <th>Status</th>
                      <th>Driver</th>
                      <th>Token</th>
                      <th className="num">kW / kWh</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSlots.map((slot) => (
                      <tr key={slot.id}>
                        <td className="tabular">
                          {slot.slotDate} · {slot.slotStartLabel}–{slot.slotEndLabel}
                        </td>
                        <td>{slot.bayLabel}</td>
                        <td>{slot.connectorType}</td>
                        <td>
                          <span className={`firebase-status-text status-${slot.status}`}>
                            {slot.status}
                          </span>
                        </td>
                        <td>{slot.bookedByName || 'Open slot'}</td>
                        <td className="tabular">{slot.tokenCode || '—'}</td>
                        <td className="num tabular">
                          {slot.allocatedKw} / {slot.energyKwh}
                        </td>
                        <td>
                          {(slot.status === 'available' || slot.status === 'booked') ? (
                            <button
                              type="button"
                              className="btn btn-ghost"
                              disabled={updatingSlotId === slot.id}
                              onClick={() => handleToggleSlot(slot)}
                            >
                              {updatingSlotId === slot.id
                                ? 'Saving…'
                                : slot.status === 'available'
                                  ? 'Book'
                                  : 'Release'}
                            </button>
                          ) : (
                            <span className="panel-subtitle">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'users' && (
          <div className="firebase-explorer-body">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Driver</th>
                    <th>Role</th>
                    <th>Vehicle</th>
                    <th>Plate</th>
                    <th>Connector</th>
                    <th className="num">Battery</th>
                    <th className="num">Sessions</th>
                    <th className="num">Energy kWh</th>
                  </tr>
                </thead>
                <tbody>
                  {demoUsers.map((u) => (
                    <tr key={u.id}>
                      <td>{u.displayName}</td>
                      <td className="firebase-cap">{u.role}</td>
                      <td>{u.vehicleLabel}</td>
                      <td className="tabular">{u.plateMask}</td>
                      <td>{u.connectorType}</td>
                      <td className="num tabular">{u.batteryCapacityKwh} kWh</td>
                      <td className="num tabular">{u.totalSessions}</td>
                      <td className="num tabular">{u.energyChargedKwh}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'datasets' && (
          <div className="firebase-explorer-body">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Dataset</th>
                    <th>Kind</th>
                    <th className="num">Rows</th>
                    <th className="num">Nodes / Bays</th>
                    <th className="num">Grid kW</th>
                  </tr>
                </thead>
                <tbody>
                  {datasets.map((ds) => (
                    <tr key={ds.id}>
                      <td>{ds.name}</td>
                      <td className="firebase-cap">{formatCategory(ds.kind)}</td>
                      <td className="num tabular">{ds.totalRows}</td>
                      <td className="num tabular">{ds.nodeCount}</td>
                      <td className="num tabular">{ds.gridCapacityKw}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'runs' && (
          <div className="firebase-explorer-body">
            {!user ? (
              <p className="panel-subtitle">Sign in with Google to view your saved simulation runs.</p>
            ) : simRuns.length === 0 ? (
              <p className="panel-subtitle">
                No simulation runs saved for your account yet. Click Sync My Sample Runs to create sample runs.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Run ID</th>
                      <th>Dataset</th>
                      <th>Speed</th>
                      <th className="num">Hours</th>
                      <th className="num">Handovers</th>
                      <th className="num">Active EVs</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {simRuns.map((run) => (
                      <tr key={run.id}>
                        <td className="tabular">{run.id}</td>
                        <td>{run.datasetId}</td>
                        <td>{run.speedLabel}</td>
                        <td className="num tabular">{run.simElapsedHours}</td>
                        <td className="num tabular">{run.completedHandovers}</td>
                        <td className="num tabular">{run.activeVehicles}</td>
                        <td className="firebase-cap">{run.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
