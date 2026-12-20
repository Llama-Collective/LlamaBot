## LlamaBot: Automatic Archive Assistant
Helps manages submissions for discord based archives. The bot currently has the following features:

* Guided submissions process with interactive elements helps create consistent, standardized posts
* Local LLM writing assistant creates the initial post and aids with editing it
* Automatic image reprocessing and litematic info extraction
* Seperate Endorser and Editor roles direct what gets archived and what needs further review
* Github integration: Archives are backed up on a Github repository in a machine readable format
* Thank you points: Keeps track of when people say "thanks" to another and rewards helpers with a special role

See [Reviewing submissions](REVIEWING.md) for conversation drafts, legacy imports,
staff mentions, job controls, editor assignments, Crea session uploads, removal limits
and per-server setup.

See [the published archive format](ARCHIVE_FORMAT.md) for the website and Minecraft
mod compatibility rules, including uploaded saves and separate testing exports.
Public clients read the GitHub archive directly. Review unpublished submissions in
Discord. Download draft files there or use **Test with Crea** when enabled.
LlamaBot no longer runs a public HTTP server or issues client keys.

## Choosing colors
http://storagetech2.org/debug/colorpicker/

## Requirements
* Node.js
* Python
* Java
* Git

## Setup
1. Clone the repository
2. Put your Discord bot token and xAI keys in `secrets.json`
3. Put the GitHub app private key in `key.pem`
4. Run `npm install` to install dependencies
5. Run `npm run dev` to start the bot in development mode, or `npm run start` for production mode.
