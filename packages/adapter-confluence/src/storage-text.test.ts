import { describe, expect, it } from 'vitest';
import { StorageRefusedError, storageToText, storageToTextYielding } from './storage-text.js';

describe('storageToText', () => {
  it('keeps the words and the line structure, and drops every tag', () => {
    const text = storageToText(
      '<h1>Claims</h1><p>A policy holder can <strong>claim</strong> for one item.</p>' +
        '<ul><li>Photo of the receipt</li><li>One item only</li></ul>' +
        '<table><tbody><tr><th>Limit</th><td>500</td></tr></tbody></table>',
    );
    expect(text).toBe(
      'Claims\nA policy holder can claim for one item.\n- Photo of the receipt\n- One item only\nLimit | 500',
    );
  });

  it('decodes entities once, so text that looks like a tag is still only text', () => {
    expect(storageToText('<p>5 &lt; 6 &amp;&amp; a&nbsp;b &#x41;&#66; &amp;lt;b&amp;gt;</p>')).toBe(
      '5 < 6 && a b AB &lt;b&gt;',
    );
  });

  it('ignores macros, images, attachments, scripts and styles, with everything inside them', () => {
    const text = storageToText(
      '<p>Before</p>' +
        '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">T</ac:parameter>' +
        '<ac:rich-text-body><p>Inside a macro</p>' +
        '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[nested]]></ac:plain-text-body></ac:structured-macro>' +
        '</ac:rich-text-body></ac:structured-macro>' +
        '<ac:image><ri:attachment ri:filename="secret.png" /></ac:image>' +
        '<script>alert(1)</script><style>p{}</style><!-- a comment -->' +
        '<p onclick="steal()">After</p>',
    );
    expect(text).toBe('Before\nAfter');
  });

  it('keeps the words of a link and of text in CDATA outside a macro', () => {
    expect(
      storageToText(
        '<p>See <ac:link><ri:page ri:content-title="Other" /><ac:plain-text-link-body><![CDATA[the other page]]></ac:plain-text-link-body></ac:link> and <a href="https://x.example">this</a>.</p>',
      ),
    ).toBe('See the other page and this.');
  });

  it('never leaves a control character, and survives markup that is broken or hostile', () => {
    for (const hostile of [
      '<p>unclosed',
      '<<<>>><p>x</p>',
      'a < b and c > d',
      '<ac:structured-macro>never closed <p>text</p>',
      '</ac:structured-macro></p></div>after',
      `<p>${'\u0000\u001b[31m'}red</p>`,
      '<![CDATA[open',
      '<!-- open',
      '<img src=x onerror=alert(1)>',
      '<p>a</p>'.repeat(20_000),
      '<'.repeat(100_000),
      '<a'.repeat(900_000),
      `${'<div>'.repeat(50_000)}deep`,
    ]) {
      const started = Date.now();
      // Refused at once, or reduced: either way quickly, and never with markup left in.
      let text = '';
      try {
        text = storageToText(hostile);
      } catch (error) {
        expect(error).toBeInstanceOf(StorageRefusedError);
      }
      expect(Date.now() - started).toBeLessThan(2000);
      expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
      expect(text).not.toMatch(/<\/?[a-z][^<>]*>/i);
    }
    expect(storageToText('a < b and c > d')).toBe('a < b and c > d');
    expect(storageToText('</ac:structured-macro></p></div>after')).toBe('after');
  });
});

