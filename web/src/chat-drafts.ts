export type DraftReply = { id: number; sender: string; body: string; fileName: string };

type Payload = { body: string; file: File | null; mentions: string[]; replyId?: number };
export type ChatDraft = {
  text: string;
  file: File | null;
  mentions: string[];
  reply?: DraftReply;
  attempt?: Payload & { key: string };
  sending?: boolean;
  error?: string;
};

export const emptyDraft: ChatDraft = { text: '', file: null, mentions: [] };

export function hasDraft(draft: ChatDraft) {
  return Boolean(draft.text.trim() || draft.file || draft.mentions.length || draft.reply);
}

export function createChatDrafts() {
  let drafts = new Map<string, ChatDraft>();
  const listeners = new Set<() => void>();
  return {
    snapshot: () => drafts,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(path: string, change: (current: ChatDraft) => ChatDraft) {
      const current = drafts.get(path) ?? emptyDraft;
      const next = change(current);
      if (current === next) return;
      drafts = new Map(drafts);
      if (next === emptyDraft) drafts.delete(path);
      else drafts.set(path, next);
      listeners.forEach(listener => listener());
    },
  };
}

export type ChatDrafts = ReturnType<typeof createChatDrafts>;
