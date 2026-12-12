const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const test = require("node:test");

test("DVR playback uses ffplay options when a group player is absent", async (t) => {
  const { promise, resolve } = Promise.withResolvers();
  t.mock.method(childProcess, "spawn", (binary, args) => {
    const child = new EventEmitter();
    child.unref = () => {};
    resolve({ binary, args });
    return child;
  });
  const { createPlayerService } = require("../lib/player_service");
  const player = createPlayerService({
    playerBin: "ffplay",
    playerScreenWidth: 1280,
    playerScreenHeight: 720,
    playerWindowMargin: 16,
    maxGroupPlayerWindows: 8,
    isValidRtspUrl: () => true,
  });

  const url = "rtsp://192.0.2.9/lab";
  assert.equal(player.launchPlayerGroup([{ ip: "192.0.2.9", url }]), 1);
  const launched = await promise;
  assert.equal(launched.binary, "ffplay");
  assert(launched.args.includes("-window_title"));
  assert(launched.args.includes("-left"));
  assert(!launched.args.some((arg) => arg.startsWith("--")));
  assert.equal(launched.args.at(-1), url);
});
