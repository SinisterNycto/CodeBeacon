import { NextResponse } from 'next/server';
import { backendUrl, requireUserId, unauthorized } from '@/lib/sessionUser';

const EMPTY_STATS = { totalReviews: 0, totalIssues: 0, critical: 0, warning: 0, suggestion: 0 };

export async function GET() {
  try {
    const userId = await requireUserId();
    if (!userId) return unauthorized();

    const API_URL = backendUrl();
    const userRes = await fetch(`${API_URL}/api/users/${userId}`, { cache: 'no-store' });
    if (userRes.status === 404) return NextResponse.json(EMPTY_STATS);
    if (!userRes.ok) throw new Error(`Backend responded with status: ${userRes.status}`);

    const user = await userRes.json();
    if (!user?.githubUsername) return NextResponse.json(EMPTY_STATS);

    const res = await fetch(
      `${API_URL}/api/stats?author=${encodeURIComponent(user.githubUsername)}`,
      { cache: 'no-store' }
    );

    if (!res.ok) throw new Error(`Backend responded with status: ${res.status}`);
    return NextResponse.json(await res.json());
  } catch (error: unknown) {
    console.error("Error fetching stats from backend:", error);
    return NextResponse.json({ error: "Failed to fetch stats" }, { status: 500 });
  }
}
