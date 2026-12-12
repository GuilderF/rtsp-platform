"use strict";

const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

function createScannerControlService({
  scannerDir,
  scanLockFile,
  runScanScript,
  stopScanScript,
  pythonBin = "python3",
} = {}) {
  function getScannerRangesState() {
    const overrideFile = process.env.SCANNER_RANGES_FILE?.trim();

    return {
      activeFile: overrideFile ? path.resolve(overrideFile) : null,
      label: overrideFile ? path.basename(overrideFile) : null,
      source: overrideFile ? "authorized" : null,
      override: Boolean(overrideFile),
    };
  }

  function getScannerControlState() {
    const lockExists = fs.existsSync(scanLockFile);
    const pid = fs.existsSync(path.join(scannerDir, "scan.pid"))
      ? fs.readFileSync(path.join(scannerDir, "scan.pid"), "utf8").trim()
      : "";
    const rangesState = getScannerRangesState();

    return {
      lockExists,
      pid: pid || null,
      startScript: runScanScript,
      stopScript: stopScanScript,
      rangesFile: rangesState.activeFile,
      rangesLabel: rangesState.label,
      rangesSource: rangesState.source,
      rangesOverride: rangesState.override,
      cronManaged: true,
    };
  }

  function readAuthorizedRanges() {
    const { activeFile } = getScannerRangesState();
    if (!activeFile) {
      const error = new Error("Defina SCANNER_RANGES_FILE com o arquivo de CIDRs autorizados.");
      error.code = "SCAN_SCOPE_REQUIRED";
      throw error;
    }

    try {
      return execFileSync(
        pythonBin,
        [path.join(scannerDir, "authorized_scope.py"), "normalize", activeFile],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }
      ).trim().split("\n");
    } catch {
      const error = new Error("Não foi possível validar o arquivo de CIDRs autorizados.");
      error.code = "SCAN_SCOPE_INVALID";
      throw error;
    }
  }

  function normalizeScannerGeoFilters(payload = {}) {
    const normalizeString = (value) => (typeof value === "string" ? value.trim() : "");
    const matchMode = normalizeString(payload.matchMode).toLowerCase();
    const stage = normalizeString(payload.stage).toLowerCase();

    return {
      city: normalizeString(payload.city),
      country: normalizeString(payload.country),
      subdivision: normalizeString(payload.subdivision),
      matchMode: matchMode === "exact" || matchMode === "contains" ? matchMode : "contains",
      stage: stage === "pre" || stage === "post" || stage === "both" ? stage : "post",
    };
  }

  function startScanner(mode, sampleSize, resumeFromIndex, geoFilters = {}) {
    if (fs.existsSync(scanLockFile)) {
      const error = new Error("Ja existe um scan em andamento.");
      error.code = "SCAN_ALREADY_RUNNING";
      throw error;
    }

    readAuthorizedRanges();
    const { activeFile } = getScannerRangesState();

    const args = [runScanScript, mode];
    if (mode === "sample-validate") {
      args.push(String(sampleSize));
    }

    if (geoFilters.city) {
      args.push("--city", geoFilters.city);
    }
    if (geoFilters.country) {
      args.push("--country", geoFilters.country);
    }
    if (geoFilters.subdivision) {
      args.push("--subdivision", geoFilters.subdivision);
    }
    if (geoFilters.city || geoFilters.country || geoFilters.subdivision) {
      args.push("--geo-match", geoFilters.matchMode, "--geo-stage", geoFilters.stage);
    }

    const child = spawn("bash", args, {
      cwd: scannerDir,
      detached: true,
      stdio: "ignore",
      shell: false,
      env: {
        ...process.env,
        SCANNER_RANGES_FILE: activeFile,
        RESUME_FROM_INDEX:
          mode === "resume" && Number.isFinite(resumeFromIndex) && resumeFromIndex > 0
            ? String(resumeFromIndex)
            : process.env.RESUME_FROM_INDEX || "",
      },
    });

    child.on("error", (error) => {
      console.error("[backend] failed to launch scanner:", error.message);
    });

    child.unref();

    return {
      ok: true,
      mode,
      sampleSize: mode === "sample-validate" ? sampleSize : null,
      resumeFromIndex: mode === "resume" ? resumeFromIndex : null,
      geoFilters:
        geoFilters.city || geoFilters.country || geoFilters.subdivision ? geoFilters : null,
      startedAt: new Date().toISOString(),
    };
  }

  function stopScanner() {
    execFileSync("bash", [stopScanScript], {
      cwd: scannerDir,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });

    return {
      ok: true,
      stoppedAt: new Date().toISOString(),
    };
  }

  return {
    getScannerRangesState,
    getScannerControlState,
    readAuthorizedRanges,
    normalizeScannerGeoFilters,
    startScanner,
    stopScanner,
  };
}

module.exports = {
  createScannerControlService,
};
