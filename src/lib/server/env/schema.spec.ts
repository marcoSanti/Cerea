import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
	ENV_KEYS,
	NOT_CONFIGURATION,
	parseEnv,
	parseFlag,
	type EnvKey,
	type KeySpec,
} from "./schema";
import { renderEnvTable, type BaselineEntry } from "./table";
import baselineJson from "./baseline.before.json";

const ROOT = join(__dirname, "..", "..", "..", "..");
const SRC = join(ROOT, "src");
const baseline = baselineJson as unknown as Record<string, BaselineEntry>;

function sourceFiles(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) sourceFiles(path, out);
		else if (/\.(ts|svelte)$/.test(name) && !/\.(spec|test)\.ts$/.test(name)) {
			if (!relative(SRC, path).split("/").includes("__tests__")) out.push(path);
		}
	}
	return out;
}

// Every way the code reads a setting by name. `appConfig.X` and the schema itself are reads too.
const READ_PATTERNS = [
	/\b(?:config|publicConfig|publicEnv|serverEnv|env|configStore|appConfig)\??\.([A-Z][A-Z0-9_]{2,})\b/g,
	/\b(?:config|publicConfig|env)\??\.get\(\s*["']([A-Z][A-Z0-9_]+)["']/g,
	/\b(?:getSaved|Reflect\.get)\(\s*(?:\w+,\s*)?["']([A-Z][A-Z0-9_]+)["']/g,
	/\bprocess\.env\.([A-Z][A-Z0-9_]+)/g,
];

function keysReadInSrc(): Set<string> {
	const read = new Set<string>();
	for (const file of sourceFiles(SRC)) {
		if (file.includes(join("server", "env") + "/")) continue; // the schema itself
		const text = readFileSync(file, "utf8");
		for (const pattern of READ_PATTERNS) for (const m of text.matchAll(pattern)) read.add(m[1]);
		// blobs/config.ts reads its keys through a getter argument.
		if (file.endsWith("blobs/config.ts")) {
			for (const m of text.matchAll(/["'](CHAT_(?:BLOB_STORE|S3_[A-Z_]+))["']/g)) read.add(m[1]);
		}
	}
	return read;
}

describe("the environment schema covers the code", () => {
	it("declares every key read in src/, so a new key cannot be added without it", () => {
		const missing = [...keysReadInSrc()]
			.filter((key) => !(key in ENV_KEYS) && !NOT_CONFIGURATION.includes(key))
			.sort();
		expect(missing).toEqual([]);
	});

	it("declares no key the code no longer reads", () => {
		const read = keysReadInSrc();
		const stale = Object.keys(ENV_KEYS).filter((key) => !read.has(key));
		expect(stale).toEqual([]);
	});

	it("covers exactly the keys of the pre-refactor inventory", () => {
		expect(Object.keys(ENV_KEYS).sort()).toEqual(Object.keys(baseline).sort());
	});
});

describe("before and after agree key by key", () => {
	it("gives each boolean the convention its call sites had", () => {
		const wrong: string[] = [];
		for (const key of Object.keys(ENV_KEYS) as EnvKey[]) {
			const { kind } = ENV_KEYS[key] as KeySpec;
			const cmp = baseline[key].compares;
			if (!cmp.length) continue;
			// A "disabled" variable is read as `!== "true"`; the schema keeps it "on only if true".
			const positive = (c: string) => c === "===true" || c === "!==true";
			const expected =
				cmp.includes("!==false") || cmp.includes("===false")
					? "flag-on"
					: cmp.some(positive)
						? "flag-off"
						: null;
			if (expected && kind !== expected && kind !== "flag-tri")
				wrong.push(`${key}: ${kind} vs ${cmp}`);
		}
		// `!== "off"` is a word, not a flag; COOKIE_SECURE is the tri-state.
		expect(wrong).toEqual([]);
	});

	it("keeps the shipped defaults file's entries as the baseline recorded them", () => {
		const env = readFileSync(join(ROOT, ".env"), "utf8");
		for (const key of Object.keys(baseline)) {
			const b = baseline[key].dotenv;
			const m = env.match(new RegExp(`^(#\\s*)?${key}=(.*)$`, "m"));
			expect(
				m ? { state: m[1] ? "commented" : "set", value: m[2].trim().replace(/^"|"$/g, "") } : null,
				key
			).toEqual(b);
		}
	});

	it("has a committed before-and-after table that matches the schema", () => {
		const path = join(ROOT, "docs", "dev", "configuration-keys.md");
		const text = renderEnvTable(baseline);
		if (process.env.UPDATE_ENV_TABLE) writeFileSync(path, text);
		expect(readFileSync(path, "utf8")).toBe(text);
	});
});

describe("the one boolean parser keeps each convention exactly", () => {
	const inputs: (string | undefined)[] = [
		undefined,
		"",
		"true",
		"false",
		"1",
		"0",
		"TRUE",
		"False",
		" true",
		"yes",
		"off",
	];
	it('"on" is `!== "false"`', () => {
		for (const v of inputs) expect(parseFlag("flag-on", v), String(v)).toBe(v !== "false");
	});
	it('"off" is `=== "true"`', () => {
		for (const v of inputs) expect(parseFlag("flag-off", v), String(v)).toBe(v === "true");
	});
	it('the tri-state is unset/empty -> undefined, else `=== "true"`', () => {
		for (const v of inputs) {
			expect(parseFlag("flag-tri", v), String(v)).toBe(
				v === "" || v === undefined ? undefined : v === "true"
			);
		}
	});
});

describe("parseEnv", () => {
	it("freezes the typed object and never throws", () => {
		const { config, warnings } = parseEnv(() => undefined);
		expect(Object.isFrozen(config)).toBe(true);
		expect(warnings).toEqual([]);
		expect(config.CHAT_CODE_MODE).toBe(true); // on unless false
		expect(config.CODE_AGENTS_ENABLED).toBe(false); // on only if true
		expect(config.COOKIE_SECURE).toBeUndefined();
	});

	it("warns about a bad value by key and reason, never echoing the value, and still reads it the old way", () => {
		const { config, warnings } = parseEnv(
			(key) =>
				({
					CODE_AGENTS_ENABLED: "1",
					CHAT_MEMORY_ENABLED: "0",
					METRICS_PORT: "abc",
					OPENAI_API_KEY: "sk-secret",
				})[key as string]
		);
		expect(config.CODE_AGENTS_ENABLED).toBe(false);
		expect(config.CHAT_MEMORY_ENABLED).toBe(true);
		expect(warnings.map((w) => w.key).sort()).toEqual([
			"CHAT_MEMORY_ENABLED",
			"CODE_AGENTS_ENABLED",
			"METRICS_PORT",
		]);
		expect(JSON.stringify(warnings)).not.toContain("sk-secret");
	});
});
