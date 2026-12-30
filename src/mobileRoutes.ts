import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Express, Request } from 'express';
import type { FedGridStore } from './fedGridStore.ts';
import { ACTIVE_TOKEN_STATUSES } from './tokenScheduler.ts';

const APP_VERSION = '1.0.0';
const VERSION_CODE = 1;
const PACKAGE_ID = 'in.fedgrid.evcharging';

const APK_CANDIDATES = [
  path.resolve(process.cwd(), 'public/downloads/FedGrid.apk'),
  path.resolve(process.cwd(), 'data/FedGrid.apk'),
];

const ANDROID_PROJECT_DIR = path.resolve(process.cwd(), 'mobile-android');

// -------------------- Pure-Node ZIP Builder --------------------

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

function createZipBuffer(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 6 });
    const crc = crc32(uncompressed);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate method
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // deflate method
    centralHeader.writeUInt16LE(0, 12); // mod time
    centralHeader.writeUInt16LE(0x5421, 14); // mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function collectProjectFiles(rootDir: string, currentDir = rootDir): string[] {
  if (!fs.existsSync(currentDir)) return [];
  const results: string[] = [];
  for (const item of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, item.name);
    const resolved = path.resolve(full);
    if (!resolved.startsWith(rootDir + path.sep)) continue;
    if (item.isDirectory()) {
      results.push(...collectProjectFiles(rootDir, resolved));
    } else if (item.isFile()) {
      results.push(resolved);
    }
  }
  return results;
}

function xmlEscape(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function resolvePublicAppUrl(req: Request): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : req.protocol;
  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000').split(',')[0].trim();
  // Restrict host characters to avoid header injection into generated XML
  const safeHost = rawHost.replace(/[^a-zA-Z0-9.\-:]/g, '');
  return `${proto}://${safeHost || 'localhost:3000'}`;
}

