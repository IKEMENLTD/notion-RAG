#!/usr/bin/env python3
"""
build_docx.py
IMPLEMENTATION_MANUAL.md を Word docx 形式に変換する。

Usage:
    cd tldv-knowledge-sync
    python scripts/build_docx.py

Output:
    docs/docx/IMPLEMENTATION_MANUAL.docx
"""

import os
import re
import sys
from pathlib import Path

try:
    from docx import Document
    from docx.shared import Pt, RGBColor, Inches, Cm
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.enum.style import WD_STYLE_TYPE
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement
except ImportError:
    print("ERROR: python-docx not installed. Run: pip install python-docx")
    sys.exit(1)


REPO_ROOT = Path(__file__).parent.parent
MD_PATH = REPO_ROOT / "docs" / "IMPLEMENTATION_MANUAL.md"
OUT_DIR = REPO_ROOT / "docs" / "docx"
OUT_PATH = OUT_DIR / "IMPLEMENTATION_MANUAL.docx"


def setup_styles(doc):
    """ドキュメント全体のフォント/見出しスタイル設定"""
    styles = doc.styles
    # Normal (body text)
    normal = styles["Normal"]
    normal.font.name = "Yu Gothic"  # 日本語フォント
    normal.font.size = Pt(10)
    # Heading 1 (大章)
    h1 = styles["Heading 1"]
    h1.font.name = "Yu Gothic"
    h1.font.size = Pt(20)
    h1.font.bold = True
    h1.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
    # Heading 2 (Phase)
    h2 = styles["Heading 2"]
    h2.font.name = "Yu Gothic"
    h2.font.size = Pt(16)
    h2.font.bold = True
    h2.font.color.rgb = RGBColor(0x2E, 0x74, 0xB5)
    # Heading 3 (サブ)
    h3 = styles["Heading 3"]
    h3.font.name = "Yu Gothic"
    h3.font.size = Pt(13)
    h3.font.bold = True
    h3.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
    # Heading 4
    h4 = styles["Heading 4"]
    h4.font.name = "Yu Gothic"
    h4.font.size = Pt(11)
    h4.font.bold = True
    # 東アジア言語フォント
    for style in [normal, h1, h2, h3, h4]:
        rpr = style.element.get_or_add_rPr()
        rfonts = rpr.find(qn("w:rFonts"))
        if rfonts is None:
            rfonts = OxmlElement("w:rFonts")
            rpr.append(rfonts)
        rfonts.set(qn("w:eastAsia"), "Yu Gothic")
        rfonts.set(qn("w:ascii"), "Yu Gothic")
        rfonts.set(qn("w:hAnsi"), "Yu Gothic")


def add_code_paragraph(doc, text):
    """コードブロック用パラグラフ"""
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.font.name = "Consolas"
    run.font.size = Pt(9)
    rpr = run.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), "Consolas")
    rfonts.set(qn("w:hAnsi"), "Consolas")
    # 背景色グレー
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), "F2F2F2")
    p_pr = p.paragraph_format.element.get_or_add_pPr()
    p_pr.append(shd)
    return p


def parse_markdown_table(lines, start_idx):
    """簡易Markdown table parser。返り: (rows[][], next_idx)"""
    rows = []
    i = start_idx
    while i < len(lines) and lines[i].strip().startswith("|"):
        line = lines[i].strip()
        # separator row skip
        if re.match(r"^\|[\s\-:\|]+\|?$", line):
            i += 1
            continue
        cells = [c.strip() for c in line.strip("|").split("|")]
        rows.append(cells)
        i += 1
    return rows, i


def add_table_from_rows(doc, rows):
    if not rows:
        return
    n_cols = max(len(r) for r in rows)
    table = doc.add_table(rows=len(rows), cols=n_cols)
    table.style = "Light Grid Accent 1"
    for r_idx, row in enumerate(rows):
        for c_idx in range(n_cols):
            cell = table.rows[r_idx].cells[c_idx]
            text = row[c_idx] if c_idx < len(row) else ""
            cell.text = text
            # ヘッダ行太字
            if r_idx == 0:
                for p in cell.paragraphs:
                    for run in p.runs:
                        run.bold = True


