import React, { lazy, Suspense, useCallback, useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import { AuthProvider } from './context/AuthContext';
import { CloudAuthProvider } from './context/CloudAuthContext';
import AppShell from './components/AppShell';
import Layout from './components/Layout';
import CinematicIntro from './components/CinematicIntro';

// Real-time working EV token & slot allocation app (default)
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const StationsPage = lazy(() => import('./pages/StationsPage'));
const StatsPage = lazy(() => import('./pages/StatsPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const DownloadAppPage = lazy(() => import('./pages/DownloadAppPage'));

// Full 3D simulation & research suite (opened via "Do Simulation" in top bar)
const UploadPage = lazy(() => import('./pages/UploadPage'));
const SimulationPage = lazy(() => import('./pages/SimulationPage'));
const FederatedPage = lazy(() => import('./pages/FederatedPage'));
const NegotiationPage = lazy(() => import('./pages/NegotiationPage'));
const LedgerPage = lazy(() => import('./pages/LedgerPage'));
const PoliciesPage = lazy(() => import('./pages/PoliciesPage'));

function WorkspaceLoading() {
  return (
    <Suspense fallback={<div className="workspace-loading" role="status">Loading…</div>}>
      <Outlet />
    </Suspense>
  );
}

function AppRoutes() {
  const { reducedMotion } = useApp();
  const [showIntro, setShowIntro] = useState(false);

  const handleCloseIntro = useCallback(() => {
    setShowIntro(false);
  }, []);

  const handleReplayIntro = useCallback(() => {
    setShowIntro(true);
  }, []);

  if (showIntro) {
    return (
      <CinematicIntro
        reducedMotion={reducedMotion}
        onEnterGrid={handleCloseIntro}
        onSkipIntro={handleCloseIntro}
      />
    );
  }

  return (
    <Routes>
      {/* Default plain working real-time application */}
      <Route element={<AppShell />}>
        <Route element={<WorkspaceLoading />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/dashboard" element={<Navigate to="/" replace />} />
          <Route path="/stations" element={<StationsPage />} />
          <Route path="/stats" element={<StatsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/download" element={<DownloadAppPage />} />
          <Route path="/download-apk" element={<Navigate to="/download" replace />} />
        </Route>
      </Route>

      {/* Complete existing simulation workspace behind "Do Simulation" */}
      <Route element={<Layout onReplayIntro={handleReplayIntro} />}>
        <Route element={<WorkspaceLoading />}>
          <Route path="/simulation" element={<SimulationPage />} />
          <Route path="/upload" element={<UploadPage />} />
          <Route path="/federated" element={<FederatedPage />} />
          <Route path="/negotiation" element={<NegotiationPage />} />
          <Route path="/ledger" element={<LedgerPage />} />
          <Route path="/policies" element={<PoliciesPage />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AuthProvider>
        <CloudAuthProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </CloudAuthProvider>
      </AuthProvider>
    </AppProvider>
  );
}
