import { z } from "zod";
import { MessageFlags, type Message } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { runAgent } from "../agent/Agent.js";
import { modelText } from "../guild/ChatText.js";
import { Notifier } from "../notify/Notifier.js";
import { freshStaff, noPings } from "./Access.js";
import { JobStopped } from "./Jobs.js";

const intent = z.object({operation: z.enum(["submit", "preview", "edit", "create", "cancel", "jobs", "stop", "other"])});

/** Older conversation and job commands have exact range and permission rules.
 * The model interprets the current mention. It cannot choose any arguments,
 * start an unrequested operation or replace an explicit confirmation. */
export async function confirmMentionIntent(holder: GuildHolder, message: Message<true>, body: string,
    operation: Exclude<z.infer<typeof intent>["operation"], "other">) {
    const content = message.content, edited = message.editedTimestamp;
    const reply = async (text: string) => {
        await Notifier.reply("command-output", message, {
            content: text, flags: [MessageFlags.SuppressNotifications], allowedMentions: noPings,
        }).catch(() => {});
        return false;
    };
    if (!await freshStaff(holder, message.author.id)) return reply("Only editors, moderators and admins can do that.");
    const active = ["edit", "create", "cancel"].includes(operation);
    try {
        const choice = await runAgent({
            holder, chargeTo: operation === "jobs" || operation === "stop" ? "staffAssistant" : "conversationSubmissions",
            schema: intent, estimate: 1800, goal: modelText(body, 2000),
            instructions: "Identify the current Discord request. submit makes one submission from a conversation, preview plans a history import or multi-source submission, edit revises or navigates an existing import preview, create explicitly approves creating selected drafts from that preview, cancel cancels the import. jobs lists or inspects work, stop explicitly cancels a job. Return other for ambiguity, quotes, questions about consequences or negation. Never infer approval.",
            material: {context: active ? "An import preview is open." : operation === "preview" ? "The requested source requires an import preview." : "No import preview."},
        });
        if (!choice) return reply("I couldn’t reach the assistant. Nothing was changed. Please try again.");
        if (choice.operation !== operation) return reply("I’m unsure which operation you meant. Please make one explicit request.");
        if (message.content !== content || message.editedTimestamp !== edited)
            return reply("The request changed. Please send it again.");
        return true;
    } catch (error) {
        if (error instanceof JobStopped) return false;
        return reply("I couldn’t check that request. Nothing was changed.");
    }
}
