import { describe, expect, it } from 'vitest';
import {
  buildInviteDeepLink,
  buildInviteUrl,
  isValidInviteCode,
  parseInviteInput,
  parseSilverhandDeepLink,
} from '../src/invite-link.js';

describe('invite-link helpers', () => {
  const sampleCode = 'AbCdEfGh12345678_-XyZw';

  it('builds canonical HTTPS and deep link URLs', () => {
    expect(buildInviteUrl('https://chat.example.com/', sampleCode)).toBe(
      `https://chat.example.com/invite/${sampleCode}`,
    );
    expect(buildInviteDeepLink('https://chat.example.com:8443/', sampleCode)).toBe(
      `silverhand://invite?server=${encodeURIComponent('https://chat.example.com:8443')}&code=${sampleCode}`,
    );
  });

  it('parses HTTPS invite links, deep links, and raw codes', () => {
    expect(parseInviteInput(`https://chat.example.com/invite/${sampleCode}`)).toEqual({
      serverUrl: 'https://chat.example.com',
      code: sampleCode,
    });
    expect(
      parseInviteInput(
        `silverhand://invite?server=${encodeURIComponent('https://chat.example.com')}&code=${sampleCode}`,
      ),
    ).toEqual({
      serverUrl: 'https://chat.example.com',
      code: sampleCode,
    });
    expect(parseInviteInput(`  ${sampleCode}  `)).toEqual({
      serverUrl: null,
      code: sampleCode,
    });
  });

  it('rejects insecure remote http links unless explicitly allowed, while allowing loopback', () => {
    expect(parseInviteInput(`http://chat.example.com/invite/${sampleCode}`)).toBeNull();
    expect(
      parseInviteInput(`http://chat.example.com/invite/${sampleCode}`, {
        allowInsecureRemote: true,
      }),
    ).toEqual({
      serverUrl: 'http://chat.example.com',
      code: sampleCode,
    });
    expect(parseInviteInput(`http://127.0.0.1:8080/invite/${sampleCode}`)).toEqual({
      serverUrl: 'http://127.0.0.1:8080',
      code: sampleCode,
    });
  });

  it('rejects malformed codes and non-invite silverhand:// URIs', () => {
    expect(isValidInviteCode('short')).toBe(false);
    expect(isValidInviteCode('has space here')).toBe(false);
    expect(parseSilverhandDeepLink('silverhand://agent/Shannon')).toBeNull();
    expect(parseSilverhandDeepLink('silverhand://workspace/silverhand/general')).toBeNull();
    expect(parseInviteInput('https://chat.example.com/other/AbCdEfGh12345678')).toBeNull();
  });
});
