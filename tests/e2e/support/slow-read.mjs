/**
 * The server's half of `slow-read.ts`, preloaded into the server `playwright.config.ts`
 * starts (`node --import`): one account's read of one tab waits, or fails, when a test says.
 *
 * It holds the **database** read, on its way out. While `.holds/` has a hold for an account
 * and a tab, the first query carrying that account's id, made by a GET of that tab, is not
 * sent to Postgres until the hold ends. A query of the `user` table is let through: the
 * session is read that way, and the layout waits for it, so holding it would hold back the
 * loading screen too. A query without the account's id is never held, so another account's
 * read can't be.
 *
 * The database driver sends a queued query from whichever request freed a connection, so a
 * query does not say whose it is. Until a hold has caught its read, the page requests of
 * that account are therefore answered one at a time. Every other request, and every request
 * once the read is caught, runs as it comes.
 *
 * The **cache** is in front of those reads, so while an account has a hold, its cache
 * lookups answer *nothing there* and the read goes on to the database. What it stores
 * meanwhile is never found again.
 *
 * A held account's requests are also answered uncompressed while its hold is on.
 *
 * Both are done at the socket (`net.Socket#write`): the app's database client is bundled
 * into the server's chunks, where no preload reaches it.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";

/** `slow-read.ts` has the same one. */
const DIRECTORY = fileURLToPath(new URL("../.holds/", import.meta.url));

const reached = ({ file }) => existsSync(file.replace(/\.json$/, ".reached"));

/** Whether this cookie is the held account's. A fixture session's token starts with the end
 *  of its account's id (`fixture-session.ts`). */
const ofAccount = (cookie, hold) => cookie.includes(hold.userId.slice(-36));

/** Whether this cookie's account has a hold that has caught nothing yet. */
const waitedFor = (cookie) => holds().some((hold) => ofAccount(cookie, hold) && !reached(hold));

/** The page requests taking turns: the one running, and those waiting. */
const running = new Set();
const turns = [];

function next() {
  while (turns.length > 0 && (running.size === 0 || !waitedFor(turns[0].cookie))) {
    turns.shift().start();
  }
}

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, ...args) {
  if (event !== "request") return emit.call(this, event, ...args);
  const [{ method, url, headers }, response] = args;
  const request = { method, path: new URL(url, "http://localhost").pathname };
  const cookie = headers.cookie ?? "";
  // Uncompressed: WebKit keeps back part of a gzip answer that hasn't ended, the loading
  // screen with it.
  if (holds().some((hold) => ofAccount(cookie, hold))) delete headers["accept-encoding"];
  if (request.path.startsWith("/_next/") || !waitedFor(cookie)) {
    return emit.call(this, event, ...args);
  }
  const start = () => {
    // The browser gave up while it waited. No `close` is to come, so this one would never
    // leave `running`, and every request after it would wait for it.
    if (response.destroyed) return;
    running.add(request);
    response.once("close", () => {
      running.delete(request);
      next();
    });
    emit.call(this, event, ...args);
  };
  turns.push({ cookie, start });
  next();
  return true;
};

/** `null` where the file or the directory has gone: the test is over, or let go. */
function unlessGone(read) {
  try {
    return read();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

const readHold = (file) => unlessGone(() => JSON.parse(readFileSync(file, "utf8")));

/** The holds that are on. */
function holds() {
  const names = unlessGone(() => readdirSync(DIRECTORY));
  if (names === null) return [];
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const file = `${DIRECTORY}${name}`;
      const hold = readHold(file);
      return hold?.state === "held" ? { ...hold, file } : null;
    })
    .filter((hold) => hold !== null);
}

/**
 * The messages this write completes on a WebSocket to the database, unmasked: what a query
 * sends, its values as text. `state.left` is the frame still arriving.
 */
