# Review benchmark

Fifty real bug fixes from open-source Python and JavaScript projects, each
turned around into a pull request that puts the bug back. The lines the fix
touched are the answer key. `npm run eval` sends every case through the same
review engine production uses and counts how many bugs the reviewer finds.

## Files

- `cases/<id>.json`: one case. For each changed file: the buggy file content,
  the fix reversed (fixed -> buggy, in GitHub's per-file patch format), and
  `groundTruth`, the buggy line numbers the fix changed. A fix that only
  inserts lines (a missing check) points at the lines on either side of the gap.
- `sources.json`: the bugs the cases are built from.
- `candidates.json`: every bug that passed the filters when the benchmark was
  built, and how many were rejected for each reason (the rejection counts
  include the two excluded projects below).
- `cache/`: recorded model answers, keyed by a hash of the request, including
  answers the provider rejected as unreadable. They make reruns free and let
  CI replay a run without an API key.
- `results/`: one file per model and prompt, written by `npm run eval`.
- `smoke.json`: the provider, model, prompt, control flag and cases CI replays.
  After an intended change, record the new requests with a live run, then
  `npm run eval -- --smoke --update`.

## How the cases were chosen

`npm run eval:build -- --discover` reads every bug in
[BugsInPy](https://github.com/soarsmu/BugsInPy) (Python) and
[BugsJS](https://github.com/BugsJS) (JavaScript). Both datasets list real fix
commits with the test changes already split off. A bug becomes a candidate
when its fix:

- edits one or two existing source files (tests, docs and examples don't count),
- changes at most 20 lines,
- removes or changes at least one line (a fix that only adds code, such as a
  new feature, leaves nothing in the buggy version to point at),
- applies cleanly to the buggy file, which is at most 3 000 lines long.

Ansible and PencilBlue are GPL-3.0, so their code is left out of this
repository. Of the 954 bugs checked, 571 from the other 25 projects pass. Two
per project are picked, spread evenly by bug number, and `npm run eval:build`
fetches them into `cases/`.

The PR title the model sees is `Update <file names>`: the fix's commit message
would give the answer away.

## Scoring

A finding is a **hit** when it is in a file the fix changed, within 3 lines of
a ground-truth line. A case is **caught** when at least one finding hits.

- **Recall**: caught cases / cases.
- **Precision**: hits / findings. This is a lower bound: a finding that misses
  the planted bug can still be a real problem in the code.
- **False positives per case**: findings that miss, divided by cases.

### The clean-fix control

Recall alone rewards a reviewer that flags every changed line: the diffs are
small, so a finding anywhere in them lands near the bug. With `--control`,
each case is also reviewed the other way round, as the original fix (the
fixed file, the fix as the patch). A finding within 3 lines of a line the fix
wrote is a false alarm on correct code.

- **Clean fix flagged**: share of fixes with a false alarm.
- **Net recall**: share of cases where the bug was caught *and* its fix was
  left alone, i.e. the reviewer told the buggy version from the fixed one.

A case whose fix could not be reviewed (a network error) is left out of these
two. The control doubles the calls.

Each metric is reported for every finding and again for `critical` and
`warning` only, which is what a repo with `severity_threshold: warning` sees.
A model whose answer can't be parsed, even after the reviewer's second try,
misses that file; a case that fails for another reason (a network error) is
left out and counted separately.

### Verifying findings

With `--verify`, every finding is checked once more before it is scored, and
only an explicit rejection drops it. `--verify no-tools` is one extra call per
finding; `--verify tools` makes the checker read or search the repository at
least once, and up to three times, before it decides. `npm run eval:repos` downloads each project at its
buggy commit into `eval/repos/` (not committed) for those tools; the files the
case changes are replaced by the version under review. Rejected findings are
kept in the result file with the reason. A replay of a tools run needs the same
repositories, so the CI smoke set does not use it.

## Limits

- These are well-known projects, so a model may have seen the fixes in training.
- One run per model and prompt at temperature 0; differences of a case or two
  are noise.
- A reverted fix reads like an odd PR (it removes a check, say), which may make
  some bugs easier to spot than they were when first written. The clean-fix
  control measures how much of the recall comes from that.
- Python and JavaScript only, and small fixes only.

## Sources and licenses

Case files contain source code from these projects, under their own licenses.

| Project | Dataset | License |
| --- | --- | --- |
| [black](https://github.com/psf/black) | BugsInPy | MIT |
| [cookiecutter](https://github.com/cookiecutter/cookiecutter) | BugsInPy | BSD-3-Clause |
| [fastapi](https://github.com/tiangolo/fastapi) | BugsInPy | MIT |
| [httpie](https://github.com/httpie/httpie) | BugsInPy | BSD-3-Clause |
| [keras](https://github.com/keras-team/keras) | BugsInPy | Apache-2.0 |
| [luigi](https://github.com/spotify/luigi) | BugsInPy | Apache-2.0 |
| [matplotlib](https://github.com/matplotlib/matplotlib) | BugsInPy | Matplotlib License (PSF-based) |
| [pandas](https://github.com/pandas-dev/pandas) | BugsInPy | BSD-3-Clause |
| [PySnooper](https://github.com/cool-RR/PySnooper) | BugsInPy | MIT |
| [sanic](https://github.com/sanic-org/sanic) | BugsInPy | MIT |
| [scrapy](https://github.com/scrapy/scrapy) | BugsInPy | BSD-3-Clause |
| [spaCy](https://github.com/explosion/spaCy) | BugsInPy | MIT |
| [thefuck](https://github.com/nvbn/thefuck) | BugsInPy | MIT |
| [tornado](https://github.com/tornadoweb/tornado) | BugsInPy | Apache-2.0 |
| [tqdm](https://github.com/tqdm/tqdm) | BugsInPy | MPL-2.0 and MIT |
| [youtube-dl](https://github.com/ytdl-org/youtube-dl) | BugsInPy | Unlicense |
| [bower](https://github.com/bower/bower) | BugsJS | MIT |
| [eslint](https://github.com/eslint/eslint) | BugsJS | MIT |
| [express](https://github.com/expressjs/express) | BugsJS | MIT |
| [hessian.js](https://github.com/node-modules/hessian.js) | BugsJS | MIT |
| [hexo](https://github.com/hexojs/hexo) | BugsJS | MIT |
| [karma](https://github.com/karma-runner/karma) | BugsJS | MIT |
| [mongoose](https://github.com/Automattic/mongoose) | BugsJS | MIT |
| [node-redis](https://github.com/redis/node-redis) | BugsJS | MIT |
| [shields](https://github.com/badges/shields) | BugsJS | CC0-1.0 |

BugsInPy: Widyasari et al., "BugsInPy: A Database of Existing Bugs in Python
Programs to Enable Controlled Testing and Debugging Studies", ESEC/FSE 2020.
BugsJS: Gyimesi et al., "BugsJS: a Benchmark of JavaScript Bugs", ICST 2019.
