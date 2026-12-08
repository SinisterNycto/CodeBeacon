import { proxy } from '@/lib/backend';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const repo = new URL(request.url).searchParams.get('repo') ?? '';
  return proxy(`/api/config?repo=${encodeURIComponent(repo)}`);
}
