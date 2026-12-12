const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

const { createMediaRouter } = require("../routes/media_routes");
const { invokeRoute } = require("./router_test_helper");

function createMockPreviewProcess() {
  const stdout = Readable.from([Buffer.from("jpeg-bytes")]);
  const stderr = Readable.from([]);
  const listeners = new Map();

  return {
    stdout,
    stderr,
    exitCode: null,
    signalCode: null,
    kill() {},
    on(event, handler) {
      listeners.set(event, handler);
      if (event === "close") {
        setImmediate(() => handler(0));
      }
    },
  };
}

test("media routes validate input and launch player flows", async () => {
  let playUrl = null;
  let groupCount = 0;
  const router = createMediaRouter({
    previewTimeoutMs: 100,
    getCameraById: (cameraId) =>
      cameraId === "cam-1" ? { id: "cam-1", url: "rtsp://camera/1", ip: "10.0.0.1" } : null,
    getCameraGroup: () => [{ id: "cam-1", url: "rtsp://camera/1", ip: "10.0.0.1" }],
    isValidRtspUrl: (url) => typeof url === "string" && url.startsWith("rtsp://"),
    launchPlayer: (url) => {
      playUrl = url;
    },
    launchPlayerGroup: (group) => {
      groupCount = group.length;
      return group.length;
    },
    openPreviewStream: () => createMockPreviewProcess(),
    updatePreviewHealth: () => {},
  });

  const invalidPlay = await invokeRoute(router, {
    method: "post",
    path: "/play",
    body: { url: "http://invalid" },
  });
  assert.equal(invalidPlay.statusCode, 400);

  const play = await invokeRoute(router, {
    method: "post",
    path: "/play",
    body: { url: "rtsp://camera/1" },
  });
  assert.equal(play.statusCode, 200);
  assert.equal(playUrl, "rtsp://camera/1");

  const playGroup = await invokeRoute(router, {
    method: "post",
    path: "/play-group",
    body: { groupId: "group-1" },
  });
  assert.equal(playGroup.statusCode, 200);
  assert.equal(groupCount, 1);

  const preview = await invokeRoute(router, {
    method: "get",
    path: "/stream-preview",
    query: { cameraId: "cam-1" },
  });
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.headers["Content-Type"], "image/jpeg");
  assert.equal(Buffer.concat(preview.chunks).toString(), "jpeg-bytes");
});

test("media routes reject missing preview camera and missing play-group identifiers", async () => {
  const router = createMediaRouter({
    previewTimeoutMs: 100,
    getCameraById: () => null,
    getCameraGroup: () => [],
    isValidRtspUrl: () => true,
    launchPlayer: () => {},
    launchPlayerGroup: () => 0,
    openPreviewStream: () => null,
    updatePreviewHealth: () => {},
  });

  const preview = await invokeRoute(router, {
    method: "get",
    path: "/stream-preview",
    query: { cameraId: "missing" },
  });
  assert.equal(preview.statusCode, 404);

  const playGroup = await invokeRoute(router, {
    method: "post",
    path: "/play-group",
    body: {},
  });
  assert.equal(playGroup.statusCode, 400);
});
