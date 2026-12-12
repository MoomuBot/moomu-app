import { useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent as ReactKey, type ReactElement, type ReactNode } from 'react';
import { navigate, useSearch } from './router';
import { Select } from './dropdown';

const phone = matchMedia('(max-width: 520px)');
export function useCompactControls() {
  return useSyncExternalStore(watchPhone, () => phone.matches);
}

function watchPhone(update: () => void) {
  phone.addEventListener('change', update);
  return () => phone.removeEventListener('change', update);
}

/** Long sections use a picker on phones. Short lists stay visible. */
export function Tabs<T extends string>({ label, tabs, value, onChange }: {
  label: string; tabs: readonly { id: T; label: ReactNode; count?: number }[]; value: T; onChange(v: T): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const compact = useCompactControls();
  const picker = compact && tabs.length >= 4;
  const previous = useRef<HTMLButtonElement | null>(null);
  // Adapt the sliding tabs pattern from transitions.dev. The rule lives on the
  // selected tab, so it stays aligned through font loads and count changes.
  useLayoutEffect(() => {
    const current = list.current?.querySelector<HTMLButtonElement>('[aria-selected=true]') ?? null;
    const from = previous.current;
    previous.current = current;
    const rule = current?.querySelector<HTMLElement>('.tab-indicator');
    if (!from?.isConnected || !current || !rule || !current.offsetWidth || from.offsetTop !== current.offsetTop
      || document.documentElement.dataset.motion === 'reduce') return;
    const x = from.offsetLeft - current.offsetLeft;
    const scale = from.offsetWidth / current.offsetWidth;
    const move = rule.animate([
      { transform: `translateX(${x}px) scaleX(${scale})` },
      { transform: 'none' },
    ], { duration: 210, easing: 'cubic-bezier(.22,1,.36,1)' });
    return () => move.cancel();
  }, [value, picker]);
  if (picker) {
    return <Select<T> label={label} className="view-picker" value={value} onChange={onChange}
      options={tabs.map(t => ({ value: t.id, text: String(t.label),
        label: t.count ? <>{t.label} ({t.count})</> : t.label }))} />;
  }
  const key = (e: ReactKey<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === value);
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const t = tabs[(to + tabs.length) % tabs.length];
    onChange(t.id);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-tab="${t.id}"]`)?.focus());
  };
  return (
    <div className="tabs-line" role="tablist" aria-label={label} ref={list} onKeyDown={key}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" data-tab={t.id} aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1}
          onClick={() => t.id !== value && onChange(t.id)}>
          {t.id === value && <span aria-hidden="true" className="tab-indicator" />}
          {t.label}{t.count ? <span className="tab-count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

type PanelProps = { id: string; label: string; children: ReactNode };

export function TaskPanel({ children }: PanelProps) {
  return <>{children}</>;
}

/** Preserve drafts and pending saves when switching tasks or using Back. */
export function TaskViews({ label, children }: { label: string; children: ReactElement<PanelProps>[] }) {
  useSearch();
  const requested = new URLSearchParams(location.search).get('tab');
  const tabs = children.map(({ props: { id, label } }) => ({ id, label }));
  const active = tabs.find(t => t.id === requested) ?? tabs[0];
  function open(id: string) {
    const url = new URL(location.href);
    if (id === tabs[0].id) url.searchParams.delete('tab');
    else url.searchParams.set('tab', id);
    navigate(url.pathname + url.search);
  }
  return (
    <div className="stack task-views">
      <Tabs label={label} tabs={tabs} value={active.id} onChange={open} />
      {children.map(panel => (
        <div key={panel.props.id} role="tabpanel" aria-label={panel.props.label}
          className="stack task-pane" hidden={panel.props.id !== active.id}>
          {panel}
        </div>
      ))}
    </div>
  );
}
