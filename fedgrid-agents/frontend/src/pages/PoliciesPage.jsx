import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { DollarSign, Leaf, BatteryCharging, Sliders, ArrowRight } from 'lucide-react';
import { extractApiError, updateNodePolicy } from '../api/client';
import { useApp } from '../context/AppContext';
import EmptyState from '../components/EmptyState';
import { PanelSkeleton } from '../components/Skeleton';

const POLICIES = [
  {
    id: 'cost_first',
    label: 'Cost First',
    shortLabel: 'Cost first',
    Icon: DollarSign,
    color: 'var(--accent-cyan)',
    summary:
      'Shifts EV charging toward cheapest off-peak overnight tariffs (00:00-05:00) and discharges ~35% available storage during peak price spikes.',
  },
  {
    id: 'green_first',
    label: 'Green First',
    shortLabel: 'Green first',
    Icon: Leaf,
    color: 'var(--accent-green)',
    summary:
      'Prioritizes midday solar surplus windows (11:00-15:00), offers ~25% clean battery balancing, and strongly favors federated forecasting.',
  },
  {
    id: 'battery_preserving',
    label: 'Battery Preserving',
    shortLabel: 'Battery preserving',
    Icon: BatteryCharging,
    color: 'var(--status-warning)',
    summary:
      'Caps draw to ~55% of baseline demand, limits discharge to <=5% to reduce battery cycle wear, and participates selectively in FL rounds.',
  },
];

const SITE_LABELS = {
  apartment: 'Apartment',
  office: 'Office',
  mall: 'Mall',
  charging_station: 'Charging station',
};

export default function PoliciesPage() {
  const { environment, setEnvironment, loadingEnv, addToast } = useApp();
  const [savingId, setSavingId] = useState(null);

  const nodes = environment?.nodes || [];

  async function handlePolicyChange(nodeId, newPolicy) {
    const existing = nodes.find((n) => n.id === nodeId);
    if (!existing || existing.policy === newPolicy) return;

    setSavingId(nodeId);
    try {
      const updatedNode = await updateNodePolicy(nodeId, newPolicy);
      setEnvironment((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        };
      });
      const label = POLICIES.find((p) => p.id === newPolicy)?.label || newPolicy;
      addToast('success', `Updated ${nodeId}`, `Agent policy switched to ${label}.`);
    } catch (err) {
      addToast('error', 'Policy update failed', extractApiError(err).message);
    } finally {
      setSavingId(null);
    }
  }

  if (loadingEnv) {
    return <PanelSkeleton rows={5} />;
  }

  if (!environment?.initialized) {
    return (
      <EmptyState
        title="No site agents configured yet"
        description="Upload a city energy CSV first to spin up site agents and customize their local energy policies."
      />
    );
  }

  return (
    <div className="stack-lg">
      {/* Policy Behavior Overview */}
      <section className="grid-3">
        {POLICIES.map((policy) => {
          const Icon = policy.Icon;
          const count = nodes.filter((n) => n.policy === policy.id).length;
          return (
            <article key={policy.id} className="glass-panel stack-md" style={{ gap: 10 }}>
              <div className="toolbar-row">
                <div className="control-cluster">
                  <Icon size={17} style={{ color: policy.color }} />
                  <h3 className="panel-title">{policy.label}</h3>
                </div>
                <span className="tabular" style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  {count} site(s)
                </span>
              </div>
              <p style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>{policy.summary}</p>
            </article>
          );
        })}
      </section>

      {/* Per-Node Interactive Policy Table */}
      <section className="glass-panel stack-md">
        <div className="toolbar-row">
          <div>
            <h2 className="panel-title">
              <Sliders size={16} style={{ verticalAlign: 'middle', marginRight: 8 }} />
              Site Agent Policies ({nodes.length} Sites)
            </h2>
            <p className="panel-subtitle">
              Changes take effect immediately in the next multi-agent negotiation round and 3D scene signal colors.
            </p>
          </div>
          <Link to="/negotiation" className="btn btn-secondary">
            Test in Negotiation
            <ArrowRight size={15} />
          </Link>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Site ID</th>
                <th>Type</th>
                <th className="num">Chargers</th>
                <th className="num">Battery</th>
                <th className="num">Avg / Peak Load</th>
                <th>Active Policy</th>
              </tr>
            </thead>
            <tbody>
              {nodes.map((node) => {
                const isSaving = savingId === node.id;
                return (
                  <tr key={node.id}>
                    <td className="tabular" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                      {node.id}
                    </td>
                    <td>{SITE_LABELS[node.node_type] || node.node_type}</td>
                    <td className="num">{node.charger_count}</td>
                    <td className="num">
                      {node.battery_capacity_kwh} kWh ({Math.round(node.battery_level * 100)}%)
                    </td>
                    <td className="num">
                      {node.avg_kwh.toFixed(1)} / {node.peak_kwh.toFixed(1)} kWh
                    </td>
                    <td>
                      <div className="policy-segment" role="group" aria-label={`Policy for ${node.id}`}>
                        {POLICIES.map((p) => {
                          const active = node.policy === p.id;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              disabled={isSaving}
                              className={`policy-option-btn ${active ? 'active' : ''}`}
                              onClick={() => handlePolicyChange(node.id, p.id)}
                            >
                              {p.shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
