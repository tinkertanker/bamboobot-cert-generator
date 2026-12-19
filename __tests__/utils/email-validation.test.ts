import {
  isValidEmail,
  parseRecipients,
  parseRecipientsDetailed,
} from '@/utils/email-validation';

describe('email validation and recipient parsing', () => {
  describe('CRLF header-injection resistance', () => {
    it('rejects an address followed by an injected Bcc header', () => {
      const { valid, rejected } = parseRecipientsDetailed('ok@x.com\r\nBcc: evil@y.com');
      expect(valid).toEqual([]);
      expect(rejected).toEqual(['ok@x.com\r\nBcc: evil@y.com']);
    });

    it('never yields an accepted address containing \\r or \\n', () => {
      const attacks = [
        'ok@x.com\r\nBcc: evil@y.com',
        'a@b.com\nc@d.com',
        'ok@x.com,\r\nBcc:evil@y.com',
        'ok@x.com\r,evil@y.com',
      ];
      for (const attack of attacks) {
        for (const address of parseRecipients(attack)) {
          expect(address).not.toMatch(/[\r\n]/);
        }
      }
    });

    it('keeps only the clean address when an injection rides in on a separator', () => {
      // The token after the comma trims to "Bcc:evil@y.com", which fails validation.
      expect(parseRecipients('ok@x.com,\r\nBcc:evil@y.com')).toEqual(['ok@x.com']);
    });

    it('isValidEmail rejects embedded newlines (no multiline regex bypass)', () => {
      expect(isValidEmail('a@b.com\nc@d.com')).toBe(false);
      expect(isValidEmail('a@b.com\nBcc: evil@y.com')).toBe(false);
    });

    it('rejects raw CR/LF outright but parsing still yields the clean address', () => {
      // isValidEmail refuses any CR/LF-bearing input so direct callers cannot
      // forward a newline into a mail header; parseRecipients tokenizes and
      // trims first, so a trailing newline still produces the clean address.
      expect(isValidEmail('a@b.com\n')).toBe(false);
      expect(isValidEmail('a@b.com\r')).toBe(false);
      expect(parseRecipients('a@b.com\r\n')).toEqual(['a@b.com']);
    });
  });

  describe('parseRecipientsDetailed', () => {
    it('treats non-string request values as no recipients instead of throwing', () => {
      for (const value of [undefined, null, 42, ['a@b.com'], { to: 'a@b.com' }]) {
        expect(parseRecipientsDetailed(value)).toEqual({ valid: [], rejected: [] });
      }
    });

    it('deduplicates case-variant addresses to one normalised recipient', () => {
      const { valid, rejected } = parseRecipientsDetailed('A@B.com, a@b.com, A@b.COM');
      expect(valid).toEqual(['a@b.com']);
      expect(rejected).toEqual([]);
    });

    it('returns malformed tokens verbatim in the rejected list', () => {
      const { valid, rejected } = parseRecipientsDetailed(
        'good@x.com, not-an-email, @nodomain.com, missing-at.com'
      );
      expect(valid).toEqual(['good@x.com']);
      expect(rejected).toEqual(['not-an-email', '@nodomain.com', 'missing-at.com']);
    });

    it('rejects consecutive dots in the local part', () => {
      const { valid, rejected } = parseRecipientsDetailed('a..b@x.com');
      expect(valid).toEqual([]);
      expect(rejected).toEqual(['a..b@x.com']);
    });

    it('accepts an address of exactly 254 characters and rejects 255', () => {
      const domain = '@example.com'; // 12 chars
      const at254 = 'a'.repeat(254 - domain.length) + domain;
      const at255 = 'a'.repeat(255 - domain.length) + domain;
      expect(at254).toHaveLength(254);
      expect(at255).toHaveLength(255);

      expect(parseRecipientsDetailed(at254)).toEqual({ valid: [at254], rejected: [] });
      expect(parseRecipientsDetailed(at255)).toEqual({ valid: [], rejected: [at255] });
    });

    it.each([
      ['empty string', ''],
      ['whitespace only', '   \t  '],
    ])('returns empty results for %s', (_label, input) => {
      expect(parseRecipientsDetailed(input)).toEqual({ valid: [], rejected: [] });
    });

    it('rejects a trailing-dot domain', () => {
      const { valid, rejected } = parseRecipientsDetailed('a@b.com.');
      expect(valid).toEqual([]);
      expect(rejected).toEqual(['a@b.com.']);
    });

    it('preserves recipient order, deduplication and rejections across separator combinations', () => {
      const separators = [',', '; ', ';;', ', ;'];
      for (const first of separators) {
        for (const second of separators) {
          const input = `A@b.test${first}c@d.test${second}a@b.test`;
          const valid = ['a@b.test', 'c@d.test'];
          expect(parseRecipientsDetailed(input)).toEqual({ valid, rejected: [] });
          expect(parseRecipientsDetailed(`${input}${first}Bad`)).toEqual({ valid, rejected: ['Bad'] });
        }
      }
    });
  });
});
