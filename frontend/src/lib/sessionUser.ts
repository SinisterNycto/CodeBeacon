import { auth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';

export function backendUrl() {
  return process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
}

export async function requireUserId() {
  const { userId } = await auth();
  if (!userId) return null;
  return userId;
}

export function unauthorized() {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
