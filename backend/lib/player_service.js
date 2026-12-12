"use strict";

const fs = require("fs");
const { spawn } = require("child_process");

function createPlayerService({
  playerBin,
  groupPlayerBin,
  ffmpegBin,
  playerDisplay,
  playerXauthority,
  playerScreenWidth,
  playerScreenHeight,
  playerWindowMargin,
  playerReplaceExisting,
  maxGroupPlayerWindows,
  previewWidth,
  previewFps,
  playerLogFile,
  positionWindow,
  isValidRtspUrl,
  updatePreviewHealth,
} = {}) {
  let playerLaunchGeneration = 0;
  const managedPlayerPids = new Set();
  const graphicalEnv = { ...process.env };
  if (playerDisplay) {
    graphicalEnv.DISPLAY = playerDisplay;
    graphicalEnv.XAUTHORITY = playerXauthority;
  }

  function launchPlayer(url, options = {}) {
    if (playerReplaceExisting && options.replaceExisting !== false) {
      terminateManagedPlayers();
    }

    const args = [
      "-rtsp_transport",
      "tcp",
      "-fflags",
      "nobuffer",
      "-flags",
      "low_delay",
      "-an",
    ];

    if (options.width) {
      args.push("-x", String(options.width));
    }

    if (options.height) {
      args.push("-y", String(options.height));
    }

    if (typeof options.left === "number") {
      args.push("-left", String(options.left));
    }

    if (typeof options.top === "number") {
      args.push("-top", String(options.top));
    }

    if (options.title) {
      args.push("-window_title", options.title);
    }

    args.push(url);

    const playerEnv = {
      ...graphicalEnv,
      SDL_VIDEO_CENTERED: "0",
    };

    if (typeof options.left === "number" && typeof options.top === "number") {
      playerEnv.SDL_VIDEO_WINDOW_POS = `${options.left},${options.top}`;
    }

    const child = spawn(playerBin, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      env: playerEnv,
    });

    child.on("error", (error) => {
      console.error("[backend] player launch failed:", error.message);
    });

    trackManagedPlayer(child);
    child.unref();
  }

  function appendPlayerLog(message, details = "") {
    const line = `[${new Date().toISOString()}] ${message}${details ? ` ${details}` : ""}\n`;

    try {
      fs.appendFileSync(playerLogFile, line);
    } catch (error) {
      console.warn(`[backend] failed to write player log: ${error.message}`);
    }
  }

  function trackManagedPlayer(child) {
    if (!child?.pid) {
      return;
    }

    managedPlayerPids.add(child.pid);
    child.on("exit", () => {
      managedPlayerPids.delete(child.pid);
    });
    child.on("close", () => {
      managedPlayerPids.delete(child.pid);
    });
  }

  function terminateManagedPlayers() {
    playerLaunchGeneration += 1;

    managedPlayerPids.forEach((pid) => {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Process already exited.
        }
      }
    });

    managedPlayerPids.clear();
  }

  function launchGroupPlayer(url, options = {}) {
    if (!groupPlayerBin) {
      launchPlayer(url, { ...options, replaceExisting: false });
      return;
    }

    const width = Math.max(320, options.width || 640);
    const height = Math.max(240, options.height || 360);
    const left = Math.max(0, options.left || 0);
    const top = Math.max(0, options.top || 0);
    const args = [
      "--no-terminal",
      "--force-window=yes",
      "--force-window-position=yes",
      "--no-audio",
      "--profile=low-latency",
      "--untimed",
      "--demuxer-lavf-o=rtsp_transport=tcp",
      `--autofit=${width}x${height}`,
      `--geometry=+${left}+${top}`,
    ];

    if (options.title) {
      args.push(`--title=${options.title}`);
    }

    args.push(url);

    const child = spawn(groupPlayerBin, args, {
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
      shell: false,
      env: {
        ...graphicalEnv,
        ...(playerDisplay ? { WAYLAND_DISPLAY: "" } : {}),
      },
    });

    child.on("error", (error) => {
      console.error("[backend] group player launch failed:", error.message);
      appendPlayerLog("group player launch failed", `${error.message} | ${url}`);
    });

    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 3000) {
        stderr = stderr.slice(-3000);
      }
    });

    child.on("exit", (code, signal) => {
      if (code === 0 || signal === "SIGTERM") {
        return;
      }

      appendPlayerLog(
        "group player exited",
        `code=${code ?? "null"} signal=${signal ?? "null"} title="${options.title || ""}" url=${url} stderr=${JSON.stringify(stderr.trim())}`
      );
    });

    trackManagedPlayer(child);
    child.unref();

    if (options.title) {
      positionWindow(options.title, child.pid || 0, left, top, width, height);
    }
  }

  function launchPlayerGroup(cameras) {
    if (playerReplaceExisting) {
      terminateManagedPlayers();
    }

    const launchGeneration = playerLaunchGeneration;
    const playable = cameras
      .filter(
        (camera, index, items) =>
          camera &&
          isValidRtspUrl(camera.url) &&
          items.findIndex((candidate) => candidate.url === camera.url) === index
      )
      .slice(0, maxGroupPlayerWindows);
    const total = playable.length;
    if (!total) {
      return 0;
    }

    const columns = Math.min(total, 4);
    const rows = Math.ceil(total / columns);
    const availableWidth = playerScreenWidth - playerWindowMargin * (columns + 1);
    const availableHeight = playerScreenHeight - playerWindowMargin * (rows + 1);
    const windowWidth = Math.max(320, Math.floor(availableWidth / columns));
    const windowHeight = Math.max(240, Math.floor(availableHeight / rows));

    playable.forEach((camera, index) => {
      if (!camera || !isValidRtspUrl(camera.url)) {
        return;
      }

      const column = index % columns;
      const row = Math.floor(index / columns);
      const left = playerWindowMargin + column * (windowWidth + playerWindowMargin);
      const top = playerWindowMargin + row * (windowHeight + playerWindowMargin);
      const titleParts = [camera.ip];
      if (camera.channelLabel) {
        titleParts.push(camera.channelLabel);
      } else if (camera.path) {
        titleParts.push(camera.path);
      }

      setTimeout(() => {
        if (launchGeneration !== playerLaunchGeneration || !isValidRtspUrl(camera.url)) {
          return;
        }

        launchGroupPlayer(camera.url, {
          left,
          top,
          width: windowWidth,
          height: windowHeight,
          title: titleParts.join(" • "),
        });
      }, index * 350);
    });

    return total;
  }

  function buildPreviewArgs(url) {
    return [
      "-hide_banner",
      "-loglevel",
      "error",
      "-rtsp_transport",
      "tcp",
      "-fflags",
      "nobuffer",
      "-flags",
      "low_delay",
      "-analyzeduration",
      "1000000",
      "-probesize",
      "32768",
      "-i",
      url,
      "-an",
      "-vf",
      `fps=${previewFps},scale=${previewWidth}:-1:flags=lanczos`,
      "-frames:v",
      "1",
      "-c:v",
      "mjpeg",
      "-q:v",
      "7",
      "-f",
      "image2pipe",
      "pipe:1",
    ];
  }

  function openPreviewStream(camera) {
    if (!camera || !isValidRtspUrl(camera.url)) {
      return null;
    }

    const child = spawn(ffmpegBin, buildPreviewArgs(camera.url), {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.on("error", (error) => {
      updatePreviewHealth(camera, "offline", error.message);
    });

    return child;
  }

  return {
    launchPlayer,
    launchPlayerGroup,
    openPreviewStream,
    terminateManagedPlayers,
  };
}

module.exports = {
  createPlayerService,
};
