export function focusMain(): void {
  // The screen under a tab's loading screen is `inert` (`tab-screen.tsx`): focus can't go there.
  const main = document.querySelector<HTMLElement>("main:not([inert] main)");
  if (!main) return;
  if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
  main.focus({ preventScroll: true });
}
