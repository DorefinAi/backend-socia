"""The judge: how well the model writes the desk's headline.

train_lora.py runs it on a fixed, seeded sample of the validation rows before training and at every evaluation (that
picks the best step), and once on the whole test set with the chosen adapter. The model answers greedily with Qwen3's
chat template and thinking off, exactly as in training, with Ollama's repeat penalty (1.1 on the tokens of the last 64
positions only, prompt tail included; not HF's repetition_penalty, which would hit every token of the ~3,000-token
prompt) and at most 256 new tokens, as production asks Ollama and the Modelfile sets; and each answer is scored:

  json_valid     the whole answer is the JSON object production parses, with a headline (Ollama forces JSON in
                 production; here nothing does, so this also shows the format was learned)
  json_recovered a headline could be read at all (the JSON found inside fences or extra text); the other scores use it
  word_match     the trials' word match (scripts/_baseline.mts cover()): the share of the desk's words, small words
                 left out, that the model also wrote (difflib ratio >= 0.75); per video rounded to 2 places, as there.
                 Both headlines go through headline_part() first (the desk title rule, as the TS builder's)
  letter_match   difflib ratio of the two headlines (after headline_part() too)
  word_match_panchayat / word_match_other
                 the word match over panchayat news (the desk headline holds one of PANCHAYAT_WORDS) and over the rest
  district_right the answer's district_english is the district the desk's ending names ("| Jaipur News"); only over
                 the videos whose ending names one. district_blank / district_wrong split the misses: no district given
                 (or no answer at all) vs another district (compared case-insensitively)
  unknown_numbers how many headlines hold a number the prompt's input text (bar, other screen text, anchor lines; not
                 the instructions, which have numbers of their own) does not: Devanagari digits read as 0-9, "1,500" =
                 "1500", "05" = "5". Numbers written as words ("पांच") are not seen
  copy_rate      the headline is one of the input bar lines as it stands (parroting the screen)
  length         mean headline length (letters) against the desk's
  looped         the answer repeats itself: a 3-word sequence 3 or more times, a word 5 or more times in a row, or the
                 generation ran to the token limit (what broke the JSON of two epoch-3 answers on 28 Nov)

Writes <out>/judge/<label>.json (each video's real and generated headline) and appends one line per run to
<out>/judge-log.jsonl. The scoring here is pure Python (unit-tested in test_judge.py, no GPU); only HeadlineJudge.run
touches the model.
"""

from __future__ import annotations

import json
import math
import random
import re
import time
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

# --- Scoring, as scripts/_baseline.mts --------------------------------------------------------------------------------

# Copied code point for code point. Note: words() drops the nukta (U+093C) from the text before the STOP check, but
# "बड़ा" and "बड़ी" here keep it (ड + nukta), so the baseline never actually drops those two words. Kept as it is so the
# numbers match the baseline's.
STOP = frozenset(
    "के का की को में पर से ने "
    "है हैं और व तक भी इस यह एक "
    "किया हुआ हुई गया गई "
    "पहुंचे पहुंची बड़ा बड़ी "
    "लेकर लिए साथ आज".split(" ")
)
NUKTA = "़"
DANDA = "।"
WORD = re.compile(r"[ऀ-ॿA-Za-z0-9]+")
WORD_MATCH_MIN = 0.75


def ratio(a: str, b: str) -> float:
    """difflib.SequenceMatcher(None, a, b).ratio() on code points, as src/headline/lines.ts xvSimilarity.

    autojunk is off because the TS port has no junk heuristic; the two agree on every pair under 200 letters (where
    difflib's autojunk never applies), i.e. on every word and nearly every headline.
    """
    if not a and not b:
        return 1.0
    return SequenceMatcher(None, a, b, autojunk=False).ratio()


def js_round(x: float, places: int) -> float:
    """Math.round(x * 10^p) / 10^p: halves round up, unlike Python's round()"""
    f = 10**places
    return math.floor(x * f + 0.5) / f


