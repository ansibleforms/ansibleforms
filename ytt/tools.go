//go:build tools

// Package tools names ytt as a direct dependency of go.mod, the only ones Dependabot proposes
// new versions for. Never compiled : the Dockerfile builds ytt itself.
package tools

import _ "carvel.dev/ytt/cmd/ytt"
