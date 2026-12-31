import { fence } from '@rangefinder-dev/plan';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { ask, cut, type OfferFailure, oneLine, RULES, strictItem } from './slicing-offers.js';

/*
 * "Checking the words" (the book's chapter 8 and its example prompt 25): do the business terms of
 * the program mean one thing each, and does each thing have one name?
 *
 * The list of terms is the program's, written in the config file (`specify.terms`) by whoever owns
 * the words. Two checks read it:
 *
 *  - By rule, with no model: a word the list says not to use (a synonym of a term) is found in the
 *    slice's title, intent, examples or out-of-scope lines, and a word the list gives two meanings
 *    is found in the list itself. The same text always gives the same answer.
 *  - By a model, only where an admin turned it on (`specify.termsModelPass`, off by default): given
 *    the list and the slice's own words, no tools, it is asked for the three things the book asks,
 *    and what comes back is read strictly and shown. A model does not read the code here: that is
 *    for the person's own agent, with the copy prompt.
 *
 * Both only report. Nothing is renamed, nothing is kept, and a person (the product owner) decides
 * which word stands.
 */

export interface BusinessTerm {
  term: string;
  meaning: string;
  /** Other words people use for the same thing, which the list says not to. */
  notThese: string[];
}

/** One piece of the slice's own words: where it is, and the words. */
export interface TermsText {
  where: string;
  text: string;
}

export type TermsFinding =
  | {
      kind: 'other-name';
      /** The word the list stands behind. */
      term: string;
      /** The word found in the slice, which the list says not to use. */
      used: string;
      where: string;
      /** The line it is in, cut short. */
      line: string;
    }
  | {
      kind: 'one-word-two-meanings';
      word: string;
      /** The terms of the list that each claim the word. */
      terms: string[];
    };

export const MAX_TERMS_FINDINGS = 50;
const MAX_LINE_SHOWN = 160;

const escapeRe = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A word as a whole word, in any letter case. The list's own words may hold spaces and hyphens. */
const wholeWord = (word: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_-])${escapeRe(word.trim()).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}_-])`,
    'iu',
  );
const key = (word: string): string => oneLine(word).toLowerCase();

/**
 * What the rules find. A word the list says not to use, where the slice uses it; and a word that
 * two terms of the list both claim, which is the list disagreeing with itself.
 */
export function checkTerms(terms: readonly BusinessTerm[], texts: readonly TermsText[]): TermsFinding[] {
  const found: TermsFinding[] = [];
  // One word, two meanings: in the list itself.
  const claimed = new Map<string, Set<string>>();
  for (const t of terms) {
    for (const word of [t.term, ...t.notThese]) {
      const owners = claimed.get(key(word)) ?? new Set<string>();
      owners.add(t.term);
      claimed.set(key(word), owners);
    }
  }
  for (const [word, owners] of claimed) {
    if (owners.size > 1) found.push({ kind: 'one-word-two-meanings', word, terms: [...owners].sort() });
  }
  // Two names for one thing: in the slice's words.
  for (const t of terms) {
    for (const used of t.notThese) {
      if (used.trim() === '') continue;
      const re = wholeWord(used);
      for (const piece of texts) {
        for (const line of piece.text.split(/\r?\n/)) {
          if (!re.test(line)) continue;
          if (found.length >= MAX_TERMS_FINDINGS) return found;
          found.push({
            kind: 'other-name',
            term: t.term,
            used,
            where: piece.where,
            line: cut(oneLine(line), MAX_LINE_SHOWN),
          });
        }
      }
    }
  }
  return found;
}

/** The finding as a sentence a person can read, with the evidence. */
export function termsFindingWords(finding: TermsFinding): string {
  return finding.kind === 'other-name'
    ? `${finding.where} says "${finding.used}", and the list says the word is "${finding.term}": "${finding.line}"`
    : `The list gives the word "${finding.word}" to more than one term (${finding.terms.join(', ')}), so it has more than one meaning.`;
}

export const MAX_MODEL_TERMS_FINDINGS = 10;

export type ModelTermsKind = 'more-than-one-sense' | 'more-than-one-name' | 'not-on-the-list';
export interface ModelTermsFinding {
  kind: ModelTermsKind;
  /** The words quoted, and what the model says of them. Text written by a model: shown as text. */
  quote: string;
  note: string;
}

const MODEL_KEYS: Record<string, ModelTermsKind> = {
  moreThanOneSense: 'more-than-one-sense',
  moreThanOneName: 'more-than-one-name',
  notOnTheList: 'not-on-the-list',
};

/**
 * The book's prompt 25, over what Rangefinder holds: the list and the slice's own words. A model
 * with no tools: the code is not read here. At most ten of each kind are kept, read strictly.
 */
export async function offerTermsCheck(input: {
  terms: readonly BusinessTerm[];
  texts: readonly TermsText[];
  agent: AgentRuntime;
}): Promise<{ ok: true; findings: ModelTermsFinding[]; leftOut: number } | OfferFailure> {
  const list = input.terms
    .slice(0, 100)
    .map(
      (t) =>
        `- ${oneLine(t.term)}: ${oneLine(t.meaning)}${t.notThese.length > 0 ? ` (not: ${t.notThese.map(oneLine).join(', ')})` : ''}`,
    )
    .join('\n');
  const words = input.texts.map((t) => `[${oneLine(t.where)}]\n${t.text.slice(0, 4000)}`).join('\n\n');
  const asked = await ask(
    input.agent,
    (marker) =>
      [
        'You are checking the words used in one slice of software against the list of business terms the program agreed. You report. You do not rename anything: a person decides which word stands.',
        ...RULES(marker),
        'Find three things, each as a list of at most ten items:',
        '1. "moreThanOneSense": a term used in more than one sense. Quote each use and say which meaning it seems to carry.',
        '2. "moreThanOneName": a concept that goes by more than one name, across the list and the slice. Quote each name.',
        '3. "notOnTheList": a term in the slice that is not on the list. Quote where it appears.',
        'Use only what is below. The code was not read and is not given to you: say nothing about it. Where you find nothing under one heading, return an empty list. Do not invent problems.',
        'Reply with one JSON object and nothing else. It has four properties:',
        `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
        '  "moreThanOneSense", "moreThanOneName" and "notOnTheList": each a list of objects with "quote" and "note", and no other properties. Every value is one line of plain text.',
        '## The list of business terms',
        fence('terms', list || '(the list is empty)', marker),
        '## The words of the slice',
        fence('slice words', words || '(none)', marker),
      ].join('\n\n'),
    (answer) => Object.keys(MODEL_KEYS).every((name) => Array.isArray(answer[name])),
  );
  if (!asked.ok) return asked;
  const findings: ModelTermsFinding[] = [];
  let leftOut = 0;
  for (const [name, kind] of Object.entries(MODEL_KEYS)) {
    const raw = asked.answer[name] as unknown[];
    let kept = 0;
    for (const item of raw.slice(0, MAX_MODEL_TERMS_FINDINGS * 5)) {
      const read = strictItem(item, ['quote', 'note']);
      if (read === null || kept >= MAX_MODEL_TERMS_FINDINGS) {
        leftOut += 1;
        continue;
      }
      kept += 1;
      findings.push({ kind, quote: read.quote, note: read.note });
    }
    leftOut += Math.max(0, raw.length - MAX_MODEL_TERMS_FINDINGS * 5);
  }
  return { ok: true, findings, leftOut };
}
