import { NextResponse } from 'next/server';
import { backendUrl, requireUserId, unauthorized } from '@/lib/sessionUser';

export async function GET() {
  try {
    const userId = await requireUserId();
    if (!userId) return unauthorized();

    const API_URL = backendUrl();
    const userRes = await fetch(`${API_URL}/api/users/${userId}`, { cache: 'no-store' });
    if (userRes.status === 404) return NextResponse.json([]);
    if (!userRes.ok) throw new Error(`Backend responded with status: ${userRes.status}`);

    const user = await userRes.json();
    if (!user?.githubUsername) return NextResponse.json([]);

    const res = await fetch(
      `${API_URL}/api/reviews?author=${encodeURIComponent(user.githubUsername)}`,
      { cache: 'no-store' }
    );

    if (!res.ok) throw new Error(`Backend responded with status: ${res.status}`);
    return NextResponse.json(await res.json());
  } catch (error: unknown) {
    console.error("Error fetching reviews from backend:", error);
    return NextResponse.json({ error: "Failed to fetch reviews" }, { status: 500 });
  }
}
