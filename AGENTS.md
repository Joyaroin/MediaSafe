<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# The error discipline

Eight constraints govern this codebase. Two of them bite on every read and every write you
will ever add, so they are set out here.

## No `catch` returns `[]`

**Empty and failed are structurally separate.** A read that fails throws. An empty state is
reachable only by a query that succeeded and found nothing.

```ts
// No.
try {
  return await listLibrarySections(userId);
} catch {
  return [];
}

// Yes — there is no `try` at all. The boundary in `app/error.tsx` is what catches this.
return await listLibrarySections(userId);
```

This is not a style preference and it is not about arrays. It is the rule that keeps *the
database is down* from rendering as *you have no titles*. `tvtracker` broke it once, and a
failed read was indistinguishable from an empty library for the whole life of that app.

The same lie has other spellings, and they are all covered: `.catch(() => [])`,
`.then(rows => rows, () => [])`, `catch { rows = [] }`, `catch { return { titles: [] } }`.

**It is enforced, not remembered.** `mediasafe/no-empty-catch` in `eslint.config.mjs` fails
`npm run lint`, which CI runs on every pull request. If you have a case the rule is
wrong about, disable it on the line *with a reason* — and expect that reason to be read.

Catching in order to **report and rethrow** is fine and always was. What the rule forbids is
manufacturing a successful-looking empty result out of a failure.

## Errors are placed by blast radius

Four treatments, four placements, and they are not interchangeable —
*read inline, write toast, auth full-page*. The mechanisms exist already — build
the caller, not a fifth surface.

| Blast radius | Treatment | Where it lives |
| --- | --- | --- |
| One region failed to load | Inline, replacing that region | `app/error.tsx` → `errors/read-failure.tsx` |
| One write was lost | A toast that does not auto-dismiss | `writeFailures.raise()` in `errors/write-failure.ts` |
| A sign-in did not happen | Full-page, on the sign-in surface | `errors/sign-in-failure.tsx` |
| The whole app is unreachable | A sticky banner at the top of the page | `errors/offline-banner.tsx` |

The auth row was the one named and never implemented until issue #42, and it is
full-page for a specific reason: a signed-out reader has one control and no other surface to be
told anything on, so a failure that is not full-page is a failure that is nowhere. `tvtracker`
rendered no auth error at all.

Two rules over all four:

- **Every user-facing string is a plain sentence.** No stack trace, no error code, no
  exception message, no HTTP status. The toast's API takes a title and an episode and
  writes its own sentences, precisely so there is no parameter an exception could arrive in.
- **The one technical string allowed anywhere is the reference id, and it *is* the Sentry
  event id.** Get it from `referenceFor()` in `errors/reference.ts`. Never mint a second
  identifier that then has to be correlated with Sentry — that is the thing this avoids.

## `auth-schema.ts` is generated. Never edit it.

Better Auth's five tables live in `auth-schema.ts`, which `npm run auth:generate` **overwrites
whole**, and which `db/schema.ts` re-exports so drizzle-kit sees one schema and emits one
migration history.

A column added to that file by hand survives exactly until the next regeneration. It then
disappears from the schema drizzle-kit diffs against, and the *next* migration drops it — taking
the data with it. So a column on `user`, `session`, `account`, `verification` or `rate_limit` is
declared in `lib/auth.ts` as a Better Auth `additionalFields` entry, where regeneration reproduces
it. `user.timezone` is the worked example.

MediaSafe's own tables are declared by hand in `db/tables.ts`, and the five derived-state
views in `db/views.ts`; `db/schema.ts` re-exports all three files, because drizzle-kit reads it
alone. Only Better Auth's tables come through the generator.

## The write-failure toast, and how to call it

Its first caller was **the add on the search screen**, issue #55. That add's message is now
the title's, through `libraryPress()` in `app/(signed-in)/catalogue/lost-add.ts` over
`inOrder` in `errors/newest-change.ts`: `search/row-writes.ts`, `add-to-library-control.tsx`
and `remove-title-form.tsx` call it, and it is the pattern to copy where a newer press can
undo an older one. Other writes call `raise()` themselves, such as the watch marks in
`library/watch-marks.ts` and a move on a list in `lists/[listId]/reorder.ts`.

**A redirect is not a lost write.** The `catch` round a server action that writes calls
`rethrowFromWrite(error)` from `errors/signed-out.ts` before anything else, so an ended session
goes to sign-in, which says the change was lost. A write with no `catch` needs one for this; a
read's `catch` calls `rethrowFromRead(error)`, which does the same without the sentence.

`raise()` it when the write is lost, and `resolve()` it when the write lands — including
a retry that lands after a failure. Two rules that are not negotiable:

- **Do not add a timer.** *A lost write is never silent* (§3.3) is the property, and a
  toast that expires on its own makes the write silent again a few seconds later.
- **Raise one toast per lost write, not one per attempt.** A retry that fails again has
  nothing new to say, and a stack of identical toasts buries the title that was lost.

**A setting's message outlives its control.** Where an older *Try again* could undo a newer
change, the control asks `errors/newest-change.ts` which change the message holds and which
answer counts, and keeps no handle of its own. Settings' name, timezone, *Last watched* and
calendar link do, and so does a list's name. A title on a list keeps its message there too,
with `inOrder`: its answers are each said as they come, unless a newer press was answered first.
