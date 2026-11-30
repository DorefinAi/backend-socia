"""The versioned model registry and the pure decisions train_lora.py makes around it (no torch, no GPU).

Layout under the models root (--models-root; default <XVIDEOS_CACHE>/training/models, else
C:\\vartmaan\\data\\xvideos-cache\\training\\models):

  registry.json                 {versions: [{version, dir, parent, created, status, pilot, dataset_id, val_word_match,
                                 test_word_match, test_set, benchmarks}], latest, best, production}
  v<NNN>-<YYYYMMDD-HHMMSS>/
    manifest.json               everything about the run (see new_manifest)
    checkpoints/                the trainer's checkpoints with optimizer state (the last 2), for --resume
    evals/step-<N>/             the adapter at each evaluation
    best/                       the chosen adapter + tokenizer (what --continue-from and the export read)
    gguf/                       Modelfile (the .gguf itself lands in unsloth's sibling gguf_gguf/)
    judge/, judge-log.jsonl     every judge run (val sample per evaluation, the test set once)

latest = the newest finished (done, not pilot) version. production is only ever set by hand (train_lora.py --promote
vNNN). Every JSON file is written atomically (a temp file in the same folder, then os.replace), so a crash never leaves
half a registry.

best never compares scores from different test sets (best_choice):
  - every version records test_set = {sha1, dataset_id, rows}: sha1 of the sorted "id<TAB>fingerprint" lines of the
    test rows it was judged on (test_set_identity). Two versions are on the same test set when the sha1s are equal (the
    same rows with the same prompts and labels, whatever dataset folder held them). A version registered from an old
    run, or one whose rows cannot be told, has test_set null: an unknown test set, the same as no other one.
  - the reference is the newest done, not-pilot version with a known test set; best = the highest test word match (to
    3 places) among the done, not-pilot versions on the reference's test set. Versions on another or an unknown test
    set are never compared with them. No version with a known test set: best = latest (nothing is compared).
  - benchmarks = {name: score} per version, recorded by hand (train_lora.py --record-benchmark vNNN nov-150s 0.564)
    and shown in --list. They count for best only as a tie-break after an equal test word match, and only the
    benchmark names that every compared version has (their scores, in name order); a name some of them lack is never
    used. A newer version wins a remaining tie.
Entries written before test_set existed are migrated when the registry is read (migrate_registry): test_set is
recomputed from the version's judge/test.json ids and its dataset's test.jsonl, or null with test_set_note saying why.

Also here, pure and unit-tested (test_registry.py): dataset folders and fingerprints, the new/replay row choice of a
continue run, the speech boost, the early-stop decision and the pick of the best evaluation.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
import random
import re
import tempfile
import time
from pathlib import Path
from typing import Any

DEFAULT_ROOT = Path(r"C:\vartmaan\data\xvideos-cache\training\models")
VERSION_DIR = re.compile(r"^v(\d{3,})-(\d{8}-\d{6})$")
VERSION_REF = re.compile(r"^v(\d+)(?:-\d{8}-\d{6})?$", re.I)
CHECKPOINT = re.compile(r"^checkpoint-(\d+)$")
FINISHED = "done"


# --- Files ------------------------------------------------------------------------------------------------------------


def models_root(env: dict[str, str] | None = None) -> Path:
    """<XVIDEOS_CACHE>/training/models when that variable is set, else the PC's default"""
    env = os.environ if env is None else env
    cache = (env.get("XVIDEOS_CACHE") or "").strip()
    return Path(cache) / "training" / "models" if cache else DEFAULT_ROOT


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


REPLACE_TRIES = 10
REPLACE_WAIT = 0.2  # seconds


def replace_with_retry(src: str | Path, dst: str | Path, tries: int = REPLACE_TRIES, wait: float = REPLACE_WAIT,
                       sleep: Any = time.sleep, replace: Any = os.replace) -> None:
    """os.replace, retried on PermissionError: on Windows it fails while any reader (an editor, the dashboard, a
    `type`) has the target open, which clears in a moment"""
    for attempt in range(tries):
        try:
            replace(src, dst)
            return
        except PermissionError:
            if attempt == tries - 1:
                raise
            sleep(wait)


