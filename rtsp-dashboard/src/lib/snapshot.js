export const SNAPSHOT_SCHEMA_VERSION = 1;

export function hasEmbeddedRtspCredentials(url) {
  if (typeof url !== "string" || !url.includes("@")) {
    return false;
  }

  try {
    const parsed = new URL(url);
    return Boolean(parsed.username || parsed.password);
  } catch {
    return /^rtsp:\/\/[^/\s@]+:[^/\s@]*@/i.test(url);
  }
}

export function createDefaultScanState() {
  return {
    status: "idle",
    currentPhase: "idle",
    currentPhaseLabel: "Aguardando scan",
    isRunning: false,
    mode: null,
    startedAt: null,
    finishedAt: null,
    updatedAt: null,
    progress: {
      discoveryPercent: null,
      discoveryFound: 0,
      discoveredIps: 0,
      validationCurrent: 0,
      validationTotal: 0,
      validationLastIp: null,
      validStreams: 0,
    },
    phases: [],
    recentEntries: [],
  };
}

export function createDefaultBulkProbeState() {
  return {
    running: false,
    filter: "offline",
    total: 0,
    completed: 0,
    recovered: 0,
    remaining: 0,
    startedAt: null,
    updatedAt: null,
  };
}

export function createDefaultScannerControlState() {
  return {
    lockExists: false,
    pid: null,
    cronManaged: true,
  };
}

export function createDefaultAnalyticsState() {
  return {
    overview: null,
    countries: [],
    history: [],
    growth: {
      summary: null,
      latestRun: null,
      recentRuns: [],
    },
    rankings: {
      stability: [],
      latency: [],
    },
  };
}

export function normalizeDevice(device = {}, index = 0) {
  const lat = Number(device.lat);
  const lon = Number(device.lon);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);

  return {
    id: device.id || device.groupId || device.ip || `device-${index}`,
    groupId: device.groupId || null,
    ip: device.ip || "unknown",
    city: device.city || "Unknown",
    country: device.country || "Unknown",
    lat: hasCoords ? lat : null,
    lon: hasCoords ? lon : null,
    asn: device.asn || null,
    org: device.org || null,
    isDvr: device.isDvr === true,
    favorite: device.favorite === true,
    authMode: device.authMode || "open",
    hasProtectedStreams: device.hasProtectedStreams === true,
    hasOpenStreams: device.hasOpenStreams !== false,
    streamCount: Number(device.streamCount) || 1,
    streamIds: Array.isArray(device.streamIds) ? device.streamIds : [],
    status: device.status || "checking",
    statusCounts: {
      online: Number(device.statusCounts?.online) || 0,
      checking: Number(device.statusCounts?.checking) || 0,
      offline: Number(device.statusCounts?.offline) || 0,
    },
    primaryCameraId: device.primaryCameraId || null,
  };
}

export function normalizeCamera(camera = {}, index = 0) {
  const lat = Number(camera.lat);
  const lon = Number(camera.lon);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);
  const status =
    camera.status ||
    (camera.online === true ? "online" : camera.online === false ? "offline" : "checking");
  const authRequired = Boolean(camera.credentials) || hasEmbeddedRtspCredentials(camera.url);

  return {
    id: camera.id || camera.ip || camera.url || `camera-${index}`,
    ip: camera.ip || "unknown",
    url: camera.url || "",
    port: Number(camera.port) || 554,
    path: camera.path || "/",
    credentials: camera.credentials || null,
    city: camera.city || "Unknown",
    country: camera.country || "Unknown",
    lat: hasCoords ? lat : null,
    lon: hasCoords ? lon : null,
    asn: camera.asn || null,
    org: camera.org || null,
    groupId: camera.groupId || null,
    groupSize: Number(camera.groupSize) || 1,
    distinctCameraCount: Number(camera.distinctCameraCount) || Number(camera.groupSize) || 1,
    isDvr: camera.isDvr === true,
    channelLabel: camera.channelLabel || null,
    authRequired,
    inScope: camera.inScope !== false,
    favorite: camera.favorite === true,
    notes: camera.notes || null,
    ignored: camera.ignored === true,
    hasOverride: camera.hasOverride === true,
    status,
    online: status === "online",
    updatedAt: camera.updatedAt || null,
    lastCheckedAt: camera.lastCheckedAt || null,
    lastSeenAt: camera.lastSeenAt || null,
    responseTimeMs:
      typeof camera.responseTimeMs === "number" ? camera.responseTimeMs : null,
    lastError: camera.lastError || null,
  };
}

export function enrichDevicesWithExposure(devices, cameras) {
  const exposureByGroupId = new Map();

  cameras.forEach((camera) => {
    const groupId = camera.groupId || camera.ip;
    const exposure = exposureByGroupId.get(groupId) || {
      hasProtectedStreams: false,
      hasOpenStreams: false,
    };
    if (camera.authRequired) {
      exposure.hasProtectedStreams = true;
    } else {
      exposure.hasOpenStreams = true;
    }
    exposureByGroupId.set(groupId, exposure);
  });

  return devices.map((device) => {
    const groupId = device.groupId || device.ip;
    const derived = exposureByGroupId.get(groupId);
    const hasProtectedStreams = derived
      ? derived.hasProtectedStreams
      : device.hasProtectedStreams === true;
    const hasOpenStreams = derived
      ? derived.hasOpenStreams
      : device.hasOpenStreams !== false;
    const authMode =
      hasOpenStreams && hasProtectedStreams
        ? "mixed"
        : hasProtectedStreams
          ? "protected"
          : "open";

    return {
      ...device,
      hasProtectedStreams,
      hasOpenStreams,
      authMode,
    };
  });
}

export function deriveStats(cameras, backendStats) {
  if (backendStats) {
    return backendStats;
  }

  const online = cameras.filter((camera) => camera.online).length;
  const offline = cameras.filter((camera) => camera.status === "offline").length;
  const checking = cameras.filter((camera) => camera.status === "checking").length;
  const geolocated = cameras.filter((camera) => camera.lat !== null && camera.lon !== null).length;
  const countries = new Set(cameras.map((camera) => camera.country).filter(Boolean)).size;

  return {
    total: cameras.length,
    online,
    offline,
    checking,
    geolocated,
    countries,
  };
}

export function normalizeSnapshotPayload(payload) {
  if (Array.isArray(payload)) {
    return {
      schemaVersion: null,
      generatedAt: null,
      items: payload,
      devices: [],
      stats: null,
      deviceStats: null,
      scan: null,
      scannerControl: null,
      bulkProbe: null,
    };
  }

  return {
    schemaVersion:
      Number.isInteger(payload?.schemaVersion) ? payload.schemaVersion : null,
    generatedAt: payload?.generatedAt || null,
    items: Array.isArray(payload?.items) ? payload.items : [],
    devices: Array.isArray(payload?.devices) ? payload.devices : [],
    stats: payload?.stats || null,
    deviceStats: payload?.deviceStats || null,
    scan: payload?.scan || null,
    scannerControl: payload?.scannerControl || null,
    bulkProbe: payload?.bulkProbe || null,
  };
}
