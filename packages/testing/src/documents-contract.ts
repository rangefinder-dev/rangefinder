import {
  DocumentRefusedError,
  type Documents,
  MAX_DOCUMENT_TEXT_CHARS,
  MAX_DOCUMENT_TITLE_CHARS,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

export interface DocumentsContractWorld {
  documents: Documents;
  /** A link to a page that can be read, with what it holds. */
  page: { link: string; title: string; textIncludes: string };
  /** A link of the right shape to a page that is not there. */
  missing: string;
  /** Links that must be refused before anything is asked of the system: other sites, other places. */
  refused: string[];
  /** A link to a page that holds more than is ever read. */
  tooLarge: string;
  /** How many requests the system has been sent so far. */
  requests(): number;
  /** The system fails until further notice, as in an outage. */
  goDown(): void;
}

/**
 * The behaviour every Documents adapter must have. Run against each adapter over a stand-in for
 * its system, so that no adapter can read where it should not or hand back anything but text.
 */
export function documentsContract(name: string, make: () => DocumentsContractWorld): void {
  describe(`Documents contract: ${name}`, () => {
    test('reads a page as a title, plain text and an address of its own making', async () => {
      const world = make();
      const page = await world.documents.fetchPage(world.page.link);
      expect(page.title).toBe(world.page.title);
      expect(page.text).toContain(world.page.textIncludes);
      expect(page.title.length).toBeLessThanOrEqual(MAX_DOCUMENT_TITLE_CHARS);
      expect(page.text.length).toBeLessThanOrEqual(MAX_DOCUMENT_TEXT_CHARS);
      // Text and nothing else: no tag survives, and nothing a terminal or a page would act on.
      expect(page.text).not.toMatch(/<\/?[a-z][^>]*>/i);
      expect(`${page.title}${page.text}`).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
      expect(new URL(page.url).protocol).toBe('https:');
    });

    test('refuses a link to anywhere else before asking anything', async () => {
      const world = make();
      for (const link of world.refused) {
        const error = await world.documents.fetchPage(link).catch((e: unknown) => e);
        expect(error, link).toBeInstanceOf(DocumentRefusedError);
        // The refusal is a fixed phrase: nothing of the link is repeated in it.
        expect((error as Error).message.length, link).toBeLessThan(120);
      }
      expect(world.requests()).toBe(0);
    });

    test('says a page that is not there was not found', async () => {
      const world = make();
      await expect(world.documents.fetchPage(world.missing)).rejects.toMatchObject({
        name: 'DocumentRefusedError',
        code: 'not_found',
      });
    });

    test('refuses a page that holds too much, and cuts nothing', async () => {
      const world = make();
      await expect(world.documents.fetchPage(world.tooLarge)).rejects.toMatchObject({
        name: 'DocumentRefusedError',
        code: 'too_large',
      });
    });

    test('an outage is PortUnavailableError for the documents port', async () => {
      const world = make();
      world.goDown();
      const error = await world.documents.fetchPage(world.page.link).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PortUnavailableError);
      expect((error as PortUnavailableError).port).toBe('documents');
    });

    test('a link that is not text, or is absurdly long, is refused and not thrown on', async () => {
      const world = make();
      for (const link of ['', ' ', 'not a link', `${world.page.link}${'x'.repeat(5000)}`, '\u0000']) {
        await expect(world.documents.fetchPage(link)).rejects.toBeInstanceOf(DocumentRefusedError);
      }
      expect(world.requests()).toBe(0);
    });
  });
}
