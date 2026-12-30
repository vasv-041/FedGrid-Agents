import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { UploadCloud, Download, Play, CheckCircle2, AlertTriangle, ArrowRight } from 'lucide-react';
import {
  extractApiError,
  fetchSampleCsvFile,
  getSampleCsvUrl,
  inspectDataset,
  uploadDataset,
} from '../api/client';
import { useApp } from '../context/AppContext';
import { PanelSkeleton } from '../components/Skeleton';

const POLICY_LABELS = {
  cost_first: 'Cost first',
  green_first: 'Green first',
  battery_preserving: 'Battery preserving',
};

const NODE_TYPE_LABELS = {
  apartment: 'Apartment',
  office: 'Office',
  mall: 'Mall',
  charging_station: 'Charging station',
};

export default function UploadPage() {
  const { environment, setEnvironment, loadingEnv, addToast } = useApp();
  const fileInputRef = useRef(null);

  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [inspection, setInspection] = useState(null);
  const [showMapping, setShowMapping] = useState(false);
  const [mapping, setMapping] = useState({
    node_id: 'node_id',
    timestamp: 'timestamp',
    kwh: 'kwh',
    node_type: 'node_type',
  });

  const [inspecting, setInspecting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorState, setErrorState] = useState(null);
  const [warnings, setWarnings] = useState([]);

  async function handleFileSelected(file) {
    if (!file) return;
    setSelectedFile(file);
    setErrorState(null);
    setWarnings([]);
    setInspecting(true);

    try {
      const info = await inspectDataset(file);
      setInspection(info);
      setMapping({
        node_id: info.suggested_mapping?.node_id || info.headers[0] || '',
        timestamp: info.suggested_mapping?.timestamp || info.headers[0] || '',
        kwh: info.suggested_mapping?.kwh || info.headers[0] || '',
        node_type: info.suggested_mapping?.node_type || info.headers[0] || '',
      });
      setShowMapping(Boolean(info.needs_mapping));
    } catch (err) {
      setInspection(null);
      setErrorState(extractApiError(err, 'Could not inspect CSV file.'));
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
      const result = await uploadDataset(selectedFile, useCustomMap ? mapping : null);
      setEnvironment(result.environment);
      setWarnings(result.warnings || []);
      addToast(
        'success',
        'City environment built',
        `${result.node_count} isolated site nodes loaded (${result.total_rows} records).`
      );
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
      setWarnings(result.warnings || []);
      addToast(
        'success',
        'Sample city loaded',
        `${result.node_count} sites ready for 3D simulation, FL, and negotiation.`
      );
    } catch (err) {
      const parsed = extractApiError(err, 'Failed to load sample dataset.');
      setErrorState(parsed);
      addToast('error', 'Sample load failed', parsed.message);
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

  return (
    <div className="stack-lg">
      <section className="glass-panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Import Energy Consumption Dataset</h2>
            <p className="panel-subtitle">
              Upload a CSV with site IDs, ISO 8601 timestamps, kWh readings, and site types. Each site keeps an isolated local data partition.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <a
              href={getSampleCsvUrl()}
              download="sample_energy.csv"
              className="btn btn-secondary"
            >
              <Download size={15} />
              <span>Download Sample CSV</span>
            </a>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleLoadSampleCity}
              disabled={uploading}
            >
              <Play size={15} />
              <span>{uploading ? 'Building City...' : 'Load Sample City'}</span>
            </button>
          </div>
        </div>

        <div
          className={`dropzone ${dragging ? 'dragging' : ''}`}
          role="button"
          tabIndex={0}
          aria-label="Choose or drop a CSV file"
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
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(e) => handleFileSelected(e.target.files?.[0])}
          />
          <div className="dropzone-icon">
            <UploadCloud size={22} />
          </div>
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>
            {selectedFile ? selectedFile.name : 'Drop your electricity CSV here or click to browse'}
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            Expected columns: <span className="tabular">node_id, timestamp, kwh, node_type</span> (apartment, office, mall, charging_station)
          </div>
        </div>

        {inspecting && (
          <div style={{ marginTop: 18 }}>
            <PanelSkeleton rows={2} />
          </div>
        )}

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

        {inspection && (
          <form onSubmit={handleUploadSubmit} className="stack-md" style={{ marginTop: 20 }}>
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
                  { key: 'node_id', label: 'Site ID (node_id)' },
                  { key: 'timestamp', label: 'Timestamp (ISO 8601)' },
                  { key: 'kwh', label: 'Load (kwh)' },
                  { key: 'node_type', label: 'Site Type (node_type)' },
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
                      <option value="">Select column...</option>
                      {inspection.headers.map((header) => (
                        <option key={header} value={header}>
                          {header}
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
                        <th key={h}>{h}</th>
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
              <div className="kpi-value">{environment.grid_capacity_kwh} kWh</div>
              <div className="kpi-hint">Per-slot coordinator limit</div>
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

          <section className="glass-panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">Built Site Partitions</h2>
                <p className="panel-subtitle">
                  Each site holds its own private demand history, simulated EV chargers, battery storage, and agent policy.
                </p>
              </div>
              <Link to="/simulation" className="btn btn-primary">
                <span>Launch 3D City</span>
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
    </div>
  );
}
