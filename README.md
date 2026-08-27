# Drive Telegram Admin Bot

A Telegram bot that acts as an admin panel for a Google Drive: grant/revoke
access by email, and create/delete/move/list files and folders — all via
Telegram commands, restricted to approved admin Telegram user IDs.

## Using the button menu (recommended)

Send `/start` or `/menu` to get an inline-keyboard menu:

- 📁 List Folder
- ➕ New Folder
- 🔗 Grant Access
- 🚫 Revoke Access
- 🔀 Move File
- 🗑️ Delete (asks ✅/❌ to confirm)
- 👥 Permissions
- 🛡️ Add Admin
- 🧹 Remove Admin
- 📋 List Admins
- ❌ Cancel

Tap a button, then just reply with plain text when prompted (e.g. an email
or a folder name) — no need to remember command syntax or type slashes.
Granting access shows a second set of buttons (👀 View / 💬 Comment / ✏️ Edit)
to pick the permission level.

## Managing admins from the bot

Any current admin can add or remove other admins directly from Telegram —
no redeploy needed:

- 🛡️ **Add Admin** / `/addadmin <telegram_id>` — grants bot access to a new user
- 🧹 **Remove Admin** / `/removeadmin <telegram_id>` — revokes access (the bot refuses to remove the last remaining admin, so you can't lock yourself out)
- 📋 **List Admins** / `/listadmins` — shows everyone currently allowed to use the bot

New admins added this way are stored in a small `bot-admins.json` file the
bot creates in your Drive automatically, merged with whatever's in the
`ADMIN_TELEGRAM_IDS` environment variable. This means additions/removals
survive restarts and redeploys without touching Render's settings — the env
var is just the initial seed list.

Tell the person you're adding as admin to message **@userinfobot** to get
their numeric Telegram ID first.

## Typed commands (still available)

- `/grant <email> <folder-or-file> <view|comment|edit>` — share a file/folder with someone
- `/revoke <email> <folder-or-file>` — remove someone's access
- `/list <folder-name-or-id>` — list contents of a folder
- `/mkdir <name> [parent-folder]` — create a folder (optionally inside another)
- `/delete <folder-or-file>` — move a file/folder to trash
- `/move <file-name> <destination-folder-name>` — move a file into a folder
- `/perms <folder-or-file>` — list who has access to something
- `/addadmin <telegram_id>` / `/removeadmin <telegram_id>` / `/listadmins`

Only Telegram user IDs in the current admin set (env var + persisted Drive
file) can use any command or button. Everyone else gets an "unauthorized"
message.

## Required environment variables

| Variable | Description |
|---|---|
| `TELEGRAM_BOT_TOKEN` | From @BotFather on Telegram |
| `ADMIN_TELEGRAM_IDS` | Comma-separated Telegram numeric user IDs allowed to use the bot |
| `GOOGLE_CLIENT_ID` | From Google Cloud Console OAuth client |
| `GOOGLE_CLIENT_SECRET` | From Google Cloud Console OAuth client |
| `GOOGLE_REFRESH_TOKEN` | Obtained once via the OAuth consent flow (see below) |

Never commit real values — use `.env` locally (gitignored) and Render's
environment variable settings in production.

## Getting your Telegram user ID

Message **@userinfobot** on Telegram — it replies with your numeric ID.
Do this for yourself and each trusted admin, then put them all
comma-separated in `ADMIN_TELEGRAM_IDS`.

## Creating the Telegram bot

1. Message **@BotFather** on Telegram
2. `/newbot` → follow prompts → copy the token it gives you

## Local setup (Termux)

```bash
git clone <your-repo-url>
cd drive-telegram-bot
npm install
cp .env.example .env
# edit .env with real values (nano .env)
npm start
```

## Deploying on Render (Free Web Service)

This bot runs in **webhook mode** (not polling), so it works on Render's
free **Web Service** tier — free Background Workers don't exist on Render,
only free Web Services, and those require an HTTP server listening on a
port, which is what the webhook setup provides.

1. Push this repo to GitHub
2. Render dashboard → **New → Web Service**
3. Connect your GitHub repo
4. **Build command**: `npm install`
5. **Start command**: `npm start`
6. Add the 5 environment variables from the table above under **Environment**
   — do **not** set `RENDER_EXTERNAL_URL` yourself, Render sets it
   automatically once the service has a live URL
7. Deploy — check the logs for:
   ```
   Admins loaded: <your id>
   Webhook registered at https://your-service.onrender.com/webhook/<token>
   Drive admin bot is running on port ...
   ```
8. Open Telegram and send `/start` to your bot

**Free tier note**: Render's free Web Services spin down after ~15 minutes
of no incoming traffic, and take a few seconds to wake back up on the next
request — so your first message to the bot after it's been idle may take a
moment to respond, then it'll be snappy again.

## Notes on matching files/folders by name

Commands accept either an exact Drive file/folder **ID** or a **name**. If a
name matches more than one item in Drive, the bot will list the matches with
their IDs so you can re-run the command using the exact ID instead.

## Security notes

- `/delete` moves items to trash rather than permanently deleting them —
  recoverable from Drive's trash for 30 days.
- Keep `GOOGLE_CLIENT_SECRET` and `GOOGLE_REFRESH_TOKEN` out of any public
  repo or chat screenshot. If either has ever been exposed, regenerate the
  client secret in Cloud Console and redo the OAuth consent flow for a new
  refresh token.
