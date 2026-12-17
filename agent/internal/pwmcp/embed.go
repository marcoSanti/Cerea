// Package pwmcp carries the pins of the browser galopin offers (ADR 0144) inside the binary: the
// package.json of @playwright/mcp and the lockfile that fixes it and its dependencies by sha512.
// `galopin browser setup` writes them into galopin's own directory and installs from there.
package pwmcp

import _ "embed"

// PackageJSON pins @playwright/mcp.
//
//go:embed package.json
var PackageJSON []byte

// Lock pins @playwright/mcp and the playwright-core it needs by sha512 integrity; setup installs
// with `npm ci`, which fetches those artifacts or fails.
//
//go:embed package-lock.json
var Lock []byte
