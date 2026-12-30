import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  Info,
  Share2,
  ShieldCheck,
  Smartphone,
  Zap,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { fetchMobileInfo, formatApiError } from '../api/appClient';
import { useApp } from '../context/AppContext';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { HERO_IMAGE } from '../utils/stationMedia';

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function DownloadAppPage() {
  const { addToast } = useApp();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeGuide, setActiveGuide] = useState(isIOS ? 'ios' : 'android');
  const [copied, setCopied] = useState(false);

  const loadInfo = useCallback(async () => {
    setError('');
    try {
      const data = await fetchMobileInfo();
      setInfo(data);
    } catch (err) {
      setError(formatApiError(err, 'Could not load mobile app details.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInfo();
  }, [loadInfo]);

  useEffect(() => {
    if (isIOS) setActiveGuide('ios');
  }, [isIOS]);

  const liveUrl =
    info?.app_url ||
    (typeof window !== 'undefined' ? window.location.origin : 'https://localhost:3000');

  const handleInstallNow = async () => {
    if (isInstalled) {
      addToast('success', 'Already installed', 'FedGrid is already running as an installed app.');
      return;
    }
    if (isInstallable) {
      const result = await install();
      if (result.ok) {
        addToast('success', 'FedGrid installed', 'Find FedGrid on your phone home screen.');
      }
      return;
    }
    setActiveGuide(isIOS ? 'ios' : 'android');
    const el = document.getElementById('install-guide');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(liveUrl);
      setCopied(true);
      addToast('success', 'Link copied', 'Open this link on your phone to install FedGrid.');
      setTimeout(() => setCopied(false), 2200);
    } catch {
      addToast('info', 'Copy manually', liveUrl);
    }
  };

  const handleApkClick = () => {
    if (!info?.apk_available) {
      setActiveGuide('apk');
      const el = document.getElementById('install-guide');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (loading) {
    return (
      <div className="download-page">
        <div className="download-skeleton">Loading mobile app details…</div>
      </div>
    );
  }

  if (error && !info) {
    return (
      <div className="download-page">
        <div className="download-error-box" role="alert">
          <h2>Could not load app details</h2>
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={loadInfo}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const stats = info?.live_stats || { stations: 0, total_bays: 0, active_bookings: 0 };
  const policy = info?.penalty_policy || { grace_period_min: 5, base_fee_inr: 25, per_minute_inr: 5 };

  return (
    <div className="download-page">
      {/* Hero Split */}
      <section className="download-hero">
        <div className="download-hero-copy">
          <div className="download-app-id">
            <img
              src="/pwa-192x192.png"
              alt="FedGrid app icon"
              className="download-app-icon"
              referrerPolicy="no-referrer"
            />
            <div>
              <p className="download-kicker">
                {info.package_id}
                <span aria-hidden="true"> · </span>
                Version {info.version}
              </p>
              <h1 className="download-title">FedGrid on your phone</h1>
            </div>
          </div>

          <p className="download-subtitle">
            Book exclusive EV charging bays, show your ticket code at the station, get start and
            finish reminders, and request extra time without waiting in line.
          </p>

          <p className="download-meta-line">
            <span>{info.android_min_version}</span>
            <span aria-hidden="true">·</span>
            <span>iOS 15.0+</span>
            <span aria-hidden="true">·</span>
            <span>Free download</span>
          </p>

          <div className="download-actions">
            <button type="button" className="btn btn-primary download-cta" onClick={handleInstallNow}>
              {isInstalled ? <Check size={16} /> : <Smartphone size={16} />}
              {isInstalled
                ? 'Installed on this device'
                : isInstallable
                  ? 'Install app now'
                  : 'Install on phone'}
            </button>

            {info.apk_available ? (
              <a
                href={info.apk_download_url}
                download={info.apk_filename || 'FedGrid.apk'}
                className="btn download-secondary-cta"
              >
                <Download size={16} />
                Download APK ({formatBytes(info.apk_size_bytes)})
              </a>
            ) : (
              <a
                href={info.android_project_url}
                download={info.android_project_filename}
                className="btn download-secondary-cta"
              >
                <FileArchive size={16} />
                Download APK project (.zip)
              </a>
            )}

            <button
              type="button"
              className="btn download-ghost-btn"
              onClick={handleCopyLink}
              aria-label="Copy phone link"
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>

          {!info.apk_available && (
            <div className="download-notice" role="note">
              <Info size={16} aria-hidden="true" />
              <p>
                A pre-compiled <strong>.apk</strong> binary cannot be signed directly inside this
                browser workspace because Android SDK tools are unavailable here. Use{' '}
                <strong>Install on phone</strong> for an instant full-screen mobile app today, or{' '}
                <button type="button" className="download-inline-link" onClick={handleApkClick}>
                  compile the included Android project into FedGrid.apk
                </button>
                .
              </p>
            </div>
          )}
        </div>

        {/* Visual Right Column: Phone Preview + QR */}
        <div className="download-hero-visual">
          <div className="phone-preview" aria-label="FedGrid mobile preview">
            <div className="phone-notch" aria-hidden="true" />
            <div className="phone-screen">
              <div className="phone-header">
                <span className="phone-brand">FedGrid</span>
                <span className="phone-header-meta">Live</span>
              </div>
              <div className="phone-hero-card">
                <img
                  src={HERO_IMAGE}
                  alt="EV charging hub preview"
                  className="phone-hero-img"
                  referrerPolicy="no-referrer"
                />
                <div className="phone-hero-scrim">
                  <span>Book a bay</span>
                  <strong>{stats.total_bays} bays ready</strong>
                </div>
              </div>
              <div className="phone-mini-row">
                <div>
                  <span className="phone-mini-label">Stations</span>
                  <strong className="tabular-nums">{stats.stations}</strong>
                </div>
                <div>
                  <span className="phone-mini-label">Booked now</span>
                  <strong className="tabular-nums">{stats.active_bookings}</strong>
                </div>
              </div>
              <div className="phone-ticket-stub">
                <div>
                  <span className="phone-mini-label">Exclusive slot</span>
                  <strong>Bay A1 · Reminder on</strong>
                </div>
                <Zap size={16} aria-hidden="true" />
              </div>
            </div>
          </div>

          <div className="download-qr-card">
            <div className="download-qr-frame">
              <QRCodeSVG
                value={liveUrl}
                size={124}
                bgColor="#ffffff"
                fgColor="#181c19"
                level="M"
              />
            </div>
            <div className="download-qr-copy">
              <strong>Scan with your phone</strong>
              <p>Open FedGrid directly in Chrome or Safari to install in one tap.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Full-width Live Stats Strip */}
      <section className="download-stats-strip" aria-label="Live network numbers">
        <div className="download-stat-cell">
          <span className="download-stat-label">Charging stations</span>
          <strong className="download-stat-value tabular-nums">{stats.stations}</strong>
        </div>
        <div className="download-stat-cell">
          <span className="download-stat-label">Total bays</span>
          <strong className="download-stat-value tabular-nums">{stats.total_bays}</strong>
        </div>
        <div className="download-stat-cell">
          <span className="download-stat-label">Active bookings</span>
          <strong className="download-stat-value tabular-nums">{stats.active_bookings}</strong>
        </div>
        <div className="download-stat-cell">
          <span className="download-stat-label">Overstay grace</span>
          <strong className="download-stat-value tabular-nums">{policy.grace_period_min} min</strong>
        </div>
      </section>

      {/* App Information Table */}
      <section className="download-section">
        <div className="download-section-head">
          <h2>Application details</h2>
          <p>Everything you need to know before installing FedGrid on your device.</p>
        </div>

        <dl className="download-spec-grid">
          <div className="download-spec-row">
            <dt>App name</dt>
            <dd>{info.app_name}</dd>
          </div>
          <div className="download-spec-row">
            <dt>Package ID</dt>
            <dd className="mono">{info.package_id}</dd>
          </div>
          <div className="download-spec-row">
            <dt>Version</dt>
            <dd className="tabular-nums">
              {info.version} (build {info.version_code})
            </dd>
          </div>
          <div className="download-spec-row">
            <dt>Android support</dt>
            <dd>{info.android_min_version}</dd>
          </div>
          <div className="download-spec-row">
            <dt>Target SDK</dt>
            <dd>{info.android_target_version}</dd>
          </div>
          <div className="download-spec-row">
            <dt>iPhone &amp; iPad</dt>
            <dd>{info.ios_min_version}</dd>
          </div>
          <div className="download-spec-row">
            <dt>APK package</dt>
            <dd>
              {info.apk_available
                ? `Ready (${formatBytes(info.apk_size_bytes)})`
                : 'Source project (.zip) ready to compile'}
            </dd>
          </div>
          <div className="download-spec-row">
            <dt>Overstay policy</dt>
            <dd className="tabular-nums">
              {policy.grace_period_min} min grace, then ₹{policy.base_fee_inr} + ₹{policy.per_minute_inr}/min
            </dd>
          </div>
          <div className="download-spec-row download-spec-wide">
            <dt>Connected server</dt>
            <dd className="mono download-url-value">
              <span>{liveUrl}</span>
              <a
                href={liveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="download-url-open"
                aria-label="Open connected server URL"
              >
                <ExternalLink size={14} />
              </a>
            </dd>
          </div>
        </dl>
      </section>

      {/* What's Inside */}
      <section className="download-section">
        <div className="download-section-head">
          <h2>What you can do in the app</h2>
          <p>The mobile experience includes every real-time booking, reminder, and account tool.</p>
        </div>

        <div className="download-features-grid">
          {(info.features || []).map((feat) => (
            <article key={feat.title} className="download-feature-card">
              <h3>{feat.title}</h3>
              <p>{feat.description}</p>
            </article>
          ))}
        </div>
      </section>

      {/* Install & Build Guide */}
      <section className="download-section" id="install-guide">
        <div className="download-section-head">
          <h2>How to install on your phone</h2>
          <p>Choose your platform below for step-by-step instructions.</p>
        </div>

        <div className="download-tabs" role="tablist" aria-label="Installation guide platform">
          <button
            type="button"
            role="tab"
            aria-selected={activeGuide === 'android'}
            className={`download-tab ${activeGuide === 'android' ? 'active' : ''}`}
            onClick={() => setActiveGuide('android')}
          >
            Android (Direct)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeGuide === 'ios'}
            className={`download-tab ${activeGuide === 'ios' ? 'active' : ''}`}
            onClick={() => setActiveGuide('ios')}
          >
            iPhone / iPad
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeGuide === 'apk'}
            className={`download-tab ${activeGuide === 'apk' ? 'active' : ''}`}
            onClick={() => setActiveGuide('apk')}
          >
            Build .apk file
          </button>
        </div>

        <div className="download-guide-panel" role="tabpanel">
          {activeGuide === 'android' && (
            <ol className="download-steps">
              <li>
                <strong>Scan the QR code</strong> above or open this link in Chrome on your Android phone.
              </li>
              <li>
                Tap <strong>Install app now</strong> on this page (or open Chrome&apos;s menu and choose{' '}
                <strong>Install app / Add to Home screen</strong>).
              </li>
              <li>
                Confirm the prompt. FedGrid installs as a standalone app icon with full-screen navigation and
                offline shell support — no Play Store required.
              </li>
            </ol>
          )}

          {activeGuide === 'ios' && (
            <ol className="download-steps">
              <li>
                Open this FedGrid link in <strong>Safari</strong> on your iPhone or iPad.
              </li>
              <li>
                Tap the <strong>Share</strong> icon (<Share2 size={13} className="inline-icon" aria-hidden="true" />)
                at the bottom of the screen.
              </li>
              <li>
                Scroll down, tap <strong>Add to Home Screen</strong>, and confirm <strong>Add</strong>.
              </li>
            </ol>
          )}

          {activeGuide === 'apk' && (
            <div className="download-apk-guide">
              <ol className="download-steps">
                <li>
                  Click <strong>Download APK project (.zip)</strong> to get the ready Kotlin + Gradle wrapper
                  pre-configured with this live server URL.
                </li>
                <li>
                  <strong>Option A — GitHub Actions (no software needed):</strong> Upload the unzipped folder to
                  a GitHub repository, open the <strong>Actions</strong> tab, and run{' '}
                  <strong>Build FedGrid Android APK</strong> to download <code>FedGrid-v1.0.0-apk</code>.
                </li>
                <li>
                  <strong>Option B — Android Studio:</strong> Open the unzipped folder, wait for Gradle sync,
                  then select <strong>Build &gt; Build Bundle(s) / APK(s) &gt; Build APK(s)</strong>.
                </li>
                <li>
                  Transfer the generated <code>app-debug.apk</code> to your phone and tap it to install
                  (allow &ldquo;Install unknown apps&rdquo; for your file manager or browser when prompted).
                </li>
              </ol>

              <div className="download-apk-actions">
                <a
                  href={info.android_project_url}
                  download={info.android_project_filename}
                  className="btn btn-primary"
                >
                  <FileArchive size={16} />
                  Download {info.android_project_filename}
                </a>
                {info.apk_available && (
                  <a
                    href={info.apk_download_url}
                    download={info.apk_filename || 'FedGrid.apk'}
                    className="btn download-secondary-cta"
                  >
                    <Download size={16} />
                    Download {info.apk_filename}
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Permissions & Changelog */}
      <div className="download-bottom-split">
        <section className="download-section">
          <div className="download-section-head">
            <h2>Permissions used</h2>
            <p>Minimal permissions only — no contacts, camera, or background tracking.</p>
          </div>
          <ul className="download-perm-list">
            {(info.permissions || []).map((perm) => (
              <li key={perm.name}>
                <ShieldCheck size={16} aria-hidden="true" />
                <div>
                  <strong>{perm.name}</strong>
                  <span>{perm.reason}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="download-section">
          <div className="download-section-head">
            <h2>Release notes</h2>
            <p>Recent updates included in this mobile build.</p>
          </div>
          {(info.changelog || []).map((release) => (
            <div key={release.version} className="download-release">
              <div className="download-release-head">
                <strong>Version {release.version}</strong>
                <span>{release.date}</span>
              </div>
              <ul>
                {release.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
