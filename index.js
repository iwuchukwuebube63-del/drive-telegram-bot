require('dotenv').config();
const express = require('express');
const TelegramBot = require('node-telegram-bot-api');
const drive = require('./drive');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SEED_ADMIN_IDS = (process.env.ADMIN_TELEGRAM_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const PORT = process.env.PORT || 3000;
// Render sets this automatically for Web Services. Falls back to a manual
// WEBHOOK_URL env var if you're hosting elsewhere.
const EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || process.env.WEBHOOK_URL;

if (!BOT_TOKEN) {
  console.error('Missing TELEGRAM_BOT_TOKEN env var. Exiting.');
  process.exit(1);
}
if (SEED_ADMIN_IDS.length === 0) {
  console.error('Missing ADMIN_TELEGRAM_IDS env var (comma-separated Telegram user IDs). Exiting.');
  process.exit(1);
}
if (!EXTERNAL_URL) {
  console.error('Missing RENDER_EXTERNAL_URL / WEBHOOK_URL env var — needed to register the Telegram webhook. Exiting.');
  process.exit(1);
}

// No polling — this bot runs as a Web Service and receives updates via webhook.
const bot = new TelegramBot(BOT_TOKEN, { polling: false });
const app = express();
app.use(express.json());

const WEBHOOK_PATH = `/webhook/${BOT_TOKEN}`;

app.post(WEBHOOK_PATH, (req, res) => {
  bot.processUpdate(req.body);
  res.sendStatus(200);
});

// Render's health check hits GET /.
app.get('/', (req, res) => {
  res.send('Drive admin bot is running.');
});

// Admin IDs are seeded from the env var, then merged with a persisted list
// stored as a JSON file in Drive so admins added via the bot survive restarts
// without needing a redeploy.
let adminIds = new Set(SEED_ADMIN_IDS);
let adminsFileId = null;

async function initAdmins() {
  try {
    adminsFileId = await drive.getOrCreateAdminsFile(SEED_ADMIN_IDS);
    const stored = await drive.readAdminsFile(adminsFileId);
    stored.forEach((id) => adminIds.add(id));
    // Make sure the file reflects the full merged set (env + stored).
    await drive.writeAdminsFile(adminsFileId, Array.from(adminIds));
    console.log(`Admins loaded: ${Array.from(adminIds).join(', ')}`);
  } catch (err) {
    console.error('Could not load persisted admin list from Drive, continuing with env-only admins:', err.message);
  }
}

async function persistAdmins() {
  if (!adminsFileId) return;
  try {
    await drive.writeAdminsFile(adminsFileId, Array.from(adminIds));
  } catch (err) {
    console.error('Failed to persist admin list to Drive:', err.message);
  }
}

const ROLE_MAP = {
  view: 'reader',
  viewer: 'reader',
  reader: 'reader',
  comment: 'commenter',
  commenter: 'commenter',
  edit: 'writer',
  editor: 'writer',
  writer: 'writer',
};

function isAdmin(msg) {
  return adminIds.has(String(msg.from.id));
}

function denyAccess(chatId) {
  bot.sendMessage(chatId, "You're not authorized to use this bot.");
}

function usage(chatId, text) {
  bot.sendMessage(chatId, text);
}

// Resolve a user-provided folder/file reference to a Drive file object.
// Accepts either a raw Drive file ID or a name to search for.
async function resolveTarget(nameOrId) {
  // Heuristic: Drive IDs are typically 25+ chars, alnum/-/_, no spaces.
  if (/^[a-zA-Z0-9_-]{20,}$/.test(nameOrId)) {
    try {
      return await drive.getFileById(nameOrId);
    } catch (e) {
      // fall through to name search
    }
  }
  const matches = await drive.findByName(nameOrId);
  if (matches.length === 0) return null;
  if (matches.length > 1) return { multiple: matches };
  return matches[0];
}

bot.onText(/^\/grant (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);

  const parts = match[1].trim().split(/\s+/);
  if (parts.length < 3) {
    return usage(chatId, 'Usage: /grant <email> <folder-or-file> <view|comment|edit>');
  }
  const email = parts[0];
  const roleWord = parts[parts.length - 1].toLowerCase();
  const targetName = parts.slice(1, -1).join(' ');
  const role = ROLE_MAP[roleWord];

  if (!role) {
    return usage(chatId, 'Role must be one of: view, comment, edit');
  }

  try {
    const target = await resolveTarget(targetName);
    if (!target) return bot.sendMessage(chatId, `Couldn't find "${targetName}" in Drive.`);
    if (target.multiple) {
      return bot.sendMessage(
        chatId,
        `Multiple matches for "${targetName}". Use the exact file ID instead:\n` +
          target.multiple.map((f) => `${f.name} — ${f.id}`).join('\n')
      );
    }
    await drive.grantAccess(target.id, email, role);
    bot.sendMessage(chatId, `Granted ${roleWord} access on "${target.name}" to ${email}.`);
  } catch (err) {
    bot.sendMessage(chatId, `Error granting access: ${err.message}`);
  }
});

