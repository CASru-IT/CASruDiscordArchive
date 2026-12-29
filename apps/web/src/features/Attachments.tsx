import type { Message } from "@casru/api-client";
import { Paperclip } from "lucide-react";
import { memo, useState } from "react";
import { api } from "../client";
import { Dialog, useDialog } from "../components/Dialog";
import { fileStates } from "./MessageHistory";
import { VectorIcon } from "./PostIdentity";

type Props = {
  guild: string;
  channel: string;
  post: string;
  files: Message["attachments"];
  images?: string[];
};
// Chosen by the name, as the download is sent without a media type.
const kinds = {
  image: /\.(png|jpe?g|gif|webp|avif|bmp)$/i,
  video: /\.(mp4|webm|mov)$/i,
  audio: /\.(mp3|ogg|wav|m4a|flac)$/i,
};

export function Attachments({ guild, channel, post, files, images = [] }: Props) {
  return (
    <div className="attachments enter">
      {files.map((file) => {
        const info = (
          <>
            <Paperclip size={15} />
            <span className="truncate">{file.name}</span>
            <small>{file.size.toLocaleString("ja-JP")} B</small>
          </>
        );
        if (file.status !== "saved")
          return (
            <div className="file-line" key={file.id} title={file.name}>
              {info}
              <small>{fileStates[file.status]}</small>
            </div>
          );
        const source = api.attachment(guild, channel, post, file.id);
        // Marked as a spoiler by whoever posted it.
        const spoiler = file.name.startsWith("SPOILER_");
        const kind = kinds.image.test(file.name)
          ? "image"
          : kinds.video.test(file.name)
            ? "video"
            : kinds.audio.test(file.name)
              ? "audio"
              : undefined;
        if (kind && spoiler)
          return (
            <Covered
              key={file.id}
              kind={kind}
              indexed={images.includes(file.id)}
              source={source}
              name={file.name}
            />
          );
        if (kind)
          return (
            <Media
              key={file.id}
              kind={kind}
              indexed={images.includes(file.id)}
              source={source}
              name={file.name}
            />
          );
        const line = (
          <a
            className="file-line"
            key={file.id}
            href={source}
            download={file.name}
            title={file.name}
          >
            {info}
          </a>
        );
        return spoiler ? (
          <details key={file.id}>
            <summary>ネタバレの添付</summary>
            {line}
          </details>
        ) : (
          line
        );
      })}
    </div>
  );
}

export const AttachmentImage = memo(function AttachmentImage({
  src,
  name,
}: {
  src: string;
  name: string;
}) {
  return (
    <img
      key={src}
      src={src}
      loading="lazy"
      decoding="async"
      alt={name}
      onLoad={async (e) => {
        const image = e.currentTarget;
        try {
          await image.decode();
        } catch {
          if (!image.naturalWidth) return;
        }
        if (image.isConnected) image.dataset.loaded = "true";
      }}
    />
  );
});

type MediaProps = {
  kind: "image" | "video" | "audio";
  source: string;
  name: string;
  indexed: boolean;
  covered?: boolean;
};

// Covered media shows nothing that can be followed or played.
function Media({ kind, source, name, covered, indexed }: MediaProps) {
  const preview = useDialog<"image">();
  if (kind === "image") {
    const image = <AttachmentImage src={source} name={name} />;
    return covered ? (
      <span className="media">{image}</span>
    ) : (
      <>
        <button
          type="button"
          className="media"
          aria-haspopup="dialog"
          onClick={() => preview.open("image")}
        >
          {image}
          {indexed && <VectorIcon image />}
        </button>
        {preview.action && (
          <Dialog
            key={preview.key}
            title={name}
            dismiss={preview.dismiss}
            cancel="閉じる"
            action={
              <a href={source} download={name}>
                ダウンロード
              </a>
            }
          >
            <div className="photo-preview">
              <AttachmentImage src={source} name={name} />
            </div>
          </Dialog>
        )}
      </>
    );
  }
  if (kind === "video")
    return (
      // biome-ignore lint/a11y/useMediaCaption: saved as posted, without captions
      <video className="media" src={source} controls={!covered} preload="metadata" />
    );
  // biome-ignore lint/a11y/useMediaCaption: saved as posted, without captions
  return <audio src={source} controls preload="none" inert={covered} />;
}

function Covered(props: MediaProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="spoiler-media" data-open={open}>
      <Media {...props} covered={!open} />
      <button
        className="reveal-spoiler"
        inert={open}
        aria-hidden={open}
        type="button"
        onClick={() => setOpen(true)}
      >
        ネタバレを表示
      </button>
    </div>
  );
}
