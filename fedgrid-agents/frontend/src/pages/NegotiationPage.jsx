import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  ReferenceLine,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { MessageSquare, Play, ShieldCheck, Sparkles, Cpu } from 'lucide-react';
import { extractApiError, getNegotiations, runNegotiation } from '../api/client';
import { useApp } from '../context/AppContext';
import EmptyState from '../components/EmptyState';
import { PanelSkeleton } from '../components/Skeleton';

const POLICY_META = {
  cost_first: { label: 'Cost first', tagClass: 'cyan' },
  green_first: { label: 'Green first', tagClass: 'success' },
  battery_preserving: { label: 'Battery preserving', tagClass: 'warning' },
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
    const totals = activeRound?.coordinator_decision?.slot_totals_kwh || {};
    return Object.entries(totals).map(([slot, load]) => ({
      slot,
      load: Number(load),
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
              Site agents submit bids shaped by their local policy; the Coordinator agent resolves peak conflicts under the grid capacity ceiling.
            </p>
          </div>

          <div className="control-cluster">
            <select
              aria-label="Target dispatch hour"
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
                <span className="status-tag cyan">mode: {activeRound.mode}</span>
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
          </section>

          {/* Live Chat-Style Bids + Capacity Bar Chart */}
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
                  <h3 className="panel-title">Per-Slot Grid Load vs Capacity</h3>
                  <p className="panel-subtitle">
                    Verifies every resolved dispatch slot stays within the {decision.grid_capacity_kwh.toFixed(1)} kWh limit
                  </p>
                </div>
              </div>

              <div style={{ width: '100%', height: 340 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={slotChartData} margin={{ top: 16, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="slot" stroke="#94a3b8" tick={{ fontSize: 12 }} />
                    <YAxis stroke="#94a3b8" tick={{ fontSize: 12 }} unit=" kWh" width={72} />
                    <Tooltip
                      contentStyle={{
                        background: '#0d1422',
                        border: '1px solid rgba(148,163,184,0.28)',
                        borderRadius: 8,
                        fontSize: 12.5,
                      }}
                    />
                    <ReferenceLine
                      y={decision.grid_capacity_kwh}
                      stroke="#f43f5e"
                      strokeDasharray="5 4"
                      label={{
                        value: `Cap ${decision.grid_capacity_kwh} kWh`,
                        fill: '#fda4af',
                        fontSize: 11.5,
                        position: 'insideTopRight',
                      }}
                    />
                    <Bar dataKey="load" name="Scheduled Load (kWh)" fill="#22d3ee" radius={[4, 4, 0, 0]} />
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
                  Final per-site charging windows, deferred demand, battery discharge, and FL participation
                </p>
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Site ID</th>
                    <th>Policy</th>
                    <th>Assigned Slots</th>
                    <th className="num">Allocated</th>
                    <th className="num">Deferred</th>
                    <th className="num">Discharge</th>
                    <th>FL Opt-In</th>
                    <th>Coordinator Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {activeRound.schedule.map((entry) => {
                    const meta = POLICY_META[entry.policy] || {
                      label: entry.policy,
                      tagClass: 'neutral',
                    };
                    return (
                      <tr key={entry.node_id}>
                        <td className="tabular" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                          {entry.node_id}
                        </td>
                        <td>
                          <span className={`status-tag ${meta.tagClass}`}>{meta.label}</span>
                        </td>
                        <td className="tabular">
                          {entry.assigned_slots.length > 0 ? entry.assigned_slots.join(', ') : 'Deferred'}
                        </td>
                        <td className="num" style={{ color: 'var(--accent-green)' }}>
                          {entry.allocated_kwh.toFixed(1)} kWh
                        </td>
                        <td className="num">{entry.deferred_kwh.toFixed(1)} kWh</td>
                        <td className="num">{entry.battery_discharge_kwh.toFixed(1)} kWh</td>
                        <td>
                          <span className={`status-tag ${entry.fl_participation ? 'success' : 'neutral'}`}>
                            {entry.fl_participation ? 'Participating' : 'Opted out'}
                          </span>
                        </td>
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
