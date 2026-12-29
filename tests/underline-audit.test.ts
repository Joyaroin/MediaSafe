import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * **Nothing is ever underlined** — spec #638, section 5 (#642), and issue #195 before it,
 * which took the underline off fourteen controls that were prose wearing a link's clothes.
 *
 * Three audits:
 *
 *  1. **No underline under `app/` or `errors/`.** A source scan of every `.ts`, `.tsx` and
 *     `.css` file, not a fixed file list, with no exemptions.
 *  2. **No bottom border in any colour but `hair`.** A bar under a tab is an underline by
 *     another name. Every bottom border the app draws is a `hair` divider. A class is judged
 *     whole, because a picked tab has its width in one string and its colour in another.
 *  3. **Element type held constant.** The controls that navigate are still `<Link>`, the ones
 *     that act are still `<button>`: looking like a button and being one are different facts.
 *
 * ── Why this reads source rather than rendering ───────────────────────────────────────
 *
 * Several of the controls sit inside components that import React's `ViewTransition` (#141),
 * which the installed React does not export outside a Next build. A property about the whole
 * source tree is the route-manifest audit's own shape too, just over files instead of a build
 * manifest — `readSourceFiles` is this file's impure edge.
 */

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..");

function sourceAt(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), "utf8");
}

const AUDITED_DIRECTORIES = ["app", "errors"];

/** Every `.ts`, `.tsx` and `.css` file under the audited directories, relative to the root. */
function collectSourceFiles(): string[] {
  const files: string[] = [];

  function walk(dir: string): void {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (/\.(tsx?|css)$/.test(entry)) {
        files.push(path.relative(REPOSITORY_ROOT, full));
      }
    }
  }

  for (const dir of AUDITED_DIRECTORIES) walk(path.join(REPOSITORY_ROOT, dir));
  return files;
}

interface SourceFile {
  readonly path: string;
  readonly source: string;
}

/** The impure edge: the real files, read once per run. */
function readSourceFiles(): SourceFile[] {
  return collectSourceFiles().map((file) => ({ path: file, source: sourceAt(file) }));
}

/**
 * Comments discuss the word *underline* far more than code does — this file's own docblock
 * is proof. A `//` after a `:` is a URL's, not a comment's: stripping from there would hide an
 * underline written after an `href` on the same line.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<!:)\/\/.*/g, "");
}

/** The utility, the CSS and inline-style values, and the element. */
function hasUnderline(source: string): boolean {
  return /\bunderline\b|<u[\s/>]/.test(stripComments(source));
}

/** A token without its variants: `not-last:border-b` is `border-b`, and a colon inside
 *  square brackets (`border-b-[color:red]`) is not a variant's. */
function utility(token: string): string {
  return token.replace(/^(?:(?:\[[^\]]*\]|[^:[\]])+(?:\[[^\]]*\])?:)+/, "").replace(/^!|!$/g, "");
}

/** `border-b`, `border-y`, their widths, and `divide-y`, which draws them between rows.
 *  A width of zero draws nothing. A frame round all four sides (`border`) is not a bar. */
const BOTTOM_WIDTH = /^(?:border-[by]|divide-y)(?:-(?:\d*[1-9]\d*(?:\.\d+)?|\[\d[^\]]*\]))?$/;

/** What may be written after `border-`, `border-b-` or `divide-` that is not a colour. */
const NOT_A_COLOUR = /^(?:\d+(?:\.\d+)?|\[\d[^\]]*\]|solid|dashed|dotted|double|none|hidden|[trblxyse](?:-.*)?|reverse)$/;

/** The two colours a bottom border may be: the hairline, or none at all. */
const ALLOWED_COLOUR = /^(?:hair|transparent)$/;

/** A bottom border a list of utilities draws in a colour other than `hair` — or with no colour
 *  in the same stretch of source, which Tailwind draws in the text colour. */
