import { useEffect, useState, type ComponentType } from 'react';

const SLOW_LOAD_MS = 120;

/** Show a requested view as soon as its module resolves, without waiting for a Suspense reveal. */
export function createEntry<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let ready: ComponentType<Props> | undefined;
  async function resolve() {
    ready ??= await load();
    return ready;
  }
  function useEntry() {
    const [Component, setComponent] = useState(() => ready);
    const [slow, setSlow] = useState(false);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Component) return;
      let active = true;
      const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
      void resolve().then(view => {
        if (active) setComponent(() => view);
      }, () => {
        if (active) setFailed(true);
      });
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }, [Component]);
    return { Component, slow, failed };
  }
  // Only an open view reports a load failure. A speculative load should not interrupt its parent list.
  return { useEntry, preload: () => { if (!ready) void resolve().catch(() => undefined); } };
}

export function panelEntry<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  const { useEntry, preload } = createEntry(load);
  function Panel(props: Props) {
    const { Component, slow, failed } = useEntry();
    if (Component) return <Component {...props}/>;
    if (failed) return <p className="details-error" role="alert">无法载入面板。请保存当前草稿，刷新页面后重试。</p>;
    return slow ? <p className="details-caption" role="status">正在载入面板…</p> : null;
  }
  return { Panel, preload };
}
