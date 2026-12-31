/** Whether an id names a model of the user's own provider (gateway BYOK, `my/<name>`). */
export function isOwnModelId(id: string): boolean {
	return id.startsWith("my/");
}
