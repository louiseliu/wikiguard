package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestClientFiles(t *testing.T) {
	for _, name := range []string{"codex", "workbuddy"} {
		home := t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("CODEX_HOME", filepath.Join(home, "custom"))
		f, e := loadClient(name)
		mustTest(t, e)
		raw := []byte("# existing\n[mcp_servers.keep]\ncommand='existing'\n")
		if name == "workbuddy" {
			raw = []byte(`{"mcpServers":{"keep":{"command":"existing"}},"another":1}`)
		}
		mustTest(t, privateFile(f.path, raw))
		f, e = loadClient(name)
		mustTest(t, e)
		x := endpoint{URL: localURL, Headers: map[string]string{"Authorization": "Bearer wg_sample"}}
		mustTest(t, f.save(x))
		f, e = loadClient(name)
		mustTest(t, e)
		if f.entry == nil || f.entry.Headers["Authorization"] != "Bearer wg_sample" || !bytes.Contains(f.raw, []byte("existing")) || f.save(x) == nil {
			t.Fatal(name)
		}
		info, e := os.Stat(f.path)
		mustTest(t, e)
		if info.Mode().Perm() != 0600 {
			t.Fatal("client file permissions")
		}
		backups, _ := filepath.Glob(f.path + ".before-wikiguard.*")
		if len(backups) != 1 {
			t.Fatal("backup")
		}
		b, e := os.ReadFile(backups[0])
		mustTest(t, e)
		if !bytes.Equal(raw, b) {
			t.Fatal("backup contents")
		}
	}
}
func mustTest(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
