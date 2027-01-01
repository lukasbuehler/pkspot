import { environment } from "../../environments/environment.default";

/**
 * Address of our own Worker for town borders and town lookups (see geo/).
 * Empty where an environment does not use it, for example in CI; local
 * environment files may lack the setting.
 */
export const GEO_URL = (environment as { geo?: { url: string } }).geo?.url ?? "";
