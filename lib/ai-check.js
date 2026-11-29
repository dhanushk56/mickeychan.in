import { typeMeta } from "@/lib/form-builder/schema";

// The check runs inside the submission request, so it has a hard ceiling and it
// never blocks the save. An application is not lost because a model was slow or down.
const TIMEOUT_MS = 20000;
const MAX_ANSWERS = 12;
const MAX_ANSWER_CHARS = 2200;
const MIN_ANSWER_CHARS = 40;
const MAX_SUMMARY_CHARS = 900;
const MAX_NOTE_CHARS = 260;
const MAX_REPLY_TOKENS = 1600;

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

// Cheap, long-context models that hold a JSON shape. OpenRouter tries them in
// this order and moves on when one errors, is rate-limited or refuses.
const DEFAULT_MODELS = [
  "~anthropic/claude-haiku-latest",
  "openai/gpt-5.4-nano",
  "~deepseek/deepseek-flash-latest",
];

const SYSTEM_PROMPT = `You score how likely job application answers were written with an AI assistant, then summarize them for the people reviewing.

How to score:
- Judge the wording only. Short sentences, plain English, typos and grammar from translating are not AI signals. Even paragraphs, tidy three-part lists, generic praise of the team and answers that restate the question are.
- 0 to 25 reads hand-written. 40 to 60 is ambiguous. 75 and up reads machine-written. Do not sit on 50 when the writing gives you a reason to move.
- Score every answer, then score the application as a whole. The overall score is your read of the whole application, not the average of the parts.

How to write:
- The summary tells a reviewer what this person says, how specific it is, and one thing worth asking them in an interview. One short paragraph.
- Each answer note says in one sentence what stands out about that answer, including whether it reads machine-written.
- Never accuse the applicant. No advice about rejecting anyone. No moral commentary.
- Plain sentences. No em dashes, no bullet lists.

Return JSON only:
{"score": 0, "summary": "", "answers": [{"id": "", "score": 0, "note": ""}]}
Use the id you were given for each answer, and score every answer in the input.`;

function apiKey() {
  return process.env.OPENROUTER_API_KEY || process.env.AI_API_KEY || "";
}

export function aiCheckEnabled() {
  return Boolean(apiKey());
}

function endpoint() {
  const base = (process.env.AI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  return `${base}/chat/completions`;
}

function modelChain() {
  const configured = [
    process.env.AI_MODEL,
    ...String(process.env.AI_FALLBACK_MODELS || "").split(","),
  ]
    .map((entry) => String(entry || "").trim())
    .filter(Boolean);
  return [...new Set(configured.length > 0 ? configured : DEFAULT_MODELS)];
}

function plainText(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Text answers only. Picks, scales, signatures and uploads say nothing about how
// an answer was written, and a line or two gives a model nothing to read.
export function answersToCheck(form, responses) {
  const found = [];
  for (const section of form?.sections || []) {
    for (const question of section.questions || []) {
      if (typeMeta(question.type).kind !== "text") continue;
      const text = plainText(responses?.[question.id]);
      if (text.length < MIN_ANSWER_CHARS) continue;
      found.push({
        id: question.id,
        title: question.title || "Untitled question",
        text: text.slice(0, MAX_ANSWER_CHARS),
      });
    }
  }

  // A long form is cut down to its most substantial answers, then put back in
  // the order the applicant wrote them.
  if (found.length <= MAX_ANSWERS) return found;
  const keep = new Set(
    [...found]
      .sort((a, b) => b.text.length - a.text.length)
      .slice(0, MAX_ANSWERS)
      .map((answer) => answer.id)
  );
  return found.filter((answer) => keep.has(answer.id));
}

function scoreOf(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(100, Math.round(number)));
}

function parseJson(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

function normalizeCheck(raw, answers, model) {
  if (!raw || typeof raw !== "object") return null;

  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  const scored = (Array.isArray(raw.answers) ? raw.answers : [])
    .map((entry) => {
      const question = byId.get(entry?.id);
      const score = scoreOf(entry?.score);
      if (!question || score === null) return null;
      return {
        id: question.id,
        title: question.title,
        score,
        note: String(entry?.note ?? "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, MAX_NOTE_CHARS),
      };
    })
    .filter(Boolean);

  // A response with no usable per-answer scores is not worth showing anyone.
  if (scored.length === 0) return null;

  const overall =
    scoreOf(raw.score) ??
    Math.round(scored.reduce((sum, answer) => sum + answer.score, 0) / scored.length);

  return {
    score: overall,
    summary: String(raw.summary ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_SUMMARY_CHARS),
    answers: scored,
    model,
    checkedAt: new Date().toISOString(),
  };
}

function failure(error) {
  return { check: null, error };
}

function providerMessage(body) {
  try {
    const parsed = JSON.parse(body);
    const message = parsed?.error?.message || parsed?.error;
    return typeof message === "string" ? message.trim() : "";
  } catch {
    return "";
  }
}

// Always answers with { check, error }. The reason is kept, not swallowed, so the
// console can say why an application has no score instead of showing a blank.
export async function analyzeSubmission(form, responses) {
  if (!aiCheckEnabled()) return failure("No OpenRouter key on this deployment.");

  const answers = answersToCheck(form, responses);
  if (answers.length === 0) return failure("No text answers long enough to score.");

  const [primary, ...fallbacks] = modelChain();
  const site = (process.env.SITE_URL || "https://mickeychan.in").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(endpoint(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey()}`,
        "HTTP-Referer": site,
        "X-OpenRouter-Title": "mickeychan.in",
      },
      body: JSON.stringify({
        model: primary,
        // Anything after the first model is a fallback. Leaving provider.sort and
        // provider.order out keeps OpenRouter's own routing, which picks the best
        // provider on measured price, speed and reliability, then retries the next
        // ranked one. allow_fallbacks is its default, written down so it stays.
        ...(fallbacks.length > 0 ? { models: fallbacks } : {}),
        provider: { allow_fallbacks: true },
        max_tokens: MAX_REPLY_TOKENS,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              answers: answers.map((answer) => ({
                id: answer.id,
                question: answer.title,
                answer: answer.text,
              })),
            }),
          },
        ],
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const detail = providerMessage(body);
      const error = `OpenRouter answered ${response.status}${detail ? `: ${detail}` : ""}`.slice(0, 300);
      console.warn(`[ai-check] ${error}`);
      return failure(error);
    }

    const data = await response.json();
    if (data?.error) {
      const error = String(data.error.message || "OpenRouter returned an error.").slice(0, 300);
      console.warn(`[ai-check] ${error}`);
      return failure(error);
    }

    // OpenRouter reports which model actually answered, which is not always the
    // first one on the list.
    const used = typeof data?.model === "string" && data.model ? data.model : primary;
    const check = normalizeCheck(parseJson(data?.choices?.[0]?.message?.content), answers, used);
    if (!check) {
      console.warn("[ai-check] reply did not contain usable scores");
      return failure("The reply did not contain usable scores.");
    }
    return { check, error: "" };
  } catch (error) {
    const message =
      error?.name === "AbortError"
        ? `No answer from OpenRouter within ${Math.round(TIMEOUT_MS / 1000)} seconds.`
        : String(error?.message || "The request failed.");
    console.warn(`[ai-check] ${message}`);
    return failure(message.slice(0, 300));
  } finally {
    clearTimeout(timer);
  }
}
