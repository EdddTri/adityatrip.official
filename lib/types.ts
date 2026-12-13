export type Interest = "food" | "music" | "walks" | "art" | "books" | "nature";
export type Input = {
  city: string;
  budget: number;
  available_time: string;
  mood: string;
  interests: string[];
  constraints: string[];
  start_time?: string;
  widerFoodSearch?: boolean;
};
export type Preferences = Input & {
  primaryIntent: string;
  requiredInterests: string[];
  liveMusic: boolean;
  minutes: number;
  startMinutes: number;
  lowEnergy: boolean;
  pace: "gentle" | "active" | "flexible";
  quiet: boolean;
  vegetarian: boolean;
  vegan: boolean;
  indoors: boolean;
  noWalking: boolean;
  unsupportedConstraints: string[];
};
export type Place = {
  id: string;
  name: string;
  city: string;
  area: string;
  kind: "activity" | "food";
  interests: Interest[];
  description: string;
  duration: number;
  cost: number;
  energy: "low" | "medium";
  crowd: "low" | "medium" | "high";
  indoor: boolean;
  vegetarian: boolean;
  vegan: boolean;
  walking: boolean;
  open: number;
  close: number;
  lastEntry?: number;
  lat: number;
  lng: number;
  source?: string;
  mapQuery?: string;
  wikiUrl?: string;
  dataKind: "sourced" | "illustrative" | "at-home" | "osm" | "wiki";
};
export type Proposal = {
  title: string;
  summary: string;
  stops: { id: string; why: string }[];
};
export type Stop = Place & {
  why: string;
  start: number;
  end: number;
  travelMinutes: number;
  travelCost: number;
};
export type Trace = {
  tool: string;
  label: string;
  status: "running" | "done" | "warning";
  detail: string;
  elapsedMs: number;
};
export type Clarification = {
  reason: string;
  question: string;
  action?: {
    label: string;
    change: Partial<
      Pick<
        Input,
        "budget" | "start_time" | "available_time" | "widerFoodSearch"
      >
    >;
  };
  edit:
    | "city"
    | "budget"
    | "mood"
    | "start-time"
    | "available-time"
    | "constraints"
    | "interests";
};
export type Plan = {
  clarification?: Clarification;
  retrieval?: {
    source: "live" | "cached" | "guide";
    count: number;
    osm: number;
    wikimedia: number;
    semantic: boolean;
    routes: number;
  };
  title: string;
  summary: string;
  mode: "ai" | "basic";
  fallback: boolean;
  preferences: Preferences;
  stops: Stop[];
  cost: {
    activities: number;
    food: number;
    travel: number;
    contingency: number;
    total: number;
    remaining: number;
  };
  duration: number;
  bufferMinutes: number;
  spareMinutes: number;
  warnings: string[];
  tradeoffs: string[];
  checks: { label: string; detail: string }[];
};
export type StreamEvent =
  | { type: "trace"; data: Trace }
  | { type: "result"; data: Plan }
  | { type: "error"; message: string };
