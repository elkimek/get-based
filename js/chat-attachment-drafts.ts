// Ephemeral image originals never enter persistent chat storage. Reservations
// enforce limits while reads overlap; deleting/replacing a draft retires its reads.
export interface ChatAttachment {
  base64?: unknown; mediaType?: unknown; name?: unknown; previewUrl?: unknown;
  thumbUrl?: unknown; sizeBytes?: unknown;[key: string]: unknown;
}
interface Draft { attachments: ChatAttachment[]; reservations: Map<symbol, number>; }
export type AttachmentReservation = { key: string; draft: Draft; token: symbol; };
export class ChatAttachmentDrafts {
  private drafts = new Map<string, Draft>();
  private draft(key: string): Draft {
    let draft = this.drafts.get(key);
    if (!draft) { draft = { attachments: [], reservations: new Map() }; this.drafts.set(key, draft); }
    return draft;
  }
  get(key: string, create = true): ChatAttachment[] {
    return (create ? this.draft(key) : this.drafts.get(key))?.attachments || [];
  }
  hasWork(key: string): boolean {
    const draft = this.drafts.get(key); return !!draft && (draft.attachments.length > 0 || draft.reservations.size > 0);
  }
  hasAnyWork(): boolean {return [...this.drafts.values()].some(draft => draft.attachments.length > 0 || draft.reservations.size > 0);}
  snapshotForMigration() {
    const attachments = [...this.drafts.values()].flatMap(draft => draft.attachments);
    const pending = [...this.drafts.values()].some(draft => draft.reservations.size > 0);
    const values = attachments.map(image => [image, image.base64, image.mediaType, image.name] as const);
    return {attachments, pending, isCurrent: () => {
      const current = [...this.drafts.values()];
      const images = current.flatMap(draft => draft.attachments);
      return !current.some(draft => draft.reservations.size > 0) && images.length === values.length
        && images.every((image, index) => {const prior = values[index]!; return image === prior[0] && image.base64 === prior[1] && image.mediaType === prior[2] && image.name === prior[3];});
    }};
  }
  delete(key: string): void { this.drafts.delete(key); }
  deleteByPrefix(prefix: string): boolean {
    let removed = false;
    for (const key of [...this.drafts.keys()]) {
      if (key.startsWith(prefix)) {
        this.drafts.delete(key);
        removed = true;
      }
    }
    return removed;
  }
  replace(key: string, attachments: ChatAttachment[]): void {
    this.drafts.set(key, { attachments, reservations: new Map() });
  }
  consume(key: string, submitted: Iterable<unknown> | null | undefined): void {
    const draft = this.drafts.get(key); if (!draft) return;
    const removed = new Set(submitted);
    // Preserve the draft's identity for reads started during the save.
    const retained = draft.attachments.filter(attachment => !removed.has(attachment));
    draft.attachments.splice(0, draft.attachments.length, ...retained);
  }
  reserve(key: string, bytes: number, limit: number, maxBytes: number): AttachmentReservation | 'count' | 'bytes' {
    const draft = this.draft(key);
    if (draft.attachments.length + draft.reservations.size >= limit) return 'count';
    const queued = draft.attachments.reduce((total, attachment) => total + attachmentBytes(attachment.sizeBytes), 0);
    const reading = [...draft.reservations.values()].reduce((total, size) => total + size, 0);
    if (!Number.isFinite(bytes) || bytes <= 0 || bytes + queued + reading > maxBytes) return 'bytes';
    const token = Symbol('image read'); draft.reservations.set(token, bytes);
    return { key, draft, token };
  }
  current(read: AttachmentReservation): boolean {
    return this.drafts.get(read.key) === read.draft && read.draft.reservations.has(read.token);
  }
  release(read: AttachmentReservation): void { read.draft.reservations.delete(read.token); }
  commit(read: AttachmentReservation, attachment: ChatAttachment, limit: number, maxBytes: number): boolean {
    if (!this.current(read)) return false;
    const { attachments } = read.draft;
    const bytes = attachments.reduce((total, item) => total + attachmentBytes(item.sizeBytes), 0);
    if (attachments.length >= limit || bytes + attachmentBytes(attachment.sizeBytes) > maxBytes) return false;
    attachments.push(attachment); this.release(read); return true;
  }
}
function attachmentBytes(value: unknown): number { return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0; }
