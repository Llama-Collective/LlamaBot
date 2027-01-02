import { FindingFeedbackButton } from "../../crea/FindingFeedback.js";
import { PickerPageButton } from "./PickerPageButton.js";
import { ReviewQueueButton } from "../../review/ReviewQueue.js";
import { SubmissionFilesButton } from "../../submissions/sections/SubmissionFiles.js";
import { StaffListButton, StaffToolButton } from "../../staff/Assistant.js";
import { StaffHomeButton } from "../../staff/StaffHome.js";
import { ReviewDetailsButton } from "../../submissions/sections/ReviewDetails.js";
import { ImportButton } from "../../conversation/ImportSession.js";
import { StaffJobsButton } from "../../staff/JobControls.js";
import { AnnouncementOpenButton } from "../../announce/AnnouncementButton.js";
import { PublicationButton } from "../../announce/PublicationReview.js";
import { GuideAcceptButton, GuideEditButton, GuideRejectButton, GuideReviewPageButton } from "../../guides/GuideDigest.js";
import { GuidePageButton } from "../../guides/GuideBrowser.js";
import { ForumEditButton, ForumRejectButton, ForumReviewButton } from "../../guides/GuideForumControls.js";
import { candidateButtons } from "../../candidates/CandidateComponents.js";
import { PendingActionButton, PendingListButton } from "../../agent/PendingView.js";
import { FeedbackActionButton, FeedbackListButton } from "../../agent/FeedbackView.js";
import { PreReviewButton } from "../../agent/PreReviewView.js";
import { BoardDecisionButton } from "../../review/BoardMessage.js";
import { AltTextButton } from "../../health/AltTextView.js";
import { DraftVersionButton, VersionFilterButton } from "../../health/VersionEditor.js";
import { ReportButton } from "../../health/ProblemReport.js";
import { HealthPageButton, TidyButton } from "../../health/HealthReview.js";
import { WorkloadPageButton } from "../../review/QueueClaims.js";
import { SettingsPageButton } from "../../preferences/Preferences.js";
import { EditorButton } from "../../review/AssignmentControls.js";
import { BoardAssignButton } from "../../review/BoardAssignment.js";
import { AiEditDecisionButton } from "../../agent/AiEdit.js";
import { TestWithCreaButton } from "./TestWithCreaButton.js";
import { PanelDiffButton } from "./PanelDiffButton.js";
import { PanelTextButton, PanelEditButton } from "./PanelEditButton.js";
import { PanelHistoryButton } from "./PanelHistoryButton.js";
import { PanelRestoreButton } from "./PanelRestoreButton.js";
import { PanelSinceButton } from "./PanelSinceButton.js";
import { PanelViewButton } from "./PanelViewButton.js";
import { AddAttachmentButton } from "./AddAttachmentButton.js";
import { AddAuthorButton } from "./AddAuthorButton.js";
import { AddImageButton } from "./AddImageButton.js";
import { ConfirmAuthorsButton } from "./ConfirmAuthorsButton.js";
import { EditSubmissionButton } from "./EditSubmissionButton.js";
import { FixErrorsButton } from "./FixErrorsButton.js";
import { MakeRevisionCurrentButton } from "./MakeRevisionCurrentButton.js";
import { MoveConvoCancelButton } from "./MoveConvoCancelButton.js";
import { MoveConvoConfirmButton } from "./MoveConvoConfirmButton.js";
import { NotABotButton } from "./NotABotButton.js";
import { PublishButton } from "./PublishButton.js";
import { RefreshListButton } from "./RefreshListButton.js";
import { SetArchiveChannelButton } from "./SetArchiveChannelButton.js";
import { EditDictionaryEntryButton } from "./EditDictionaryEntryButton.js";
import { SetAttachmentsButton } from "./SetAttachmentsButton.js";
import { SetImagesButton } from "./SetImagesButton.js";
import { RenameButton } from "./RenameButton.js";
import { SetAuthorsButton } from "./SetAuthorsButton.js";
import { SetTagsButton } from "./SetTagsButton.js";
import { SkipAttachmentsButton } from "./SkipAttachmentsButton.js";
import { SkipImagesButton } from "./SkipImagesButton.js";
import { EditFactButton } from "./EditFactButton.js";
import { BackToCategoryButton } from "./BackToCategoryButton.js";
import { SetDescriptionButton } from "./SetDescriptionButton.js";
import { SkipDescriptionButton } from "./SkipDescriptionButton.js";
import { EditInfoMultipleButton } from "./EditInfoMultipleButton.js";
import { LiftTimeoutButton } from "./LiftTimeoutButton.js";
import { BanUserButton } from "./BanUserButton.js";
import { EditAuthorButton } from "./EditAuthorButton.js";
import { EditAuthorsButton } from "./EditAuthorsButton.js";

export function getButtons() {
    const Buttons = [
        new StaffJobsButton(),
        new ReviewQueueButton(),
        new StaffToolButton(),
        new StaffListButton(),
        new StaffHomeButton(),
        new ReviewDetailsButton(),
        new SubmissionFilesButton(),
        new ImportButton(),
        new SetArchiveChannelButton(),
        new SetAuthorsButton(),
        new SetTagsButton(),
        new SetAttachmentsButton(),
        new SetImagesButton(),
        new RenameButton(),
        new AltTextButton(),
        new DraftVersionButton(),
        new VersionFilterButton(),
        new ReportButton(),
        new TidyButton(),
        new HealthPageButton(),
        new WorkloadPageButton(),
        new SettingsPageButton(),
        new EditorButton(),
        new BoardAssignButton(),
        new EditSubmissionButton(),
        new MakeRevisionCurrentButton(),
        new AddAuthorButton(),
        new PublishButton(),
        new TestWithCreaButton(),
        new FindingFeedbackButton(),
        new PanelEditButton(),
        new PanelTextButton(),
        new PanelViewButton(),
        new PanelHistoryButton(),
        new PanelSinceButton(),
        new PanelDiffButton(),
        new PanelRestoreButton(),
        new SkipImagesButton(),
        new SkipAttachmentsButton(),
        new ConfirmAuthorsButton(),
        new FixErrorsButton(),
        new MoveConvoConfirmButton(),
        new MoveConvoCancelButton(),
        new NotABotButton(),
        new AddImageButton(),
        new AddAttachmentButton(),
        new RefreshListButton(),
        new PickerPageButton(),
        new EditDictionaryEntryButton(),
        new EditFactButton(),
        new BackToCategoryButton(),
        new SetDescriptionButton(),
        new SkipDescriptionButton(),
        new EditInfoMultipleButton(),
        new LiftTimeoutButton(),
        new BanUserButton(),
        new EditAuthorButton(),
        ...candidateButtons(),
        new EditAuthorsButton(),
        new GuideAcceptButton(),
        new GuidePageButton(),
        new ForumReviewButton(),
        new ForumRejectButton(),
        new ForumEditButton(),
        new GuideReviewPageButton(),
        new GuideEditButton(),
        new GuideRejectButton(),
        new AnnouncementOpenButton(),
        new PublicationButton(),
        new PendingListButton(),
        new PendingActionButton(),
        new FeedbackListButton(),
        new FeedbackActionButton(),
        new PreReviewButton(),
        new BoardDecisionButton(),
        new AiEditDecisionButton(),
    ];
    return Buttons;
}
