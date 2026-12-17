//go:build dsh

package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// Run the JS bridge against a real, disposable WikiGuard and a simulated Feishu adapter.
func TestDSH(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	mustTest(t, err)
	s := start(filepath.Join(dir, "db"))
	defer s.db.Close()
	edit := func(a Edit) string {
		a.Rev = s.Rev
		secret, _, err := s.edit(a)
		mustTest(t, err)
		return secret
	}
	users := map[string]string{}
	for _, name := range []string{"A", "B"} {
		root := filepath.Join(dir, name)
		mustTest(t, os.Mkdir(root, 0700))
		mustTest(t, os.WriteFile(filepath.Join(root, "doc.md"), []byte("only "+name), 0600))
		edit(Edit{Op: "user", N: name})
		edit(Edit{Op: "root", Path: root})
		edit(Edit{Op: "acl", Path: root, ACL: ACL{name: 1}})
		users["ou_"+name] = edit(Edit{Op: "issue", U: name, N: "test"})
	}
	server := httptest.NewServer(s.handler())
	defer server.Close()
	data, err := json.Marshal(users)
	mustTest(t, err)
	cmd := exec.Command("node", "dsh/integration.mjs", server.URL)
	cmd.Stdin = bytes.NewReader(data)
	cmd.Env = append(os.Environ(), "HOME="+dir)
	cmd.Stderr = os.Stderr
	mustTest(t, cmd.Run())
}
