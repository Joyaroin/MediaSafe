# MediaSafe

A personal tracker for films and shows: what you are watching, what you have watched, and what
airs next.

## Language

### Episodes

**Aired**:
An episode whose air date is known and is on or before today. An episode with no air date has
not aired.
_Avoid_: Out, available

**Released**:
A film whose release date is known and is on or before today — a film's *Aired*. A film with no
release date has not been released.
_Avoid_: Out, available

**Up next episode**:
The episode after the furthest one a reader has watched in a title. It is a position, not a
promise that it can be watched — it may not have aired.
_Avoid_: Next episode, current episode

**Placeholder name**:
A name TMDB gives an episode before the real one is known, of the form "Episode N". It is
treated as no name.

### Title page

**Where to watch**:
The services a title can be streamed on in Canada, never the shops that rent or sell it.

### Up next

**Tonight**:
The destination for what the reader can watch right now, under the reader's own date. At the top,
*How long have you got?*, then one **pick**: the first of Keep watching, else of Been a while, else
of Start something new, of what the time choice takes.
The pick says where to watch it, and each Keep watching row shows its first service's logo.
Under it: Keep watching, Been a while and Start something new, none of them holding the pick. Then
Coming up's next dates, the first 5 within 21 days, each show once; in a wide computer window they
stand beside the rest. Nothing changes place while a mark is still held. A Not started show
starts from its earliest aired episode: of the aired episodes in seasons above 0, the one with the
lowest season number, then the lowest episode number. For most shows that is S1 E1. The first tab,
and the screen the app opens on.
_Avoid_: Up next (the episode, not the screen), home

**Time choice**:
The answer to *How long have you got?*: Any length, Half an hour (episodes of up to 35 minutes), An
hour (up to 65) or A film (films only). An episode of unknown length is under Any length only. It
is Any length on a fresh load and after Tonight's own tab is pressed again, and is as it was left
after opening a title and coming back. One made while a mark is held waits for the last hold. When
nothing fits, Tonight says so where the pick would be.
_Avoid_: Filter, duration

**Put away**:
A pick set aside with *Not tonight* until 05:00 on the device's clock. It is absent from Tonight
except *Coming up*. *Undo* takes back one press, and *Bring back* returns the titles put away here.
The change waits for the last held mark, but the message shows at once.
_Avoid_: Dropped, snoozed, hidden in Library

**Continue watching**:
Titles whose Up next episode has aired — something the reader can watch right now. Tonight shows
them as **Keep watching**: the 12 most recently watched, after any title whose episodes are still
arriving, and without the pick. The rest are under *Been a while*.
_Avoid_: Watching list, in progress

**Been a while**:
The shows being watched that Keep watching doesn't hold, under a heading on Tonight with their
count, without the pick. The heading opens and closes the list. It is closed on a fresh load and
after Tonight's own tab is pressed again, and is as it was left after opening a title and coming
back.
_Avoid_: Old friends, paused, stalled

**Start something new**:
Tonight's one shelf of things to begin: Not started shows with an aired episode, and released
films with no watch that aren't Dropped. Newest added first, then by name, up to 12, and never the
pick. It chooses from every such film and the 48 most recently added such shows.
_Avoid_: Films to watch (as a list's name), recommendations

**Not started**:
A show in the reader's library with no watches that isn't Dropped.
_Avoid_: Watchlist (for a show), New. "Watchlist" stays the database state.

**Waiting for new episodes**:
The Library section and title-page state, for a show that is caught up: every aired episode is
watched and more are expected. The database value stays `caught_up`. A caught-up show whose
next episode has a date is also *Coming back*; the section is the state, *Coming back* is the
schedule.
_Avoid_: Caught up (in the UI)

**To watch**:
The UI's word for a film in the reader's library with no watch — the database state
`watchlist`, which a show with no watches shares and the UI calls *Not started*. A released
one can be on Tonight; an unreleased one is in Library's Coming soon.
_Avoid_: Watchlist (in the UI)

**Coming back**:
A title whose Up next episode has not aired. It appears in Coming up, never in Continue
watching.
_Avoid_: Returning, on hiatus

**Coming up**:
The dated schedule of episodes that air today or later and films that are released today or
later, for titles the reader follows.
_Avoid_: Upcoming, schedule, calendar
