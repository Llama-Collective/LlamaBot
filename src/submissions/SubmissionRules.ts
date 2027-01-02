import type { Author, DiscordAuthor } from "./Author.js";
import { SubmissionStatus } from "./SubmissionStatus.js";
import { SubmissionTagNames } from "./SubmissionTags.js";
import { isDiscordAuthor } from "../utils/AuthorUtils.js";

export function isOpenStatus(status: string): boolean {
    return status === SubmissionStatus.NEW || status === SubmissionStatus.NEED_ENDORSEMENT || status === SubmissionStatus.WAITING;
}

/** Publishing ends editorial review. A retracted design can still be tested
 * while its author fixes it for republication. Only rejection freezes testing. */
export function isTestingStatus(status: string): boolean {
    return isOpenStatus(status) || status === SubmissionStatus.ACCEPTED || status === SubmissionStatus.RETRACTED;
}

/** The rules of a submission's flow, as pure functions of its settings (SubmissionFlow applies them). */

/** The settings every submission needs before it can be reviewed or published (null: not chosen yet). */
export type RequiredSettings = {
    authors: Author[] | null;
    archiveChannelId: string;
    tags: unknown[] | null;
    images: unknown[] | null;
    attachments: unknown[] | null;
};

/** Whether authors, archive channel, tags, images and attachments have all been chosen (an empty list counts). */
export function hasRequiredSettings(settings: RequiredSettings): boolean {
    return !(settings.authors === null || !settings.archiveChannelId || settings.tags == null || settings.images === null || settings.attachments === null);
}

/** The endorsements that count: all of them, or only those by non-authors when self-endorsement is disallowed. */
export function countedEndorsers(endorsers: DiscordAuthor[], authors: Author[] | null, selfEndorsementDisallowed: boolean): DiscordAuthor[] {
    if (!selfEndorsementDisallowed) {
        return endorsers;
    }
    const authorIds = (authors || []).filter(isDiscordAuthor).map(a => a.id);
    return endorsers.filter(endorser => !authorIds.includes(endorser.id));
}

/** The status forum tags a submission's thread carries for its status, lock and hold, in this order. */
export function statusTagNames(status: SubmissionStatus, isLocked: boolean, isOnHold: boolean): string[] {
    const newTagNames = [];

    switch (status) {
        case SubmissionStatus.NEW:
            newTagNames.push(SubmissionTagNames.NEW);
            break;
        case SubmissionStatus.WAITING:
            newTagNames.push(SubmissionTagNames.WAITING_FOR_PUBLICATION);
            break;
        case SubmissionStatus.ACCEPTED:
            newTagNames.push(SubmissionTagNames.PUBLISHED);
            break;
        case SubmissionStatus.RETRACTED:
            newTagNames.push(SubmissionTagNames.RETRACTED);
            break;
        case SubmissionStatus.REJECTED:
            newTagNames.push(SubmissionTagNames.REJECTED);
            break;
        case SubmissionStatus.NEED_ENDORSEMENT:
            newTagNames.push(SubmissionTagNames.NEED_ENDORSEMENT);
            break;
    }

    if (isLocked) {
        newTagNames.push(SubmissionTagNames.LOCKED);
    }
    if (isOnHold) {
        newTagNames.push(SubmissionTagNames.ON_HOLD);
    }
    return newTagNames;
}

/**
 * The status a submission moves to when its panel is refreshed: a new or waiting submission that is complete but
 * lacks endorsements needs endorsement; a new or endorsement-waiting one that is publishable waits for publication.
 * Null when it stays as it is.
 */
export function nextStatus(status: SubmissionStatus, publishableWithoutEndorsers: boolean, publishable: boolean): SubmissionStatus | null {
    if (publishableWithoutEndorsers && !publishable) {
        if (status === SubmissionStatus.NEW || status === SubmissionStatus.WAITING) {
            return SubmissionStatus.NEED_ENDORSEMENT;
        }
    } else if (publishable) {
        if (status === SubmissionStatus.NEW || status === SubmissionStatus.NEED_ENDORSEMENT) {
            return SubmissionStatus.WAITING;
        }
    }
    return null;
}
