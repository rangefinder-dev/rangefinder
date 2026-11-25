import { describe, expect, it } from 'vitest';
import { storageToText } from './storage-text.js';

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
      const text = storageToText(hostile);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
      expect(text).not.toMatch(/<\/?[a-z][^<>]*>/i);
    }
    expect(storageToText('a < b and c > d')).toBe('a < b and c > d');
    expect(storageToText('</ac:structured-macro></p></div>after')).toBe('after');
  });
});
