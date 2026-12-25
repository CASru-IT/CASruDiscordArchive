import { useState } from "react";

const asset = /^(?:(?:avatars|icons)\/[1-9]\d{0,19}\/(?:a_)?[a-f0-9]{32}|embed\/avatars\/[0-5])$/;

export function DiscordImage({ path }: { path?: string | null | undefined }) {
  const [loaded, setLoaded] = useState(false);
  if (!path || !asset.test(path)) return null;
  const file = path.startsWith("embed/") ? "png" : "webp";
  return (
    <img
      className="discord-image"
      src={`https://cdn.discordapp.com/${path}.${file}?size=64`}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      data-loaded={loaded}
      onLoad={() => setLoaded(true)}
      onError={() => setLoaded(false)}
    />
  );
}
