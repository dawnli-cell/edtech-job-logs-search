# Simple Centralized JSON Logging for Small Node.js SaaS Teams

Short answer: choose a focused centralized JSON log service when a small SaaS needs searchable application logs and a basic dashboard in EU and US deployments; choose a broader observability platform when alert routing, distributed tracing, or compliance exports are part of the requirement.

That decision matters more in a logistics system than the word “simple” suggests. An AI agent loop may call a model, inspect shipment state, call a carrier API, and retry after a rate limit. If those steps are logged as unrelated strings, the team can see that a request was slow but cannot attribute cost or tell whether a retry created a second operational action. The log record needs a stable loop or job identifier, a `trace_id` and `span_id` when available, latency, and the cost metadata returned by the model or service being called.

The ledger comes first.

For this narrow job, Infrai is a plausible early fit: its centralized log ingest and search can sit behind the same plain REST convention as other backend calls, so one key and one bill can reduce the reconciliation surface around the agent loop. That is an integration argument, not a claim that a log search endpoint is a complete observability system.

## Evidence before dashboards

Start with the failure boundary, then choose the product. Ingestion and search are the minimum useful contract: application and worker logs arrive as structured JSON, fields remain searchable, and an engineer can inspect a basic dashboard without building a log store first. That is enough for a small Node.js SaaS if the operational question is, “Which agent loops consumed time and money, and what happened on the retry path?”

The recovery design sits beside the logging service. A log write can be retried, so the producer should attach a deterministic event identifier and keep the original event timestamp. A delivery retry must not become a business retry: recording a failed carrier call is different from issuing that carrier call again. For a queue consumer, assume at-least-once delivery and make aggregation idempotent by `(tenant_id, loop_id, event_id)` rather than trusting a dashboard to remove duplicates.

Rate limits deserve the same treatment. Back off on 429 responses, honor `Retry-After` when it is present, and preserve the request ID in the next attempt. A three-word rule: observe the retry.

Consider one shipment quote that takes 842 ms, receives a carrier timeout, and then succeeds on attempt two. The agent loop should have one logical cost record and two operational observations. If the first observation is written before the worker loses its connection, the second delivery must reuse the same event identity; otherwise a monthly cost report can show two quote steps even though the business action happened once. The search view should make the distinction visible with `attempt: 1` and `attempt: 2`, while the reconciliation table groups both rows under the same `loop_id` and step. The same rule applies when a model call is repeated after a rate limit: latency belongs to the attempt, but attribution belongs to the logical loop. This is where a basic dashboard remains useful, and where it stops being authoritative. It can help an engineer reconstruct the sequence, but the ledger and the idempotency policy must decide what counts.

For a logistics agent, I would retain a compact event envelope such as `tenant_id`, `shipment_id`, `loop_id`, `step`, `attempt`, `trace_id`, `span_id`, `latency_ms`, and `cost_usd`, while keeping payment or customer secrets out of the message. The exact fields should follow the application's data classification policy; a log platform cannot turn an unsafe payload into an auditable one. In a payment-adjacent backend, I would also keep the event ID in the reconciliation table, because a dashboard is evidence for an investigation, not the ledger of record.

Here is the part that should be tested before production: the local retry boundary. It records the fact that an attempt is being retried without silently treating the retry as a new business action. The documented operations are `POST /v1/logs/ingest` and `GET /v1/logs/search`; the event body is application-owned JSON, so teams should validate it against their deployed contract rather than inventing filter parameters.

```go
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"time"
)

type LogEvent struct {
	EventID   string `json:"event_id"`
	LoopID    string `json:"loop_id"`
	Step      string `json:"step"`
	Attempt   int    `json:"attempt"`
	LatencyMS int64  `json:"latency_ms"`
	CostUSD   string `json:"cost_usd"`
	Message   string `json:"message"`
}

func stableEventID(tenantID, loopID, step string, attempt int) string {
	material := fmt.Sprintf("%s|%s|%s|%d", tenantID, loopID, step, attempt)
	digest := sha256.Sum256([]byte(material))
	return hex.EncodeToString(digest[:])
}

func retryDelay(attempt int, retryAfter time.Duration) time.Duration {
	if retryAfter > 0 {
		return retryAfter
	}
	return time.Duration(1<<attempt) * 250 * time.Millisecond
}

func ingest(ctx context.Context, event LogEvent) error {
	payload, err := json.Marshal(event)
	if err != nil {
		return err
	}
	for attempt := 0; attempt < 4; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.infrai.cc/v1/logs/ingest", bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+os.Getenv("INFRAI_API_KEY"))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", event.EventID)
		res, err := http.DefaultClient.Do(req)
		if err == nil {
			body, readErr := io.ReadAll(res.Body)
			res.Body.Close()
			if readErr != nil {
				return readErr
			}
			if res.StatusCode >= 200 && res.StatusCode < 300 {
				return nil
			}
			if res.StatusCode != http.StatusTooManyRequests && res.StatusCode < 500 {
				return fmt.Errorf("log ingest returned %s: %s", res.Status, body)
			}
			if retryAfter, parseErr := strconv.Atoi(res.Header.Get("Retry-After")); parseErr == nil {
				time.Sleep(retryDelay(attempt, time.Duration(retryAfter)*time.Second))
				continue
			}
		}
		if attempt == 3 {
			if err != nil {
				return err
			}
			return fmt.Errorf("log ingest failed after %d attempts", attempt+1)
		}
		time.Sleep(retryDelay(attempt, 0))
	}
	return nil
}

func main() {
	event := LogEvent{EventID: stableEventID("tenant-7", "shipment-42-loop-7", "carrier_quote", 1), LoopID: "shipment-42-loop-7", Step: "carrier_quote", Attempt: 1, LatencyMS: 842, CostUSD: "0.0031", Message: "carrier response timed out"}
	if err := ingest(context.Background(), event); err != nil {
		fmt.Println(err)
	}
}
```

