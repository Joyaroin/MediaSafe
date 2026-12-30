import { ActionToasts } from "@/app/(signed-in)/library/action-toast-toasts";
import { WriteFailureToasts } from "@/errors/write-failure-toast";

export function MessageStack() {
  return (
    <div className="message-stack">
      <ActionToasts />
      <WriteFailureToasts />
    </div>
  );
}
