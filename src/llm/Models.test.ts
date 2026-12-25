import assert from "node:assert/strict";
import { test } from "node:test";
import { MODEL_ROLES, MODEL_ROLE_NAMES, Models, defaultModelIds, resolveModelIds } from "./Models.js";

const TODAY = { extraction: "gpt-6-luna", chatComplex: "gpt-6.1-sol", chatFast: "gpt-6.1-terra", thanks: "gpt-6-luna", agent: "gpt-6.1-terra" };

function collect(): { warn: (message: string) => void; warnings: string[] } {
    const warnings: string[] = [];
    return { warn: message => { warnings.push(message); }, warnings };
}

test("with nothing configured every role uses the model it always used", () => {
    assert.deepEqual(defaultModelIds(), TODAY);
    const { warn, warnings } = collect();
    assert.deepEqual(resolveModelIds(undefined, {}, warn), TODAY);
    assert.deepEqual(warnings, []);
    assert.deepEqual(MODEL_ROLE_NAMES, Object.keys(TODAY));
    for (const role of MODEL_ROLE_NAMES) assert.equal(MODEL_ROLES[role].defaultModel, TODAY[role]);
});

test("secrets.json models override the defaults; the environment overrides both", () => {
    const { warn, warnings } = collect();
    const ids = resolveModelIds(
        { chatFast: " gpt-x ", thanks: "gpt-y" },
        { LLAMABOT_MODEL_THANKS: "gpt-z", LLAMABOT_MODEL_EXTRACTION: "gpt-w", UNRELATED: "1" },
        warn,
    );
    assert.deepEqual(ids, { extraction: "gpt-w", chatComplex: "gpt-6.1-sol", chatFast: "gpt-x", thanks: "gpt-z", agent: "gpt-6.1-terra" });
    assert.deepEqual(warnings, []);
});

test("bad model configuration is reported and ignored", () => {
    const { warn, warnings } = collect();
    const ids = resolveModelIds({ chatFast: "", thanks: 5, nonsense: "gpt-q" }, { LLAMABOT_MODEL_CHAT_COMPLEX: "  " }, warn);
    assert.deepEqual(ids, TODAY);
    assert.equal(warnings.length, 4);
    const notObject = collect();
    assert.deepEqual(resolveModelIds(["gpt-q"], {}, notObject.warn), TODAY);
    assert.deepEqual(resolveModelIds("gpt-q", {}, notObject.warn), TODAY);
    assert.equal(notObject.warnings.length, 2);
});

test("without an API key there is no client; with one each role gets its model", () => {
    assert.equal(Models.none().client(), null);
    assert.equal(Models.fromConfig({}, {}).client(), null);
    const models = Models.fromConfig({ openAIApiKey: "test-key-not-used", models: { chatComplex: "gpt-custom" } }, {});
    const client = models.client();
    assert.ok(client);
    assert.equal(client.model("extraction").modelId, "gpt-6-luna");
    assert.equal(client.model("chatComplex").modelId, "gpt-custom");
    assert.equal(client.model("chatFast").modelId, "gpt-6.1-terra");
    assert.equal(client.model("thanks").modelId, "gpt-6-luna");
    assert.deepEqual(models.overrides(), [{ role: "chatComplex", model: "gpt-custom" }]);
    assert.deepEqual(Models.fromConfig({ openAIApiKey: "test-key-not-used" }, {}).overrides(), []);
});
