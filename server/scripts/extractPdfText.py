import io
import json
import sys

from pypdf import PdfReader


def main():
    raw = sys.stdin.buffer.read(10 * 1024 * 1024 + 1)
    if len(raw) > 10 * 1024 * 1024 or not raw.startswith(b"%PDF-"):
        raise ValueError("Upload a valid PDF no larger than 10 MB.")

    reader = PdfReader(io.BytesIO(raw))
    if len(reader.pages) > 50:
        raise ValueError("PDFs may contain no more than 50 pages.")

    sections = []
    for page in reader.pages:
        text = page.extract_text() or ""
        if text.strip():
            sections.append(text.strip())

    fields = reader.get_fields() or {}
    field_lines = []
    for name, field in fields.items():
        if str(field.get("/FT", "")) != "/Tx":
            continue
        value = field.get("/V")
        if value not in (None, "", "/Off"):
            field_lines.append(f"{name}: {value}")
    if field_lines:
        sections = ["\n".join(field_lines)]

    sys.stdout.write(json.dumps({"text": "\n\n".join(sections)}))


if __name__ == "__main__":
    main()