function findValidCompiledApk(): { path: string; sizeBytes: number } | null {
  for (const candidate of APK_CANDIDATES) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const stat = fs.statSync(candidate);
      if (!stat.isFile() || stat.size < 10240) continue;
      const fd = fs.openSync(candidate, 'r');
      const magic = Buffer.alloc(4);
      fs.readSync(fd, magic, 0, 4, 0);
      fs.closeSync(fd);
      // Valid APK is a ZIP archive starting with PK\x03\x04
      if (magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04) {
        return { path: candidate, sizeBytes: stat.size };
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function registerMobileRoutes(app: Express, getStore: () => FedGridStore) {
  app.get('/api/mobile/info', (req, res) => {
    const store = getStore();
    const stations = store.listStations();
    const totalBays = stations.reduce((sum, s) => sum + Number(s.total_bays || 0), 0);
    const placeholders = ACTIVE_TOKEN_STATUSES.map(() => '?').join(',');
    const activeRow = store.db
      .prepare(`SELECT COUNT(*) AS c FROM ev_tokens WHERE status IN (${placeholders})`)
      .get(...ACTIVE_TOKEN_STATUSES) as { c: number } | undefined;
    const apk = findValidCompiledApk();
    const appUrl = resolvePublicAppUrl(req);

    res.json({
      app_name: 'FedGrid EV Charging',
      short_name: 'FedGrid',
      package_id: PACKAGE_ID,
      version: APP_VERSION,
      version_code: VERSION_CODE,
      app_url: appUrl,
      android_min_version: 'Android 8.0 (API 26)+',
      android_target_version: 'Android 14 (API 34)',
      ios_min_version: 'iOS 15.0+ (Safari Add to Home Screen)',
      apk_available: Boolean(apk),
      apk_filename: apk ? `FedGrid-v${APP_VERSION}.apk` : null,
      apk_size_bytes: apk ? apk.sizeBytes : null,
      apk_download_url: '/api/mobile/download-apk',
      android_project_url: '/api/mobile/android-project.zip',
      android_project_filename: `FedGrid-Android-v${APP_VERSION}.zip`,
      live_stats: {
        stations: stations.length,
        total_bays: totalBays,
        active_bookings: Number(activeRow?.c || 0),
      },
      features: [
        {
          title: 'Exclusive Bay & Time-Slot Booking',
          description: 'Book an exact bay for your time window across apartments, offices, malls, and highways with strict double-booking prevention.',
        },
        {
          title: 'Smart Fair Queue Tokens',
          description: 'Priority tokens weigh battery level, urgency, trip needs, and waiting time so every driver gets a transparent slot assignment.',
        },
        {
          title: 'Live Reminders & Grace Period',
          description: 'Choose before-start (5–30 min) and before-end (5–15 min) alerts, plus automatic time-finished reminders and a 5-minute grace period.',
        },
        {
          title: 'Peer-Approved Extensions',
          description: 'Running late? Request +15 to +60 minutes. Extensions auto-approve when the bay is free or ask the next driver to accept and shift.',
        },
        {
          title: 'Saved Vehicles & E-Ticket Passes',
          description: 'Store multiple EVs in your garage, show QR-style booking codes at the station, and track past energy receipts anytime.',
        },
        {
          title: 'Offline Shell & Full Dark Mode',
          description: 'Opens quickly even on weak garage signal with cached interface assets and balanced light/dark themes.',
        },
      ],
      permissions: [
        { name: 'Internet', reason: 'Sync live charging bay availability, bookings, and reminders.' },
        { name: 'Network State', reason: 'Show offline status clearly inside basement parking garages.' },
        { name: 'Notifications', reason: 'Deliver upcoming slot start, finish, and extension alerts.' },
      ],
      penalty_policy: {
        grace_period_min: 5,
        base_fee_inr: 25,
        per_minute_inr: 5,
      },
      changelog: [
        {
          version: '1.0.0',
          date: 'December 2026',
          notes: [
            'Installable mobile web app (PWA) with home-screen icon and offline shell.',
            'Real Android Studio / Kotlin APK wrapper project with automated GitHub Actions build.',
            'Live Reminders drawer with configurable pre-start and pre-end alerts.',
            'Overstay penalty tracking and peer-approved time extension petitions.',
          ],
        },
      ],
    });
  });

  app.get('/api/mobile/download-apk', (_req, res) => {
    const apk = findValidCompiledApk();
    if (!apk) {
      return res.status(404).json({
        apk_available: false,
        message: 'A signed Android .apk binary is not compiled on this server yet. You can install FedGrid directly on your phone from this browser, or download the ready Android Studio project (.zip) to compile FedGrid.apk.',
        android_project_url: '/api/mobile/android-project.zip',
      });
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="FedGrid-v${APP_VERSION}.apk"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', String(apk.sizeBytes));
    fs.createReadStream(apk.path).pipe(res);
  });

  app.get('/api/mobile/android-project.zip', (req, res) => {
    const files = collectProjectFiles(ANDROID_PROJECT_DIR);
    if (files.length === 0) {
      return res.status(404).json({ message: 'Android project template files were not found.' });
    }
    const appUrl = resolvePublicAppUrl(req);
    const entries: ZipEntry[] = files.map((filePath) => {
      const rel = path.relative(ANDROID_PROJECT_DIR, filePath).replace(/\\/g, '/');
      let data = fs.readFileSync(filePath);
      if (rel === 'app/src/main/res/values/strings.xml') {
        const updatedXml = data
          .toString('utf8')
          .replace(
            /<string name="fedgrid_app_url">.*?<\/string>/,
            `<string name="fedgrid_app_url">${xmlEscape(appUrl)}</string>`
          );
        data = Buffer.from(updatedXml, 'utf8');
      }
      return { name: `FedGrid-Android/${rel}`, data };
    });

    const zipBuf = createZipBuffer(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="FedGrid-Android-v${APP_VERSION}.zip"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', String(zipBuf.length));
    res.send(zipBuf);
  });
}
