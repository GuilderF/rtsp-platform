#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const repoRoot = path.resolve(__dirname, "../..");
const scannerDir = path.join(repoRoot, "rtsp-core", "scanner");
const databaseFile = process.argv[2] || path.join(scannerDir, "database.json");
const validStreamsFile = process.argv[3] || path.join(scannerDir, "valid_streams.txt");
const jsonOut = process.argv[4] || path.join(scannerDir, "panel_candidates.json");
const csvOut = process.argv[5] || path.join(scannerDir, "panel_candidates.csv");

function readJsonArray(filePath) {
  if (!fs.existsSync(filePath)) {
    return [];
  }

  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return Array.isArray(parsed) ? parsed : [];
}

function readLines(filePath) {
  if (!fs.existsSync(filePath)) {
    return [];
  }

  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseRtsp(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "rtsp:") {
      return null;
    }

    return {
      ip: parsed.hostname,
      port: parsed.port || "554",
      path: `${parsed.pathname || "/"}${parsed.search || ""}`,
      url: value,
    };
  } catch {
    return null;
  }
}

function classifyPath(paths) {
  const joined = paths.join("\n").toLowerCase();
  const reasons = [];
  let family = "unknown";
  let confidence = 0.35;

  if (joined.includes("/cam/realmonitor")) {
    family = "dahua-like";
    confidence = 0.9;
    reasons.push("path /cam/realmonitor is common on Dahua/Amcrest/Intelbras-like DVRs");
  } else if (joined.includes("/streaming/channels/")) {
    family = "hikvision-like";
    confidence = 0.9;
    reasons.push("path /Streaming/Channels is common on Hikvision/HiLook/OEM devices");
  } else if (/\/ch\d+\/(main|sub)\/av_stream/.test(joined)) {
    family = "hikvision-oem-like";
    confidence = 0.78;
    reasons.push("path /chN/main/av_stream is common on Hikvision/OEM DVRs");
  } else if (/\/(11|12|101|102)$/.test(joined) || /\/(11|12|101|102)\n/.test(joined)) {
    family = "generic-dvr-channel-index";
    confidence = 0.58;
    reasons.push("numeric channel paths such as /11 or /12 suggest a DVR/NVR");
  } else if (joined.includes("/live.sdp")) {
    family = "axis-or-generic-sdp";
    confidence = 0.52;
    reasons.push("path /live.sdp is common on several camera firmwares");
  } else if (joined.includes("/stream1") || joined.includes("/stream2")) {
    family = "generic-stream";
    confidence = 0.45;
    reasons.push("stream1/stream2 paths are generic and weakly identify firmware");
  }

  if (!reasons.length) {
    reasons.push("no strong vendor-specific RTSP path fingerprint");
  }

  return { family, confidence, reasons };
}

function candidatePortsForFamily(family) {
  const common = [80, 443, 8080, 8081, 8000, 88, 81];

  if (family.includes("dahua")) {
    return [80, 443, 8080, 5000, 5001, 88, 81];
  }

  if (family.includes("hikvision")) {
    return [80, 443, 8000, 8080, 8081, 81, 82];
  }

  return common;
}

function servicePortsForFamily(family) {
  if (family.includes("dahua")) {
    return [37777, 554];
  }

  if (family.includes("hikvision")) {
    return [8000, 554];
  }

  return [554];
}

