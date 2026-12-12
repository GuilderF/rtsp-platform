"use strict";

const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { BlockList, isIPv4 } = require("node:net");
const { createJsonFileStore } = require("./json_file_store");

function scopeError(message, status = 422) {
  return Object.assign(new Error(message), { status });
}

function parseTarget(target) {
  const [address, rawPrefix = "32", extra] = target.split("/");
  if (!isIPv4(address) || !/^(?:[1-9]|[12]\d|3[0-2])$/.test(rawPrefix) || extra !== undefined) {
    return null;
  }

  const prefix = Number(rawPrefix);
  const size = 2 ** (32 - prefix);
  const start = address.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
  return start % size === 0 ? { address, prefix, start, end: start + size - 1 } : null;
}

function buildScope(text, ceiling) {
  const ranges = new Set();
  const networks = new BlockList();

  text.split(/\r?\n/).forEach((raw, index) => {
    const target = raw.split("#", 1)[0].trim();
    if (!target) {
      return;
    }
    const network = parseTarget(target);
    if (!network) {
      throw scopeError(`IP ou CIDR IPv4 inválido na linha ${index + 1}.`);
    }
    const cidr = `${network.address}/${network.prefix}`;
    if (ranges.has(cidr)) {
      return;
    }
    if (!ceiling.some((parent) => parent.start <= network.start && network.end <= parent.end)) {
      throw scopeError(`O endereço ou a faixa da linha ${index + 1} está fora do escopo autorizado no servidor.`);
    }
    networks.addSubnet(network.address, network.prefix, "ipv4");
    ranges.add(cidr);
  });

  return { ranges: [...ranges].sort(), networks };
}

function matches(scope, url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "rtsp:" && isIPv4(hostname) && scope.networks.check(hostname, "ipv4");
  } catch {
    return false;
  }
}

function createInventoryScope({ authorizedRanges, filePath, loadCameras }) {
  const ceiling = authorizedRanges.map(parseTarget).filter(Boolean);
  const store = createJsonFileStore(filePath, null);
  const defaultScope = buildScope(authorizedRanges.join("\n"), ceiling);
  let active = defaultScope;
  let updatedAt = null;
  let authorizationDeclaredAt = null;
  let needsReview = false;

  try {
    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(saved.ranges) || saved.ranges.some((entry) => typeof entry !== "string")) {
      throw new Error("Arquivo de escopo do inventário inválido.");
    }
    active = buildScope(saved.ranges.join("\n"), ceiling);
    updatedAt = saved.updatedAt || null;
    authorizationDeclaredAt = saved.authorizationDeclaredAt || null;
  } catch (error) {
    if (error.code !== "ENOENT") {
      active = buildScope("", ceiling);
      needsReview = true;
    }
  }

  function getState() {
    return {
      ranges: active.ranges,
      authorizedRanges: defaultScope.ranges,
      updatedAt,
      authorizationDeclaredAt,
      needsReview,
    };
  }

  function evaluate(text) {
    if (!ceiling.length) {
      throw scopeError("Configure o limite de redes autorizadas no servidor antes de editar o inventário.");
    }
    if (typeof text !== "string" || text.length > 16000) {
      throw scopeError("Informe um IP ou CIDR IPv4 autorizado por linha.");
    }

    const proposed = buildScope(text, ceiling);
    const affected = new Map();
    for (const camera of loadCameras()) {
      const wasAllowed = matches(active, camera.url);
      const willBeAllowed = matches(proposed, camera.url);
      if (wasAllowed === willBeAllowed) {
        continue;
      }
      const ip = new URL(camera.url).hostname;
      const device = affected.get(ip) || { ip, streams: 0, allowed: willBeAllowed };
      device.streams += 1;
      affected.set(ip, device);
    }

    const devices = [...affected.values()].sort((left, right) => left.ip.localeCompare(right.ip));
    const token = createHash("sha256")
      .update(JSON.stringify({ current: active.ranges, updatedAt, proposed: proposed.ranges, devices }))
      .digest("hex");
    return { proposed, devices, token };
  }

  function preview(text) {
    const { proposed, devices, token } = evaluate(text);
    return { ranges: proposed.ranges, devices, token };
  }

  function apply(text, token, authorizationDeclared) {
    const result = evaluate(text);
    if (result.token !== token) {
      throw scopeError("O escopo ou o inventário mudou. Revise o impacto novamente.", 409);
    }
    const hasTargets = result.proposed.ranges.length > 0;
    if (hasTargets && authorizationDeclared !== true) {
      throw scopeError("Declare que tem autorização para analisar todos os endereços do escopo.");
    }
    const savedAt = new Date().toISOString();
    const declaredAt = hasTargets ? savedAt : null;
    store.write({
      ranges: result.proposed.ranges,
      updatedAt: savedAt,
      authorizationDeclaredAt: declaredAt,
    });
    active = result.proposed;
    updatedAt = savedAt;
    authorizationDeclaredAt = declaredAt;
    needsReview = false;
    return getState();
  }

  return { getState, preview, apply, allows: (url) => matches(active, url) };
}

module.exports = { createInventoryScope };