def md_to_docx(md_content):
    doc = Document()
    setup_styles(doc)

    # 表紙
    title = doc.add_paragraph()
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = title.add_run("tl:dv → Notion 会議ナレッジ自動同期システム")
    run.font.size = Pt(22)
    run.font.bold = True
    run.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)

    subtitle = doc.add_paragraph()
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sub_run = subtitle.add_run("実装マニュアル v3.0")
    sub_run.font.size = Pt(14)

    doc.add_paragraph()  # spacing
    doc.add_page_break()

    lines = md_content.split("\n")
    i = 0
    in_code_block = False
    code_lines = []

    while i < len(lines):
        line = lines[i]
        stripped = line.rstrip()

        # Code block
        if stripped.startswith("```"):
            if not in_code_block:
                in_code_block = True
                code_lines = []
            else:
                in_code_block = False
                add_code_paragraph(doc, "\n".join(code_lines))
                code_lines = []
            i += 1
            continue

        if in_code_block:
            code_lines.append(line)
            i += 1
            continue

        # HTML comments skip
        if stripped.startswith("<!--") and stripped.endswith("-->"):
            i += 1
            continue

        # Horizontal rule
        if stripped in ("---", "***", "___"):
            doc.add_paragraph("─" * 40)
            i += 1
            continue

        # Headings
        if stripped.startswith("# "):
            doc.add_heading(stripped[2:], level=1)
            i += 1
            continue
        if stripped.startswith("## "):
            doc.add_heading(stripped[3:], level=2)
            i += 1
            continue
        if stripped.startswith("### "):
            doc.add_heading(stripped[4:], level=3)
            i += 1
            continue
        if stripped.startswith("#### "):
            doc.add_heading(stripped[5:], level=4)
            i += 1
            continue

        # Table
        if stripped.startswith("|") and "|" in stripped[1:]:
            rows, next_i = parse_markdown_table(lines, i)
            add_table_from_rows(doc, rows)
            i = next_i
            continue

        # List items
        if re.match(r"^\s*[-*]\s+", stripped):
            content = re.sub(r"^\s*[-*]\s+", "", stripped)
            p = doc.add_paragraph(content, style="List Bullet")
            i += 1
            continue
        if re.match(r"^\s*\d+\.\s+", stripped):
            content = re.sub(r"^\s*\d+\.\s+", "", stripped)
            p = doc.add_paragraph(content, style="List Number")
            i += 1
            continue

        # Empty line
        if not stripped:
            i += 1
            continue

        # Blockquote
        if stripped.startswith("> "):
            p = doc.add_paragraph()
            run = p.add_run(stripped[2:])
            run.italic = True
            run.font.color.rgb = RGBColor(0x60, 0x60, 0x60)
            i += 1
            continue

        # Regular paragraph with inline formatting
        p = doc.add_paragraph()
        parse_inline(p, stripped)
        i += 1

    return doc


def parse_inline(paragraph, text):
    """inline **bold**, *italic*, `code`, [link](url) を簡易処理"""
    # Simple tokenizer
    pattern = re.compile(r"(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))")
    pos = 0
    for match in pattern.finditer(text):
        # preceding plain text
        if match.start() > pos:
            paragraph.add_run(text[pos:match.start()])
        tok = match.group(0)
        if tok.startswith("**"):
            run = paragraph.add_run(tok[2:-2])
            run.bold = True
        elif tok.startswith("*"):
            run = paragraph.add_run(tok[1:-1])
            run.italic = True
        elif tok.startswith("`"):
            run = paragraph.add_run(tok[1:-1])
            run.font.name = "Consolas"
            run.font.size = Pt(9)
            run.font.color.rgb = RGBColor(0xC7, 0x25, 0x4E)
        elif tok.startswith("["):
            m = re.match(r"\[([^\]]+)\]\(([^)]+)\)", tok)
            if m:
                run = paragraph.add_run(m.group(1))
                run.font.color.rgb = RGBColor(0x2E, 0x74, 0xB5)
                run.underline = True
        pos = match.end()
    if pos < len(text):
        paragraph.add_run(text[pos:])


def main():
    if not MD_PATH.exists():
        print(f"ERROR: {MD_PATH} not found")
        sys.exit(1)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    md_content = MD_PATH.read_text(encoding="utf-8")
    print(f"Read {MD_PATH} ({len(md_content)} chars, {md_content.count(chr(10))} lines)")
    doc = md_to_docx(md_content)
    doc.save(str(OUT_PATH))
    print(f"Wrote {OUT_PATH}")


if __name__ == "__main__":
    main()
