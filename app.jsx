import React, { useState as state } from "react";
import { createRoot } from "react-dom/client";
import {
  Layers,
  LayoutDashboard,
  FolderClosed,
  UserRound,
  UsersRound,
  KeyRound,
  ScrollText,
  Settings,
  ChevronRight,
  ChevronDown,
  Plus,
  Search,
  Folder,
  FolderOpen,
  ShieldCheck,
  RotateCcw,
  HardDrive,
  X,
  Trash2,
  Eye,
  Info,
  Copy,
  PanelLeft,
} from "lucide-react";
const pages = [
    "仪表盘",
    "共享目录",
    "用户管理",
    "用户组",
    "访问令牌",
    "访问日志",
    "系统设置",
  ],
  icons = [
    LayoutDashboard,
    FolderClosed,
    UserRound,
    UsersRound,
    KeyRound,
    ScrollText,
    Settings,
  ];
const levels = ["禁止访问", "只读", "贡献", "读写"];
const admin = location.hash.slice(1) || sessionStorage.getItem("wgadmin");
if (admin) {
  sessionStorage.setItem("wgadmin", admin);
  history.replaceState(null, "", "/");
}
async function request(data) {
  const r = await fetch("/api", {
    method: data ? "POST" : "GET",
    headers: { "X-Admin": admin },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Error(await r.text());
  const { config, dirs, logs, secret, addr } = await r.json();
  return { ...config, dirs, logs, secret, addr };
}
function App({ start }) {
  const [d, set] = state(start),
    [id, I] = state(0);
  const [page, P] = state(1),
    [draft, D] = state(),
    [closed, C] = state([]),
    [q, Q] = state(""),
    [preview, V] = state(false),
    [modal, M] = state(""),
    [msg, T] = state(""),
    [small, S] = state(false);
  const { users, off, groups, dirs, tokens, logs } = d,
    names = Object.keys(groups),
    [name, parent, saved] = dirs[id] || ["", -1, {}],
    dirty = draft !== undefined,
    acl = dirty ? draft : saved,
    inherit = !acl;
  function toast(s) {
    T(s);
    clearTimeout(window.hide);
    window.hide = setTimeout(() => T(""), 2500);
  }
  async function save(op, args = {}) {
    try {
      const next = await request(op ? { op, rev: d.rev, ...args } : null);
      let selected =
        op === "root"
          ? next.roots.at(-1)
          : op === "mkdir"
            ? args.path + "/" + args.n
            : dirs[id]?.[3];
      const index = next.dirs.findIndex((x) => x[3] === selected);
      I(Math.max(index, 0));
      set(next);
      D(undefined);
      M(next.secret ? "令牌已生成" : "");
      if (op === "root" || op === "mkdir") {
        C([]);
        Q("");
      }
      if (op) toast("操作成功");
    } catch (e) {
      toast(e.message);
    }
  }
  function leave() {
    if (dirty && !confirm("放弃尚未保存的权限修改？")) return false;
    D(undefined);
    V(false);
    return true;
  }
  function path(i) {
    let [n, p, , root] = dirs[i];
    return p < 0 ? root : path(p) + "/" + n;
  }
  function source(i) {
    if (!dirs.length) return 0;
    return (i === id ? acl : dirs[i][2]) ? i : source(dirs[i][1]);
  }
  const src = source(id),
    rules = inherit ? dirs[src][2] : acl;
  function effective(u) {
    if (off.includes(u)) return [0, "账号已停用"];
    if (Object.hasOwn(rules, u)) return [rules[u], "个人授权"];
    const gs = names.filter(
      (g) =>
        Object.hasOwn(rules, g) && (g === "全体员工" || groups[g].includes(u)),
    );
    const a = gs.map((g) => rules[g]),
      l = a.includes(0) ? 0 : Math.max(0, ...a);
    return [l, gs.filter((g) => rules[g] === l).join("、") || "未授权"];
  }
  function person(n) {
    let g = names.includes(n);
    return (
      <div className="row">
        <span className={"avatar c" + (g ? names.indexOf(n) % 3 : 3)}>
          {g ? <UsersRound size={17} /> : n[0]}
        </span>
        <b>{n}</b>
      </div>
    );
  }
  const childrenByParent = new Map();
  dirs.forEach(([, par], i) => {
    if (!childrenByParent.has(par)) childrenByParent.set(par, []);
    childrenByParent.get(par).push(i);
  });
  function tree(p, depth = 0) {
    return childrenByParent.get(p)?.map((i) => {
      const [n, par] = dirs[i];
      if (par !== p) return null;
      let children = childrenByParent.has(i),
        open = !closed.includes(i),
        selected = i === id;
      if (q && !n.toLowerCase().includes(q.toLowerCase())) return tree(i);
      return (
        <React.Fragment key={i}>
          <div
            className={"branch " + (selected ? "active" : "")}
            style={{ paddingLeft: 7 + (q ? 0 : depth * 19) }}
          >
            {children && !q ? (
              <button
                aria-label={"展开或折叠" + n}
                onClick={() =>
                  C(open ? [...closed, i] : closed.filter((k) => k !== i))
                }
              >
                {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
            ) : (
              <span style={{ width: 22 }} />
            )}
            <button
              onClick={() => {
                if (selected || leave()) {
                  I(i);
                  if (children && !open) C(closed.filter((k) => k !== i));
                }
              }}
            >
              {par < 0 ? (
                <HardDrive />
              ) : selected ? (
                <FolderOpen fill="#75aaff" />
              ) : (
                <Folder color="#e7ab3d" fill="#ffd477" strokeWidth={1.4} />
              )}{" "}
              {n}
            </button>
          </div>
          {(q || open) && tree(i, depth + 1)}
        </React.Fragment>
      );
    });
  }
  const available = [...names, ...users].filter(
    (n) => !Object.hasOwn(rules, n),
  );
  function change(n, l) {
    let a = { ...rules };
    if (l == null) delete a[n];
    else a[n] = +l;
    D(a);
  }
  const badge = (l) => <span className={"pill l" + l}>{levels[l]}</span>;
  const add = (s, action) => (
    <button className="primary" onClick={action}>
      <Plus />
      {s}
    </button>
  );
  function submit(e) {
    e.preventDefault();
    let f = new FormData(e.target),
      n = f.get("n")?.trim(),
      u = f.get("u");
    if (n === "") return toast("请填写有效名称");
    if (modal === "添加授权") {
      change(u, f.get("l"));
      M("");
      return;
    }
    if (modal === "添加目录") return save("root", { path: n });
    if (modal === "新建子目录") return save("mkdir", { path: path(id), n });
    if (modal === "添加用户" || modal === "新建用户组")
      return save(page === 2 ? "user" : "group", { n });
    if (modal === "编辑成员")
      return save("members", { n: editing, members: f.getAll("members") });
    if (modal === "生成令牌") return save("issue", { n, u });
    if (modal === "取消共享") return save("remove", { path: path(id) });
  }
  const [editing, E] = state("");
  const userSelect = (list) => (
    <select name="u" required>
      {list.map((x) => (
        <option key={x}>{x}</option>
      ))}
    </select>
  );
  const input = (label) => (
    <label>
      {label}
      <input required name="n" maxLength={1024} autoFocus />
    </label>
  );
  const buttons = [null, "添加目录", "添加用户", "新建用户组", "生成令牌"];
  const panel = !dirs.length ? (
    <section className="empty">
      <HardDrive size={42} />
      <h2>还没有共享目录</h2>
      <p>选择专用的本地 Wiki 目录，再为用户或用户组分配权限。</p>
      {add("添加首个目录", () => M("添加目录"))}
    </section>
  ) : (
    <div className="grid">
      <section className="tree">
        <div className="between">
          <h3>目录树</h3>
          <button
            title="新建子目录"
            aria-label="新建子目录"
            onClick={() => leave() && M("新建子目录")}
          >
            <Plus />
          </button>
        </div>
        <div className="search">
          <Search size={16} />
          <input
            placeholder="搜索目录"
            value={q}
            onChange={(e) => Q(e.target.value)}
          />
        </div>
        {tree(-1)}
        {!dirs.some((r) => r[0].toLowerCase().includes(q.toLowerCase())) && (
          <p>没有匹配的目录</p>
        )}
      </section>
      <section className="detail">
        <div className="row heading">
          <span className="big">
            <FolderOpen size={27} fill="#81afff" />
          </span>
          <div>
            <h2>{name}</h2>
            <small>{path(id)}</small>
          </div>
          {parent < 0 && (
            <button
              style={{ marginLeft: "auto" }}
              onClick={() => leave() && M("取消共享")}
            >
              取消共享
            </button>
          )}
        </div>
        {dirs[id]?.[4] && (
          <p>目录不可读或目录数超过 5000，请检查挂载和访问权限后刷新。</p>
        )}
        <div className="tabs">
          {["访问权限", "生效预览"].map((x, i) => (
            <button
              key={x}
              className={preview === !!i ? "chosen" : ""}
              onClick={() => V(!!i)}
            >
              {i ? <Eye /> : <ShieldCheck />}
              {x}
            </button>
          ))}
        </div>
        {preview ? (
          <>
            <p>
              <Info /> {dirty ? "预览未保存的修改。" : ""}
              个人授权优先，多个组权限冲突时禁止优先，否则取最高权限。
            </p>
            <div className="line head">
              <span>用户</span>
              <span>实际权限</span>
              <span>权限来源</span>
            </div>
            {users.map((u) => {
              let [l, s] = effective(u);
              return (
                <div className="line" key={u}>
                  {person(u)}
                  <span>{badge(l)}</span>
                  <span>{s}</span>
                </div>
              );
            })}
          </>
        ) : (
          <>
            {parent >= 0 ? (
              <div className="between inheritance">
                <div>
                  <b>继承父目录权限</b>
                  <small>
                    {inherit
                      ? "当前权限来自「" + dirs[src][0] + "」，关闭后可独立编辑"
                      : "已关闭，当前目录使用独立权限"}
                  </small>
                </div>
                <button
                  role="switch"
                  aria-checked={inherit}
                  aria-label="继承父目录权限"
                  className={"switch " + (inherit ? "on" : "")}
                  onClick={() => D(inherit ? { ...rules } : null)}
                >
                  <i />
                </button>
              </div>
            ) : (
              <p>根目录独立授权，未授权用户默认禁止访问。</p>
            )}
            <div className="between sub">
              <h3>
                授权对象 <em>{Object.keys(rules).length}</em>
              </h3>
              <button
                disabled={inherit || !available.length}
                onClick={() => M("添加授权")}
                className="outline"
              >
                <Plus />
                添加授权
              </button>
            </div>
            <div className="table">
              <div className="line head">
                <span>用户 / 用户组</span>
                <span>类型</span>
                <span>权限级别</span>
                <span />
              </div>
              {Object.entries(rules).map(([n, l]) => (
                <div className="line" key={n}>
                  {person(n)}
                  <small>{names.includes(n) ? "用户组" : "用户"}</small>
                  <div className={"level l" + l}>
                    <i />
                    {levels[l]}
                    <ChevronDown size={14} />
                    <select
                      aria-label={n + "权限"}
                      disabled={inherit}
                      value={l}
                      onChange={(e) => change(n, e.target.value)}
                    >
                      {levels.map((x, i) => (
                        <option key={x} value={i}>
                          {x}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    disabled={inherit}
                    title={"移除" + n}
                    onClick={() => change(n, null)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
              {!Object.keys(rules).length && (
                <p>暂无授权，所有人均无法访问。</p>
              )}
            </div>
            <p>
              <Info /> 贡献可阅读和新建文件，读写还可修改文件。均不允许删除。
            </p>
          </>
        )}
        <footer>
          <small>{dirty ? "有未保存的修改" : ""}</small>
          <button
            className="outline"
            disabled={!dirty}
            onClick={() => D(undefined)}
          >
            取消
          </button>
          <button
            className="primary"
            disabled={!dirty}
            onClick={() => {
              save("acl", { path: path(id), acl: acl || null });
            }}
          >
            保存修改
          </button>
        </footer>
      </section>
    </div>
  );
  function go(i) {
    if (leave()) {
      P(i);
      Q("");
      save();
    }
  }
  const events = (
    <section className="list">
      <h3>操作记录</h3>
      {logs.length ? (
        logs.map(([time, s], i) => (
          <div key={i} className="between">
            <span>{s}</span>
            <small>{time}</small>
          </div>
        ))
      ) : (
        <p>还没有操作记录。保存权限后，记录会显示在这里。</p>
      )}
    </section>
  );
  function config(t) {
    return JSON.stringify(
      {
        mcpServers: {
          wikiguard: { url: d.addr, headers: { Authorization: "Bearer " + t } },
        },
      },
      null,
      2,
    );
  }
  return (
    <div className={small ? "app mini" : "app"}>
      <aside>
        <div className="brand">
          <span>
            <Layers size={23} />
          </span>
          WikiGuard
        </div>
        {pages.map((x, i) => {
          const Icon = icons[i];
          return (
            <React.Fragment key={x}>
              {[0, 2, 5].includes(i) && (
                <label>{{ 0: "工作空间", 2: "访问控制", 5: "系统" }[i]}</label>
              )}
              <button
                title={x}
                className={page === i ? "active" : ""}
                onClick={() => go(i)}
              >
                <Icon />
                {x}
              </button>
            </React.Fragment>
          );
        })}
        <div className="admin row">
          <span className="avatar c2">
            <UserRound />
          </span>
          <div>
            <b>本地管理员</b>
            <small>localhost</small>
          </div>
        </div>
      </aside>
      <main>
        <header>
          <button title="切换侧栏" onClick={() => S(!small)}>
            <PanelLeft />
          </button>
          <span>管理后台</span>
          <ChevronRight size={14} />
          <b>{pages[page]}</b>
          <span className="demo">
            <ShieldCheck size={15} />
            本机管理
          </span>
          <button title="刷新数据" onClick={() => leave() && save()}>
            <RotateCcw size={17} />
          </button>
        </header>
        <article>
          <div className="between title">
            <div>
              <h1>{pages[page]}</h1>
              <small>
                {
                  [
                    "查看本地服务数据和最近的管理操作",
                    "管理共享文件夹及用户和用户组的访问权限",
                    "管理本地账号和启用状态",
                    "编辑成员后，所有相关目录的权限将同步更新",
                    "令牌仅显示一次，请妥善保存，不要与其他人共享",
                    "最近 300 条管理操作及 MCP 工具访问记录",
                    "服务启动参数和连接地址",
                  ][page]
                }
              </small>
            </div>
            {buttons[page] &&
              add(buttons[page], () => leave() && M(buttons[page]))}
          </div>
          {page === 1 ? (
            panel
          ) : page === 0 ? (
            <>
              <div className="cards">
                {[
                  dirs.length,
                  users.length,
                  names.length,
                  tokens.filter((t) => t.active).length,
                ].map((num, i) => (
                  <button key={i} onClick={() => go(i + 1)}>
                    {pages[i + 1]}
                    <h1>{num}</h1>
                  </button>
                ))}
              </div>
              {events}
            </>
          ) : page === 5 ? (
            events
          ) : (
            <section className="list">
              {page === 2 ? (
                users.map((u) => (
                  <div className="between" key={u}>
                    {person(u)}
                    <small>
                      {off.includes(u)
                        ? "已停用"
                        : names
                            .filter((n) => groups[n].includes(u))
                            .join("、") || "全体员工"}
                    </small>
                    <button
                      className="outline"
                      onClick={() => save("toggle", { n: u })}
                    >
                      {off.includes(u) ? "启用" : "停用"}
                    </button>
                  </div>
                ))
              ) : page === 3 ? (
                names.map((n) => (
                  <div key={n} className="between">
                    {person(n)}
                    <small>
                      {(n === "全体员工" ? users : groups[n]).length} 位成员
                    </small>
                    <button
                      className="outline"
                      disabled={n === "全体员工"}
                      onClick={() => {
                        E(n);
                        M("编辑成员");
                      }}
                    >
                      {n === "全体员工" ? "自动加入" : "编辑成员"}
                    </button>
                  </div>
                ))
              ) : page === 4 ? (
                tokens.length ? (
                  tokens.map(({ t, u, n, active }) => (
                    <div className="between" key={t}>
                      <div>
                        <b>
                          {n} · {u}
                        </b>
                        <small>
                          {t.slice(0, 12)}… ·{" "}
                          {active
                            ? off.includes(u)
                              ? "用户已停用"
                              : "有效"
                            : "已撤销"}
                        </small>
                      </div>
                      <div className="row">
                        <button
                          disabled={!active}
                          onClick={() =>
                            confirm("确定撤销此令牌？") &&
                            save("revoke", { n: t })
                          }
                        >
                          撤销
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <p>暂无令牌，点击右上角为用户生成令牌。</p>
                )
              ) : (
                <div>
                  <h3>MCP · Streamable HTTP</h3>
                  <p>{d.addr}</p>
                  <p>
                    使用独立 Bearer 令牌。局域网访问请使用 -listen、-cert 和
                    -key 重启服务。
                  </p>
                  <p>
                    支持 UTF-8 的 md、markdown、txt 和 csv 文件，最大 1
                    MiB。隐藏文件及链接不共享。
                  </p>
                </div>
              )}
            </section>
          )}
        </article>
      </main>
      {modal && (
        <div
          className="shade"
          onMouseDown={(e) => e.target === e.currentTarget && M("")}
        >
          <form
            role="dialog"
            onSubmit={(e) => {
              if (modal === "令牌已生成") {
                e.preventDefault();
                M("");
              } else submit(e);
            }}
            onKeyDown={(e) => e.key === "Escape" && M("")}
          >
            <div className="between">
              <h2>{modal}</h2>
              <button type="button" onClick={() => M("")}>
                <X />
              </button>
            </div>
            {modal === "取消共享" ? (
              <p>取消共享会清除该根目录及其下的授权，磁盘文件保持不变。</p>
            ) : modal === "令牌已生成" ? (
              <>
                <p>仅展示一次，请立即复制并妥善保存。</p>
                <textarea
                  rows="10"
                  readOnly
                  value={config(d.secret)}
                  onFocus={(e) => e.target.select()}
                />
                <button
                  type="button"
                  className="outline"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(config(d.secret));
                      toast("已复制配置");
                    } catch {
                      toast("请手动选择并复制");
                    }
                  }}
                >
                  复制 MCP 配置
                </button>
              </>
            ) : modal === "添加授权" ? (
              <>
                <label>用户或用户组{userSelect(available)}</label>
                <label>
                  权限级别
                  <select name="l" defaultValue="1">
                    {levels.map((x, i) => (
                      <option key={x} value={i}>
                        {x}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : modal === "编辑成员" ? (
              <>
                <p>{editing}</p>
                {users.map((u) => (
                  <label className="row" key={u}>
                    <input
                      type="checkbox"
                      name="members"
                      defaultChecked={groups[editing].includes(u)}
                      value={u}
                    />
                    {u}
                  </label>
                ))}
              </>
            ) : modal === "生成令牌" ? (
              <>
                <label>
                  所属用户{userSelect(users.filter((u) => !off.includes(u)))}
                </label>
                {input("令牌名称")}
                <p>仅为本人生成令牌。</p>
              </>
            ) : modal === "添加目录" ? (
              <>
                {input("根目录绝对路径，例如 /Volumes/Data/Docs")}
                <p>
                  在访达中选中目录，按 ⌥⌘C
                  复制路径。会扫描真实文件夹。请只共享专用资料目录，新根目录默认拒绝访问。
                </p>
              </>
            ) : (
              input(
                modal === "新建子目录"
                  ? name + " 下的子目录名称（将写入磁盘）"
                  : "名称",
              )
            )}
            <footer>
              <button type="button" className="outline" onClick={() => M("")}>
                取消
              </button>
              <button className="primary">确定</button>
            </footer>
          </form>
        </div>
      )}
      {msg && <div className="toast">{msg}</div>}
    </div>
  );
}
request()
  .then((start) =>
    createRoot(document.getElementById("root")).render(<App start={start} />),
  )
  .catch((e) => (document.body.textContent = e.message));
