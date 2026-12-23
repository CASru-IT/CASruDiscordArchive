import type { Channel } from "@casru/api-client";
import { FlaskConical, Send } from "lucide-react";
import { CaptureStatus } from "./CaptureStatus";

type Props = {
  node: Channel;
  discord: boolean;
  ready: boolean;
  pending: boolean;
  simulate: () => void;
};

export function Simulation({ discord, node, ready, pending, simulate }: Props) {
  const hidden = node.kind === "category";
  return (
    <div className="fold" inert={hidden} aria-hidden={hidden}>
      <div>
        <footer className="simulate">
          <div className="result">
            <CaptureStatus decision={node.decision} />
          </div>
          {!discord && (
            <div className="demo-line">
              <FlaskConical size={16} />
              <span>模擬Gateway</span>
              <button
                type="button"
                className="primary"
                disabled={pending || !ready}
                aria-busy={pending}
                onClick={simulate}
              >
                模擬投稿を送る <Send size={13} />
              </button>
            </div>
          )}
        </footer>
      </div>
    </div>
  );
}
