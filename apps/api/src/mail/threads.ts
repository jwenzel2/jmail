import type { MailAddress } from '@jmail/shared';

/** The parts of a message that decide which conversation it belongs to. */
export interface ThreadMessage {
  uid: number;
  /** Message-ID, or null when the message has none. */
  id: string | null;
  /** Message-IDs from References and In-Reply-To, without duplicates. */
  refs: readonly string[];
  time: number;
  from: MailAddress | null;
  subject: string;
  /** Everyone it was addressed to, as {@link addressKey}s. */
  recipients: readonly string[];
}

export interface ThreadMember extends ThreadMessage {
  folder: string;
}

export interface Thread {
  /** Oldest first; includes messages from related folders. */
  members: ThreadMember[];
  /** Members in the listed folder, oldest first. Never empty. */
  own: ThreadMember[];
}

export interface ThreadSource {
  folder: string;
  messages: readonly ThreadMessage[];
}

/** Longest reference chain kept per message: its start and its most recent end. */
const MAX_REFS = 12;

/** Message-IDs named by a References and In-Reply-To header. */
export function parseReferences(...headers: (string | undefined)[]): string[] {
  const ids = [
    ...new Set(headers.flatMap((header) => (header ?? '').match(/<[^<>\s]+>/g) ?? [])),
  ];
  return ids.length <= MAX_REFS ? ids : [ids[0] as string, ...ids.slice(1 - MAX_REFS)];
}

const REPLY_PREFIX = /^\s*(?:(?:re|aw|sv|vs|antw|odp|rif|res)\s*(?:\[\d+\])?\s*:\s*)+/i;
/** How long after a message a reply is still matched to it by subject. */
const SUBJECT_MATCH_MS = 30 * 24 * 60 * 60_000;

/** The subject without "Re:", for comparing. */
function baseSubject(subject: string): string {
  return subject.replace(REPLY_PREFIX, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** An address for comparing. Gmail ignores dots and "+tag", and replies without them. */
export function addressKey(address: string): string {
  const [local = '', domain = ''] = address.trim().toLowerCase().split('@');
  if (domain !== 'gmail.com' && domain !== 'googlemail.com') return `${local}@${domain}`;
  return `${local.replace(/\+.*$/, '').replace(/\./g, '')}@gmail.com`;
}

/**
 * Finds the message a reply answers when its headers name none we have. Some
 * mail relays replace the Message-ID of outgoing mail, so replies refer to an id
 * the copy in Sent never had. Only a "Re:" to the same subject, from someone the
 * earlier message was addressed to, counts; the latest such message is taken.
 */
function findAnswered(
  reply: ThreadMessage,
  bySubject: ReadonlyMap<string, readonly ThreadMember[]>,
): ThreadMember | undefined {
  if (!reply.from) return undefined;
  const sender = addressKey(reply.from.address);
  let answered: ThreadMember | undefined;
  for (const message of bySubject.get(baseSubject(reply.subject)) ?? []) {
    const age = reply.time - message.time;
    if (age <= 0 || age > SUBJECT_MATCH_MS || !message.recipients.includes(sender)) continue;
    // Mail between two of the sender's own addresses is not an answer to itself.
    if (message.from && addressKey(message.from.address) === sender) continue;
    if (!answered || message.time > answered.time) answered = message;
  }
  return answered;
}

function byTime(a: ThreadMember, b: ThreadMember): number {
  return a.time - b.time || a.uid - b.uid;
}

/**
 * Groups `primary`'s messages into conversations. Messages belong together when
 * they reference one another, or share a referenced message even if that one is
 * missing. An equal subject alone is not enough, as unrelated mail often repeats
 * one ("Invoice"); see findAnswered for the one case it is used. Messages from `related` folders join (and can connect)
 * conversations, but never form one alone, and a copy of a message already in
 * the conversation (mail sent to yourself) is left out.
 */
export function groupThreads(primary: ThreadSource, related: readonly ThreadSource[]): Thread[] {
  const parents = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    for (let up = parents.get(root); up !== undefined; up = parents.get(root)) root = up;
    // Path compression keeps long reply chains fast.
    for (let at = id; at !== root; ) {
      const up = parents.get(at) as string;
      parents.set(at, root);
      at = up;
    }
    return root;
  };
  const keyOf = (folder: string, message: ThreadMessage) =>
    message.id ?? `${folder}\x00${message.uid}`;

  const sources = [primary, ...related];
  for (const { folder, messages } of sources) {
    for (const message of messages) {
      const key = keyOf(folder, message);
      for (const ref of message.refs) {
        const a = find(key);
        const b = find(ref);
        if (a !== b) parents.set(a, b);
      }
    }
  }

  const all = sources.flatMap(({ folder, messages }) =>
    messages.map((message) => ({ ...message, folder })),
  );
  const known = new Set(all.map((message) => message.id));
  const lost = all.filter(
    (m) => REPLY_PREFIX.test(m.subject) && baseSubject(m.subject) && !m.refs.some((r) => known.has(r)),
  );
  if (lost.length > 0) {
    const bySubject = new Map<string, ThreadMember[]>();
    for (const reply of lost) bySubject.set(baseSubject(reply.subject), []);
    for (const message of all) bySubject.get(baseSubject(message.subject))?.push(message);
    for (const reply of lost) {
      const answered = findAnswered(reply, bySubject);
      if (!answered) continue;
      const a = find(keyOf(reply.folder, reply));
      const b = find(keyOf(answered.folder, answered));
      if (a !== b) parents.set(a, b);
    }
  }

  const threads = new Map<string, Thread>();
  const ids = new Set<string>();
  sources.forEach(({ folder, messages }, index) => {
    for (const message of messages) {
      const root = find(keyOf(folder, message));
      let thread = threads.get(root);
      if (index > 0 && (!thread || (message.id !== null && ids.has(message.id)))) continue;
      if (!thread) {
        thread = { members: [], own: [] };
        threads.set(root, thread);
      }
      if (message.id !== null) ids.add(message.id);
      const member = { ...message, folder };
      thread.members.push(member);
      if (index === 0) thread.own.push(member);
    }
  });

  for (const thread of threads.values()) {
    thread.members.sort(byTime);
    thread.own.sort(byTime);
  }
  return [...threads.values()];
}

/** Orders conversations by their newest message in the listed folder. */
export function sortThreads(threads: readonly Thread[], sort: 'dateDesc' | 'dateAsc'): Thread[] {
  const newest = (thread: Thread) => thread.own[thread.own.length - 1] as ThreadMember;
  return [...threads].sort((a, b) =>
    sort === 'dateAsc' ? byTime(newest(a), newest(b)) : byTime(newest(b), newest(a)),
  );
}

/** Distinct senders, in the order they first wrote. */
export function threadParticipants(thread: Thread): MailAddress[] {
  const seen = new Map<string, MailAddress>();
  for (const { from } of thread.members) {
    if (!from) continue;
    const key = from.address.toLowerCase();
    if (!seen.has(key)) seen.set(key, from);
  }
  return [...seen.values()];
}
