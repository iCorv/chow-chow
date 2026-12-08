/**
 * A language model for tests that answers a structured request with whatever `answer`
 * makes of the prompt's user text.
 */
import { MockLanguageModelV4 } from "ai/test";

export function fakeJsonModel(answer: (userText: string) => unknown) {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      const userText = options.prompt
        .filter((message) => message.role === "user")
        .flatMap((message) =>
          message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
        )
        .join("\n");

      return {
        content: [{ type: "text", text: JSON.stringify(answer(userText)) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 10, text: 10, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
}
