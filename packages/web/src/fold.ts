/** A phone folds each block away until asked for; a wider screen shows them open, as they always were. */
export const foldedByDefault = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(max-width: 40rem)').matches;
