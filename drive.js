const { google } = require('googleapis');

function getDriveClient() {
  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );

  oauth2Client.setCredentials({
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
  });

  return google.drive({ version: 'v3', auth: oauth2Client });
}

// Find a file or folder by name. If parentId is given, search only inside that folder.
async function findByName(name, parentId = null, onlyFolders = false) {
  const drive = getDriveClient();
  let q = `name = '${name.replace(/'/g, "\\'")}' and trashed = false`;
  if (parentId) q += ` and '${parentId}' in parents`;
  if (onlyFolders) q += ` and mimeType = 'application/vnd.google-apps.folder'`;

  const res = await drive.files.list({
    q,
    fields: 'files(id, name, mimeType, parents)',
    spaces: 'drive',
  });
  return res.data.files;
}

async function getFileById(fileId) {
  const drive = getDriveClient();
  const res = await drive.files.get({
    fileId,
    fields: 'id, name, mimeType, parents',
  });
  return res.data;
}

async function listFolderContents(folderId) {
  const drive = getDriveClient();
  const res = await drive.files.list({
    q: `'${folderId}' in parents and trashed = false`,
    fields: 'files(id, name, mimeType, size, modifiedTime)',
    orderBy: 'folder,name',
    pageSize: 100,
  });
  return res.data.files;
}

async function createFolder(name, parentId = null) {
  const drive = getDriveClient();
  const fileMetadata = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) fileMetadata.parents = [parentId];

  const res = await drive.files.create({
    resource: fileMetadata,
    fields: 'id, name',
  });
  return res.data;
}

async function deleteFile(fileId) {
  const drive = getDriveClient();
  // Moves to trash rather than permanent delete, safer default.
  await drive.files.update({
    fileId,
    resource: { trashed: true },
  });
}

async function moveFile(fileId, newParentId) {
  const drive = getDriveClient();
  const file = await drive.files.get({ fileId, fields: 'parents' });
  const previousParents = file.data.parents.join(',');

  const res = await drive.files.update({
    fileId,
    addParents: newParentId,
    removeParents: previousParents,
    fields: 'id, parents',
  });
  return res.data;
}

// role: 'reader' | 'commenter' | 'writer'
async function grantAccess(fileId, email, role = 'reader') {
  const drive = getDriveClient();
  const res = await drive.permissions.create({
    fileId,
    sendNotificationEmail: true,
    resource: {
      type: 'user',
      role,
      emailAddress: email,
    },
  });
  return res.data;
}

async function revokeAccess(fileId, email) {
  const drive = getDriveClient();
  const perms = await drive.permissions.list({
    fileId,
    fields: 'permissions(id, emailAddress, role)',
  });
  const match = perms.data.permissions.find(
    (p) => p.emailAddress && p.emailAddress.toLowerCase() === email.toLowerCase()
  );
  if (!match) {
    throw new Error(`No existing access found for ${email} on this file/folder.`);
  }
  await drive.permissions.delete({ fileId, permissionId: match.id });
  return match;
}

async function listPermissions(fileId) {
  const drive = getDriveClient();
  const res = await drive.permissions.list({
    fileId,
    fields: 'permissions(id, emailAddress, role, type)',
  });
  return res.data.permissions;
}

// ---------- Admin list persistence (stored as a JSON file in Drive) ----------

const ADMIN_FILE_NAME = 'bot-admins.json';

async function getOrCreateAdminsFile(initialIds) {
  const drive = getDriveClient();
  const existing = await drive.files.list({
    q: `name = '${ADMIN_FILE_NAME}' and trashed = false`,
    fields: 'files(id, name)',
    spaces: 'drive',
  });
  if (existing.data.files.length > 0) {
    return existing.data.files[0].id;
  }
  const res = await drive.files.create({
    resource: { name: ADMIN_FILE_NAME },
    media: {
      mimeType: 'application/json',
      body: JSON.stringify(initialIds),
    },
    fields: 'id',
  });
  return res.data.id;
}

async function readAdminsFile(fileId) {
  const drive = getDriveClient();
  const res = await drive.files.get(
    { fileId, alt: 'media' },
    { responseType: 'text' }
  );
  try {
    const parsed = JSON.parse(res.data);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (e) {
    return [];
  }
}

async function writeAdminsFile(fileId, ids) {
  const drive = getDriveClient();
  await drive.files.update({
    fileId,
    media: {
      mimeType: 'application/json',
      body: JSON.stringify(ids),
    },
  });
}

module.exports = {
  findByName,
  getFileById,
  listFolderContents,
  createFolder,
  deleteFile,
  moveFile,
  grantAccess,
  revokeAccess,
  listPermissions,
  getOrCreateAdminsFile,
  readAdminsFile,
  writeAdminsFile,
};
