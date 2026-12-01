import { auth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';

function backendUrl() {
  return process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
}

export function unauthorized() {
  return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
}

/**
 * Call the backend as the signed-in user. The backend verifies this Clerk
 * session token itself, so it never has to trust a user id we pass along.
 * Returns null when there is no session.
 */
export async function backendFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
  const { userId, getToken } = await auth();
  if (!userId) return null;
  const token = await getToken();
  if (!token) return null;

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  return fetch(`${backendUrl()}${path}`, { ...init, headers, cache: 'no-store' });
}

/**
 * Forward a request to the backend and hand its status and JSON body straight
 * back to the browser.
 */
export async function proxy(path: string, init: RequestInit = {}): Promise<NextResponse> {
  try {
    const res = await backendFetch(path, init);
    if (!res) return unauthorized();
    const body = await res.json().catch(() => null);
    return NextResponse.json(body, { status: res.status });
  } catch (error: unknown) {
    console.error(`Backend request to ${path} failed:`, error);
    return NextResponse.json({ error: 'backend_unavailable' }, { status: 502 });
  }
}
