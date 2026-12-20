/**
 * Runtime environment for server code, replacing SvelteKit's `$env/dynamic/private`.
 *
 * SvelteKit 3 deprecates the `$env/*` modules and backs them with variables declared up front in
 * `src/env.ts`. Cerea's settings are an open set (any variable can be a setting, and the admin
 * console can override them in the database), so there is nothing to declare. `vite.config.ts`
 * aliases `$env/dynamic/private` to this module, which keeps the old contract: every variable of the
 * process environment that is not `PUBLIC_`-prefixed, read when the server starts.
 */
export const env: Record<string, string | undefined> = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("PUBLIC_"))
);
