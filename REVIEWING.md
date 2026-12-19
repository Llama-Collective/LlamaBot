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
thread. A selection can cover up to 50 human messages within the last 100 Discord
messages up to its endpoint. You can also paste a same-channel message link after
`@LlamaBot make a submission from` to choose where to start.

The bot skips commands, bots, forwarded messages and spoilers. It checks access to
both places. Private threads are excluded. Restricted channels must have matching
read permissions in the submissions forum. The bot links the original messages and
copies up to ten supported Discord uploads totaling at most 9 MiB, preferring
schematics and newer versions. Other files stay accessible at the source.

Review the draft, confirm design credit and choose files, channel and tags in the
panel. An uploader is only a candidate for credit. The person who asked for the
draft gets the checklist and is excluded from editor assignment on that submission.
The usual endorsement and publishing steps still apply. If the model is unavailable
or the budget is exhausted, the first draft uses excerpts you can edit.

## Edit the draft

Each submission has one draft. Use **Edit Submission** on the draft or **Edit post**
in the panel. Saving updates the same message. **View post** opens the draft privately.
**Since you looked** highlights changes to the text, new files and feedback. You can
still preview an AI edit before accepting it.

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

## Pick up a review

Start with **/review brief** for an overview of your archive and current work. Use
**/review queue** to open the private queue. The shared review board is a single message
in the staff channel. It puts submissions waiting at least seven days first.

| Task | In Discord |
| --- | --- |
| Volunteer for a review | Choose **unassigned** in `/review queue` and select a draft. You can also press **Editor** in a submission and choose **Claim this review**. |
| See your work | Use `/review queue filter:assigned`. Work that needs attention appears before work waiting for authors. |
| Focus on one area | Add a channel code such as `category:IS`. Use `page:2` to continue. |
| Catch up | Open the submission's **Since you looked** view and check its latest draft. The panel shows whether the assigned editor has seen it. |
| Hand off a review | In the thread, press **Editor**. Pick another editor or the next available one. Use `/review editor action:handoff editor:@Alex note:Check overflow with a full chest` to include a staff note. |
| Give a review back | Use `/review editor action:release`. It stays unassigned until someone takes it. |
| Check the team's load | Use `/review workload` to see capacity, stuck reviews, changed drafts and first looks. |
| Pause new work | Use `/review capacity limit:0`. Existing reviews stay yours. Set a positive limit to resume or `limit:-1` to remove the ceiling. |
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
with `/review health`. External links are checked gradually. A timeout alone never
marks a link broken. Authors can edit and confirm image descriptions through the
submission's **Alt text** control or `/review alt`.

Use `/review tidy` to apply selected changes or decide a page at a time. A version
backfill keeps the original text. Section and tag corrections go into the draft for
the next publish. New dictionary terms still need normal dictionary approval.

With testing guides enabled, `/guide show category:IS` lists accepted items.
Maintainers can use `/guide review` or the digest buttons to check cited evidence,
accept, edit and accept, or reject with a reason. A conflict leaves the accepted
item in place until a maintainer acts. `/guide charter` sets the criteria and
`/guide add` works even when the model is unavailable.

## Set up an archive

1. Choose the editor roles with `/mwa seteditorroles`. Inspect existing settings with
   `/mwa settings`, especially the existing `editorrotation` switch.
2. Use `/mwa setfeature` to turn on `panel`, `reviewBoard` and then `editorAssignments`.
   If you want manual claims only, keep `editorrotation` off.
3. Set `/mwa setconfig name:reviewboardchannel value:#staff-reviews` to a staff text
   channel where the bot can read history, send messages and embed links. The
   `digestchannel` setting is optional.
4. To enable automatic picks, use `/mwa setconfig name:editorrotation value:true`.
   This applies to new requests for endorsements. Existing unassigned submissions
   remain available for manual claims.
5. Optional features include `archiveHealth` and `testingGuides`. Configure
   `guidedigestchannel` for shared guide decisions, `guidemaintainerrole` to
   include additional maintainers, and `agentmonthlytokens` to cap model spending.
   The private guide review works without a digest channel.
6. Enable chat requests with `/mwa setfeature feature:conversationSubmissions enabled:true`.
   The bot needs channel history, forum posting, thread messages and embed permissions.
   Give it Attach Files to copy uploads. Enable `submissionAgent` for checklist suggestions.

The optional features start off. The single draft and session upload handling work
in every archive. Turning an optional feature off preserves its settings. An archive
using the original rotation keeps it until it enables `editorAssignments`.
