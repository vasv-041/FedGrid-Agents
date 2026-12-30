import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  Blocks,
} from 'lucide-react';
import {
  extractApiError,
  getLedgerChain,
  resetLedgerChain,
  tamperLedgerBlock,
  verifyLedgerChain,
} from '../api/client';
import { useApp } from '../context/AppContext';
import { PanelSkeleton } from '../components/Skeleton';

const TYPE_TAG_CLASS = {
  GENESIS: 'neutral',
  MODEL_UPDATE: 'cyan',
  NEGOTIATION_DECISION: 'success',
  ENERGY_TRANSACTION: 'warning',
};

function shortHash(value) {
  if (!value) return '—';
  if (value.length <= 18) return value;
  return `${value.slice(0, 10)}...${value.slice(-6)}`;
}

export default function LedgerPage() {
  const { addToast } = useApp();

  const [chainData, setChainData] = useState(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [verification, setVerification] = useState(null);
  const [staleAfterTamper, setStaleAfterTamper] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [ledgerOfflineError, setLedgerOfflineError] = useState('');

  const loadChainAndVerify = useCallback(async () => {
    setLoading(true);
    setLedgerOfflineError('');
    try {
      const [chain, verify] = await Promise.all([getLedgerChain(), verifyLedgerChain()]);
      setChainData(chain);
      setVerification(verify);
      setStaleAfterTamper(false);
      if (chain?.blocks?.length > 0) {
        setSelectedIndex((prev) =>
          prev >= 0 && prev < chain.blocks.length ? prev : chain.blocks.length - 1
        );
      }
    } catch (err) {
      const msg = extractApiError(err, 'Unable to reach ledger-service (port 8080).').message;
      setLedgerOfflineError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadChainAndVerify();
  }, [loadChainAndVerify]);

  async function handleVerifyChain() {
    setBusyAction('verify');
    try {
      const verify = await verifyLedgerChain();
      setVerification(verify);
      setStaleAfterTamper(false);
      if (verify.valid) {
        addToast('success', 'Blockchain integrity verified', verify.reason);
      } else {
        addToast(
          'error',
          `Tampering detected at Block #${verify.first_invalid_index}`,
          verify.reason
        );
      }
    } catch (err) {
      addToast('error', 'Verification failed', extractApiError(err).message);
    } finally {
      setBusyAction('');
    }
  }

  async function handleTamperBlock(index) {
    setBusyAction('tamper');
    try {
      await tamperLedgerBlock(index);
      const updatedChain = await getLedgerChain();
      setChainData(updatedChain);
      setStaleAfterTamper(true);
      setVerification(null);
      addToast(
        'error',
        `Demo tamper applied to Block #${index}`,
        'Payload altered without updating SHA-256 hash. Click "Verify Chain" to detect.'
      );
    } catch (err) {
      addToast('error', 'Tamper action failed', extractApiError(err).message);
    } finally {
      setBusyAction('');
    }
  }

  async function handleResetChain() {
    setBusyAction('reset');
    try {
      await resetLedgerChain();
      setSelectedIndex(0);
      await loadChainAndVerify();
      addToast('success', 'Ledger reset to Genesis', 'Clean PoA genesis block restored.');
    } catch (err) {
      addToast('error', 'Reset failed', extractApiError(err).message);
    } finally {
      setBusyAction('');
    }
  }

  const blocks = chainData?.blocks || [];
  const validators = chainData?.validators || [];
  const selectedBlock = blocks.find((b) => b.index === selectedIndex) || blocks[0] || null;
  const invalidSet = new Set(verification?.invalid_indices || []);

  if (loading && !chainData) {
    return <PanelSkeleton rows={6} />;
  }

  if (ledgerOfflineError) {
    return (
      <div className="glass-panel stack-md">
        <div className="callout callout-danger">
          <strong>Ledger service unreachable:</strong> {ledgerOfflineError}
        </div>
        <div>
          <button type="button" className="btn btn-secondary" onClick={loadChainAndVerify}>
            <RefreshCw size={15} />
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack-lg">
      {/* Toolbar */}
      <section className="glass-panel stack-md">
        <div className="toolbar-row">
          <div>
            <h2 className="panel-title">Proof-of-Authority Blockchain Explorer</h2>
            <p className="panel-subtitle">
              Immutable SHA-256 hash-chained blocks auditing federated model-update hashes and coordinator dispatch decisions (raw data never touches the chain).
            </p>
          </div>
          <div className="control-cluster">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleVerifyChain}
              disabled={busyAction !== ''}
            >
              <ShieldCheck size={15} />
              {busyAction === 'verify' ? 'Verifying...' : 'Verify Chain'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={loadChainAndVerify}
              disabled={busyAction !== ''}
            >
              <RefreshCw size={15} />
              Refresh
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleResetChain}
              disabled={busyAction !== ''}
            >
              <RotateCcw size={15} />
              Reset Chain
            </button>
          </div>
        </div>

        <div className="bid-meta-row">
          <span>
            <Blocks size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
            Chain Length: <strong className="tabular">{blocks.length}</strong> block(s)
          </span>
          <span>
            Authorized PoA Validators:{' '}
            <strong className="tabular">{validators.join(', ') || 'None configured'}</strong>
          </span>
        </div>
      </section>

      {/* Verification Status Banner */}
      {staleAfterTamper && !verification && (
        <section className="callout callout-warning toolbar-row" role="status">
          <div className="control-cluster">
            <AlertTriangle size={18} />
            <div>
              <strong>Payload mutated for tampering demonstration.</strong>{' '}
              <span>Click Verify Chain to run full SHA-256 linkage and PoA signature audit.</span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleVerifyChain}
            disabled={busyAction !== ''}
          >
            Run Audit Now
          </button>
        </section>
      )}

      {verification && (
        <section
          className={`callout ${verification.valid ? 'callout-success' : 'callout-danger'}`}
          role="status"
        >
          <div className="control-cluster" style={{ marginBottom: 4 }}>
            {verification.valid ? <ShieldCheck size={18} /> : <ShieldAlert size={18} />}
            <strong>
              {verification.valid
                ? `Chain Integrity Valid (${verification.total_blocks} blocks verified)`
                : `Chain Verification Failed — First Invalid Block #${verification.first_invalid_index}`}
            </strong>
          </div>
          <p style={{ fontSize: 13.5 }}>{verification.reason}</p>
        </section>
      )}

      {/* Split Explorer: Block List + Block Detail */}
      <section className="ledger-grid">
        <div className="glass-panel">
          <div className="panel-header">
            <div>
              <h3 className="panel-title">Block Chain</h3>
              <p className="panel-subtitle">Select any block to inspect its payload and hashes</p>
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Index</th>
                  <th>Type</th>
                  <th>Validator</th>
                  <th>Hash</th>
                  <th>Prev Hash</th>
                  <th>Audit</th>
                </tr>
              </thead>
              <tbody>
                {blocks.map((block) => {
                  const isSelected = selectedBlock?.index === block.index;
                  const isInvalid = invalidSet.has(block.index);
                  const typeClass = TYPE_TAG_CLASS[block.type] || 'neutral';
                  return (
                    <tr
                      key={block.index}
                      className={`clickable-row ${isSelected ? 'row-selected' : ''} ${
                        isInvalid ? 'row-invalid' : ''
                      }`}
                      onClick={() => setSelectedIndex(block.index)}
                    >
                      <td className="tabular" style={{ fontWeight: 600 }}>
                        #{block.index}
                      </td>
                      <td>
                        <span className={`status-tag ${typeClass}`}>{block.type}</span>
                      </td>
                      <td className="tabular" style={{ fontSize: 12.5 }}>
                        {block.validator_id}
                      </td>
                      <td className="tabular" style={{ fontSize: 12 }}>
                        {shortHash(block.hash)}
                      </td>
                      <td className="tabular" style={{ fontSize: 12 }}>
                        {shortHash(block.previous_hash)}
                      </td>
                      <td>
                        {verification ? (
                          isInvalid ? (
                            <span className="status-tag danger">Invalid</span>
                          ) : (
                            <span className="status-tag success">Valid</span>
                          )
                        ) : (
                          <span className="status-tag neutral">Pending</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Block Detail Inspector */}
        <div className="glass-panel stack-md">
          {selectedBlock ? (
            <>
              <div className="panel-header" style={{ marginBottom: 4 }}>
                <div>
                  <h3 className="panel-title">Block #{selectedBlock.index} Detail</h3>
                  <p className="panel-subtitle tabular" style={{ fontSize: 12.5 }}>
                    {selectedBlock.timestamp}
                  </p>
                </div>
                <span className={`status-tag ${TYPE_TAG_CLASS[selectedBlock.type] || 'neutral'}`}>
                  {selectedBlock.type}
                </span>
              </div>

              <div className="stack-md" style={{ gap: 10, fontSize: 12.5 }}>
                <div>
                  <div style={{ color: 'var(--text-muted)', marginBottom: 3 }}>Validator ID</div>
                  <div className="tabular" style={{ color: 'var(--text-primary)' }}>
                    {selectedBlock.validator_id}
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--text-muted)', marginBottom: 3 }}>SHA-256 Block Hash</div>
                  <div className="tabular" style={{ wordBreak: 'break-all', color: 'var(--accent-cyan)' }}>
                    {selectedBlock.hash}
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--text-muted)', marginBottom: 3 }}>Previous Block Hash</div>
                  <div className="tabular" style={{ wordBreak: 'break-all', color: 'var(--text-secondary)' }}>
                    {selectedBlock.previous_hash}
                  </div>
                </div>
              </div>

              <div>
                <div className="field-label">Committed Payload (JSON)</div>
                <pre className="code-block">
                  {JSON.stringify(selectedBlock.payload, null, 2)}
                </pre>
              </div>

              <div
                style={{
                  paddingTop: 12,
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 230 }}>
                  Demo tamper mutates this block&apos;s payload on disk without recomputing its hash.
                </span>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => handleTamperBlock(selectedBlock.index)}
                  disabled={busyAction !== ''}
                >
                  <AlertTriangle size={14} />
                  Tamper Block #{selectedBlock.index}
                </button>
              </div>
            </>
          ) : (
            <div className="callout">Select a block from the table to inspect its payload.</div>
          )}
        </div>
      </section>
    </div>
  );
}
