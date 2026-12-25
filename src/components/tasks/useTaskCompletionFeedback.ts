import { useEffect, useRef, useState } from "react";

const feedbackDuration = 950;

interface Feedback<T> {
  item: T;
  index: number;
  scope: unknown;
  timer?: ReturnType<typeof setTimeout>;
}

export function useTaskCompletionFeedback<T>(
  items: T[],
  getId: (item: T) => string,
  scope: unknown,
) {
  const inFlight = useRef(new Map<string, Feedback<T>>());
  const [feedback, setFeedback] = useState<ReadonlyMap<string, Feedback<T>>>(new Map());

  useEffect(() => {
    const pending = inFlight.current;
    return () => {
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
    };
  }, []);

  const active = [...feedback.values()].filter((entry) => entry.scope === scope);
  const rows = active.length ? [...items] : items;
  for (const entry of active) {
    const index = rows.findIndex((item) => getId(item) === getId(entry.item));
    if (index !== -1) rows.splice(index, 1);
    rows.splice(entry.index, 0, entry.item);
  }

  async function complete(item: T, save: () => Promise<unknown>) {
    const id = getId(item);
    const pending = inFlight.current;
    if (pending.has(id)) return;
    const entry: Feedback<T> = {
      item,
      index: Math.max(0, rows.findIndex((row) => getId(row) === id)),
      scope,
    };
    pending.set(id, entry);
    setFeedback(new Map(pending));
    const finish = () => {
      if (pending.get(id) !== entry) return;
      clearTimeout(entry.timer);
      pending.delete(id);
      setFeedback(new Map(pending));
    };

    const start = performance.now();
    try {
      const saved = await save();
      if (pending.get(id) !== entry) return;
      if (saved) {
        const remaining = feedbackDuration - (performance.now() - start);
        if (remaining > 0) {
          entry.timer = setTimeout(finish, remaining);
          return;
        }
      }
    } catch {
      // The store reports the save error. Restore the checkbox here.
    }
    finish();
  }

  return {
    rows,
    complete,
    isCompleting: (item: T) => {
      const entry = feedback.get(getId(item));
      return entry !== undefined && entry.scope === scope;
    },
  };
}
