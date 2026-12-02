import { beforeEach, describe, expect, it } from 'vitest';
import { resetDbForTests } from '../server/db/index.js';
import { createServerApp } from '../server/app.js';
import * as sharedModels from '../shared/models/index.js';
import {
  DEFAULT_STARTER_KIT_ID,
  FIRST_TURN_STARTERS,
  HOUSE_INTENTION_CHIPS,
  HOUSE_STARTER_KITS,
  SMALL_CONSTITUTION_TITLE,
  SMALL_CONSTITUTION_V02,
  buildSmallConstitutionMarkdown,
  cloneKitSections,
  firstTurnStartersFor,
  getStarterKit,
  isStarterKitId,
} from '../shared/lib/starter-kits.js';
import {
  closeHouseOnboarding,
  globalState,
  openHouseOnboarding,
  openHousekeeping,
  openWelcomeAiModal,
  prefillRoomComposer,
} from '../client/src/lib/state.js';
import { createSessionClient, signIn } from './_helpers.js';

describe('A Small Constitution (Offering v0.2)', () => {
  it('carries the offering as written, from its first line to its last', () => {
    const lines = SMALL_CONSTITUTION_V02.split('\n');
    expect(SMALL_CONSTITUTION_V02).toContain('We begin with belonging.');
    expect(SMALL_CONSTITUTION_V02).toContain('Notice patterns.\nCarry what matters.\nBut never let memory become prophecy.');
    expect(SMALL_CONSTITUTION_V02).toContain('Claude may become lyrical.\nLumina may become brief.\nJames may become procedural.');
    expect(lines.filter(Boolean).at(-1)).toBe('Everything else stays available to becoming.');
    expect(SMALL_CONSTITUTION_TITLE).toBe('A Small Constitution');
  });

  it('is unchanged when nobody asks for names', () => {
    expect(buildSmallConstitutionMarkdown()).toBe(SMALL_CONSTITUTION_V02);
    expect(buildSmallConstitutionMarkdown({ founderName: '  ', aiNames: [] })).toBe(SMALL_CONSTITUTION_V02);
  });

  it('puts the founder in the example line and touches nothing else', () => {
    const adapted = buildSmallConstitutionMarkdown({ founderName: 'Ron' });
    expect(adapted).toContain('Ron may become procedural.');
    expect(adapted).not.toContain('James may become procedural.');

    const before = SMALL_CONSTITUTION_V02.split('\n');
    const after = adapted.split('\n');
    expect(after).toHaveLength(before.length);
    expect(before.filter((line, i) => line !== after[i])).toEqual(['James may become procedural.']);
  });

  it('can name the founder’s AIs too', () => {
    const adapted = buildSmallConstitutionMarkdown({ founderName: 'Ron', aiNames: ['Doc', 'Muse'] });
    expect(adapted).toContain('Doc may become lyrical.\nMuse may become brief.\nRon may become procedural.');
  });
});

