import { registerPlugin } from "@capacitor/core";

/**
 * The one registration of the app-local `AgeAssurance` Capacitor plugin.
 * Capacitor warns when a plugin name is registered twice, so every service
 * casts this proxy to the methods it uses.
 */
export const nativeAgeAssurancePlugin = registerPlugin<object>("AgeAssurance");
