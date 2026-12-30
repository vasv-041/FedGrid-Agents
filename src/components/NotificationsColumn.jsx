import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Bell, Check, Clock, SlidersHorizontal, X } from 'lucide-react';
import {
  fetchNotifications,
  formatApiError,
  markAllNotificationsRead,
  markNotificationRead,
  requestSlotExtension,
  respondToExtension,
} from '../api/appClient';
import { useAuth } from '../context/AuthContext';
import { useApp } from '../context/AppContext';
import { formatTimeShort } from './TokenPassCard';

const START_CHOICES = [5, 10, 15, 30];
const END_CHOICES = [5, 10, 15];

function formatRelativeTime(iso) {
  if (!iso) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export default function NotificationsColumn({ mobileOpen = false, onCloseMobile }) {
  const { isAuthenticated, user, saveProfile } = useAuth();
  const { addToast } = useApp();

  const [data, setData] = useState(null);
  const [showPrefs, setShowPrefs] = useState(false);
  const [busyKey, setBusyKey] = useState('');

  const load = useCallback(async () => {
    if (!isAuthenticated) {
      setData(null);
      return;
    }
    try {
      const res = await fetchNotifications();
      setData(res);
    } catch {
      // Quietly retry on next poll/event.
    }
  }, [isAuthenticated]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const es = new EventSource('/api/tokens/stream');
    const onRefresh = () => load();
    es.addEventListener('notification_updated', onRefresh);
    es.addEventListener('queue_updated', onRefresh);
    const interval = setInterval(load, 20000);
    return () => {
      es.close();
      clearInterval(interval);
    };
  }, [isAuthenticated, load]);

  const handlePrefChange = async (field, value) => {
    setBusyKey(`pref:${field}`);
    try {
      await saveProfile({ [field]: value });
      addToast('success', 'Reminder updated', `Set to ${value} min before.`);
      await load();
    } catch (err) {
      addToast('error', 'Could not update preference', formatApiError(err));
    } finally {
      setBusyKey('');
    }
  };

  const handleRespond = async (petitionId, decision) => {
    setBusyKey(`pet:${petitionId}`);
    try {
      await respondToExtension(petitionId, decision);
      addToast(
        decision === 'accept' ? 'success' : 'info',
        decision === 'accept' ? 'Extension accepted' : 'Extension declined',
        decision === 'accept'
          ? 'Your slot has been shifted forward smoothly.'
          : 'The other driver was notified to clear the bay on time.'
      );
      await load();
    } catch (err) {
      addToast('error', 'Could not respond', formatApiError(err));
    } finally {
      setBusyKey('');
    }
  };

  const handleQuickExtend = async (tokenCode, minutes = 15) => {
    setBusyKey(`ext:${tokenCode}`);
    try {
      const res = await requestSlotExtension(tokenCode, minutes, 'Need a little extra charging time');
      if (res.outcome === 'auto_approved') {
        addToast('success', `Extended +${minutes} min`, 'No one was booked after you.');
      } else {
        addToast('info', 'Request sent', 'Asked the next driver on this bay for approval.');
      }
      await load();
    } catch (err) {
      addToast('error', 'Extension failed', formatApiError(err));
    } finally {
      setBusyKey('');
    }
  };

  const handleMarkRead = async (id) => {
    try {
      await markNotificationRead(id);
      setData((prev) => {
        if (!prev) return prev;
        const notifications = prev.notifications.map((n) =>
          n.id === id ? { ...n, is_read: true } : n
        );
        return {
          ...prev,
          notifications,
          unread_count: notifications.filter((n) => !n.is_read).length,
        };
      });
    } catch {
      // Ignore.
    }
  };

  const handleReadAll = async () => {
    try {
      await markAllNotificationsRead();
      setData((prev) =>
        prev
          ? {
              ...prev,
              unread_count: 0,
              notifications: prev.notifications.map((n) => ({ ...n, is_read: true })),
            }
          : prev
      );
    } catch {
      // Ignore.
    }
  };

  const notifications = data?.notifications || [];
  const incoming = data?.incoming_petitions || [];
  const timers = data?.active_timers || [];
  const unread = data?.unread_count || 0;
  const startPref = user?.notify_before_start_min ?? data?.preferences?.notify_before_start_min ?? 10;
  const endPref = user?.notify_before_end_min ?? data?.preferences?.notify_before_end_min ?? 5;
  const policy = data?.penalty_policy || { grace_period_min: 5, base_fee_inr: 25, per_minute_inr: 5 };

  return (
    <aside
      className={`notif-column ${mobileOpen ? 'open' : ''}`}
      aria-label="Reminders and notifications"
    >
      <div className="notif-head">
        <div className="notif-title-wrap">
          <Bell size={16} aria-hidden="true" />
          <h2 className="notif-title">Reminders</h2>
          {unread > 0 && <span className="notif-unread-count tabular">{unread} new</span>}
        </div>
        <div className="notif-head-actions">
          {isAuthenticated && (
            <button
              type="button"
              className={`notif-icon-btn ${showPrefs ? 'active' : ''}`}
              onClick={() => setShowPrefs((p) => !p)}
              aria-label="Reminder timing preferences"
              title="Reminder timing"
            >
              <SlidersHorizontal size={15} />
            </button>
          )}
          {onCloseMobile && (
            <button
              type="button"
              className="notif-icon-btn notif-mobile-close"
              onClick={onCloseMobile}
              aria-label="Close reminders"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {!isAuthenticated ? (
        <div className="notif-empty-box">
          <p className="notif-empty-title">Get timely slot alerts</p>
          <p className="notif-empty-text">
            Sign in to get reminded before your booking starts, before your time ends, and to
            request or approve slot extensions.
          </p>
          <div className="notif-policy-note tabular">
            Late policy: {policy.grace_period_min} min grace, then ₹{policy.base_fee_inr} + ₹
            {policy.per_minute_inr}/min if not unplugged or extended.
          </div>
          <Link to="/profile" className="btn btn-secondary" style={{ width: '100%' }}>
            Sign In
          </Link>
        </div>
      ) : (
        <div className="notif-body">
          {/* Collapsible user reminder preference selector */}
          {showPrefs && (
            <div className="notif-prefs-box">
              <div>
                <div className="notif-pref-label">Remind before slot starts</div>
                <div className="notif-pref-row">
                  {START_CHOICES.map((min) => (
                    <button
                      key={min}
                      type="button"
                      disabled={busyKey === 'pref:notify_before_start_min'}
                      className={`notif-pref-btn tabular ${startPref === min ? 'active' : ''}`}
                      onClick={() => handlePrefChange('notify_before_start_min', min)}
                    >
                      {min}m
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="notif-pref-label">Remind before charging ends</div>
                <div className="notif-pref-row">
                  {END_CHOICES.map((min) => (
                    <button
                      key={min}
                      type="button"
                      disabled={busyKey === 'pref:notify_before_end_min'}
                      className={`notif-pref-btn tabular ${endPref === min ? 'active' : ''}`}
                      onClick={() => handlePrefChange('notify_before_end_min', min)}
                    >
                      {min}m
                    </button>
                  ))}
                </div>
              </div>
              <p className="notif-policy-inline tabular">
                Grace period: {policy.grace_period_min} min · Late fee: ₹{policy.base_fee_inr} + ₹
                {policy.per_minute_inr}/min
              </p>
            </div>
          )}

          {/* Live countdown timers for active bookings */}
          {timers.length > 0 && (
            <div className="notif-section">
              <div className="notif-section-label">Active slot timers</div>
              {timers.map((timer) => {
                const isOver = timer.phase === 'penalty' || timer.phase === 'grace';
                const isEnding = timer.phase === 'ending_soon';
                return (
                  <div
                    key={timer.token_code}
                    className={`notif-timer-card ${
                      isOver ? 'danger' : isEnding ? 'warning' : 'normal'
                    }`}
                  >
                    <div className="notif-timer-top">
                      <span className="notif-timer-bay tabular">
                        {timer.assigned_bay || 'Bay'} · {timer.token_code}
                      </span>
                      <span className="notif-timer-clock tabular">
                        {timer.phase === 'penalty'
                          ? `₹${timer.penalty_amount} fee`
                          : timer.phase === 'grace'
                            ? 'Finished'
                            : timer.status === 'charging' || timer.phase === 'ending_soon' || timer.phase === 'charging'
                              ? `${timer.minutes_to_end}m left`
                              : `In ${timer.minutes_to_start}m`}
                      </span>
                    </div>
                    <div className="notif-timer-sub">
                      {timer.phase === 'penalty'
                        ? `${timer.overstay_minutes} min overstay — remove car or extend.`
                        : timer.phase === 'grace'
                          ? `Time ended. Unplug within ${timer.grace_period_min} min grace.`
                          : `${timer.station_name} · ${formatTimeShort(timer.slot_start)}–${formatTimeShort(timer.slot_end)}`}
                    </div>
                    <div className="notif-timer-actions">
                      <button
                        type="button"
                        className="notif-action-link"
                        disabled={busyKey === `ext:${timer.token_code}`}
                        onClick={() => handleQuickExtend(timer.token_code, 15)}
                      >
                        <Clock size={12} aria-hidden="true" />
                        <span>Request +15m</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Actionable extension petitions from other drivers */}
          {incoming.length > 0 && (
            <div className="notif-section">
              <div className="notif-section-label">Requests from drivers</div>
              {incoming.map((pet) => (
                <div key={pet.id} className="notif-petition-card">
                  <div className="notif-item-title">
                    <AlertTriangle size={14} aria-hidden="true" />
                    <span>
                      {pet.bay_id} driver asked for +{pet.extra_minutes} min
                    </span>
                  </div>
                  <p className="notif-item-msg">
                    {pet.reason ? `"${pet.reason}" — ` : ''}Accept to shift your booking to start at{' '}
                    <span className="tabular">{formatTimeShort(pet.requested_new_end)}</span>.
                  </p>
                  <div className="notif-petition-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ minHeight: 32, padding: '4px 10px', fontSize: 12 }}
                      disabled={busyKey === `pet:${pet.id}`}
                      onClick={() => handleRespond(pet.id, 'accept')}
                    >
                      <Check size={13} />
                      <span>Accept &amp; Shift</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ minHeight: 32, padding: '4px 10px', fontSize: 12 }}
                      disabled={busyKey === `pet:${pet.id}`}
                      onClick={() => handleRespond(pet.id, 'decline')}
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Notification feed */}
          <div className="notif-section">
            <div className="notif-section-head">
              <span className="notif-section-label">Recent alerts</span>
              {unread > 0 && (
                <button type="button" className="notif-mark-read" onClick={handleReadAll}>
                  Mark all read
                </button>
              )}
            </div>

            {notifications.length === 0 ? (
              <p className="notif-empty-text">
                No alerts yet. We&apos;ll notify you {startPref} min before your slot starts and{' '}
                {endPref} min before it ends.
              </p>
            ) : (
              <div className="notif-list">
                {notifications.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    className={`notif-item sev-${n.severity} ${n.is_read ? 'read' : 'unread'}`}
                    onClick={() => handleMarkRead(n.id)}
                  >
                    <div className="notif-item-head">
                      <span className="notif-item-title">{n.title}</span>
                      <span className="notif-item-time tabular">
                        {formatRelativeTime(n.created_at)}
                      </span>
                    </div>
                    <p className="notif-item-msg">{n.message}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
