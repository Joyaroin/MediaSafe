import { Block } from "@/app/skeleton";

/** *Coming up*'s column on the loading screen, from `xl:`, where the dates stand. */
export function LoadingDates() {
  return (
    <div className="hidden xl:block">
      <div className="flex min-h-11 items-center">
        <Block className="h-6 w-32" />
      </div>
      <Block className="h-[68px] w-full" />
    </div>
  );
}
