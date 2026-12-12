"""Rewrites the PDF document information: no tool names.

Usage: set_metadata.py <pdf>, with PDF_TITLE and PDF_AUTHOR in the environment.
"""
import os
import sys
import tempfile
from pathlib import Path

from pypdf import PdfReader, PdfWriter


DOCS_DIR = Path(__file__).resolve().parents[3] / "docs"


def checked_pdf_path(argument: str) -> str:
    """Resolve the CLI argument and accept only a .pdf file inside the repository docs/ directory."""
    resolved = Path(argument).resolve()
    if resolved.suffix.lower() != ".pdf" or not resolved.is_relative_to(DOCS_DIR):
        sys.exit(f"refusing {argument}: expected a .pdf inside {DOCS_DIR}")
    return str(resolved)


def main() -> None:
    path = checked_pdf_path(sys.argv[1])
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
