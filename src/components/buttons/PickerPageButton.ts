import type { ButtonInteraction } from "discord.js";
import { button } from "../../ui/Design.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { canEditSubmission } from "../../permissions/Permissions.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import { pickerPage, type PickerTarget } from "../menus/PickerPages.js";
import { SetAttachmentsMenu } from "../menus/SetAttachmentsMenu.js";
import { SetImagesMenu } from "../menus/SetImagesMenu.js";

import { SetAuthorsMenu } from "../menus/SetAuthorsMenu.js";
import { EditAuthorsButton } from "./EditAuthorsButton.js";
import { EditInfoMultipleButton } from "./EditInfoMultipleButton.js";

export class PickerPageButton implements Button<PickerTarget> {
    readonly customId = pickerPage;
    getID() {
        return pickerPage.id;
    }
    getBuilder(value: PickerTarget, label: string) {
        return button(pickerPage.write(value), label);
    }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, value: PickerTarget) {
        const submission = await withSubmission(holder, interaction, canEditSubmission);
        if (!submission) return;
        await interaction.deferUpdate();
        switch (value.list) {
            case "images":
                return SetImagesMenu.sendImagesMenuAndButton(submission, interaction, true, value.page);
            case "files":
                return SetAttachmentsMenu.sendAttachmentsMenuAndButton(submission, interaction, true, value.page);
            case "credits":
                return SetAuthorsMenu.sendAuthorsMenuAndButton(submission, interaction, true, value.page);
            case "edit-credits":
                return new EditAuthorsButton().sendAuthorEditButtons(submission, interaction, value.page);
            case "edit-images":
            case "edit-files":
                return new EditInfoMultipleButton().sendAttachmentEditButtons(
                    submission,
                    value.list === "edit-images",
                    interaction,
                    value.page
                );
        }
    }
}
