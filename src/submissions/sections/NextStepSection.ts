import { submissionTurn } from "../../review/TurnSnapshot.js";
import { registerPanelSection } from "../PanelSections.js";

/**
 * The panel's top line (plan §11.3 F, §11.6.2): what the submission needs now and from whom, derived by TurnState,
 * with how long it has waited when the author or the reviewers owe the next step.
 */
registerPanelSection({
    id: "next-step",
    order: 10,
    async render(submission) {
        const turn = await submissionTurn(submission);
        const waiting = turn.waitingSince !== null && (turn.turn === "author" || turn.turn === "reviewers")
            ? ` · since <t:${Math.floor(turn.waitingSince / 1000)}:R>`
            : "";
        return { headline: `${turn.line}${waiting}` };
    },
});
