import { describe, expect, test } from "bun:test";
import {
  buildInvestigationPrompt,
  INVESTIGATION_SYSTEM_PROMPT,
  MAX_PROMPT_TOTAL_CHARS,
} from "@/lib/investigation-prompt";
import {
  InvalidModelResponseError,
  parseInvestigationModelResponse,
  verifyAndSanitizeInvestigationResponse,
  type InvestigationModelResponse,
} from "@/lib/investigation-response";
import {
  createLlmClient,
  getLlmConfigFromEnv,
  GROQ_BASE_URL,
  GROQ_DEFAULT_MODEL,
  LlmClientError,
  type LlmClientConfig,
} from "@/lib/llm-client";
import type { EvidenceEvent } from "@/lib/evidence-selection";
import type { InvestigationAnalysisDto } from "@/lib/log-analysis";

const evidence: EvidenceEvent[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    timestamp: "2024-01-15T10:05:00.000Z",
    level: "ERROR",
    service: "checkout",
    message: "Payment gateway timeout for order 12345",
    metadata: { route: "/checkout" },
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    timestamp: "2024-01-15T10:06:00.000Z",
    level: "INFO",
    service: "checkout",
    message: "Retry limit reached for payment provider",
    metadata: {},
  },
];

const analysis: InvestigationAnalysisDto = {
  investigationId: "33333333-3333-4333-8333-333333333333",
  activeUploadId: "44444444-4444-4444-8444-444444444444",
  totalEvents: 100,
  errorEvents: 40,
  firstEventAt: "2024-01-15T10:00:00.000Z",
  lastEventAt: "2024-01-15T10:10:00.000Z",
  bucketSeconds: 60,
  errorGroups: [
    {
      fingerprint: "a".repeat(64),
      message: "Payment gateway timeout for order 12345",
      level: "ERROR",
      count: 40,
      firstSeen: "2024-01-15T10:00:00.000Z",
      lastSeen: "2024-01-15T10:10:00.000Z",
    },
  ],
  timeDistribution: { bucketSeconds: 60, buckets: [] },
  spikes: [],
  timeline: [],
};

const validResponse: InvestigationModelResponse = {
  summary: "Payment gateway timeouts were associated with the error increase.",
  findings: [
    {
      statement: "Payment gateway timeout errors appear repeatedly in the selected evidence.",
      supportingEventIds: [evidence[0]!.id],
    },
  ],
  supportingEventIds: [evidence[0]!.id],
  possibleExplanations: [
    {
      title: "Payment provider degradation",
      description: "Repeated gateway timeouts could indicate provider slowness, but this is a hypothesis.",
      confidence: "medium",
      supportingEventIds: [evidence[0]!.id],
    },
  ],
  confidence: "medium",
  uncertainty: "Only a small subset of events was provided.",
  missingInformation: ["Provider-side latency metrics"],
  recommendedNextSteps: ["Inspect payment provider status for the spike window"],
};

