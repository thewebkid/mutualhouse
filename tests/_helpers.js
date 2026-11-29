export const ORIGIN = 'http://localhost:5888';

/** A signed-in browser: cookie jar over `app.fetch`. */
export function createSessionClient(app) {
  let cookieHeader = '';
  async function req(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (cookieHeader && !headers.has('cookie')) headers.set('cookie', cookieHeader);
    let body = options.body;
    if (body && typeof body === 'object' && !(body instanceof Uint8Array)) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(body);
    }
    const res = await app.fetch(new Request(`${ORIGIN}${path}`, { method: options.method || 'GET', headers, body }));
    for (const sc of res.headers.getSetCookie?.() || []) {
      const pair = sc.split(';')[0];
      if (pair.startsWith('mh_session=')) cookieHeader = pair;
    }
    return res;
  }
  return { req };
}

export async function signIn(client, email, name) {
  const ml = await client.req('/api/auth/magic-link/request', { method: 'POST', body: { email, name } });
  const { devToken } = await ml.json();
  await client.req('/api/auth/magic-link/verify', { method: 'POST', body: { token: devToken } });
}

let rpc = 1;
/** One MCP request to an AI inhabitant's path-scoped endpoint. */
export async function mcpCall(app, inhabitantId, bearer, method, params = {}) {
  return app.fetch(
    new Request(`${ORIGIN}/mcp/inh/${inhabitantId}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': method,
        ...(params.name ? { 'mcp-name': params.name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: rpc++,
        method,
        params: {
          ...params,
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    })
  );
}

/** Calls an MCP tool and returns its `result` (`content`, `structuredContent`). */
export async function callTool(app, inhabitantId, bearer, name, args = {}) {
  const res = await mcpCall(app, inhabitantId, bearer, 'tools/call', { name, arguments: args });
  const json = await res.json();
  if (json.error) throw new Error(`${name}: ${json.error.message}`);
  // A tool that refuses reports it as a result flagged isError, not as a protocol error
  if (json.result?.isError) throw new Error(json.result.content?.[0]?.text || `${name} failed`);
  return json.result;
}
