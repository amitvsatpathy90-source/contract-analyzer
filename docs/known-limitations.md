# Known limitations

| Limitation | Impact | Planned fix |
|---|---|---|
| Upload buffered in web memory, 25 MB limit | Large contracts rejected | Direct-to-S3 upload |
| No OCR | Scanned pages not searchable | Textract OCR |
| Hindi handwriting unsupported by OCR | Needs manual reading | Lawyer review flag |
| Retrieval scores every chunk in memory | Slow on large documents | Indexed search |
| English questions do not match Hindi text | Missed evidence | Cross-language retrieval, not yet designed |
| Auth and membership tables lack row-level security | Injection could cross firms | Not yet scheduled |
| No password reset or email delivery | Operator support needed | SaaS operations |
| Not deployed in India | No real client data | India deployment |
