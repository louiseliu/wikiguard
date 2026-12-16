package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	_ "embed"
	"encoding/json"
	"flag"
	"fmt"
	_ "github.com/mattn/go-sqlite3"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

//go:embed index.html
var html []byte

type ACL map[string]int
type Token struct {
	U      string `json:"u"`
	N      string `json:"n"`
	T      string `json:"t"`
	Active bool   `json:"active"`
}
type Config struct {
	Users  []string            `json:"users"`
	Off    []string            `json:"off"`
	Groups map[string][]string `json:"groups"`
	Roots  []string            `json:"roots"`
	Rules  map[string]ACL      `json:"rules"`
	Tokens []Token             `json:"tokens"`
	Rev    int                 `json:"rev"`
}
type Service struct {
	sync.Mutex
	Config
	db                 *sql.DB
	home, addr, secret string
}

func digest(v string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(v))) }
func start(home string) *Service {
	if err := os.MkdirAll(home, 0700); err != nil {
		panic(err)
	}
	home, err := filepath.EvalSymlinks(home)
	must(err)
	db, err := sql.Open("sqlite3", filepath.Join(home, "guard.db"))
	must(err)
	db.SetMaxOpenConns(1)
	_, err = db.Exec("CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY,data TEXT);CREATE TABLE IF NOT EXISTS audit(time TEXT,event TEXT)")
	must(err)
	s := &Service{db: db, home: home, secret: rand.Text()}
	var data []byte
	err = db.QueryRow("SELECT data FROM settings WHERE id=1").Scan(&data)
	if err == sql.ErrNoRows {
		s.Config = Config{[]string{}, []string{}, map[string][]string{"全体员工": {}}, []string{}, map[string]ACL{}, []Token{}, 0}
	} else {
		must(err)
		must(json.Unmarshal(data, &s.Config))
	}
	return s
}
func must(e error) {
	if e != nil {
		log.Fatal(e)
	}
}
func (s *Service) audit(event string) error {
	_, e := s.db.Exec("INSERT INTO audit VALUES(?,?)", time.Now().Format("2006-01-02 15:04:05"), event)
	return e
}
func (s *Service) state(w http.ResponseWriter, secret string) {
	rows, e := s.db.Query("SELECT * FROM audit ORDER BY rowid DESC LIMIT 300")
	if e != nil {
		http.Error(w, "读取日志失败", 500)
		return
	}
	defer rows.Close()
	logs := [][2]string{}
	for rows.Next() {
		var r [2]string
		if rows.Scan(&r[0], &r[1]) == nil {
			logs = append(logs, r)
		}
	}
	dirs := [][]any{}
	for _, p := range s.Roots {
		start := len(dirs)
		if !s.walk(p, -1, &dirs) {
			dirs = append(dirs[:start], []any{filepath.Base(p), -1, s.Rules[p], p, true})
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"config": s.Config, "dirs": dirs, "logs": logs, "secret": secret, "addr": s.addr})
}

type Edit struct {
	Rev            int
	Op, N, U, Path string
	Members        []string
	ACL            ACL
}

