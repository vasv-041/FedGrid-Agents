import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UploadCloud, Download, Play, CheckCircle2, AlertTriangle, ArrowRight, Info } from 'lucide-react';
import {
  extractApiError,
  activateSavedDataset,
  getSavedDatasets,
  fetchSampleCsvFile,
  getSampleCsvUrl,
  inspectDataset,
  uploadDataset,
} from '../api/client';
import { useApp } from '../context/AppContext';
import { PanelSkeleton } from '../components/Skeleton';
import CloudDatabasePanel from '../components/CloudDatabasePanel';

const POLICY_LABELS = {
  cost_first: 'Cost first',
  green_first: 'Green first',
  battery_preserving: 'Battery preserving',
};

const NODE_TYPE_LABELS = {
  apartment: 'Apartment',
  generic: 'Generic energy site',
  office: 'Office',
  mall: 'Mall',
  charging_station: 'Charging station',
};

import { inspectTraffic } from '../scene/trafficReplay';

function DemandProfile({ environment }) {
  const bins = Array.from({ length: 24 }, () => ({ total: 0, count: 0 }));
  for (const frame of environment.playback_frames) {
    const hour = new Date(frame.timestamp).getUTCHours();
    bins[hour].total += Object.values(frame.loads).reduce((sum, kwh) => sum + kwh, 0);
    bins[hour].count += 1;
  }
  const means = bins.map(({ total, count }) => count ? total / count / environment.interval_hours : null);
  const peak = Math.max(1, ...means);
  const activity = environment.validation;
  return (
    <section className="glass-panel stack-md">
      <div>
        <h2 className="panel-title">Hourly demand</h2>
        <p className="panel-subtitle">Average {environment.data_provenance?.benchmark_source ? 'modeled' : 'recorded'} grid load by UTC hour in kW. Missing site readings are excluded.</p>
      </div>
      <div className="dataset-demand-chart" role="list" aria-label="Average recorded grid load by hour">
        {means.map((value, hour) => {
          const label = `${String(hour).padStart(2, '0')}:00 UTC · ${value === null ? 'no readings' : `${value.toFixed(1)} kW`}`;
          return <div key={hour} role="listitem" title={label} aria-label={label}>
            <span style={{ height: `${value === null ? 0 : Math.max(1, (value / peak) * 100)}%` }} />
          </div>;
        })}
      </div>
      <div className="dataset-demand-labels" aria-hidden="true"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00 UTC</span></div>
      <p className="panel-subtitle">
        {environment.forecast_ready_sites} of {environment.nodes.length} sites forecast-ready · {activity?.dropped_rows ?? 0} discarded records · {activity?.missing_site_hours ?? 0} missing site-hours · 1-hour readings
      </p>
    </section>
  );
}

