const test = require("node:test");
const assert = require("node:assert/strict");

const {
  applyOverridesToCameras,
  sanitizeOverrideInput,
  upsertCameraOverride,
} = require("../manual_overrides");

test("sanitizeOverrideInput keeps only editable normalized fields", () => {
  const payload = sanitizeOverrideInput({
    city: "  Sao Paulo  ",
    hidden: "false",
    ignored: true,
    notes: "  note  ",
    extra: "discard",
  });

  assert.deepEqual(payload, {
    city: "Sao Paulo",
    hidden: false,
    ignored: true,
    notes: "note",
  });
});

test("upsertCameraOverride preserves previous fields and adds updatedAt", () => {
  const store = {
    cameraOverrides: {
      "cam-1": {
        groupId: "group-1",
      },
    },
    manualCameras: {},
  };

  const nextStore = upsertCameraOverride(store, "cam-1", {
    city: "Recife",
    ignored: false,
  });

  assert.equal(nextStore.cameraOverrides["cam-1"].groupId, "group-1");
  assert.equal(nextStore.cameraOverrides["cam-1"].city, "Recife");
  assert.equal(nextStore.cameraOverrides["cam-1"].ignored, false);
  assert.ok(nextStore.cameraOverrides["cam-1"].updatedAt);
});

test("applyOverridesToCameras hides flagged cameras and keeps grouped devices consistent", () => {
  const cameras = [
    { id: "cam-1", ip: "10.0.0.1", isDvr: true, source: "scanner" },
    { id: "cam-2", ip: "10.0.0.1", isDvr: true, source: "scanner" },
    { id: "cam-3", ip: "10.0.0.2", isDvr: false, source: "scanner" },
  ];

  const store = {
    cameraOverrides: {
      "cam-3": { hidden: true },
      "cam-2": { notes: "secondary" },
    },
    manualCameras: {},
  };

  const visible = applyOverridesToCameras(cameras, store);

  assert.equal(visible.length, 2);
  assert.equal(visible[0].groupId, "10.0.0.1");
  assert.equal(visible[0].isDvr, true);
  assert.equal(visible[1].groupSize, 2);
  assert.equal(visible[1].notes, "secondary");
});
