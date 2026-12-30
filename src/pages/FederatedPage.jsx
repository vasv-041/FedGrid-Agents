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
import { Play, Layers, RotateCcw, ShieldCheck, Cpu, AlertCircle } from 'lucide-react';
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
        `Round #${roundRes.round_number} (${roundRes.model_version || `v${roundRes.round_number}`}) aggregated`,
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
        latest ? `Global MAE reached ${latest.global_mae} kWh (${latest.model_version || `v${latest.round_number}`})` : 'Metrics updated'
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
      addToast('success', 'FL history reset', 'Global weights cleared back to initial untrained baseline.');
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

  const excludedMap = useMemo(() => {
    const map = {};
    (latestRound?.excluded_participants || []).forEach((item) => {
      map[item.node_id] = item.reason;
    });
    return map;
  }, [latestRound]);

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
    return [
      {
        strategy: 'Local-Only',
        MAE: Number((baselines?.local_only_mae ?? 0).toFixed(3)),
        RMSE: Number((baselines?.local_only_rmse ?? 0).toFixed(3)),
      },
      ...(latestRound ? [{
        strategy: 'Federated (FedAvg)',
        MAE: Number(latestRound.global_mae.toFixed(3)),
        RMSE: Number(latestRound.global_rmse.toFixed(3)),
      }] : []),
      {
        strategy: 'Centralized',
        MAE: Number((baselines?.centralized_mae ?? 0).toFixed(3)),
        RMSE: Number((baselines?.centralized_rmse ?? 0).toFixed(3)),
      },
      ...(baselines?.persistence_mae != null ? [{
        strategy: 'Persistence',
        MAE: Number(baselines.persistence_mae.toFixed(3)),
        RMSE: Number(baselines.persistence_rmse.toFixed(3)),
      }] : []),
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

  const maeImprovementPct =
    latestRound && latestRound.prev_global_mae > 0
      ? ((latestRound.prev_global_mae - latestRound.global_mae) / latestRound.prev_global_mae) * 100
      : null;

  return (
    <div className="stack-lg">
      {/* Control Panel */}
      <section className="glass-panel stack-md">
        <div className="toolbar-row">
          <div>
            <h2 className="panel-title">Federated Demand Forecaster (FedAvg)</h2>
            <p className="panel-subtitle">
              Each site trains a ridge regression demand model strictly on its isolated local partition (<code>partition://node_id</code>); FedAvg combines parameter vectors. The ledger records model hashes and metrics.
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
          <div className="kpi-label">Model Version &amp; Rounds</div>
          <div className="kpi-value">
            {latestRound ? `${latestRound.model_version || `v${latestRound.round_number}`} · R${rounds.length}` : 'Not trained'}
          </div>
          <div className="kpi-hint">
            {latestRound
              ? `${latestRound.participants.length} included · ${latestRound.excluded_participants?.length || 0} excluded`
              : '0 rounds executed'}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Global Model MAE</div>
          <div className="kpi-value" style={{ color: 'var(--accent-green)' }}>
            {latestRound ? `${latestRound.global_mae.toFixed(3)} kWh` : 'Not trained'}
          </div>
          <div className="kpi-hint">
            {latestRound && maeImprovementPct !== null
              ? `Before: ${latestRound.prev_global_mae.toFixed(3)} kWh (${maeImprovementPct >= 0 ? '-' : '+'}${Math.abs(maeImprovementPct).toFixed(1)}%)`
              : `Centralized baseline: ${baselines ? `${baselines.centralized_mae.toFixed(3)} kWh` : '—'}`}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Global Model RMSE</div>
          <div className="kpi-value">
            {latestRound ? `${latestRound.global_rmse.toFixed(3)} kWh` : 'Not trained'}
          </div>
          <div className="kpi-hint">
            Local-only avg MAE: {baselines ? `${baselines.local_only_mae.toFixed(3)} kWh` : '—'}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Parameter Payloads Shared</div>
          <div className="kpi-value">{formatBytes(totalCommBytes)}</div>
          <div className="kpi-hint">
            {latestRound?.ledger_block_index != null
              ? `Audited at Block #${latestRound.ledger_block_index}`
              : 'Parameter vectors sent to FedAvg'}
          </div>
        </div>
      </section>

      {latestRound?.excluded_participants?.length > 0 && (
        <section className="callout callout-warning" style={{ fontSize: 13 }}>
          <AlertCircle size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          <strong>Excluded sites in Round #{latestRound.round_number}:</strong>{' '}
          {latestRound.excluded_participants.map((ex) => `${ex.node_id} (${ex.reason})`).join('; ')}
        </section>
      )}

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
                  Not trained yet. Run at least 1 FedAvg round to plot real round-by-round MAE convergence.
                </div>
              ) : (
                <div style={{ width: '100%', height: 280 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={convergenceData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                      <CartesianGrid stroke="#e3e0d7" strokeDasharray="3 3" />
                      <XAxis dataKey="round" stroke="#6b7280" tick={{ fontSize: 12 }} />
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
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line
                        type="monotone"
                        dataKey="federatedMae"
                        name="Federated (FedAvg) MAE"
                        stroke="#15803d"
                        strokeWidth={2.5}
                        dot={{ r: 3 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="localOnlyMae"
                        name="Local-Only Baseline MAE"
                        stroke="#b45309"
                        strokeWidth={1.8}
                        strokeDasharray="4 4"
                        dot={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="centralizedMae"
                        name="Centralized Baseline MAE"
                        stroke="#2563eb"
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
                    <CartesianGrid stroke="#e3e0d7" strokeDasharray="3 3" />
                    <XAxis dataKey="strategy" stroke="#6b7280" tick={{ fontSize: 12 }} />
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
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="MAE" name="MAE (kWh)" fill="#15803d" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="RMSE" name="RMSE (kWh)" fill="#2563eb" radius={[4, 4, 0, 0]} />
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
                    <th>Local Status</th>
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
                    const excludeReason = excludedMap[node.id];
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
                            participated ? (
                              <span className="status-tag success">Included</span>
                            ) : (
                              <span className="status-tag warning" title={excludeReason || 'Excluded'}>
                                Excluded
                              </span>
                            )
                          ) : (
                            <span className="status-tag neutral">Not trained</span>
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
                    Round #{modelInfo.round_number} ({latestRound?.model_version || `v${modelInfo.round_number}`}) parameter vector audited on the PoA blockchain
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
