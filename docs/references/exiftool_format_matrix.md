# ExifTool Format Matrix — RJ Auto Metadata

> **Purpose**: Declarative ExifTool tag-writing reference capturing exact v3.12.3 embedding sequences to preserve verbatim while fixing pipe deadlocks, missing returns, argument injection, and unsupported-format fallthroughs in v4 (`Sub-Phase 3.2`).

---

## 1. Per-Extension Embedding Matrix

| Extension | Target v4 Profile | Clear-Before-Write Tags | Written Tags & Caps | Legacy Behavior / Defects Fixed in v4 |
| :--- | :--- | :--- | :--- | :--- |
| `.jpg`, `.jpeg` | `xmp_first` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-IPTC:ObjectName=`, `-IPTC:Caption-Abstract=`, `-IPTC:Keywords=` | `-XMP-dc:Title` (<=200), `-XMP-dc:Description` (<=2000), `-XMP-dc:Subject+=<tag>`, `-IPTC:ObjectName` (<=64), `-IPTC:Caption-Abstract` (<=2000), `-IPTC:Keywords+=<tag[:64]>` | Preserved verbatim; switch to `-@` argfile + `--` + bounded timeout. |
| `.ai` | `xmp_only` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-XMP:Title=`, `-XMP:Description=`, `-XMP:Keywords=`, `-XMP:Subject=`, `-Title=`, `-Description=`, `-Keywords=`, `-Subject=` | `-XMP-dc:Title` (<=200), `-XMP-dc:Description` (<=2000), `-XMP-dc:Subject+=<tag>` | Preserved verbatim; single pass with `--` + timeout. |
| `.eps` | `eps_simple` | `-Title=`, `-ObjectName=`, `-Keywords=`, `-Subject=`, `-XPComment=`, `-UserComment=`, `-ImageDescription=`, `-IPTC:Headline=`, `-IPTC:Caption-Abstract=`, `-PostScript:Title=`, `-PostScript:Subject=`, `-PostScript:Keywords=` | `-Title` / `-ObjectName` (<=160), `-IPTC:Headline` (<=64), `-XPComment` / `-UserComment` / `-ImageDescription` (<=2000), `-IPTC:Caption-Abstract` (<=2000), `-Keywords+=<tag>`, `-Subject+=<tag>` | Legacy cleared/wrote JPEG EXIF tags (`-XPComment`, `-UserComment`) onto EPS; refine safely under `EMBED_PROFILES` while maintaining stock portal parity. |
| `.png` | `csv_only` *(or opt-in `xmp_only`)* | None by default (`skipped_unsupported` / `csv_only`) unless opt-in PNG XMP enabled | Optional `-XMP-dc:Title`, `-XMP-dc:Description`, `-XMP-dc:Subject` | Legacy marked `.png` `not_supported` but lacked an early return, executing empty clear + fallback XMP write. |
| `.mp4`, `.mov` | `video_xmp` | `-Keywords=`, `-Subject=` | `-Title`, `-XMP:Title`, `-QuickTime:Title`, `-IPTC:Title` (<=200); `-Description`, `-XMP:Description`, `-Comment`, `-QuickTime:Description`, `-IPTC:Description` (<=200); comma-joined `-Keywords`, `-Subject`, `-XMP:Keywords`, `-XMP:Subject` | Legacy `_try_minimal_video_metadata()` omitted `return` on completion (`TypeError` in `video_processing.py`) and clamped tags to `[:49]` regardless of `keyword_count`. |
| `.svg`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.3gp` | `skipped_unsupported` | None (never spawn ExifTool) | None | Legacy `.svg` fell through `not_supported` into failing ExifTool subprocesses; `.avi` falsely tried writing. |
| `.tif`, `.tiff`, `.dng`, `.cr2`, `.cr3`, `.nef`, `.arw` | Out of v4 stock upload scope *(unless explicitly enabled with valid tag maps)* | N/A | N/A | Legacy defined `strategy='xmp_first'` with empty `'tags': {}`, falsely reporting `exif_ok` with zero tag arguments. |

---

## 2. Text Sanitization Rules (Copy-Verbatim Invariants)

1. **`smart_truncate_title_for_metadata(title, max_length=200)`**:
   - Collapses `[\r\n\t]+` and `\s+` to single space, replaces `:` with ` -`, strips `[^\w\s\-\.\,]`.
   - When `len <= max_length` and `< max_length` without trailing `.`, appends `.`.
   - When `len > max_length`, legacy slices `[:max_length]` and truncates at `rfind('.')`; Phase 2/3 `smartClamp` adds minimum sentence length threshold (`> max_length * 0.6`) to prevent `"Dr."` truncation bugs.
2. **`sanitize_metadata_text(text, max_length)`**:
   - Same character normalization (`:` -> ` -`, strips `[^\w\s\-\.\,]`), capped at `2000` (images) or `200` (video).
3. **`sanitize_keyword(keyword)`**:
   - Strips `[^\w\s]` (preserving internal spaces for multi-word keywords), trims and caps at `64` chars (`None` if empty).

---

## 3. Subprocess & Security Requirements (v4)

- **No Cross-Layer Coupling**: Zero imports of `sqlalchemy` or AI modules (`gemini_api`).
- **Argfiles & End-of-Options**: Always pass `-charset UTF8`, `-codedcharacterset=utf8`, `-overwrite_original`, `--`, or `-@` UTF-8 argfiles so filenames starting with `-` cannot inject ExifTool flags and >49 keywords never exceed Windows command-line limits.
- **Pipe-Safe Timeouts & Cancellation**: Replace `Popen.poll()` spin loops with bounded `asyncio.wait_for(..., timeout=...)` / `communicate(timeout=...)` and explicit process-tree termination on cancel.
- **Pre-EXIF `inject_keywords`**: Merge user-injected keywords into `metadata["tags"]` **before** calling `exif_service` so embedded EXIF/XMP/IPTC tags match CSV exports.
