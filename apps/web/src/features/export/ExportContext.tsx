import type { Guild } from "@casru/api-client";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { ApiError } from "../../client";
import type { ArchiveSink } from "./download";
import { readManifest } from "./manifest";
import { createExportController } from "./wiring";

function useController(
  guilds: Guild[],
  fail: (error: unknown) => void,
  register: (invalidate: (() => void) | null) => void,
) {
  const [exportMode, setExportMode] = useState(false);
  const [, update] = useState(0);
  const currentGuilds = useRef(guilds);
  currentGuilds.current = guilds;
  const sink = useRef<(() => Promise<ArchiveSink>) | null>(null);
  const handleRef = useRef<{
    createWritable: () => Promise<ArchiveSink>;
    getFile: () => Promise<File>;
  } | null>(null);
  const generation = useRef(0);
  const picking = useRef(false);
  const [exporter] = useState(() =>
    createExportController({
      guilds: () => currentGuilds.current,
      readManifest: async (signal) => {
        if (!handleRef.current) return { status: "unverified" };
        try {
          return await readManifest(await handleRef.current.getFile(), signal);
        } catch {
          return { status: signal.aborted ? "interrupted" : "unverified" };
        }
      },
      onChange: () => update((value) => value + 1),
      onUnauthorized: () => fail(new ApiError(401)),
      open: () => {
        if (!sink.current) throw new Error("保存先がありません");
        return sink.current();
      },
    }),
  );
  useEffect(() => {
    const invalidate = () => {
      generation.current++;
      handleRef.current = null;
      sink.current = null;
      picking.current = false;
      exporter.invalidateSession();
    };
    register(invalidate);
    return () => {
      register(null);
      invalidate();
    };
  }, [exporter, register]);
  async function startExport() {
    if (picking.current || exporter.snapshot().pending) return;
    const picker = (
      window as unknown as {
        showSaveFilePicker?: (
          options: unknown,
        ) => Promise<{ createWritable: () => Promise<ArchiveSink>; getFile: () => Promise<File> }>;
      }
    ).showSaveFilePicker;
    if (!picker) {
      fail(new Error("このブラウザーでは保存先を選べません"));
      return;
    }
    if (!exporter.beginPicking()) return;
    const current = generation.current;
    picking.current = true;
    try {
      const handle = await picker.call(window, {
        suggestedName: "archive.zip",
        types: [{ description: "ZIP", accept: { "application/zip": [".zip"] } }],
      });
      if (current !== generation.current) return;
      handleRef.current = handle;
      sink.current = () => handle.createWritable();
      await exporter.start();
    } catch (error) {
      if (current !== generation.current) return;
      if (!(error instanceof DOMException && error.name === "AbortError")) fail(error);
    } finally {
      if (current === generation.current) {
        picking.current = false;
        exporter.cancelPicking();
      }
    }
  }
  return { exportMode, setExportMode, exporter, startExport };
}
const Context = createContext<ReturnType<typeof useController> | null>(null);
export function ExportProvider({
  guilds,
  fail,
  children,
  register,
}: {
  guilds: Guild[];
  fail: (error: unknown) => void;
  children: ReactNode;
  register: (invalidate: (() => void) | null) => void;
}) {
  const value = useController(guilds, fail, register);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useExport() {
  const value = useContext(Context);
  if (!value) throw new Error("ExportProvider is missing");
  return value;
}
