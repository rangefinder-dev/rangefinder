import { describe, expect, it } from 'vitest';
import { readUpload, tidySourceText } from './sources.js';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('readUpload', () => {
  it('takes plain text and markdown as they are', () => {
    expect(readUpload('notes.md', bytes('# Decisions\r\n\r\n- Cap at 500\tfor the pilot'))).toEqual({
      ok: true,
      kind: 'text',
      text: '# Decisions\n\n- Cap at 500 for the pilot',
    });
    // A byte order mark is not text.
    expect(readUpload('a.txt', new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toMatchObject({ text: 'hi' });
  });

  it('reads a VTT or SRT transcript as who said what, without the timings', () => {
    const vtt =
      'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\n<v Ana Lima>We cap it at 500.</v>\n\n2\n00:00:05.000 --> 00:00:06.000\nAgreed.\n';
    expect(readUpload('call.vtt', bytes(vtt))).toEqual({
      ok: true,
      kind: 'transcript',
      text: 'Ana Lima: We cap it at 500.\nAgreed.',
    });
    const srt =
      '1\n00:00:01,000 --> 00:00:04,000\nBen: What about small claims?\n\n2\n00:00:05,000 --> 00:00:06,000\nNot this slice.\n';
    expect(readUpload('whatever.bin', bytes(srt))).toEqual({
      ok: true,
      kind: 'transcript',
      text: 'Ben: What about small claims?\nNot this slice.',
    });
  });

  it('goes by what the bytes are, never by the name', () => {
    const refused = (name: string, content: Uint8Array) => {
      const read = readUpload(name, content);
      expect(read.ok, name).toBe(false);
      if (!read.ok) expect(read.reason).toMatch(/plain text, markdown or a VTT or SRT transcript/);
    };
    refused('notes.txt', bytes('%PDF-1.7\nplain looking body'));
    refused('notes.md', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x41, 0x42]));
    refused('notes.txt', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    refused('notes.txt', new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]));
    refused('notes.txt', new Uint8Array([0x68, 0x69, 0x00, 0x68, 0x69]));
    refused('notes.txt', new Uint8Array([0x68, 0xc3, 0x28, 0x69]));
    refused('notes.txt', bytes('{\\rtf1\\ansi hello}'));
    refused('page.txt', bytes('  <!DOCTYPE html><html><body>x</body></html>'));
    refused('page.md', bytes('<html><script>x</script></html>'));
    refused('data.txt', bytes('<?xml version="1.0"?><a/>'));
    refused('esc.txt', bytes('hello \u001b[31m red'));
    expect(readUpload('empty.txt', bytes('   \n  '))).toEqual({ ok: false, reason: 'It holds no text.' });
    expect(readUpload('empty.txt', new Uint8Array())).toEqual({ ok: false, reason: 'It holds no text.' });
  });

  it('refuses a file past the bound, whole', () => {
    const read = readUpload('big.txt', bytes('x'.repeat(150_001)));
    expect(read).toEqual({
      ok: false,
      reason: 'It is larger than 150,000 bytes, which is the most one file may be.',
    });
  });
});

describe('tidySourceText', () => {
  it('makes line ends uniform and removes what is not text', () => {
    expect(tidySourceText('a\r\nb\rc\u2028d\u0000e\u202ef\tg')).toBe('a\nb\nc\ndef g');
  });
});
