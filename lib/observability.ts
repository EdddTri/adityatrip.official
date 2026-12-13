import { Client } from "langsmith";
import type { RunCreate } from "langsmith/schemas";
import type { Plan } from "./types.ts";

export type Monitoring = {
  apiKey: string;
  apiUrl?: string;
  projectName?: string;
  workspaceId?: string;
  fetchImplementation?: typeof fetch;
};
function order(time: number, id: string) {
  return (
    new Date(time).toISOString().replace(/[-:.]/g, "").replace("Z", "000Z") + id
  );
}
// Keep prompts, user text, place names, model prose and keys out of traces.
export class PlannerTrace {
  readonly started = Date.now();
  readonly id = crypto.randomUUID();
  readonly rootOrder = order(this.started, this.id);
  readonly runs: RunCreate[] = [];
  readonly project: string;
  constructor(config?: Monitoring) {
    this.project = config?.projectName || "saturday-sorted";
  }
  async step<T>(
    name: string,
    work: () => T | Promise<T>,
    summarize: (out: T) => Record<string, unknown>,
  ) {
    const start = Date.now(),
      id = crypto.randomUUID();
    const span: RunCreate = {
      id,
      name,
      trace_id: this.id,
      parent_run_id: this.id,
      session_name: this.project,
      dotted_order: this.rootOrder + "." + order(start, id),
      start_time: start,
      inputs: { step: this.runs.length + 1 },
      run_type:
        name === "chooseSearch" || name === "compose"
          ? "llm"
          : name === "semanticSearch"
            ? "embedding"
            : "tool",
    };
    try {
      const output = await work();
      span.outputs = summarize(output);
      return output;
    } catch (e) {
      span.error = "Step failed";
      throw e;
    } finally {
      span.end_time = Date.now();
      this.runs.push(span);
    }
  }
  async finish(config: Monitoring | undefined, plan?: Plan) {
    if (!config?.apiKey) return;
    const root: RunCreate = {
      name: "Saturday planner",
      trace_id: this.id,
      id: this.id,
      dotted_order: this.rootOrder,
      session_name: this.project,
      start_time: this.started,
      end_time: Date.now(),
      run_type: "chain",
      inputs: { workflow: "LangGraph" },
      outputs: plan
        ? {
            mode: plan.mode,
            stops: plan.stops.length,
            fallback: plan.fallback,
            withinBudget: plan.cost.remaining >= 0,
            withinTime: plan.spareMinutes >= 0,
            ...plan.retrieval,
          }
        : undefined,
      error: plan ? undefined : "Plan unavailable",
    };
    try {
      const client = new Client({
        apiKey: config.apiKey,
        apiUrl: config.apiUrl,
        workspaceId: config.workspaceId,
        timeout_ms: 2500,
        callerOptions: { maxRetries: 0 },
        fetchImplementation: config.fetchImplementation,
      });
      await client.batchIngestRuns({ runCreates: [root, ...this.runs] });
    } catch {
      console.warn("LangSmith trace export unavailable");
    }
  }
}
export function monitoringFromEnv(): Monitoring | undefined {
  const apiKey = process.env.LANGSMITH_API_KEY;
  if (!apiKey) return;
  return {
    apiKey,
    projectName: process.env.LANGSMITH_PROJECT,
    apiUrl: process.env.LANGSMITH_ENDPOINT || undefined,
    workspaceId: process.env.LANGSMITH_WORKSPACE_ID || undefined,
  };
}
