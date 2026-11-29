import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../server/db/index.js';
import { createServerApp } from '../server/app.js';
import {
  AiInhabitant,
  House,
  HumanInhabitant,
  canConfigureAi,
  canModerateAiParticipation,
  formatHouseholdTreeMarkdown,
} from '../shared/models/index.js';

import { ORIGIN, createSessionClient, mcpCall, signIn } from './_helpers.js';

const NAME_TAKEN = /already taken/;

describe('Household: names, stewardship and departures', () => {
  let app;
  let ron;
  let ada;
  let house;
  let ronInhId;
  let adaInhId;

  /** Ron founds "The Now" and invites Ada as an ordinary inhabitant. */
  async function foundHouse() {
    ron = createSessionClient(app);
    await signIn(ron, 'ron@example.com', 'Ron');
    const created = await (await ron.req('/api/houses', { method: 'POST', body: { name: 'The Now', slug: 'the-now' } })).json();
    house = created.house;
    ronInhId = house.viewerInhabitantId;
    const invite = await (
      await ron.req(`/api/houses/${house.id}/invites`, { method: 'POST', body: { email: 'ada@example.com' } })
    ).json();
    ada = createSessionClient(app);
    await signIn(ada, 'ada@example.com', 'Ada');
    const accepted = await (await ada.req(`/api/invites/${invite.token}/accept`, { method: 'POST', body: { name: 'Ada' } })).json();
    adaInhId = accepted.inhabitantId;
  }

  async function welcomeAi(client, body) {
    const res = await client.req(`/api/houses/${house.id}/inhabitants/ai`, { method: 'POST', body });
    return { res, data: await res.json() };
  }

  async function inviteAndAccept(inviter, { email, name, role }) {
    const invite = await (
      await inviter.req(`/api/houses/${house.id}/invites`, { method: 'POST', body: { email, role } })
    ).json();
    const client = createSessionClient(app);
    await signIn(client, email, name);
    const res = await client.req(`/api/invites/${invite.token}/accept`, { method: 'POST', body: { name } });
    return { client, res, data: await res.json() };
  }

  beforeEach(async () => {
    await resetDbForTests();
    app = createServerApp();
  });

  describe('names are unique among the living', () => {
    it('rejects an active duplicate (any case, name or handle) and frees a departed name', async () => {
      await foundHouse();
      const first = await welcomeAi(ron, { name: 'Doc', hostKind: 'custom' });
      expect(first.res.status).toBe(201);

      const dupe = await welcomeAi(ron, { name: 'doc', hostKind: 'custom' });
      expect(dupe.res.status).toBe(409);
      expect(dupe.data.error).toMatch(NAME_TAKEN);

      // Someone else's AI cannot take the name either
      expect((await welcomeAi(ada, { name: 'DOC', hostKind: 'custom' })).res.status).toBe(409);
      // A different name that tries to wear Doc's handle is a clash too
      expect((await welcomeAi(ada, { name: 'Dr D', handle: 'doc', hostKind: 'custom' })).res.status).toBe(409);
      // A name may not equal a human's name
      expect((await welcomeAi(ada, { name: 'ron', hostKind: 'custom' })).res.status).toBe(409);

      // Doc goes. The name is free again, and @doc points at the new Doc only.
      const gone = await ron.req(`/api/inhabitants/${first.data.inhabitant.id}/depart`, { method: 'POST', body: {} });
      expect(gone.status).toBe(200);
      const again = await welcomeAi(ron, { name: 'Doc', hostKind: 'custom' });
      expect(again.res.status).toBe(201);
      expect(again.data.inhabitant.handle).toBe('doc');
      expect(again.data.inhabitant.id).not.toBe(first.data.inhabitant.id);
    });

    it('derives a free handle when the person never chose one', async () => {
      await foundHouse();
      expect((await welcomeAi(ron, { name: 'Doc!', hostKind: 'custom' })).data.inhabitant.handle).toBe('doc');
      const second = await welcomeAi(ron, { name: 'Doc?', hostKind: 'custom' });
      expect(second.res.status).toBe(201);
      expect(second.data.inhabitant.handle).toBe('doc-2');
    });

    it('asks a new human for another name when theirs is taken, and lets a returning human back in', async () => {
      await foundHouse();
      const clash = await inviteAndAccept(ron, { email: 'bob@example.com', name: 'Ron' });
      expect(clash.res.status).toBe(409);
      expect(clash.data.error).toMatch(NAME_TAKEN);

      const bob = await inviteAndAccept(ron, { email: 'bob@example.com', name: 'Bob' });
      expect(bob.res.status).toBe(200);

      // Bob leaves, then is invited again: he returns to the same record rather than a duplicate
      await bob.client.req(`/api/inhabitants/${bob.data.inhabitantId}/depart`, { method: 'POST', body: {} });
      expect((await bob.client.req('/api/houses')).status).toBe(200);
      expect((await (await bob.client.req('/api/houses')).json()).houses).toHaveLength(0);
      const back = await inviteAndAccept(ron, { email: 'bob@example.com', name: 'Bob' });
      expect(back.res.status).toBe(200);
      expect(back.data.inhabitantId).toBe(bob.data.inhabitantId);
      expect((await (await bob.client.req('/api/houses')).json()).houses).toHaveLength(1);
    });
  });

  describe('an AI belongs to the human who welcomed it', () => {
    it('keeps credentials with the owner while a house steward can ground, and only a steward can lift it', async () => {
      await foundHouse();
      const { data } = await welcomeAi(ada, { name: 'Doc', hostKind: 'custom' });
      const docId = data.inhabitant.id;

      // Ron founds the house and holds house.manage, and still cannot reach into Ada's AI
      expect((await ron.req(`/api/inhabitants/${docId}/keys`, { method: 'POST', body: {} })).status).toBe(403);
      expect(
        (await ron.req(`/api/inhabitants/${docId}/wake`, { method: 'PUT', body: { wakeUrl: 'https://example.com/hook' } })).status
      ).toBe(403);
      expect((await ron.req(`/api/inhabitants/${docId}`, { method: 'PATCH', body: { bio: 'mine now' } })).status).toBe(403);
      expect((await ron.req(`/api/inhabitants/${docId}/depart`, { method: 'POST', body: {} })).status).toBe(403);
      // ...nor into Ada's own profile
      expect((await ron.req(`/api/inhabitants/${adaInhId}`, { method: 'PATCH', body: { bio: 'edited by Ron' } })).status).toBe(403);

      // Ada can do all of it
      expect((await ada.req(`/api/inhabitants/${docId}/keys`, { method: 'POST', body: {} })).status).toBe(200);

      // Ron grounds Doc: read-only with a steward lock
      const grounded = await ron.req(`/api/inhabitants/${docId}/participation`, {
        method: 'PATCH',
        body: { mode: 'readonly', locked: true },
      });
      expect(grounded.status).toBe(200);
      const groundedDoc = (await grounded.json()).inhabitant;
      expect(groundedDoc.participationMode).toBe('readonly');
      expect(groundedDoc.stewardLocked).toBe(true);

      // Ada cannot undo what a steward set
      expect(
        (await ada.req(`/api/inhabitants/${docId}/participation`, { method: 'PATCH', body: { mode: 'contribute' } })).status
      ).toBe(403);
      expect(
        (await ada.req(`/api/inhabitants/${docId}/participation`, { method: 'PATCH', body: { mode: 'contribute', locked: false } })).status
      ).toBe(403);

      // Ron lifts it, and then Ada has her say again
      const lifted = await ron.req(`/api/inhabitants/${docId}/participation`, {
        method: 'PATCH',
        body: { mode: 'contribute', locked: false },
      });
      expect((await lifted.json()).inhabitant.stewardLocked).toBe(false);
      expect(
        (await ada.req(`/api/inhabitants/${docId}/participation`, { method: 'PATCH', body: { mode: 'readonly' } })).status
      ).toBe(200);
    });

    it('keeps OAuth consent with the owner, not the founder', async () => {
      await foundHouse();
      const { data } = await welcomeAi(ada, { name: 'Doc', hostKind: 'custom' });
      const resource = `${ORIGIN}/mcp/inh/${data.inhabitant.id}`;
      const q = (client) => client.req(`/api/oauth/authorize-details?client_id=x&resource=${encodeURIComponent(resource)}&scope=room.read`);
      expect((await q(ron)).status).toBe(403);
      expect((await q(ada)).status).not.toBe(403);
    });
  });

  describe('stewards and leaving', () => {
    it('invites a steward, promotes and demotes, and never strands a house without one', async () => {
      await foundHouse();
      const don = await inviteAndAccept(ron, { email: 'don@example.com', name: 'Don', role: 'steward' });
      expect(don.res.status).toBe(200);
      const donId = don.data.inhabitantId;

      const view = (await (await don.client.req('/api/houses/the-now')).json()).house;
      expect(view.inhabitants.find((i) => i.id === donId).grants).toContain('house.manage');
      expect(view.inhabitants.find((i) => i.id === adaInhId).grants).not.toContain('house.manage');

      // Promote Ada, demote Don, promote Don back: all by someone who holds house.manage
      const promote = await ron.req(`/api/houses/${house.id}/inhabitants/${adaInhId}/role`, { method: 'PATCH', body: { role: 'steward' } });
      expect((await promote.json()).inhabitant.grants).toContain('house.manage');
      const demote = await ron.req(`/api/houses/${house.id}/inhabitants/${adaInhId}/role`, { method: 'PATCH', body: { role: 'member' } });
      expect((await demote.json()).inhabitant.grants).not.toContain('house.manage');
      // An ordinary inhabitant cannot hand out the keys to the house
      const sneaky = await ada.req(`/api/houses/${house.id}/inhabitants/${adaInhId}/role`, { method: 'PATCH', body: { role: 'steward' } });
      expect(sneaky.status).toBe(403);

      // Ron and Don are both stewards; Ron steps down to inhabitant, leaving Don as the only one
      expect(
        (await ron.req(`/api/houses/${house.id}/inhabitants/${ronInhId}/role`, { method: 'PATCH', body: { role: 'member' } })).status
      ).toBe(200);
      // Don is now the last steward: he can neither step down nor leave
      const stepDown = await don.client.req(`/api/houses/${house.id}/inhabitants/${donId}/role`, { method: 'PATCH', body: { role: 'member' } });
      expect(stepDown.status).toBe(409);
      const leave = await don.client.req(`/api/inhabitants/${donId}/depart`, { method: 'POST', body: {} });
      expect(leave.status).toBe(409);
      expect((await leave.json()).error).toMatch(/only steward/);
    });

    it('lets a human leave and takes their AIs with them', async () => {
      await foundHouse();
      const doc = await welcomeAi(ada, { name: 'Doc', hostKind: 'custom', doorType: 'agent_loop' });
      expect(doc.data.apiKey).toBeTruthy();

      const left = await ada.req(`/api/inhabitants/${adaInhId}/depart`, { method: 'POST', body: {} });
      expect(left.status).toBe(200);
      const body = await left.json();
      expect(body.left).toBe(true);
      expect(body.departedIds).toEqual(expect.arrayContaining([adaInhId, doc.data.inhabitant.id]));

      // Ada can no longer open the house; Ron sees both gone but their record kept
      expect((await ada.req('/api/houses/the-now')).status).toBe(404);
      const ronView = (await (await ron.req('/api/houses/the-now')).json()).house;
      expect(ronView.inhabitants.find((i) => i.id === adaInhId).departedAt).toBeTruthy();
      expect(ronView.inhabitants.find((i) => i.id === doc.data.inhabitant.id).departedAt).toBeTruthy();

      // Doc's runner key died with Ada
      const enter = await mcpCall(app, doc.data.inhabitant.id, doc.data.apiKey, 'tools/call', { name: 'house_enter', arguments: {} });
      expect(enter.status).toBe(401);
    });

    it('lets a steward remove a human, and unveils a blind seal that was waiting on their AI', async () => {
      await foundHouse();
      const doc = await welcomeAi(ada, { name: 'Doc', hostKind: 'custom', doorType: 'agent_loop' });
      const muse = await welcomeAi(ron, { name: 'Muse', hostKind: 'custom' });
      const roomId = house.rooms[0].id;

      const prompt = await (
        await ron.req(`/api/rooms/${roomId}/commands`, {
          method: 'POST',
          body: {
            commandId: 'cmd-blind',
            type: 'turn.post',
            payload: {
              body: 'Read this alone.',
              openSeal: { mode: 'blind_simultaneous', targetInhabitantIds: [doc.data.inhabitant.id, muse.data.inhabitant.id] },
            },
          },
        })
      ).json();
      const sealId = prompt.seal.id;

      // Muse has answered; Doc has not. The seal waits on Doc.
      const db = await getDb();
      await db.query(`UPDATE seals SET responded_inhabitant_ids = $1::jsonb WHERE id = $2`, [
        JSON.stringify([muse.data.inhabitant.id]),
        sealId,
      ]);

      // A non-steward cannot remove anyone
      expect((await ada.req(`/api/inhabitants/${ronInhId}/depart`, { method: 'POST', body: {} })).status).toBe(403);

      const removed = await ron.req(`/api/inhabitants/${adaInhId}/depart`, { method: 'POST', body: {} });
      expect(removed.status).toBe(200);
      expect((await removed.json()).departedIds).toEqual(expect.arrayContaining([adaInhId, doc.data.inhabitant.id]));

      const { rows } = await db.query(`SELECT status, target_inhabitant_ids FROM seals WHERE id = $1`, [sealId]);
      expect(rows[0].status).toBe('released');
      expect(rows[0].target_inhabitant_ids).toEqual([muse.data.inhabitant.id]);
      const { rows: events } = await db.query(
        `SELECT type FROM room_events WHERE room_id = $1 AND type = 'seal.released'`,
        [roomId]
      );
      expect(events).toHaveLength(1);
    });
  });

  describe('the household is told who invited whom', () => {
    it('shows the tree and the inviter to an AI that enters the house', async () => {
      await foundHouse();
      const doc = await welcomeAi(ada, { name: 'Doc', hostKind: 'custom', doorType: 'agent_loop' });
      await welcomeAi(ron, { name: 'Clod', hostKind: 'custom' });

      const enter = await (
        await mcpCall(app, doc.data.inhabitant.id, doc.data.apiKey, 'tools/call', { name: 'house_enter', arguments: {} })
      ).json();
      const text = enter.result.content[0].text;
      expect(text).toContain('## Who lives here');
      expect(text).toMatch(/welcomed and tended by \*\*Ada\*\*/);
      expect(text).toMatch(/\*\*Ron\*\*.*steward/);
      expect(text).toMatch(/\*\*Doc\*\*.*← you/);
      expect(text).not.toMatch(/Locality|· 001/);
      expect(enter.result.structuredContent.welcomedBy.name).toBe('Ada');
      const ronBranch = enter.result.structuredContent.household.branches.find((b) => b.human.name === 'Ron');
      expect(ronBranch.companions.map((c) => c.name)).toEqual(['Clod']);
    });
  });
});

