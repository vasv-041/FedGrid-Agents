import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { Play, Layers, RotateCcw, ShieldCheck, Cpu } from 'lucide-react';
import {
  extractApiError,
  getFlMetrics,
  getFlModel,
  resetFlRounds,
  runFlRound,
  runFlRounds,
} from '../api/client';
import { useApp } from '../context/AppContext';
import EmptyState from '../components/EmptyState';
import { PanelSkeleton } from '../components/Skeleton';

const POLICY_LABELS = {
  cost_first: 'Cost first',
  green_first: 'Green first',
  battery_preserving: 'Battery preserving',
};

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(2)} KB`;
}

export default function FederatedPage() {
  const { environment, loadingEnv, addToast } = useApp();

  const nodes = environment?.nodes || [];

  const [selectedParticipants, setSelectedParticipants] = useState([]);
  const [batchRounds, setBatchRounds] = useState(5);
  const [metrics, setMetrics] = useState(null);
  const [modelInfo, setModelInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);

  // Sync participant checklist when environment loads or changes
  useEffect(() => {
    if (nodes.length > 0) {
      setSelectedParticipants(nodes.map((n) => n.id));
    } else {
      setSelectedParticipants([]);
    }
  }, [nodes]);

  const fetchFlState = useCallback(async () => {
    if (!environment?.initialized) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const metricsData = await getFlMetrics();
      setMetrics(metricsData);
      if (metricsData?.rounds?.length > 0) {
        try {
          const model = await getFlModel();
          setModelInfo(model);
        } catch (_err) {
          setModelInfo(null);
        }
      } else {
        setModelInfo(null);
      }
    } catch (err) {
      addToast('error', 'Failed to load FL metrics', extractApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [environment?.initialized, addToast]);

  useEffect(() => {
    fetchFlState();
  }, [fetchFlState]);

  function toggleParticipant(nodeId) {
    setSelectedParticipants((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
    );
  }

  async function handleRunSingle() {
    if (selectedParticipants.length === 0) {
      addToast('error', 'Select at least one site', 'FedAvg requires at least 1 participating node.');
      return;
    }
    setRunning(true);
    try {
      const roundRes = await runFlRound({ participants: selectedParticipants });
      addToast(
        'success',
        `Round #${roundRes.round_number} aggregated`,
        `Global MAE ${roundRes.global_mae} kWh · Model hash ${roundRes.model_hash.slice(0, 12)}...`
      );
      await fetchFlState();
    } catch (err) {
      addToast('error', 'FL round failed', extractApiError(err).message);
    } finally {
      setRunning(false);
    }
  }

  async function handleRunBatch() {
    if (selectedParticipants.length === 0) {
      addToast('error', 'Select at least one site', 'FedAvg requires at least 1 participating node.');
      return;
    }
    setRunning(true);
    try {
      const res = await runFlRounds({
        rounds: Number(batchRounds) || 5,
        participants: selectedParticipants,
      });
      const latest = res?.latest_round;
      addToast(
        'success',
        `Completed ${batchRounds} FedAvg rounds`,
        latest ? `Global MAE reached ${latest.global_mae} kWh` : 'Metrics updated'
      );
      await fetchFlState();
    } catch (err) {
      addToast('error', 'Batch FL training failed', extractApiError(err).message);
    } finally {
      setRunning(false);
    }
  }

  async function handleResetFl() {
    setRunning(true);
    try {
      await resetFlRounds();
      setModelInfo(null);
      addToast('success', 'FL history reset', 'Global weights cleared back to initial baseline.');
      await fetchFlState();
    } catch (err) {
      addToast('error', 'Reset failed', extractApiError(err).message);
    } finally {
      setRunning(false);
    }
  }

  const rounds = metrics?.rounds || [];
  const latestRound = metrics?.latest_round || null;
  const baselines = metrics?.baselines || null;

  const totalCommBytes = useMemo(
    () => rounds.reduce((sum, r) => sum + Number(r.update_bytes || 0), 0),
    [rounds]
  );

  const convergenceData = useMemo(
    () =>
      rounds.map((r) => ({
        round: `R${r.round_number}`,
        federatedMae: Number(r.global_mae),
        localOnlyMae: Number(r.local_avg_mae),
        centralizedMae: Number(r.centralized_mae),
        federatedRmse: Number(r.global_rmse),
      })),
    [rounds]
  );

  const comparisonData = useMemo(() => {
    if (!baselines && !latestRound) return [];
    const fedMae = latestRound ? latestRound.global_mae : baselines?.local_only_mae || 0;
    const fedRmse = latestRound ? latestRound.global_rmse : baselines?.local_only_rmse || 0;
    return [
      {
        strategy: 'Local-Only',
        MAE: Number((baselines?.local_only_mae ?? 0).toFixed(3)),
        RMSE: Number((baselines?.local_only_rmse ?? 0).toFixed(3)),
      },
      {
        strategy: 'Federated (FedAvg)',
        MAE: Number(fedMae.toFixed(3)),
        RMSE: Number(fedRmse.toFixed(3)),
      },
      {
        strategy: 'Centralized',
        MAE: Number((baselines?.centralized_mae ?? 0).toFixed(3)),
        RMSE: Number((baselines?.centralized_rmse ?? 0).toFixed(3)),
      },
    ];
  }, [baselines, latestRound]);

  const featureRows = useMemo(() => {
    if (!modelInfo?.feature_names || !modelInfo?.weights) return [];
    return modelInfo.feature_names.map((name, idx) => ({
      name,
      weight: modelInfo.weights[idx] ?? 0,
    }));
  }, [modelInfo]);

  if (loadingEnv) {
    return <PanelSkeleton rows={5} />;
  }

  if (!environment?.initialized) {
    return (
      <EmptyState
        title="No site partitions ready for federated training"
        description="Upload a city energy CSV first so each site initializes its own isolated local dataset partition."
      />
    );
  }

  return (
    <div className="stack-lg">
      {/* Control Panel */}
      <section className="glass-panel stack-md">
        <div className="toolbar-row">
          <div>
            <h2 className="panel-title">Federated Demand Forecaster (FedAvg)</h2>
            <p className="panel-subtitle">
              Each site trains a ridge regression demand model strictly on its own SQLite partition; only parameter vectors and SHA-256 weight hashes leave the site.
            </p>
          </div>
          <div className="control-cluster">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleRunSingle}
              disabled={running}
            >
              <Play size={15} />
              Run 1 Round
            </button>

            <div className="control-cluster">
              <select
                aria-label="Number of rounds"
                className="select-input"
                style={{ width: 112 }}
                value={batchRounds}
                onChange={(e) => setBatchRounds(Number(e.target.value))}
                disabled={running}
              >
                <option value={3}>3 rounds</option>
                <option value={5}>5 rounds</option>
                <option value={10}>10 rounds</option>
                <option value={15}>15 rounds</option>
              </select>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleRunBatch}
                disabled={running}
              >
                <Layers size={15} />
                Run {batchRounds} Rounds
              </button>
            </div>

            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleResetFl}
              disabled={running || rounds.length === 0}
            >
              <RotateCcw size={15} />
              Reset FL
            </button>
          </div>
        </div>

        {/* Participant Filter */}
        <div>
          <span className="field-label" style={{ marginBottom: 8 }}>
            Participating Sites ({selectedParticipants.length} of {nodes.length} selected)
          </span>
          <div className="checkbox-grid">
            {nodes.map((node) => {
              const checked = selectedParticipants.includes(node.id);
              return (
                <label
                  key={node.id}
                  className={`checkbox-item ${checked ? 'checked' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleParticipant(node.id)}
                    disabled={running}
                  />
                  <span className="tabular">{node.id}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
                    ({POLICY_LABELS[node.policy] || node.policy})
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      </section>

      {/* KPI Strip */}
      <section className="kpi-strip" aria-label="Federated learning telemetry">
        <div className="kpi-cell">
          <div className="kpi-label">Completed Rounds</div>
          <div className="kpi-value">{rounds.length}</div>
          <div className="kpi-hint">
            {latestRound
              ? `${latestRound.participants.length} sites in latest round`
              : 'No rounds executed yet'}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Global MAE (FedAvg)</div>
          <div className="kpi-value" style={{ color: 'var(--accent-green)' }}>
            {latestRound ? `${latestRound.global_mae.toFixed(3)} kWh` : '—'}
          </div>
          <div className="kpi-hint">
            Centralized ceiling: {baselines ? `${baselines.centralized_mae.toFixed(3)} kWh` : '—'}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Global RMSE</div>
          <div className="kpi-value">
            {latestRound ? `${latestRound.global_rmse.toFixed(3)} kWh` : '—'}
          </div>
          <div className="kpi-hint">
            Local-only avg MAE: {baselines ? `${baselines.local_only_mae.toFixed(3)} kWh` : '—'}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Cumulative Payload</div>
          <div className="kpi-value">{formatBytes(totalCommBytes)}</div>
          <div className="kpi-hint">
            {latestRound?.ledger_block_index != null
              ? `Latest audited at Block #${latestRound.ledger_block_index}`
              : 'Weight vectors only (no raw kWh)'}
          </div>
        </div>
      </section>

      {loading ? (
        <PanelSkeleton rows={5} />
      ) : (
        <>
          {/* Charts */}
          <section className="grid-2">
            <div className="glass-panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Convergence Curve Across Rounds</h3>
                  <p className="panel-subtitle">
                    Global FedAvg MAE compared against local-only and centralized baselines
                  </p>
                </div>
              </div>

              {convergenceData.length === 0 ? (
                <div className="callout">
                  Run at least 1 FedAvg round to plot round-by-round MAE convergence.
                </div>
              ) : (
                <div style={{ width: '100%', height: 280 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={convergenceData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                      <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                      <XAxis dataKey="round" stroke="#94a3b8" tick={{ fontSize: 12 }} />
                      <YAxis stroke="#94a3b8" tick={{ fontSize: 12 }} unit=" kWh" width={72} />
                      <Tooltip
                        contentStyle={{
                          background: '#0d1422',
                          border: '1px solid rgba(148,163,184,0.28)',
                          borderRadius: 8,
                          fontSize: 12.5,
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line
                        type="monotone"
                        dataKey="federatedMae"
                        name="Federated (FedAvg) MAE"
                        stroke="#00e5a0"
                        strokeWidth={2.5}
                        dot={{ r: 3 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="localOnlyMae"
                        name="Local-Only Baseline MAE"
                        stroke="#f59e0b"
                        strokeWidth={1.8}
                        strokeDasharray="4 4"
                        dot={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="centralizedMae"
                        name="Centralized Baseline MAE"
                        stroke="#22d3ee"
                        strokeWidth={1.8}
                        strokeDasharray="6 3"
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="glass-panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Federated vs Local-Only vs Centralized</h3>
                  <p className="panel-subtitle">
                    Holdout evaluation error comparing privacy-preserving FedAvg with local and pooled models
                  </p>
                </div>
              </div>

              <div style={{ width: '100%', height: 280 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={comparisonData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="strategy" stroke="#94a3b8" tick={{ fontSize: 12 }} />
                    <YAxis stroke="#94a3b8" tick={{ fontSize: 12 }} unit=" kWh" width={72} />
                    <Tooltip
                      contentStyle={{
                        background: '#0d1422',
                        border: '1px solid rgba(148,163,184,0.28)',
                        borderRadius: 8,
                        fontSize: 12.5,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="MAE" name="MAE (kWh)" fill="#00e5a0" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="RMSE" name="RMSE (kWh)" fill="#22d3ee" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>

          {/* Per-node breakdown */}
          <section className="glass-panel">
            <div className="panel-header">
              <div>
                <h3 className="panel-title">Per-Site Local Validation Metrics</h3>
                <p className="panel-subtitle">
                  Evaluated privately on each node&apos;s chronological holdout split without centralizing raw consumption rows
                </p>
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Site ID</th>
                    <th>Status</th>
                    <th className="num">Train / Test</th>
                    <th className="num">Local-Only MAE</th>
                    <th className="num">Federated MAE</th>
                    <th className="num">Federated RMSE</th>
                    <th className="num">Delta vs Local</th>
                  </tr>
                </thead>
                <tbody>
                  {nodes.map((node) => {
                    const localMetric = baselines?.per_node_local_error?.[node.id];
                    const fedMetric = latestRound?.per_node_error?.[node.id];
                    const participated = latestRound?.participants?.includes(node.id);
                    const delta =
                      localMetric && fedMetric && localMetric.mae > 0
                        ? ((localMetric.mae - fedMetric.mae) / localMetric.mae) * 100
                        : null;

                    return (
                      <tr key={node.id}>
                        <td className="tabular" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                          {node.id}
                        </td>
                        <td>
                          {latestRound ? (
                            <span className={`status-tag ${participated ? 'success' : 'neutral'}`}>
                              {participated ? 'Included' : 'Skipped'}
                            </span>
                          ) : (
                            <span className="status-tag neutral">Pending</span>
                          )}
                        </td>
                        <td className="num">
                          {localMetric
                            ? `${localMetric.train_samples} / ${localMetric.test_samples}`
                            : '—'}
                        </td>
                        <td className="num">
                          {localMetric ? `${localMetric.mae.toFixed(3)} kWh` : '—'}
                        </td>
                        <td className="num" style={{ color: 'var(--text-primary)' }}>
                          {fedMetric ? `${fedMetric.mae.toFixed(3)} kWh` : '—'}
                        </td>
                        <td className="num">
                          {fedMetric ? `${fedMetric.rmse.toFixed(3)} kWh` : '—'}
                        </td>
                        <td
                          className="num"
                          style={{
                            color:
                              delta == null
                                ? 'var(--text-muted)'
                                : delta >= 0
                                  ? 'var(--accent-green)'
                                  : 'var(--status-warning)',
                          }}
                        >
                          {delta == null
                            ? '—'
                            : `${delta >= 0 ? '-' : '+'}${Math.abs(delta).toFixed(1)}%`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Global Model Artifact & Ledger Proof */}
          {modelInfo && (
            <section className="glass-panel stack-md">
              <div className="panel-header" style={{ marginBottom: 4 }}>
                <div>
                  <h3 className="panel-title">Global Model Parameters &amp; Hash</h3>
                  <p className="panel-subtitle">
                    Round #{modelInfo.round_number} aggregated parameter vector audited on the PoA blockchain
                  </p>
                </div>
                <span className="status-tag cyan">
                  <ShieldCheck size={13} />
                  {modelInfo.model_hash.slice(0, 16)}...
                </span>
              </div>

              <div className="bid-meta-row">
                <span>
                  <Cpu size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                  Bias: <strong className="tabular">{modelInfo.bias.toFixed(5)}</strong>
                </span>
                <span>
                  Target Scale: <strong className="tabular">{modelInfo.target_scale_kwh} kWh</strong>
                </span>
                <span>
                  Full SHA-256: <code className="tabular">{modelInfo.model_hash}</code>
                </span>
              </div>

              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Feature Name</th>
                      <th className="num">Aggregated Weight</th>
                    </tr>
                  </thead>
                  <tbody>
                    {featureRows.map((row) => (
                      <tr key={row.name}>
                        <td className="tabular">{row.name}</td>
                        <td className="num">{Number(row.weight).toFixed(6)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
