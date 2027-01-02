# Reviewing submissions in LlamaBot

## Start a submission from chat

Reply to the first message about a design and type **@LlamaBot make a submission**.
Use Discord’s mention picker. Editors, moderators with Manage Messages and admins can
do this. The bot posts an editable draft and replies with a link to the new submission.
The discussion stays in place. Repeating the request brings back the same link.

| What to select | What to send |
| --- | --- |
| From the message you reply to through the end of the discussion | `@LlamaBot make a new submission from this conversation` |
| The latest eight human messages, with your own title | `@LlamaBot make a submission from the last 8 messages title: Hopper sorter` |
| A precise range | Use **Apps → Mark Convo Start** and **Mark Convo End** on the two messages. Within 15 minutes, send `@LlamaBot submit the marked messages` in that channel. |
| A short public thread | `@LlamaBot submit this thread` |

In a text channel, a request without a selection takes up to 20 human messages
from the past 30 minutes, stopping at a ten-minute gap. In a public thread it takes
the thread. Choose a specific range in an existing submission, archive or dictionary
thread. The quick path covers up to 50 eligible messages within a page of 100
Discord messages. For a longer selection, LlamaBot shows a preview. You can also
paste a Discord message link after `@LlamaBot make a submission from` to choose
where to start.

The bot skips commands, bots, forwarded messages and spoilers. It checks access to
both places. Private threads are excluded. Restricted channels must have matching
read permissions in the submissions forum. The bot links the original messages and
copies up to ten supported Discord uploads totaling at most 9 MiB, preferring
schematics and newer versions. Other files stay accessible at the source.

Review the draft, confirm design credit and choose files, channel and tags in the
panel. An uploader is only a candidate for credit. The person who asked for the
draft gets the checklist and is excluded from editor assignment on that submission.
The usual endorsement and publishing steps still apply. If the model has already
interpreted the request but cannot produce a usable draft, the first draft uses
excerpts you can edit.

## Import a legacy archive

In a staff channel, try **@LlamaBot, can you bring in #legacy from the beginning and group each design with its updates?**
Use the real Discord channel or forum mention. You can also ask in the source
channel itself. The bot reads back to the first accessible message, excluding
new messages that arrive after your request. A forum includes active and archived
public threads. Both you and LlamaBot need access. The preview must be safe to
show in the channel where you ask, so use a staff channel with matching access
for a restricted source.

To combine individual posts, send `@LlamaBot make a submission from these posts`
followed by their Discord message links. To select whole public threads, mention
them together. The preview keeps all sources separate for `import` unless you ask
to combine them. For a continuous range use `from` and `to` between two ordered
message links in the same channel. Each source must be in this server.

Reply to LlamaBot’s **latest preview** and mention **@LlamaBot** in the message.
The editor who started the import
controls it. The numbered links open the first message of each proposed draft.
The bot can ask for clarification, search other groups by title, or read earlier
messages in your selection. For example, “Does the last group describe a new
design or a fix for the one above it?” You can also give precise directions.

| What to do | Reply |
| --- | --- |
| Choose a source | Mention a channel, paste two ordered message links from one channel, or say `this channel from the beginning`. |
| Group a legacy log | `one per title` groups a title and its following messages. Try `one per message`, `one per file`, `by time` or `combine everything`. Each forum thread keeps its own source links. |
| Read old webhook or bot posts | `include bot posts`. LlamaBot’s own posts stay excluded. Verify the actual designer yourself. |
| Check more groups | `next`, `previous` or `page 4`. Use the new numbers after regrouping. |
| Refine the plan | `merge 1 3`, `split 2 at 4` to start the next group at message four, `rename 1 Hopper sorter`, or `undo`. |
| Narrow the list | `only 2-5`, `skip 3`, `include 3` or `only titles containing hopper`. |
| Create editable submissions | `create 1, 3`, `create page`, `create all` or the numbered Create button. Skipped groups stay out. |
| Stop | `cancel`, the Cancel button or `@LlamaBot cancel my import` in another channel. |

Start with one page to check the drafts. A large combined draft can use sampled
evidence from across the selected range. All selected message IDs remain with the
draft. The bot checks the selected content again before posting. If you edited the
source, use `rescan` before creating drafts. Once posts have been created, cancel
the remaining work and start a fresh scan to choose a new range.

