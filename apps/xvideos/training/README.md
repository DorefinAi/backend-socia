# Training the X Videos headline model

Teaches Qwen3-14B (the model that writes a headline from a clip's screen text, step 4) to write like the desk, from
videos whose real desk headline we know. Nothing here runs on its own; each step is started by hand, in this order.
Run from `apps/xvideos` in PowerShell (Git Bash cannot see the share). Owner's choices: Qwen3-14B (not a VL model),
QLoRA rank 16, the system kept lightly loaded. Every training run is a version in the model registry (below).

| # | Script | Does | Time |
|---|---|---|---|
| 1 | `capture-pairs.ts` | Reads the screen and the anchor's first 45 s of every share clip whose **file name is the desk's headline**, and of the X posts in a dataset folder. Writes `XVIDEOS_CACHE\training\*-reads.jsonl`. Resumable. Needs the media service. The August X posts were read by a one-off script (`scripts/_baseline.mts`, not kept in git) instead (`Desktop\X Videos training data\baseline-august\reads.jsonl`, ~1,119 posts): there the anchor was read only where production reads it. | ~2 h for ~800 clips |
| 2 | `build-pairs.ts` | The reads as examples, exactly as production asks the model (rules in `pairs.ts`, below). Writes a new versioned dataset (below): `train.jsonl`, `val.jsonl`, `test.jsonl`, `build-report.json`, `manifest.json`. `--distill` asks `qwen3:14b` for each example's place and topic tags, every split (needs Ollama); answers are cached, so a rebuild asks only for new prompts. | ~1 s a new example with `--distill`, seconds without |
| 3 | `evaluate.ts` | Baseline: `qwen3:14b`, and with the 8 most similar desk headlines as style examples, on the latest dataset's test set (`--data <dataset dir>` for another). Needs Ollama. | ~10 min |
| 4a | `train_lora.py --pilot` | **First**: the whole flow on 16 train / 8 val / 4 test examples, 4 steps, evaluations at steps 2 and 4, no GGUF. Shows which tokens are learned and stops unless it is only the JSON answer. Writes a pilot version (never latest/best). | ~10 min (+ ~10 GB download the first time) |
| 4b | `train_lora.py` | The real run (fresh, or `--continue-from` a version): evaluated on val every half epoch, early stop, the best step judged once on the test set and exported as GGUF q4_k_m with an Ollama Modelfile. | fresh: ~2 h training at most (2 epochs; 28 Nov: ~63 min an epoch), + ~5-7 min a val judge (60 rows, 4 of them) + ~2 min eval_loss each, + ~16 min the test judge, + ~1 h export (estimates) |
| 5 | `evaluate.ts --models qwen3:14b,qwen3-xv` | After `ollama create qwen3-xv -f <version>\gguf\Modelfile`: the trained model against the baseline. Kept only if it wins; then `train_lora.py --promote vNNN`, and the worker uses it with `XVIDEOS_HEADLINE_MODEL=qwen3-xv`. | ~15 min |

Before step 1, `report-usable.ts` (rules in `usable.ts`, topics in `topics.ts`) says how much of the downloaded X
data is usable: total posts, posts with a Hindi desk headline, news only (the build's kind and headline rules), one per
story, by month and topic (panchayat, crime, politics, government, other), and which complete days not used yet could
hold a clean final test of 150-200 videos. It only reads the folders' `dataset.jsonl`:

```powershell
node --import tsx training/report-usable.ts "<dataset dir>" "<dataset dir>" ... --out usable-report.json
```

Steps 4a and 4b need the GPU to themselves (the 14B model in 4 bit plus training takes ~15-19 GB). Before loading the
model, `train_lora.py` checks the free GPU memory (at least `--max-gpu-fraction` of it, 85 % = ~19.1 GB on the 4090,
and never under 19 GB) and stops with a message naming what to stop: Ollama (it keeps a model loaded for 15 min after
its last use: `ollama ps`, `ollama stop qwen3:14b`), the media service (ports 8300/8301), the X Videos worker, any
other evaluation (`nvidia-smi` lists them). The pilot checks too.

## Commands

```powershell
$py   = "C:\vartmaan\code\digital\x-requirements\train-env\Scripts\python.exe"
$data = "C:\vartmaan\data\xvideos-cache\training"
$aug  = "C:\Users\Administrator\Desktop\X Videos training data\baseline-august\reads.jsonl"

# 1. Reads (share clips; X posts of a dataset folder with a second media service)
node --env-file=.env --import tsx training/capture-pairs.ts --since 2026-11-22
node --env-file=.env --import tsx training/capture-pairs.ts --dataset "<dataset folder>" --media http://127.0.0.1:8301

# 2. Examples: every reads file, test days 21, 27 and 28 Nov, val days 28-31 Aug (list only files that exist: a missing
#    --in file stops it). Prints the new dataset's folder: $data\datasets\d<NNN>-<time>; $ds below is that folder
node --env-file=.env --import tsx training/build-pairs.ts --distill --in "$aug,$data\share-reads.jsonl,$data\xposts-reads.jsonl"
$ds = "$data\datasets\d<NNN>-<time>"

# 3. Baseline
node --env-file=.env --import tsx training/evaluate.ts

# 4a. Pilot (minutes), on the dataset of step 2
& $py -I training\train_lora.py --data $ds --pilot

# 4b. Fresh: base model + LoRA, at most 2 epochs (the GGUF export at the end needs internet, see "The GGUF export")
& $py -I training\train_lora.py --data $ds
#     or continue a version on a newer dataset: only the rows it has not learned (+ a replay sample), 1 epoch, lr 5e-5
& $py -I training\train_lora.py --data $ds --continue-from latest        # or best, or v003
#     a version that stopped (crash, Ctrl+C, reboot): its own settings, from its last checkpoint
& $py -I training\train_lora.py --resume v003
#     the GGUF only (if the export failed at the end; manifest.json says why)
& $py -I training\train_lora.py --export-from v003
#     the registry (test sets, which versions best compares, benchmarks)
& $py -I training\train_lora.py --list
#     an external benchmark score on a version (shown in --list; for best only a tie-break, see below)
& $py -I training\train_lora.py --record-benchmark v003 nov-150s 0.564
#     registry.json in the current shape (any write does it too); --dry-run only prints it
& $py -I training\train_lora.py --migrate-registry --dry-run

# 5. The trained model in Ollama, against the baseline; production is set by hand once it wins
ollama create qwen3-xv -f "$data\models\v003-<time>\gguf\Modelfile"
node --env-file=.env --import tsx training/evaluate.ts --models qwen3:14b,qwen3-xv
& $py -I training\train_lora.py --promote v003
```

Tests (no GPU, no model, no network): `npx vitest run test/training-pairs.test.ts test/desk.test.ts`, and
`& $py -I training\test_judge.py` and `& $py -I training\test_registry.py` (any Python 3.10+ runs these).

## The model registry (train_lora.py, registry.py)

Root `--models-root`, default `XVIDEOS_CACHE\training\models` (`C:\vartmaan\data\xvideos-cache\training\models`):

```
registry.json                 versions [{version, dir, parent, created, status, pilot, dataset_id, val_word_match,
                              test_word_match, test_set {sha1, dataset_id, rows} | null, benchmarks {name: score}}],
                              latest, best, production
v<NNN>-<YYYYMMDD-HHMMSS>\
  manifest.json               version, parent, status (training | done | failed), mode (fresh | continue; a --resume
                              adds to resumes), base model, dataset {dir, id}, trained_fingerprints (every train row
                              this version has learned, its parent's included), new_ids, replay_ids, hyperparams,
                              before, evals [{step, epoch, eval_loss, val_judge}], best {step, adapter}, test, gguf, timings
  checkpoints\                the trainer's checkpoints with optimizer state (the last 2), for --resume
  evals\step-<N>\             the adapter at each evaluation
  best\                       the chosen adapter + tokenizer
  gguf\Modelfile              (the .gguf itself is in gguf_gguf\, unsloth's sibling folder)
  judge\, judge-log.jsonl     every judge run (before.json, step-<N>.json, test.json)
  trainer-log.json            the trainer's log history
```

- **latest** = the newest finished version; pilots and failed versions never count for latest or best. **production**
  is only set by hand: `--promote vNNN` changes nothing else.
- **best never compares scores from different test sets.** Each version records `test_set`: the sha1 of the sorted
  `id<TAB>fingerprint` lines of the test rows it was judged on (+ the dataset id and row count, for reading). Same sha1
  = same rows, prompts and labels. A version registered from an old run has `test_set: null` (unknown, equal to no
  other). The reference is the newest finished version with a known test set; best = the highest test word match (to
  3 places) among the finished versions on that test set. Versions on another or an unknown test set are never
  compared with them (`--list` column `cmp`: ref / yes / no). No known test set at all: best = latest.
  `--continue-from best` prints what it picked and why.
- **benchmarks** (`--record-benchmark vNNN NAME SCORE`, a share 0-1) are for reading. They count for best only as a
  tie-break after an equal test word match, and only with the names every compared version has (their scores in name
  order); a name one of them lacks is never used. A newer version wins any remaining tie.
- **Migration**: entries from before `test_set` get it recomputed when the registry is read (from `judge\test.json`'s
  ids and the dataset's `test.jsonl`, when that folder still holds the same dataset id), else null with
  `test_set_note`. The next write saves that shape; `--migrate-registry` writes it now and keeps the old file as
  `registry.before-migrate-<time>.json`.
- **fresh** (`--data`): base model, lr 1e-4 cosine down to 10 % (`cosine_with_min_lr`), warmup 5 %, at most 2 epochs,
  LoRA r16/alpha16 dropout 0.05, weight decay 0.01, batch 1 x 8, max 4,096 tokens; train rows with `usedSpeech` count
  twice (`--speech-boost 2`).
- **continue** (`--continue-from latest|best|vNNN --data`): the 4-bit base plus that version's `best\` adapter, trained
  further (it keeps the parent's LoRA config) on the dataset's train rows whose fingerprint is not in the parent's
  `trained_fingerprints`, plus a seeded replay of learned rows (`--replay 0.3` x new, at least min(50, learned)); speech
  boost on the new rows only; 1 epoch, lr 5e-5. No new rows: it says so and creates no version. A row whose prompt or
  answer changed has a new fingerprint, so it counts as new.
- **resume** (`--resume vNNN`): the same version, settings and rows from its manifest, from its last checkpoint
  (evaluations after that checkpoint are dropped and come again); refused if the dataset folder's id changed.
- **selection on validation, test once**: every half epoch eval_loss on `val.jsonl` and the judge on a fixed seeded
  sample of 60 val rows (`--val-judge-n`); training stops after 2 evaluations in a row without a val word match gain
  over 0.005 (`--patience`, `--min-delta`). The best evaluation (val word match; eval_loss, then the earlier step,
  breaks a tie) is loaded, every LoRA weight checked, saved in `best\`, and judged once on the whole test set. Before
  training the judge also answers the val sample with the base model (or the parent) for reference
  (`--no-judge-before` skips it).
- The 28 Nov run is registered as **v001** (`--register-existing <run> --adapter epochs/epoch-1`): epoch 1's adapter,
  its numbers from `train-report.json` (eval_loss and the judge were on the test set then, which also chose the epoch:
  its test word match 0.556 is optimistic), fingerprints from that run's `train.jsonl`.

## The desk rule (src/headline/desk.ts)

A desk title is `HEADLINE <sep> TAG [<sep> TAG ...] [#hashtags @handles]`, the separator `|` or `।` with or without
spaces (most dandas have none before them: "...दर्शन। Sikar News"). Only the part before the first separator is what
the model writes and what is scored: entities unescaped (`&amp;` ...), NFC, trailing hashtags and handles dropped, a
leading `#Jaipur:` taken off (its place kept as a fallback district), a leading `#Word` loses its `#`, trailing `,:;-`
removed. The same rule cuts the model's answer (`xvParseModelAnswer`), the baseline script and `evaluate.ts`;
`judge.py` has a twin, and both pass `test/fixtures/desk-titles.json`.

## The datasets

Every build is a new folder, never written over: `<root>\datasets\d<NNN>-<YYYYMMDD-HHMMSS>\` (`--root`, default
`XVIDEOS_CACHE\training`) with `train.jsonl`, `val.jsonl`, `test.jsonl`, `build-report.json` and `manifest.json`
(inputs, test and val days, counts, every row's id and fingerprint, the parent dataset and `newVsParent`: the rows
whose fingerprint the parent lacks). `<root>\datasets\registry.json` lists them and names the `latest`. Each line:
`{id, day, source, split, deskDistrict, usedSpeech, keptLines, fingerprint, messages}`, fingerprint = sha1 of the
prompt, a newline and the answer JSON. Files are written to a temporary name and renamed; the folder too.
`--out <dir>` writes the same files exactly there, outside the registry (pilots).

The base model is `--distill-model` (default `qwen3:14b`; deliberately not `XVIDEOS_HEADLINE_MODEL`, which will name the
trained model once it is live). Its answers are kept in `<root>\distill-cache.jsonl` by sha1(prompt) and model; a
missing cache is first seeded from an older build's `train.jsonl`/`test.jsonl` in `--seed-from` (default `<root>`),
labelled with the distill model of that run.
`build-report.json` says how many came from the cache and how many were asked.

## Which reads become examples (pairs.ts)

In this order, each drop counted in `build-report.json`:

- **News only.** Reads that carry `kind` (the August baseline) keep only `"news"`; the others (`jc`, `no-fin`,
  `english`, `short`) are counted per kind. Reads without `kind` get the same rules: the JC show (Jagdish Chandra,
  Bharat 24, India 24 in the caption or headline), no `#FINVideo` when there is a caption, an English-only headline,
  under 5 words.
- `tooShort`: under 5 words or no Hindi in the headline (the desk rule's part).
- `promo`: the channel promoting itself ("First India", "फर्स्ट इंडिया", "देखिए", "सबसे पहले", "अपडेट सिर्फ").
- `tooLong`: over 150 letters.
- `newsTail`: still ends "<Place> News", the separator left out by the desk.
- `nothingRead`: nothing on the bar, no other screen text, no speech.
- `ungrounded`: under 30 % of the headline's **Devanagari** words (the baseline's word rule, likeness >= 0.75) are in
  what the model is sent (kept bar lines, other screen text, the speech actually used). English words are left out:
  the desk writes names in English ("Bhajanlal Sharma") that the screen shows in Devanagari. A headline with fewer
  than 3 Devanagari words is not checked (kept).
- **One per story** (`duplicates`), checked last, so a dropped copy never keeps out a later good one.
- **The prompt is production's**: the day's programme filler dropped (from every read of that day), the anchor's words
  only when fewer than 2 bar lines are left. A read that needed the anchor but was captured without it
  (`speechRead: false`) goes in with "(नहीं है)" and is counted as `speechMissing`.
- **Split by day, never by source**: a read on a `--test-days` day (default 2026-11-21, 2026-11-27, 2026-11-28) is
  test, on a `--val-days` day (default 2026-08-28 to 2026-08-31) val, everything else train. A day in both stops the
  build.
- **The answer**: the desk's headline; district and state from the first tag naming a Rajasthan district ("| Jaipur
  News", "। Jodhpur Visit"), else a leading `#Jaipur:`, else an outside state tag ("Delhi"), else the base model's;
  place and topic tags from the base model (`--distill`, every split). Without `--distill` they are empty and the model
  would learn to leave them empty: use it for the real run.
- `build-report.json` also gives the prompt sizes: max and median characters and tokens (estimated as 1.1 tokens a
  Devanagari letter, measured on the August prompts: median ~3,070, max ~3,720 tokens). `train_lora.py` counts them
  exactly and leaves out (and counts) any example longer than `--max-len` (4096), since cutting it would cut the answer.

## What the judge measures (judge.py)

On the val sample before training (row `before`) and at every evaluation (rows `step-<N>`), and once on the whole test
set with the chosen adapter (row `TEST`), the model answers greedily with Qwen3's chat template and thinking off,
exactly as it was trained, with `repetition_penalty` 1.1 and at most 256 new tokens (as production asks Ollama:
`num_predict` 256, `repeat_penalty` 1.1; the Modelfile sets the same). Both the desk's and the model's headline go
through the desk rule first. Each answer is scored:

| Number | Meaning |
|---|---|
| `word_match` | The trials' word match (`xvWordCover` in `src/headline/desk.ts`): the share of the desk's words (small words left out, nukta ignored) that the model also wrote, a word counting when difflib similarity >= 0.75; rounded per video as there. **Picks the best step (on val).** |
| `word_match_panchayat` / `word_match_other` | The word match over panchayat news and over the rest (`panchayat_videos`, `other_videos`). Panchayat = the desk headline contains one of `judge.PANCHAYAT_WORDS` (प्रधान, पंचायत, सरपंच, जिला प्रमुख, निर्विरोध, उप प्रधान, निकाय चुनाव, Panchayat, Pradhan; a plain case-sensitive substring match, the same list as the TypeScript twin in `src/headline`) |
| `letter_match` | difflib ratio of the two headlines |
| `json_valid` | The whole answer is the JSON production parses, with a headline (Ollama forces JSON in production; here nothing does). `json_recovered`: a headline could be read at all (from fences or extra text); the other numbers use it |
| `district_right` | The answer's `district_english` is the district the desk's ending names (case-insensitive); over the videos whose ending names one. The misses split into `district_blank` (no district given, or no answer) and `district_wrong` (another district) |
| `unknown_numbers` | How many headlines hold a number that the prompt's input text (bar, other screen text, anchor lines; not the instructions) does not: Devanagari digits read as 0-9, `1,500` = `1500`, leading zeros dropped (`unknown_numbers_share` over the answers with a headline). Numbers written as words are not seen |
| `copy_rate` | The headline is one of the input bar lines as it stands: the model parroting the screen |
| `len_got` vs `len_desk` | Mean headline length in letters, the model's against the desk's |
| `looped` | The answer repeats itself: a 3-word sequence 3+ times, a word 5+ times in a row, or it ran to the 256-token cap (two epoch-3 answers of 28 Nov did, and broke their JSON) |

Written per run in the version folder: `judge\<before|step-N|test>.json` (every video's real and generated headline)
and a line in `judge-log.jsonl`; a table is printed after each run. If the best step does not beat `before`, the run
says so and exports it anyway: step 5 decides. A judge run that fails (e.g. out of memory) is logged, its evaluation
kept with `val_judge: null` and the error, and training goes on; if no evaluation has judge numbers, the lowest
eval_loss picks the step (`best.chosen_by`). A failed test judge leaves `test.error`. `manifest.json` is written after
every evaluation, finished (status done) before the GGUF export and updated after it (`gguf.status`).

Only the JSON answer and its `<|im_end|>` carry loss. Qwen3's template renders the last assistant turn as
`<think>\n\n</think>\n\n` + the JSON whatever `enable_thinking` says, so `response_part` is
`<|im_start|>assistant\n<think>\n\n</think>\n\n`; the masking check stops the run if the learned text holds `<think>`
or does not start with `{`.

The Python scoring reproduces the TS baseline exactly (checked on the same pairs; `test_judge.py`). One quirk is kept
on purpose: the baseline drops the nukta before its small-word check, while its list spells "बड़ा/बड़ी" with the nukta,
so those two words always count.

## Low load

- batch 1 x 8 gradient accumulation, gradient checkpointing (unsloth), no dataloader workers, one tokenizing process
- at most 4 CPU threads (`--cpu-threads`), process priority BELOW_NORMAL on Windows (psutil; child processes such as
  llama-quantize inherit it)
- at most 85 % of the GPU's memory (`--max-gpu-fraction`, 0 = no cap)
- the GGUF merge with unsloth's `maximum_memory_usage=0.5` (its default 0.85; the PC has 32 GB RAM)
- the GPU itself cannot be given a lower priority: run it when nothing else needs the GPU

## The environment

`x-requirements\train-env` (Python 3.12): torch 2.14.1+cu126 first, from the CUDA index (PyPI's Windows torch is
CPU-only), then `requirements-train.txt` (unsloth 2026.11.12, transformers 5.17.0, trl 1.15.0, peft 0.22.0); every
package pinned in `x-requirements\train-env-lock.txt`. xformers does not load with this torch; unsloth uses PyTorch
attention instead.

## The GGUF export (unsloth 2026.11.12)

Needs internet; nothing is compiled. The first export downloads a prebuilt llama.cpp (unslothai/llama.cpp releases,
sha256-checked) into `%USERPROFILE%\.unsloth\llama.cpp` (set `UNSLOTH_LLAMA_CPP_PATH` to put it elsewhere). Every export
merges the best adapter into the 16-bit Qwen3-14B weights, which it downloads (`unsloth/Qwen3-14B`, ~29 GB, kept
in the Hugging Face cache), writes that merge (~28 GB, into `gguf\`) and then the q4_k_m GGUF (~9 GB, into
`gguf_gguf\`). After a successful export the 16-bit merge is deleted (`--keep-merge` keeps it); the GGUF and the
Modelfile (temperature 0.2, num_ctx 8192, repeat_penalty 1.1, num_predict 256, the thinking-off template) stay. If it
fails, the adapter is kept, `manifest.json` and `gguf-error.txt` say why, and `train_lora.py --export-from vNNN` tries
again (an adapter folder works too).