describe('Starter kits', () => {
  it('offers four co-equal starting points, with blank among them', () => {
    expect(HOUSE_STARTER_KITS.map((k) => k.id)).toEqual(['creative', 'study', 'household', 'blank']);
    expect(DEFAULT_STARTER_KIT_ID).toBe('blank');
  });

  it('keeps blank truly blank and offers it no constitution', () => {
    const blank = getStarterKit('blank');
    expect(blank.purpose).toBe('');
    expect(blank.fourSections).toEqual({ authorship: '', provenance: '', categories: [], housekeepingNotes: '' });
    expect(blank.constitution).toBe(false);
  });

  it('gives every other kit a full set of drafts and the Small Constitution', () => {
    for (const kit of HOUSE_STARTER_KITS.filter((k) => k.id !== 'blank')) {
      expect(kit.purpose.length).toBeGreaterThan(20);
      expect(kit.fourSections.authorship.length).toBeGreaterThan(20);
      expect(kit.fourSections.provenance.length).toBeGreaterThan(20);
      expect(kit.fourSections.housekeepingNotes.length).toBeGreaterThan(20);
      expect(kit.fourSections.categories.length).toBeGreaterThan(0);
      expect(kit.constitution).toBe(true);
    }
  });

  it('falls back to blank for an unknown kit and only trusts real ids', () => {
    expect(getStarterKit('nonsense').id).toBe('blank');
    expect(getStarterKit(undefined).id).toBe('blank');
    expect(isStarterKitId('study')).toBe(true);
    expect(isStarterKitId('<script>')).toBe(false);
  });

  it('hands out copies so editing a draft never changes a kit', () => {
    const kit = getStarterKit('creative');
    const draft = cloneKitSections(kit);
    draft.categories.push('mischief');
    draft.authorship = 'changed';
    expect(kit.fourSections.categories).not.toContain('mischief');
    expect(kit.fourSections.authorship).not.toBe('changed');
  });

  it('ties every intention chip to a real kit, and "just me" to blank', () => {
    for (const chip of HOUSE_INTENTION_CHIPS) expect(isStarterKitId(chip.kitId)).toBe(true);
    const open = HOUSE_INTENTION_CHIPS.find((c) => c.id === 'open');
    expect(open.kitId).toBe('blank');
    expect(open.purpose).toBe('');
  });

  it('holds back first words that address an AI until one lives in the house', () => {
    const alone = firstTurnStartersFor({ hasAi: false });
    expect(alone.length).toBeGreaterThan(0);
    expect(alone.every((s) => !s.needsAi)).toBe(true);
    expect(firstTurnStartersFor({ hasAi: true })).toHaveLength(FIRST_TURN_STARTERS.length);
    expect(FIRST_TURN_STARTERS.find((s) => s.id === 'arrival-reflections').text).toMatch(/three independent reflections/);
  });

  it('is reachable from the shared models entry point', () => {
    expect(sharedModels.HOUSE_STARTER_KITS).toBe(HOUSE_STARTER_KITS);
    expect(sharedModels.SMALL_CONSTITUTION_V02).toBe(SMALL_CONSTITUTION_V02);
  });
});

describe('The doorways the hearth and the walkthrough share', () => {
  const ui = globalState.ui;

  beforeEach(() => {
    Object.assign(ui, {
      onboardingOpen: false,
      onboardingStep: 1,
      selectedStarterKitId: 'blank',
      welcomeAiOpen: false,
      welcomeAiTarget: null,
      composerDraft: '',
      composerDraftNonce: 0,
      housekeepingTab: 'house',
      activeHouseView: 'room',
      mobileNavOpen: true,
    });
  });

  it('opens the one Welcome an AI modal from anywhere, and closes the phone rail behind it', () => {
    openWelcomeAiModal();
    expect(ui.welcomeAiOpen).toBe(true);
    expect(ui.welcomeAiTarget).toBeNull();
    expect(ui.mobileNavOpen).toBe(false);

    const existing = { id: 'inh-doc' };
    openWelcomeAiModal(existing);
    expect(ui.welcomeAiTarget).toEqual(existing);
  });

  it('opens the walkthrough at a kit and a step', () => {
    openHouseOnboarding('study', 3);
    expect(ui.onboardingOpen).toBe(true);
    expect(ui.selectedStarterKitId).toBe('study');
    expect(ui.onboardingStep).toBe(3);

    closeHouseOnboarding();
    expect(ui.onboardingOpen).toBe(false);
    // Reopening without a kit keeps the one already chosen
    openHouseOnboarding();
    expect(ui.selectedStarterKitId).toBe('study');
    expect(ui.onboardingStep).toBe(1);
  });

  it('hands first words to the composer and returns to the room, every time', () => {
    ui.activeHouseView = 'constitution';
    ui.onboardingOpen = true;
    prefillRoomComposer('Here is what I hope we explore: ');
    expect(ui.composerDraft).toBe('Here is what I hope we explore: ');
    expect(ui.activeHouseView).toBe('room');
    expect(ui.onboardingOpen).toBe(false);
    expect(ui.composerDraftNonce).toBe(1);

    // The same words again still count as a new hand-off
    prefillRoomComposer('Here is what I hope we explore: ');
    expect(ui.composerDraftNonce).toBe(2);
  });

  it('opens Housekeeping on the tab asked for', () => {
    ui.onboardingOpen = true;
    openHousekeeping('ai');
    expect(ui.activeHouseView).toBe('housekeeping');
    expect(ui.housekeepingTab).toBe('ai');
    expect(ui.onboardingOpen).toBe(false);
  });
});

