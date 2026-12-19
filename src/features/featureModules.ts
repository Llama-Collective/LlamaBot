/**
 * Loads every module of the bot's own features (plan §16.7), each of which registers its panel section
 * (src/submissions/PanelSections.ts) and its hooks (src/submissions/SubmissionHooks.ts) when loaded. One import per
 * module. GuildHolder and StarterEmbed import this file, so everything is registered before the first message or panel.
 * Feature modules import GuildHolder and Submission as types only, so loading them here makes no import cycle.
 */
import "../candidates/CandidateCapture.js";
import "../submissions/sections/AssignmentSection.js";
import "../submissions/sections/CandidatesSection.js";
import "../submissions/sections/LastLooked.js";
import "../submissions/sections/NextStepSection.js";
import "../submissions/sections/PanelActionsSection.js";
import "../submissions/sections/ReviewersSection.js";
import "../agent/Checklist.js";
import "../agent/TypedRequests.js";
import "../agent/RevisionAgent.js";
import "../agent/FeedbackList.js";
import "../agent/PreReview.js";
import "../submissions/sections/PendingSection.js";
import "../submissions/sections/FeedbackSection.js";
import "../submissions/sections/PreReviewSection.js";
import "../announce/AnnouncementHooks.js";
import "../review/BoardMessage.js";
import "../review/SuggestionKinds.js";
import "../health/Relations.js";
import "../health/ArchiveHealth.js";
export {};
