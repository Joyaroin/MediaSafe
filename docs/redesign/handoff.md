# MediaSafe redesign: handoff spec

## Replaced by #722

[Spec #722](https://github.com/Joyaroin/MediaSafe/issues/722) replaces these parts of sections 8.1
and 8.2, Tonight and Coming up. Where it and they differ, the spec wins; its visual reference is
[`design/tonight/`](../../design/tonight/). Its sub-issues build it, so read the code for how much
of it is there.

- **The heading:** *Tonight* with the reader's date under it, above the card and no longer over its
  artwork, with no black scrim.
- **The pick:** one rule (`tonight-pick.ts`), a film included, not listed again below. A Not started
  show is the pick as soon as nothing is being watched, not on the next load.
- **The pick's card:** the title's wide picture, or its poster where there is none or it fails to
  load (#852), never an episode's still; dark in both
  themes; its own shade, name sizes and height (spec sections 3 and 9).
- **The lists:** *Keep watching* shows every one of its titles, and *Been a while* has a heading of
  its own, which opens and closes it. *Also ready* and its *See all N* are gone.
- **Desktop:** from `xl:` the right column holds *Coming up* alone, and the lists are under the card.
- **Coming up:** one list of episodes and films by date.
- **Start something new:** films and shows on one shelf of posters without ticks, in place of the
  films' rows and the *Not started* group and its *See all*.
- **A row:** at least 92px, a 48px poster, the episode's length on its line, and one bar with
  "1 of 10" for the season in place of the count.
- **Undo:** a mark on the card or a row offers it in the app's shared message, up once the save
  lands, for the *Undo* window (6 seconds, now timed in `library/action-toast-store.ts`), and never
  over the pick's buttons (spec section 8). The ring that drains round the tick, `HeldControl` and
  the *Undo* in the card and the row, which sections 11 to 11.3 describe, are gone, and
  `UNDO_WINDOW_MS` and `undoable` with them. The ring that closes round a tick held on a title page
  (§11.3) stays.
- **The next dates:** *Coming up* is the first 5 within 21 days, each show once, films included,
  with *All dates*; after the lists on every size, and from `xl:` a column beside them.
- **How long have you got?** The choice applies when the last held mark ends. *Any length* is
  restored on a fresh load or after pressing Tonight's own tab.
- **Not tonight:** the pick is put away until 05:00 in the device's time zone. *Undo* takes back
  that press and *Bring back* returns the titles put away on Tonight.
- **Where to watch:** the pick's first service, and each *Keep watching* row's logo, asked for
  after the screen has painted, with JustWatch's credit at the foot (spec section 9).

## Replaced by #706

[Spec #706](https://github.com/Joyaroin/MediaSafe/issues/706) replaces these parts of sections 8.6
and 8.7, the title page. Where it and they differ, the spec wins; its visual reference is
[`design/title-page/`](../../design/title-page/). Its sub-issues build it, so read the code for how
much of it is there.

- **The top:** TMDB's wide picture over the title's colour, in place of the softened poster on a
  260px band. The poster hangs from the top of its row and the words sit at the row's foot: the
  name, one line, then the state, with the progress bar no longer among them. The scrim is measured
  from the words, and the state sits on it with no backing of its own. A name takes up to three lines
  below `lg:` and two from there.
- **A name's size:** below `lg:`, as large as lets its longest word fit beside the poster, from
  1.625rem up to Title size, and always 1.625rem over 26 characters. From `lg:` it stays at Title
  size.
- **The line under the name:** a show's also counts its seasons, "Series · 2 seasons · 2022", and a
  film's length is in hours and minutes, "Film · 1994 · 2 h 34 min".
- **The state:** a menu on the state itself, in place of the tag and the icon button for more.
- **Under the main button:** where to watch on one line, then progress (the bar, then *3 of 10 in
  season 2, 7 episodes left in all*), then the synopsis with up to three genres. From `lg:` they line up with the poster's left edge. Where to watch is no longer a
  section after the synopsis, and its JustWatch credit moves under the cast.
- **Cast:** headed *Cast* when there is no crew to name. A film's faces stay a row at every width,
  wrapping from `lg:`.
- **Seasons and episodes:** each season's button says how far you are, and each episode says when it
  aired and how long it is. The season is headed by its name, with *Mark season*, or *Mark the rest*,
  beside it. A title you haven't added shows its seasons and episodes the same way, with nothing to
  mark: no counts, no ticks, no *Mark season*, no up next line and no watch menu.
- **The up next episode** has a coral line, and the words "Up next" are for screen readers only.
- **An episode that hasn't aired** shows *Tomorrow*, or *In 5 days* for 2 to 14 days, where the tick
  would be, and nothing there when it is further off. Its date is under its name.

## Replaced by #638

[Spec #638](https://github.com/Joyaroin/MediaSafe/issues/638) replaces these decisions. Where it and
this document differ, the spec wins; its visual reference is [`design/refined/`](../../design/refined/).

- **Colour:** black and coral, with coral as an accent, in place of warm charcoal greys with no accent
  colour. The values are the spec's section 1, declared in `app/globals.css` (#639; #650 takes a
  recorded watch and the banners off the accent).
- **Errors:** every error has a `danger` line, a warning sign in `danger` and words in `text`,
  in place of the outlined panel with no alarm colour. Its own main button is solid `text`, not
  coral. A destructive button or menu item keeps `text` words, with a `danger` line or icon.
  No text is set in `danger` (#641). The did-not-start page gets the solid button only, and the
  offline banner stays plain `text` and `ground`. #659 changed the wording of a failed answer on
  Welcome and of an import that stopped, so for those two the app is right and the states board is
  not.
- **Selection:** a fill, in place of the outlined selection: `sunk` for a segment or the sidebar's
  current item, `text` with `ground` words for a chip, and on the phone bar the coral icon alone. A
  picked poster keeps its outline. Keyboard focus is a 2px `text` ring, 3px out; a field keeps its
  inset line. Nothing is underlined (#642).
- **Changing screen:** below `lg:`, a slide along the bar's order, and to and from a list,
  Settings, import and deleting the account, in place of the one fade. A title still fades, unless a
  poster is growing into it, and so does every change from `lg:`. A trial until Adham has seen it (#649).
- **Opening a title:** a pressed poster grows into the title page's, from Library, You, Tonight's
  rows and Coming up, in place of section 2's poster morph. Lists, Search and the featured card
  only fade, and with reduced motion nothing grows. A trial until Adham has seen it (#647). Below
  `lg:` nothing else moves while it grows, and the title page's poster sits where the loading screen
  draws it (#699).
- **Type:** Instrument Sans everywhere, in place of Instrument Serif titles and the italic serif
  finish line. Headings, screen titles and numerals are weight 650 at 0.8 of the sizes below (#644).
- **App icon:** the safe dial, coral on near-black, in the same fixed colours in dark and light, in
  place of the framed bar that read `--color-accent`. `app/icon.svg` and the mark in
  `app/press-mark.tsx` each draw it, the touch icon is that mark with square corners, and
  `tests/manifest.test.ts` holds all three to one drawing (#643).
- **How far you are:** Tonight's watched segments, You's heatmap (from `sunk` to coral) and an inset
  line round the up next episode are coral, in place of `text`, a ramp from `hair` to `text` and the
  plate line. Progress bars on posters stay white (#640).
  A season whose segments would be under 4px wide on Tonight's row is one bar instead (#674).
- **Movement:** a marked tick draws itself (#645), so section 11.2's *Mark from a row* no longer
  pops: `check-pop` is gone. On Tonight a finished pick is tossed aside and the next rises from
  behind it, as is one a mark has moved past the time choice (#771), and a finished season's segments join over `--dur-travel` before a light runs once
  along the bar (#648). With reduced motion the result shows at once. The spec's section 7 also
  brings a slide between screens back below `lg:`, on trial, in place of no directional slides.
- **Tilt:** gone. Under a mouse a poster in a grid, rail or shelf lifts 7px instead, with a soft
  shadow, in place of the tilt and the hover glow. The shadow is in the title's own colour in Library
  and on You, and plain in Search and lists: black in light and very faint in dark, as for
  a title without a colour. Nothing lifts on touch or with reduced motion (#646).

## Shared Undo from #706

[Section 6 of #706](https://github.com/Joyaroin/MediaSafe/issues/706) governs shared Undo on
title pages and lists (§§8.5–8.7), after painting (§11.3) and on Tonight (§8.1). The latest press
owns one bar above failed saves. It clears the phone tabs and the desktop Library selection bar. On
Tonight it stands at the top of the screen when it would cover the pick's buttons (#770).

Its look is `design/undo/` (#857): a card with the title's poster, the title over what happened, a
coral *Undo*, and a line along the foot that runs out with its time. It slides in from the edge it
stands at.

## Also changed

No note above covers these. Where they and the sections below differ, the app is right.

- **Colour:** there is a ninth token, `sunk` (`app/globals.css`). Quiet buttons, quiet pills, quiet
  icon buttons (`app/buttons.ts`) and loading blocks are filled with it, where §§5, 6 and 9 say
  `raised` or `hair`.
- **Empty states:** the buttons §§8.1 and 8.2 call "outlined" are quiet buttons
  (`errors/recovery-buttons.ts`).
- **Accent names:** `RECORDS_A_WATCH` and `LIVE_EDGE_OF_THE_RECORD` are gone.
  `app/accent-meaning.ts` has `THE_BUTTON_REGISTER`, `HOW_FAR_YOU_ARE` and `WHERE_YOU_ARE`.
- **Settings:** the *Data* group also has the *Last watched* link (`settings/page.tsx`).
- **You** also has *Shows* and *Films* rails (`you/you-surface.tsx`), and shows the account's picture
  in place of the initials when there is one (`you/you-hero.tsx`).
- **Section 16:** "Nothing here has run inside the app" was true on 11 October, before the build.

Written 11 October 2026 against `main` at `efb4b59`. Design name: **Charcoal**.

> **Status: built.** The redesign shipped in PRs #419 to #424 and later work. Some files this
> document names have changed since: the featured entry is now computed in
> `app/(signed-in)/up-next/tonight-pick.ts`, not `tonight-surface.tsx` or
> `up-next-episode-rail.tsx`; `BAND` shipped, and the old wash (`WASH` and the `--tint*` tokens) was
> removed (#398, #400); `LandingPager`, `rememberedPage` and `keepPage` were retired with the
> navigation slice. Read the code, not this document, for how things are now.

This is the whole redesign in one place: the visual system, every screen, the states, the motion, and a build order. It is written to be handed to Claude Code working in this repository.

## 1. How to use this

1. **File it the way this repo works.** `CLAUDE.md` says work is a `Spec:` issue whose slices are native sub-issues with `## Parent`, `## What to build`, `## Acceptance criteria` and `## Blocked by`. Section 14 is already cut into slices in that shape. Create the spec issue from sections 2 to 4 and one sub-issue per slice.
2. **Look at the reference before building a screen.** `docs/redesign/reference/` holds every final board twice: a `.png` to look at and a `.html` with inline styles to read exact sizes, spacing and colours from. The HTML is static mock-up markup, not code to copy, and its accessible names are examples; section 12 and each screen's accessibility notes are the rule. Section 15 indexes it.
3. **Hex values in this document are the source of truth for colour.** The boards were drawn in hex; `app/globals.css` declares `oklch()`. Any `oklch()` string that resolves to the listed hex within one step per channel is correct.
4. **Where the boards and this document disagree, this document wins.** The boards were drawn by hand and are not perfectly consistent with each other. Section 4 lists every place they differ from the build on purpose.
5. **Do not work around a failing test.** This codebase holds its design system in tests (`tests/contrast.test.ts`, `tests/corners.test.ts`, `tests/accent-sweep.test.ts`, `tests/plate-line.test.ts`, `tests/nav-transitions.test.ts` and others). Section 13 says which ones the redesign keeps green untouched and which it changes on purpose. If a test fails that section 13 does not mention, stop and ask.
6. **The error discipline in `AGENTS.md` is unchanged.** Empty and failed stay structurally separate, errors are placed by blast radius, and every user-facing string is a plain sentence. The redesign redraws those surfaces and changes none of their rules. The few wording changes are named in sections 3 and 8.
7. **Section 3's open questions each say what to do until the owner answers.**

## 2. What changes and what stays

**Changes**

- Colour: warm charcoal greys, no accent hue. The only colours on screen are artwork (the title tint) and danger.
- Type: Instrument Serif for titles, Instrument Sans for everything else, replacing Archivo.
- Navigation: five destinations instead of four. Coming up becomes its own tab; the Up next destination is renamed **Tonight** and loses its two-page pager.
- Tonight leads with one featured episode over artwork, then a single "Also ready" list.
- Emphasis without colour: **filled** means the one main action or a recorded watch, **outlined** means selected, plain or dim is everything else.
- A new band colour derived from the poster, with a contrast floor for text over artwork.
- New motion: the mark button becomes its own tick, a visible Undo ring, rows that travel to the tab they now belong to, and two gestures.

**Stays**

- Existing routes, data access (one read gains a field, section 8.5), caching, auth, the error discipline and all copy not named here.
- Token names. `ground`, `raised`, `hair`, `text`, `dim`, `accent`, `accent-ink`, `danger` keep their names and their one declaration site.
- The three accent meanings in `app/accent-meaning.ts`. Accent now resolves to the text colour, so every existing `bg-accent text-accent-ink` and `text-accent` call site keeps working.
- No drop shadows on cards. Lift is the tone step from `ground` to `raised`, plus the existing `plate-line`.
- The one navigation motion (fade out, short rise in). No directional slides.
- The press (`pressable`), the springs in `app/motion.ts`, the poster morph and the scroll-driven hero recede.
- `prefers-reduced-motion` and `prefers-contrast` handling.

## 3. Decisions

**Made by the owner**

| Decision | Detail |
| --- | --- |
| Look | Poster-led: artwork carries the colour, the interface is neutral |
| Home structure | One featured thing, then a list |
| Palette | Charcoal greys, no accent colour, in dark and light |
| Type | Instrument Serif + Instrument Sans |
| Motion goal | "Nothing teleports": every action turns into its own result |

**Made during design, shown to the owner on the canvas and accepted**

| Decision | Detail |
| --- | --- |
| Five tabs | Tonight, Coming up, Search, Library, You, in that order |
| "Tonight" | The name of the first destination. "Up next" remains the label on the featured episode, matching `CONTEXT.md`'s *Up next episode* |
| Delete a list | Moves off every row on Lists and behind a three-dot menu on the list's own page |
| List rows show posters | Each row on Lists shows the first three posters of that list. Needs those poster paths added to the lists read |
| Import shows progress | A bar and a large count while running, and an "Open your library" action when done |
| "marked dropped" | Import's counter says "dropped" where it said "abandoned", matching the Library filter label |
| Title tint follows the poster | A green poster gives a green band. The app never chooses the hue |

**Made while writing this spec. The owner has been told but has not seen them in use.**

| Decision | Detail |
| --- | --- |
| Dark `dim` is `#bab5ac` | The `#aba69d` first drawn fails this repo's own dark contrast floor (section 5.1). All reference files carry the corrected value |
| Scrims tightened on Tonight and the title pages | So text over artwork holds a contrast floor whatever the artwork is (section 10) |

**Open questions.** Each says what to do until the owner answers.

1. **"See all 7" on Tonight.** Proposed: it expands the list in place. The alternative is a separate full list. *Until answered:* build the proposal, and keep it easy to change.
2. **Paint to mark, scope.** Proposed for the first version: a paint stroke can only start on the Up next episode, which makes it exactly the existing mark-watched-up-to write (section 11.3). Starting anywhere needs a write that records an arbitrary set of episodes. *Until answered:* build the proposal.
3. **Undo for a painted stroke.** One Undo must reverse the whole stroke. *Before building slice 14:* check whether a write exists that unwatches several episodes at once and report what you find. Do not ship the gesture without that Undo.
4. **Danger text in dark.** `#ff7a6b` on the dark grounds measures about APCA Lc 50 to 52. That is where today's dark danger already sits and above the Lc 45 floor for large text, but under the Lc 60 content floor `tests/contrast.test.ts` holds `text` and `dim` to. *Until answered:* keep the value, set danger text at 14px or larger and weight 500 or more, and never make it the only cue.
5. **Tonight's artwork is now a narrow strip.** After the contrast fixes, the artwork on the phone shows clearly in only about 50px between the top scrim and the fade. A taller artwork area (about 400px instead of 344px) would bring it back and show one fewer row above the fold. *Until answered:* build 344px.
6. **The app icon.** `app/icon.svg` hard-codes the old palette: a near-black ground, an off-white frame and an amber bar. The redesign has no accent hue, and nothing was drawn for this. Proposed: ground `#181715`, frame and bar `#f3f0ea`. *Until answered:* build the proposal.

## 4. Where the boards and the build differ on purpose

The boards were drawn freehand. These differences are below what the eye can tell apart, or are places where the boards disagree with each other. Following the repo's existing scale avoids rewriting tests for no visible gain.

| Thing | On the boards | Build with | Why |
| --- | --- | --- | --- |
| Poster corner | 10px, 6px on thumbnails | `--radius-1` (8px) | `tests/corners.test.ts` forbids a 9 or 10px step beside 8 |
| Control, field and card corner | 14px | `--radius-5` (16px) | Existing step |
| Inner segment corner | 10px | `--radius-4` (12px) | Outer 16 minus 4px padding |
| Panel and toast corner | 20px (the toast is 14px on two boards; the import card is 20px) | `--radius-6` (18px) for panels and the toast; the import card is a Card | Existing step |
| Dialog and sheet corner | 20px | `--radius-7` (24px) | Existing step |
| Page gutter | 20px | `--spacing-gutter`, unchanged at 22px | One token, already everywhere |
| Other spacing | even values from 2 to 32px | Tailwind's scale, nearest step | No new spacing tokens |
| Tab bar height | 76px | `--tab-bar-height`, unchanged at 75px | `PHONE_BAR` already sums to it |
| Tab bar ground | flat 94% | existing `frosted` utility | One blur radius in the product |
| Raised card edge in light | 1px `hair` inset | existing `plate-line` | Already on every raised container, test-held |
| Synopsis colour | a step dimmer than `text` | `text` | `globals.css` already rules out a separate body token |
| Pressed and in-flight fills | fixed greys | existing `hover:brightness-*` and `IN_FLIGHT` (`brightness-75`) | The board's in-flight grey is `text` at 75% brightness |
| Small-caps labels | 11 to 12px, tracking 0.06 to 0.14em | `label-line` everywhere | One label register |
| Small pills ("I've seen it", "Start again", "Add") | 28, 30 and 34px high, text 13 or 14px | one 32px pill inside a 44px target, text 14px at weight 600 | One size |
| Button text | 15px on some 48px quiet buttons | by height: 17 at 56px, 16 at 48px, 15 at 44px, whatever the variant | One rule |
| Avatar initial | 30px (You) | serif at Heading size | Nearest token |
| Foundations board, tint swatches | drawn before the rule existed | the `tint-rule` board | It is the reference for the band |
| You: display name and the four figures | 40px and 34px | `--text-figure` (section 5.3) | One token for both |
| You: watch-time values | 24px | Numeral size | Nearest token |
| "Tonight" drawn over the artwork | 26px phone, 32px desktop | Heading size | Nearest token |
| Heatmap steps in light | hand-picked greys | the `color-mix` rule in section 5.1 | One rule for both themes |
| "Make a new link" in Settings | hairline-outlined button | Plain button | Not one of the five treatments |
| Desktop sidebar width | 232px | existing 196px | Unchanged layout constant |
| Desktop library columns | 6 at 1440 | existing steps (3, `sm:4`, `xl:5`, `2xl:6`) | Unchanged breakpoints |
| Tab change | "cross-fade, 220ms" on the motion board | the existing nav transition, untouched | It already satisfies the one-motion rule and is test-held |
| Feedback board, step 3 | a "Watched / Undo" bar | the morphing button in section 11.2 | The motion prototype came later and replaced it |
| Gestures board, timings | the hold ring takes about a second; Undo closes after 1.2s | section 11.3's times | The loop is paced to be watched, not used |
| Gestures board, title-page progress | eight segments | one 4px bar, as on `title-show` | The screen board is the reference for layout |
| Prototype's odd durations | 120, 160, 200, 300ms | `--dur-fast`, `--dur-fast`, `--dur-base`, the `smooth` spring | Nearest existing value |
| Motion board, "Morph, row close 320ms" | a new duration | the existing `smooth` spring (300ms), through Motion's layout animation | Size changes are spring-driven (section 11.4), so no token is needed |
| Motion board and Feedback board, "Undo window 1200ms" | one figure for both | 1200ms is the mark hold; how long Undo is offered is the existing Undo window (section 11) | The boards merged two existing timings |
| Motion board and prototype, finish hold | 1100ms | the mark hold | No new duration |
| Motion board, guardrails | "transform and opacity only", "no more than two things move" | section 11.4's wording | The board's wording contradicted its own moments |
| Wordmark | the name alone, in sans | the existing `Wordmark` in `app/press-mark.tsx`: press mark plus name | The mark is kept. Its bar reads `--color-accent`, so it turns neutral by itself. Set the name in Instrument Sans 600, not the serif |

## 5. Foundations

### 5.1 Colour

Same eight token names, same single declaration site in `app/globals.css`, same three theme states.

| Token | Light hex | Light `oklch()` | Dark hex | Dark `oklch()` (`--dark-*`) | Used for |
| --- | --- | --- | --- | --- | --- |
| `ground` | `#f4f2ee` | `oklch(96.2% 0.006 85)` | `#181715` | `oklch(20.5% 0.004 85)` | Page |
| `raised` | `#ffffff` | `oklch(100% 0 0)` | `#23211f` | `oklch(24.9% 0.005 68)` | Cards, fields, quiet buttons, dialogs |
| `hair` | `#dbd7cf` | `oklch(88% 0.012 85)` | `#383531` | `oklch(33.1% 0.008 75)` | Dividers, disabled fill, quiet buttons on a card |
| `text` | `#1b1a17` | `oklch(21.8% 0.006 92)` | `#f3f0ea` | `oklch(95.6% 0.009 85)` | Titles, body |
| `dim` | `#5f5b53` | `oklch(47.2% 0.014 85)` | `#bab5ac` | `oklch(77.5% 0.014 82)` | Metadata, unselected, not-watched ring |
| `accent` | same as `text` | | same as `text` | | Filled main action, recorded watch |
| `accent-ink` | same as `ground` | | same as `ground` | | Ink on a filled control |
| `danger` | `#b3261e` | `oklch(50.1% 0.178 28.7)` | `#ff7a6b` | `oklch(73.18% 0.165 28.3)` | Destructive outline and text, lost-write frame |

Notes for the build:

- Declare `--accent` and `--accent-ink` as their own declarations, with the same `oklch()` strings as `--text` and `--ground` (and the dark pair likewise). Several suites read each token's single declaration as an `oklch()` literal, so do not point one token at another with `var()`.
- In light, `raised` is now lighter than `ground`. The comment in `globals.css` about `--raised` sitting below `--ground` as a pressed well no longer holds; rewrite it.
- `app/theme-color.ts` copies the two ground values as strings and `tests/manifest.test.ts` asserts they match. Update both constants.
- Measured contrast with these values (WCAG ratio, and APCA Lc in dark, using the same formulas as `tests/support/contrast.ts`):

| Pair | Light | Dark |
| --- | --- | --- |
| `text` on `ground` / `raised` | 15.6 / 17.4 | 15.8 / 14.1, Lc 97 / 96 |
| `dim` on `ground` / `raised` | 6.0 / 6.8 | 8.8 / 7.9, Lc 62 / 60 |
| `accent-ink` on a filled control | 15.6 | 15.8 |

- **`tests/contrast.test.ts` needs one change.** Its floor assertions pass with the table above. Its last block, "both `--dim` values sit 20 L from `--text`", cannot hold on this palette: the dark ground is lighter than before, so the darkest `dim` that clears Lc 60 on `raised` is 18 L from `text`, and light `dim` is 25 L from `text`. Replace that block with a comment recording why the 20 L coincidence ended. Keep the floors.
- The first dark `dim` drawn, `#aba69d`, measured Lc 53 on `ground` and 52 on `raised`. Do not reintroduce it.

**Heatmap ramp (You).** Five steps from `hair` to `text`, no new tokens: level 0 is `hair`, levels 1 to 3 are `color-mix(in oklab, var(--color-text) 25% | 50% | 75%, var(--color-hair))`, level 4 is `text`. Legend text uses `dim`.

### 5.2 Emphasis without colour

| Treatment | Looks like | Means | Limit |
| --- | --- | --- | --- |
| Filled | `text` fill, `ground` ink | The one main action, or a recorded watch (the tick) | At most one filled button per surface. A surface is a screen, a dialog, a sheet or a toast |
| Outlined | 1.5px inset line in `text`, text in `text`, weight 600 | Currently selected: a chip, a segment, the sidebar item | Nothing unselected uses this line |
| Quiet | `raised` fill on the page, `hair` fill on a card | Every other action | |
| Plain | text only, `text` or `dim` | Links, tertiary actions, unselected | |
| Danger | 1px inset line and text in `danger`, never a fill at rest | Takes something away | |

- The selected line and the danger line are inset `box-shadow`s, not borders, so neither moves layout (the reason `field-well` already gives).
- Search's per-row "Add" is the one exception to the filled limit: each is the main action of its own row.

In terms of `app/accent-meaning.ts`: `RECORDS_A_WATCH.solid` is the filled tick, `THE_BUTTON_REGISTER.solid` is the filled button, and `LIVE_EDGE_OF_THE_RECORD` no longer reads as a colour because accent equals text. The Up next episode is instead marked by the "Up next" label and a raised row (section 8.6), and the Watching chip looks like every other chip. No fourth meaning is added.

### 5.3 Type

Two families, loaded in `app/fonts.ts` with `next/font/google` and exposed as CSS variables the way Archivo is today. Check `node_modules/next/dist/docs/` for the current `next/font` API first, as `AGENTS.md` requires.

- **Instrument Serif**, weight 400, normal and italic. `--font-display`.
- **Instrument Sans**, variable weight 400 to 700. `--font-text`.
- `app/global-error.tsx` imports the font module directly today; keep that.
- Titles are in many languages. Where a script is missing from these families the system fallback takes over; keep `ui-serif, Georgia, serif` and `ui-sans-serif, system-ui, sans-serif` in the stacks.

Scale. Token names are kept and re-valued so call sites change as little as possible. Every size in the app is one of these; where a board shows another size, section 4 says which token to use.

| Role | Size / line height | Family, weight | Token | New value |
| --- | --- | --- | --- | --- |
| Display (Tonight's featured title) | 80 / 0.9, tracking -0.01em | Serif 400 | `--text-display` (new) | `5rem` |
| Display, desktop from `xl:` | 128 / 0.88 | Serif 400 | `--text-display` | `8rem` |
| Title (a title's own page) | 56 / 0.95 | Serif 400 | `--text-bill-xl` | `3.5rem` |
| Screen (destination titles) | 48 / 1 | Serif 400 | `--text-screen` | `3rem` |
| Figure (You's name and counts) | 34 / 1 | Serif 400 | `--text-figure` (new) | `2.125rem` |
| Heading (section heads, empty states, dialog titles) | 28 / 1.1 | Serif 400 | `--text-bill-lg` | `1.75rem` |
| Numeral (episode numbers, list positions) | 22 | Serif 400 | `--text-bill-md` | `1.375rem` |
| Row (row titles, failure headings, 56px buttons) | 17 / 1.2 | Sans 600 | `--text-row` | unchanged |
| Control (48px buttons, episode names, toast titles) | 16 | Sans 500; 600 on buttons and toast titles | `--text-bill-xs` | unchanged |
| Body (synopsis, prose, 44px buttons, segments) | 15 / 1.45 | Sans 400, 600 on buttons | `--text-note` | `0.9375rem` |
| Chip, pill, compact segment | 14 | Sans 500; 600 when selected, and on every pill | `--text-item` | unchanged |
| Meta | 13 | Sans 400, `dim` | `--text-meta` | unchanged |
| Label | 12, caps, tracking 0.14em | Sans 600, `dim` (`text` over artwork) | `--text-label` | `0.75rem` |
| Tab | 11 | Sans 500, 600 current | `--text-tab` | `0.6875rem` — removed 2026-11-19: the phone tab bar shows icons only, and its labels are screen-reader text |

- `--text-bill-sm` has no role in the new scale. Each call site becomes Heading if it heads a section, empty state or dialog, Row if it titles a failure, or Control if it titles a toast.
- Utilities: `bill-title` and `screen-title` become the serif at weight 400 with no `font-variation-settings` (Instrument Serif has no width axis), keeping `text-wrap: balance` (`tests/wrapping.test.ts`). `label-line` becomes weight 600 at 0.14em. `code-line` loses its width setting; keep its weight.
- Serif italic appears in exactly one place: the season-finish line (section 11.2).
- Numbers that change in place keep `data-numeric` (tabular figures).

### 5.4 Shape, space and elevation

- Radius: only the existing scale, mapped as in section 4. No new steps.
- Spacing: Tailwind's scale. No new spacing tokens.
- Touch targets: every control is at least 44 by 44, even when it draws smaller. Chips draw 36px high, pills 32px and the tick 26px, each inside a 44px target.
- Elevation: none on cards. `DIALOG_FRAME` keeps its one shadow.
- Artwork keeps the existing `.poster` and `.still` edge treatment.
- Focus: unchanged, a 2px outline in `text`, offset 2px.

## 6. Components

All sizes are in the reference HTML. This table says what each one is and which existing module owns it.

| Component | Spec | Owner today |
| --- | --- | --- |
| Filled button | `text` fill, `ground` ink, weight 600, `--radius-5`. Heights: 56 (Tonight's featured action, sign-in, first run), 48 (default), 44 (inside cards and toasts). Optional leading tick icon | `PRIMARY_BUTTON` in `app/buttons.ts` |
| Quiet button | `raised` fill on the page, `hair` fill on a card or dialog. Same heights and radius | `SECONDARY_BUTTON`, `ICON_BUTTON` |
| Danger button | Inset 1px `danger` line, `danger` text, no fill | `DESTRUCTIVE_BUTTON` |
| Plain button | Text only, 44px high | new variant, or the existing link style |
| Pill | 32px high, fully rounded, inside a 44px target. Filled for "Add", `raised` for "Start again" | `catalogue-result.tsx`, `stopped-shows.tsx` |
| Round icon button | 44px circle, `raised`. Over artwork: black at 50% with a white icon | `back-bar.tsx`, `ICON_BUTTON` |
| In flight | The same button dimmed, wait cursor, label changes to the present participle already in the code ("Taking you to Google") | `IN_FLIGHT` |
| Not yet armed | `hair` fill, `dim` text, not-allowed cursor | `NOT_YET_ARMED` |
| Segmented control | `raised` container, `--radius-5`, 4px padding; segments 44px high, `--radius-4`; selected is outlined. Compact form (the Icons / List control): 36px segments in a 44px container, each segment's hit area stretched to the container's height. On a card or dialog the container is `ground` with a 1px `hair` inset | `library-view.ts` callers, `list-view-control.tsx`, `theme-control.tsx` |
| Chip | 36px pill, `raised` fill, `dim` text; selected is outlined, `text`, weight 600. Rows of chips scroll sideways | `library/chip.tsx`, `season-chips.tsx` (Library no longer has a chip row; §8.4) |
| State tag ("Watching" on a title page) | A button that opens the state menu (#713), not a chip: a dot (coral while Watching, `dim` otherwise), the state in 14px semibold `text` and a chevron, under the name and its line, on the scrim with no backing of its own (#709). It takes a quiet fill on hover and while the menu is open | `HeroState` in `library/title-actions.tsx` |
| Tick | 26px circle. Not watched: 1.5px `dim` ring and glyph. Up next: the same in `text`. Watched: `text` fill, `ground` glyph | `watch-mark-motion.tsx`, `checkmark-icon.tsx` |
| Row | 64px high (68 on desktop), 36 by 54 poster, Row title, Meta line, trailing control, hairline between rows | `up-next-episode-row.tsx`, `upcoming-row.tsx` |
| Poster cell | 2:3 poster, name (14/500), state line (12, `dim`). Progress is a 3px white bar along the poster's bottom edge. Finished adds a 24px filled tick badge top left. Dropped draws the poster at 50%, the name in `dim`, and no bar. The same on phone and desktop | `library-entry-cell.tsx`, `poster-progress-bar.tsx` |
| Poster with no artwork | The existing initials tile (`initialsOf` in `app/poster.tsx`): `raised`, 1px `hair` inset, the initials in serif | `app/poster.tsx` |
| Rail | A sideways row of 112 by 168 posters with a 14/500 name and a 12px `dim` line. You's stopped shows use 96 by 144 with a pill under each | the rail components |
| Field | 48px, `--radius-5`, `raised`; on a card or dialog, `ground` with a 1px `hair` inset. Focus is the existing 2px inset `text` ring. Invalid is the same 2px ring in `danger`, with the message below in `danger`, 14px, weight 500 | `field-well` |
| Card | `raised`, `--radius-5`, 16 to 20px padding, `plate-line` | every `bg-raised` container |
| Outlined panel | No fill, 1px `hair` inset, `--radius-6`, 20px padding. Holds empty states and inline failures | `errors/failure-treatment.ts`, the empty-state components |
| Dialog and sheet | `raised`, `--radius-7`, Heading title, body in `dim`, actions at the foot. Fields and quiet buttons inside use the on-card forms | `DIALOG_FRAME` |
| Lost-write toast | `raised`, 1px inset `danger` line, `--radius-6`, Control title in weight 600, body in `dim`, filled "Try again" and plain "Dismiss". No timer | `errors/write-failure-toast.tsx` |
| Offline banner | `text` fill, `ground` ink, 14px, sticky at the top | `errors/offline-banner.tsx` |
| Progress segments | One 4px segment per aired episode in the season, 4px gaps; watched segments in `text`, the rest at 24% white (dark) or 16% ink (light) | `seasonProgress()` in `up-next-mark.ts` |
| Tab bar | Five equal cells, a 22px icon each (labels are screen-reader text since 2026-11-19), current in `text`, others in `dim` | `app/tab-bar.tsx`, `PHONE_BAR` |
| Sidebar | Wordmark, five items 44px high with a 20px icon and 15px label, current is outlined, display name at the foot | `app/sidebar.tsx`, `sidebar-nav.tsx` |

Three existing treatments change, and their tests change with them:

- `errors/failure-treatment.ts` drops the accent top rule and accent heading. An inline failure is the outlined panel above with a Row heading in `text`.
- The lost-write toast is framed in `danger`, not accent.
- `DIALOG_FRAME` moves from `bg-ground` to `bg-raised`.

`tests/accent-migrate.test.ts` asserts all three as they are today; update those assertions.

## 7. Navigation

| # | Label | Route | Notes |
| --- | --- | --- | --- |
| 1 | Tonight | `/up-next` (unchanged) | Label changes; the address does not, so `app/page.tsx`'s redirect, restoration and the re-press rule keep working |
| 2 | Coming up | `/coming-up` (new) | What is page two of `LandingPager` today |
| 3 | Search | `/search` | |
| 4 | Library | `/library`, with `?view=show|film|lists` | Lists stay inside Library |
| 5 | You | `/you`, owns `/settings` | Unchanged |

- `app/destinations.ts` gains the fifth entry and the new order. `app/nav-icons.tsx` needs a Coming up icon (a calendar) and `DESTINATION_ICONS` an entry for it. The Tonight icon on the boards is a crescent moon.
- `app/tab-bar.tsx` goes from `grid-cols-4` to five columns.
- `app/nav-route.ts`: `BACK_ORIGINS` relabels "Up next" to "Tonight" and gains Coming up, since its rows open titles.
- The new route must sit behind the proxy matcher, call `requireUserId()`, carry `loading.tsx` and `error.tsx`, and be wrapped in `NavTransition`. `tests/route-manifest.test.ts` holds the gate and the loading boundary; `tests/nav-transitions.test.ts` holds the wrapper.
- `LandingPager` is retired. Its remembered page (`rememberedPage`, `keepPage` in `app/restoration-memory.ts`) goes with it. **Before deleting it, lift its pointer handling** (the latched claim, pointer ownership, the swallowed click) into a small shared hook, because swipe to mark needs exactly that binding in slice 14. `app/gesture-rules.ts` itself stays as it is.
- `CONTEXT.md`: add **Tonight** as the destination that shows Continue watching and Films to watch. No existing term changes.

**Desktop (`lg:` and up).** The tab bar gives way to the sidebar, as today, now with five items. Reference: `desktop-tonight.*`, `desktop-library.*`.

## 8. Screens

Each entry gives the reference files, the structure from top to bottom, where the data already comes from, and what to cover beyond the picture.

**Surfaces this spec does not draw** keep their structure and behaviour: the recommendation rails, the selection action bar, the watch menu, the more menu, the remove-title and delete-account pages, and the page for a title the reader does not hold. Rebuild them from section 6's components and nothing else. Rails use the Rail component. Menus are `raised` with 44px rows. The two confirmation pages follow the dialog's layout. Each is restyled in the slice that owns its screen: the recommendation rails with Search, the selection bar with Library, the watch menu, the more menu, remove-title and the unheld title with the title pages, and delete-account with Settings.

### 8.1 Tonight

Reference: `tonight.dark`, `tonight.light`, `desktop-tonight.dark`, `desktop-tonight.light`.

- **Featured.** An artwork area at least 344px high. Over it, top left, the screen title "Tonight" in white serif at Heading size. Anchored to its foot: the "Up next" label, the title at Display size, a line with the episode ("S1 E2 · Hands", Row size at weight 500) and the season count ("1 of 8", Meta), the progress segments, and one 56px filled button, "Mark watched".
- **Artwork** is the title's wide picture (`hero-backdrop.tsx`), over the title's band colour (section 10), which also shows while the image loads or when there is none. The pick's card draws the poster where there is no wide picture or it fails (#852, `pick-picture.tsx`).
- **Also ready.** Heading with "See all N" on the right, then rows: poster, title, episode line, tick. The episode line ends with the season count in the featured slot's unit ("S1 E2 · Primm · 1 of 10 this season"; a new season's first episode reads "0 of 8 this season"), never "+N remaining", which only Coming up's rows carry. The first five show; the rest are behind "See all" (open question 1).
- **Not started.** A group under Also ready, headed "Not started": up to three shows in the library with no watches, that aren't Dropped and have an aired episode to start from (the earliest aired episode: of the aired episodes in seasons above 0, the lowest season number, then the lowest episode number; for most shows S1 E1), newest added first (`cachedNotStartedShows()`). Rows are Also ready's rows with the mark ring, and read "Start with S1 E1 · {episode name}" (the code is the starting episode's own, so a show starting at episode 2 reads "Start with S1 E2 · {episode name}") with no season count. Also ready's first five and "See all N" don't count them. Marking a row records its starting episode and closes the row in place with the existing close motion; the show is in Also ready on the next read. (Its own "See all" opens `/library?section=not-started`, wired with Library's sections.)
- **Nothing in Continue watching** (no episode entry on load): the first Not started show's starting episode takes the featured slot, with "Mark watched", and is left out of the group. It behaves as any featured entry for the visit: marking that episode moves it on to the next. Marking the last Continue watching show away during a visit doesn't swap a Not started show in until the next load.
- **Data.** `cachedUpNextRails()`, `cachedWatchlistFilms()` and `cachedNotStartedShows()`, exactly as `up-next/page.tsx` reads them. The featured entry is the one `tonight-surface.tsx` computes as `featured` (the first Continue watching entry). The list is the remaining Continue watching entries, then `oldFriends`, then Films to watch, which is the order the phone already concatenates in.
- **Pending titles** (added, episodes not mirrored yet) appear as rows using the existing pending line, never as the featured entry.
- **No featured entry but films exist:** no artwork area. The screen title becomes a normal Screen heading and the list starts directly.
- **Empty:** the outlined panel, "Nothing queued for tonight" / "Add a show and its next episode turns up here." / filled "Search films and shows". Under it, outlined, "Bring your library in" (`/import`), shown only when the library holds no title at all. There is no rail of titles to add.
- **Long titles.** The featured title wraps to two lines at most with `text-wrap: balance`, then truncates. When it wraps, the area grows by that line; the text block never climbs into the artwork. Row titles truncate on one line.
- **Text over artwork** follows section 10. Its scrims are measured from the text, not from the artwork box, so they hold when the area grows.
- **Desktop.** From `xl:`, two columns inside the main area: the featured card fills the left (rounded `--radius-6`, full height) and a 380px column on the right holds "Also ready" and a "Coming up" preview of the next three dated rows with "See all" linking to `/coming-up`. Between `lg:` and `xl:` it is one column: the featured card at a minimum height of 480px with the phone's Display size, then the list.
- **Accessibility.** One `h1` ("Tonight"). The featured button's name includes the episode ("Mark The Bear, season 1 episode 2, watched"). Each tick button names its title and, for an episode, the episode.

### 8.2 Coming up

Reference: `coming-up.dark`, `coming-up.light`.

- Screen heading, then day groups: a serif Heading ("Tomorrow", a weekday name, "Later") with the date on the right in Meta, and rows beneath (poster, title, "S3 E6 · +4 remaining", chevron). Rows under "Later" show their date in the Meta line and "In 26 days" on the right.
- Then "Upcoming films": a Rail with the title and "18 Dec 2026 · In 68 days".
- **Data.** `cachedUpcomingEpisodes()` and `cachedUpcomingFilms()`, grouped by the existing `upcoming-grouping.ts`. The copy forms ("In N days", "+N remaining") already exist.
- **Empty:** the existing `UpcomingNothing` wording in the outlined panel, plus an outlined "Search films and shows" link to `/search`. No rail of titles to add.
- Rows are links to the title; there is no tick here because nothing listed has aired.

### 8.3 Search

Reference: `search.dark`, `search.light`.

- Screen heading, a 48px field with a leading icon and a clear button. Results are grouped under serif Headings "Shows" and "Films".
- Each result: 44 by 66 poster, the title as a link, "2024 · Show", and on the right a filled pill "Add" (the one exception to the filled limit: each is the main action of its own row). The button's accessible name starts with its visible label ("Add {title} to your library"). A title already held shows a tick and "In your library" as a link instead.
- **After the add lands** (issue #550, replacing the "I've seen it all" pill under each result): the row keeps "In your library" on the right and asks **"Where are you up to?"** beneath the title, with outlined-when-chosen chips (`app/selection.ts`, the Library chips' face):
  - **Shows:** *Not started* (chosen) and *Seen it all* are a radio group (`role="radio"`, one chosen, arrow keys move and choose); *Pick an episode* is a plain button. *Seen it all* is offered only when the show had an aired episode at the time of the add.
  - **Films:** one *Seen it* toggle (`aria-pressed`): on records the film, off takes that watch back.
  - Accessible names start with the visible label: "Not started: {title}", "Seen it all: {title}, every aired episode", "Pick an episode: {title}", "Seen it: {title}" (`where-up-to-labels.ts`).
  - *Seen it all* / *Seen it* record **undated** watches; choosing *Not started* (or *Seen it* off) removes exactly that press's watches. *Pick an episode* does that first if *Seen it all* is chosen, then opens `/titles/{entryId}?from=search#episodes`.
  - The chips stay on that row while these results are on screen; a new query or leaving Search clears them. A title that was already in the library when the results arrived gets "In your library" and no chips.
- Adding and the chip writes are optimistic and use the existing lost-write toast (`use-catalogue-add.ts`, `row-writes.ts`): the row's writes run one at a time in order, and there is one toast per title, about the reader's latest intention (add, seen-all or switch-back; `catalogue/lost-add.ts`).
- Within each kind, results with neither a year nor a poster fold into one "N more results" line ("1 more result" for one), a button with `aria-expanded` that opens them in place (`search-groups.ts`'s `foldResults`). A result with either one is not folded.
- **Before typing** (issue #542) shows, top to bottom, all as the Rail component (`search/poster-rail.tsx`):
  - **Recently added:** the last six titles by `added_at` (newest first, then `lower(name)`, then id), shows and films together. Each tile opens its title page at `/titles/{entryId}`. Hidden while the library is empty. `cachedRecentlyAdded()`.
  - **One rail per kind** (Shows, then Films): "Because you watched" with the seed's name at the end of the head row where the reader has watched something of that kind (`RecommendationRail`), otherwise "Trending this week" with "Shows" or "Films" there (`cachedTrendingThisWeek()`, TMDB's `/trending/tv/week` and `/trending/movie/week`). Tiles are links to the catalogue page with an "Audience" score and no Add. A seed whose recommendations come back empty shows no rail; it does not fall back to trending.
  - An empty successful read draws nothing, never a heading over an empty track. A failed read draws the inline read failure with its reference in that region's place (`rail-read-failure.tsx`); the field above keeps working.
- **States** carry over unchanged: loading, no results, read failed inline (`search/error.tsx`).

### 8.4 Library

Reference: `library.dark`, `library.light`, `library-empty.*`, `desktop-library.*`.

- Screen heading and the Shows / Films / Lists segmented control, then the library **grouped into sections by state** (issue #552, spec "Library: sections"). There are no filter chips. Each section is its heading (label register), its count on the right (a link to the section's full grid) and one row of its first twelve posters that scrolls sideways, on phone and desktop. Shows: Watching, Not started, Waiting for new episodes, Finished, Dropped. Films: To watch, Coming soon, Watched, Dropped. An empty section is not drawn. Dropped is a disclosure, closed on every visit; its count still opens the grid.
- **A section's full grid** is `/library?view=<kind>&section=<slug>` (Tonight's Not started "See all" links to it): a "Back to Library" control above the section's name, the round sort button below it (its first option is the section's own order, the default), then the three-column poster grid. Hold to select works only here.
- Poster cell as in section 6. The state line reads "S1 E2 up next", "Finished", "Not started", "Waiting for new episodes", "Dropped" for a show, and "To watch", "Watched", "Dropped" for a film (`stateLabel(kind, state)` in `library-state.ts`, issue #555). The database values do not change.
- **Data and behaviour:** `cachedLibrarySections()` for the sections and `cachedLibrarySection()` for a grid, `?section=`, `?sort=` (in a grid only) and `?view=`; an unknown slug shows the sections. Hold to select and the selection action bar are unchanged, in the grid. A selected poster keeps its existing outline.
- **Empty library:** show the outlined panel "Your library is empty" with filled "Bring your library in" and plain "Search films and shows". An account that has not answered the import offer is still redirected to `/welcome`.
- **No films yet / no shows yet:** the existing `NothingOfThisKind` wording in the outlined panel with a quiet "Search films and shows".
- **An empty section's grid** (a kept link): the outlined panel "Nothing in Watching" under the back control and the sort button.
- **Desktop.** Heading and segmented control on one line, then the sections; in a grid, the labelled sort button (the section's order, e.g. "Recently watched") on the line under the heading, then the grid at the existing column steps.

### 8.5 Lists and a list

Reference: `lists.*`, `list.*`, and the list cells in `states`.

**Lists** (Library with Lists selected)

- A field "Name a new list" with a "New list" button beside it. The button is not armed until something is typed, then filled.
- One card per list: name (Row), "8 titles" (Meta, from `formatTitleCount`), a stack of up to three posters, a chevron. The whole card is the link. A list with no titles shows no stack.
- **The lists read gains up to three poster paths per list**, in list order.
- No Delete on the row.
- Duplicate name: the field takes the invalid ring and "You already have a list called “Comfort shows”." appears beneath.
- No lists: the outlined panel "Make your own groups" under the field (body: "Comfort shows, watch with Dad, the ones you keep meaning to start. Name a list above, then add titles from any title page with List.").

**A list**

- Round back button top left, a three-dot button top right (menu: Rename, Delete list). List name at Screen size, "8 titles" in Meta, and the compact Icons / List control on the right.
- List view: rows with a drag handle, the position as a serif numeral, a 40 by 60 poster, name, "2022 · Show", and a remove (×) button. Reordering and "Taken off {list}." keep their existing behaviour (`reorderable-title-list.tsx`, `take-off.ts`).
- Icons view is the Library poster grid.
- Rename happens in place of the name, as `list-name-heading.tsx` does now.
- Delete asks first in a dialog: "Delete “Comfort shows”?" / "It holds 8 titles. Nothing about those shows changes. This only removes the list itself." / danger "Delete list", plain "Cancel".
- Empty list: "Nothing here yet" / "Open any title and choose “List” to put it here."

**Add to a list** (from a title) opens from a quiet compact button labelled "List" beside its icon (accessible name "List: add “The Bear” to a list"), and is a sheet: Heading "Add “The Bear” to a list", the new-list field, one row per list with a tick that fills when the title is on it, and a quiet "Done". Behaviour is `add-to-list-control.tsx`'s.

### 8.6 Title, a show

Reference: `title-show.dark`, `title-show.light`.

- A 260px band in the title's tint (section 10) fading into the page, with a round back button over it.
- Poster 108 by 162, and beside it a state tag ("Watching") with its own backing, the name at Title size, "Series · 2 seasons · 2022", a single 4px progress bar and "1 of 8 · Season 1".
- The name wraps to two lines at most, then truncates. As on Tonight, the scrim is measured from the text (section 10).
- Actions: a 48px filled "Mark S1 E2 watched", then a 48px quiet "List" button (an icon with its visible label, as section 8.5 describes) and a 48px quiet icon button for more.
- Synopsis, season chips, then the episode list. A row is the episode number as a serif numeral, the name, and the tick. Watched rows draw the name in `dim`. The Up next row is a raised, rounded row with the "Up next" label under the name and its ring in `text`. An unaired episode shows its date in Meta where the tick would be.
- An episode's name is shown whole, however many lines it takes (#745).
- A synopsis or cast that didn't load says "This did not load. The rest of the page is fine." (#745).
- **Data and behaviour** are unchanged: `titlePrimaryAction()`, `useWatchMark`, the watch menu on a watched tick, the unwatch confirmation, the more menu, streamed synopsis, cast and where-to-watch.
- The hero recede and the poster morph keep working: the band replaces today's wash in the same element.
- Caught up or finished: the filled button gives way to whatever `titlePrimaryAction()` returns, drawn as quiet when it is not a mark.

### 8.7 Title, a film

Reference: `title-film.dark`, `title-film.light`.

- The same header with no progress bar: state tag ("To watch"), name, "Film · 2021 · 2 h 35 min" (from `titlePageMetaLine`).
- Filled "Mark watched". Once watched, the action is the existing rewatch label, drawn quiet.
- Synopsis, then "Where to watch" as a row of static chips, then "Cast" (below `lg:` one row that scrolls sideways, from `lg:` a list; the role under the name in Meta), then the existing TMDB attribution, which is below the fold on the board.
- **Replaced by #701:** each service is its logo and name, not a chip, and each of the cast has a round photo (`design/refined/`).
- A title the reader does not hold (`/catalogue/...`) uses the same layout with "Add" as the filled action.

### 8.8 You

Reference: `you.dark`, `you.light`.

- A 64px avatar circle with the initial, the display name in serif at Figure size (truncated on one line), and a round settings button linking to `/settings`.
- "Watch time": a card with Television and Film rows, values in serif at Numeral size.
- "What you have watched": four counts at Figure size with two-line labels (Episodes watched, Films watched, Shows watched, Shows completed).
- "A year of watching": the heatmap with the ramp from section 5.1 and a Less / More legend. The selected day lists its watches **grouped by title** (issue #539, spec #535): one collapsed row per title, "The Bear · 46 episodes · seasons 1–5" or "{title} · Film", latest watch that day first. Each row is a button with `aria-expanded` that opens the day's episodes in season and episode order. Five titles show, then "Show all N titles". Text rows only, as no poster travels with the read.
- "Shows you stopped": a rail of 96 by 144 posters, each with a "Start again" pill.
- **Data and behaviour** are unchanged (`you/figures.ts`, `heatmap.ts`, `stopped-shows.tsx`, `start-again.ts`), including the count-up on arrival and `EmptyYou`.

### 8.9 Settings

Reference: `settings.dark`, `settings.light`.

- Round back button to You, Screen heading, then three groups, each a serif Heading over one card: **Profile** (display name field with Save and a "5 / 24" counter, timezone, appearance as a System / Light / Dark segmented control), **Data** (Import a library, calendar link with a quiet "Copy link" and a plain "Make a new link"), **Account** (Sign out, Sign out other devices, Delete account).
- Inside a card, each setting is a Label, a value or control, and a line of help in Meta, divided by hairlines. Fields and the segmented control use their on-card forms.
- There is no filled button on this screen. Save is quiet and not armed until the name changes. Delete account is the danger treatment.
- The calendar link is a private token. Never print a real one in a screenshot, test fixture or log.
- All copy and behaviour are the existing controls'.

### 8.10 Sign in

Reference: `sign-in.dark`, `sign-in.light`, and the first two cells of `states`.

- The wordmark top left. A quiet picture of three empty poster frames, the middle one raised with a filled tick. Anchored to the foot: the headline at Screen size, the paragraph in `dim`, and one 56px filled "Continue with Google".
- This route is outside the signed-in layout: no tab bar.
- **In flight:** the button dims and reads "Taking you to Google".
- **Failed:** an outlined panel holding "That did not sign you in", the existing sentence, and the reference line when there is one. It sits between the paragraph and the 56px button; the button is not inside it.
- **Opened from the home screen icon:** `StandaloneSignInInstruction`, as an outlined panel, replaces the button entirely.

### 8.11 First run

Reference: `first-run.dark`, `first-run.light`, and the third cell of `states`.

- The same composition as sign-in, with an import glyph in the middle frame. Headline "Bring your library in", the existing paragraph, a 56px filled "Bring your library in" and a 48px quiet "Start with an empty library".
- It is inside the signed-in layout, so the tab bar shows with no tab current.
- In flight and failure behave as `welcome-surface.tsx` does today; the failure is an outlined panel under the two buttons.

### 8.12 Import

Reference: `import.dark`, `import.light`, and the four import cells of `states`.

| Phase | What shows | Drawn as |
| --- | --- | --- |
| Choose | The existing paragraph and a filled "Choose your file" | Plain page content |
| Running | Heading "Importing your library", the keep-this-open sentence, then a card: the titles written so far as a Display-size serif numeral with "of 472 titles", a 4px progress bar (written over total), and two figures: watches, and marked dropped. Under the card, in Meta: "Written about 25 titles at a time. Nothing already written is touched twice, so picking the same file again is always safe." (new wording, condensed from the Choose paragraph). `role="status"` stays on the card | Plain page content with one card |
| Done | Heading "Import done", the existing sentence, the counter line, the skipped list if any, and a filled "Open your library" linking to `/library` | Plain page content |
| Stopped | Row heading "The import stopped", the existing sentence, the counter line, a filled "Try again" and the reference line when there is one | Outlined panel |
| File could not be read | Row heading, the message, a quiet "Choose a different file" | Outlined panel |

Behaviour is `import-surface.tsx`'s, unchanged.

## 9. States and errors

The four blast-radius treatments in `AGENTS.md` keep their placement and their wording.

| Blast radius | Redrawn as |
| --- | --- |
| One region failed to load | The outlined panel in place of the region: Row heading "This did not load", the reference line, a quiet "Try again" |
| One write was lost | The toast in section 6. It stays until answered. One per lost write |
| A sign-in did not happen | Full page on the sign-in surface (section 8.10) |
| The whole app is unreachable | The sticky filled banner |

- **Loading.** Skeletons sit in the final layout so nothing jumps when data lands (`app/skeleton.tsx`, the `loading.tsx` files, the `pending` utilities). Skeleton blocks are `raised`.
- **Empty** is always the outlined panel with a serif Heading, a short paragraph, and at most one filled action.
- **Empty and failed never share a look.** A failure has a sans Row heading and, whenever the failure produced one, the reference line. An empty state has a serif Heading and never a reference line.
- **Reading `states.png`.** Every cell on that board is drawn inside the same rounded frame so the cells line up. The frame is part of the design only where this document says "outlined panel"; the two dialog cells are dialogs. The board is the reference for wording.

## 10. Title tint

Reference: `tint-rule`.

**Where it comes from.** `title.poster_colour`, which the nightly sweep and every add path already fill (`fill-poster-colours.ts`, `colour-after-add.ts`).

**The rule.** Add `BAND` beside `WASH` and `GLOW` in `app/poster-tint.ts`:

- keep the stored colour's hue;
- set OKLCH lightness to 52%;
- cap chroma at 0.17, then reduce chroma until the colour is inside sRGB (do not leave gamut mapping to the browser, which clips and shifts lightness);
- one value for both themes;
- a title with no stored colour gets no band: the area shows `sunk`. Nothing is guessed.

| Stored | Band | White on band |
| --- | --- | --- |
| `#0b1020` very dark | `#61687d` | 5.5:1 |
| `#f6d5e0` pale pastel | `#7c606a` | 5.6:1 |
| `#39ff14` neon | `#187f06` | 5.2:1 |
| `#e01b24` saturated red | `#b6322e` | 6.0:1 |
| `#f2c200` yellow | `#806606` | 5.5:1 |
| `#8a8a8a` grey | `#696969` | 5.5:1 |

Across every hue, white on the bare band measures at least 5.1:1.

**Where it is used.** As the fill behind hero artwork (Tonight, both title pages) and as what shows while artwork loads or is missing. Never on a control and never on watch state, as `poster-tint.ts` already insists for the wash.

**Text over artwork has a floor.** Artwork can be anything, so text never sits on it bare.

| Text | Sits on | Minimum scrim at the text's weakest edge | Worst case over any artwork |
| --- | --- | --- | --- |
| Large (24px and up), always in `text` | a scrim in the `ground` colour, which fades upward | 60% at the top edge of the text | 4.1:1 (floor 3:1) |
| Small, in `text` or `dim` | a scrim in the `ground` colour | 90% at the top edge of the text | 4.8:1 (floor 4.5:1) |
| A small label that must sit higher (none does now: the title page's state is under the name, on the scrim alone) | its own backing, `ground` at 85% | the backing plus scrim reach 90% | as above |
| White, large (the screen title on Tonight) | a black scrim, which fades downward | 42% at the bottom edge of the text | 3.0:1 at the limit; 3.4:1 as drawn |
| White icon in a round button | the button's own black at 50% | | 4.0:1 |

Worst case means pure white or pure black artwork underneath, in both themes.

**The scrims as drawn.** Measured from the text, so they still hold when a title wraps and the block grows upward:

- **Tonight, phone.** The `ground` scrim is 90% at the top edge of the "Up next" label, falls to nothing 60px above it, and is solid 110px below it. A separate black scrim at the top of the artwork is 50% at the top edge, 45% at the bottom of the screen title, and gone 40px below that.
- **Tonight, desktop.** The same, scaled: at least 90% at the label, nothing about 215px above it, solid 150px below it. The black scrim is 50% at the top edge, 45% at the bottom of the screen title, and gone about 75px below that.
- **Title pages.** The `ground` scrim is 72% from 20px above the name, 10% 75px above it, and solid by the foot of the band.

One way to make a scrim follow the text is to paint it as the background of the text block's own wrapper, extended upward with padding, instead of on the artwork element.

Hold all of this with a unit test in the manner of `tests/poster-tint.test.ts`: sweep the hues for the band, and compute the composite for each scrim against white and black.

**What happens to the wash.** `WASH`, `--tint-light`, `--tint-dark` and `--tint` exist for today's pale band. If nothing else reads them once the title hero uses the band, remove them and remove only their assertions: `tests/poster-tint.test.ts` stays and gains the band's, and `tests/e2e/title-tint.spec.ts` is updated to expect the band. `GLOW` stays.

## 11. Motion

Reference: `motion-spec`, `motion-gestures.html` (open it; it plays by itself), `motion-prototype.source.txt`.

**Principle.** Nothing teleports. Every action turns into its own result. Motion says where something came from, where it went, or whether it worked. It never decorates.

**Motion changes what is drawn, never when a write is sent.** `up-next-mark.ts`, `useWatchMark` and `watch-marks.ts` keep their semantics. Two existing timings matter here and neither changes. The **mark hold**, 1200ms (`HOLD_MS` in `up-next/up-next-card.tsx`): the card holds on the episode just recorded, showing "Watched" and Undo (`HeldControl`), and `useUpNextMark`'s `held` is set. The **Undo window**, 6000ms (`UNDO_WINDOW_MS` in `up-next-mark.ts`): how long the reversal stays offered after a press, during which `undoable` is set. The boards and the prototype show only the first.

### 11.1 Tokens

| Token | Value | Role | Status |
| --- | --- | --- | --- |
| `--dur-press` | 100ms | Compression under the finger | exists |
| `--dur-fast` | 140ms | Immediate feedback, every exit | exists |
| `--dur-base` | 220ms | Routine state change | exists |
| `--dur-pop` | 260ms | Tick pop | exists |
| `--dur-roll` | 280ms | A line of text replaced in place | **new** |
| `--dur-slow` | 380ms | Arrivals, the toast | exists |
| `--dur-travel` | 420ms | Something moving to another place, and a failure rewinding | **new** |

- The names of the two new tokens are proposals; keep them unless they collide.
- `mediasafe/duration-on-the-ramp` and `tests/press-spring.test.ts` ("reads every duration it declares") mean a new token must be added in the same change as its first use.
- Easing by role, all existing: arrive `--ease-press`, leave `--ease-out-quart`, travel `--ease-in-out-soft`.
- **Tokens time what CSS does:** fills, fades, the line roll, the travelling poster, the toast. **Springs time what Motion does:** anything that changes size or follows a finger. By `app/motion.ts`'s own definitions that is `smooth` for a size change (the button narrowing, a row closing), `snappy` for anything a finger just let go of (the swipe wash withdrawing), and `bouncy` only for the tick and the season finish. A moment never needs both for the same element.

### 11.2 Moments

| Moment | What moves | Time | With reduced motion |
| --- | --- | --- | --- |
| Mark the featured episode (`held` is set) | The button narrows from full width to a 56px circle at its left edge and becomes the filled tick. "Watched" (Row size) appears beside it and a quiet "Undo" at the right end: this is `HeldControl`, redrawn. Its progress segment fills and the count rolls in the same beat | `smooth`; the roll is `--dur-roll` | Tick, segment and count change at once |
| Undo offered (`undoable` is set) | A ring drains around the tick for exactly as long as Undo is on screen. Read how the row shows Undo after the hold today and keep that arrangement; only the ring is new | the time Undo is shown | Undo stays the same time, no ring |
| The hold ends (`settle()`) | The circle widens back into the button, now for the next episode. Only the episode line rolls: the old line leaves upward, the new one rises in. Title and artwork stay still | `smooth`; the roll is `--dur-roll` | Button and line swap |
| Mark from a row | The tick fills and pops once (the existing `check-pop`), with the same ring and an "Undo" in the row | `--dur-pop` | The tick fills |
| Write lost | The tick empties slowly, the reverse of filling, while the toast arrives and stays | `--dur-travel` and `--dur-slow`, together | The tick empties, the toast appears |
| Finish a season | The episode line is replaced by the finish line in italic serif, which holds for the mark hold. The progress segments close their gaps into one bar. The existing short vibration fires | the mark hold | The italic line shows, nothing moves |
| Leaves the list | The row closes. At the same moment a copy of its poster travels to the tab it now belongs to and fades as it lands; that tab's icon nods (scale only) as it arrives | `smooth` for the row, `--dur-travel` for the poster, together | The row disappears |
| Only what changed moves | When a list updates, rows that did not change do not animate | | |

- What happens after the hold is the existing behaviour: the featured entry advances to its next episode, or leaves and the next entry takes its place.
- Where things travel: a show whose next episode has not aired goes to Coming up; a watched film and a show with nothing left go to Library. On desktop the target is the sidebar item.
- The finish line's wording is the existing `finishLine()` output; the italic serif is the only change to it.

### 11.3 Gestures

Tapping always works. A gesture is a shortcut to something a tap already does.

**Swipe a row to mark** (Tonight's "Also ready" rows)

- Rules from `app/gesture-rules.ts`: `axis: "horizontal"`, `threshold: DRAG_THRESHOLD_PX` (40), `commits: [1]` (rightward only). Pointer handling from the hook lifted out of `landing-pager.tsx` in slice 5: latch the claim once, and swallow the click of a claimed gesture with `deliversClick`.
- **The row does not move.** A wash (`text` at 12%) grows from the row's left edge under the finger. When travel reaches the threshold the tick fills and the device gives one short vibration (where `navigator.vibrate` exists). Dragging back under the threshold empties it again.
- Release past the threshold records the watch and the wash withdraws; from there it is the "mark from a row" moment, Undo included. Release short of it withdraws the wash and records nothing.
- Ignore a drag that starts within 24px of the left screen edge, which belongs to Android's back gesture.
- Vertical scrolling must still win when the movement is mostly vertical; `claimsDrag` already decides this.

**Paint to mark** (the episode list on a show's title page)

- Press and hold the Up next episode's tick. A ring closes around it over the **long-press time**, 500ms, with 10px of slop. Those are `HOLD_MS` and `HOLD_SLOP_PX` in `library/use-hold-to-select.ts`, a different constant from the mark hold despite the shared name. Share them; do not copy them.
- Once the ring closes, the list stops scrolling for this pointer. Dragging down fills each tick the finger passes, with one short vibration each, and the count and progress bar follow. Dragging back up empties them again.
- Release records the stroke as one write: mark watched up to the last filled episode (the existing path behind `library/mark-up-to.ts` and `mark-up-to-dialog.tsx`). The "Up next" label and raised row move to the first episode after the stroke at once.
- The shared Undo bar names the show and says "4 episodes marked". One Undo reverses the whole stroke. The latest press owns the bar for six seconds. It sits above failed saves and clears the phone tabs or desktop selection bar.
- A short hold, or a hold that moves more than the slop before the ring closes, is an ordinary tap or scroll.
- No stroke starts while a save of that title is unanswered: a mark, an Undo or another stroke. The press is an ordinary tap or scroll until it is.
- See open questions 2 and 3.

`tests/gesture-rules.test.ts` is the model: keep the decisions in pure functions with a suite, and the pointer handling in a thin binding.

### 11.4 Guardrails

- Animate `transform`, `opacity` and colour. Never animate `width`, `height`, `margin` or `gap` directly; the prototype does, for simplicity. Where size must change (the button narrowing, a row closing, the segments joining) use Motion's layout animation, as the Up next rail's `AnimatePresence` already does, or the View Transitions API, as the poster morph does.
- One thing travels across the screen at a time. Small changes that belong to the same action (the tick, its segment, its count) change together.
- A response starts within 100ms of the touch, before the server answers.
- Every moment has a still version, listed above. `MotionConfig reducedMotion="user"` and the stylesheet's reduced-motion blocks must cover the new moments.
- Test on the real Android phone with the processor slowed four times.

## 12. Accessibility

- Contrast: section 5.1 for the palette, section 10 for text over artwork.
- Selection is never colour alone. It is the outline plus weight, with `aria-pressed` or `aria-current` already in the reference markup.
- Watched is never colour alone. It is a filled shape against a ring, with the state in the button's accessible name ("System, watched. Open watch menu").
- Danger is never colour alone. It has the outline and the words.
- Every icon-only control has an accessible name; decorative artwork and placeholders are `aria-hidden`.
- Gestures have a tap equivalent for everything they do.
- Headings: one `h1` per screen, section Headings as `h2`.
- Focus order follows reading order. Dialogs and sheets are native `<dialog>` as today.
- Live regions that exist today stay: the import counter's `role="status"`, failure panels' `role="alert"` or `"status"` as each file already declares.

## 13. Tests and rules this touches

| Test or rule | Effect | What to do |
| --- | --- | --- |
| `tests/contrast.test.ts` | Floors pass. The 20 L block cannot | Replace the 20 L block as section 5.1 says |
| `tests/manifest.test.ts` | Asserts `theme-color.ts` equals the grounds in `globals.css`, and that the apple icon derives from `app/icon.svg` | Update the constants with the palette; open question 6 covers the icon |
| `tests/accent-meaning.test.ts`, `tests/accent-sweep.test.ts` | Should stay green: names and classes are unchanged | If a site stops using the accent classes (Watching label, Watching chip), update the manifest in the same change |
| `tests/accent-migrate.test.ts` | Asserts the toast and failure treatment are framed in the accent and the dialog frame is `bg-ground` | Update to the danger frame, the outlined panel and `bg-raised` |
| `tests/corners.test.ts` | Stays green if only the scale is used | No raw radii |
| `tests/plate-line.test.ts` | Counts every `bg-raised` site | Update its manifest as cards are added or removed |
| `mediasafe/duration-on-the-ramp`, `tests/duration-on-the-ramp.test.ts`, `tests/press-spring.test.ts` | New durations must be tokens, and consumed | Add each token with its first use |
| `tests/wrapping.test.ts` | `bill-title` and `screen-title` must keep `text-wrap: balance` | Keep it |
| `tests/underline-audit.test.ts` | No underlined text controls; links navigate, buttons act | Keep the element types in the reference markup |
| `tests/nav-transitions.test.ts` | One nav motion; `NavTransition` on every participating page | Wrap `/coming-up`; change nothing else |
| `tests/route-manifest.test.ts`, `tests/loading-boundaries.test.ts` | Every route gated, every dynamic page has a loading boundary, and named boundaries print what they should | Give `/coming-up` a gate and a boundary; add its assertion where the suites' own pattern calls for one |
| `tests/poster-tint.test.ts`, `tests/e2e/title-tint.spec.ts` | Hold the wash | Add the band's assertions; remove the wash's only if the wash goes |
| `tests/gesture-rules.test.ts` | Holds the drag rules | Unchanged; add suites for the two new bindings' pure rules |
| `tests/upcoming-surface.test.ts`, `tests/e2e/up-next-restart.spec.ts` | Reference the pager | Update with the navigation slice. `tests/accent-sweep.test.ts` and `tests/press-spring.test.ts` also name `landing-pager.tsx` in their manifests |
| `tests/e2e/one-app.spec.ts` and the other Playwright specs | Walk the app as it is today | Expect to update any that count tabs or expect the pager |
| `tests/up-next-phone-rails.test.ts`, `tests/e2e/up-next-featured.spec.ts` and the other `up-next-*` specs | Hold today's rail layout | Update with the Tonight slice |
| `mediasafe/no-empty-catch` | Unchanged | Never return an empty result from a failure |

CI runs typecheck, lint, build, the route manifest and a few named suites. Run the full Vitest suite locally before each merge, as `CLAUDE.md` says.

## 14. Build order

Each slice should merge on its own with everything green. A merge to `main` deploys to staging.

### Slice 1. Palette

- **What to build.** The colour tokens in section 5.1 in `app/globals.css` (both palettes, three theme states), `app/theme-color.ts`, the literals in `app/icon.svg` (open question 6), and the comment and test changes that section names.
- **Acceptance criteria.** Every token resolves to its listed hex. `accent` equals `text` and `accent-ink` equals `ground` in both themes. `tests/contrast.test.ts` passes with only the 20 L block replaced. The status bar matches the ground in both schemes.
- **Blocked by.** Nothing.

### Slice 2. Type

- **What to build.** `app/fonts.ts`, the `@theme` font and scale values, and the four type utilities, per section 5.3.
- **Acceptance criteria.** No Archivo request is made. Titles render in Instrument Serif 400 and everything else in Instrument Sans. `--text-bill-sm` has no remaining call site. A title containing "ō" renders in the serif. `tests/wrapping.test.ts` passes.
- **Blocked by.** Nothing.

### Slice 3. Controls and emphasis

- **What to build.** Section 5.2 and section 6 as shared components and class strings: the button variants and heights, the pill, the outlined selected state on chips, segments and the list view control, the tick's three states, the field's on-card and invalid forms, the outlined panel for empty and inline-failure surfaces, the danger-framed toast, the raised dialog frame.
- **Acceptance criteria.** The shared modules offer exactly the treatments in section 5.2 and no others. Every selected chip, segment and nav item carries the 1.5px `text` line, and no unselected one does. No raw radius. The accent tests pass with the three named assertions updated.
- **Blocked by.** Slices 1 and 2.

### Slice 4. Title tint

- **What to build.** Section 10: `BAND`, the text-over-artwork floors as a tested rule, and the band with its scrim on the title hero in place of the wash.
- **Acceptance criteria.** A test sweeps every hue and finds white on the band at 4.5:1 or better, and finds the floors met for the title hero's scrim against white and black. A title with no stored colour shows `sunk`. The hero recede and poster morph still work.
- **Blocked by.** Slices 1, 2 and 3.

### Slice 5. Navigation

- **What to build.** Section 7: five destinations, the `/coming-up` route with its boundaries, the five-column tab bar, the sidebar, back origins, the pointer-handling hook lifted out of `LandingPager`, and then the retirement of `LandingPager`. `CONTEXT.md` gains "Tonight".
- **Acceptance criteria.** Phone and desktop show the same five destinations in the same order. Coming up shows what the pager's second page showed. The route manifest, loading-boundary and nav-transition suites pass. Pressing Tonight while on Tonight still restarts the screen.
- **Blocked by.** Slice 3.

### Slice 6. Tonight

- **What to build.** Section 8.1 on phone and desktop, without the new motion.
- **Acceptance criteria.** The featured entry is the one `featuredId` picks today. The list order matches the phone's existing concatenation. Pending, no-featured and empty cases each render as described. The floors test from slice 4 covers Tonight's two scrims on phone and desktop, including with a two-line title. Marking and Undo behave exactly as before.
- **Blocked by.** Slices 4 and 5.

### Slice 7. Coming up

- **What to build.** Section 8.2.
- **Acceptance criteria.** Grouping and wording match `upcoming-grouping.ts` output. Empty and failed states are distinct.
- **Blocked by.** Slice 5.

### Slice 8. Library, Lists and a list

- **What to build.** Sections 8.4 and 8.5, including the poster stack and moving Delete to the list page.
- **Acceptance criteria.** No Delete control on the Lists rows. A list with one title shows one poster, with none shows none. Reorder, take off, rename, duplicate-name and delete all behave as before. Bulk selection still works.
- **Blocked by.** Slice 3.

### Slice 9. Title pages

- **What to build.** Sections 8.6 and 8.7, for held and unheld titles.
- **Acceptance criteria.** Show and film pages match the reference. The Up next row is raised and labelled. A two-line name still meets section 10's floors.
- **Blocked by.** Slices 3 and 4.

### Slice 10. Search

- **What to build.** Section 8.3.
- **Acceptance criteria.** A held title shows "In your library" and neither add action. A lost add raises one toast.
- **Blocked by.** Slice 3.

### Slice 11. You and Settings

- **What to build.** Sections 8.8 and 8.9.
- **Acceptance criteria.** The heatmap uses the five-step neutral ramp. Settings has no filled button. A 24-character display name truncates without pushing the settings button off screen. No real calendar token appears in any test or snapshot.
- **Blocked by.** Slice 3.

### Slice 12. Sign in, first run, import

- **What to build.** Sections 8.10 to 8.12.
- **Acceptance criteria.** Each state in `states.png` for these screens renders with its exact wording. Import shows a progress bar while running and "Open your library" when done.
- **Blocked by.** Slice 3.

### Slice 13. Motion

- **What to build.** Sections 11.1 and 11.2.
- **Acceptance criteria.** Each moment plays as its row describes and has its reduced-motion version. No new duration is typed at a call site. Nothing animates `width`, `height`, `margin` or `gap`. Write timing, the mark hold and the Undo window are unchanged.
- **Blocked by.** Slices 6 and 9.

### Slice 14. Gestures

- **What to build.** Section 11.3.
- **Acceptance criteria.** Both gestures pass their pure-rule suites. A swipe short of 40px records nothing. Vertical scroll is never stolen. One Undo reverses a whole painted stroke. Everything a gesture does is also reachable by tap.
- **Blocked by.** Slices 5 and 13, and the finding for open question 3.

### Slice 15. Sweep

- **What to build.** Remove tokens, utilities and modules nothing reads any more. Rewrite the comments in `globals.css` and `accent-meaning.ts` that describe the old palette. Run the full Vitest and Playwright suites.
- **Acceptance criteria.** No dead token (`tests/press-spring.test.ts`'s rule, applied by hand to the rest). Every comment that states a colour, font or meaning is true of the new system. No screen has more than one filled button outside the exceptions in section 5.2.
- **Blocked by.** Everything above.

## 15. Reference files

In `docs/redesign/reference/`. Each board is a `.png` and a `.html`.

| Screen | Dark | Light |
| --- | --- | --- |
| Tonight | `tonight.dark` | `tonight.light` |
| Coming up | `coming-up.dark` | `coming-up.light` |
| Search | `search.dark` | `search.light` |
| Library | `library.dark` | `library.light` |
| Library, empty | `library-empty.dark` | `library-empty.light` |
| Lists | `lists.dark` | `lists.light` |
| A list | `list.dark` | `list.light` |
| Title, a show | `title-show.dark` | `title-show.light` |
| Title, a film | `title-film.dark` | `title-film.light` |
| You | `you.dark` | `you.light` |
| Settings | `settings.dark` | `settings.light` |
| Sign in | `sign-in.dark` | `sign-in.light` |
| First run | `first-run.dark` | `first-run.light` |
| Import, running | `import.dark` | `import.light` |
| Desktop, Tonight | `desktop-tonight.dark` | `desktop-tonight.light` |
| Desktop, Library | `desktop-library.dark` | `desktop-library.light` |

| Board | File | Holds |
| --- | --- | --- |
| Foundations | `foundations` | Palette, emphasis rules, type specimens, components, the no-artwork tile |
| Feedback | `feedback` | The mark flow in stills, loading, write lost, offline, keyboard focus |
| States | `states` | Every error, empty and dialog state for the newer screens, with wording |
| Title tint | `tint-rule` | The rule, worked examples, the scrim floors |
| Motion | `motion-spec` | Timing, easing, the moments table, guardrails |
| Gestures | `motion-gestures` | Both gestures; the HTML plays in a loop |
| Motion prototype | `motion-prototype.source.txt` | Source of the interactive prototype: keyframes and the state logic behind section 11.2. It needs the design canvas to run, so it is here to read |

The light files were derived from the dark ones by swapping tokens, so a difference between a pair that is not a token swap is a mistake in the reference, not a design intent.

## 16. What has not been verified

- The designs use tidy sample titles. Very long titles, shows with twenty seasons and non-Latin titles are specified in words above but were not drawn.
- Every board was rendered and looked at once, as a static picture. Nothing here has run inside the app.
- The motion was prototyped on the design canvas, not on a phone. How the two gestures feel, and whether swipe to mark collides with Android's back gesture in practice, can only be judged on the device.
- The contrast figures were computed with the same formulas as `tests/support/contrast.ts`, outside the repo's own test run.
- Claims about existing code were checked by reading it at `efb4b59`, not by running it. Where this document says a test "should stay green", that is a reading of the test, not a result.
