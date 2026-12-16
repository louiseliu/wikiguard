const fs = require("fs");
const js = require("esbuild").buildSync({
  entryPoints: ["app.jsx"],
  bundle: true,
  minify: true,
  write: false,
  legalComments: "inline",
}).outputFiles[0].text;
fs.writeFileSync(
  "index.html",
  '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WikiGuard · 管理后台</title><style>' +
    fs.readFileSync("style.css") +
    '</style><div id="root"></div><script>' +
    js.replaceAll("</script", "<\\/script") +
    "</script></html>",
);
