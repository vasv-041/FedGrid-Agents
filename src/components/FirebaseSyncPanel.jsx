import React, { useCallback, useEffect, useState } from 'react';
import { Cloud, CloudUpload, ExternalLink, LogOut, RefreshCw } from 'lucide-react';
import { useFirebase } from '../context/FirebaseContext';
import { useApp } from '../context/AppContext';
import { firebaseProjectInfo, isQuotaExceededMessage } from '../firebase/config';
import {
  loadDatasetsFromFirestore,
  loadStationsFromFirestore,
  loadSyncStatusFromFirestore,
  pushAllDatasetsToFirestore,
} from '../firebase/syncService';

export default function FirebaseSyncPanel({ compact = false }) {
  const {
    authReady,
    firebaseUser,
    isFirebaseAdmin,
    signingIn,
    firebaseError,
    signInWithGoogle,
    signOutFirebase,
  } = useFirebase();
  const { addToast } = useApp();

  const [syncMeta, setSyncMeta] = useState(null);
  const [cloudStations, setCloudStations] = useState([]);
  const [cloudDatasets, setCloudDatasets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [quotaHit, setQuotaHit] = useState(false);

  const loadCloudState = useCallback(async () => {
    setLoading(true);
    setErrorMessage('');
    try {
      const [meta, stations, datasets] = await Promise.all([
        loadSyncStatusFromFirestore().catch(() => null),
        loadStationsFromFirestore().catch(() => []),
        loadDatasetsFromFirestore().catch(() => []),
      ]);
      setSyncMeta(meta);
      setCloudStations(stations);
      setCloudDatasets(datasets);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      setQuotaHit(isQuotaExceededMessage(raw));
      setErrorMessage('Could not read Firebase Firestore status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCloudState();
  }, [loadCloudState]);

  const handlePushDatasets = async () => {
    let activeUser = firebaseUser;
    if (!activeUser) {
      activeUser = await signInWithGoogle();
      if (!activeUser) return;
    }

    setSyncing(true);
    setErrorMessage('');
    setStatusMessage('');
    setQuotaHit(false);
    try {
      const result = await pushAllDatasetsToFirestore(activeUser);
      setSyncMeta(result);
      setStatusMessage(
        `Synced ${result.stationCount} EV stations (${result.bayCount} bays), ${result.datasetCount} datasets, ${result.nodeCount} site nodes, and ${result.frameCount} hourly simulation frames to Firestore.`
      );
      addToast('success', 'Datasets pushed to Firebase', `${result.stationCount} stations · ${result.datasetCount} datasets`);
      await loadCloudState();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const isQuota = isQuotaExceededMessage(raw);
      setQuotaHit(isQuota);
      if (isQuota) {
        setErrorMessage('Firestore free daily quota exceeded. Quota resets at midnight Pacific.');
      } else if (raw.includes('insufficient permissions') || raw.includes('PERMISSION_DENIED')) {
        setErrorMessage(
          'Your signed-in Google account does not have write permission for catalog datasets. Sign in with the verified project owner account.'
        );
      } else {
        setErrorMessage('Could not push datasets to Firebase Firestore. Check the console details and try again.');
      }
      addToast('error', 'Firebase sync failed', isQuota ? 'Daily quota reached' : 'Check permissions and retry');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <section className={`glass-panel firebase-sync-panel ${compact ? 'compact' : ''}`}>
      <div className="firebase-sync-head">
        <div>
          <h2 className="panel-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Cloud size={17} aria-hidden="true" />
            Firebase Firestore Database
          </h2>
          <p className="panel-subtitle">
            Project <strong className="tabular">{firebaseProjectInfo.projectId}</strong> · Database{' '}
            <span className="tabular">{firebaseProjectInfo.databaseId}</span>
          </p>
        </div>

        <div className="firebase-sync-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={loadCloudState}
            disabled={loading || syncing}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>Refresh</span>
          </button>

          <a
            href={firebaseProjectInfo.consoleUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-ghost"
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>Console</span>
          </a>
        </div>
      </div>

      <div className="firebase-kpi-grid tabular">
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">EV stations</span>
          <strong className="firebase-kpi-value">{loading ? '—' : cloudStations.length}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Bays synced</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (syncMeta?.bayCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Datasets</span>
          <strong className="firebase-kpi-value">{loading ? '—' : cloudDatasets.length}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Site nodes</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (syncMeta?.nodeCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">Sim frames</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (syncMeta?.frameCount ?? 0)}</strong>
        </div>
        <div className="firebase-kpi">
          <span className="firebase-kpi-label">CSV rows</span>
          <strong className="firebase-kpi-value">{loading ? '—' : (syncMeta?.totalEnergyRows ?? 0)}</strong>
        </div>
      </div>

      {syncMeta?.syncedAt && (
        <p className="panel-subtitle tabular" style={{ marginTop: 10 }}>
          Last synced: {new Date(syncMeta.syncedAt).toLocaleString()}
        </p>
      )}

      {!loading && cloudStations.length === 0 && cloudDatasets.length === 0 && (
        <p className="panel-subtitle" style={{ marginTop: 10 }}>
          Firestore is provisioned and ready. Sign in with Google below and push all EV stations, physical bays, and simulation datasets to populate the cloud database.
        </p>
      )}

      <div className="firebase-auth-bar">
        {!authReady ? (
          <span className="panel-subtitle">Checking Google sign-in…</span>
        ) : firebaseUser ? (
          <div className="firebase-user-row">
            <span className="panel-subtitle">
              Signed in as <strong>{firebaseUser.email || firebaseUser.displayName}</strong>
              {isFirebaseAdmin ? ' (Admin)' : ''}
            </span>
            <button type="button" className="btn btn-ghost" onClick={signOutFirebase} disabled={syncing}>
              <LogOut size={14} aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={signInWithGoogle}
            disabled={signingIn || syncing}
          >
            <span>{signingIn ? 'Signing in…' : 'Sign in with Google'}</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-primary"
          onClick={handlePushDatasets}
          disabled={syncing || signingIn || !authReady}
        >
          <CloudUpload size={15} aria-hidden="true" />
          <span>{syncing ? 'Pushing datasets…' : 'Push All Datasets to Firebase'}</span>
        </button>
      </div>

      {(firebaseError || errorMessage) && (
        <div className="callout callout-danger" role="alert" style={{ marginTop: 12 }}>
          {errorMessage || firebaseError}
          {quotaHit && (
            <>
              {' '}
              <a href={firebaseProjectInfo.upgradeUrl} target="_blank" rel="noopener noreferrer">
                Open Firestore Upgrade Dialog
              </a>
            </>
          )}
        </div>
      )}

      {statusMessage && (
        <div className="callout callout-success" role="status" style={{ marginTop: 12 }}>
          {statusMessage}
        </div>
      )}
    </section>
  );
}
