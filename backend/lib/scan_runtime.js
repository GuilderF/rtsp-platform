"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_PHASE_SEQUENCE = ["start", "discovery", "processing", "validation", "finish"];
const DEFAULT_PHASE_LABELS = {
  start: "Inicio",
  discovery: "Descoberta",
  processing: "Processamento",
  validation: "Validacao",
  finish: "Finalizacao",
};

function createPhaseState() {
  return {
    start: {
      status: "pending",
      detail: "Aguardando nova execucao",
    },
    discovery: {
      status: "pending",
      detail: "Masscan ainda nao iniciou",
    },
    processing: {
      status: "pending",
      detail: "Resultados ainda nao consolidados",
    },
    validation: {
      status: "pending",
      detail: "Validacao RTSP aguardando",
    },
    finish: {
      status: "pending",
      detail: "Execucao em aberto",
    },
  };
}

function createInitialScanState(phaseLabels) {
  return {
    status: "idle",
    currentPhase: "idle",
    currentPhaseLabel: "Aguardando scan",
    isRunning: false,
    mode: null,
    startedAt: null,
    finishedAt: null,
    updatedAt: null,
    progress: {
      discoveryPercent: null,
      discoveryFound: 0,
      discoveredIps: 0,
      validationCurrent: 0,
      validationTotal: 0,
      validationLastIp: null,
      validStreams: 0,
    },
    phaseStates: createPhaseState(),
    recentEntries: [],
    labels: phaseLabels,
  };
}