A waiting preview expires after an hour of inactivity or a restart. Completed
submissions stay in the forum. Retrying the same selection reuses the saved thread
links. Grouping posts differently can produce new submissions, so check the numbered
links first. An import never publishes, endorses or removes source messages.

## Ask LlamaBot

Mention **@LlamaBot** anywhere it can read and answer. Ask in your own words.
The bot can check several sources, ask a question and keep track of a short
exchange. Mention **@LlamaBot** on each turn, including when you reply to a message.
You can still use Discord replies just to point someone to an earlier discussion.
Every operation requested by mention requires a model response, including short
follow-ups and job controls. If the assistant is unavailable, use the buttons
or the dedicated slash commands.

**Mentions are answered in the channel.** Use `/llama ask` for a private exchange,
including staff notes and administrator-only details. Use it again in the same
channel to follow up. The bot keeps three recent turns for up to ten minutes.
Private and public exchanges stay separate. `/llama help` opens the shortcuts.

| Goal | Try asking |
| --- | --- |
| Pick a review | “Which unassigned design has waited the longest? Check its draft and tell me who has room to review it.” |
| Catch up | “What’s blocking #hopper-sorter? Compare the discussion with its Crea record.” |
| Find earlier evidence | “Look farther back for the first mention of the reset delay. Link me to the original message.” |
| Check an import | “Was this part of the old archive? Show which messages the draft cites.” |
| Hand off | “Could you ask the next available editor to take over #hopper-sorter?” |
| Improve a draft | “Please shorten the description of #hopper-sorter and credit @Alex.” |
| Make a decision | “Put #hopper-sorter on hold because the overflow test failed.” |
| Inspect work | “What am I waiting on?” Then reply “Can we stop that import?” |

Use Discord’s picker or a message link to identify a different channel, thread or
published post. Reply to an old message or paste its link to ask about that
exact post. History lookup can search for a phrase, go back to the beginning
and follow the discussion in either direction. Only explicitly linked rooms in this
server are available to staff outside the current room. The bot checks both
access and the audience of the response. Ask in the source or use `/llama ask`
when a wider channel would reveal a restricted discussion.

**Only the requester can confirm a change.** Check the target, reason and editor.
The buttons expire in ten minutes. An edit to your original request, draft or
assignment invalidates the preview. Permissions are checked again on the click.

### Review an edit

Reply to the designer’s message with “@LlamaBot update the submission” or
paste its Discord link. For just the uploads, try “@LlamaBot update files too”.
The bot checks the cited source or a single recent batch. If several uploads
could fit, reply to the one you want. You can also ask for a specific title,
Minecraft version, credit, tag, category or file description.

The preview shows the proposed changes together. A newer version of a
matching file or render replaces the older one by default. Unrelated files
stay selected. Check the cover image and the names in the credits. A
name-only credit gives no account access. Mention the member explicitly
if you want to credit their Discord account.

- **Apply changes** saves everything shown, once. On long edits, use **Next**
  to review the remaining pages first. Publishing is separate.
- **Amend** lets you pick files and images, leave out changes, edit the title
  or request another revision. Submitting the form updates the preview.
- **Decline** leaves the submission unchanged.

When a submission is under review, a saved edit gets one notice in the
thread unless it is quiet. It names the files that changed, identifies
the new cover and links to the source message when available. An edit
that also changes text, credits or tags includes those changes in the
same notice. **Since you looked** shows a shorter summary.

Previews expire after ten minutes. If the draft, selected files, source
message or permissions change, ask again. Earlier checklist suggestions
remain under **More → Suggestions → Pending**.

### Jobs

Ask in the channel for current work, or use **/llama jobs** for a private list
with active, personal and recent views. Each job shows its progress and ID.
Administrator work and restricted sources stay out of public lists. Choose
**Cancel** on a job you own. Moderators can stop other eligible jobs.
The buttons in `/llama jobs` also work during a model outage.

A cancellation leaves completed work in place. A post already being written
can finish. Some repository changes lock cancellation until they finish.
Stopping a Crea archive copy ends LlamaBot’s wait or download. An export
already started in Crea may finish there. The bot checks the publication
and timeline choice again before committing a downloaded session.

