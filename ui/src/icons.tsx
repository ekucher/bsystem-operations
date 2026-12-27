import type { ComponentType, ReactNode, SVGProps } from 'react';

// Мінімалістичний inline SVG-набір (без зовнішніх залежностей/CDN) — той
// самий візуальний стиль (stroke=currentColor, 24x24, заокруглені кінці),
// що узгоджений у макеті редизайну. Декоративні — не несуть власного
// accessible name, тому aria-hidden завжди true.
function Icon({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="icon"
      {...props}
    >
      {children}
    </svg>
  );
}

export function IconSuccess(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.5 2.5L16 9" />
    </Icon>
  );
}

export function IconWarning(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <path d="M12 3 2 21h20L12 3z" />
      <line x1="12" y1="10" x2="12" y2="14" />
      <circle cx="12" cy="17" r="0.6" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function IconCritical(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </Icon>
  );
}

export function IconSkipped(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <line x1="8" y1="12" x2="16" y2="12" />
    </Icon>
  );
}

export function IconPending(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" strokeDasharray="2.5 3" />
    </Icon>
  );
}

export function IconSun(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4 12H2M22 12h-2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19" />
    </Icon>
  );
}

export function IconMoon(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <path d="M20 12.5A8 8 0 1 1 11.5 4a6.5 6.5 0 0 0 8.5 8.5z" />
    </Icon>
  );
}

export function IconChevronLeft(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <path d="M15 6l-6 6 6 6" />
    </Icon>
  );
}

export function IconChevronRight(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <path d="M9 6l6 6-6 6" />
    </Icon>
  );
}

export function IconRefresh(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <path d="M21 3v6h-6" />
    </Icon>
  );
}

export function IconRack(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <rect x="4" y="4" width="16" height="4.5" rx="1" />
      <rect x="4" y="10.75" width="16" height="4.5" rx="1" />
      <rect x="4" y="17.5" width="16" height="2.5" rx="1" />
    </Icon>
  );
}

export function IconLock(props: SVGProps<SVGSVGElement>) {
  return (
    <Icon {...props}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </Icon>
  );
}

export type IconTier = 'success' | 'warning' | 'critical' | 'skipped' | 'pending';

const TIER_ICON: Record<IconTier, ComponentType<SVGProps<SVGSVGElement>>> = {
  success: IconSuccess,
  warning: IconWarning,
  critical: IconCritical,
  skipped: IconSkipped,
  pending: IconPending,
};

export function TierIcon({ tier, ...props }: { tier: IconTier } & SVGProps<SVGSVGElement>) {
  const Component = TIER_ICON[tier];
  return <Component {...props} />;
}

// Набір дашборду 1.1: один контур (сітка 24, currentColor), намальовано тут, без бібліотек і логотипів.
function path(d: string) {
  return function PathIcon(props: SVGProps<SVGSVGElement>) {
    return (
      <Icon {...props}>
        <path d={d} />
      </Icon>
    );
  };
}

