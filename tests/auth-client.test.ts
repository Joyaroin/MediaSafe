import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import * as authClientModule from "@/lib/auth-client";

/**
 * Issue #841: `askAuth` is the one way a control calls `authClient`, so that a request that
 * got no answer is an error to the control, as an error answer is. What each control then
 * does is `tests/e2e/auth-no-answer.spec.ts`.
 */

const { askAuth } = authClientModule;

describe("askAuth", () => {
  it("says it failed when the call throws, with nothing of the exception", async () => {
    await expect(
      askAuth(() => Promise.reject(new TypeError("Failed to fetch"))),
    ).resolves.toStrictEqual({ error: true });
  });

  it("says it failed when the call throws before it sends anything", async () => {
    await expect(
      askAuth(() => {
        throw new Error("no request");
      }),
    ).resolves.toStrictEqual({ error: true });
  });

  it("says it failed when the answer is an error, with nothing of the answer", async () => {
    await expect(
      askAuth(async () => ({ data: null, error: { status: 500, statusText: "Server Error" } })),
    ).resolves.toStrictEqual({ error: true });
  });

  it.each([
    ["a sign-out's", { success: true }],
    ["a save's, and Sign out other devices'", { status: true }],
    ["a sign-in's", { url: "https://accounts.google.com/o/oauth2/auth?state=a", redirect: true }],
  ])("says it did not fail when the answer is %s", async (_, data) => {
    await expect(askAuth(async () => ({ data, error: null }))).resolves.toStrictEqual({
      error: false,
    });
  });

  // Issue #851: any other answer with a good status is a failure too.
  it.each([
    ["nothing", null],
    ["no body", ""],
    ["a page", "<!doctype html><title>Sign in</title>"],
    ["an answer cut short", '{"success":tr'],
    ["an empty object", {}],
    ["a list", []],
    ["a no", { success: false }],
    ["a no to a save", { status: false }],
    ["a yes in words", { status: "true" }],
    ["an empty address", { url: "" }],
    ["another address", { url: "https://accounts.google.com.example.test/", redirect: true }],
  ])("says it failed when the answer is %s", async (_, data) => {
    await expect(askAuth(async () => ({ data, error: null }))).resolves.toStrictEqual({
      error: true,
    });
  });
});

describe("the one way to the auth client", () => {
  it("exports nothing else, so nothing can import the client", () => {
    expect(Object.keys(authClientModule)).toEqual(["askAuth"]);
  });

  it("nothing else in app/, errors/ or lib/ names the client or makes another", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const files = ["app", "errors", "lib"].flatMap((directory) =>
      sourceFiles(path.join(root, directory)),
    );
    expect(files).toContain(path.join(root, "app/sign-in/sign-in-surface.tsx"));

    const direct = files
      .map((file) => path.relative(root, file))
      .filter((file) => file !== "lib/auth-client.ts")
      .filter((file) => reachesTheClient(path.join(root, file)));

    expect(direct).toEqual([]);
  });
});

/** Read as code, so a comment may name the client. */
function reachesTheClient(file: string): boolean {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const visit = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && /^(authClient|createAuthClient)$/.test(node.text)) ||
    (ts.isStringLiteral(node) && /^better-auth\/(client|react)(\/|$)/.test(node.text)) ||
    (ts.forEachChild(node, visit) ?? false);
  return visit(source);
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}