## Your settings

Ask **@LlamaBot** in your own words. The bot previews one change at a time,
and only you can confirm it. Mentions and the proposed change are visible
in the channel. Use **/llama settings** to see your current preferences privately.
Add a request there or use **/llama ask** to change them privately.

| Try asking | What changes |
| --- | --- |
| “I can take up to three open reviews.” | Sets your personal limit. Reviews waiting on authors count too. |
| “Pause my assignments.” | Keeps your current work and saves your limit for later. You can still volunteer. |
| “I’m back. Resume my assignments.” | Restores your previous limit. You can also ask to remove the limit. |
| “Send me a weekly reminder.” | Enables the weekly DM when work is waiting on you. Endorsers and staff can opt in. |
| “Notify me about new submissions in #redstone-computers.” | Subscribes you to mentions for that archive forum. Use Discord’s channel picker. |
| “Stop contacting me automatically.” | Excludes you from assignment picks and handoffs. Your subscriptions and weekly digest stay as they are. |
| “Hide my helper role.” | Keeps your points. Enabling the role again applies the usual eligibility checks. |

Review limits require the configured editor role, even for administrators.
Staff outside the rotation see a short explanation in **/llama settings**.
Pausing or resuming assignments leaves
the server’s rotation switch and your automatic contact preference alone.
If both settings are blocking new work, check **/llama settings** and change
each one you want to adjust. Other members cannot change your settings.

## Removal limits

All staff and admins share two independent limits per server. They can
retract **3 archive entries in any 5 minutes** and delete **30 messages in
any 10 minutes**. Each action counts from when it finishes. Both limits
survive a restart.
`/deleteconvo` refuses the whole selection if it exceeds the remaining allowance,
even when you mark bot messages. A failed Discord request can still consume its
reservation. Verified moves have their own safeguards below.

Automatic cleanup of LlamaBot’s own prompts, old board pages and detected spam
leaves the staff allowance untouched. The assistant has no message deletion
command. These limits apply to LlamaBot, independent of anyone’s own Discord controls.

If the bot reports an interrupted removal, ask the server operator to check the
affected channel and the last archive change. The bot blocks that type of removal
until the operator can verify the outcome. Restarting the bot does not clear the
block. A normal cooldown ends automatically.

A retraction removes the entry from the active archive and marks and closes its
Discord thread, preserving replies. Deleting a thread directly in Discord leaves
the archive entry available to republish. Making a post longer never clears its
discussion.

The archive updates channel marks additions in green, updates in yellow and
retractions in red. Each announcement uses a thumbnail of the published cover
when available. On retraction the thumbnail stays in that notice even after the
post leaves the archive. Republishing starts a new announcement.

When AI announcements are enabled, **Publish**, `/editorpowers publish` and
asking LlamaBot to republish all let you review the summary first. **Edit summary**
changes the title, details and destination. Choose **Git history only** to skip
the archive update. The submission thread still gets a receipt. If the bot
can’t generate a summary, check its list of changes and add any missing details.

**Moving a conversation** is the exception. Mark both ends, then run `/moveconvo`
to another open text channel or public thread with matching readers. You and the bot
need Manage Messages in both places. LlamaBot also needs Manage Webhooks at the
destination. Check the copies before clicking **Confirm**. A failed copy blocks
confirmation. A changed or missing copy keeps the original safe. **Undo** only
removes verified copies while the original still exists. The private buttons expire
in 15 minutes. There is no bulk deletion tool for legacy imports.

## Edit the draft

The pinned checklist shows completed choices, the next action and what’s left.
Each Discord upload is a direct link. If the saved filename changed, it appears
in parentheses next to the original.
Choose **Open files** for the full list and file details. The draft, original
discussion and published post are linked when available.

When a credited author uploads files in a reply, LlamaBot asks once in the thread
whether to include them. Other uploads go quietly to **More → Posted files**.
**Choose files** shows just that batch. You can compare,
add, replace or dismiss files individually. **Leave out** skips the remaining
files in that batch. Your original message stays, and the question disappears
when the last decision is saved. Only people who can edit the post can decide.
Previously uploaded files, uploads in a quiet thread and batches beyond the
quiet bot’s daily message limit stay available under **More → Posted files**.