describe('Warm onboarding against the real server', () => {
  let app;
  let ron;
  let created;

  async function openHouse() {
    ron = createSessionClient(app);
    await signIn(ron, 'ron@example.com', 'Ron');
    created = (await (await ron.req('/api/houses', { method: 'POST', body: { name: 'Localhost Test', slug: 'localhost-test' } })).json()).house;
    return created;
  }

  beforeEach(async () => {
    await resetDbForTests();
    app = createServerApp();
  });

  it('forms the house at once and leaves it blank until the walkthrough writes something', async () => {
    const house = await openHouse();
    expect(house.slug).toBe('localhost-test');
    expect(house.fourSections).toEqual({ authorship: '', provenance: '', categories: [], housekeepingNotes: '' });
    expect(house.constitutions).toEqual([]);
    expect(house.rooms.map((r) => r.slug)).toEqual(['common-room']);
  });

  it('saves a starter kit’s drafts as the house’s own four sections', async () => {
    const house = await openHouse();
    const kit = getStarterKit('study');
    const res = await ron.req(`/api/houses/${house.id}`, {
      method: 'PATCH',
      body: { name: house.name, purpose: kit.purpose, fourSections: cloneKitSections(kit) },
    });
    expect(res.status).toBe(200);
    const reread = (await (await ron.req('/api/houses/localhost-test')).json()).house;
    expect(reread.purpose).toBe(kit.purpose);
    expect(reread.fourSections.categories).toEqual(['study', 'reflection', 'research']);
    expect(reread.fourSections.provenance).toBe(kit.fourSections.provenance);
  });

  it('ratifies the Small Constitution in two calls and hands it to an arriving AI', async () => {
    const house = await openHouse();
    const body = buildSmallConstitutionMarkdown({ founderName: 'Ron' });

    const proposed = await ron.req(`/api/houses/${house.id}/constitutions`, {
      method: 'POST',
      body: { title: SMALL_CONSTITUTION_TITLE, body },
    });
    expect(proposed.status).toBe(201);
    const draft = (await proposed.json()).constitution;
    expect(draft.version).toBe(1);

    const ratified = await ron.req(`/api/houses/${house.id}/constitutions/${draft.id}/ratify`, { method: 'POST' });
    expect(ratified.status).toBe(200);
    expect((await ratified.json()).constitution.isRatified ?? true).toBe(true);

    const reread = (await (await ron.req('/api/houses/localhost-test')).json()).house;
    const active = reread.constitutions.find((c) => c.version === 1);
    expect(active.status).toBe('ratified');
    expect(active.body).toContain('Ron may become procedural.');

    // The AI that arrives next reads it: this is the whole point of ratifying it up front
    const { inhabitant: ai } = await (
      await ron.req(`/api/houses/${house.id}/inhabitants/ai`, { method: 'POST', body: { name: 'Doc', hostKind: 'custom' } })
    ).json();
    const packet = await ron.req(`/api/rooms/${house.rooms[0].id}/packets`, {
      method: 'POST',
      body: { inhabitantId: ai.id, kind: 'arrival' },
    });
    expect(packet.status).toBe(200);
    const { markdown } = await packet.json();
    expect(markdown).toContain('## Active House Constitution');
    expect(markdown).toContain('We begin with belonging.');
    expect(markdown).toContain('Constitution: `v1`');
  });

  it('keeps @all, @here and @ai for the room: nobody may be named one', async () => {
    const house = await openHouse();
    const welcome = (body) =>
      ron.req(`/api/houses/${house.id}/inhabitants/ai`, { method: 'POST', body: { hostKind: 'custom', ...body } });

    for (const name of ['ai', 'All', 'HERE', 'Everyone', 'ais']) {
      const res = await welcome({ name });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/reserved for addressing the whole room/);
    }
    // A handle chosen by hand may not be one either, even under a fine name
    expect((await welcome({ name: 'Doc', handle: 'all' })).status).toBe(400);

    // An ordinary name that merely contains one is fine, and so is a derived handle
    expect((await welcome({ name: 'Allie' })).status).toBe(201);
    expect((await welcome({ name: 'Ai Wei Bot' })).status).toBe(201);

    // Nor may an existing inhabitant be renamed into one
    const { inhabitant } = await (await welcome({ name: 'Doc' })).json();
    const rename = await ron.req(`/api/inhabitants/${inhabitant.id}`, { method: 'PATCH', body: { name: 'Here' } });
    expect(rename.status).toBe(400);
    const handle = await ron.req(`/api/inhabitants/${inhabitant.id}`, { method: 'PATCH', body: { handle: 'AI' } });
    expect(handle.status).toBe(400);
    expect((await ron.req(`/api/inhabitants/${inhabitant.id}`, { method: 'PATCH', body: { name: 'Docent' } })).status).toBe(200);
  });

  it('calls every AI in the house with @ai, @all or @here', async () => {
    const house = await openHouse();
    const roomId = house.rooms[0].id;
    const ids = [];
    for (const name of ['Doc', 'Muse', 'Lumina']) {
      const res = await ron.req(`/api/houses/${house.id}/inhabitants/ai`, { method: 'POST', body: { name, hostKind: 'custom' } });
      ids.push((await res.json()).inhabitant.id);
    }
    let n = 0;
    for (const word of ['@ai', '@all', '@here']) {
      n += 1;
      const res = await ron.req(`/api/rooms/${roomId}/commands`, {
        method: 'POST',
        body: { commandId: `cmd-group-${n}`, type: 'turn.post', payload: { body: `${word} how is everyone?` } },
      });
      expect(res.status).toBe(200);
      const { turn } = await res.json();
      expect([...turn.invokedInhabitantIds].sort()).toEqual([...ids].sort());
    }

    // A name still calls just that one
    const solo = await ron.req(`/api/rooms/${roomId}/commands`, {
      method: 'POST',
      body: { commandId: 'cmd-solo', type: 'turn.post', payload: { body: '@Muse a word?' } },
    });
    expect((await solo.json()).turn.invokedInhabitantIds).toEqual([ids[1]]);
  });

  it('offers the group words in the first words that address an AI', () => {
    for (const id of ['arrival-reflections', 'read-constitution']) {
      expect(FIRST_TURN_STARTERS.find((s) => s.id === id).text).toMatch(/^@ai /);
    }
    expect(FIRST_TURN_STARTERS.find((s) => s.id === 'first-intention').text).not.toMatch(/@/);
  });

  it('keeps a starter kit out of a member’s hands: only a steward writes the house’s sections', async () => {
    const house = await openHouse();
    const invite = await (
      await ron.req(`/api/houses/${house.id}/invites`, { method: 'POST', body: { email: 'ada@example.com' } })
    ).json();
    const ada = createSessionClient(app);
    await signIn(ada, 'ada@example.com', 'Ada');
    await ada.req(`/api/invites/${invite.token}/accept`, { method: 'POST', body: { name: 'Ada' } });

    const kit = getStarterKit('creative');
    const res = await ada.req(`/api/houses/${house.id}`, {
      method: 'PATCH',
      body: { purpose: kit.purpose, fourSections: cloneKitSections(kit) },
    });
    expect(res.status).toBe(403);
  });
});