function badClassList(literal: string): boolean {
  const tokens = literal.split(/\s+/).map(utility);
  const bottomColours = tokens.flatMap((token) => {
    const match = token.match(/^(border-b|border-y)-(.+)$/);
    return match && !NOT_A_COLOUR.test(match[2]) ? [match[2]] : [];
  });
  if (bottomColours.some((colour) => !ALLOWED_COLOUR.test(colour))) return true;
  if (!tokens.some((token) => BOTTOM_WIDTH.test(token))) return false;

  const colours = [
    ...bottomColours,
    ...tokens.flatMap((token) => {
      const match = token.match(/^(?:border|divide)-(.+)$/);
      return match && !NOT_A_COLOUR.test(match[1]) ? [match[1]] : [];
    }),
  ];
  return colours.length === 0 || colours.some((colour) => !ALLOWED_COLOUR.test(colour));
}

/** The same rule for a stylesheet declaration or an inline style. */
const BOTTOM_DECLARATION =
  /(?:border-bottom|border-block-end|borderBottom|borderBlockEnd)[\w-]*\s*:\s*([^;,}\n]+)/g;

/** What a file's names stand for: its own constants, and what it imports from the others. */
interface Names {
  readonly constants: Map<string, ts.Expression[]>;
  readonly imports: Map<string, { readonly name: string; readonly from: string }>;
}

interface ParsedFile extends Names {
  readonly tree: ts.SourceFile;
}

function eachNode(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => eachNode(child, visit));
}

function parse({ path: file, source }: SourceFile): ParsedFile {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const parsed: ParsedFile = { tree, constants: new Map(), imports: new Map() };
  eachNode(tree, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const { text } = node.name;
      parsed.constants.set(text, [...(parsed.constants.get(text) ?? []), node.initializer]);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const { text } = node.moduleSpecifier;
      const from = text.startsWith("@/") ? text.slice(2) : path.join(path.dirname(file), text);
      const named = node.importClause?.namedBindings;
      if (!named || !ts.isNamedImports(named)) return;
      for (const { name, propertyName } of named.elements) {
        parsed.imports.set(name.text, { name: (propertyName ?? name).text, from });
      }
    }
  });
  return parsed;
}

/**
 * Every list of utilities an expression can come to: the pieces of a template, a `+` or a
 * `join` put together, the two sides of a choice kept apart, a constant read where it is
 * declared. What only runs — a prop, a function's result, an object's member — says nothing.
 */
function classLists(
  node: ts.Node,
  names: Names,
  fileAt: (from: string) => Names | undefined,
  reading: readonly ts.Node[] = [],
): string[] {
  const listsOf = (inner: ts.Node, its = names) =>
    reading.includes(inner) ? [""] : classLists(inner, its, fileAt, [...reading, inner]);
  const together = (parts: string[][], gap: string) =>
    parts.reduce(
      (before, after) => [...new Set(before.flatMap((a) => after.map((b) => a + gap + b)))],
      [""],
    );

  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    const spans = node.templateSpans.flatMap((one) => [listsOf(one.expression), [one.literal.text]]);
    return together([[node.head.text], ...spans], "");
  }
  if (ts.isConditionalExpression(node)) {
    return [...listsOf(node.whenTrue), ...listsOf(node.whenFalse)];
  }
  if (ts.isBinaryExpression(node)) {
    const [left, right] = [listsOf(node.left), listsOf(node.right)];
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken:
        return together([left, right], "");
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return ["", ...right];
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
        return [...left, ...right];
      default:
        return [""];
    }
  }
  if (ts.isIdentifier(node)) {
    const imported = names.imports.get(node.text);
    const its = imported ? fileAt(imported.from) : names;
    const values = its?.constants.get(imported?.name ?? node.text) ?? [];
    return values.length > 0 ? values.flatMap((value) => listsOf(value, its)) : [""];
  }
  // The value, not the names beside it: `className` itself, or the `join` in `[…].join(" ")`.
  if (ts.isJsxAttribute(node)) return node.initializer ? listsOf(node.initializer) : [""];
  if (ts.isPropertyAccessExpression(node)) return listsOf(node.expression);
  if (ts.isObjectLiteralExpression(node) || ts.isFunctionLike(node)) return [""];
  const children: string[][] = [];
  ts.forEachChild(node, (child) => void children.push(listsOf(child)));
  return together(children, " ");
}

/** Whether a node puts a class together: a `className` of any name, a template, a `+`, a `join`. */
function makesClass(node: ts.Node, tree: ts.SourceFile): boolean {
  return (
    (ts.isJsxAttribute(node) && /classname$/i.test(node.name.getText(tree))) ||
    ts.isTemplateExpression(node) ||
    (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) ||
    (ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "join")
  );
}

