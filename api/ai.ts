// Vercel function: POST /api/ai  { task: 'status' | 'plan' | 'brief', snapshot }
import { handleAi } from '../server/ai.js';

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > 30000) return Response.json({ error: 'Body too large' }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  // Vercel overwrites these headers with the caller's address, so they are safe to key the rate limit on.
  const client = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'unknown';
  const result = await handleAi(body, process.env, request.headers.get('x-vercel-oidc-token') ?? undefined, client);
  return Response.json(result.json, { status: result.status, headers: { 'cache-control': 'no-store', ...result.headers } });
}
