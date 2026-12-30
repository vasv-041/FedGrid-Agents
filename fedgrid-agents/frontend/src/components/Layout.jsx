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
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import ToastContainer from './ToastContainer';

const NAV_ITEMS = [
  { to: '/', label: 'Upload & Setup', icon: Upload },
  { to: '/simulation', label: '3D Simulation', icon: Box },
  { to: '/federated', label: 'Federated Learning', icon: Network },
  { to: '/negotiation', label: 'Agent Negotiation', icon: MessageSquare },
  { to: '/ledger', label: 'Ledger Explorer', icon: ShieldCheck },
  { to: '/policies', label: 'Node Policies', icon: Sliders },
];

const PAGE_TITLES = {
  '/': 'Upload & Setup',
  '/simulation': '3D City Simulation',
  '/federated': 'Federated Learning',
  '/negotiation': 'Multi-Agent Negotiation',
  '/ledger': 'Blockchain Ledger Explorer',
  '/policies': 'Node Energy Policies',
};

export default function Layout() {
  const { environment, reducedMotion, setReducedMotion } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  const isSimulation = location.pathname === '/simulation';
  const currentTitle = PAGE_TITLES[location.pathname] || 'FedGrid Agents';
  const hasEnv = Boolean(environment?.initialized);

  return (
    <div className="app-shell">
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
              end={to === '/'}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
            >
              <Icon size={17} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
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
            {hasEnv && (
              <div className="topbar-meta" aria-label="Environment summary">
                <span aria-hidden="true">·</span>
                <span className="tabular">{environment.nodes.length} sites</span>
                <span aria-hidden="true">·</span>
                <span className="tabular">{environment.grid_capacity_kwh} kWh limit</span>
              </div>
            )}
          </div>

          <div className="topbar-actions">
            {hasEnv && location.pathname !== '/simulation' ? (
              <Link to="/simulation" className="btn btn-primary">
                Open 3D City
              </Link>
            ) : !hasEnv && location.pathname !== '/' ? (
              <Link to="/" className="btn btn-primary">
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
