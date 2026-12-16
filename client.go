package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/pelletier/go-toml/v2"
)

const localURL = "http://127.0.0.1:8381/mcp"
const adminURL = "http://127.0.0.1:8380"

var clientHTTP = &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type endpoint struct {
	URL     string            `json:"url" toml:"url"`
	Headers map[string]string `json:"headers" toml:"http_headers"`
	Type    string            `json:"type,omitempty"`
}
type clientFile struct {
	path  string
	raw   []byte
	entry *endpoint
}

func loadClient(name string) (clientFile, error) {
	home, e := os.UserHomeDir()
	if e != nil {
		return clientFile{}, e
	}
	var f clientFile
	switch name {
	case "codex":
		dir := os.Getenv("CODEX_HOME")
		if dir == "" {
			dir = filepath.Join(home, ".codex")
		}
		f.path = filepath.Join(dir, "config.toml")
	case "workbuddy":
		f.path = filepath.Join(home, ".workbuddy", "mcp.json")
	default:
		return f, errors.New("客户端请选择 codex 或 workbuddy")
	}
	if !filepath.IsAbs(f.path) {
		return f, errors.New("配置路径必须为绝对路径")
	}
	info, e := os.Lstat(f.path)
	if os.IsNotExist(e) {
		return f, nil
	}
	if e != nil || !info.Mode().IsRegular() {
		return f, errors.New("配置文件不可读或为链接")
	}
	f.raw, e = os.ReadFile(f.path)
	if e != nil {
		return f, e
	}
	var cfg struct {
		Servers map[string]endpoint `toml:"mcp_servers" json:"mcpServers"`
	}
	if name == "codex" {
		e = toml.Unmarshal(f.raw, &cfg)
	} else {
		e = json.Unmarshal(f.raw, &cfg)
	}
	if e != nil {
		return f, errors.New("现有客户端配置无法安全解析，已保留原文件")
	}
	if x, ok := cfg.Servers["wikiguard"]; ok {
		f.entry = &x
	}
	return f, nil
}
func privateFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	tmp, e := os.CreateTemp(filepath.Dir(path), ".wg-*")
	if e != nil {
		return e
	}
	defer os.Remove(tmp.Name())
	_, e = tmp.Write(data)
	closeErr := tmp.Close()
	if e != nil {
		return e
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(tmp.Name(), path)
}
func (f clientFile) save(x endpoint) error {
	if f.entry != nil {
		return errors.New("已有同名配置，拒绝覆盖")
	}
	var data []byte
	if filepath.Ext(f.path) == ".toml" {
		data = append(bytes.Clone(f.raw), []byte(fmt.Sprintf("\n[mcp_servers.wikiguard]\nurl = %q\nhttp_headers = { Authorization = %q }\n", x.URL, x.Headers["Authorization"]))...)
		var check map[string]any
		if toml.Unmarshal(data, &check) != nil {
			return errors.New("无法追加 TOML，原文件保持不变")
		}
	} else {
		doc := map[string]json.RawMessage{}
		servers := map[string]json.RawMessage{}
		if f.raw != nil && (json.Unmarshal(f.raw, &doc) != nil || doc == nil) {
			return errors.New("无效的 WorkBuddy 配置")
		}
		if old, ok := doc["mcpServers"]; ok && (json.Unmarshal(old, &servers) != nil || servers == nil) {
			return errors.New("无效的 mcpServers")
		}
		x.Type = "streamableHttp"
		servers["wikiguard"], _ = json.Marshal(x)
		doc["mcpServers"], _ = json.Marshal(servers)
		data, _ = json.MarshalIndent(doc, "", "  ")
	}
	cur, e := os.ReadFile(f.path)
	if (f.raw == nil && !os.IsNotExist(e)) || (f.raw != nil && (e != nil || !bytes.Equal(cur, f.raw))) {
		return errors.New("配置已变化，请重试")
	}
	if f.raw != nil {
		if e := privateFile(f.path+".before-wikiguard."+fmt.Sprint(time.Now().UnixNano()), f.raw); e != nil {
			return e
		}
	}
	return privateFile(f.path, data)
}
func (x endpoint) verify() (int, error) {
	u, e := url.Parse(x.URL)
	if e != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "/mcp" || (u.Scheme != "https" && x.URL != localURL) || !strings.HasPrefix(x.Headers["Authorization"], "Bearer wg_") {
		return 0, errors.New("仅接受有效的 WikiGuard HTTPS 地址或本机默认地址及个人令牌")
	}
	var spaces []string
	for _, method := range []string{"initialize", "notifications/initialized", "tools/list", "tools/call"} {
		body := map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": map[string]any{}}
		switch method {
		case "initialize":
			body["params"] = map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]string{"name": "wikiguard-check", "version": "1"}}
		case "notifications/initialized":
			delete(body, "id")
		case "tools/call":
			body["params"] = map[string]any{"name": "list_spaces", "arguments": map[string]any{}}
		}
		b, _ := json.Marshal(body)
		req, e := http.NewRequest("POST", x.URL, bytes.NewReader(b))
		if e != nil {
			return 0, errors.New("MCP 地址无效")
		}
		req.Header.Set("Authorization", x.Headers["Authorization"])
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		res, e := clientHTTP.Do(req)
		if e != nil {
			return 0, errors.New("MCP 连接失败，请检查地址、证书及服务状态")
		}
		var reply struct {
			Result struct {
				ServerInfo struct{ Name string }
				Tools      []struct{ Name string }
				Content    []struct{ Text string }
				IsError    bool
			}
		}
		e = json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&reply)
		res.Body.Close()
		if method == "notifications/initialized" && res.StatusCode == 202 {
			continue
		}
		r := reply.Result
		if res.StatusCode != 200 || e != nil || r.IsError || method == "initialize" && r.ServerInfo.Name != "WikiGuard" || method == "tools/list" && !slices.ContainsFunc(r.Tools, func(v struct{ Name string }) bool { return v.Name == "list_spaces" }) || method == "tools/call" && (len(r.Content) == 0 || json.Unmarshal([]byte(r.Content[0].Text), &spaces) != nil) {
			return 0, fmt.Errorf("MCP %s 验证失败 (HTTP %d)，请检查令牌及服务版本", method, res.StatusCode)
		}
	}
	return len(spaces), nil
}
func adminRequest(key string, a *Edit) (Config, string, error) {
	method := "GET"
	var b []byte
	if a != nil {
		method = "POST"
		b, _ = json.Marshal(a)
	}
	req, _ := http.NewRequest(method, adminURL+"/api", bytes.NewReader(b))
	req.Header.Set("X-Admin", key)
	res, e := clientHTTP.Do(req)
	if e != nil {
		return Config{}, "", errors.New("请先启动 WikiGuard 后台服务")
	}
	defer res.Body.Close()
	var state struct {
		Config Config
		Secret string
	}
	if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&state) != nil {
		return Config{}, "", errors.New("管理操作失败，请检查共享目录、管理实例或配置版本")
	}
	return state.Config, state.Secret, nil
}
func pair(home, name, root string) (endpoint, error) {
	k, e := os.ReadFile(filepath.Join(home, "admin.key"))
	if e != nil {
		return endpoint{}, errors.New("未找到后台服务管理凭据")
	}
	cfg, _, e := adminRequest(string(k), nil)
	if e != nil {
		return endpoint{}, e
	}
	user := "WikiGuard-" + name
	if slices.Contains(cfg.Users, user) {
		return endpoint{}, errors.New("本地账号已存在，请在后台检查权限并用 connect 导入新令牌")
	}
	// A new local identity must not silently inherit broader employee grants.
	for _, acl := range cfg.Rules {
		if acl["全体员工"] > 0 {
			return endpoint{}, errors.New("现有全员授权可能扩大访问范围，请在管理后台确认个人权限后用 connect 导入")
		}
	}
	var token string
	edit := func(a Edit) error { a.Rev = cfg.Rev; cfg, token, e = adminRequest(string(k), &a); return e }
	if root != "" {
		if !filepath.IsAbs(root) {
			return endpoint{}, errors.New("请选择绝对目录")
		}
		root, e = filepath.EvalSymlinks(root)
		if e != nil {
			return endpoint{}, e
		}
		personal, _ := os.UserHomeDir()
		if root == "/" || within(personal, root) || overlaps(home, root) {
			return endpoint{}, errors.New("请选择专用 Wiki 目录")
		}
		if !slices.Contains(cfg.Roots, root) {
			if e = edit(Edit{Op: "root", Path: root}); e != nil {
				return endpoint{}, e
			}
		}
	}
	if e = edit(Edit{Op: "user", N: user}); e != nil {
		return endpoint{}, e
	}
	if root != "" {
		acl := cfg.Rules[root]
		if acl == nil {
			return endpoint{}, errors.New("请检查目录权限")
		}
		acl[user] = 1
		if e = edit(Edit{Op: "acl", Path: root, ACL: acl}); e != nil {
			return endpoint{}, e
		}
	}
	if e = edit(Edit{Op: "issue", N: name, U: user}); e != nil {
		return endpoint{}, e
	}
	return endpoint{URL: localURL, Headers: map[string]string{"Authorization": "Bearer " + token}}, nil
}
func clientCommand(home string, args []string) error {
	if len(args) < 2 || len(args) > 3 || len(args) == 3 && args[0] != "pair" {
		return errors.New("用法：wikiguard pair codex|workbuddy [绝对目录]，或 connect/check codex|workbuddy")
	}
	op, name := args[0], args[1]
	f, e := loadClient(name)
	if e != nil {
		return e
	}
	var x endpoint
	switch {
	case f.entry != nil:
		x = *f.entry
		if op == "connect" || op == "pair" && x.URL != localURL {
			return errors.New("已有同名 MCP，未覆盖。请先运行 check 并在后台管理权限")
		}
		fmt.Println("已有 wikiguard 配置，仅验证连接，不改变任何目录或权限")
	case op == "check":
		return errors.New("未配置 wikiguard")
	case op == "connect":
		var doc struct{ MCPServers map[string]endpoint }
		if json.NewDecoder(io.LimitReader(os.Stdin, 65536)).Decode(&doc) != nil {
			return errors.New("请从标准输入传入后台复制的 MCP JSON")
		}
		x = doc.MCPServers["wikiguard"]
	case op == "pair":
		root := ""
		if len(args) == 3 {
			root = args[2]
		}
		x, e = pair(home, name, root)
		if e != nil {
			return e
		}
	default:
		return errors.New("未知操作")
	}
	n, e := x.verify()
	if e != nil {
		return e
	}
	if f.entry == nil {
		if e = f.save(x); e != nil {
			return e
		}
	}
	fmt.Printf("%s · WikiGuard MCP 验证通过，可见共享数 %d。重新打开客户端或新建会话加载。\n", name, n)
	return nil
}
