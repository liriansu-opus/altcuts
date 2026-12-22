const P = {
  play: "M5 3.2v9.6l7.6-4.8z",
  pause: "M4.5 3.5h2.4v9H4.5zM9.1 3.5h2.4v9H9.1z",
  pin: "M8 14s4.2-3.9 4.2-7.2A4.2 4.2 0 0 0 3.8 6.8C3.8 10.1 8 14 8 14Z M8 8.2a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8Z",
  sound: "M2.5 6.2v3.6h2.3L8 12.6V3.4L4.8 6.2zM10.3 5.8a3 3 0 0 1 0 4.4M12.1 4a5.6 5.6 0 0 1 0 8",
  mute: "M2.5 6.2v3.6h2.3L8 12.6V3.4L4.8 6.2zM10.6 6.2l3.4 3.6M14 6.2l-3.4 3.6",
  stage: "M2 3.5h12v9H2z",
  grid: "M1.8 4.5h3.6v7H1.8zM6.2 4.5h3.6v7H6.2zM10.6 4.5h3.6v7h-3.6z",
  up: "M8 11V3M4.8 6 8 2.8 11.2 6M2.8 13.2h10.4",
  down: "M8 2.8v8M4.8 7.8 8 11l3.2-3.2M2.8 13.2h10.4",
  film: "M2 3.5h12v9H2zM5 3.5v9M11 3.5v9M2 6.5h3M2 9.5h3M11 6.5h3M11 9.5h3",
  close: "M4 4l8 8M12 4l-8 8",
  check: "M3.2 8.4 6.4 11.6 12.8 4.8",
  back: "M6.2 4.2 2.8 7.6l3.4 3.4M3 7.6h6.4a3.6 3.6 0 0 1 0 7.2H7",
  chevron: "M4.5 6.5 8 10l3.5-3.5",
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  panel: "M2 3.5h12v9H2zM9.8 3.5v9",
  more: "M3.4 8h0M8 8h0M12.6 8h0",
  gear: "M3 4.6h6M12 4.6h1M3 11.4h1M7 11.4h6M10.5 6.1a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM5.5 12.9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
} as const;

export type IconName = keyof typeof P;
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const solid = name === "play" || name === "pause";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill={solid ? "currentColor" : "none"} stroke={solid ? "none" : "currentColor"} strokeWidth={name === "more" ? 2 : 1.3} strokeLinecap="round" strokeLinejoin="round">
      <path d={P[name]} />
    </svg>
  );
}
