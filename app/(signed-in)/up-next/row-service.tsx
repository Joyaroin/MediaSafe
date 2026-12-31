/**
 * The place a *Keep watching* row keeps beside its count for the logo of where the title is
 * streaming — spec #722 §6 and §9. It draws nothing until #773. **Its size is fixed**, so
 * what is put in it moves nothing on the row.
 */
export function RowService() {
  return <span data-row-service="" className="size-[22px] shrink-0 overflow-hidden" />;
}
