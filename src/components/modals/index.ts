import { GuideEditModal, GuideRejectModal } from "../../guides/GuideDigest.js";
import { StaffAmendModal } from "../../staff/Assistant.js";
import { PublicationModal } from "../../announce/PublicationReview.js";
import { GuideUpdateModal } from "../../guides/GuideBrowser.js";
import { ForumAcceptModal } from "../../guides/GuideForumControls.js";
import { GuideCharterModal } from "../../commands/GuideCommand.js";
import { AiEditModal } from "../../agent/AiEdit.js";
import { AltTextModal } from "../../health/AltTextView.js";
import { TidyVersionModal } from "../../health/HealthReview.js";
import { DraftVersionModal, VersionFilterModal } from "../../health/VersionEditor.js";
import { ReportModal } from "../../health/ProblemReport.js";
import { Modal } from "../../interface/Modal.js";
import { EditRevisionModal } from "./EditRevisionModal.js";
import { SetTemplateModal } from "./SetTemplateModal.js";
import { DictionaryEditModal } from "./DictionaryEditModal.js";
import { AddAttachmentModal } from "./AddAttachmentModal.js";
import { AddImageModal } from "./AddImageModal.js";
import { RenameModal } from "./RenameModal.js";
import { FactEditModal } from "./FactEditModal.js";
import { AttachmentInfoModal } from "./AttachmentInfoModal.js";
import { GlobalTagModal } from "./GlobalTagModal.js";
import { PublishAddSummaryModal } from "./PublishAddSummaryModal.js";
import { AuthorModal } from "./AuthorModal.js";
export function getModals(): Modal[] {
    const Modals: Modal[] = [
        new EditRevisionModal(),
        new StaffAmendModal(),
        new PublicationModal(),
        new AuthorModal(),
        new SetTemplateModal(),
        new AddAttachmentModal(),
        new AddImageModal(),
        new RenameModal(),
        new DictionaryEditModal(),
        new FactEditModal(),
        new AttachmentInfoModal(),
        new GlobalTagModal(),
        new PublishAddSummaryModal(),
        new GuideEditModal(),
        new GuideUpdateModal(),
        new ForumAcceptModal(),
        new GuideRejectModal(),
        new GuideCharterModal(),
        new AiEditModal(),
        new AltTextModal(),
        new TidyVersionModal(),
        new DraftVersionModal(),
        new VersionFilterModal(),
        new ReportModal(),
    ];
    return Modals;
}
