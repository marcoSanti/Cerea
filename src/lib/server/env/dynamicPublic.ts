/**
 * Runtime environment for `PUBLIC_` settings, replacing SvelteKit's `$env/dynamic/public`.
 * See `dynamicPrivate.ts` for why this exists. Server-side only: the browser receives public
 * settings through the layout data, not through this module.
 */
export const env: Record<string, string | undefined> = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => key.startsWith("PUBLIC_"))
);
