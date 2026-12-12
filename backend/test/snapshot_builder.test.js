const test = require("node:test");
const assert = require("node:assert/strict");

const { createSnapshotBuilder } = require("../lib/snapshot_builder");

test("createSnapshot builds full payload", () => {
  const builder = createSnapshotBuilder({
    schemaVersion: 1,
    loadCameras: () => [{ id: "cam-1", ip: "10.0.0.1", status: "online" }],
    buildDevices: () => [{ id: "10.0.0.1", status: "online" }],
    getStats: () => ({ total: 1 }),
    getDeviceStats: () => ({ total: 1 }),
    getScanSnapshot: () => ({ status: "idle" }),
    getScannerControlState: () => ({ lockExists: false }),
    getBulkProbeSnapshot: () => ({ running: false }),
    createCameraUpdate: () => null,
  });

  const snapshot = builder.createSnapshot();

  assert.equal(snapshot.type, "snapshot");
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.cameras.length, 1);
  assert.equal(snapshot.devices.length, 1);
  assert.equal(snapshot.stats.total, 1);
});

test("createTelemetrySnapshot emits impacted device updates only", () => {
  const cameras = [
    { id: "cam-1", ip: "10.0.0.1", groupId: null },
    { id: "cam-2", ip: "10.0.0.2", groupId: null },
  ];
  const devices = [
    { id: "10.0.0.1", status: "online" },
    { id: "10.0.0.2", status: "offline" },
  ];

  const builder = createSnapshotBuilder({
    schemaVersion: 1,
    loadCameras: () => cameras,
    buildDevices: () => devices,
    getStats: () => ({ total: 2 }),
    getDeviceStats: () => ({ total: 2 }),
    getScanSnapshot: () => ({ status: "idle" }),
    getScannerControlState: () => ({ lockExists: false }),
    getBulkProbeSnapshot: () => ({ running: false }),
    createCameraUpdate: (cameraId) => ({ id: cameraId, status: "online" }),
  });

  const snapshot = builder.createTelemetrySnapshot(["cam-2"]);

  assert.equal(snapshot.type, "telemetry");
  assert.deepEqual(snapshot.cameraUpdates, [{ id: "cam-2", status: "online" }]);
  assert.deepEqual(snapshot.deviceUpdates, [{ id: "10.0.0.2", status: "offline" }]);
});
