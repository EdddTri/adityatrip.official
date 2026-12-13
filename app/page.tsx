"use client";

import { useEffect, useRef, useState } from "react";
import {
  Sun,
  MapPin,
  Clock3,
  Wallet,
  Sparkles,
  Leaf,
  Music2,
  Coffee,
  BookOpen,
  Palette,
  Footprints,
  Check,
  ChevronDown,
  LoaderCircle,
  CircleHelp,
  ExternalLink,
  Copy,
  RotateCcw,
  AlertCircle,
  CheckCheck,
  SlidersHorizontal,
  Heart,
  X,
} from "lucide-react";
import type { Input, Plan, StreamEvent, Trace } from "../lib/types";

declare const __PLANNER_API_ORIGIN__: string;
const apiOrigin =
  typeof __PLANNER_API_ORIGIN__ === "string" ? __PLANNER_API_ORIGIN__ : "";

const initial: Input = {
  city: "Bangalore",
  budget: 2000,
  available_time: "4 hours",
  mood: "Tired, but I want to do something fun",
  interests: ["food", "music", "walks"],
  constraints: ["vegetarian", "avoid crowded places"],
  start_time: "11:00",
};
const interestChoices = [
  { id: "food", label: "Food", icon: Coffee },
  { id: "music", label: "Music", icon: Music2 },
  { id: "walks", label: "Walks", icon: Footprints },
  { id: "art", label: "Art", icon: Palette },
  { id: "books", label: "Books", icon: BookOpen },
  { id: "nature", label: "Nature", icon: Leaf },
];
const constraintChoices = [
  "vegetarian",
  "avoid crowded places",
  "indoors only",
  "no long walks",
  "vegan",
];
const constraintLabels: Record<string, string> = {
  vegetarian: "Vegetarian",
  "avoid crowded places": "Fewer crowds",
  "indoors only": "Indoors only",
  "no long walks": "Less walking",
  vegan: "Vegan",
};
const money = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(n);
const duration = (n: number) =>
  `${Math.floor(n / 60) ? `${Math.floor(n / 60)}h ` : ""}${n % 60 ? `${n % 60}m` : ""}`.trim() ||
  "0m";
const time = (n: number) =>
  `${Math.floor(n / 60) % 12 || 12}:${String(n % 60).padStart(2, "0")} ${n >= 720 ? "pm" : "am"}`;

