import { describe, expect, it } from 'vitest';
import { countPrevEntries, findAllMarkers, headerVersion, latin1Slice } from '../src/core/bytes';
import { indexOfBytes, latin1Bytes, searchRawBytes, utf16beBytes } from '../src/core/search-core';
import { readFixture } from './helpers/run-fixture';

const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'));

describe('byte helpers', () => {
  it('finds every marker position', () => {
    expect(findAllMarkers(bytesOf('%%EOF\nfoo%%EOF'), '%%EOF')).toEqual([0, 9]);
    expect(findAllMarkers(bytesOf('nothing here'), '%%EOF')).toEqual([]);
  });

  it('counts /Prev entries followed by an offset', () => {
    expect(countPrevEntries(bytesOf('/Prev 1234 /Prev abc /Previous 12'))).toBe(1);
  });

  it('reads the header version', () => {
    expect(headerVersion(bytesOf('%PDF-1.7\n%âãÏÓ\n'))).toBe('1.7');
    expect(headerVersion(bytesOf('hello'))).toBeUndefined();
  });

  it('slices as Latin-1', () => {
    expect(latin1Slice(bytesOf('abcdef'), 2, 4)).toBe('cd');
    expect(latin1Slice(bytesOf('abc'), -5, 50)).toBe('abc');
  });

  it('matches raw term bytes in both encodings', () => {
    const haystack = new Uint8Array([...latin1Bytes('xx Jane yy')!, ...utf16beBytes('Jane')]);
    expect(indexOfBytes(haystack, latin1Bytes('Jane')!)).toBe(3);
    const raw = searchRawBytes(haystack, ['Jane', 'ab']);
    expect(raw.map((match) => `${match.encoding}@${match.offset}`)).toEqual([
      'latin1@3',
      'utf16be@10',
    ]);
  });

  it('skips terms that cannot be encoded as Latin-1', () => {
    expect(latin1Bytes('日本')).toBeNull();
  });
});

describe('fixture structure', () => {
  it('sees one revision in a fresh file and two in an incremental update', async () => {
    const clean = await readFixture('clean-text.pdf');
    expect(findAllMarkers(clean, '%%EOF')).toHaveLength(1);
    expect(countPrevEntries(clean)).toBe(0);
    const updated = await readFixture('incremental-update.pdf');
    expect(findAllMarkers(updated, '%%EOF')).toHaveLength(2);
    expect(countPrevEntries(updated)).toBe(1);
  });
});
