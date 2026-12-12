import type { ReactElement, ReactNode } from 'react';
import { navigate, useSearch } from './router';
import { Tabs } from './ui';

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
