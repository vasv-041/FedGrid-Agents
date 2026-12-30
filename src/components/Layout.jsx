import React, { useState } from 'react';
import { NavLink, Link, Outlet, useLocation } from 'react-router-dom';
import {
  Upload,
  Box,
  Network,
  MessageSquare,
  ShieldCheck,
  Sliders,
  Zap,
  Menu,
  X,
  PlayCircle,
  Moon,
  Sun,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import ToastContainer from './ToastContainer';

const NAV_ITEMS = [
  { to: '/simulation', label: 'Live Grid', icon: Box },
  { to: '/upload', label: 'Datasets', icon: Upload },
  { to: '/federated', label: 'Federated Learning', icon: Network },
  { to: '/negotiation', label: 'Coordination', icon: MessageSquare },
  { to: '/ledger', label: 'Ledger', icon: ShieldCheck },
  { to: '/policies', label: 'Node Policies', icon: Sliders },
];

const PAGE_TITLES = {
  '/': 'Live Grid',
  '/simulation': 'Live Grid Simulation',
  '/upload': 'Dataset Upload & Environment Setup',
  '/federated': 'Federated Learning',
  '/negotiation': 'Multi-Agent Negotiation',
  '/ledger': 'Blockchain Ledger Explorer',
  '/policies': 'Node Energy Policies',
};

export default function Layout({ onReplayIntro }) {
  const { environment, reducedMotion, setReducedMotion } = useApp();
  const [dark, setDark] = useState(() => localStorage.getItem('fedgrid-theme') === 'dark');
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  const isSimulation = location.pathname === '/simulation';
  const params = new URLSearchParams(location.search);
  const historical = isSimulation && params.has('replay');
  const traffic = isSimulation && params.get('mode') === 'traffic' && location.state?.traffic;
  const currentTitle = traffic ? 'Recorded Traffic Replay' : historical ? 'Historical ACN Replay' : PAGE_TITLES[location.pathname] || 'FedGrid Agents';
  const hasEnv = Boolean(environment?.initialized);
  const datasetSourceLabel = environment?.dataset_name
    ? environment.dataset_name
    : 'Demo sample';

  return (
    <div className="app-shell" data-theme={dark ? 'dark' : 'light'}>
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`} aria-label="Primary navigation">
        <div className="sidebar-brand">
          <div className="brand-mark">
            <Zap size={16} />
          </div>
          <span className="brand-title">FedGrid Agents</span>
          {mobileOpen && (
            <button
              type="button"
              className="toast-close"
              style={{ marginLeft: 'auto' }}
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
            >
              <X size={18} />
            </button>
          )}
        </div>

        <nav className="sidebar-nav">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
            >
              <Icon size={17} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <button type="button" className="motion-toggle" aria-pressed={dark} onClick={() => {
            localStorage.setItem('fedgrid-theme', dark ? 'light' : 'dark');
            setDark(!dark);
          }}>
            <span>Dark theme</span>
            {dark ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          <button
            type="button"
            className="motion-toggle"
            onClick={() => setReducedMotion((prev) => !prev)}
            aria-pressed={reducedMotion}
          >
            <span>Reduced motion</span>
            <span className="tabular" style={{ color: reducedMotion ? 'var(--accent-cyan)' : 'var(--text-muted)' }}>
              {reducedMotion ? 'On' : 'Off'}
            </span>
          </button>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={18} />
            </button>
            <h1 className="topbar-title">{currentTitle}</h1>
            {hasEnv && !historical && !traffic && (
              <div className="topbar-meta" aria-label="Environment summary">
                <span aria-hidden="true">·</span>
                <span>{datasetSourceLabel}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular">{environment.nodes.length} sites</span>
                <span aria-hidden="true">·</span>
                <span className="tabular">{environment.grid_capacity_kw ?? environment.grid_capacity_kwh} kW limit</span>
              </div>
            )}
          </div>

          <div className="topbar-actions" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {onReplayIntro && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={onReplayIntro}
                title="Replay cinematic product introduction"
              >
                <PlayCircle size={15} />
                <span>Replay Intro</span>
              </button>
            )}

            <Link to="/" className="btn btn-secondary">
              Back to App
            </Link>

            {hasEnv && location.pathname !== '/simulation' ? (
              <Link to="/simulation" className="btn btn-primary">
                Open Live Grid
              </Link>
            ) : !hasEnv && location.pathname !== '/upload' ? (
              <Link to="/upload" className="btn btn-primary">
                Upload Dataset
              </Link>
            ) : null}
          </div>
        </header>

        <main className={`main-content ${isSimulation ? 'full-bleed' : ''}`}>
          <Outlet />
        </main>
      </div>

      <ToastContainer />
    </div>
  );
}