describe("investigation response validation", () => {
  test("accepts valid structured model output", () => {
    const parsed = parseInvestigationModelResponse(JSON.stringify(validResponse));
    expect(parsed.summary).toBe(validResponse.summary);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.confidence).toBe("medium");
  });

  test("accepts JSON wrapped in a markdown code fence", () => {
    const fenced = `\`\`\`json\n${JSON.stringify(validResponse)}\n\`\`\``;
    expect(parseInvestigationModelResponse(fenced).summary).toBe(
      validResponse.summary
    );
  });

  test("rejects malformed JSON and schema violations", () => {
    expect(() => parseInvestigationModelResponse("not json")).toThrow(
      InvalidModelResponseError
    );
    expect(() =>
      parseInvestigationModelResponse(JSON.stringify({ summary: "missing fields" }))
    ).toThrow(InvalidModelResponseError);
    expect(() =>
      parseInvestigationModelResponse(
        JSON.stringify({ ...validResponse, confidence: "certain" })
      )
    ).toThrow(InvalidModelResponseError);
    expect(() =>
      parseInvestigationModelResponse(
        JSON.stringify({ ...validResponse, findings: [] })
      )
    ).toThrow(InvalidModelResponseError);
  });

  test("removes fabricated and foreign event IDs from every reference list", () => {
    const fabricatedId = "99999999-9999-4999-8999-999999999999";
    const foreignId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const response: InvestigationModelResponse = {
      ...validResponse,
      findings: [
        {
          statement: "Mixed references.",
          supportingEventIds: [evidence[0]!.id, fabricatedId, foreignId],
        },
      ],
      supportingEventIds: [fabricatedId, evidence[1]!.id],
      possibleExplanations: [
        {
          ...validResponse.possibleExplanations[0]!,
          supportingEventIds: [foreignId, evidence[0]!.id],
        },
      ],
    };

    const verified = verifyAndSanitizeInvestigationResponse(response, [
      evidence[0]!.id,
      evidence[1]!.id,
    ]);

    expect(verified.supportingEventIds).toEqual([
      evidence[1]!.id,
      evidence[0]!.id,
    ]);
    expect(verified.findings[0]?.supportingEventIds).toEqual([evidence[0]!.id]);
    expect(verified.possibleExplanations[0]?.supportingEventIds).toEqual([
      evidence[0]!.id,
    ]);
    expect(verified.removedInvalidReferenceCount).toBe(2);
    expect(verified.confidence).toBe("low");
    expect(verified.uncertainty).toContain("not present in the selected evidence");
    expect(JSON.stringify(verified)).not.toContain(fabricatedId);
    expect(JSON.stringify(verified)).not.toContain(foreignId);
  });

  test("downgrades an answer with no verified evidence to low confidence", () => {
    const response: InvestigationModelResponse = {
      ...validResponse,
      findings: [
        { statement: "Unsupported claim.", supportingEventIds: [] },
      ],
      supportingEventIds: [],
      possibleExplanations: [
        {
          ...validResponse.possibleExplanations[0]!,
          supportingEventIds: [],
        },
      ],
      confidence: "high",
    };

    const verified = verifyAndSanitizeInvestigationResponse(response, [
      evidence[0]!.id,
    ]);
    expect(verified.confidence).toBe("low");
    expect(verified.uncertainty).toContain("No cited evidence IDs could be verified");
    expect(verified.uncertainty).toContain("speculative");
  });
});

describe("investigation prompt", () => {
  test("contains evidence, task rules, uncertainty, and correlation-vs-causation guidance", () => {
    const prompt = buildInvestigationPrompt({
      question: "Why did the payment error rate increase?",
      analysis,
      evidence,
    });

    expect(prompt.system).toContain("Do not invent log events");
    expect(prompt.system).toContain("correlation from causation");
    expect(prompt.system).toContain("uncertainty");
    expect(prompt.user).toContain("Why did the payment error rate increase?");
    expect(prompt.user).toContain(evidence[0]!.id);
    expect(prompt.user).toContain(evidence[0]!.message);
    expect(prompt.totalChars).toBe(prompt.system.length + prompt.user.length);
  });

  test("keeps the complete prompt within the configured character budget", () => {
    const largeEvidence: EvidenceEvent[] = Array.from({ length: 24 }, (_, i) => ({
      id: `id-${i}`,
      timestamp: new Date(Date.UTC(2024, 0, 15, 10, 0, i)).toISOString(),
      level: "ERROR",
      service: "service",
      message: "m".repeat(800),
      metadata: { index: i },
    }));
    const prompt = buildInvestigationPrompt({
      question: "What errors occurred around the spike?",
      analysis,
      evidence: largeEvidence,
    });

    expect(prompt.totalChars).toBeLessThanOrEqual(MAX_PROMPT_TOTAL_CHARS);
    expect(prompt.system).toBe(INVESTIGATION_SYSTEM_PROMPT);
  });
});

