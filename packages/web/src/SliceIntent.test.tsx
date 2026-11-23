import type { IntentBlock } from '@rangefinder-dev/core/model';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SliceIntent } from './SliceIntent';

const blocks: IntentBlock[] = [
  { type: 'heading', level: 1, text: 'Why' },
  { type: 'paragraph', text: 'Members lose receipts.\nSo they photograph them.' },
  {
    type: 'list',
    ordered: false,
    items: [
      { text: 'one item', depth: 0 },
      { text: 'by photo', depth: 1 },
      { text: 'from the camera', depth: 2 },
      { text: 'one claim', depth: 0 },
    ],
  },
  { type: 'list', ordered: true, items: [{ text: 'first', depth: 0 }] },
  { type: 'code', text: 'if (x) {\n  y(); }' },
  { type: 'quote', text: 'said a member' },
  { type: 'rule' },
];

describe('SliceIntent', () => {
  it('says so when there is no intent at all', () => {
    render(<SliceIntent intent="  " blocks={[]} />);
    expect(screen.getByText('No intent recorded')).toBeVisible();
  });

  it('renders each block as the element it is', () => {
    const { container } = render(<SliceIntent intent="ignored when there are blocks" blocks={blocks} />);
    expect(screen.queryByText(/ignored when there are blocks/)).not.toBeInTheDocument();

    expect(screen.getByRole('heading', { level: 3, name: 'Why' })).toBeVisible();
    const paragraph = screen.getByText(/Members lose receipts/);
    expect(paragraph.tagName).toBe('P');
    // The line break is in the text; the stylesheet is what shows it.
    expect(paragraph.textContent).toBe('Members lose receipts.\nSo they photograph them.');
    expect(paragraph).toHaveClass('intent-text');

    const [outer, inner, innermost, ordered] = screen.getAllByRole('list');
    expect(outer?.tagName).toBe('UL');
    expect(ordered?.tagName).toBe('OL');
    expect(within(ordered as HTMLElement).getByText('first')).toBeVisible();
    // Nesting is real nesting: the inner list sits inside the item it belongs to.
    expect(inner?.parentElement?.tagName).toBe('LI');
    expect(inner?.parentElement?.parentElement).toBe(outer);
    expect(inner?.parentElement).toHaveTextContent(/^one item/);
    expect(innermost?.parentElement?.parentElement).toBe(inner);
    expect(Array.from(outer?.children ?? []).map((li) => li.firstChild?.textContent)).toEqual([
      'one item',
      'one claim',
    ]);

    expect(container.querySelector('pre')?.textContent).toBe('if (x) {\n  y(); }');
    expect(container.querySelector('blockquote')).toHaveTextContent('said a member');
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('keeps the heading order valid under the page\'s own "Intent" heading', () => {
    render(
      <SliceIntent
        intent=""
        blocks={[
          { type: 'heading', level: 4, text: 'Starts deep' },
          { type: 'heading', level: 1, text: 'Top' },
          { type: 'heading', level: 6, text: 'Jumps down' },
          { type: 'heading', level: 6, text: 'Same again' },
          { type: 'heading', level: 4, text: 'Back up' },
        ]}
      />,
    );
    const levels = screen.getAllByRole('heading').map((heading) => Number(heading.tagName.slice(1)));
    // Never above h3, never below h6, and never down by more than one step at a time.
    expect(levels).toEqual([3, 3, 4, 4, 4]);
  });

  it('holds a heading six levels deep at h6', () => {
    const deep: IntentBlock[] = [1, 2, 3, 4, 5, 6].map((level) => ({
      type: 'heading',
      level,
      text: `L${level}`,
    }));
    render(<SliceIntent intent="" blocks={deep} />);
    expect(screen.getAllByRole('heading').map((heading) => heading.tagName)).toEqual([
      'H3',
      'H4',
      'H5',
      'H6',
      'H6',
      'H6',
    ]);
  });

  it('shows markup in the text as the characters it is', () => {
    const hostile = '<img src=x onerror=alert(1)> <a href="javascript:alert(1)">x</a> [y](javascript:z)';
    const { container } = render(
      <SliceIntent
        intent=""
        blocks={[
          { type: 'paragraph', text: hostile },
          { type: 'heading', level: 2, text: hostile },
          { type: 'list', ordered: false, items: [{ text: hostile, depth: 0 }] },
          { type: 'code', text: hostile },
          { type: 'quote', text: hostile },
        ]}
      />,
    );
    expect(container.querySelector('img, a, script')).toBeNull();
    expect(screen.getAllByText(hostile)).toHaveLength(5);
  });

  it('copes with list depths that jump or start deep', () => {
    render(
      <SliceIntent
        intent=""
        blocks={[
          {
            type: 'list',
            ordered: true,
            items: [
              { text: 'starts deep', depth: 3 },
              { text: 'jumps', depth: 5 },
              { text: 'back', depth: 0 },
            ],
          },
        ]}
      />,
    );
    const lists = screen.getAllByRole('list');
    expect(lists).toHaveLength(2);
    expect(lists.every((list) => list.tagName === 'OL')).toBe(true);
    expect(lists[1]).toHaveTextContent('jumps');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  describe('with no blocks', () => {
    it('falls back to the plain text, a paragraph for each run of lines between blank ones', () => {
      const { container } = render(<SliceIntent intent={'One\nstill one\n\n\nTwo\n \nThree'} blocks={[]} />);
      const paragraphs = Array.from(container.querySelectorAll('p')).map((p) => p.textContent);
      expect(paragraphs).toEqual(['One\nstill one', 'Two', 'Three']);
    });
  });

  describe('a long intent', () => {
    const long: IntentBlock[] = Array.from({ length: 30 }, (_, i) => ({
      type: 'paragraph',
      text: `Paragraph number ${i + 1}`,
    }));

    it('is collapsed behind a button, and opens and closes', async () => {
      const user = userEvent.setup();
      render(<SliceIntent intent="" blocks={long} />);
      const button = screen.getByRole('button', { name: 'Show all of the intent' });
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByText('Paragraph number 1')).toBeVisible();
      expect(screen.queryByText('Paragraph number 30')).not.toBeInTheDocument();
      expect(document.querySelectorAll('p.intent-text').length).toBeLessThanOrEqual(12);

      await user.click(button);
      expect(screen.getByText('Paragraph number 30')).toBeVisible();
      const less = screen.getByRole('button', { name: 'Show less of the intent' });
      expect(less).toHaveAttribute('aria-expanded', 'true');
      // The same button, so the keyboard stays where it was.
      expect(less).toBe(button);
      expect(less).toHaveFocus();

      await user.click(less);
      expect(screen.queryByText('Paragraph number 30')).not.toBeInTheDocument();
      expect(button).toHaveAttribute('aria-expanded', 'false');
    });

    it('names the region the button opens', () => {
      render(<SliceIntent intent="" blocks={long} />);
      const button = screen.getByRole('button', { name: 'Show all of the intent' });
      const controlled = document.getElementById(button.getAttribute('aria-controls') ?? '');
      expect(controlled).toContainElement(screen.getByText('Paragraph number 1'));
    });

    it('is cut inside one very long paragraph, and marked', () => {
      render(<SliceIntent intent="" blocks={[{ type: 'paragraph', text: 'word '.repeat(1000) }]} />);
      expect(screen.getByRole('button', { name: 'Show all of the intent' })).toBeVisible();
      const shown = document.querySelector('p.intent-text')?.textContent ?? '';
      expect(shown.length).toBeLessThanOrEqual(1201);
      expect(shown.endsWith('…')).toBe(true);
    });

    it('is cut inside a long list, by items', () => {
      const items = Array.from({ length: 40 }, (_, i) => ({ text: `item ${i + 1}`, depth: 0 }));
      render(<SliceIntent intent="" blocks={[{ type: 'list', ordered: false, items }]} />);
      expect(screen.getByRole('button', { name: 'Show all of the intent' })).toBeVisible();
      expect(screen.getAllByRole('listitem').length).toBeLessThanOrEqual(12);
    });

    it('collapses the plain text too', () => {
      const text = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
      render(<SliceIntent intent={text} blocks={[]} />);
      expect(screen.getByRole('button', { name: 'Show all of the intent' })).toBeVisible();
      expect(screen.queryByText(/line 40/)).not.toBeInTheDocument();
    });

    it('a short intent has no button', () => {
      render(<SliceIntent intent="" blocks={blocks} />);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
  });
});

describe('addresses in the intent', () => {
  const name = (address: string) => `${address} (opens in a new tab)`;

  it('are links in headings, paragraphs, list items and quotes, and never in code', () => {
    render(
      <SliceIntent
        intent=""
        blocks={[
          { type: 'heading', level: 1, text: 'Why https://example.com/h' },
          { type: 'paragraph', text: 'The design (https://example.com/p) says so.' },
          {
            type: 'list',
            ordered: false,
            items: [
              { text: 'outer https://example.com/outer', depth: 0 },
              { text: 'inner https://example.com/inner', depth: 1 },
            ],
          },
          { type: 'quote', text: 'said https://example.com/q' },
          { type: 'code', text: 'curl https://example.com/code' },
        ]}
      />,
    );
    for (const end of ['h', 'p', 'outer', 'inner', 'q']) {
      const address = `https://example.com/${end}`;
      expect(screen.getByRole('link', { name: name(address) })).toHaveAttribute('href', address);
    }
    expect(screen.getByRole('link', { name: name('https://example.com/h') }).closest('h3')).not.toBeNull();
    expect(
      screen.getByRole('link', { name: name('https://example.com/q') }).closest('blockquote'),
    ).not.toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(screen.getByText('curl https://example.com/code').tagName).toBe('CODE');
  });

  it('are links in plain text with no blocks, and only when they are https', () => {
    render(<SliceIntent intent="See https://example.com/doc and http://example.com/old" blocks={[]} />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/doc');
  });

  it('an address cut where a long intent is clipped is not a link until all of it is shown', async () => {
    const address = `https://example.com/${'a'.repeat(100)}`;
    const text = `${'word '.repeat(236)}${address}`;
    render(<SliceIntent intent="" blocks={[{ type: 'paragraph', text }]} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all of the intent' }));
    expect(screen.getByRole('link')).toHaveAttribute('href', address);
  });
});
