import { expect, type Locator } from "@playwright/test";

/**
 * A name of four lines on a phone: no two of its words fit one line together, on a row with a
 * tick or without one.
 */
export const FOUR_LINE_NAME =
  "Electroencephalographs Counterrevolutionaries Internationalisations Uncharacteristically";

/** The row shows `FOUR_LINE_NAME` whole, on four lines, with its date line under it. */
export async function expectNameShownWhole(row: Locator, date: string) {
  const shown = await row.getByText(FOUR_LINE_NAME, { exact: true }).evaluate((name) => {
    const box = name.getBoundingClientRect();
    const facts = name.nextElementSibling!;
    const under = facts.getBoundingClientRect();
    return {
      lines: Math.round(box.height / parseFloat(getComputedStyle(name).lineHeight)),
      cut: name.scrollHeight - name.clientHeight,
      date: facts.textContent,
      dateUnder:
        Math.round(under.top - box.bottom) === 0 &&
        under.bottom <= name.closest("li")!.getBoundingClientRect().bottom,
    };
  });
  expect(shown).toEqual({ lines: 4, cut: 0, date, dateUnder: true });
}
