import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts';
import { extractApiError, getNodeDetail, updateNodePolicy } from '../api/client';
import { useApp } from '../context/AppContext';
import { PanelSkeleton } from './Skeleton';

const POLICY_OPTIONS = [
  { value: 'cost_first', label: 'Cost first' },
  { value: 'green_first', label: 'Green first' },
  { value: 'battery_preserving', label: 'Battery preserving' },
];

const TYPE_LABELS = {
  apartment: 'Apartment complex · Residential District',
  office: 'Office tower · Commercial Towers',
  mall: 'Shopping mall · Retail & Parking Hub',
  charging_station: 'EV charging hub · Charging Plaza',
};

/**
 * Slide-over detail drawer opened when clicking a building in the 3D city.
 */
export default function NodeDetailPanel({ nodeId, currentKwh, onClose }) {
  const { setEnvironment, addToast } = useApp();
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getNodeDetail(nodeId)
      .then((data) => {
        if (active) setDetail(data);
      })
      .catch((err) => {
        const parsed = extractApiError(err, 'Failed to load site details.');
        addToast('error', 'Site load error', parsed.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [nodeId, addToast]);

  async function handlePolicyChange(newPolicy) {
    setSavingPolicy(true);
    try {
      const updatedNode = await updateNodePolicy(nodeId, newPolicy);
      setDetail((prev) => (prev ? { ...prev, node: updatedNode } : prev));
      setEnvironment((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        };
      });
      addToast('success', 'Policy updated', `${nodeId} switched to ${newPolicy}.`);
    } catch (err) {
      addToast('error', 'Policy update failed', extractApiError(err).message);
    } finally {
      setSavingPolicy(false);
    }
  }

  const chartData = (detail?.timeseries || []).slice(-48).map((pt) => ({
    time: pt.timestamp.slice(11, 16),
    kwh: pt.kwh,
  }));

  return (
    <aside className="sim-detail-drawer" aria-label={`Details for ${nodeId}`}>
      <div className="panel-header" style={{ marginBottom: 14 }}>
        <div>
          <h2 className="panel-title tabular">{nodeId}</h2>
          <p className="panel-subtitle">
            {detail ? TYPE_LABELS[detail.node.node_type] || detail.node.node_type : 'Loading site...'}
          </p>
        </div>
        <button
          type="button"
          className="toast-close"
          onClick={onClose}
          aria-label="Close site details"
        >
          <X size={18} />
        </button>
      </div>

      {loading || !detail ? (
        <PanelSkeleton rows={4} />
      ) : (
        <div className="stack-md">
          <div className="detail-stat-grid">
            <div>
              <div className="kpi-label">Live Load</div>
              <div className="tabular" style={{ fontSize: 18, fontWeight: 600, color: 'var(--accent-green)' }}>
                {(currentKwh ?? detail.node.avg_kwh).toFixed(1)} kWh
              </div>
            </div>
            <div>
              <div className="kpi-label">Peak / Avg</div>
              <div className="tabular" style={{ fontSize: 15, fontWeight: 600 }}>
                {detail.node.peak_kwh.toFixed(1)} / {detail.node.avg_kwh.toFixed(1)}
              </div>
            </div>
            <div>
              <div className="kpi-label">EV Chargers</div>
              <div className="tabular" style={{ fontSize: 15, fontWeight: 600 }}>
                {detail.node.charger_count} bays
              </div>
            </div>
            <div>
              <div className="kpi-label">Battery SoC</div>
              <div className="tabular" style={{ fontSize: 15, fontWeight: 600 }}>
                {Math.round(detail.node.battery_level * 100)}% · {detail.node.battery_capacity_kwh} kWh
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="drawer-policy-select" className="field-label">
              Active Agent Policy
            </label>
            <select
              id="drawer-policy-select"
              className="select-input"
              value={detail.node.policy}
              disabled={savingPolicy}
              onChange={(e) => handlePolicyChange(e.target.value)}
            >
              {POLICY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="field-label" style={{ marginBottom: 8 }}>
              Local Partition Demand (Last 48h)
            </div>
            <div style={{ width: '100%', height: 190 }}>
              <ResponsiveContainer>
                <AreaChart data={chartData} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="nodeLoadGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#15803d" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#15803d" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e3e0d7" />
                  <XAxis
                    dataKey="time"
                    tick={{ fill: '#6b7280', fontSize: 11 }}
                    interval="preserveStartEnd"
                  />
                  <YAxis tick={{ fill: '#6b7280', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#ffffff',
                      border: '1px solid #d5d1c6',
                      borderRadius: 8,
                      color: '#181a1f',
                      fontSize: 12,
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="kwh"
                    stroke="#15803d"
                    strokeWidth={2}
                    fill="url(#nodeLoadGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            <div>
              Partition: <span className="tabular">{detail.node.data_partition_ref}</span> ·{' '}
              <span className="tabular">{detail.node.sample_count}</span> local rows
            </div>
            <div style={{ marginTop: 4 }}>
              Layout: Deterministic city parcel (CSV contains no GPS coordinates)
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
