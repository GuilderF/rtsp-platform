const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createInventoryScope } = require("../lib/inventory_scope");

test("inventory scope previews impact, applies only authorized subnets and survives restart", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "inventory-scope-"));
  t.after(() => {
    const config = path.join(directory, "scope.json");
    if (fs.existsSync(config)) fs.unlinkSync(config);
    fs.rmdirSync(directory);
  });
  const first = { url: "rtsp://192.0.2.3:554/sample" };
  const second = { url: "rtsp://192.0.2.9:554/sample" };
  const cameras = [first, second];
  const options = {
    authorizedRanges: ["192.0.2.0/28"],
    filePath: path.join(directory, "scope.json"),
    loadCameras: () => cameras,
  };
  const scope = createInventoryScope(options);
  assert.equal(scope.allows(first.url), true);
  assert.equal(scope.allows(second.url), true);
  assert.throws(() => scope.preview("192.0.2.0/24"), { status: 422 });
  assert.throws(() => scope.preview("192.0.2.3/28"), { status: 422 });
  assert.throws(() => scope.preview("0.0.0.0/0"), { status: 422 });
  assert.throws(() => scope.preview("192.0.2.17"), { status: 422 });

  const explicit = scope.preview("192.0.2.3\n192.0.2.3/32\n192.0.2.4/30");
  assert.deepEqual(explicit.ranges, ["192.0.2.3/32", "192.0.2.4/30"]);

  const review = scope.preview("192.0.2.0/29");
  assert.deepEqual(review.devices, [{ ip: "192.0.2.9", streams: 1, allowed: false }]);
  cameras.push({ url: "rtsp://192.0.2.9/secondary" });
  assert.throws(() => scope.apply("192.0.2.0/29", review.token, true), { status: 409 });
  assert.equal(scope.allows(second.url), true);

  const latest = scope.preview("192.0.2.0/29");
  assert.throws(() => scope.apply("192.0.2.0/29", latest.token), { status: 422 });
  assert.throws(() => scope.apply("192.0.2.0/29", latest.token, "true"), { status: 422 });
  assert.equal(fs.existsSync(options.filePath), false);
  assert.equal(scope.allows(second.url), true);

  const applied = scope.apply("192.0.2.0/29", latest.token, true);
  assert.equal(applied.authorizationDeclaredAt, applied.updatedAt);
  assert.ok(Number.isFinite(Date.parse(applied.authorizationDeclaredAt)));
  assert.equal(scope.allows(first.url), true);
  assert.equal(scope.allows(second.url), false);
  const restored = createInventoryScope(options);
  assert.equal(restored.allows(second.url), false);
  assert.equal(restored.getState().authorizationDeclaredAt, applied.authorizationDeclaredAt);

  const narrowed = createInventoryScope({ ...options, authorizedRanges: ["192.0.2.0/30"] });
  assert.equal(narrowed.allows(first.url), false);
  assert.equal(narrowed.getState().needsReview, true);
});
