// Stable, authenticated links to an attachment's bytes.
//
// The `signedUrl` an attachment carries expires after 15 minutes and, on R2, cannot take extra query
// parameters (so it can never be turned into a download). These links do neither: the server checks
// the viewer and the seal, then answers with a 302 to a freshly signed URL, with a download
// disposition when asked. Same-origin, so the browser's `download` attribute is honoured.

export function attachmentFileUrl(roomId, attachmentId, { download = false } = {}) {
  const base = `/api/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(attachmentId)}/file`;
  return download ? `${base}?download=1` : base;
}

/** Save an attachment to disk without opening a tab. */
export function downloadAttachment(roomId, attachment) {
  if (!roomId || !attachment?.id) return;
  const a = document.createElement('a');
  a.href = attachmentFileUrl(roomId, attachment.id, { download: true });
  a.download = attachment.fileName || '';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
