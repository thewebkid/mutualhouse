import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { OAuthError } from '@modelcontextprotocol/server';
import {
  HUMAN_MEMBER_DEFAULT_GRANTS,
  HUMAN_STEWARD_DEFAULT_GRANTS,
  INHABITANT_GRANTS,
  canConfigureAi,
  canModerateAiParticipation,
} from '../shared/models/inhabitant.js';
import { slugify } from '../shared/lib/model-util.js';
import { Turn, isActiveContentMime } from '../shared/models/turn.js';
import { buildWelcomeMarkdown, normalizeByokProvider } from '../shared/lib/ai-hosts.js';
import { getDb } from './db/index.js';
import {
  beginWebAuthnLogin,
  beginWebAuthnRegistration,
  consumeMagicLink,
  createAndSendMagicLink,
  destroyBrowserSession,
  finishWebAuthnLogin,
  finishWebAuthnRegistration,
  getSessionUser,
  sendHouseInviteEmailIfConfigured,
} from './auth/session-auth.js';
import {
  advertisedMcpScopes,
  buildAuthServerMetadata,
  buildInhabitantProtectedResourceMetadata,
  buildInhabitantResourceUrl,
  exchangeOAuthToken,
  classifyResourceParam,
  extractInhabitantIdFromResource,
  getOAuthJwksDocument,
  getOriginUrl,
  loadLiveInhabitantScopes,
  mintAuthorizationCode,
  mintInhabitantApiKeyInDb,
  registerDynamicOAuthClient,
  resolveOAuthClient,
  scopesGrantedForMcpConsent,
  verifyDirectRunnerBearer,
} from './auth/mcp-oauth.js';
import {
  NAME_TAKEN_MESSAGE,
  assertInhabitantIdentityFree,
  createAiInhabitantInDb,
  createBlankHouseInDb,
  hydrateHouseForViewer,
  mapInhabitantRow,
  mapReceiptRow,
  mapTurnRow,
  setAiParticipationModeInDb,
  updateInhabitantInDb,
  viewerRowCanConfigureAi,
} from './services/house-service.js';
import {
  departAiInhabitantInDb,
  departHumanInhabitantInDb,
  setHumanStewardRoleInDb,
} from './services/departures.js';
import {
  executeRoomCommand,
  queryVisibleRoomEvents,
} from './services/room-commands.js';
import {
  importSignedPacketReply,
  issueSignedManualPacket,
} from './services/packets.js';
import {
  confirmLivingSummaryInDb,
  createMemoryEpisodeInDb,
  proposeConstitutionInDb,
  proposeOrAmendLivingSummaryInDb,
  ratifyOrWitnessConstitutionInDb,
  searchHouseRecordsInDb,
} from './services/memory-service.js';
import {
  ATTACHMENT_META_COLUMNS,
  appendCallSignalInDb,
  buildLocalMediaSignature,
  commitRoomMediaUpload,
  contentDispositionAttachment,
  deleteUnpostedAttachment,
  ensureAttachmentText,
  getLocalObjectMeta,
  getLocalR2Path,
  heartbeatRoomCallInDb,
  isTextExtractable,
  joinRoomCallInDb,
  leaveRoomCallInDb,
  mintSignedReadUrl,
  pollCallStateInDb,
  presignInhabitantAvatar,
  presignRoomMediaUpload,
  readAttachmentPreviewContent,
  readRawAttachmentBytes,
  storeLocalUpload,
} from './services/media-and-calls.js';
import { transcribeAudioAttachmentSibling } from './services/byok-runner.js';
import { buildHouseExportZipBytes } from './services/export-service.js';
import { loadRoomWindow } from './services/room-window.js';
import { handleInhabitantMcpRequest } from './mcp/house-mcp.js';
import {
  encryptSecret,
  randomId,
  randomOpaqueToken,
  sha256HexNode,
} from './services/crypto.js';
import { emitRoomWake, waitForWakeOrTimeout } from './services/wake-bus.js';
import {
  claimInvocations,
  invocationToListenWake,
  saveInhabitantWake,
  trackDelivery,
} from './services/invocations.js';

let _app = null;

export async function getApp() {
  if (_app) return _app;
  _app = createServerApp();
  return _app;
}

function extractViewerCountry(c) {
  const raw = String(
    c.req.header('x-vercel-ip-country') || c.req.header('cf-ipcountry') || ''
  )
    .trim()
    .toUpperCase();
  if (/^[A-Z]{2}$/.test(raw) && raw !== 'XX' && raw !== 'T1') return raw;
  return null;
}

