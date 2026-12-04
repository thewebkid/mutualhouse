/**
 * Vercel's `/api/(.*)` rewrite (see vercel.ts) lands every request on the one Function as
 * `/api/index?__mh_path=/api/<original path>`. This puts the original path back before Hono routes it.
 *
 * Everything else in the query string passes through untouched, including `key=` on the signed
 * `/api/local-r2` URLs: the storage key rides in the query, never the path, so decoding by the
 * rewrite cannot split it into extra path segments.
 *
 * Lives here, not in `api/index.js`, so the tests can drive the same code the Function runs.
 */
export function restoreRewrittenRequest(request) {
  const url = new URL(request.url);
  const rewrittenPath = url.searchParams.get('__mh_path');
  if (!rewrittenPath) return request;

  url.pathname = rewrittenPath.startsWith('/') ? rewrittenPath : `/${rewrittenPath}`;
  url.searchParams.delete('__mh_path');

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  return new Request(url.toString(), {
    method: request.method,
    headers: request.headers,
    body: hasBody ? request.body : undefined,
    duplex: hasBody ? 'half' : undefined,
  });
}