bot.onText(/^\/revoke (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);

  const parts = match[1].trim().split(/\s+/);
  if (parts.length < 2) {
    return usage(chatId, 'Usage: /revoke <email> <folder-or-file>');
  }
  const email = parts[0];
  const targetName = parts.slice(1).join(' ');

  try {
    const target = await resolveTarget(targetName);
    if (!target) return bot.sendMessage(chatId, `Couldn't find "${targetName}" in Drive.`);
    if (target.multiple) {
      return bot.sendMessage(
        chatId,
        `Multiple matches for "${targetName}". Use the exact file ID instead:\n` +
          target.multiple.map((f) => `${f.name} — ${f.id}`).join('\n')
      );
    }
    await drive.revokeAccess(target.id, email);
    bot.sendMessage(chatId, `Revoked access to "${target.name}" for ${email}.`);
  } catch (err) {
    bot.sendMessage(chatId, `Error revoking access: ${err.message}`);
  }
});

bot.onText(/^\/list (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);

  const targetName = match[1].trim();
  try {
    const target = await resolveTarget(targetName);
    if (!target) return bot.sendMessage(chatId, `Couldn't find "${targetName}" in Drive.`);
    if (target.multiple) {
      return bot.sendMessage(
        chatId,
        `Multiple matches for "${targetName}". Use the exact file ID instead:\n` +
          target.multiple.map((f) => `${f.name} — ${f.id}`).join('\n')
      );
    }
    const contents = await drive.listFolderContents(target.id);
    if (contents.length === 0) {
      return bot.sendMessage(chatId, `"${target.name}" is empty.`);
    }
    const lines = contents.map((f) => {
      const type = f.mimeType === 'application/vnd.google-apps.folder' ? '📁' : '📄';
      return `${type} ${f.name}`;
    });
    bot.sendMessage(chatId, `Contents of "${target.name}":\n\n${lines.join('\n')}`);
  } catch (err) {
    bot.sendMessage(chatId, `Error listing folder: ${err.message}`);
  }
});

bot.onText(/^\/mkdir (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);

  const parts = match[1].trim().split(/\s+/);
  const name = parts[0];
  const parentName = parts.slice(1).join(' ') || null;

  try {
    let parentId = null;
    if (parentName) {
      const parent = await resolveTarget(parentName);
      if (!parent) return bot.sendMessage(chatId, `Couldn't find parent folder "${parentName}".`);
      if (parent.multiple) {
        return bot.sendMessage(chatId, `Multiple matches for "${parentName}". Use the exact folder ID.`);
      }
      parentId = parent.id;
    }
    const folder = await drive.createFolder(name, parentId);
    bot.sendMessage(chatId, `Created folder "${folder.name}" (id: ${folder.id}).`);
  } catch (err) {
    bot.sendMessage(chatId, `Error creating folder: ${err.message}`);
  }
});

bot.onText(/^\/delete (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);

  const targetName = match[1].trim();
  try {
    const target = await resolveTarget(targetName);
    if (!target) return bot.sendMessage(chatId, `Couldn't find "${targetName}" in Drive.`);
    if (target.multiple) {
      return bot.sendMessage(
        chatId,
        `Multiple matches for "${targetName}". Use the exact file ID instead:\n` +
          target.multiple.map((f) => `${f.name} — ${f.id}`).join('\n')
      );
    }
    await drive.deleteFile(target.id);
    bot.sendMessage(chatId, `Moved "${target.name}" to trash.`);
  } catch (err) {
    bot.sendMessage(chatId, `Error deleting: ${err.message}`);
  }
});

bot.onText(/^\/move (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);

  const parts = match[1].trim().split(/\s+/);
  if (parts.length < 2) {
    return usage(chatId, 'Usage: /move <file-name> <destination-folder-name>');
  }
  // last word = destination folder, everything before = file name
  const destName = parts[parts.length - 1];
  const fileName = parts.slice(0, -1).join(' ');

  try {
    const file = await resolveTarget(fileName);
    if (!file) return bot.sendMessage(chatId, `Couldn't find file "${fileName}".`);
    if (file.multiple) {
      return bot.sendMessage(chatId, `Multiple matches for "${fileName}". Use the exact file ID.`);
    }
    const dest = await resolveTarget(destName);
    if (!dest) return bot.sendMessage(chatId, `Couldn't find destination folder "${destName}".`);
    if (dest.multiple) {
      return bot.sendMessage(chatId, `Multiple matches for "${destName}". Use the exact folder ID.`);
    }
    await drive.moveFile(file.id, dest.id);
    bot.sendMessage(chatId, `Moved "${file.name}" into "${dest.name}".`);
  } catch (err) {
    bot.sendMessage(chatId, `Error moving file: ${err.message}`);
  }
});

