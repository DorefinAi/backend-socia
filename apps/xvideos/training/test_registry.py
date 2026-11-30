"""Unit tests for registry.py and train_lora.py's planning (no GPU, no model, no torch import):

    python -I training\\test_registry.py -v      (from apps/xvideos; any Python 3.10+)

Everything runs in temporary folders; nothing touches the real models root.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import registry as R  # noqa: E402
import train_lora as T  # noqa: E402  (imports no torch until a model is loaded)


def row(i: int, speech: bool = False, fp: str | None = None, headline: str | None = None) -> dict:
    ans = json.dumps({"headline": headline or f"हेडलाइन {i}", "district_english": ""}, ensure_ascii=False)
    r = {"id": f"r{i}", "usedSpeech": speech, "messages": [{"role": "user", "content": f"prompt {i}"},
                                                           {"role": "assistant", "content": ans}]}
    if fp is not None:
        r["fingerprint"] = fp
    return r


def write_rows(path: Path, rows: list[dict]) -> None:
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")


def make_dataset(folder: Path, train: list[dict], val: list[dict] | None, test: list[dict], ds_id: str | None = "ds-001") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    write_rows(folder / "train.jsonl", train)
    write_rows(folder / "test.jsonl", test)
    if val is not None:
        write_rows(folder / "val.jsonl", val)
    if ds_id is not None:
        splits = {"train": train, "val": val or [], "test": test}  # as build-pairs.ts writes it
        (folder / "manifest.json").write_text(json.dumps({
            "id": ds_id, "counts": {k: len(v) for k, v in splits.items()},
            "rows": {k: [{"id": r["id"], "fingerprint": R.row_fingerprint(r)} for r in v] for k, v in splits.items()},
        }), encoding="utf-8")
    return folder


class TempDir(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()


class TestNamesAndNumbers(unittest.TestCase):
    def test_version_names(self) -> None:
        self.assertEqual(R.version_label(1), "v001")
        self.assertEqual(R.version_label(1234), "v1234")
        self.assertEqual(R.version_dir_name(7, "20261128-181230"), "v007-20261128-181230")
        with self.assertRaises(ValueError):
            R.version_dir_name(1, "2026-11-28")
        self.assertEqual(R.stamp_iso("20261128-181230"), "2026-11-28T18:12:30")
        self.assertRegex(R.now_stamp(), r"^\d{8}-\d{6}$")

    def test_version_number(self) -> None:
        for ref in ("v001", "v1", "V001", "v001-20261128-181230", " v001 "):
            self.assertEqual(R.version_number(ref), 1, ref)
        for ref in ("latest", "001", "v", "x001", "v001-2026"):
            self.assertIsNone(R.version_number(ref), ref)

    def test_next_number(self) -> None:
        self.assertEqual(R.next_number(R.empty_registry(), []), 1)
        reg = {"versions": [{"version": "v001"}, {"version": "v004"}]}
        self.assertEqual(R.next_number(reg, []), 5)
        # A folder the registry does not know (a crash between mkdir and the registry write) keeps its number too
        self.assertEqual(R.next_number(reg, ["v009-20261201-101010", "registry.json", ".v010-x.partial", "v2-bad"]), 10)

    def test_models_root(self) -> None:
        self.assertEqual(R.models_root({}), R.DEFAULT_ROOT)
        self.assertEqual(R.models_root({"XVIDEOS_CACHE": "  "}), R.DEFAULT_ROOT)
        self.assertEqual(R.models_root({"XVIDEOS_CACHE": r"D:\cache"}), Path(r"D:\cache") / "training" / "models")


def tset(name: str | None, ds: str = "d001", rows: int = 131) -> dict | None:
    """A test_set as test_set_identity writes it; name None = unknown (null)"""
    if name is None:
        return None
    return {"sha1": hashlib.sha1(name.encode()).hexdigest(), "dataset_id": ds, "rows": rows}


def entry(n: int, status: str = "done", test: float | None = None, pilot: bool = False, ts: str | None = "T1",
          bench: dict | None = None) -> dict:
    """A registry line; by default every version is on one shared test set "T1" (ts=None: an unknown test set)"""
    return {"version": R.version_label(n), "dir": f"v{n:03d}-20261201-00000{n % 10}", "status": status,
            "pilot": pilot, "test_word_match": test, "test_set": tset(ts), "benchmarks": dict(bench or {})}


class TestRegistryPointers(unittest.TestCase):
    def test_find_version(self) -> None:
        reg = {"versions": [entry(1), entry(2)], "latest": "v002", "best": "v001", "production": None}
        self.assertEqual(R.find_version(reg, "latest")["version"], "v002")
        self.assertEqual(R.find_version(reg, "best")["version"], "v001")
        self.assertEqual(R.find_version(reg, "v2")["version"], "v002")
        self.assertEqual(R.find_version(reg, "v001-20261128-181230")["version"], "v001")
        with self.assertRaises(LookupError) as e:
            R.find_version(reg, "v003")
        self.assertIn("v001, v002", str(e.exception))
        with self.assertRaises(LookupError):
            R.find_version(reg, "production")

    def test_refresh_pointers(self) -> None:
        reg = {"versions": [entry(1, test=0.55), entry(2, test=0.60), entry(3, "failed", 0.9), entry(4, test=0.9, pilot=True),
                            entry(5, "training"), entry(6, test=0.58)], "production": "v001"}
        R.refresh_pointers(reg)
        self.assertEqual(reg["latest"], "v006")  # newest done, not pilot
        self.assertEqual(reg["best"], "v002")  # highest test word match among done, not pilot
        self.assertEqual(reg["production"], "v001")  # never touched
        reg["versions"].append(entry(7, test=0.60))  # a tie: the newer
        R.refresh_pointers(reg)
        self.assertEqual(reg["best"], "v007")
        # No test numbers anywhere: best falls back to the newest done
        reg = {"versions": [entry(1), entry(2)]}
        R.refresh_pointers(reg)
        self.assertEqual((reg["latest"], reg["best"]), ("v002", "v002"))
        # No known test set anywhere: nothing is compared, best = the newest done (the old highest-score rule is gone)
        reg = {"versions": [entry(1, test=0.9, ts=None), entry(2, test=0.1, ts=None)]}
        R.refresh_pointers(reg)
        self.assertEqual((reg["latest"], reg["best"]), ("v002", "v002"))
        reg = {"versions": [entry(1, "failed"), entry(2, pilot=True)]}
        R.refresh_pointers(reg)
        self.assertEqual((reg["latest"], reg["best"]), (None, None))

    def test_upsert_and_entry(self) -> None:
        reg = R.empty_registry()
        man = R.new_manifest(version="v002", parent="v001", created="2026-12-01T10:00:00", mode="continue", base=T.BASE,
                             dataset={"dir": "d", "id": "ds-002"}, trained_fingerprints={"b", "a", "a"}, new_ids=["r1"],
                             replay_ids=[], hyperparams={}, pilot=False)
        self.assertEqual(man["trained_fingerprints"], ["a", "b"])
        self.assertEqual(man["status"], "training")
        R.upsert_version(reg, R.registry_entry(man, "v002-20261201-100000"))
        man.update(status="done", best={"val_word_match": 0.61}, test={"word_match": 0.57})
        R.upsert_version(reg, R.registry_entry(man, "v002-20261201-100000"))
        R.upsert_version(reg, {**entry(1, test=0.5)})
        self.assertEqual([v["version"] for v in reg["versions"]], ["v001", "v002"])  # sorted, no duplicate
        v2 = reg["versions"][1]
        self.assertEqual((v2["status"], v2["parent"], v2["val_word_match"], v2["test_word_match"], v2["dataset_id"]),
                         ("done", "v001", 0.61, 0.57, "ds-002"))

    def test_promote(self) -> None:
        reg = {"versions": [entry(1), entry(2, "failed"), entry(3, pilot=True)], "latest": "v001", "best": "v001",
               "production": None}
        self.assertEqual(R.promote(reg, "v1"), "v001")
        self.assertEqual(reg["production"], "v001")
        for bad in ("v002", "v003"):
            with self.assertRaises(ValueError):
                R.promote(reg, bad)
        with self.assertRaises(LookupError):
            R.promote(reg, "v009")
        self.assertEqual(reg["production"], "v001")


class TestTestSets(unittest.TestCase):
    def test_identity(self) -> None:
        rows = [row(1), row(2), row(3)]
        a = R.test_set_identity(rows, "d001")
        self.assertEqual((a["dataset_id"], a["rows"], len(a["sha1"])), ("d001", 3, 40))
        lines = sorted(f"{r['id']}\t{R.row_fingerprint(r)}" for r in rows)
        self.assertEqual(a["sha1"], hashlib.sha1("\n".join(lines).encode()).hexdigest())
        self.assertEqual(R.test_set_identity(rows[::-1], "d001")["sha1"], a["sha1"])  # order does not matter
        self.assertEqual(R.test_set_identity(rows, "d002")["sha1"], a["sha1"])  # the rows decide, not the folder
        self.assertNotEqual(R.test_set_identity(rows[:2], "d001")["sha1"], a["sha1"])  # a pilot's 2 rows: another set
        relabelled = [row(1), row(2), row(3, headline="नई हेडलाइन")]  # same ids, one label changed
        self.assertNotEqual(R.test_set_identity(relabelled, "d001")["sha1"], a["sha1"])
        self.assertNotEqual(R.test_set_identity(rows + [row(3)], "d001")["sha1"], a["sha1"])  # a repeat weighs twice

    def test_key_and_label(self) -> None:
        ts = R.test_set_identity([row(1)], "d001")
        self.assertEqual(R.test_set_key(ts), ts["sha1"])
        self.assertEqual(R.test_set_label(ts), f"d001:{ts['sha1'][:8]} (1)")
        self.assertEqual(R.test_set_label({**ts, "dataset_id": None}), f"?:{ts['sha1'][:8]} (1)")
        for unknown in (None, {}, {"sha1": ""}, {"sha1": None}, "abc", 5):
            self.assertIsNone(R.test_set_key(unknown))
            self.assertEqual(R.test_set_label(unknown), "unknown")


class TestBestChoice(unittest.TestCase):
    def test_the_live_registry_shape(self) -> None:
        # v001: old run, old 139-row test set (unknown); v002: pilot; v003: d001's 131-row test set
        reg = {"versions": [entry(1, test=0.556, ts=None), entry(2, test=0.315, pilot=True, ts="pilot4"),
                            entry(3, test=0.529, ts="d001")]}
        c = R.best_choice(reg)
        self.assertEqual((c["version"], c["reference"], c["compared"]), ("v003", "v003", ["v003"]))
        self.assertEqual(c["excluded"], [("v001", "unknown test set")])
        self.assertIn("highest test word match (0.529)", c["reason"])
        self.assertIn("not compared: v001 (unknown test set)", c["reason"])
        R.refresh_pointers(reg)
        self.assertEqual((reg["latest"], reg["best"]), ("v003", "v003"))

    def test_only_the_newest_test_set_is_compared(self) -> None:
        reg = {"versions": [entry(1, test=0.70, ts="A"), entry(2, test=0.50, ts="B"), entry(3, test=0.55, ts="B"),
                            entry(4, test=0.52, ts="B")]}
        c = R.best_choice(reg)
        self.assertEqual((c["version"], c["reference"], c["compared"]), ("v003", "v004", ["v002", "v003", "v004"]))
        self.assertEqual(c["excluded"][0][0], "v001")
        self.assertIn("another test set", c["excluded"][0][1])
        # A newer version back on test set A makes A the reference: B's versions are not compared with it
        reg["versions"].append(entry(5, test=0.60, ts="A"))
        self.assertEqual(R.best_choice(reg)["version"], "v001")
        reg["versions"].append(entry(6, test=0.40, ts="C"))  # a new set: one version, it is best whatever its score
        self.assertEqual(R.best_choice(reg)["version"], "v006")

    def test_reference_skips_newer_unknown_and_unfinished_versions(self) -> None:
        # An old run registered later (higher number, unknown test set), a failed and a pilot run: never the reference
        reg = {"versions": [entry(1, test=0.50, ts="A"), entry(2, test=0.55, ts="A"), entry(3, test=0.99, ts=None),
                            entry(4, "failed", 0.99, ts="Z"), entry(5, test=0.99, pilot=True, ts="Z")]}
        c = R.best_choice(reg)
        self.assertEqual((c["version"], c["reference"]), ("v002", "v002"))
        self.assertEqual(c["excluded"], [("v003", "unknown test set")])  # failed and pilot runs are not even listed

    def test_no_test_number_on_the_reference_set(self) -> None:
        # The reference's test judge failed: versions with a number on that set still compete ...
        reg = {"versions": [entry(1, test=0.5, ts="A"), entry(2, test=None, ts="A")]}
        c = R.best_choice(reg)
        self.assertEqual(c["version"], "v001")
        self.assertIn(("v002", "no test word match"), c["excluded"])
        # ... and with none at all, the newest on the set
        reg = {"versions": [entry(1, test=None, ts="A"), entry(2, test=None, ts="A")]}
        self.assertEqual(R.best_choice(reg)["version"], "v002")
        self.assertIn("no version on that test set has a test word match", R.best_choice(reg)["reason"])

    def test_nothing_done(self) -> None:
        c = R.best_choice({"versions": [entry(1, "training"), entry(2, pilot=True)]})
        self.assertIsNone(c["version"])
        self.assertIsNone(R.best_choice({"versions": []})["version"])

    def test_ties_and_benchmarks(self) -> None:
        # A tie (to 3 places) without benchmarks: the newer wins
        reg = {"versions": [entry(1, test=0.5301), entry(2, test=0.5299)]}
        self.assertEqual(R.best_choice(reg)["version"], "v002")
        self.assertIn("the newest of a tie", R.best_choice(reg)["reason"])
        # A benchmark every compared version has breaks the tie
        reg = {"versions": [entry(1, test=0.53, bench={"nov-150s": 0.60}), entry(2, test=0.53, bench={"nov-150s": 0.55})]}
        c = R.best_choice(reg)
        self.assertEqual((c["version"], c["benchmarks"]), ("v001", ["nov-150s"]))
        self.assertIn("tie broken by the benchmarks", c["reason"])
        # A name one compared version lacks is never used
        reg["versions"].append(entry(3, test=0.53))
        c = R.best_choice(reg)
        self.assertEqual((c["version"], c["benchmarks"]), ("v003", []))
        # A benchmark never outranks a higher test word match
        reg = {"versions": [entry(1, test=0.52, bench={"b": 0.99}), entry(2, test=0.53, bench={"b": 0.10})]}
        self.assertEqual(R.best_choice(reg)["version"], "v002")
        # Versions on another test set do not count for "every compared version has it"
        reg = {"versions": [entry(1, test=0.9, ts="A"), entry(2, test=0.5, bench={"b": 0.6}),
                            entry(3, test=0.5, bench={"b": 0.4})]}
        self.assertEqual((R.best_choice(reg)["version"], R.best_choice(reg)["benchmarks"]), ("v002", ["b"]))
        # Several shared names: compared in name order
        reg = {"versions": [entry(1, test=0.5, bench={"a": 0.5, "b": 0.9}), entry(2, test=0.5, bench={"a": 0.6, "b": 0.1})]}
        self.assertEqual(R.best_choice(reg)["version"], "v002")

    def test_record_benchmark(self) -> None:
        reg = {"versions": [entry(1, test=0.5), entry(2, pilot=True)], "latest": None, "best": None, "production": None}
        self.assertEqual(R.record_benchmark(reg, "v1", "nov-150s", 0.564), "v001")
        self.assertEqual(reg["versions"][0]["benchmarks"], {"nov-150s": 0.564})
        self.assertEqual(R.record_benchmark(reg, "v002", "nov-150s", 0.4), "v002")  # a pilot may carry one too
        self.assertEqual(R.record_benchmark(reg, "v001", "nov-150s", 1), "v001")  # recorded again: replaced
        self.assertEqual(reg["versions"][0]["benchmarks"], {"nov-150s": 1.0})
        self.assertEqual(reg["best"], "v001")  # pointers recomputed
        del reg["versions"][0]["benchmarks"]  # an entry from before benchmarks
        R.record_benchmark(reg, "v001", "dec.v2_x", 0.0)
        self.assertEqual(reg["versions"][0]["benchmarks"], {"dec.v2_x": 0.0})
        for name, score in (("", 0.5), ("-x", 0.5), ("has space", 0.5), ("x" * 65, 0.5), ("ok", 1.01), ("ok", -0.1),
                            ("ok", float("nan")), ("ok", True)):
            with self.subTest(name=name, score=score), self.assertRaises(ValueError):
                R.record_benchmark(reg, "v001", name, score)
        with self.assertRaises(LookupError):
            R.record_benchmark(reg, "v009", "ok", 0.5)


def live_like(base: Path) -> Path:
    """A models root shaped like the live one on 29 Nov, registry.json in the shape before test sets: v001 registered from
    an old run (old 139-row test set), v002 a pilot judged on d001's first 4 test rows, v003 judged on all of d001's"""
    root = base / "models"
    test = [row(500 + i) for i in range(6)]
    ds = make_dataset(base / "datasets" / "d001-20261129-014541", [row(i) for i in range(20)], [row(400)], test, "d001")
    old_ds = make_dataset(base / "old", [row(i) for i in range(20)], None, [row(600 + i) for i in range(3)], ds_id=None)
    specs = [("v001", "v001-20261128-181230", False, 0.556, None, old_ds, None),
             ("v002", "v002-20261129-014631", True, 0.315, "d001", ds, test[:4]),
             ("v003", "v003-20261129-015126", False, 0.529, "d001", ds, test)]
    reg = R.empty_registry()
    for version, dirname, pilot, wm, ds_id, folder, judged in specs:
        vdir = root / dirname
        (vdir / "best").mkdir(parents=True)
        (vdir / "best" / "adapter_model.safetensors").write_bytes(b"x")
        (vdir / "best" / "adapter_config.json").write_text(json.dumps({"r": 16, "lora_alpha": 16, "lora_dropout": 0}))
        man = R.new_manifest(version=version, parent=None, created="2026-11-29T01:51:26", mode="fresh", base=T.BASE,
                             dataset={"dir": str(folder), "id": ds_id, "format": "split" if ds_id else "old"},
                             trained_fingerprints={R.row_fingerprint(row(i)) for i in range(10)}, new_ids=[],
                             replay_ids=[], hyperparams={"max_len": 4096}, pilot=pilot)
        del man["test_set"]  # written before the field existed
        man.update(status="done", best={"val_word_match": None if version == "v001" else 0.5},
                   test={"word_match": wm, "videos": len(judged) if judged else 139})
        if version == "v001":
            man["registered_from"] = str(base / "run-20261128-181230")
        R.write_json_atomic(vdir / "manifest.json", man)
        if judged:
            (vdir / "judge").mkdir()
            R.write_json_atomic(vdir / "judge" / "test.json", {"label": "test", "videos": [{"id": r["id"]} for r in judged]})
        line = R.registry_entry(man, dirname)
        line.pop("test_set", None)
        reg["versions"].append(line)
    reg.update(latest="v003", best="v001", production=None)  # what the old rule wrote
    (root / "registry.json").write_text(json.dumps(reg, indent=1), encoding="utf-8")
    return root


class TestMigration(TempDir):
    def test_backfill_and_migrate_the_live_shape(self) -> None:
        root = live_like(self.tmp)
        before = (root / "registry.json").read_bytes()
        reg = R.load_registry(root)
        self.assertEqual((root / "registry.json").read_bytes(), before)  # reading never writes
        v1, v2, v3 = reg["versions"]
        test = R.load_jsonl(self.tmp / "datasets" / "d001-20261129-014541" / "test.jsonl")
        self.assertIsNone(v1["test_set"])
        self.assertIn("registered from an old run", v1["test_set_note"])
        self.assertEqual(v3["test_set"], R.test_set_identity(test, "d001"))
        self.assertEqual(v2["test_set"], R.test_set_identity(test[:4], "d001"))  # the pilot's 4 rows: another set
        self.assertNotIn("test_set_note", v3)
        self.assertEqual([v["benchmarks"] for v in reg["versions"]], [{}, {}, {}])
        self.assertEqual((reg["latest"], reg["best"], reg["production"]), ("v003", "v003", None))
        # The changes it reports, and a second pass changes nothing
        raw = json.loads(before)
        changes = R.migrate_registry(raw, root)
        self.assertEqual(len(changes), 4)
        self.assertIn("pointers: latest v003 -> v003, best v001 -> v003", changes[-1])
        self.assertEqual(R.migrate_registry(raw, root), [])

    def test_a_known_null_is_kept_and_no_root_means_unknown(self) -> None:
        reg = {"versions": [{**entry(1, test=0.5), "test_set": None}], "latest": None, "best": None}
        R.migrate_registry(reg, self.tmp)  # the key is there (null): not recomputed
        self.assertIsNone(reg["versions"][0]["test_set"])
        self.assertNotIn("test_set_note", reg["versions"][0])
        reg = {"versions": [{k: v for k, v in entry(1, test=0.5).items() if k != "test_set"}]}
        R.migrate_registry(reg, None)
        self.assertEqual((reg["versions"][0]["test_set"], reg["best"]), (None, "v001"))

    def test_backfill_refuses_what_it_cannot_tell(self) -> None:
        root = live_like(self.tmp)
        reg = json.loads((root / "registry.json").read_text(encoding="utf-8"))
        v3 = reg["versions"][2]
        vdir = root / v3["dir"]
        ds = self.tmp / "datasets" / "d001-20261129-014541"
        self.assertIsNotNone(R.backfill_test_set(root, v3)[0])
        self.assertEqual(R.backfill_test_set(None, v3), (None, "no version folder"))
        self.assertIn("no manifest.json", R.backfill_test_set(root, {**v3, "dir": "v009-x"})[1])
        # No judge/test.json: all rows only when the test judge counted as many as test.jsonl holds
        (vdir / "judge" / "test.json").unlink()
        ts, why = R.backfill_test_set(root, v3)
        self.assertIsNotNone(ts)
        self.assertIn("all test.jsonl rows", why)
        man = R.read_json(vdir / "manifest.json")
        man["test"]["videos"] = 5
        R.write_json_atomic(vdir / "manifest.json", man)
        self.assertIn("counted 5 of 6", R.backfill_test_set(root, v3)[1])
        # judge/test.json naming a row test.jsonl no longer has
        man["test"]["videos"] = 1
        R.write_json_atomic(vdir / "manifest.json", man)
        R.write_json_atomic(vdir / "judge" / "test.json", {"videos": [{"id": "gone"}]})
        self.assertIn("not in", R.backfill_test_set(root, v3)[1])
        R.write_json_atomic(vdir / "judge" / "test.json", {"videos": [{"id": "r500"}, {"id": "r501"}]})
        self.assertIn("has 2 rows, the test judge counted 1", R.backfill_test_set(root, v3)[1])
        # The dataset folder rebuilt as another dataset
        dman = R.read_json(ds / "manifest.json")
        R.write_json_atomic(ds / "manifest.json", {**dman, "id": "d002"})
        self.assertIn("no longer dataset d001", R.backfill_test_set(root, v3)[1])
        # No test numbers, a broken manifest: unknown, never an exception
        man["test"] = {"error": "OOM"}
        R.write_json_atomic(vdir / "manifest.json", man)
        self.assertEqual(R.backfill_test_set(root, v3), (None, "no test judge numbers"))
        (vdir / "manifest.json").write_text("{not json", encoding="utf-8")
        self.assertIn("could not read it", R.backfill_test_set(root, v3)[1])

    def test_registry_entry_keeps_benchmarks_and_a_migrated_test_set(self) -> None:
        reg = {"versions": [entry(3, test=0.5, ts="d001", bench={"nov-150s": 0.564})]}
        reg["versions"][0]["test_set_note"] = "stale"
        man = R.new_manifest(version="v003", parent=None, created="x", mode="fresh", base=T.BASE, dataset={"id": "d001"},
                             trained_fingerprints=[], new_ids=[], replay_ids=[], hyperparams={}, pilot=False)
        self.assertIsNone(man["test_set"])
        old_man = {k: v for k, v in man.items() if k != "test_set"}  # a manifest from before the field (a resumed run)
        R.upsert_version(reg, R.registry_entry({**old_man, "status": "done", "test": {"word_match": 0.53}}, "dir"))
        v = reg["versions"][0]
        self.assertEqual((v["test_set"], v["benchmarks"], v["test_word_match"]), (tset("d001"), {"nov-150s": 0.564}, 0.53))
        self.assertNotIn("test_set_note", v)  # dropped once the test set is known
        R.upsert_version(reg, R.registry_entry({**man, "test_set": tset("d002")}, "dir"))
        self.assertEqual((reg["versions"][0]["test_set"], reg["versions"][0]["benchmarks"]), (tset("d002"), {"nov-150s": 0.564}))


class TestRegistryCommands(TempDir):
    def test_format_versions(self) -> None:
        root = live_like(self.tmp)
        reg = R.load_registry(root)
        R.record_benchmark(reg, "v003", "nov-150s", 0.564)
        text = T.format_versions(reg, root)
        lines = {l.split()[0]: l for l in text.splitlines() if l.startswith("v00")}
        v3_label = R.test_set_label(reg["versions"][2]["test_set"])
        self.assertIn(v3_label, lines["v003"])
        self.assertRegex(lines["v003"], r"\sref\s+nov-150s=0\.564\s")
        self.assertRegex(lines["v001"], r"\sunknown\s+no\s")
        self.assertRegex(lines["v002"], r"\s-\s+-\s+v002-20261129-014631 \(pilot\)$")
        self.assertIn("latest=v003  best=v003  production=None", text)
        self.assertIn("best: highest test word match (0.529)", text)
        self.assertIn("v001 (unknown test set)", text)
        # A second version on v003's test set is "yes"
        reg["versions"].append({**entry(4, test=0.5), "test_set": reg["versions"][2]["test_set"]})
        R.refresh_pointers(reg)
        text = T.format_versions(reg)
        self.assertRegex([l for l in text.splitlines() if l.startswith("v004")][0], r"\sref\s")
        self.assertRegex([l for l in text.splitlines() if l.startswith("v003")][0], r"\syes\s")

    def test_migrate_dry_run_writes_nothing(self) -> None:
        import contextlib
        import io

        root = live_like(self.tmp)
        before = sorted((p.name, p.stat().st_mtime_ns) for p in root.iterdir())
        raw = (root / "registry.json").read_bytes()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            reg = T.migrate_command(root, dry_run=True)
        self.assertEqual((root / "registry.json").read_bytes(), raw)
        self.assertEqual(sorted((p.name, p.stat().st_mtime_ns) for p in root.iterdir()), before)
        self.assertEqual(reg["best"], "v003")
        self.assertIn("nothing written", out.getvalue())
        self.assertIn('"best": "v003"', out.getvalue())
        # Without --dry-run: written, the old file kept next to it; a second run has nothing to do
        with contextlib.redirect_stdout(io.StringIO()):
            T.migrate_command(root, dry_run=False)
        self.assertEqual(R.read_json(root / "registry.json")["best"], "v003")
        backups = [p for p in root.iterdir() if p.name.startswith("registry.before-migrate-")]
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), raw)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            T.migrate_command(root, dry_run=False)
        self.assertIn("already in the current shape", out.getvalue())
        self.assertEqual(len([p for p in root.iterdir() if p.name.startswith("registry.before-migrate-")]), 1)
        self.assertEqual(R.next_number(R.load_registry(root), [p.name for p in root.iterdir()]), 4)
        with self.assertRaises(SystemExit):
            T.migrate_command(self.tmp / "empty", dry_run=True)

    def main(self, *argv: str) -> str:
        import contextlib
        import io
        from unittest import mock

        out = io.StringIO()
        with mock.patch.object(sys, "argv", ["train_lora.py", *argv]), contextlib.redirect_stdout(out):
            T.main()
        return out.getvalue()

    def test_cli_record_benchmark_and_list(self) -> None:
        root = live_like(self.tmp)
        text = self.main("--record-benchmark", "v003", "nov-150s", "0.564", "--models-root", str(root))
        self.assertIn("v003: benchmark nov-150s = 0.564", text)
        saved = R.read_json(root / "registry.json")
        self.assertEqual(saved["versions"][2]["benchmarks"], {"nov-150s": 0.564})
        self.assertEqual(saved["best"], "v003")  # the save wrote the migrated shape too
        self.assertIn("test_set", saved["versions"][0])
        self.assertIn("nov-150s=0.564", self.main("--list", "--models-root", str(root)))
        for bad in (["v009", "x", "0.5"], ["v003", "x", "1.5"], ["v003", "x", "abc"]):
            with self.subTest(bad=bad), self.assertRaises(SystemExit) as e:
                self.main("--record-benchmark", *bad, "--models-root", str(root))
            self.assertIn("--record-benchmark", str(e.exception))

    def test_cli_flag_rules(self) -> None:
        from unittest import mock

        for argv in (["--dry-run"], ["--list", "--migrate-registry"], ["--record-benchmark", "v1", "x", "0.5", "--list"]):
            with self.subTest(argv=argv), mock.patch("sys.stderr"), self.assertRaises(SystemExit) as e:
                self.main(*argv, "--models-root", str(self.tmp))
            self.assertEqual(e.exception.code, 2)  # argparse's usage error


class TestAtomicFiles(TempDir):
    def test_write_and_read(self) -> None:
        path = self.tmp / "sub" / "registry.json"
        R.write_json_atomic(path, {"हेडलाइन": "ठीक", "n": 1})
        self.assertEqual(R.read_json(path), {"हेडलाइन": "ठीक", "n": 1})
        R.write_json_atomic(path, {"n": 2})
        self.assertEqual(R.read_json(path), {"n": 2})
        self.assertEqual(sorted(p.name for p in path.parent.iterdir()), ["registry.json"])  # no temp file left
        self.assertIsNone(R.read_json(self.tmp / "missing.json"))
        self.assertEqual(R.read_json(self.tmp / "missing.json", {}), {})

    def test_a_failed_write_keeps_the_old_file(self) -> None:
        path = self.tmp / "manifest.json"
        R.write_json_atomic(path, {"status": "training"})
        loop: dict = {}
        loop["self"] = loop  # json.dump raises ValueError (circular reference) half-way
        with self.assertRaises(ValueError):
            R.write_json_atomic(path, {"status": "done", "x": loop})
        self.assertEqual(R.read_json(path), {"status": "training"})
        self.assertEqual([p.name for p in self.tmp.iterdir()], ["manifest.json"])

    def test_replace_retries_a_locked_target(self) -> None:
        calls, waits = [], []

        def locked_twice(src, dst):  # noqa: ANN001
            calls.append((src, dst))
            if len(calls) <= 2:
                raise PermissionError(13, "The process cannot access the file")

        R.replace_with_retry("a", "b", sleep=waits.append, replace=locked_twice)
        self.assertEqual((len(calls), waits), (3, [0.2, 0.2]))

        def always_locked(src, dst):  # noqa: ANN001
            raise PermissionError(13, "locked")

        waits.clear()
        with self.assertRaises(PermissionError):
            R.replace_with_retry("a", "b", sleep=waits.append, replace=always_locked)
        self.assertEqual(len(waits), R.REPLACE_TRIES - 1)

        def missing(src, dst):  # noqa: ANN001
            raise FileNotFoundError(src)

        waits.clear()
        with self.assertRaises(FileNotFoundError):  # only PermissionError is retried
            R.replace_with_retry("a", "b", sleep=waits.append, replace=missing)
        self.assertEqual(waits, [])

    @unittest.skipUnless(os.name == "nt", "Windows file locking")
    def test_write_while_a_reader_holds_the_file(self) -> None:
        import threading

        path = self.tmp / "registry.json"
        R.write_json_atomic(path, {"n": 1})
        reader = open(path, encoding="utf-8")  # an open handle makes os.replace fail with PermissionError on Windows
        threading.Timer(0.5, reader.close).start()
        R.write_json_atomic(path, {"n": 2})  # retried until the reader lets go
        self.assertEqual(R.read_json(path), {"n": 2})

    def test_registry_round_trip(self) -> None:
        self.assertEqual(R.load_registry(self.tmp), R.empty_registry())
        reg = R.load_registry(self.tmp)
        R.upsert_version(reg, entry(1, test=0.5))
        R.refresh_pointers(reg)
        R.save_registry(self.tmp, reg)
        again = R.load_registry(self.tmp)
        self.assertEqual((again["latest"], again["best"], again["production"]), ("v001", "v001", None))

    def test_latest_checkpoint(self) -> None:
        ck = self.tmp / "checkpoints"
        self.assertIsNone(R.latest_checkpoint(ck))
        for n in (68, 136, 1000, 204):
            (ck / f"checkpoint-{n}").mkdir(parents=True)
        (ck / "checkpoint-x").mkdir()
        (ck / "checkpoint-9999").write_text("a file, not a checkpoint")
        self.assertEqual(R.latest_checkpoint(ck).name, "checkpoint-1000")


class TestDatasets(TempDir):
    def test_fingerprint(self) -> None:
        r = row(1)
        want = hashlib.sha1((r["messages"][0]["content"] + "\n" + r["messages"][1]["content"]).encode("utf-8")).hexdigest()
        self.assertEqual(R.row_fingerprint(r), want)
        self.assertEqual(R.fingerprint("a", "b"), hashlib.sha1(b"a\nb").hexdigest())
        self.assertEqual(R.row_fingerprint(row(1, fp="given")), "given")  # the builder's field wins

    def test_new_format(self) -> None:
        d = make_dataset(self.tmp / "ds", [row(1), row(2)], [row(3)], [row(4)])
        data = R.load_dataset(d)
        self.assertEqual((data["id"], data["format"], len(data["train"]), len(data["val"]), len(data["test"])),
                         ("ds-001", "split", 2, 1, 1))
        self.assertIsNone(R.dataset_count_mismatch(data))
        data["manifest"]["counts"]["train"] = 5
        self.assertEqual(R.dataset_count_mismatch(data), "train: manifest.counts 5, file 2")
        data["manifest"]["counts"]["train"] = 2
        data["manifest"]["rows"]["val"] = []  # rows lists every row as {id, fingerprint}
        self.assertEqual(R.dataset_count_mismatch(data), "val: manifest.rows 0, file 1")

    def test_missing_val_is_a_clear_error(self) -> None:
        d = make_dataset(self.tmp / "ds", [row(1)], None, [row(2)])
        with self.assertRaises(SystemExit) as e:
            R.load_dataset(d)
        self.assertIn("val.jsonl", str(e.exception))
        empty = make_dataset(self.tmp / "ds2", [row(1)], [], [row(2)])
        with self.assertRaises(SystemExit) as e:
            R.load_dataset(empty)
        self.assertIn("empty", str(e.exception))

    def test_old_format(self) -> None:
        d = make_dataset(self.tmp / "old", [row(1), row(2)], None, [row(3)], ds_id=None)
        with self.assertRaises(SystemExit) as e:
            R.load_dataset(d)  # training refuses it
        self.assertIn("manifest.json", str(e.exception))
        data = R.load_dataset(d, need_val=False)  # --register-existing reads it
        self.assertEqual((data["format"], data["id"], len(data["train"]), len(data["val"]), len(data["test"])),
                         ("old", None, 2, 0, 1))
        with self.assertRaises(SystemExit):
            R.load_dataset(self.tmp / "nowhere", need_val=False)

    def test_rows_by_ids(self) -> None:
        rows = [row(1), row(2), row(3)]
        self.assertEqual([r["id"] for r in R.rows_by_ids(rows, ["r3", "r1"])], ["r3", "r1"])
        with self.assertRaises(SystemExit):
            R.rows_by_ids(rows, ["r1", "r9"])


class TestRowChoice(unittest.TestCase):
    def test_replay_count(self) -> None:
        self.assertEqual(R.replay_count(new=1000, old=5000, ratio=0.3), 300)
        self.assertEqual(R.replay_count(new=10, old=5000, ratio=0.3), 50)  # at least 50 ...
        self.assertEqual(R.replay_count(new=10, old=20, ratio=0.3), 20)  # ... or all the old ones
        self.assertEqual(R.replay_count(new=500, old=100, ratio=0.3), 100)  # never more than there are
        self.assertEqual(R.replay_count(new=5, old=0, ratio=0.3), 0)
        self.assertEqual(R.replay_count(new=175, old=1000, ratio=0.3), 53)  # 52.5 rounds up

    def test_select_continue_rows(self) -> None:
        train = [row(i) for i in range(300)]
        learned = {R.row_fingerprint(r) for r in train[:200]}
        new, replay = R.select_continue_rows(train, learned, 0.3, seed=7)
        self.assertEqual([r["id"] for r in new], [f"r{i}" for i in range(200, 300)])
        self.assertEqual(len(replay), 50)  # max(30, min(50, 200))
        self.assertTrue(all(R.row_fingerprint(r) in learned for r in replay))
        ids = [int(r["id"][1:]) for r in replay]
        self.assertEqual(ids, sorted(ids))  # file order
        self.assertEqual(replay, R.select_continue_rows(train, learned, 0.3, seed=7)[1])  # seeded: the same
        self.assertNotEqual(replay, R.select_continue_rows(train, learned, 0.3, seed=8)[1])
        # A changed answer is a new row (its fingerprint changed)
        changed = train[:200] + [row(0, headline="नई हेडलाइन")]
        self.assertEqual([r["id"] for r in R.select_continue_rows(changed, learned, 0.3, 7)[0]], ["r0"])

    def test_skip_rows_the_parent_could_not_learn(self) -> None:
        train = [row(i) for i in range(10)]
        learned = {R.row_fingerprint(r) for r in train[:5]}
        skip = {R.row_fingerprint(train[7])}
        new, _ = R.select_continue_rows(train, learned, 0.3, 7, skip=skip)
        self.assertEqual([r["id"] for r in new], ["r5", "r6", "r8", "r9"])
        # Only unlearnable rows left: nothing new
        self.assertEqual(R.select_continue_rows(train[:5] + [train[7]], learned, 0.3, 7, skip=skip), ([], []))

    def test_unlearnable(self) -> None:
        parent = {"hyperparams": {"max_len": 4096}, "dropped_too_long": [{"id": "a", "fingerprint": "long"}],
                  "dropped_by_masking": [{"id": "b", "fingerprint": "masked"}]}
        self.assertEqual(R.unlearnable(parent, 4096), {"long", "masked"})
        self.assertEqual(R.unlearnable(parent, 8192), {"masked"})  # a longer max_len may learn the long rows now
        self.assertEqual(R.unlearnable({}, 4096), set())

    def test_id_fingerprints(self) -> None:
        rows = [row(1, True), row(2), row(1, True)]  # a speech copy
        self.assertEqual(R.id_fingerprints(rows), [{"id": "r1", "fingerprint": R.row_fingerprint(rows[0])},
                                                   {"id": "r2", "fingerprint": R.row_fingerprint(rows[1])}])

    def test_removed_positions(self) -> None:
        a, b, c = [1, 2], [3, 4], [5]
        self.assertEqual(R.removed_positions([a, b, c], [a, c]), [1])
        self.assertEqual(R.removed_positions([a, b, c], [a, b, c]), [])
        self.assertEqual(R.removed_positions([a, b, c], []), [0, 1, 2])
        # Speech copies are equal rows: a dropped row's copy is dropped too, and the positions still line up
        self.assertEqual(R.removed_positions([a, b, a, c, b], [a, a, c]), [1, 4])
        with self.assertRaises(ValueError):
            R.removed_positions([a, b], [c])  # not a filtered copy

    def test_no_new_rows(self) -> None:
        train = [row(i) for i in range(10)]
        self.assertEqual(R.select_continue_rows(train, {R.row_fingerprint(r) for r in train}, 0.3, 7), ([], []))

    def test_boost_speech(self) -> None:
        rows = [row(1, speech=True), row(2), row(3, speech=True)]
        self.assertEqual([r["id"] for r in R.boost_speech(rows, 2)], ["r1", "r2", "r3", "r1", "r3"])
        self.assertEqual([r["id"] for r in R.boost_speech(rows, 3)], ["r1", "r2", "r3", "r1", "r3", "r1", "r3"])
        self.assertEqual(R.boost_speech(rows, 1), rows)
        self.assertEqual(R.boost_speech(rows, 0), rows)
        self.assertEqual(len(R.boost_speech([{"id": "old"}], 2)), 1)  # old rows have no usedSpeech

    def test_steps(self) -> None:
        self.assertEqual(R.steps_per_epoch(1081), 136)  # the 28 Nov run: 136 steps an epoch
        self.assertEqual(R.half_epoch_steps(1081), 68)
        self.assertEqual(R.half_epoch_steps(1080), 68)  # 135 steps: ceil(67.5)
        self.assertEqual(R.half_epoch_steps(3), 1)


def ev(step: int, wm: float | None, loss: float | None = 1.0) -> dict:
    return {"step": step, "epoch": step / 100, "eval_loss": loss, "val_judge": None if wm is None else {"word_match": wm}}


class TestEvaluations(unittest.TestCase):
    def test_early_stop(self) -> None:
        def stop(evals, **kw):  # all after a full pass over the rows: earlier ones never count (FullPass below)
            return R.should_stop_early([{**e, "epoch": 1.0 + e["step"]} for e in evals], **kw)

        self.assertFalse(stop([]))
        self.assertFalse(stop([ev(1, 0.50)]))
        self.assertFalse(stop([ev(1, 0.50), ev(2, 0.52), ev(3, 0.53)]))  # still rising
        self.assertFalse(stop([ev(1, 0.50), ev(2, 0.49)]))  # one strike
        self.assertTrue(stop([ev(1, 0.50), ev(2, 0.49), ev(3, 0.505)]))  # +0.005 is not > 0.005: two strikes
        self.assertFalse(stop([ev(1, 0.50), ev(2, 0.49), ev(3, 0.506)]))  # a real gain resets
        self.assertTrue(stop([ev(1, 0.55), ev(2, 0.54), ev(3, 0.53)]))  # the 28 Nov shape
        # A failed judge is neither a gain nor a strike
        self.assertFalse(stop([ev(1, 0.50), ev(2, None), ev(3, 0.49)]))
        self.assertTrue(stop([ev(1, 0.50), ev(2, None), ev(3, 0.49), ev(4, None), ev(5, 0.48)]))
        self.assertFalse(stop([ev(1, 0.5), ev(2, 0.4), ev(3, 0.4)], patience=0))
        self.assertTrue(stop([ev(1, 0.5), ev(2, 0.4)], patience=1))

    def test_resume_action(self) -> None:
        self.assertEqual(R.resume_action(None, 136), "train")
        self.assertEqual(R.resume_action({"step": 204}, 204), "finish")  # stopped at the checkpoint's step
        self.assertEqual(R.resume_action({"step": 136}, 204), "finish")
        self.assertEqual(R.resume_action({"step": 272}, 204), "train")  # past the checkpoint: stale
        self.assertEqual(R.resume_action({"step": 68}, 0), "train")  # no checkpoint at all
        self.assertEqual(R.resume_action({"reason": "x"}, 204), "train")

    def test_pick_best(self) -> None:
        pick = R.pick_best_eval
        self.assertEqual(pick([ev(68, 0.50), ev(136, 0.556), ev(204, 0.537), ev(272, 0.531)])["step"], 136)
        # A tie to 3 places: the lower eval_loss, then the earlier step
        self.assertEqual(pick([ev(1, 0.5001, 1.2), ev(2, 0.5004, 0.9), ev(3, 0.4999, 1.0)])["step"], 2)
        self.assertEqual(pick([ev(1, 0.5, 1.0), ev(2, 0.5, 1.0)])["step"], 1)
        self.assertEqual(pick([ev(1, 0.5, None), ev(2, 0.5, 2.0)])["step"], 2)  # no eval_loss counts as worst
        # Only judged evaluations count when there are any
        self.assertEqual(pick([ev(1, None, 0.1), ev(2, 0.2, 9.0)])["step"], 2)
        # None judged: the lowest eval_loss
        self.assertEqual(pick([ev(1, None, 0.31), ev(2, None, 0.30), ev(3, None, 0.36)])["step"], 2)
        self.assertIsNone(pick([ev(1, None, None)]))
        self.assertIsNone(pick([]))


class TestPlans(TempDir):
    """train_lora.py's planning on temporary folders: what a run would train on, without a model"""

    def args(self, *extra: str):
        return T.parser().parse_args(["--models-root", str(self.tmp / "models"), *extra])

    def parent_version(self, learned: list[dict], status: str = "done") -> None:
        root = self.tmp / "models"
        vdir = root / "v001-20261128-181230"
        (vdir / "best").mkdir(parents=True)
        (vdir / "best" / "adapter_model.safetensors").write_bytes(b"x")
        (vdir / "best" / "adapter_config.json").write_text(json.dumps({"r": 16, "lora_alpha": 16, "lora_dropout": 0}))
        man = R.new_manifest(version="v001", parent=None, created="2026-11-28T18:12:30", mode="fresh", base=T.BASE,
                             dataset={"dir": "old", "id": None}, trained_fingerprints={R.row_fingerprint(r) for r in learned},
                             new_ids=[], replay_ids=[], hyperparams={}, pilot=False)
        man.update(status=status, test={"word_match": 0.556})
        R.write_json_atomic(vdir / "manifest.json", man)
        reg = R.empty_registry()
        R.upsert_version(reg, R.registry_entry(man, vdir.name))
        R.refresh_pointers(reg)
        R.save_registry(root, reg)

    def test_hyperparams_defaults(self) -> None:
        fresh = T.hyperparams(self.args("--data", "x"), "fresh")
        self.assertEqual((fresh["epochs"], fresh["lr"], fresh["scheduler"], fresh["min_lr_rate"], fresh["warmup"],
                          fresh["lora_dropout"], fresh["weight_decay"], fresh["rank"], fresh["alpha"], fresh["batch"],
                          fresh["grad_accum"], fresh["max_len"], fresh["speech_boost"], fresh["val_judge_n"]),
                         (2, 1e-4, "cosine_with_min_lr", 0.1, 0.05, 0.05, 0.01, 16, 16, 1, 8, 4096, 2, 60))
        cont = T.hyperparams(self.args("--data", "x", "--continue-from", "latest"), "continue")
        self.assertEqual((cont["epochs"], cont["lr"]), (1, 5e-5))
        mine = T.hyperparams(self.args("--data", "x", "--continue-from", "v1", "--epochs", "2", "--lr", "3e-5"), "continue")
        self.assertEqual((mine["epochs"], mine["lr"]), (2, 3e-5))
        pilot = T.hyperparams(self.args("--data", "x", "--pilot"), "fresh")
        self.assertEqual((pilot["max_steps"], pilot["val_judge_n"]), (4, 4))

    def test_fresh_plan(self) -> None:
        d = make_dataset(self.tmp / "ds", [row(1, True), row(2), row(3, True)], [row(4)], [row(5)])
        plan = T.plan_fresh(self.args("--data", str(d)))
        self.assertEqual([r["id"] for r in plan["train_rows"]], ["r1", "r2", "r3", "r1", "r3"])  # speech x2
        self.assertEqual((plan["mode"], plan["parent"], len(plan["new"]), plan["replay"]), ("fresh", None, 3, []))
        pilot = T.plan_fresh(self.args("--data", str(make_dataset(self.tmp / "big", [row(i) for i in range(40)],
                                                                    [row(100 + i) for i in range(20)],
                                                                    [row(200 + i) for i in range(10)])), "--pilot"))
        self.assertEqual((len(pilot["new"]), len(pilot["val"]), len(pilot["test"])), (16, 8, 4))

    def test_continue_plan(self) -> None:
        train = [row(i, speech=(i % 50 == 0)) for i in range(200)]
        self.parent_version(train[:150])
        d = make_dataset(self.tmp / "ds", train, [row(900)], [row(901)])
        plan = T.plan_continue(self.args("--data", str(d), "--continue-from", "latest"), self.tmp / "models")
        self.assertEqual((plan["parent"], len(plan["new"]), len(plan["replay"])), ("v001", 50, 50))
        self.assertEqual(len(plan["train_rows"]), 50 + 1 + 50)  # r150 has usedSpeech: one extra copy, replay not boosted
        self.assertEqual((plan["hyper"]["epochs"], plan["hyper"]["lr"], plan["hyper"]["lora_dropout"]), (1, 5e-5, 0))

    def test_continue_with_no_new_rows_creates_nothing(self) -> None:
        train = [row(i) for i in range(20)]
        self.parent_version(train)
        d = make_dataset(self.tmp / "ds", train, [row(900)], [row(901)])
        before = sorted(p.name for p in (self.tmp / "models").iterdir())
        with self.assertRaises(SystemExit) as e:
            T.plan_continue(self.args("--data", str(d), "--continue-from", "v001"), self.tmp / "models")
        self.assertIn("nothing new to learn", str(e.exception))
        self.assertIn("No version was created", str(e.exception))
        self.assertEqual(sorted(p.name for p in (self.tmp / "models").iterdir()), before)
        self.assertEqual(len(R.load_registry(self.tmp / "models")["versions"]), 1)

    def test_continue_skips_what_the_parent_could_not_learn(self) -> None:
        train = [row(i) for i in range(20)]
        self.parent_version(train[:10])
        vdir = self.tmp / "models" / "v001-20261128-181230"
        man = R.read_json(vdir / "manifest.json")
        man["hyperparams"] = {"max_len": 4096}
        man["dropped_too_long"] = R.id_fingerprints(train[10:20])
        R.write_json_atomic(vdir / "manifest.json", man)
        d = make_dataset(self.tmp / "ds", train, [row(900)], [row(901)])
        with self.assertRaises(SystemExit) as e:  # the 10 unlearned rows were too long for 4096: nothing new
            T.plan_continue(self.args("--data", str(d), "--continue-from", "v001"), self.tmp / "models")
        self.assertIn("could not be learned: 10", str(e.exception))
        plan = T.plan_continue(self.args("--data", str(d), "--continue-from", "v001", "--max-len", "8192"), self.tmp / "models")
        self.assertEqual(len(plan["new"]), 10)  # a longer max_len tries them again

    def test_continue_from_best_uses_the_test_set_rule_and_says_why(self) -> None:
        import contextlib
        import io

        root = live_like(self.tmp)  # the old registry says best = v001 (its 0.556 was on another test set)
        d = make_dataset(self.tmp / "ds-new", [row(i) for i in range(30)], [row(900)], [row(901)], "d002")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            plan = T.plan_continue(T.parser().parse_args(["--models-root", str(root), "--data", str(d),
                                                          "--continue-from", "best"]), root)
        self.assertEqual(plan["parent"], "v003")
        said = out.getvalue()
        self.assertIn("--continue-from best -> v003: highest test word match (0.529)", said)
        self.assertIn("not compared: v001 (unknown test set)", said)
        with contextlib.redirect_stdout(out):
            plan = T.plan_continue(T.parser().parse_args(["--models-root", str(root), "--data", str(d),
                                                          "--continue-from", "latest"]), root)
        self.assertIn("--continue-from latest -> v003", out.getvalue())

    def test_continue_refuses_unfinished_parent(self) -> None:
        self.parent_version([row(1)], status="failed")
        d = make_dataset(self.tmp / "ds", [row(1), row(2)], [row(3)], [row(4)])
        with self.assertRaises(SystemExit):
            T.plan_continue(self.args("--data", str(d), "--continue-from", "v001"), self.tmp / "models")

    def test_create_version_and_registry(self) -> None:
        d = make_dataset(self.tmp / "ds", [row(1), row(2)], [row(3)], [row(4)])
        plan = T.plan_fresh(self.args("--data", str(d)))
        root = self.tmp / "models"
        T.create_version(plan, root)
        man = R.read_json(plan["dir"] / "manifest.json")
        self.assertRegex(plan["dir"].name, r"^v001-\d{8}-\d{6}$")
        self.assertEqual((man["version"], man["status"], man["mode"], man["dataset"]["id"], man["new_ids"]),
                         ("v001", "training", "fresh", "ds-001", ["r1", "r2"]))
        self.assertEqual(man["trained_fingerprints"], sorted(R.row_fingerprint(r) for r in (row(1), row(2))))
        reg = R.load_registry(root)
        self.assertEqual(reg["versions"][0]["status"], "training")
        self.assertIsNone(reg["latest"])  # not done yet
        # The test set is recorded when the test judge runs; until then null (and never "migrated" from files)
        self.assertIsNone(man["test_set"])
        self.assertIsNone(reg["versions"][0]["test_set"])
        self.assertNotIn("test_set_note", reg["versions"][0])
        plan["manifest"].update(status="done", test={"word_match": 0.5},
                                test_set=R.test_set_identity(plan["test"], plan["data"]["id"]))  # as train_version does
        T.save_state(plan, root)
        reg = R.load_registry(root)
        self.assertEqual(reg["versions"][0]["test_set"], R.test_set_identity([row(4)], "ds-001"))
        self.assertEqual(reg["best"], "v001")
        # A pilot that finishes never becomes latest or best
        pilot = T.plan_fresh(self.args("--data", str(d), "--pilot"))
        T.create_version(pilot, root)
        pilot["manifest"].update(status="done", test={"word_match": 0.99})
        T.save_state(pilot, root)
        reg = R.load_registry(root)
        self.assertEqual([v["version"] for v in reg["versions"]], ["v001", "v002"])
        self.assertEqual((reg["latest"], reg["best"]), ("v001", "v001"))  # the pilot's 0.99 counts for neither

    def test_register_existing(self) -> None:
        data = self.tmp / "training"
        train = [row(i) for i in range(5)]
        make_dataset(data, train, None, [row(9)], ds_id=None)
        run = data / "run-20261128-181230"
        (run / "epochs" / "epoch-1").mkdir(parents=True)
        (run / "adapter").mkdir()
        (run / "epochs" / "epoch-1" / "adapter_model.safetensors").write_bytes(b"lora")
        (run / "epochs" / "epoch-1" / "adapter_config.json").write_text("{}")
        (run / "adapter" / "tokenizer.json").write_text("{}")
        (run / "adapter" / "chat_template.jinja").write_text("t")
        per_epoch = [{"epoch": 1, "step": 136, "eval_loss": 0.3072, "judge": {"word_match": 0.556}, "adapter": "e1"},
                     {"epoch": 2, "step": 272, "eval_loss": 0.3048, "judge": {"word_match": 0.537}, "adapter": "e2"}]
        (run / "train-report.json").write_text(json.dumps({
            "base": T.BASE, "pilot": False, "train_examples": 5, "epochs": 3, "lr": 2e-4, "rank": 16,
            "tokens": {"max_len": 4096}, "before": {"judge": {"word_match": 0.464}}, "per_epoch": per_epoch,
            "best_chosen_by": "judge word match", "gguf": {"status": "exported", "files": ["x.gguf"]}, "train_minutes": 187.8}))
        root = self.tmp / "models"
        man = T.register_existing(run, "epochs/epoch-1", None, root)
        vdir = root / "v001-20261128-181230"
        self.assertEqual(sorted(p.name for p in (vdir / "best").iterdir()),
                         ["adapter_config.json", "adapter_model.safetensors", "chat_template.jinja", "tokenizer.json"])
        self.assertEqual((man["version"], man["parent"], man["mode"], man["status"], man["created"]),
                         ("v001", None, "fresh", "done", "2026-11-28T18:12:30"))
        self.assertEqual(man["trained_fingerprints"], sorted(R.row_fingerprint(r) for r in train))
        self.assertEqual((man["best"]["step"], man["test"]["word_match"]), (136, 0.556))
        reg = R.load_registry(root)
        self.assertEqual((reg["latest"], reg["best"], reg["production"]), ("v001", "v001", None))
        self.assertEqual(reg["versions"][0]["test_word_match"], 0.556)
        with self.assertRaises(SystemExit) as e:  # twice: refused
            T.register_existing(run, "epochs/epoch-1", None, root)
        self.assertIn("already registered", str(e.exception))
        self.assertFalse([p for p in root.iterdir() if p.name.endswith(".partial")])

    def test_cli_rejects_two_modes(self) -> None:
        from unittest import mock

        argv = ["train_lora.py", "--promote", "v001", "--list", "--models-root", str(self.tmp)]
        with mock.patch.object(sys, "argv", argv), mock.patch("sys.stderr"), self.assertRaises(SystemExit):
            T.main()


class FullPass(unittest.TestCase):
    EVALS = [{"step": 78, "epoch": 0.5, "val_judge": {"word_match": 0.70}, "eval_loss": 0.2},
             {"step": 156, "epoch": 1.0, "val_judge": {"word_match": 0.60}, "eval_loss": 0.25}]

    def test_a_half_way_step_does_not_end_the_run_early(self):
        later = {"step": 234, "epoch": 1.5, "val_judge": {"word_match": 0.65}, "eval_loss": 0.24}
        self.assertFalse(R.should_stop_early(self.EVALS + [later], patience=2))

    def test_a_half_way_step_is_not_chosen_over_a_full_pass(self):
        self.assertEqual(R.pick_best_eval(self.EVALS)["step"], 156)
        self.assertEqual(R.pick_best_eval(self.EVALS[:1])["step"], 78)

    def test_rows_count_as_learned_only_after_a_full_pass(self):
        self.assertEqual(R.learned_by(self.EVALS[1], {"p"}, {"a", "b"}), ["a", "b", "p"])
        self.assertEqual(R.learned_by(self.EVALS[0], {"p"}, {"a", "b"}), ["p"])


if __name__ == "__main__":
    os.environ.pop("XVIDEOS_CACHE", None)
    unittest.main()
