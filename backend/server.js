const express = require("express");
const fs = require("fs");
const path = require("path");
const http = require("http");
const os = require("node:os");
const cors = require("cors");
const { spawn } = require("child_process");
const { execFileSync } = require("child_process");
const WebSocket = require("ws");
const { createCameraModel } = require("./lib/camera_model");
const { createCameraAdminService } = require("./lib/camera_admin_service");
const { createJsonFileStore } = require("./lib/json_file_store");
const { createInventoryScope } = require("./lib/inventory_scope");
const { createPlayerService } = require("./lib/player_service");
const { createProbeService } = require("./lib/probe_service");
const { createScannerControlService } = require("./lib/scanner_control_service");
const { createAdminRouter } = require("./routes/admin_routes");
const { createMediaRouter } = require("./routes/media_routes");
const { createStatusRouter } = require("./routes/status_routes");
const { createScanRuntime } = require("./lib/scan_runtime");
const { createSnapshotBuilder } = require("./lib/snapshot_builder");
const {
  applyOverridesToCameras,
  clearCameraOverride,
  deleteManualCamera,
  listManagedItems,
  loadOverrideStore,
  updateManualCamera,
  upsertManualCamera,
  upsertCameraOverride,
} = require("./manual_overrides");

const app = express();
const server = http.createServer(app);

const PORT = Number(process.env.PORT || 3001);
const HOST = "127.0.0.1";
const localHosts = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
const localOrigins = new Set(
  [PORT, 4173, 5173].flatMap((port) => [
    `http://${HOST}:${port}`,
    `http://localhost:${port}`,
  ])
);
const PYTHON_BIN = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");
function isLocalRequest({ headers }) {
  return localHosts.has(headers.host) && (!headers.origin || localOrigins.has(headers.origin));
}

const wss = new WebSocket.Server({ server, verifyClient: ({ req }) => isLocalRequest(req) });
const IS_LINUX = process.platform === "linux";
const PLAYER_BIN = process.env.PLAYER_BIN || "ffplay";
const GROUP_PLAYER_BIN =
  process.env.GROUP_PLAYER_BIN ||
  (IS_LINUX && fs.existsSync("/bin/mpv") ? "/bin/mpv" : null);
const FFMPEG_BIN = process.env.FFMPEG_BIN || "ffmpeg";
const FFPROBE_BIN = process.env.FFPROBE_BIN || "ffprobe";
const PLAYER_DISPLAY = IS_LINUX ? process.env.PLAYER_DISPLAY || process.env.DISPLAY || ":0" : null;
const PLAYER_XAUTHORITY = IS_LINUX ? resolvePlayerXauthority() : null;
const PLAYER_SCREEN_WIDTH = Math.max(640, Number(process.env.PLAYER_SCREEN_WIDTH || 1920));
const PLAYER_SCREEN_HEIGHT = Math.max(480, Number(process.env.PLAYER_SCREEN_HEIGHT || 1080));
const PLAYER_WINDOW_MARGIN = Math.max(0, Number(process.env.PLAYER_WINDOW_MARGIN || 16));
const PLAYER_REPLACE_EXISTING = process.env.PLAYER_REPLACE_EXISTING !== "false";
const MAX_GROUP_PLAYER_WINDOWS = Math.max(1, Number(process.env.MAX_GROUP_PLAYER_WINDOWS || 64));
const DB_FILE =
  process.env.DB_FILE || path.resolve(__dirname, "../rtsp-core/scanner/database.json");
const ANALYTICS_DB_FILE =
  process.env.ANALYTICS_DB_FILE || path.resolve(__dirname, "../rtsp-core/scanner/analytics.db");
const SCANNER_DIR =
  process.env.SCANNER_DIR || path.resolve(__dirname, "../rtsp-core/scanner");
const ANALYTICS_SCRIPT =
  process.env.ANALYTICS_SCRIPT || path.join(__dirname, "scripts", "analytics_store.py");
const OVERRIDES_FILE =
  process.env.OVERRIDES_FILE || path.resolve(__dirname, "../rtsp-core/scanner/manual_overrides.json");