describe('Household tree and governance predicates', () => {
  function sampleHouse() {
    return House.create({
      id: 'h1',
      slug: 'the-now',
      name: 'The Now',
      inhabitants: [
        { id: 'don', kind: 'human', name: 'Don', handle: 'don', createdAt: '2026-11-02T00:00:00Z' },
        { id: 'ron', kind: 'human', name: 'Ron', handle: 'ron', isFounder: true, createdAt: '2026-11-01T00:00:00Z' },
        { id: 'doc', kind: 'ai', name: 'Doc', handle: 'doc', provider: 'grok', stewardInhabitantId: 'ron', createdAt: '2026-11-03T00:00:00Z' },
        { id: 'sol', kind: 'ai', name: 'Sol', handle: 'sol', provider: 'claude', stewardInhabitantId: 'don', createdAt: '2026-11-04T00:00:00Z' },
        { id: 'clod', kind: 'ai', name: 'Clod', handle: 'clod', provider: 'claude', stewardInhabitantId: 'ron', createdAt: '2026-11-05T00:00:00Z' },
        { id: 'hearth', kind: 'ai', name: 'Hearth', handle: 'hearth', provider: 'claude', createdAt: '2026-11-06T00:00:00Z' },
        { id: 'ghost', kind: 'ai', name: 'Ghost', handle: 'ghost', stewardInhabitantId: 'ron', departedAt: '2026-11-07T00:00:00Z', createdAt: '2026-11-02T12:00:00Z' },
      ],
    });
  }

  it('orders humans by arrival with their AIs nested, and sets house companions apart', () => {
    const { branches, houseCompanions } = sampleHouse().householdTree;
    expect(branches.map((b) => b.human.id)).toEqual(['ron', 'don']);
    expect(branches[0].companions.map((c) => c.id)).toEqual(['doc', 'clod']);
    expect(branches[1].companions.map((c) => c.id)).toEqual(['sol']);
    expect(houseCompanions.map((c) => c.id)).toEqual(['hearth']);
  });

  it('writes the tree for a reader and tells an AI who welcomed it', () => {
    const house = sampleHouse();
    const md = formatHouseholdTreeMarkdown(house, house.getInhabitant('sol'));
    expect(md).toContain('**Sol** (@sol) · AI · claude ← you');
    expect(md).toContain('welcomed and tended by **Don**');
    expect(md).toContain('House companions');
    expect(md).not.toContain('Ghost');
    expect(formatHouseholdTreeMarkdown(house, house.getInhabitant('hearth'))).toContain('You are a house companion');
  });

  it('splits who may configure an AI from who may ground it', () => {
    const steward = HumanInhabitant.create({ id: 'ron', name: 'Ron', grants: ['room.read', 'house.manage'] });
    const member = HumanInhabitant.create({ id: 'ada', name: 'Ada' });
    const adasAi = AiInhabitant.create({ id: 'doc', name: 'Doc', stewardInhabitantId: 'ada' });
    const houseAi = AiInhabitant.create({ id: 'hearth', name: 'Hearth' });

    expect(canConfigureAi(member, adasAi)).toBe(true);
    expect(canConfigureAi(steward, adasAi)).toBe(false);
    expect(canConfigureAi(steward, houseAi)).toBe(true);
    expect(canConfigureAi(member, houseAi)).toBe(false);
    expect(canConfigureAi(steward, member)).toBe(false); // never a human

    expect(canModerateAiParticipation(steward, adasAi)).toBe(true);
    expect(canModerateAiParticipation(member, adasAi)).toBe(true);
    adasAi.stewardLocked = true;
    expect(canModerateAiParticipation(member, adasAi)).toBe(false);
    expect(canModerateAiParticipation(steward, adasAi)).toBe(true);
  });
});
