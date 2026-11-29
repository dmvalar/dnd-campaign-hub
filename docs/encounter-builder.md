# Encounter builder

The encounter builder helps you create balanced combat encounters with live difficulty calculation. You can use it as a standalone tool, embed it inside a scene, or generate random encounter tables for hexcrawl and overland travel. For system-level behavior, SRD integration, and encounter spawning/spawn-to-map workflows see [Encounter System](encounter-system.md). For map placement and map-related workflows see [Map Manager & Views](map-manager.md).

## Create an encounter

1. Open the Command Palette and run **Create New Encounter**.
2. Fill in the fields:
   - **Encounter Name** — a descriptive title.
   - **Include Party Members** — toggle this to factor party stats into difficulty and save selected PCs into the encounter. When disabled, the encounter loads into the Combat Tracker without auto-adding the campaign party.
   - **Party** — select a party from the Party Manager. Individual members can be toggled with checkboxes.
   - **Use Color Names** — when enabled, duplicate creatures get color suffixes (for example, "Goblin (Red)") instead of numbers.

### Add creatures

Use one of two methods to populate the encounter:

- **Add from Vault** — search the bestiary (`z_Beastiarity/` folder and Fantasy Statblocks plugin). Set the count and select **Add**.
- **Add Custom Creature** — enter a name, count, HP, AC, and CR manually.

Each creature in the list shows its stats and has toggles for **Friendly** (adds it to the party side) and **Hidden** (hidden from players in the Combat Tracker). Select the rename button to create a copy of the creature note and map token under a new name.

### Difficulty display

A live-updating card shows:

- **Difficulty badge** — color-coded rating from Trivial to TPK Risk.
- **Estimated rounds** to resolve the encounter.
- **Stats grid** — party versus enemy HP pool, average AC, total DPR, hit chance, and effective DPR.
- **Three-round analysis** — projected HP remaining after three rounds of combat.
- **Action economy adjustment** — DPR modifier when creature counts are heavily skewed.
- **Survival ratio** — the core metric comparing how many rounds the party survives versus how many rounds the enemies survive.

3. Select **Create Encounter**.

The plugin creates an encounter note in `z_Encounters/` (or the campaign encounters folder) with YAML frontmatter, action buttons, a difficulty widget, a creature table, and a GM Notes section. The encounter is also saved to the Party Manager.

## Difficulty calculation

The builder uses a survival-ratio system rather than XP thresholds:

| Rating | Survival ratio | Meaning |
| --- | --- | --- |
| Trivial | 4.0 or higher | Enemies fall in one round |
| Easy | 2.5–4.0 | Party wins comfortably |
| Medium | 1.5–2.5 | Fair challenge |
| Hard | 1.0–1.5 | Party may take significant damage |
| Deadly | 0.6–1.0 | Risk of party member death |
| TPK Risk | Below 0.6 | Total party kill likely |

### Stat sources

The builder resolves creature stats in priority order:

1. **Manual overrides** from the modal fields.
2. **Statblock parsing** from vault notes — reads frontmatter `hp`, `ac`, traits, actions, bonus actions, reactions, and legendary actions. It estimates DPR from attacks, multiattack, recharge abilities, and action budgets.
3. **CR-based table** from the DMG (CR 0–30) as a fallback.

Party stats come from the Party Manager when available. Otherwise the builder uses a level-based model: base HP = 8 + 5 per level, base AC = 12 with increases every four levels, base DPR = 8 + 2.5 per level.

The estimate also accounts for common combat-impacting traits such as resistance, immunity, Pack Tactics, Reckless Attack, Surprise Attack/Ambusher-style burst damage, and legendary action economy. These values are still estimates, but they make mixed creature encounters less misleading than CR-only math.

### Action economy

When one side outnumbers the other by more than 2:1, the builder adjusts DPR by ±25% to account for action economy advantages.

### Trap integration

Traps contribute DPR and AC (but not HP) to the enemy side. Threat level modifiers scale trap damage: setback ×0.75, dangerous ×1.25, deadly ×1.5.

## Encounter code block

