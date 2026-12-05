import type { CSSProperties, ReactElement } from 'react'

export type IconProps = {
  size?: number
  strokeWidth?: number
  className?: string
  style?: CSSProperties
}

export type LucideIcon = (props: IconProps) => ReactElement

function Icon({ size = 16, strokeWidth = 1.5, className, style, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const Activity = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 12h4l3-8 4 16 3-8h4" />
  </Icon>
)

export const AlertTriangle = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 4 2.8 20h18.4L12 4Z" />
    <path d="M12 10v4M12 17.2v.1" />
  </Icon>
)

export const Anchor = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="5" r="2.2" />
    <path d="M12 7.2V21M4 13a8 8 0 0 0 16 0M4 13H2m20 0h-2M9 11h6" />
  </Icon>
)

export const AudioLines = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 9v6M8 5v14M12 8v8M16 4v16M20 10v4" />
  </Icon>
)

export const AudioWaveform = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 12h2l2-5 3 10 3-14 3 12 2-3h3" />
  </Icon>
)

export const BookOpen = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 6c-1.6-1.3-3.8-2-8-2v14c4.2 0 6.4.7 8 2 1.6-1.3 3.8-2 8-2V4c-4.2 0-6.4.7-8 2Z" />
    <path d="M12 6v14" />
  </Icon>
)

export const Cable = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7 3v5a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V3" />
    <path d="M7 3H5v5a4 4 0 0 0 4 4h6a4 4 0 0 0 4-4V3h-2" />
    <path d="M12 12v4" />
    <rect x="9" y="16" width="6" height="5" rx="1.5" />
  </Icon>
)

export const Camera = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" />
    <circle cx="12" cy="13" r="3.2" />
  </Icon>
)

export const Check = (p: IconProps) => (
  <Icon {...p}>
    <path d="m5 12.5 4.5 4.5L19 7" />
  </Icon>
)

export const ChevronDown = (p: IconProps) => (
  <Icon {...p}>
    <path d="m6 9.5 6 6 6-6" />
  </Icon>
)

export const Command = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 9h6v6H9z" />
    <path d="M9 9H6.5a2.5 2.5 0 1 1 2.5-2.5V9Zm6 0h2.5A2.5 2.5 0 1 0 15 6.5V9Zm0 6h2.5a2.5 2.5 0 1 1-2.5 2.5V15Zm-6 0H6.5A2.5 2.5 0 1 0 9 17.5V15Z" />
  </Icon>
)

export const Cpu = (p: IconProps) => (
  <Icon {...p}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
    <rect x="10" y="10" width="4" height="4" />
    <path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3" />
  </Icon>
)

export const Disc3 = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="2.5" />
    <path d="M12 3v2.5M18.4 5.6l-1.8 1.8M21 12h-2.5" />
  </Icon>
)

export const Download = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5" />
    <path d="M4 19.5h16" />
  </Icon>
)

export const Flame = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 21c3.9 0 6-2.6 6-6 0-3-2-5.5-3.5-7C13 6.5 13 4 13 3c-3 2-4.5 4.5-4.5 7 0 1-.5 2-1.5 2s-1-1-1-1.5C5 12 6 21 12 21Z" />
  </Icon>
)

export const FolderOpen = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    <path d="M3 12h18" />
  </Icon>
)

export const Gamepad2 = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="7" width="18" height="11" rx="5.5" />
    <path d="M7.5 11v3M6 12.5h3M15.5 12h.1M18 14h.1" />
  </Icon>
)

export const Gauge = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 18a8 8 0 1 1 14 0" />
    <path d="M12 14l3.5-4.5" />
    <circle cx="12" cy="14.5" r="1.2" />
  </Icon>
)

export const Globe = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3Z" />
  </Icon>
)

export const HardDrive = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="5" width="18" height="6" rx="1.5" />
    <rect x="3" y="13" width="18" height="6" rx="1.5" />
    <path d="M7 8h.1M7 16h.1" />
  </Icon>
)

export const Info = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 7.8v.1" />
  </Icon>
)

export const Keyboard = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="6" width="18" height="12" rx="2" />
    <path d="M7 10h.1M11 10h.1M15 10h.1M17 10h.1M7 14h10" />
  </Icon>
)

export const Languages = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 6h9M8.5 4v2M11 6c-.8 3.2-3 6.2-6 8M6.5 9.5c1.4 2.4 3.4 4.2 6 5.5" />
    <path d="m13 20 3.7-9 3.7 9M14.5 17h4.5" />
  </Icon>
)

export const Layers = (p: IconProps) => (
  <Icon {...p}>
    <path d="m12 3 9 5-9 5-9-5 9-5Z" />
    <path d="m3 13 9 5 9-5" />
  </Icon>
)

export const LayoutGrid = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </Icon>
)

export const Mic = (p: IconProps) => (
  <Icon {...p}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" />
  </Icon>
)

export const Monitor = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="4" width="18" height="13" rx="2" />
    <path d="M9 21h6M12 17v4" />
  </Icon>
)

export const Moon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z" />
  </Icon>
)

export const Music = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="17.5" r="2.8" />
    <circle cx="17" cy="15.5" r="2.8" />
    <path d="M9.8 17.5V6.5l10-2v11" />
  </Icon>
)