**Review suggestions** shows the answers LlamaBot inferred from the opening
message and its uploads. Confirm fills only unanswered items. Discard leaves
all choices alone. Choosing an empty list counts as an answer.

Use **More → Edit text** on the panel. **More** also has **Rename**, **Change images**,
**Change attachments** and review tools. **View post** opens a private copy.
**Since you looked** under Review highlights the edits,
new files and feedback. You can review an AI edit before accepting it.

You can link to an image in the description. To display it in the archive,
select it under **More → Change images** too. A Discord link on its own can
expire. Images posted in archive comments stay with those comments.

Saving updates the same draft. If it spans several dialogs, choose
**Continue editing** until you reach the last part. The intermediate text
is temporary and expires after one hour.

If someone else saves first, reopen the draft. Your private reply includes your
unsaved Markdown so you can copy the parts you still want. Old History, Restore and
Make Current controls link to the live draft. They cannot switch the text back.
Editing a published submission updates the draft. Publish again to update the archive.

## Attach a Crea session

Upload a saved session as a ZIP. LlamaBot checks the contents and names its copy
`sorter.crea.zip` even if the original was `sorter.zip`. Renaming the file keeps
the full extension. Duplicate names become `sorter_1.crea.zip` and so on.
The original Discord upload stays as you sent it.

The picker and the published entry distinguish Crea sessions from Minecraft world
downloads. A session can show its format, simulation mode, timelines, furthest tick,
schematics, script count and saved test results. Those results come from the file.
LlamaBot does not run the scripts or certify a pass. An upload with both a session
and a world keeps both descriptions and is excluded from world optimization.

Small Discord ZIPs get a preview automatically. Use **Compare** or select the file
for a closer look if the preview is missing. Before publication, download a session
from Discord and drop it into Crea. Published entries have an **Open in Crea** link
to the archive copy. Review saved sessions for private material before sharing them.
The entire download goes into the archive.

## Test in Crea

Testing is optional. Choose **Test in Crea** on the checklist once a draft
has a testable file or a shared test. You can also open **More → Optional testing**
to start from an empty session. Keep your personal link private.
The credit line shows how much AI
credit remains for this submission. A manual test does not require an AI request.

Your work joins the submission’s shared testing record under your Discord name.
Use **Testing record** to inspect the saved activity. When the Crea assistant
reports a test, **View evidence** opens the supporting result and reply. Check
what it tried, what happened and the next check. An earlier draft may have used
different files. Opening a session alone tells reviewers nothing about a pass.

The checklist follows saved tests after publication too. After a retraction,
use **More → Optional testing** to verify a fix before republishing. New results appear in
the submission thread unless notices are quiet or the thread is locked. An
outstanding failure means **Failed**. With no current failure, a pass means
**Passed**. Mixed or unrated findings alone mean **Inconclusive**. A pass or
failure on the same input and timeline in that test conversation moves earlier
mixed results into history. These results never change editorial approval.

Editors and administrators can ask in the submission or use `/llama ask`.

| Request | What to review |
| --- | --- |
| “Toss the mixed result.” | Check the tester, time, evidence and effect on the verdict. Use Previous and Next to choose one result. **Exclude this result** leaves the evidence in history. |
| “Restore the mixed result.” | Choose an excluded finding to re-evaluate. It can still be superseded or refer to older files. |
| “Prune the session file.” | Choose timelines to omit from the archive copy. Your selection carries across pages. The live view stays intact. |
| “Fold timeline 3 in the live session.” | Confirm separately to hide it for everyone in the shared session. The data stays recoverable. |
| “Restore live timeline 3.” | Bring the folded timeline back into the shared session. |

You can reply to a result notice with an explicit mention to identify that
result. Live cleanup leaves the existing archive copy untouched. Later exports
omit folded timelines unless a retained branch depends on them.

When session publishing is enabled, editors and admins see all active timelines
selected in the publication preview. **Adjust timelines** lets you choose which
ones to include. Your choices carry across pages. The public copy includes a
participant and activity index. Retained timelines can include earlier history
they depend on. **Skip session** leaves any existing GitHub copy in place.
**Publish** confirms the post, summary and selected timelines together. If the
session changed, reopen the preview to check the latest version.

