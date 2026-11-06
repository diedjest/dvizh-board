#!/usr/bin/env python3
"""Run PROMPTS.md automatically, one fresh Claude Code session per prompt.

Each session acts as the Orchestrator for exactly one prompt, using the
developer and qa-reviewer subagents. The procedure itself lives in
.claude/commands/autopilot.md. This script only sequences sessions and checks
that each one really advanced PROGRESS.md and git.

Usage:
    python autopilot.py                  Run through Q11 (auto-waits on limits)
    python autopilot.py --until "Gate A"
    python autopilot.py --max-steps 3
    python autopilot.py --no-wait        Exit immediately on limit/failure
    python autopilot.py --dry-run

Exit codes: 0 finished, 1 failed, 2 blocked or needs the owner, 130 interrupted.

Standard library only. Requires Python 3.10+.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, NoReturn

ROOT = Path(__file__).resolve().parent
PROMPTS_FILE = ROOT / "PROMPTS.md"
PROGRESS_FILE = ROOT / "PROGRESS.md"
LOG_FILE = ROOT / ".claude" / "autopilot.log"
LOCK_FILE = ROOT / ".claude" / "autopilot.lock"

MODEL = "sonnet"
EFFORT = "high"
FIRST_PROMPT = "M00"
DEFAULT_TARGET = "Q11"
REVIEW_LOOP_PROMPT = "Q11"
RELEASE_PROMPT = "Q12"
CLEAN_PASSES_REQUIRED = 2

# Настройки автоожидания и перезапуска
LIMIT_BUFFER_SEC = 60          # Запас в секундах после времени сброса лимита
FALLBACK_LIMIT_WAIT_SEC = 900  # 15 минут, если точное время сброса не пришло
DEFAULT_RETRY_DELAY_SEC = 120  # 2 минуты паузы перед перезапуском после сбоя сессии
DEFAULT_MAX_RETRIES = 10       # Максимум подряд идущих сбоев (не лимитов) на одном шаге

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_BLOCKED = 2
EXIT_INTERRUPTED = 130

PROMPT_HEADING = re.compile(r"^### (M\d{2}[a-c]?|Gate [A-F]|Q\d{2}|X\d{2}|W\d{2}) — (.+)$", re.M)
PROMPT_BLOCK = re.compile(r"^```text\n(.*?)^```$", re.M | re.S)
EMPTY_VALUES = {"", "none", "-", "—", "n/a", "<id>"}
LIMIT_KEYWORDS = ("usage limit", "rate limit", "resets at", "5-hour", "too many requests", "overloaded")


class Stop(Exception):
    """Ends the run with an exit code and a message for the owner."""

    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class LimitReached(Exception):
    """Raised when Claude hits a usage/rate limit and needs to sleep before resuming."""

    def __init__(self, message: str, resets_at: float | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.resets_at = resets_at


class SessionRetry(Exception):
    """Raised when a session fails or stops partway and can be retried."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class ProcessLock:
    """OS-level file lock preventing duplicate autopilot instances."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.handle: Any = None

    def acquire(self) -> bool:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.handle = self.path.open("a+", encoding="utf-8")
        try:
            if os.name == "nt":
                import msvcrt

                self.handle.seek(0)
                if self.path.stat().st_size == 0:
                    self.handle.write(" ")
                    self.handle.flush()
                self.handle.seek(0)
                msvcrt.locking(self.handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.handle.seek(0)
            self.handle.truncate()
            self.handle.write(f"{os.getpid()}\n")
            self.handle.flush()
            return True
        except OSError:
            self.handle.close()
            self.handle = None
            return False

    def release(self) -> None:
        if self.handle is None:
            return
        try:
            if os.name == "nt":
                import msvcrt

                self.handle.seek(0)
                msvcrt.locking(self.handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.handle.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        finally:
            self.handle.close()
            self.handle = None


@dataclass
class Prompt:
    id: str
    title: str
    text: str


@dataclass
class Progress:
    exists: bool = False
    last: str | None = None
    next: str | None = None
    blocked: str | None = None
    q11_results: list[str] = field(default_factory=list)
    human_pending: list[str] = field(default_factory=list)


class Log:
    """Prints to the console and, unless disabled, appends to the log file."""

    def __init__(self, path: Path | None) -> None:
        self.file = None
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            self.file = path.open("a", encoding="utf-8", buffering=1)

    def write(self, text: str = "") -> None:
        print(text, flush=True)
        if self.file is not None:
            stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            for line in text.splitlines() or [""]:
                self.file.write(f"{stamp} {line}\n")

    def close(self) -> None:
        if self.file is not None:
            self.file.close()


def load_prompts() -> dict[str, Prompt]:
    """Reads every sequenced prompt from PROMPTS.md, in file order."""
    if not PROMPTS_FILE.exists():
        raise Stop(EXIT_FAILED, f"{PROMPTS_FILE.name} not found next to this script.")
    text = PROMPTS_FILE.read_text(encoding="utf-8")
    headings = list(PROMPT_HEADING.finditer(text))
    prompts: dict[str, Prompt] = {}
    for index, heading in enumerate(headings):
        end = headings[index + 1].start() if index + 1 < len(headings) else len(text)
        block = PROMPT_BLOCK.search(text, heading.end(), end)
        if block is None:
            raise Stop(EXIT_FAILED, f"Prompt {heading.group(1)} has no text block in PROMPTS.md.")
        prompts[heading.group(1)] = Prompt(heading.group(1), heading.group(2).strip(), block.group(1).strip())
    if FIRST_PROMPT not in prompts:
        raise Stop(EXIT_FAILED, f"PROMPTS.md has no {FIRST_PROMPT} prompt.")
    return prompts


def clean_value(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip().strip("`*").strip()
    return None if stripped.lower() in EMPTY_VALUES else stripped


def canonical_id(raw: str | None, prompts: dict[str, Prompt]) -> str | None:
    """Maps forms like 'gate a', 'gate-a', and '`Q11`' to the real prompt ID."""
    value = clean_value(raw)
    if value is None:
        return None
    wanted = " ".join(value.replace("-", " ").split()).lower()
    for prompt_id in prompts:
        if prompt_id.lower() == wanted:
            return prompt_id
    return value


def section(text: str, name: str) -> str:
    match = re.search(rf"^## {re.escape(name)}[ \t]*$(.*?)(?=^## |\Z)", text, re.M | re.S)
    return match.group(1) if match else ""


def table_rows(block: str) -> list[dict[str, str]]:
    """Parses a Markdown table into rows keyed by lowercase header."""
    rows = [line.strip() for line in block.splitlines() if line.strip().startswith("|")]
    if not rows:
        return []
    parsed = [[cell.strip() for cell in row.strip("|").split("|")] for row in rows]
    headers = [cell.lower() for cell in parsed[0]]
    result = []
    for cells in parsed[1:]:
        if all(re.fullmatch(r":?-+:?", cell) for cell in cells):
            continue
        result.append(dict(zip(headers, cells)))
    return result


def status_field(status: str, label: str) -> str | None:
    match = re.search(rf"^{re.escape(label)}:[ \t]*(.*)$", status, re.M | re.I)
    return match.group(1) if match else None


def read_progress(prompts: dict[str, Prompt]) -> Progress:
    if not PROGRESS_FILE.exists():
        return Progress()
    text = PROGRESS_FILE.read_text(encoding="utf-8")
    status = section(text, "Status")
    progress = Progress(
        exists=True,
        last=canonical_id(status_field(status, "Last completed prompt"), prompts),
        next=canonical_id(status_field(status, "Next prompt"), prompts),
    )

    blocked_line = status_field(status, "Blocked")
    if blocked_line is not None:
        progress.blocked = clean_value(blocked_line)
    else:
        found = re.search(r"^.*\bBLOCKED\b.*$", text, re.M)
        progress.blocked = found.group(0).strip() if found else None
    if progress.blocked is None:
        for row in table_rows(section(text, "Known issues")):
            if (clean_value(row.get("status")) or "").upper() == "BLOCKED":
                progress.blocked = f"Known issue {row.get('id', '?')}: {row.get('description', '')}".strip()
                break

    progress.q11_results = [
        (clean_value(row.get("result")) or "").upper()
        for row in table_rows(section(text, "Q11 passes"))
    ]
    for row in table_rows(section(text, "Human checks")):
        if "pending" in row.get("result", "").lower():
            progress.human_pending.append(f"{row.get('gate', '?')}: {row.get('check', '?')}")
    return progress


def consecutive_clean(results: list[str]) -> int:
    count = 0
    for result in reversed(results):
        if result != "CLEAN":
            break
        count += 1
    return count


def slug(prompt_id: str) -> str:
    return prompt_id.lower().replace(" ", "-")


def git(*args: str) -> tuple[int, str]:
    result = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return result.returncode, result.stdout.strip()


def has_repo() -> bool:
    return (ROOT / ".git").exists()


def current_branch() -> str:
    return git("branch", "--show-current")[1]


def tree_changes() -> str:
    return git("status", "--porcelain")[1]


def tag_exists(tag: str) -> bool:
    return git("rev-parse", "--verify", "--quiet", f"refs/tags/{tag}")[0] == 0


def is_branch_for(prompt_id: str, branch: str) -> bool:
    if prompt_id == REVIEW_LOOP_PROMPT:
        return branch.startswith(f"milestone/{slug(prompt_id)}-pass-")
    return branch == f"milestone/{slug(prompt_id)}"


def preflight(prompt_id: str) -> bool:
    """Checks the repository state. Returns True if this resumes interrupted work."""
    if prompt_id == FIRST_PROMPT:
        return has_repo()
    if not has_repo():
        raise Stop(EXIT_FAILED, f"PROGRESS.md points at {prompt_id}, but there is no git repository here.")
    branch = current_branch()
    if is_branch_for(prompt_id, branch):
        return True
    if branch != "main":
        raise Stop(EXIT_FAILED, f"On branch '{branch}', which is not main and not {prompt_id}'s branch. Fix this, then run again.")
    changes = tree_changes()
    if changes:
        raise Stop(EXIT_FAILED, f"The working tree on main is not clean. Fix this, then run again:\n{changes}")
    return False


def session_prompt(prompt: Prompt, resume: bool) -> str:
    lines = [
        "autopilot.py started this fresh session. You are the Orchestrator, in single-prompt mode.",
        "",
        f"Prompt ID: {prompt.id}",
        "",
        "Read .claude/commands/autopilot.md, then follow its Per-prompt procedure and the sections",
        "that apply, for exactly this one prompt, using the developer and qa-reviewer subagents.",
        "Update PROGRESS.md, merge, and tag as it says. Then end your turn.",
        "Do not start any other prompt. Do not ask for confirmation.",
        "Never end your turn while a subagent is still running.",
        "In PROGRESS.md, 'Next prompt:' and 'Last completed prompt:' must always be the exact prompt ID",
        "from the PROMPTS.md section 12 Prompt Index (for example M01a, M01b, M02a, Gate A),",
        "never a coarse milestone number from ARCHITECTURE.md (for example M01).",
        "Never add a Co-Authored-By trailer or any other Claude attribution line to commit messages,",
        "in your commits or in the developer and qa-reviewer subagents' commits.",
    ]
    if prompt.id == REVIEW_LOOP_PROMPT:
        lines.append("Run exactly one Q11 pass and record it in the Q11 passes table of PROGRESS.md.")
    if resume:
        lines += [
            "",
            "An earlier session stopped before finishing this prompt. Do not start over. Work out what",
            "is done and what remains by inspecting the branch and running things, not by trusting",
            "earlier reports, and then finish it.",
        ]
    lines += ["", "Exact prompt text:", "", f'<prompt id="{prompt.id}">', prompt.text, "</prompt>"]
    return "\n".join(lines)


def claude_command() -> list[str]:
    return [
        "claude",
        "-p",
        "--model",
        MODEL,
        "--effort",
        EFFORT,
        "--dangerously-skip-permissions",
        "--output-format",
        "stream-json",
        "--verbose",
    ]


def describe_tool(block: dict[str, Any]) -> str:
    name = str(block.get("name", "tool"))
    tool_input = block.get("input")
    if not isinstance(tool_input, dict):
        return name
    for key in ("subagent_type", "description", "file_path", "pattern", "command"):
        value = tool_input.get(key)
        if value:
            detail = " ".join(str(value).split())
            return f"{name}: {detail[:120]}"
    return name


def normalize_timestamp(raw: Any) -> float | None:
    if not isinstance(raw, (int, float)):
        return None
    value = float(raw)
    # Если timestamp пришёл в миллисекундах, переводим в секунды
    if value > 10_000_000_000:
        value /= 1000.0
    return value


def looks_like_limit(text: str | None) -> bool:
    if not text:
        return False
    lowered = text.lower()
    return any(keyword in lowered for keyword in LIMIT_KEYWORDS)


class StreamRenderer:
    """Turns Claude Code's stream-json events into readable live output."""

    def __init__(self, log: Log) -> None:
        self.log = log
        self.result: dict[str, Any] | None = None
        self.limit_message: str | None = None
        self.resets_at: float | None = None
        self.agents: dict[str, str] = {}

    def feed(self, raw: str) -> None:
        line = raw.rstrip("\r\n")
        if not line:
            return
        try:
            event = json.loads(line)
        except ValueError:
            self.log.write(line)
            if looks_like_limit(line) and self.limit_message is None:
                self.limit_message = f"Usage limit detected in output: {line.strip()}"
            return
        if not isinstance(event, dict):
            self.log.write(line)
            return
        kind = event.get("type")
        if kind == "system":
            self.on_system(event)
        elif kind == "assistant":
            self.on_assistant(event)
        elif kind == "rate_limit_event":
            self.on_rate_limit(event)
        elif kind == "result":
            self.on_result(event)

    def on_system(self, event: dict[str, Any]) -> None:
        subtype = event.get("subtype")
        if subtype == "init":
            self.log.write(f"[session {event.get('session_id')} model {event.get('model')}]")
        elif subtype == "task_started":
            name = str(event.get("subagent_type") or "subagent")
            self.agents[str(event.get("task_id"))] = name
            self.log.write(f"[{name}] started: {event.get('description', '')}")
        elif subtype == "task_notification":
            name = self.agents.get(str(event.get("task_id")), "subagent")
            summary = " ".join(str(event.get("summary", "")).split())
            self.log.write(f"[{name}] {event.get('status', 'finished')}: {summary[:300]}")

    def on_assistant(self, event: dict[str, Any]) -> None:
        message = event.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, list):
            return
        prefix = "  | " if event.get("parent_tool_use_id") else ""
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "text" and block.get("text"):
                for line in str(block["text"]).splitlines():
                    self.log.write(f"{prefix}{line}")
            elif block.get("type") == "tool_use":
                self.log.write(f"{prefix}> {describe_tool(block)}")

    def on_rate_limit(self, event: dict[str, Any]) -> None:
        info = event.get("rate_limit_info")
        if not isinstance(info, dict) or info.get("status") != "rejected":
            return
        resets = normalize_timestamp(info.get("resetsAt"))
        self.resets_at = resets
        when = datetime.fromtimestamp(resets).strftime("%Y-%m-%d %H:%M:%S") if resets is not None else "unknown"
        self.limit_message = f"Usage limit reached. It resets at {when}."
        self.log.write(self.limit_message)

    def on_result(self, event: dict[str, Any]) -> None:
        self.result = event
        seconds = float(event.get("duration_ms") or 0) / 1000
        cost = event.get("total_cost_usd")
        cost_text = f"${cost:.2f}" if isinstance(cost, (int, float)) else "unknown"
        self.log.write(f"[session finished: {event.get('subtype')}, {seconds:.0f}s, {event.get('num_turns')} turns, {cost_text}]")


