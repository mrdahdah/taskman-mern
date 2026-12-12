"""Rewrites the PDF document information: no tool names. Usage: set_metadata.py <pdf>; PDF_TITLE and PDF_AUTHOR in the environment"""
import sys
from pypdf import PdfReader, PdfWriter

import os
path = sys.argv[1]
title = os.environ["PDF_TITLE"]
author = os.environ["PDF_AUTHOR"]
reader = PdfReader(path)
writer = PdfWriter()
writer.append(reader)
writer.add_metadata({"/Title": title, "/Author": author, "/Creator": author, "/Producer": author, "/Subject": "ISO/IEC 25010 product quality evidence", "/Keywords": ""})
with open(path + ".tmp", "wb") as f:
    writer.write(f)
import os
os.replace(path + ".tmp", path)
check = PdfReader(path)
print({k: str(v) for k, v in check.metadata.items()}, "pages:", len(check.pages))
