import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DollarSign, Leaf, BatteryCharging, Sliders, ArrowRight } from 'lucide-react';
import { extractApiError, getNegotiations, updateNodePolicy } from '../api/client';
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
    windowSpec: '02:00–03:00 + target',
    powerCapSpec: '100% rated request',
    dischargeSpec: '35% storage arbitrage',
    summary:
      'Shifts EV charging toward cheapest off-peak overnight tariffs (02:00-03:00) and discharges ~35% available storage during peak price spikes.',
  },
  {
    id: 'green_first',
    label: 'Green First',
    shortLabel: 'Green first',
    Icon: Leaf,
    color: 'var(--accent-green)',
    windowSpec: '12:00–13:00 solar + target',
    powerCapSpec: '92% priority request',
    dischargeSpec: '25% clean balancing',
    summary:
      'Prioritizes midday solar surplus windows (12:00-13:00), offers ~25% clean battery balancing, and always opts into federated forecasting.',
  },
  {
    id: 'battery_preserving',
    label: 'Battery Preserving',
    shortLabel: 'Battery preserving',
    Icon: BatteryCharging,
    color: 'var(--status-warning)',
    windowSpec: 'Target + 04:00 gentle',
    powerCapSpec: '55% cap (max 35 kW)',
    dischargeSpec: '<= 5% (max 6 kWh)',
    summary:
      'Caps draw to ~55% of baseline demand (max 35 kW in plaza), restricts discharge to <=5% to reduce battery wear, and joins FL selectively.',
  },
];

const SITE_LABELS = {
  apartment: 'Apartment',
  generic: 'Generic energy site',
  office: 'Office',
  mall: 'Mall',
  charging_station: 'Charging station',
};

export default function PoliciesPage() {
  const { environment, setEnvironment, loadingEnv, addToast } = useApp();
  const [siteId, setSiteId] = useState('');
  const [savingId, setSavingId] = useState(null);
  const [negotiations, setNegotiations] = useState([]);

  const nodes = environment?.nodes || [];
  const node = nodes.find((site) => site.id === siteId) || nodes[0];
  const datasetId = environment?.dataset_id;

  useEffect(() => {
    let active = true;
    setNegotiations([]);
    if (datasetId) {
      getNegotiations().then((list) => {
        if (active && Array.isArray(list)) setNegotiations(list.filter((round) => round.dataset_id === datasetId));
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [datasetId]);

  const latestOutcomesByNode = useMemo(() => {
    const map = Object.create(null);
    const latest = negotiations[0];
    if (!latest?.schedule) return map;
    latest.schedule.forEach((entry) => {
      map[entry.node_id] = entry;
    });
    return map;
  }, [negotiations]);

  async function handlePolicyChange(nodeId, newPolicy) {
    const existing = nodes.find((n) => n.id === nodeId);
    if (!existing || existing.policy === newPolicy) return;

    setSavingId(nodeId);
    try {
      const updatedNode = await updateNodePolicy(nodeId, newPolicy);
      setEnvironment((prev) => {
        if (prev?.dataset_id !== datasetId) return prev;
        return {
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        };
      });
      const label = POLICIES.find((p) => p.id === newPolicy)?.label || newPolicy;
      addToast('success', `Saved ${nodeId} policy`, `Switched to ${label}. Run Negotiation to apply in dispatch schedule.`);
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

  const lastOutcome = latestOutcomesByNode[node.id];
  const applied = lastOutcome?.policy === node.policy;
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
              <div style={{ fontSize: 12, color: 'var(--text-muted)', borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                <div><strong>Windows:</strong> {policy.windowSpec}</div>
                <div><strong>Power Cap:</strong> {policy.powerCapSpec} · <strong>Discharge:</strong> {policy.dischargeSpec}</div>
              </div>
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
              Site Agent Policies &amp; Negotiation Status ({nodes.length} Sites)
            </h2>
            <p className="panel-subtitle">
              Saved changes take effect immediately in the Live Grid charging caps and the next multi-agent negotiation round.
            </p>
          </div>
          <Link to="/negotiation" className="btn btn-secondary">
            Test in Negotiation
            <ArrowRight size={15} />
          </Link>
        </div>

        <label className="site-policy-field">
          Site
          <select value={node.id} onChange={(event) => setSiteId(event.target.value)}>
            {nodes.map((site) => <option key={site.id} value={site.id}>{site.id} · {SITE_LABELS[site.node_type]}</option>)}
          </select>
        </label>
        <div className="site-policy-details">
          <span>{node.charger_count} chargers</span>
          <span>{node.battery_capacity_kwh} kWh storage</span>
          <span>{node.avg_kwh.toFixed(1)} kWh average interval use</span>
        </div>
        <div className="site-policy-options" role="group" aria-label={`Saved policy for ${node.id}`}>
          {POLICIES.map(({ id, label, Icon, color }) => (
            <button key={id} type="button" className={`btn ${node.policy === id ? 'btn-primary' : 'btn-secondary'}`}
              aria-pressed={node.policy === id} disabled={Boolean(savingId)}
              onClick={() => handlePolicyChange(node.id, id)}>
              <Icon size={17} style={{ color: node.policy === id ? 'currentColor' : color }} />
              {label}
            </button>
          ))}
        </div>
        <p role="status" className="panel-subtitle">
          {savingId === node.id ? 'Saving policy…'
            : applied ? `Saved · used in latest negotiation · ${lastOutcome.allocated_kwh} kWh allocated`
            : lastOutcome ? `Saved · pending negotiation. Latest round used ${POLICIES.find(({ id }) => id === lastOutcome.policy)?.label || lastOutcome.policy}.`
            : 'Saved · awaiting first negotiation'}
        </p>
      </section>
    </div>
  );
}
