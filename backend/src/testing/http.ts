import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';

export interface TestResponse {
  status: number;
  headers: Headers;
  body: any; // any: tests inspect arbitrary JSON bodies
}

/**
 * Send one request to an Express app on a random port and return the parsed
 * response. Keeps tests free of extra HTTP libraries.
 */
export async function request(
  app: Express,
  method: string,
  path: string,
  { headers = {}, body, rawBody }: { headers?: Record<string, string>; body?: unknown; rawBody?: string } = {},
): Promise<TestResponse> {
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const init: RequestInit & { headers: Record<string, string> } = { method, headers: { ...headers } };
    if (rawBody !== undefined) {
      init.body = rawBody;
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['content-type'] ??= 'application/json';
    }
    const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
    const text = await res.text();
    let parsed: unknown = text;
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
