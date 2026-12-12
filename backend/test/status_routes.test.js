const test = require("node:test");
const assert = require("node:assert/strict");

const { createStatusRouter } = require("../routes/status_routes");
const { invokeRoute } = require("./router_test_helper");

test("status routes return health and camera snapshots", async () => {
  const cameras = [{ id: "cam-1", ip: "10.0.0.1", status: "online" }];
  const devices = [{ id: "10.0.0.1", status: "online" }];
  const snapshot = {
    schemaVersion: 1,
    cameras,
    devices,
    stats: { total: 1 },
    deviceStats: { total: 1 },
    scan: { status: "idle" },
    scannerControl: { lockExists: false },
    bulkProbe: { running: false },
    generatedAt: "2026-04-29T12:00:00Z",
  };

  const router = createStatusRouter({
    createSnapshot: () => snapshot,
    getStats: () => ({ total: 1 }),
    loadCameras: () => cameras,
    buildDevices: () => devices,
    getDeviceStats: () => ({ total: 1 }),
    runAnalyticsCommand: (command, args = []) => ({ command, args }),
    getScanSnapshot: () => ({ status: "running" }),
    getScannerControlState: () => ({ lockExists: true }),
    getBulkProbeSnapshot: () => ({ running: true }),
    getManagedCameraItems: () => [{ id: "cam-1" }],
    probeSweepRunning: () => false,
  });

  const health = await invokeRoute(router, { method: "get", path: "/health" });
  assert.equal(health.statusCode, 200);
  assert.equal(health.jsonBody.ok, true);
  assert.equal(health.jsonBody.scan.status, "running");

  const camerasResponse = await invokeRoute(router, { method: "get", path: "/cameras" });
  assert.equal(camerasResponse.statusCode, 200);
  assert.equal(camerasResponse.jsonBody.schemaVersion, 1);
  assert.deepEqual(camerasResponse.jsonBody.items, cameras);
  assert.deepEqual(camerasResponse.jsonBody.devices, devices);

  const managed = await invokeRoute(router, { method: "get", path: "/managed-cameras" });
  assert.equal(managed.statusCode, 200);
  assert.deepEqual(managed.jsonBody.items, [{ id: "cam-1" }]);

  const growth = await invokeRoute(router, { method: "get", path: "/stats/growth" });
  assert.equal(growth.statusCode, 200);
  assert.equal(growth.jsonBody.command, "query-growth");
  assert.deepEqual(growth.jsonBody.args, ["--limit", "10"]);
});

test("status routes validate missing analytics results", async () => {
  const router = createStatusRouter({
    createSnapshot: () => ({
      schemaVersion: 1,
      cameras: [],
      devices: [],
      stats: {},
      deviceStats: {},
      scan: {},
      scannerControl: {},
      bulkProbe: {},
      generatedAt: null,
    }),
    getStats: () => ({}),
    loadCameras: () => [],
    buildDevices: () => [],
    getDeviceStats: () => ({}),
    runAnalyticsCommand: (command) =>
      command === "query-camera-history" ? { camera: null } : { ok: true },
    getScanSnapshot: () => ({}),
    getScannerControlState: () => ({}),
    getBulkProbeSnapshot: () => ({}),
    getManagedCameraItems: () => [],
    probeSweepRunning: () => false,
  });

  const history = await invokeRoute(router, {
    method: "get",
    path: "/cameras/:cameraId/history",
    params: { cameraId: "cam-missing" },
  });
  assert.equal(history.statusCode, 404);
  assert.match(history.jsonBody.error, /nao encontrada/i);
});
