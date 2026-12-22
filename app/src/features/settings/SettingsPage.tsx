import type { ReactNode } from 'react';
import { AppBar } from '../../ui/components';

type HeaderProps = {
  title: string; back?: string; sub?: ReactNode; action?: ReactNode;
  /** Older callers supply a parent label. Navigation uses the originating route and back fallback. */
  parent?: string;
};

export function SettingsHeader({ title, back = '/mine', sub, action }: HeaderProps) {
  return <AppBar className="settings-back" title={<h1 className="settings-title">{title}</h1>}
    back={back} returnToOrigin sub={sub} action={action} />;
}

export function SettingsPage({ className = '', children, ...header }: HeaderProps & {
  className?: string; children: ReactNode;
}) {
  return <>
    <SettingsHeader {...header} />
    <div className={'page no-nav settings-detail ' + className}>{children}</div>
  </>;
}
