"""Check public source passages, evidence lines and the registered comparison on the published scores."""
import argparse
from collections import Counter, defaultdict
import csv
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
from statistics import median
import subprocess
import sys

sys.dont_write_bytecode = True
from passages import iter_passages, normalized


HERE = Path(__file__).resolve().parent
BASE = "2e3af8f173afdf194c0eb38c923317b6efd86c7a"
ACTIONS = {"removed": 410, "guarded_removed": 11, "kept": 1031, "already_absent": 151}
BASIS = {
    "previously-absent", "added-check", "outdated-description", "duplicate-record", "existing-coverage",
    "document-structure", "reference-study", "design-boundary", "operator-procedure", "observation-or-limit",
    "operational-context", "planning-context", "design-judgment",
}

CATEGORY_REASON = {
    "previously-absent": "该段在逐项复核开始时已移除。公开基线与复核开始时的可用材料可能不同。",
    "added-check": "新增可执行检查承担这段约束，可从下列证据行查询断言。",
    "outdated-description": "复核发现旧描述已经过时，应以所列来源重新核对实际行为。",
    "duplicate-record": "其他实现、测试或验收记录已经承担该段用途。",
    "existing-coverage": "行为已有实现或回归覆盖，可从下列证据核对原文重复的部分。",
    "document-structure": "这一单元帮助读者辨认相邻章节、表格或句子的结构。",
    "reference-study": "这一研究记录保留比较时的观察、设计判断或来源。",
    "design-boundary": "这一段说明设计或验收仍待满足的条件。",
    "operator-procedure": "这一段供操作者执行或排查特定步骤。",
    "observation-or-limit": "这一段记录当轮观察或验证边界，当前实现不能重建当时结果。",
    "operational-context": "这一段保留操作者理解当时选择或运行条件所需的背景。",
    "planning-context": "这一段保留计划中的约束、决策或交付依据。",
    "design-judgment": "这一段记录设计上的选择或理由。",
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def contents(name):
    return json.loads((HERE / name).read_text())


def digest(text):
    return sha256(text.encode()).hexdigest()


def file_at(repo, path):
    file = (repo / path).resolve()
    require(file.is_relative_to(repo) and file.is_file(), f"Missing repository file {path}")
    return file


@lru_cache(maxsize=None)
def texts(repo, path, revision=None):
    if revision is None:
        return file_at(repo, path).read_text()
    raw = subprocess.check_output(["git", "show", f"{revision}:{path}"], cwd=repo)
    return raw.decode()


@lru_cache(maxsize=None)
def document(repo, path, revision=None):
    units = list(iter_passages(path, texts(repo, path, revision)))
    counts = Counter(digest(normalized(unit.text)) for unit in units)
    return units, counts


@lru_cache(maxsize=None)
def lines(repo, path):
    return texts(repo, path).splitlines()


def verify_records(repo, rows):
    baseline = subprocess.check_output(["git", "ls-tree", "-r", "-z", "--name-only", BASE], cwd=repo).decode()
    public_paths = set(baseline.split("\0"))
    evidence = contents("evidence.json")
    used = set()
    located = 0
    require(Counter(row["action"] for row in rows) == ACTIONS, "Disposition counts changed")
    for index, row in enumerate(rows, 1):
        require(row["id"] == index and row["basis"] in BASIS, f"Invalid decision {index}")
        path = row.get("path")
        if path is not None:
            require(path in public_paths, f"Source path absent from the public baseline at {index}")
        if "claim" in row:
            before, old_counts = document(repo, path, BASE)
            _, new_counts = document(repo, path)
            ordinal = row["ordinal"]
            require(1 <= ordinal <= len(before), f"Missing public source at {index}")
            unit = before[ordinal - 1]
            fingerprint = digest(normalized(unit.text))
            require(fingerprint == row["claim"] and [unit.first, unit.last] == row["lines"], f"Source differs at {index}")
            counts = [old_counts[fingerprint], new_counts[fingerprint]]
            require(counts == row["occurrences"], f"Occurrence counts differ at {index}")
            located += 1
        if "retained_at" in row:
            require(row["retained_at"] in row["evidence"], f"Missing retained wording at {index}")
        used.update(row.get("evidence", []))
    require(set(evidence) == used, "Unused or missing evidence location")
    for location, expected in evidence.items():
        path, number = location.rsplit(":", 1)
        data = lines(repo, path)
        n = int(number)
        require(1 <= n <= len(data) and digest(data[n - 1]) == expected, f"Evidence changed at {location}")
    supported = sum(bool(row.get("evidence")) for row in rows)
    print(f"{len(rows)} decisions; {located} source passages matched against public Git; "
          f"{len(evidence)} evidence lines across {supported} decisions.")


def verify_scores():
    cells = {}
    seeds = (1831, 3911, 6829)
    tasks = ("button", "schedule")
    for row in contents("scores.json"):
        key = (row["condition"], row["task"], row["seed"])
        require(key not in cells, f"Duplicate study cell {key}")
        require(row["condition"] in {"A", "B", "C"} and row["task"] in tasks and row["seed"] in seeds, f"Unexpected cell {key}")
        require(len(set(row["passed"])) == len(row["passed"]) == row["auto"] <= 8, f"Probe points differ at {key}")
        require(row["reuse"] in (0, 1) and row["simplicity"] in (0, 1), f"Invalid judge points at {key}")
        require(row["reuse"] + row["simplicity"] == row["judge"], f"Judge points differ at {key}")
        require((row["typed"] and row["submitted"]) or row["auto"] == 0, f"Invalid behavior score at {key}")
        cells[key] = row["auto"] + row["judge"]
    require(len(cells) == 18, "Missing study cell")
    incumbent = "C"
    for candidate in ("B", "A"):
        gains = [sum(cells[candidate, task, seed] - cells[incumbent, task, seed] for task in tasks) / len(tasks)
                 for seed in seeds]
        no_regression = all(median(cells[candidate, task, seed] for seed in seeds)
                            >= median(cells[incumbent, task, seed] for seed in seeds) for task in tasks)
        print(f"{candidate} vs {incumbent}: paired gains {gains}, median {median(gains):g}")
        if median(gains) >= 2 and no_regression:
            incumbent = candidate
    require(incumbent == "C", "Published selection differs from the registered rule")
    print(f"Registered selection from 18 historical scores: {incumbent}")


def verify_exposure(repo):
    available = defaultdict(set)
    with (HERE / "exposure.tsv").open() as stream:
        for row in csv.DictReader(stream, delimiter="\t"):
            name = row["path"]
            condition = row["condition"]
            require(condition in {"A", "B", "C"} and name not in available[condition], "Invalid exposure row")
            file_at(repo, name)
            counts = [int(row[k]) for k in ("auto_body", "metadata_in_prompt", "opened_trials", "filename_listed_trials")]
            require(all(0 <= n <= 6 for n in counts), f"Invalid count for {name}")
            available[condition].add(name)
    print("Public paths with reported availability: " + ", ".join(f"{c}={len(available[c])}" for c in "ABC"))


def explain(repo, row):
    print(f'#{row["id"]}  {row["action"]}  {row["basis"]}')
    if row.get("rationale"):
        print(row["rationale"])
    else:
        print("归类依据（公开版未逐字收录原评语）：" + CATEGORY_REASON[row["basis"]])
    path = row.get("path")
    if "claim" in row:
        old, _ = document(repo, path, BASE)
        unit = old[row["ordinal"] - 1]
        print(f"Original public passage — {path}:{unit.first}-{unit.last}")
        print(unit.text)
        current, _ = document(repo, path)
        matches = [f"{u.first}-{u.last}" for u in current if digest(normalized(u.text)) == row["claim"]]
        print("Current occurrences in that document: " + (", ".join(matches) if matches else "0"))
    elif path:
        print(f"Public document: {path}. The original passage could not be bound to an unambiguous public location.")
    else:
        print("No public source document for the original passage.")
    if "retained_at" in row:
        print("Retained wording: " + row["retained_at"])
    if not row.get("evidence"):
        print("No independently matched public evidence line in this export.")
    for location in row.get("evidence", []):
        name, number = location.rsplit(":", 1)
        print(f"{location}  {lines(repo, name)[int(number) - 1].strip()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=HERE.parents[1], help="checkout containing the public baseline and review")
    parser.add_argument("--id", type=int, help="also show one decision")
    args = parser.parse_args()
    try:
        decisions = [json.loads(line) for line in (HERE / "decisions.jsonl").read_text().splitlines()]
        verify_records(args.repo.resolve(), decisions)
        verify_scores()
        verify_exposure(args.repo.resolve())
        if args.id is not None:
            require(1 <= args.id <= len(decisions), "Unknown decision")
            explain(args.repo.resolve(), decisions[args.id - 1])
    except (ValueError, IndexError, KeyError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