def write_json_atomic(path: Path, data: Any) -> None:
    """A temp file next to the target, flushed to disk, then os.replace (retried while the target is open elsewhere):
    readers see the old file or the new one"""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1, default=str)
            f.flush()
            os.fsync(f.fileno())
        replace_with_retry(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").split("\n") if line.strip()]


# --- Versions and the registry ----------------------------------------------------------------------------------------


def version_label(n: int) -> str:
    return f"v{n:03d}"


def version_dir_name(n: int, stamp: str) -> str:
    """v001-20261128-181230; stamp is YYYYMMDD-HHMMSS"""
    if not re.fullmatch(r"\d{8}-\d{6}", stamp):
        raise ValueError(f"bad version stamp {stamp!r} (want YYYYMMDD-HHMMSS)")
    return f"{version_label(n)}-{stamp}"


def now_stamp(t: float | None = None) -> str:
    return time.strftime("%Y%m%d-%H%M%S", time.localtime(t))


def stamp_iso(stamp: str) -> str:
    """20261128-181230 -> 2026-11-28T18:12:30"""
    return f"{stamp[0:4]}-{stamp[4:6]}-{stamp[6:8]}T{stamp[9:11]}:{stamp[11:13]}:{stamp[13:15]}"


def version_number(ref: str) -> int | None:
    """v001, v1, V001, v001-20261128-181230 -> 1; anything else None"""
    m = VERSION_REF.match(ref.strip())
    return int(m.group(1)) if m else None


def empty_registry() -> dict[str, Any]:
    return {"versions": [], "latest": None, "best": None, "production": None}


def load_registry(root: Path) -> dict[str, Any]:
    """registry.json, migrated in memory (migrate_registry; written by the next save) and its pointers recomputed"""
    reg = read_json(root / "registry.json", None) or empty_registry()
    for key, value in empty_registry().items():
        reg.setdefault(key, value)
    migrate_registry(reg, root)
    return reg


def migrate_registry(reg: dict[str, Any], root: Path | None) -> list[str]:
    """Brings older entries to the current shape, in place; returns what changed (one line per change). An entry without
    a test_set key was written before test sets were recorded: it is recomputed from the version folder under `root`
    (backfill_test_set), or null with test_set_note saying why. A test_set already there (null included) is kept.
    benchmarks defaults to {}. Then the pointers are recomputed (production untouched)."""
    changes = []
    for v in reg.get("versions", []):
        if "test_set" not in v:
            ts, why = backfill_test_set(root, v) if root is not None else (None, "no models root to read it from")
            v["test_set"] = ts
            if ts is None:
                v["test_set_note"] = why
            changes.append(f"{v.get('version')}: test_set {test_set_label(ts)} ({why})")
        if not isinstance(v.get("benchmarks"), dict):
            v["benchmarks"] = {}
    before = (reg.get("latest"), reg.get("best"))
    refresh_pointers(reg)
    if (reg.get("latest"), reg.get("best")) != before:
        changes.append(f"pointers: latest {before[0]} -> {reg['latest']}, best {before[1]} -> {reg['best']}")
    return changes


def save_registry(root: Path, reg: dict[str, Any]) -> None:
    write_json_atomic(root / "registry.json", reg)


def next_number(reg: dict[str, Any], dir_names: list[str]) -> int:
    """One above every number the registry or the folders already use (a failed or half-made version keeps its number)"""
    used = [version_number(v["version"]) or 0 for v in reg.get("versions", [])]
    used += [int(m.group(1)) for name in dir_names if (m := VERSION_DIR.match(name))]
    return max(used, default=0) + 1


def find_version(reg: dict[str, Any], ref: str) -> dict[str, Any]:
    """latest | best | production | vNNN (v1 and v001-<stamp> too) -> its registry entry; LookupError says what exists"""
    ref = ref.strip()
    known = ", ".join(v["version"] for v in reg.get("versions", [])) or "none yet"
    if ref.lower() in ("latest", "best", "production"):
        name = reg.get(ref.lower())
        if not name:
            raise LookupError(f"the registry has no {ref.lower()} version yet (versions: {known})")
        ref = name
    n = version_number(ref)
    for v in reg.get("versions", []):
        if n is not None and version_number(v["version"]) == n:
            return v
    raise LookupError(f"no version {ref!r} in the registry (versions: {known})")


def upsert_version(reg: dict[str, Any], entry: dict[str, Any]) -> None:
    versions = reg.setdefault("versions", [])
    for i, v in enumerate(versions):
        if v["version"] == entry["version"]:
            versions[i] = {**v, **entry}
            if test_set_key(versions[i].get("test_set")):
                versions[i].pop("test_set_note", None)  # the "why unknown" of a migration no longer applies
            break
    else:
        versions.append(entry)
    versions.sort(key=lambda v: version_number(v["version"]) or 0)


def refresh_pointers(reg: dict[str, Any]) -> None:
    """latest = newest done, not-pilot version; best = best_choice (only versions on one test set are compared).
    production is never touched here."""
    done = [v for v in reg.get("versions", []) if v.get("status") == FINISHED and not v.get("pilot")]
    reg["latest"] = max(done, key=_num)["version"] if done else None
    reg["best"] = best_choice(reg)["version"]


def _num(v: dict[str, Any]) -> int:
    return version_number(v["version"]) or 0


def _score(x: Any) -> float | None:
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None


# --- Test sets and benchmarks -----------------------------------------------------------------------------------------


def test_set_identity(rows: list[dict[str, Any]], dataset_id: str | None) -> dict[str, Any]:
    """{sha1, dataset_id, rows}: sha1 of the sorted "id<TAB>fingerprint" lines of the rows a run judges as its test set
    (repeats kept: they would weigh twice). Equal sha1 = the same rows, prompts and labels."""
    lines = sorted(f"{r.get('id')}\t{row_fingerprint(r)}" for r in rows)
    return {"sha1": hashlib.sha1("\n".join(lines).encode("utf-8")).hexdigest(), "dataset_id": dataset_id,
            "rows": len(rows)}


def test_set_key(ts: Any) -> str | None:
    """The sha1 that identifies a test set, or None for an unknown one"""
    sha = ts.get("sha1") if isinstance(ts, dict) else None
    return sha if isinstance(sha, str) and sha else None


def test_set_label(ts: Any) -> str:
    """d001:3f2a9c1b (131) for a known test set, "unknown" otherwise"""
    key = test_set_key(ts)
    if key is None:
        return "unknown"
    return f"{ts.get('dataset_id') or '?'}:{key[:8]} ({ts.get('rows')})"


def backfill_test_set(root: Path | None, entry: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    """(test_set, why) for an entry written before test sets were recorded, from its version folder: the ids judge/
    test.json scored (or, without it, every row when the test judge counted as many as test.jsonl holds) and their
    fingerprints in the dataset's test.jsonl, if that dataset folder still has the version's dataset id. (None, why)
    whenever that cannot be told for sure; never raises."""
    try:
        if root is None or not entry.get("dir"):
            return None, "no version folder"
        vdir = Path(root) / entry["dir"]
        man = read_json(vdir / "manifest.json", None)
        if not isinstance(man, dict):
            return None, f"no manifest.json in {vdir}"
        if test_set_key(man.get("test_set")):
            return man["test_set"], "from its manifest"
        if man.get("registered_from"):
            return None, "registered from an old run: its test set was not recorded"
        ds = man.get("dataset") or {}
        if not ds.get("id") or not ds.get("dir"):
            return None, "its dataset has no id"
        test = man.get("test") or {}
        if _score(test.get("word_match")) is None:
            return None, "no test judge numbers"
        folder = Path(ds["dir"])
        dman = read_json(folder / "manifest.json", None) or {}
        if dman.get("id") != ds["id"]:
            return None, f"{folder} is no longer dataset {ds['id']} (now {dman.get('id')!r})"
        rows = load_jsonl(folder / "test.jsonl")
        judged = read_json(vdir / "judge" / "test.json", None)
        if isinstance(judged, dict) and judged.get("videos"):
            ids, source = [v.get("id") for v in judged["videos"]], "judge/test.json ids"
        elif test.get("videos") == len(rows):
            ids, source = [r.get("id") for r in rows], "all test.jsonl rows (the test judge counted as many)"
        else:
            return None, f"no judge/test.json, and the test judge counted {test.get('videos')} of {len(rows)} rows"
        if test.get("videos") is not None and test.get("videos") != len(ids):
            return None, f"judge/test.json has {len(ids)} rows, the test judge counted {test.get('videos')}"
        index = {r.get("id"): r for r in rows}
        missing = [i for i in ids if i not in index]
        if missing:
            return None, f"{len(missing)} judged rows are not in {folder / 'test.jsonl'}, e.g. {missing[:2]}"
        return test_set_identity([index[i] for i in ids], ds["id"]), f"recomputed from {source} + test.jsonl"
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as err:
        return None, f"could not read it ({type(err).__name__}: {err})"


BENCHMARK_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def record_benchmark(reg: dict[str, Any], ref: str, name: str, score: float) -> str:
    """Sets benchmarks[name] = score on a version (any status; only compared versions use it, see best_choice), then
    recomputes the pointers. Returns the version's name. ValueError for a bad name or score, LookupError for no such
    version."""
    if not BENCHMARK_NAME.match(name or ""):
        raise ValueError(f"benchmark name {name!r}: letters, digits, '.', '_' or '-' (up to 64), e.g. nov-150s")
    value = _score(score)
    if value is None or not 0.0 <= value <= 1.0:
        raise ValueError(f"benchmark score {score!r}: a word match share between 0 and 1, e.g. 0.564")
    v = find_version(reg, ref)
    if not isinstance(v.get("benchmarks"), dict):
        v["benchmarks"] = {}
    v["benchmarks"][name] = value
    refresh_pointers(reg)
    return v["version"]


def best_choice(reg: dict[str, Any]) -> dict[str, Any]:
    """The best version and why (the rule is in this module's docstring):
    {version, reason, reference, test_set, compared: [versions], excluded: [(version, why)], benchmarks: [names]}"""
    done = [v for v in reg.get("versions", []) if v.get("status") == FINISHED and not v.get("pilot")]
    out: dict[str, Any] = {"version": None, "reason": "", "reference": None, "test_set": None, "compared": [],
                           "excluded": [], "benchmarks": []}
    if not done:
        out["reason"] = "no done, not-pilot version yet"
        return out
    known = [v for v in done if test_set_key(v.get("test_set"))]
    if not known:
        newest = max(done, key=_num)
        out.update(version=newest["version"], reference=newest["version"],
                   reason=f"no done, not-pilot version has a known test set, so nothing is compared: best = the newest, "
                          f"{newest['version']}",
                   excluded=[(v["version"], "unknown test set") for v in done if v is not newest])
        return out
    ref = max(known, key=_num)
    key = test_set_key(ref["test_set"])
    same = [v for v in done if test_set_key(v.get("test_set")) == key]
    out.update(reference=ref["version"], test_set=ref["test_set"])
    out["excluded"] = [(v["version"], "unknown test set" if not test_set_key(v.get("test_set"))
                        else f"another test set ({test_set_label(v.get('test_set'))})") for v in done if v not in same]
    tested = [v for v in same if _score(v.get("test_word_match")) is not None]
    pool = tested or same
    out["compared"] = [v["version"] for v in pool]
    out["excluded"] += [(v["version"], "no test word match") for v in same if v not in pool]
    names = set.intersection(*(set((v.get("benchmarks") or {}).keys()) for v in pool)) if pool else set()
    names = sorted(n for n in names if all(_score(v["benchmarks"][n]) is not None for v in pool))
    out["benchmarks"] = names

    def rank(v: dict[str, Any]) -> tuple:
        wm = _score(v.get("test_word_match"))
        return (js_round3(wm) if wm is not None else -1.0, tuple(v["benchmarks"][n] for n in names), _num(v))

    best = max(pool, key=rank)
    wm = _score(best.get("test_word_match"))
    others = len(pool) - 1
    if wm is None:
        why = f"no version on that test set has a test word match: best = its newest, {best['version']}"
    else:
        why = f"highest test word match ({wm:.3f})"
        ties = [v for v in pool if v is not best and rank(v)[0] == rank(best)[0]]
        if ties and names:
            why += f", tie broken by the benchmarks every compared version has ({', '.join(names)})"
        elif ties:
            why += ", the newest of a tie"
    out["version"] = best["version"]
    out["reason"] = (f"{why}, compared with {others} other version{'s' if others != 1 else ''} on test set "
                     f"{test_set_label(ref['test_set'])} (the test set of {ref['version']}, the newest done, not-pilot "
                     f"version with a known test set)")
    if out["excluded"]:
        out["reason"] += "; not compared: " + ", ".join(f"{n} ({w})" for n, w in out["excluded"])
    return out


def js_round3(x: float) -> float:
    """x to 3 places, halves up (the judge's rounding)"""
    return math.floor(x * 1000 + 0.5) / 1000


def promote(reg: dict[str, Any], ref: str) -> str:
    """Sets production to a finished, not-pilot version; returns its name"""
    v = find_version(reg, ref)
    if v.get("status") != FINISHED or v.get("pilot"):
        raise ValueError(f"{v['version']} is {'a pilot' if v.get('pilot') else v.get('status')}; only a finished "
                         "real version can be production")
    reg["production"] = v["version"]
    return v["version"]


def new_manifest(*, version: str, parent: str | None, created: str, mode: str, base: str, dataset: dict[str, Any],
                 trained_fingerprints: list[str] | set[str], new_ids: list[str], replay_ids: list[str],
                 hyperparams: dict[str, Any], pilot: bool) -> dict[str, Any]:
    return {
        "version": version,
        "parent": parent,
        "created": created,
        "status": "training",
        "mode": mode,  # fresh | continue (a --resume keeps the mode and adds to "resumes")
        "pilot": pilot,
        "base_model": base,
        "dataset": dataset,
        "trained_fingerprints": sorted(set(trained_fingerprints)),
        "new_ids": list(new_ids),
        "replay_ids": list(replay_ids),
        "hyperparams": hyperparams,
        "before": None,  # the judge on the val sample before training (base, or the parent in a continue run)
        "evals": [],  # [{step, epoch, eval_loss, val_judge, adapter}]
        "best": None,
        "test": None,
        "test_set": None,  # test_set_identity of the rows the test judge answers (set right before it runs)
        "gguf": None,
        "timings": {},
        "resumes": [],
    }


def registry_entry(manifest: dict[str, Any], dir_name: str) -> dict[str, Any]:
    """The registry's line for a manifest. upsert_version merges it over the old line, so what it leaves out stays:
    benchmarks (recorded in the registry only), and test_set when the manifest predates the field (a resumed old run
    keeps the migrated value)."""
    best, test = manifest.get("best") or {}, manifest.get("test") or {}
    extra = {"test_set": manifest["test_set"]} if "test_set" in manifest else {}
    return {
        "version": manifest["version"],
        "dir": dir_name,
        "parent": manifest.get("parent"),
        "created": manifest.get("created"),
        "status": manifest.get("status"),
        "pilot": bool(manifest.get("pilot")),
        "dataset_id": (manifest.get("dataset") or {}).get("id"),
        "val_word_match": best.get("val_word_match"),
        "test_word_match": test.get("word_match"),
        **extra,
    }


def latest_checkpoint(checkpoints: Path) -> Path | None:
    """The trainer's checkpoint-<N> with the highest N, or None"""
    if not checkpoints.is_dir():
        return None
    found = [(int(m.group(1)), p) for p in checkpoints.iterdir() if p.is_dir() and (m := CHECKPOINT.match(p.name))]
    return max(found)[1] if found else None


# --- Datasets ---------------------------------------------------------------------------------------------------------


def fingerprint(prompt: str, answer: str) -> str:
    """sha1 hex of the user prompt + "\\n" + the assistant's content: the same formula build-pairs.ts writes"""
    return hashlib.sha1(f"{prompt}\n{answer}".encode("utf-8")).hexdigest()


def row_fingerprint(row: dict[str, Any]) -> str:
    fp = row.get("fingerprint")
    if isinstance(fp, str) and fp:
        return fp
    msgs = row["messages"]
    return fingerprint(msgs[0]["content"], msgs[1]["content"])


def load_dataset(folder: Path, need_val: bool = True) -> dict[str, Any]:
    """A dataset folder of the TS builder (train/val/test.jsonl + manifest.json), or an old one (train/test.jsonl, no
    manifest), which only --register-existing reads (need_val False). Raises SystemExit with what is missing."""
    folder = Path(folder)
    if not folder.is_dir():
        raise SystemExit(f"dataset folder not found: {folder}")
    manifest = read_json(folder / "manifest.json", None)
    if manifest is None:
        if need_val:
            raise SystemExit(
                f"{folder} has no manifest.json: an old-format dataset (train/test only). Training needs the new one "
                "(train.jsonl, val.jsonl, test.jsonl, manifest.json) that build-pairs.ts writes now; rebuild it. Old "
                "folders are only read by --register-existing."
            )
        if not (folder / "train.jsonl").exists():
            raise SystemExit(f"no train.jsonl in {folder}")
        test = load_jsonl(folder / "test.jsonl") if (folder / "test.jsonl").exists() else []
        return {"dir": str(folder), "id": None, "format": "old", "manifest": None,
                "train": load_jsonl(folder / "train.jsonl"), "val": [], "test": test}
    missing = [n for n in ("train.jsonl", "val.jsonl", "test.jsonl") if not (folder / n).exists()]
    if missing:
        hint = (" (val.jsonl is the validation split that picks the best step; rebuild with the current build-pairs.ts)"
                if "val.jsonl" in missing else "")
        raise SystemExit(f"{folder}: missing {', '.join(missing)}{hint}")
    data = {"dir": str(folder), "id": manifest.get("id"), "format": "split", "manifest": manifest,
            "train": load_jsonl(folder / "train.jsonl"), "val": load_jsonl(folder / "val.jsonl"),
            "test": load_jsonl(folder / "test.jsonl")}
    if need_val and not data["val"]:
        raise SystemExit(f"{folder / 'val.jsonl'} is empty: the best step is picked on validation rows")
    return data


def dataset_count_mismatch(data: dict[str, Any]) -> str | None:
    """Any split whose file holds another number of rows than the manifest says: manifest.counts[split] (an int) and
    manifest.rows[split] (a list of {id, fingerprint}), as build-pairs.ts writes them"""
    manifest = data.get("manifest") or {}
    off = []
    for field in ("counts", "rows"):
        block = manifest.get(field)
        if not isinstance(block, dict):
            continue
        for k in ("train", "val", "test"):
            listed = block.get(k)
            n = len(listed) if isinstance(listed, list) else listed if isinstance(listed, int) else None
            if n is not None and n != len(data[k]):
                off.append(f"{k}: manifest.{field} {n}, file {len(data[k])}")
    return "; ".join(off) or None


def rows_by_ids(rows: list[dict[str, Any]], ids: list[str]) -> list[dict[str, Any]]:
    """The rows with these ids, in the ids' order; SystemExit naming the first missing ones"""
    index = {r.get("id"): r for r in rows}
    missing = [i for i in ids if i not in index]
    if missing:
        raise SystemExit(f"{len(missing)} rows of this version are not in the dataset any more, e.g. {missing[:3]}")
    return [index[i] for i in ids]


# --- Row choice -------------------------------------------------------------------------------------------------------


def replay_count(new: int, old: int, ratio: float) -> int:
    """ratio x new (half up), at least min(50, old), never more than old"""
    return min(old, max(int(ratio * new + 0.5), min(50, old)))


def id_fingerprints(rows: list[dict[str, Any]]) -> list[dict[str, str]]:
    """[{id, fingerprint}] of the rows, each once (speech copies repeat a row), in order"""
    seen: set[tuple[Any, str]] = set()
    out = []
    for r in rows:
        key = (r.get("id"), row_fingerprint(r))
        if key not in seen:
            seen.add(key)
            out.append({"id": key[0], "fingerprint": key[1]})
    return out


def unlearnable(parent: dict[str, Any], max_len: int) -> set[str]:
    """Fingerprints the parent could not learn and a continue run would not either: rows its masking left with nothing
    to learn, and rows too long for its max_len unless this run allows longer ones"""
    fps = {d["fingerprint"] for d in parent.get("dropped_by_masking") or []}
    parent_len = (parent.get("hyperparams") or {}).get("max_len")
    if not isinstance(parent_len, int) or max_len <= parent_len:
        fps |= {d["fingerprint"] for d in parent.get("dropped_too_long") or []}
    return fps


def removed_positions(before: list[Any], after: list[Any]) -> list[int]:
    """Positions of `before` missing from `after`, where `after` is `before` with some items removed and the order kept
    (unsloth's filter of fully masked rows). ValueError when it is not."""
    out, j = [], 0
    for i, item in enumerate(before):
        if j < len(after) and after[j] == item:
            j += 1
        else:
            out.append(i)
    if j != len(after):
        raise ValueError(f"the filtered rows are not the tokenized rows minus some ({len(after) - j} left unmatched)")
    return out


def resume_action(early_stopped: dict[str, Any] | None, checkpoint_step: int) -> str:
    """"finish" when the run had stopped early at or before the checkpoint it resumes from (nothing left to train: go to
    the best step, the test judge and the export); else "train" (an early stop past the checkpoint is stale)"""
    if early_stopped and isinstance(early_stopped.get("step"), int) and 0 < early_stopped["step"] <= checkpoint_step:
        return "finish"
    return "train"


def select_continue_rows(train: list[dict[str, Any]], learned: set[str], ratio: float, seed: int,
                         skip: set[str] | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(new, replay): new = train rows whose fingerprint the parent has not learned (and not in `skip`: rows it could
    not learn); replay = a seeded sample of the learned ones (replay_count of them), in file order. No new rows ->
    ([], []): nothing to continue with."""
    skip = skip or set()
    new = [r for r in train if row_fingerprint(r) not in learned and row_fingerprint(r) not in skip]
    if not new:
        return [], []
    old = [r for r in train if row_fingerprint(r) in learned]
    k = replay_count(len(new), len(old), ratio)
    keep = set(random.Random(seed).sample(range(len(old)), k)) if k else set()
    return new, [r for i, r in enumerate(old) if i in keep]


def boost_speech(rows: list[dict[str, Any]], factor: int) -> list[dict[str, Any]]:
    """Every row with usedSpeech true appears `factor` times (the extra copies appended; the trainer shuffles)"""
    extra = [r for r in rows if r.get("usedSpeech") is True] * max(factor - 1, 0)
    return list(rows) + extra


def steps_per_epoch(rows: int, batch: int = 1, accumulation: int = 8) -> int:
    """As transformers 5.17 counts them: ceil(ceil(rows / batch) / accumulation)"""
    return max(math.ceil(math.ceil(rows / batch) / accumulation), 1)


def half_epoch_steps(rows: int, batch: int = 1, accumulation: int = 8) -> int:
    return max(math.ceil(steps_per_epoch(rows, batch, accumulation) / 2), 1)


# --- Evaluations ------------------------------------------------------------------------------------------------------


def eval_word_match(e: dict[str, Any]) -> float | None:
    wm = (e.get("val_judge") or {}).get("word_match")
    return float(wm) if isinstance(wm, (int, float)) else None


def should_stop_early(evals: list[dict[str, Any]], patience: int = 2, min_delta: float = 0.005) -> bool:
    """True once `patience` evaluations in a row have not raised the best val word match by more than min_delta.
    Evaluations whose judge failed are skipped (neither progress nor a strike), and so are those from before a full pass
    over the train rows: pick_best_eval does not choose them, so they must not end the run either."""
    evals = [e for e in evals if not (isinstance(e.get("epoch"), (int, float)) and e["epoch"] < FULL_PASS)]
    best: float | None = None
    strikes = 0
    for e in evals:
        wm = eval_word_match(e)
        if wm is None:
            continue
        if best is None or wm > best + min_delta:
            best, strikes = wm, 0
        else:
            strikes += 1
    return patience > 0 and strikes >= patience


#: An evaluation this far into training has seen every train row once (the last step's epoch is not always exactly 1.0)
FULL_PASS = 0.999


def full_pass(e: dict[str, Any]) -> bool:
    return isinstance(e.get("epoch"), (int, float)) and e["epoch"] >= FULL_PASS


def learned_by(best: dict[str, Any], parent_fps: set[str], row_fps: set[str]) -> list[str]:
    """What the kept model may be said to have learned: this run's rows only when `best` is from after a full pass over
    them (a half-way adapter saw only part of them, and which part is not known), else only the parent's"""
    return sorted(parent_fps | row_fps if full_pass(best) else parent_fps)


def pick_best_eval(evals: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The evaluation with the highest val word match (to 3 places); a lower eval_loss, then the earlier step, breaks a
    tie. When no judge numbers exist (the judge failed every time), the lowest eval_loss; None when there is neither.
    Only evaluations after a full pass over the train rows count, unless training never got that far."""
    loss = lambda e: e["eval_loss"] if isinstance(e.get("eval_loss"), (int, float)) else math.inf  # noqa: E731
    evals = [e for e in evals if full_pass(e)] or evals
    judged = [e for e in evals if eval_word_match(e) is not None]
    if judged:
        return max(judged, key=lambda e: (round(eval_word_match(e), 3), -loss(e), -e["step"]))
    with_loss = [e for e in evals if loss(e) < math.inf]
    return min(with_loss, key=lambda e: (loss(e), e["step"])) if with_loss else None