function messages(state, chunk) {
  let left = Buffer.concat([state.left, chunk]);
  const whole = [];
  while (left.length >= 2) {
    const short = left[1] & 0x7f;
    let start = short === 126 ? 4 : short === 127 ? 10 : 2;
    const masked = (left[1] & 0x80) !== 0;
    if (left.length < start + (masked ? 4 : 0)) break;
    const length =
      short === 126 ? left.readUInt16BE(2) : short === 127 ? Number(left.readBigUInt64BE(2)) : short;
    const mask = masked ? left.subarray(start, start + 4) : null;
    if (masked) start += 4;
    if (left.length < start + length) break;
    const message = Buffer.from(left.subarray(start, start + length));
    if (mask) for (let at = 0; at < message.length; at += 1) message[at] ^= mask[at % 4];
    whole.push(message);
    left = left.subarray(start + length);
  }
  state.left = Buffer.from(left);
  return whole;
}

/** In the text of the session's read of its user, and of Settings' read of the links. */
const SESSION_READ = 'from "user" where';

const write = net.Socket.prototype.write;
const decoding = new WeakMap();
/** The writes a held socket has been given since, in order. */
const waiting = new WeakMap();

const portOf = (address) => (address ? Number(new URL(address).port) : undefined);

/** Until the test ends the hold: let go, the writes go out. Failed, the connection drops. */
function wait(socket, file) {
  const look = () => {
    const state = readHold(file)?.state;
    if (state === "held") return void setTimeout(look, 20);
    const queued = waiting.get(socket);
    waiting.delete(socket);
    if (state === "failed") socket.destroy();
    else for (const args of queued) write.apply(socket, args);
  };
  setTimeout(look, 20);
}

/** A cache command that names an account with a hold is about an entry of its own: a lookup
 *  finds nothing, and what a store puts there no lookup finds. */
function missing(chunk) {
  const on = holds();
  if (on.length === 0) return chunk;
  const text = chunk.toString("latin1");
  if (!on.some(({ userId }) => text.includes(userId))) return chunk;
  // The same length, so the command's own counts still hold.
  const other = text.replaceAll("ordered:entry:", `ordered:${randomUUID().slice(0, 5)}:`);
  // A string is left one: as latin1 its letters past ASCII would be other bytes.
  return typeof chunk === "string" ? other : Buffer.from(other, "latin1");
}

net.Socket.prototype.write = function (...args) {
  const queued = waiting.get(this);
  if (queued) {
    queued.push(args);
    return true;
  }
  const { DATABASE_WS_PROXY: proxy, VALKEY_URL: cache } = process.env;
  const port = this.remotePort;
  if (port === undefined) return write.apply(this, args);

  if (port === portOf(cache)) {
    const [chunk, ...rest] = args;
    return write.call(this, missing(chunk), ...rest);
  }

  if (!proxy || port !== portOf(`ws://${proxy}`)) return write.apply(this, args);

  const chunk = Buffer.from(args[0], typeof args[1] === "string" ? args[1] : undefined);
  // The request that opens the WebSocket is not a frame.
  if (chunk.subarray(0, 4).toString("latin1") === "GET ") return write.apply(this, args);
  let state = decoding.get(this);
  if (!state) decoding.set(this, (state = { left: Buffer.alloc(0) }));
  const sent = messages(state, chunk);

  const [request, another] = running;
  if (!request || another || request.method !== "GET" || sent.length === 0) {
    return write.apply(this, args);
  }
  /* One frame carries a query's text and its values. */
  const hold = holds().find(
    (on) =>
      on.tab === request.path &&
      !reached(on) &&
      sent.some((message) => message.includes(on.userId) && !message.includes(SESSION_READ)),
  );
  if (!hold) return write.apply(this, args);

  // One query of a request is enough to keep its page waiting, and takes one connection.
  running.delete(request);
  setImmediate(next);
  waiting.set(this, [args]);
  appendFileSync(hold.file.replace(/\.json$/, ".reached"), "held\n");
  wait(this, hold.file);
  return true;
};