function buildUrls(ip, family) {
  const ports = candidatePortsForFamily(family);
  const urls = [];

  ports.forEach((port) => {
    if (port === 80) {
      urls.push(`http://${ip}/`);
      return;
    }

    if (port === 443) {
      urls.push(`https://${ip}/`);
      return;
    }

    if (port !== 554) {
      urls.push(`http://${ip}:${port}/`);
    }
  });

  return urls;
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

const cameras = readJsonArray(databaseFile);
const validStreams = readLines(validStreamsFile)
  .map(parseRtsp)
  .filter(Boolean);
const groups = new Map();

function ensureGroup(ip) {
  if (!groups.has(ip)) {
    groups.set(ip, {
      ip,
      paths: new Set(),
      urls: new Set(),
      databaseCount: 0,
      validStreamCount: 0,
      countries: new Set(),
      cities: new Set(),
      onlineCount: 0,
      dvrFlagCount: 0,
    });
  }

  return groups.get(ip);
}

cameras.forEach((camera) => {
  if (!camera?.ip) {
    return;
  }

  const group = ensureGroup(camera.ip);
  group.databaseCount += 1;
  if (camera.url) {
    group.urls.add(camera.url);
  }
  if (camera.path) {
    group.paths.add(camera.path);
  }
  if (camera.country) {
    group.countries.add(camera.country);
  }
  if (camera.city) {
    group.cities.add(camera.city);
  }
  if (camera.status === "online" || camera.online === true) {
    group.onlineCount += 1;
  }
  if (camera.isDvr || Number(camera.groupSize) > 1) {
    group.dvrFlagCount += 1;
  }
});

validStreams.forEach((stream) => {
  const group = ensureGroup(stream.ip);
  group.validStreamCount += 1;
  group.urls.add(stream.url);
  group.paths.add(stream.path);
});

const report = Array.from(groups.values())
  .map((group) => {
    const paths = Array.from(group.paths).sort();
    const fingerprint = classifyPath(paths);
    const candidateUrls = buildUrls(group.ip, fingerprint.family);
    const servicePorts = servicePortsForFamily(fingerprint.family);

    return {
      ip: group.ip,
      country: Array.from(group.countries).sort().join("|"),
      city: Array.from(group.cities).sort().join("|"),
      streamUrls: group.urls.size,
      validStreamCount: group.validStreamCount,
      databaseCount: group.databaseCount,
      onlineCount: group.onlineCount,
      isLikelyDvr: group.dvrFlagCount > 0 || group.validStreamCount > 1 || paths.length > 1,
      fingerprint: fingerprint.family,
      confidence: fingerprint.confidence,
      reasons: fingerprint.reasons,
      samplePaths: paths.slice(0, 8),
      candidatePanelUrls: candidateUrls,
      candidateServicePorts: servicePorts,
    };
  })
  .sort((left, right) => {
    if (right.confidence !== left.confidence) {
      return right.confidence - left.confidence;
    }
    return right.validStreamCount - left.validStreamCount;
  });

const summary = {
  generatedAt: new Date().toISOString(),
  sourceDatabase: databaseFile,
  sourceValidStreams: validStreamsFile,
  totalHosts: report.length,
  likelyDvrs: report.filter((item) => item.isLikelyDvr).length,
  byFingerprint: report.reduce((acc, item) => {
    acc[item.fingerprint] = (acc[item.fingerprint] || 0) + 1;
    return acc;
  }, {}),
};

fs.writeFileSync(jsonOut, JSON.stringify({ summary, items: report }, null, 2));

const header = [
  "ip",
  "country",
  "city",
  "fingerprint",
  "confidence",
  "isLikelyDvr",
  "validStreamCount",
  "databaseCount",
  "onlineCount",
  "candidatePanelUrls",
  "candidateServicePorts",
  "samplePaths",
  "reasons",
];

const rows = report.map((item) =>
  [
    item.ip,
    item.country,
    item.city,
    item.fingerprint,
    item.confidence,
    item.isLikelyDvr,
    item.validStreamCount,
    item.databaseCount,
    item.onlineCount,
    item.candidatePanelUrls.join(" "),
    item.candidateServicePorts.join(" "),
    item.samplePaths.join(" "),
    item.reasons.join(" | "),
  ]
    .map(csvEscape)
    .join(",")
);

fs.writeFileSync(csvOut, `${header.map(csvEscape).join(",")}\n${rows.join("\n")}\n`);

console.log(JSON.stringify(summary, null, 2));
console.log(`JSON: ${jsonOut}`);
console.log(`CSV: ${csvOut}`);
