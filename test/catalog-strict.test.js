import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCensor } from '../src/index.js';

const full = createCensor();
const loose = createCensor({ strictCatalog: false });

describe('shipped catalog needs name-like evidence', () => {
  const ordinary = [
    'golden hour portrait, motion blur, depth of field',
    'Emma reading by the window',
    'Hurricane season\nwe keep the windows shut',
    'Soft Light Film Grain Warm Tones',
    'a song with a slow build',
  ];
  for (const prompt of ordinary) {
    it(`leaves ${JSON.stringify(prompt)} alone`, () => assert.equal(full.check(prompt).verdict, 'allow'));
  }

  it('still flags named titles and listed names', () => {
    assert.notEqual(full.check('a lullaby version of Bohemian Rhapsody').verdict, 'allow');
    assert.notEqual(full.check('Gladiator soundtrack vocal lament').verdict, 'allow');
    assert.notEqual(full.check('star wars poster').verdict, 'allow');
  });

  it('can be turned off', () => {
    assert.notEqual(loose.check('golden hour portrait, motion blur, depth of field').verdict, 'allow');
  });
});