/** The files that put together a class with a bar in it, whichever strings its parts are in. */
function filesWithBadClass(files: readonly SourceFile[]): Set<string> {
  const parsed = new Map(
    files.filter((file) => /\.tsx?$/.test(file.path)).map((file) => [file.path, parse(file)]),
  );
  const fileAt = (from: string) => parsed.get(`${from}.ts`) ?? parsed.get(`${from}.tsx`);
  const bad = new Set<string>();
  for (const [file, { tree, ...names }] of parsed) {
    eachNode(tree, (node) => {
      if (!bad.has(file) && makesClass(node, tree) && classLists(node, names, fileAt).some(badClassList)) {
        bad.add(file);
      }
    });
  }
  return bad;
}

function hasOtherBottomBorder(source: string): boolean {
  const code = stripComments(source);
  const declared = [...code.matchAll(BOTTOM_DECLARATION)].some(
    ([, value]) => !/--(?:color-)?hair\b|\b(?:none|transparent)\b|^\s*["']?0/.test(value),
  );
  // Every stretch between two quote characters, inside a string or not. Pairing them up would
  // lose what a template nested in another template says.
  return declared || code.split(/["'`]/).some(badClassList);
}

/** The pure edge: which files break each rule. */
function audit(files: readonly SourceFile[]) {
  const badClass = filesWithBadClass(files);
  return {
    underlined: files.filter((file) => hasUnderline(file.source)).map((file) => file.path),
    bottomBordered: files
      .filter((file) => hasOtherBottomBorder(file.source) || badClass.has(file.path))
      .map((file) => file.path),
  };
}

describe("nothing under app/ or errors/ is underlined, or has a bar under it", () => {
  const found = audit(readSourceFiles());

  it("finds no underline", () => {
    expect(found.underlined).toEqual([]);
  });

  it("finds no bottom border in any colour but hair", () => {
    expect(found.bottomBordered).toEqual([]);
  });

  it("is looking at a tree that has files in it, in both directories", () => {
    // A floor, not a count: it only proves the walk did not silently return nothing.
    const files = collectSourceFiles();
    expect(files.length).toBeGreaterThan(50);
    expect(files).toContain("errors/reference-line.tsx");
    expect(files).toContain("app/globals.css");
  });
});

describe("the check can fail", () => {
  const one = (source: string) => audit([{ path: "errors/x.tsx", source }]);

  it.each([
    '<Link className="underline">Go</Link>',
    '<a className="hover:underline">Go</a>',
    '<a href="https://example.com" className="underline">Go</a>',
    "a { text-decoration: underline; }",
    'const s = { textDecoration: "underline" };',
    "<u>Go</u>",
  ])("an underline: %s", (source) => {
    expect(one(source).underlined).toEqual(["errors/x.tsx"]);
  });

  it("ignores underline mentioned only in a comment", () => {
    expect(one('// drop the underline\n<button type="button">Go</button>').underlined).toEqual([]);
  });

  it.each([
    'const a = "border-b-2 border-text";',
    'const a = "border-b border-b-accent";',
    'const a = "aria-selected:border-b-text";',
    'const a = "border-b-2";',
    'const a = "border-b-[3px] border-[var(--color-text)]";',
    'const a = selected ? "border-b-2 border-text" : "border-b-2 border-hair";',
    'const a = `border-b ${selected ? "x" : "y"}`;',
    'const a = `relative ${selected ? `${SELECTED} border-b-2 border-text` : UNSELECTED}`;',
    'const a = "divide-y divide-text";',
    ".tab { border-bottom: 2px solid var(--color-text); }",
    'const s = { borderBottom: "2px solid currentColor" };',
    // The width in one string and the colour in another: a picked tab as it is usually written.
    '<b className={`relative border-b-2 border-transparent ${selected ? "border-text" : ""}`} />',
    '<b className={`border-b-2 border-hair ${selected ? `x ${"border-text"}` : UNSELECTED}`} />',
    '<b className={"border-b-2 border-hair " + (selected && "border-text")} />',
    '<b className={["border-b-2 border-hair", selected ? "border-text" : ""].join(" ")} />',
    '<b labelClassName={`border-b-2 border-hair ${selected ? "border-text" : ""}`} />',
    'const TAB = `border-b-2 border-hair ${selected ? "border-text" : ""}`;',
    'const TAB = "border-b-2 border-hair"; <b className={`${TAB} ${selected ? "border-text" : ""}`} />',
  ])("a bar in another colour: %s", (source) => {
    expect(one(source).bottomBordered).toEqual(["errors/x.tsx"]);
  });

  it.each([
    'const a = "border-b border-hair last:border-b-0";',
    'const a = "not-last:border-b not-last:border-hair";',
    'const a = "divide-y divide-hair";',
    'const a = "border-transparent bg-raised";',
    'const a = "border-t-2 border-text";',
    'const a = "border-[1.5px] border-text";',
    ".tab { border-bottom: 1px solid var(--color-hair); }",
    // Two elements, one inside the other, and the two sides of one choice: neither is one class.
    '<ul className="border-b border-hair"><li className="border border-text" /></ul>',
    '<b className={`p-1 ${last ? "border border-text" : "border-b border-hair"}`} />',
    '<b className={`border-b border-hair ${selected ? "text-text" : "text-dim"}`} />',
    'const selected = "border-text"; <b className={`border-b border-hair ${row.selected}`} />',
  ])("leaves a hairline, and a border that is no bar, alone: %s", (source) => {
    expect(one(source).bottomBordered).toEqual([]);
  });

  it("a bar whose colour is a constant from another file", () => {
    const picked = { path: "app/picked.ts", source: 'export const PICKED = "border-text";' };
    const tab = (from: string) => ({
      path: "app/tabs/tab.tsx",
      source: `import { PICKED as ON } from "${from}";
        const TAB = "border-b-2 border-hair";
        const CURRENT = \`\${TAB} \${ON}\`;`,
    });
    expect(audit([picked, tab("../picked")]).bottomBordered).toEqual(["app/tabs/tab.tsx"]);
    expect(audit([picked, tab("@/app/picked")]).bottomBordered).toEqual(["app/tabs/tab.tsx"]);
  });
});

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════
 * **The second audit.** Looking like a button and being one are different facts.
 * ═══════════════════════════════════════════════════════════════════════════════════════
 *
 * `GHOST_RECOVERY` alone would let a `<Link>` and a `<button>` drift into looking identical
 * without saying anything about which either one *is* — that is exactly the distinction
 * issue #194's own words draw: *"element type is decided by what the control does, not by
 * how it looks."* This asks each of the fourteen by name.
 */

/** Whether `label`'s exact text renders as a child of a `tag` element in `source`. Anchored
 *  to the tag pair rather than searched positionally, because several of these files discuss
 *  their own control in a docblock before the JSX that renders it — a positional "nearest
 *  preceding tag" search would find the prose, not the element.
 *
 *  The gap between the opening tag's name and its closing `>` is `[\s\S]*?`, lazy and not
 *  excluding `>` — every one of these controls has an `onClick={() => ...}` among its
 *  attributes, and an arrow's own `>` would end a `[^>]*` class before the real tag close.
 *
 *  The gap around `label` itself excludes `<` rather than requiring pure whitespace —
 *  `selection-action-bar.tsx` renders its primary label from `{view.adding ? "Adding" :
 *  "Add to list"}`, not as bare text, and `[^<]` stays inside this one element's own
 *  children without being able to cross into a sibling or nested tag to find a false
 *  match. (The example was `abandon-control.tsx`'s `{shown ? "Take it back" : "Give up on
 *  this"}` until that control was retired; the shape it demonstrates is unchanged, and the
 *  bar's own entry in the table below is now the row that exercises it.) */
function rendersAs(source: string, tag: "button" | "Link", label: string): boolean {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`<${tag}[\\s\\S]*?>[^<]*?${escaped}[^<]*?<\\/${tag}>`).test(source);
}

const NAVIGATING_CONTROLS = [
  { file: "app/(signed-in)/settings/page.tsx", label: "Delete account ›" },
  {
    file: "app/(signed-in)/settings/delete-account/delete-account-frame.tsx",
    label: "‹ Back to Settings",
  },
  /* *‹ Lists* sat here until Charcoal made it a round back button (issue #402): an arrow in
     a `<Link>` with an `aria-label`, with no text for this audit to find. It is still an
     anchor. */
  {
    file: "app/(signed-in)/titles/[entryId]/remove/remove-frame.tsx",
    label: "‹ Back to your library",
  },
  {
    file: "app/(signed-in)/titles/[entryId]/remove/remove-title-form.tsx",
    label: "Open your library ›",
  },
  /** The detail routes' back bar. Its label is the one in this table that is **not** a
   *  literal — #292 made it name the surface the reader arrived from, so the fixed part
   *  is the chevron, the interpolation after it and the element type. The rule this row
   *  holds is the same one every other row holds: a control that navigates is an anchor,
   *  and this one walks history from an `onClick` over an `href` that still resolves. */
  { file: "app/(signed-in)/back-bar.tsx", label: "‹ {label}" },
] as const;

const ACTING_CONTROLS = [
  { file: "app/(signed-in)/lists/delete-list-dialog.tsx", label: "Cancel" },
  /* *Rewatch* and *Unwatch* sat here until the episode row was redrawn. Both are gone
     from that row — the mark itself is the control now (`watch-mark-motion.tsx`'s
     `SETTLED_GLYPH`), and an icon in a `<button>` with an `aria-label` has no text for
     this audit to find. Nothing about the rule they were here to hold has changed; there
     is simply no longer a labelled control at that call site to hold it over. */
  /* Delete left the Lists row for the list page's three-dot menu with Charcoal (#402). */
  { file: "app/(signed-in)/lists/[listId]/list-detail-surface.tsx", label: "Rename" },
  { file: "app/(signed-in)/lists/[listId]/list-detail-surface.tsx", label: "Delete list" },
  { file: "app/(signed-in)/lists/delete-list-dialog.tsx", label: "Delete list" },
  // `add-to-list-control.tsx`'s trigger left this list in Charcoal (#403), when it was an
  // icon square named by `aria-label` alone, and came back with its visible "List" (#549).
  // It is still a `<button>` — it opens a dialog and navigates nowhere.
  { file: "app/(signed-in)/library/add-to-list-control.tsx", label: "List" },
  // The bulk bar's two, and the ternary-labelled case `rendersAs` above is written for.
  { file: "app/(signed-in)/library/selection-action-bar.tsx", label: "Add to list" },
  { file: "app/(signed-in)/library/selection-action-bar.tsx", label: "Done" },
] as const;

describe("the controls that navigate are still anchors", () => {
  for (const { file, label } of NAVIGATING_CONTROLS) {
    it(`"${label}" in ${file} is a Link, not a button`, () => {
      const source = sourceAt(file);

      expect(rendersAs(source, "Link", label)).toBe(true);
      expect(rendersAs(source, "button", label)).toBe(false);
    });
  }
});

describe("the controls that act are still buttons", () => {
  for (const { file, label } of ACTING_CONTROLS) {
    it(`"${label}" in ${file} is a button, not a Link`, () => {
      const source = sourceAt(file);

      expect(rendersAs(source, "button", label)).toBe(true);
      expect(rendersAs(source, "Link", label)).toBe(false);
    });
  }
});

describe("the element-type check can fail", () => {
  it("catches a navigating control turned into a button", () => {
    const source = '<button type="button">‹ Lists</button>';

    expect(rendersAs(source, "Link", "‹ Lists")).toBe(false);
    expect(rendersAs(source, "button", "‹ Lists")).toBe(true);
  });

  it("catches an acting control turned into a link", () => {
    const source = '<Link href="/lists">Cancel</Link>';

    expect(rendersAs(source, "button", "Cancel")).toBe(false);
    expect(rendersAs(source, "Link", "Cancel")).toBe(true);
  });

  it("does not match a label found only in prose above the element", () => {
    // The exact failure a positional "nearest preceding tag" search would have missed —
    // the label appears first in a docblock, then again as the real control's own text.
    const source = `
      /** The Cancel control, discussed here before it is built. */
      export function X() {
        return <button type="button">Dismiss</button>;
      }
    `;

    expect(rendersAs(source, "button", "Cancel")).toBe(false);
  });
});
