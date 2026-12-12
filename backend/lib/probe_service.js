"use strict";

const { spawn } = require("child_process");

function createProbeService({
  ffprobeBin,
  probeConcurrency,
  probeIntervalMs,
  probeTimeoutMs,
  probeFailureThreshold,
  healthCache,
  readDatabaseFile,
  writeDatabaseFile,
  readOverrideStore,
  writeOverrideStoreFile,
  getCameraId,
  normalizeCamera,
  normalizeErrorMessage,
  isAuthorizedRtspUrl,
  loadCameras,
  getCameraById,
  updateManualCamera,
  recordCheck,
  queueBroadcast,
  scheduleAnalyticsSync,
} = {}) {
  const bulkProbeState = {
    running: false,
    filter: "offline",
    total: 0,
    completed: 0,
    recovered: 0,
    remaining: 0,
    startedAt: null,
    updatedAt: null,
  };

  function getBulkProbeSnapshot() {
    return {
      running: bulkProbeState.running,
      filter: bulkProbeState.filter,
      total: bulkProbeState.total,
      completed: bulkProbeState.completed,
      recovered: bulkProbeState.recovered,
      remaining: bulkProbeState.remaining,
      startedAt: bulkProbeState.startedAt,
      updatedAt: bulkProbeState.updatedAt,
    };
  }

  function createCameraUpdate(cameraId) {
    const health = healthCache.get(cameraId);
    if (!health) {
      return null;
    }

    return {
      id: cameraId,
      status: health.status,
      online: health.status === "online",
      lastCheckedAt: health.checkedAt || null,
      lastSeenAt: health.lastSeenAt || null,
      responseTimeMs:
        typeof health.responseTimeMs === "number" ? health.responseTimeMs : null,
      lastError: health.status === "online" ? null : normalizeErrorMessage(health.error),
      updatedAt: health.checkedAt || new Date().toISOString(),
    };
  }

  function applyProbeResult(cameraId, result, source) {
    const previous = healthCache.get(cameraId) || {};
    const checkedAt = result.checkedAt || new Date().toISOString();
    const consecutiveSuccesses =
      result.status === "online" ? (previous.consecutiveSuccesses || 0) + 1 : 0;
    const consecutiveFailures =
      result.status === "offline" ? (previous.consecutiveFailures || 0) + 1 : 0;

    let nextStatus = result.status;
    if (result.status === "offline") {
      const recentlySeen =
        previous.lastSeenAt &&
        Date.now() - new Date(previous.lastSeenAt).getTime() < probeIntervalMs * 2;

      if (
        (previous.status === "online" || previous.status === "checking") &&
        (recentlySeen || consecutiveFailures < probeFailureThreshold)
      ) {
        nextStatus = "checking";
      }
    }

    healthCache.set(cameraId, {
      status: nextStatus,
      checkedAt,
      lastSeenAt: result.status === "online" ? checkedAt : previous.lastSeenAt || null,
      responseTimeMs: result.responseTimeMs,
      error: result.status === "online" ? null : normalizeErrorMessage(result.error),
      consecutiveSuccesses,
      consecutiveFailures,
    });

    if (source) {
      recordCheck({
        cameraId,
        checkedAt,
        status: result.status,
        responseTimeMs: result.responseTimeMs,
        error: result.status === "online" ? null : normalizeErrorMessage(result.error),
        source,
      });
      scheduleAnalyticsSync();
    }
  }

  function persistHealthCache(cameraId = null) {
    const cameras = readDatabaseFile();

    let changed = false;
    const nowIso = new Date().toISOString();
    const ids = cameraId ? new Set([cameraId]) : null;

    const nextPayload = cameras.map((camera, index) => {
      const resolvedId = getCameraId(camera, index);
      if (ids && !ids.has(resolvedId)) {
        return camera;
      }

      const health = healthCache.get(resolvedId);
      if (!health) {
        return camera;
      }

      changed = true;

      return {
        ...camera,
        id: resolvedId,
        status: health.status,
        online: health.status === "online",
        lastCheckedAt: health.checkedAt || nowIso,
        lastSeenAt: health.lastSeenAt || camera.lastSeenAt || null,
        responseTimeMs:
          typeof health.responseTimeMs === "number"
            ? health.responseTimeMs
            : camera.responseTimeMs ?? null,
        lastError: health.status === "online" ? null : health.error || camera.lastError || null,
        consecutiveSuccesses: health.consecutiveSuccesses || 0,
        consecutiveFailures: health.consecutiveFailures || 0,
        updatedAt: health.checkedAt || nowIso,
      };
    });

    if (changed) {
      writeDatabaseFile(nextPayload);
      scheduleAnalyticsSync(50);
    }

    const store = readOverrideStore();
    const manualIds = Object.keys(store.manualCameras || {});
    if (!manualIds.length) {
      return;
    }

    let manualChanged = false;
    let nextStore = store;
    manualIds.forEach((manualId) => {
      if (ids && !ids.has(manualId)) {
        return;
      }

      const health = healthCache.get(manualId);
      const current = store.manualCameras[manualId];
      if (!health || !current) {
        return;
      }

      manualChanged = true;
      nextStore = updateManualCamera(nextStore, manualId, {
        status: health.status,
        online: health.status === "online",
        lastCheckedAt: health.checkedAt || nowIso,
        lastSeenAt: health.lastSeenAt || current.lastSeenAt || null,
        responseTimeMs:
          typeof health.responseTimeMs === "number"
            ? health.responseTimeMs
            : current.responseTimeMs ?? null,
        lastError: health.status === "online" ? null : health.error || current.lastError || null,
        updatedAt: health.checkedAt || nowIso,
      });
    });

    if (manualChanged) {
      writeOverrideStoreFile(nextStore);
    }
  }

  function updatePreviewHealth(camera, status, error = null) {
    if (!camera?.id) {
      return;
    }

    if (status !== "online" || (healthCache.get(camera.id)?.status || camera.status) === "online") {
      return;
    }

    applyProbeResult(camera.id, {
      status,
      checkedAt: new Date().toISOString(),
      responseTimeMs: null,
      error,
    });
    persistHealthCache(camera.id);
    queueBroadcast(0, { cameraIds: [camera.id] });
  }

  function runFfprobe(camera, transport) {
    return new Promise((resolve) => {
      if (!isAuthorizedRtspUrl(camera?.url)) {
        resolve(null);
        return;
      }

      const startedAt = Date.now();
      const args = [
        "-v",
        "error",
        "-rtsp_transport",
        transport,
        "-analyzeduration",
        "1000000",
        "-probesize",
        "32768",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_type,codec_name",
        "-of",
        "json",
        camera.url,
      ];
      const child = spawn(ffprobeBin, args, {
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      const timer = setTimeout(() => {
        finish("offline", "Tempo limite excedido na verificacao");
      }, probeTimeoutMs + 500);

      function finish(status, error) {
        if (settled) {
          return;
        }

        settled = true;
        clearTimeout(timer);

        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }

        resolve({
          status,
          checkedAt: new Date().toISOString(),
          responseTimeMs: Date.now() - startedAt,
          error:
            status === "online"
              ? null
              : `${transport.toUpperCase()}: ${error || "Camera sem resposta"}`,
        });
      }

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      child.on("error", (error) => {
        finish("offline", error.message);
      });

      child.on("close", (code) => {
        if (settled) {
          return;
        }

        if (code !== 0) {
          finish("offline", stderr.trim() || `ffprobe finalizou com codigo ${code}`);
          return;
        }

        try {
          const payload = JSON.parse(stdout || "{}");
          const hasVideo = Array.isArray(payload.streams)
            ? payload.streams.some((stream) => stream.codec_type === "video")
            : false;

          finish(
            hasVideo ? "online" : "offline",
            hasVideo ? null : "Nenhum stream de video acessivel"
          );
        } catch (error) {
          finish("offline", error.message);
        }
      });
    });
  }

  async function probeCamera(camera) {
    const tcpResult = await runFfprobe(camera, "tcp");
    if (!tcpResult || tcpResult.status === "online") {
      return tcpResult;
    }

    const udpResult = await runFfprobe(camera, "udp");
    if (!udpResult || udpResult.status === "online") {
      return udpResult;
    }

    return {
      ...udpResult,
      error: [tcpResult.error, udpResult.error].filter(Boolean).join(" | "),
    };
  }

  async function runProbeSweep() {
    const cameras = loadCameras().filter((camera) => typeof camera.url === "string" && camera.url.startsWith("rtsp"));
    const queue = [...cameras];
    const workerCount = Math.min(probeConcurrency, queue.length);

    if (!workerCount) {
      return;
    }

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (queue.length) {
          const camera = queue.shift();
          if (!camera) {
            return;
          }

          const result = await probeCamera(camera);
          if (result) {
            applyProbeResult(camera.id, result, "background");
            queueBroadcast(500, { cameraIds: [camera.id] });
          }
        }
      })
    );

    persistHealthCache();
  }

  async function probeSingleCamera(cameraId) {
    const camera = getCameraById(cameraId);
    if (!camera) {
      return null;
    }

    const result = await probeCamera(camera);
    if (!result) {
      return null;
    }
    applyProbeResult(camera.id, result, "manual");
    persistHealthCache(camera.id);
    queueBroadcast(0, { cameraIds: [camera.id] });

    return normalizeCamera(camera);
  }

  async function probeManyCameras(filter = "all") {
    const cameras = loadCameras().filter((camera) => typeof camera.url === "string" && camera.url.startsWith("rtsp"));
    const selected = cameras.filter((camera) => {
      if (filter === "offline") {
        return camera.status === "offline";
      }

      if (filter === "checking") {
        return camera.status === "checking";
      }

      return true;
    });

    const queue = [...selected];
    const workerCount = Math.min(probeConcurrency, queue.length);

    bulkProbeState.running = true;
    bulkProbeState.filter = filter;
    bulkProbeState.total = selected.length;
    bulkProbeState.completed = 0;
    bulkProbeState.recovered = 0;
    bulkProbeState.remaining = selected.length;
    bulkProbeState.startedAt = new Date().toISOString();
    bulkProbeState.updatedAt = bulkProbeState.startedAt;
    queueBroadcast(0);

    if (!workerCount) {
      bulkProbeState.running = false;
      bulkProbeState.updatedAt = new Date().toISOString();
      return [];
    }

    const processedIds = [];

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (queue.length) {
          const camera = queue.shift();
          if (!camera) {
            return;
          }

          const result = await probeCamera(camera);
          if (result) {
            applyProbeResult(camera.id, result, "batch");
            processedIds.push(camera.id);
            if (result.status === "online") {
              bulkProbeState.recovered += 1;
            }
          }
          bulkProbeState.completed += 1;
          bulkProbeState.remaining = Math.max(0, bulkProbeState.total - bulkProbeState.completed);
          bulkProbeState.updatedAt = new Date().toISOString();
          queueBroadcast(500, { cameraIds: [camera.id] });
        }
      })
    );

    persistHealthCache();
    bulkProbeState.running = false;
    bulkProbeState.updatedAt = new Date().toISOString();
    queueBroadcast(0, { cameraIds: processedIds });

    const refreshed = loadCameras();
    return refreshed.filter((camera) => processedIds.includes(camera.id));
  }

  return {
    getBulkProbeSnapshot,
    createCameraUpdate,
    updatePreviewHealth,
    runProbeSweep,
    probeSingleCamera,
    probeManyCameras,
  };
}

module.exports = {
  createProbeService,
};
