/** Script a model, not the SDK: the real SDK validates arguments, runs the tools and feeds observations back. */
type Step =
    | { structured: Record<string, unknown> }
    | { tool: string; input: Record<string, unknown> }
    | { reply: string; clarification?: boolean };
export function scriptedAgent(...steps: (Step | ((prompt: string) => Step))[]) {
    const prompts: string[] = [],
        available: string[][] = [];
    const model = {
        specificationVersion: "v4",
        provider: "test",
        modelId: "staff-tools",
        supportedUrls: {},
        doGenerate: async ({ prompt, tools }: { prompt: unknown; tools?: { name: string }[] }) => {
            const messages = JSON.stringify(prompt);
            prompts.push(messages);
            available.push(tools?.map((tool) => tool.name) ?? []);
            const next = steps.shift();
            if (!next) throw new Error("Unexpected model round.");
            const step = typeof next === "function" ? next(messages) : next;
            const call = "tool" in step;
            const content = call
                ? [
                      {
                          type: "tool-call",
                          toolCallId: "tool-" + prompts.length,
                          toolName: step.tool,
                          input: JSON.stringify(step.input),
                      },
                  ]
                : [
                      {
                          type: "text",
                          text: JSON.stringify("structured" in step ? step.structured : { clarification: false, wording: null, ...step }),
                      },
                  ];
            return {
                content,
                warnings: [],
                finishReason: call ? { unified: "tool-calls", raw: "tool_calls" } : { unified: "stop", raw: "stop" },
                usage: {
                    inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 30, text: 30, reasoning: 0 },
                },
            };
        },
    };
    return { prompts, available, models: { client: () => ({ model: () => model }) } };
}