const INVENTORY_SCOPE_FILE =
  process.env.INVENTORY_SCOPE_FILE || path.join(path.dirname(OVERRIDES_FILE), "inventory_scope.json");
const WATCH_ENABLED = process.env.WATCH_DB !== "false";
const PROBE_INTERVAL_MS = Number(process.env.PROBE_INTERVAL_MS || 120000);
const PROBE_TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS || 6500);
const PROBE_CONCURRENCY = Math.max(1, Number(process.env.PROBE_CONCURRENCY || 6));
const PROBE_FAILURE_THRESHOLD = Math.max(1, Number(process.env.PROBE_FAILURE_THRESHOLD || 2));
const PREVIEW_WIDTH = Number(process.env.PREVIEW_WIDTH || 960);
const PREVIEW_FPS = Number(process.env.PREVIEW_FPS || 4);
const PREVIEW_TIMEOUT_MS = Number(process.env.PREVIEW_TIMEOUT_MS || 12000);
const SCAN_POLL_INTERVAL_MS = Number(process.env.SCAN_POLL_INTERVAL_MS || 1500);
const MAX_SCAN_LOG_ENTRIES = Number(process.env.MAX_SCAN_LOG_ENTRIES || 160);
const INITIAL_SCAN_READ_BYTES = Number(process.env.INITIAL_SCAN_READ_BYTES || 32768);
const BROADCAST_MIN_INTERVAL_MS = Number(process.env.BROADCAST_MIN_INTERVAL_MS || 5000);
const SNAPSHOT_SCHEMA_VERSION = 1;

const SCAN_LOG_FILE = path.join(SCANNER_DIR, "scan.log");
const CRON_LOG_FILE = path.join(SCANNER_DIR, "cron.log");
const SCAN_LOCK_FILE = path.join(SCANNER_DIR, "scan.lock");
const VALID_STREAMS_FILE = path.join(SCANNER_DIR, "valid_streams.txt");
const PLAYER_LOG_FILE = path.join(SCANNER_DIR, "player.log");
const POSITION_WINDOW_SCRIPT = path.join(__dirname, "scripts", "position_window.py");
const DASHBOARD_DIR = path.resolve(__dirname, "../rtsp-dashboard/dist");
const RUN_SCAN_SCRIPT = path.join(SCANNER_DIR, "run_scan.sh");
const STOP_SCAN_SCRIPT = path.join(SCANNER_DIR, "stop_scan.sh");

const databaseStore = createJsonFileStore(DB_FILE, []);
const overrideStoreFile = createJsonFileStore(OVERRIDES_FILE, loadOverrideStore(OVERRIDES_FILE));

const healthCache = new Map();
let broadcastTimer = null;
let probeTimer = null;
let scanPollTimer = null;
let analyticsSyncTimer = null;
const analyticsChecks = [];
let probeSweepRunning = false;
let lastBroadcastAt = 0;
let suppressDbWatchUntil = 0;
let pendingBroadcastIncludeCameras = false;
const pendingBroadcastCameraIds = new Set();

app.use((req, res, next) => {
  if (!isLocalRequest(req) || req.headers["sec-fetch-site"] === "cross-site") {
    return res.status(403).json({ ok: false, error: "Origem local obrigatória." });
  }
  return next();
});
app.use(cors({ origin: [...localOrigins] }));
app.use(express.json({ limit: "32kb" }));

