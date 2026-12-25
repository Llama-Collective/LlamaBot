import fs from "fs/promises";
import { Attachment } from "../submissions/Attachment.js";
import { Author } from "../submissions/Author.js";
import { safeJoinPath } from "../utils/SafePath.js";

export type ArchiveComment = {
    id: string; // Unique identifier for the comment
    sender: Author;
    content: string; // The content of the comment
    attachments: Attachment[]; // List of attachments associated with the comment
    timestamp: number; // Timestamp of when the comment was made
}

/** An entry's comments file. */
export function getCommentsFilePath(entryFolder: string): string {
    return safeJoinPath(entryFolder, 'comments.json');
}

/** Reads a comments file: null if it does not exist; any other failure (unreadable, not JSON) is thrown. */
export async function readCommentsFile(commentsFile: string): Promise<ArchiveComment[] | null> {
    try {
        return JSON.parse(await fs.readFile(commentsFile, 'utf-8')) as ArchiveComment[];
    } catch (e) {
        if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
            return null;
        }
        throw e;
    }
}
