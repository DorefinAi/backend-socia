"""Training step 4: a LoRA on Qwen3-14B that writes the desk's headline from the screen text, for Ollama.

What it trains: a small adapter (LoRA rank 16, alpha 16, on q/k/v/o/gate/up/down) on top of Qwen3-14B loaded in 4 bit,
on a dataset folder of build-pairs.ts (train.jsonl, val.jsonl, test.jsonl, manifest.json: the production prompt -> the
desk's headline as the JSON production parses). Thinking stays off, as in production. Only the JSON answer and its end
token carry loss: not the prompt, not the empty "<think>\\n\\n</think>\\n\\n" Qwen3's template puts before every final
answer (checked on one example and printed before training starts; the run stops otherwise).

Selection on validation, test once: every half epoch the trainer measures eval_loss on val.jsonl, the judge (judge.py)
answers a fixed seeded sample of the val rows (--val-judge-n), and the adapter is kept in evals/step-<N>/. Training
stops early when 2 evaluations in a row do not raise the val word match by more than 0.005. The best evaluation (val
word match, eval_loss breaks a tie) is loaded (every LoRA weight checked), saved in best/, and judged ONCE on the whole
test set. A judge run that fails is logged and its evaluation kept without judge numbers; training goes on.

Every run is a version in the model registry (registry.py): <models root>/v<NNN>-<YYYYMMDD-HHMMSS>/ with manifest.json,
checkpoints/ (last 2, with optimizer state), evals/, best/, gguf/, and registry.json pointing at latest, best and
production (production only by hand: --promote). best only compares versions judged on the same test set (each version
records test_set; the rule is in registry.py's docstring).

    python -I training\\train_lora.py --data <dataset> --pilot                  the whole flow in minutes (a pilot version)
    python -I training\\train_lora.py --data <dataset>                          fresh: base model, 2 epochs at most
    python -I training\\train_lora.py --data <dataset> --continue-from latest   the parent's adapter + only the rows it
                                                                              has not learned (+ a replay sample), 1 epoch
    python -I training\\train_lora.py --resume v003                             a version that stopped, from its last checkpoint
    python -I training\\train_lora.py --export-from v003                        only the GGUF of a version's best adapter
    python -I training\\train_lora.py --promote v003                            sets registry.json's production pointer
    python -I training\\train_lora.py --list                                    the versions, their test sets, what best compares
    python -I training\\train_lora.py --record-benchmark v003 nov-150s 0.564    an external benchmark score on a version
    python -I training\\train_lora.py --migrate-registry --dry-run              what registry.json becomes in the current shape
    python -I training\\train_lora.py --register-existing <run dir> --adapter epochs/epoch-1   an old run as a version

Then, by hand after looking at the scores:  ollama create qwen3-xv -f <version>\\gguf\\Modelfile

The GGUF export (unsloth 2026.11.12) needs internet the first time (a prebuilt llama.cpp into %USERPROFILE%\\.unsloth,
and unsloth/Qwen3-14B, ~29 GB, into the Hugging Face cache). It merges the adapter into the 16-bit weights (~28 GB
written into gguf/), writes the q4_k_m GGUF into gguf_gguf/, and then deletes the 16-bit merge (--keep-merge keeps it).

Low load: batch 1 x 8 accumulation, gradient checkpointing, no dataloader workers, one tokenizing process, at most
--cpu-threads CPU threads, Windows priority BELOW_NORMAL, at most --max-gpu-fraction of the GPU's memory, and the GGUF
merge at half of the free memory. Before the model loads it checks the GPU has enough free memory and stops otherwise.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import shutil
import statistics
import sys
import time
import traceback
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import judge as J  # noqa: E402  (pure until a model is passed)
import registry as R  # noqa: E402  (pure, no torch)

BASE = "unsloth/Qwen3-14B-unsloth-bnb-4bit"
MAX_LEN = 4096  # tokens: prompts run ~3,000 (max 3,913 in the 28 Nov train set), the answer under 200
PILOT = {"train": 16, "val": 8, "test": 4, "judge": 4, "max_steps": 4, "eval_steps": 2}
FRESH = {"epochs": 2, "lr": 1e-4}
CONTINUE = {"epochs": 1, "lr": 5e-5}
INSTRUCTION_PART = "<|im_start|>user\n"
# Qwen3's chat template renders the LAST assistant turn as "<|im_start|>assistant\n<think>\n" + reasoning + "\n</think>\n\n"
# + content, whatever enable_thinking says (that flag only changes the generation prompt). With no reasoning that is
# "<think>\n\n</think>\n\n" before the JSON, the same text the generation prompt ends with when thinking is off. So the
# response starts after it: only the JSON and <|im_end|> are learned.
RESPONSE_PART = "<|im_start|>assistant\n<think>\n\n</think>\n\n"
TARGETS = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]
GGUF_MEMORY = 0.5  # unsloth's maximum_memory_usage for the merge (its default is 0.85); the PC has 32 GB RAM
MIN_FREE_GPU = 19 * 10**9  # bytes: the 14B model in 4 bit plus QLoRA training at ~3,000-token examples, with headroom
GIB = 1024**3
MAX_MASKED_OUT = 0.02  # more train rows than this with nothing to learn after masking stops the run
ADAPTER_FILES = ("adapter_model.safetensors", "adapter_config.json", "README.md")
TOKENIZER_FILES = ("tokenizer.json", "tokenizer_config.json", "chat_template.jinja", "special_tokens_map.json",
                   "added_tokens.json", "vocab.json", "merges.txt")


# --- Load and environment (unchanged behaviour) -----------------------------------------------------------------------


def low_priority(cpu_threads: int) -> str:
    """Below-normal CPU priority (Windows) and a cap on CPU threads; called before torch is imported"""
    for var in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS"):
        os.environ.setdefault(var, str(cpu_threads))
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    try:
        import psutil

        psutil.Process().nice(psutil.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 10)
        return "below normal"
    except Exception as err:  # psutil missing or not allowed: train at normal priority, and say so
        print(f"note: process priority not lowered ({err})")
        return "normal"


def gpu_memory_problem(free: int, total: int, max_gpu_fraction: float) -> str | None:
    """Why the GPU cannot take the run now (bytes as torch.cuda.mem_get_info gives them), or None. Pure."""
    need = max(total * max_gpu_fraction, MIN_FREE_GPU)
    if free >= need:
        return None
    return (
        f"the GPU has {free / GIB:.1f} GB free of {total / GIB:.1f} GB; this run needs {need / GIB:.1f} GB "
        f"(--max-gpu-fraction {max_gpu_fraction}, at least {MIN_FREE_GPU / GIB:.0f} GB). Free it first: stop Ollama "
        "(`ollama ps`, then `ollama stop qwen3:14b`, or quit Ollama), the media service (ports 8300/8301), the X Videos "
        "worker and any other evaluation on the GPU; `nvidia-smi` lists what holds it."
    )


def adapter_load_problem(unexpected: list[str], missing: list[str]) -> str | None:
    """Why a loaded adapter state is not the whole adapter, or None. Pure.

    set_peft_model_state_dict loads non-strictly: every base weight is "missing" by design, but a missing LoRA weight
    means part of the model would silently keep the last step's values.
    """
    lora_missing = [k for k in missing if "lora_" in k]
    if unexpected:
        return f"unexpected keys {unexpected[:5]}"
    if lora_missing:
        return f"{len(lora_missing)} LoRA weights missing, e.g. {lora_missing[:3]}"
    return None


def gpu_ready(cpu_threads: int, max_gpu_fraction: float) -> None:
    """Stops the run when the GPU is busy; then caps CPU threads and this process's share of GPU memory"""
    import torch

    if not torch.cuda.is_available():
        raise SystemExit("no CUDA GPU visible to torch")
    free, total = torch.cuda.mem_get_info()
    if problem := gpu_memory_problem(free, total, max_gpu_fraction):
        raise SystemExit(f"not starting: {problem}")
    print(f"GPU: {free / GIB:.1f} GB free of {total / GIB:.1f} GB")
    torch.set_num_threads(cpu_threads)
    if max_gpu_fraction > 0:
        torch.cuda.set_per_process_memory_fraction(max_gpu_fraction, 0)


