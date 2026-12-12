const test = require("node:test");
const assert = require("node:assert/strict");

const { createCameraModel } = require("../lib/camera_model");

function createModel() {
  return createCameraModel({
    dbFile: "/tmp/database.json",
    probeConcurrency: 6,
    probeIntervalMs: 120000,
    healthCache: new Map(),
    normalizeErrorMessage: (value) => value || null,
    safeToNumber: (value) => {
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : null;
    },
  });
}

test("normalizeCamera merges health state and sanitizes coordinates", () => {
  const healthCache = new Map([
    [
      "cam-1",
      {
        status: "online",
        checkedAt: "2026-04-29T10:00:00Z",
        lastSeenAt: "2026-04-29T10:00:00Z",
        responseTimeMs: 180,
        error: null,
      },
    ],
  ]);
  const model = createCameraModel({
    dbFile: "/tmp/database.json",
    probeConcurrency: 6,
    probeIntervalMs: 120000,
    healthCache,
    normalizeErrorMessage: (value) => value || null,
    safeToNumber: (value) => {
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : null;
    },
  });

  const camera = model.normalizeCamera({
    id: "cam-1",
    ip: "10.0.0.1",
    lat: "0",
    lon: "0",
    country: "BR",
  });

  assert.equal(camera.status, "online");
  assert.equal(camera.online, true);
  assert.equal(camera.responseTimeMs, 180);
  assert.equal(camera.lat, null);
  assert.equal(camera.lon, null);
});

test("buildDevices aggregates stream counts and primary camera", () => {
  const model = createModel();
  const devices = model.buildDevices([
    {
      id: "cam-1",
      ip: "10.0.0.1",
      city: "A",
      country: "BR",
      status: "offline",
      isDvr: true,
      authRequired: false,
    },
    {
      id: "cam-2",
      ip: "10.0.0.1",
      city: "A",
      country: "BR",
      status: "online",
      isDvr: true,
      favorite: true,
      authRequired: true,
    },
    {
      id: "cam-3",
      ip: "10.0.0.2",
      city: "B",
      country: "US",
      status: "checking",
      isDvr: false,
      authRequired: false,
    },
  ]);

  assert.equal(devices.length, 2);
  assert.equal(devices[0].status, "online");
  assert.equal(devices[0].streamCount, 2);
  assert.equal(devices[0].primaryCameraId, "cam-2");
  assert.equal(devices[0].favorite, true);
  assert.equal(devices[0].authMode, "mixed");
  assert.equal(devices[0].hasOpenStreams, true);
  assert.equal(devices[0].hasProtectedStreams, true);
  assert.equal(devices[1].authMode, "open");
});

test("normalizeCamera marks credentialized RTSP URLs as protected", () => {
  const model = createModel();
  const camera = model.normalizeCamera({
    id: "cam-auth-url",
    ip: "10.0.0.3",
    url: "rtsp://admin:12345@10.0.0.3:554/stream",
    country: "BR",
  });

  assert.equal(camera.authRequired, true);
});

test("getStats includes operational metadata", () => {
  const model = createModel();
  const stats = model.getStats([
    { status: "online", lat: 1, lon: 1, country: "BR" },
    { status: "offline", lat: null, lon: null, country: "US" },
  ]);

  assert.equal(stats.total, 2);
  assert.equal(stats.online, 1);
  assert.equal(stats.offline, 1);
  assert.equal(stats.countries, 2);
  assert.equal(stats.probeConcurrency, 6);
});
