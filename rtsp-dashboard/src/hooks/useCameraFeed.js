import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchAnalyticsSnapshot,
  fetchCameraSnapshot,
  fetchFallbackSnapshot,
  WS_BASE,
} from "../lib/api";
import {
  createDefaultAnalyticsState,
  createDefaultBulkProbeState,
  createDefaultScanState,
  createDefaultScannerControlState,
  deriveStats,
  enrichDevicesWithExposure,
  normalizeCamera,
  normalizeDevice,
} from "../lib/snapshot";

function applyCameraUpdates(currentCameras, updates) {
  if (!Array.isArray(updates) || !updates.length) {
    return currentCameras;
  }

  const updatesById = new Map(updates.map((camera) => [camera.id, camera]));

  let changed = false;
  const nextCameras = currentCameras.map((camera) => {
    const patch = updatesById.get(camera.id);
    if (!patch) {
      return camera;
    }

    changed = true;
    return normalizeCamera({ ...camera, ...patch });
  });

  return changed ? nextCameras : currentCameras;
}

function applyDeviceUpdates(currentDevices, updates) {
  if (!Array.isArray(updates) || !updates.length) {
    return currentDevices;
  }

  const updatesById = new Map(
    updates.map((device, index) => {
      const normalized = normalizeDevice(device, index);
      return [normalized.id, normalized];
    })
  );

  let changed = false;
  const nextDevices = currentDevices.map((device) => {
    const patch = updatesById.get(device.id);
    if (!patch) {
      return device;
    }

    changed = true;
    return patch;
  });

  updatesById.forEach((device, deviceId) => {
    if (!nextDevices.some((current) => current.id === deviceId)) {
      nextDevices.push(device);
      changed = true;
    }
  });

  return changed ? nextDevices : currentDevices;
}

function normalizeDevicesWithExposure(rawDevices, cameras) {
  const normalizedDevices = rawDevices.map(normalizeDevice);
  return enrichDevicesWithExposure(normalizedDevices, cameras);
}

