function createSnapshotBuilder({
  schemaVersion,
  loadCameras,
  buildDevices,
  getStats,
  getDeviceStats,
  getScanSnapshot,
  getScannerControlState,
  getBulkProbeSnapshot,
  createCameraUpdate,
}) {
  function createSnapshot() {
    const cameras = loadCameras();
    const devices = buildDevices(cameras);

    return {
      type: "snapshot",
      schemaVersion,
      cameras,
      devices,
      stats: getStats(cameras),
      deviceStats: getDeviceStats(devices),
      scan: getScanSnapshot(),
      scannerControl: getScannerControlState(),
      bulkProbe: getBulkProbeSnapshot(),
      generatedAt: new Date().toISOString(),
    };
  }

  function createTelemetrySnapshot(cameraIds = []) {
    const cameras = loadCameras();
    const cameraIdSet = new Set(cameraIds);
    const impactedGroups = new Set(
      cameras
        .filter((camera) => cameraIdSet.has(camera.id))
        .map((camera) => camera.groupId || camera.ip)
    );
    const deviceUpdates = buildDevices(cameras).filter((device) => impactedGroups.has(device.id));

    return {
      type: "telemetry",
      schemaVersion,
      cameraUpdates: cameraIds.map(createCameraUpdate).filter(Boolean),
      deviceUpdates,
      scan: getScanSnapshot(),
      scannerControl: getScannerControlState(),
      bulkProbe: getBulkProbeSnapshot(),
      generatedAt: new Date().toISOString(),
    };
  }

  return {
    createSnapshot,
    createTelemetrySnapshot,
  };
}

module.exports = {
  createSnapshotBuilder,
};
