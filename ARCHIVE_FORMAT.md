# Reading a published archive

The website and Minecraft mod use `persistent.idx` to find each entry.
Resolve the channel and entry paths in that order, then read `data.json`.
Names and codes can change. Use the entry ID to recognize the same submission.

| Path relative to an entry | Contents |
| --- | --- |
| `data.json` | Public post fields, credits, tags, images, attachments and Discord thread references |
| `images/` | Processed images, including the image named by `main_image_path` when present |
| `attachments/` | Downloads chosen by the submitter or editor, including uploaded `.crea.zip` files |
| `comments.json` | Archived discussion and each comment's attachments |
| `comments_attachments/` | Files saved from comments, including uploaded images and linked Discord attachments |
| `crea/session.crea.zip` | Optional copy of the shared test after an editor confirms the timelines |
| `crea/index.json` | Optional timeline index paired with that copy, using `crea-index/1` |

## Image links

Use the entry's `images` list for the post gallery. The author's description
keeps its original links. For a matching Discord upload, the README and Discord
post link to the selected image's saved `path`. The CDN hostname and temporary
signature can change. An unselected image stays a link and may expire.

Each comment uses its own `attachments` list. An image saved with a comment
does not add it to the post gallery.

## Download behavior

Use `attachments` in `data.json` for the list of submitted files. A session
upload has the same fields as other uploads. Its optional `creaSessions` array
describes the contents of that file. Its saved `name` and `path` end in
`.crea.zip` even when the original Discord URL ends in `.zip`. Duplicates have
a suffix before the compound extension, such as `lamp_1.crea.zip`.

A world download keeps the original `wdl` field as well as `wdls` when present.
A pure session has no `wdl`. Existing readers can download it like any ZIP.
If the upload actually contains both kinds of data, it can have both descriptions.
If a confirmed world has a misleading `.crea.zip` name and no session, its
published copy uses `.zip`. The original Discord upload keeps its name.

The mod and website prefer an explicit `downloadUrl`. When LlamaBot stores
a Discord upload, the published path takes readers to the repository copy.
The original `url` remains the source. External mirrors and links without
a stored file keep their download override. Preserve repository LFS rules
for `.zip`, including `.crea.zip`.

## Testing records

A shared test is optional. It can exist with or without an uploaded session.
The editor’s publish preview selects all active timelines by default. Editors
can narrow that selection, skip the export, or use `/crea publish` separately.
Skipping leaves any existing GitHub copy in place. The export is bound to the
session version the editor confirmed. Folded timelines are omitted except for
history required by a selected timeline.
Publishing the post can finish before the test export. An approved export
writes only the two files under `crea/`. It leaves `data.json`, `persistent.idx`
and every submitted download alone. Updating the downloads leaves `crea/` alone.
Read both export files at the same commit. An absent export says nothing about
whether anyone tested the design or what the result was.

Discord’s **Testing** section shows the verdict for the published files
alongside the checks and observations that support it. The bot reads this
evidence from the visible, saved Crea record. It links to individual checks,
the full record and the GitHub session copy when available. The bot keeps
these Discord summaries and unlisted record links out of the Git files.

The separate export index records the timelines, participants, publication
decisions, public activity, conversation metadata and spending. It excludes the
unlisted record link and conversation transcripts. Hidden titles are omitted
when the index is built. A copy already pushed to GitHub remains in its history.

Discord image previews, personal test links, live record identifiers, assistant
conversations, staff actions and credit balances stay out of the generated
`data.json`. A manually uploaded file is public in full. Review its contents
before publication.

## Version 1 index

Keep the v1 field order in [PersistentIndexUtils](src/utils/PersistentIndexUtils.ts).
The version is an unsigned 16-bit big-endian number. Dates are unsigned 64-bit
big-endian milliseconds since the Unix epoch. String byte counts, table lengths
and table references are unsigned 16-bit little-endian values. Text is UTF-8.
The style JSON byte length and each channel’s entry count are 32-bit little-endian
values. Channels continue to EOF. Codes are comma-separated with the current
code first. An absent image is an empty string. An unrepresentable length or
reference stops the write instead of wrapping into the following field.

Existing entries can have a single `timestamp` and no prior codes or threads.
An edit that only updates metadata retains unrecognized fields. Keep new fields
optional so older clients can ignore them. The test export has its own index
and does not require a change to this format.

## Compatibility checks

Run `node --import tsx --test src/archive/ArchiveCompatibility.test.ts` with the
other bot tests. It builds a local archive with Unicode credits, an alias, a
schematic, a world, a generic ZIP, two same-named sessions and a separate
test export. The check needs no live guild, model or GitHub write access.

Reference readers for the fixture are the [Archive Downloader parser](https://github.com/Llama-Collective/Archive-Downloader/blob/a34fd0153444e6b20e9213f462f240c3ad022fc4/src/client/java/com/andrews/archivedownloader/network/PersistentIndexParser.java),
[mod download handling](https://github.com/Llama-Collective/Archive-Downloader/blob/a34fd0153444e6b20e9213f462f240c3ad022fc4/src/client/java/com/andrews/archivedownloader/network/ArchiveNetworkManager.java),
[website index](https://github.com/Llama-Collective/website-template/blob/849beada576ffff5615e2bc315f59034c98be665/lib/utils/persistentIndex.ts)
and [website attachments](https://github.com/Llama-Collective/website-template/blob/849beada576ffff5615e2bc315f59034c98be665/lib/embed/attachments.ts).
