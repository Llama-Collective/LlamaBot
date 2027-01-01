import type { GuildHolder } from "../GuildHolder.js";

/** Opting out affects both automatic and staff-made picks. The editor can still volunteer. */
export async function acceptsAssignments(holder:GuildHolder,id:string) {
    return holder.getUserManager().getUserData(id).then(data=>!data?.doNotContact,()=>false);
}
