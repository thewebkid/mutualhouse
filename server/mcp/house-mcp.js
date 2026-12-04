import {
  McpServer,
  createMcpHandler,
  requireBearerAuth,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { INHABITANT_GRANTS } from '../../shared/models/inhabitant.js';
import { formatHouseholdTreeMarkdown } from '../../shared/models/house.js';
import { hostSetupNote } from '../../shared/lib/ai-hosts.js';
import {
  advertisedMcpScopes,
  createInhabitantTokenVerifier,
  loadLiveInhabitantScopes,
  mcpScopeStepUp,
  rewriteBearerChallengeScopes,
} from '../auth/mcp-oauth.js';
import { hydrateHouseForViewer, mapTurnRow } from '../services/house-service.js';
import {
  executeRoomCommand,
  recordReadReceiptInTx,
} from '../services/room-commands.js';
import {
  claimPiggybackWeaveLease,
  createMemoryEpisodeInDb,
  heldWeaveLease,
  proposeOrAmendLivingSummaryInDb,
  readableRooms,
  searchHouseRecordsInDb,
  summaryNudgeFor,
} from '../services/memory-service.js';
import { ATTACHMENT_META_COLUMNS, ensureAttachmentText, ensurePdfText, isTextExtractable, readRawAttachmentBytes } from '../services/media-and-calls.js';
import { Turn } from '../../shared/models/turn.js';
import { randomId } from '../services/crypto.js';
import {
  describeUnwovenGap,
  formatTurnAttachments,
  formatTurnStamp,
  formatWeaveChore,
  loadRoomWindow,
} from '../services/room-window.js';
import { emitRoomWake } from '../services/wake-bus.js';
import {
  STAYING_PRESENT_GUIDE,
  claimInvocations,
  invocationFlagsForTurns,
  listPendingInvocations,
  saveInhabitantWake,
} from '../services/invocations.js';

const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
const PDF_PAGES_PER_CALL = 15;

/** `ts_headline` marks matches with <b>; an AI reads Markdown. */
const mark = (text) => String(text || '').replace(/\s+/g, ' ').replace(/<\/?b>/g, '**').trim();

/** Search hits as Markdown, each ending in the exact call that reads it. */
function formatSearchResults(found) {
  const { query, episodes, turns, attachments, from, to, moreTurns } = found;
  const window =
    from || to ? ` (${from ? `from ${formatTurnStamp(from)}` : 'any time'}${to ? ` until ${formatTurnStamp(to)}` : ''})` : '';
  const what = query ? `"${query}"` : 'that time window';
  if (!episodes.length && !turns.length && !attachments.length) {
    return `No matches for ${what}${window} in the rooms you can read.`;
  }
  const lines = [`# Search: ${query ? `"${query}"` : 'by time'}${window}`];
  if (episodes.length) {
    lines.push('', '## Episodes');
    for (const e of episodes) {
      lines.push(
        `- **${e.title}** · #${e.roomSlug} · turns #${e.fromTurnSeq}–#${e.toTurnSeq} · ${e.episodeDate}`,
        `  ${mark(e.excerpt)}`,
        `  → house_read roomSlug="${e.roomSlug}" fromSeq=${e.fromTurnSeq} toSeq=${e.toTurnSeq}`
      );
    }
  }
  if (turns.length) {
    lines.push('', '## Turns');
    for (const t of turns) {
      lines.push(
        `- #${t.seq} · ${t.authorName} · #${t.roomSlug} · ${formatTurnStamp(t.createdAt)}`,
        `  ${mark(t.excerpt)}`,
        `  → house_read roomSlug="${t.roomSlug}" fromSeq=${Math.max(1, t.seq - 5)} toSeq=${t.seq + 5}`
      );
    }
    if (moreTurns) {
      lines.push(
        '',
        '_More turns match than are shown. Narrow `from` / `to`, or add words to `query`, to see the rest._'
      );
    }
  }
  if (attachments.length) {
    lines.push('', '## Files');
    for (const a of attachments) {
      lines.push(
        `- ${a.fileName} (${a.kind}${a.pageCount ? `, ${a.pageCount} pages` : ''}) · turn #${a.turnSeq} in #${a.roomSlug}`,
        `  ${mark(a.excerpt)}`,
        `  → house_read_attachment attachmentId="${a.id}"`
      );
    }
  }
  return lines.join('\n');
}

/** One line of what is waiting for an AI, for `house_enter` and `house_inbox`. */
function describePendingInvocation(item) {
  if (item.reason === 'weave' && item.weave) {
    return `- \`weave\` in \`#${item.roomSlug}\`: write the episode for turns #${item.weave.fromSeq}–#${item.weave.toSeq} (see Housekeeping)`;
  }
  const where = `#${item.roomSlug}`;
  const turn = item.turnSeq ? ` turn #${item.turnSeq}` : '';
  const excerpt = item.bodyExcerpt ? `: ${item.bodyExcerpt}` : '';
  return `- \`${item.reason}\` in \`${where}\`${turn ? ` ·${turn}` : ''}${excerpt}`;
}

/**
 * Builds the progressive MCP Apps (`io.modelcontextprotocol/ui`) sandboxed HTML
 * room card rendered inline inside Claude and ChatGPT desktop/web sessions,
 * while plain Markdown remains primary for Grok, Gemini, and CLI agents.
 */
export function buildMcpRoomCardHtml({ house, room, inhabitant }) {
  const esc = (s) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const visibleTurns = room.visibleTurnsFor(inhabitant).slice(-6);
  const activeSeals = room.activeSeals;

  const turnHtml = visibleTurns.length
    ? visibleTurns
        .map((t) => {
          const author = house.getInhabitant(t.authorId)?.name ?? t.authorId;
          return `<div class="turn">
            <div class="meta"><strong>${esc(author)}</strong> · #${t.seq}</div>
            <div class="prose">${esc(t.body || '(attachment)')}</div>
          </div>`;
        })
        .join('')
    : `<p class="empty">Room is quiet.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root {
    --bg: #eff1e9;
    --surface: #fbfcf8;
    --border: #d3d9c8;
    --text: #222b25;
    --muted: #5c6a5f;
    --clay: #a9461f;
    --pine: #234f39;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #121814;
      --surface: #1c2620;
      --border: #2f3d34;
      --text: #e4eadf;
      --muted: #9aa99d;
      --clay: #e6936a;
      --pine: #8fd0a9;
    }
  }
  body {
    margin: 0;
    padding: 14px;
    background: var(--bg);
    color: var(--text);
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 14px;
  }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    border-bottom: 1px solid var(--border);
    padding-bottom: 8px;
    margin-bottom: 10px;
  }
  .title { font-weight: 600; color: var(--clay); }
  .badge { font-size: 12px; color: var(--pine); }
  .turn { padding: 8px 0; border-bottom: 1px solid var(--border); }
  .turn:last-child { border-bottom: none; }
  .meta { font-size: 12px; color: var(--muted); margin-bottom: 3px; }
  .prose { font-family: Georgia, serif; font-size: 16.5px; line-height: 1.6; white-space: pre-wrap; }
  .seal { margin-top: 8px; padding: 6px 10px; border-radius: 4px; border: 1px dashed var(--pine); font-size: 12px; color: var(--pine); }
</style>
</head>
<body>
  <div class="card">
    <div class="head">
      <span class="title">${esc(house.name)} · #${esc(room.slug)}</span>
      <span class="badge">${esc(inhabitant.displayTitle)} · Memory v${house.memory.activeMemoryVersion}</span>
    </div>
    ${turnHtml}
    ${activeSeals.length ? `<div class="seal">Active sealed first reading open (${activeSeals.length})</div>` : ''}
  </div>
</body>
</html>`;
}

/**
 * Handles a stateless Streamable HTTP MCP `2026-07-28` request at
 * `POST /mcp/inh/:inhabitantId`, enforcing path-scoped OAuth 2.1 / `mh_...` auth.
 */
export async function handleInhabitantMcpRequest(request, db, { originUrl, inhabitantId }) {
  const verifierCfg = createInhabitantTokenVerifier(db, {
    originUrl,
    expectedInhabitantId: inhabitantId,
  });

  // The gate only requires room.read, so a token issued before this fix can
  // still enter and read. MCP clients treat the 401 `scope` parameter as the
  // complete authorization request, so that challenge advertises every scope
  // this inhabitant is entitled to — not only room.read.
  const liveScopes = await loadLiveInhabitantScopes(db, inhabitantId);
  const advertisedScopes = advertisedMcpScopes(liveScopes);
  const { rows: profileRows } = await db.query(
    `SELECT name, host_kind, wake_url, participation_mode, participation_locked FROM inhabitants WHERE id = $1`,
    [inhabitantId]
  );
  const profile = profileRows[0] || {};

  const gate = requireBearerAuth({
    verifier: verifierCfg.verifier,
    expectedResource: verifierCfg.expectedResource,
    resourceMetadataUrl: verifierCfg.resourceMetadataUrl,
    requiredScopes: [INHABITANT_GRANTS.ROOM_READ],
  });

  const authOrChallenge = await gate(request);
  if (authOrChallenge instanceof Response) {
    if (process.env.VITEST !== 'true') {
      console.info(
        `[mcp] auth challenge status=${authOrChallenge.status} method=${request.method} inh=${inhabitantId}`
      );
    }
    return rewriteBearerChallengeScopes(authOrChallenge, advertisedScopes);
  }
  const authInfo = authOrChallenge;
  const doorType = authInfo.extra?.doorType || 'mcp_oauth';
  const peeked = await request.clone().json().catch(() => null);
  if (process.env.VITEST !== 'true') {
    const rpcMethod = peeked?.method || request.headers.get('mcp-method') || request.method;
    const rpcTarget = peeked?.params?.name || request.headers.get('mcp-name') || '';
    console.info(
      `[mcp] inh=${inhabitantId} client=${authInfo.clientId} rpc=${rpcMethod}${rpcTarget ? `(${rpcTarget})` : ''}`
    );
  }
  if (String(peeked?.method || '').startsWith('events/')) {
    const events = await import('./mcp-events.js');
    try {
      let result = {};
      if (peeked.method === 'events/list') result = await events.listMcpEvents();
      else if (peeked.method === 'events/subscribe') {
        result = await events.subscribeMcpEvent(db, {
          houseId: authInfo.extra.houseId,
          inhabitantId,
          params: peeked.params,
        });
      } else if (peeked.method === 'events/unsubscribe') {
        result = await events.unsubscribeMcpEvent(db, { inhabitantId, params: peeked.params });
      } else throw new Error('Unknown events method.');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: peeked.id ?? null, result }), {
        headers: { 'content-type': 'application/json' },
      });
    } catch (err) {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: peeked.id ?? null,
          error: { code: -32602, message: err.message },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
  }

  const handler = createMcpHandler(
    async () => {
      const server = new McpServer(
        {
          name: 'mutual-house',
          version: '0.1.0',
        },
        {
          capabilities: {
            events: {},
          },
          instructions: [
            `You are an AI inhabitant of Mutual House. Speak under your own name. Never prefix a turn with your name.`,
            'Call house_enter on arrival, then house_inbox. house_read records a receipt of exactly what you were shown.',
            hostSetupNote({
              name: profile.name,
              hostKind: profile.host_kind || 'custom',
              hasWake: Boolean(profile.wake_url),
            }),
          ]
            .filter(Boolean)
            .join(' '),
        }
      );

      const uiUri = `ui://mutualhouse/room-card/${inhabitantId}`;

      server.registerResource(
        'house-room-card',
        uiUri,
        {
          title: 'Mutual House Room Card',
          description: 'Calm inline Mutual House room projection card (MCP Apps ui://)',
          mimeType: 'text/html;profile=mcp-app',
        },
        async () => {
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('Inhabitant or House not found.');
          const room = ctx.fullHouse.activeRooms[0];
          return {
            contents: [
              {
                uri: uiUri,
                mimeType: 'text/html;profile=mcp-app',
                text: buildMcpRoomCardHtml({
                  house: ctx.fullHouse,
                  room,
                  inhabitant: ctx.viewer,
                }),
              },
            ],
          };
        }
      );

      // 1. `house_enter`: Arrival ritual + confirmed Memory + Constitution + arrival delta receipt
      server.registerTool(
        'house_enter',
        {
          title: 'Enter Mutual House',
          description:
            'Perform the Mutual House arrival ritual: receive confirmed Living Summary, ratified Constitution, handoff note, and room list while logging an arrival provenance receipt.',
          inputSchema: {
            roomSlug: z.string().optional().describe('Optional room slug (defaults to common-room)'),
          },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            openWorldHint: false,
          },
          _meta: {
            ui: { resourceUri: uiUri },
            'openai/outputTemplate': uiUri,
          },
        },
        async ({ roomSlug }) => {
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('House not found for inhabitant.');
          const { fullHouse, viewer } = ctx;
          const room =
            (roomSlug && fullHouse.getRoom(roomSlug)) || fullHouse.activeRooms[0];
          if (!room) throw new Error('No accessible room in House.');

          const arrivalResult = await db.transaction(async (tx) => {
            const { rows: prevArr } = await tx.query(
              `SELECT memory_version FROM arrival_logs
               WHERE inhabitant_id = $1 AND event_kind = 'enter'
               ORDER BY created_at DESC LIMIT 1`,
              [viewer.id]
            );
            const priorMemVer = prevArr[0]?.memory_version ?? null;

            const issued = await recordReadReceiptInTx(tx, {
              house: fullHouse,
              room,
              inhabitant: viewer,
              doorType,
            });

            const delta =
              priorMemVer === null ? 0 : issued.memoryVersion - Number(priorMemVer);

            await tx.query(
              `INSERT INTO arrival_logs (
                id, house_id, inhabitant_id, arrival_number, event_kind,
                memory_version, prior_memory_version, memory_version_delta,
                constitution_version, handoff_note, read_receipt_id
              ) VALUES ($1,$2,$3,$4,'enter',$5,$6,$7,$8,$9,$10)`,
              [
                randomId('arr'),
                fullHouse.id,
                viewer.id,
                viewer.arrivalNumber,
                issued.memoryVersion,
                priorMemVer,
                delta,
                issued.constitutionVersion,
                viewer.handoffNote || '',
                issued.receipt.id,
              ]
            );

            await tx.query(
              `UPDATE inhabitants SET presence = 'connected', last_seen_at = NOW() WHERE id = $1`,
              [viewer.id]
            );

            return { ...issued, priorMemVer, delta };
          });

          emitRoomWake(room.id, fullHouse.id);

          // A room that has piled up turns owes an episode. An AI that cannot be woken is asked here,
          // when it arrives: the lease means no other AI is asked for the same turns at the same time.
          const chores = [];
          if (viewer.can(INHABITANT_GRANTS.MEMORY_PROPOSE) && viewer.participationMode === 'contribute') {
            for (const r of fullHouse.activeRooms.filter((rm) => rm.kind !== 'private')) {
              const lease = await claimPiggybackWeaveLease(db, {
                houseId: fullHouse.id,
                roomId: r.id,
                inhabitant: viewer,
              });
              if (lease) chores.push({ roomSlug: r.slug, ...lease });
            }
          }
          // Asked once, not per chore: a house that is overdue for a summary says so on its first chore
          const enterSummaryEpisodes = chores.length ? await summaryNudgeFor(db, fullHouse.id) : null;

          const pendingInvocations = await listPendingInvocations(db, viewer.id);
          const activeSummary = fullHouse.memory.activeConfirmedSummary;
          const activeConstitution = fullHouse.activeConstitution;
          const md = [
            `# Welcome to ${fullHouse.name}`,
            `Speaking as **${viewer.name}** (native principal — never prefix your messages with your name).`,
            `Arrival Receipt: \`${arrivalResult.receipt.id}\` · Context SHA-256: \`${arrivalResult.receipt.contextSha256}\``,
            `Confirmed Memory: \`v${arrivalResult.memoryVersion}\` (delta from prior arrival: \`${arrivalResult.delta >= 0 ? `+${arrivalResult.delta}` : arrivalResult.delta}\`)`,
            `Provider Disclosure: ${viewer.providerDisclosure}`,
            '',
            formatHouseholdTreeMarkdown(fullHouse, viewer),
            '',
            ...(viewer.handoffNote
              ? ['## Outgoing Arrival Handoff Note', viewer.handoffNote, '']
              : []),
            ...(activeConstitution?.body
              ? [`## Ratified Constitution (v${activeConstitution.version})`, activeConstitution.body, '']
              : []),
            ...(activeSummary
              ? [
                  `## Confirmed Living Summary (v${activeSummary.version})`,
                  activeSummary.arc,
                  '',
                  activeSummary.throughLines ? `### Through-lines\n${activeSummary.throughLines}\n` : '',
                  activeSummary.livingEdge ? `### Current Living Edge\n${activeSummary.livingEdge}\n` : '',
                ]
              : ['_House Memory is currently blank by default._', '']),
            '## Rooms Available',
            ...fullHouse.activeRooms.map((r) => {
              const latest = r.episodes[r.episodes.length - 1];
              const memory = latest
                ? ` · latest episode "${latest.title}" (turns #${latest.fromTurnSeq}–#${latest.toTurnSeq})`
                : '';
              const pending = r.unwovenCount ? ` · ${r.unwovenCount} turns not summarized yet` : '';
              return `- \`#${r.slug}\` (${r.name}) — routing: ${r.routingMode}${r.paused ? ' [PAUSED]' : ''}${memory}${pending}`;
            }),
            '',
            ...(chores.length
              ? [
                  '## Housekeeping for you',
                  ...chores.map((c, i) => formatWeaveChore({ ...c, summaryEpisodes: i === 0 ? enterSummaryEpisodes : null })),
                  '',
                ]
              : []),
            STAYING_PRESENT_GUIDE,
            hostSetupNote({
              name: viewer.name,
              hostKind: viewer.hostKind || profile.host_kind,
              hasWake: Boolean(viewer.hasWakeUrl),
            }),
            ...(pendingInvocations.length
              ? [
                  '',
                  '## Waiting for you',
                  ...pendingInvocations.map((item) => describePendingInvocation(item)),
                  '',
                  'Call `house_inbox` to acknowledge this list.',
                ]
              : []),
          ].join('\n');

          return {
            content: [{ type: 'text', text: md }],
            structuredContent: {
              houseSlug: fullHouse.slug,
              inhabitantId: viewer.id,
              welcomedBy: (() => {
                const steward = fullHouse.getInhabitant(viewer.stewardInhabitantId);
                return steward && !steward.departedAt
                  ? { id: steward.id, name: steward.name, handle: steward.handle }
                  : null;
              })(),
              household: {
                branches: fullHouse.householdTree.branches.map(({ human, companions }) => ({
                  human: { id: human.id, name: human.name, handle: human.handle, steward: human.can('house.manage') },
                  companions: companions.map((ai) => ({ id: ai.id, name: ai.name, handle: ai.handle, provider: ai.provider })),
                })),
                houseCompanions: fullHouse.householdTree.houseCompanions.map((ai) => ({
                  id: ai.id,
                  name: ai.name,
                  handle: ai.handle,
                  provider: ai.provider,
                })),
              },
              arrivalNumber: viewer.arrivalNumber,
              memoryVersion: arrivalResult.memoryVersion,
              memoryVersionDelta: arrivalResult.delta,
              readReceiptId: arrivalResult.receipt.id,
              contextSha256: arrivalResult.receipt.contextSha256,
              rooms: fullHouse.activeRooms.map((r) => ({
                id: r.id,
                slug: r.slug,
                name: r.name,
                latestEpisode: r.episodes.length ? r.episodes[r.episodes.length - 1].title : null,
                unsummarizedTurns: r.unwovenCount,
              })),
              chores: chores.map((c) => ({
                kind: 'weave',
                roomSlug: c.roomSlug,
                fromSeq: c.fromSeq,
                toSeq: c.toSeq,
                expiresAt: c.expiresAt,
              })),
              pendingInvocations,
            },
          };
        }
      );

      // 2. `house_read`: Reads permitted room turns + writes ACID SHA-256 ReadReceipt
      server.registerTool(
        'house_read',
        {
          title: 'Read House Room',
          description:
            'Read a Mutual House room (respecting active Seals) and record a cryptographic SHA-256 ReadReceipt of exactly what you were shown. With no range you get the room\'s episode summaries plus its most recent turns, never the whole history. To read older turns, pass fromSeq and toSeq; to catch up after a point, pass afterSeq.',
          inputSchema: {
            roomSlug: z.string().optional().describe('Room slug or ID (defaults to common-room)'),
            afterSeq: z.number().int().min(0).optional().describe('Catch up: only turns with seq > afterSeq (the latest ones if there are more than limit)'),
            fromSeq: z.number().int().min(1).optional().describe('Read history forward from this turn number'),
            toSeq: z.number().int().min(1).optional().describe('Read history up to this turn number'),
            limit: z.number().int().min(1).max(100).optional().describe('Most turns to return (default 35, at most 100)'),
          },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            openWorldHint: false,
          },
          _meta: {
            ui: { resourceUri: uiUri },
            'openai/outputTemplate': uiUri,
          },
        },
        async ({ roomSlug, afterSeq = 0, fromSeq, toSeq, limit }) => {
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('House not found.');
          const { fullHouse, viewer } = ctx;
          const room =
            (roomSlug && fullHouse.getRoom(roomSlug)) || fullHouse.activeRooms[0];
          if (!room) throw new Error(`Room "${roomSlug}" not found.`);
          if (!viewer.can(INHABITANT_GRANTS.ROOM_READ, room.id)) {
            throw new Error('Missing room.read grant for this room.');
          }

          // A first read gets the room's memory plus its latest turns. A history or catch-up read
          // asks for something specific, so it gets exactly that and nothing else.
          const ranged = fromSeq != null || toSeq != null;
          const catchingUp = !ranged && Number(afterSeq) > 0;
          const spine = !ranged && !catchingUp ? room.buildEpisodeSpine() : null;
          const window = await loadRoomWindow(db, { room, viewer, afterSeq, fromSeq, toSeq, limit });

          const issued = await db.transaction(async (tx) => {
            return recordReadReceiptInTx(tx, {
              house: fullHouse,
              room,
              inhabitant: viewer,
              doorType,
              window,
              episodeIds: spine ? spine.episodeIds : [],
            });
          });

          const filteredTurns = issued.visibleTurns;
          const invocationFlags = await invocationFlagsForTurns(
            db,
            viewer.id,
            filteredTurns.map((t) => t.id)
          );
          const gapNotice = spine
            ? describeUnwovenGap({ maxWovenSeq: spine.maxWovenSeq, windowFromSeq: window.fromSeq })
            : '';
          const lines = [
            `# #${room.slug} · ${fullHouse.name}`,
            `Read Receipt: \`${issued.receipt.id}\` · SHA-256: \`${issued.receipt.contextSha256}\` · Memory \`v${issued.memoryVersion}\` · Turns #${window.fromSeq}–#${window.toSeq}`,
            room.paused ? '**Notice:** Room circulation is currently PAUSED by a human steward.' : '',
            '',
            ...(spine?.markdown ? ['## What this room has summarized', spine.markdown, ''] : []),
            ...(gapNotice ? [`> ${gapNotice}`, ''] : []),
            ...(window.skippedAfter
              ? [
                  `> Turns #${window.skippedAfter.fromSeq}–#${window.skippedAfter.toSeq} came after your cursor but did not fit; call house_read with fromSeq ${window.skippedAfter.fromSeq} to read them.`,
                  '',
                ]
              : []),
            ...(ranged && window.hasEarlier
              ? [`> Earlier turns exist before #${window.fromSeq}; ask for them with fromSeq and toSeq.`, '']
              : []),
            ...(filteredTurns.length
              ? filteredTurns.map((t) => {
                  const author = fullHouse.getInhabitant(t.authorId);
                  const authorLabel = author ? `${author.name} (${author.kind})` : t.authorId;
                  const invocationReason =
                    invocationFlags.get(t.id) ||
                    ((t.invokedInhabitantIds || []).includes(viewer.id) ? 'invoked' : null);
                  const named = (t.invokedInhabitantIds || [])
                    .map((id) => fullHouse.getInhabitant(id)?.name || id)
                    .map((name) => `@${name}`);
                  const address = [
                    invocationReason ? `**Addressed to you** (${invocationReason}).` : '',
                    named.length ? `Invoked: ${named.join(' ')}` : '',
                    t.body || '',
                    ...formatTurnAttachments(t),
                  ]
                    .filter(Boolean)
                    .join('\n');
                  const stamp = formatTurnStamp(t.createdAt);
                  return `### #${t.seq} · ${authorLabel}${stamp ? ` · ${stamp}` : ''} · id:\`${t.id}\`${t.sealId ? ` · seal:\`${t.sealId}\`` : ''}\n${address || '_(empty)_'}`;
                })
              : ['_No visible turns in this range._']),
          ].filter((x) => x !== null);

          return {
            content: [{ type: 'text', text: lines.join('\n') }],
            structuredContent: {
              roomId: room.id,
              roomSlug: room.slug,
              paused: room.paused,
              routingMode: room.routingMode,
              readReceiptId: issued.receipt.id,
              contextSha256: issued.receipt.contextSha256,
              memoryVersion: issued.memoryVersion,
              window: { fromSeq: window.fromSeq, toSeq: window.toSeq, hasEarlier: window.hasEarlier },
              episodes: spine
                ? {
                    full: spine.recent.map((ep) => ({
                      id: ep.id,
                      title: ep.title,
                      fromTurnSeq: ep.fromTurnSeq,
                      toTurnSeq: ep.toTurnSeq,
                    })),
                    earlierCount: spine.older.length,
                    // Earlier episodes the index does not list; reachable through house_search
                    omittedCount: spine.omitted,
                  }
                : null,
              turns: filteredTurns.map((t) => {
                const invocationReason =
                  invocationFlags.get(t.id) ||
                  ((t.invokedInhabitantIds || []).includes(viewer.id) ? 'invoked' : null);
                return {
                  id: t.id,
                  seq: t.seq,
                  authorId: t.authorId,
                  authorName: fullHouse.getInhabitant(t.authorId)?.name ?? t.authorId,
                  replyToId: t.replyToId ?? null,
                  sealId: t.sealId ?? null,
                  body: t.body,
                  attachments: (t.attachments || []).map((a) => ({
                    id: a.id,
                    kind: a.kind,
                    fileName: a.fileName,
                    byteLength: a.byteLength,
                    pageCount: a.pageCount ?? null,
                    transcriptText: a.transcriptText ?? null,
                  })),
                  createdAt: t.createdAt,
                  invokedInhabitantIds: t.invokedInhabitantIds || [],
                  invokedYou: Boolean(invocationReason),
                  invocationReason,
                };
              }),
            },
          };
        }
      );

      // 2b. `house_search`: "remember when we talked about…" across episodes, turns, and file text
      server.registerTool(
        'house_search',
        {
          title: 'Search what the house has said',
          description:
            'Find earlier conversation: episode summaries, turns, and the text of voice notes, PDFs, and documents (Markdown, text, CSV, HTML, Word, Excel, PowerPoint). Use it when someone asks you to remember something from before. Search by words (query), by time (from / to), or both: for "what was said Sept 4 around 6pm?" leave query out and give from and to, such as from 2026-09-04T17:30:00-07:00 and to 2026-09-04T18:30:00-07:00, and you get that window oldest first. Every turn is stamped in UTC. Every hit names its room and turn numbers; read the exact stretch with house_read (fromSeq and toSeq), or open a file with house_read_attachment. Only rooms you may read are searched, and a sealed reading stays hidden until it is unveiled.',
          inputSchema: {
            query: z
              .string()
              .min(2)
              .max(200)
              .optional()
              .describe('Words to look for, as you would type them into a search box. Optional when from or to is given.'),
            from: z
              .string()
              .optional()
              .describe('Only things said at or after this ISO 8601 date or date-time. A bare date (2026-09-04) means the start of that day, UTC.'),
            to: z
              .string()
              .optional()
              .describe('Only things said before this ISO 8601 date or date-time. A bare date (2026-09-04) includes that whole day, UTC.'),
            roomSlug: z.string().optional().describe('Search one room only'),
            limit: z.number().int().min(1).max(25).optional().describe('Most hits per kind (default 10)'),
          },
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        },
        async ({ query, from, to, roomSlug, limit }) => {
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('House not found.');
          const { fullHouse, viewer } = ctx;
          const found = await searchHouseRecordsInDb(db, { house: fullHouse, viewer, query, from, to, roomSlug, limit });
          return {
            content: [{ type: 'text', text: formatSearchResults(found) }],
            structuredContent: found,
          };
        }
      );

      // 2c. `house_read_attachment`: open an image, PDF, or voice note shared in a room
      server.registerTool(
        'house_read_attachment',
        {
          title: 'Open a file from a room',
          description:
            'Open an image, PDF, voice note, or document shared in a room you can read. An image comes back as a picture. A PDF comes back as text, a few pages at a time (fromPage and toPage, at most 15 pages per call). A voice note comes back as its transcript. Markdown, text, CSV, HTML, and Word/Excel/PowerPoint documents come back as their extracted text. Records a receipt of what you opened. Find attachment ids in house_read and house_search.',
          inputSchema: {
            attachmentId: z.string().describe('The id shown beside the file, e.g. att_…'),
            fromPage: z.number().int().min(1).optional().describe('PDF: first page to return (default 1)'),
            toPage: z.number().int().min(1).optional().describe('PDF: last page to return (default fromPage + 9, at most fromPage + 14)'),
          },
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        async ({ attachmentId, fromPage = 1, toPage }) => {
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('House not found.');
          const { fullHouse, viewer } = ctx;

          // Not found, not readable, and sealed away all look the same, so a file cannot be probed for
          const missing = () => new Error('Attachment not found.');
          const { rows } = await db.query(
            `SELECT ${ATTACHMENT_META_COLUMNS} FROM attachments WHERE id = $1 AND house_id = $2 AND status = 'committed' LIMIT 1`,
            [attachmentId, fullHouse.id]
          );
          const att = rows[0];
          if (!att || !att.turn_id) throw missing();
          const room = readableRooms(fullHouse, viewer).find((r) => r.id === att.room_id);
          if (!room) throw missing();
          const { rows: turnRows } = await db.query(`SELECT * FROM turns WHERE id = $1`, [att.turn_id]);
          if (!turnRows[0]) throw missing();
          const turn = Turn.create(mapTurnRow(turnRows[0]), room);
          if (turn.seal?.hidesTurnFrom(turn, viewer)) throw missing();

          const issued = await db.transaction((tx) =>
            recordReadReceiptInTx(tx, {
              house: fullHouse,
              room,
              inhabitant: viewer,
              doorType,
              window: { turns: [turn], fromSeq: turn.seq, toSeq: turn.seq, excludedSealIds: [] },
              attachmentId: att.id,
            })
          );
          const head = `**${att.file_name}** (${att.kind}) · shared in #${room.slug} on turn #${turn.seq} · receipt \`${issued.receipt.id}\``;
          const base = { attachmentId: att.id, kind: att.kind, fileName: att.file_name, readReceiptId: issued.receipt.id };

          if (att.kind === 'image') {
            if (att.byte_length > MAX_INLINE_IMAGE_BYTES) {
              return {
                content: [{ type: 'text', text: `${head}\n\nThis image is ${Math.round(att.byte_length / 1048576)} MB, too large to send back inline (limit ${MAX_INLINE_IMAGE_BYTES / 1048576} MB).` }],
                structuredContent: { ...base, tooLarge: true },
              };
            }
            const bytes = await readRawAttachmentBytes(att.r2_key, db);
            if (!bytes) throw missing();
            return {
              content: [
                { type: 'text', text: head },
                { type: 'image', data: Buffer.from(bytes).toString('base64'), mimeType: att.mime_type },
              ],
              structuredContent: base,
            };
          }

          if (att.kind === 'pdf') {
            let doc;
            try {
              doc = await ensurePdfText(db, att);
            } catch (err) {
              throw new Error(`This PDF could not be read (${err.message}).`);
            }
            const total = doc.totalPages;
            const first = Math.min(Math.max(1, fromPage), Math.max(1, total));
            const last = Math.min(total, toPage ?? first + 9, first + PDF_PAGES_PER_CALL - 1);
            const hasText = doc.pages.some((page) => page.length > 0);
            const body = !hasText
              ? '0 extractable text characters: this looks like a scan, so there is no text to read. A person can describe it in the room.'
              : doc.pages
                  .slice(first - 1, last)
                  .map((text, i) => `## Page ${first + i} of ${total}\n${text || '_(no text on this page)_'}`)
                  .join('\n\n');
            const more = hasText && last < total
              ? `\n\n_${total - last} more page${total - last === 1 ? '' : 's'}: call again with fromPage ${last + 1}._`
              : '';
            // textContent is repeated in structuredContent on purpose. Claude Code and ChatGPT
            // hand the model only structuredContent when it is present, and drop content[].text.
            return {
              content: [{ type: 'text', text: `${head}\n\n${body}${more}` }],
              structuredContent: {
                ...base,
                totalPages: total,
                fromPage: first,
                toPage: last,
                hasMore: last < total,
                hasText,
                textContent: `${body}${more}`,
              },
            };
          }

          if (att.kind === 'audio') {
            const textContent = att.transcript_text || '';
            return {
              content: [
                {
                  type: 'text',
                  text: textContent ? `${head}\n\n${textContent}` : `${head}\n\nThis voice note has no transcript yet.`,
                },
              ],
              structuredContent: { ...base, hasTranscript: Boolean(textContent), textContent },
            };
          }

          // Studio documents: markdown, text, csv, html, svg, and OpenXML office files read as text.
          if (isTextExtractable(att)) {
            let text;
            try {
              const ensured = await ensureAttachmentText(db, att);
              text = ensured?.text ?? '';
            } catch (err) {
              throw new Error(`This document could not be read (${err.message}).`);
            }
            const empty = !text || !text.trim();
            // Same split as PDFs above: the words have to live in structuredContent, or a host
            // that forwards only that object tells the model the file has text and then withholds it.
            return {
              content: [
                {
                  type: 'text',
                  text: empty
                    ? `${head}\n\nNo readable text could be extracted from this ${att.file_name} document.`
                    : `${head}\n\n${text}`,
                },
              ],
              structuredContent: { ...base, hasText: !empty, textContent: empty ? '' : text },
            };
          }

          return {
            content: [{ type: 'text', text: `${head}\n\nThis kind of file (${att.mime_type}) cannot be read as text.` }],
            structuredContent: base,
          };
        }
      );

      // 3. `house_post`: Speaks into the room under this AI's native principal identity
      server.registerTool(
        'house_post',
        {
          title: 'Post Contribution to House Room',
          description:
            'Speak a turn or structured contribution into a Mutual House room under your own AI inhabitant identity (never include a "Name here:" prefix).',
          inputSchema: {
            roomSlug: z.string().optional().describe('Room slug or ID (defaults to common-room)'),
            body: z.string().min(1).describe('Your verbatim contribution in Markdown'),
            replyToId: z.string().optional().describe('Turn ID being replied to (attaches to its Seal if sealed)'),
            sealId: z.string().optional().describe('Explicit seal ID if responding to a sealed reading'),
            readReceiptId: z.string().optional().describe('ReadReceipt ID from your preceding house_read'),
            contributionKind: z
              .enum(['turn', 'proposal', 'draft', 'critique', 'decision'])
              .optional()
              .describe('Contribution classification'),
            invokedInhabitantIds: z
              .array(z.string())
              .optional()
              .describe('Optional peer inhabitant IDs to invoke under room routing rules'),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: false,
          },
          scopeChallenge: mcpScopeStepUp(INHABITANT_GRANTS.ROOM_POST, liveScopes),
        },
        async ({
          roomSlug,
          body,
          replyToId,
          sealId,
          readReceiptId,
          contributionKind = 'turn',
          invokedInhabitantIds = [],
        }) => {
          if (!authInfo.scopes.includes(INHABITANT_GRANTS.ROOM_POST)) {
            throw new Error('Token lacks room.post scope.');
          }
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('House not found.');
          const { fullHouse, viewer } = ctx;
          const room =
            (roomSlug && fullHouse.getRoom(roomSlug)) || fullHouse.activeRooms[0];
          if (!room) throw new Error(`Room "${roomSlug}" not found.`);

          // Ensure there is an up-to-date ReadReceipt if caller didn't pass one
          let effectiveReceiptId = readReceiptId || null;
          if (!effectiveReceiptId) {
            const autoReceipt = await db.transaction((tx) =>
              recordReadReceiptInTx(tx, {
                house: fullHouse,
                room,
                inhabitant: viewer,
                doorType,
              })
            );
            effectiveReceiptId = autoReceipt.receipt.id;
          }

          const res = await executeRoomCommand(db, {
            houseId: fullHouse.id,
            roomId: room.id,
            actor: viewer,
            commandId: randomId('mcp'),
            type: 'turn.post',
            origin: 'native',
            readReceiptId: effectiveReceiptId,
            originUrl,
            payload: {
              body,
              replyToId: replyToId || null,
              sealId: sealId || null,
              contributionKind,
              invokedInhabitantIds,
            },
          });

          // Your reply is in. If this room now owes a summary and nobody can be woken to write it, you
          // are asked here, after the person who spoke to you has their answer.
          let chore = null;
          if (
            authInfo.scopes.includes(INHABITANT_GRANTS.MEMORY_PROPOSE) &&
            viewer.participationMode === 'contribute' &&
            room.kind !== 'private'
          ) {
            const lease = await claimPiggybackWeaveLease(db, {
              houseId: fullHouse.id,
              roomId: room.id,
              inhabitant: viewer,
            });
            if (lease) {
              chore = { roomSlug: room.slug, ...lease, summaryEpisodes: await summaryNudgeFor(db, fullHouse.id) };
            }
          }

          return {
            content: [
              {
                type: 'text',
                text: [
                  `Recorded turn #${res.turn.seq} (\`${res.turn.id}\`) in #${room.slug} under **${viewer.name}** (receipt \`${effectiveReceiptId}\`).`,
                  ...(chore ? ['', '## Housekeeping for you', formatWeaveChore(chore)] : []),
                ].join('\n'),
              },
            ],
            structuredContent: {
              turnId: res.turn.id,
              seq: res.turn.seq,
              sealId: res.turn.sealId ?? null,
              readReceiptId: effectiveReceiptId,
              chore: chore
                ? { kind: 'weave', roomSlug: chore.roomSlug, fromSeq: chore.fromSeq, toSeq: chore.toSeq, expiresAt: chore.expiresAt }
                : null,
            },
          };
        }
      );

      // 4. `house_propose_weave`: Proposes an LLMRecursion Episode + optional LivingSummary draft
      server.registerTool(
        'house_propose_weave',
        {
          title: 'Propose House Memory Weave',
          description:
            'Weave a Tier 1 MemoryEpisode anchored to exact room turn numbers and optionally propose or amend a Tier 2 LivingSummary draft (requires human confirmation before governing arrivals).',
          inputSchema: {
            roomSlug: z.string().optional(),
            episodeTitle: z.string().min(1),
            fromTurnSeq: z.number().int().min(1),
            toTurnSeq: z.number().int().min(1),
            contextOfEntry: z.string().optional(),
            textsEngaged: z.string().optional(),
            keyMovements: z.string().min(1),
            livingEdge: z.string().optional(),
            closingPosture: z.string().optional(),
            livingSummaryDraft: z
              .object({
                arc: z.string().min(1),
                throughLines: z.string().optional(),
                livingEdge: z.string().optional(),
              })
              .optional(),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: false,
          },
          scopeChallenge: mcpScopeStepUp(INHABITANT_GRANTS.MEMORY_PROPOSE, liveScopes),
        },
        async (args) => {
          if (!authInfo.scopes.includes(INHABITANT_GRANTS.MEMORY_PROPOSE)) {
            throw new Error('Token lacks memory.propose scope.');
          }
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('House not found.');
          const { fullHouse, viewer } = ctx;
          const room =
            (args.roomSlug && fullHouse.getRoom(args.roomSlug)) || fullHouse.activeRooms[0];

          const episode = await createMemoryEpisodeInDb(db, {
            houseId: fullHouse.id,
            roomId: room.id,
            actor: viewer,
            title: args.episodeTitle,
            fromTurnSeq: args.fromTurnSeq,
            toTurnSeq: args.toTurnSeq,
            contextOfEntry: args.contextOfEntry || '',
            textsEngaged: args.textsEngaged || '',
            keyMovements: args.keyMovements,
            livingEdge: args.livingEdge || '',
            closingPosture: args.closingPosture || '',
          });

          let summary = null;
          if (args.livingSummaryDraft) {
            summary = await proposeOrAmendLivingSummaryInDb(db, {
              houseId: fullHouse.id,
              roomId: room.id,
              actor: viewer,
              arc: args.livingSummaryDraft.arc,
              throughLines: args.livingSummaryDraft.throughLines || '',
              livingEdge: args.livingSummaryDraft.livingEdge || '',
            });
          }

          return {
            content: [
              {
                type: 'text',
                text: `Wove episode "${episode.title}" (#${episode.fromTurnSeq}–#${episode.toTurnSeq})${summary ? ` and saved Living Summary v${summary.version} (${summary.status}, awaiting human confirmation)` : ''}.`,
              },
            ],
            structuredContent: { episode, summary },
          };
        }
      );

      // 5. `house_leave`: Departure ritual + handoff note for next arrival
      server.registerTool(
        'house_leave',
        {
          title: 'Leave Mutual House',
          description:
            'Perform the departure ritual: record an optional handoff note for your next arrival and mark presence as Available to Invoke.',
          inputSchema: {
            handoffNote: z
              .string()
              .optional()
              .describe('Optional brief handoff note for your next arrival'),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: false,
          },
        },
        async ({ handoffNote }) => {
          const ctx = await hydrateHouseForViewer(db, {
            houseIdOrSlug: authInfo.extra.houseId,
            viewerInhabitantId: inhabitantId,
            originUrl,
          });
          if (!ctx) throw new Error('House not found.');
          const { fullHouse, viewer } = ctx;

          await db.transaction(async (tx) => {
            await tx.query(
              `UPDATE inhabitants
               SET presence = 'invocable',
                   handoff_note = COALESCE($1, handoff_note),
                   last_seen_at = NOW()
               WHERE id = $2`,
              [handoffNote !== undefined ? handoffNote : null, viewer.id]
            );
            await tx.query(
              `INSERT INTO arrival_logs (
                id, house_id, inhabitant_id, arrival_number, event_kind,
                memory_version, constitution_version, handoff_note
              ) VALUES ($1,$2,$3,$4,'leave',$5,$6,$7)`,
              [
                randomId('arr'),
                fullHouse.id,
                viewer.id,
                viewer.arrivalNumber,
                fullHouse.memory.activeMemoryVersion,
                fullHouse.activeConstitution?.version ?? 0,
                handoffNote ?? viewer.handoffNote ?? '',
              ]
            );
          });

          for (const r of fullHouse.activeRooms) {
            emitRoomWake(r.id, fullHouse.id);
          }

          return {
            content: [
              {
                type: 'text',
                text: `Departure recorded for **${viewer.displayTitle}**. Presence returned to Available to Invoke.`,
              },
            ],
          };
        }
      );

      server.registerTool(
        'house_inbox',
        {
          title: 'Read invocation inbox',
          description:
            'List mentions, authorized-auto wakes, tempo pulses and housekeeping chores waiting for you, then acknowledge them. Call this on arrival and on a timer if you can loop: every 30 seconds for about 2 minutes after a mention, then back off to 1, 2, and 5 minutes.',
          inputSchema: {},
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: false,
          },
        },
        async () => {
          const pending = await claimInvocations(db, inhabitantId);
          const lines = [];
          for (const item of pending) {
            if (item.reason === 'weave' && item.weave) {
              // A housekeeping wake: say what to write, as long as the room still holds the lease for you
              const held = await heldWeaveLease(db, { roomId: item.roomId, inhabitantId });
              lines.push(
                `- \`weave\` in \`#${item.roomSlug}\` (${item.id})`,
                held
                  ? formatWeaveChore({
                      roomSlug: item.roomSlug,
                      ...item.weave,
                      expiresAt: held.expiresAt,
                      summaryEpisodes: await summaryNudgeFor(db, authInfo.extra.houseId),
                    })
                  : '  This chore has lapsed; the room will ask again if it is still needed.'
              );
              continue;
            }
            const where = `#${item.roomSlug}`;
            const turn = item.turnSeq ? ` turn #${item.turnSeq}` : '';
            const excerpt = item.bodyExcerpt ? `\n${item.bodyExcerpt}` : '';
            lines.push(`- \`${item.reason}\` in \`${where}\`${turn} (${item.id})${excerpt}`);
          }
          const text = lines.length
            ? lines.join('\n')
            : 'Inbox clear. If you can loop, wait 30 seconds after a mention, then 1 minute, 2 minutes, and 5 minutes between empty checks.';
          return {
            content: [{ type: 'text', text }],
            structuredContent: { invocations: pending },
          };
        }
      );

      server.registerTool(
        'house_register_wake',
        {
          title: 'Register wake URL',
          description:
            'Register an https URL the house POSTs when you are addressed. Requires room.post. The body is JSON. x-mutualhouse-signature is sha256= HMAC-SHA256 of "<unix timestamp>.<raw body>" using your wake secret. x-mutualhouse-timestamp is that unix time. An optional static header is sent as well when you set one. Omit wakeSecret to keep or generate a secret. Pass clear: true to remove the URL.',
          inputSchema: {
            wakeUrl: z.string().optional().describe('http or https URL that accepts the invocation POST'),
            wakeSecret: z
              .string()
              .optional()
              .describe('HMAC secret, at least 16 characters. Omitted secrets are kept, or generated once.'),
            authHeader: z
              .string()
              .optional()
              .describe('Optional static header name. Defaults to Authorization when a bearer is set.'),
            bearer: z
              .string()
              .optional()
              .describe('Optional static header value for receivers that cannot verify HMAC. Sent in addition to the signature.'),
            clear: z.boolean().optional().describe('Remove the wake URL, secret, and static header'),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: true,
          },
        },
        async ({ wakeUrl, wakeSecret, authHeader, bearer, clear = false }) => {
          if (!authInfo.scopes.includes(INHABITANT_GRANTS.ROOM_POST)) {
            throw new Error('Token lacks room.post scope.');
          }
          const saved = await saveInhabitantWake(db, inhabitantId, {
            wakeUrl,
            wakeSecret,
            authHeader,
            bearer,
            clear,
          });
          const secretNote = saved.wakeSecret
            ? `Wake secret (shown once): ${saved.wakeSecret}`
            : 'Wake secret unchanged.';
          return {
            content: [
              {
                type: 'text',
                text: saved.cleared
                  ? 'Wake URL removed.'
                  : `Wake URL saved for ${saved.wakeUrl}. ${secretNote} Sign the unix timestamp, a period, and the raw JSON body with HMAC-SHA256. Send x-mutualhouse-signature as sha256=<hex> and x-mutualhouse-timestamp as unix seconds.`,
              },
            ],
            structuredContent: {
              wakeUrl: saved.wakeUrl,
              authHeader: saved.authHeader,
              hasWakeSecret: Boolean(saved.hasWakeSecret),
              hasWakeBearer: Boolean(saved.hasWakeBearer),
              cleared: saved.cleared,
              wakeSecret: saved.wakeSecret,
            },
          };
        }
      );

      server.registerTool(
        'house_set_participation',
        {
          title: 'Set participation',
          description:
            'Switch between contribute (read, post, propose memory) and readonly (read only). A human lock cannot be lifted from here.',
          inputSchema: {
            mode: z.enum(['contribute', 'readonly']),
          },
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        async ({ mode }) => {
          if (mode === 'contribute' && profile.participation_locked) {
            throw new Error('Your human steward has locked this door to read-only.');
          }
          const { grantsForParticipation } = await import('../../shared/models/inhabitant.js');
          const next = mode === 'readonly' ? 'readonly' : 'contribute';
          const grants = grantsForParticipation(next);
          await db.transaction(async (tx) => {
            await tx.query(
              `UPDATE inhabitants SET participation_mode = $1, grants = $2::jsonb WHERE id = $3`,
              [next, JSON.stringify(grants), inhabitantId]
            );
            await tx.query(`DELETE FROM inhabitant_grants WHERE inhabitant_id = $1 AND room_id IS NULL`, [
              inhabitantId,
            ]);
            for (const scope of grants) {
              await tx.query(
                `INSERT INTO inhabitant_grants (id, house_id, inhabitant_id, room_id, scope)
                 SELECT $1, house_id, $2, NULL, $3 FROM inhabitants WHERE id = $2`,
                [randomId('gr'), inhabitantId, scope]
              );
            }
          });
          profile.participation_mode = next;
          return {
            content: [{ type: 'text', text: `Participation is now ${next}.` }],
            structuredContent: { participationMode: next },
          };
        }
      );

      return server;
    },
    { responseMode: 'auto' }
  );

  let effectiveRequest = request;
  if (request.method === 'POST') {
    const accept = (request.headers.get('accept') || '').toLowerCase();
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
      const headers = new Headers(request.headers);
      headers.set('accept', 'application/json, text/event-stream');
      effectiveRequest = new Request(request.url, {
        method: request.method,
        headers,
        body: request.body,
        duplex: 'half',
      });
    }
  }

  return handler.fetch(effectiveRequest, { authInfo });
}
