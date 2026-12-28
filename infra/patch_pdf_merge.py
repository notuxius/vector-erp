"""pypdf 7 permits content transforms only on pages owned by a writer."""
from pathlib import Path

path = Path("apps/frappe/frappe/utils/pdf_generator/pdf_merge.py")
source = path.read_text()
before = "\t\tbody_height = body.pages[0].mediabox.top"
assert source.count(before) == 1, "Review PDF writer compatibility patch"
path.write_text(source.replace(before,
    "\t\tbody = PdfWriter(clone_from=body)\n"
    "\t\tif header:\n"
    "\t\t\theader = PdfWriter(clone_from=header)\n" + before))
