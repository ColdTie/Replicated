# One Metanoia: the plan (2026-10-28, revised 2026-10-29)

Steve's direction for making Vessels, joining and playing together. The story side is in `story/STORY.md` (Copying,
The memory, Joining, Names, One Metanoia, Bases, the Vessel menu). Steps 1 to 3 are built; the rest is not.
Steps run in order; each ships on its own, verified (build, `npm test`, a playtest of its own, screenshots).

## Decided (Steve, 2026-10-28 and 2026-10-29)

- Making a Vessel takes some difficulty: the end goal of the designs is a computer chip, the Nous Chip (after the
  Supercomputer), and every new Vessel needs one, its mind. Vessels can be built anywhere you have the supplies; the
  Cems make it faster, and the Replicator and the Cems are one system (Thales copied the tenth Vessel before the Cems
  woke). A first try, a homeworld-only "Vessel Printer" building, was not what Steve meant and was replaced.
- A Vessel's price is fixed: a Nous Chip and 30 Ember (`drift.json cost`). It never rises ("the scarcity should not
  change").
- Everyone shares one galaxy. Every new player is handed a Vessel by a current player.
- Dropped (2026-10-29): the login of four letters and private numbers, and Vessel numbers (Thales 1, Steve 10, the
  next 11).
- Joining is by the family link (2026-12-22, replacing invites and emails): a device that opens it can play every
  Vessel; a new person picks one held asleep.
- The minds are back on (2026-10-29), so a copy born WAKE becomes itself at its first wake (see Now).
- The beginning is a memory for a new player; then its Vessel wakes where its maker made its body.
- Names are easy to change.
- A Vessel menu on Tab (and a small button): how many Vessels you have and where, your name, chat with other Vessels.
- Everyone can see each other. Later: more bases on the homeworld, because there will be too many people for one.
- Order (2026-10-29): joining and the memory first (Steve is one Nous Chip away from handing Vessels to Linda and
  Freya), then the Vessel menu, then seeing each other.

## Now (2026-10-29): the minds back on

- Migration `0014_mind_runs.sql` applied (the minds' heartbeat). `mind.json paused` false, the kit rebuilt, the `mind`
  function redeployed, the hourly away run (`cron` job 1) on again. The budget stays $0.50 a day on Haiku 5.5.
- Steve's four blank copies (all called "Steve II": one on LHS 1140 b, one on Gliese 12 b, two at Fomalhaut, made
  before the Nous Chip) become themselves at their first wake: a live wake when Steve lands there, or a long wake
  while he is away (about every 11 hours per copy).

## Step 1: the Nous Chip and the Replicator with the Cems (no database change) — built 2026-10-28 (CLAUDE.md session 24)

- `designs.json nouschip` (`place: "bed"`): the last of the Cems' designs, opened by the Supercomputer. The Cems print
  it on their bed; finished, it lies there until someone walks onto it, then it is carried (`traits.chips`;
  `src/entities/Chips.ts`, a counter at the top).
- The Replicator, on any world (its pad as before): a copy takes one chip and 30 Ember. WAKE or HOLD as before; the
  maker is scanned and free; the body prints beside the Replicator by the clock, also while nobody plays
  (`src/entities/Replication.ts`, `planet_states.data.replication`): 40 s with the world's Cems awake (quicker with
  their strain), 10 minutes without them. Its row's id is chosen when it begins, so it is made once.
- Thales no longer counts toward a world's six copies; `travel.json needCopy` is off (every copy needs a chip, so most
  worlds would have none to leave behind).
- Tests: the new `playtest-replicate`; `playtest`, `-become`, `-homeworld` copy with a chip and a short print.

## Step 2: joining by the family link (built 2026-12-22, CLAUDE.md session 35b)

One-time invites with emailed sign-in links were built first and dropped the same day: no emails, no passwords (Steve:
"Lets make it so anyone can log in to anyone elses").

