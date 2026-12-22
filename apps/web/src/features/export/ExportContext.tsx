import type { Guild } from "@casru/api-client";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { ApiError } from "../../client";
import type { ArchiveSink } from "./download";
import { createExportController } from "./wiring";

function useController(guilds: Guild[], fail: (error: unknown) => void) {
  const [exportMode, setExportMode] = useState(false);
  const [, update] = useState(0);
  const currentGuilds = useRef(guilds);
  currentGuilds.current = guilds;
  const sink = useRef<(() => Promise<ArchiveSink>) | null>(null);
  const [exporter] = useState(() =>
    createExportController({
      guilds: () => currentGuilds.current,
      onChange: () => update((value) => value + 1),
      onUnauthorized: () => fail(new ApiError(401)),
      open: () => {
        if (!sink.current) throw new Error("保存先がありません");
        return sink.current();
      },
    }),
  );
  useEffect(() => () => exporter.invalidateSession(), [exporter]);
  async function startExport() {
    const picker = (
      window as unknown as {
        showSaveFilePicker?: (
          options: unknown,
        ) => Promise<{ createWritable: () => Promise<ArchiveSink> }>;
      }
    ).showSaveFilePicker;
    if (!picker) {
      fail(new Error("このブラウザーでは保存先を選べません"));
      return;
    }
    try {
      const handle = await picker({
        suggestedName: "archive.zip",
        types: [{ description: "ZIP", accept: { "application/zip": [".zip"] } }],
      });
      sink.current = () => handle.createWritable();
      await exporter.start();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) fail(error);
    }
  }
  return { exportMode, setExportMode, exporter, startExport };
}
const Context = createContext<ReturnType<typeof useController> | null>(null);
export function ExportProvider({
  guilds,
  fail,
  children,
}: {
  guilds: Guild[];
  fail: (error: unknown) => void;
  children: ReactNode;
}) {
  const value = useController(guilds, fail);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useExport() {
  const value = useContext(Context);
  if (!value) throw new Error("ExportProvider is missing");
  return value;
}