def run_session(prompt: Prompt, resume: bool, log: Log) -> None:
    """Runs one fresh session and raises LimitReached or SessionRetry on failure."""
    executable = shutil.which("claude")
    if executable is None:
        raise Stop(EXIT_FAILED, "The claude command was not found on PATH.")
    command = [executable, *claude_command()[1:]]
    renderer = StreamRenderer(log)
    process = subprocess.Popen(
        command,
        cwd=ROOT,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    assert process.stdin is not None and process.stdout is not None
    try:
        try:
            process.stdin.write(session_prompt(prompt, resume))
            process.stdin.close()
        except OSError as error:
            log.write(f"Could not send the prompt to claude: {error}")
        for line in process.stdout:
            renderer.feed(line)
        code = process.wait()
    except KeyboardInterrupt:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
        raise

    if renderer.limit_message is not None:
        raise LimitReached(f"{prompt.id}: {renderer.limit_message}", renderer.resets_at)

    if renderer.result is not None and renderer.result.get("is_error"):
        detail = str(renderer.result.get("result") or renderer.result.get("subtype") or "")
        if looks_like_limit(detail):
            raise LimitReached(f"{prompt.id}: limit reported in result: {detail}", renderer.resets_at)
        raise SessionRetry(f"{prompt.id}: the session reported an error: {detail}")

    if code != 0:
        raise SessionRetry(f"{prompt.id}: claude exited with code {code}.")
    if renderer.result is None:
        raise SessionRetry(f"{prompt.id}: the session ended without a result event.")


def refresh_windows_path() -> None:
    """Adds PATH entries from the registry to this process."""
    if os.name != "nt":
        return
    import winreg

    locations = (
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        (winreg.HKEY_CURRENT_USER, "Environment"),
    )
    entries = os.environ.get("PATH", "").split(os.pathsep)
    known = {entry.lower() for entry in entries}
    for hive, key in locations:
        try:
            with winreg.OpenKey(hive, key) as handle:
                value = str(winreg.QueryValueEx(handle, "Path")[0])
        except OSError:
            continue
        for entry in os.path.expandvars(value).split(os.pathsep):
            if entry and entry.lower() not in known:
                entries.append(entry)
                known.add(entry.lower())
    os.environ["PATH"] = os.pathsep.join(entries)


def fail_verify(prompt_id: str, message: str) -> NoReturn:
    raise SessionRetry(f"{prompt_id}: {message}")


def require_git_finished(prompt_id: str, tags: list[str]) -> None:
    branch = current_branch()
    if branch != "main":
        fail_verify(prompt_id, f"the session ended on branch '{branch}', not main.")
    changes = tree_changes()
    if changes:
        fail_verify(prompt_id, f"the working tree is not clean:\n{changes}\n")
    for tag in tags:
        if not tag_exists(tag):
            fail_verify(prompt_id, f"tag {tag} does not exist.")


def verify_session(prompt_id: str, before: Progress, after: Progress, order: list[str]) -> None:
    """Confirms the session did what it was asked to. Raises SessionRetry or Stop if not."""
    if after.blocked:
        raise blocked_stop(after)
    if not after.exists:
        fail_verify(prompt_id, "PROGRESS.md does not exist after the session.")

    if prompt_id == REVIEW_LOOP_PROMPT:
        passes = len(after.q11_results)
        if passes <= len(before.q11_results):
            fail_verify(prompt_id, "no new row in the Q11 passes table.")
        clean = consecutive_clean(after.q11_results)
        if after.last == prompt_id:
            if clean < CLEAN_PASSES_REQUIRED:
                fail_verify(prompt_id, f"marked complete with only {clean} consecutive CLEAN passes.")
            require_git_finished(prompt_id, [f"done-q11-pass-{passes}", "done-q11"])
            return
        if clean >= CLEAN_PASSES_REQUIRED:
            fail_verify(prompt_id, f"{clean} consecutive CLEAN passes recorded, but not marked complete.")
        if after.last != before.last or after.next != prompt_id:
            fail_verify(prompt_id, "Status changed although the Q11 loop is not finished.")
        require_git_finished(prompt_id, [f"done-q11-pass-{passes}"])
        return

    if after.last != prompt_id:
        fail_verify(prompt_id, f"Last completed prompt is '{after.last}', expected '{prompt_id}'.")
    position = order.index(prompt_id)
    if position + 1 < len(order) and after.next != order[position + 1]:
        fail_verify(prompt_id, f"Next prompt is '{after.next}', expected '{order[position + 1]}'.")
    require_git_finished(prompt_id, [f"done-{slug(prompt_id)}"])


def blocked_stop(progress: Progress) -> Stop:
    return Stop(
        EXIT_BLOCKED,
        f"BLOCKED: {progress.blocked}\nSee Known issues in PROGRESS.md. Resolve it, or use prompt T5, "
        "then set 'Blocked: none' in PROGRESS.md and run this again.",
    )


def human_checks_stop(progress: Progress) -> Stop:
    listing = "\n".join(f"  - {item}" for item in progress.human_pending)
    return Stop(
        EXIT_BLOCKED,
        f"{RELEASE_PROMPT} requires all Human checks to be done. Still pending:\n{listing}\n"
        "Do them, record the results in PROGRESS.md, and run this again.",
    )


def next_prompt_id(progress: Progress, order: list[str]) -> str:
    if not progress.exists or (progress.last is None and progress.next is None):
        return FIRST_PROMPT
    if progress.next is None or progress.next not in order:
        raise Stop(EXIT_FAILED, f"PROGRESS.md has an unusable 'Next prompt:' value: {progress.next!r}.")
    return progress.next


def target_reached(progress: Progress, until: str, order: list[str]) -> bool:
    return progress.last in order and order.index(progress.last) >= order.index(until)


def compute_limit_sleep(resets_at: float | None) -> int:
    if resets_at is not None:
        remaining = int(resets_at - time.time()) + LIMIT_BUFFER_SEC
        if remaining > 0:
            return remaining
    return FALLBACK_LIMIT_WAIT_SEC


def wait_with_log(seconds: int, reason: str, log: Log) -> None:
    wake_time = datetime.fromtimestamp(time.time() + seconds).strftime("%Y-%m-%d %H:%M:%S")
    minutes = max(1, round(seconds / 60))
    log.write(f"[auto-wait] {reason}")
    log.write(f"[auto-wait] Sleeping for {seconds}s (~{minutes} min) until {wake_time}...")
    time.sleep(seconds)
    log.write("[auto-wait] Waking up and resuming autopilot...")


def dry_run(args: argparse.Namespace, prompts: dict[str, Prompt], until: str) -> int:
    order = list(prompts)
    progress = read_progress(prompts)
    print(f"Status: last completed {progress.last or 'none'}, next {progress.next or (FIRST_PROMPT if not progress.exists else 'none')}")
    print(f"Target: {until}")
    print("Command: " + " ".join(claude_command()) + "  (prompt sent on stdin)")
    if progress.blocked:
        print(f"Would stop: BLOCKED: {progress.blocked}")
        return EXIT_BLOCKED
    if target_reached(progress, until, order):
        print("Nothing to do: the target is already complete.")
        return EXIT_OK

    start = order.index(next_prompt_id(progress, order))
    plan = order[start : order.index(until) + 1]
    if args.max_steps is not None:
        plan = plan[: args.max_steps]
    print(f"Would run {len(plan)} prompt(s), one fresh session each:")
    for prompt_id in plan:
        note = "  (one session per pass, until 2 consecutive CLEAN)" if prompt_id == REVIEW_LOOP_PROMPT else ""
        print(f"  {prompt_id:<7} {prompts[prompt_id].title}{note}")
    if RELEASE_PROMPT in plan and progress.human_pending:
        print(f"Would stop before {RELEASE_PROMPT}: {len(progress.human_pending)} Human check(s) pending.")
    return EXIT_OK


def run(args: argparse.Namespace, prompts: dict[str, Prompt], until: str, log: Log) -> int:
    order = list(prompts)
    completed_steps = 0
    consecutive_failures = 0

    while True:
        progress = read_progress(prompts)
        if progress.blocked:
            raise blocked_stop(progress)
        if target_reached(progress, until, order):
            log.write(f"Done: {until} is complete after {completed_steps} completed session(s) in this run.")
            return EXIT_OK

        prompt_id = next_prompt_id(progress, order)
        if order.index(prompt_id) > order.index(until):
            log.write(f"Done: the next prompt {prompt_id} is past the target {until}.")
            return EXIT_OK
        if args.max_steps is not None and completed_steps >= args.max_steps:
            log.write(f"Stopped at --max-steps {args.max_steps}. Next prompt: {prompt_id}.")
            return EXIT_OK
        if prompt_id == RELEASE_PROMPT and progress.human_pending:
            raise human_checks_stop(progress)

        resume = preflight(prompt_id)
        refresh_windows_path()
        step_num = completed_steps + 1
        label = " (resuming)" if resume else ""
        log.write("")
        log.write(f"=== Step {step_num}: {prompt_id} — {prompts[prompt_id].title}{label} ===")

        try:
            run_session(prompts[prompt_id], resume, log)
            verify_session(prompt_id, progress, read_progress(prompts), order)
        except LimitReached as limit_exc:
            if args.no_wait:
                raise Stop(EXIT_FAILED, f"{limit_exc.message} Run this script again after that to resume.")
            consecutive_failures = 0
            sleep_sec = compute_limit_sleep(limit_exc.resets_at)
            wait_with_log(sleep_sec, limit_exc.message, log)
            continue
        except SessionRetry as retry_exc:
            if args.no_wait:
                raise Stop(EXIT_FAILED, f"{retry_exc.message} Stopping, so no later prompt builds on an unverified result.")
            consecutive_failures += 1
            if consecutive_failures > args.max_retries:
                raise Stop(
                    EXIT_FAILED,
                    f"{retry_exc.message} Exceeded {args.max_retries} consecutive retries on {prompt_id}.",
                )
            wait_with_log(
                args.retry_delay,
                f"{retry_exc.message} (retry {consecutive_failures}/{args.max_retries})",
                log,
            )
            continue

        completed_steps += 1
        consecutive_failures = 0
        log.write(f"=== Verified: {prompt_id} ===")


def positive_int(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return number


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run PROMPTS.md with one fresh Claude Code session per prompt.")
    parser.add_argument("--until", default=DEFAULT_TARGET, metavar="PROMPT_ID", help=f"last prompt to complete (default {DEFAULT_TARGET})")
    parser.add_argument("--max-steps", type=positive_int, metavar="N", help="stop after N completed sessions")
    parser.add_argument("--dry-run", action="store_true", help="show the plan without starting anything")
    parser.add_argument("--no-wait", action="store_true", help="exit immediately on rate limits or session errors instead of waiting")
    parser.add_argument(
        "--retry-delay",
        type=positive_int,
        default=DEFAULT_RETRY_DELAY_SEC,
        metavar="SEC",
        help=f"seconds to wait before retrying an interrupted session (default {DEFAULT_RETRY_DELAY_SEC})",
    )
    parser.add_argument(
        "--max-retries",
        type=positive_int,
        default=DEFAULT_MAX_RETRIES,
        metavar="N",
        help=f"max consecutive non-limit retries per prompt (default {DEFAULT_MAX_RETRIES})",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")

    args = parse_args(argv)
    if args.dry_run:
        try:
            prompts = load_prompts()
            until = canonical_id(args.until, prompts)
            if until not in prompts:
                raise Stop(EXIT_FAILED, f"Unknown prompt ID for --until: {args.until}")
            return dry_run(args, prompts, until)
        except Stop as stop:
            print(f"STOP: {stop.message}")
            return stop.code

    lock = ProcessLock(LOCK_FILE)
    if not lock.acquire():
        print("Another instance of autopilot.py is already running (or waiting for a limit reset). Exiting.")
        return EXIT_OK

    log: Log | None = None
    try:
        prompts = load_prompts()
        until = canonical_id(args.until, prompts)
        if until not in prompts:
            raise Stop(EXIT_FAILED, f"Unknown prompt ID for --until: {args.until}")
        log = Log(LOG_FILE)
        log.write(f"--- autopilot started {datetime.now():%Y-%m-%d %H:%M:%S}, target {until} ---")
        return run(args, prompts, until, log)
    except Stop as stop:
        (log.write if log else print)(f"STOP: {stop.message}")
        return stop.code
    except KeyboardInterrupt:
        (log.write if log else print)("Interrupted. Run this script again to resume.")
        return EXIT_INTERRUPTED
    finally:
        if log is not None:
            log.close()
        lock.release()


if __name__ == "__main__":
    sys.exit(main())