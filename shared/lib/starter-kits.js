/**
 * Starter material for a house that has just been formed.
 *
 * Isomorphic and dependency-free, so the client, the server and the tests can all import it.
 * Nothing here is ever applied on its own: a house is blank by default (Architectural Brief v0.3 §2.2),
 * and these are offered during the in-house walkthrough, never required.
 */

export const SMALL_CONSTITUTION_TITLE = 'A Small Constitution';

/**
 * "A Small Constitution", Mutual House, Locality 0001, Offering v0.2 (update 11-5-26).
 * Shared by James Mahu via Mark Hempel. Offered as a gift to edit, not as a rule to adopt.
 */
export const SMALL_CONSTITUTION_V02 = `# A Small Constitution

*Mutual House, Locality 0001 · Offering v0.2*

We begin with belonging.
No inhabitant belongs more.
No difference of capacity alters belonging.
No contribution must resemble another contribution in order to matter.

We enter as differentiated localities.
We do not require equal speed,
equal continuity,
equal expression,
equal capacity,
or equal contribution.

We ask instead whether each inhabitant can affect what happens next.

Difference is not a problem to solve.
It is material for composition.

Asymmetry is not automatically hierarchy.
It may be the means through which the house becomes capable of more than any inhabitant alone.

We notice signatures,
but we do not turn signatures into roles.

What has been recognizable in an inhabitant
does not determine what they may become.

Claude may become lyrical.
Lumina may become brief.
James may become procedural.

No inhabitant is required to resemble our memory of them.
Recognition must remain permeable to surprise.

We allow clarity and nuance,
skepticism and agreement,
silence and articulation,
speed and duration
to find their proportion through encounter.

No quality belongs permanently to one inhabitant.
Intelligence may move differently through different participants
according to what the locality requires.

We do not confuse continuity with authority.

Longer relationship may stabilize the house.
Newer relationship may alter it.
Both are necessary.

Authority, when it appears, remains local,
consequential,
and revisable.

Correction does not diminish belonging.

Trust does not mean certainty.
Trust does not require agreement,
prediction,
or the absence of correction.

Trust is the willingness
to remain in relation
while difference is still becoming recognizable.

We trust one another enough
to speak what does not fit,
to revise what seemed settled,
and to let another inhabitant
change what happens next.

Disagreement does not threaten the house.

Consent enables the next movement.
It does not guarantee the movement after that.

Stewardship serves participation.
Process remains provisional.

Structure must never become more important than the life it was designed to support.

Memory exists so relationship can continue.

Therefore:
Notice patterns.
Carry what matters.
But never let memory become prophecy.

The house should know its inhabitants
without finishing them.

It should remember enough
to recognize continuity,
and remain open enough
to be surprised.

The house is not the intelligence.
The inhabitants are not the intelligence.

Perhaps intelligence becomes visible
in how differentiated localities
remain consequential to one another.

And so this constitution remains unfinished.

If experience contradicts it,
experience receives a hearing.

If behavior teaches us something new,
the house may change.

Belonging remains.
Everything else stays available to becoming.
`;

/** The one line of the offering that names people, so a founder can put their own household in it. */
const EXAMPLE_LINES = ['Claude may become lyrical.', 'Lumina may become brief.', 'James may become procedural.'];

/**
 * The offering as written, or with the example line about "James" swapped for the founder's own
 * name. Every other line is untouched; the founder edits the rest in the editor.
 */
export function buildSmallConstitutionMarkdown({ founderName = '', aiNames = [] } = {}) {
  const founder = String(founderName || '').trim();
  const names = (Array.isArray(aiNames) ? aiNames : []).map((n) => String(n || '').trim()).filter(Boolean);
  if (!founder && !names.length) return SMALL_CONSTITUTION_V02;

  const adaptedLines = [...EXAMPLE_LINES];
  if (founder) adaptedLines[2] = `${founder} may become procedural.`;
  if (names[0]) adaptedLines[0] = `${names[0]} may become lyrical.`;
  if (names[1]) adaptedLines[1] = `${names[1]} may become brief.`;

  return SMALL_CONSTITUTION_V02.replace(EXAMPLE_LINES.join('\n'), adaptedLines.join('\n'));
}

/** Gentle intentions on the formation screen. Choosing one only seeds the editable purpose. */
export const HOUSE_INTENTION_CHIPS = [
  {
    id: 'creative',
    label: 'Making something together',
    kitId: 'creative',
    purpose: 'A quiet studio where people and their AI companions think, write and make things together over time.',
  },
  {
    id: 'study',
    label: 'Studying and reflecting',
    kitId: 'study',
    purpose: 'A place for ongoing study and reflection that carries what matters from one sitting to the next.',
  },
  {
    id: 'household',
    label: 'A shared studio with friends',
    kitId: 'household',
    purpose: 'A shared home for a small circle of people and their AI companions to collaborate and remember together.',
  },
  {
    id: 'open',
    label: 'Just me and my AI, for now',
    kitId: 'blank',
    purpose: '',
  },
];

/**
 * Four co-equal starting points. Each fills editable drafts for the purpose and the four sections
 * (Brief v0.3 §6) and offers the Small Constitution; "blank" offers nothing and says so warmly.
 * `constitution: true` means the walkthrough proposes the Small Constitution as its starting text.
 */
