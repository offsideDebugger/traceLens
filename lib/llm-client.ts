export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b";
export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const OPENAI_DEFAULT_MODEL = "gpt-4o-mini";

// Groq is the default provider. OpenAI settings remain supported as fallbacks.
export const DEFAULT_LLM_BASE_URL = GROQ_BASE_URL;
export const DEFAULT_LLM_MODEL = GROQ_DEFAULT_MODEL;
export const DEFAULT_LLM_TIMEOUT_MS = 30000;

export type LlmErrorCode =
  | "AI_NOT_CONFIGURED"
  | "LLM_TIMEOUT"
  | "LLM_PROVIDER_ERROR";

export class LlmClientError extends Error {
  readonly code: LlmErrorCode;
  readonly status: number | null;

  constructor(code: LlmErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = "LlmClientError";
    this.code = code;
    this.status = status;
  }
}

export function isLlmClientError(error: unknown): error is LlmClientError {
  return error instanceof LlmClientError;
}

export interface LlmClientConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
}

export interface LlmCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
}

export interface LlmClient {
  complete(request: LlmCompletionRequest): Promise<string>;
}

function firstNonEmpty(...values: (string | undefined)[]): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return "";
}

/**
 * Resolves provider configuration. Explicit `LLM_*` values take precedence,
 * then Groq-specific vars (`GROQ_API_KEY`/`GROQ_BASE_URL`/`GROQ_MODEL`), then
 * OpenAI vars. When only an OpenAI key is configured, OpenAI defaults are used;
 * otherwise Groq is the default provider.
 */
export function getLlmConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): LlmClientConfig {
  const explicitKey = firstNonEmpty(env.LLM_API_KEY);
  const groqKey = firstNonEmpty(env.GROQ_API_KEY);
  const openaiKey = firstNonEmpty(env.OPENAI_API_KEY);

  const apiKey = firstNonEmpty(explicitKey, groqKey, openaiKey);
  const usingOpenAiDefaults = !explicitKey && !groqKey && Boolean(openaiKey);

  const providerBaseUrl = usingOpenAiDefaults
    ? firstNonEmpty(env.OPENAI_BASE_URL)
    : firstNonEmpty(env.GROQ_BASE_URL);
  const providerModel = usingOpenAiDefaults
    ? firstNonEmpty(env.OPENAI_MODEL)
    : firstNonEmpty(env.GROQ_MODEL);
  const defaultBaseUrl = usingOpenAiDefaults
    ? OPENAI_DEFAULT_BASE_URL
    : DEFAULT_LLM_BASE_URL;
  const defaultModel = usingOpenAiDefaults
    ? OPENAI_DEFAULT_MODEL
    : DEFAULT_LLM_MODEL;

  const baseUrl = firstNonEmpty(
    env.LLM_BASE_URL,
    providerBaseUrl,
    defaultBaseUrl
  );
  const model = firstNonEmpty(env.LLM_MODEL, providerModel, defaultModel);

  const parsedTimeout = Number(env.LLM_TIMEOUT_MS ?? DEFAULT_LLM_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout >= 1000
      ? Math.trunc(parsedTimeout)
      : DEFAULT_LLM_TIMEOUT_MS;

  return {
    apiKey,
    baseUrl,
    model,
    timeoutMs,
  };
}

function extractMessageContent(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }

  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }

  const first = choices[0];
  if (typeof first !== "object" || first === null) {
    return null;
  }

  const message = (first as { message?: unknown }).message;
  if (typeof message !== "object" || message === null) {
    return null;
  }

  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (
          typeof part === "object" &&
          part !== null &&
          typeof (part as { text?: unknown }).text === "string"
        ) {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("");
    return text || null;
  }

  return null;
}

/**
 * Minimal OpenAI-compatible chat-completions client using native fetch (tested
 * with Groq's `/openai/v1` endpoint). All credentials and provider details stay
 * on the server; callers receive either raw model text or a safe
 * LlmClientError.
 */
export function createLlmClient(
  config: LlmClientConfig = getLlmConfigFromEnv(),
  fetchImpl: typeof fetch = fetch
): LlmClient {
  return {
    async complete(request: LlmCompletionRequest): Promise<string> {
      if (!config.apiKey) {
        throw new LlmClientError(
          "AI_NOT_CONFIGURED",
          "AI investigation is not configured"
        );
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.timeoutMs);

      try {
        let response: Response;
        try {
          response = await fetchImpl(
            `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${config.apiKey}`,
              },
              body: JSON.stringify({
                model: config.model,
                temperature: 0.1,
                response_format: { type: "json_object" },
                messages: [
                  { role: "system", content: request.systemPrompt },
                  { role: "user", content: request.userPrompt },
                ],
              }),
              signal: controller.signal,
            }
          );
        } catch (error) {
          if (controller.signal.aborted) {
            throw new LlmClientError(
              "LLM_TIMEOUT",
              "The AI provider timed out"
            );
          }
          throw new LlmClientError(
            "LLM_PROVIDER_ERROR",
            `Could not reach the AI provider${error instanceof Error ? `: ${error.message}` : ""}`
          );
        }

        if (!response.ok) {
          throw new LlmClientError(
            "LLM_PROVIDER_ERROR",
            `AI provider returned HTTP ${response.status}`,
            response.status
          );
        }

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          if (controller.signal.aborted) {
            throw new LlmClientError(
              "LLM_TIMEOUT",
              "The AI provider timed out"
            );
          }
          throw new LlmClientError(
            "LLM_PROVIDER_ERROR",
            "AI provider returned an invalid response envelope"
          );
        }

        const content = extractMessageContent(payload);
        if (!content || content.trim().length === 0) {
          throw new LlmClientError(
            "LLM_PROVIDER_ERROR",
            "AI provider returned an empty response"
          );
        }

        return content;
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
