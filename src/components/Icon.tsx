/**
 * The icon set. One family, 1.6 stroke, 24px grid, drawn rather than borrowed
 * from a font or emoji so weight stays consistent next to 13px labels.
 */
import type { ReactElement } from 'react';

export type IconName =
  | 'tab' | 'mic' | 'close' | 'settings' | 'stop' | 'plus' | 'minus'
  | 'pip' | 'history' | 'download' | 'trash' | 'left' | 'right' | 'enter'
  | 'refresh' | 'volume' | 'edit' | 'check' | 'spark' | 'down' | 'lock' | 'unlock'
  | 'phone' | 'speaker' | 'mute' | 'sun' | 'moon';

const PATHS: Record<IconName, ReactElement> = {
  tab: (
    <>
      <rect x="2.75" y="4.75" width="18.5" height="14.5" rx="2.25" />
      <path d="M2.75 9.25h18.5M6.5 7h.01M9 7h.01" />
    </>
  ),
  mic: (
    <>
      <rect x="9.25" y="2.75" width="5.5" height="11.5" rx="2.75" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.25" />
    </>
  ),
  close: <path d="M6.25 6.25l11.5 11.5M17.75 6.25l-11.5 11.5" />,
  settings: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2.25" />
      <circle cx="8" cy="17" r="2.25" />
    </>
  ),
  stop: <rect x="6.25" y="6.25" width="11.5" height="11.5" rx="2" />,
  plus: <path d="M12 5.75v12.5M5.75 12h12.5" />,
  minus: <path d="M5.75 12h12.5" />,
  pip: (
    <>
      <rect x="2.75" y="4.75" width="18.5" height="14.5" rx="2.25" />
      <rect x="12.25" y="11.25" width="6" height="5" rx="1" />
    </>
  ),
  history: (
    <>
      <path d="M4.25 12a7.75 7.75 0 1 0 2.27-5.48" />
      <path d="M4.25 4.25v3.5h3.5M12 8v4.25l2.75 1.75" />
    </>
  ),
  download: <path d="M12 4v10.5M7.5 10 12 14.5 16.5 10M4.75 19.25h14.5" />,
  trash: <path d="M4.75 7h14.5M9.5 7V4.75h5V7M6.5 7l.75 12.25h9.5L17.5 7" />,
  left: <path d="M14.5 6.5 9 12l5.5 5.5" />,
  right: <path d="M9.5 6.5 15 12l-5.5 5.5" />,
  enter: <path d="M19.25 5.5v5.75a2.5 2.5 0 0 1-2.5 2.5H5.5M9.5 9.75l-4 4 4 4" />,
  refresh: (
    <>
      <path d="M19.25 12a7.25 7.25 0 1 1-2.12-5.13" />
      <path d="M19.25 4.75v4.5h-4.5" />
    </>
  ),
  volume: (
    <>
      <path d="M4.75 9.75v4.5h3.5l4.5 3.75V6l-4.5 3.75z" />
      <path d="M16 9.25a4 4 0 0 1 0 5.5M18.5 6.75a7.5 7.5 0 0 1 0 10.5" />
    </>
  ),
  edit: <path d="M4.75 19.25h3.5L18.5 9a2.47 2.47 0 0 0-3.5-3.5L4.75 15.75zM13.5 7l3.5 3.5" />,
  check: <path d="M5.5 12.5 10 17l8.5-9.5" />,
  spark: <path d="M12 3.75c.6 4.4 3.85 7.65 8.25 8.25-4.4.6-7.65 3.85-8.25 8.25-.6-4.4-3.85-7.65-8.25-8.25 4.4-.6 7.65-3.85 8.25-8.25z" />,
  down: <path d="M12 5v13.5M6.5 13 12 18.5 17.5 13" />,
  lock: (
    <>
      <rect x="5.25" y="10.75" width="13.5" height="9.5" rx="2.25" />
      <path d="M8.25 10.75V7.5a3.75 3.75 0 0 1 7.5 0v3.25" />
    </>
  ),
  unlock: (
    <>
      <rect x="5.25" y="10.75" width="13.5" height="9.5" rx="2.25" />
      <path d="M8.25 10.75V7.5a3.75 3.75 0 0 1 7.1-1.65" />
    </>
  ),
  phone: (
    <path d="M6.5 4.25h3.25l1.5 4-2 1.5a11.5 11.5 0 0 0 5 5l1.5-2 4 1.5v3.25a2 2 0 0 1-2.2 2A15.25 15.25 0 0 1 4.5 6.45a2 2 0 0 1 2-2.2z" />
  ),
  speaker: (
    <>
      <path d="M4.75 9.75v4.5h3.5l4.5 3.75V6l-4.5 3.75z" />
      <path d="M16 9.25a4 4 0 0 1 0 5.5M18.5 6.75a7.5 7.5 0 0 1 0 10.5" />
    </>
  ),
  mute: (
    <>
      <rect x="9.25" y="2.75" width="5.5" height="11.5" rx="2.75" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.25M4.5 4.5l15 15" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3.25v2M12 18.75v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M3.25 12h2M18.75 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </>
  ),
  moon: <path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z" />,
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