export const IconSearch = path('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4');
export const IconPlus = path('M12 5v14M5 12h14');
export const IconMore = path('M5 12h.01M12 12h.01M19 12h.01');
export const IconMenu = path('M4 7h16M4 12h16M4 17h16');
export const IconOverview = path('M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 14h7v6H4z');
export const IconList = path('M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01');
export const IconStatus = path('M5 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM5 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM5 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM11 6h9M11 12h9M11 18h9');
export const IconBell = path('M6 16V10a6 6 0 0 1 12 0v6l2 2H4zM10 21h4');
export const IconMonitor = path('M3 5h18v11H3zM9 20h6M12 16v4');
export const IconUser = path('M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 20c1-4 4-5 8-5s7 1 8 5');
export const IconLogout = path('M14 4H5v16h9M10 12h11M17 8l4 4-4 4');
export const IconArchive = path('M3 4h18v4H3zM5 8v12h14V8M9 12h6');
export const IconCloudUp = path('M7 18H6a4 4 0 0 1-.5-8 6 6 0 0 1 11.6-1.4A4.7 4.7 0 0 1 18 18h-1M12 20v-8M9 15l3-3 3 3');
export const IconWrench = path('M14.5 6.5a4.5 4.5 0 0 0-5.8 5.8L3.5 17.5a2.1 2.1 0 0 0 3 3l5.2-5.2a4.5 4.5 0 0 0 5.8-5.8l-3 3-2.5-.5-.5-2.5z');
export const IconPulse = path('M3 12h4l2.5-6 5 12 2.5-6h4');
export const IconCalendar = path('M4 6h16v14H4zM4 10h16M8 3v5M16 3v5');
export const IconEye = path('M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 9.500a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z');
export const IconDisk = path('M5 4h14l2 10v6H3v-6zM3 14h18M7 17h.01M11 17h.01');
export const IconNoNetwork = path('M3 3l18 18M6.500 4.900A9 9 0 0 1 19.100 17.500M17.500 19.100A9 9 0 0 1 4.900 6.500M3 12h9M16 12h5M9.200 5.200C9.900 3.800 10.900 3 12 3c2.200 0 4 4 4 9M12 21c-2.200 0-4-4-4-9');
export const IconGear = path('M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2');
// Служби: шестерня з «працює» всередині; звичайна шестерня — налаштування.
export const IconService = path('M10.2 4.5L10.5 1.9L13.5 1.9L13.8 4.5L16.0 5.4L18.1 3.8L20.2 5.9L18.6 8.0L19.5 10.2L22.1 10.5L22.1 13.5L19.5 13.8L18.6 16.0L20.2 18.1L18.1 20.2L16.0 18.6L13.8 19.5L13.5 22.1L10.5 22.1L10.2 19.5L8.0 18.6L5.9 20.2L3.8 18.1L5.4 16.0L4.5 13.8L1.9 13.5L1.9 10.5L4.5 10.2L5.4 8.0L3.8 5.9L5.9 3.8L8.0 5.4zM10 8.800v6.400l5-3.200z');
// Папка на мережевому кабелі, як мережевий диск у Windows.
export const IconNetFolder = path('M4 2.500h5.500l2 2.500H20v9H4zM12 14v4M2.500 20H10M14 20h7.500M12 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4z');
export const IconChip = path('M7 7h10v10H7zM10 2v5M14 2v5M10 17v5M14 17v5M2 10h5M2 14h5M17 10h5M17 14h5');
export const IconWindow = path('M3 4h18v16H3zM3 9h18M6 6.500h.01M9 6.500h.01');
export const IconNetwork = path('M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4');
export const IconServer = path('M4 4h16v7H4zM4 13h16v7H4zM8 7.500h.01M8 16.500h.01');
export const IconClock = path('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2');
export const IconCopy = path('M9 9h11v11H9zM5 15H4V4h11v1');
export const IconEdit = path('M4 20h4L19 9l-4-4L4 16zM13 7l4 4');
export const IconLink = path('M4 12h16M14 6l6 6-6 6');
// Стовпці екрана «Стан серверів».
export const IconFiles = path('M8 3h7l5 5v9H8zM15 3v5h5M8 7H4v14h12v-4');
export const IconBaseRepair = path('M4 6c0-1.700 3.100-3 7-3s7 1.300 7 3-3.100 3-7 3-7-1.300-7-3zM4 6v11c0 1.500 2.300 2.700 5.500 3M4 11.500c0 1.600 2.900 2.900 6.500 3M18 6v3.500M20 12a2.700 2.700 0 0 0-3.500 3.500l-3.100 3.100a1.250 1.250 0 0 0 1.800 1.800l3.100-3.100a2.700 2.700 0 0 0 3.500-3.500l-1.800 1.800-1.500-.3-.3-1.500z');
export const IconMdFile = path('M2 5h20v14H2zM5.500 15V9l2.500 3.500L10.500 9v6M14 9v6h1.500a3 3 0 0 0 0-6z');
export const IconNumber = path('M3 4h18v16H3zM8 9v6M12 9v6h1.500a3 3 0 0 0 0-6z');
export const IconLog = path('M6 3h8l5 5v13H6zM14 3v5h5M9 12h7M9 15h7M9 18h4');
export const IconGlobe = path('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c-2.200 0-4 4-4 9s1.800 9 4 9 4-4 4-9-1.800-9-4-9z');
export const IconTag = path('M3 11V4h7l11 11-6 6zM7.5 7.5h.01');

// Іконки стовпців стану серверів. Стовпець, якого тут немає, лишається текстом.
export const COLUMN_ICON: Partial<Record<string, ComponentType<SVGProps<SVGSVGElement>>>> = {
  backup: IconArchive, sftp: IconCloudUp, smb: IconNetFolder, baza: IconFiles, services: IconService, disk: IconDisk,
  repair: IconBaseRepair, fileSize: IconMdFile, ids: IconNumber, logs: IconLog, connection: IconGlobe,
};