describe('after review: quoted attributes', () => {
  it('a ">" inside a quoted attribute does not end the tag or leak the attribute', () => {
    expect(storageToText('<p title="a > b" data-x=\'c > d\'>text</p>')).toBe('text');
    expect(storageToText('<a href="https://x.example/?a=1&gt;2" title=">>> secret attr">link</a>')).toBe(
      'link',
    );
  });

  it('"/>" inside a macro\u2019s attribute does not let the macro\u2019s contents through', () => {
    expect(
      storageToText(
        '<p>Before</p><ac:structured-macro ac:name="info" ac:x="/>"><ac:rich-text-body><p>Inside</p></ac:rich-text-body></ac:structured-macro><p>After</p>',
      ),
    ).toBe('Before\nAfter');
    expect(storageToText("<script data-x='/>'>alert(1)</script>ok")).toBe('ok');
  });

  it('a tag that never ends takes the rest with it: nothing of it is shown as text', () => {
    expect(storageToText('kept <p title="never closed >text and more')).toBe('kept');
    expect(storageToText('kept <b and no end')).toBe('kept');
  });
});

describe('after review: nothing stalls', () => {
  const timed = (run: () => unknown) => {
    const started = Date.now();
    let threw: unknown;
    try {
      run();
    } catch (error) {
      threw = error;
    }
    return { ms: Date.now() - started, threw };
  };

  it('empty table cells by the hundred thousand are quick', () => {
    const { ms, threw } = timed(() =>
      expect(storageToText(`<tr>${'<td></td>'.repeat(100_000)}</tr>`)).toBe(''),
    );
    expect(threw).toBeUndefined();
    expect(ms).toBeLessThan(700);
    expect(storageToText('<tr><td>a</td><td></td><td></td></tr><tr><td>b</td><td>c</td></tr>')).toBe(
      'a\nb | c',
    );
  });

  it('60,000 opened and 60,000 unmatched closes are quick, and stay skipped; 100,000 of each are refused at once', () => {
    const refused = timed(() => storageToText('<svg>'.repeat(100_000) + '</math>'.repeat(100_000)));
    expect(refused.threw).toBeInstanceOf(StorageRefusedError);
    expect(refused.ms).toBeLessThan(100);
    const hostile = `${'<svg>'.repeat(60_000) + '</math>'.repeat(60_000)}<p>still inside</p>`;
    const { ms, threw } = timed(() => expect(storageToText(hostile)).toBe(''));
    expect(threw).toBeUndefined();
    expect(ms).toBeLessThan(700);
    // Properly closed, however deep, the text after is read.
    expect(storageToText(`${'<svg>'.repeat(5_000)}x${'</svg>'.repeat(5_000)}after`)).toBe('after');
  });

  it('text full of "<" that is no tag is quick', () => {
    const { ms } = timed(() => storageToText('&lt;a '.repeat(150_000)));
    expect(ms).toBeLessThan(700);
  });

  it('refuses at once what is longer than it will reduce, or would come to more text than a page may hold', () => {
    const tooLong = timed(() => storageToText('<td></td>'.repeat(215_000)));
    expect(tooLong.threw).toBeInstanceOf(StorageRefusedError);
    expect((tooLong.threw as StorageRefusedError).why).toBe('too_large');
    expect(tooLong.ms).toBeLessThan(100);
    const tooMuch = timed(() =>
      storageToText(`<p>${'word '.repeat(90_000)}</p>`, { maxOutputChars: 200_000 }),
    );
    expect((tooMuch.threw as StorageRefusedError).why).toBe('too_large');
  });

  it('stops when its time is up, and says so', () => {
    let clock = 0;
    const result = timed(() =>
      storageToText('<p>a</p>'.repeat(50_000), { budgetMs: 50, now: () => (clock += 10) }),
    );
    expect(result.threw).toBeInstanceOf(StorageRefusedError);
    expect((result.threw as StorageRefusedError).why).toBe('too_slow');
  });

  it('gives the event loop its turn while it reduces a large page', async () => {
    let turns = 0;
    const timer = setInterval(() => {
      turns += 1;
    }, 0);
    const text = await storageToTextYielding('<p>word</p>'.repeat(80_000));
    clearInterval(timer);
    expect(text.split('\n')).toHaveLength(80_000);
    expect(turns).toBeGreaterThan(1);
  });
});
