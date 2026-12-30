"""Render the localized workspace guide from reviewed training-site screenshots."""

import argparse
from pathlib import Path

from pypdf import PdfReader
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

HERE = Path(__file__).resolve().parent
W, H = 1080, 675
BLUE, INK, BODY = "#0064bf", "#102840", "#344f69"
PRODUCT = {"uk": "Вектор ERP", "ru": "Вектор ERP", "en": "Vector ERP"}


TASK_INDEX = 63
TASKS = (64, 67, 57, 68, 50, 47, 49, 69, 62, 66, 59, 65)
TASK_LABEL = {"en": "Tasks", "ru": "Задачи", "uk": "Завдання"}


def read_copy(lang):
    contents, intro, *lines = (HERE / f"{lang}.txt").read_text("utf-8").splitlines()
    pages, groups = [], {}
    for line in lines:
        if line.startswith("# "):
            groups[len(pages) + 2] = line[2:]
        elif line:
            title, text = line.split(" | ", 1)
            pages.append((title, text))
    return contents, intro, groups, pages


def render(lang, images, directory):
    contents, intro, groups, pages = read_copy(lang)
    total = len(pages) + 1
    path = directory / f"Vector-ERP-personalization-{lang}.pdf"
    pdf = Canvas(str(path), pagesize=(W, H), invariant=True, lang=lang, pageCompression=1)
    pdf.setAuthor(PRODUCT[lang])
    pdf.setTitle(f"{PRODUCT[lang]} · " + {"en": "Workspace guide", "ru": "Руководство пользователя",
                                          "uk": "Посібник користувача"}[lang])

    def line(x, y, text, size=18, color=INK, font="Bold", right=False):
        pdf.setFont(font, size)
        pdf.setFillColor(HexColor(color))
        draw = pdf.drawRightString if right else pdf.drawString
        draw(x, H - y, text)

    def header(n, section, title):
        pdf.bookmarkPage(str(n))
        pdf.setFillColor(HexColor("#f0f5fa"))
        pdf.rect(0, 0, W, H, stroke=0, fill=1)
        line(55, 45, PRODUCT[lang], 17)
        line(195, 45, section, 16, BLUE)
        if n > 1:
            if n != TASK_INDEX:
                line(729, 45, TASK_LABEL[lang], 16, BLUE, right=True)
                pdf.linkAbsolute(TASK_LABEL[lang], str(TASK_INDEX), (620, H-58, 745, H-19), thickness=0)
            line(900, 45, contents, 16, BLUE, right=True)
            pdf.linkAbsolute(contents, "1", (760, H-58, 920, H-19), thickness=0)
        line(W-55, 45, f"{n} / {total}", 16, BODY, right=True)
        size = min(35, 960 / pdfmetrics.stringWidth(title, "Bold", 1))
        line(55, 106, title, size)

    header(1, "", contents)
    pdf.addOutlineEntry(contents, "1")
    line(56, 148, intro, 18, BODY, "Regular")
    starts = [*groups, total + 1]
    rows = (len(groups) + 1) // 2
    row_height = min(51, (H - 176 - 35) / rows)
    for index, (first, title) in enumerate(groups.items()):
        x = 55 + 502 * (index // rows)
        y = 176 + (index % rows) * row_height
        last = starts[index+1] - 1
        line(x, y + row_height / 2 + 6, title, 18)
        line(x+465, y + row_height / 2 + 6, str(first) if first == last else f"{first}–{last}", 17, BLUE, right=True)
        pdf.linkAbsolute(title, str(first), (x, H-y-row_height, x+465, H-y), thickness=0)
        pdf.setStrokeColor(HexColor("#c6d6e5"))
        pdf.line(x, H-y-row_height, x+465, H-y-row_height)
    pdf.showPage()

    for n, (title, text) in enumerate(pages, 2):
        if n in groups:
            section = groups[n]
            pdf.addOutlineEntry(section, str(n))
        header(n, section, title)
        pdf.addOutlineEntry(title, str(n), level=1)
        image = ImageReader(str(images / lang / f"{n}.png"))
        width, height = image.getSize()
        portrait = height > width
        side = portrait or n in (64, 70)
        area = 425 if n == 64 else 490 if n == 70 else 525 if portrait else 964
        if n == TASK_INDEX:
            intro = simpleSplit(text, "Regular", 17, area)
            if len(intro) > 4 or not portrait:
                raise ValueError(f"Check task index in {lang}")
            for i, row in enumerate(intro):
                line(55, 148 + i*23, row, 17, BODY, "Regular")
            for i, target in enumerate(TASKS):
                label = pages[target-2][0]
                if pdfmetrics.stringWidth(label, "Regular", 18) > area-50:
                    raise ValueError(f"Shorten {lang} task {label}")
                y = 223 + i*35
                line(55, y+24, label, 18, INK, "Regular")
                line(580, y+24, str(target), 17, BLUE, right=True)
                pdf.linkAbsolute(label, str(target), (55, H-y-35, 580, H-y), thickness=0)
                pdf.setStrokeColor(HexColor("#c6d6e5"))
                pdf.line(55, H-y-35, 580, H-y-35)
            top = 132
        else:
            steps = text.split(" ~ ")
            gutter = 28 if len(steps) > 1 else 0
            y = 176 if n == 64 else 208 if portrait else 148
            for number, step in enumerate(steps, 1):
                if gutter:
                    line(55, y, str(number), 18, BLUE)
                for row in simpleSplit(step, "Regular", 19, area-gutter):
                    line(56+gutter, y, row, 19, BODY, "Regular")
                    y += 26
                if gutter:
                    y += 18 if n == 64 else 6
            if y > (640 if side else 312):
                raise ValueError(f"Shorten {lang} page {n}")
            top = 132 if side else y+5
        max_width = W-110-area-36 if side else 966
        scale = min(max_width/width, (H-top-34)/height)
        w, h = width*scale, height*scale
        x = W-55-(max_width+w)/2 if side else (W-w)/2
        y = 34 + (H-top-34-h)/2
        pdf.setStrokeColor(HexColor("#bdd1e4"))
        pdf.rect(x-1, y-1, w+2, h+2)
        pdf.drawImage(image, x, y, w, h)
        pdf.showPage()
    pdf.save()
    print(path)


def verify(path, lang):
    contents, _, groups, pages = read_copy(lang)
    reader = PdfReader(path)
    assert len(reader.pages) == len(pages) + 1
    assert reader.outline, (lang, "missing bookmarks")
    for n, page in enumerate(reader.pages, 1):
        text = " ".join(page.extract_text().split())
        title = pages[n-2][0] if n > 1 else contents
        assert title in text, (lang, n, title)
        links = [a.get_object() for a in page.get("/Annots", []) if a.get_object()["/Subtype"] == "/Link"]
        destinations = [reader.get_page_number(a["/Dest"][0].get_object()) + 1 for a in links]
        expected = list(groups) if n == 1 else [1, TASK_INDEX]
        if n == TASK_INDEX:
            expected = [1, *TASKS]
            for target in TASKS:
                assert pages[target-2][0] in text, (lang, target)
        assert sorted(destinations) == sorted(expected), (lang, n, destinations)
        if n > 1:
            assert page["/Resources"].get("/XObject"), (lang, n)
    print(lang, len(reader.pages), "pages,", len(groups), "sections, titles and links verified")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--screens", type=Path, help="Omit to check existing editions only")
    parser.add_argument("--languages", nargs="+", choices=PRODUCT, default=list(PRODUCT))
    parser.add_argument("--fonts", type=Path, default=Path("C:/Windows/Fonts"))
    args = parser.parse_args()
    structure = [(list(groups), len(pages)) for _, _, groups, pages in map(read_copy, PRODUCT)]
    if any(item != structure[0] for item in structure):
        raise ValueError("Keep section boundaries and page counts aligned in all three editions")
    if args.screens:
        args.output.mkdir(exist_ok=True, parents=True)
        for name, file in [("Regular", "segoeui.ttf"), ("Bold", "segoeuib.ttf")]:
            pdfmetrics.registerFont(TTFont(name, str(args.fonts / file)))
    for lang in args.languages:
        if args.screens:
            render(lang, args.screens, args.output)
        verify(args.output / f"Vector-ERP-personalization-{lang}.pdf", lang)


if __name__ == "__main__":
    main()
