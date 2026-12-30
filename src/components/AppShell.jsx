import React, { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { Bell, Menu, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import NotificationsColumn from './NotificationsColumn';
import ToastContainer from './ToastContainer';
import OfflineIndicator from './OfflineIndicator';

const APP_NAV = [
  { to: '/', label: 'Home', end: true },
  { to: '/stations', label: 'Stations' },
  { to: '/stats', label: 'Activity' },
  { to: '/profile', label: 'Profile' },
  { to: '/download', label: 'Download APK' },
];

export default function AppShell() {
  const { theme } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  return (
    <div className="real-app-shell" data-theme={theme}>
      <header className="real-topbar">
        <Link to="/" className="real-brand">
          FedGrid
        </Link>

        <nav className="real-nav" aria-label="Primary navigation">
          {APP_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `real-nav-link ${isActive ? 'active' : ''}`}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="real-topbar-action">
          <Link to="/simulation" className="btn btn-primary real-sim-btn">
            Do Simulation
          </Link>
          <button
            type="button"
            className="real-mobile-toggle"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </header>

      {mobileOpen && (
        <nav className="real-mobile-menu" aria-label="Mobile navigation">
          {APP_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) => `real-mobile-link ${isActive ? 'active' : ''}`}
            >
              {item.label}
            </NavLink>
          ))}
          <button
            type="button"
            className="real-mobile-link"
            style={{ textAlign: 'left', background: 'transparent', border: 'none', borderBottom: '1px solid var(--border-subtle)', cursor: 'pointer' }}
            onClick={() => {
              setMobileOpen(false);
              setNotifOpen(true);
            }}
          >
            Reminders &amp; Notifications
          </button>
          <Link
            to="/simulation"
            onClick={() => setMobileOpen(false)}
            className="btn btn-primary"
            style={{ marginTop: 10, width: '100%' }}
          >
            Do Simulation
          </Link>
        </nav>
      )}

      <div className="real-workspace-grid">
        <main className="real-main">
          <Outlet />
        </main>

        <NotificationsColumn
          mobileOpen={notifOpen}
          onCloseMobile={() => setNotifOpen(false)}
        />
      </div>

      {/* Compact mobile toggle to view the Reminders column */}
      <button
        type="button"
        className="notif-fab"
        onClick={() => setNotifOpen(true)}
        aria-label="Open reminders and notifications"
      >
        <Bell size={18} />
        <span>Reminders</span>
      </button>

      {notifOpen && (
        <div
          className="notif-backdrop"
          aria-hidden="true"
          onClick={() => setNotifOpen(false)}
        />
      )}

      <footer className="real-footer">
        <span>FedGrid</span>
        <span aria-hidden="true">·</span>
        <span>Book EV charging bays without the wait</span>
      </footer>

      <OfflineIndicator />
      <ToastContainer />
    </div>
  );
}
