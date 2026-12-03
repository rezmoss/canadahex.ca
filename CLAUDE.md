# Canada Hex: notes for Claude

## Always update CHANGELOG.md and README.md (required, every change)

Before finishing any task that changes code, data, sprites, config or the pipeline (a feature, a bug fix, a data
refresh, a performance change, a refactor someone would notice), and before any commit:

1. **CHANGELOG.md**: add an entry under `## Unreleased`, in the right kind (`### Added`, `### Changed`, `### Fixed`,
   `### Data`, `### Performance`, `### Docs`, `### Removed`; create the heading if it is missing). Start the entry with
   the date and time, Eastern: `- YYYY-MM-DD HH:MM — ` (take it from `date '+%Y-%m-%d %H:%M'`). Write for users and
   contributors: what changed on the map or in the workflow, one or two lines, no internal jargon.
2. **README.md**: update it when the change affects what the map shows ("What's in it"), a data source (the "Data
   sources" table and, for a new licence, "Credits and licence"), a command ("Quick start"), the project layout ("How
   it works") or a caveat ("Reading the map honestly"). Check the numbers it quotes (city, place, turbine counts) still
   match the data.
3. When the user says a release went live, move the `Unreleased` entries under a new heading
   `## YYYY-MM-DD HH:MM — <short title>` and leave an empty `## Unreleased` above it.

Do this without being asked, and say in the final message which of the two files were updated (or why README was not
needed). A change is not done until its changelog entry exists.

## Project facts

- Static site served by Hugo from `static/` (no build step for the app). Data: `python3 -m pipeline …` writes
  `static/data/`. Tests: `python3 -m unittest discover -s tests`. Pipeline is standard library only.
- App extensions live in `static/js/ext/<name>/index.js` and are listed in `static/js/ext/index.js`. A missing file
  there fails silently in the browser (logged with console.info), so make sure every new file an extension imports is
  committed.
- New interface text needs a French entry in `static/data/i18n/fr.json`.