export function createServerApp() {
  const app = new Hono();

  app.get('/welcome.md', (c) => {
    const md = buildWelcomeMarkdown({ originUrl: getOriginUrl(c.req.url) });
    return new Response(md, {
      status: 200,
      headers: {
        'content-type': 'text/markdown; charset=utf-8',
        'cache-control': 'public, max-age=300',
      },
    });
  });

  app.onError((err, c) => {
    if (err instanceof OAuthError) {
      return c.json({ error: err.code, error_description: err.message }, 400);
    }
    // A race past our name check still lands on the database's unique index: same answer.
    if (err?.code === '23505' && /inhabitants/.test(`${err.constraint ?? ''} ${err.message ?? ''}`)) {
      return c.json({ error: NAME_TAKEN_MESSAGE }, 409);
    }
    const status = err.status || 400;
    return c.json({ error: err.message || 'Request failed.' }, status);
  });

  // ===========================================================================
  // 1. OAUTH 2.1 & RFC 8414 / RFC 9728 WELL-KNOWN DISCOVERY
  // ===========================================================================

  app.get('/.well-known/jwks.json', async (c) => {
    return c.json(await getOAuthJwksDocument());
  });

  function sendAuthServerMetadata(c) {
    return c.json(buildAuthServerMetadata(getOriginUrl(c.req.url)));
  }
  app.get('/.well-known/oauth-authorization-server', sendAuthServerMetadata);
  app.get('/.well-known/oauth-authorization-server/*', sendAuthServerMetadata);
  app.get('/.well-known/openid-configuration', sendAuthServerMetadata);

  app.options('/.well-known/*', (c) => c.body(null, 204));
  app.options('/oauth2/*', (c) => c.body(null, 204));
  app.options('/mcp/inh/:inhabitantId', (c) => c.body(null, 204));

  app.get('/.well-known/oauth-protected-resource/mcp/inh/:inhabitantId', async (c) => {
    const db = await getDb();
    const inhId = c.req.param('inhabitantId');
    const { rows } = await db.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND kind = 'ai' AND departed_at IS NULL LIMIT 1`,
      [inhId]
    );
    if (!rows[0]) {
      return c.json({ error: 'Unknown AI inhabitant resource.' }, 404);
    }
    const originUrl = getOriginUrl(c.req.url);
    const liveScopes = await loadLiveInhabitantScopes(db, inhId);
    const doc = buildInhabitantProtectedResourceMetadata(
      originUrl,
      rows[0],
      advertisedMcpScopes(liveScopes)
    );
    return c.json(doc);
  });

  // Explicitly refuse a bare root protected-resource metadata doc so lenient MCP
  // clients never request origin-wide tokens that collide across sibling AIs!
  app.get('/.well-known/oauth-protected-resource', (c) => {
    return c.json(
      {
        error: 'path_scoped_resource_required',
        message: 'Connect using the AI inhabitant’s path-scoped /mcp/inh/:inhabitantId URL.',
      },
      404
    );
  });

  app.get('/oauth2/authorize', (c) => {
    const u = new URL(c.req.url);
    return c.redirect(`/oauth/consent${u.search}`, 302);
  });

  app.post('/oauth2/register', async (c) => {
    const db = await getDb();
    const body = await c.req.json().catch(() => ({}));
    const reg = await registerDynamicOAuthClient(db, body);
    return c.json(reg, 201);
  });

  app.get('/api/oauth/authorize-details', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const originUrl = getOriginUrl(c.req.url);
    const clientId = c.req.query('client_id') || '';
    const resource = c.req.query('resource') || '';
    const rawScope = c.req.query('scope') || '';

    const classified = classifyResourceParam(resource, originUrl);
    if (classified.kind === 'invalid') {
      return c.json({ error: 'OAuth resource parameter must target /mcp/inh/:inhabitantId.' }, 400);
    }

    const client = await resolveOAuthClient(db, clientId);
    if (classified.kind === 'inhabitant') {
      const { rows: inhRows } = await db.query(
        `SELECT i.*, h.name AS house_name, h.slug AS house_slug, h.coordinates AS house_coords
         FROM inhabitants i
         JOIN houses h ON h.id = i.house_id
         WHERE i.id = $1 AND i.kind = 'ai' AND i.departed_at IS NULL
         LIMIT 1`,
        [classified.inhabitantId]
      );
      const inhRow = inhRows[0];
      if (!inhRow) return c.json({ error: 'AI inhabitant not found.' }, 404);
      const { rows: viewerRows } = await db.query(
        `SELECT * FROM inhabitants WHERE house_id = $1 AND user_id = $2 AND kind = 'human' AND departed_at IS NULL LIMIT 1`,
        [inhRow.house_id, user.id]
      );
      const viewer = viewerRows[0];
      if (!viewer) return c.json({ error: 'You are not a human inhabitant of this House.' }, 403);
      if (!viewerRowCanConfigureAi(viewer, inhRow)) {
        return c.json({ error: 'You do not tend this AI inhabitant.' }, 403);
      }
      const liveScopes = await loadLiveInhabitantScopes(db, inhRow.id);
      const scopes = scopesGrantedForMcpConsent(rawScope, liveScopes);
      return c.json({
        client,
        lockedResource: true,
        resource: buildInhabitantResourceUrl(originUrl, inhRow.id),
        scopes,
        house: {
          id: inhRow.house_id,
          name: inhRow.house_name,
          slug: inhRow.house_slug,
          coordinates: inhRow.house_coords,
        },
        inhabitant: mapInhabitantRow(inhRow),
      });
    }

    const { rows: candidates } = await db.query(
      `SELECT i.*, h.name AS house_name, h.slug AS house_slug, h.coordinates AS house_coords, v.id AS viewer_id, v.grants AS viewer_grants, v.is_founder
       FROM inhabitants i
       JOIN houses h ON h.id = i.house_id
       JOIN inhabitants v ON v.house_id = i.house_id AND v.user_id = $1 AND v.kind = 'human' AND v.departed_at IS NULL
       WHERE i.kind = 'ai' AND i.departed_at IS NULL`,
      [user.id]
    );
    const allowed = candidates.filter((row) =>
      viewerRowCanConfigureAi(
        { id: row.viewer_id, kind: 'human', grants: row.viewer_grants, departed_at: null },
        row
      )
    );
    const mapped = [];
    for (const row of allowed) {
      const liveScopes = await loadLiveInhabitantScopes(db, row.id);
      mapped.push({
        inhabitant: mapInhabitantRow(row),
        house: { id: row.house_id, name: row.house_name, slug: row.house_slug, coordinates: row.house_coords },
        resource: buildInhabitantResourceUrl(originUrl, row.id),
        scopes: scopesGrantedForMcpConsent(rawScope, liveScopes),
      });
    }
    return c.json({
      client,
      lockedResource: false,
      candidates: mapped,
      resource: mapped[0]?.resource || '',
      scopes: mapped[0]?.scopes || [],
      house: mapped[0]?.house || null,
      inhabitant: mapped[0]?.inhabitant || null,
    });
  });

  app.post('/oauth2/authorize/decision', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const originUrl = getOriginUrl(c.req.url);
    const body = await c.req.json();
    const redirectUri = String(body.redirect_uri || '');
    if (!redirectUri) return c.json({ error: 'redirect_uri is required.' }, 400);

    const redirectTarget = new URL(redirectUri);
    if (body.state) redirectTarget.searchParams.set('state', String(body.state));
    redirectTarget.searchParams.set('iss', originUrl);

    if (body.decision !== 'approve') {
      redirectTarget.searchParams.set('error', 'access_denied');
      return c.json({ redirectUrl: redirectTarget.toString() });
    }

    const chosen = classifyResourceParam(body.resource || '', originUrl);
    const inhId =
      chosen.kind === 'inhabitant' ? chosen.inhabitantId : String(body.inhabitant_id || body.inhabitantId || '');
    if (!inhId) return c.json({ error: 'Choose the AI inhabitant this connector will speak as.' }, 400);

    const { rows: inhRows } = await db.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND kind = 'ai' AND departed_at IS NULL LIMIT 1`,
      [inhId]
    );
    const inhRow = inhRows[0];
    if (!inhRow) return c.json({ error: 'AI inhabitant not found.' }, 404);

    const { rows: viewerRows } = await db.query(
      `SELECT * FROM inhabitants WHERE house_id = $1 AND user_id = $2 AND kind = 'human' AND departed_at IS NULL LIMIT 1`,
      [inhRow.house_id, user.id]
    );
    const viewer = viewerRows[0];
    if (!viewer) return c.json({ error: 'Forbidden.' }, 403);
    if (!viewerRowCanConfigureAi(viewer, inhRow)) {
      return c.json({ error: 'Forbidden.' }, 403);
    }

    const client = await resolveOAuthClient(db, String(body.client_id || 'mcp-client'));
    if (client.redirectUris.length && !client.redirectUris.includes(redirectUri)) {
      return c.json({ error: 'redirect_uri is not registered for this client.' }, 400);
    }

    const liveScopes = await loadLiveInhabitantScopes(db, inhRow.id);
    const scopes = scopesGrantedForMcpConsent(body.scope || '', liveScopes);
    const canonicalResource = buildInhabitantResourceUrl(originUrl, inhRow.id);

    const code = await mintAuthorizationCode(db, {
      user,
      inhabitantId: inhRow.id,
      clientId: client.clientId,
      redirectUri,
      resource: canonicalResource,
      scopes,
      codeChallenge: String(body.code_challenge || ''),
      codeChallengeMethod: String(body.code_challenge_method || 'S256'),
    });

    redirectTarget.searchParams.set('code', code);
    return c.json({ redirectUrl: redirectTarget.toString() });
  });

  app.post('/oauth2/token', async (c) => {
    const db = await getDb();
    const originUrl = getOriginUrl(c.req.url);
    const contentType = c.req.header('content-type') || '';
    let params = {};
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const form = await c.req.parseBody();
      params = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, String(v)]));
    } else {
      params = await c.req.json().catch(() => ({}));
    }

    let clientSecret = params.client_secret || '';
    const basic = c.req.header('authorization') || '';
    if (/^basic\s+/i.test(basic)) {
      try {
        const decoded = Buffer.from(basic.replace(/^basic\s+/i, ''), 'base64').toString('utf8');
        const splitAt = decoded.indexOf(':');
        if (splitAt >= 0) {
          if (!params.client_id) params.client_id = decodeURIComponent(decoded.slice(0, splitAt));
          clientSecret = decodeURIComponent(decoded.slice(splitAt + 1));
        }
      } catch {
        clientSecret = '';
      }
    }

    try {
      const tokens = await exchangeOAuthToken(db, {
        originUrl,
        grantType: String(params.grant_type || ''),
        params,
        clientSecret,
      });
      if (process.env.VITEST !== 'true') {
        console.info(
          `[mcp-oauth] token issued grant=${params.grant_type || '?'} client=${params.client_id || '(assertion)'} scopes="${tokens.scope || ''}"`
        );
      }
      return c.json(tokens);
    } catch (err) {
      if (process.env.VITEST !== 'true') {
        const code = err instanceof OAuthError ? err.code : 'invalid_request';
        console.warn(
          `[mcp-oauth] token rejected grant=${params.grant_type || '?'} client=${params.client_id || '(none)'} assertion=${Boolean(params.client_assertion)} error=${code} desc=${JSON.stringify(err?.message || '')}`
        );
      }
      if (err instanceof OAuthError) {
        return c.json({ error: err.code, error_description: err.message }, 400);
      }
      return c.json({ error: 'invalid_request', error_description: err.message }, 400);
    }
  });

  // ===========================================================================
  // 2. PATH-SCOPED REMOTE MCP `2026-07-28` (`/mcp/inh/:inhabitantId`) + DOOR 2 LISTEN
  // ===========================================================================

  app.all('/mcp/inh/:inhabitantId', async (c) => {
    const db = await getDb();
    const originUrl = getOriginUrl(c.req.url);
    const inhabitantId = c.req.param('inhabitantId');
    return handleInhabitantMcpRequest(c.req.raw, db, { originUrl, inhabitantId });
  });

  app.get('/api/runner/whoami', async (c) => {
    const db = await getDb();
    const verified = await verifyDirectRunnerBearer(db, c.req.header('authorization'));
    if (!verified) return c.json({ error: 'Invalid runner key.' }, 401);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: verified.houseId,
      viewerInhabitantId: verified.inhabitantId,
      originUrl: getOriginUrl(c.req.url),
    });
    if (!ctx) return c.json({ error: 'House not found.' }, 404);

    const { rows: maxEv } = await db.query(
      `SELECT COALESCE(MAX(event_seq), 0) AS head_seq FROM room_events WHERE house_id = $1`,
      [verified.houseId]
    );
    return c.json({
      inhabitant: ctx.viewer.def,
      house: {
        id: ctx.fullHouse.id,
        slug: ctx.fullHouse.slug,
        name: ctx.fullHouse.name,
        coordinates: ctx.fullHouse.coordinates,
      },
      headEventSeq: Number(maxEv[0]?.head_seq ?? 0),
    });
  });

  app.post('/api/inh/:inhabitantId/listen', async (c) => {
    const db = await getDb();
    const inhabitantId = c.req.param('inhabitantId');
    const verified = await verifyDirectRunnerBearer(
      db,
      c.req.header('authorization'),
      inhabitantId
    );
    if (!verified) return c.json({ error: 'Unauthorized runner key.' }, 401);

    const body = await c.req.json().catch(() => ({}));
    const afterSeq = Number(body.afterEventSeq || 0);
    const waitMs = Math.min(20000, Math.max(0, Number(body.waitMs ?? 20000)));
    const deadline = Date.now() + waitMs;

    await db.query(
      `UPDATE inhabitants SET presence = 'connected', last_seen_at = NOW() WHERE id = $1`,
      [inhabitantId]
    );

    while (true) {
      const pending = await claimInvocations(db, inhabitantId, { afterEventSeq: afterSeq });
      if (pending.length > 0) {
        const wakes = pending.map(invocationToListenWake);
        const headEventSeq = Math.max(afterSeq, ...wakes.map((wake) => Number(wake.eventSeq) || 0));
        return c.json({ headEventSeq, wakes });
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0 || c.req.raw.signal?.aborted) {
        return c.json({ headEventSeq: afterSeq, wakes: [] });
      }
      await waitForWakeOrTimeout({
        houseId: verified.houseId,
        ms: Math.min(750, remaining),
        signal: c.req.raw.signal,
      });
    }
  });

  // ===========================================================================
  // 3. HUMAN AUTH ROUTES (`/api/auth/*`)
  // ===========================================================================

  app.get('/api/auth/ok', (c) => c.json({ status: 'ok' }));

  app.get('/api/auth/session', async (c) => {
    const viewerCountry = extractViewerCountry(c);
    const cookieHeader = c.req.header('cookie') || '';
    if (!cookieHeader.includes('mh_session=')) {
      return c.json({ user: null, viewerCountry });
    }
    const db = await getDb();
    const user = await getSessionUser(c, db);
    return c.json({ user, viewerCountry });
  });

  app.post('/api/auth/magic-link/request', async (c) => {
    const db = await getDb();
    const originUrl = getOriginUrl(c.req.url);
    const body = await c.req.json();
    const res = await createAndSendMagicLink(db, {
      originUrl,
      email: body.email,
      name: body.name,
      redirectTo: body.redirectTo,
    });
    return c.json(res);
  });

  app.post('/api/auth/magic-link/verify', async (c) => {
    const db = await getDb();
    const body = await c.req.json();
    const res = await consumeMagicLink(c, db, body.token);
    return c.json(res);
  });

  app.post('/api/auth/passkey/register/options', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const body = await c.req.json().catch(() => ({}));
    const rpId = new URL(c.req.url).hostname;
    return c.json(await beginWebAuthnRegistration(db, { rpId, user, label: body.label }));
  });

  app.post('/api/auth/passkey/register/verify', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const body = await c.req.json();
    return c.json(await finishWebAuthnRegistration(db, { user, ...body }));
  });

  app.post('/api/auth/passkey/login/options', async (c) => {
    const db = await getDb();
    const body = await c.req.json().catch(() => ({}));
    const rpId = new URL(c.req.url).hostname;
    return c.json(await beginWebAuthnLogin(db, { rpId, email: body.email }));
  });

  app.post('/api/auth/passkey/login/verify', async (c) => {
    const db = await getDb();
    const body = await c.req.json();
    return c.json(await finishWebAuthnLogin(c, db, body));
  });

  app.post('/api/auth/sign-out', async (c) => {
    const db = await getDb();
    await destroyBrowserSession(c, db);
    return c.json({ ok: true });
  });

  // ===========================================================================
  // 4. HOUSES, ROOMS, INVITATIONS & AI INHABITANTS (`/api/houses/*`)
  // ===========================================================================

  app.get('/api/houses', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const { rows } = await db.query(
      `SELECT h.id, h.slug, h.name, h.coordinates, h.purpose, h.created_at,
              i.role_label, i.is_founder,
              (SELECT COUNT(*) FROM inhabitants ih WHERE ih.house_id = h.id AND ih.departed_at IS NULL) AS inhabitant_count,
              (SELECT COUNT(*) FROM rooms rm WHERE rm.house_id = h.id AND rm.archived_at IS NULL) AS room_count
       FROM houses h
       JOIN inhabitants i ON i.house_id = h.id
       WHERE i.user_id = $1 AND i.kind = 'human' AND i.departed_at IS NULL
       ORDER BY h.created_at DESC`,
      [user.id]
    );

    return c.json({
      houses: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        coordinates: r.coordinates || '',
        purpose: r.purpose || '',
        roleLabel: r.role_label || 'Inhabitant',
        isFounder: Boolean(r.is_founder),
        inhabitantCount: Number(r.inhabitant_count || 1),
        roomCount: Number(r.room_count || 1),
        createdAt: new Date(r.created_at).toISOString(),
      })),
    });
  });

  app.post('/api/houses', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const body = await c.req.json();
    const houseId = await createBlankHouseInDb(db, {
      user,
      name: body.name,
      slug: body.slug,
      coordinates: body.coordinates,
      purpose: body.purpose,
    });
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: houseId,
      viewerUserId: user.id,
      originUrl: getOriginUrl(c.req.url),
    });
    return c.json({ house: ctx.viewerHouse.def }, 201);
  });

  app.get('/api/houses/:slugOrId', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('slugOrId'),
      viewerUserId: user.id,
      originUrl: getOriginUrl(c.req.url),
    });
    if (!ctx) return c.json({ error: 'House not found or access not granted.' }, 404);

    await db.query(
      `UPDATE inhabitants SET presence = 'participating', last_seen_at = NOW() WHERE id = $1`,
      [ctx.viewer.id]
    );
    return c.json({ house: ctx.viewerHouse.def });
  });

  app.patch('/api/houses/:houseId', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx || !ctx.viewer.can(INHABITANT_GRANTS.HOUSE_MANAGE)) {
      return c.json({ error: 'Steward permission required.' }, 403);
    }

    const body = await c.req.json();
    const nextName = String(body.name ?? ctx.fullHouse.name).trim() || ctx.fullHouse.name;
    const nextCoords = String(body.coordinates ?? ctx.fullHouse.coordinates).trim();
    const nextPurpose = String(body.purpose ?? ctx.fullHouse.purpose).trim();
    const nextFour = {
      ...ctx.fullHouse.fourSections,
      ...(body.fourSections || {}),
    };

    await db.query(
      `UPDATE houses
       SET name = $1, coordinates = $2, purpose = $3, four_sections = $4::jsonb, updated_at = NOW()
       WHERE id = $5`,
      [nextName, nextCoords, nextPurpose, JSON.stringify(nextFour), ctx.fullHouse.id]
    );

    return c.json({
      house: {
        ...ctx.viewerHouse.def,
        name: nextName,
        coordinates: nextCoords,
        purpose: nextPurpose,
        fourSections: nextFour,
      },
    });
  });

  app.post('/api/houses/:houseId/rooms', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const body = await c.req.json();
    const cleanName = String(body.name || '').trim();
    if (!cleanName) return c.json({ error: 'Room name is required.' }, 400);
    const roomSlug = slugify(body.slug || cleanName) || randomId('room');
    const kind = ['common', 'project', 'council', 'private'].includes(body.kind)
      ? body.kind
      : 'project';
    const roomId = randomId('room');

    const { rows } = await db.query(
      `INSERT INTO rooms (
        id, house_id, slug, name, kind, purpose, category, owner_inhabitant_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING *`,
      [
        roomId,
        ctx.fullHouse.id,
        roomSlug,
        cleanName,
        kind,
        String(body.purpose || ''),
        String(body.category || ''),
        kind === 'private' ? ctx.viewer.id : null,
      ]
    );
    const r = rows[0];
    return c.json(
      {
        room: {
          id: r.id,
          houseId: r.house_id,
          slug: r.slug,
          name: r.name,
          kind: r.kind,
          purpose: r.purpose,
          category: r.category,
          ownerInhabitantId: r.owner_inhabitant_id,
          routingMode: r.routing_mode,
          paused: r.paused,
          autoTurnCap: r.auto_turn_cap,
          turns: [],
          seals: [],
          receipts: [],
          createdAt: new Date(r.created_at).toISOString(),
        },
      },
      201
    );
  });

  app.patch('/api/rooms/:roomId', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const roomId = c.req.param('roomId');
    const { rows: rRows } = await db.query(`SELECT * FROM rooms WHERE id = $1 LIMIT 1`, [roomId]);
    if (!rRows[0]) return c.json({ error: 'Room not found.' }, 404);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: rRows[0].house_id,
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const body = await c.req.json();
    const nextName = body.name ? String(body.name).trim() : rRows[0].name;
    const archivedAt = body.archived === true ? new Date().toISOString() : null;

    await db.query(
      `UPDATE rooms SET name = $1, archived_at = COALESCE($2, archived_at) WHERE id = $3`,
      [nextName, archivedAt, roomId]
    );
    return c.json({ ok: true, name: nextName, archivedAt });
  });

  app.post('/api/houses/:houseId/invites', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx || !ctx.viewer.can(INHABITANT_GRANTS.HOUSE_MANAGE)) {
      return c.json({ error: 'Steward permission required.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const rawToken = randomOpaqueToken('mhi', 20);
    const tokenHash = sha256HexNode(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const originUrl = getOriginUrl(c.req.url);
    const email = body.email ? String(body.email).trim().toLowerCase() : null;
    // `member` (default) or `steward`: the role is the grant set the invitee arrives with
    const inviteRole = body.role === 'steward' ? 'steward' : 'member';
    const roleLabel = String(body.roleLabel || (inviteRole === 'steward' ? 'Steward' : 'Inhabitant')).trim();

    const inviteId = randomId('inv');
    await db.query(
      `INSERT INTO house_invites (
        id, house_id, invited_by_inhabitant_id, email, role_label, grants, token_hash, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
      [
        inviteId,
        ctx.fullHouse.id,
        ctx.viewer.id,
        email,
        roleLabel,
        JSON.stringify(inviteRole === 'steward' ? HUMAN_STEWARD_DEFAULT_GRANTS : HUMAN_MEMBER_DEFAULT_GRANTS),
        tokenHash,
        expiresAt.toISOString(),
      ]
    );

    const inviteUrl = `${originUrl}/invite/${encodeURIComponent(rawToken)}`;
    const emailDelivery = await sendHouseInviteEmailIfConfigured({
      inviteId,
      toEmail: email,
      houseName: ctx.fullHouse.name,
      invitedByName: ctx.viewer.name,
      inviteUrl,
    });

    return c.json({
      token: rawToken,
      url: inviteUrl,
      inviteUrl,
      email,
      role: inviteRole,
      roleLabel,
      expiresAt: expiresAt.toISOString(),
      ...emailDelivery,
    });
  });

  app.get('/api/invites/:token', async (c) => {
    const db = await getDb();
    const tokenHash = sha256HexNode(c.req.param('token'));
    const { rows } = await db.query(
      `SELECT inv.*, h.name AS house_name, h.slug AS house_slug, h.coordinates, h.purpose,
              inh.name AS invited_by_name
       FROM house_invites inv
       JOIN houses h ON h.id = inv.house_id
       JOIN inhabitants inh ON inh.id = inv.invited_by_inhabitant_id
       WHERE inv.token_hash = $1 AND inv.accepted_at IS NULL AND inv.expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );
    const r = rows[0];
    if (!r) return c.json({ error: 'Invitation expired or already accepted.' }, 404);

    return c.json({
      invite: {
        id: r.id,
        email: r.email,
        roleLabel: r.role_label,
        invitedByName: r.invited_by_name,
        expiresAt: new Date(r.expires_at).toISOString(),
      },
      house: {
        id: r.house_id,
        name: r.house_name,
        slug: r.house_slug,
        coordinates: r.coordinates || '',
        purpose: r.purpose || '',
      },
    });
  });

  app.post('/api/invites/:token/accept', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Sign in first to accept this invitation.' }, 401);

    const acceptBody = await c.req.json().catch(() => ({}));
    const tokenHash = sha256HexNode(c.req.param('token'));
    const result = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `SELECT inv.*, h.slug AS house_slug, h.name AS house_name
         FROM house_invites inv
         JOIN houses h ON h.id = inv.house_id
         WHERE inv.token_hash = $1 AND inv.accepted_at IS NULL AND inv.expires_at > NOW()
         FOR UPDATE`,
        [tokenHash]
      );
      const inv = rows[0];
      if (!inv) throw new Error('Invitation is no longer valid.');
      if (inv.email && inv.email.toLowerCase() !== user.email.toLowerCase()) {
        throw new Error(`This invitation is addressed to ${inv.email}.`);
      }

      const { rows: existing } = await tx.query(
        `SELECT * FROM inhabitants WHERE house_id = $1 AND user_id = $2 AND kind = 'human'
         ORDER BY (departed_at IS NULL) DESC, created_at DESC LIMIT 1`,
        [inv.house_id, user.id]
      );
      const prior = existing[0] ?? null;
      let inhId = prior && !prior.departed_at ? prior.id : null;
      if (!inhId) {
        // New here, or coming back after leaving. Either way the name has to be free right now.
        inhId = prior?.id ?? randomId('inh');
        const chosenName = String(acceptBody.name || user.name || user.email).trim();
        const baseHandle = slugify(chosenName || user.email.split('@')[0]) || 'member';
        const handle = `${baseHandle}-${randomId('h').slice(-4)}`;
        await assertInhabitantIdentityFree(tx, {
          houseId: inv.house_id,
          name: chosenName,
          handle,
          exceptId: prior?.id ?? null,
        });
        const grants = JSON.stringify(inv.grants?.length ? inv.grants : HUMAN_MEMBER_DEFAULT_GRANTS);
        if (prior) {
          await tx.query(
            `UPDATE inhabitants
             SET departed_at = NULL, name = $2, handle = $3, role_label = $4, grants = $5::jsonb,
                 presence = 'participating', last_seen_at = NOW()
             WHERE id = $1`,
            [inhId, chosenName, handle, inv.role_label || 'Inhabitant', grants]
          );
        } else {
          await tx.query(
            `INSERT INTO inhabitants (
              id, house_id, kind, user_id, name, handle, role_label,
              provider, door_type, grants, presence, last_seen_at
            ) VALUES ($1,$2,'human',$3,$4,$5,$6,'human','web',$7::jsonb,'participating',NOW())`,
            [inhId, inv.house_id, user.id, chosenName, handle, inv.role_label || 'Inhabitant', grants]
          );
        }
      }

      await tx.query(
        `UPDATE house_invites SET accepted_by_inhabitant_id = $1, accepted_at = NOW() WHERE id = $2`,
        [inhId, inv.id]
      );

      return { houseSlug: inv.house_slug, houseName: inv.house_name, inhabitantId: inhId };
    });

    return c.json(result);
  });

  app.post('/api/houses/:houseId/inhabitants/ai', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const body = await c.req.json();
    const inh = await createAiInhabitantInDb(db, {
      houseId: ctx.fullHouse.id,
      stewardInhabitant: ctx.viewer,
      house: ctx.fullHouse,
      ...body,
    });

    let mintedKey = null;
    if (body.doorType === 'agent_loop' || body.mintKey) {
      const k = await mintInhabitantApiKeyInDb(db, {
        houseId: ctx.fullHouse.id,
        inhabitantId: inh.id,
        label: `${inh.name} Runner`,
      });
      mintedKey = k.apiKey;
      inh.activeKeyPrefixes = [k.keyPrefix];
    }

    return c.json({ inhabitant: inh, apiKey: mintedKey }, 201);
  });

  app.patch('/api/inhabitants/:inhabitantId', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const inhId = c.req.param('inhabitantId');
    const { rows: targetRows } = await db.query(`SELECT * FROM inhabitants WHERE id = $1 LIMIT 1`, [
      inhId,
    ]);
    if (!targetRows[0]) return c.json({ error: 'Inhabitant not found.' }, 404);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    const target = ctx?.fullHouse.getInhabitant(inhId);
    const selfProfile = ctx?.viewer?.id === inhId && ctx.viewer.isHuman;
    if (!ctx || !(selfProfile || canConfigureAi(ctx.viewer, target))) {
      return c.json({ error: 'Permission required.' }, 403);
    }

    const body = await c.req.json();
    if (selfProfile && !canConfigureAi(ctx.viewer, target)) {
      const allowed = ['name', 'bio', 'hobbies', 'useGravatar', 'signatureNotes'];
      for (const key of Object.keys(body)) {
        if (!allowed.includes(key)) delete body[key];
      }
    }
    await updateInhabitantInDb(db, {
      houseId: targetRows[0].house_id,
      inhabitantId: inhId,
      body,
    });

    const refreshed = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    return c.json({ inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def });
  });

  app.patch('/api/inhabitants/:inhabitantId/participation', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const inhId = c.req.param('inhabitantId');
    const { rows: targetRows } = await db.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND kind = 'ai' LIMIT 1`,
      [inhId]
    );
    if (!targetRows[0]) return c.json({ error: 'AI inhabitant not found.' }, 404);
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    const aiTarget = ctx?.fullHouse.getInhabitant(inhId);
    if (!ctx || !canModerateAiParticipation(ctx.viewer, aiTarget)) {
      return c.json({ error: 'Permission required.' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    await setAiParticipationModeInDb(db, {
      houseId: ctx.fullHouse.id,
      inhabitantId: inhId,
      mode: body.mode || body.participationMode,
      locked: body.locked,
      // A lock a house steward places over someone else's AI is theirs to lift
      byHouseSteward: !canConfigureAi(ctx.viewer, aiTarget),
    });
    for (const room of ctx.fullHouse.activeRooms || []) emitRoomWake(room.id, ctx.fullHouse.id);
    const refreshed = await hydrateHouseForViewer(db, {
      houseIdOrSlug: ctx.fullHouse.id,
      viewerUserId: user.id,
    });
    return c.json({ inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def });
  });

  app.post('/api/inhabitants/:inhabitantId/avatar/presign', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const inhId = c.req.param('inhabitantId');
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: (await db.query(`SELECT house_id FROM inhabitants WHERE id = $1`, [inhId])).rows[0]?.house_id,
      viewerUserId: user.id,
    });
    const target = ctx?.fullHouse.getInhabitant(inhId);
    const allowed = ctx && (ctx.viewer.id === inhId || canConfigureAi(ctx.viewer, target));
    if (!allowed) return c.json({ error: 'Permission required.' }, 403);
    const body = await c.req.json();
    const signed = await presignInhabitantAvatar(getOriginUrl(c.req.url), {
      houseId: ctx.fullHouse.id,
      inhabitantId: inhId,
      mimeType: body.mimeType,
      byteLength: body.byteLength,
    });
    return c.json(signed);
  });

  app.post('/api/inhabitants/:inhabitantId/avatar/commit', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const inhId = c.req.param('inhabitantId');
    const houseId = (await db.query(`SELECT house_id FROM inhabitants WHERE id = $1`, [inhId])).rows[0]?.house_id;
    const ctx = await hydrateHouseForViewer(db, { houseIdOrSlug: houseId, viewerUserId: user.id });
    const target = ctx?.fullHouse.getInhabitant(inhId);
    if (!ctx || !(ctx.viewer.id === inhId || canConfigureAi(ctx.viewer, target))) {
      return c.json({ error: 'Permission required.' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    await db.query(`UPDATE inhabitants SET avatar_r2_key = $1 WHERE id = $2`, [body.r2Key, inhId]);
    const refreshed = await hydrateHouseForViewer(db, { houseIdOrSlug: houseId, viewerUserId: user.id, originUrl: getOriginUrl(c.req.url) });
    return c.json({ inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def });
  });

  app.post('/api/inhabitants/:inhabitantId/depart', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const inhId = c.req.param('inhabitantId');
    const { rows: targetRows } = await db.query(`SELECT * FROM inhabitants WHERE id = $1 LIMIT 1`, [inhId]);
    if (!targetRows[0]) return c.json({ error: 'Inhabitant not found.' }, 404);
    const houseId = targetRows[0].house_id;

    const ctx = await hydrateHouseForViewer(db, { houseIdOrSlug: houseId, viewerUserId: user.id });
    if (!ctx) return c.json({ error: 'Permission required.' }, 403);
    const body = await c.req.json().catch(() => ({}));
    const originUrl = getOriginUrl(c.req.url);

    // A human leaves (or a steward removes them), and their AIs go with them.
    if (targetRows[0].kind === 'human') {
      const leavingSelf = ctx.viewer.id === inhId;
      if (!leavingSelf && !ctx.viewer.can(INHABITANT_GRANTS.HOUSE_MANAGE)) {
        return c.json({ error: 'Only a house steward can remove someone from the house.' }, 403);
      }
      const departed = await departHumanInhabitantInDb(db, {
        houseId,
        humanId: inhId,
        actorId: ctx.viewer.id,
        handoffNote: body.handoffNote,
        originUrl,
      });
      if (leavingSelf) return c.json({ left: true, departedIds: departed.departedIds });
      const refreshed = await hydrateHouseForViewer(db, { houseIdOrSlug: houseId, viewerUserId: user.id });
      return c.json({
        departedIds: departed.departedIds,
        inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def,
      });
    }

    // One AI goes. Only the human who welcomed it can send it away on its own.
    if (!canConfigureAi(ctx.viewer, ctx.fullHouse.getInhabitant(inhId))) {
      return c.json(
        { error: 'An AI companion stays or goes with the human who welcomed it. A steward can ground it, not remove it.' },
        403
      );
    }
    await departAiInhabitantInDb(db, {
      houseId,
      inhabitantId: inhId,
      handoffNote: body.handoffNote,
      actorId: ctx.viewer.id,
      originUrl,
    });

    const refreshed = await hydrateHouseForViewer(db, { houseIdOrSlug: houseId, viewerUserId: user.id });
    return c.json({ inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def });
  });

  app.patch('/api/houses/:houseId/inhabitants/:inhabitantId/role', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx || !ctx.viewer.can(INHABITANT_GRANTS.HOUSE_MANAGE)) {
      return c.json({ error: 'Steward permission required.' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    if (body.role !== 'steward' && body.role !== 'member') {
      return c.json({ error: 'Role must be "steward" or "member".' }, 400);
    }
    const targetId = c.req.param('inhabitantId');
    await setHumanStewardRoleInDb(db, { houseId: ctx.fullHouse.id, targetId, role: body.role });
    const refreshed = await hydrateHouseForViewer(db, { houseIdOrSlug: ctx.fullHouse.id, viewerUserId: user.id });
    // Demoting yourself drops you out of steward views, so tell the client what the viewer holds now
    return c.json({ inhabitant: refreshed.viewerHouse.getInhabitant(targetId)?.def });
  });

  app.post('/api/inhabitants/:inhabitantId/keys', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const inhId = c.req.param('inhabitantId');
    const { rows: targetRows } = await db.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND kind = 'ai' LIMIT 1`,
      [inhId]
    );
    if (!targetRows[0]) return c.json({ error: 'AI inhabitant not found.' }, 404);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    if (!ctx || !canConfigureAi(ctx.viewer, ctx.fullHouse.getInhabitant(inhId))) {
      return c.json({ error: 'Permission required.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const minted = await mintInhabitantApiKeyInDb(db, {
      houseId: ctx.fullHouse.id,
      inhabitantId: inhId,
      label: body.label,
    });
    const refreshed = await hydrateHouseForViewer(db, {
      houseIdOrSlug: ctx.fullHouse.id,
      viewerUserId: user.id,
    });

    return c.json({
      apiKey: minted.apiKey,
      keyPrefix: minted.keyPrefix,
      inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def,
    });
  });

  app.delete('/api/inhabitants/:inhabitantId/keys/:prefixOrId', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const inhId = c.req.param('inhabitantId');
    const prefixOrId = c.req.param('prefixOrId');
    const { rows: targetRows } = await db.query(`SELECT * FROM inhabitants WHERE id = $1 LIMIT 1`, [
      inhId,
    ]);
    if (!targetRows[0]) return c.json({ error: 'Not found.' }, 404);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    if (!ctx || !canConfigureAi(ctx.viewer, ctx.fullHouse.getInhabitant(inhId))) {
      return c.json({ error: 'Permission required.' }, 403);
    }

    await db.query(
      `UPDATE inhabitant_api_keys
       SET revoked_at = NOW()
       WHERE inhabitant_id = $1 AND (id = $2 OR key_prefix = $2)`,
      [inhId, prefixOrId]
    );
    const refreshed = await hydrateHouseForViewer(db, {
      houseIdOrSlug: ctx.fullHouse.id,
      viewerUserId: user.id,
    });
    return c.json({ inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def });
  });

  app.put('/api/inhabitants/:inhabitantId/byok', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const inhId = c.req.param('inhabitantId');
    const { rows: targetRows } = await db.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND kind = 'ai' LIMIT 1`,
      [inhId]
    );
    if (!targetRows[0]) return c.json({ error: 'AI inhabitant not found.' }, 404);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    if (!ctx || !canConfigureAi(ctx.viewer, ctx.fullHouse.getInhabitant(inhId))) {
      return c.json({ error: 'Permission required.' }, 403);
    }

    const body = await c.req.json();
    const existing = targetRows[0].encrypted_provider_credentials
      ? JSON.parse(
          await import('./services/crypto.js').then((m) =>
            m.decryptSecret(targetRows[0].encrypted_provider_credentials)
          )
        )
      : {};
    const provider = normalizeByokProvider(body.provider || existing.provider || targetRows[0].provider);
    if (!provider) {
      return c.json({ error: 'The house can hold a key for Anthropic Claude, OpenAI, or xAI Grok only.' }, 400);
    }
    const merged = {
      provider,
      modelSlug: body.modelSlug || existing.modelSlug || '',
      apiKey: body.apiKey || existing.apiKey || '',
      systemPrompt: body.systemPrompt ?? existing.systemPrompt ?? '',
    };
    if (!merged.apiKey) {
      return c.json({ error: 'Provider API key is required.' }, 400);
    }

    await db.query(
      `UPDATE inhabitants
       SET encrypted_provider_credentials = $1,
           provider = $2,
           model_slug = $3,
           door_type = 'byok_hosted'
       WHERE id = $4`,
      [encryptSecret(JSON.stringify(merged)), merged.provider, merged.modelSlug || null, inhId]
    );

    const refreshed = await hydrateHouseForViewer(db, {
      houseIdOrSlug: ctx.fullHouse.id,
      viewerUserId: user.id,
    });
    return c.json({ inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def });
  });

  app.put('/api/inhabitants/:inhabitantId/wake', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);

    const inhId = c.req.param('inhabitantId');
    const { rows: targetRows } = await db.query(
      `SELECT * FROM inhabitants WHERE id = $1 AND kind = 'ai' LIMIT 1`,
      [inhId]
    );
    if (!targetRows[0]) return c.json({ error: 'AI inhabitant not found.' }, 404);

    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    if (!ctx || !canConfigureAi(ctx.viewer, ctx.fullHouse.getInhabitant(inhId))) {
      return c.json({ error: 'Permission required.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const saved = await saveInhabitantWake(db, inhId, body);
    const refreshed = await hydrateHouseForViewer(db, {
      houseIdOrSlug: targetRows[0].house_id,
      viewerUserId: user.id,
    });
    return c.json({
      inhabitant: refreshed.viewerHouse.getInhabitant(inhId)?.def,
      wakeSecret: saved.wakeSecret,
      wake: {
        wakeUrl: saved.wakeUrl,
        authHeader: saved.authHeader,
        hasWakeSecret: saved.hasWakeSecret,
        hasWakeBearer: saved.hasWakeBearer,
        cleared: saved.cleared,
      },
    });
  });

  // ===========================================================================
  // 5. ROOM COMMANDS, EVENT LONG-POLL & MANUAL PACKETS
  // ===========================================================================

  async function requireRoomViewer(c, db, roomId) {
    const user = await getSessionUser(c, db);
    if (!user) return { error: c.json({ error: 'Authentication required.' }, 401) };
    const { rows: rRows } = await db.query(`SELECT * FROM rooms WHERE id = $1 LIMIT 1`, [roomId]);
    if (!rRows[0]) return { error: c.json({ error: 'Room not found.' }, 404) };
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: rRows[0].house_id,
      viewerUserId: user.id,
      originUrl: getOriginUrl(c.req.url),
    });
    if (!ctx) return { error: c.json({ error: 'Forbidden.' }, 403) };
    const room = ctx.fullHouse.getRoom(roomId);
    // `viewerHouse` already hides another inhabitant's private rooms; a room missing there is not this person's to open
    if (!room || !ctx.viewerHouse.getRoom(roomId)) {
      return { error: c.json({ error: 'Room not accessible.' }, 403) };
    }
    return { user, ctx, room };
  }

  // Older turns, on demand: a room loads its recent tail, and history comes in slices.
  app.get('/api/rooms/:roomId/turns', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const viewer = auth.ctx.viewer;
    const window = await loadRoomWindow(db, {
      room: auth.room,
      viewer,
      afterSeq: c.req.query('afterSeq'),
      fromSeq: c.req.query('fromSeq'),
      toSeq: c.req.query('toSeq'),
      limit: c.req.query('limit') ?? 50,
      originUrl: getOriginUrl(c.req.url),
    });
    const receiptIds = [...new Set(window.turns.map((t) => t.readReceiptId).filter(Boolean))];
    const { rows: receiptRows } = receiptIds.length
      ? await db.query(`SELECT * FROM read_receipts WHERE id = ANY($1::text[]) AND room_id = $2`, [receiptIds, roomId])
      : { rows: [] };
    return c.json({
      turns: window.turns.map((t) => t.toVisibleDef(viewer)),
      receipts: receiptRows.map(mapReceiptRow),
      // `hasLater` is how a client paging forward through history knows it has reached the live tail
      window: {
        fromSeq: window.fromSeq,
        toSeq: window.toSeq,
        hasEarlier: window.hasEarlier,
        hasLater: window.toSeq < Number(auth.room.lastTurnSeq || 0),
      },
    });
  });

  // One receipt, for a turn whose receipt was not loaded with the room's recent tail
  app.get('/api/receipts/:receiptId', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const { rows } = await db.query(`SELECT * FROM read_receipts WHERE id = $1 LIMIT 1`, [c.req.param('receiptId')]);
    if (!rows[0]) return c.json({ error: 'Receipt not found.' }, 404);
    const auth = await requireRoomViewer(c, db, rows[0].room_id);
    if (auth.error) return auth.error;
    return c.json({ receipt: mapReceiptRow(rows[0]) });
  });

  app.post('/api/rooms/:roomId/commands', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const body = await c.req.json();
    const res = await executeRoomCommand(db, {
      houseId: auth.ctx.fullHouse.id,
      roomId,
      actor: auth.ctx.viewer,
      commandId: body.commandId,
      type: body.type,
      payload: body.payload || {},
      originUrl: getOriginUrl(c.req.url),
    });
    return c.json(res);
  });

  app.get('/api/rooms/:roomId/events', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const originUrl = getOriginUrl(c.req.url);
    const afterSeq = Number(c.req.query('after') || 0);
    const waitMs = Math.min(20000, Math.max(0, Number(c.req.query('waitMs') ?? 0)));
    const deadline = Date.now() + waitMs;

    await db.query(
      `UPDATE inhabitants SET presence = 'participating', last_seen_at = NOW() WHERE id = $1`,
      [auth.ctx.viewer.id]
    );

    while (true) {
      const events = await queryVisibleRoomEvents(db, {
        roomId,
        viewer: auth.ctx.viewer,
        afterEventSeq: afterSeq,
        originUrl,
      });

      const remaining = deadline - Date.now();
      if (events.length > 0 || remaining <= 0 || c.req.raw.signal?.aborted) {
        const refreshed = await hydrateHouseForViewer(db, {
          houseIdOrSlug: auth.ctx.fullHouse.id,
          viewerInhabitantId: auth.ctx.viewer.id,
        });
        return c.json({
          events,
          inhabitants: refreshed?.viewerHouse.inhabitants.map((i) => i.def) ?? [],
        });
      }

      await waitForWakeOrTimeout({
        roomId,
        houseId: auth.ctx.fullHouse.id,
        ms: Math.min(750, remaining),
        signal: c.req.raw.signal,
      });
    }
  });

  app.post('/api/rooms/:roomId/packets', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const body = await c.req.json();
    const targetAi = auth.ctx.fullHouse.getInhabitant(body.inhabitantId);
    if (!targetAi || !targetAi.isAi) {
      return c.json({ error: 'Select an AI inhabitant to generate a packet.' }, 400);
    }
    if (!canConfigureAi(auth.ctx.viewer, targetAi)) {
      return c.json({ error: 'Only the human who tends this AI can carry its packets.' }, 403);
    }

    const packet = await issueSignedManualPacket(db, {
      houseRow: auth.ctx.houseRow,
      roomModel: auth.room,
      inhabitant: targetAi,
      kind: body.kind || 'contribution',
      replyToTurnId: body.replyToTurnId || null,
    });
    return c.json(packet);
  });

  app.post('/api/rooms/:roomId/packets/import', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const body = await c.req.json();
    const targetAi = auth.ctx.fullHouse.getInhabitant(body.inhabitantId);
    if (!targetAi || !targetAi.isAi) {
      return c.json({ error: 'Select the AI inhabitant whose reply you are pasting.' }, 400);
    }
    if (!canConfigureAi(auth.ctx.viewer, targetAi)) {
      return c.json({ error: 'Only the human who tends this AI can carry its packets.' }, 403);
    }

    const imported = await importSignedPacketReply(db, {
      houseRow: auth.ctx.houseRow,
      roomId,
      actorHuman: auth.ctx.viewer,
      inhabitant: targetAi,
      pastedText: body.pastedText,
      replyToTurnId: body.replyToTurnId || null,
      sealId: body.sealId || null,
    });
    return c.json(imported);
  });

  // ===========================================================================
  // 6. HOUSE MEMORY, CONSTITUTIONS & EXPORT
  // ===========================================================================

  app.post('/api/houses/:houseId/memory/episodes', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const body = await c.req.json();
    const room =
      (body.roomId && ctx.fullHouse.getRoom(body.roomId)) || ctx.fullHouse.activeRooms[0];
    const episode = await createMemoryEpisodeInDb(db, {
      houseId: ctx.fullHouse.id,
      roomId: room.id,
      actor: ctx.viewer,
      ...body,
    });
    return c.json({ episode }, 201);
  });

  app.post('/api/houses/:houseId/memory/summaries', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const body = await c.req.json();
    const summary = await proposeOrAmendLivingSummaryInDb(db, {
      houseId: ctx.fullHouse.id,
      roomId: ctx.fullHouse.activeRooms[0]?.id ?? null,
      actor: ctx.viewer,
      ...body,
    });
    return c.json({ summary }, 201);
  });

  app.post('/api/houses/:houseId/memory/summaries/:summaryId/confirm', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const summary = await confirmLivingSummaryInDb(db, {
      houseId: ctx.fullHouse.id,
      summaryId: c.req.param('summaryId'),
      actor: ctx.viewer,
    });
    return c.json({ summary });
  });

  app.post('/api/houses/:houseId/constitutions', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const body = await c.req.json();
    const constitution = await proposeConstitutionInDb(db, {
      houseId: ctx.fullHouse.id,
      actor: ctx.viewer,
      title: body.title,
      body: body.body,
    });
    return c.json({ constitution }, 201);
  });

  app.post('/api/houses/:houseId/constitutions/:constitutionId/ratify', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);

    const constitution = await ratifyOrWitnessConstitutionInDb(db, {
      houseId: ctx.fullHouse.id,
      constitutionId: c.req.param('constitutionId'),
      actor: ctx.viewer,
    });
    return c.json({ constitution });
  });

  // "Remember when we talked about…": episodes, turns, and the text of voice notes and PDFs
  app.get('/api/houses/:houseId/search', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
    });
    if (!ctx) return c.json({ error: 'Forbidden.' }, 403);
    const result = await searchHouseRecordsInDb(db, {
      house: ctx.fullHouse,
      viewer: ctx.viewer,
      query: c.req.query('q'),
      from: c.req.query('from'),
      to: c.req.query('to'),
      roomSlug: c.req.query('room') || null,
      limit: c.req.query('limit'),
    });
    return c.json(result);
  });

  app.get('/api/houses/:houseId/export', async (c) => {
    const db = await getDb();
    const user = await getSessionUser(c, db);
    if (!user) return c.json({ error: 'Authentication required.' }, 401);
    // Leaving takes everything: the export is the one read that wants the whole history, not the recent tail
    const ctx = await hydrateHouseForViewer(db, {
      houseIdOrSlug: c.req.param('houseId'),
      viewerUserId: user.id,
      turnLimitPerRoom: null,
    });
    if (!ctx || !ctx.viewer.can(INHABITANT_GRANTS.HOUSE_MANAGE)) {
      return c.json({ error: 'Steward permission required to export the House.' }, 403);
    }

    const zipBytes = await buildHouseExportZipBytes(db, { fullHouse: ctx.fullHouse });
    return new Response(zipBytes, {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${ctx.fullHouse.slug}-export.zip"`,
      },
    });
  });

  // ===========================================================================
  // 7. PRIVATE R2 MEDIA PRESIGN / LOCAL SIGNED R2 FALLBACK & 2-PEER CALLS
  // ===========================================================================

  app.post('/api/rooms/:roomId/media/presign', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const body = await c.req.json();
    const presigned = await presignRoomMediaUpload(db, {
      originUrl: getOriginUrl(c.req.url),
      houseId: auth.ctx.fullHouse.id,
      roomId,
      actor: auth.ctx.viewer,
      fileName: body.fileName,
      mimeType: body.mimeType,
      byteLength: body.byteLength,
      durationMs: body.durationMs,
    });
    return c.json(presigned);
  });

  app.post('/api/rooms/:roomId/media/:attachmentId/commit', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const attachmentId = c.req.param('attachmentId');
    const attachment = await commitRoomMediaUpload(db, {
      originUrl: getOriginUrl(c.req.url),
      roomId,
      attachmentId,
    });

    // Fire non-blocking Phase 1b sibling audio transcription when OPENAI_API_KEY is present
    if (attachment.kind === 'audio') {
      db.query(`SELECT ${ATTACHMENT_META_COLUMNS} FROM attachments WHERE id = $1`, [attachmentId])
        .then(({ rows }) => transcribeAudioAttachmentSibling(db, { attachmentRow: rows[0] }))
        .catch(() => {});
    } else if (isTextExtractable(attachment)) {
      // Read the text once, now, so it is there for whoever opens or searches the file next
      trackDelivery(
        db
          .query(`SELECT ${ATTACHMENT_META_COLUMNS} FROM attachments WHERE id = $1`, [attachmentId])
          .then(({ rows }) => ensureAttachmentText(db, rows[0]))
          .catch((err) => console.warn('[attachment-text]', err.message))
      );
    }

    return c.json({ attachment });
  });

  // A posted attachment this viewer may see: committed, on a turn, and not on a turn an open seal
  // hides from them. Not found, sealed away, and never posted all answer the same 404.
  // Metadata columns only: the bytes (`inline_bytes`) are never pulled just to check visibility.
  async function loadVisibleAttachment(c, db, roomId) {
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return { error: auth.error };

    const { rows } = await db.query(
      `SELECT ${ATTACHMENT_META_COLUMNS} FROM attachments
        WHERE id = $1 AND room_id = $2 AND status = 'committed' LIMIT 1`,
      [c.req.param('attachmentId'), roomId]
    );
    const att = rows[0];
    const notFound = () => ({ error: c.json({ error: 'Attachment not found.' }, 404) });
    if (!att || !att.turn_id) return notFound();

    const { rows: turnRows } = await db.query(`SELECT * FROM turns WHERE id = $1`, [att.turn_id]);
    if (turnRows[0]) {
      const turn = auth.room.getTurn(turnRows[0].id) ?? Turn.create(mapTurnRow(turnRows[0]), auth.room);
      if (turn.seal?.hidesTurnFrom(turn, auth.ctx.viewer)) return notFound();
    }
    return { auth, att };
  }

  // Structured preview content for the in-house drawer/modal readers. Returns extracted text plus
  // metadata; raw markup for HTML/SVG so the client can sandbox it. Seal-safe like the timeline.
  app.get('/api/rooms/:roomId/attachments/:attachmentId/content', async (c) => {
    const db = await getDb();
    const found = await loadVisibleAttachment(c, db, c.req.param('roomId'));
    if (found.error) return found.error;
    return c.json(await readAttachmentPreviewContent(db, found.att));
  });

  // The file itself, by a stable authenticated link that answers with a fresh signed URL. The signed
  // URLs the timeline carries expire after 15 minutes; this one never does, and `?download=1` is the
  // only way to get a download disposition on R2, whose presigned URLs cannot take extra parameters.
  app.get('/api/rooms/:roomId/attachments/:attachmentId/file', async (c) => {
    const db = await getDb();
    const found = await loadVisibleAttachment(c, db, c.req.param('roomId'));
    if (found.error) return found.error;
    const url = await mintSignedReadUrl(getOriginUrl(c.req.url), found.att, 900, {
      download: c.req.query('download') === '1',
    });
    if (!url) return c.json({ error: 'Attachment not found.' }, 404);
    return new Response(null, { status: 302, headers: { location: url, 'cache-control': 'private, no-store' } });
  });

  // Take back a file that was attached in the composer but never posted. Posted files stay.
  app.delete('/api/rooms/:roomId/media/:attachmentId', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;
    const removed = await deleteUnpostedAttachment(db, {
      roomId,
      attachmentId: c.req.param('attachmentId'),
      actorId: auth.ctx.viewer.id,
    });
    if (!removed) return c.json({ error: 'Attachment not found.' }, 404);
    return c.json({ ok: true });
  });

  // Local signed object storage. The r2Key travels in `?key=` (or a wildcard path for older links),
  // never a single path segment, so a proxy that decodes %2F (Vercel __mh_path) can never 404 it.
  // Bytes persist to attachments.inline_bytes (serverless-safe) and mirror to disk in dev.
  const localR2Key = (c) => {
    const fromQuery = c.req.query('key');
    if (fromQuery) return fromQuery;
    const wild = c.req.path.replace(/^\/api\/local-r2\/?/, '');
    return wild ? decodeURIComponent(wild) : null;
  };

  const localR2PutHandler = async (c) => {
    const r2Key = localR2Key(c);
    if (!r2Key) return c.text('Missing key', 400);
    const exp = Number(c.req.query('exp') || 0);
    const expectedLen = Number(c.req.query('len') || 0);
    const expectedType = c.req.query('type') || '';
    const sig = c.req.query('sig') || '';

    if (Math.floor(Date.now() / 1000) > exp) {
      return c.text('Expired presigned URL', 403);
    }
    const expectedSig = buildLocalMediaSignature({
      r2Key,
      method: 'PUT',
      byteLength: expectedLen,
      mimeType: expectedType,
      expiresAt: exp,
    });
    if (sig !== expectedSig) {
      return c.text('SignatureDoesNotMatch', 403);
    }

    const sentType = c.req.header('content-type') || '';
    if (sentType !== expectedType) {
      return c.text('Content-Type mismatch against signed header', 403);
    }

    // Refuse an over-long body before buffering it, when the client declared its length.
    const declaredLen = c.req.header('content-length');
    if (declaredLen && Number(declaredLen) !== expectedLen) {
      return c.text('Content-Length mismatch against signed length', 403);
    }
    const buf = Buffer.from(await c.req.arrayBuffer());
    if (buf.byteLength !== expectedLen) {
      return c.text('Content-Length mismatch against signed length', 403);
    }

    const db = await getDb();
    // Persist to Postgres so serverless invocations share the bytes; mirror to disk in dev.
    // A key whose attachment is no longer pending is refused: a replayed PUT cannot swap a posted file.
    const stored = await storeLocalUpload(db, { r2Key, mimeType: expectedType, bytes: buf });
    if (!stored) return c.text('Attachment is no longer accepting bytes', 409);
    try {
      const targetPath = getLocalR2Path(r2Key);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, buf);
    } catch {
      // Ephemeral/read-only filesystem on serverless is fine; inline_bytes is the store.
    }
    return new Response(null, { status: 200 });
  };

  // `/*` also answers links minted before the key moved into the query string.
  app.put('/api/local-r2', localR2PutHandler);
  app.put('/api/local-r2/*', localR2PutHandler);

  const localR2GetHandler = async (c) => {
    const db = await getDb();
    const r2Key = localR2Key(c);
    if (!r2Key) return c.text('Missing key', 400);
    const exp = Number(c.req.query('exp') || 0);
    const sig = c.req.query('sig') || '';
    const wantsDownload = c.req.query('download') === '1';

    if (Math.floor(Date.now() / 1000) > exp) {
      return c.text('Expired signed read URL', 403);
    }
    const expectedSig = buildLocalMediaSignature({
      r2Key,
      method: 'GET',
      expiresAt: exp,
    });
    if (sig !== expectedSig) {
      return c.text('SignatureDoesNotMatch', 403);
    }

    const meta = await getLocalObjectMeta(db, r2Key);
    if (!meta || meta.status === 'withdrawn') {
      return c.text('Withdrawn or not found', 404);
    }

    const bytes = await readRawAttachmentBytes(r2Key, db);
    if (!bytes) return c.text('Not found', 404);

    // Decided by the stored MIME type (which the server set from its own table), never the filename:
    // anything a browser would run or render as a document is an attachment, sandboxed and inert.
    const mimeType = meta.mime_type || 'application/octet-stream';
    const active = isActiveContentMime(mimeType);
    const headers = {
      'content-type': mimeType,
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
    };
    if (wantsDownload || active) {
      headers['content-disposition'] = contentDispositionAttachment(meta.file_name);
    }
    if (active) headers['content-security-policy'] = "sandbox; default-src 'none'";
    return new Response(bytes, { status: 200, headers });
  };

  app.get('/api/local-r2', localR2GetHandler);
  app.get('/api/local-r2/*', localR2GetHandler);

  // 2-Occupant Room Audio/Video Call Signaling
  app.post('/api/rooms/:roomId/call/join', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const body = await c.req.json().catch(() => ({}));
    return c.json(
      await joinRoomCallInDb(db, {
        houseId: auth.ctx.fullHouse.id,
        roomId,
        actor: auth.ctx.viewer,
        audioEnabled: body.audioEnabled !== false,
        videoEnabled: body.videoEnabled !== false,
      })
    );
  });

  app.post('/api/rooms/:roomId/call/signal', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(
        await appendCallSignalInDb(db, {
          roomId,
          actor: auth.ctx.viewer,
          description: body.description,
          toInhabitantId: body.toInhabitantId ?? null,
          fromParticipantSessionId: body.fromParticipantSessionId ?? null,
          toParticipantSessionId: body.toParticipantSessionId ?? null,
        })
      );
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.get('/api/rooms/:roomId/call/state', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const afterSignalSeq = Number(c.req.query('afterSignal') || 0);
    return c.json(
      await pollCallStateInDb(db, {
        roomId,
        actor: auth.ctx.viewer,
        afterSignalSeq,
      })
    );
  });

  app.post('/api/rooms/:roomId/call/heartbeat', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    const body = await c.req.json().catch(() => ({}));
    return c.json(
      await heartbeatRoomCallInDb(db, {
        roomId,
        actor: auth.ctx.viewer,
        audioEnabled: body.audioEnabled !== false,
        videoEnabled: body.videoEnabled !== false,
        screenSharing: Boolean(body.screenSharing),
        cameraStreamId: typeof body.cameraStreamId === 'string' ? body.cameraStreamId.slice(0, 128) : null,
        screenStreamId: typeof body.screenStreamId === 'string' ? body.screenStreamId.slice(0, 128) : null,
        participantSessionId: typeof body.participantSessionId === 'string' ? body.participantSessionId : null,
      })
    );
  });

  app.post('/api/rooms/:roomId/call/leave', async (c) => {
    const db = await getDb();
    const roomId = c.req.param('roomId');
    const auth = await requireRoomViewer(c, db, roomId);
    if (auth.error) return auth.error;

    // `sendBeacon` cannot set a JSON body, so the join id may arrive in the query string
    const body = await c.req.json().catch(() => ({}));
    return c.json(
      await leaveRoomCallInDb(db, {
        houseId: auth.ctx.fullHouse.id,
        roomId,
        actor: auth.ctx.viewer,
        participantSessionId: body.participantSessionId ?? c.req.query('psid') ?? null,
      })
    );
  });

  return app;
}
