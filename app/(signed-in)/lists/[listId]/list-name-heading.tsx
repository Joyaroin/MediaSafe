"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

import { PLAIN_BUTTON, PRIMARY_BUTTON } from "@/app/buttons";
import { renameListAction, type RenameListActionOutcome } from "@/app/(signed-in)/lists/actions";
import { LIST_NAME_MAX_LENGTH } from "@/db/access";
import { newestChanges, type Answer, type Change, type Visit } from "@/errors/newest-change";
import { referenceFor } from "@/errors/reference";
import { rethrowFromWrite } from "@/errors/signed-out";
import { WarningSign } from "@/errors/warning-sign";

/**
 * A list's name, and the way to change it — issue #357; a typo in a list name used to be
 * permanent.
 *
 * *Rename*, from the page's three-dot menu (Charcoal, handoff §8.5), turns the heading into
 * a field in place. The name and whether it is being edited belong to
 * `list-detail-surface.tsx`, because the menu that starts a rename and the take-off toast
 * that names the list both sit outside this component. A name another of this account's lists
 * already has is the reader's to fix, so it is said beside the field and nothing is sent
 * again; a lost write raises the write-failure toast and puts the old name back. The new
 * name shows from the press, and the lists read's cache is busted by the action.
 *
 * The message belongs to the list's name, not to this form (#850): `errors/newest-change.ts`
 * says which rename it holds, what its *Try again* sends and which answer counts. Each time
 * the surface makes this afresh is a new visit, so a rename cancelled while on its way does
 * not hold back the next one.
 */
export function ListNameHeading({
  listId,
  name,
  saved,
  refused,
  onNameChange: setName,
  editing,
  onEditingChange: setEditing,
  onRefused,
}: {
  readonly listId: string;
  readonly name: string;
  /** The name the server is known to hold, kept by the surface. */
  readonly saved: RefObject<string>;
  /** A name *Try again* was told another list has, for the form to open with. */
  readonly refused: string | null;
  readonly onNameChange: (name: string) => void;
  readonly editing: boolean;
  readonly onEditingChange: (editing: boolean) => void;
  readonly onRefused: (name: string) => void;
}) {
  // Seeded each time editing starts: the surface mounts this form afresh per rename.
  const [draft, setDraft] = useState(refused ?? name);
  const [duplicate, setDuplicate] = useState(refused !== null);
  const [pending, setPending] = useState(false);
  const visit = useRef<Visit<string> | null>(null);

  useEffect(() => {
    const arrived = newestChanges.arrive<string>(`list-name:${listId}`, {
      saving: (messages) => setPending(messages.length > 0),
      holds: (next) => {
        saved.current = next;
      },
      draw: () => setName(saved.current),
      answered: (answer, retried) => {
        if (answer.ok) {
          setEditing(false);
        } else if ("refused" in answer) {
          if (retried) onRefused(answer.refused);
          else setDuplicate(true);
        } else if (!retried) {
          setEditing(false);
        }
      },
    });
    visit.current = arrived;
    return arrived.leave;
  }, [listId, saved, setName, setEditing, onRefused]);

  function save(next: string): void {
    const trimmed = next.trim();
    // The name the list has sends nothing, unless a rename on its way may not leave it so.
    if (trimmed.length === 0 || (trimmed === name && visit.current?.unchanged("name"))) {
      setEditing(false);
      return;
    }

    setDuplicate(false);
    void visit.current?.ask(changeTo(trimmed, listId, saved, setName));
  }

  if (!editing) {
    return <h1 className="screen-title text-screen break-words text-text">{name}</h1>;
  }

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save(draft);
      }}
    >
      <label className="field-well flex h-12 min-w-0 flex-1 items-center px-3.5 sm:max-w-[360px]">
        <span className="sr-only">List name</span>
        <input
          type="text"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setDuplicate(false);
          }}
          maxLength={LIST_NAME_MAX_LENGTH}
          autoFocus
          aria-invalid={duplicate}
          aria-describedby={duplicate ? "rename-duplicate" : undefined}
          className="w-full bg-transparent text-bill-xs text-text focus:outline-none"
        />
      </label>
      <button type="submit" disabled={pending} className={PRIMARY_BUTTON}>
        Save
      </button>
      <button type="button" onClick={() => setEditing(false)} className={PLAIN_BUTTON}>
        Cancel
      </button>
      {duplicate ? (
        <p id="rename-duplicate" role="alert" className="flex w-full items-start gap-2 text-item font-medium text-text">
          <WarningSign className="mt-0.5 h-4 w-4" />
          You already have a list with that name.
        </p>
      ) : null}
    </form>
  );
}

/** `saved` and `show` are the list's page's, not the form's: *Cancel* may take that away first. */
function changeTo(
  name: string,
  listId: string,
  saved: RefObject<string>,
  show: (name: string) => void,
): Change<string> {
  return {
    message: "name",
    // Read when the message is raised: the name the list still has.
    get title() {
      return saved.current;
    },
    send: () => {
      show(name);
      return write(listId, name);
    },
  };
}

async function write(listId: string, name: string): Promise<Answer<string>> {
  const part = `list-creation:${name}`;
  const creation = newestChanges.inOrder(part);
  const outcome = await rename(listId, name);
  if (outcome.ok) {
    creation.landed([part, `list-delete:${listId}`]);
    return { ok: true, value: outcome.name };
  }
  return outcome.reason === "duplicate"
    ? { ok: false, refused: name }
    : { ok: false, reference: outcome.reference };
}

async function rename(listId: string, name: string): Promise<RenameListActionOutcome> {
  try {
    return await renameListAction(listId, name);
  } catch (error) {
    rethrowFromWrite(error);
    return { ok: false, reason: "failed", reference: referenceFor(error, { surface: "lists" }) };
  }
}
