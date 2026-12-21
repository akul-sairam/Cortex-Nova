from __future__ import annotations

import argparse
import json
from pathlib import Path

from nlp.json_generator import process_transcript


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert a clinical transcript into traceable structured JSON.")
    parser.add_argument("text", nargs="?", help="Transcript text")
    parser.add_argument("--model", default="d4data/biomedical-ner-all", help="Local or Hugging Face NER model")
    parser.add_argument("--input-file", type=Path)
    parser.add_argument("--output-file", type=Path)
    args = parser.parse_args()

    text = args.text
    if args.input_file:
        text = args.input_file.read_text(encoding="utf-8")
    if not text:
        parser.error("Provide transcript text or --input-file")

    result = process_transcript(text, model_name=args.model)
    rendered = json.dumps(result, indent=2)
    if args.output_file:
        args.output_file.write_text(rendered, encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()

