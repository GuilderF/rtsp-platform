"use strict";

const express = require("express");

function createMediaRouter({
  previewTimeoutMs,
  getCameraById,
  getCameraGroup,
  isValidRtspUrl,
  launchPlayer,
  launchPlayerGroup,
  openPreviewStream,
  updatePreviewHealth,
} = {}) {
  const router = express.Router();

  router.get("/stream-preview", (req, res) => {
    const cameraId = typeof req.query.cameraId === "string" ? req.query.cameraId : "";
    const camera = getCameraById(cameraId);

    if (!camera) {
      return res.status(404).json({
        ok: false,
        error: "Camera nao encontrada.",
      });
    }

    if (!isValidRtspUrl(camera.url)) {
      return res.status(400).json({
        ok: false,
        error: "URL RTSP invalida.",
      });
    }

    const child = openPreviewStream(camera);
    if (!child) {
      return res.status(502).json({
        ok: false,
        error: "Falha ao iniciar o preview da camera.",
      });
    }

    let closed = false;
    let headersSent = false;
    let stderr = "";

    const timer = setTimeout(() => {
      updatePreviewHealth(camera, "offline", "Tempo limite excedido ao abrir o preview.");
      if (!headersSent && !res.headersSent) {
        res.status(504).json({
          ok: false,
          error: "Tempo limite excedido ao abrir o preview.",
        });
      }

      cleanup();
    }, previewTimeoutMs + 1500);

    function cleanup() {
      if (closed) {
        return;
      }

      closed = true;
      clearTimeout(timer);

      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }

    child.stdout.on("data", (chunk) => {
      if (!headersSent) {
        headersSent = true;
        clearTimeout(timer);
        updatePreviewHealth(camera, "online");
        res.writeHead(200, {
          "Cache-Control": "no-store, no-cache, must-revalidate, private",
          Connection: "close",
          "Content-Type": "image/jpeg",
          Pragma: "no-cache",
          "X-Accel-Buffering": "no",
        });
      }

      res.write(chunk);
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) {
        stderr = stderr.slice(-4000);
      }
    });

    child.on("error", (error) => {
      updatePreviewHealth(camera, "offline", error.message);
      if (!res.headersSent) {
        res.status(500).json({
          ok: false,
          error: error.message,
        });
      }

      cleanup();
    });

    child.on("close", (code) => {
      clearTimeout(timer);

      if (!res.writableEnded) {
        if (!headersSent) {
          updatePreviewHealth(
            camera,
            "offline",
            stderr.trim() || `ffmpeg finalizou com codigo ${code ?? "desconhecido"}`
          );
          res.status(502).json({
            ok: false,
            error: stderr.trim() || `ffmpeg finalizou com codigo ${code ?? "desconhecido"}`,
          });
        } else {
          res.end();
        }
      }

      cleanup();
    });

    req.on("close", cleanup);
    res.on("close", cleanup);
  });

  router.post("/play", (req, res) => {
    const { url } = req.body || {};

    if (!isValidRtspUrl(url)) {
      return res.status(400).json({
        ok: false,
        error: "Uma URL RTSP valida e obrigatoria.",
      });
    }

    try {
      launchPlayer(url);
      return res.json({ ok: true });
    } catch (error) {
      return res.status(500).json({
        ok: false,
        error: error.message,
      });
    }
  });

  router.post("/play-group", (req, res) => {
    const rawGroupId =
      typeof req.body?.groupId === "string" && req.body.groupId.trim()
        ? req.body.groupId.trim()
        : "";
    const cameraId =
      typeof req.body?.cameraId === "string" && req.body.cameraId.trim()
        ? req.body.cameraId.trim()
        : "";

    const fallbackCamera = cameraId ? getCameraById(cameraId) : null;
    const groupId = rawGroupId || fallbackCamera?.groupId || fallbackCamera?.ip || "";

    if (!groupId) {
      return res.status(400).json({
        ok: false,
        error: "groupId ou cameraId obrigatorio.",
      });
    }

    const group = getCameraGroup(groupId);

    if (!group.length) {
      return res.status(404).json({
        ok: false,
        error: "Grupo de cameras nao encontrado.",
      });
    }

    try {
      const launched = launchPlayerGroup(group);
      return res.json({
        ok: true,
        groupId,
        count: launched,
      });
    } catch (error) {
      return res.status(500).json({
        ok: false,
        error: error.message,
      });
    }
  });

  return router;
}

module.exports = {
  createMediaRouter,
};
