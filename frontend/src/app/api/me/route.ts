import { proxy } from '@/lib/backend';

export const dynamic = 'force-dynamic';

export async function GET() {
  return proxy('/api/me');
}

export async function PATCH(request: Request) {
  return proxy('/api/me', { method: 'PATCH', body: await request.text() });
}
