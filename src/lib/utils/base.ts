/**
 * The app's base path: "" when served at the root, "/chat" when served under /chat.
 *
 * SvelteKit 3 no longer exports `base` from `$app/paths`. The value is the same `APP_BASE` the
 * Vite config hands to SvelteKit as `paths.base`, injected at build time, so it means exactly what
 * the old export did and needs no running app to read (tests, workers and module-level constants).
 */
export const base: string = __APP_BASE__;
