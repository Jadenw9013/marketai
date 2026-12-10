import type { NextRequest } from 'next/server';
import { GiError } from '../../../../../../src/domain/errors.js';
import { CONTENT_SECURITY_POLICY } from '../../../../../../src/reports/html.js';
import { readArtifact } from '../../../../../../src/service/assessments.js';
import { getSession } from '../../../../../../web/server/session';

/**
 * Serve a stored report artifact to a signed-in member of the owning
 * workspace. Paths are app-issued; HTML is served under the same no-script,
 * no-remote-resource policy the report was built for.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string; path: string[] }> }) {
  const { id, path } = await params;
  const session = await getSession();
  if (!session) return new Response('Sign in to view this file.', { status: 401 });
  if (!path.length || path.some((p) => p === '..' || p === '.' || p.includes('\\') || p.includes('\0'))) return new Response('Not found', { status: 404 });
  try {
    const art = await readArtifact(session.app, session.ctx, id, `${id}/${path.join('/')}`);
    const name = path[path.length - 1]!.replace(/[^A-Za-z0-9._-]/g, '_');
    const download = new URL(request.url).searchParams.get('download') === '1';
    const headers = new Headers({
      'content-type': art!.contentType.includes('html') ? 'text/html; charset=utf-8' : art!.contentType.includes('json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`,
    });
    if (art!.contentType.includes('html')) headers.set('content-security-policy', CONTENT_SECURITY_POLICY);
    return new Response(art!.content, { status: 200, headers });
  } catch (err) {
    if (err instanceof GiError && err.code === 'NOT_FOUND') return new Response('Not found', { status: 404 });
    throw err;
  }
}
