const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createJsonFileStore } = require("../lib/json_file_store");

test("json file store caches reads until file changes", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "json-file-store-"));
  const targetFile = path.join(tempDir, "data.json");
  fs.writeFileSync(targetFile, JSON.stringify({ value: 1 }), "utf8");

  const store = createJsonFileStore(targetFile, {});
  const first = store.read();
  const second = store.read();

  assert.equal(first, second);
  assert.deepEqual(second, { value: 1 });

  fs.writeFileSync(targetFile, JSON.stringify({ value: 2 }), "utf8");
  store.invalidate();

  const third = store.read();
  assert.deepEqual(third, { value: 2 });
});

test("json file store writes atomically and updates cache", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "json-file-store-write-"));
  const targetFile = path.join(tempDir, "data.json");
  const store = createJsonFileStore(targetFile, []);

  store.write([{ id: "cam-1" }]);

  assert.deepEqual(JSON.parse(fs.readFileSync(targetFile, "utf8")), [{ id: "cam-1" }]);
  assert.deepEqual(store.read(), [{ id: "cam-1" }]);
});
