import { normalizeSnapshotPayload, SNAPSHOT_SCHEMA_VERSION } from "./snapshot";

const ABSOLUTE_URL_PATTERN = /^https?:\/\//i;

function stripTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

function isAbsoluteUrl(value) {
  return ABSOLUTE_URL_PATTERN.test(value);
}

function joinUrl(base, path) {
  const normalizedBase = stripTrailingSlash(base);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;

  if (isAbsoluteUrl(normalizedBase)) {
    return `${normalizedBase}${normalizedPath}`;
  }

  return `${normalizedBase || ""}${normalizedPath}`;
}

const servedByBackend =
  typeof document !== "undefined" &&
  document.querySelector('meta[name="spectre-api-origin"]')?.content === "same-origin";
const defaultApiBase = servedByBackend
  ? ""
  : typeof window === "undefined"
    ? "http://localhost:3001"
    : `${window.location.protocol}//${window.location.hostname}:3001`;

export const API_BASE = stripTrailingSlash(import.meta.env.VITE_API_BASE_URL || defaultApiBase);
export const WS_BASE = (() => {
  if (import.meta.env.VITE_WS_BASE_URL) {
    return import.meta.env.VITE_WS_BASE_URL;
  }

  if (isAbsoluteUrl(API_BASE)) {
    return API_BASE.replace(/^http/i, (protocol) =>
      protocol.toLowerCase() === "https" ? "wss" : "ws"
    );
  }

  if (typeof window !== "undefined") {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}${API_BASE || ""}`;
  }

  return "ws://localhost:3001";
})();

async function parseError(response, fallbackMessage) {
  const payload = await response.json().catch(() => ({}));
  const error = new Error(payload.error || fallbackMessage || `Request failed with status ${response.status}`);
  error.status = response.status;
  throw error;
}

async function requestJson(path, options = {}, fallbackMessage = "") {
  const response = await fetch(joinUrl(API_BASE, path), options);
  if (!response.ok) {
    await parseError(response, fallbackMessage);
  }

  return response.json();
}

export async function fetchCameraSnapshot() {
  const payload = await requestJson("/cameras");
  const snapshot = normalizeSnapshotPayload(payload);

  if (snapshot.schemaVersion && snapshot.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    console.warn(
      `[dashboard] snapshot schema mismatch: expected ${SNAPSHOT_SCHEMA_VERSION}, received ${snapshot.schemaVersion}`
    );
  }

  return snapshot;
}

async function fetchJson(path) {
  return requestJson(path);
}

export async function fetchAnalyticsSnapshot() {
  const [overview, countries, history, growth, rankings] = await Promise.all([
    fetchJson("/stats/overview"),
    fetchJson("/stats/countries?limit=6"),
    fetchJson("/stats/history?days=7"),
    fetchJson("/stats/growth?limit=8"),
    fetchJson("/stats/rankings?limit=5&checks=10"),
  ]);

  return {
    overview,
    countries,
    history,
    growth,
    rankings,
  };
}

export async function fetchCameraHistory(cameraId, limit = 8) {
  return fetchJson(`/cameras/${encodeURIComponent(cameraId)}/history?limit=${limit}`);
}

export async function fetchFallbackSnapshot() {
  const response = await fetch("/data.json");
  if (!response.ok) {
    throw new Error("Fallback dataset unavailable");
  }

  const items = await response.json();
  return {
    items,
    stats: null,
  };
}

export async function playCamera(url) {
  return requestJson(
    "/play",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url }),
    },
    "Nao foi possivel abrir o stream."
  );
}

export async function playCameraGroup(groupId, cameraId) {
  return requestJson(
    "/play-group",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ groupId, cameraId }),
    },
    "Nao foi possivel abrir o grupo no player."
  );
}

export async function probeCamera(cameraId) {
  return requestJson(
    "/probe",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cameraId }),
    },
    "Nao foi possivel verificar a camera."
  );
}

export async function probeManyCameras(filter = "offline") {
  return requestJson(
    "/probe-bulk",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ filter }),
    },
    "Nao foi possivel verificar as cameras."
  );
}

export async function updateCamera(cameraId, payload) {
  return requestJson(
    `/cameras/${encodeURIComponent(cameraId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Nao foi possivel atualizar a camera."
  );
}

export async function clearCameraOverride(cameraId) {
  return requestJson(
    `/cameras/${encodeURIComponent(cameraId)}/override`,
    {
      method: "DELETE",
    },
    "Nao foi possivel limpar o override."
  );
}

export async function fetchManagedCameras() {
  return fetchJson("/managed-cameras");
}

export function fetchInventoryScope() {
  return fetchJson("/inventory/scope");
}

export function previewInventoryScope(ranges) {
  return requestJson("/inventory/scope/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ranges }),
  });
}

export function applyInventoryScope(ranges, token, authorizationDeclared) {
  return requestJson("/inventory/scope", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ranges, token, authorizationDeclared }),
  });
}

export async function createManualCamera(payload) {
  return requestJson(
    "/manual-cameras",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Nao foi possivel criar a camera manual."
  );
}

export async function deleteManualCamera(cameraId) {
  return requestJson(
    `/manual-cameras/${encodeURIComponent(cameraId)}`,
    {
      method: "DELETE",
    },
    "Nao foi possivel remover a camera manual."
  );
}

export function getCameraPreviewUrl(cameraId, version = Date.now()) {
  const basePreviewUrl = joinUrl(API_BASE, "/stream-preview");
  const query = new URLSearchParams({
    cameraId,
    v: String(version),
  });

  return `${basePreviewUrl}?${query.toString()}`;
}
