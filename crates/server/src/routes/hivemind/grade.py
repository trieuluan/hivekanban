"""Single expression grader. The harness never imports or executes a submitted program."""
import ast
import sys

cases = [
    [(-5, 0), (0, 0), (9, 9), (10, 10), (77, 10)],
    [(-12, 2), (0, 1), (10, 2), (98989, 5)],
    [(-5, -2), (0, 0), (3, 2), (10, 5), (27, 14)],
]
ops = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.USub, ast.UAdd, ast.Add,
       ast.Sub, ast.Mult, ast.FloorDiv, ast.Mod, ast.Constant, ast.Name,
       ast.Load, ast.Call, ast.IfExp, ast.Compare, ast.Lt, ast.LtE, ast.Eq,
       ast.Gt, ast.GtE, ast.NotEq)
functions = dict(min=min, max=max, abs=abs, len=len, str=str, int=int)
try:
    text = sys.stdin.read(512).strip()
    if text.startswith("```") and text.endswith("```"):
        text = "\n".join(text.splitlines()[1:-1]).strip()
    tree = ast.parse(text, mode="eval")
    for node in ast.walk(tree):
        if not isinstance(node, ops):
            raise ValueError
        if isinstance(node, ast.Constant) and type(node.value) is not int:
            raise ValueError
        if isinstance(node, ast.Call) and (not isinstance(node.func, ast.Name)
                                           or node.func.id not in functions):
            raise ValueError
    expr = compile(tree, "<candidate>", "eval")
    for x, expected in cases[int(sys.argv[1])]:
        result = eval(expr, {"__builtins__": {}}, dict(functions, x=x))
        if type(result) is not int or result != expected:
            raise ValueError
except Exception:
    sys.exit(42)
