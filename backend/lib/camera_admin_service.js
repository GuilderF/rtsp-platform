"use strict";

function createCameraAdminService({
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
} = {}) {
  function parseManualRtspUrl(url) {
    if (!isValidRtspUrl(url)) {
      return null;
    }

    try {
      const parsed = new URL(url);
      const pathName = parsed.pathname || "/";
      const fullPath = parsed.search ? `${pathName}${parsed.search}` : pathName;
      const credentials =
        parsed.username || parsed.password
          ? `${decodeURIComponent(parsed.username || "")}:${decodeURIComponent(
              parsed.password || ""
            )}`
          : null;

      return {
        ip: parsed.hostname,
        port: Number(parsed.port) || 554,
        path: fullPath,
        credentials,
        url,
      };
    } catch {
      return null;
    }
  }

  function buildManualCameraId(parsedUrl) {
    const sanitizedPath = String(parsedUrl.path || "/")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64);

    return `manual-${parsedUrl.ip}-${parsedUrl.port}-${sanitizedPath || "root"}`;
  }

  function loadCameras() {
    const cameras = readDatabaseFile().map(normalizeCamera);
    const overrideStore = readOverrideStore();
    return applyOverridesToCameras(cameras, overrideStore);
  }

  function getCameraById(cameraId) {
    return loadCameras().find((camera) => camera.id === cameraId) || null;
  }

  function getBaseCameraById(cameraId) {
    return readDatabaseFile()
      .map(normalizeCamera)
      .find((camera) => camera.id === cameraId) || null;
  }

  function getManualCameraById(cameraId) {
    const store = readOverrideStore();
    const manualCamera = store?.manualCameras?.[cameraId];
    return manualCamera ? normalizeCamera(manualCamera) : null;
  }

  function getCameraGroup(groupId) {
    if (!groupId) {
      return [];
    }

    const group = loadCameras()
      .filter(
        (camera) => camera.groupId === groupId || (!camera.groupId && camera.ip === groupId)
      )
      .filter((camera) => isValidRtspUrl(camera.url))
      .sort((left, right) =>
        `${left.channelLabel || left.path || left.url}`.localeCompare(
          `${right.channelLabel || right.path || right.url}`
        )
      );

    const onlineOnly = group.filter((camera) => camera.status === "online");
    return onlineOnly.length ? onlineOnly : group;
  }

  function getManagedCameraItems() {
    const visibleItems = loadCameras();
    const overrideStore = readOverrideStore();
    const visibleById = new Map(visibleItems.map((camera) => [camera.id, camera]));

    Object.entries(overrideStore.cameraOverrides || {}).forEach(([cameraId, override]) => {
      if (override?.hidden !== true || visibleById.has(cameraId)) {
        return;
      }

      const baseCamera = getBaseCameraById(cameraId) || getManualCameraById(cameraId);
      if (!baseCamera) {
        return;
      }

      visibleById.set(cameraId, {
        ...baseCamera,
        ...override,
        hidden: true,
        hasOverride: true,
        ignored: override.ignored === true,
      });
    });

    return listManagedItems(Array.from(visibleById.values()));
  }

  function updateCameraOverride(cameraId, payload) {
    const storedCamera = getBaseCameraById(cameraId) || getManualCameraById(cameraId);
    if (!storedCamera) {
      const error = new Error("Camera nao encontrada para override.");
      error.code = "CAMERA_NOT_FOUND";
      throw error;
    }

    const currentStore = readOverrideStore();
    const nextStore = upsertCameraOverride(currentStore, cameraId, payload);
    writeOverrideStoreFile(nextStore);
    queueBroadcast(0, { includeCameras: true });

    return loadCameras().find((camera) => camera.id === cameraId) || {
      ...storedCamera,
      hidden: payload.hidden === true,
    };
  }

  function removeCameraOverride(cameraId) {
    const currentStore = readOverrideStore();
    const nextStore = clearCameraOverride(currentStore, cameraId);
    writeOverrideStoreFile(nextStore);
    queueBroadcast(0, { includeCameras: true });
  }

  function createManualCamera(payload = {}) {
    const parsedUrl = parseManualRtspUrl(payload.url);
    if (!parsedUrl) {
      const error = new Error("URL RTSP invalida.");
      error.code = "INVALID_RTSP_URL";
      throw error;
    }

    if (!isAuthorizedRtspUrl(parsedUrl.url)) {
      const error = new Error("O IP da câmera está fora do escopo autorizado.");
      error.code = "RTSP_OUT_OF_SCOPE";
      throw error;
    }

    const cameraId = buildManualCameraId(parsedUrl);
    const existing = getCameraById(cameraId);
    if (existing) {
      const error = new Error("Ja existe uma camera manual com esta URL.");
      error.code = "MANUAL_CAMERA_EXISTS";
      throw error;
    }

    const nowIso = new Date().toISOString();
    const item = normalizeCamera({
      id: cameraId,
      ...parsedUrl,
      city:
        typeof payload.city === "string" && payload.city.trim() ? payload.city.trim() : "Unknown",
      country:
        typeof payload.country === "string" && payload.country.trim()
          ? payload.country.trim()
          : "Unknown",
      asn: typeof payload.asn === "string" && payload.asn.trim() ? payload.asn.trim() : null,
      org: typeof payload.org === "string" && payload.org.trim() ? payload.org.trim() : null,
      channelLabel:
        typeof payload.channelLabel === "string" && payload.channelLabel.trim()
          ? payload.channelLabel.trim()
          : null,
      notes:
        typeof payload.notes === "string" && payload.notes.trim() ? payload.notes.trim() : null,
      groupId:
        typeof payload.groupId === "string" && payload.groupId.trim()
          ? payload.groupId.trim()
          : null,
      groupSize: 1,
      distinctCameraCount: 1,
      isDvr: payload.isDvr === true,
      status: "checking",
      online: false,
      updatedAt: nowIso,
      lastCheckedAt: null,
      lastSeenAt: null,
      source: "manual",
      isManual: true,
    });

    const currentStore = readOverrideStore();
    const nextStore = upsertManualCamera(currentStore, {
      ...item,
      firstSeen: nowIso,
      source: "manual",
      isManual: true,
    });
    writeOverrideStoreFile(nextStore);
    queueBroadcast(0, { includeCameras: true });

    return item;
  }

  function removeManualCamera(cameraId) {
    const currentStore = readOverrideStore();
    const nextStore = deleteManualCamera(currentStore, cameraId);
    writeOverrideStoreFile(nextStore);
    queueBroadcast(0, { includeCameras: true });
  }

  return {
    loadCameras,
    getCameraById,
    getManagedCameraItems,
    getCameraGroup,
    updateCameraOverride,
    removeCameraOverride,
    createManualCamera,
    removeManualCamera,
    updateManualCamera,
  };
}

module.exports = {
  createCameraAdminService,
};
