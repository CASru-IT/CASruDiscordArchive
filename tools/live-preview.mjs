import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { resolve } from "node:path";
import { command, environment } from "./environment.ts";

const id = process.argv[2];
if (!/^pr-[a-f0-9]{16}$/.test(id)) throw Error("pnpm preview:live <PR確認環境ID>");
const env = environment(id);
const record = JSON.parse(fs.readFileSync(".local/previews/" + id + ".json", "utf8"));
if (record.id !== id || record.image !== env.image || !record.url)
  throw Error("PR確認環境を確認してください");
const web = env.compose("ps", "-q", "web");
if (!/^[0-9a-f]{12,64}$/.test(web)) throw Error("確認用Webが起動していません");
const dest = "/usr/share/nginx/html";
const exec = (...args) => command("docker", "exec", web, ...args);
const branch = () => command("git", "symbolic-ref", "--short", "HEAD");
const initial = branch();
const root = fs.mkdtempSync(resolve(".local", "live-"));
const original = dest + "/index.before-live";
const index = dest + "/index.html";
const client = () => {
  let prev = document.currentScript.dataset.rev;
  const code = document.currentScript.dataset.code;
  async function refresh() {
    try {
      if (document.visibilityState === "visible") {
        const res = await fetch("/ui-live.json?t=" + Date.now(), { cache: "no-store" });
        const { rev, css, js } = await res.json();
        if (rev !== prev) {
          const style = document.querySelector("link[rel=stylesheet]");
          if (!style || !css || code !== js || style.getAttribute("href") === css) {
            location.reload();
            return;
          }
          const next = style.cloneNode();
          next.href = css;
          await new Promise((resolve, reject) => {
            next.onload = resolve;
            next.onerror = () => {
              next.remove();
              reject();
            };
            style.after(next);
          });
          style.remove();
          prev = rev;
        }
      }
    } catch {
      /* Retry after a temporary disconnect. */
    } finally {
      setTimeout(refresh, 650);
    }
  }
  refresh();
};

function stamp() {
  const files = [
    "index.html",
    "vite.config.ts",
    ...fs.readdirSync("apps/web/src", { recursive: true }).map((f) => "src/" + f),
  ];
  return files.map((f) => f + fs.statSync("apps/web/" + f).mtimeMs).join("|");
}
let seen = "";
function publish() {
  const start = Date.now();
  command(
    "pnpm",
    "--dir",
    "apps/web",
    "exec",
    "vite",
    "build",
    "--outDir",
    root,
    "--emptyOutDir",
    "--base",
    "/live/",
  );
  if (branch() !== initial || stamp() !== seen) {
    seen = "";
    return;
  }
  const html = fs.readFileSync(root + "/index.html", "utf8");
  const entry = html.match(/src="(\/live\/assets\/[^"]+\.js)"/)?.[1];
  if (!entry) throw Error("Webのエントリーがありません");
  const css = html.match(/href="([^"]+\.css)"/)?.[1];
  const js = createHash("sha256")
    .update(fs.readFileSync(root + entry.slice(5)))
    .digest("hex");
  const rev = randomUUID();
  fs.writeFileSync(root + "/refresh.js", "(" + client.toString() + ")()");
  fs.writeFileSync(
    root + "/index.html",
    html.replace(
      "</body>",
      '<script src="/live/refresh.js" data-code="' +
        js +
        '" data-rev="' +
        rev +
        '"></script></body>',
    ),
  );
  fs.writeFileSync(root + "/revision.json", JSON.stringify({ rev, js, css }));
  command("docker", "cp", root + "/.", web + ":" + dest + "/live/");
  // Publish only after all hashed assets have arrived.
  for (const [src, to] of [
    ["index.html", index],
    ["revision.json", dest + "/ui-live.json"],
  ]) {
    exec("cp", dest + "/live/" + src, to + ".next");
    exec("mv", to + ".next", to);
  }
  console.log("反映しました", Date.now() - start, "ms");
}
function stop() {
  try {
    exec("mv", original, index);
    exec("rm", "-f", dest + "/ui-live.json");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
function tick() {
  try {
    const now = stamp();
    if (now !== seen) {
      if (branch() !== initial) {
        console.log("ブランチ変更のため終了します");
        return;
      }
      seen = now;
      publish();
    }
  } catch (e) {
    console.error(e.message);
  }
  setTimeout(tick, 350);
}
exec("cp", "-n", index, original);
exec("mkdir", "-p", dest + "/live");
process.on("exit", stop);
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
console.log(record.url, "初回反映後に再読み込みしてください。Ctrl+Cで終了します");
tick();
