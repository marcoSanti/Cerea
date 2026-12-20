/** The flags that depend on the transcription catalogue: one probe per request, and a slow gateway means off. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolveMock, liveMock, imageMock, state, fences } = vi.hoisted(() => ({
	resolveMock: vi.fn(),
	liveMock: vi.fn(),
	imageMock: vi.fn(),
	state: { value: "model", pair: false },
	fences: { value: true },
}));

vi.mock("#lib/server/transcription.ts", () => ({
	resolveTranscriptionModel: resolveMock,
	resolveLiveTranscriptionModel: liveMock,
	legacyTranscriptionConfigured: () => state.pair,
}));
vi.mock("#lib/server/imageGeneration.ts", () => ({ resolveImageModel: imageMock }));
vi.mock("#lib/server/config.ts", () => ({
	config: new Proxy(
		{},
		{
			get(_t, key: string) {
				return key === "CHAT_DICTATION" ? state.value : undefined;
			},
		}
	),
}));
vi.mock("#lib/server/api/utils/superjsonResponse.ts", () => ({
	superjsonResponse: (body: unknown) => new Response(JSON.stringify(body)),
}));
vi.mock("#lib/server/auth.ts", () => ({ loginEnabled: false, OIDConfig: {} }));
vi.mock("#lib/server/knowledgeEnabled.ts", () => ({ knowledgeEnabled: () => false }));
vi.mock("#lib/server/memoryEnabled.ts", () => ({ memoryEnabled: () => false }));
vi.mock("#lib/server/delegation.ts", () => ({ delegationEnabled: () => false }));
vi.mock("#lib/server/codeEnabled.ts", () => ({ codeAgentsAllowedFor: async () => false }));
vi.mock("#lib/server/code/machineAuth.ts", () => ({
	machineClientId: () => "",
	machineFlow: () => "auto",
}));
vi.mock("#lib/server/codeRunLimit.ts", () => ({ codeRunTimeoutMs: () => 60000 }));
vi.mock("#lib/server/codeExecution/backend.ts", () => ({
	executionBackend: () => ({ kind: "browser" }),
	chatFencesRun: () => fences.value,
	serverExecutionConfigured: () => false,
}));

import { GET } from "./+server";

const flags = async (token: string | undefined) =>
	(await GET({ locals: { token, isAdmin: false } } as unknown as Parameters<typeof GET>[0])).json();

beforeEach(() => {
	vi.clearAllMocks();
	state.value = "model";
	state.pair = false;
	fences.value = true;
	imageMock.mockResolvedValue({ model: null, source: "none" });
	resolveMock.mockResolvedValue({ model: null, source: "none" });
	liveMock.mockResolvedValue(null);
});

describe("feature flags: image generation", () => {
	it("is on for a user an image model resolves for, off otherwise or without a token", async () => {
		imageMock.mockResolvedValue({ model: "flux-2-klein-4b", source: "first-available" });
		expect(await flags("tok")).toMatchObject({ imageGeneration: true });
		imageMock.mockResolvedValue({ model: null, source: "none" });
		expect(await flags("tok")).toMatchObject({ imageGeneration: false });
		imageMock.mockClear();
		expect(await flags(undefined)).toMatchObject({ imageGeneration: false });
		expect(imageMock).not.toHaveBeenCalled();
	});
});

describe("feature flags: transcription", () => {
	it("asks the catalogue once per request for both the recorder and the audio attachments", async () => {
		resolveMock.mockResolvedValue({ model: "whisper", source: "first-available" });
		const body = await flags("tok");
		expect(resolveMock).toHaveBeenCalledTimes(1);
		expect(body).toMatchObject({
			transcriptionEnabled: true,
			audioAttachments: true,
			dictationBrowser: false,
		});
	});

	it("is off, not slow, when the catalogue probe came back empty (timeout or failure)", async () => {
		resolveMock.mockResolvedValue({ model: null, source: "none" });
		const body = await flags("tok");
		expect(body).toMatchObject({ transcriptionEnabled: false, audioAttachments: false });
	});

	it("asks nothing without a token", async () => {
		const body = await flags(undefined);
		expect(resolveMock).not.toHaveBeenCalled();
		expect(body).toMatchObject({ transcriptionEnabled: false, audioAttachments: false });
	});

	it("keeps the recorder of the legacy pair even when the catalogue is empty", async () => {
		state.pair = true;
		state.value = "no";
		resolveMock.mockResolvedValue({ model: null, source: "none" });
		expect(await flags("tok")).toMatchObject({
			transcriptionEnabled: true,
			dictationBrowser: false,
			dictationMode: "model",
		});
	});
});

describe("feature flags: live dictation", () => {
	it("is on only when the transcription model has a live mode", async () => {
		resolveMock.mockResolvedValue({ model: "voxtral", source: "stored" });
		liveMock.mockResolvedValue("voxtral");
		expect(await flags("tok")).toMatchObject({
			transcriptionEnabled: true,
			transcriptionLive: true,
		});
		liveMock.mockResolvedValue(null);
		expect(await flags("tok")).toMatchObject({
			transcriptionEnabled: true,
			transcriptionLive: false,
		});
	});

	it("stays off when the live lookup fails, and without a token", async () => {
		resolveMock.mockResolvedValue({ model: "voxtral", source: "stored" });
		liveMock.mockRejectedValue(new Error("down"));
		expect(await flags("tok")).toMatchObject({ transcriptionLive: false });
		liveMock.mockClear();
		expect(await flags(undefined)).toMatchObject({ transcriptionLive: false });
		expect(liveMock).not.toHaveBeenCalled();
	});

	it("is off when dictation by a model is off, whatever the model can do", async () => {
		state.value = "off";
		resolveMock.mockResolvedValue({ model: "voxtral", source: "stored" });
		liveMock.mockResolvedValue("voxtral");
		expect(await flags("tok")).toMatchObject({ transcriptionLive: false });
	});
});

describe("feature flags: code fences", () => {
	it("passes the server's derivation (chatFencesRun) to the client as codeFencesRun", async () => {
		fences.value = true;
		expect(await flags("tok")).toMatchObject({ codeExecution: "browser", codeFencesRun: true });
		fences.value = false;
		expect(await flags("tok")).toMatchObject({ codeExecution: "browser", codeFencesRun: false });
	});
});
