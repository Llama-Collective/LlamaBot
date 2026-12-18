
export type PublishCommitMessage = {
    message?: string;
    detailedDescription?: string;
}

/**
 * What the editor sees after publishing directly (/editorpowers publish), before it is cut to Discord's 2000
 * characters: who published, where, a note when it was locked against republishing, and the summary and details.
 */
export function publishedAnnouncement(userId: string, silent: boolean, threadURL: string | undefined, isLocked: boolean, details: PublishCommitMessage): string {
    const message = `<@${userId}> published the submission${silent ? ' silently' : ''}! ${threadURL}`;
    const lockNote = isLocked ? `\nNote: The submission has been locked to prevent republishing. Please contact an editor/endorser if it needs to be republished.` : '';

    const commitMessage = details.message ? `\nSummary: ${details.message}` : '';
    const detailedMessage = details.detailedDescription ? `\nDetails:\n${details.detailedDescription}` : '';
    return message + lockNote + commitMessage + detailedMessage;
}
