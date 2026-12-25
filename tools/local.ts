import { environment } from "./environment.ts";
import { preview, stopPreview } from "./preview.ts";
import { trialDown, trialForget, trialUp } from "./trial.ts";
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
  case "trial":
    // What can go wrong here is for the person typing to fix, so show the reason alone.
    await trialUp(args[0]).catch((error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
    break;
  case "trial-down":
    trialDown();
    break;
  case "trial-forget":
    trialForget();
    break;
  default:
    throw Error(
      "up / down / rebuild / verify / preview / stop / trial / trial-down / trial-forget",
    );
}