// Resolve aliases on case-insensitive volumes by checking ancestor identities.
func overlaps(a, b string) bool {
	for _, pair := range [][2]string{{a, b}, {b, a}} {
		base, err := os.Stat(pair[0])
		if err != nil {
			continue
		}
		for cur := pair[1]; cur != "/"; cur = filepath.Dir(cur) {
			info, e := os.Stat(cur)
			if e == nil && os.SameFile(base, info) {
				return true
			}
		}
	}
	return within(a, b) || within(b, a)
}
func within(p, r string) bool { return p == r || strings.HasPrefix(p, r+"/") }
func (s *Service) edit(a Edit) (string, string, error) {
	var c Config
	b, _ := json.Marshal(s.Config)
	if e := json.Unmarshal(b, &c); e != nil {
		return "", "", e
	}
	fail := func(m string) (string, string, error) { return "", "", fmt.Errorf("%s", m) }
	if a.Rev != c.Rev {
		return fail("配置已改变，请刷新页面")
	}
	n, u, p := strings.TrimSpace(a.N), a.U, a.Path
	known := func(k string) bool { _, ok := c.Groups[k]; return ok || slices.Contains(c.Users, k) }
	var event, secret string
	switch a.Op {
	case "user", "group":
		if n == "" || len(n) > 300 || known(n) || slices.Contains([]string{"__proto__", "constructor", "prototype"}, n) {
			return fail("名称无效或已使用")
		}
		if a.Op == "user" {
			c.Users = append(c.Users, n)
			event = "新增用户 " + n
		} else {
			c.Groups[n] = []string{}
			event = "新增用户组 " + n
		}
	case "members":
		if _, ok := c.Groups[n]; !ok || n == "全体员工" {
			return fail("用户组无效")
		}
		for _, m := range a.Members {
			if !slices.Contains(c.Users, m) {
				return fail("用户不存在")
			}
		}
		c.Groups[n] = a.Members
		event = "更新组成员 " + n
	case "toggle":
		if !slices.Contains(c.Users, n) {
			return fail("用户不存在")
		}
		if i := slices.Index(c.Off, n); i >= 0 {
			c.Off = slices.Delete(c.Off, i, i+1)
			event = "启用 " + n
		} else {
			c.Off = append(c.Off, n)
			event = "停用 " + n
		}
	case "root":
		r, e := filepath.EvalSymlinks(p)
		if e != nil || !filepath.IsAbs(p) || r == "/" || overlaps(r, s.home) {
			return fail("请选择独立的绝对目录，不能包含服务数据")
		}
		for _, v := range c.Roots {
			if overlaps(r, v) || strings.EqualFold(filepath.Base(r), filepath.Base(v)) {
				return fail("目录重叠或同名")
			}
		}
		list := [][]any{}
		if !s.walk(r, -1, &list) {
			return fail("目录不可读或过大")
		}
		c.Roots = append(c.Roots, r)
		c.Rules[r] = ACL{}
		event = "共享 " + r
	case "remove":
		i := slices.Index(c.Roots, p)
		if i < 0 {
			return fail("请选中共享根目录")
		}
		c.Roots = slices.Delete(c.Roots, i, i+1)
		for k := range c.Rules {
			if within(k, p) {
				delete(c.Rules, k)
			}
		}
		event = "取消共享 " + p
	case "acl", "mkdir":
		valid := false
		for _, v := range c.Roots {
			if within(p, v) {
				valid = true
			}
		}
		if !valid || filepath.Clean(p) != p {
			return fail("目录无效")
		}
		f, e := openDir(p)
		if e != nil {
			return fail("目录不可用")
		}
		defer f.Close()
		if a.Op == "mkdir" {
			if !safe(n) || makeDir(f, n) != nil {
				return fail("新建失败，请检查名称和目录权限")
			}
			event = "新建目录 " + p + "/" + n
		} else {
			for k, l := range a.ACL {
				if !known(k) || l < 0 || l > 3 {
					return fail("授权无效")
				}
			}
			if a.ACL == nil {
				if slices.Contains(c.Roots, p) {
					return fail("根目录不可继承")
				}
				delete(c.Rules, p)
			} else {
				c.Rules[p] = a.ACL
			}
			event = "修改权限 " + p
		}
	case "issue":
		if n == "" || !slices.Contains(c.Users, u) || slices.Contains(c.Off, u) {
			return fail("请选择有效用户")
		}
		secret = "wg_" + rand.Text() + rand.Text()
		c.Tokens = append(c.Tokens, Token{u, n, digest(secret), true})
		event = "生成令牌 " + u + " / " + n
	case "revoke":
		for i, t := range c.Tokens {
			if t.T == n && t.Active {
				c.Tokens[i].Active = false
				event = "撤销令牌 " + t.U + " / " + t.N
			}
		}
		if event == "" {
			return fail("无效令牌")
		}
	default:
		return fail("不支持的操作")
	}
	c.Rev++
	b, _ = json.Marshal(c)
	_, err := s.db.Exec("INSERT OR REPLACE INTO settings VALUES(1,?)", string(b))
	if err != nil {
		return fail("保存失败")
	}
	s.Config = c
	return secret, event, nil
}
func (s *Service) admin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	if r.Host != "127.0.0.1:8380" || r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "http://"+r.Host {
		http.Error(w, "拒绝访问", 403)
		return
	}
	if r.URL.Path == "/" && r.Method == "GET" {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(html)
		return
	}
	if r.URL.Path != "/api" || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Admin")), []byte(s.secret)) != 1 {
		http.Error(w, "请从启动时的管理链接进入", 403)
		return
	}
	s.Lock()
	defer s.Unlock()
	if r.Method == "GET" {
		s.state(w, "")
		return
	}
	var a Edit
	if r.Method != "POST" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&a) != nil {
		http.Error(w, "请求无效", 400)
		return
	}
	secret, event, err := s.edit(a)
	if err != nil {
		http.Error(w, err.Error(), 409)
		return
	}
	if e := s.audit("管理 · " + event); e != nil {
		log.Print(e)
	}
	s.state(w, secret)
}
func main() {
	home, _ := os.UserConfigDir()
	dir := flag.String("data", filepath.Join(home, "WikiGuard"), "private state directory")
	addr := flag.String("listen", "127.0.0.1:8381", "MCP listener")
	cert := flag.String("cert", "", "TLS certificate")
	key := flag.String("key", "", "TLS private key")
	background := flag.Bool("background", false, "store private management key for local setup")
	auto := flag.Bool("open", true, "open admin browser")
	flag.Parse()
	if !filepath.IsAbs(*dir) {
		log.Fatal("需要绝对数据路径")
	}
	if flag.NArg() > 0 {
		switch flag.Arg(0) {
		case "admin":
			key, e := os.ReadFile(filepath.Join(*dir, "admin.key"))
			must(e)
			_, _, e = adminRequest(string(key), nil)
			must(e)
			must(exec.Command("open", adminURL+"/#"+string(key)).Run())
		case "pair", "check", "connect":
			must(clientCommand(*dir, flag.Args()))
		default:
			log.Fatal("支持 admin、pair、connect、check")
		}
		return
	}
	s := start(*dir)
	defer s.db.Close()
	host, _, err := net.SplitHostPort(*addr)
	must(err)
	scheme := "http"
	if *cert != "" && *key != "" {
		scheme = "https"
	} else if host != "127.0.0.1" {
		log.Fatal("局域网监听必须配置 -cert 和 -key")
	}
	s.addr = scheme + "://" + *addr + "/mcp"
	l, err := net.Listen("tcp", "127.0.0.1:8380")
	must(err)
	ml, err := net.Listen("tcp", *addr)
	must(err)
	api := &http.Server{Handler: s.handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second}
	go func() {
		if scheme == "https" {
			log.Fatal(api.ServeTLS(ml, *cert, *key))
		}
		log.Fatal(api.Serve(ml))
	}()
	url := "http://127.0.0.1:8380/#" + s.secret
	if *background {
		must(privateFile(filepath.Join(s.home, "admin.key"), []byte(s.secret)))
	} else {
		fmt.Println("管理链接（仅限本人）", url, "\nMCP", s.addr)
	}
	if *auto {
		exec.Command("open", url).Run()
	}
	log.Fatal((&http.Server{Handler: http.HandlerFunc(s.admin), ReadTimeout: 10 * time.Second}).Serve(l))
}
