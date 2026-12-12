function findRouteLayer(router, method, routePath) {
  const normalizedMethod = method.toLowerCase();

  return router.stack.find(
    (layer) =>
      layer.route &&
      layer.route.path === routePath &&
      layer.route.methods &&
      layer.route.methods[normalizedMethod]
  );
}

function createMockResponse() {
  let statusCode = 200;
  let headersSent = false;
  let writableEnded = false;
  const headers = {};
  const chunks = [];
  let jsonBody = null;
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  return {
    get statusCode() {
      return statusCode;
    },
    get headersSent() {
      return headersSent;
    },
    get writableEnded() {
      return writableEnded;
    },
    headers,
    chunks,
    jsonBody,
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      jsonBody = payload;
      headersSent = true;
      writableEnded = true;
      this.jsonBody = payload;
      resolveDone();
      return this;
    },
    writeHead(code, nextHeaders = {}) {
      statusCode = code;
      headersSent = true;
      Object.assign(headers, nextHeaders);
      return this;
    },
    write(chunk) {
      headersSent = true;
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    },
    end(chunk) {
      if (typeof chunk !== "undefined") {
        this.write(chunk);
      }
      writableEnded = true;
      resolveDone();
      return this;
    },
    on() {
      return this;
    },
    done,
  };
}

async function invokeRoute(router, { method, path, params = {}, query = {}, body = {} }) {
  const layer = findRouteLayer(router, method, path);
  if (!layer) {
    throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  }

  const req = {
    method: method.toUpperCase(),
    params,
    query,
    body,
    headers: {},
    on() {
      return this;
    },
  };
  const res = createMockResponse();

  const maybePromise = layer.route.stack[0].handle(req, res, (error) => {
    if (error) {
      throw error;
    }
  });

  if (maybePromise && typeof maybePromise.then === "function") {
    await maybePromise;
  }

  if (!res.writableEnded) {
    await Promise.race([
      res.done,
      new Promise((resolve) => setImmediate(resolve)),
      new Promise((resolve) => setTimeout(resolve, 0)),
    ]);
  }

  return res;
}

module.exports = {
  invokeRoute,
};
