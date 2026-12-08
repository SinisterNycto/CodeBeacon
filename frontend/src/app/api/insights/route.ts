import { proxy } from '@/lib/backend';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const repo = new URL(request.url).searchParams.get('repo');
  return proxy(repo ? `/api/insights?repo=${encodeURIComponent(repo)}` : '/api/insights');
}
