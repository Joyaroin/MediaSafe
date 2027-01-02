"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";

import { HOW_FAR_YOU_ARE } from "@/app/accent-meaning";
import { MENU_ITEM, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/app/buttons";
import { episodeCode } from "@/app/(signed-in)/up-next/episode-card-line";
import type { EpisodeDetail, LibraryState, WatchTarget } from "@/db/access";
import type { TitleKind } from "@/tmdb/mirror";
import { AddToListControl } from "./add-to-list-control";
import { CheckmarkIcon } from "./checkmark-icon";
import { canStopWatching, stateLabel } from "./library-state";
import { episodeFullName } from "./season-grouping";
import { titlePrimaryAction } from "./title-page";
import { UnwatchIcon } from "./unwatch-icon";
import { useWatchMark } from "./use-watch-mark";
import { watchMarks } from "./watch-marks";

/**
 * An owned title's main action and its list button.
 *
 * The main button is `titlePrimaryAction`'s answer, not a branch written here, so the rule
 * for what a title page offers lives in one tested place.
 */
export function TitleActions({
  libraryEntryId,
  titleId,
  titleName,
  posterPath,
  kind,
  state,
  nextEpisode,
  filmWatchTargets,
  saving,
}: {
  libraryEntryId: string;
  titleId: string;
  titleName: string;
  posterPath: string | null;
  kind: TitleKind;
  state: LibraryState;
  /** The episode the main button offers, read live from the season list's marks. */
  nextEpisode: EpisodeDetail | null;
  filmWatchTargets?: readonly WatchTarget[];
  saving: boolean;
}) {
  const action = titlePrimaryAction({ owned: true, kind, state, nextEpisode });

  return (
    <>
      {action.kind === "mark-episode" ? (
        // Keyed on the episode, so marking one hands the button to the next with fresh state.
        <MarkEpisodeButton
          key={action.episode.id}
          label={action.label}
          episode={action.episode}
          libraryEntryId={libraryEntryId}
          titleName={titleName}
          posterPath={posterPath}
        />
      ) : null}

      {action.kind === "mark-film" || action.kind === "rewatch-film" ? (
        <MarkFilmButton
          label={action.label}
          watched={action.kind === "rewatch-film"}
          watchTargets={filmWatchTargets}
          libraryEntryId={libraryEntryId}
          titleName={titleName}
          posterPath={posterPath}
          saving={saving}
        />
      ) : null}

      <AddToListControl key={titleId} titleId={titleId} titleName={titleName} />
    </>
  );
}

function MarkEpisodeButton({
  label,
  episode,
  libraryEntryId,
  titleName,
  posterPath,
}: {
  label: string;
  episode: EpisodeDetail;
  libraryEntryId: string;
  titleName: string;
  posterPath: string | null;
}) {
  const fullName = episodeFullName(episode);
  const { watched, pending, attempt } = useWatchMark({
    initialWatched: episode.watched,
    initialWatches: episode.watches,
    watchTargets: episode.watchTargets,
    libraryEntryId,
    episodeId: episode.id,
    titleName,
    posterPath,
    episodeName: fullName,
    episodeCode: episodeCode(episode.seasonNo, episode.episodeNo),
  });

  return (
    <button
      type="button"
      onClick={attempt}
      disabled={pending || watched}
      aria-label={`Mark ${fullName} watched`}
      className={`${PRIMARY_BUTTON} flex-1`}
    >
      <CheckmarkIcon className="h-4 w-4" />
      {label}
    </button>
  );
}

function MarkFilmButton({
  label,
  watched,
  watchTargets,
  libraryEntryId,
  titleName,
  posterPath,
  saving,
}: {
  label: string;
  watched: boolean;
  watchTargets?: readonly WatchTarget[];
  libraryEntryId: string;
  titleName: string;
  posterPath: string | null;
  saving: boolean;
}) {
  const { pending, attempt } = useWatchMark({
    initialWatched: watched,
    initialWatches: watchTargets?.length,
    watchTargets,
    libraryEntryId,
    episodeId: null,
    titleName,
    posterPath,
  });

  return (
    <button
      type="button"
      onClick={() => {
        if (!watchMarks.saving(libraryEntryId)) void attempt();
      }}
      disabled={pending || saving}
      aria-label={watched ? `Record another watch of ${titleName}` : `Mark ${titleName} watched`}
      // Filled only while it is a mark. Once the film is watched the action is *Watch
      // again*, and that is not the one main action of the page any more (Charcoal §8.7).
      className={`${watched ? SECONDARY_BUTTON : PRIMARY_BUTTON} flex-1`}
    >
      <CheckmarkIcon className="h-4 w-4" />
      {label}
    </button>
  );
}

const MENU_EDGE = 12;
const MENU_GAP = 8;
const STATE_ITEM = `${MENU_ITEM} h-auto min-h-[44px] py-2 text-text aria-disabled:opacity-50`;

function placeStateMenu(trigger: HTMLButtonElement, panel: HTMLDivElement) {
  const anchor = trigger.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const below = clientHeight - anchor.bottom - MENU_GAP - MENU_EDGE;
  const above = anchor.top - MENU_GAP - MENU_EDGE;
  const aboveTrigger = panel.scrollHeight > below && above > below;

  panel.style.maxHeight = `${Math.max(0, aboveTrigger ? above : below)}px`;
  const { width, height } = panel.getBoundingClientRect();
  panel.style.left = `${Math.max(MENU_EDGE, Math.min(anchor.left, clientWidth - width - MENU_EDGE))}px`;
  panel.style.top = `${Math.max(
    MENU_EDGE,
    aboveTrigger ? anchor.top - MENU_GAP - height : anchor.bottom + MENU_GAP,
  )}px`;
}

const noSubscription = () => () => {};

/** The title page uses the raised menu rows with a native top-layer popover for light dismissal. */
export function HeroState({
  libraryEntryId,
  titleName,
  kind,
  state,
  saving,
}: {
  libraryEntryId: string;
  titleName: string;
  kind: TitleKind;
  state: LibraryState;
  saving: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /* The server's drawing and the browser's first one say false. */
  const mounted = useSyncExternalStore(noSubscription, () => true, () => false);
  const dropped = state === "abandoned";
  const naming = { title: titleName };
  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const button = trigger.current;
    const panel = menu.current;
    const reposition = () => placeStateMenu(button, panel);
    const observer = new ResizeObserver(reposition);
    observer.observe(button);
    observer.observe(panel);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open]);

  /* A new state has other items, so the open menu closes and the state takes the focus. */
  useLayoutEffect(() => {
    if (!menu.current?.matches(":popover-open")) return;
    menu.current.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }, [state]);

  function close(returnFocus = false) {
    menu.current?.hidePopover();
    if (returnFocus) trigger.current?.focus({ preventScroll: true });
  }

  function show(last = false) {
    if (!menu.current || !trigger.current) return;
    trigger.current.focus({ preventScroll: true });
    menu.current.showPopover();
    placeStateMenu(trigger.current, menu.current);
    const options = items();
    (last ? options.at(-1) : options[0])?.focus({ preventScroll: true });
  }

  function navigateMenu(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      close(true);
      return;
    }
    const options = items();
    const current = options.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (current + 1) % options.length,
      ArrowUp: (current <= 0 ? options.length : current) - 1,
      Home: 0,
      End: options.length - 1,
    }[event.key as "ArrowDown" | "ArrowUp" | "Home" | "End"];
    if (next === undefined) return;
    event.preventDefault();
    options[next]?.focus();
  }

  function choose(action: () => Promise<unknown>) {
    if (watchMarks.saving(libraryEntryId)) return;
    close(true);
    void action();
  }

  return (
    <>
      <button
        id={`${id}-state`}
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        // The menu's own button, so a press on it isn't one outside, which would close the menu
        // before the click asks whether it is open. The click then does the toggling. Until this
        // has mounted the browser would open the menu by itself, unplaced and with nothing behind
        // its items, so it isn't the menu's button yet.
        popoverTarget={mounted ? id : undefined}
        onClick={(event) => {
          event.preventDefault();
          if (menu.current?.matches(":popover-open")) close(true);
          else show();
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          show(event.key === "ArrowUp");
        }}
        className={`flex min-h-[44px] max-w-[calc(100%+1rem)] -ml-2 items-center gap-[8px] rounded-[var(--radius-4)] px-2 text-left text-item font-semibold text-text hover:quiet-fill ${open ? "quiet-fill" : ""}`}
      >
        <span
          aria-hidden="true"
          className={`size-[8px] shrink-0 rounded-[var(--radius-full)] ${state === "watching" ? HOW_FAR_YOU_ARE.fill : "bg-dim"}`}
        />
        {/* The chevron is set in the line, so with a large font on a small phone it goes under
            the word, and the word is never split. */}
        <span>
          {stateLabel(kind, state)}
          <svg aria-hidden="true" viewBox="0 0 12 12" className="ml-[8px] inline-block size-3 align-middle" fill="none">
            <path d="m2 4 4 4 4-4" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </span>
      </button>
      <div
        id={id}
        ref={menu}
        popover="auto"
        role="menu"
        aria-labelledby={`${id}-state`}
        aria-describedby={dropped ? `${id}-note` : undefined}
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))}
        onKeyDown={navigateMenu}
        className="fixed inset-auto m-0 w-60 max-w-[calc(100%-24px)] overflow-y-auto rounded-[var(--radius-4)] bg-raised p-1.5 plate-line"
      >
        {dropped ? (
          <p id={`${id}-note`} className="px-3 py-2 text-meta text-dim">
            Watching it again clears this.
          </p>
        ) : null}
        {canStopWatching(kind, state) || (kind === "show" && dropped) ? (
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={saving || undefined}
            className={STATE_ITEM}
            onClick={() => choose(() => watchMarks.setStopped(libraryEntryId, naming, !dropped))}
          >
            {dropped ? "Pick it up again" : "Stop watching"}
          </button>
        ) : null}
        {kind === "film" && state === "finished" ? (
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={saving || undefined}
            className={STATE_ITEM}
            onClick={() => choose(() => watchMarks.unwatch({ libraryEntryId, episodeId: null }, naming))}
          >
            Mark as not watched
          </button>
        ) : null}
        <Link
          href={`/titles/${libraryEntryId}/remove`}
          role="menuitem"
          tabIndex={-1}
          aria-label={`Remove ${titleName} from your library`}
          aria-disabled={saving || undefined}
          onClick={(event) => {
            if (watchMarks.saving(libraryEntryId)) event.preventDefault();
            else close();
          }}
          className={`${STATE_ITEM} gap-2`}
        >
          <UnwatchIcon className="h-4 w-4 shrink-0 fill-danger" />
          Remove from library
        </Link>
      </div>
    </>
  );
}
