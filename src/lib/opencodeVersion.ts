/**
 * sha256 of the pinned opencode release archives (`OPENCODE_VERSION` in
 * `codeEnrollCommand.ts`), which the served install script (`galopinDist.ts`,
 * `--with-opencode`) verifies before installing. The source of truth is
 * `agent/packaging/opencode-sha256`; this is the copy the script bakes in, kept
 * equal by `codeEnrollCommand.spec.ts`. Change all of them with
 * `agent/packaging/bump-opencode.sh <version>`.
 */
export const OPENCODE_SHA256: Record<string, string> = {
	"opencode-linux-x64.tar.gz": "44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def",
	"opencode-linux-x64-baseline.tar.gz":
		"44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def",
	"opencode-linux-x64-musl.tar.gz":
		"f63eb18f629813fa5a79585c054964bbb85d28423a70ca2602d1949b43c16ed2",
	"opencode-linux-x64-baseline-musl.tar.gz":
		"f63eb18f629813fa5a79585c054964bbb85d28423a70ca2602d1949b43c16ed2",
	"opencode-linux-arm64.tar.gz": "6afc1b953127381518082622e338aec53d4f11f4840d99c3123e3b8845f23372",
	"opencode-linux-arm64-musl.tar.gz":
		"befa94dd732dbb13cfc10c01bb5c84cba25885ee82b4fa8edf656d6958ff96d7",
	"opencode-darwin-x64.zip": "efc0f085c91830c1de26c9022b1e0f4e620695a66f0ff4dc6070afa0236d14a2",
	"opencode-darwin-x64-baseline.zip":
		"7229c7d222331360dd647ec8adb158866a53f7ee8918dfecff12e72f1ca4b437",
	"opencode-darwin-arm64.zip": "f24bb17c7176a9064827b5098d953583aed4df89b01432ae99abfe3e6068e5ca",
};
