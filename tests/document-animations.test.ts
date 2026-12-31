import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

/**
 * WebKit crashes inside `document.getAnimations()` (issue #813), so lint refuses it in `app/`.
 * An element's own stays allowed.
 */

async function refused(code: string): Promise<number> {
  const [result] = await new ESLint().lintText(code, { filePath: "app/a-file.ts" });
  return result.messages.filter((one) => one.ruleId === "no-restricted-syntax").length;
}

describe("asking the document for its animations", () => {
  it.each(["document", "window.document", "node.ownerDocument"])(
    "is refused through `%s`",
    async (who) => {
      expect(await refused(`export const of = (node: Element) => ${who}.getAnimations();`)).toBe(1);
    },
    60_000,
  );

  it("is allowed of an element", async () => {
    expect(await refused("export const of = (node: Element) => node.getAnimations();")).toBe(0);
  }, 60_000);
});
