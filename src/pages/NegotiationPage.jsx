import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  Legend,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { MessageSquare, Play, ShieldCheck, Sparkles, Cpu, ArrowRight } from 'lucide-react';
import { extractApiError, getNegotiations, runNegotiation } from '../api/client';
import { useApp } from '../context/AppContext';
import EmptyState from '../components/EmptyState';
import { PanelSkeleton } from '../components/Skeleton';

const POLICY_META = {
  cost_first: { label: 'Cost first', tagClass: 'cyan' },
  green_first: { label: 'Green first', tagClass: 'success' },
  battery_preserving: { label: 'Battery preserving', tagClass: 'warning' },
};

const OUTCOME_META = {
  accepted: { label: 'Accepted', tagClass: 'success' },
  reduced_power: { label: 'Reduced Power', tagClass: 'warning' },
  delayed: { label: 'Delayed', tagClass: 'cyan' },
  rejected: { label: 'Rejected', tagClass: 'danger' },
};

export default function NegotiationPage() {
  const { environment, loadingEnv, addToast } = useApp();

  const [targetHour, setTargetHour] = useState(18);
  const [preferGemini, setPreferGemini] = useState(true);
  const [history, setHistory] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!environment?.initialized) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await getNegotiations();
      const list = Array.isArray(data) ? data : [];
      setHistory(list);
      if (list.length > 0) {
        setSelectedId((prev) => prev || list[0].id);
      }
    } catch (err) {
      addToast('error', 'Could not load negotiations', extractApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [environment?.initialized, addToast]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  async function handleRunNegotiation() {
    setRunning(true);
    try {
      const result = await runNegotiation({
        target_hour: Number(targetHour),
        prefer_gemini: preferGemini,
      });
      setHistory((prev) => [result, ...prev.filter((item) => item.id !== result.id)]);
      setSelectedId(result.id);
      addToast(
        'success',
        `Negotiation cleared (${result.mode})`,
        `${result.coordinator_decision.total_allocated_kwh} kWh allocated with ${result.coordinator_decision.conflicts_resolved} conflict(s) resolved.`
      );
    } catch (err) {
      addToast('error', 'Negotiation failed', extractApiError(err).message);
    } finally {
      setRunning(false);
    }
  }

  const activeRound = useMemo(() => {
    if (history.length === 0) return null;
    return history.find((item) => item.id === selectedId) || history[0];
  }, [history, selectedId]);

  const slotChartData = useMemo(() => {
    const decision = activeRound?.coordinator_decision;
    const totals = decision?.slot_totals_kwh ?? {};
    const limits = decision?.slot_limits_kwh ?? {};
    const start = activeRound?.target_hour ?? 0;
    const order = (slot) => (Number(slot.slice(0, 2)) - start + 24) % 24;
    return Object.keys(totals).sort((a, b) => order(a) - order(b)).map((slot) => ({
      slot,
      load: totals[slot],
      headroom: limits[slot] ?? decision.grid_capacity_kwh,
    }));
  }, [activeRound]);

  if (loadingEnv) {
    return <PanelSkeleton rows={5} />;
  }

  if (!environment?.initialized) {
    return (
      <EmptyState
        title="No site agents available to negotiate"
        description="Upload an electricity CSV first so each building initializes an autonomous agent with its local policy."
      />
    );
  }

  const decision = activeRound?.coordinator_decision;

  return (
    <div className="stack-lg">
      {/* Control Header */}
      <section className="glass-panel stack-md">
        <div className="toolbar-row">
          <div>
            <h2 className="panel-title">Multi-Agent EV Charging Negotiation</h2>
            <p className="panel-subtitle">
              Site agents submit bids shaped by their active policy; the Coordinator validates grid headroom constraints and emits accepted, reduced-power, delayed, or rejected outcomes.
            </p>
          </div>

          <div className="control-cluster">
            <select
              aria-label="Target dispatch hour (UTC)"
              className="select-input"
              style={{ width: 138 }}
              value={targetHour}
              onChange={(e) => setTargetHour(Number(e.target.value))}
              disabled={running}
            >
              {Array.from({ length: 24 }).map((_, h) => (
                <option key={h} value={h}>
                  Target {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setPreferGemini((prev) => !prev)}
              disabled={running}
              title="Toggle Gemini structured JSON reasoning vs deterministic rule-based coordinator"
            >
              {preferGemini ? <Sparkles size={15} /> : <Cpu size={15} />}
              {preferGemini ? 'Gemini + Fallback' : 'Deterministic Only'}
            </button>

            <button
              type="button"
              className="btn btn-primary"
              onClick={handleRunNegotiation}
              disabled={running}
            >
              <Play size={15} />
              {running ? 'Negotiating...' : 'Run Negotiation'}
            </button>
          </div>
        </div>

        {history.length > 0 && (
          <div className="control-cluster">
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>History:</span>
            {history.slice(0, 8).map((item) => (
              <button
                key={item.id}
                type="button"
                className={`btn ${activeRound?.id === item.id ? 'btn-secondary' : 'btn-ghost'}`}
                style={{ minHeight: 32, padding: '4px 10px', fontSize: 12 }}
                onClick={() => setSelectedId(item.id)}
              >
                <span className="tabular">
                  {String(item.target_hour).padStart(2, '0')}:00 · {item.mode}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {loading ? (
        <PanelSkeleton rows={5} />
      ) : !activeRound ? (
        <section className="glass-panel">
          <div className="callout">
            No negotiation rounds have run yet. Choose a target dispatch hour above and click <strong>Run Negotiation</strong>.
          </div>
        </section>
      ) : (
        <>
          {/* Compact 3-Step Negotiation Timeline */}
          <section className="glass-panel" style={{ padding: '14px 20px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="status-tag cyan">1. Agent Bids</span>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  {activeRound.bids.length} site requests ({decision.total_requested_kwh.toFixed(1)} kWh)
                </span>
              </div>
              <ArrowRight size={15} color="#6b7280" />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="status-tag warning">2. Constraint Check</span>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  {decision.grid_capacity_kwh.toFixed(1)} kWh grid ceiling · {decision.conflicts_resolved} conflict(s) resolved
                </span>
              </div>
              <ArrowRight size={15} color="#6b7280" />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="status-tag success">3. Final Allocation</span>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  {decision.total_allocated_kwh.toFixed(1)} kWh cleared · Block #{activeRound.ledger_block_index}
                </span>
              </div>
            </div>
          </section>

          {/* Coordinator Summary KPIs */}
          <section className="kpi-strip">
            <div className="kpi-cell">
              <div className="kpi-label">Grid Capacity Ceiling</div>
              <div className="kpi-value">{decision.grid_capacity_kwh.toFixed(1)} kWh</div>
              <div className="kpi-hint">Hard per-slot constraint</div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Total Allocated</div>
              <div className="kpi-value" style={{ color: 'var(--accent-green)' }}>
                {decision.total_allocated_kwh.toFixed(1)} kWh
              </div>
              <div className="kpi-hint">
                Requested: {decision.total_requested_kwh.toFixed(1)} kWh
              </div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Peak Slot Load</div>
              <div className="kpi-value">{decision.peak_slot_load_kwh.toFixed(1)} kWh</div>
              <div className="kpi-hint">
                {decision.conflicts_resolved} conflict(s) resolved
              </div>
            </div>
            <div className="kpi-cell">
              <div className="kpi-label">Battery Discharge &amp; FL</div>
              <div className="kpi-value">{decision.total_battery_discharge_kwh.toFixed(1)} kWh</div>
              <div className="kpi-hint">
                {decision.fl_participants_count} / {activeRound.bids.length} sites opted into FL
              </div>
            </div>
          </section>

          {/* Coordinator Explanation Banner */}
          <section className="callout callout-success stack-md" style={{ gap: 8 }}>
            <div className="toolbar-row">
              <div className="control-cluster">
                <MessageSquare size={16} />
                <strong>Coordinator Resolution Summary</strong>
                <span className="status-tag cyan">
                  {activeRound.recommendation_source === 'gemini' || activeRound.mode === 'gemini'
                    ? 'Gemini AI Recommendation'
                    : 'Rule-Based Recommendation'}
                </span>
                {activeRound.validation && (
                  <span className={`status-tag ${activeRound.validation.passed ? 'success' : 'warning'}`}>
                    <ShieldCheck size={12} />
                    Deterministic Validation: {activeRound.validation.passed ? 'Passed' : 'Flagged'}
                  </span>
                )}
              </div>
              {activeRound.ledger_block_index != null && (
                <Link to="/ledger" className="status-tag success">
                  <ShieldCheck size={13} />
                  Audited at Block #{activeRound.ledger_block_index}
                </Link>
              )}
            </div>
            <p style={{ color: 'var(--text-primary)', fontSize: 14 }}>
              {activeRound.explanation}
            </p>
            {activeRound.validation && (
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Validated against {activeRound.validation.effective_capacity_kwh} kWh ceiling ·{' '}
                {activeRound.validation.accepted_count ?? 0} accepted ·{' '}
                {activeRound.validation.reduced_count ?? 0} reduced power ·{' '}
                {activeRound.validation.delayed_count ?? 0} delayed ·{' '}
                {activeRound.validation.rejected_count ?? 0} rejected
              </div>
            )}
          </section>

          {/* Live Bids + Capacity Bar Chart */}
          <section className="grid-2">
            <div className="glass-panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Agent Negotiation Log</h3>
                  <p className="panel-subtitle">
                    Structured bids submitted by each site agent prior to coordinator conflict resolution
                  </p>
                </div>
              </div>

              <div className="chat-log">
                {activeRound.bids.map((bid) => {
                  const meta = POLICY_META[bid.policy] || {
                    label: bid.policy,
                    tagClass: 'neutral',
                  };
                  return (
                    <article key={bid.node_id} className="bid-entry">
                      <div className="bid-entry-header">
                        <div className="control-cluster">
                          <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                            {bid.node_id}
                          </strong>
                          <span className={`status-tag ${meta.tagClass}`}>{meta.label}</span>
                        </div>
                        <span className="tabular" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          Priority {bid.priority_score.toFixed(2)}
                        </span>
                      </div>

                      <p style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>
                        &ldquo;{bid.reason}&rdquo;
                      </p>

                      <div className="bid-meta-row">
                        <span>
                          Slots:{' '}
                          <strong className="tabular">{bid.preferred_slots.join(', ')}</strong>
                        </span>
                        <span>
                          Request:{' '}
                          <strong className="tabular">{bid.requested_kwh.toFixed(1)} kWh</strong>
                        </span>
                        <span>
                          Discharge offer:{' '}
                          <strong className="tabular">
                            {bid.battery_discharge_offer_kwh.toFixed(1)} kWh
                          </strong>
                        </span>
                        <span>
                          FL:{' '}
                          <strong
                            style={{
                              color: bid.fl_participation
                                ? 'var(--accent-green)'
                                : 'var(--text-muted)',
                            }}
                          >
                            {bid.fl_participation ? 'Yes' : 'Deferred'}
                          </strong>
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>

            <div className="glass-panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Charging Allocation and Grid Headroom</h3>
                  <p className="panel-subtitle">
                    Hourly charging allocations stay within the available grid budget after building demand.
                  </p>
                </div>
              </div>

              <div style={{ width: '100%', height: 340 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={slotChartData} margin={{ top: 16, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid stroke="#e3e0d7" strokeDasharray="3 3" />
                    <XAxis dataKey="slot" stroke="#6b7280" tick={{ fontSize: 12 }} />
                    <YAxis stroke="#6b7280" tick={{ fontSize: 12 }} unit=" kWh" width={72} />
                    <Tooltip
                      contentStyle={{
                        background: '#ffffff',
                        border: '1px solid #d5d1c6',
                        borderRadius: 8,
                        color: '#181a1f',
                        fontSize: 12.5,
                      }}
                    />
                    <Legend />
                    <Bar dataKey="load" name="Allocated energy" fill="#245678" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="headroom" name="Available energy" fill="#829a78" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>

          {/* Final Conflict-Resolved Schedule */}
          <section className="glass-panel">
            <div className="panel-header">
              <div>
                <h3 className="panel-title">Conflict-Resolved Dispatch Schedule</h3>
                <p className="panel-subtitle">
                  Explicit per-site decision outcomes (Accepted, Reduced Power, Delayed, Rejected), assigned windows, and rationale
                </p>
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Site ID</th>
                    <th>Policy</th>
                    <th>Outcome</th>
                    <th>Assigned Slots</th>
                    <th className="num">Allocated</th>
                    <th className="num">Deferred</th>
                    <th className="num">Discharge</th>
                    <th>Coordinator Rationale</th>
                  </tr>
                </thead>
                <tbody>
                  {activeRound.schedule.map((entry) => {
                    const meta = POLICY_META[entry.policy] || {
                      label: entry.policy,
                      tagClass: 'neutral',
                    };
                    const outcome = OUTCOME_META[entry.status || (entry.deferred_kwh > 0 ? 'reduced_power' : 'accepted')] || {
                      label: 'Accepted',
                      tagClass: 'success',
                    };
                    return (
                      <tr key={entry.node_id}>
                        <td className="tabular" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                          {entry.node_id}
                        </td>
                        <td>
                          <span className={`status-tag ${meta.tagClass}`}>{meta.label}</span>
                        </td>
                        <td>
                          <span className={`status-tag ${outcome.tagClass}`}>{outcome.label}</span>
                        </td>
                        <td className="tabular">
                          {entry.assigned_slots.length > 0
                            ? entry.assigned_slots.map((slot) => {
                              const nextDay = Number(slot.slice(0, 2)) < activeRound.target_hour;
                              const label = nextDay ? `${slot} next day` : slot;
                              return entry.allocations_kwh
                                ? `${label} · ${entry.allocations_kwh[slot].toFixed(1)} kWh`
                                : label;
                            }).join(', ')
                            : 'None'}
                        </td>
                        <td className="num" style={{ color: 'var(--accent-green)' }}>
                          {entry.allocated_kwh.toFixed(1)} kWh
                        </td>
                        <td className="num">{entry.deferred_kwh.toFixed(1)} kWh</td>
                        <td className="num">{entry.battery_discharge_kwh.toFixed(1)} kWh</td>
                        <td style={{ fontSize: 12.5 }}>{entry.notes}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
