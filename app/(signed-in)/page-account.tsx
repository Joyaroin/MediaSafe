import { createHash } from "node:crypto";

import { PageAccountWatch } from "@/app/page-account-watch";
import { currentUserId } from "@/lib/session";

/**
 * Says which account the page was drawn for (issue #863), as a digest of its id: no name and
 * no address. It gates nothing, and with no session says nothing.
 */
export async function PageAccount() {
  const userId = await currentUserId();
  if (userId === null) return null;

  return <PageAccountWatch account={createHash("sha256").update(userId).digest("base64url")} />;
}