function resolvePlayerXauthority() {
  if (process.env.PLAYER_XAUTHORITY) {
    return process.env.PLAYER_XAUTHORITY;
  }

  if (process.env.XAUTHORITY) {
    return process.env.XAUTHORITY;
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
  const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;

  try {
    const candidates = fs
      .readdirSync(runtimeDir)
      .filter((entry) => entry.startsWith("xauth_"))
      .map((entry) => {
        const filePath = path.join(runtimeDir, entry);
        return {
          filePath,
          mtimeMs: fs.statSync(filePath).mtimeMs,
        };
      })
      .sort((left, right) => right.mtimeMs - left.mtimeMs);

    if (candidates[0]?.filePath) {
      return candidates[0].filePath;
    }
  } catch {
    // Fall back to the conventional Xauthority path below.
  }

  return path.join(os.homedir(), ".Xauthority");
}

function readDatabaseFile() {
  const payload = databaseStore.read();
  return Array.isArray(payload) ? payload : [];
}

function writeDatabaseFile(payload) {
  suppressDbWatchUntil = Date.now() + 1500;
  databaseStore.write(Array.isArray(payload) ? payload : []);
}

function readOverrideStore() {
  const payload = overrideStoreFile.read();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return loadOverrideStore(OVERRIDES_FILE);
  }

  return {
    cameraOverrides:
      payload.cameraOverrides &&
      typeof payload.cameraOverrides === "object" &&
      !Array.isArray(payload.cameraOverrides)
        ? payload.cameraOverrides
        : {},
    manualCameras:
      payload.manualCameras &&
      typeof payload.manualCameras === "object" &&
      !Array.isArray(payload.manualCameras)
        ? payload.manualCameras
        : {},
  };
}

function writeOverrideStoreFile(payload) {
  const normalized =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? {
          cameraOverrides:
            payload.cameraOverrides &&
            typeof payload.cameraOverrides === "object" &&
            !Array.isArray(payload.cameraOverrides)
              ? payload.cameraOverrides
              : {},
          manualCameras:
            payload.manualCameras &&
            typeof payload.manualCameras === "object" &&
            !Array.isArray(payload.manualCameras)
              ? payload.manualCameras
              : {},
        }
      : loadOverrideStore(OVERRIDES_FILE);

  overrideStoreFile.write(normalized);
  scheduleAnalyticsSync();
}

function scheduleWindowPlacement(title, pid, left, top, width, height) {
  if (!IS_LINUX || !pid) {
    return;
  }

  const child = spawn(
    PYTHON_BIN,
    [
      POSITION_WINDOW_SCRIPT,
      title,
      String(pid),
      String(left),
      String(top),
      String(width),
      String(height),
    ],
    {
      detached: true,
      stdio: "ignore",
      shell: false,
      env: {
        ...process.env,
        DISPLAY: PLAYER_DISPLAY,
        XAUTHORITY: PLAYER_XAUTHORITY,
        WAYLAND_DISPLAY: "",
      },
    }
  );

  child.on("error", (error) => {
    console.error("[backend] window placement failed:", error.message);
  });

  child.unref();
}

function safeToNumber(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
}

const cameraModel = createCameraModel({
  dbFile: DB_FILE,
  probeConcurrency: PROBE_CONCURRENCY,
  probeIntervalMs: PROBE_INTERVAL_MS,
  healthCache,
  normalizeErrorMessage,
  safeToNumber,
});
const {
  buildDevices,
  getCameraId,
  getDeviceStats,
  getStats,
  normalizeCamera,
} = cameraModel;

function normalizeErrorMessage(error) {
  if (!error) {
    return "Camera sem resposta";
  }

  const normalized = String(error)
    .replace(/\b(?:rtsps?|https?):\/\/\S+/gi, "[endereço omitido]")
    .replace(/\s+/g, " ")
    .trim();

  if (/rw_timeout|Option not found/i.test(normalized)) {
    return "Versao antiga do backend registrou um erro de compatibilidade do ffmpeg/ffprobe. Revalide a camera.";
  }

  return normalized;
}

function isValidRtspUrl(url) {
  if (typeof url !== "string") {
    return false;
  }

  try {
    const parsed = new URL(url);
    return parsed.protocol === "rtsp:";
  } catch {
    return false;
  }
}

const scannerControlService = createScannerControlService({
  scannerDir: SCANNER_DIR,
  scanLockFile: SCAN_LOCK_FILE,
  runScanScript: RUN_SCAN_SCRIPT,
  stopScanScript: STOP_SCAN_SCRIPT,
  pythonBin: PYTHON_BIN,
});
const {
  getScannerRangesState,
  getScannerControlState,
  normalizeScannerGeoFilters,
  startScanner,
  stopScanner,
  readAuthorizedRanges,
} = scannerControlService;

