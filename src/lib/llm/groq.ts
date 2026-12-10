import Groq from "groq-sdk";
import { z } from "zod";

const globalForGroq = globalThis as unknown as {
  groqClient?: Groq;
};

export function getGroqModel(): string {
  return process.env.GROQ_MODEL?.trim() || "llama-3.3-70b-versatile";
}

export function getGroqClient(): Groq {
  if (!globalForGroq.groqClient) {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "GROQ_API_KEY is not configured. Set it in .env.local to run MetricGate LLM queries."
      );
    }
    globalForGroq.groqClient = new Groq({ apiKey });
  }
  return globalForGroq.groqClient;
}

export interface StructuredJsonOptions<TSchema extends z.ZodTypeAny> {
  systemPrompt: string;
  userPrompt: string;
  schema: TSchema;
  temperature?: number;
  maxRetries?: number;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("```")) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }
  return trimmed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRateLimitDelayMs(err: unknown): number | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }
  const status = (err as { status?: unknown }).status;
  if (status !== 429) {
    return null;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const matchSec = /try again in\s+([\d.]+)s/i.exec(msg);
  if (matchSec?.[1]) {
    return Math.min(10000, Math.ceil(Number(matchSec[1]) * 1000) + 250);
  }
  const matchMs = /try again in\s+([\d.]+)ms/i.exec(msg);
  if (matchMs?.[1]) {
    return Math.min(10000, Math.ceil(Number(matchMs[1])) + 250);
  }
  return 2000;
}

async function createCompletionWithRateLimitRetry(
  client: Groq,
  params: {
    model: string;
    temperature: number;
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  }
): Promise<string> {
  const maxRateRetries = 3;
  for (let i = 0; i <= maxRateRetries; i++) {
    try {
      const completion = await client.chat.completions.create({
        model: params.model,
        temperature: params.temperature,
        response_format: { type: "json_object" },
        messages: params.messages,
      });
      return completion.choices[0]?.message?.content ?? "";
    } catch (err) {
      const delayMs = parseRateLimitDelayMs(err);
      if (delayMs !== null && i < maxRateRetries) {
        await sleep(delayMs);
        continue;
      }
      throw err;
    }
  }
  return "";
}

export async function generateStructuredJson<TSchema extends z.ZodTypeAny>(
  options: StructuredJsonOptions<TSchema>
): Promise<z.infer<TSchema>> {
  const client = getGroqClient();
  const model = getGroqModel();
  const maxRetries = options.maxRetries ?? 2;

  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: options.systemPrompt },
    { role: "user", content: options.userPrompt },
  ];

  let lastErrorMessage = "Unknown LLM JSON failure";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const rawContent = await createCompletionWithRateLimitRetry(client, {
      model,
      temperature: options.temperature ?? 0,
      messages,
    });
    const cleaned = stripJsonFences(rawContent);

    try {
      const parsedJson: unknown = JSON.parse(cleaned);
      const validated = options.schema.safeParse(parsedJson);
      if (validated.success) {
        return validated.data;
      }
      lastErrorMessage = `Zod validation failed: ${validated.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`;
    } catch (err) {
      lastErrorMessage = `JSON parse error: ${
        err instanceof Error ? err.message : String(err)
      }`;
    }

    messages.push({ role: "assistant", content: rawContent || "{}" });
    messages.push({
      role: "user",
      content: `Your previous JSON response was invalid (${lastErrorMessage}). Return ONLY valid JSON matching the exact schema.`,
    });
  }

  throw new Error(`Groq structured JSON generation failed after retries: ${lastErrorMessage}`);
}
