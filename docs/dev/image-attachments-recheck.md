# Re-checking image attachments by hand

Deterministic tests cover the pieces (`prepareFiles.spec.ts`, `viewImageTool.spec.ts`). To check the whole path with a real model, locally and on demand:

1. Attach a phone photo of a garment care label (stored with EXIF orientation 6) to a new chat with code and `view_image` on.
2. Ask "Come lavo?".
3. Expect an answer in 5 tool calls or fewer: `view_image` on the attachment's real `/mnt/data/<name>` (shown beside the image in the user message as `[image attached: ...]`), at most a crop or two, no guessed file names, no "crop leaves nothing to show" error, and no scratch crops shown in the chat as files made for the user.

The 0.84.0 transcript that prompted this took 13 calls.