let authorizedRanges = [];
try {
  authorizedRanges = readAuthorizedRanges().map((cidr) => cidr.trim());
} catch (error) {
  console.warn(`[backend] verificações RTSP bloqueadas: ${error.message}`);
}

const inventoryScope = createInventoryScope({
  authorizedRanges,
  filePath: INVENTORY_SCOPE_FILE,
  loadCameras: () => loadCameras(),
});
const isAuthorizedRtspUrl = inventoryScope.allows;

const scanRuntime = createScanRuntime({
  scanLogFile: SCAN_LOG_FILE,
  cronLogFile: CRON_LOG_FILE,
  scanLockFile: SCAN_LOCK_FILE,
  validStreamsFile: VALID_STREAMS_FILE,
  initialScanReadBytes: INITIAL_SCAN_READ_BYTES,
  maxScanLogEntries: MAX_SCAN_LOG_ENTRIES,
  getScannerRangesState,
});
const {
  getScanSnapshot,
  initializeScanState,
  pollScanLogs,
} = scanRuntime;

function runAnalyticsCommand(command, extraArgs = []) {
  if (analyticsSyncTimer || analyticsChecks.length) {
    syncAnalytics();
  }
  const stdout = execFileSync(
    PYTHON_BIN,
    [ANALYTICS_SCRIPT, command, "--analytics-db", ANALYTICS_DB_FILE, ...extraArgs],
    {
      encoding: "utf8",
      maxBuffer: 1024 * 1024 * 8,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  return JSON.parse(stdout);
}

function syncAnalytics() {
  clearTimeout(analyticsSyncTimer);
  analyticsSyncTimer = null;

  const registered = new Map();
  const store = readOverrideStore();
  const cameras = [...readDatabaseFile(), ...Object.values(store.manualCameras)];
  cameras.forEach((camera, index) => {
    if (!camera || typeof camera !== "object") {
      return;
    }
    const normalized = normalizeCamera(camera, index);
    if (!isValidRtspUrl(normalized.url)) {
      return;
    }
    const endpoint = new URL(normalized.url);
    registered.set(normalized.id, {
      id: normalized.id,
      ip: endpoint.hostname,
      url: `rtsp://${endpoint.host}`,
      port: normalized.port,
      country: normalized.country,
      city: normalized.city,
      asn: normalized.asn,
      org: normalized.org,
      groupId: normalized.groupId,
      groupSize: normalized.groupSize,
      isDvr: normalized.isDvr,
      status: normalized.status,
      responseTimeMs: normalized.responseTimeMs,
      firstSeen: camera.firstSeen || camera.updatedAt,
      lastSeenAt: normalized.lastSeenAt,
      lastCheckedAt: normalized.lastCheckedAt,
      updatedAt: normalized.updatedAt,
      lastError: normalized.lastError,
    });
  });

  try {
    execFileSync(
      PYTHON_BIN,
      [ANALYTICS_SCRIPT, "sync", "--stdin", "--analytics-db", ANALYTICS_DB_FILE],
      {
        encoding: "utf8",
        input: JSON.stringify({ cameras: [...registered.values()], checks: analyticsChecks }),
        maxBuffer: 1024 * 1024 * 8,
        stdio: ["pipe", "pipe", "pipe"],
      }
    );
    analyticsChecks.length = 0;
  } catch (error) {
    console.warn(`[backend] analytics sync failed: ${error.message}`);
  }
}

function scheduleAnalyticsSync(delay = 200) {
  if (!analyticsSyncTimer) {
    analyticsSyncTimer = setTimeout(syncAnalytics, Math.max(0, delay));
  }
}

function broadcastSnapshot({ includeCameras = false, cameraIds = [] } = {}) {
  const payload = JSON.stringify(
    includeCameras ? createSnapshot() : createTelemetrySnapshot(cameraIds)
  );

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function queueBroadcast(delay = 150, options = {}) {
  clearTimeout(broadcastTimer);
  if (options.includeCameras === true) {
    pendingBroadcastIncludeCameras = true;
  }
  if (Array.isArray(options.cameraIds)) {
    options.cameraIds.forEach((cameraId) => {
      if (cameraId) {
        pendingBroadcastCameraIds.add(cameraId);
      }
    });
  }
  const elapsed = Date.now() - lastBroadcastAt;
  const throttleDelay =
    elapsed >= BROADCAST_MIN_INTERVAL_MS ? 0 : BROADCAST_MIN_INTERVAL_MS - elapsed;

  broadcastTimer = setTimeout(() => {
    lastBroadcastAt = Date.now();
    broadcastSnapshot({
      includeCameras: pendingBroadcastIncludeCameras,
      cameraIds: Array.from(pendingBroadcastCameraIds),
    });
    pendingBroadcastIncludeCameras = false;
    pendingBroadcastCameraIds.clear();
  }, Math.max(delay, throttleDelay));
}
const cameraAdminService = createCameraAdminService({
  readDatabaseFile,
  readOverrideStore,
  writeOverrideStoreFile,
  normalizeCamera,
  applyOverridesToCameras,
  clearCameraOverride,
  deleteManualCamera,
  listManagedItems,
  updateManualCamera,
  upsertManualCamera,
  upsertCameraOverride,
  isValidRtspUrl,
  isAuthorizedRtspUrl,
  queueBroadcast,
});
const {
  loadCameras,
  getCameraById,
  getManagedCameraItems,
  getCameraGroup,
  updateCameraOverride,
  removeCameraOverride,
  createManualCamera,
  removeManualCamera,
  updateManualCamera: updateManualCameraHealth,
} = cameraAdminService;
const probeService = createProbeService({
  ffprobeBin: FFPROBE_BIN,
  probeConcurrency: PROBE_CONCURRENCY,
  probeIntervalMs: PROBE_INTERVAL_MS,
  probeTimeoutMs: PROBE_TIMEOUT_MS,
  probeFailureThreshold: PROBE_FAILURE_THRESHOLD,
  healthCache,
  readDatabaseFile,
  writeDatabaseFile,
  readOverrideStore,
  writeOverrideStoreFile,
  getCameraId,
  normalizeCamera,
  normalizeErrorMessage,
  isAuthorizedRtspUrl,
  loadCameras: () => loadCameras().filter((camera) => isAuthorizedRtspUrl(camera.url)),
  getCameraById: (cameraId) => {
    const camera = getCameraById(cameraId);
    return camera && isAuthorizedRtspUrl(camera.url) ? camera : null;
  },
  updateManualCamera: updateManualCameraHealth,
  recordCheck: (check) => analyticsChecks.push(check),
  queueBroadcast,
  scheduleAnalyticsSync,
});
const {
  getBulkProbeSnapshot,
  createCameraUpdate: getCameraUpdate,
  updatePreviewHealth,
  runProbeSweep,
  probeSingleCamera,
  probeManyCameras,
} = probeService;
const createCameraUpdate = (cameraId) => {
  const camera = getCameraById(cameraId);
  return camera && isAuthorizedRtspUrl(camera.url) ? getCameraUpdate(cameraId) : null;
};
const playerService = createPlayerService({
  playerBin: PLAYER_BIN,
  groupPlayerBin: GROUP_PLAYER_BIN,
  ffmpegBin: FFMPEG_BIN,
  playerDisplay: PLAYER_DISPLAY,
  playerXauthority: PLAYER_XAUTHORITY,
  playerScreenWidth: PLAYER_SCREEN_WIDTH,
  playerScreenHeight: PLAYER_SCREEN_HEIGHT,
  playerWindowMargin: PLAYER_WINDOW_MARGIN,
  playerReplaceExisting: PLAYER_REPLACE_EXISTING,
  maxGroupPlayerWindows: MAX_GROUP_PLAYER_WINDOWS,
  previewWidth: PREVIEW_WIDTH,
  previewFps: PREVIEW_FPS,
  playerLogFile: PLAYER_LOG_FILE,
  positionWindow: scheduleWindowPlacement,
  isValidRtspUrl: isAuthorizedRtspUrl,
  updatePreviewHealth,
});
const { launchPlayer, launchPlayerGroup, openPreviewStream } = playerService;
const snapshotBuilder = createSnapshotBuilder({
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  loadCameras: () => loadCameras().map((camera) => ({
    ...camera,
    inScope: isAuthorizedRtspUrl(camera.url),
  })),
  buildDevices,
  getStats,
  getDeviceStats,
  getScanSnapshot,
  getScannerControlState,
  getBulkProbeSnapshot,
  createCameraUpdate,
});
const { createSnapshot, createTelemetrySnapshot } = snapshotBuilder;

function scheduleProbeSweep(delay = PROBE_INTERVAL_MS) {
  clearTimeout(probeTimer);
  probeTimer = setTimeout(async () => {
    if (probeSweepRunning) {
      scheduleProbeSweep(PROBE_INTERVAL_MS);
      return;
    }

    probeSweepRunning = true;
    try {
      await runProbeSweep();
    } catch (error) {
      console.error("[backend] probe sweep failed:", error.message);
    } finally {
      probeSweepRunning = false;
      scheduleProbeSweep(PROBE_INTERVAL_MS);
    }
  }, delay);
}

function startScanLogMonitor() {
  initializeScanState();

  scanPollTimer = setInterval(() => {
    try {
      if (pollScanLogs()) {
        queueBroadcast(50);
      }
    } catch (error) {
      console.warn(`[backend] scan log monitor warning: ${error.message}`);
    }
  }, SCAN_POLL_INTERVAL_MS);
}

app.use(
  createStatusRouter({
    createSnapshot,
    getStats,
    loadCameras,
    buildDevices,
    getDeviceStats,
    runAnalyticsCommand,
    getScanSnapshot,
    getScannerControlState,
    getBulkProbeSnapshot,
    getManagedCameraItems,
    probeSweepRunning: () => probeSweepRunning,
  })
);

app.use(
  createAdminRouter({
    normalizeScannerGeoFilters,
    startScanner,
    stopScanner,
    queueBroadcast,
    updateCameraOverride,
    removeCameraOverride,
    createManualCamera,
    removeManualCamera,
    probeSingleCamera,
    probeManyCameras,
    inventoryScope,
  })
);

app.use(
  createMediaRouter({
    previewTimeoutMs: PREVIEW_TIMEOUT_MS,
    getCameraById,
    getCameraGroup,
    isValidRtspUrl: isAuthorizedRtspUrl,
    launchPlayer,
    launchPlayerGroup,
    openPreviewStream,
    updatePreviewHealth,
  })
);

app.get(["/", "/index.html"], (req, res, next) => {
  fs.readFile(path.join(DASHBOARD_DIR, "index.html"), "utf8", (error, html) => {
    if (error?.code === "ENOENT") {
      return res.status(503).type("text/plain").send("Na raiz do projeto, execute npm run setup para preparar o painel.");
    }
    if (error) {
      return next(error);
    }
    const page = html.replace("</head>", '<meta name="spectre-api-origin" content="same-origin" />\n  </head>');
    return res.set("Cache-Control", "no-cache").type("html").send(page);
  });
});

app.use(express.static(DASHBOARD_DIR, { index: false }));

wss.on("connection", (socket) => {
  socket.send(JSON.stringify(createSnapshot()));
});

if (WATCH_ENABLED) {
  try {
    fs.watch(DB_FILE, { persistent: false }, () => {
      if (Date.now() < suppressDbWatchUntil) {
        return;
      }

      queueBroadcast(50, { includeCameras: true });
      scheduleProbeSweep(1500);
      scheduleAnalyticsSync(400);
    });
  } catch (error) {
    console.warn(`[backend] database watch disabled: ${error.message}`);
  }
}

startScanLogMonitor();
scheduleProbeSweep(0);
scheduleAnalyticsSync(0);

server.listen(PORT, HOST, () => {
  console.log(`[backend] listening on http://${HOST}:${PORT}`);
  console.log(`[backend] using database ${DB_FILE}`);
  console.log(`[backend] analytics database ${ANALYTICS_DB_FILE}`);
});
