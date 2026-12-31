"use client";

/**
 * A message belongs to the setting it changes, not to the control on screen, and it holds
 * the newest change asked for — issue #848. With no React in it.
 *
 * For each setting this keeps which change was asked for last, which are on their way, how
 * new the server's word is known to be, and each message with its newest change. It lasts as
 * long as the page does, so it outlives the control that asked.
 *
 * **It keeps no link.** Two settings' answers are secret links. A landed value is handed to
 * the control on screen, which holds it until `draw` says to show it. It stays here only for
 * a change with a `landed`, until that has run.
 *
 * `"use client"` for `write-failure.ts`'s reason: module state on the server is shared by
 * every account.
 *
 * The rule, with *newer* meaning asked for later:
 *
 * - A newer change that lands takes the message away; one that is lost leaves one message,
 *   whose *Try again* sends it.
 * - An older change's answer raises nothing. Landed, it counts for whatever nothing newer
 *   has answered for, and is drawn once the newest one has been answered.
 * - *Try again* sends nothing while its change, or a newer one, is on its way.
 * - A control sends one change at a time. One sent before it came on screen doesn't count.
 */

import { writeFailures, type WriteFailureHandle, type WriteFailureStore } from "./write-failure";

export type Answer<V> =
  | { readonly ok: true; readonly value: V }
  | { readonly ok: false; readonly reference: string | null };

/**
 * One change the reader asked for. It stays here after its control has gone, so it is made by
 * a function outside the component and holds nothing of that control.
 */
export interface Change<V> {
  /** Which of the setting's messages it shares: changes that replace or undo each other. */
  readonly message: string;
  /** That message's title, for `writeFailures`. */
  readonly title: string;
  /**
   * What its answer tells about the setting, where that is more than one thing and not every
   * change tells all of them: *Last watched*'s on and off, and its link. Each is ordered by
   * itself. Its message's name where left out.
   */
  readonly tells?: readonly string[];
  send(): Promise<Answer<V>>;
  /** What a save does once it lands, with a control on screen or not. */
  landed?(value: V): void;
}

/** The control on screen. */
export interface Screen<V> {
  /** The messages of the changes sent since it came on screen and not yet answered. */
  saving(messages: readonly string[]): void;
  /**
   * The server holds `value`: keep what it tells about `news`, the things no newer answer
   * has told. `draw` says when to show it.
   */
  holds(value: V, news: readonly string[]): void;
  /** Show what the server holds. */
  draw(): void;
}

/** One stay on screen of one control. */
export interface Visit<V> {
  /** A press. Sends nothing while a change sent in this visit is unanswered. */
  ask(change: Change<V>): Promise<void>;
  /**
   * The reader chose what is saved already, which takes the message away. `false`, having
   * done nothing, while a change is on its way: what is shown may not stay saved, so the
   * choice has to be sent.
   */
  unchanged(message: string): boolean;
  leave(): void;
}

interface Message<V> {
  newest: { readonly number: number; readonly change: Change<V> } | null;
  toast: WriteFailureHandle | null;
}

interface Setting<V> {
  /** The number of the newest change asked for. */
  asked: number;
  onItsWay: Set<number>;
  /** For each thing told, the number of the newest change whose answer told it. */
  held: Map<string, number>;
  /** What that change does once it lands, not done yet. */
  landed: (() => void) | null;
  messages: Map<string, Message<V>>;
  here: { readonly screen: Screen<V>; readonly saving: Set<string> } | null;
}

export function createNewestChanges(failures: WriteFailureStore = writeFailures) {
  // `never`: each setting has a value type of its own, set by whoever arrives at it.
  const settings = new Map<string, Setting<never>>();
  let count = 0;

  function settingOf<V>(name: string): Setting<V> {
    let setting = settings.get(name) as Setting<V> | undefined;
    if (!setting) {
      setting = {
        asked: 0,
        onItsWay: new Set(),
        held: new Map(),
        landed: null,
        messages: new Map(),
        here: null,
      };
      settings.set(name, setting as unknown as Setting<never>);
    }
    return setting;
  }

  function messageOf<V>(setting: Setting<V>, name: string): Message<V> {
    let message = setting.messages.get(name);
    if (!message) {
      message = { newest: null, toast: null };
      setting.messages.set(name, message);
    }
    return message;
  }

  async function send<V>(setting: Setting<V>, change: Change<V>): Promise<void> {
    const number = (count += 1);
    const message = messageOf(setting, change.message);
    message.newest = { number, change };
    setting.asked = number;
    setting.onItsWay.add(number);

    const here = setting.here;
    here?.saving.add(change.message);
    here?.screen.saving([...here.saving]);

    let answer: Answer<V>;
    try {
      answer = await change.send();
    } finally {
      // A thrown save is a redirect to sign-in. It raises nothing and doesn't stay on its
      // way, and the control it was sent from is left saving while sign-in loads.
      setting.onItsWay.delete(number);
    }

    if (here && here === setting.here) {
      here.saving.delete(change.message);
      here.screen.saving([...here.saving]);
    }

    let news: readonly string[] = [];
    if (answer.ok) {
      const { value } = answer;
      news = (change.tells ?? [change.message]).filter(
        (told) => number > (setting.held.get(told) ?? 0),
      );
      if (news.length > 0) {
        for (const told of news) setting.held.set(told, number);
        setting.here?.screen.holds(value, news);
        setting.landed = change.landed ? () => change.landed?.(value) : null;
      }
    }

    if (message.newest?.number === number) {
      if (answer.ok) {
        message.toast?.resolve();
        message.toast = null;
      } else if (!message.toast?.standing()) {
        message.toast = failures.raise({
          title: change.title,
          reference: answer.reference,
          retry: () => retry(setting, message),
        });
      }
    }

    // The newest change's answer decides what is shown, and until it comes nothing moves.
    if (setting.onItsWay.has(setting.asked)) return;
    if (news.length === 0 && number !== setting.asked) return;
    setting.here?.screen.draw();
    setting.landed?.();
    setting.landed = null;
  }

  function retry<V>(setting: Setting<V>, message: Message<V>): void {
    const newest = message.newest;
    if (!newest) return;
    if ([...setting.onItsWay].some((number) => number >= newest.number)) return;
    void send(setting, newest.change);
  }

  return {
    /** A control has come on screen, showing what the server said. */
    arrive<V>(name: string, screen: Screen<V>): Visit<V> {
      const setting = settingOf<V>(name);
      const here = { screen, saving: new Set<string>() };
      setting.here = here;

      return {
        ask: async (change) => {
          if (here.saving.size === 0) await send(setting, change);
        },
        unchanged(messageName) {
          if (setting.onItsWay.size > 0) return false;
          const message = messageOf(setting, messageName);
          message.toast?.resolve();
          message.toast = null;
          message.newest = null;
          return true;
        },
        leave() {
          if (setting.here === here) setting.here = null;
        },
      };
    },
  };
}

/** The app's one. */
export const newestChanges = createNewestChanges();