The Discord post ends with **Testing** when there are test results or saved
timelines. Under the verdict, **Test** describes what was tried and **Observed**
gives the measured result. **View evidence** opens that check in Crea. The bot
shows up to two distinct checks that explain the verdict, prioritizing current
failures. **Testing record** opens the full history. If space is tight, the
post shows fewer examples so measurements and links stay intact.

The section updates when results change or are hidden. Once the export
reaches GitHub you can also open or download the session there.
Use `/crea publish` to publish or update the copy independently of the design.
The export leaves the live session and manually uploaded ZIPs alone. See
[the archive layout](ARCHIVE_FORMAT.md).

## Preview images

For Discord previews, Crea reads the selected PNG from the submission’s
existing processed images. A link lets its holder view one image and remains
valid across a rename. Replacing or removing the image, rejecting the submission
or retracting it stops access at the source. Discord may retain a cached copy.
LlamaBot builds preview URLs only when composing a Discord embed. The archive
uses its own relative image paths.

Self-hosters can set `CREA_PUBLIC_API_URL` to Crea’s public HTTPS origin for
Discord previews. `CREA_API_URL` is only the bot’s server-to-server connection.

## Pick up a review

Start with **/review brief** for an overview of your archive and current work. Use
**/review queue** to open the private queue. The shared board keeps its first message in
the staff channel. Reviews appear oldest first, up to four per message. Each
card shows the selected preview, designer, tags and file details when available.
Open the title to visit the thread, or use **Open draft** or **Checklist** below
that review. A bold age marks a wait of a week or more. At the top, **Browse queue**
lists every page. **Assigned to me** includes assignments waiting on authors.
**Editor workload** shows who has room to take a review.

With editor assignments enabled, press **Claim** to take an unassigned
review immediately. Authors cannot claim their own submissions. **Choose editor**
opens a private list of eligible editors and their open work. The assignment
changes only when you select an action from that list.
If suggestions are waiting, choose one in the menu to check its evidence.
**More suggestions** opens the next page for you without changing the shared board.

| Task | In Discord |
| --- | --- |
| Volunteer for a review | Choose **unassigned** in `/review queue` and press **Claim** beside a draft. You can also press **More → Editor** in a submission and choose **Claim this review**. |
| See your work | Use `/review queue filter:assigned`. Work that needs attention appears before work waiting for authors. |
| Focus on one area | Add a channel code such as `category:IS`. Use `page:2` to continue. |
| Catch up | Open the submission's **Since you looked** view and check its latest draft. The panel shows whether the assigned editor has seen it. |
| Hand off a review | In the thread, press **More → Editor**. Pick another editor or the next available one. Use `/review editor action:handoff editor:@Alex note:Check overflow with a full chest` to include a staff note. |
| Give a review back | Use `/review editor action:release`. It stays unassigned until someone takes it. |
| Check the team's load | Use `/review workload` to see capacity, stuck reviews, changed drafts and first looks. |
| Pause new work | Use `/review capacity limit:0`. Ask LlamaBot to resume to restore the previous limit or use `limit:-1` to remove it. |
| Get a weekly reminder | Use `/review digest mode:on` for a personal DM. Use `mode:off` to stop. |

One editor follows each assigned submission across edits. Assignment records who is
following up. Endorsement, editing permissions and publication still use the archive's
usual rules. Closing a submission removes it from the workload.

The current editor, a moderator or an administrator can release or transfer a review.
Staff can use `/review editor action:assign editor:@Alex` to assign an open review.
The **Editor** menu shows recent changes and notes to staff. If the draft or assignment
changed while a menu was open, reopen it to act on the current version.

## How the bot chooses

When automatic assignment is on, a new request for endorsements goes to an eligible
editor with the fewest open assignments. Ties favor editors subscribed to the archive
channel, then the editor who has gone longest since receiving work. Multiple editor
roles count once. `/subscribe` also enables the usual subscription notices.

