import type { AnyThreadChannel } from "discord.js";

/** Temporarily open an archived thread for a write. Restore it even if Discord rejects the edit. */
export async function withOpenThread<T>(
    thread: Pick<AnyThreadChannel, "archived" | "setArchived">,
    work: (wasArchived: boolean) => Promise<T>,
): Promise<T> {
    const wasArchived = !!thread.archived;
    if (wasArchived) await thread.setArchived(false);
    try {
        return await work(wasArchived);
    } finally {
        if (wasArchived) await thread.setArchived(true);
    }
}
