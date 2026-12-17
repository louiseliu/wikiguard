package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPermissions(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	root := dir + "/Wiki"
	os.MkdirAll(root+"/Finance", 0700)
	os.WriteFile(root+"/Finance/secret.md", []byte("SECRET"), 0600)
	os.WriteFile(root+"/intro.md", []byte("hello"), 0600)
	os.Symlink(root+"/Finance", root+"/Alias")
	os.WriteFile(root+"/Finance/other.md", []byte("SECRET"), 0600)
	os.Link(root+"/Finance/other.md", root+"/hard.md")
	s := start(dir + "/data")
	edit := func(a Edit) string {
		a.Rev = s.Rev
		v, _, e := s.edit(a)
		if e != nil {
			t.Fatal(e)
		}
		return v
	}
	for _, u := range []string{"张三", "李四"} {
		edit(Edit{Op: "user", N: u})
	}
	edit(Edit{Op: "root", Path: root})
	edit(Edit{Op: "group", N: "销售"})
	edit(Edit{Op: "members", N: "销售", Members: []string{"张三"}})
	edit(Edit{Op: "acl", Path: root, ACL: ACL{"全体员工": 0, "销售": 3}})
	if s.level("张三", root) != 0 {
		t.Fatal("deny conflict")
	}
	edit(Edit{Op: "acl", Path: root, ACL: ACL{"全体员工": 1, "销售": 2, "李四": 3}})
	if s.level("张三", root+"/Finance") != 2 {
		t.Fatal("inherit")
	}
	edit(Edit{Op: "acl", Path: root + "/Finance", ACL: ACL{"李四": 1}})
	a := edit(Edit{Op: "issue", N: "test", U: "张三"})
	b := edit(Edit{Op: "issue", N: "test", U: "李四"})
	s.db.Close()
	s = start(dir + "/data")
	defer s.db.Close()
	server := httptest.NewServer(s.handler())
	defer server.Close()
	call := func(token, tool, path string, status int, deny bool) string {
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": strings.TrimSuffix(tool, "!"), "arguments": map[string]any{"path": path, "keyword": "SECRET", "content": "hello2", "overwrite": strings.HasSuffix(tool, "!")}}})
		req, _ := http.NewRequest("POST", server.URL+"/mcp", strings.NewReader(string(data)))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		res, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		if status == 200 && res.Header.Get("X-WikiGuard-Revision") != fmt.Sprint(s.Rev) {
			t.Fatal("missing or stale permissions revision")
		}
		buf, _ := io.ReadAll(res.Body)
		v := string(buf)
		if res.StatusCode != status || status == 200 && (!strings.Contains(v, "result") || strings.Contains(v, `"isError":true`) != deny) {
			t.Fatal(tool, path, res.Status, v)
		}
		return v
	}
	for _, p := range []string{"Finance/secret.md", "finance/secret.md", "../intro.md", "Alias/secret.md", "hard.md"} {
		call(a, "read_file", "Wiki/"+p, 200, true)
	}
	if !strings.Contains(call(b, "read_file", "Wiki/Finance/secret.md", 200, false), "SECRET") {
		t.Fatal("read")
	}
	for _, op := range []string{"list_directory", "search"} {
		if strings.Contains(call(a, op, "Wiki", 200, false), "Finance") {
			t.Fatal("leak")
		}
	}
	call(a, "write_file", "Wiki/new.md", 200, false)
	call(a, "write_file", "Wiki/new.md", 200, true)
	call(a, "write_file!", "Wiki/new.md", 200, true)
	call(b, "write_file!", "Wiki/new.md", 200, false)
	call(b, "write_file", "Wiki/Finance/new.md", 200, true)
	edit(Edit{Op: "toggle", N: "李四"})
	call(b, "list_spaces", "", 401, false)
	edit(Edit{Op: "revoke", N: digest(a)})
	call(a, "list_spaces", "", 401, false)
	fmt.Println("MCP access tests passed")
}
