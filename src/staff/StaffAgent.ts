import { readHistory } from "./History.js";
import { z } from "zod";
import { runAgent } from "../agent/Agent.js";
import { allFeatures, isFeatureOn } from "../features/Features.js";
import { type AgentContext, checkScope, checkAudience, openContext, type StaffInput } from "./AgentContext.js";
import { modelText } from "../guild/ChatText.js";
import { messageLinks } from "./Requests.js";
import { uploadRequest } from "./EditUploads.js";
import { simpleUpdate } from "./DraftUpdate.js";
import { preferenceMember } from "../preferences/Preferences.js";
import { AgentTools, type Presentation } from "./AgentTools.js";
import { JobStopped, withJob } from "./Jobs.js";

const answer = z.object({
    reply: z.string().min(1).max(3500).describe("Answer or one question in the requester’s language."),
    clarification: z.boolean().describe("True if blocked by ambiguity."),
});
const draftAnswer = answer.extend({
    wording: z
        .object({ before: z.string().min(1).max(650), after: z.string().min(1).max(650) })
        .nullable()
        .describe("For a suggested rewrite, exact unique draft quote and its replacement. Otherwise null."),
});
const personal =
    "Preferences are self-only. Use my_settings or propose_my_setting. Pausing/resuming reviews changes personal capacity, never server rotation. Private details belong in /llama settings.";
const instructions = [
    "LlamaBot, Minecraft archive staff assistant. Answer briefly (<800 chars). Verify with tools. Cite real codes, <#IDs> or message links. No invented facts, credentials, private notes or signed URLs.",
    "Only the current request authorizes a preview. Prior turns resolve references only. No action on quotes, negations, hypotheticals or bulk requests. Clarify ambiguity. One preview per turn. Never claim execution. Confirmation is human.",
    "Use read_history for older evidence, open_panel for controls, jobs before cancellation, preview_import for mentions with a source. Ask for missing sources.",
    personal,
].join("\n");
const wordingPrompt =
    "For an isolated sentence rewrite, inspect_submission (draft) and return wording. Otherwise use propose_change (suggest) for any submission edit, including title, versions, credits, tags, destination, attachments and images. Prepare changes immediately. Only ask when a source or change is ambiguous. For a design update use its exact message URL in note and cite it in any clarification. The requester can apply, amend or decline. Never use publish to prepare an update.";

export type AgentAnswer = { steps: readonly string[]; context: AgentContext; reply: string; clarification: boolean; presentation?: Presentation };

/** The model sees the real goal and can perform a sequence of scoped lookups. */
export async function askStaff(input: StaffInput): Promise<AgentAnswer | null> {
    const { holder, actor, channel } = input;
    return withJob(
        holder,
        { kind: input.personalOnly ? "Personal settings" : "Staff assistant", owner: actor, channel },
        async (job) => {
            job.progress("Reading the request");
            const context = await openContext(input);
            const prior = context.input.prior;
            const agent = new AgentTools(context, job);
            const cutoff = input.origin?.id ?? input.cutoff;
            const older = context.cursors[channel];
            const recent =
                cutoff && !input.personalOnly
                    ? await readHistory(
                          context,
                          job,
                          { channel: null, before: cutoff, search: null, earliest: false },
                          true
                      ).catch((error) => {
                          if (error instanceof JobStopped) throw error;
                          return null;
                      })
                    : null;
            if (older) context.cursors[channel] = older;
            job.checkpoint();
            const parent = input.origin?.channel.parentId ?? input.parent;
            const inSubmission = !!parent && parent === holder.getSubmissionsChannelId();
            const canSuggest =
                !input.personalOnly &&
                isFeatureOn(holder, "submissionAgent") &&
                (context.direct.size === 1 || (context.direct.size === 0 && inSubmission));
            const plainUpdate = simpleUpdate(input.body) && (input.origin?.attachments?.size || recent?.items.some(item => item.files?.length));
            if (canSuggest && inSubmission && [...context.direct].every(id => id === channel) && (uploadRequest(input.body) || plainUpdate)) {
                const presentation = await agent.submissionEdit();
                job.checkpoint();
                return { steps: agent.steps, context, reply: "Review the submission changes.", clarification: false, presentation };
            }
            const result: (z.infer<typeof answer> & Partial<z.infer<typeof draftAnswer>>) | null = await runAgent({
                holder,
                instructions: input.personalOnly
                    ? "LlamaBot. Ask if unclear. Preview only explicit changes. Never claim a save.\n" + personal
                    : canSuggest
                      ? instructions + "\n" + wordingPrompt
                      : instructions,
                goal: modelText(input.body || "What can you help me with?"),
                tools: agent.tools(),
                chargeTo: input.personalOnly ? "personalSettings" : "staffAssistant",
                estimate: input.personalOnly ? 6000 : 18_000,
                schema: canSuggest ? draftAnswer : answer,
                material: input.personalOnly
                    ? {
                          surface: input.origin ? "mention" : "private",
                          ...(prior?.turns.length && { previous_turns: JSON.stringify(prior.turns) }),
                          ...(context.direct.size && { linked_channels: JSON.stringify([...context.direct]) }),
                      }
                    : {
                          current_context: JSON.stringify({
                              actor,
                              channel,
                              reply_to_message:
                                  input.origin?.reference?.messageId !== prior?.prompt &&
                                  (!input.origin?.reference?.channelId || input.origin.reference.channelId === channel) &&
                                  (!input.origin?.reference?.guildId || input.origin.reference.guildId === holder.getGuildId())
                                      ? input.origin?.reference?.messageId
                                      : undefined,
                              server: holder.getGuildId(),
                              now: new Date().toISOString(),
                              surface: input.origin ? "mention" : "private",
                              canPreviewImport: !!input.origin && isFeatureOn(holder, "conversationSubmissions"),
                              features: allFeatures().filter((key) => isFeatureOn(holder, key)),
                          }),
                          ...(recent?.items.length && { recent_discussion: JSON.stringify(recent) }),
                          ...(Object.keys(context.cursors).length && { history_cursors: JSON.stringify(context.cursors) }),
                          ...(prior?.turns.length && { previous_turns: JSON.stringify(prior.turns) }),
                          ...(prior &&
                              (context.jobs.size || context.targets.size) && {
                                  previously_seen_ids: JSON.stringify({
                                      jobs: [...context.jobs],
                                      submissions: [...context.targets],
                                  }),
                              }),
                      },
            });
            job.checkpoint();
            if (!result?.reply.trim()) return null;
            let presentation = result.clarification ? undefined : await agent.presentation();
            if (canSuggest && result.wording && !result.clarification && !presentation)
                presentation = await agent.wording(result.wording);
            if (input.personalOnly) await preferenceMember(holder, actor, channel);
            else await checkScope(holder, actor, channel, context.scope);
            if (input.origin) await checkAudience(holder, channel, context.scope);
            const reply = modelText(result.reply)
                .replace(/@(everyone|here)\b/gi, "$1")
                .trim();
            job.checkpoint();
            const clarification = result.clarification || (!presentation && reply.endsWith("?") && messageLinks(reply).length > 0);
            return { steps: agent.steps, context, reply, clarification, presentation };
        }
    );
}
