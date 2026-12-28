import { execFileSync } from "node:child_process";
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
// The kernel releases this lock even on an unclean exit.
const lock = fs.openSync(resolve(".local", id + ".live.lock"), "a");
try {
  execFileSync("flock", ["-n", "0"], { stdio: [lock, "ignore", "inherit"] });
} catch {
  throw Error("同じ確認環境で実行中です。flock の利用可否も確認してください");
}
const root = resolve(".local", id + ".live-dist");
const live = dest + "/live";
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
    }
    setTimeout(refresh, 650);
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
  if (!html.includes("</body>") || !html.includes('src="/live/assets/'))
    throw Error("Webのエントリーがありません");
  // Preserve the page only for changes to a single linked stylesheet.
  const styles = [...html.matchAll(/<link[^>]*href="([^"]+\.css)"[^>]*>/g)];
  const css = styles.length === 1 ? styles[0]?.[1] : undefined;
  const hash = createHash("sha256");
  const assets = root + "/assets";
  const scripts = fs
    .readdirSync(assets)
    .filter((file) => file.endsWith(".js"))
    .sort();
  if (!scripts.length) throw Error("JavaScript 出力がありません");
  for (const file of scripts) hash.update(fs.readFileSync(assets + "/" + file));
  const shell = html.replace(/\/live\/assets\/[^"]+\.js"/g, 'entry.js"').replace(css ?? "", "");
  const js = hash.update(shell).digest("hex");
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
    exec("rm", "-f", dest + "/ui-live.json", dest + "/ui-live.json.next", index + ".next");
    exec("rm", "-rf", live);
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
if (
  exec("sh", "-c", 'if [ -e "$1" ] && [ ! -f "$2" ]; then echo occupied; fi', "sh", live, original)
)
  throw Error("既存の /live を上書きできません");
exec("cp", "-n", index, original);
exec("mkdir", "-p", dest + "/live");
process.on("exit", stop);
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
console.log(record.url, "初回反映後に再読み込みしてください。Ctrl+Cで終了します");
tick();