def words(s: str) -> list[str]:
    s = s.replace(DANDA, " ").replace(NUKTA, "")
    return [w for w in WORD.findall(s) if len(w) > 1 and w not in STOP]


# --- The desk title rule: the twin of src/headline/desk.ts xvSplitDeskTitle (shared vectors in
# test/fixtures/desk-titles.json; test_judge.py checks every field) ------------------------------------------------------
#
# Desk titles are HEADLINE <sep> TAG [<sep> TAG ...] [#hashtags @handles], the separator "|" or "।" with or without spaces
# (most dandas have no space before them). Steps, with the TS side's character classes copied literally:
#   1. &amp; &quot; &#39; &lt; &gt; unescaped in one pass, then NFC
#   2. a trailing run of #tag / @handle tokens removed
#   3. trimmed; a leading "#Place:" removed and its word returned as leadingPlace; a leading "#Word" loses only the "#"
#   4. cut at the first "|" or "।": the headline is the text before, trimmed, trailing , : ; - (and spaces) removed; the
#      tags are the other segments, trimmed, empties dropped

ENTITIES = {"&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">"}
ENTITY = re.compile(r"&(?:amp|quot|#39|lt|gt);")
TITLE_WORD = "[A-Za-z0-9_ऀ-ॿ‌‍]"
TRAILING_TAGS = re.compile(rf"(?:(?:^|\s+)[#@]{TITLE_WORD}+)+\s*$")
LEADING_PLACE = re.compile(rf"^#({TITLE_WORD}+)\s*:\s*")
LEADING_HASH = re.compile(rf"^#(?={TITLE_WORD})")
SEPARATOR = re.compile(r"[|।]")
TRAILING_PUNCT = re.compile(r"[\s,:;-]+$")


def unescape(s: str) -> str:
    return unicodedata.normalize("NFC", ENTITY.sub(lambda m: ENTITIES[m.group(0)], s))


def desk_title_parts(full: str) -> dict[str, Any]:
    """{headline, tags (the segments after the first separator), leadingPlace ("Jaipur" of a leading "#Jaipur:", else "")}"""
    s = TRAILING_TAGS.sub("", unescape(full)).strip()
    place = ""
    if m := LEADING_PLACE.match(s):
        place, s = m.group(1), s[m.end() :]
    else:
        s = LEADING_HASH.sub("", s, count=1)
    head, *rest = SEPARATOR.split(s)
    return {"headline": TRAILING_PUNCT.sub("", head.strip()), "tags": [t.strip() for t in rest if t.strip()],
            "leadingPlace": place}


def headline_part(full: str) -> str:
    """The headline of a desk title (or of a model answer): desk_title_parts(full)["headline"]"""
    return desk_title_parts(full)["headline"]


def word_match(real: str, got: str) -> float:
    """Share of the desk's words found in ours, rounded to 2 places (_baseline.mts cover())"""
    r, g = words(real), words(got)
    found = sum(1 for w in r if any(ratio(w.lower(), p.lower()) >= WORD_MATCH_MIN for p in g))
    return js_round(found / max(len(r), 1), 2)


def letter_match(real: str, got: str) -> float:
    return js_round(ratio(real, got), 2)


def looped(text: str, hit_limit: bool = False) -> bool:
    """A degenerate answer: the token limit reached, a word 5+ times in a row, or a 3-word sequence 3+ times"""
    if hit_limit:
        return True
    ws = [w.lower() for w in WORD.findall(text)]
    run = 1
    for a, b in zip(ws, ws[1:]):
        run = run + 1 if a == b else 1
        if run >= 5:
            return True
    counts: dict[tuple[str, ...], int] = {}
    for i in range(len(ws) - 2):
        key = tuple(ws[i : i + 3])
        counts[key] = counts.get(key, 0) + 1
        if counts[key] >= 3:
            return True
    return False


# Marks OCR drops or adds at random and zero-width characters, as lines.ts xvLineKey
NOISY = re.compile("[ँं़​-‍﻿]")


def line_key(line: str) -> str:
    return re.sub(r"\s+", " ", NOISY.sub("", unicodedata.normalize("NFC", line))).strip().lower()


BAR_HEAD = "## हेडलाइन बार (समय के क्रम में)\n"
BAR_END = "\n\n## बाकी स्क्रीन टेक्स्ट"
NOTHING_READ = line_key("(कुछ नहीं पढ़ा गया)")  # xvHeadlinePrompt's empty bar


def bar_lines_of_prompt(prompt: str) -> list[str]:
    """The headline bar lines the prompt gave the model (xvHeadlinePrompt's {bar})"""
    start = prompt.find(BAR_HEAD)
    if start < 0:
        return []
    start += len(BAR_HEAD)
    end = prompt.find(BAR_END, start)
    block = prompt[start : end if end >= 0 else len(prompt)]
    return [l for l in block.split("\n") if l.strip() and line_key(l) != NOTHING_READ]


# The prompt's input text: from the bar heading to xvHeadlinePrompt's closing "सिर्फ़ यह JSON लौटाओ:" (the nukta
# decomposed, as model.ts has it, or precomposed). The last one, in case the screen text holds the words too.
INPUT_END = re.compile("\n\nसिर्(?:फ़|फ़|फ) यह JSON लौटाओ:")


def input_text_of_prompt(prompt: str) -> str:
    """The part of the prompt that is the clip's own text (bar, other screen text, anchor lines); the whole prompt when
    it has no bar heading"""
    start = prompt.find(BAR_HEAD)
    if start < 0:
        return prompt
    ends = [m.start() for m in INPUT_END.finditer(prompt, start)]
    return prompt[start : ends[-1] if ends else len(prompt)]


DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
# A comma followed by 2 or 3 digits groups thousands (1,500; Indian 1,50,000); "2,3" is two numbers
NUMBER = re.compile(r"[0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]+)?")


def numbers(text: str) -> list[str]:
    """The numbers in a text, normalised (Devanagari digits -> 0-9, grouping commas and leading zeros gone), each once,
    in order"""
    out: list[str] = []
    for tok in NUMBER.findall(text.translate(DEVANAGARI_DIGITS)):
        whole, _, frac = tok.replace(",", "").partition(".")
        n = (whole.lstrip("0") or "0") + (f".{frac}" if frac else "")
        if n not in out:
            out.append(n)
    return out


def unknown_numbers(headline: str, prompt: str) -> list[str]:
    """The headline's numbers that the prompt's input text does not hold (a number the model made up or got wrong)"""
    known = set(numbers(input_text_of_prompt(prompt)))
    return [n for n in numbers(headline) if n not in known]


# Panchayat news, by the desk headline. Kept word for word as the TypeScript twin in src/headline has it. A plain
# substring match, case-sensitive: note "प्रधान" is also inside "प्रधानमंत्री" (no such headline in d001's test set:
# the prompt writes PM names in English).
PANCHAYAT_WORDS = ("प्रधान", "पंचायत", "सरपंच", "जिला प्रमुख", "निर्विरोध", "उप प्रधान", "निकाय चुनाव", "Panchayat", "Pradhan")


def is_panchayat(desk_headline: str) -> bool:
    return any(w in desk_headline for w in PANCHAYAT_WORDS)


def district_result(answered: bool, got: str, desk: str) -> str | None:
    """right | blank | wrong against the district the desk's ending names; None when it names none. right is the old
    district_right test (case-insensitive); blank = no district given, or no answer at all"""
    if not desk:
        return None
    if answered and got.lower() == desk.lower():
        return "right"
    return "blank" if not got.strip() else "wrong"


THINK = re.compile(r"^\s*<think>.*?</think>\s*", re.S)


def parse_answer(text: str) -> tuple[dict[str, Any] | None, bool]:
    """(answer, strict): the answer as xvParseModelAnswer reads it, or None; strict when the whole text was the JSON"""

    def read(s: str) -> dict[str, Any] | None:
        try:
            raw = json.loads(s)
        except (ValueError, TypeError):
            return None
        if not isinstance(raw, dict):
            return None
        head = raw.get("headline")
        head = re.sub(r"\|+\s*$", "", head.strip()).strip() if isinstance(head, str) else ""
        if not head:
            return None
        district = raw.get("district_english")
        return {"headline": head, "district": district.strip() if isinstance(district, str) else ""}

    body = THINK.sub("", text).strip()
    got = read(body)
    if got:
        return got, True
    # Fenced or with extra words around it: the outermost {...}
    a, b = body.find("{"), body.rfind("}")
    if 0 <= a < b:
        got = read(body[a : b + 1])
        if got:
            return got, False
    return None, False


def score_one(desk: str, desk_district: str, prompt: str, output: str, hit_limit: bool = False) -> dict[str, Any]:
    """One video: the desk's headline, the district its ending names ("" if none), the prompt, the answer, and whether
    the generation stopped at the token limit. Word and letter match compare headline_part() of both headlines."""
    answer, strict = parse_answer(output)
    got = answer["headline"] if answer else ""
    desk_h, got_h = headline_part(desk), headline_part(got)
    bar = {line_key(l) for l in bar_lines_of_prompt(prompt)}
    got_district = answer["district"] if answer else ""
    return {
        "desk": desk,
        "got": got,
        "raw": output if not strict else "",
        "json_valid": strict,
        "json_recovered": answer is not None,
        "looped": looped(output, hit_limit),
        "hit_limit": hit_limit,
        "word_match": word_match(desk_h, got_h) if answer else 0.0,
        "letter_match": letter_match(desk_h, got_h) if answer else 0.0,
        "panchayat": is_panchayat(desk),
        "desk_district": desk_district,
        "got_district": got_district,
        "district_right": (answer is not None and answer["district"].lower() == desk_district.lower()) if desk_district else None,
        "district_result": district_result(answer is not None, got_district, desk_district),
        "unknown_numbers": unknown_numbers(got_h, prompt) if got else [],
        "copied_bar_line": bool(got) and line_key(got) in bar,
        "len_got": len(got),
        "len_desk": len(desk),
    }


def summarize(scores: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(scores)
    if not n:
        return {"videos": 0}
    mean = lambda xs: js_round(sum(xs) / len(xs), 3) if xs else 0.0  # noqa: E731
    placed = [s for s in scores if s["district_right"] is not None]
    got = [s for s in scores if s["got"]]
    panch = [s for s in scores if s.get("panchayat")]
    other = [s for s in scores if not s.get("panchayat")]
    share = lambda xs, test: mean([float(test(s)) for s in xs]) if xs else None  # noqa: E731
    made_up = sum(1 for s in got if s.get("unknown_numbers"))
    return {
        "videos": n,
        "json_valid": mean([float(s["json_valid"]) for s in scores]),
        "json_recovered": mean([float(s["json_recovered"]) for s in scores]),
        "looped": mean([float(s.get("looped", False)) for s in scores]),
        "word_match": mean([s["word_match"] for s in scores]),
        "word_match_panchayat": mean([s["word_match"] for s in panch]) if panch else None,
        "panchayat_videos": len(panch),
        "word_match_other": mean([s["word_match"] for s in other]) if other else None,
        "other_videos": len(other),
        "letter_match": mean([s["letter_match"] for s in scores]),
        "district_right": mean([float(s["district_right"]) for s in placed]) if placed else None,
        "district_blank": share(placed, lambda s: s.get("district_result") == "blank"),
        "district_wrong": share(placed, lambda s: s.get("district_result") == "wrong"),
        "district_videos": len(placed),
        "unknown_numbers": made_up,  # headlines with a number the input text does not hold
        "unknown_numbers_share": js_round(made_up / len(got), 3) if got else 0.0,
        "copy_rate": mean([float(s["copied_bar_line"]) for s in got]) if got else 0.0,
        "len_got": round(sum(s["len_got"] for s in got) / len(got), 1) if got else 0.0,
        "len_desk": round(sum(s["len_desk"] for s in scores) / n, 1),
    }


def pick_sample(rows: list[dict[str, Any]], n: int, seed: int) -> list[dict[str, Any]]:
    """The same n test rows every run (seeded), in file order; n 0 (or more than there are) = all of them"""
    if n <= 0 or n >= len(rows):
        return list(rows)
    keep = set(random.Random(seed).sample(range(len(rows)), n))
    return [r for i, r in enumerate(rows) if i in keep]


def row_fields(row: dict[str, Any]) -> tuple[str, str, str]:
    """(prompt, desk headline, desk district) of a test.jsonl line"""
    prompt = row["messages"][0]["content"]
    answer = json.loads(row["messages"][1]["content"])
    # deskDistrict is what the desk's ending names; older files without it fall back to the answer's district
    district = row["deskDistrict"] if "deskDistrict" in row else answer.get("district_english", "")
    return prompt, answer["headline"], district or ""


TABLE_COLS = [("word_match", "words"), ("word_match_panchayat", "w.panch"), ("word_match_other", "w.other"),
              ("letter_match", "letters"), ("json_valid", "json"), ("looped", "looped"), ("district_right", "district"),
              ("district_blank", "d.blank"), ("district_wrong", "d.wrong"), ("unknown_numbers", "numbers"),
              ("copy_rate", "copy"), ("len_got", "len"), ("eval_loss", "eval_loss")]
COUNT_COLS = {"unknown_numbers"}  # whole numbers (headlines), not shares


def format_table(records: list[dict[str, Any]]) -> str:
    """One row per judge run: label, then the main numbers ("-" where a run has no such number, e.g. an older record)"""
    width = {key: max(9, len(title) + 1) for key, title in TABLE_COLS}
    head = f"{'run':<11}" + "".join(f"{title:>{width[key]}}" for key, title in TABLE_COLS)
    lines = [head, "-" * len(head)]
    for r in records:
        cells = []
        for key, _ in TABLE_COLS:
            w = width[key]
            v = r.get(key) if key == "eval_loss" else (r.get("judge") or {}).get(key)  # judge None: that run failed
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                cells.append(f"{'-':>{w}}")
            elif key in COUNT_COLS:
                cells.append(f"{int(v):>{w}d}")
            else:
                cells.append(f"{v:>{w}.3f}")
        lines.append(f"{str(r.get('label')):<11}" + "".join(cells))
    failed = [str(r.get("label")) for r in records if not r.get("judge")]
    if failed:
        lines.append(f"(no judge numbers for: {', '.join(failed)}; see judge_error in its record)")
    judged = [r for r in records if r.get("judge")]
    if judged:
        lines.append(f"(desk headline length {judged[0]['judge'].get('len_desk')} letters)")
    return "\n".join(lines)


# --- The model part (GPU) ---------------------------------------------------------------------------------------------

MAX_NEW_TOKENS = 256  # production's num_predict (src/headline/model.ts) and the Modelfile's; an answer is under 200
REPETITION_PENALTY = 1.1  # production's and the Modelfile's repeat_penalty
REPEAT_LAST_N = 64  # Ollama's repeat_last_n default: the penalty only sees the last 64 tokens


def penalize_recent(input_ids: Any, scores: Any, penalty: float = REPETITION_PENALTY, last_n: int = REPEAT_LAST_N) -> Any:
    """Ollama's repeat penalty on a batch of next-token logits: every token id present in the last `last_n` positions of
    input_ids (prompt tail + generated so far) gets its logit divided by `penalty` when positive, multiplied when
    negative (the arithmetic of HF's RepetitionPenaltyLogitsProcessor); all other ids are untouched. Torch tensors:
    input_ids [batch, seq] long, scores [batch, vocab]. Returns new scores."""
    import torch

    if last_n <= 0 or input_ids.shape[-1] == 0:
        return scores
    recent = input_ids[:, -last_n:]
    picked = torch.gather(scores, 1, recent)
    picked = torch.where(picked < 0, picked * penalty, picked / penalty)
    return scores.scatter(1, recent, picked)  # an id seen twice gets the same value twice: penalised once


def recent_repetition_processor(penalty: float = REPETITION_PENALTY, last_n: int = REPEAT_LAST_N) -> Any:
    """penalize_recent as a transformers LogitsProcessor (built lazily: importing judge.py needs no transformers)"""
    from transformers import LogitsProcessor

    class RecentRepetitionPenalty(LogitsProcessor):
        def __call__(self, input_ids: Any, scores: Any) -> Any:
            return penalize_recent(input_ids, scores, penalty, last_n)

    return RecentRepetitionPenalty()


class HeadlineJudge:
    """Answers the rows with the model and scores them: train_lora.py's val sample (each evaluation) and test set"""

    def __init__(self, tokenizer: Any, rows: list[dict[str, Any]], out: Path, max_new_tokens: int = MAX_NEW_TOKENS) -> None:
        self.tokenizer = tokenizer
        self.rows = rows
        self.out = out
        self.max_new_tokens = max_new_tokens
        (out / "judge").mkdir(parents=True, exist_ok=True)
        # Qwen3 stops at <|im_end|>; <|endoftext|> as well, in case
        stops = [tokenizer.convert_tokens_to_ids(t) for t in ("<|im_end|>", "<|endoftext|>")]
        self.stops = [t for t in stops if isinstance(t, int) and t >= 0]

    def prompt_text(self, prompt: str) -> str:
        # As training renders it (train_lora.py), up to where the answer starts: thinking off adds the empty think block
        return self.tokenizer.apply_chat_template(
            [{"role": "user", "content": prompt}], tokenize=False, add_generation_prompt=True, enable_thinking=False
        )

    def generate(self, model: Any, prompt: str) -> tuple[str, bool]:
        """(answer text, whether it ran to max_new_tokens without a stop token)"""
        import torch
        from transformers import LogitsProcessorList

        enc = self.tokenizer(self.prompt_text(prompt), return_tensors="pt", add_special_tokens=False).to(model.device)
        with torch.inference_mode():
            out = model.generate(
                **enc,
                max_new_tokens=self.max_new_tokens,
                do_sample=False,
                logits_processor=LogitsProcessorList([recent_repetition_processor()]),
                temperature=None,
                top_p=None,
                top_k=None,
                eos_token_id=self.stops or None,
                pad_token_id=self.tokenizer.pad_token_id or (self.stops[0] if self.stops else None),
                use_cache=True,
            )
        new = out[0, enc["input_ids"].shape[1] :]
        ended = len(new) > 0 and int(new[-1]) in self.stops
        return self.tokenizer.decode(new, skip_special_tokens=True), len(new) >= self.max_new_tokens and not ended

    def run(self, model: Any, label: str, extra: dict[str, Any] | None = None, write: bool = True) -> dict[str, Any]:
        """Switches the model to inference, answers and scores the sample, switches it back to training mode.

        write=False keeps the record (its "videos" included) for the caller to add eval_loss and write() later.
        """
        import torch
        from unsloth import FastLanguageModel

        started = time.time()
        FastLanguageModel.for_inference(model)
        try:
            scores = []
            for row in self.rows:
                prompt, desk, district = row_fields(row)
                text, hit_limit = self.generate(model, prompt)
                s = score_one(desk, district, prompt, text, hit_limit)
                s["id"] = row.get("id")
                scores.append(s)
        finally:
            # Always back to training: inference mode turns gradient checkpointing off, and training without it would
            # not fit in memory. The trainer calls model.train() itself at each step.
            FastLanguageModel.for_training(model)
            torch.cuda.empty_cache()
        record = {"label": label, "time": time.strftime("%Y-%m-%d %H:%M:%S"), "seconds": round(time.time() - started),
                  "judge": summarize(scores), **(extra or {}), "videos": scores}
        if write:
            self.write(record)
        return record

    def write(self, record: dict[str, Any]) -> None:
        """judge/<label>.json (with every video) and one line, without the videos, in judge-log.jsonl"""
        (self.out / "judge" / f"{record['label']}.json").write_text(
            json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8"
        )
        short = {k: v for k, v in record.items() if k != "videos"}
        with (self.out / "judge-log.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(short, ensure_ascii=False) + "\n")