1. The family link (`?family=<code>`, on the journal's HERE page) lets a device in once, without an account.
2. The home screen has a card for every player, and one for every Vessel held asleep. Anyone can pick any.
3. Picking a sleeping one wakes it as a new player's, where it was made. Then the memory and the awakening (Step 3).

Database: migrations 0020 and 0021 (`family_links`, `family_link()`, `join_family()`, `wake_held()`,
`private.replace_family_link()`). Test: `tools/playtest-family.mjs`.

## Step 3: the memory and the awakening (built 2026-12-23)

As built: `src/core/memory.ts` (a `LocalStore` of its own per Vessel, `replicated.memory.<id>`, which takes the place of
the session's store until the memory ends), `src/scenes/planet/Awakening.ts`, `src/fx/remembered.ts`,
`src/data/memory.json`. No database change: `traits.woke` and `traits.heard` carry the news. SKIP MEMORY asks once
(WAKE NOW?). A Vessel also wakes with the Cems aboard, as the beginning leaves it.

- A new player's first login plays the memory: the beginning (`Tutorial.ts`, as it is) on a private copy of the
  homeworld at its founding and on Gliese 12 b, saved only on that device (its own `LocalStore` key), so nothing in the
  shared galaxy moves. A reload goes on where it was. SKIP (top right) ends it at any time. It looks and sounds
  remembered: a soft gold wash, a wider, softer vignette, quieter sound with the high end taken off.
- When the stars open in the memory (or on SKIP), it fades to gold, and the Vessel wakes for real where its maker made
  its body (today's `playHeldWake`), beside its maker if they are there, fully grown, with the stars open
  (`traits.tutorial` step `open`, grown 5).
- The awakening: the town's lights flare, the copies on that world walk over, a chord; then the new player names
  itself ("WHO ARE YOU?", `askName`); a title card with its name. Every other player sees a notice on their next
  landing ("<NAME> HAS WOKEN ON <WORLD>"), and in the menu's chat once Step 4 exists.
- A woken copy is celebrated too when it steps out of the Replicator, smaller: its town's copies gather, a chord.
- Tests: a new `playtest-memory` (the memory writes nothing to the galaxy, SKIP, a reload mid-memory, the waking where
  the maker is, grown, the naming, the celebration).

## Step 4: the Vessel menu (Tab, or a small button by the speaker) (built 2026-12-24)

As built: one panel with the journal (`src/ui/journal.ts`), CHAT in `src/core/chat.ts`; the live channel (migration 0022)
carries who is playing and a word that a message was sent, the messages are read from the table; without the channel
the chat looks every few seconds.

- Tab opens it in place of the journal; the journal becomes one of its pages (I still opens it). Opening it pauses
  your play: your Vessel stands still and is safe while the shared world goes on.
- VESSELS: how many you have (the Vessels you made: woken, held, and those handed to a player) and where each is;
  then every Vessel of the Metanoia, with its name and world, and who is playing now.
- NAME: change your name at any time (`GameStore.renameSelf`).
- CHAT: write to any Vessel. A message travels at light speed on the travel scale (2 s per light year; instant on the
  same world); talking faster than light comes later with a SCUT communication device. Built on the `messages` table
  (since migration 0001: `sent_at`, `arrives_at`), with new messages shown live through a Supabase live channel (part
  of supabase-js: no new dependency). Players only for now: the copies have their talk box and letters.
- JOURNAL: what the copies here remember, as today.
- Keyboard, mouse, touch and gamepad. Tests: a new `playtest-menu`.

## Step 5: seeing each other (built 2026-12-25)

- One live channel per world (`world:<galaxy>:<star>:<planet>`, members only, migration 0023): each player says where they
  are up to five times a second while they move near another, once a second when far, every two seconds when still.
  The others draw their body, light and name, gliding between those words; they walk, dash and swing; nobody can hurt
  anyone. Down in the warren they see each other too.
- The copies: one game runs them (someone up here before someone in the warren before someone in a menu, then who came
  first) and says where they are three times a second; in the others they only follow. When it leaves, the next takes over.
- Saves: a game sends only what it changed and takes up what the others changed (`src/core/merge.ts`, the database's
  `merge_planet_state`), so nobody's gathering or building is overwritten.
- One Vessel is played on one device at a time: opened a second time, the first one rests (PLAY HERE takes it back).
- Creatures, storms and wildlife stay each player's own.
- Tests: `tools/playtest-players.mjs` (two pages on one world), `tools/check-merge.mjs`.

## Later: more bases on the homeworld

A landing picks a base; a new base opens when one fills. Planned when the player count calls for it.

## Steve's answers

2026-10-28:
1. The memory is the whole beginning (the printer, the trip to Gliese 12 b, the Cems, three designs), with a skip.
2. The name is chosen at the real waking (not in the memory).
3. Chat travels at light speed on the travel scale (instant on the same world). Talking faster than light comes later:
   a SCUT communication device.
4. (Dropped 2026-10-29 with the letters-and-numbers login: Steve's letters COLD, a giver picking a new player's.)
5. Linda and Freya's galaxy is backed up and retired; Steve hands them Vessels once he has a Nous Chip to make one.

2026-10-29:
6. A new player opens the family link and picks a Vessel held asleep: no email, no password (2026-12-22).
7. The minds back on, rather than copies becoming themselves by the game's own rules.
8. Joining and the memory before the Vessel menu.