bot.onText(/^\/perms (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);

  const targetName = match[1].trim();
  try {
    const target = await resolveTarget(targetName);
    if (!target) return bot.sendMessage(chatId, `Couldn't find "${targetName}" in Drive.`);
    if (target.multiple) {
      return bot.sendMessage(chatId, `Multiple matches for "${targetName}". Use the exact file ID.`);
    }
    const perms = await drive.listPermissions(target.id);
    const lines = perms.map((p) => `${p.emailAddress || p.type} — ${p.role}`);
    bot.sendMessage(chatId, `Access on "${target.name}":\n\n${lines.join('\n')}`);
  } catch (err) {
    bot.sendMessage(chatId, `Error fetching permissions: ${err.message}`);
  }
});

// ---------- Inline keyboard menu + guided (button-driven) flows ----------

// Per-chat state for multi-step button flows, e.g. { action: 'grant', step: 1, data: {} }
const sessions = {};

function mainMenu() {
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: '📁 List Folder', callback_data: 'menu:list' }, { text: '➕ New Folder', callback_data: 'menu:mkdir' }],
        [{ text: '🔗 Grant Access', callback_data: 'menu:grant' }, { text: '🚫 Revoke Access', callback_data: 'menu:revoke' }],
        [{ text: '🔀 Move File', callback_data: 'menu:move' }, { text: '🗑️ Delete', callback_data: 'menu:delete' }],
        [{ text: '👥 Permissions', callback_data: 'menu:perms' }, { text: '🛡️ Add Admin', callback_data: 'menu:addadmin' }],
        [{ text: '🧹 Remove Admin', callback_data: 'menu:removeadmin' }, { text: '📋 List Admins', callback_data: 'menu:listadmins' }],
        [{ text: '❌ Cancel', callback_data: 'menu:cancel' }],
      ],
    },
  };
}

function roleKeyboard() {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '👀 View', callback_data: 'role:view' },
          { text: '💬 Comment', callback_data: 'role:comment' },
          { text: '✏️ Edit', callback_data: 'role:edit' },
        ],
      ],
    },
  };
}

function confirmKeyboard(action) {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Confirm', callback_data: `confirm:${action}:yes` },
          { text: '❌ Cancel', callback_data: `confirm:${action}:no` },
        ],
      ],
    },
  };
}

const FLOW_PROMPTS = {
  list: ['📁 Send the folder name (or ID) you want to list.'],
  mkdir: ['➕ Send the new folder name.', '📂 Now send the parent folder name (or send "-" for top-level Drive).'],
  grant: ['🔗 Send the email address to grant access to.', '📂 Now send the folder or file name (or ID).'],
  revoke: ['🚫 Send the email address to revoke access from.', '📂 Now send the folder or file name (or ID).'],
  move: ['🔀 Send the file name (or ID) to move.', '📂 Now send the destination folder name (or ID).'],
  delete: ['🗑️ Send the folder or file name (or ID) to delete (moves to trash).'],
  perms: ['👥 Send the folder or file name (or ID) to check permissions for.'],
  addadmin: ['🛡️ Send the Telegram numeric user ID to add as an admin (they can get it by messaging @userinfobot).'],
  removeadmin: ['🧹 Send the Telegram numeric user ID to remove from admins.'],
};

bot.onText(/^\/menu$|^\/start$/, (msg) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);
  delete sessions[chatId];
  bot.sendMessage(chatId, '🗂️ Drive Admin Menu — pick an action:', mainMenu());
});

