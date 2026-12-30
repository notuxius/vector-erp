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
    for index, (first, title) in enumerate(groups.items()):
        x = 55 + 502 * (index // rows)
        y = 184 + (index % rows) * 57
        last = starts[index+1] - 1
        line(x, y+33, title, 18)
        line(x+465, y+33, str(first) if first == last else f"{first}–{last}", 17, BLUE, right=True)
        pdf.linkAbsolute(title, str(first), (x, H-y-55, x+465, H-y), thickness=0)
        pdf.setStrokeColor(HexColor("#c6d6e5"))
        pdf.line(x, H-y-55, x+465, H-y-55)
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
        area = 525 if portrait else 964
        lines = simpleSplit(text, "Regular", 19, area)
        if len(lines) > (12 if portrait else 4):
            raise ValueError(f"Shorten {lang} page {n}")
        for index, row in enumerate(lines):
            line(56, (208 if portrait else 148) + index*26, row, 19, BODY, "Regular")
        top = 132 if portrait else 153 + len(lines)*26
        scale = min((350 if portrait else 966)/width, (H-top-34)/height)
        w, h = width*scale, height*scale
        x = 800-w/2 if portrait else (W-w)/2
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
        assert sorted(destinations) == (list(groups) if n == 1 else [1]), (lang, n, destinations)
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
