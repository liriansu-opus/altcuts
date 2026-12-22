import type { R } from "./rational.ts";

export type Meta = Record<string, unknown>;
export type Switches = Record<string, string>;
export type NodeKind = "sequence" | "stack" | "switch" | "media" | "card" | "code" | "3d" | "gen" | "op";

export interface Film {
  id: string;
  rootId: string;
  width: number;
  height: number;
  fps: R;
  sampleRate: number;
  channels: number;
  colorSpace: string;
  meta: Meta;
}
export interface Asset {
  id: string;
  kind: string;
  uri: string | null;
  blob: string | null;
  sha256: string | null;
  engine: string | null;
  duration: R | null;
  meta: Meta;
}
export interface CutEvent {
  id: string;
  asset: string;
  kind: string;
  label: string;
  in: R;
  out: R;
  meta: Meta;
}
export interface CutNode {
  id: string;
  parent: string | null;
  overlay: string | null;
  ord: number;
  kind: NodeKind;
  layer: number;
  optionKey: string | null;
  active: string | null;
  asset: string | null;
  in: R | null;
  out: R | null;
  duration: R | null;
  rate: R;
  op: string | null;
  params: Meta;
  meta: Meta;
}
export interface Overlay {
  id: string;
  layer: number;
  startRef: string;
  startEvent: string | null;
  startEdge: "start" | "end";
  startOffset: R;
  startFallback: R | null;
  duration: R | null;
  endRef: string | null;
  endEvent: string | null;
  endEdge: "start" | "end" | null;
  endOffset: R;
  meta: Meta;
}
export interface Revision {
  id: string;
  parent: string | null;
  createdAt: string;
  author: string;
  message: string;
  meta: Meta;
}
/** Everything in a .cut file except blob bytes and snapshots, as plain objects. */
export interface Graph {
  film: Film;
  assets: Map<string, Asset>;
  events: Map<string, CutEvent>;
  nodes: Map<string, CutNode>;
  children: Map<string, CutNode[]>;
  overlayRoots: Map<string, CutNode[]>;
  overlays: Overlay[];
  locks: { node: string; uri: string | null }[];
  revisions: Revision[];
}

export interface Source {
  asset: string;
  in: number;
  rate: number;
}
export interface Segment {
  id: string;
  start: number;
  end: number;
  startR: R;
  durationR: R;
  /** The top-level switch this segment came from, and the option that was live. */
  slot: string | null;
  option: string | null;
  picture: Source | null;
  sound: Source | null;
  leaves: CutNode[];
}
export interface PlanOverlay {
  id: string;
  layer: number;
  start: number;
  end: number;
  startR: R;
  durationR: R;
  resolvedBy: "event" | "edge" | "fallback" | "stack";
  event: string | null;
  leaves: CutNode[];
  meta: Meta;
}
export interface PlanSwitch {
  id: string;
  option: string;
  options: string[];
  start: number;
  end: number;
}
export interface Word {
  event: string;
  text: string;
  start: number;
  end: number;
  line: string;
  asset: string;
  source: number;
}
export interface Line {
  id: string;
  text: string;
  start: number;
  end: number;
  asset: string;
  slot: string | null;
  words: Word[];
}
export interface Plan {
  duration: number;
  durationR: R;
  fps: R;
  segments: Segment[];
  overlays: PlanOverlay[];
  switches: PlanSwitch[];
  lines: Line[];
  warnings: string[];
}

export type Verdict = "FIRE" | "KEEP" | "KILL";
export interface Slot {
  switch: string;
  label: string;
  /** Trunk slots share their words across options, so only the picture changes. */
  trunk?: boolean;
}
export type CutOrigin = "original" | "assembled" | "local-composer" | "ai" | "upload";
export interface NamedCut {
  id: string;
  name: string;
  switches: Switches;
  origin: CutOrigin;
  bet?: string;
  note?: string;
  render?: string;
  created_at?: string;
}
export interface Comment {
  id: string;
  text: string;
  author: string;
  createdAt: string;
  at: number | null;
  switches: Switches;
  resolved: boolean;
  x: number;
  y: number;
  event: string | null;
  line: string | null;
  quote: string | null;
  cut: string | null;
}
