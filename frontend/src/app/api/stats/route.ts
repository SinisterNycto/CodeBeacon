import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { backendFetch, unauthorized } from '@/lib/backend';

const EMPTY_STATS = { totalReviews: 0, totalIssues: 0, critical: 0, warning: 0, suggestion: 0 };

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) return unauthorized();

    const userRes = await backendFetch(`/api/users/${userId}`);
    if (!userRes) return unauthorized();
    if (userRes.status === 404) return NextResponse.json(EMPTY_STATS);
    if (!userRes.ok) throw new Error(`Backend responded with status: ${userRes.status}`);

    const user = await userRes.json();
    if (!user?.githubUsername) return NextResponse.json(EMPTY_STATS);

    const res = await backendFetch(`/api/stats?author=${encodeURIComponent(user.githubUsername)}`);
    if (!res) return unauthorized();
    if (!res.ok) throw new Error(`Backend responded with status: ${res.status}`);
    return NextResponse.json(await res.json());
  } catch (error: unknown) {
    console.error("Error fetching stats from backend:", error);
    return NextResponse.json({ error: "Failed to fetch stats" }, { status: 500 });
  }
}
