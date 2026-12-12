"use strict";

const express = require("express");

function createStatusRouter({
  createSnapshot,
  getStats,
  loadCameras,
  buildDevices,
  getDeviceStats,
  runAnalyticsCommand,
  getScanSnapshot,
  getScannerControlState,
  getBulkProbeSnapshot,
  getManagedCameraItems,
  probeSweepRunning,
} = {}) {
  const router = express.Router();

  router.get("/health", (req, res) => {
    res.json({
      ok: true,
      uptime: process.uptime(),
      probeSweepRunning: probeSweepRunning(),
      stats: getStats(loadCameras()),
      scan: getScanSnapshot(),
      scannerControl: getScannerControlState(),
      bulkProbe: getBulkProbeSnapshot(),
    });
  });

  router.get("/stats", (req, res) => {
    res.json(getStats(loadCameras()));
  });

  router.get("/stats/overview", (req, res) => {
    try {
      res.json(runAnalyticsCommand("query-overview"));
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: `Falha ao consultar analytics: ${error.message}`,
      });
    }
  });

  router.get("/stats/history", (req, res) => {
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));

    try {
      res.json(runAnalyticsCommand("query-history", ["--days", String(days)]));
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: `Falha ao consultar historico: ${error.message}`,
      });
    }
  });

  router.get("/stats/countries", (req, res) => {
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));

    try {
      res.json(runAnalyticsCommand("query-countries", ["--limit", String(limit)]));
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: `Falha ao consultar paises: ${error.message}`,
      });
    }
  });

  router.get("/stats/asns", (req, res) => {
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));

    try {
      res.json(runAnalyticsCommand("query-asns", ["--limit", String(limit)]));
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: `Falha ao consultar ASNs: ${error.message}`,
      });
    }
  });

  router.get("/stats/growth", (req, res) => {
    const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 10));

    try {
      res.json(runAnalyticsCommand("query-growth", ["--limit", String(limit)]));
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: `Falha ao consultar crescimento: ${error.message}`,
      });
    }
  });

  router.get("/stats/rankings", (req, res) => {
    const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 10));
    const checks = Math.max(1, Math.min(50, Number(req.query.checks) || 10));

    try {
      res.json(
        runAnalyticsCommand("query-rankings", [
          "--limit",
          String(limit),
          "--checks",
          String(checks),
        ])
      );
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: `Falha ao consultar rankings: ${error.message}`,
      });
    }
  });

  router.get("/cameras", (req, res) => {
    const snapshot = createSnapshot();

    res.json({
      schemaVersion: snapshot.schemaVersion,
      items: snapshot.cameras,
      devices: snapshot.devices,
      stats: snapshot.stats,
      deviceStats: snapshot.deviceStats,
      scan: snapshot.scan,
      scannerControl: snapshot.scannerControl,
      bulkProbe: snapshot.bulkProbe,
      generatedAt: snapshot.generatedAt,
    });
  });

  router.get("/devices", (req, res) => {
    const cameras = loadCameras();
    const devices = buildDevices(cameras);

    res.json({
      items: devices,
      stats: getDeviceStats(devices),
    });
  });

  router.get("/cameras/:cameraId/history", (req, res) => {
    const cameraId = typeof req.params.cameraId === "string" ? req.params.cameraId : "";
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));

    if (!cameraId) {
      return res.status(400).json({
        ok: false,
        error: "cameraId obrigatorio.",
      });
    }

    try {
      const payload = runAnalyticsCommand("query-camera-history", [
        "--camera-id",
        cameraId,
        "--limit",
        String(limit),
      ]);

      if (!payload.camera) {
        return res.status(404).json({
          ok: false,
          error: "Camera nao encontrada no analytics.",
        });
      }

      return res.json(payload);
    } catch (error) {
      return res.status(500).json({
        ok: false,
        error: `Falha ao consultar historico da camera: ${error.message}`,
      });
    }
  });

  router.get("/scan-status", (req, res) => {
    res.json({
      ...getScanSnapshot(),
      scannerControl: getScannerControlState(),
    });
  });

  router.get("/managed-cameras", (req, res) => {
    res.json({
      items: getManagedCameraItems(),
    });
  });

  return router;
}

module.exports = {
  createStatusRouter,
};
