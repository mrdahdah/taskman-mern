"""Rewrites the PDF document information: no tool names.

Usage: set_metadata.py <pdf>, with PDF_TITLE and PDF_AUTHOR in the environment.
"""
import os
import sys
import tempfile

from pypdf import PdfReader, PdfWriter


def main() -> None:
    path = os.path.abspath(sys.argv[1])
    title = os.environ["PDF_TITLE"]
    author = os.environ["PDF_AUTHOR"]

    writer = PdfWriter()
    writer.append(PdfReader(path))
    writer.add_metadata({
        "/Title": title,
        "/Author": author,
        "/Creator": author,
        "/Producer": author,
        "/Subject": "ISO/IEC 25010 product quality evidence",
        "/Keywords": "",
    })

    # Write to a uniquely named file next to the PDF, then replace it atomically
    handle, temporary = tempfile.mkstemp(suffix=".pdf", dir=os.path.dirname(path))
    try:
        with os.fdopen(handle, "wb") as out:
            writer.write(out)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)

    check = PdfReader(path)
    print({key: str(value) for key, value in check.metadata.items()}, "pages:", len(check.pages))


if __name__ == "__main__":
    main()
