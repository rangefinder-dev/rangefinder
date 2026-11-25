/** The longest link that is ever looked at. */
export const MAX_DOCUMENT_LINK_CHARS = 2000;
/** The most text one page hands over. A page with more is refused, never cut: half a page misleads. */
export const MAX_DOCUMENT_TEXT_CHARS = 200_000;
export const MAX_DOCUMENT_TITLE_CHARS = 300;

/** One page of a document store, reduced to plain text. Untrusted: it is whatever someone wrote there. */
export interface DocumentPage {
  /** One line of plain text. */
  title: string;
  /** Plain text and nothing else: no markup, no macro, no attachment. */
  text: string;
  /** Where the page is, as the adapter built it from its own configuration: never the link as given. */
  url: string;
}

/**
 * Why a link was not read. Each is the asker's to put right, not an outage.
 *
 * - `not_allowed`: the link is not to the configured site, or not to a space the config allows.
 * - `not_a_page`: it is to the site, but not to a page (an attachment, a short link, a search).
 * - `not_found`: there is no such page, or the account may not read it.
 * - `too_large`: the page holds more than is ever read.
 */
export type DocumentRefusal = 'not_allowed' | 'not_a_page' | 'not_found' | 'too_large';

const PHRASES: Record<DocumentRefusal, string> = {
  not_allowed: 'That link is not to a page in a space this deployment may read.',
  not_a_page: 'That link is not to a page: only a link to a page itself can be read.',
  not_found: 'That page was not found, or the account used here may not read it.',
  too_large: 'That page is too large to read.',
};

/** A link that was refused. The message is one fixed phrase and never holds the link. */
export class DocumentRefusedError extends Error {
  readonly code: DocumentRefusal;
  constructor(code: DocumentRefusal) {
    super(PHRASES[code]);
    this.name = 'DocumentRefusedError';
    this.code = code;
  }
}

/**
 * Pages of a document store (Confluence, ...), read by link and never written. There is no method
 * that lists, searches or changes anything.
 *
 * A link is accepted only when it is to the configured site and to a place the configuration
 * allows; anything else rejects with DocumentRefusedError before any request is made. The
 * credential is the deployment's own, so whoever may ask may read whatever the configuration allows.
 *
 * Rejects with PortUnavailableError('documents') when the system cannot be reached or answers
 * with something that cannot be read.
 */
export interface Documents {
  fetchPage(link: string): Promise<DocumentPage>;
}