export default function Home() {
  const [input, setInput] = useState<
    Omit<Input, "budget"> & { budget: number | "" }
  >(initial);
  const [extra, setExtra] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [trace, setTrace] = useState<Trace[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [about, setAbout] = useState(false);
  const [askPace, setAskPace] = useState(false);
  const [showHome, setShowHome] = useState(false);
  const [retryable, setRetryable] = useState(false);
  const question = plan?.clarification && !showHome ? plan.clarification : null;
  const [copied, setCopied] = useState(false);
  const [formChanged, setFormChanged] = useState(false);
  const resultRef = useRef<HTMLElement>(null);
  const aboutClose = useRef<HTMLButtonElement>(null);
  const aboutTrigger = useRef<HTMLButtonElement>(null);
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    fetch(apiOrigin + "/api/health")
      .then((r) => r.json() as Promise<{ aiConfigured: boolean }>)
      .then((data) => setAiReady(data.aiConfigured))
      .catch(() => setAiReady(false));
    return () => activeRequest.current?.abort();
  }, []);
  useEffect(() => {
    if (!about) return;
    aboutClose.current?.focus();
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAbout(false);
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.body.style.overflow = old;
      document.removeEventListener("keydown", escape);
      aboutTrigger.current?.focus();
    };
  }, [about]);
  function update<K extends keyof Input>(key: K, value: Input[K]) {
    setAskPace(false);
    setInput((p) => ({ ...p, widerFoodSearch: false, [key]: value }));
    setError("");
    setFormChanged(Boolean(plan));
  }
  function toggle(key: "interests" | "constraints", value: string) {
    update(
      key,
      input[key].includes(value)
        ? input[key].filter((x) => x !== value)
        : [...input[key], value],
    );
  }
  function preset(kind: "slow" | "art" | "budget") {
    setInput(
      kind === "slow"
        ? initial
        : kind === "art"
          ? {
              ...initial,
              city: "Mumbai",
              mood: "Curious and ready for a little inspiration",
              interests: ["art", "food", "walks"],
              constraints: ["vegetarian"],
              start_time: "11:00",
            }
          : {
              ...initial,
              budget: 0,
              available_time: "1 hour",
              mood: "Low energy; a little fresh air would be nice",
              interests: ["walks", "nature"],
              constraints: [],
              start_time: "09:00",
            },
    );
    setExtra("");
    setFormChanged(Boolean(plan));
    setError("");
  }
  async function generate(event: React.FormEvent) {
    event.preventDefault();
    await requestPlan(input);
  }
  async function requestPlan(current: typeof input) {
    if (busy) return;
    setRetryable(false);
    if (current.budget === "") {
      document.getElementById("budget")?.focus();
      return;
    }
    resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (!current.interests.length) {
      setError("What sounds enjoyable? Pick at least one interest.");
      return;
    }
    if (
      /^(?:anything|whatever|not sure|unsure|i (?:don['’]?t know|am not sure)|i['’]?m not sure|idk|no idea|no preference|surprise me|something fun)[.!?…\s]*$/i.test(
        current.mood.trim(),
      )
    ) {
      setPlan(null);
      setTrace([]);
      setError("");
      setAskPace(true);
      return;
    }
    setAskPace(false);
    setShowHome(false);
    setBusy(true);
    setError("");
    setPlan(null);
    setTrace([]);
    setTraceOpen(true);
    setFormChanged(false);
    setCopied(false);
    const controller = new AbortController();
    activeRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 55000);
    let received = false;
    try {
      const response = await fetch(apiOrigin + "/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...current,
          constraints: [
            ...current.constraints,
            ...extra
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          ],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = (await response.json()) as { error?: string };
        setRetryable(response.status >= 500 || response.status === 429);
        throw new Error(
          body.error || "Something went wrong. Please try again.",
        );
      }
      if (!response.body)
        throw new Error("The response could not be read. Please retry.");
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      let pending = "";
      const consume = (line: string) => {
        if (!line.trim()) return;
        const event = JSON.parse(line) as StreamEvent;
        if (event.type === "trace")
          setTrace((rows) => {
            const index = rows.findIndex(
              (row) => row.tool === event.data.tool && row.status === "running",
            );
            if (index < 0) return [...rows, event.data];
            return rows.map((row, i) => (i === index ? event.data : row));
          });
        else if (event.type === "result") {
          setPlan(event.data);
          received = true;
          setTraceOpen(false);
        } else if (event.type === "error") throw new Error(event.message);
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() || "";
        lines.forEach(consume);
      }
      pending += decoder.decode();
      if (pending.trim()) consume(pending);
      if (!received)
        throw new Error(
          "The connection ended before your plan was ready. Please retry.",
        );
    } catch (err) {
      const network = err instanceof TypeError || !navigator.onLine;
      if (network || controller.signal.aborted) setRetryable(true);
      setError(
        network
          ? "We lost the connection. Check your internet and try again. Your preferences are saved on this page."
          : err instanceof Error && err.name === "AbortError"
            ? "This took longer than expected. Please try again."
            : err instanceof Error
              ? err.message
              : "We could not finish your plan. Please retry.",
      );
    } finally {
      clearTimeout(timeout);
      setBusy(false);
      activeRequest.current = null;
    }
  }
  function editField(field: string) {
    const el =
      field === "constraints"
        ? document.querySelector<HTMLElement>(".extra-input")
        : field === "interests"
          ? document.querySelector<HTMLElement>(".interests button")
          : document.getElementById(field);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  function acceptChange() {
    if (!question?.action || formChanged || busy) return;
    const next = { ...input, ...question.action.change };
    setInput(next);
    void requestPlan(next);
  }
  async function copyPlan() {
    if (!plan) return;
    const text = [
      plan.title,
      `${plan.preferences.city} · ${money(plan.cost.total)} estimated · ${duration(plan.duration)}`,
      ...plan.stops.map(
        (s) =>
          `${time(s.start)}–${time(s.end)} | ${s.name} | ${money(s.cost)}\n${s.why}`,
      ),
      `Travel: ${money(plan.cost.travel)}. Contingency: ${money(plan.cost.contingency)}.`,
      ...plan.warnings,
    ].join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError(
        "Clipboard access is unavailable. You can select and copy the itinerary text.",
      );
    }
  }

  return (
    <>
      <header className="site-header">
        <a href="./" className="brand" aria-label="Saturday Sorted home">
          <span className="brand-mark">
            <Sun size={24} />
          </span>
          <span>
            saturday<span className="brand-comma">,</span> sorted
            <span className="brand-period">.</span>
          </span>
        </a>
        <button
          className="text-button about-trigger"
          ref={aboutTrigger}
          onClick={() => setAbout(true)}
        >
          <CircleHelp size={17} /> How it works
        </button>
      </header>
      <main className="main-shell">
        <section className="hero">
          <div>
            <div className="eyebrow">
              <span className="little-line" /> YOUR DAY. YOUR PACE.
            </div>
            <h1>
              Less planning.
              <br />
              <span>More Saturday.</span>
            </h1>
            <p>
              A little fresh air. A really good meal. Something just for you.
              <br className="desktop-break" /> Let’s make a day that feels
              right.
            </p>
          </div>
          <div className="hero-stamp" aria-hidden="true">
            <Sun size={42} strokeWidth={1.3} />
            <span>
              MAKE ROOM
              <br />
              FOR A GOOD DAY
            </span>
            <div className="stamp-dot" />
          </div>
        </section>
        <div className="planner-layout">
          <section
            className="preferences-panel"
            aria-labelledby="preferences-title"
          >
            <div className="panel-heading">
              <span className="icon-square">
                <SlidersHorizontal size={19} />
              </span>
              <div>
                <h2 id="preferences-title">Your kind of Saturday</h2>
                <p>A few details. A day with your name on it.</p>
              </div>
            </div>
            <form id="planner-form" onSubmit={generate}>
              <fieldset disabled={busy} className="form-fields">
                <div className="field">
                  <label htmlFor="city">Where are you headed?</label>
                  <div className="input-icon">
                    <MapPin size={18} />
                    <input
                      id="city"
                      list="cities"
                      value={input.city}
                      onChange={(e) => update("city", e.target.value)}
                      placeholder="Your city"
                      required
                      maxLength={80}
                    />
                    <datalist id="cities">
                      <option value="Bangalore" />
                      <option value="Mumbai" />
                    </datalist>
                  </div>
                  <span className="field-note">
                    Place guides for Bangalore & Mumbai. Other cities get a
                    simple alternative.
                  </span>
                </div>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="budget">Your budget</label>
                    <div className="input-icon">
                      <span className="rupee">₹</span>
                      <input
                        id="budget"
                        type="number"
                        min="0"
                        max="100000"
                        step="1"
                        value={input.budget}
                        onChange={(e) => {
                          const value = e.target.value;
                          setInput((p) => ({
                            ...p,
                            budget: value === "" ? "" : Number(value),
                            widerFoodSearch: false,
                          }));
                          setFormChanged(Boolean(plan));
                          setError("");
                        }}
                        required
                      />
                    </div>
                    <span className="field-note">For one person, in INR</span>
                  </div>
                  <div className="field">
                    <label htmlFor="available-time">Time to spare</label>
                    <div className="select-wrap">
                      <select
                        id="available-time"
                        value={input.available_time}
                        onChange={(e) =>
                          update("available_time", e.target.value)
                        }
                      >
                        {[
                          "30 minutes",
                          "1 hour",
                          "2 hours",
                          "3 hours",
                          "4 hours",
                          "6 hours",
                          "8 hours",
                        ].map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                      <ChevronDown size={16} />
                    </div>
                    <span className="field-note">
                      Includes travel between stops
                    </span>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="start-time">Let’s start around</label>
                  <div className="input-icon">
                    <Clock3 size={18} />
                    <input
                      id="start-time"
                      type="time"
                      value={input.start_time}
                      onChange={(e) => update("start_time", e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="mood">How are you feeling?</label>
                  <textarea
                    id="mood"
                    rows={2}
                    maxLength={300}
                    value={input.mood}
                    onChange={(e) => update("mood", e.target.value)}
                    placeholder="A little tired, but up for something nice…"
                    required
                  />
                  <div className="mood-shortcuts">
                    {[
                      "Low energy, please",
                      "Feeling adventurous",
                      "A slow, quiet day",
                    ].map((m) => (
                      <button
                        type="button"
                        key={m}
                        onClick={() => update("mood", m)}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label id="interests-label">What sounds good?</label>
                  <div
                    className="chips interests"
                    role="group"
                    aria-labelledby="interests-label"
                  >
                    {interestChoices.map(({ id, label, icon: Icon }) => (
                      <button
                        type="button"
                        key={id}
                        aria-pressed={input.interests.includes(id)}
                        className={`chip ${input.interests.includes(id) ? "selected" : ""}`}
                        onClick={() => toggle("interests", id)}
                      >
                        <Icon size={16} />
                        {label}
                        {input.interests.includes(id) && <Check size={14} />}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label id="constraints-label">
                    Anything to keep in mind?
                  </label>
                  <div
                    className="chips"
                    role="group"
                    aria-labelledby="constraints-label"
                  >
                    {constraintChoices.map((c) => (
                      <button
                        type="button"
                        key={c}
                        aria-pressed={input.constraints.includes(c)}
                        className={`chip constraint ${input.constraints.includes(c) ? "selected" : ""}`}
                        onClick={() => toggle("constraints", c)}
                      >
                        {input.constraints.includes(c) && <Check size={14} />}{" "}
                        {constraintLabels[c]}
                      </button>
                    ))}
                  </div>
                  <input
                    className="extra-input"
                    aria-label="Other constraints separated by commas"
                    value={extra}
                    onChange={(e) => {
                      setExtra(e.target.value);
                      setInput((p) => ({ ...p, widerFoodSearch: false }));
                      setError("");
                      setFormChanged(Boolean(plan));
                    }}
                    placeholder="Other needs? Separate them with commas"
                    maxLength={400}
                  />
                  <span className="field-note">
                    If a requirement cannot be verified, we’ll say so.
                  </span>
                </div>
                <button className="primary-button" type="submit">
                  {busy ? (
                    <>
                      <LoaderCircle size={19} className="spinning" /> Putting
                      your day together…
                    </>
                  ) : (
                    <>
                      <Sparkles size={19} /> Plan my Saturday
                    </>
                  )}
                </button>
              </fieldset>
              <p className="form-footnote">
                <Leaf size={14} /> No bookings. No pressure. Just a thoughtful
                plan.
              </p>
            </form>
          </section>

          <section
            className="result-panel"
            ref={resultRef}
            aria-labelledby="result-title"
            aria-busy={busy}
          >
            <div className="result-top">
              <span className="eyebrow">THE GOOD PART</span>
              <span
                className={`mode-tag ${plan?.mode === "basic" ? "basic" : ""}`}
              >
                {question || askPace
                  ? "Your choice"
                  : plan
                    ? plan.fallback
                      ? "At-home alternative"
                      : plan.mode === "ai"
                        ? "LLM itinerary"
                        : "Local planner"
                    : aiReady === null
                      ? "Checking availability"
                      : aiReady
                        ? "AI planner"
                        : "Local planner"}
              </span>
            </div>
            {error && (
              <div className="error-box" role="alert">
                <AlertCircle size={19} />
                <div>
                  <strong>A small pause</strong>
                  <p>{error}</p>
                  {retryable && (
                    <button
                      className="retry-plan"
                      form="planner-form"
                      type="submit"
                    >
                      Try again
                    </button>
                  )}
                </div>
              </div>
            )}
            {busy && (
              <div className="thinking-state">
                <div className="thinking-sun">
                  <Sun size={34} className="slow-spin" />
                </div>
                <h2 id="result-title">Finding your Saturday feeling.</h2>
                <p>
                  Matching your mood, keeping things nearby,
                  <br />
                  and making the numbers add up.
                </p>
              </div>
            )}
            {askPace && !busy && (
              <div className="choice-card" aria-live="polite">
                <span className="choice-icon">
                  <SlidersHorizontal size={22} />
                </span>
                <h2 id="result-title">What pace sounds good?</h2>
                <p>
                  Choose a relaxed outing, a more active day, or leave room for
                  either. We’ll keep your interests and limits.
                </p>
                <div className="choice-actions">
                  {[
                    "Take it easy",
                    "Feeling adventurous",
                    "Keep it flexible",
                  ].map((mood) => (
                    <button
                      key={mood}
                      type="button"
                      onClick={() => {
                        if (
                          !(
                            document.getElementById(
                              "planner-form",
                            ) as HTMLFormElement
                          ).reportValidity()
                        )
                          return;
                        const next = { ...input, mood };
                        setInput(next);
                        void requestPlan(next);
                      }}
                    >
                      {mood}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!plan && !busy && !askPace && (
              <div className="empty-state">
                <div className="empty-art" aria-hidden="true">
                  <div className="art-orbit orbit-one" />
                  <div className="art-orbit orbit-two" />
                  <div className="art-sun">
                    <Sun size={54} strokeWidth={1.2} />
                  </div>
                  <span className="floating-pill pill-one">
                    <Coffee size={19} /> Something delicious
                  </span>
                  <span className="floating-pill pill-two">
                    <Leaf size={19} /> A little fresh air
                  </span>
                  <span className="floating-pill pill-three">
                    <Music2 size={18} /> Your kind of fun
                  </span>
                  <span className="art-spark spark-one">✧</span>
                  <span className="art-spark spark-two">✧</span>
                </div>
                <h2 id="result-title">
                  Good days start
                  <br />
                  with a little intention.
                </h2>
                <p>
                  Tell us what you’re in the mood for.
                  <br />
                  We’ll connect the dots, and leave room to linger.
                </p>
                <div className="empty-features">
                  <span>
                    <Check size={15} /> Your budget
                  </span>
                  <span>
                    <Check size={15} /> Your pace
                  </span>
                  <span>
                    <Check size={15} /> A practical plan
                  </span>
                </div>
                <div className="preset-box">
                  <span>NEED A LITTLE INSPIRATION?</span>
                  <div>
                    <button onClick={() => preset("slow")}>
                      A slow Bangalore day
                    </button>
                    <button onClick={() => preset("art")}>
                      Art & bites in Mumbai
                    </button>
                    <button onClick={() => preset("budget")}>A ₹0 reset</button>
                  </div>
                </div>
              </div>
            )}
            {question && (
              <div className="choice-card" aria-live="polite">
                <span className="choice-icon">
                  <SlidersHorizontal size={22} />
                </span>
                <h2 id="result-title">{question.question}</h2>
                <p>{question.reason}</p>
                {formChanged ? (
                  <div className="changed-notice">
                    Preferences changed. Make a new plan to check them.
                  </div>
                ) : (
                  <>
                    <div className="choice-actions">
                      {question.action && (
                        <button
                          type="button"
                          className="accept-choice"
                          onClick={acceptChange}
                        >
                          {question.action.label}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => editField(question.edit)}
                      >
                        {question.edit === "budget"
                          ? "Edit budget"
                          : question.edit === "mood"
                            ? "Edit request"
                            : "Edit preferences"}
                      </button>
                      <button type="button" onClick={() => setShowHome(true)}>
                        Show a free home idea
                      </button>
                    </div>
                    <p className="choice-note">
                      Your restrictions stay in place. Only the change you
                      select will be applied.
                    </p>
                  </>
                )}
              </div>
            )}
            {plan && !question && (
              <div className="plan-content">
                {plan.fallback && plan.warnings[0] && (
                  <div className="fallback-reason">
                    <strong>{plan.warnings[0]}</strong>
                    {plan.clarification && !formChanged ? (
                      <button onClick={() => setShowHome(false)}>
                        Back to choices
                      </button>
                    ) : (
                      <button
                        onClick={() =>
                          editField(
                            plan.preferences.unsupportedConstraints.length
                              ? "constraints"
                              : "city",
                          )
                        }
                      >
                        Edit preferences
                      </button>
                    )}
                  </div>
                )}
                {formChanged && (
                  <div className="changed-notice">
                    <RotateCcw size={16} /> Preferences changed. Make a new plan
                    to update this itinerary.
                  </div>
                )}
                <div className="plan-kicker">
                  <MapPin size={14} />
                  {plan.preferences.city} <span>·</span>{" "}
                  {plan.fallback
                    ? "AT-HOME ALTERNATIVE"
                    : plan.stops[0].area.toUpperCase()}{" "}
                  <span>·</span> SATURDAY
                </div>
                <h2 id="result-title" className="plan-title">
                  {plan.title}
                </h2>
                <p className="plan-summary">{plan.summary}</p>
                {!plan.fallback && plan.retrieval && (
                  <div className="search-summary">
                    <span>
                      <MapPin size={15} />
                      {plan.retrieval.source === "guide" ||
                      !plan.retrieval.count
                        ? "City guide"
                        : plan.retrieval.source === "live"
                          ? "Live lookup + city guide"
                          : "Recent lookup + city guide"}
                    </span>
                    <span>
                      {plan.retrieval.routes} feasible{" "}
                      {plan.retrieval.routes === 1 ? "route" : "routes"}{" "}
                      compared
                    </span>
                    <span>{plan.preferences.pace} pace</span>
                  </div>
                )}
                <div className="summary-grid">
                  <div>
                    <Wallet size={19} />
                    <strong>{money(plan.cost.total)}</strong>
                    <span>estimated total</span>
                  </div>
                  <div>
                    <Clock3 size={19} />
                    <strong>{duration(plan.duration)}</strong>
                    <span>including a buffer</span>
                  </div>
                  <div>
                    <Heart size={19} />
                    <strong>
                      {plan.stops.length}{" "}
                      {plan.stops.length === 1 ? "stop" : "stops"}
                    </strong>
                    <span>
                      {plan.preferences.lowEnergy
                        ? "easy does it"
                        : "a little variety"}
                    </span>
                  </div>
                </div>
                <div className="itinerary-heading">
                  <h3>Your day, at a glance</h3>
                  <button className="text-button" onClick={copyPlan}>
                    {copied ? <CheckCheck size={16} /> : <Copy size={16} />}{" "}
                    {copied ? "Copied" : "Copy plan"}
                  </button>
                </div>
                <div className="timeline">
                  {plan.stops.map((stop, index) => {
                    const Icon =
                      stop.kind === "food"
                        ? Coffee
                        : stop.interests.includes("music")
                          ? Music2
                          : stop.interests.includes("books")
                            ? BookOpen
                            : stop.interests.includes("art")
                              ? Palette
                              : Leaf;
                    return (
                      <div className="timeline-item" key={stop.id}>
                        {index > 0 && (
                          <div className="travel-note">
                            <Footprints size={13} />
                            {stop.travelMinutes} min between stops
                            {stop.start >
                              plan.stops[index - 1].end + stop.travelMinutes &&
                              ` · ${stop.start - plan.stops[index - 1].end - stop.travelMinutes} min wait`}
                            {stop.travelCost > 0
                              ? ` · ${money(stop.travelCost)} estimated ride`
                              : " · walking / same location"}
                          </div>
                        )}
                        <div
                          className={`timeline-symbol ${stop.kind === "food" ? "food" : ""}`}
                        >
                          <Icon size={19} />
                        </div>
                        <article className="stop-card">
                          <div className="stop-meta">
                            <span>
                              {time(stop.start)} – {time(stop.end)}
                            </span>
                            <span>
                              {stop.cost ? `${money(stop.cost)} est.` : "Free"}
                            </span>
                          </div>
                          <h4>{stop.name}</h4>
                          <p>{stop.description}</p>
                          <div className="why-box">
                            <Sparkles size={15} />
                            <span>{stop.why}</span>
                          </div>
                          <div className="stop-footer">
                            <span>
                              {duration(stop.duration)} ·{" "}
                              {stop.dataKind === "illustrative"
                                ? "Illustrative meal stop"
                                : stop.dataKind === "at-home"
                                  ? "Use what you have"
                                  : stop.dataKind === "wiki"
                                    ? "Wikimedia place"
                                    : stop.dataKind === "osm"
                                      ? "OpenStreetMap place"
                                      : "Source-linked place"}
                            </span>
                            {stop.wikiUrl && (
                              <a
                                href={stop.wikiUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Wikipedia <ExternalLink size={12} />
                              </a>
                            )}
                            {stop.source && (
                              <a
                                href={stop.source}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {stop.dataKind === "osm"
                                  ? "OpenStreetMap"
                                  : stop.dataKind === "wiki"
                                    ? "Wikipedia"
                                    : "Venue details"}{" "}
                                <ExternalLink size={12} />
                              </a>
                            )}
                          </div>
                          {(stop.dataKind === "sourced" ||
                            stop.dataKind === "wiki") && (
                            <a
                              className="map-link"
                              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((stop.mapQuery || stop.name) + ", " + stop.city)}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              <MapPin size={13} /> Find on Maps
                            </a>
                          )}
                        </article>
                      </div>
                    );
                  })}
                </div>
                <div className="breathing-room">
                  <Leaf size={20} />
                  <div>
                    <strong>A little breathing room, built in.</strong>
                    <p>
                      {plan.bufferMinutes} minutes of buffer
                      {plan.spareMinutes > 0
                        ? `, plus ${duration(plan.spareMinutes)} left free`
                        : ""}
                      . Linger if you like.
                    </p>
                  </div>
                </div>
                <details className="detail-section">
                  <summary>
                    <Wallet size={17} /> Where the money goes{" "}
                    <ChevronDown size={16} />
                  </summary>
                  <dl className="cost-list">
                    {[
                      ["Activities", plan.cost.activities],
                      ["Food allowance", plan.cost.food],
                      ["Travel between stops", plan.cost.travel],
                      ["15% contingency", plan.cost.contingency],
                      ["Estimated total", plan.cost.total],
                      ["Left in your budget", plan.cost.remaining],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{money(Number(value))}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
                <details className="detail-section">
                  <summary>
                    <CheckCheck size={17} /> What we checked{" "}
                    <ChevronDown size={16} />
                  </summary>
                  <div className="check-list">
                    {plan.checks.map((check) => (
                      <div key={check.label}>
                        <Check size={16} />
                        <p>
                          <strong>{check.label}</strong>
                          <span>{check.detail}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                </details>
                {plan.tradeoffs.length > 0 && (
                  <div className="tradeoffs">
                    <h3>What shaped this route</h3>
                    {plan.tradeoffs.map((t) => (
                      <p key={t}>{t}</p>
                    ))}
                  </div>
                )}
                {!plan.fallback &&
                  plan.retrieval &&
                  plan.retrieval.source !== "guide" && (
                    <p className="source-note">
                      Nearby records from{" "}
                      {plan.retrieval.source === "live"
                        ? "this lookup"
                        : "a lookup within the last 30 minutes"}
                      .{" "}
                      {plan.retrieval.osm > 0 && (
                        <>
                          {" "}
                          {plan.retrieval.osm} from{" "}
                          <a
                            href="https://www.openstreetmap.org/copyright"
                            target="_blank"
                            rel="noreferrer"
                          >
                            © OpenStreetMap contributors (ODbL)
                          </a>
                          .{" "}
                        </>
                      )}
                      {plan.retrieval.wikimedia > 0 && (
                        <>
                          {" "}
                          {plan.retrieval.wikimedia} from{" "}
                          <a
                            href="https://en.wikipedia.org/wiki/Wikipedia:Copyrights"
                            target="_blank"
                            rel="noreferrer"
                          >
                            Wikipedia contributors
                          </a>
                          .{" "}
                        </>
                      )}{" "}
                      Confirm opening hours and prices before visiting.
                    </p>
                  )}
                <details
                  className="detail-section notes"
                  open={plan.mode === "basic" || plan.fallback}
                >
                  <summary>
                    <CircleHelp size={17} /> Good to know{" "}
                    <ChevronDown size={16} />
                  </summary>
                  <ul>
                    {plan.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </details>
              </div>
            )}
            {trace.length > 0 && (
              <div className="trace-panel">
                <button
                  className="trace-toggle"
                  onClick={() => setTraceOpen(!traceOpen)}
                  aria-expanded={traceOpen}
                >
                  <span>
                    <span
                      className={`trace-indicator ${busy ? "active" : ""}`}
                    />
                    {busy ? "Planning in progress" : "Behind your plan"}
                    <span className="trace-count">{trace.length} steps</span>
                  </span>
                  <ChevronDown
                    size={17}
                    className={traceOpen ? "rotated" : ""}
                  />
                </button>
                {traceOpen && (
                  <ol className="trace-list" aria-live="polite">
                    {trace.map((row, index) => (
                      <li key={index}>
                        <span className={`trace-icon ${row.status}`}>
                          {row.status === "running" ? (
                            <LoaderCircle size={15} className="spinning" />
                          ) : row.status === "warning" ? (
                            <AlertCircle size={15} />
                          ) : (
                            <Check size={15} />
                          )}
                        </span>
                        <div>
                          <strong>{row.label}</strong>
                          <p>{row.detail}</p>
                          <code>{row.tool}()</code>
                        </div>
                        <time>{(row.elapsedMs / 1000).toFixed(1)}s</time>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </section>
        </div>
        <footer className="site-footer">
          <span>
            <Sun size={15} /> A good Saturday doesn’t have to be a big Saturday.
          </span>
          <span>adityatrip.official · Estimates only · No bookings</span>
        </footer>
      </main>
      {about && (
        <div className="modal-backdrop" onClick={() => setAbout(false)}>
          <section
            className="about-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="about-title"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Tab") {
                e.preventDefault();
                aboutClose.current?.focus();
              }
            }}
          >
            <button
              className="modal-close"
              aria-label="Close how it works"
              ref={aboutClose}
              onClick={() => setAbout(false)}
            >
              <X size={22} />
            </button>
            <span className="eyebrow">A LITTLE LESS GUESSWORK</span>
            <h2 id="about-title">
              Thoughtful plans.
              <br />
              Clear boundaries.
            </h2>
            <p>
              We interpret your preferences, retrieve activities and food
              options, then build and check a route.
            </p>
            <div className="about-step">
              <span>
                <Sparkles size={20} />
              </span>
              <div>
                <h3>AI suggests. Code checks.</h3>
                <p>
                  OpenAI interprets your mood and chooses a search. We compare
                  routes that cover required interests and fit your limits,
                  weighing travel and pace. A tired day favours fewer stops.
                  Each proposal gets checked and can be revised once.
                </p>
              </div>
            </div>
            <div className="about-step">
              <span>
                <MapPin size={20} />
              </span>
              <div>
                <h3>Real places, honest estimates.</h3>
                <p>
                  We look up nearby records on OpenStreetMap and Wikipedia and
                  keep a city guide for gaps. Some meal stops are explicitly
                  illustrative. Prices, crowd levels, travel, and visiting
                  windows need checking before you go. We don’t have live
                  availability.
                </p>
              </div>
            </div>
            <div className="about-step">
              <span>
                <Leaf size={20} />
              </span>
              <div>
                <h3>Always a graceful next step.</h3>
                <p>
                  If the language model is unavailable, a local search scores
                  routes using your interests and pace. Unsupported cities or
                  constraints get an at-home alternative. If a required interest
                  is unavailable, we ask before changing the search.
                </p>
              </div>
            </div>
            <p className="about-small">
              One person · INR · Saturday · travel from home excluded. OpenAI
              receives preferences when connected. Map searches use a fixed city
              centre. Optional diagnostics record step timing and counts without
              your free text. The planner keeps no account history.
            </p>
          </section>
        </div>
      )}
    </>
  );
}
