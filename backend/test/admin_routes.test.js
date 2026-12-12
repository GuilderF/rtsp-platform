const test = require("node:test");
const assert = require("node:assert/strict");

const { createAdminRouter } = require("../routes/admin_routes");
const { invokeRoute } = require("./router_test_helper");

test("admin routes start scanner and update camera override", async () => {
  const broadcasts = [];
  const router = createAdminRouter({
    normalizeScannerGeoFilters: (payload = {}) => payload,
    startScanner: (mode, sampleSize, resumeFromIndex, geoFilters) => ({
      ok: true,
      mode,
      sampleSize,
      resumeFromIndex,
      geoFilters,
    }),
    stopScanner: () => ({ ok: true }),
    queueBroadcast: (...args) => broadcasts.push(args),
    updateCameraOverride: (cameraId, payload) => ({ id: cameraId, ...payload }),
    removeCameraOverride: () => {},
    createManualCamera: (payload) => ({ id: "manual-1", ...payload }),
    removeManualCamera: () => {},
    probeSingleCamera: async (cameraId) => ({ id: cameraId, status: "online" }),
    probeManyCameras: async () => [{ id: "cam-1" }],
  });

  const start = await invokeRoute(router, {
    method: "post",
    path: "/scanner/start",
    body: {
      mode: "sample-validate",
      sampleSize: 12,
      resumeFromIndex: 4,
      geoFilters: { city: "Recife" },
    },
  });
  assert.equal(start.statusCode, 200);
  assert.equal(start.jsonBody.mode, "sample-validate");
  assert.equal(start.jsonBody.sampleSize, 12);

  const patch = await invokeRoute(router, {
    method: "patch",
    path: "/cameras/:cameraId",
    params: { cameraId: "cam-1" },
    body: { notes: "updated" },
  });
  assert.equal(patch.statusCode, 200);
  assert.equal(patch.jsonBody.item.id, "cam-1");
  assert.equal(patch.jsonBody.item.notes, "updated");

  const manual = await invokeRoute(router, {
    method: "post",
    path: "/manual-cameras",
    body: { url: "rtsp://example/manual" },
  });
  assert.equal(manual.statusCode, 200);
  assert.equal(manual.jsonBody.item.id, "manual-1");

  assert.equal(broadcasts.length, 1);
});

test("admin routes return expected client errors", async () => {
  const router = createAdminRouter({
    normalizeScannerGeoFilters: () => ({}),
    startScanner: () => {
      const error = new Error("Escopo autorizado obrigatório.");
      error.code = "SCAN_SCOPE_REQUIRED";
      throw error;
    },
    stopScanner: () => ({ ok: true }),
    queueBroadcast: () => {},
    updateCameraOverride: () => {
      const error = new Error("Camera nao encontrada para override.");
      error.code = "CAMERA_NOT_FOUND";
      throw error;
    },
    removeCameraOverride: () => {},
    createManualCamera: () => {
      const error = new Error("URL RTSP invalida.");
      error.code = "INVALID_RTSP_URL";
      throw error;
    },
    removeManualCamera: () => {},
    probeSingleCamera: async () => null,
    probeManyCameras: async () => [],
  });

  const invalidStart = await invokeRoute(router, {
    method: "post",
    path: "/scanner/start",
    body: { mode: "global" },
  });
  assert.equal(invalidStart.statusCode, 400);

  const missingScope = await invokeRoute(router, {
    method: "post",
    path: "/scanner/start",
    body: { mode: "resume" },
  });
  assert.equal(missingScope.statusCode, 422);

  const missingCamera = await invokeRoute(router, {
    method: "patch",
    path: "/cameras/:cameraId",
    params: { cameraId: "cam-404" },
    body: { hidden: true },
  });
  assert.equal(missingCamera.statusCode, 404);

  const invalidManual = await invokeRoute(router, {
    method: "post",
    path: "/manual-cameras",
    body: { url: "http://invalid" },
  });
  assert.equal(invalidManual.statusCode, 400);

  const missingProbe = await invokeRoute(router, {
    method: "post",
    path: "/probe",
    body: { cameraId: "cam-404" },
  });
  assert.equal(missingProbe.statusCode, 404);
});
