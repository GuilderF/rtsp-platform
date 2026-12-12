function getCameraId(camera = {}, index = 0) {
  return camera.id || camera.ip || camera.url || `camera-${index}`;
}

function hasEmbeddedRtspCredentials(url) {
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

function createCameraModel({
  dbFile,
  probeConcurrency,
  probeIntervalMs,
  healthCache,
  normalizeErrorMessage,
  safeToNumber,
}) {
  function getHealthState(cameraId, rawCamera = {}) {
    const cached = healthCache.get(cameraId);
    if (cached) {
      return cached;
    }

    return {
      status:
        rawCamera.status ||
        (rawCamera.online === true
          ? "online"
          : rawCamera.online === false
            ? "offline"
            : "checking"),
      checkedAt: rawCamera.lastCheckedAt || null,
      lastSeenAt: rawCamera.lastSeenAt || null,
      responseTimeMs:
        typeof rawCamera.responseTimeMs === "number" ? rawCamera.responseTimeMs : null,
      error: rawCamera.lastError || null,
      consecutiveSuccesses: Number(rawCamera.consecutiveSuccesses) || 0,
      consecutiveFailures: Number(rawCamera.consecutiveFailures) || 0,
    };
  }

  function normalizeCamera(camera = {}, index = 0) {
    const id = getCameraId(camera, index);
    const lat = safeToNumber(camera.lat);
    const lon = safeToNumber(camera.lon);
    const hasCoords = lat !== null && lon !== null && !(lat === 0 && lon === 0);
    const health = getHealthState(id, camera);
    const status = health.status || "checking";
    const error = health.error || camera.lastError;
    const lastError = status !== "online" && error ? normalizeErrorMessage(error) : null;

    return {
      id,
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
      authRequired: Boolean(camera.credentials) || hasEmbeddedRtspCredentials(camera.url),
      favorite: camera.favorite === true,
      status,
      online: status === "online",
      updatedAt: camera.updatedAt || null,
      lastCheckedAt: health.checkedAt || null,
      lastSeenAt: health.lastSeenAt || null,
      responseTimeMs: health.responseTimeMs ?? null,
      lastError,
    };
  }

  function buildDevices(cameras) {
    const groups = new Map();

    cameras.forEach((camera) => {
      const groupKey = camera.groupId || camera.ip;
      const existing = groups.get(groupKey);

      if (existing) {
        existing.streamIds.push(camera.id);
        existing.streamCount += 1;
        existing.hasProtectedStreams = existing.hasProtectedStreams || camera.authRequired === true;
        existing.hasOpenStreams = existing.hasOpenStreams || camera.authRequired !== true;
        existing.favorite = existing.favorite || camera.favorite === true;
        existing.statusCounts[camera.status] = (existing.statusCounts[camera.status] || 0) + 1;
        if (
          !existing.primaryCamera ||
          (existing.primaryCamera.status !== "online" && camera.status === "online") ||
          (existing.primaryCamera.status === "offline" && camera.status === "checking")
        ) {
          existing.primaryCamera = camera;
        }
        return;
      }

      groups.set(groupKey, {
        id: groupKey,
        groupId: camera.groupId || null,
        ip: camera.ip,
        city: camera.city,
        country: camera.country,
        lat: camera.lat,
        lon: camera.lon,
        asn: camera.asn,
        org: camera.org,
        isDvr: camera.isDvr === true,
        favorite: camera.favorite === true,
        hasProtectedStreams: camera.authRequired === true,
        hasOpenStreams: camera.authRequired !== true,
        streamCount: 1,
        streamIds: [camera.id],
        statusCounts: {
          online: camera.status === "online" ? 1 : 0,
          checking: camera.status === "checking" ? 1 : 0,
          offline: camera.status === "offline" ? 1 : 0,
        },
        primaryCamera: camera,
      });
    });

    return Array.from(groups.values())
      .map((group) => {
        const status =
          group.statusCounts.online > 0
            ? "online"
            : group.statusCounts.checking > 0
              ? "checking"
              : "offline";
        const authMode =
          group.hasOpenStreams && group.hasProtectedStreams
            ? "mixed"
            : group.hasProtectedStreams
              ? "protected"
              : "open";

        return {
          id: group.id,
          groupId: group.groupId,
          ip: group.ip,
          city: group.city,
          country: group.country,
          lat: group.lat,
          lon: group.lon,
          asn: group.asn,
          org: group.org,
          isDvr: group.isDvr || group.streamCount > 1,
          favorite: group.favorite === true,
          authMode,
          hasProtectedStreams: group.hasProtectedStreams === true,
          hasOpenStreams: group.hasOpenStreams === true,
          streamCount: group.streamCount,
          streamIds: group.streamIds,
          status,
          statusCounts: group.statusCounts,
          primaryCameraId: group.primaryCamera?.id || null,
        };
      })
      .sort((left, right) => {
        const statusWeight = { online: 0, checking: 1, offline: 2 };
        if ((left.favorite === true) !== (right.favorite === true)) {
          return left.favorite === true ? -1 : 1;
        }
        if (statusWeight[left.status] !== statusWeight[right.status]) {
          return statusWeight[left.status] - statusWeight[right.status];
        }
        return `${left.country}${left.city}${left.ip}`.localeCompare(
          `${right.country}${right.city}${right.ip}`
        );
      });
  }

  function getStats(cameras) {
    const online = cameras.filter((camera) => camera.status === "online").length;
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
      dbFile,
      probeIntervalMs,
      probeConcurrency,
    };
  }

  function getDeviceStats(devices) {
    return {
      total: devices.length,
      online: devices.filter((device) => device.status === "online").length,
      checking: devices.filter((device) => device.status === "checking").length,
      offline: devices.filter((device) => device.status === "offline").length,
      geolocated: devices.filter((device) => device.lat !== null && device.lon !== null).length,
    };
  }

  return {
    buildDevices,
    getCameraId,
    getDeviceStats,
    getHealthState,
    getStats,
    normalizeCamera,
  };
}

module.exports = {
  createCameraModel,
  getCameraId,
};
