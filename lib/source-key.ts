/**
 * The key of a watch the browser asks for, checked where a Server Action takes it. The app
 * sends `crypto.randomUUID()`. An import makes its own keys and doesn't come through here.
 */
export const SOURCE_KEY_MAX = 64;

export function sourceKeyFrom(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > SOURCE_KEY_MAX) {
    throw new Error("Invalid sourceKey value.");
  }
  return value;
}

/** The longest key the app stores: a bulk mark's rows are the browser's key, `:` and an episode's id. */
export const STORED_SOURCE_KEY_MAX = SOURCE_KEY_MAX + 1 + 36;
