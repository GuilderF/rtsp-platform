"use strict";

const express = require("express");

function normalizeCameraId(value) {
  return typeof value === "string" ? value : "";
}

function createAdminRouter({
  normalizeScannerGeoFilters,
  startScanner,
  stopScanner,
  queueBroadcast,
  updateCameraOverride,
  removeCameraOverride,
  createManualCamera,
  removeManualCamera,
  probeSingleCamera,
  probeManyCameras,
  inventoryScope,
} = {}) {
  const router = express.Router();

  if (inventoryScope) {
    router.get("/inventory/scope", (req, res) => res.json(inventoryScope.getState()));

    router.post("/inventory/scope/preview", (req, res) => {
      try {
        return res.json(inventoryScope.preview(req.body?.ranges));
      } catch (error) {
        return res.status(error.status || 500).json({ error: error.status ? error.message : "Falha ao validar o escopo." });
      }
    });

    router.put("/inventory/scope", (req, res) => {
      try {
        const state = inventoryScope.apply(req.body?.ranges, req.body?.token, req.body?.authorizationDeclared);
        queueBroadcast(0, { includeCameras: true });
        return res.json(state);
      } catch (error) {
        return res.status(error.status || 500).json({ error: error.status ? error.message : "Falha ao salvar o escopo." });
      }
    });
  }

  router.post("/scanner/start", (req, res) => {
    const mode =
      typeof req.body?.mode === "string" ? req.body.mode.trim().toLowerCase() : "ranges";
    const sampleSize = Math.max(1, Math.min(5000, Number(req.body?.sampleSize) || 200));
    const resumeFromIndex = Math.max(0, Number(req.body?.resumeFromIndex) || 0);
    const geoFilters = normalizeScannerGeoFilters(req.body?.geoFilters);

    if (!["ranges", "validate-only", "resume", "sample-validate"].includes(mode)) {
      return res.status(400).json({
        ok: false,
        error: "Modo de scanner invalido.",
      });
    }

    try {
      const payload = startScanner(mode, sampleSize, resumeFromIndex, geoFilters);
      queueBroadcast(0);
      return res.json(payload);
    } catch (error) {
      const statusCodes = { SCAN_ALREADY_RUNNING: 409, SCAN_SCOPE_REQUIRED: 422, SCAN_SCOPE_INVALID: 422 };
      const status = statusCodes[error.code] || 500;
      return res.status(status).json({
        ok: false,
        error: error.message,
      });
    }
  });

  router.post("/scanner/stop", (req, res) => {
    try {
      const payload = stopScanner();
      queueBroadcast(0);
      return res.json(payload);
    } catch (error) {
      return res.status(500).json({
        ok: false,
        error: `Falha ao parar o scanner: ${error.message}`,
      });
    }
  });

  router.patch("/cameras/:cameraId", (req, res) => {
    const cameraId = normalizeCameraId(req.params.cameraId);

    if (!cameraId) {
      return res.status(400).json({
        ok: false,
        error: "cameraId obrigatorio.",
      });
    }

    try {
      const item = updateCameraOverride(cameraId, req.body || {});
      return res.json({
        ok: true,
        item,
      });
    } catch (error) {
      const status = error.code === "CAMERA_NOT_FOUND" ? 404 : 500;
      return res.status(status).json({
        ok: false,
        error: error.message,
      });
    }
  });

  router.delete("/cameras/:cameraId/override", (req, res) => {
    const cameraId = normalizeCameraId(req.params.cameraId);

    if (!cameraId) {
      return res.status(400).json({
        ok: false,
        error: "cameraId obrigatorio.",
      });
    }

    removeCameraOverride(cameraId);
    return res.json({
      ok: true,
    });
  });

  router.post("/manual-cameras", (req, res) => {
    try {
      const item = createManualCamera(req.body || {});
      return res.json({
        ok: true,
        item,
      });
    } catch (error) {
      const statusCodes = { INVALID_RTSP_URL: 400, RTSP_OUT_OF_SCOPE: 403, MANUAL_CAMERA_EXISTS: 409 };
      const status = statusCodes[error.code] || 500;
      return res.status(status).json({
        ok: false,
        error: error.message,
      });
    }
  });

  router.delete("/manual-cameras/:cameraId", (req, res) => {
    const cameraId = normalizeCameraId(req.params.cameraId);
    if (!cameraId) {
      return res.status(400).json({
        ok: false,
        error: "cameraId obrigatorio.",
      });
    }

    removeManualCamera(cameraId);
    return res.json({
      ok: true,
    });
  });

  router.post("/probe", async (req, res) => {
    const { cameraId } = req.body || {};

    if (!cameraId) {
      return res.status(400).json({
        ok: false,
        error: "cameraId obrigatorio.",
      });
    }

    const updatedCamera = await probeSingleCamera(cameraId);

    if (!updatedCamera) {
      return res.status(404).json({
        ok: false,
        error: "Camera nao encontrada.",
      });
    }

    return res.json({
      ok: true,
      item: updatedCamera,
    });
  });

  router.post("/probe-bulk", async (req, res) => {
    const filter = typeof req.body?.filter === "string" ? req.body.filter : "offline";

    if (!["all", "offline", "checking"].includes(filter)) {
      return res.status(400).json({
        ok: false,
        error: "Filtro invalido.",
      });
    }

    const items = await probeManyCameras(filter);

    return res.json({
      ok: true,
      filter,
      count: items.length,
      items,
    });
  });

  return router;
}

module.exports = {
  createAdminRouter,
};
