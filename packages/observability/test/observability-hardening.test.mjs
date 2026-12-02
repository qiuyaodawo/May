import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";
import { createTestDirectory } from "@sortedyuan/test-support";
import {
  BasicTracer,
  BatchSpanProcessor,
  BoundedMetrics,
  boundedAttributes,
  createOtlpTelemetry,
  DiagnosticsStore,
  InMemorySpanProcessor,
  JsonlFileSpanExporter,
  OpenTelemetryTracer,
} from "../dist/index.js";

test("PROV-8: span.end() with invalid attributes still ends spans and decrements active metrics; DiagnosticsStore respects limits & inherited parent keys", async (t) => {
  const errors = [];
  const processor = new InMemorySpanProcessor();
  const metrics = new BoundedMetrics();
  const diagnostics = new DiagnosticsStore();
  const tracer = new BasicTracer({
    processor,
    observer: diagnostics,
    metrics,
    limits: { maxAttributes: 70, maxStringLength: 300 },
    onError: (error) => errors.push(error),
  });

  const parent = tracer.startSpan("may.run", {
    attributes: {
      "may.task.id": "task-1",
      "may.session.id": "session-1",
      "may.run.id": "run-1",
      "may.coordination.id": "coord-1",
      "may.scheduler.execution_id": "exec-1",
      "may.run.resumed_from": "prev-1",
    },
  });
  const extraAttrs = Object.fromEntries(Array.from({ length: 68 }, (_, index) => [`attr.k${index}`, `v${index}`]));
  const child = tracer.startSpan("may.model.call", { parent: parent.context, attributes: extraAttrs });
  child.end({ attributes: { prompt: "forbidden-secret" } });
  parent.end();

  assert.equal(errors.length, 1);
  assert.equal(processor.getFinishedSpans().length, 2);
  assert.equal(
    metrics
      .getMetrics()
      .filter((metric) => metric.name.endsWith(".active"))
      .every((metric) => metric.value === 0),
    true,
  );
  const diagSpans = diagnostics.getDiagnostics().spans;
  assert.equal(diagSpans.length, 2, "DiagnosticsStore must keep child span with custom limits + inherited parent keys");
  assert.ok(diagSpans.every((span) => span.ended === true));

  const otelProvider = new BasicTracerProvider();
  t.after(() => otelProvider.shutdown());
  const otelMetrics = new BoundedMetrics();
  const otelDiagnostics = new DiagnosticsStore();
  const otelTracer = new OpenTelemetryTracer({
    tracer: otelProvider.getTracer("test"),
    metrics: otelMetrics,
    observer: otelDiagnostics,
    onError: () => {
      throw new Error("throwing onError must not break observation");
    },
  });
  const otelSpan = otelTracer.startSpan("may.tool.call");
  assert.doesNotThrow(() => otelSpan.end({ attributes: { secret: "bad" } }));
  assert.equal(
    otelMetrics
      .getMetrics()
      .filter((metric) => metric.name.endsWith(".active"))
      .every((metric) => metric.value === 0),
    true,
  );
  assert.equal(otelDiagnostics.getDiagnostics().spans[0].ended, true);
});

test("PROV-9: JsonlFileSpanExporter retries directory creation after a transient mkdir failure", async (t) => {
  const directory = await createTestDirectory(t, "observability/mkdir-recovery");
  const blockingFile = join(directory, "traces");
  await writeFile(blockingFile, "temporary-blocker");
  const exporter = new JsonlFileSpanExporter({ path: join(blockingFile, "spans.jsonl") });

  const span = {
    name: "may.run",
    context: { traceId: "1234567890abcdef1234567890abcdef", spanId: "1234567890abcdef", sampled: true },
    startTime: 100,
    endTime: 110,
    durationMs: 10,
    status: "ok",
    attributes: {},
    events: [],
  };
  await assert.rejects(exporter.export([span]));
  await unlink(blockingFile);
  await exporter.export([span]);
  await exporter.shutdown();
});

