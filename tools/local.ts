import { environment } from "./environment.ts";
import { preview, stopPreview } from "./preview.ts";
import { verify } from "./verify.ts";

const [action, ...args] = process.argv.slice(2);
const dev = environment("dev");
switch (action) {
  case "up": {
    dev.build();
    console.log("Web", await dev.up(), "管理用パスワードのファイル", dev.adminSecret);
    break;
  }
  case "rebuild":
    console.log(dev.compose("exec", "-T", "bot", "node", "tools/rebuild.ts"));
    break;
  case "down":
    dev.down();
    break;
  case "verify":
    await verify();
    break;
  case "preview":
    await preview(args[0], args[1]);
    break;
  case "stop":
    stopPreview(args[0]);
    break;
  default:
    throw Error("up / down / rebuild / verify / preview / stop");
}
