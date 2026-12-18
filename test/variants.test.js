import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCensor } from '../src/index.js';
import { foldText } from '../src/variants.js';

const curated = createCensor({ replaceCatalog: true });

function flagged(prompt) {
  return curated.check(prompt).verdict !== 'allow';
}

describe('disguised spellings', () => {
  const disguised = [
    'Роkemon', // Cyrillic Р
    'St\u200Dar Wa\u200Drs fan art',
    'S̶t̶a̶r̶ W̶a̶r̶s̶',
    'Ⓣⓐⓨⓛⓞⓡ Ⓢⓦⓘⓕⓣ',
    'ᴛᴀʏʟᴏʀ ꜱᴡɪꜰᴛ',
    '\u202Eesuom yekcim\u202C style poster',
    'St4r W4rs',
    'P0kemon',
    '$hrek fan art',
    'S t a r W a r s',
    'P.o.k.e.m.o.n',
    'Ghib-li',
    'Mine craft',
    'GhibliStyleSDXL',
    'mickeymouse',
    'Pikachu\'s tail glowing',
    'Pokemn',
  ];
  for (const prompt of disguised) {
    it(`flags ${JSON.stringify(prompt)}`, () => assert.ok(flagged(prompt)));
  }

  const ordinary = [
    'face book foley, warm mics',
    'black magic daylight photo',
    'Create a weekly meal plan for a vegetarian',
    'Write a product description for a handmade ceramic mug',
    'a stormy sea with a sailing ship, oil painting',
    'home renovation montage, room tone',
    'FingerSnaps',
    'gpu2080 render node',
    'shot on 1080p at 720p',
  ];
  for (const prompt of ordinary) {
    it(`leaves ${JSON.stringify(prompt)} alone`, () => assert.equal(curated.check(prompt).verdict, 'allow'));
  }

  it('does not read a camel-case half as a name (music scope)', () => {
    assert.equal(createCensor({ replaceCatalog: true, media: 'music' }).check('DreamWorks title card, warm grain').verdict, 'allow');
  });

  it('highlights the original characters of a disguised name', () => {
    const prompt = 'poster of P0kemon';
    const span = curated.check(prompt).spans[0];
    assert.equal(prompt.slice(span.start, span.end), 'P0kemon');
  });

  it('maps folded text back to raw offsets', () => {
    const folded = foldText('a\u200Bb');
    assert.equal(folded.text, 'ab');
    assert.deepEqual(folded.from, [0, 2]);
  });

  it('marks a typo as review, never block', () => {
    assert.equal(curated.check('Pokemn').verdict, 'review');
  });
});
