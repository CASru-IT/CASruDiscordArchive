import { useEffect, useState } from "react";
import { CrossfadeText } from "./CrossfadeText";

type Props = { loading: string; result: string | undefined };

// Fast reads never flash a pending label. A slow read fades from the current label.
export function LoadStatus({ loading, result }: Props) {
  const [delayed, setDelayed] = useState(false);
  const waiting = result === undefined;
  useEffect(() => {
    if (!waiting) {
      setDelayed(false);
      return;
    }
    const timer = window.setTimeout(() => setDelayed(true), 180);
    return () => window.clearTimeout(timer);
  }, [waiting]);

  return <CrossfadeText>{result ?? (delayed ? loading : "")}</CrossfadeText>;
}