describe("LLM client", () => {
  const config: LlmClientConfig = {
    apiKey: "test-key",
    baseUrl: "https://llm.example.test/v1",
    model: "test-model",
    timeoutMs: 5000,
  };

  test("returns the raw message content from an OpenAI-compatible response", async () => {
    let capturedUrl = "";
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: unknown = null;
    const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = init?.headers;
      capturedBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(validResponse) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const client = createLlmClient(config, fetchMock);
    const content = await client.complete({
      systemPrompt: "system",
      userPrompt: "user",
    });

    expect(content).toBe(JSON.stringify(validResponse));
    expect(capturedUrl).toBe("https://llm.example.test/v1/chat/completions");
    expect(capturedHeaders).toMatchObject({
      "Content-Type": "application/json",
      Authorization: "Bearer test-key",
    });
    expect(capturedBody).toMatchObject({
      model: "test-model",
      response_format: { type: "json_object" },
    });
  });

  test("targets Groq's OpenAI-compatible chat completions endpoint by default", async () => {
    let capturedUrl = "";
    let capturedBody: { model?: string; response_format?: unknown } = {};
    const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(validResponse) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const client = createLlmClient(
      {
        apiKey: "gsk_test",
        baseUrl: GROQ_BASE_URL,
        model: GROQ_DEFAULT_MODEL,
        timeoutMs: 5000,
      },
      fetchMock
    );
    await client.complete({ systemPrompt: "system", userPrompt: "user" });

    expect(capturedUrl).toBe(
      "https://api.groq.com/openai/v1/chat/completions"
    );
    expect(capturedBody.model).toBe("openai/gpt-oss-120b");
    expect(capturedBody.response_format).toEqual({ type: "json_object" });
  });

  test("maps provider failures to a safe provider error", async () => {
    const fetchMock = (async () =>
      new Response("upstream error", { status: 503 })) as unknown as typeof fetch;
    const client = createLlmClient(config, fetchMock);

    await expect(
      client.complete({ systemPrompt: "s", userPrompt: "u" })
    ).rejects.toMatchObject({
      code: "LLM_PROVIDER_ERROR",
      status: 503,
    });
  });

  test("aborts and maps slow provider requests to a timeout error", async () => {
    const fetchMock = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      })) as typeof fetch;

    const client = createLlmClient({ ...config, timeoutMs: 10 }, fetchMock);

    await expect(
      client.complete({ systemPrompt: "s", userPrompt: "u" })
    ).rejects.toMatchObject({ code: "LLM_TIMEOUT" });
  });

  test("rejects missing credentials with a configuration error", async () => {
    const client = createLlmClient(
      { ...config, apiKey: "" },
      (async () => new Response("{}")) as unknown as typeof fetch
    );

    await expect(
      client.complete({ systemPrompt: "s", userPrompt: "u" })
    ).rejects.toBeInstanceOf(LlmClientError);
    await expect(
      client.complete({ systemPrompt: "s", userPrompt: "u" })
    ).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });
  });

  test("reads Groq configuration from GROQ_* environment variables", () => {
    const resolved = getLlmConfigFromEnv({
      GROQ_API_KEY: "gsk_test",
      LLM_TIMEOUT_MS: "12000",
    });
    expect(resolved).toEqual({
      apiKey: "gsk_test",
      baseUrl: GROQ_BASE_URL,
      model: GROQ_DEFAULT_MODEL,
      timeoutMs: 12000,
    });
    expect(resolved.baseUrl).toBe("https://api.groq.com/openai/v1");
    expect(resolved.model).toBe("openai/gpt-oss-120b");
  });

  test("uses Groq defaults for LLM_API_KEY and lets explicit LLM_* values override GROQ_*", () => {
    const defaultResolved = getLlmConfigFromEnv({
      LLM_API_KEY: "llm-key",
    });
    expect(defaultResolved).toEqual({
      apiKey: "llm-key",
      baseUrl: GROQ_BASE_URL,
      model: GROQ_DEFAULT_MODEL,
      timeoutMs: 30000,
    });

    const overridden = getLlmConfigFromEnv({
      LLM_API_KEY: "llm-key",
      LLM_BASE_URL: "https://override.example.test/openai/v1/",
      LLM_MODEL: "override-model",
      GROQ_API_KEY: "gsk_test",
      GROQ_BASE_URL: "https://groq.example.test/openai/v1",
      GROQ_MODEL: "groq-model",
    });
    expect(overridden).toEqual({
      apiKey: "llm-key",
      baseUrl: "https://override.example.test/openai/v1/",
      model: "override-model",
      timeoutMs: 30000,
    });

    const groqSpecific = getLlmConfigFromEnv({
      GROQ_API_KEY: "gsk_test",
      GROQ_BASE_URL: "https://groq.example.test/openai/v1",
      GROQ_MODEL: "groq-model",
    });
    expect(groqSpecific).toEqual({
      apiKey: "gsk_test",
      baseUrl: "https://groq.example.test/openai/v1",
      model: "groq-model",
      timeoutMs: 30000,
    });
  });

  test("keeps OpenAI fallback configuration when only OPENAI_* variables are set", () => {
    const resolved = getLlmConfigFromEnv({
      OPENAI_API_KEY: "env-key",
      OPENAI_BASE_URL: "https://env.example.test/v1",
      OPENAI_MODEL: "env-model",
      LLM_TIMEOUT_MS: "12000",
    });
    expect(resolved).toEqual({
      apiKey: "env-key",
      baseUrl: "https://env.example.test/v1",
      model: "env-model",
      timeoutMs: 12000,
    });

    const openaiDefaults = getLlmConfigFromEnv({
      OPENAI_API_KEY: "env-key",
    });
    expect(openaiDefaults).toEqual({
      apiKey: "env-key",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      timeoutMs: 30000,
    });
  });
});
