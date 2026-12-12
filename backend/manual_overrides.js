const fs = require("fs");
const path = require("path");

const EDITABLE_OVERRIDE_FIELDS = [
  "city",
  "country",
  "asn",
  "org",
  "channelLabel",
  "groupId",
  "isDvr",
  "notes",
  "ignored",
  "hidden",
];

function createEmptyStore() {
  return {
    cameraOverrides: {},
    manualCameras: {},
  };
}

function loadOverrideStore(filePath) {
  try {
    if (!fs.existsSync(filePath)) {
      return createEmptyStore();
    }

    const payload = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return createEmptyStore();
    }

    const cameraOverrides =
      payload.cameraOverrides &&
      typeof payload.cameraOverrides === "object" &&
      !Array.isArray(payload.cameraOverrides)
        ? payload.cameraOverrides
        : {};

    const manualCameras =
      payload.manualCameras &&
      typeof payload.manualCameras === "object" &&
      !Array.isArray(payload.manualCameras)
        ? payload.manualCameras
        : {};

    return {
      cameraOverrides,
      manualCameras,
    };
  } catch (error) {
    console.warn(`[backend] failed to read override store ${filePath}: ${error.message}`);
    return createEmptyStore();
  }
}

function saveOverrideStore(filePath, store) {
  const dirName = path.dirname(filePath);
  fs.mkdirSync(dirName, { recursive: true });

  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2));
  fs.renameSync(tempPath, filePath);
}

function normalizeOptionalString(value) {
  if (value === null || value === undefined) {
    return null;
  }

  const text = String(value).trim();
  return text ? text : null;
}

function normalizeOptionalBoolean(value) {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  return null;
}

function sanitizeOverrideInput(input = {}) {
  const next = {};

  EDITABLE_OVERRIDE_FIELDS.forEach((field) => {
    if (!Object.prototype.hasOwnProperty.call(input, field)) {
      return;
    }

    if (["isDvr", "ignored", "hidden"].includes(field)) {
      const normalizedBoolean = normalizeOptionalBoolean(input[field]);
      if (normalizedBoolean !== null) {
        next[field] = normalizedBoolean;
      }
      return;
    }

    const normalizedText = normalizeOptionalString(input[field]);
    if (normalizedText !== null) {
      next[field] = normalizedText;
    }
  });

  return next;
}

function applyOverridesToCameras(cameras, store) {
  const overrides = store?.cameraOverrides || {};
  const manualCameras = Object.values(store?.manualCameras || {}).filter(
    (camera) => camera && typeof camera === "object"
  );
  const mergedSource = [...cameras, ...manualCameras];

  const visibleCameras = mergedSource
    .map((camera) => {
      const override = overrides[camera.id] || {};
      if (override.hidden === true) {
        return null;
      }

      const merged = {
        ...camera,
        ...override,
        source: camera.source || "scanner",
        isManual: camera.isManual === true,
        notes: override.notes || camera.notes || null,
        ignored: override.ignored === true,
        hidden: false,
        hasOverride: Object.keys(override).length > 0,
      };

      return merged;
    })
    .filter(Boolean);

  const groupedCounts = new Map();
  visibleCameras.forEach((camera) => {
    const key = camera.groupId || (camera.isDvr ? camera.ip : null);
    if (!key) {
      return;
    }

    groupedCounts.set(key, (groupedCounts.get(key) || 0) + 1);
  });

  return visibleCameras.map((camera) => {
    const key = camera.groupId || (camera.isDvr ? camera.ip : null);
    const count = key ? groupedCounts.get(key) || 1 : 1;
    const effectiveIsDvr = camera.isDvr === true || count > 1;

    return {
      ...camera,
      groupId: effectiveIsDvr ? key || camera.ip : null,
      groupSize: effectiveIsDvr ? count : 1,
      distinctCameraCount: effectiveIsDvr ? count : 1,
      isDvr: effectiveIsDvr,
    };
  });
}

function upsertCameraOverride(store, cameraId, input) {
  const cameraOverrides = {
    ...(store?.cameraOverrides || {}),
  };
  const previous = cameraOverrides[cameraId] || {};
  const sanitized = sanitizeOverrideInput(input);
  const next = {
    ...previous,
    ...sanitized,
    updatedAt: new Date().toISOString(),
  };

  cameraOverrides[cameraId] = next;

  return {
    cameraOverrides,
  };
}

function clearCameraOverride(store, cameraId) {
  const cameraOverrides = {
    ...(store?.cameraOverrides || {}),
  };

  delete cameraOverrides[cameraId];

  return {
    cameraOverrides,
    manualCameras: {
      ...(store?.manualCameras || {}),
    },
  };
}

function upsertManualCamera(store, camera) {
  return {
    cameraOverrides: {
      ...(store?.cameraOverrides || {}),
    },
    manualCameras: {
      ...(store?.manualCameras || {}),
      [camera.id]: camera,
    },
  };
}

function deleteManualCamera(store, cameraId) {
  const cameraOverrides = {
    ...(store?.cameraOverrides || {}),
  };
  const manualCameras = {
    ...(store?.manualCameras || {}),
  };

  delete cameraOverrides[cameraId];
  delete manualCameras[cameraId];

  return {
    cameraOverrides,
    manualCameras,
  };
}

function updateManualCamera(store, cameraId, patch = {}) {
  const current = store?.manualCameras?.[cameraId];
  if (!current) {
    return {
      cameraOverrides: {
        ...(store?.cameraOverrides || {}),
      },
      manualCameras: {
        ...(store?.manualCameras || {}),
      },
    };
  }

  return upsertManualCamera(store, {
    ...current,
    ...patch,
  });
}

function listManagedItems(cameras) {
  return cameras
    .filter((camera) => camera.isManual === true || camera.ignored === true || camera.hasOverride)
    .sort((left, right) => `${left.ip}${left.id}`.localeCompare(`${right.ip}${right.id}`));
}

module.exports = {
  applyOverridesToCameras,
  clearCameraOverride,
  deleteManualCamera,
  loadOverrideStore,
  listManagedItems,
  saveOverrideStore,
  sanitizeOverrideInput,
  updateManualCamera,
  upsertManualCamera,
  upsertCameraOverride,
};
