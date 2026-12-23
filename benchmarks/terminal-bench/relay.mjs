import http from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { read } from "./profiles.mjs";

export function provider(profile) {
  const cfg = read(join(homedir(), ".may/config.json"));
  const model = Object.hasOwn(cfg.models, profile) ? cfg.models[profile] : undefined;
  const service = cfg.providers?.[model?.provider];
  const key = service?.apiKey ?? process.env[service?.apiKeyEnv];
  if (
    service?.adapter !== "openai-responses" ||
    !key ||
    !model?.model ||
    !/^http:\/\/127\.0\.0\.1:\d+\/v1\/?$/u.test(service.baseURL)
  )
    throw Error("Expected an OpenAI Responses profile on a local IPv4 loopback /v1 endpoint");
  return { model: model.model, effort: model.options?.reasoningEffort, port: new URL(service.baseURL).port, key };
}

// The container receives one disposable token. Forward only requests for the selected model.
export async function connect({ profile, model, settings, fixture, limit }) {
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1))
    throw Error("Specify a positive request limit or null to disable it");
  const token = randomBytes(32).toString("hex");
  const calls = { requested: 0, forwarded: 0, blocked: 0, errors: 0 };
  const instructions = new Map();
  const server = http.createServer((req, res) => {
    const models = req.method === "GET" && req.url.split("?")[0] === "/v1/models";
    const generate = req.method === "POST" && req.url === "/v1/responses";
    if (req.headers.authorization !== "Bearer " + token || !(generate || models)) return res.writeHead(403).end();
    if (generate) {
      calls.requested++;
      if (limit !== null && calls.requested > limit) {
        calls.blocked++;
        return res.writeHead(429).end();
      }
    }
    let bytes = 0;
    const chunks = [];
    req.on("error", () => res.destroy());
    req.on("data", (buf) => {
      bytes += buf.length;
      if (bytes > 32 * 1024 * 1024) req.destroy();
      else chunks.push(buf);
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      let input;
      try {
        if (generate) {
          input = JSON.parse(body);
          if (input?.model !== model.model) return res.writeHead(403).end();
          const digest =
            typeof input.instructions === "string"
              ? createHash("sha256").update(input.instructions).digest("hex")
              : null;
          instructions.set(digest, (instructions.get(digest) ?? 0) + 1);
          calls.forwarded++;
        }
        if (fixture) return fixture(input, res);
      } catch {
        return res.writeHead(400).end();
      }
      const out = http.request(
        {
          hostname: "127.0.0.1",
          port: model.port,
          method: req.method,
          path: req.url,
          headers: {
            "content-type": "application/json",
            accept: req.headers.accept || "*/*",
            authorization: "Bearer " + model.key,
          },
        },
        (upstream) => {
          if (upstream.statusCode >= 400) calls.errors++;
          upstream.on("error", () => res.destroy());
          res.writeHead(upstream.statusCode, {
            "content-type": upstream.headers["content-type"] || "application/json",
          });
          upstream.pipe(res);
        },
      );
      out.on("error", () => {
        calls.errors++;
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      });
      res.on("close", () => out.destroy());
      out.end(body);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const connection = {
    providers: {
      local: {
        adapter: "openai-responses",
        baseURL: "http://host.docker.internal:" + server.address().port + "/v1",
        apiKey: token,
      },
    },
    models: {
      [profile]: {
        provider: "local",
        model: model.model,
        ...(model.effort ? { options: { reasoningEffort: model.effort } } : {}),
      },
    },
    defaultModel: profile,
    apps: { maybecode: settings },
  };
  return {
    connection,
    calls,
    get systemPrompts() {
      return Array.from(instructions, ([sha256, requests]) => ({ sha256, requests }));
    },
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
