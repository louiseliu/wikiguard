const fs = require("fs"),
  { chromium } = require("playwright-core");
(async () => {
  let dir = fs.mkdtempSync(
    require("path").join(require("os").tmpdir(), "WikiGuard-"),
  );
  fs.mkdirSync(dir + "/销售部");
  fs.writeFileSync(dir + "/销售部/介绍.md", "hello");
  const svc = require("child_process").spawn("./wikiguard", [
    "-data",
    require("path").resolve(dir, "db"),
    "-open=false",
  ]);
  svc.stderr.pipe(process.stderr);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const url = (await new Promise((r) => svc.stdout.once("data", r)))
      .toString()
      .match(/http:\/\/[^ ]+/)[0];
    const p = await browser.newPage();
    p.setDefaultTimeout(2500);
    p.on("pageerror", (e) => console.log(e.message));
    await p.goto(url);
    const c = (x) =>
        p.getByRole("button", { name: x, exact: true }).first().click(),
      wait = (x) => p.getByText(x, { exact: true }).first().waitFor(),
      form = async (n) => {
        if (n) await p.locator("input[name=n]").fill(n);
        await c("确定");
        await p.locator("[role=dialog]").waitFor({ state: "hidden" });
      };
    await c("添加首个目录");
    await form(dir + "/销售部");
    await c("用户管理");
    await c("添加用户");
    await form("张三");
    await c("共享目录");
    await c("添加授权");
    await p.locator("select[name=u]").selectOption("张三");
    await form();
    await c("保存修改");
    await p.getByRole("button", { name: "保存修改" }).evaluate(
      (el) =>
        new Promise((r) => {
          let id = setInterval(() => {
            if (el.disabled) {
              clearInterval(id);
              r();
            }
          }, 50);
        }),
    );
    await p.reload();
    await c("生效预览");
    await wait("个人授权");
    await c("访问令牌");
    await c("生成令牌");
    await p.locator("input[name=n]").fill("test");
    await c("确定");
    const conf = JSON.parse(await p.locator("textarea").inputValue()).mcpServers
      .wikiguard;
    async function ask(method, params) {
      const res = await fetch(conf.url, {
        method: "POST",
        headers: {
          ...conf.headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
      });
      return res.status === 200 ? (await res.json()).result : res.status;
    }
    console.log(
      (
        await ask("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        })
      ).serverInfo,
    );
    console.log((await ask("tools/list", {})).tools.length);
    if (
      (
        await ask("tools/call", {
          name: "read_file",
          arguments: { path: "销售部/介绍.md" },
        })
      ).content[0].text !== "hello"
    )
      throw Error("read");
    await c("确定");
    p.on("dialog", (d) => d.accept());
    await c("撤销");
    await p
      .getByText(/已撤销/)
      .first()
      .waitFor();
    if ((await ask("tools/list", {})) !== 401) throw Error("revoke");
    console.log("UI pass");
  } finally {
    svc.kill();
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();