bot.on('callback_query', async (query) => {
  const chatId = query.message.chat.id;
  const msg = { from: query.from, chat: query.message.chat };
  if (!isAdmin(msg)) {
    return bot.answerCallbackQuery(query.id, { text: 'Not authorized.' });
  }

  const data = query.data;
  bot.answerCallbackQuery(query.id);

  // Role selection during a grant flow
  if (data.startsWith('role:')) {
    const role = data.split(':')[1];
    const session = sessions[chatId];
    if (!session || session.action !== 'grant') return;
    session.data.role = ROLE_MAP[role];
    await runFlowAction(chatId, session);
    delete sessions[chatId];
    return;
  }

  // Delete confirmation
  if (data.startsWith('confirm:delete:')) {
    const proceed = data.endsWith(':yes');
    const session = sessions[chatId];
    if (!proceed) {
      delete sessions[chatId];
      return bot.sendMessage(chatId, 'Cancelled.', mainMenu());
    }
    if (session) {
      await runFlowAction(chatId, session);
      delete sessions[chatId];
    }
    return;
  }

  if (data === 'menu:cancel') {
    delete sessions[chatId];
    return bot.sendMessage(chatId, 'Cancelled.', mainMenu());
  }

  if (data === 'menu:listadmins') {
    return bot.sendMessage(chatId, `📋 Current admins:\n\n${Array.from(adminIds).join('\n')}`, mainMenu());
  }

  const action = data.split(':')[1]; // list, mkdir, grant, revoke, move, delete, perms, addadmin, removeadmin
  if (!FLOW_PROMPTS[action]) return;

  sessions[chatId] = { action, step: 0, data: {} };
  bot.sendMessage(chatId, FLOW_PROMPTS[action][0]);
});

// Executes the actual Drive operation once a guided flow has collected its inputs.
async function runFlowAction(chatId, session) {
  const { action, data } = session;
  try {
    if (action === 'list') {
      const target = await resolveTarget(data.target);
      if (!target || target.multiple) return bot.sendMessage(chatId, '⚠️ Not found or ambiguous — try again with a more specific name.', mainMenu());
      const contents = await drive.listFolderContents(target.id);
      if (contents.length === 0) return bot.sendMessage(chatId, `📁 "${target.name}" is empty.`, mainMenu());
      const lines = contents.map((f) => `${f.mimeType === 'application/vnd.google-apps.folder' ? '📁' : '📄'} ${f.name}`);
      bot.sendMessage(chatId, `📁 Contents of "${target.name}":\n\n${lines.join('\n')}`, mainMenu());
    } else if (action === 'mkdir') {
      let parentId = null;
      if (data.parent && data.parent !== '-') {
        const parent = await resolveTarget(data.parent);
        if (!parent || parent.multiple) return bot.sendMessage(chatId, '⚠️ Parent folder not found or ambiguous.', mainMenu());
        parentId = parent.id;
      }
      const folder = await drive.createFolder(data.name, parentId);
      bot.sendMessage(chatId, `✅ Created folder "${folder.name}".`, mainMenu());
    } else if (action === 'grant') {
      const target = await resolveTarget(data.target);
      if (!target || target.multiple) return bot.sendMessage(chatId, '⚠️ Not found or ambiguous — try again.', mainMenu());
      await drive.grantAccess(target.id, data.email, data.role);
      bot.sendMessage(chatId, `✅ Granted access on "${target.name}" to ${data.email}.`, mainMenu());
    } else if (action === 'revoke') {
      const target = await resolveTarget(data.target);
      if (!target || target.multiple) return bot.sendMessage(chatId, '⚠️ Not found or ambiguous — try again.', mainMenu());
      await drive.revokeAccess(target.id, data.email);
      bot.sendMessage(chatId, `✅ Revoked access to "${target.name}" for ${data.email}.`, mainMenu());
    } else if (action === 'move') {
      const file = await resolveTarget(data.file);
      const dest = await resolveTarget(data.dest);
      if (!file || file.multiple || !dest || dest.multiple) return bot.sendMessage(chatId, '⚠️ Not found or ambiguous — try again.', mainMenu());
      await drive.moveFile(file.id, dest.id);
      bot.sendMessage(chatId, `✅ Moved "${file.name}" into "${dest.name}".`, mainMenu());
    } else if (action === 'delete') {
      const target = await resolveTarget(data.target);
      if (!target || target.multiple) return bot.sendMessage(chatId, '⚠️ Not found or ambiguous — try again.', mainMenu());
      await drive.deleteFile(target.id);
      bot.sendMessage(chatId, `🗑️ Moved "${target.name}" to trash.`, mainMenu());
    } else if (action === 'perms') {
      const target = await resolveTarget(data.target);
      if (!target || target.multiple) return bot.sendMessage(chatId, '⚠️ Not found or ambiguous — try again.', mainMenu());
      const perms = await drive.listPermissions(target.id);
      const lines = perms.map((p) => `${p.emailAddress || p.type} — ${p.role}`);
      bot.sendMessage(chatId, `👥 Access on "${target.name}":\n\n${lines.join('\n')}`, mainMenu());
    } else if (action === 'addadmin') {
      const id = data.id.trim();
      if (!/^\d+$/.test(id)) return bot.sendMessage(chatId, '⚠️ That doesn\'t look like a valid numeric Telegram ID.', mainMenu());
      adminIds.add(id);
      await persistAdmins();
      bot.sendMessage(chatId, `✅ Added ${id} as an admin.`, mainMenu());
    } else if (action === 'removeadmin') {
      const id = data.id.trim();
      if (adminIds.size <= 1) {
        return bot.sendMessage(chatId, '⚠️ Refusing to remove the last remaining admin.', mainMenu());
      }
      if (!adminIds.has(id)) {
        return bot.sendMessage(chatId, `⚠️ ${id} is not currently an admin.`, mainMenu());
      }
      adminIds.delete(id);
      await persistAdmins();
      bot.sendMessage(chatId, `✅ Removed ${id} from admins.`, mainMenu());
    }
  } catch (err) {
    bot.sendMessage(chatId, `❌ Error: ${err.message}`, mainMenu());
  }
}