Embed an encounter widget in any note using the `dnd-encounter` code block:

````
```dnd-encounter
[[path/to/Encounter.md]]
```
````

The widget shows the encounter name with a difficulty badge, a stats row (party count, level, enemy count, estimated rounds), and a creature summary. Common buttons include:

- **Run Encounter** — loads the encounter into the Combat Tracker.
- **Add to Active Encounter** — adds this encounter's creatures to the encounter currently loaded in the Combat Tracker. This is useful for reinforcements or staged combats.
- **Save Combat** — saves the current tracker state for this encounter.
- **Resume Combat** — appears when a saved combat state exists.
- **Edit** — opens the encounter builder modal.

When adding reinforcements, colors are allocated against all creatures already in the tracker and the entire incoming group. For example, adding a Goblin when Goblin (Red) and Goblin (Green) are present gives the new one Goblin (Blue). Existing labels are preserved. The tracker’s **Add Creature** dialog also offers **Use Color Names**; numbered naming remains available for encounters that use it. Additional colors stay unique after the named palette is exhausted.

### Add participants from a battle map

With an encounter loaded in the tracker, place or duplicate a creature, NPC or player token. A confirmation asks whether to add it to that encounter. Accepting assigns the token’s border color and links its instance to the tracker participant. An existing player character is linked rather than added twice. Declining leaves the token on the map without changing initiative.

The first accepted token can link an unlinked battle map to the active encounter. A map linked to another encounter does not add tokens to the wrong tracker. Use **Link Encounter → Active** to explicitly move the active combat to another battle map; use **Unlink Encounter** to release the link. Loading a map, undoing map edits and importing tracker tokens do not open placement confirmations.

**Import Encounter Tokens** and the tracker’s **Place on Map** action reuse exact instance links, including after initiative reordering. Use **Save Combat** and **Resume Combat** to retain colors and links between sessions. Token additions join the running tracker; saving the encounter note remains a separate action where offered.

Right-click a token to see its instance name at the top of the menu. **Open Note in New Window** opens its linked monster, NPC or player note in a separate Obsidian window on desktop; mobile opens a new tab. If the note cannot be resolved uniquely, the action is unavailable rather than opening an unrelated same-name note.

## Edit or delete an encounter

- Run **Edit Encounter** from the Command Palette while viewing an encounter note. The modal pre-fills all fields including creatures, party selections, and difficulty data.
- Run **Delete Encounter** to remove the encounter note. A confirmation modal appears.

## Random encounter tables

Random encounter tables let you generate level-appropriate encounters by environment for hexcrawl travel or overland exploration.

### Create a table

1. Open the Command Palette and run **Create Random Encounter Table**.
2. Fill in the fields:
   - **Campaign** — auto-detected from the current note.
   - **Table Name** — a descriptive title.
   - **Environment** — select from 11 types: Arctic, Coastal, Desert, Forest, Grassland, Hill, Mountain, Swamp, Underdark, Underwater, or Urban.
   - **Party Level** — slider from 1 to 20.
   - **Party Size** — slider from 1 to 8.
   - **Table Entries** — the die to roll: d4, d6, d8, d10, d12, or d20.
3. Select **Create**.

The plugin fetches SRD monsters filtered by environment and CR range, then generates entries with a weighted difficulty distribution (Easy, Medium, Hard, Deadly).

### Encounter table code block

Embed a table widget in any note using the `dnd-encounter-table` code block:

````
```dnd-encounter-table
[[path/to/Table.md]]
```
````

The widget renders the table name, environment badge, stats row, a markdown table of roll results, and a **Roll Encounter** button that randomly selects and highlights a result.

### Reroll individual entries

Run **Reroll Encounter Table Entry** to open a modal that shows each table row with a reroll button. The plugin generates a replacement encounter excluding the current monsters and updates the table.

## SRD API

The encounter system uses the D&D 5e API (`dnd5eapi.co`) to fetch monster data. Results are cached in memory during the session. The environment mapping covers approximately 330 SRD monsters across 11 environments. See [Encounter System](encounter-system.md) for the SRD client and import details.
