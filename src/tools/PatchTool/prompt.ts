export const PATCH_TOOL_PROMPT = `Use the Patch tool to edit files with a compact patch language. It applies add, delete, update and move operations across one or more files in a single call.

The patch language is a stripped-down, file-oriented diff format:

*** Begin Patch
[ one or more file sections ]
*** End Patch

Each operation starts with one of three headers:

*** Add File: <path> - create a new file. Every following line is prefixed with +.
*** Delete File: <path> - remove an existing file. Nothing follows.
*** Update File: <path> - patch an existing file in place (optionally with a rename).

Example:

*** Begin Patch
*** Add File: hello.txt
+Hello world
*** Update File: src/app.py
*** Move to: src/main.py
@@ def greet():
-print("Hi")
+print("Hello, world!")
*** Delete File: obsolete.txt
*** End Patch

Rules:
- Start with *** Begin Patch and end with *** End Patch.
- Every added line in an Add or Update hunk must start with +, removed lines with -, and context lines with a space.
- Update hunks use @@ or @@ <context> markers to locate each change. Context lines may match with trailing whitespace or quote differences, but include enough unique context to locate the spot.
- *** Move to: <new path> renames the updated file.
- *** End of File anchors a hunk to the end of the file.
- Files you update or delete must already exist and have been read with the Read tool.
- Prefer one Patch call for related edits instead of many Edit calls. All hunks are validated before any file is written; if a hunk fails, the patch is rejected.`
