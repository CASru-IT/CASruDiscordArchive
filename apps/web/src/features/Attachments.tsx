import type { Message } from "@casru/api-client";
import { Paperclip } from "lucide-react";
import { api } from "../client";
import { fileStates } from "./MessageHistory";

type Props = { guild: string; channel: string; post: string; files: Message["attachments"] };
// Chosen by the name, as the download is sent without a media type.
const kinds = {
  image: /\.(png|jpe?g|gif|webp|avif|bmp)$/i,
  video: /\.(mp4|webm|mov)$/i,
  audio: /\.(mp3|ogg|wav|m4a|flac)$/i,
};

export function Attachments({ guild, channel, post, files }: Props) {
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
        // Marked as a spoiler by whoever posted it. Nothing is loaded until it is opened.
        if (file.name.startsWith("SPOILER_"))
          return (
            <details key={file.id}>
              <summary>ネタバレの添付</summary>
              <a className="file-line" href={source} download={file.name} title={file.name}>
                {info}
              </a>
            </details>
          );
        if (kinds.image.test(file.name))
          return (
            <a key={file.id} className="media" href={source} download={file.name}>
              <img src={source} alt={file.name} loading="lazy" />
            </a>
          );
        if (kinds.video.test(file.name))
          return (
            // biome-ignore lint/a11y/useMediaCaption: saved as posted, without captions
            <video key={file.id} className="media" src={source} controls preload="metadata" />
          );
        if (kinds.audio.test(file.name))
          return (
            // biome-ignore lint/a11y/useMediaCaption: saved as posted, without captions
            <audio key={file.id} src={source} controls preload="none" />
          );
        return (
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
      })}
    </div>
  );
}
