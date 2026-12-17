//go:build windows

package main

import (
	"errors"
	"os"
	"os/exec"
)

// execReplace runs the command as a child with this process's standard streams and exits with its
// status (Windows has no exec).
func execReplace(path string, argv, envv []string) error {
	cmd := exec.Command(path, argv[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr, cmd.Env = os.Stdin, os.Stdout, os.Stderr, envv
	err := cmd.Run()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		os.Exit(ee.ExitCode())
	}
	if err != nil {
		return err
	}
	os.Exit(0)
	return nil
}
