# ExifTool Format Matrix — RJ Auto Metadata

> **Purpose**: Declarative ExifTool tag-writing reference capturing exact v3.12.3 embedding sequences to preserve verbatim while fixing pipe deadlocks, missing returns, argument injection, and unsupported-format fallthroughs in v4 (`Sub-Phase 3.2`).

---

## 1. Per-Extension Embedding Matrix

| Extension | Target v4 Profile | Clear-Before-Write Tags | Written Tags & Caps | Legacy Behavior / Defects Fixed in v4 |
| :--- | :--- | :--- | :--- | :--- |
| `.jpg`, `.jpeg`, `.tif`, `.tiff` | `xmp_iptc` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-IPTC:ObjectName=`, `-IPTC:Caption-Abstract=`, `-IPTC:Keywords=` | `-XMP-dc:Title` (<=200), `-XMP-dc:Description` (<=2000), `-XMP-dc:Subject+=<tag>`, `-IPTC:ObjectName` (<=64), `-IPTC:Caption-Abstract` (<=2000), `-IPTC:Keywords+=<tag[:64]>` | Preserved for `.jpg`/`.jpeg` and enabled for `.tif`/`.tiff` in Sub-Phase `5.11`; uses `-@` argfile + `--` (or `-stay_open` stdin without standalone `--`) + bounded timeout. |
| `.ai` | `ai_xmp` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-XMP:Title=`, `-XMP:Description=`, `-XMP:Keywords=`, `-XMP:Subject=`, `-Title=`, `-Description=`, `-Keywords=`, `-Subject=` | `-XMP-dc:Title` (<=200), `-XMP-dc:Description` (<=2000), `-XMP-dc:Subject+=<tag>` | Preserved verbatim; single pass with bounded timeout. |
| `.eps` | `eps_postscript_xmp` | `-PostScript:Title=`, `-PostScript:Subject=`, `-PostScript:Keywords=`, `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-IPTC:ObjectName=`, `-IPTC:Headline=`, `-IPTC:Caption-Abstract=`, `-IPTC:Keywords=`, `-Title=`, `-Subject=`, `-Keywords=` | `-PostScript:Title` (<=160), `-XMP-dc:Title` (<=200), `-IPTC:ObjectName` / `-IPTC:Headline` (<=64), `-XMP-dc:Description` / `-IPTC:Caption-Abstract` (<=2000), `-XMP-dc:Subject+=<tag>`, `-IPTC:Keywords+=<tag[:64]>`, `-PostScript:Keywords` | Refined under `EMBED_PROFILES` without legacy JPEG EXIF tags (`-XPComment`, `-UserComment`, `-ImageDescription`). |
| `.png` | `png_xmp` *(opt-in XMP or `skipped_csv_only`)* | None by default (`skipped_csv_only`) unless opt-in `embed_png_xmp=True` | Optional `-XMP-dc:Title`, `-XMP-dc:Description`, `-XMP-dc:Subject` | Early return when `embed_png_xmp=False`, avoiding legacy empty clear + fallback write. |
| `.mp4`, `.mov` | `video_quicktime_xmp` | `-Keywords=`, `-Subject=`, `-XMP-dc:Subject=`, `-XMP:Subject=`, `-XMP:Keywords=` | `-Title`, `-XMP:Title`, `-XMP-dc:Title`, `-QuickTime:Title` (<=200); `-Description`, `-XMP:Description`, `-XMP-dc:Description`, `-Comment`, `-QuickTime:Description` (<=200); comma-joined `-Keywords`, `-Subject`, `-XMP:Keywords`, `-XMP:Subject` plus `-XMP-dc:Subject+=<tag>` | Fixed missing `return` in minimal fallback and removed hardcoded `[:49]` tag cap. |
| `.svg`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, `.3gp` | `skipped_unsupported` | None (never spawn ExifTool) | None (CSV-only metadata; `.gif` vision prep uses FFmpeg with Pillow fallback) | Explicit `supported=False` profiles added for `.mpg`, `.m2ts`, `.asf`, `.dv`, and `.gif` in Sub-Phase `5.11` so ExifTool is never spawned. |
| `.dng`, `.cr2`, `.cr3`, `.nef`, `.arw` | Out of v4 stock upload scope *(falls back to `_UNSUPPORTED_PROFILE`)* | N/A | N/A | Returns `skipped_unsupported` cleanly without spawning ExifTool. |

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
- **Argfiles & End-of-Options**: Always pass `-charset UTF8`, `-codedcharacterset=utf8`, `-overwrite_original`, and `-@` UTF-8 argfiles with `--` in one-shot `_run_exiftool_argfile()` (so filenames starting with `-` cannot inject ExifTool flags and >49 keywords never exceed Windows command-line limits). In persistent `ExifToolWorker` (`-stay_open True -@ -`) stdin mode, filter standalone `"--"` lines before `-execute<N>` (all target paths are pre-resolved absolute paths) so ExifTool parses `-execute<N>` cleanly instead of hanging until timeout.
- **Pipe-Safe Timeouts & Cancellation**: Replace `Popen.poll()` spin loops with bounded `asyncio.wait_for(..., timeout=...)` / `communicate(timeout=...)` and explicit process-tree termination on cancel.
- **Pre-EXIF `inject_keywords`**: Merge user-injected keywords into `metadata["tags"]` **before** calling `exif_service` so embedded EXIF/XMP/IPTC tags match CSV exports.
