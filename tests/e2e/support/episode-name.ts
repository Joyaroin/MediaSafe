import { expect, type Locator } from "@playwright/test";

/** The row shows `name` whole, on four lines, with its date line under it. */
export async function expectFourLineNameShownWhole(row: Locator, name: string, date: string) {
  const shown = await row.getByText(name, { exact: true }).evaluate((name) => {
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
