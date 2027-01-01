/**
 * Puts each column's name on every cell of a table, as data-label, so that on a phone the table can
 * be drawn as one stacked block per row (the stylesheet does that, under 40rem) with each value under
 * the name of its column. A table is never made to scroll sideways, and no column is squeezed to a
 * letter.
 *
 * It is done once for the whole page, from the header row each table already has, so no page has to
 * know about it. A table without a header row is left as it is.
 */

function labelsOf(table: HTMLTableElement): string[] {
  const head = table.tHead?.rows;
  const row = head && head.length > 0 ? head[head.length - 1] : undefined;
  if (!row) return [];
  const labels: string[] = [];
  for (const cell of Array.from(row.cells)) {
    const text = (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
    for (let i = 0; i < Math.max(cell.colSpan, 1); i++) labels.push(text);
  }
  return labels;
}

export function labelTable(table: HTMLTableElement): void {
  const labels = labelsOf(table);
  if (labels.length === 0) return;
  for (const body of [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])]) {
    for (const row of Array.from(body.rows)) {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        const label = labels[column] ?? '';
        // A row's own heading (a th) is its title on the stacked block, so it needs no label.
        if (cell.tagName === 'TD' && label !== '' && cell.getAttribute('data-label') !== label) {
          cell.setAttribute('data-label', label);
        }
        column += Math.max(cell.colSpan, 1);
      }
    }
  }
}

function labelAll(root: ParentNode): void {
  for (const table of Array.from(root.querySelectorAll('table'))) labelTable(table);
}

/** Labels every table now and whenever the page changes; the returned function stops it. */
export function watchTables(root: HTMLElement): () => void {
  let waiting = false;
  const observer = new MutationObserver(() => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      labelAll(root);
    });
  });
  labelAll(root);
  // Only what is added or changed in the content: attributes are not watched, so the labels set
  // here do not start another round.
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
}
