# Labelled library

`cases.jsonl` is a hand-labelled set of 4,216 strings written the way people type into
sliders.ntcai.xyz: slider names, training phrases, image and music prompts, negative
prompts, lyrics-box lines, merge names and creation titles.

- `label: "flag"` (2,266): a careful reviewer would send it to review or block. It names or
  clearly disguises a specific protected work, franchise, character, brand, or an in-copyright
  artist being imitated, or asks to copy a work.
- `label: "allow"` (1,950): ordinary creative language. Hard negatives are deliberate:
  generic styles and genres, everyday words that are also titles or brands, given names,
  public-domain works and artists (creator died before 1955), historical people.
- `class` says which kind of case it is (`pos_*` should flag, `neg_*` should pass).
  `surface` says which field it was typed into; `media` picks the censor scope.
- `split`: `dev` (70%) or `holdout` (30%), fixed by the first byte of sha256(text).
  Fix work should read only `dev` misses; `holdout` shows whether fixes generalise.

How it was made: five independent writers each covered one slice (music positives, image
positives, disguises, image negatives, music negatives) from general knowledge, labelling
blind (none of them ran or read this library). Items a reviewer could label either way were
left out. A sixth reviewer relabelled a random 600 blind and disagreed on none; 5 ambiguous
items were removed. No lyrics, poems or passages are included: titles and names only, and
lyrics-box lines are invented.

Measure:

    npm run measure                         # tables for both modes
    node scripts/measure-library.js --misses dev
    npm run measure:check                   # CI: fail if worse than baseline.json

Modes: `default` = curated list + catalog + heuristics; `curated` = curated list +
heuristics (`replaceCatalog: true`, what sliders.ntcai.xyz runs).

Engineering test data, not legal advice. Labels say what a cautious screen should send to a
human, not what is or isn't infringing.
