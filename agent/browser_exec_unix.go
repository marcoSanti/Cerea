//go:build !windows

package main

import "syscall"

// execReplace replaces this process with the command: the MCP client then talks to it directly,
// and signals and exit status are its own.
func execReplace(path string, argv, envv []string) error {
	return syscall.Exec(path, argv, envv)
}
