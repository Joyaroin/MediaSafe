# Refined MediaSafe: visual reference

[refined.html](refined.html) is the look agreed with Adham on 28 December 2026: the whole app, clickable, in one file that
opens with no server. Its **Customize** panel starts on his choices; the other choices are only there to compare. It runs
on a demo account with public TMDB data and saves nothing. **Its code is for looking at, never for porting**: build in the
app's own patterns.

**It wins over** `docs/redesign/` and `design/simpler-flows/` where they differ on looks or movement. **A spec wins over it.**

## His choices

| | Choice |
| --- | --- |
| Colour | Black and coral, in dark and light. Coral is the scheme's own accent, never taken from a poster |
| App icon | The safe dial, on a dark tile |
| Headings | Sans |
| Tonight | Opens with one pick |
| Not watched yet | An outlined tick; watched is a solid one |
| Library | One grid with filters |
| Coming up | A week, then dates |
| Cast, where to watch | Round photos; logo and name |
| Phone tabs | Icons |
| Movement | Smooth, normal speed |
| Opening a title | The poster grows into place, if it can be made smooth; otherwise a fade |
| Changing screen | Slides across |
| Marking watched | The tick draws itself |
| Next pick on Tonight | The card is tossed aside |
| Finishing a season | Light runs along the bar |
| Pointing at a poster | It lifts |

## Rules agreed with it

- **Nothing is ever underlined**, in any state, and no selected tab has a bar under it. Pointing at a control brightens or
  fills it, picking it fills or outlines it, and keyboard focus draws a ring.
- **An error never looks like a button.** It has its own deeper red, a warning sign and words. Its *Try again* is in the
  text colour, not coral.
- *Not tonight* puts a show away until tomorrow, on that device.
- Tonight keeps the 12 most recent shows in view and folds the rest under *Been a while*. The demo account is small, so
  the reference folds after 5.
- Undo is in one place. Removing a title and deleting a list ask first instead, because they can't be undone.