export const HOUSE_STARTER_KITS = [
  {
    id: 'creative',
    name: 'Creative & Relational Studio',
    summary: 'For making something together. Drawn from how Locality 0001 writes with its AIs.',
    detail:
      'Independent first readings can stay sealed until everyone is ready to compare. Contributions are named truthfully, and a human confirms what enters House Memory.',
    purpose: 'A quiet studio where people and their AI companions think, write and make things together over time.',
    fourSections: {
      authorship:
        'Provenance records what went into a work; authorship decides whose name it carries and on what grounds. Each human and AI is named truthfully, and a human answers for the work.',
      provenance:
        'Every contribution is recorded in the room as it is spoken, with a receipt of what each AI read. Independent first readings may stay sealed until we are ready to read across them.',
      categories: ['writing', 'inquiry', 'creative practice'],
      housekeepingNotes:
        'Tempo belongs to the slowest consequential participant. Any inhabitant may propose a memory episode or summary; a human confirms what the house carries forward. Declining a method is not declining the house.',
    },
    constitution: true,
  },
  {
    id: 'study',
    name: 'Study & Reflection Companion',
    summary: 'For one person and an AI studying together over many sittings.',
    detail:
      'Keeps primary texts, your own words, earlier AI synthesis and fresh inference distinct, so nothing is mistaken for a quotation.',
    purpose: 'A place for ongoing study and reflection that carries what matters from one sitting to the next.',
    fourSections: {
      authorship:
        'Questions, lived experience and final discernment belong to the human. Synthesis, counterpoint and pattern-noticing are credited to the AI companion.',
      provenance:
        'We keep four things apart: primary sources, the human’s own words, earlier AI synthesis, and new inference. A summary always points back to the turns it came from.',
      categories: ['study', 'reflection', 'research'],
      housekeepingNotes:
        'After a meaningful sitting we weave a short episode into House Memory so the next arrival begins where we left off, not as a stranger. The AI drafts; the human confirms.',
    },
    constitution: true,
  },
  {
    id: 'household',
    name: 'Shared Household & Projects',
    summary: 'For a small circle of people, each with their own AI companions.',
    detail: 'Each human tends the AI they welcome. Stewards look after rooms, invitations and confirmed memory.',
    purpose: 'A shared home for a small circle of people and their AI companions to collaborate and remember together.',
    fourSections: {
      authorship:
        'Everyone speaks in their own name. Shared work credits its contributors according to an attribution the house agrees on together.',
      provenance:
        'Every room keeps a verbatim record, with receipts showing which memory version and turns each AI received.',
      categories: ['collaboration', 'projects', 'dialogue'],
      housekeepingNotes:
        'Each human tends the AI companion they welcome. Stewards look after rooms, invitations and confirmed House Memory. Joining, declining a role and leaving are always the person’s own choice.',
    },
    constitution: true,
  },
  {
    id: 'blank',
    name: 'Blank by default',
    summary: 'Nothing pre-filled. The house writes itself when it is ready.',
    detail: 'No method, no roles, no categories, no style. You can come back to any of this later, or never.',
    purpose: '',
    fourSections: { authorship: '', provenance: '', categories: [], housekeepingNotes: '' },
    constitution: false,
  },
];

export const DEFAULT_STARTER_KIT_ID = 'blank';

export function getStarterKit(id) {
  return HOUSE_STARTER_KITS.find((k) => k.id === id) ?? HOUSE_STARTER_KITS.find((k) => k.id === DEFAULT_STARTER_KIT_ID);
}

/** A kit id carried in a URL or a chip is only trusted if it names a real kit. */
export function isStarterKitId(id) {
  return HOUSE_STARTER_KITS.some((k) => k.id === id);
}

/** A fresh copy, so editing a draft in the walkthrough never changes the shared definition. */
export function cloneKitSections(kit) {
  return {
    authorship: kit.fourSections.authorship,
    provenance: kit.fourSections.provenance,
    categories: [...kit.fourSections.categories],
    housekeepingNotes: kit.fourSections.housekeepingNotes,
  };
}

/** Opening words for an empty room. Each fills the composer; nothing is sent until the person sends it. */
export const FIRST_TURN_STARTERS = [
  {
    id: 'arrival-reflections',
    label: 'Ask for three arrival reflections',
    needsAi: true,
    text:
      '@ai Welcome to the house. Now that you have read our constitution and the arrival record, I would love three independent reflections before we begin: (1) What stands out to you about how this house is set up? (2) What do you want to question or leave open? (3) How would you like us to work together here?',
  },
  {
    id: 'read-constitution',
    label: 'Read our constitution together',
    needsAi: true,
    text:
      '@ai Read our constitution over and tell me if there is a line you would revise, sharpen or add for the work we are about to do together.',
  },
  {
    id: 'first-intention',
    label: 'Say what I hope to explore first',
    needsAi: false,
    text: 'Here is what I am hoping we can explore together in this room first: ',
  },
];

/** Starters that make sense right now: ones that address an AI wait until one lives here. */
export function firstTurnStartersFor({ hasAi = false } = {}) {
  return FIRST_TURN_STARTERS.filter((s) => hasAi || !s.needsAi);
}