export const Music2 = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="17" r="2.8" />
    <path d="M10.8 17V4l8 2v3.5l-8-2" />
  </Icon>
)

export const Palette = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 21a9 9 0 1 1 9-9c0 2-1.5 3-3 3h-2a2.5 2.5 0 0 0-2 4c.5.7 0 2-2 2Z" />
    <path d="M7.5 10.5h.1M11 7h.1M15.5 8.5h.1M7 15h.1" />
  </Icon>
)

export const Play = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7 5.5v13l11-6.5-11-6.5Z" />
  </Icon>
)

export const Plug = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 3v5m6-5v5" />
    <path d="M7 8h10v3a5 5 0 0 1-5 5 5 5 0 0 1-5-5V8Z" />
    <path d="M12 16v5" />
  </Icon>
)

export const Plus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
)

export const Power = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3v8" />
    <path d="M6.3 6.8a8 8 0 1 0 11.4 0" />
  </Icon>
)

export const Radio = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="8" width="18" height="12" rx="2" />
    <path d="M7 4l4 4m6-4-4 4" />
    <circle cx="16.5" cy="14" r="2.5" />
    <path d="M6.5 12h4M6.5 15h4M6.5 18h4" />
  </Icon>
)

export const RefreshCw = (p: IconProps) => (
  <Icon {...p}>
    <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1M21 3.5V9h-5.5" />
  </Icon>
)

export const Rocket = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 20v-9M12 11 6 5m6 6 6-6M4 12l2-2m14 2-2-2M9 20h6" />
  </Icon>
)

export const RotateCcw = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 12a8.5 8.5 0 1 1 2.6 6.1M3 20.5V15h5.5" />
  </Icon>
)

export const RotateCw = (p: IconProps) => (
  <Icon {...p}>
    <path d="M20.5 12a8.5 8.5 0 1 0-2.6 6.1M21 3.5V9h-5.5" />
  </Icon>
)

export const Route = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="6" cy="6" r="2.5" />
    <circle cx="18" cy="18" r="2.5" />
    <path d="M8.5 6H15a3.5 3.5 0 0 1 0 7H9a3.5 3.5 0 0 0 0 7h6.5" />
  </Icon>
)

export const Save = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 3h11l5 5v13H5V3Z" />
    <path d="M8 3v5h8V4M8 13h8v8" />
  </Icon>
)

export const Scissors = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="6" cy="6" r="2.5" />
    <circle cx="6" cy="18" r="2.5" />
    <path d="M8.2 7.8 20 19M20 5 8.2 16.2" />
  </Icon>
)

/** v2 gear: eight teeth on a 24-grid, drawn by hand — the ray variant read as a sun. */
export const Settings = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="3.4" />
    <path d="M19.4 12a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.6 7.6 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.6 7.6 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.06-.4.1-.8.1-1.2Z" />
  </Icon>
)

export const Shield = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3Z" />
  </Icon>
)

export const ShieldCheck = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3Z" />
    <path d="m9 12 2.2 2.2L15.5 10" />
  </Icon>
)

export const Sliders = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 4v6m0 4v6M12 4v10m0 4v2M18 4v2m0 4v10" />
    <path d="M4 10h4M10 14h4M16 6h4" />
  </Icon>
)

export const SlidersHorizontal = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 6h10m4 0h2M4 12h2m4 0h10M4 18h16" />
    <path d="M14 4v4M10 10v4" />
  </Icon>
)

export const Sparkles = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 12h4l3-6 4 12 3-6h4" />
  </Icon>
)

export const Split = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 12h6m0 0c3 0 4-5 7-5h3m-10 5c3 0 4 5 7 5h3" />
  </Icon>
)

export const Square = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5" y="5" width="14" height="14" rx="2" />
  </Icon>
)

export const Sun = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
  </Icon>
)

export const Trash2 = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
  </Icon>
)

export const Upload = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 15V4m0 0 4.5 4.5M12 4 7.5 8.5" />
    <path d="M4 19.5h16" />
  </Icon>
)

export const Volume2 = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 9v6h4l5 4V5L8 9H4Z" />
    <path d="M16.5 9a4.2 4.2 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11" />
  </Icon>
)

export const VolumeX = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 9v6h4l5 4V5L8 9H4Z" />
    <path d="m16.5 9.5 5 5m0-5-5 5" />
  </Icon>
)

export const Wand2 = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 20 16 8" />
    <path d="M14 4v4M12 6h4M19 10.5v3M17.5 12h3M9 4.5v3M7.5 6h3" />
  </Icon>
)

export const Waves = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 8c2-1.8 4-1.8 6 0s4 1.8 6 0 4-1.8 6 0M3 13c2-1.8 4-1.8 6 0s4 1.8 6 0 4-1.8 6 0M3 18c2-1.8 4-1.8 6 0s4 1.8 6 0 4-1.8 6 0" />
  </Icon>
)

export const Wrench = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14.5 6.5a4.5 4.5 0 0 1 5.4-4.4l-3 3 .5 2.5 2.5.5 3-3A4.5 4.5 0 0 1 15 10.5L6.5 19a2.1 2.1 0 0 1-3-3l8.5-8.5a4.5 4.5 0 0 1 2.5-1Z" />
  </Icon>
)

export const X = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
)

export const Zap = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 12h4l3-8 4 16 3-8h4" />
  </Icon>
)
