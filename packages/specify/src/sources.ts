import { GATHER_BOUNDS } from '@rangefinder-dev/core';

/*
 * The text a person hands to "Gather from sources". All of it is untrusted, and all of it is held
 * in memory for the one request: nothing here writes to disk or keeps anything.
 */

/** A source as it is sent to the model: where it came from, a label for people, and its text. */
export interface GatherSource {
  kind: 'pasted' | 'file' | 'page';
  /** Untrusted: a file's name, a page's title, or what the person called a paste. */
  label: string;
  text: string;
}

/** Line ends made uniform, and nothing that is not text: no control or invisible formatting characters. */
export function tidySourceText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '');
}

export type UploadRead =
  | { ok: true; kind: 'text' | 'transcript'; text: string }
  | { ok: false /** One fixed sentence. It never repeats what the file held. */; reason: string };

const NOT_TEXT =
  'It is not plain text, markdown or a VTT or SRT transcript, which are the only kinds of file read here.';
const refuse = (reason = NOT_TEXT): UploadRead => ({ ok: false, reason });

/** How files that are not text begin, including the ones made only of printable characters. */
const BINARY_STARTS: readonly number[][] = [
  [0x25, 0x50, 0x44, 0x46], // %PDF
  [0x50, 0x4b, 0x03, 0x04], // zip, and with it docx, xlsx, pptx
  [0x50, 0x4b, 0x05, 0x06],
  [0x7b, 0x5c, 0x72, 0x74, 0x66], // {\rtf
  [0xd0, 0xcf, 0x11, 0xe0], // old Office
  [0xff, 0xfe], // UTF-16
  [0xfe, 0xff],
];
/** Markup is not one of the kinds read: it would have to be reduced to text, and that is not done for uploads. */
const MARKUP_START = /^\s*(?:<!doctype\b|<html\b|<\?xml\b|<svg\b|<head\b|<body\b|<script\b)/i;
const CUE_TIMING = /^\d{1,3}:\d{2}(?::\d{2})?[.,]\d{3}\s+-->\s+\d{1,3}:\d{2}(?::\d{2})?[.,]\d{3}/;

/** A transcript as who said what: no cue numbers, no timings, no styling. */
function transcriptText(text: string): string {
  const lines: string[] = [];
  let afterBlank = true;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') {
      afterBlank = true;
      continue;
    }
    if (CUE_TIMING.test(line)) {
      afterBlank = false;
      continue;
    }
    // A cue's number or name: the one line between a blank line and a timing.
    if (afterBlank && /^[\w-]{1,40}$/.test(line)) continue;
    afterBlank = false;
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)\b/.test(line)) continue;
    const said = line
      // <v Ana Lima>words</v> is how VTT names a speaker.
      .replace(/^<v(?:\.[\w.-]+)?\s+([^>]{1,80})>/, '$1: ')
      .replace(/<\/?[a-z][^<>]{0,80}>/gi, '')
      .trim();
    if (said !== '') lines.push(said);
  }
  return lines.join('\n');
}

/**
 * An uploaded file as text, or why it is not read. What a file is, is decided from its bytes and
 * never from its name: valid UTF-8 with no control characters, not a document format, not markup.
 */
export function readUpload(_name: string, bytes: Uint8Array): UploadRead {
  if (bytes.byteLength > GATHER_BOUNDS.fileBytes) {
    return refuse(
      `It is larger than ${GATHER_BOUNDS.fileBytes.toLocaleString('en-GB')} bytes, which is the most one file may be.`,
    );
  }
  if (BINARY_STARTS.some((start) => start.every((byte, i) => bytes[i] === byte))) return refuse();
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return refuse();
  }
  // Text has line ends, tabs and form feeds, and no other control character.
  if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(decoded)) return refuse();
  if (MARKUP_START.test(decoded)) return refuse();
  const text = tidySourceText(decoded);
  if (text.trim() === '') return refuse('It holds no text.');
  const lines = text.split('\n');
  const isTranscript =
    /^WEBVTT(?:\s|$)/.test(text) || lines.slice(0, 6).some((line) => CUE_TIMING.test(line.trim()));
  if (isTranscript) {
    const said = transcriptText(text);
    return said === '' ? refuse('It holds no text.') : { ok: true, kind: 'transcript', text: said };
  }
  return { ok: true, kind: 'text', text: text.trim() };
}
