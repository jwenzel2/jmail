import nspell from 'nspell';

// Loading a dictionary and searching for suggestions take long enough to make
// typing stutter, so both happen on this thread instead of the page's.

export type SpellRequest =
  | { id: number; type: 'load'; affUrl: string; dicUrl: string }
  | { id: number; type: 'check'; words: string[] }
  | { id: number; type: 'suggest'; word: string };
export type SpellResponse = { id: number; ok: true; result: string[] } | { id: number; ok: false };

// Everyday words in email that the dictionaries lack.
const EXTRA_WORDS =
  'ok webmail wifi signup signups Gmail dropdown hostname url urls PDFs config configs fyi asap repo repos backend frontend onboarding auth async'.split(
    ' ',
  );

let speller: ReturnType<typeof nspell> | null = null;

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  const text = res.ok ? await res.text() : '';
  // A server that answers unknown paths with the app's page isn't a dictionary.
  if (!text || text.startsWith('<')) throw new Error(`Dictionary unavailable: ${url}`);
  return text;
}

async function handle(request: SpellRequest): Promise<string[]> {
  if (request.type === 'load') {
    const [aff, dic] = await Promise.all([fetchText(request.affUrl), fetchText(request.dicUrl)]);
    speller = nspell(aff, dic);
    for (const word of EXTRA_WORDS) speller.add(word);
    return [];
  }
  const checker = speller;
  if (!checker) throw new Error('No dictionary loaded');
  return request.type === 'check'
    ? request.words.filter((word) => !checker.correct(word))
    : checker.suggest(request.word).slice(0, 6);
}

self.onmessage = (event: MessageEvent<SpellRequest>) => {
  const { id } = event.data;
  const reply = (response: SpellResponse) => self.postMessage(response);
  handle(event.data).then(
    (result) => reply({ id, ok: true, result }),
    () => reply({ id, ok: false }),
  );
};