# --- Masking ----------------------------------------------------------------------------------------------------------


def masking_problems(learned_text: str) -> list[str]:
    """What is wrong with the decoded tokens that carry loss in one example (empty = only the JSON answer). Pure."""
    problems = []
    if not learned_text:
        return ["no token carries loss"]
    if "## हेडलाइन बार" in learned_text or "<|im_start|>user" in learned_text:
        problems.append("the prompt carries loss")
    if "<think>" in learned_text or "</think>" in learned_text:
        problems.append("the empty think block carries loss")
    if not learned_text.startswith("{"):
        problems.append(f"the learned part does not start with the JSON's '{{' (starts {learned_text[:20]!r})")
    if '"headline"' not in learned_text:
        problems.append("the answer's headline is not in the learned part")
    return problems


def show_masking(trainer: Any, tokenizer: Any) -> dict[str, Any]:
    """Prints which tokens of one example carry loss; stops the run when it is not just the JSON answer"""
    row = trainer.train_dataset[0]
    if "labels" in row:
        ids, labels = list(row["input_ids"]), list(row["labels"])
    else:  # masking done in the collator in this unsloth version
        batch = trainer.data_collator([row])
        ids, labels = batch["input_ids"][0].tolist(), batch["labels"][0].tolist()
    learned = [t for t, l in zip(ids, labels) if l != -100]
    masked = sum(1 for l in labels if l == -100)
    text = tokenizer.decode(learned)
    print("\n--- masking check (example 1) ---")
    print(f"tokens: {len(ids)}, masked (prompt + think block, no loss): {masked}, learned (loss): {len(learned)}")
    print(f"learned text: {text!r}")
    if problems := masking_problems(text):
        raise SystemExit(f"masking check failed: {'; '.join(problems)}")
    print("ok: only the JSON answer is learned\n")
    return {"tokens": len(ids), "masked": masked, "learned": len(learned), "learned_text": text}


# --- GGUF -------------------------------------------------------------------------------------------------------------


def modelfile_text(gguf: Path | str) -> str:
    """Qwen3's chat turns as training rendered them (the answer after the empty think block, thinking off), production's
    temperature and context, and the judge's repeat penalty and token cap"""
    return (
        f"FROM {gguf}\n"
        'TEMPLATE """{{- range .Messages }}<|im_start|>{{ .Role }}\n{{ .Content }}<|im_end|>\n{{ end }}'
        '<|im_start|>assistant\n<think>\n\n</think>\n\n"""\n'
        'PARAMETER stop "<|im_end|>"\nPARAMETER stop "<|im_start|>"\nPARAMETER temperature 0.2\nPARAMETER num_ctx 8192\n'
        f"PARAMETER repeat_penalty {J.REPETITION_PENALTY}\nPARAMETER num_predict {J.MAX_NEW_TOKENS}\n"
    )


def pick_gguf(files: list[Path], size: Any = None) -> Path | None:
    """The q4_k_m file (name, any case) when there is one, else the smallest .gguf: never an intermediate f16/bf16
    GGUF, which is the largest. size(path) -> bytes (stat by default; a test passes its own)."""
    files = [Path(f) for f in files if str(f).lower().endswith(".gguf")]
    if not files:
        return None
    size = size or (lambda p: p.stat().st_size if p.exists() else float("inf"))
    q4 = [f for f in files if "q4_k_m" in f.name.lower()]
    return min(q4 or files, key=size)


def merge_leftovers(where: Path) -> list[Path]:
    """The 16-bit merge unsloth leaves in the export folder (weights only; config and tokenizer are small). Pure-ish."""
    if not where.is_dir():
        return []
    found = [*where.glob("*.safetensors"), *where.glob("*.safetensors.index.json")]
    return sorted(p for p in found if p.is_file() and p.name != "adapter_model.safetensors")


def export_gguf(model: Any, tokenizer: Any, where: Path, keep_merge: bool = False) -> dict[str, Any]:
    """The model merged with the 16-bit base, as GGUF q4_k_m for Ollama (unsloth runs a prebuilt llama.cpp), a Modelfile,
    and (unless keep_merge) the ~28 GB merge deleted afterwards"""
    res = model.save_pretrained_gguf(str(where), tokenizer, quantization_method="q4_k_m", maximum_memory_usage=GGUF_MEMORY)
    files = [Path(f) for f in (res or {}).get("gguf_files", []) if str(f).endswith(".gguf")]
    if not files:  # an unsloth that returns nothing: look where it may have written
        files = [*where.glob("*.gguf"), *Path(f"{where}_gguf").glob("*.gguf")]
    gguf = pick_gguf(files)
    if gguf is None:
        raise RuntimeError(f"no .gguf written (looked in {where} and {where}_gguf)")
    gguf = gguf.resolve()
    where.mkdir(parents=True, exist_ok=True)
    (where / "Modelfile").write_text(modelfile_text(gguf), encoding="utf-8")
    print(f"GGUF: {gguf}\nModelfile: {where / 'Modelfile'}")
    removed, freed = [], 0
    if not keep_merge:
        for p in merge_leftovers(where):
            size = p.stat().st_size
            p.unlink()
            removed.append(p.name)
            freed += size
        if removed:
            print(f"deleted the 16-bit merge in {where} ({len(removed)} files, {freed / 1e9:.1f} GB); --keep-merge keeps it")
    return {"status": "exported", "files": [str(f) for f in files], "modelfile": str(where / "Modelfile"),
            "merge_removed": removed, "merge_freed_gb": round(freed / 1e9, 1)}


def export_only(target: str, root: Path, cpu_threads: int, max_gpu_fraction: float, keep_merge: bool) -> None:
    """--export-from: the GGUF of a version's best adapter (vNNN / latest / best) or of an adapter folder"""
    path = Path(target)
    vdir: Path | None = None
    if path.exists():
        adapter = path.resolve()
        if (adapter / "manifest.json").exists() and (adapter / "best").is_dir():  # a version folder
            vdir, adapter = adapter, adapter / "best"
        elif (adapter.parent / "manifest.json").exists():  # <version>/best
            vdir = adapter.parent
    else:
        try:
            entry = R.find_version(R.load_registry(root), target)
        except LookupError as err:
            raise SystemExit(f"--export-from: {err}") from None
        vdir = root / entry["dir"]
        adapter = vdir / "best"
    if not (adapter / "adapter_model.safetensors").exists():
        raise SystemExit(f"no adapter_model.safetensors in {adapter}")
    from unsloth import FastLanguageModel

    gpu_ready(cpu_threads, max_gpu_fraction)
    model, tokenizer = FastLanguageModel.from_pretrained(model_name=str(adapter), max_seq_length=MAX_LEN, load_in_4bit=True)
    where = (vdir or adapter.parent) / "gguf"
    try:
        result = export_gguf(model, tokenizer, where, keep_merge)
    except Exception as err:
        if vdir:
            man = R.read_json(vdir / "manifest.json", {})
            man["gguf"] = {"status": "failed", "error": f"{type(err).__name__}: {err}", "via": "--export-from"}
            R.write_json_atomic(vdir / "manifest.json", man)
        raise
    if vdir:
        man = R.read_json(vdir / "manifest.json", {})
        man["gguf"] = {**result, "via": "--export-from"}
        R.write_json_atomic(vdir / "manifest.json", man)
        return
    report = adapter.parent / "train-report.json"  # an old run folder
    if report.exists():
        data = json.loads(report.read_text(encoding="utf-8"))
        data["gguf"] = {**result, "status": "exported (--export-from)"}
        report.write_text(json.dumps(data, ensure_ascii=False, indent=1, default=str), encoding="utf-8")


