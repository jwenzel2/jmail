import type { SendAttachment } from '@jmail/shared';

/** Saves data as a file. The type is always generic, so it is never opened as a page. */
export function downloadFile(filename: string, data: BlobPart): void {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadAttachment(file: SendAttachment): void {
  downloadFile(
    file.filename,
    Uint8Array.from(atob(file.contentBase64), (c) => c.charCodeAt(0)),
  );
}
