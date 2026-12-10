/** Control characters (C0 and C1), the Unicode line and paragraph separators, and lone surrogates. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** One line to show: anything that could break a line or a terminal becomes a space. */
export const oneLine = (text: string): string =>
  text.replace(CONTROL, ' ').replace(LONE_SURROGATE, '').trim();

/** A name to put in a config: such characters are removed outright. */
export const strip = (text: string): string => text.replace(CONTROL, '').replace(LONE_SURROGATE, '').trim();
