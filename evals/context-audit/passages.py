"""Split the audit's Markdown and visible HTML into addressable passages."""
from dataclasses import dataclass
from html.parser import HTMLParser
import re

@dataclass(frozen=True)
class Unit:
    text: str
    first: int
    last: int
    kind: str
    section: str

class VisibleHTML(HTMLParser):
    hidden_tags = {"script", "style", "template", "svg", "noscript", "head"}
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden = []
        self.rows = []

    def handle_starttag(self, tag, attrs):
        if tag in self.hidden_tags:
            self.hidden.append(tag)

    def handle_endtag(self, tag):
        if tag in self.hidden_tags and tag in self.hidden:
            self.hidden.pop(len(self.hidden) - 1 - self.hidden[::-1].index(tag))

    def handle_data(self, data):
        if not self.hidden and data.strip():
            line = self.getpos()[0]
            self.rows.append(Unit(data.strip(), line, line + data.count("\n"), "rendered-text", ""))

def markdown(text):
    lines = text.splitlines()
    paragraph = []
    section = ""
    fence = None
    block = []
    def flush():
        if paragraph:
            unit = Unit("\n".join(x[1] for x in paragraph), paragraph[0][0], paragraph[-1][0], "prose", section)
            paragraph.clear()
            return [unit]
        return []
    for n, line in enumerate(lines, 1):
        stripped = line.strip()
        if fence:
            if re.fullmatch(re.escape(fence[0]) + "{" + str(len(fence)) + ",}", stripped):
                if block:
                    yield Unit("\n".join(block), n - len(block), n - 1, "example", section)
                fence = None
                block.clear()
            else:
                block.append(line)
            continue
        begin = re.match(r"^(\x60{3,}|~{3,})", stripped)
        if begin:
            yield from flush()
            fence = begin[1]
        elif not stripped or re.fullmatch(r"[|:\s-]{3,}", stripped):
            yield from flush()
        elif stripped.startswith("#"):
            yield from flush()
            section = stripped.lstrip("#").strip()
            yield Unit(section, n, n, "heading", section)
        elif stripped.startswith("|"):
            yield from flush()
            if n < len(lines) and re.fullmatch(r"[|:\s-]{3,}", lines[n].strip()):
                yield Unit(line, n, n, "table-head", section)
            else:
                # A pipe inside inline code, an escaped pipe or a link destination is not a cell separator.
                start = 0
                for match in re.finditer(r"(\x60+[^\x60]*\x60+|\\\||\]\([^)]*\))|\|", line):
                    if match[1]:
                        continue
                    cell = line[start:match.start()].strip()
                    if cell:
                        yield Unit(cell, n, n, "table-cell", section)
                    start = match.end()
                if line[start:].strip():
                    yield Unit(line[start:].strip(), n, n, "table-cell", section)
        elif re.match(r"^(?:[-*+>]\s|\d+[.)]\s)", stripped):
            yield from flush()
            paragraph.append((n, line))
        else:
            paragraph.append((n, line))
    if block:
        yield Unit("\n".join(block), len(lines) - len(block) + 1, len(lines), "example", section)
    yield from flush()

# Split outside Markdown inline code and destinations. The source line and ordinal preserve a table cell
# together with its row context. Long prose gets a stable line range and claim digest.
BOUNDARY = re.compile(r"(\x60+[^\x60\n]*\x60+|\]\([^\n)]*\)|https?://[^\s)>]+)|[。；！？;]|(?<=[a-zA-Z])\.(?=\s+[A-Z])")
def fragments(unit):
    if unit.kind in {"table-head", "example", "heading"}:
        yield unit
        return
    start = 0
    for match in BOUNDARY.finditer(unit.text):
        if match[1]:
            continue
        part = unit.text[start:match.end()]
        if part.strip():
            first = unit.first + unit.text[:start].count("\n") + len(part) - len(part.lstrip("\n"))
            last = unit.first + unit.text[:match.end()].count("\n")
            yield Unit(part.strip(), min(first, last), last, unit.kind, unit.section)
        start = match.end()
    part = unit.text[start:]
    if part.strip():
        first = unit.first + unit.text[:start].count("\n") + len(part) - len(part.lstrip("\n"))
        yield Unit(part.strip(), min(first, unit.last), unit.last, unit.kind, unit.section)

def normalized(text):
    return re.sub(r"\s+", " ", text).strip()


def iter_passages(path, text):
    if path.lower().endswith(".html"):
        parser = VisibleHTML()
        parser.feed(text)
        blocks = parser.rows
    else:
        blocks = markdown(text)
    for block in blocks:
        yield from fragments(block)
