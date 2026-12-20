/**
 * Mounts application components with the Svelte context `+layout.svelte` normally establishes,
 * alongside the `$app/*` mocks in `./appMocks`.
 *
 * ```ts
 * renderWithApp(ChatMessage, { message });
 * renderWithApp(ToolUpdate, { tool }, { page: { data: { tools } } });
 * ```
 */
import {
	render,
	type Component,
	type ComponentImport,
	type ComponentOptions,
} from "vitest-browser-svelte";

type Props<C extends Component> = NonNullable<ComponentOptions<C>["props"]>;

import { getConfigManager } from "#lib/utils/PublicConfig.svelte.ts";
import { ARTIFACTS_CONTEXT_KEY, type ArtifactsContext } from "#lib/utils/artifactsContext.ts";
import { navigation, setPage, type AppPageOverrides } from "./appMocks";

export { setPage } from "./appMocks";

/** The `$app/navigation` spies, for asserting a component navigated. */
export function appNavigation() {
	return navigation;
}

const DEFAULT_PUBLIC_CONFIG: Record<string, string> = {
	PUBLIC_ORIGIN: "http://localhost:3000",
	PUBLIC_APP_NAME: "chat-ui",
	PUBLIC_APP_ASSETS: "chatui",
	PUBLIC_APP_DESCRIPTION: "A test instance of chat-ui",
	PUBLIC_COMMIT_SHA: "test-sha",
	PUBLIC_VERSION: "test",
};

export interface RenderWithAppOptions {
	page?: AppPageOverrides;
	/** `PUBLIC_*` values merged over the defaults. */
	publicConfig?: Record<string, string>;
	artifacts?: ArtifactsContext;
	/** Extra context entries, applied last so they win over the defaults. */
	context?: Map<unknown, unknown>;
	baseElement?: HTMLElement;
}

const rendered = new Set<{ unmount: () => void | Promise<void> }>();

/**
 * Unmounts everything `renderWithApp` mounted, so a component's poll or pending fetch ends with its
 * test. Call it in `afterEach` BEFORE `vi.unstubAllGlobals()`: an interval that outlives the test
 * would otherwise hit the real network once the fetch stub is gone.
 */
export async function unmountRendered() {
	for (const screen of rendered) {
		try {
			await screen.unmount();
		} catch {
			// already unmounted by the test
		}
	}
	rendered.clear();
}

export async function renderWithApp<C extends Component>(
	Component: ComponentImport<C>,
	props?: Props<C>,
	options: RenderWithAppOptions = {}
) {
	if (options.page) setPage(options.page);

	const context = new Map<unknown, unknown>([
		["publicConfig", getConfigManager({ ...DEFAULT_PUBLIC_CONFIG, ...options.publicConfig })],
	]);

	if (options.artifacts) context.set(ARTIFACTS_CONTEXT_KEY, options.artifacts);
	if (options.context) for (const [key, value] of options.context) context.set(key, value);

	const screen = await render(Component, { props: props ?? ({} as Props<C>), context } as never, {
		baseElement: options.baseElement,
	});
	rendered.add(screen);
	return screen;
}
