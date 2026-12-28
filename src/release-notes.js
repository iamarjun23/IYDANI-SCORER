// Release notes as the updater reads them. No Electron here, so it tests under Node.

// The release body as plain text for the "What's new" screen. GitHub's feed
// hands it over as HTML (or, for a multi-version gap, an array of {note}).
// The renderer shows it with textContent, so tags are stripped here, not trusted.
const notesOf = (info) => {
  let n = info?.releaseNotes;
  // fullChangelog: one entry per version you are behind, newest first.
  if (Array.isArray(n)) n = n.map((x) => `<p>${x.version}</p>${x.note || ''}`).join('\n');
  return String(n || '')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(p|h\d|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n\s*\n(?=• )/g, '\n')   // a list's own line breaks are not paragraph gaps
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

// [critical] or [security] anywhere in the notes of any version being skipped
// over makes the update compulsory.
const isCriticalUpdate = (info) => /\[(security|critical)\]/i.test(notesOf(info));

module.exports = { notesOf, isCriticalUpdate };