// Handles the plain-text replies that fill in each guided flow's steps.
bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  if (!msg.text || msg.text.startsWith('/')) return;
  if (!isAdmin(msg)) return;

  const session = sessions[chatId];
  if (!session) return;

  const text = msg.text.trim();

  if (session.action === 'list' || session.action === 'perms') {
    session.data.target = text;
    await runFlowAction(chatId, session);
    delete sessions[chatId];
  } else if (session.action === 'delete') {
    session.data.target = text;
    bot.sendMessage(chatId, `🗑️ Delete "${text}"? This moves it to trash.`, confirmKeyboard('delete'));
  } else if (session.action === 'mkdir') {
    if (session.step === 0) {
      session.data.name = text;
      session.step = 1;
      bot.sendMessage(chatId, FLOW_PROMPTS.mkdir[1]);
    } else {
      session.data.parent = text;
      await runFlowAction(chatId, session);
      delete sessions[chatId];
    }
  } else if (session.action === 'grant') {
    if (session.step === 0) {
      session.data.email = text;
      session.step = 1;
      bot.sendMessage(chatId, FLOW_PROMPTS.grant[1]);
    } else {
      session.data.target = text;
      bot.sendMessage(chatId, '🔑 Choose access level:', roleKeyboard());
      // role selection callback triggers runFlowAction
    }
  } else if (session.action === 'revoke') {
    if (session.step === 0) {
      session.data.email = text;
      session.step = 1;
      bot.sendMessage(chatId, FLOW_PROMPTS.revoke[1]);
    } else {
      session.data.target = text;
      await runFlowAction(chatId, session);
      delete sessions[chatId];
    }
  } else if (session.action === 'move') {
    if (session.step === 0) {
      session.data.file = text;
      session.step = 1;
      bot.sendMessage(chatId, FLOW_PROMPTS.move[1]);
    } else {
      session.data.dest = text;
      await runFlowAction(chatId, session);
      delete sessions[chatId];
    }
  } else if (session.action === 'addadmin' || session.action === 'removeadmin') {
    session.data.id = text;
    await runFlowAction(chatId, session);
    delete sessions[chatId];
  }
});

bot.onText(/^\/addadmin (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);
  const id = match[1].trim();
  if (!/^\d+$/.test(id)) return usage(chatId, 'Usage: /addadmin <telegram_numeric_id>');
  adminIds.add(id);
  await persistAdmins();
  bot.sendMessage(chatId, `✅ Added ${id} as an admin.`);
});

bot.onText(/^\/removeadmin (.+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);
  const id = match[1].trim();
  if (adminIds.size <= 1) return bot.sendMessage(chatId, '⚠️ Refusing to remove the last remaining admin.');
  if (!adminIds.has(id)) return bot.sendMessage(chatId, `⚠️ ${id} is not currently an admin.`);
  adminIds.delete(id);
  await persistAdmins();
  bot.sendMessage(chatId, `✅ Removed ${id} from admins.`);
});

bot.onText(/^\/listadmins$/, (msg) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg)) return denyAccess(chatId);
  bot.sendMessage(chatId, `📋 Current admins:\n\n${Array.from(adminIds).join('\n')}`);
});

initAdmins().then(async () => {
  try {
    await bot.setWebHook(`${EXTERNAL_URL}${WEBHOOK_PATH}`);
    console.log(`Webhook registered at ${EXTERNAL_URL}${WEBHOOK_PATH}`);
  } catch (err) {
    console.error('Failed to set webhook:', err.message);
  }
  app.listen(PORT, () => {
    console.log(`Drive admin bot is running on port ${PORT}.`);
  });
});