# --- Plans: what a run trains on (pure apart from reading files) ------------------------------------------------------


def hyperparams(args: argparse.Namespace, mode: str) -> dict[str, Any]:
    d = CONTINUE if mode == "continue" else FRESH
    return {
        "epochs": args.epochs if args.epochs is not None else d["epochs"],
        "lr": args.lr if args.lr is not None else d["lr"],
        "scheduler": "cosine_with_min_lr",
        "min_lr_rate": args.min_lr_rate,
        "warmup": args.warmup,
        "lora_dropout": args.lora_dropout,
        "weight_decay": args.weight_decay,
        "rank": args.rank,
        "alpha": args.rank,
        "batch": 1,
        "grad_accum": 8,
        "optim": "adamw_8bit",
        "max_len": args.max_len,
        "speech_boost": args.speech_boost,
        "replay": args.replay,
        "seed": args.seed,
        "val_judge_n": PILOT["judge"] if args.pilot else args.val_judge_n,
        "judge_seed": args.judge_seed,
        "patience": args.patience,
        "min_delta": args.min_delta,
        "max_steps": PILOT["max_steps"] if args.pilot else -1,
        "eval_steps": None,  # set from the tokenized train set (half an epoch); kept for --resume
        "repetition_penalty": J.REPETITION_PENALTY,
        "max_new_tokens": J.MAX_NEW_TOKENS,
    }


def check_dataset(data: dict[str, Any]) -> None:
    if mismatch := R.dataset_count_mismatch(data):
        print(f"WARNING: {data['dir']}/manifest.json counts differ from the files ({mismatch})")
    if not data["train"] or not data["val"] or not data["test"]:
        raise SystemExit(f"need train, val and test rows: {len(data['train'])} / {len(data['val'])} / {len(data['test'])} "
                         f"in {data['dir']}")


def eval_rows(data: dict[str, Any], pilot: bool) -> tuple[list[dict], list[dict]]:
    if pilot:
        return data["val"][: PILOT["val"]], data["test"][: PILOT["test"]]
    return data["val"], data["test"]


def plan_fresh(args: argparse.Namespace) -> dict[str, Any]:
    data = R.load_dataset(args.data.resolve())
    check_dataset(data)
    h = hyperparams(args, "fresh")
    new = data["train"][: PILOT["train"]] if args.pilot else data["train"]
    val, test = eval_rows(data, args.pilot)
    return {"mode": "fresh", "pilot": args.pilot, "data": data, "hyper": h, "parent": None, "parent_adapter": None,
            "parent_fps": set(), "new": new, "replay": [], "train_rows": R.boost_speech(new, h["speech_boost"]),
            "val": val, "test": test, "resume_from": None, "manifest": None}