test("PROV-15: secret key blocking, concurrent shutdown waiting, timeout recovery, and OTLP unspecified parent sampling", async (t) => {
  for (const blocked of [
    "token",
    "access_token",
    "auth_token",
    "cookie",
    "set-cookie",
    "x-api-key",
    "x-goog-api-key",
    "api-key",
    "client_secret",
    "private_key",
    "user_password",
    "http.request.header.x-api-key",
    "http.request.header.cookie",
  ]) {
    assert.throws(() => boundedAttributes({ [blocked]: "redacted" }), TypeError, `expected ${blocked} to be rejected`);
  }
  assert.doesNotThrow(() =>
    boundedAttributes({
      "may.model.input_tokens": 10,
      "may.model.output_tokens": 20,
      "may.model.reasoning_tokens": 5,
      "may.context.message_count": 3,
    }),
  );

  let exportCalls = 0;
  const exported = [];
  const releaseShutdown = Promise.withResolvers();
  let shutdownFinished = false;
  const processor = new BatchSpanProcessor(
    {
      async export(spans) {
        exportCalls += 1;
        if (exportCalls === 1) {
          await delay(200, undefined, { signal: t.signal }).catch(() => {
            // Cancelled when test finishes.
          });
          return;
        }
        exported.push(...spans);
      },
      async shutdown() {
        await releaseShutdown.promise;
        shutdownFinished = true;
      },
    },
    { maxExportBatchSize: 1, exportTimeoutMs: 30, scheduledDelayMs: 60_000 },
  );
  const tracer = new BasicTracer({ processor });
  tracer.startSpan("first-timeout").end();
  await processor.forceFlush();
  assert.equal(processor.getDiagnostics().exportTimeouts, 1);
  assert.equal(processor.getDiagnostics().closed, false, "single timeout must not permanently close processor");

  tracer.startSpan("recovered-span").end();
  await processor.forceFlush();
  assert.deepEqual(
    exported.map((span) => span.name),
    ["recovered-span"],
  );

  const firstShutdown = processor.shutdown();
  const secondShutdown = processor.shutdown();
  let secondResolved = false;
  const trackedSecond = secondShutdown.then(() => {
    secondResolved = true;
  });
  await Promise.resolve();
  assert.equal(secondResolved, false, "concurrent shutdown() must wait for in-flight shutdown");
  releaseShutdown.resolve();
  await Promise.all([firstShutdown, trackedSecond]);
  assert.equal(shutdownFinished, true);

  const receivedTraces = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.url === "/v1/traces") receivedTraces.push(Buffer.concat(chunks).toString("utf8"));
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const unsampledTelemetry = createOtlpTelemetry({
    serviceName: "sample-test-off",
    tracesUrl: `${endpoint}/v1/traces`,
    metricsUrl: `${endpoint}/v1/metrics`,
    samplingRatio: 0,
  });
  t.after(() => unsampledTelemetry.shutdown());
  const unsampledChild = unsampledTelemetry.tracer.startSpan("may.model.call", {
    parent: { traceId: "1234567890abcdef1234567890abcdef", spanId: "1234567890abcdef" },
  });
  assert.equal(unsampledChild.context.sampled, false, "parent.sampled === undefined must defer to samplingRatio (0)");
  unsampledChild.end();
  await unsampledTelemetry.forceFlush();
  assert.equal(receivedTraces.length, 0);

  const sampledTelemetry = createOtlpTelemetry({
    serviceName: "sample-test-on",
    tracesUrl: `${endpoint}/v1/traces`,
    metricsUrl: `${endpoint}/v1/metrics`,
    samplingRatio: 1,
  });
  t.after(() => sampledTelemetry.shutdown());
  const sampledChild = sampledTelemetry.tracer.startSpan("may.model.call", {
    parent: { traceId: "1234567890abcdef1234567890abcdef", spanId: "1234567890abcdef" },
  });
  assert.equal(sampledChild.context.sampled, true, "parent.sampled === undefined must defer to samplingRatio (1)");
  sampledChild.end();
  await sampledTelemetry.forceFlush();
  assert.equal(receivedTraces.length, 1);
});
