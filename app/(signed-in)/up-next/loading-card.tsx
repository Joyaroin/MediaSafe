import { Block } from "@/app/skeleton";

/** The pick's card on the loading screen, at the card's own floor. */
export function LoadingCard() {
  return (
    <div className="pending-card flex min-h-[344px] flex-col justify-end gap-3 px-gutter pt-6 pb-5 lg:min-h-[480px] lg:rounded-[var(--radius-6)] xl:px-8 xl:pb-8">
      <Block className="h-3 w-16" />
      <Block className="h-14 w-[70%]" />
      <Block className="h-4 w-[45%]" />
      <Block className="h-14 w-full rounded-[var(--radius-5)] sm:w-[280px]" />
    </div>
  );
}
