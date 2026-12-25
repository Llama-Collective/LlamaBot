import { createOpenAI, type OpenAIProvider } from "@ai-sdk/openai";

/**
 * The one place the bot's language models come from. Each call names a role (what it needs a model for); the model id
 * for a role comes from configuration, else the role's default, which is the id that call always used.
 *
 * Configuration, highest first:
 * - the environment variable named by the role (e.g. `LLAMABOT_MODEL_CHAT_FAST=gpt-6.1-terra`), per bot instance;
 * - `models` in secrets.json, an object from role name to model id (`{ "models": { "chatFast": "gpt-6.1-terra" } }`);
 * - the default below.
 * A value that is not a non-empty string, or a role name that is not listed here, is reported and ignored.
 */
export const MODEL_ROLES = {
    /** Reads a submission into its structured records (LLMQueue, falling back to the local model). */
    extraction: { defaultModel: "gpt-6-luna", env: "LLAMABOT_MODEL_EXTRACTION" },
    /** The chat AI for conflicting or high-risk questions ("who is right", "is this true", "translate"). */
    chatComplex: { defaultModel: "gpt-6.1-sol", env: "LLAMABOT_MODEL_CHAT_COMPLEX" },
    /** The chat AI for every other message. */
    chatFast: { defaultModel: "gpt-6.1-terra", env: "LLAMABOT_MODEL_CHAT_FAST" },
    /** Works out whom a thank-you message thanks. */
    thanks: { defaultModel: "gpt-6-luna", env: "LLAMABOT_MODEL_THANKS" },
    /** LlamaBot's submission agent and the guide agent (plan §16.7): proposals, summaries, labels, drafts. */
    agent: { defaultModel: "gpt-6.1-terra", env: "LLAMABOT_MODEL_AGENT" },
} as const;

export type ModelRole = keyof typeof MODEL_ROLES;

export const MODEL_ROLE_NAMES = Object.keys(MODEL_ROLES) as ModelRole[];

export type ModelIds = Readonly<Record<ModelRole, string>>;

/** The model ids in effect with no configuration. */
export function defaultModelIds(): ModelIds {
    return complete({});
}

/** Every role's id: the given one, else the default. */
function complete(ids: Partial<Record<ModelRole, string>>): ModelIds {
    const pick = (role: ModelRole): string => ids[role] ?? MODEL_ROLES[role].defaultModel;
    return {
        extraction: pick("extraction"),
        chatComplex: pick("chatComplex"),
        chatFast: pick("chatFast"),
        thanks: pick("thanks"),
        agent: pick("agent"),
    };
}

function isModelRole(name: string): name is ModelRole {
    return Object.prototype.hasOwnProperty.call(MODEL_ROLES, name);
}

function configuredId(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const id = value.trim();
    return id.length > 0 ? id : undefined;
}

/**
 * The model id for each role: the environment over secrets.json's `models` over the defaults. `configured` is the
 * `models` value as read from secrets.json (anything; only an object of role names to strings is used).
 */
export function resolveModelIds(
    configured: unknown,
    env: Readonly<Record<string, string | undefined>>,
    warn: (message: string) => void = console.warn,
): ModelIds {
    const ids: Partial<Record<ModelRole, string>> = {};
    if (configured !== undefined) {
        if (typeof configured !== "object" || configured === null || Array.isArray(configured)) {
            warn("secrets.json `models` is not an object of role names to model ids; using the default models.");
        } else {
            for (const [name, value] of Object.entries(configured)) {
                if (!isModelRole(name)) {
                    warn(`secrets.json \`models\` names an unknown role "${name}" (known: ${MODEL_ROLE_NAMES.join(", ")}); ignored.`);
                    continue;
                }
                const id = configuredId(value);
                if (id === undefined) {
                    warn(`secrets.json \`models.${name}\` is not a model id; using ${MODEL_ROLES[name].defaultModel}.`);
                    continue;
                }
                ids[name] = id;
            }
        }
    }
    for (const role of MODEL_ROLE_NAMES) {
        const variable = MODEL_ROLES[role].env;
        const raw = env[variable];
        if (raw === undefined) continue;
        const id = configuredId(raw);
        if (id === undefined) {
            warn(`${variable} is empty; ignored.`);
            continue;
        }
        ids[role] = id;
    }
    return complete(ids);
}

function roleModels(provider: OpenAIProvider, ids: ModelIds) {
    return {
        /** The language model for a role. */
        model: (role: ModelRole) => provider(ids[role]),
    };
}

/** The models of a configured provider. */
export type RoleModels = ReturnType<typeof roleModels>;

/** The bot's language models: a provider (when its API key is configured) and the model id for each role. */
export class Models {
    private readonly models: RoleModels | null;

    private constructor(provider: OpenAIProvider | null, readonly ids: ModelIds) {
        this.models = provider ? roleModels(provider, ids) : null;
    }

    /** No provider: every model call is unavailable (what the bot has before it reads its secrets). */
    static none(): Models {
        return new Models(null, defaultModelIds());
    }

    /**
     * The provider for the OpenAI API key, if there is one, and the model ids from `models` and the environment.
     * `config` is what secrets.json holds.
     */
    static fromConfig(
        config: { readonly openAIApiKey?: string; readonly models?: unknown },
        env: Readonly<Record<string, string | undefined>> = process.env,
        warn: (message: string) => void = console.warn,
    ): Models {
        const provider = config.openAIApiKey ? createOpenAI({ apiKey: config.openAIApiKey }) : null;
        return new Models(provider, resolveModelIds(config.models, env, warn));
    }

    /** The models, or null when no provider is configured (callers then skip the call or use their fallback). */
    client(): RoleModels | null {
        return this.models;
    }

    /** The roles whose model is not the default, for the startup log. */
    overrides(): { role: ModelRole; model: string }[] {
        return MODEL_ROLE_NAMES
            .filter(role => this.ids[role] !== MODEL_ROLES[role].defaultModel)
            .map(role => ({ role, model: this.ids[role] }));
    }
}
