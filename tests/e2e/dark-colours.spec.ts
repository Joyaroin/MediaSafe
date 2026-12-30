import { existsSync } from "node:fs";

import { devices, expect, test, webkit, type Page } from "@playwright/test";

/**
 * `.dark-colours` (`app/globals.css`, issue #779): an element drawn in the dark theme's colours
 * in either theme. Nothing in the app wears it yet, so the test adds one to a page, beside one
 * that doesn't wear it.
 *
 * Its last test runs in WebKit, Safari's engine, and is the one `docs/agents/testing.md` points
 * to for how.
 */

const PROBES = ["dark", "plain"]
  .map(
    (id) =>
      `<div id="probe-${id}" ${id === "dark" ? 'class="dark-colours"' : ""}>` +
      '<span>words</span><div class="segment-rest" style="height: 4px"></div></div>',
  )
  .join("");

/** What one element is drawn with. */
interface Drawn {
  /** Every `--color-…` any stylesheet declares, as this element has it. */
  colours: Record<string, string>;
  scheme: string;
  /** The colour of text that sets none. */
  words: string;
  /** A season's segment at rest, the one colour the themes mix differently. */
  segment: string;
}

async function drawn(page: Page): Promise<{ root: Drawn; dark: Drawn; plain: Drawn }> {
  return page.evaluate((probes) => {
    document.querySelector("#probes")?.remove();
    document.body.insertAdjacentHTML("beforeend", `<div id="probes">${probes}</div>`);

    const names = new Set<string>();
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if ("style" in rule) {
          for (const property of (rule as CSSStyleRule).style) {
            if (property.startsWith("--color-")) names.add(property);
          }
        }
        if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of document.styleSheets) walk(sheet.cssRules);

    const read = (element: Element) => {
      const style = getComputedStyle(element);
      const words = element.querySelector(":scope > span");
      const segment = element.querySelector(":scope > .segment-rest");
      return {
        colours: Object.fromEntries(
          [...names].sort().map((name) => [name, style.getPropertyValue(name).trim()]),
        ),
        scheme: style.colorScheme,
        words: words === null ? "" : getComputedStyle(words).color,
        segment: segment === null ? "" : getComputedStyle(segment).backgroundColor,
      };
    };
    return {
      root: read(document.documentElement),
      dark: read(document.querySelector("#probe-dark")!),
      plain: read(document.querySelector("#probe-plain")!),
    };
  }, PROBES);
}

/** Presses a theme in Settings, and waits for the page to have taken it. */
async function choose(page: Page, theme: "System" | "Light" | "Dark") {
  const button = page
    .getByRole("group", { name: "Appearance" })
    .getByRole("button", { name: theme });
  /* A press made before the page is ready does nothing, so it is made until it takes. */
  await expect(async () => {
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 1_000 });
    if (theme === "System") {
      await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.*/, { timeout: 1_000 });
    } else {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase(), {
        timeout: 1_000,
      });
    }
  }).toPass({ timeout: 30_000 });
}

const asks = (page: Page, query: string) =>
  page.evaluate((media) => matchMedia(media).matches, query);

/** The colours the app declares; Tailwind adds its own where a page uses them. */
const APPS = [
  "accent",
  "accent-ink",
  "danger",
  "dim",
  "ground",
  "hair",
  "raised",
  "sunk",
  "text",
].map((name) => `--color-${name}`);

test("inside the dark class every colour is the dark theme's, however the theme is chosen", async ({
  page,
}) => {
  await page.goto("/settings");
  const references: Drawn[] = [];

  for (const contrast of ["no-preference", "more"] as const) {
    await page.emulateMedia({ colorScheme: "light", contrast });
    await choose(page, "Dark");
    expect(await asks(page, "(prefers-contrast: more)")).toBe(contrast === "more");
    /* What the dark theme gives: the whole page's own colours under it. */
    const theme = (await drawn(page)).plain;
    references.push(theme);
    expect(Object.keys(theme.colours)).toEqual(expect.arrayContaining(APPS));

    for (const { how, pick, device, dark } of [
      { how: "Light chosen, on a dark device", pick: "Light", device: "dark", dark: false },
      { how: "Dark chosen, on a light device", pick: "Dark", device: "light", dark: true },
      { how: "a light device", pick: "System", device: "light", dark: false },
      { how: "a dark device", pick: "System", device: "dark", dark: true },
    ] as const) {
      const what = `${how}, contrast ${contrast}`;
      await page.emulateMedia({ colorScheme: device, contrast });
      await choose(page, pick);
      expect(await asks(page, "(prefers-color-scheme: dark)"), what).toBe(device === "dark");
      const now = await drawn(page);

      expect(now.dark.colours, what).toEqual(theme.colours);
      expect(now.dark.scheme, what).toBe("dark");
      expect(now.dark.words, what).toBe(theme.words);
      expect(now.dark.segment, what).toBe(theme.segment);

      /* Outside it the page is what it was: its own theme's, which in light is not the dark's. */
      expect(now.plain.colours, what).toEqual(now.root.colours);
      for (const name of ["--color-ground", "--color-text", "--color-dim"]) {
        expect(now.root.colours[name] === theme.colours[name], `${what}: ${name}`).toBe(dark);
      }
      expect(now.plain.words === theme.words, what).toBe(dark);
      expect(now.plain.segment === theme.segment, what).toBe(dark);
    }
  }

  /* More contrast did change the dark theme, so the second round asked something new. */
  const [usual, more] = references;
  expect(more!.colours["--color-dim"]).not.toBe(usual!.colours["--color-dim"]);
  expect(more!.colours["--color-hair"]).not.toBe(usual!.colours["--color-hair"]);
});

test("in WebKit, the class is dark on a light page", async ({ baseURL }) => {
  test.skip(
    !existsSync(webkit.executablePath()),
    "WebKit isn't installed here: `npx playwright install webkit` installs it.",
  );
  const browser = await webkit.launch();
  try {
    /* Safari's own settings, or the project's Chrome ones would be used. The project's signed-in
       session is used as it is, so a page behind sign-in opens. */
    const open = async (colorScheme: "light" | "dark") => {
      const context = await browser.newContext({
        ...devices["Desktop Safari"],
        baseURL,
        colorScheme,
      });
      const page = await context.newPage();
      await page.goto("/settings");
      await expect(page).toHaveURL("/settings");
      await expect(page.getByRole("group", { name: "Appearance" })).toBeVisible({ timeout: 30_000 });
      return drawn(page);
    };
    const dark = await open("dark");
    const light = await open("light");

    expect(light.dark.colours).toEqual(dark.plain.colours);
    expect(light.dark.scheme).toBe("dark");
    expect(light.dark.words).toBe(dark.plain.words);
    expect(light.dark.segment).toBe(dark.plain.segment);
    expect(light.plain.colours["--color-ground"]).not.toBe(dark.plain.colours["--color-ground"]);
  } finally {
    await browser.close();
  }
});