export default function UploadPage() {
  const [traffic, setTraffic] = useState(null);
  const [trafficSite, setTrafficSite] = useState('');
  const { environment, setEnvironment, loadingEnv, addToast } = useApp();
  const fileInputRef = useRef(null);

  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [inspection, setInspection] = useState(null);
  const [selection, setSelection] = useState(null);
  const navigate = useNavigate();
  const [showMapping, setShowMapping] = useState(false);
  const [mapping, setMapping] = useState({
    node_id: 'node_id',
    timestamp: 'timestamp',
    kwh: 'kwh',
    node_type: 'node_type',
    charger_count: '',
    coord_x: '',
    coord_z: '',
  });

  const [inspecting, setInspecting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorState, setErrorState] = useState(null);
  const [warnings, setWarnings] = useState([]);

  const [savedDatasets, setSavedDatasets] = useState([]);
  const [archiveId, setArchiveId] = useState('');
  const [openingArchive, setOpeningArchive] = useState(false);
  useEffect(() => {
    let current = true;
    getSavedDatasets().then(({ datasets }) => { if (current) setSavedDatasets(datasets); }).catch(() => {});
    return () => { current = false; };
  }, [environment?.dataset_id]);

  async function openArchive() {
    if (!archiveId) return;
    setOpeningArchive(true);
    try {
      const restored = await activateSavedDataset(archiveId);
      setEnvironment(restored);
      setArchiveId('');
      addToast('success', 'Saved dataset opened', restored.dataset_name);
    } catch (err) {
      addToast('error', 'Could not open dataset', extractApiError(err).message);
    } finally {
      setOpeningArchive(false);
    }
  }

  async function handleFileSelected(file) {
    if (!file || inspecting || uploading) return;
    setSelectedFile(file);
    setTraffic(null);
    setInspection(null);
    setSelection(null);
    setErrorState(null);
    setWarnings([]);
    setInspecting(true);

    try {
      const trajectory = await inspectTraffic(file);
      if (trajectory) {
        setTraffic(trajectory);
        setTrafficSite(trajectory.sites[0].name);
        return;
      }
      const info = await inspectDataset(file);
      setInspection(info);
      setSelection(info.selection ? { ...info.selection, site_limit: 10 } : null);
      setMapping({
        node_id: info.suggested_mapping?.node_id || '',
        timestamp: info.suggested_mapping?.timestamp || '',
        kwh: info.suggested_mapping?.kwh || '',
        node_type: info.suggested_mapping?.node_type || '',
        charger_count: info.suggested_mapping?.charger_count || '',
        coord_x: info.suggested_mapping?.coord_x || '',
        coord_z: info.suggested_mapping?.coord_z || '',
      });
      setShowMapping(Boolean(info.needs_mapping));
    } catch (err) {
      setInspection(null);
      setErrorState(extractApiError(err, 'Could not inspect the dataset.'));
    } finally {
      setInspecting(false);
    }
  }

  async function handleUploadSubmit(e) {
    if (e) e.preventDefault();
    if (!selectedFile) return;

    setUploading(true);
    setErrorState(null);
    setWarnings([]);

    try {
      const useCustomMap = showMapping || inspection?.needs_mapping;
      const result = await uploadDataset(selectedFile, useCustomMap ? mapping : null, selection);
      if (result.kind === 'charging_sessions') {
        navigate(`/simulation?replay=${encodeURIComponent(result.import_id)}`, {
          state: { freshImport: true, warnings: result.warnings },
        });
        return;
      }
      setEnvironment(result.environment);
      navigate('/simulation', { state: { freshImport: true, datasetId: result.environment.dataset_id, warnings: result.warnings } });
    } catch (err) {
      const parsed = extractApiError(err, 'Dataset upload failed.');
      setErrorState(parsed);
      if (parsed.missingColumns?.length > 0 && parsed.detectedHeaders?.length > 0) {
        setShowMapping(true);
      }
      addToast('error', 'Upload failed', parsed.message);
    } finally {
      setUploading(false);
    }
  }

  async function handleLoadSampleCity() {
    setUploading(true);
    setErrorState(null);
    setWarnings([]);
    try {
      const sampleFile = await fetchSampleCsvFile();
      setSelectedFile(sampleFile);
      const info = await inspectDataset(sampleFile);
      setInspection(info);
      setShowMapping(false);

      const result = await uploadDataset(sampleFile, null);
      setEnvironment(result.environment);
      navigate('/simulation', { state: { freshImport: true, datasetId: result.environment.dataset_id, warnings: result.warnings } });
    } catch (err) {
      const parsed = extractApiError(err, 'Failed to load demo dataset.');
      setErrorState(parsed);
      addToast('error', 'Demo load failed', parsed.message);
    } finally {
      setUploading(false);
    }
  }

  function handleDrop(e) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleFileSelected(file);
    }
  }

  const hasEnv = Boolean(environment?.initialized);
  const provenance = environment?.data_provenance || null;

  return (
    <div className="stack-lg">
      <section className="glass-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Import Research or Energy Data</h2>
            <p className="panel-subtitle">
              Research files are detected automatically. Standard CSVs use site ID, hourly ISO 8601 timestamp, interval kWh, and site type. Coordinates and charger counts are optional.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <a
              href={getSampleCsvUrl()}
              download="sample_energy.csv"
              className="btn btn-secondary"
            >
              <Download size={15} />
              <span>Download Demo CSV</span>
            </a>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleLoadSampleCity}
              disabled={uploading}
            >
              <Play size={15} />
              <span>{uploading ? 'Building City...' : 'Load Demo Dataset'}</span>
            </button>
          </div>
        </div>

        <div
          className={`dropzone ${dragging ? 'dragging' : ''}`}
          role="button"
          tabIndex={0}
          aria-label="Choose or drop a dataset file"
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <input
            ref={fileInputRef}
            type="file"
            disabled={inspecting || uploading}
            accept=".csv,.txt,.zip,.json,text/csv,text/plain,application/zip,application/json"
            style={{ display: 'none' }}
            onChange={(e) => handleFileSelected(e.target.files?.[0])}
          />
          <div className="dropzone-icon">
            <UploadCloud size={22} />
          </div>
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>
            {selectedFile ? selectedFile.name : 'Drop a dataset here or click to browse'}
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            Caltech ACN JSON, USDOT NGSIM CSV, OPSD household CSV, UCI TXT or ZIP, or standard hourly CSV
          </div>
        </div>

        {savedDatasets.some(({ id }) => id !== environment?.dataset_id) && (
          <div className="control-cluster" style={{ marginTop: 12, flexWrap: 'wrap' }}>
            <label>Saved datasets <select className="select-input" value={archiveId} onChange={(event) => setArchiveId(event.target.value)}>
              <option value="">Choose a saved dataset</option>
              {savedDatasets.filter(({ id }) => id !== environment?.dataset_id).map(({ id, name }) =>
                <option key={id} value={id}>{name} · {id.slice(0, 8)}</option>)}
            </select></label>
            <button type="button" className="btn btn-secondary" disabled={!archiveId || openingArchive || uploading}
              onClick={openArchive}>Open saved dataset</button>
          </div>
        )}

        {inspecting && (
          <div style={{ marginTop: 18 }}>
            <p role="status">Validating the file and analyzing sites or charging infrastructure…</p>
            <PanelSkeleton rows={2} />
          </div>
        )}

        {uploading && <p role="status">Validating and saving the dataset…</p>}

        {errorState && (
          <div className="callout callout-danger" style={{ marginTop: 18 }} role="alert">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
              <AlertTriangle size={16} />
              <span>{errorState.message}</span>
            </div>
            {errorState.details.length > 0 && (
              <ul style={{ margin: '8px 0 0 18px', padding: 0, fontSize: 13 }}>
                {errorState.details.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {warnings.length > 0 && (
          <div className="callout callout-warning" style={{ marginTop: 14 }}>
            {warnings.map((w, idx) => (
              <div key={idx}>{w}</div>
            ))}
          </div>
        )}

        {traffic && (
          <form className="stack-md" style={{ marginTop: 20 }} onSubmit={(event) => {
            event.preventDefault();
            navigate('/simulation?mode=traffic', { state: { traffic, trafficSite } });
          }}>
            <h3 className="panel-title">USDOT NGSIM vehicle trajectories</h3>
            <p>{traffic.records.toLocaleString()} source records · {traffic.discarded} discarded · coordinates in feet · UTC timestamps</p>
            <label>Recorded road segment <select className="select-input" value={trafficSite}
              onChange={(event) => setTrafficSite(event.target.value)}>
              {traffic.sites.map((site) => <option key={site.name}>{site.name}</option>)}
            </select></label>
            <p>{Array.from(new Set(traffic.sites.find(({ name }) => name === trafficSite)?.tracks.map(({ category }) => category))).join(', ')}</p>
            <p>Traffic replay only. The source contains no charging observations for forecasting.</p>
            <button type="submit" className="btn btn-primary">Build Traffic Environment</button>
          </form>
        )}

        {inspection && inspection.kind !== 'standard_csv' && (
          <form className="stack-md" style={{ marginTop: 20 }} onSubmit={handleUploadSubmit}>
            <h3 className="panel-title">{inspection.source}</h3>
            <p className="panel-subtitle">
              {inspection.format} · {inspection.units} · {inspection.source_row_count.toLocaleString()} source records
            </p>
            <div className="grid-2">
              <div className="callout">
                <strong>{inspection.row_count.toLocaleString()} usable {inspection.kind === 'charging_sessions' ? 'sessions' : 'hourly readings'}</strong>
                <div>{inspection.site_count} sites{inspection.station_count != null && ` · ${inspection.station_count} stations`}</div>
                <div>{inspection.time_range.start} to {inspection.time_range.end}</div>
                <div>{inspection.invalid_count} invalid or discarded · {inspection.missing_count} with missing data</div>
                <div>{inspection.kind === 'charging_sessions' ? 'Session inventory · no building demand forecast' : `${inspection.forecast_ready_sites} forecast-ready sites`}</div>
              </div>
              <div className="callout"><strong>Preprocessing</strong><ul>{inspection.steps.map((step) => <li key={step}>{step}</li>)}</ul></div>
            </div>
            {!warnings.length && <div className="callout callout-warning">{inspection.warnings.map((message) => <div key={message}>{message}</div>)}</div>}
            {selection && <>
              <p className="panel-subtitle">Source coverage: {inspection.source_time_range.start.slice(0, 10)} to {inspection.source_time_range.end.slice(0, 10)}. Dates include both endpoints (UTC). Up to 90 days and 15 sites.</p>
              <div className="mapping-grid">
                <label className="field-label">From<input required type="date" className="select-input" value={selection.start} onChange={(e) => setSelection({ ...selection, start: e.target.value })} /></label>
                <label className="field-label">Through<input required type="date" className="select-input" value={selection.end} onChange={(e) => setSelection({ ...selection, end: e.target.value })} /></label>
                <label className="field-label">Maximum sites<input required type="number" min="1" max="15" className="select-input" value={selection.site_limit} onChange={(e) => setSelection({ ...selection, site_limit: Number(e.target.value) })} /></label>
              </div>
              <label className="field-label">Specific sites (optional)
                <select multiple size="5" className="select-input" value={selection.site_ids || []}
                  onChange={(e) => {
                    const ids = Array.from(e.target.selectedOptions, (option) => option.value);
                    setSelection({ ...selection, site_ids: ids.length ? ids : undefined });
                  }}>
                  {inspection.available_sites.map((id) => <option value={id} key={id}>{id}</option>)}
                </select>
              </label>
              <button type="button" className="btn btn-secondary" disabled={inspecting || uploading} onClick={async () => {
                setInspecting(true);
                setWarnings([]);
                setErrorState(null);
                try { setInspection(await inspectDataset(selectedFile, selection)); }
                catch (err) { setErrorState(extractApiError(err, 'Could not validate the selection.')); }
                finally { setInspecting(false); }
              }}>Preview selection</button>
            </>}
            <button type="submit" className="btn btn-primary" disabled={uploading || inspecting}>
              {uploading ? 'Importing…' : inspection.kind === 'charging_sessions' ? 'Import charging sessions' : 'Build City Environment'}
            </button>
          </form>
        )}

        {inspection?.kind === 'standard_csv' && (
          <form onSubmit={handleUploadSubmit} className="stack-md" style={{ marginTop: 20 }}>
            {/* Inspected CSV Summary Strip */}
            <div className="kpi-strip">
              <div className="kpi-cell">
                <div className="kpi-label">Detected Rows</div>
                <div className="kpi-value">{inspection.row_count ?? '—'}</div>
                <div className="kpi-hint">{inspection.site_count ?? 0} unique site IDs</div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Timestamp Span</div>
                <div className="kpi-value" style={{ fontSize: 14 }}>
                  {inspection.time_range?.start?.slice(0, 10) || '—'}
                </div>
                <div className="kpi-hint tabular">
                  to {inspection.time_range?.end?.slice(0, 10) || '—'}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">Spatial Coordinates</div>
                <div className="kpi-value" style={{ fontSize: 15 }}>
                  {inspection.detected_coordinates ? 'Present' : 'Not in CSV'}
                </div>
                <div className="kpi-hint">
                  {inspection.detected_coordinates ? 'Uses dataset layout' : 'Uses deterministic city blocks'}
                </div>
              </div>
              <div className="kpi-cell">
                <div className="kpi-label">EV Session Telemetry</div>
                <div className="kpi-value" style={{ fontSize: 15 }}>
                  {inspection.has_ev_sessions ? 'Present' : 'Absent'}
                </div>
                <div className="kpi-hint">
                  {inspection.has_ev_sessions ? 'Real EV logs' : 'Runs Simulated EV Scenario'}
                </div>
              </div>
            </div>

            {!inspection.has_ev_sessions && (
              <div className="callout callout-warning" style={{ fontSize: 13 }}>
                <Info size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                This CSV provides building energy consumption records without EV vehicle IDs or SoC telemetry. Building loads and timestamps come directly from your file, while EV arrivals and charging sessions run as an explicit <strong>Simulated EV Scenario</strong>.
              </div>
            )}

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>
                Detected {inspection.headers.length} columns ·{' '}
                {inspection.needs_mapping
                  ? 'Custom headers detected — confirm column mapping below'
                  : 'Standard schema matched automatically'}
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowMapping((prev) => !prev)}
              >
                {showMapping ? 'Hide Column Mapping' : 'Customize Column Mapping'}
              </button>
            </div>

            {showMapping && (
              <div className="mapping-grid">
                {[
                  { key: 'node_id', label: 'Site ID (required)' },
                  { key: 'timestamp', label: 'Timestamp (required)' },
                  { key: 'kwh', label: 'Load kWh (required)' },
                  { key: 'node_type', label: 'Site Type (required)' },
                  { key: 'charger_count', label: 'Chargers (optional)' },
                  { key: 'coord_x', label: 'X / Lon (optional)' },
                  { key: 'coord_z', label: 'Z / Lat (optional)' },
                ].map(({ key, label }) => (
                  <div key={key}>
                    <label htmlFor={`map-${key}`} className="field-label">
                      {label}
                    </label>
                    <select
                      id={`map-${key}`}
                      className="select-input"
                      value={mapping[key]}
                      onChange={(e) =>
                        setMapping((prev) => ({ ...prev, [key]: e.target.value }))
                      }
                    >
                      <option value="">{key.startsWith('coord') || key === 'charger_count' ? 'None (use defaults)' : 'Select column...'}</option>
                      {inspection.headers.map((header) => (
                        <option key={header} value={header}>
                          {header} ({inspection.column_types?.[header] || 'text'}, {inspection.missing_counts?.[header] || 0} missing)
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            {inspection.sample_rows?.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {inspection.headers.map((h) => (
                        <th key={h}>
                          {h}{' '}
                          <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: 11 }}>
                            ({inspection.column_types?.[h] || 'text'})
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {inspection.sample_rows.map((row, idx) => (
                      <tr key={idx}>
                        {inspection.headers.map((h) => (
                          <td key={h} className="tabular">
                            {row[h]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12 }}>
              <button type="submit" className="btn btn-primary" disabled={uploading}>
                <CheckCircle2 size={15} />
                <span>{uploading ? 'Validating & Building...' : 'Build City Environment'}</span>
              </button>
            </div>
          </form>
        )}
      </section>

      {loadingEnv ? (
        <PanelSkeleton rows={5} />
      ) : hasEnv ? (
        <>
          <section className="kpi-strip" aria-label="Environment overview">
            <div className="kpi-cell">
              <div className="kpi-label">Isolated Site Nodes</div>
              <div className="kpi-value">{environment.nodes.length}</div>
              <div className="kpi-hint">1 partition per site</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Total Consumption Rows</div>
              <div className="kpi-value">{environment.total_rows.toLocaleString()}</div>
              <div className="kpi-hint">Validated local records</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Grid Capacity Cap</div>
              <div className="kpi-value">{environment.grid_capacity_kw ?? environment.grid_capacity_kwh} kW</div>
              <div className="kpi-hint">Derived from peak aggregate load</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Dataset Time Horizon</div>
              <div className="kpi-value" style={{ fontSize: 15 }}>
                {environment.time_range?.start?.slice(0, 10) || '—'}
              </div>
              <div className="kpi-hint tabular">
                to {environment.time_range?.end?.slice(0, 10) || '—'}
              </div>
            </div>
          </section>

          <DemandProfile environment={environment} />

          {provenance && (
            <section className="glass-panel stack-md">
              <div className="panel-header" style={{ marginBottom: 4 }}>
                <div>
                  <h2 className="panel-title">Data Provenance &amp; Honesty Disclosure</h2>
                  <p className="panel-subtitle">
                    Active dataset: <strong className="tabular">{provenance.dataset_name}</strong> · Layout:{' '}
                    <strong>{provenance.spatial_source === 'coordinate_ordered_parcels' ? 'Deterministic parcels ordered by CSV coordinates' : 'Deterministic city parcels'}</strong>
                  </p>
                </div>
              </div>
              <div className="grid-2" style={{ gap: 12 }}>
                <div className="callout callout-success" style={{ fontSize: 12.5 }}>
                  <strong>{provenance.benchmark_source ? 'Modeled CityLearn benchmark fields:' : 'Source CSV fields:'}</strong>{' '}
                  <span className="tabular">{provenance.real_fields?.join(', ')}</span>
                  <br />
                  <strong>Derived from CSV:</strong>{' '}
                  <span className="tabular">{provenance.derived_fields?.join(', ')}</span>
                </div>
                <div className="callout" style={{ fontSize: 12.5 }}>
                  <strong>Configured defaults:</strong>{' '}
                  <span className="tabular">{provenance.configured_fields?.join(', ')}</span>
                  <br />
                  <strong>Synthetic EV scenario:</strong>{' '}
                  <span className="tabular">{provenance.synthetic_fields?.join(', ')}</span>
                </div>
              </div>
            </section>
          )}

          <section className="glass-panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">Built Site Partitions</h2>
                <p className="panel-subtitle">
                  Each site holds its own private demand history, configured battery/chargers, and local agent policy.
                </p>
              </div>
              <Link to="/simulation" className="btn btn-primary">
                <span>Open Live Grid</span>
                <ArrowRight size={15} />
              </Link>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Node ID</th>
                    <th>Type</th>
                    <th>Initial Policy</th>
                    <th className="num">Chargers</th>
                    <th className="num">Battery</th>
                    <th className="num">Samples</th>
                    <th className="num">Avg kWh</th>
                    <th className="num">Peak kWh</th>
                  </tr>
                </thead>
                <tbody>
                  {environment.nodes.map((node) => (
                    <tr key={node.id}>
                      <td className="tabular" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                        {node.id}
                      </td>
                      <td>{NODE_TYPE_LABELS[node.node_type] || node.node_type}</td>
                      <td>{POLICY_LABELS[node.policy] || node.policy}</td>
                      <td className="num">{node.charger_count}</td>
                      <td className="num">
                        {Math.round(node.battery_level * 100)}% · {node.battery_capacity_kwh} kWh
                      </td>
                      <td className="num">{node.sample_count}</td>
                      <td className="num">{node.avg_kwh.toFixed(1)}</td>
                      <td className="num">{node.peak_kwh.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}

      <CloudDatabasePanel compact />
    </div>
  );
}
