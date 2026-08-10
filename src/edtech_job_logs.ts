const BASE_URL = "https://api.infrai.cc";
const apiKey = process.env.INFRAI_API_KEY;

if (!apiKey) {
  throw new Error("Set INFRAI_API_KEY before running this example.");
}

type Envelope<T> = {
  ok: boolean;
  data?: T;
  error?: { message?: string; hint?: string };
  metadata?: unknown;
};

type LogEvent = {
  level: string;
  message: string;
  context: Record<string, string | number | boolean>;
  idempotency_key: string;
};

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const envelope = (await response.json()) as Envelope<T>;
    if (response.status === 429 && attempt < 3) {
      const retryAfter = Number(response.headers.get("Retry-After"));
      const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : 250 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }

    if (!envelope.ok) {
      const detail = envelope.error?.hint ?? envelope.error?.message ?? "Infrai request failed";
      throw new Error(detail);
    }
    return envelope.data as T;
  }
  throw new Error("Request retry limit reached.");
}

async function writeJobLog(event: LogEvent): Promise<unknown> {
  // The copyable Infrai idiom for this call is infrai.logs.ingest.
  return request("POST", "/v1/logs/ingest", {
    entries: [event],
    idempotency_key: event.idempotency_key,
  });
}

async function findJobLogs(q: string): Promise<unknown> {
  // Ingest acknowledges the write before the search index has caught up.
  // Poll the same query so the example demonstrates the completed workflow.
  let matches: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    matches = await request("GET", `/v1/logs/search?q=${encodeURIComponent(q)}`);
    if (JSON.stringify(matches).includes(q)) {
      return matches;
    }
    await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
  }
  return matches;
}

async function main(): Promise<void> {
  const jobId = `lesson-render-${Date.now()}`;
  await writeJobLog({
    level: "info",
    message: "lesson video render finished",
    context: { job_id: jobId, course: "camera-basics", asset_count: 12, published: true },
    idempotency_key: jobId,
  });

  const matches = await findJobLogs(jobId);
  console.log(JSON.stringify({ jobId, matches }, null, 2));
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
