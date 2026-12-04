# ExifTool Format Matrix — RJ Auto Metadata

> **Purpose**: Declarative ExifTool tag-writing reference capturing exact v3.12.3 embedding sequences to preserve verbatim while fixing pipe deadlocks, missing returns, argument injection, and unsupported-format fallthroughs in v4 (`Sub-Phase 3.2`).

---

## 1. Per-Extension Embedding Matrix

| Extension | Target v4 Profile | Clear-Before-Write Tags | Written Tags & Caps | Legacy Behavior / Defects Fixed in v4 |
| :--- | :--- | :--- | :--- | :--- |
| `.jpg`, `.jpeg`, `.tif`, `.tiff` | `xmp_iptc` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-IPTC:ObjectName=`, `-IPTC:Headline=`, `-IPTC:Caption-Abstract=`, `-IPTC:Keywords=`, `-XMP-photoshop:Headline=`, `-EXIF:ImageDescription=`, `-EXIF:XPTitle=`, `-EXIF:XPSubject=`, `-EXIF:XPKeywords=`, `-EXIF:XPComment=` | `-XMP-dc:Title` (<=200), `-XMP-dc:Description` (<=2000), `-XMP-dc:Subject+=<tag>`, `-IPTC:ObjectName` (<=64), `-IPTC:Headline` (<=200), `-XMP-photoshop:Headline`, `-IPTC:Caption-Abstract` (<=2000), `-IPTC:Keywords+=<tag[:64]>`, `-EXIF:ImageDescription`, `-EXIF:XPComment`, `-Photoshop:IPTCDigest=new` | Preserved for `.jpg`/`.jpeg`, enabled for `.tif`/`.tiff` (`5.11`), and hardened in `5.23` with `IPTCDigest=new` sync, `ImageDescription`/`Headline`/`XPComment` alignment, and stale Windows `XP*` clearing; uses `-@` argfile + `--` (or `-stay_open` stdin without standalone `--`) + bounded timeout. |
| `.psd` | `psd_xmp` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-XMP-photoshop:Headline=`, `-IPTC:ObjectName=`, `-IPTC:Headline=`, `-IPTC:Caption-Abstract=`, `-IPTC:Keywords=` | `-XMP-dc:Title` (<=200), `-XMP-photoshop:Headline` (<=200), `-XMP-dc:Description` (<=2000), `-XMP-dc:Subject+=<tag>`, `-IPTC:ObjectName` (<=64), `-IPTC:Headline` (<=200), `-IPTC:Caption-Abstract` (<=2000), `-IPTC:Keywords+=<tag[:64]>`, `-Photoshop:IPTCDigest=new` | Added in `5.37` for Vecteezy `.psd` compatibility (`8BPS` magic header check + `-m` minor-error retry); requires PSD composite preview (*Maximize Compatibility*) for vision prep and thumbnails. |
| `.ai` | `ai_xmp` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-XMP:Title=`, `-XMP:Description=`, `-XMP:Keywords=`, `-XMP:Subject=`, `-Title=`, `-Description=`, `-Keywords=`, `-Subject=` | `-XMP-dc:Title` (<=200), `-XMP-dc:Description` (<=2000), `-XMP-dc:Subject+=<tag>` | Preserved verbatim; single pass with bounded timeout. |
| `.eps` | `eps_postscript_xmp` | `-PostScript:Title=`, `-PostScript:Subject=`, `-PostScript:Keywords=`, `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-IPTC:ObjectName=`, `-IPTC:Headline=`, `-IPTC:Caption-Abstract=`, `-IPTC:Keywords=`, `-Title=`, `-Subject=`, `-Keywords=` | `-PostScript:Title` (<=160), `-XMP-dc:Title` (<=200), `-IPTC:ObjectName` / `-IPTC:Headline` (<=64), `-XMP-dc:Description` / `-IPTC:Caption-Abstract` (<=2000), `-XMP-dc:Subject+=<tag>`, `-IPTC:Keywords+=<tag[:64]>`, `-PostScript:Keywords` | Refined under `EMBED_PROFILES` without legacy JPEG EXIF tags (`-XPComment`, `-UserComment`, `-ImageDescription`). |
| `.png` | `png_xmp` *(opt-in XMP or `skipped_csv_only`)* | None by default (`skipped_csv_only`) unless opt-in `embed_png_xmp=True` | Optional `-XMP-dc:Title`, `-XMP-dc:Description`, `-XMP-dc:Subject` | Early return when `embed_png_xmp=False`, avoiding legacy empty clear + fallback write. |
| `.mp4`, `.mov` | `video_quicktime_xmp` | `-XMP-dc:Title=`, `-XMP-dc:Description=`, `-XMP-dc:Subject=`, `-XMP:Subject=`, `-XMP:Keywords=`, `-QuickTime:Title=`, `-QuickTime:Description=`, `-ItemList:Title=`, `-ItemList:Comment=`, `-ItemList:Keywords=`, `-Keys:Title=`, `-Keys:Description=`, `-Keys:Keywords=`, `-Microsoft:Category=`, `-Microsoft:Subtitle=`, `-Keywords=`, `-Subject=` | `-XMP-dc:Title` / `-QuickTime:Title` / `-ItemList:Title` / `-Keys:Title` (<=200); `-XMP-dc:Description` / `-QuickTime:Description` / `-ItemList:Comment` / `-Keys:Description` (<=200); list `-XMP-dc:Subject+=<tag>`, `-ItemList:Keywords+=<tag>`, `-Keys:Keywords+=<tag>`, plus semicolon-joined `-Microsoft:Category` | Hardened in `5.23`: removed conflicting comma-joined `-XMP:Subject`/`-Keywords` writes and added QuickTime `ItemList:*`, `Keys:*`, and Windows `Microsoft:Category` tags for Adobe Stock + OS Details parity. |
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

---

## 4. Verified Platform x Format Embedded Metadata Support Matrix

| Format | Adobe Stock | Shutterstock | 123RF | Vecteezy | Depositphotos | MiriCanvas | Windows Explorer `Details` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `.jpg`, `.jpeg`, `.tiff` | Reads `XMP-dc:Title`, `XMP-dc:Subject`, `IPTC:ObjectName`, `IPTC:Keywords` | Reads `IPTC:Caption-Abstract` / `XMP-dc:Description`, `IPTC:Keywords` / `XMP-dc:Subject` (requires synchronized `Photoshop:IPTCDigest`) | Reads IPTC / XMP Title, Caption, Keywords | Reads IPTC / XMP Title, Description, Keywords | Reads IPTC / XMP Title, Description, Keywords | CSV required (`elementName`, `keywords`) | Reads `XMP-dc:Title`, `EXIF:ImageDescription`, `EXIF:XPComment` (`Comments`), `IPTC:Keywords` / `XMP-dc:Subject` (`Tags`) |
| `.psd` | N/A | N/A | N/A | Reads embedded XMP/IPTC (`XMP-dc:Title`, `Description`, `Subject`, `IPTC:Keywords`) + CSV backup | N/A | N/A | Preview-dependent |
| `.png` | Partial native reading; CSV recommended | Limited/unreliable; CSV recommended | CSV / manual recommended | Preview-dependent; CSV recommended | Preview-dependent; CSV recommended | CSV required (`elementName`, `keywords`) | Limited PNG XMP shell display (`png_xmp` opt-in in RJAM) |
| `.eps`, `.ai` | Reads XMP packet; backup CSV recommended | Reads embedded XMP/IPTC on `.eps`; CSV recommended | Uses companion `.jpg` preview or CSV | Backup CSV recommended | Uses companion `.jpg`/`.png` or CSV | CSV required for `.svg` (`elementName`, `keywords`) | N/A |
| `.svg` | Weak/CSV recommended | N/A | Vector `.eps` preferred | CSV recommended | N/A | CSV required (`elementName`, `keywords`) | N/A (CSV-only in RJAM; never spawns ExifTool) |
| `.mp4`, `.mov` | Reads embedded `XMP-dc:Title` + `XMP-dc:Subject` directly | **Does NOT read video embedded metadata — CSV upload required** | **Ignores/unreliable on video — CSV upload required** | **Ignores/unreliable on video — CSV upload required** | **Limited/unreliable on video — CSV upload recommended** | N/A | Reads `ItemList:Title`, `ItemList:Comment` (`Comments`), `Microsoft:Category` semicolon-joined (`Tags`) |
| Other videos (`.mkv`, `.avi`, `.webm`, `.gif`, etc.) | CSV required | CSV required | CSV required | CSV required | CSV required | N/A | CSV-only in RJAM (`skipped_unsupported`) |