Bots, authors, the thread owner and people without read access are excluded. Automatic
picks and handoffs respect personal limits and `/togglednc`. You can still choose to
claim one eligible review yourself. If nobody is available, the queue keeps the review
visible. When an editor leaves or loses access, the bot releases their work or finds a
replacement if automatic assignment is on.

Picking another person sends them a DM with the submission link. If the DM fails,
the bot can leave a short notice in the thread. A self-claim needs no DM.

## Archive maintenance

With archive health enabled, **Report a problem** on a published post records the
reader's name and report in submission feedback. Staff can review and resolve reports
with `/review health`. Use the filter to switch issue types, then browse with
**Previous** and **Next**. Longer lists also have **First** and **Last**.
The same page controls are available on `/review workload` and long lists of
subscriptions in `/llama settings`. The staff assistant also pages through source
messages, files, open feedback, pending changes and available editors. Clicking
**Next** on a shared answer opens the next page privately.

External links are checked gradually. A timeout alone never
marks a link broken. Authors can write or edit image descriptions through the
submission's **Alt text** control or `/review alt`.

Use `/review tidy` to review up to five suggestions at a time. Choose **Apply** or
**Dismiss** under each one. Leave anything undecided alone. You can undo a choice
or mark the whole page, then adjust individual rows. **Previous** and **Next**
keep your selections. **Clear this page** leaves choices on other pages intact.
Check the total and press **Save** once for all pages when you’re done. A private
progress message shows when the work is queued, which change is being saved
and how many have finished. If the list changes while you review it, the bot
keeps choices on unchanged suggestions and asks you to check the updated list.

For version suggestions, **Edit version** lets you correct a filter before the
final save. Section and tag corrections go into
the draft for the next publish. New dictionary terms still need normal dictionary
approval. Failed changes stay pending.

### Edit Minecraft versions

Authors and editors can use **More → Minecraft version** or `/review version`
in the submission thread. This edits the draft’s compatibility text. Keep any
conditions or limitations that matter to readers.

Editors can use `/review version` inside a published thread, choose a post by
code with `/review version post:SP007`, or use **Version filter** under Publication
in the submission tools. These changes update the archive filter immediately
without changing the post text. Choose an exact version, a minimum, a maximum,
a range, or **Tested in** for a single test without a compatibility claim.
Manual filters survive unrelated republishes and cleanup scans. Choose **Use
post text** to restore automatic indexing. Changing the compatibility text at
publication also refreshes the filter.

## Testing guides

### Browse and propose checks in Discord

Use `/guide show` to read accepted checks. Members with access to the testing
forum also see **Browse testing forum**. Filter the forum by **Accepted** to
find current checks, or open a check’s **Discussion** link. Each item has one
thread. The bot keeps its approved instruction and scope up to date in that
thread. Accepted checks get three additional filters automatically. Choose a
type such as **Procedure**, a strength such as **Should**, or a scope of
**Whole server** or **Category only**. Editing the check updates these tags.

To suggest a test, choose **New Post**. Give the test a short, searchable title
and explain what to do and what to look for. The bot marks the thread **Pending**.
Replies are for discussion. A guide maintainer can choose **Review & accept**
to confirm the final wording, strength, type and scope. Leave the category
blank for the whole server. **Reject** marks the thread **Rejected** in one
click. The original post and discussion remain available either way.

Only the accepted wording enters the guide. Later changes to a member’s
original message do not change an accepted instruction. A maintainer can
use **Edit guide item** on the bot’s message to update it.

### Suggestions from the bot

Every week, or when a maintainer runs `/guide run`, the bot looks for useful testing
notes in accepted submissions. Sources include published test sets, feedback,
reader reports, edit summaries, pre-review suggestions and published Crea timelines.
For example, a report of a jam when a chest filled up can suggest a check for full
outputs. The bot verifies that an excerpt exists. A report alone cannot prove that
a test passed or failed.

The bot drafts checks, procedures, test sets, pitfalls and limits. It prefers
guidance for the **whole server**. A test that depends on the mechanics of a
particular category can stay specific to that category. For example, checking
relevant directions can apply anywhere, while a test for a particular type of
box unloader can stay with those unloaders. Each suggestion keeps its original
sources regardless of where it applies.