export function useCameraFeed() {
  const [cameras, setCameras] = useState([]);
  const [devices, setDevices] = useState([]);
  const [stats, setStats] = useState(null);
  const [scan, setScan] = useState(createDefaultScanState);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [source, setSource] = useState("backend");
  const [lastUpdated, setLastUpdated] = useState(null);
  const [bulkProbe, setBulkProbe] = useState(createDefaultBulkProbeState);
  const [analytics, setAnalytics] = useState(createDefaultAnalyticsState);
  const [scannerControl, setScannerControl] = useState(createDefaultScannerControlState);
  const camerasRef = useRef([]);
  const refreshRef = useRef(null);

  useEffect(() => {
    let active = true;
    let socket;
    let reconnectTimer;
    let pollTimer;

    async function hydrate() {
      try {
        const [snapshot, analyticsSnapshot] = await Promise.all([
          fetchCameraSnapshot(),
          fetchAnalyticsSnapshot().catch(() => createDefaultAnalyticsState()),
        ]);
        if (!active) {
          return;
        }

        const normalized = snapshot.items.map(normalizeCamera);
        const normalizedDevices = normalizeDevicesWithExposure(snapshot.devices, normalized);
        camerasRef.current = normalized;
        setCameras(normalized);
        setDevices(normalizedDevices);
        setStats(deriveStats(normalized, snapshot.stats));
        setScan(snapshot.scan || createDefaultScanState());
        setScannerControl(snapshot.scannerControl || createDefaultScannerControlState());
        setBulkProbe(snapshot.bulkProbe || createDefaultBulkProbeState());
        setAnalytics({
          overview: analyticsSnapshot.overview || null,
          countries: analyticsSnapshot.countries?.items || [],
          history: analyticsSnapshot.history?.items || [],
          growth: {
            summary: analyticsSnapshot.growth?.summary || null,
            latestRun: analyticsSnapshot.growth?.latestRun || null,
            recentRuns: analyticsSnapshot.growth?.recentRuns || [],
          },
          rankings: analyticsSnapshot.rankings || { stability: [], latency: [] },
        });
        setSource("backend");
        setError("");
      } catch (primaryError) {
        try {
          const snapshot = await fetchFallbackSnapshot();
          if (!active) {
            return;
          }

          const normalized = snapshot.items.map(normalizeCamera);
          camerasRef.current = normalized;
          setCameras(normalized);
          setDevices([]);
          setStats(deriveStats(normalized, snapshot.stats));
          setScan(createDefaultScanState());
          setScannerControl(createDefaultScannerControlState());
          setBulkProbe(createDefaultBulkProbeState());
          setAnalytics(createDefaultAnalyticsState());
          setSource("fallback");
          setError("Backend indisponivel. Exibindo dataset local sem verificacao em tempo real.");
        } catch (fallbackError) {
          if (!active) {
            return;
          }

          setSource("disconnected");
          setError(primaryError.message || fallbackError.message);
        }
      } finally {
        if (active) {
          setLoading(false);
          setLastUpdated(new Date());
        }
      }
    }

    function connectWebSocket() {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }

      try {
        socket = new WebSocket(WS_BASE);
      } catch {
        return;
      }

      socket.onmessage = (event) => {
        if (!active) {
          return;
        }

        try {
          const payload = JSON.parse(event.data);
          if (payload.type !== "snapshot" && payload.type !== "telemetry") {
            return;
          }

          if (Array.isArray(payload.cameras)) {
            const normalized = payload.cameras.map(normalizeCamera);
            const normalizedDevices = normalizeDevicesWithExposure(payload.devices || [], normalized);
            camerasRef.current = normalized;
            setCameras(normalized);
            setDevices(normalizedDevices);
            setStats(deriveStats(normalized, payload.stats));
          } else if (Array.isArray(payload.cameraUpdates) && payload.cameraUpdates.length) {
            const nextCameras = applyCameraUpdates(camerasRef.current, payload.cameraUpdates);
            camerasRef.current = nextCameras;
            setCameras(nextCameras);
            setStats(deriveStats(nextCameras, payload.stats));
            if (Array.isArray(payload.deviceUpdates) && payload.deviceUpdates.length) {
              setDevices((current) =>
                enrichDevicesWithExposure(
                  applyDeviceUpdates(current, payload.deviceUpdates),
                  nextCameras
                )
              );
            }
          } else if (Array.isArray(payload.deviceUpdates) && payload.deviceUpdates.length) {
            setDevices((current) =>
              enrichDevicesWithExposure(
                applyDeviceUpdates(current, payload.deviceUpdates),
                camerasRef.current
              )
            );
          } else if (payload.stats) {
            setStats((current) => payload.stats || current);
          }

          setScan(payload.scan || createDefaultScanState());
          setScannerControl(payload.scannerControl || createDefaultScannerControlState());
          setBulkProbe(payload.bulkProbe || createDefaultBulkProbeState());
          setSource("backend");
          setError("");
          setLastUpdated(new Date());
        } catch {
          // noop
        }
      };

      socket.onclose = () => {
        if (!active) {
          return;
        }

        reconnectTimer = window.setTimeout(connectWebSocket, 4000);
      };
    }

    function handleVisibilityChange() {
      if (!active) {
        return;
      }

      if (document.visibilityState === "visible") {
        hydrate();
        if (!socket || socket.readyState >= WebSocket.CLOSING) {
          connectWebSocket();
        }
        return;
      }

      socket?.close();
    }

    refreshRef.current = hydrate;
    hydrate();
    connectWebSocket();
    pollTimer = window.setInterval(hydrate, 45000);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      active = false;
      refreshRef.current = null;
      window.clearTimeout(reconnectTimer);
      window.clearInterval(pollTimer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      socket?.close();
    };
  }, []);

  const countries = useMemo(
    () =>
      [...new Set(cameras.map((camera) => camera.country).filter(Boolean))].sort((left, right) =>
        left.localeCompare(right)
      ),
    [cameras]
  );

  return {
    cameras,
    devices,
    countries,
    stats,
    scan,
    bulkProbe,
    analytics,
    scannerControl,
    loading,
    error,
    source,
    lastUpdated,
    refresh: () => refreshRef.current?.(),
  };
}
