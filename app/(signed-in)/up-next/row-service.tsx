import { ServiceLogo } from "./where-to-watch";

/**
 * The place a *Keep watching* row keeps beside its count for the logo of where the title is
 * streaming — spec #722 §6 and §9. **Its size is fixed**, so the logo moves nothing on the row.
 *
 * It is empty while the answer is out, with nothing streaming it and when the read failed. The
 * service's name is in the row link's label (`up-next-episode-row.tsx`).
 */
export function RowService({ logoPath }: { readonly logoPath: string | null }) {
  return (
    <span data-row-service="" className="size-[22px] shrink-0 overflow-hidden">
      <ServiceLogo logoPath={logoPath} className="size-[22px]" />
    </span>
  );
}
