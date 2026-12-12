const fs = require("fs");

function cloneDefault(defaultValue) {
  if (typeof defaultValue === "function") {
    return defaultValue();
  }

  if (Array.isArray(defaultValue)) {
    return [...defaultValue];
  }

  if (defaultValue && typeof defaultValue === "object") {
    return { ...defaultValue };
  }

  return defaultValue;
}

function createJsonFileStore(filePath, defaultValue) {
  let cachedValue = cloneDefault(defaultValue);
  let cachedFingerprint = null;

  function read() {
    try {
      if (!fs.existsSync(filePath)) {
        cachedFingerprint = "missing";
        cachedValue = cloneDefault(defaultValue);
        return cachedValue;
      }

      const stat = fs.statSync(filePath);
      const fingerprint = `${stat.mtimeMs}:${stat.size}`;
      if (fingerprint === cachedFingerprint) {
        return cachedValue;
      }

      const raw = fs.readFileSync(filePath, "utf8");
      cachedValue = JSON.parse(raw);
      cachedFingerprint = fingerprint;
      return cachedValue;
    } catch (error) {
      const fallback = cloneDefault(defaultValue);
      cachedValue = fallback;
      cachedFingerprint = null;
      console.warn(`[backend] failed to read ${filePath}: ${error.message}`);
      return fallback;
    }
  }

  function write(payload) {
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2));
    fs.renameSync(tempPath, filePath);
    cachedValue = payload;
    const stat = fs.statSync(filePath);
    cachedFingerprint = `${stat.mtimeMs}:${stat.size}`;
  }

  function invalidate() {
    cachedFingerprint = null;
  }

  return {
    read,
    write,
    invalidate,
  };
}

module.exports = {
  createJsonFileStore,
};