function createScanRuntime({
  scanLogFile,
  cronLogFile,
  scanLockFile,
  validStreamsFile,
  initialScanReadBytes = 32768,
  maxScanLogEntries = 160,
  phaseSequence = DEFAULT_PHASE_SEQUENCE,
  phaseLabels = DEFAULT_PHASE_LABELS,
  getScannerRangesState = () => ({
    activeFile: null,
    label: null,
    source: null,
  }),
} = {}) {
  const scanState = createInitialScanState(phaseLabels);
  const scanFileOffsets = new Map();
  const scanLineBuffers = new Map();
  let scanEntryCounter = 0;

  function resetScanStateForNewRun() {
    scanState.status = "running";
    scanState.currentPhase = "start";
    scanState.currentPhaseLabel = phaseLabels.start;
    scanState.isRunning = true;
    scanState.mode = null;
    scanState.startedAt = null;
    scanState.finishedAt = null;
    scanState.updatedAt = new Date().toISOString();
    scanState.progress = {
      discoveryPercent: null,
      discoveryFound: 0,
      discoveredIps: 0,
      validationCurrent: 0,
      validationTotal: 0,
      validationLastIp: null,
      validStreams: 0,
    };
    scanState.phaseStates = createPhaseState();
    scanState.recentEntries = [];
    scanLineBuffers.clear();
  }

  function sanitizeLogChunk(rawChunk = "") {
    return rawChunk
      .replace(/\u001b\[[0-9;]*m/g, "")
      .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
      .replace(/\r/g, "\n");
  }

  function setPhaseStatus(phaseKey, status, detail) {
    if (!scanState.phaseStates[phaseKey]) {
      return;
    }

    scanState.phaseStates[phaseKey].status = status;
    if (detail) {
      scanState.phaseStates[phaseKey].detail = detail;
    }
  }

  function activatePhase(phaseKey, detail) {
    const phaseIndex = phaseSequence.indexOf(phaseKey);
    if (phaseIndex === -1) {
      return;
    }

    scanState.currentPhase = phaseKey;
    scanState.currentPhaseLabel = phaseLabels[phaseKey];
    scanState.status = phaseKey === "finish" ? scanState.status : "running";
    scanState.isRunning = phaseKey !== "finish";

    phaseSequence.forEach((key, index) => {
      if (index < phaseIndex && scanState.phaseStates[key].status === "pending") {
        scanState.phaseStates[key].status = "completed";
      }

      if (index === phaseIndex) {
        setPhaseStatus(key, "active", detail);
      }
    });

    scanState.updatedAt = new Date().toISOString();
  }

  function finalizeScan(status, detail) {
    phaseSequence.forEach((phaseKey, index) => {
      if (index < phaseSequence.length - 1 && scanState.phaseStates[phaseKey].status === "active") {
        scanState.phaseStates[phaseKey].status = "completed";
      }
    });

    setPhaseStatus("finish", status === "error" ? "error" : "completed", detail);
    scanState.currentPhase = "finish";
    scanState.currentPhaseLabel = phaseLabels.finish;
    scanState.status = status;
    scanState.isRunning = false;
    scanState.updatedAt = new Date().toISOString();
  }

  function appendScanEntry(message, source, level = "info") {
    if (!message || /^=+$/.test(message)) {
      return;
    }

    scanEntryCounter += 1;
    scanState.recentEntries.push({
      id: `scan-entry-${scanEntryCounter}`,
      message,
      source,
      level,
      phase: scanState.currentPhase,
      at: new Date().toISOString(),
    });

    if (scanState.recentEntries.length > maxScanLogEntries) {
      scanState.recentEntries.splice(0, scanState.recentEntries.length - maxScanLogEntries);
    }

    scanState.updatedAt = new Date().toISOString();
  }

  function readFileSlice(filePath, start, end) {
    const fd = fs.openSync(filePath, "r");

    try {
      const length = Math.max(0, end - start);
      if (!length) {
        return "";
      }

      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, start);
      return buffer.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  }

  function countFileLines(filePath) {
    if (!fs.existsSync(filePath)) {
      return 0;
    }

    const raw = fs.readFileSync(filePath, "utf8").trim();
    return raw ? raw.split(/\r?\n/).length : 0;
  }

  function countLogMatches(filePath, pattern) {
    if (!fs.existsSync(filePath)) {
      return 0;
    }

    const raw = fs.readFileSync(filePath, "utf8");
    const matches = raw.match(pattern);
    return matches ? matches.length : 0;
  }

  function refreshValidStreamCountFromFiles(includeLog = false) {
    const validStreamUrls = countFileLines(validStreamsFile);
    const streamOkDevices =
      includeLog && scanLogFile
        ? countLogMatches(scanLogFile, /^\[(?:\+|✔|✓)\]\s+STREAM OK:/gim)
        : 0;

    scanState.progress.validStreams = Math.max(
      scanState.progress.validStreams || 0,
      validStreamUrls,
      streamOkDevices
    );
  }

  function parseScanLine(rawLine, source) {
    const line = rawLine.replace(/\0/g, "").trim();
    if (!line || /^=+$/.test(line)) {
      return;
    }

    const normalizedLine = line.replace(/^\[\d{2}:\d{2}:\d{2}\]\[[A-Z]+\]\s*/i, "");

    const startedMatch =
      normalizedLine.match(/^\[\*\]\s+In[ií]cio:\s*(.+)$/i) ||
      normalizedLine.match(/^In[ií]cio:\s*(.+)$/i);
    if (startedMatch) {
      resetScanStateForNewRun();
      scanState.startedAt = startedMatch[1];
      setPhaseStatus("start", "completed", startedMatch[1]);
      appendScanEntry(normalizedLine, source, "info");
      return;
    }

    if (normalizedLine.includes("RTSP SCANNER PRO - EXECU")) {
      if (!scanState.isRunning && scanState.status !== "running") {
        resetScanStateForNewRun();
      }

      appendScanEntry(normalizedLine, source, "info");
      return;
    }

    const modeMatch =
      normalizedLine.match(/^\[\*\]\s+(GLOBAL|RANGES)(.*)$/i) ||
      normalizedLine.match(/^Modo:\s*(GLOBAL|RANGES)\b(.*)$/i);
    if (modeMatch) {
      const modeLabel = modeMatch[1].toUpperCase();
      scanState.mode = modeLabel;
      scanState.phaseStates.start.detail = `Modo ${modeLabel}`;
      appendScanEntry(normalizedLine, source, "info");
      return;
    }

    if (normalizedLine.includes("Fase 1: Descoberta")) {
      activatePhase("discovery", "Varredura de rede com masscan");
      appendScanEntry(normalizedLine, source, "info");
      return;
    }

    if (
      normalizedLine.includes("Iniciando masscan") ||
      normalizedLine.includes("[*] Masscan") ||
      normalizedLine.includes("Starting masscan")
    ) {
      activatePhase("discovery", "Masscan em execucao");
      appendScanEntry(normalizedLine, source, "progress");
      return;
    }

    const discoveryProgress = normalizedLine.match(
      /rate:\s+([0-9.\-kpps]+),\s+([0-9.]+)% done.*found=(\d+)/i
    );
    if (discoveryProgress) {
      activatePhase("discovery", `Masscan em ${discoveryProgress[2]}%`);
      scanState.progress.discoveryPercent = Number(discoveryProgress[2]);
      scanState.progress.discoveryFound = Number(discoveryProgress[3]);
      appendScanEntry(normalizedLine, source, "progress");
      return;
    }

    if (normalizedLine.includes("Processando resultados")) {
      setPhaseStatus("discovery", "completed", "Varredura concluida");
      activatePhase("processing", "Consolidando IPs encontrados");
      appendScanEntry(normalizedLine, source, "info");
      return;
    }

    const discoveredMatch =
      normalizedLine.match(/^\[\+\]\s+IPs encontrados:\s*(\d+)/i) ||
      normalizedLine.match(/^IPs encontrados:\s*(\d+)/i);
    if (discoveredMatch) {
      scanState.progress.discoveredIps = Number(discoveredMatch[1]);
      setPhaseStatus("processing", "completed", `${discoveredMatch[1]} IPs consolidados`);
      appendScanEntry(normalizedLine, source, "success");
      return;
    }

    if (normalizedLine.includes("Fase 2: Valida") || normalizedLine.includes("Iniciando validacao")) {
      activatePhase("validation", "Testando acessibilidade RTSP");
      appendScanEntry(normalizedLine, source, "info");
      return;
    }

    const validationProgress = normalizedLine.match(
      /^\[\*\]\s+Testando\s+\((\d+)\/(\d+)\):\s*(.+)$/i
    );
    if (validationProgress) {
      activatePhase(
        "validation",
        `${validationProgress[1]}/${validationProgress[2]} cameras verificadas`
      );
      scanState.progress.validationCurrent = Number(validationProgress[1]);
      scanState.progress.validationTotal = Number(validationProgress[2]);
      scanState.progress.validationLastIp = validationProgress[3];
      appendScanEntry(normalizedLine, source, "progress");
      return;
    }

    const validStreamMatch = normalizedLine.match(/^\[(?:\+|✔|✓)\]\s+STREAM OK:\s*(.+)$/i);
    if (validStreamMatch) {
      scanState.progress.validStreams = Math.max(
        scanState.progress.validStreams + 1,
        countFileLines(validStreamsFile)
      );
      appendScanEntry(normalizedLine, source, "success");
      return;
    }

    const finishedMatch = normalizedLine.match(/^\[(?:✓|✔)\]\s+Fim:\s*(.+)$/i);
    if (finishedMatch) {
      scanState.finishedAt = finishedMatch[1];
      appendScanEntry(normalizedLine, source, "success");
      return;
    }

    if (
      normalizedLine.includes("FINALIZADO") ||
      normalizedLine === "Finalizado" ||
      normalizedLine.includes("database atualizado:")
    ) {
      finalizeScan("completed", "Scanner finalizado");
      appendScanEntry(normalizedLine, source, "success");
      return;
    }

    if (normalizedLine.includes("STOP SCAN ACIONADO")) {
      scanState.status = "stopping";
      scanState.isRunning = false;
      scanState.currentPhase = "finish";
      scanState.currentPhaseLabel = phaseLabels.finish;
      setPhaseStatus("finish", "active", "Parada solicitada");
      appendScanEntry(normalizedLine, source, "warning");
      return;
    }

    if (normalizedLine.includes("Scanner parado com seguran")) {
      finalizeScan("stopped", "Scanner parado com seguranca");
      appendScanEntry(normalizedLine, source, "success");
      return;
    }

    if (normalizedLine.includes("Nenhum IP encontrado")) {
      finalizeScan("completed", "Nenhum IP encontrado na varredura");
      appendScanEntry(normalizedLine, source, "warning");
      return;
    }

    if (
      normalizedLine.includes("masscan não encontrado") ||
      normalizedLine.includes("Masscan nao gerou saida") ||
      normalizedLine.includes("Masscan falhou") ||
      normalizedLine.includes("range too big, need confirmation")
    ) {
      finalizeScan("error", normalizedLine);
      appendScanEntry(normalizedLine, source, "error");
      return;
    }

    if (/^\[(?:!|❌)\]/.test(normalizedLine)) {
      appendScanEntry(normalizedLine, source, "warning");
      return;
    }

    appendScanEntry(normalizedLine, source, "info");
  }

  function processScanChunk(rawChunk, source) {
    const bufferedChunk = `${scanLineBuffers.get(source) || ""}${sanitizeLogChunk(rawChunk)}`;
    const lines = bufferedChunk.split("\n");
    const trailingChunk = bufferedChunk.endsWith("\n") ? "" : lines.pop() || "";
    scanLineBuffers.set(source, trailingChunk);
    let processed = false;

    lines.forEach((line) => {
      if (!line.trim()) {
        return;
      }

      processed = true;
      parseScanLine(line, source);
    });

    return processed;
  }

  function syncScanRuntimeFromLock() {
    const lockExists = fs.existsSync(scanLockFile);

    if (lockExists) {
      scanState.isRunning = true;
      if (
        scanState.status === "idle" ||
        scanState.status === "completed" ||
        scanState.status === "stopped"
      ) {
        scanState.status = "running";
      }
      return;
    }

    if (scanState.status === "running") {
      scanState.isRunning = false;
      finalizeScan("completed", scanState.phaseStates.finish.detail || "Scan encerrado");
    }
  }

  function getScanSnapshot() {
    const rangesState = getScannerRangesState();

    return {
      status: scanState.status,
      currentPhase: scanState.currentPhase,
      currentPhaseLabel: scanState.currentPhaseLabel,
      isRunning: scanState.isRunning,
      mode: scanState.mode,
      startedAt: scanState.startedAt,
      finishedAt: scanState.finishedAt,
      updatedAt: scanState.updatedAt,
      progress: { ...scanState.progress },
      rangesFile: rangesState.activeFile,
      rangesLabel: rangesState.label,
      rangesSource: rangesState.source,
      phases: phaseSequence.map((phaseKey) => ({
        key: phaseKey,
        label: phaseLabels[phaseKey],
        status: scanState.phaseStates[phaseKey].status,
        detail: scanState.phaseStates[phaseKey].detail,
      })),
      recentEntries: scanState.recentEntries.slice(-maxScanLogEntries),
    };
  }

  function initializeScanState() {
    const logFiles = [scanLogFile, cronLogFile]
      .filter((filePath) => fs.existsSync(filePath))
      .map((filePath) => ({
        filePath,
        stat: fs.statSync(filePath),
      }))
      .sort((left, right) => left.stat.mtimeMs - right.stat.mtimeMs);

    logFiles.forEach(({ filePath, stat }) => {
      const start = Math.max(0, stat.size - initialScanReadBytes);
      const chunk = readFileSlice(filePath, start, stat.size);
      scanFileOffsets.set(filePath, stat.size);
      processScanChunk(chunk, path.basename(filePath));
    });

    refreshValidStreamCountFromFiles(true);

    [scanLogFile, cronLogFile].forEach((filePath) => {
      if (!scanFileOffsets.has(filePath)) {
        scanFileOffsets.set(filePath, 0);
      }
    });

    syncScanRuntimeFromLock();
  }

  function pollScanLogs() {
    let changed = false;

    [scanLogFile, cronLogFile].forEach((filePath) => {
      if (!fs.existsSync(filePath)) {
        scanFileOffsets.set(filePath, 0);
        return;
      }

      const stat = fs.statSync(filePath);
      let previousOffset = scanFileOffsets.get(filePath) || 0;

      if (stat.size < previousOffset) {
        previousOffset = 0;
      }

      if (stat.size > previousOffset) {
        const chunk = readFileSlice(filePath, previousOffset, stat.size);
        scanFileOffsets.set(filePath, stat.size);
        changed = processScanChunk(chunk, path.basename(filePath)) || changed;
        return;
      }

      scanFileOffsets.set(filePath, stat.size);
    });

    const previousStatus = scanState.status;
    syncScanRuntimeFromLock();
    refreshValidStreamCountFromFiles();

    return changed || previousStatus !== scanState.status;
  }

  return {
    getScanSnapshot,
    initializeScanState,
    pollScanLogs,
    processScanChunk,
    syncScanRuntimeFromLock,
  };
}

module.exports = {
  createScanRuntime,
};
