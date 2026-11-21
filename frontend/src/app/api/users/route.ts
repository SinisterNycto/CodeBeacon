import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { backendFetch, unauthorized } from '@/lib/backend';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const res = await backendFetch('/api/users', {
      method: 'POST',
      body: JSON.stringify({
        githubUsername: body.githubUsername,
        alertEmail: body.alertEmail,
      }),
    });
    if (!res) return unauthorized();
    if (!res.ok) throw new Error(`Backend responded with status: ${res.status}`);
    return NextResponse.json(await res.json());
  } catch (error: unknown) {
    console.error("Error saving user to backend:", error);
    return NextResponse.json({ error: "Failed to save user preferences" }, { status: 500 });
  }
}

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) return unauthorized();

    const res = await backendFetch(`/api/users/${userId}`);
    if (!res) return unauthorized();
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
