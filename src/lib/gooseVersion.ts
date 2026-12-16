/**
 * The goose release galopin supports as an engine (ADR 0110) and the sha256 of
 * its official release archives (upstream publishes none, so they are recorded
 * here). The source of truth is `agent/packaging/goose-version` and
 * `agent/packaging/goose-sha256`; this is the copy the served install script
 * (`galopinDist.ts`) bakes in, kept equal by `gooseVersion.spec.ts`. Change all
 * three with `agent/packaging/bump-goose.sh <version>`.
 */
export const GOOSE_VERSION = "1.63.0";

/** Archive name -> sha256 (hex). */
export const GOOSE_SHA256: Record<string, string> = {
	"goose-aarch64-apple-darwin.tar.gz":
		"853313024acb9430620321b9df012bb4de7fd11d62614e1b95012a86fe5563ca",
	"goose-aarch64-unknown-linux-gnu.tar.gz":
		"7b86555205552bd91c17d5e27c57adff5b4202b88194a177500ab57c5d363958",
	"goose-x86_64-apple-darwin.tar.gz":
		"6219342e264140578505d8d7e4758ed310bb1a2dcd4fea8023e445ac242a05f5",
	"goose-x86_64-unknown-linux-gnu.tar.gz":
		"8d193e48ebb5deb9fe8f1f151b49127d04c7cfa8d174beb9084ab0c7e7f0842e",
};
