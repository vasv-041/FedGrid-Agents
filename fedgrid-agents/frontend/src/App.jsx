import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider } from './context/AppContext';
import Layout from './components/Layout';
import UploadPage from './pages/UploadPage';
import SimulationPage from './pages/SimulationPage';
import FederatedPage from './pages/FederatedPage';
import NegotiationPage from './pages/NegotiationPage';
import LedgerPage from './pages/LedgerPage';
import PoliciesPage from './pages/PoliciesPage';

export default function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<UploadPage />} />
            <Route path="/simulation" element={<SimulationPage />} />
            <Route path="/federated" element={<FederatedPage />} />
            <Route path="/negotiation" element={<NegotiationPage />} />
            <Route path="/ledger" element={<LedgerPage />} />
            <Route path="/policies" element={<PoliciesPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AppProvider>
  );
}