The bot checks citations and duplicates, then asks the model to check both
the evidence and the proposed scope against `/guide charter`. One observation
can be enough. Server-wide suggestions share three slots. Each category also
has three slots for specific suggestions. Pending suggestions and those
proposed in the past week occupy slots.

Editors, admins and designated guide maintainers can use the digest or
`/guide review` to read the evidence and decide each item. Bot suggestions
reach the forum only after acceptance. The new thread opens with **Accepted**
and its type, strength and scope tags. The original staff card keeps the
decision and evidence. Its title and **View forum post** button link to the
accepted check.

- **Accept for whole server** or **Accept for** a category adds it immediately.
- **Edit & accept** lets you change the wording, strength, scope and type.
  Check **Applies to** before submitting. The form also accepts the item.
  Choose **Must** for an essential check, **Should** for a usual recommendation,
  or **Consider** for a check that depends on the design.
- **Reject** takes one click. Each unanswered suggestion shows its local
  deadline and the time remaining in the 28-day review window.
  Repeating a rejected or expired suggestion requires fresh evidence and an
  explanation. **Dismiss conflict** closes the alert and keeps the accepted item.

`/guide show` lists each accepted item once. Use **Previous** and **Next** to
browse or choose a category with additional checks. A category view includes
the shared rules first. Use `/guide show category:IS` to see everything that
applies to IS, or select **Whole server** for just the shared rules.
Matching items inform future pre-reviews. Even **Must** leaves publication
decisions to people.

Maintainers can use `/guide add` to write an accepted item directly. Leave
`category` blank for server-wide guidance. In `/guide show`, choose **Edit an
accepted item** to update a rule and keep its evidence. To switch to a different
category, use `/guide edit` and search for the item and category by name.
The shared rules live in `guides/server-wide.md`. Category pages link to them.

**What appears on GitHub?** The archive publishes accepted items in
`guides/items.json` and only the excerpts they cite in `guides/observations.json`.
The bot keeps other evidence and review decisions outside the checkout in
`config/<guild>/guide-review.json`. Retiring an item removes it from the current
archive. Earlier commits keep their original contents, including any proposals
saved by older versions. Member proposals remain visible to people with forum access.

## Set up an archive

1. Choose the editor roles with `/mwa seteditorroles`. Inspect existing settings with
   `/mwa settings`, especially the existing `editorrotation` switch.
2. Use `/mwa setfeature` to turn on `panel`, `reviewBoard` and then `editorAssignments`.
   If you want manual claims only, keep `editorrotation` off.
3. Set `/mwa setconfig name:reviewboardchannel value:#staff-reviews` to a staff text
   channel where the bot can read history, send messages and embed links. The
   `digestchannel` setting is optional. If it points to the review board, the
   weekly digest updates one message in place. A separate digest channel keeps
   each week's post.
4. To enable automatic picks, use `/mwa setconfig name:editorrotation value:true`.
   This applies to new requests for endorsements. Existing unassigned submissions
   remain available for manual claims.
5. Optional features include `archiveHealth` and `testingGuides`. Configure
   `guidedigestchannel` for staff review of bot suggestions. Set
   `guideforumchannel` to a dedicated forum outside the published archive,
   separate from submissions and the dictionary. Let members create posts
   and reply. Give the bot permission to read history, post, embed links and
   manage threads. It needs Manage Channels to add missing status tags.
   Use `guidemaintainerrole` to
   include additional maintainers, and `agentmonthlytokens` to cap model spending.
   The private guide review works without a digest channel.
6. Enable chat requests with `/mwa setfeature feature:conversationSubmissions enabled:true`.
   The bot needs channel history, forum posting, thread messages and embed permissions.
   Give it Attach Files to copy uploads. Enable `submissionAgent` for checklist suggestions.
7. Enable staff tools and personal settings with `/mwa setfeature feature:staffAssistant enabled:true`.
   Ordinary members can ask about their own settings. Staff tools require a staff role.
   The two mention features are independent. Import staff can also use job controls
   when only `conversationSubmissions` is on.

The optional features start off. Single drafts, session upload handling and removal
limits work in every archive. Turning an optional feature off preserves its settings.
An archive using the original rotation keeps it until it enables `editorAssignments`.
