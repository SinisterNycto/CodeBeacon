import { NextResponse } from 'next/server';
import { backendUrl, requireUserId, unauthorized } from '@/lib/sessionUser';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const userId = await requireUserId();
    if (!userId) return unauthorized();

    const body = await request.json();
    const res = await fetch(`${backendUrl()}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clerkId: userId,
        githubUsername: body.githubUsername,
        alertEmail: body.alertEmail,
      }),
    });

    if (!res.ok) throw new Error(`Backend responded with status: ${res.status}`);
    return NextResponse.json(await res.json());
  } catch (error: unknown) {
    console.error("Error saving user to backend:", error);
    return NextResponse.json({ error: "Failed to save user preferences" }, { status: 500 });
  }
}

export async function GET() {
  try {
    const userId = await requireUserId();
    if (!userId) return unauthorized();

    const res = await fetch(`${backendUrl()}/api/users/${userId}`, { cache: 'no-store' });

    if (!res.ok) {
      if (res.status === 404) return NextResponse.json(null, { status: 200 });
      throw new Error(`Backend responded with status: ${res.status}`);
    }

    return NextResponse.json(await res.json());
  } catch (error: unknown) {
    console.error("Error fetching user from backend:", error);
    return NextResponse.json({ error: "Failed to fetch user preferences" }, { status: 500 });
  }
}
