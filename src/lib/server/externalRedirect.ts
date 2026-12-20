/**
 * A redirect to another origin (the identity provider's sign-in and sign-out pages).
 *
 * SvelteKit 3's `redirect()` refuses an absolute URL ("redirect_external_not_allowed"), so a
 * response with a `Location` header is returned instead. Cookies set through `event.cookies`
 * are added to it by the framework like to any other response.
 */
export function externalRedirect(location: string | URL, status: 302 | 303 = 302): Response {
	return new Response(null, { status, headers: { Location: String(location) } });
}
