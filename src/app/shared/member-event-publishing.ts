import { environment } from "../../environments/environment.default";

/**
 * Whether members (non-admins) may publish events: community events, and
 * formal events as an organization leader. Off for 1.3.0. Functions enforce
 * it with `MEMBER_EVENT_PUBLISHING_ENABLED`; this only hides the entry
 * points. A local environment without the flag counts as off.
 */
export function memberEventPublishing(): boolean {
  return (
    (environment.features as { memberEventPublishing?: boolean })
      .memberEventPublishing === true
  );
}
