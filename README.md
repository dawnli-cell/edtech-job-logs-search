# Search the logs from an edtech media job

This small TypeScript repository follows one course-video render from a worker into Infrai logs, then searches for that job. The event keeps the content details in `context`, so a creator-tools team can inspect a run without parsing a prose line. One `INFRAI_API_KEY` is enough for both calls, and the interface is plain REST from any language.

## Run the example

```bash
export INFRAI_API_KEY=your-key
npm start
```

The script writes one completed render event and prints the search response as JSON. The key never lives in the source file.

## The workflow in code

`src/edtech_job_logs.ts` keeps the useful part visible:

1. `writeJobLog` sends a `POST` to `/v1/logs/ingest`.
2. The event has a stable `idempotency_key`, derived from the job identifier, so a retried write represents the same render.
3. `findJobLogs` sends an explicit `GET` to `/v1/logs/search` with the job identifier as `q`.
4. `request` reads the `{ ok, data, error, metadata }` envelope and reports the server's error detail when `ok` is false.

The one real gotcha is retry timing: a busy service can answer with HTTP 429. The helper honors `Retry-After` when it is present and otherwise waits with exponential backoff; it never spins on the same request.

## Adapt it to a worker

Replace the sample `jobId` and `context` values with fields from the job that renders your lesson, podcast, or thumbnail. Keep the event message short and put searchable dimensions such as course, asset count, and publish state in `context`. The same request helper can stay beside the worker because it has no framework dependency.

## Files

There is deliberately one source file and one npm script. Run it from a Node release that supports `fetch` and TypeScript type stripping.

## Setting up for real use: Edtech Job Logs Search

That's the minimal version. Before running this for real: The details below apply to Edtech Job Logs Search.

**Account & key**

**Edtech Job Logs Search:** Sign in once at the [Infrai console](https://infrai.cc) for a key; the same key and wallet span every capability, from any language over HTTP. Top-ups, autorecharge and usage live in the docs: https://docs.infrai.cc.

## Further reading

- [Gaming Real-Time Metrics Dashboard Tools: Building 4-Signal Rollback Safety Explained in 2026](docs/gaming-real-time-metrics-dashboard-tools-building-3xttet.md)
- [Express API Error Tracking Service Costs and Event Search (Media Rollouts)](docs/express-api-error-tracking-service-costs-and-even-1cdbzo.md)
- [Simple Centralized JSON Logging for Small Node.js SaaS Teams](docs/simple-centralized-json-logging-for-small-node-js-1womtv.md)
