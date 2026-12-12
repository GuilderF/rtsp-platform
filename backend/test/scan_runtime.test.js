const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createScanRuntime } = require("../lib/scan_runtime");

function createRuntime() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-runtime-"));
  const files = {
    dir: tempDir,
    scanLogFile: path.join(tempDir, "scan.log"),
    cronLogFile: path.join(tempDir, "cron.log"),
    scanLockFile: path.join(tempDir, "scan.lock"),
    validStreamsFile: path.join(tempDir, "valid_streams.txt"),
  };

  fs.writeFileSync(files.scanLogFile, "", "utf8");
  fs.writeFileSync(files.cronLogFile, "", "utf8");
  fs.writeFileSync(files.validStreamsFile, "", "utf8");

  const runtime = createScanRuntime({
    ...files,
    getScannerRangesState: () => ({
      activeFile: "authorized-ranges.txt",
      label: "authorized-ranges.txt",
      source: "default",
    }),
  });

  return { runtime, files };
}

test("scan runtime parses phases and progress from log lines", () => {
  const { runtime, files } = createRuntime();
  fs.writeFileSync(files.validStreamsFile, "rtsp://cam-1\n", "utf8");

  runtime.processScanChunk(
    [
      "[*] Inicio: 2026-04-29 10:00:00",
      "[*] GLOBAL scan",
      "Fase 1: Descoberta",
      "rate: 10.00-kpps, 42.50% done, found=21",
      "Processando resultados",
      "[+] IPs encontrados: 21",
      "Fase 2: Validacao RTSP",
      "[*] Testando (3/21): 10.0.0.3",
      "[+] STREAM OK: rtsp://cam-1",
      "[✓] Fim: 2026-04-29 10:01:00",
      "FINALIZADO",
      "",
    ].join("\n"),
    "scan.log"
  );

  const snapshot = runtime.getScanSnapshot();

  assert.equal(snapshot.status, "completed");
  assert.equal(snapshot.mode, "GLOBAL");
  assert.equal(snapshot.currentPhase, "finish");
  assert.equal(snapshot.progress.discoveryPercent, 42.5);
  assert.equal(snapshot.progress.discoveryFound, 21);
  assert.equal(snapshot.progress.discoveredIps, 21);
  assert.equal(snapshot.progress.validationCurrent, 3);
  assert.equal(snapshot.progress.validationTotal, 21);
  assert.equal(snapshot.progress.validationLastIp, "10.0.0.3");
  assert.equal(snapshot.progress.validStreams, 1);
  assert.equal(snapshot.startedAt, "2026-04-29 10:00:00");
  assert.equal(snapshot.finishedAt, "2026-04-29 10:01:00");
  assert.equal(snapshot.phases.find((phase) => phase.key === "validation")?.status, "completed");
});

test("scan runtime buffers incomplete lines until newline arrives", () => {
  const { runtime } = createRuntime();

  assert.equal(runtime.processScanChunk("[*] Inicio: 2026-04-29 10:00:00", "scan.log"), false);
  runtime.processScanChunk("\nFase 1: Descoberta\n", "scan.log");

  const snapshot = runtime.getScanSnapshot();
  assert.equal(snapshot.startedAt, "2026-04-29 10:00:00");
  assert.equal(snapshot.currentPhase, "discovery");
});

test("scan runtime syncs running state from lock file", () => {
  const { runtime, files } = createRuntime();

  fs.writeFileSync(files.scanLockFile, "1234", "utf8");
  runtime.syncScanRuntimeFromLock();
  assert.equal(runtime.getScanSnapshot().status, "running");

  fs.unlinkSync(files.scanLockFile);
  runtime.syncScanRuntimeFromLock();

  const snapshot = runtime.getScanSnapshot();
  assert.equal(snapshot.status, "completed");
  assert.equal(snapshot.isRunning, false);
  assert.equal(snapshot.currentPhase, "finish");
});