def plan_continue(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    reg = R.load_registry(root)
    try:
        entry = R.find_version(reg, args.continue_from)
    except LookupError as err:
        raise SystemExit(f"--continue-from: {err}") from None
    if args.continue_from.strip().lower() == "best":
        print(f"--continue-from best -> {entry['version']}: {R.best_choice(reg)['reason']}")
    elif args.continue_from.strip().lower() == "latest":
        print(f"--continue-from latest -> {entry['version']} (the newest done, not-pilot version)")
    if entry.get("status") != R.FINISHED or entry.get("pilot"):
        raise SystemExit(f"--continue-from: {entry['version']} is {'a pilot' if entry.get('pilot') else entry.get('status')}; "
                         "continue from a finished real version")
    pdir = root / entry["dir"]
    pman = R.read_json(pdir / "manifest.json", None) or {}
    adapter = pdir / "best"
    if not (adapter / "adapter_model.safetensors").exists():
        raise SystemExit(f"{entry['version']} has no adapter in {adapter}")
    if pman.get("base_model") != BASE:
        raise SystemExit(f"{entry['version']} was trained on {pman.get('base_model')}, this script trains {BASE}")
    learned = set(pman.get("trained_fingerprints") or [])
    data = R.load_dataset(args.data.resolve())
    check_dataset(data)
    h = hyperparams(args, "continue")
    skip = R.unlearnable(pman, h["max_len"])
    new, replay = R.select_continue_rows(data["train"], learned, h["replay"], h["seed"], skip=skip)
    if not new:
        raise SystemExit(f"nothing new to learn: all {len(data['train'])} train rows of {data['dir']} are already in "
                         f"{entry['version']}'s trained_fingerprints (or could not be learned: {len(skip)} too long or "
                         "masked out). No version was created.")
    if args.pilot:
        new, replay = new[: PILOT["train"] - 4], replay[:4]
    # A loaded adapter keeps its own LoRA config: the parent's dropout, rank and alpha
    pconf = R.read_json(adapter / "adapter_config.json", {}) or {}
    h.update(lora_dropout=pconf.get("lora_dropout", h["lora_dropout"]), rank=pconf.get("r", h["rank"]),
             alpha=pconf.get("lora_alpha", h["alpha"]), lora_config_from="the parent's adapter_config.json")
    val, test = eval_rows(data, args.pilot)
    print(f"continue from {entry['version']}: {len(new)} new train rows, {len(replay)} replayed "
          f"(of {len(data['train']) - len(new)} it has learned)")
    return {"mode": "continue", "pilot": args.pilot, "data": data, "hyper": h, "parent": entry["version"],
            "parent_adapter": adapter, "parent_fps": learned, "new": new, "replay": replay,
            "train_rows": R.boost_speech(new, h["speech_boost"]) + replay, "val": val, "test": test,
            "resume_from": None, "manifest": None}


def plan_resume(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    reg = R.load_registry(root)
    try:
        entry = R.find_version(reg, args.resume)
    except LookupError as err:
        raise SystemExit(f"--resume: {err}") from None
    vdir = root / entry["dir"]
    man = R.read_json(vdir / "manifest.json", None)
    if not man:
        raise SystemExit(f"no manifest.json in {vdir}")
    if man.get("status") == R.FINISHED:
        raise SystemExit(f"{man['version']} is already done; --continue-from {man['version']} trains further")
    if man.get("registered_from"):
        raise SystemExit(f"{man['version']} was registered from an old run; it cannot be resumed")
    h = man["hyperparams"]
    data = R.load_dataset(Path(man["dataset"]["dir"]))
    if data.get("id") != man["dataset"].get("id"):
        raise SystemExit(f"the dataset in {data['dir']} is now {data.get('id')!r}, {man['version']} was trained on "
                         f"{man['dataset'].get('id')!r}: it cannot be resumed on other rows")
    new = R.rows_by_ids(data["train"], man["new_ids"])
    replay = R.rows_by_ids(data["train"], man["replay_ids"])
    pilot = bool(man.get("pilot"))
    val, test = eval_rows(data, pilot)
    ckpt = R.latest_checkpoint(vdir / "checkpoints")
    parent_fps: set[str] = set()
    if man.get("parent"):
        pentry = R.find_version(reg, man["parent"])
        parent_fps = set((R.read_json(root / pentry["dir"] / "manifest.json", {}) or {}).get("trained_fingerprints") or [])
    return {"mode": man["mode"], "pilot": pilot, "data": data, "hyper": h, "parent": man.get("parent"),
            "parent_adapter": Path(man["parent_adapter"]) if man.get("parent_adapter") else None,
            "parent_fps": parent_fps, "new": new, "replay": replay,
            "train_rows": R.boost_speech(new, h["speech_boost"]) + replay, "val": val, "test": test,
            "resume_from": ckpt, "manifest": man, "dir": vdir}


def create_version(plan: dict[str, Any], root: Path) -> None:
    """Reserves the next number, makes the folder and writes the manifest (status training) and the registry entry"""
    root.mkdir(parents=True, exist_ok=True)
    reg = R.load_registry(root)
    n = R.next_number(reg, [p.name for p in root.iterdir()])
    stamp = R.now_stamp()
    vdir = root / R.version_dir_name(n, stamp)
    vdir.mkdir(parents=True)
    data = plan["data"]
    planned = plan["parent_fps"] | {R.row_fingerprint(r) for r in plan["new"] + plan["replay"]}
    man = R.new_manifest(
        version=R.version_label(n), parent=plan["parent"], created=R.stamp_iso(stamp), mode=plan["mode"], base=BASE,
        dataset={"dir": data["dir"], "id": data["id"], "format": data["format"],
                 "rows": {"train": len(data["train"]), "val": len(data["val"]), "test": len(data["test"])}},
        trained_fingerprints=planned, new_ids=[r["id"] for r in plan["new"]],
        replay_ids=[r["id"] for r in plan["replay"]], hyperparams=plan["hyper"], pilot=plan["pilot"])
    if plan["parent_adapter"]:
        man["parent_adapter"] = str(plan["parent_adapter"])
    plan.update(dir=vdir, manifest=man)
    save_state(plan, root)
    print(f"version {man['version']}: {vdir}")


def save_state(plan: dict[str, Any], root: Path) -> None:
    """manifest.json, then the registry entry and pointers (both atomic)"""
    man, vdir = plan["manifest"], plan["dir"]
    R.write_json_atomic(vdir / "manifest.json", man)
    reg = R.load_registry(root)
    R.upsert_version(reg, R.registry_entry(man, vdir.name))
    R.refresh_pointers(reg)
    R.save_registry(root, reg)


def save_state_soft(plan: dict[str, Any], root: Path, when: str) -> bool:
    """save_state during training: a manifest/registry file still locked after the retries (or any other write error)
    is a WARNING, never the end of hours of training; the next save writes the whole state again"""
    try:
        save_state(plan, root)
        return True
    except Exception as err:
        print(f"WARNING: could not write the manifest/registry {when} ({type(err).__name__}: {err}); training goes on, "
              "the next save writes everything again")
        return False


def table_records(man: dict[str, Any]) -> list[dict[str, Any]]:
    """The judge runs of a manifest as format_table rows"""
    rows = []
    if man.get("before"):
        rows.append({"label": "before", "judge": man["before"].get("judge")})
    rows += [{"label": f"step-{e['step']}", "judge": e.get("val_judge"), "eval_loss": e.get("eval_loss")}
             for e in man.get("evals", [])]
    if man.get("test") and "word_match" in man["test"]:
        rows.append({"label": "TEST", "judge": man["test"]})
    return rows


# --- The run ----------------------------------------------------------------------------------------------------------


def run(plan: dict[str, Any], args: argparse.Namespace, priority: str, root: Path) -> None:
    """Trains the planned version; on any error (or Ctrl+C) the version is marked failed, and --resume picks it up"""
    man = plan["manifest"]
    try:
        train_version(plan, args, priority, root)
    except BaseException as err:
        if man.get("status") != R.FINISHED:
            man["status"] = "failed"
            man["error"] = f"{type(err).__name__}: {err}"
            man["timings"]["failed_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
            save_state_soft(plan, root, "while marking the version failed")
            print(f"\n{man['version']} marked failed ({man['error']}). Later: train_lora.py --resume {man['version']}")
        raise


def train_version(plan: dict[str, Any], args: argparse.Namespace, priority: str, root: Path) -> None:
    from unsloth import FastLanguageModel
    from unsloth.chat_templates import train_on_responses_only
    from datasets import Dataset
    from transformers import TrainerCallback
    from trl import SFTConfig, SFTTrainer

    vdir: Path = plan["dir"]
    man, h = plan["manifest"], plan["hyper"]
    resuming = bool(plan.get("resumed"))
    started = time.time()
    man["timings"].setdefault("started", time.strftime("%Y-%m-%dT%H:%M:%S"))
    man["low_load"] = {"priority": priority, "cpu_threads": args.cpu_threads, "max_gpu_fraction": args.max_gpu_fraction,
                       "gguf_memory": GGUF_MEMORY}

    if plan["parent_adapter"]:
        # unsloth (loader.py) reads the base from adapter_config.json and attaches the adapter with
        # PeftModel.from_pretrained(..., is_trainable=True), then patch_peft_model: the LoRA weights train on
        model, tokenizer = FastLanguageModel.from_pretrained(model_name=str(plan["parent_adapter"]), max_seq_length=h["max_len"],
                                                             load_in_4bit=True)
        FastLanguageModel.for_training(model)
    else:
        model, tokenizer = FastLanguageModel.from_pretrained(model_name=BASE, max_seq_length=h["max_len"], load_in_4bit=True)
        model = FastLanguageModel.get_peft_model(
            model, r=h["rank"], lora_alpha=h["alpha"], lora_dropout=h["lora_dropout"], target_modules=TARGETS,
            use_gradient_checkpointing="unsloth", random_state=h["seed"],
        )
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    if not trainable:
        raise SystemExit("no trainable LoRA weights after loading the model")
    print(f"trainable LoRA parameters: {trainable:,}")

    def render(row: dict) -> str:
        # Qwen3's own chat template, thinking off: the answer follows an empty <think></think>, as the judge asks
        return tokenizer.apply_chat_template(row["messages"], tokenize=False, enable_thinking=False)

    def as_dataset(rows: list[dict], name: str) -> tuple[Any, dict[str, Any], list[dict], list[dict]]:
        # A prompt longer than max_len would be cut at the end, i.e. the answer: such rows are left out, counted and
        # returned (the last list) so the manifest names them
        texts = [render(r) for r in rows]
        lengths = [len(tokenizer(t, add_special_tokens=False)["input_ids"]) for t in texts]
        kept = [(t, r) for t, r, n in zip(texts, rows, lengths) if n <= h["max_len"]]
        too_long = [r for r, n in zip(rows, lengths) if n > h["max_len"]]
        stats = {"rows": len(texts), "too_long_dropped": len(too_long), "max_tokens": max(lengths),
                 "median_tokens": int(statistics.median(lengths))}
        print(f"{name}: {stats}")
        return Dataset.from_dict({"text": [t for t, _ in kept]}), stats, [r for _, r in kept], too_long

    train_ds, train_tokens, kept_train, too_long = as_dataset(plan["train_rows"], "train")
    eval_ds, val_tokens, _, _ = as_dataset(plan["val"], "val")
    if not h.get("eval_steps"):
        h["eval_steps"] = PILOT["eval_steps"] if plan["pilot"] else R.half_epoch_steps(len(train_ds), h["batch"], h["grad_accum"])
    # Never learned, so never in trained_fingerprints; a continue run with the same max_len skips them (registry.py)
    man["dropped_too_long"] = R.id_fingerprints(too_long)
    man["tokens"] = {"train": train_tokens, "val": val_tokens, "max_len": h["max_len"]}
    man["rows"] = {"new": len(plan["new"]), "replay": len(plan["replay"]),
                   "speech_copies": len(plan["train_rows"]) - len(plan["new"]) - len(plan["replay"]),
                   "train_trained": len(train_ds), "val": len(plan["val"]), "test": len(plan["test"]),
                   "steps_per_epoch": R.steps_per_epoch(len(train_ds), h["batch"], h["grad_accum"])}
    save_state_soft(plan, root, "after tokenizing")

    trainer = SFTTrainer(
        model=model,
        processing_class=tokenizer,
        train_dataset=train_ds,
        eval_dataset=eval_ds,
        args=SFTConfig(
            dataset_text_field="text",
            max_length=h["max_len"],
            dataset_num_proc=1,
            packing=False,
            per_device_train_batch_size=h["batch"],
            per_device_eval_batch_size=1,
            gradient_accumulation_steps=h["grad_accum"],
            num_train_epochs=h["epochs"],
            max_steps=h["max_steps"],
            learning_rate=h["lr"],
            # transformers 5.17: get_scheduler passes lr_scheduler_kwargs to get_cosine_with_min_lr_schedule_with_warmup,
            # whose min_lr_rate floors the cosine at 10 % of the peak
            lr_scheduler_type=h["scheduler"],
            lr_scheduler_kwargs={"min_lr_rate": h["min_lr_rate"]},
            warmup_steps=h["warmup"],  # a float < 1 is a ratio of all steps (TrainingArguments.get_warmup_steps)
            weight_decay=h["weight_decay"],
            optim=h["optim"],
            logging_steps=1 if plan["pilot"] else 5,
            eval_strategy="steps",
            eval_steps=h["eval_steps"],
            save_strategy="steps",
            save_steps=h["eval_steps"],
            save_total_limit=2,
            dataloader_num_workers=0,
            dataloader_pin_memory=False,
            bf16=True,
            seed=h["seed"],
            output_dir=str(vdir / "checkpoints"),
            report_to="none",
        ),
    )
    # Learn the JSON answer only (one process: more spawn on Windows and load the PC). unsloth then removes rows with
    # no token left to learn; it keeps the order, so the rows it removed are found by lining up the token ids.
    cols = getattr(trainer.train_dataset, "column_names", None) or []
    ids_before = list(trainer.train_dataset["input_ids"]) if "input_ids" in cols else None
    trainer = train_on_responses_only(trainer, instruction_part=INSTRUCTION_PART, response_part=RESPONSE_PART, num_proc=1)
    masked_out: list[int] = []
    if ids_before is None or len(ids_before) != len(kept_train):
        print(f"WARNING: cannot line up the tokenized train rows with the kept rows ({None if ids_before is None else len(ids_before)}"
              f" vs {len(kept_train)}); rows unsloth may drop are not checked")
    elif len(trainer.train_dataset) != len(ids_before):
        masked_out = R.removed_positions(ids_before, list(trainer.train_dataset["input_ids"]))
    gone = [kept_train[i] for i in masked_out]
    man["dropped_by_masking"] = R.id_fingerprints(gone)
    if gone:
        share = len(gone) / max(len(kept_train), 1)
        print(f"WARNING: unsloth's masking dropped {len(gone)} of {len(kept_train)} train rows ({share:.1%}): no answer "
              f"token left to learn, e.g. {[r.get('id') for r in gone[:5]]}")
        if share > MAX_MASKED_OUT:
            raise SystemExit(f"{len(gone)} of {len(kept_train)} train rows ({share:.1%}) have nothing to learn after masking "
                             f"(more than {MAX_MASKED_OUT:.0%}): a wrong response_part or truncated answers. Not training.")
    out_set = set(masked_out)
    learned_rows = [r for i, r in enumerate(kept_train) if i not in out_set]
    man["trained_fingerprints"] = sorted(plan["parent_fps"] | {R.row_fingerprint(r) for r in learned_rows})
    masking = show_masking(trainer, tokenizer)
    man["masking"] = {k: v for k, v in masking.items() if k != "learned_text"}

    val_judge = J.HeadlineJudge(tokenizer, J.pick_sample(plan["val"], h["val_judge_n"], h["judge_seed"]), vdir)
    man["val_sample"] = {"n": len(val_judge.rows), "seed": h["judge_seed"], "ids": [r.get("id") for r in val_judge.rows]}
    if not resuming and not args.no_judge_before:
        who = f"the parent {plan['parent']}" if plan["parent"] else "the base model"
        print(f"judge before training ({who}, {len(val_judge.rows)} val prompts) ...")
        try:
            rec = val_judge.run(model, "before", {"step": 0, "model": who})
            man["before"] = {k: v for k, v in rec.items() if k != "videos"}
        except Exception as err:  # reference only: never stops the run
            print(f"WARNING: the judge before training failed ({type(err).__name__}: {err})")
            traceback.print_exc()
        print(J.format_table(table_records(man)))
    save_state_soft(plan, root, "after the judge before training")

    class EvalJudge(TrainerCallback):
        """At each evaluation (every half epoch, after eval_loss on val): keep the adapter, judge the val sample, decide
        on early stopping. Runs before the trainer's checkpoint of the same step, so a resume sees this evaluation."""

        def on_evaluate(self, targs, state, control, metrics=None, model=None, **kw):  # noqa: ANN001
            step = state.global_step
            loss = (metrics or {}).get("eval_loss")
            path = vdir / "evals" / f"step-{step}"
            model.save_pretrained(str(path))
            extra = {"step": step, "epoch": round(state.epoch or 0.0, 3),
                     "eval_loss": round(loss, 4) if isinstance(loss, (int, float)) else None, "adapter": str(path)}
            print(f"\nstep {step}: adapter kept in {path}; judging {len(val_judge.rows)} val prompts ...")
            try:
                rec = val_judge.run(model, f"step-{step}", extra)
                entry = {**extra, "val_judge": rec["judge"]}
            except Exception as err:  # a failed judge must not end hours of training: the evaluation stays, no numbers
                print(f"WARNING: the judge failed at step {step} ({type(err).__name__}: {err}); training goes on")
                traceback.print_exc()
                entry = {**extra, "val_judge": None, "judge_error": f"{type(err).__name__}: {err}"}
                val_judge.write({"label": f"step-{step}", "time": time.strftime("%Y-%m-%d %H:%M:%S"), "judge": None,
                                 "judge_error": entry["judge_error"], **extra, "videos": []})
            man["evals"] = [e for e in man["evals"] if e["step"] != step] + [entry]
            print(J.format_table(table_records(man)))
            if R.should_stop_early(man["evals"], h["patience"], h["min_delta"]):
                control.should_training_stop = True
                man["early_stopped"] = {"step": step, "reason": f"{h['patience']} evaluations without a val word match "
                                                                f"gain over {h['min_delta']}"}
                print(f"early stop at step {step}: {man['early_stopped']['reason']}")
            save_state_soft(plan, root, f"after the evaluation at step {step}")
            return control

    trainer.add_callback(EvalJudge())

    if plan.get("finish_only"):
        print(f"training had stopped early at step {man['early_stopped']['step']} (checkpoint {plan['resume_from'].name}): "
              "no more training, straight to the best step, the test judge and the export")
    else:
        t0 = time.time()
        stats = trainer.train(resume_from_checkpoint=str(plan["resume_from"]) if plan.get("resume_from") else None)
        man["timings"]["train_minutes"] = round((time.time() - t0) / 60 + man["timings"].get("train_minutes_before", 0), 1)
        man["train_loss"] = stats.training_loss
        R.write_json_atomic(vdir / "trainer-log.json", trainer.state.log_history)

    best = R.pick_best_eval(man["evals"])
    if best is None:
        raise SystemExit(f"no evaluation has judge numbers or an eval_loss; nothing to choose. Adapters: {vdir / 'evals'}")
    chosen_by = "val word match" if best.get("val_judge") else "eval_loss (no judge numbers)"
    from peft import set_peft_model_state_dict
    from safetensors.torch import load_file

    res = set_peft_model_state_dict(model, load_file(str(Path(best["adapter"]) / "adapter_model.safetensors")))
    problem = adapter_load_problem(list(getattr(res, "unexpected_keys", None) or []), list(getattr(res, "missing_keys", None) or []))
    if problem:
        raise SystemExit(f"loading step {best['step']}'s adapter: {problem}. Its folder: {best['adapter']}")
    model.save_pretrained(str(vdir / "best"))
    tokenizer.save_pretrained(str(vdir / "best"))
    man["trained_fingerprints"] = R.learned_by(best, plan["parent_fps"], {R.row_fingerprint(r) for r in learned_rows})
    if not R.full_pass(best):
        print(f"WARNING: the kept step is from before a full pass over the train rows (epoch {best['epoch']}): this run's "
              "rows are not marked learned, so a later --continue-from trains them again")
    val_wm = (best.get("val_judge") or {}).get("word_match")
    before_wm = ((man.get("before") or {}).get("judge") or {}).get("word_match")
    man["best"] = {"step": best["step"], "epoch": best["epoch"], "adapter": str(vdir / "best"), "from": best["adapter"],
                   "val_word_match": val_wm, "eval_loss": best.get("eval_loss"), "chosen_by": chosen_by,
                   "beats_before": (val_wm > before_wm) if isinstance(val_wm, float) and isinstance(before_wm, float) else None}
    print(f"\nbest: step {best['step']} (epoch {best['epoch']}) by {chosen_by}: val word match {val_wm}, eval_loss "
          f"{best.get('eval_loss')}")
    if man["best"]["beats_before"] is False:
        print(f"WARNING: the best step does not beat the val word match before training ({before_wm})")

    # What the test number is measured on: best only compares versions judged on the same rows (registry.best_choice)
    man["test_set"] = R.test_set_identity(plan["test"], plan["data"].get("id"))
    print(f"judging the test set once ({len(plan['test'])} prompts, {R.test_set_label(man['test_set'])}) with step "
          f"{best['step']}'s adapter ...")
    t1 = time.time()
    try:
        rec = J.HeadlineJudge(tokenizer, plan["test"], vdir).run(model, "test", {"step": best["step"]})
        man["test"] = {**rec["judge"], "step": best["step"]}
    except Exception as err:  # the adapter is saved; a later judge can score it
        print(f"WARNING: the test judge failed ({type(err).__name__}: {err})")
        traceback.print_exc()
        man["test"] = {"error": f"{type(err).__name__}: {err}", "step": best["step"]}
    man["timings"]["test_judge_minutes"] = round((time.time() - t1) / 60, 1)
    man["timings"]["total_minutes"] = round((time.time() - started) / 60, 1)
    man["timings"]["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    no_gguf = args.no_gguf or plan["pilot"]
    man["gguf"] = {"status": "not asked (--no-gguf or pilot)"} if no_gguf else {"status": "exporting"}
    man["status"] = R.FINISHED
    man.pop("error", None)
    save_state(plan, root)  # written before the export (long, may fail), then again with its result
    print(J.format_table(table_records(man)))

    if not no_gguf:
        try:
            man["gguf"] = export_gguf(model, tokenizer, vdir / "gguf", args.keep_merge)
        except Exception as err:  # the adapter is saved; --export-from makes the GGUF later
            man["gguf"] = {"status": "failed", "error": f"{type(err).__name__}: {err}", "traceback": str(vdir / "gguf-error.txt"),
                           "retry": f"train_lora.py --export-from {man['version']}"}
            (vdir / "gguf-error.txt").write_text(traceback.format_exc(), encoding="utf-8")
            print(f"GGUF export failed: {man['gguf']['error']}\nthe adapter is in {vdir / 'best'}; "
                  f"later: train_lora.py --export-from {man['version']}")
        save_state_soft(plan, root, "after the GGUF export")
    reg = R.load_registry(root)
    print(f"done: {man['version']} in {vdir}  (registry latest={reg['latest']}, best={reg['best']}, "
          f"production={reg['production']})")


# --- Registry commands ------------------------------------------------------------------------------------------------


def register_existing(run_dir: Path, adapter_rel: str, data_dir: Path | None, root: Path) -> dict[str, Any]:
    """An old run folder (train-report.json + epochs/) as a finished version: its adapter and tokenizer copied into best/,
    its numbers from train-report.json, trained_fingerprints from its (old-format) train.jsonl"""
    run_dir = run_dir.resolve()
    report = R.read_json(run_dir / "train-report.json", None)
    if not report:
        raise SystemExit(f"no train-report.json in {run_dir}")
    src = (run_dir / adapter_rel).resolve()
    if not (src / "adapter_model.safetensors").exists():
        raise SystemExit(f"no adapter_model.safetensors in {src}")
    root.mkdir(parents=True, exist_ok=True)
    reg = R.load_registry(root)
    for v in reg["versions"]:
        if (R.read_json(root / v["dir"] / "manifest.json", {}) or {}).get("registered_from") == str(run_dir):
            raise SystemExit(f"{run_dir} is already registered as {v['version']} ({root / v['dir']})")
    m = re.search(r"(\d{8}-\d{6})$", run_dir.name)
    stamp = m.group(1) if m else R.now_stamp((run_dir / "train-report.json").stat().st_mtime)
    data_dir = (data_dir or run_dir.parent).resolve()
    data = R.load_dataset(data_dir, need_val=False)
    if len(data["train"]) != report.get("train_examples"):
        print(f"WARNING: {data_dir / 'train.jsonl'} has {len(data['train'])} rows, the run trained on "
              f"{report.get('train_examples')}: the fingerprints may not be the run's")
    m = re.search(r"epoch-(\d+)", adapter_rel)
    chosen = next((e for e in report.get("per_epoch", []) if m and e.get("epoch") == int(m.group(1))), None)
    if chosen is None:
        raise SystemExit(f"{adapter_rel} names no epoch of train-report.json's per_epoch")

    n = R.next_number(reg, [p.name for p in root.iterdir()])
    name, label = R.version_dir_name(n, stamp), R.version_label(n)
    partial = root / f".{name}.partial"
    if partial.exists():
        shutil.rmtree(partial)
    (partial / "best").mkdir(parents=True)
    for f in ADAPTER_FILES:
        if (src / f).exists():
            shutil.copy2(src / f, partial / "best" / f)
    for f in TOKENIZER_FILES:  # the epoch folders hold only the adapter; the run's adapter/ has the tokenizer
        for d in (src, run_dir / "adapter"):
            if (d / f).exists():
                shutil.copy2(d / f, partial / "best" / f)
                break
    man = R.new_manifest(
        version=label, parent=None, created=R.stamp_iso(stamp), mode="fresh", base=report.get("base", BASE),
        dataset={"dir": str(data_dir), "id": None, "format": data["format"],
                 "rows": {"train": len(data["train"]), "val": 0, "test": len(data["test"])}},
        trained_fingerprints={R.row_fingerprint(r) for r in data["train"]}, new_ids=[r.get("id") for r in data["train"]],
        replay_ids=[], pilot=bool(report.get("pilot")),
        hyperparams={"epochs": report.get("epochs"), "lr": report.get("lr"), "scheduler": "cosine", "min_lr_rate": 0.0,
                     "warmup": 0.05, "lora_dropout": 0, "weight_decay": 0.01, "rank": report.get("rank"),
                     "alpha": report.get("rank"), "batch": 1, "grad_accum": 8, "optim": "adamw_8bit",
                     "max_len": (report.get("tokens") or {}).get("max_len"), "speech_boost": 1, "eval": "every epoch",
                     "repetition_penalty": None, "max_new_tokens": 400},
    )
    on_test = "test (the old run had no validation split: eval_loss and the judge were on the test set)"
    man.update(status=R.FINISHED, registered_from=str(run_dir), registered_adapter=adapter_rel, eval_on=on_test)
    man["before"] = {**(report.get("before") or {}), "on": "test"}
    man["evals"] = [{"step": e.get("step"), "epoch": e.get("epoch"), "eval_loss": e.get("eval_loss"), "val_judge": None,
                     "test_judge": e.get("judge"), "train_loss": e.get("train_loss"), "adapter": e.get("adapter")}
                    for e in report.get("per_epoch", [])]
    man["best"] = {"step": chosen.get("step"), "epoch": chosen.get("epoch"), "adapter": str(root / name / "best"),
                   "from": str(src), "val_word_match": None, "eval_loss": chosen.get("eval_loss"),
                   "chosen_by": f"{report.get('best_chosen_by')} on the test set"}
    man["test"] = {**(chosen.get("judge") or {}), "step": chosen.get("step"),
                   "note": "this test set also chose the epoch, so the number is optimistic"}
    man["gguf"] = {**(report.get("gguf") or {}), "note": "exported by the old script: Modelfile without repeat_penalty "
                                                         "and num_predict"}
    man["timings"] = {"train_minutes": report.get("train_minutes")}
    man["tokens"], man["masking"] = report.get("tokens"), report.get("masking")
    man["train_loss"] = report.get("train_loss")
    R.write_json_atomic(partial / "manifest.json", man)
    os.replace(partial, root / name)
    R.upsert_version(reg, R.registry_entry(man, name))
    R.refresh_pointers(reg)
    R.save_registry(root, reg)
    print(f"registered {run_dir.name} ({adapter_rel}) as {label}: {root / name}")
    print(f"registry: latest={reg['latest']}, best={reg['best']}, production={reg['production']}")
    return man


def format_versions(reg: dict[str, Any], root: Path | None = None) -> str:
    """The --list table: each version's numbers, test set, whether best compares it, benchmarks; then the pointers and
    why best is what it is. Pure."""
    choice = R.best_choice(reg)
    ref_key = R.test_set_key(choice["test_set"])
    fmt = lambda x: f"{x:.3f}" if isinstance(x, (int, float)) and not isinstance(x, bool) else "-"  # noqa: E731
    lines = [f"models root: {root}"] if root is not None else []
    lines.append(f"{'version':<8} {'status':<9} {'parent':<7} {'val wm':>7} {'test wm':>8}  {'test set':<20} {'cmp':<4} "
                 f"{'benchmarks':<24} dir")
    for v in reg.get("versions", []):
        if v.get("status") != R.FINISHED or v.get("pilot"):
            cmp = "-"
        elif v["version"] == choice["reference"] and ref_key:
            cmp = "ref"
        elif ref_key and R.test_set_key(v.get("test_set")) == ref_key:
            cmp = "yes"
        else:
            cmp = "no"
        bench = ", ".join(f"{k}={fmt(s)}" for k, s in sorted((v.get("benchmarks") or {}).items())) or "-"
        flags = " (pilot)" if v.get("pilot") else ""
        lines.append(f"{v['version']:<8} {v.get('status') or '-':<9} {v.get('parent') or '-':<7} "
                     f"{fmt(v.get('val_word_match')):>7} {fmt(v.get('test_word_match')):>8}  "
                     f"{R.test_set_label(v.get('test_set')):<20} {cmp:<4} {bench:<24} {v['dir']}{flags}")
    lines.append(f"latest={reg.get('latest')}  best={reg.get('best')}  production={reg.get('production')}")
    lines.append(f"best: {choice['reason']}")
    lines.append("cmp: ref = the newest done, not-pilot version with a known test set; yes = on its test set (compared "
                 "for best); no = another or unknown test set (never compared); - = pilot or not done. Benchmarks only "
                 "break a tie, and only names every compared version has.")
    return "\n".join(lines)


def list_versions(root: Path) -> None:
    print(format_versions(R.load_registry(root), root))


def migrate_command(root: Path, dry_run: bool) -> dict[str, Any]:
    """--migrate-registry: registry.json in the current shape (registry.migrate_registry; any later write does the same).
    --dry-run prints what it would become and writes nothing; otherwise the old file is kept next to it first."""
    path = root / "registry.json"
    raw = R.read_json(path, None)
    if raw is None:
        raise SystemExit(f"no registry at {path}")
    reg = json.loads(json.dumps(raw))  # a copy: raw stays as read, for the comparison
    for key, value in R.empty_registry().items():
        reg.setdefault(key, value)
    changes = R.migrate_registry(reg, root)
    print(f"registry: {path}")
    print("\n".join(f"  {c}" for c in changes) or "  already in the current shape")
    print(format_versions(reg, root))
    if dry_run:
        print("\n--dry-run: it would become (nothing written):")
        print(json.dumps(reg, ensure_ascii=False, indent=1))
        return reg
    if reg != raw:
        backup = root / f"registry.before-migrate-{R.now_stamp()}.json"
        shutil.copy2(path, backup)
        R.save_registry(root, reg)
        print(f"written; the old file is {backup}")
    return reg


# --- CLI --------------------------------------------------------------------------------------------------------------


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="QLoRA on Qwen3-14B for the desk's headlines, with a versioned registry")
    mode = ap.add_argument_group("what to do (default: a fresh run on --data)")
    mode.add_argument("--data", type=Path, help="dataset folder of build-pairs.ts: train/val/test.jsonl + manifest.json")
    mode.add_argument("--continue-from", metavar="REF", help="latest | best | vNNN: train that version's adapter further")
    mode.add_argument("--resume", metavar="VERSION", help="re-run a version that stopped, from its last checkpoint")
    mode.add_argument("--export-from", metavar="VERSION_OR_DIR", help="only the GGUF of a version's best/ (or an adapter folder)")
    mode.add_argument("--promote", metavar="VERSION", help="set registry.json's production pointer (nothing else)")
    mode.add_argument("--list", action="store_true", help="print the registry (test sets, what best compares, benchmarks)")
    mode.add_argument("--record-benchmark", nargs=3, metavar=("VERSION", "NAME", "SCORE"),
                      help="record an external benchmark score on a version, e.g. v003 nov-150s 0.564 (shown in --list; "
                           "for best only a tie-break, and only names every compared version has)")
    mode.add_argument("--migrate-registry", action="store_true",
                      help="write registry.json in the current shape (test_set on every version); with --dry-run only print it")
    mode.add_argument("--dry-run", action="store_true", help="with --migrate-registry: print, write nothing")
    mode.add_argument("--register-existing", type=Path, metavar="RUN_DIR", help="an old run folder as a version")
    mode.add_argument("--adapter", default="epochs/epoch-1", help="with --register-existing: the adapter inside the run")
    mode.add_argument("--register-data", type=Path, default=None,
                      help="with --register-existing: the train.jsonl folder (default: the run folder's parent)")
    ap.add_argument("--models-root", type=Path, default=None, help=f"default: <XVIDEOS_CACHE>/training/models, else {R.DEFAULT_ROOT}")
    hp = ap.add_argument_group("training")
    hp.add_argument("--epochs", type=float, default=None, help=f"at most (early stopping); fresh {FRESH['epochs']}, continue {CONTINUE['epochs']}")
    hp.add_argument("--lr", type=float, default=None, help=f"peak; fresh {FRESH['lr']}, continue {CONTINUE['lr']}")
    hp.add_argument("--min-lr-rate", type=float, default=0.1, help="cosine floor as a share of the peak lr")
    hp.add_argument("--warmup", type=float, default=0.05, help="< 1: share of all steps; >= 1: steps")
    hp.add_argument("--lora-dropout", type=float, default=0.05, help="fresh runs (continue keeps the parent's)")
    hp.add_argument("--weight-decay", type=float, default=0.01)
    hp.add_argument("--rank", type=int, default=16, help="LoRA rank = alpha (fresh runs)")
    hp.add_argument("--max-len", type=int, default=MAX_LEN, help="longest example in tokens; longer ones are left out and counted")
    hp.add_argument("--speech-boost", type=int, default=2, help="train rows with usedSpeech appear this many times (continue: new rows only)")
    hp.add_argument("--replay", type=float, default=0.3, help="continue: old rows replayed = this x new rows (at least min(50, old))")
    hp.add_argument("--seed", type=int, default=7)
    hp.add_argument("--val-judge-n", type=int, default=60, help="val rows the judge answers at each evaluation (seeded, fixed); 0 = all")
    hp.add_argument("--judge-seed", type=int, default=7)
    hp.add_argument("--patience", type=int, default=2, help="evaluations without a val word match gain before stopping (0 = never)")
    hp.add_argument("--min-delta", type=float, default=0.005, help="the val word match gain that counts")
    hp.add_argument("--no-judge-before", action="store_true", help="skip the judge before training (base model or parent)")
    hp.add_argument("--pilot", action="store_true",
                    help=f"the whole flow on {PILOT['train']} train / {PILOT['val']} val / {PILOT['test']} test rows, "
                         f"{PILOT['max_steps']} steps, evaluations at steps 2 and 4, no GGUF; a pilot version, never latest/best")
    hp.add_argument("--no-gguf", action="store_true", help="train only, no GGUF export")
    hp.add_argument("--keep-merge", action="store_true", help="keep unsloth's 16-bit merge (~28 GB) after the GGUF export")
    hp.add_argument("--max-gpu-fraction", type=float, default=0.85, help="cap on this process's share of GPU memory (0 = none)")
    hp.add_argument("--cpu-threads", type=int, default=4)
    return ap


def main() -> None:
    ap = parser()
    args = ap.parse_args()
    # Hindi in the output (masking check, headlines): python -I ignores PYTHONIOENCODING, and a piped or logged run
    # would otherwise write cp1252 and stop at the first Devanagari letter
    for stream in (sys.stdout, sys.stderr):
        with contextlib.suppress(AttributeError, ValueError):
            stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    chosen = [n for n in ("continue_from", "resume", "export_from", "promote", "register_existing", "record_benchmark")
              if getattr(args, n)]
    chosen += [n for n in ("list", "migrate_registry") if getattr(args, n)]
    if len(chosen) > 1:
        ap.error("one of --continue-from / --resume / --export-from / --promote / --list / --register-existing / "
                 f"--record-benchmark / --migrate-registry at a time (got {chosen})")
    if args.dry_run and not args.migrate_registry:
        ap.error("--dry-run goes with --migrate-registry")
    root = (args.models_root or R.models_root()).resolve()

    if args.list:
        list_versions(root)
        return
    if args.migrate_registry:
        migrate_command(root, args.dry_run)
        return
    if args.record_benchmark:
        ref, name, raw = args.record_benchmark
        reg = R.load_registry(root)
        try:
            version = R.record_benchmark(reg, ref, name, float(raw))
        except (LookupError, ValueError) as err:
            raise SystemExit(f"--record-benchmark: {err}") from None
        R.save_registry(root, reg)
        print(f"{version}: benchmark {name} = {float(raw):.3f}  ({root / 'registry.json'})")
        print(format_versions(reg, root))
        return
    if args.promote:
        reg = R.load_registry(root)
        try:
            name = R.promote(reg, args.promote)
        except (LookupError, ValueError) as err:
            raise SystemExit(f"--promote: {err}") from None
        R.save_registry(root, reg)
        print(f"production = {name}  ({root / 'registry.json'})")
        return
    if args.register_existing:
        register_existing(args.register_existing, args.adapter, args.register_data, root)
        return

    priority = low_priority(args.cpu_threads)
    if args.export_from:
        export_only(args.export_from, root, args.cpu_threads, args.max_gpu_fraction, args.keep_merge)
        return
    if args.resume:
        plan = plan_resume(args, root)
    elif args.continue_from:
        if not args.data:
            ap.error("--continue-from needs --data (the dataset whose new rows it learns)")
        plan = plan_continue(args, root)
    else:
        if not args.data:
            ap.error("--data is required (or one of --continue-from, --resume, --export-from, --promote, --list, --register-existing)")
        plan = plan_fresh(args)

    # unsloth first: it patches transformers and trl when imported; then the GPU check, before anything is written
    import unsloth  # noqa: F401

    gpu_ready(args.cpu_threads, args.max_gpu_fraction)
    if plan["manifest"] is None:
        create_version(plan, root)
    else:  # --resume: back to training, from the last checkpoint (evaluations after it are dropped: they come again)
        man = plan["manifest"]
        ckpt = plan["resume_from"]
        done_steps = int(ckpt.name.split("-")[1]) if ckpt else 0
        man["evals"] = [e for e in man.get("evals", []) if e["step"] <= done_steps]
        # An early stop the checkpoint already holds: nothing left to train. One past the checkpoint is stale: cleared,
        # since those evaluations come again.
        action = R.resume_action(man.get("early_stopped"), done_steps)
        if action == "finish":
            plan["finish_only"] = True
        elif man.pop("early_stopped", None):
            print(f"note: the early stop recorded after checkpoint step {done_steps} is cleared; training resumes")
        man.setdefault("resumes", []).append({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "from_checkpoint": str(ckpt) if ckpt else None})
        man["timings"]["train_minutes_before"] = man["timings"].get("train_minutes", 0) or 0
        man["status"] = "training"
        man.pop("error", None)
        plan["resumed"] = True
        save_state(plan, root)
        print(f"resuming {man['version']} from {ckpt or 'the start (no checkpoint yet)'}")
    run(plan, args, priority, root)


if __name__ == "__main__":
    main()
