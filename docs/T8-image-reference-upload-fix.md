# T8 训练营图生图参考图上传修复

## Symptom

T8 image-to-image returns invalid_parameter: images must contain public HTTP(S) URLs.

## Cause

The previous code sent local canvas references as data:image URLs. T8 requires public HTTP(S) URLs in the images array. The endpoint /v1/uploads/images returned 404, so another provider upload route cannot be reused.

## Fix

- Upload local /output/ and /assets/ references using the canvas temporary public-hosting channel, then send the resulting HTTP(S) URLs to T8.
- Reuse already-public URLs; omit images when no reference is supplied; allow up to five references.
- Report the failing reference index and upload error.
- Keep T8 ratio conversion unchanged; use supported ratio strings instead of pixel dimensions.

## Limitation

Temporary public links expire. Images are uploaded to public temporary storage before generation.
