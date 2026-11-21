/**
 * Send one request to an Express app on a random port and return the parsed
 * response. Keeps tests free of extra HTTP libraries.
 */
async function request(app, method, path, { headers = {}, body, rawBody } = {}) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const { port } = server.address();
    const init = { method, headers: { ...headers } };
    if (rawBody !== undefined) {
      init.body = rawBody;
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['content-type'] ??= 'application/json';
    }
    const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
    const text = await res.text();
    let parsed = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // leave non-JSON bodies as text
    }
    return { status: res.status, headers: res.headers, body: parsed };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = { request };
