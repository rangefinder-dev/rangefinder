/**
 * How long each open question has waited (the book's chapter 18: a proxy owner who has to ask
 * someone not in the room). The age is the whole days since the question was raised, from the
 * time kept on the question itself. A limit, `specify.questionWaitDays`, points out the ones past
 * it: advice only, null (the default) is off, and nothing is held back for it.
 *
 * Pure, so that a browser can load it.
 */

export interface QuestionAge {
  id: string;
  /** Whole days since it was raised. */
  days: number;
  /** Past the limit, which is not the same as at it. Always false where there is no limit. */
  overLimit: boolean;
}

const DAY_MS = 86_400_000;

export function openQuestionAges(
  questions: ReadonlyArray<{ id: string; at: string; state: 'open' | 'answered' }>,
  now: string,
  waitDays: number | null,
): QuestionAge[] {
  const nowMs = Date.parse(now);
  const ages: QuestionAge[] = [];
  for (const question of questions) {
    if (question.state !== 'open') continue;
    const raised = Date.parse(question.at);
    // Never a wrong age: a time that cannot be read, or that is still to come, says nothing.
    if (!Number.isFinite(raised) || !Number.isFinite(nowMs) || raised > nowMs) continue;
    const days = Math.floor((nowMs - raised) / DAY_MS);
    ages.push({ id: question.id, days, overLimit: waitDays !== null && days > waitDays });
  }
  return ages;
}

/** "raised 3 days ago", and where it is past the limit, whose limit it is. */
export function questionAgeWords(age: QuestionAge, waitDays: number | null): string {
  const ago = age.days === 0 ? 'raised today' : `raised ${age.days} ${age.days === 1 ? 'day' : 'days'} ago`;
  return age.overLimit && waitDays !== null
    ? `${ago}, longer than the ${waitDays} ${waitDays === 1 ? 'day' : 'days'} this team set for a question to wait`
    : ago;
}
