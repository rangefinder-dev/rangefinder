import { expect, test } from 'vitest';
import { KeyError, newKey, open, readKey, seal } from './seal.js';

const key = () => readKey(newKey(), 'RF_KEY');

test('a fresh key is 32 bytes of base64, and no two are alike', () => {
  const one = newKey();
  expect(Buffer.from(one, 'base64')).toHaveLength(32);
  expect(newKey()).not.toBe(one);
});

test('what is sealed opens again under the same key and the same name', () => {
  const k = key();
  expect(open(k, 'A_NAME', seal(k, 'A_NAME', 'the value'))).toBe('the value');
});

test('each sealing uses a nonce of its own, so the same value never seals alike twice', () => {
  const k = key();
  expect(seal(k, 'N', 'same').equals(seal(k, 'N', 'same'))).toBe(false);
});

test('a value sealed for one name does not open for another', () => {
  const k = key();
  expect(open(k, 'OTHER', seal(k, 'NAME', 'the value'))).toBeNull();
});

test('another key, a changed byte and a cut row all fail whole: no part of the value comes back', () => {
  const k = key();
  const sealed = seal(k, 'N', 'the value');
  expect(open(key(), 'N', sealed)).toBeNull();
  for (let at = 0; at < sealed.length; at += 1) {
    const changed = Buffer.from(sealed);
    changed[at] = (changed[at] ?? 0) ^ 1;
    expect(open(k, 'N', changed)).toBeNull();
  }
  expect(open(k, 'N', sealed.subarray(0, sealed.length - 1))).toBeNull();
  expect(open(k, 'N', Buffer.alloc(0))).toBeNull();
});

test('a key that is missing, not base64 or the wrong length is refused by name, never echoed', () => {
  const short = Buffer.alloc(16, 7).toString('base64');
  for (const bad of [undefined, '', '   ', 'not base64 at all!', short, `${newKey()}AAAA`]) {
    let message = '';
    try {
      readKey(bad, 'RF_KEY');
    } catch (error) {
      expect(error).toBeInstanceOf(KeyError);
      message = (error as Error).message;
    }
    expect(message).toContain('RF_KEY');
    if (bad?.trim()) expect(message).not.toContain(bad);
  }
});

test('a key with white space around it, as a pasted one has, is read', () => {
  const text = newKey();
  expect(readKey(` ${text}\n`, 'RF_KEY').equals(Buffer.from(text, 'base64'))).toBe(true);
});
