import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { config, proxy } from "@/proxy";
import { matcherRunsOn } from "./support/route-manifest";

/**
 * What the gate answers, request by request (issue #669). *Which* routes it stands in front of
 * is the matcher's, and `tests/route-manifest.test.ts` checks that against a build.
 */

const ORIGIN = "http://localhost:3000";

/** A plausible cookie: the gate reads that one is there, not whether it is good. */
const COOKIE = { cookie: "better-auth.session_token=anything" };

/** The header a Server Action is sent with, whatever its value. */
const ACTION = { "next-action": "0123456789abcdef" };

const gate = (method: string, headers: Record<string, string> = {}, path = "/library") =>
  proxy(new NextRequest(`${ORIGIN}${path}`, { method, headers }));

/** `NextResponse.next()`'s mark, and a rewrite's: the two ways a request goes on to the app. */
const passedOn = (response: ReturnType<typeof gate>) =>
  response.headers.has("x-middleware-next") || response.headers.has("x-middleware-rewrite");

describe("a request with no session cookie", () => {
  it.each([
    ["an action", ACTION],
    // Next takes a POST with an empty header for an action too.
    ["an action with an empty header", { "next-action": "" }],
    ["an action with an empty cookie", { ...ACTION, cookie: "better-auth.session_token=" }],
    ["an action with another cookie only", { ...ACTION, cookie: "theme=dark" }],
  ])("is answered with sign-in and never passed on: %s", (_, headers) => {
    const response = gate("POST", headers);

    expect(passedOn(response)).toBe(false);
    expect(response.status).toBe(303);
    expect(response.headers.get("x-action-redirect")).toBe("/sign-in;push");
    // With a `Location` the browser would post again to sign-in, and no action reads that.
    expect(response.headers.has("location")).toBe(false);
  });

  it.each([
    ["a page", "GET", {}],
    ["a client navigation", "GET", { rsc: "1", "next-router-state-tree": "%5B%5D" }],
    ["a GET that names an action", "GET", ACTION],
    ["a POST that is not an action", "POST", {}],
    ["a form posted without JavaScript", "POST", { "content-type": "multipart/form-data" }],
  ])("is redirected to sign-in: %s", (_, method, headers) => {
    const response = gate(method, headers);

    expect(passedOn(response)).toBe(false);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in`);
    expect(response.headers.has("x-action-redirect")).toBe(false);
  });
});

describe("a request carrying a session cookie", () => {
  it.each([
    ["a page", "GET", {}],
    ["a POST", "POST", {}],
    ["an action", "POST", ACTION],
  ])("is passed on: %s", (_, method, headers) => {
    const response = gate(method, { ...headers, ...COOKIE });

    expect(passedOn(response)).toBe(true);
    expect(response.headers.has("x-action-redirect")).toBe(false);
    expect(response.headers.has("location")).toBe(false);
  });
});

describe("where to watch", () => {
  it.each(["/api/where-to-watch/film/1", "/api/where-to-watch/nothing/%3C%3E"])(
    "is behind the gate: %s",
    (path) => {
      expect(matcherRunsOn(config.matcher, `${ORIGIN}${path}`)).toBe(true);
      const response = gate("GET", {}, path);
      expect(passedOn(response)).toBe(false);
      expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in`);
    },
  );
});
