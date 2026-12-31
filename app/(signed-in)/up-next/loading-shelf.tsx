import { Block, PosterBlock } from "@/app/skeleton";

/** *Start something new* on the loading screen: its heading's line and a row of posters,
 *  cut at the edge as the shelf is, whatever the library holds. */
export function LoadingShelf() {
  return (
    <div className="pt-5">
      <div className="flex min-h-11 items-center px-gutter lg:px-0">
        <Block className="h-6 w-52" />
      </div>
      <ul className="flex gap-3 overflow-hidden px-gutter lg:px-0">
        {[0, 1, 2, 3, 4, 5].map((at) => (
          <li key={at} className="w-32 shrink-0">
            <PosterBlock className="block w-full" />
            {/* The name's and the line's own boxes, as the shelf has them. */}
            <div className="mt-1.5 flex h-[1lh] items-center text-item">
              <Block className="h-3 w-24" />
            </div>
            <div className="mt-0.5 flex h-[1lh] items-center text-label">
              <Block className="h-2.5 w-16" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
