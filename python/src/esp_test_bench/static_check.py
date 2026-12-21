"""Checks a test's source against the Arrange / Act / Assert rules before it runs.

The runtime catches the same mistakes, but only when the bench has booted and
the test has run up to them. Read from the source, they show at once, for
every test, without starting an engine:

- the bench is used only as `with bench.arrange() as given:`, `act() as when:`
  and `assert_() as then:`; passed to a helper or touched outside the blocks,
  it is rejected;
- the blocks come in order, Arrange at most once, then Act and Assert, a
  second Act only with @multi_act(reason=...), and they do not nest;
- a phase object is used only inside its own block, and not for a member of
  another phase (`then.run_for`, `given.run_until`, `when.boot`).
"""

from __future__ import annotations

import ast
import inspect
import textwrap
from dataclasses import dataclass
from typing import Any, Callable

PHASE_METHODS = {"arrange": "arrange", "act": "act", "assert_": "assert"}
PHASE_ONLY = {"boot": "arrange", "run_for": "act", "run_until": "act"}


@dataclass
class Problem:
    line: int
    message: str

    def __str__(self) -> str:
        return f"line {self.line}: {self.message}"


def check_function(function: Callable[..., Any], bench_names: set[str], multi_act: bool) -> list[Problem]:
    """Problems in `function`'s source; `bench_names` are its @bench parameters."""
    try:
        source = textwrap.dedent(inspect.getsource(function))
        _, first_line = inspect.getsourcelines(function)
    except (OSError, TypeError):
        return []  # no source (generated tests): the runtime checks still apply
    tree = ast.parse(source)
    node = tree.body[0]
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return []
    checker = _Checker(bench_names, multi_act, first_line - 1)
    checker.check_body(node.body)
    checker.finish(node)
    return checker.problems


class _Checker:
    def __init__(self, bench_names: set[str], multi_act: bool, offset: int):
        self.bench_names = bench_names
        self.multi_act = multi_act
        self.offset = offset
        self.problems: list[Problem] = []
        self.sequence: list[str] = []
        #: phase variable name -> its phase, while its block is open
        self.open_phases: dict[str, str] = {}
        #: phase variables whose block has closed
        self.closed_phases: dict[str, str] = {}

    def problem(self, node: ast.AST, message: str) -> None:
        self.problems.append(Problem(getattr(node, "lineno", 0) + self.offset, message))

    # --- statements

    def check_body(self, body: list[ast.stmt]) -> None:
        for statement in body:
            if isinstance(statement, (ast.With, ast.AsyncWith)):
                self.check_with(statement)
            elif isinstance(statement, (ast.For, ast.AsyncFor, ast.While, ast.If, ast.Try)):
                # Compound statements may hold phase blocks: check their headers, then their bodies.
                for header in ("target", "iter", "test"):
                    if hasattr(statement, header):
                        self.check_node(getattr(statement, header))
                for block in ("body", "orelse", "finalbody"):
                    self.check_body(getattr(statement, block, []))
                for handler in getattr(statement, "handlers", []):
                    if handler.type is not None:
                        self.check_node(handler.type)
                    self.check_body(handler.body)
            else:
                self.check_node(statement)

    def check_with(self, node: ast.With | ast.AsyncWith) -> None:
        phases = [(item, self.phase_of(item.context_expr)) for item in node.items]
        phase_items = [(item, phase) for item, phase in phases if phase]
        for item, phase in phases:
            if not phase:
                self.check_node(item.context_expr)
                if item.optional_vars is not None:
                    self.check_node(item.optional_vars)
        if not phase_items:
            self.check_body(node.body)
            return
        if len(phase_items) > 1:
            self.problem(node, "one phase per with block")
        item, phase = phase_items[0]
        if self.open_phases:
            self.problem(node, f"{phase} cannot open inside {next(iter(self.open_phases.values()))}")
        self.enter(node, phase)
        name = item.optional_vars.id if isinstance(item.optional_vars, ast.Name) else None
        if name:
            self.open_phases[name] = phase
        self.check_body(node.body)
        if name:
            self.open_phases.pop(name, None)
            self.closed_phases[name] = phase

    def phase_of(self, expr: ast.expr) -> str | None:
        """'arrange' for `bench.arrange()` and so on; None for anything else."""
        if (isinstance(expr, ast.Call) and isinstance(expr.func, ast.Attribute)
                and isinstance(expr.func.value, ast.Name) and expr.func.value.id in self.bench_names
                and expr.func.attr in PHASE_METHODS and not expr.args and not expr.keywords):
            return PHASE_METHODS[expr.func.attr]
        return None

    def enter(self, node: ast.AST, phase: str) -> None:
        last = self.sequence[-1] if self.sequence else None
        allowed = {
            None: {"arrange", "act"},
            "arrange": {"act"},
            "act": {"assert"},
            "assert": {"act"} if self.multi_act else set(),
        }[last]
        if phase not in allowed:
            if phase == "assert" and "act" not in self.sequence:
                self.problem(node, "assert needs an act before it")
            elif phase in self.sequence:
                hint = ' (mark the test @multi_act(reason="...") to allow several Acts)' if phase == "act" else ""
                self.problem(node, f"{phase} appears twice{hint}")
            else:
                self.problem(node, f"{phase} cannot come after {last}")
        self.sequence.append(phase)

    def finish(self, function: ast.AST) -> None:
        if "assert" not in self.sequence:
            self.problem(function, "the test has no assert block")

    # --- expressions

    def check_node(self, node: ast.AST) -> None:
        for child in ast.walk(node):
            if isinstance(child, ast.Name) and isinstance(child.ctx, ast.Load):
                self.check_name(child)
            elif isinstance(child, ast.Attribute) and isinstance(child.value, ast.Name):
                self.check_member(child)

    def check_name(self, node: ast.Name) -> None:
        if node.id in self.bench_names:
            self.problem(node, f"{node.id} is used outside a phase; the bench is only opened as "
                               f"`with {node.id}.arrange() / act() / assert_() as ...:`")
        elif node.id in self.closed_phases and node.id not in self.open_phases:
            self.problem(node, f"{node.id} is used after its {self.closed_phases[node.id]} block ended")

    def check_member(self, node: ast.Attribute) -> None:
        name = node.value.id  # type: ignore[union-attr]
        phase = self.open_phases.get(name)
        owner = PHASE_ONLY.get(node.attr)
        if phase and owner and owner != phase:
            self.problem(node, f"{name}.{node.attr} belongs to {owner}, not {phase}")
