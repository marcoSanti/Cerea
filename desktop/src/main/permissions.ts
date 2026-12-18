/**
 * What the Cerea window may ask the OS for. Only the chosen server's own origin, in the main
 * frame, is ever granted anything: the clipboard (copy buttons), notifications, and the
 * microphone (voice input; audio only, never the camera). The identity provider, frames of
 * another origin and every other session (the browser panel, the default session) stay denied.
 */
export interface PermissionDetails {
	requestingUrl?: string;
	isMainFrame?: boolean;
	mediaTypes?: readonly string[];
	mediaType?: string;
}

/** The part of Electron's systemPreferences the microphone prompt needs (macOS only). */
export interface MicAccess {
	platform: string;
	status(): string;
	ask(): Promise<boolean>;
}

const PLAIN = ["clipboard-sanitized-write", "notifications"];

const originOf = (url: string | undefined): string | undefined => {
	try {
		return url ? new URL(url).origin : undefined;
	} catch {
		return undefined;
	}
};

/** The rule, without the OS: used by the request handler and the check handler alike. */
export function mayUse(
	perm: string,
	origin: string | undefined,
	serverOrigin: string,
	details: PermissionDetails = {}
): boolean {
	if (!origin || !serverOrigin || origin !== serverOrigin) return false;
	if (PLAIN.includes(perm)) return true;
	if (perm !== "media") return false;
	if (details.isMainFrame === false) return false;
	if (details.mediaTypes) {
		// A request: audio and nothing else (a camera request carries "video", alone or with audio).
		return details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === "audio");
	}
	// A check: "unknown" is device enumeration, which reveals nothing the request does not gate.
	return details.mediaType === "audio" || details.mediaType === "unknown";
}

export function permissionHandlers(
	serverOrigin: () => string,
	mic: MicAccess
): {
	request(perm: string, details: PermissionDetails, cb: (granted: boolean) => void): void;
	check(perm: string, requestingOrigin: string | undefined, details?: PermissionDetails): boolean;
} {
	return {
		request(perm, details, cb) {
			if (!mayUse(perm, originOf(details.requestingUrl), serverOrigin(), details)) return cb(false);
			if (perm !== "media" || mic.platform !== "darwin" || mic.status() === "granted")
				return cb(true);
			// macOS: the system prompt first; a refusal there is a refusal here.
			mic.ask().then(
				(ok) => cb(ok),
				() => cb(false)
			);
		},
		check: (perm, requestingOrigin, details) =>
			mayUse(perm, requestingOrigin, serverOrigin(), details),
	};
}
