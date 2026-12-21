import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { CrossfadeText } from "./CrossfadeText";

const Notify = createContext<(text: string) => void>(() => {});
export function useToast() {
  return useContext(Notify);
}

export function ToastRegion({ children, location }: { children: ReactNode; location: string }) {
  const [notice, setNotice] = useState<{ text: string; location: string }>();
  const [leaving, setLeaving] = useState(false);
  const notify = useCallback(
    (text: string) => {
      setLeaving(false);
      setNotice({ text, location });
    },
    [location],
  );
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setLeaving(true), 3200);
    const end = window.setTimeout(() => setNotice(undefined), 3390);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(end);
    };
  }, [notice]);
  useEffect(() => {
    setNotice((current) => (current?.location === location ? current : undefined));
  }, [location]);
  return (
    <Notify.Provider value={notify}>
      {children}
      <div role="status" className="toast" data-leaving={leaving} aria-atomic="true">
        {notice?.location === location && <CrossfadeText>{notice.text}</CrossfadeText>}
      </div>
    </Notify.Provider>
  );
}
