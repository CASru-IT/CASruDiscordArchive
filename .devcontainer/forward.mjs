import { spawn } from "node:child_process";
import { createServer } from "node:net";

// CLI sessions don't have the editor's port forwarding. Keep both ends on loopback.
const [, , container, input] = process.argv;
const port = Number(input);
if (
  !/^[a-f0-9]{12,64}$/.test(container ?? "") ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535
)
  throw Error("node .devcontainer/forward.mjs <containerId> <Web port>");

createServer((socket) => {
  const relay = spawn(
    "docker",
    ["exec", "-i", container, "socat", "STDIO", `TCP4:127.0.0.1:${port}`],
    {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    },
  );
  socket.on("error", () => socket.destroy());
  socket.on("close", () => relay.kill());
  relay.on("error", () => socket.destroy());
  relay.stdin.on("error", () => socket.destroy());
  socket.pipe(relay.stdin);
  relay.stdout.pipe(socket);
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
