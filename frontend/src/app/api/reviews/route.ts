import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { backendFetch, unauthorized } from '@/lib/backend';

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) return unauthorized();

    const userRes = await backendFetch(`/api/users/${userId}`);
    if (!userRes) return unauthorized();
    if (userRes.status === 404) return NextResponse.json([]);
    if (!userRes.ok) throw new Error(`Backend responded with status: ${userRes.status}`);

    const user = await userRes.json();
    if (!user?.githubUsername) return NextResponse.json([]);

    const res = await backendFetch(`/api/reviews?author=${encodeURIComponent(user.githubUsername)}`);
    if (!res) return unauthorized();
    if (!res.ok) throw new Error(`Backend responded with status: ${res.status}`);
    return NextResponse.json(await res.json());
  } catch (error: unknown) {
    console.error("Error fetching reviews from backend:", error);
    return NextResponse.json({ error: "Failed to fetch reviews" }, { status: 500 });
  }
}
