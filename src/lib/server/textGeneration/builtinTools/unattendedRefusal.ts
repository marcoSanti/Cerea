/**
 * What a run nobody is watching (a scheduled chat) tells the model when a call needs an approval
 * that cannot be given (ADR 0147). It is a tool error the model reads: the turn goes on. The start
 * is `APPROVAL_REFUSAL_PREFIX`, which the tasks' runner and the specs key off.
 */
export function unattendedRefusalText(tool: string): string {
	return (
		`This tool needs the person's approval (${tool}), and this run is unattended: nobody is here to approve it, ` +
		"so this call cannot be used. Do not retry it. Carry on with the other tools, or say in your answer that this step needs the person's approval."
	);
}
