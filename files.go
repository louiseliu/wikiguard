package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/sys/unix"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

var denied = errors.New("路径不存在或无访问权限")

func safe(n string) bool {
	return n != "" && !strings.HasPrefix(n, ".") && !strings.ContainsAny(n, "/\\\x00\n\r") && utf8.ValidString(n)
}
func textFile(n string) bool {
	return safe(n) && slices.Contains([]string{".md", ".markdown", ".txt", ".csv"}, strings.ToLower(filepath.Ext(n)))
}
func makeDir(d *os.File, n string) error { return unix.Mkdirat(int(d.Fd()), n, 0750) }

// Never follow links. Require exact entry names even on case-insensitive volumes.
func openDir(p string) (*os.File, error) {
	if !filepath.IsAbs(p) || filepath.Clean(p) != p {
		return nil, denied
	}
	d, e := os.Open("/")
	if e != nil {
		return nil, denied
	}
	for _, n := range strings.Split(p[1:], "/") {
		if !safe(n) {
			d.Close()
			return nil, denied
		}
		fd, err := unix.Openat(int(d.Fd()), n, unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_RDONLY|unix.O_CLOEXEC, 0)
		d.Close()
		if err != nil {
			return nil, denied
		}
		d = os.NewFile(uintptr(fd), n)
	}
	return d, nil
}
func entries(p string) ([]os.DirEntry, error) {
	d, e := openDir(p)
	if e != nil {
		return nil, e
	}
	defer d.Close()
	es, e := d.ReadDir(-1)
	if e != nil {
		return nil, denied
	}
	slices.SortFunc(es, func(a, b os.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	return es, nil
}
func (s *Service) walk(p string, parent int, dirs *[][]any) bool {
	if len(*dirs) >= 5000 {
		return false
	}
	es, e := entries(p)
	if e != nil {
		return false
	}
	i := len(*dirs)
	*dirs = append(*dirs, []any{filepath.Base(p), parent, s.Rules[p], p})
	for _, v := range es {
		if v.IsDir() && safe(v.Name()) && !s.walk(filepath.Join(p, v.Name()), i, dirs) {
			return false
		}
	}
	return true
}
func (s *Service) level(u, p string) int {
	if slices.Contains(s.Off, u) || !slices.Contains(s.Users, u) {
		return 0
	}
	for p != "/" && p != "." {
		if a, ok := s.Rules[p]; ok {
			if l, ok := a[u]; ok {
				return l
			}
			best := 0
			for k, m := range s.Groups {
				if l, yes := a[k]; yes && (k == "全体员工" || slices.Contains(m, u)) {
					if l == 0 {
						return 0
					}
					best = max(best, l)
				}
			}
			return best
		}
		p = filepath.Dir(p)
	}
	return 0
}
func (s *Service) visible(u, p string) bool {
	if s.level(u, p) > 0 {
		return true
	}
	for k := range s.Rules {
		if within(k, p) && s.level(u, k) > 0 {
			return true
		}
	}
	return false
}
func (s *Service) resolve(u, v string) (string, error) {
	parts := strings.Split(v, "/")
	for _, n := range parts {
		if !safe(n) {
			return "", denied
		}
	}
	for _, root := range s.Roots {
		if filepath.Base(root) != parts[0] {
			continue
		}
		p := root
		for _, n := range parts[1:] {
			if !s.visible(u, p) {
				return "", denied
			}
			es, e := entries(p)
			if e != nil || !slices.ContainsFunc(es, func(x os.DirEntry) bool { return x.IsDir() && x.Name() == n }) {
				return "", denied
			}
			p += "/" + n
		}
		if s.visible(u, p) {
			return p, nil
		}
	}
	return "", denied
}

const limit = 1 << 20

func read(d *os.File, n string) (string, error) {
	fd, e := unix.Openat(int(d.Fd()), n, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if e != nil {
		return "", denied
	}
	f := os.NewFile(uintptr(fd), n)
	defer f.Close()
	var st unix.Stat_t
	if unix.Fstat(fd, &st) != nil || st.Mode&unix.S_IFMT != unix.S_IFREG || st.Nlink != 1 {
		return "", denied
	}
	b, e := io.ReadAll(io.LimitReader(f, limit+1))
	if e != nil || len(b) > limit || !utf8.Valid(b) || slices.Contains(b, 0) {
		return "", errors.New("仅支持 1 MiB 以内的 UTF-8 文本")
	}
	return string(b), nil
}
func write(d *os.File, n, body string, replace bool) error {
	if len(body) > limit || strings.ContainsRune(body, 0) {
		return denied
	}
	fd := int(d.Fd())
	tmp := ".wg-" + rand.Text()
	f, e := unix.Openat(fd, tmp, unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY|unix.O_CLOEXEC, 0600)
	if e != nil {
		return denied
	}
	defer unix.Unlinkat(fd, tmp, 0)
	h := os.NewFile(uintptr(f), tmp)
	_, e = h.WriteString(body)
	if e == nil {
		e = h.Sync()
	}
	closeErr := h.Close()
	if e != nil || closeErr != nil {
		return denied
	}
	if replace {
		e = unix.Renameat(fd, tmp, fd, n)
	} else {
		e = unix.Linkat(fd, tmp, fd, n, 0)
	}
	if e != nil {
		return denied
	}
	return nil
}

type Input struct {
	Path      string  `json:"path,omitempty" jsonschema:"相对路径，以共享名开头，不含前导斜杠"`
	Keyword   string  `json:"keyword,omitempty"`
	Content   *string `json:"content,omitempty"`
	Overwrite bool    `json:"overwrite,omitempty"`
}

func (s *Service) run(u, op string, a Input) (any, error) {
	out := []string{}
	if op == "list_spaces" {
		for _, p := range s.Roots {
			if s.visible(u, p) {
				out = append(out, filepath.Base(p))
			}
		}
		return out, nil
	}
	if op == "read_file" || op == "write_file" || op == "get_file_info" {
		i := strings.LastIndexByte(a.Path, '/')
		if i < 1 {
			return nil, denied
		}
		p, e := s.resolve(u, a.Path[:i])
		n := a.Path[i+1:]
		l := s.level(u, p)
		if e != nil || l < 1 || !textFile(n) {
			return nil, denied
		}
		d, e := openDir(p)
		if e != nil {
			return nil, denied
		}
		defer d.Close()
		if op == "write_file" {
			if l < 2 || a.Content == nil {
				return nil, denied
			}
			if a.Overwrite {
				if l < 3 {
					return nil, denied
				}
				if _, e := read(d, n); e != nil {
					return nil, denied
				}
			}
			return "已保存", write(d, n, *a.Content, a.Overwrite)
		}
		body, e := read(d, n)
		if e != nil {
			return nil, e
		}
		if op == "get_file_info" {
			return map[string]any{"path": a.Path, "bytes": len(body), "permission": l}, nil
		}
		return body, nil
	}
	p, e := s.resolve(u, a.Path)
	if e != nil {
		return nil, e
	}
	if op == "search" && strings.TrimSpace(a.Keyword) == "" {
		return nil, errors.New("请输入 keyword")
	}
	deadline := time.Now().Add(5 * time.Second)
	var visit func(string, string) error
	visit = func(p, v string) error {
		es, e := entries(p)
		if e != nil {
			return e
		}
		l := s.level(u, p)
		for _, x := range es {
			if time.Now().After(deadline) || len(out) >= 500 {
				return errors.New("结果过多或搜索超时，请缩小目录范围")
			}
			n := x.Name()
			if !safe(n) {
				continue
			}
			sub := p + "/" + n
			rel := v + "/" + n
			if x.IsDir() && s.visible(u, sub) {
				if op == "search" {
					if e := visit(sub, rel); e != nil {
						return e
					}
				} else {
					out = append(out, rel+"/")
				}
			} else if l > 0 && x.Type().IsRegular() && textFile(n) {
				var st unix.Stat_t
				if unix.Lstat(sub, &st) != nil || st.Nlink != 1 || st.Mode&unix.S_IFMT != unix.S_IFREG {
					continue
				}
				if op == "search" && !strings.Contains(strings.ToLower(n), strings.ToLower(a.Keyword)) {
					d, e := openDir(p)
					if e != nil {
						continue
					}
					body, e := read(d, n)
					d.Close()
					if e != nil || !strings.Contains(strings.ToLower(body), strings.ToLower(a.Keyword)) {
						continue
					}
				}
				out = append(out, rel)
			}
		}
		return nil
	}
	return out, visit(p, a.Path)
}

type authKey struct{}

func (s *Service) user(hash string) string {
	for _, t := range s.Tokens {
		if t.Active && t.T == hash && !slices.Contains(s.Off, t.U) {
			return t.U
		}
	}
	return ""
}
func (s *Service) handler() http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "WikiGuard", Version: "0.2.0"}, nil)
	for op, desc := range map[string]string{"list_spaces": "列出可访问共享名", "list_directory": "列出 path 下的授权目录和文本文件", "search": "按 path 和 keyword 搜索文件名和正文，返回路径", "read_file": "读取 path 指定的 UTF-8 文本", "get_file_info": "获取 path 的大小和权限", "write_file": "用 path 和 content 新建文本；仅明确指定 overwrite=true 时覆盖已有文件"} {
		mcp.AddTool(server, &mcp.Tool{Name: op, Description: desc}, func(ctx context.Context, _ *mcp.CallToolRequest, a Input) (*mcp.CallToolResult, any, error) {
			s.Lock()
			defer s.Unlock()
			hash, _ := ctx.Value(authKey{}).(string)
			u := s.user(hash)
			if u == "" {
				return nil, nil, denied
			}
			result, e := s.run(u, op, a)
			status := "允许"
			if e != nil {
				status = "拒绝或失败"
			}
			if s.audit(fmt.Sprintf("%s · %s · %s · %.400q", status, u, op, a.Path)) != nil {
				return nil, nil, errors.New("审计失败")
			}
			if e != nil {
				return nil, nil, e
			}
			txt, ok := result.(string)
			if !ok {
				b, _ := json.Marshal(result)
				txt = string(b)
			}
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: txt}}}, nil, nil
		})
	}
	h := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/mcp" || r.Header.Get("Origin") != "" {
			http.Error(w, "Forbidden", 403)
			return
		}
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		hash := digest(token)
		s.Lock()
		valid := ok && s.user(hash) != ""
		if valid {
			w.Header().Set("X-WikiGuard-Revision", fmt.Sprint(s.Rev))
		}
		s.Unlock()
		if !valid {
			http.Error(w, "Unauthorized", 401)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 3<<20)
		h.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), authKey{}, hash)))
	})
}
