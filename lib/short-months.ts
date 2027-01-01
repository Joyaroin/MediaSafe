/**
 * The short month names, as the server writes them. Not asked of the machine: Safari writes
 * *Sep* where the server writes *Sept*, and the page it redraws no longer matches (#855).
 */
export const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec",
] as const;
