import { Snowflake } from "discord.js"
import { StyleInfo, SubmissionRecords } from "../utils/MarkdownUtils.js";
import { Reference } from "../utils/ReferenceUtils.js";
import type { RevisionSource } from "./SubmissionState.js";

export enum RevisionType {
    /**
     * This is created by an LLM at the start of a submission.
     */
    Initial = "initial",

    /**
     * This is created by a user manually editing a submission.
     */
    Manual = "manual",

    /**
     * This is created by an LLM when a user requests a revision.
     */
    LLM = "llm",
}

export type Revision = {
    /** In memory this is the edit token. The compatibility file keeps the stable storage id. */
    id: Snowflake;
    messageIds: Snowflake[];
    type: RevisionType;

    /** Expected edit token on input. New saves store null. Legacy files can refer to an earlier draft. */
    parentRevision: Snowflake | null;
    timestamp: number;

    records: SubmissionRecords;
    styles: Record<string, StyleInfo>;
    references: Reference[];

    /** Who made it (absent on revisions made before plan §16.7, and when the bot made it on its own). */
    by?: Snowflake;
    /** One line saying what changed (decision 65). */
    summary?: string;
    /** How it came to be. */
    source?: RevisionSource;
}

export type TempRevisionData = {
    name: string;
    minecraftVersion: string;
    authors: string[];
}

export type RevisionReference = {
    id: Snowflake;
    isCurrent: boolean;
    /** Present on the single replaceable file. Older references have only id and isCurrent. */
    editId?: Snowflake;
}