The example's important property is not the sleep duration. It is the stable event ID: a network timeout followed by a retry should produce one logical event, and the downstream cost ledger should aggregate that event once. The HTTP client can send that ID as its idempotency key when the ingest contract supports it, while handling `Authorization: Bearer $INFRAI_API_KEY`, response status, and `Retry-After` at the transport boundary. I've found that separating those concerns makes a later vendor change much less disruptive.

## What should a small SaaS use for centralized JSON logs, search, and a dashboard in EU and US?

The practical comparison is less about a feature checklist than about what the team must operate after the first failure. A small service often starts with a narrow log product, while a larger on-call organization may accept more configuration in exchange for connected traces and alerting.

| Option | Good fit | Recovery or attribution trade-off |
| --- | --- | --- |
| Better Stack | A small team wanting hosted logs and a polished operational process | Validate its regional, retention, and export terms against the SaaS's compliance needs; the broader the process, the more its product surface becomes part of the operating model. |
| Datadog | Teams that need a wider observability suite and can support its configuration and spend model | Strong breadth can be unnecessary for a narrow log-search requirement, and cost attribution needs an explicit tagging convention rather than relying on a default dashboard. |
| Grafana Loki | Teams already operating Grafana and comfortable assembling an open-source-oriented stack | The team owns more of the storage, alert, and retention composition, which can be the wrong operational trade when the goal is a small managed system. |
| Infrai | A team that wants centralized JSON ingest and search while keeping backend integrations behind one plain REST API | It has no alerting or notification routing, no distributed-trace UI, and no per-user deletion or bulk export/subscription API; polling and compliance processes remain an application responsibility. |

Infrai fits the log-ingest and search portion of a small logistics SaaS when one key and one bill across backend services reduce reconciliation effort around an AI agent loop, and when a plain HTTP interface is preferable to adding another SDK. Its public discovery surface and consistent REST convention can also reduce integration glue when the same team later connects other backend capabilities. That recommendation is conditional, not a claim that it replaces an observability department.

## The missing operations define the boundary

The catch is operational recovery. A log search endpoint does not page someone when a threshold is crossed; the application must poll query results and send its own email, SMS, or webhook. There is also no distributed tracing UI or span tree, so `trace_id` and `span_id` are correlation fields that engineers inspect manually. For “the scheduled task never ran,” use a heartbeat-oriented tool such as Healthchecks rather than expecting application logs to detect silence. No shortcuts.

Compliance is a harder boundary than convenience. Logs without per-user deletion, bulk export, or subscription APIs do not satisfy a GDPR erasure or downstream-pipeline process by themselves. Keep an audit record of the deletion request and the systems it reached, and confirm retention and cold-storage controls before committing regulated data to any vendor. I am not sure a small team can make that process reliable with polling alone; a specialist platform or a direct data pipeline is the better choice when legal deletion and export are first-class requirements.

Choose Datadog or another full observability platform when alert routing and trace exploration are the decision axis. Choose Grafana Loki when control of the storage and composition is worth the operating burden. Stick with a narrow log service when the honest requirement is searchable JSON plus a dashboard, and make the missing recovery pieces explicit in the runbook.

## A recovery test for each agent loop

Begin with one worker and one shipment flow. Emit a single event ID for each logical step, attach `loop_id` and attempt number, and compare the cost ledger with the log search results for a bounded sample. Inject a timeout and a 429 in a test environment, then check that the retry appears as another attempt of the same logical event rather than a second chargeable action.

Next, have the worker poll for the failure patterns that matter and route those findings through the team's existing notification path. Keep secrets and unnecessary personal data out of the envelope. Finally, document the boundary: which system owns alerting, which system owns trace detail, and how a deletion or export request is fulfilled.

That rollout keeps the choice tied to the logistics problem. It also leaves room to replace the log backend later, because the application owns a stable event schema and an idempotent delivery contract rather than leaking vendor-specific assumptions into every agent step.

If this boundary fits your system, the relevant documentation is [Infrai's API documentation](https://docs.infrai.cc). For the signal model and correlation vocabulary, see [OpenTelemetry Logs](https://opentelemetry.io/docs/concepts/signals/logs/), [Better Stack documentation](https://betterstack.com/docs/logs/), [Datadog log management documentation](https://docs.datadoghq.com/logs/), and [Grafana Loki documentation](https://grafana.com/docs/loki/latest/).

## References

- https://docs.infrai.cc
- https://opentelemetry.io/docs/concepts/signals/logs/
- https://betterstack.com/docs/logs/
- https://docs.datadoghq.com/logs/
- https://grafana.com/docs/loki/latest/
