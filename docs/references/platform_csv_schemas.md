# Platform CSV Schemas & Category Reference — RJ Auto Metadata

> **Purpose**: Authoritative compatibility reference for all 6 supported microstock CSV export platforms, Depositphotos official web format rules, and `RJ_AIO_Metadata`-aligned Adobe Stock and Shutterstock category sets.

---

## 1. Platform CSV Export Matrix

> [!NOTE]
> Default CSV exports resolve via `resolve_csv_output_dir()` to `<Output Folder>/output_csv/<filename>` unless an explicit override directory is supplied.

| Platform | Output File | Header Row (Exact) | Quoting & Field Rules | Addendum 5 Schema & Filter Rules |
| :--- | :--- | :--- | :--- | :--- |
| **Adobe Stock** | `adobe_stock_export.csv` | `Filename,Title,Keywords,Category,Releases` | `csv.writer` (`QUOTE_MINIMAL`); `Title` <= 200 chars, keeps `:`, ends with `.`; max **49** keywords; `Category` numeric ID (`"1"`..`"21"`); `Releases` from `platform_meta` (default `""`). | Supports `.ai`, `.eps`, `.svg`, `.jpg`, `.jpeg`, `.png`, `.mov`, `.mp4`, `.mpg`, `.mpeg`. |
| **Shutterstock** | `shutterstock_export.csv` | `Filename,Description,Keywords,Categories,Editorial,Mature content,illustration` | `csv.writer` (`QUOTE_MINIMAL`); `Description` <= 200 chars (prepends `"{City, State / Country} - {Month Day Year}: "` idempotently during export when `Editorial="yes"` with valid location/date); max **50** keywords; `Categories` uses v4 canonical **26 Image / 19 Video** set (`'Arts'` canonical, zero `'The Arts'` alias); `Editorial` default `"no"`; `Mature content` default `"no"`; `illustration` defaults `"yes"` for vectors (`.svg`, `.eps`, `.ai`) else `"no"` (all overridable via `platform_meta`). | Supports `.eps`, `.jpg`, `.jpeg`, `.tiff`, `.tif`, `.mov`, `.mp4`. |
| **123RF** | `123rf_export.csv` | `oldfilename,"123rf_filename","description","keywords","country"` | `123rf_filename` `""`; `description` <= 200 chars; max **50** keywords; `country` resolves per-item `platform_meta.country_123rf` fallback setting/default `"ID"`. | Supports `.eps`, `.jpg`, `.jpeg`, `.mov`, `.mp4`, `.wmv`, `.avi`, `.m2ts`. |
| **Vecteezy** | `vecteezy_export.csv` | `Filename,Title,Description,Keywords,License,Id` | Physical CSV keeps exact **6 columns** (`Id` always `""`; omitted in the in-app `Results -> CSV` preview table); `Title` <= 200 chars (`:` -> ` -`, ends with `.`); `Description` <= 200 chars; keywords lowercased & standalone `"vector"`/`"vectors"` stripped; `License` in `"pro"`, `"free"`, `"editorial"` (default `"pro"`). | Supports `.eps`, `.ai`, `.svg`, `.jpg`, `.jpeg`, `.png`, `.mp4`, `.mov`. |
| **Depositphotos** | `depositphotos_export.csv` | `Filename,description,Keywords,Nudity,Editorial` | `csv.writer` (`QUOTE_MINIMAL`); canonical **5-column** format; max **50** keywords; `Nudity` default `"no"`; `Editorial` default `"no"` (both overridable via `platform_meta`). | Supports `.eps`, `.ai`, `.jpg`, `.jpeg`, `.png`, `.mov`, `.mp4`, `.mpg`, `.mpeg`, `.avi`, `.wmv`, `.asf`, `.dv`, `.flv`. |
| **Miri Canvas** | `miri_canvas_export.csv` | `fileName,"uniqueId","elementName","keywords","tier","contentType"` | Physical CSV keeps all 6 columns (`uniqueId` always `""`; omitted in `Results -> CSV` preview table UI); `fileName` extension stripped; `elementName` <= 100 chars; max **25** keywords joined with `", "`; `tier` in `"Premium"`/`"Standard"` (default `"Premium"`); `contentType` in `"Photo"`, `"Photo (cut-out)"`, `"SVG element"`, `"PNG element"`, `"Background"`, `"Video"`, `"None"` (auto-detected from extension unless overridden, e.g. `.mp4` -> `"Video"`). | Supports `.svg`, `.jpg`, `.jpeg`, `.png`, `.mp4`, `.gif`. |

> [!IMPORTANT]
> **Cross-Platform Behavior & Depositphotos Official Rules**:
> - **Depositphotos Web Spec (verified from official guide & sample CSV)**: UTF-8 encoding; case-insensitive column headers (`Filename` mandatory + at least one other column: `Description`, `Keywords` up to 50, `Editorial`, `Nudity`, optional `Releases`, plus audio-only `Audiotype`/`Genre`/`Instrument`/`Mood`); booleans accept `yes`/`y`/`1`/`true` (positive) or `no`/`n`/`0`/`false`/empty string (negative); field values must use English letters, digits, and spaces and are trimmed on import.
> - `write_to_platform_csvs()` must surface `PermissionError` (e.g., file open in Excel) and partial platform failures instead of swallowing exceptions.
> - CSV `Title` must remain decoupled from filesystem collision renames (` (1)` suffixes must not leak into platform CSV titles).
> - Multi-word keywords containing spaces (e.g., `"railway station"`) must preserve spaces intact across all 6 CSV files and EXIF tags; keyword deduplication is case-insensitive while preserving first-seen casing.

---

## 2. Adobe Stock Category Mapping: CSV (`1..21`) vs Web DOM (`10001..10988`)

Verified 1-to-1 against `RJ_AIO_Metadata/src/services/AiPrompt.js`. Adobe Stock **CSV uploads** require `"1"`..`"21"`, whereas web DOM dropdowns use `"10001"`..`"10988"`. **CSV export in `RJ_Auto_Metadata` must always emit `"1"`..`"21"`.**

| CSV ID | Web DOM ID | Canonical Category Label | Legacy Scorer Seed Terms (`for_adobestock.py`) |
| :---: | :---: | :--- | :--- |
| `1` | `10001` | Animals | `animal`, `wildlife`, `pet`, `dog`, `cat`, `bird`, `zoo`, `fish`, `insect` |
| `2` | `10092` | Buildings and Architecture | `building`, `architecture`, `house`, `skyscraper`, `tower`, `bridge`, `construction` |
| `3` | `10162` | Business | `business`, `office`, `work`, `professional`, `corporate`, `meeting`, `finance` |
| `4` | `10209` | Drinks | `drink`, `beverage`, `cocktail`, `coffee`, `tea`, `wine`, `beer`, `juice` |
| `5` | `10235` | The Environment | `environment`, `nature`, `ecology`, `green`, `sustainability`, `climate` |
| `6` | `10255` | States of Mind | `mind`, `emotion`, `feeling`, `psychology`, `mental`, `mood`, `expression` |
| `7` | `10283` | Food | `food`, `meal`, `cuisine`, `dish`, `cooking`, `restaurant`, `kitchen`, `chef` |
| `8` | `10432` | Graphic Resources | `graphic`, `design`, `abstract`, `pattern`, `texture`, `background`, `wallpaper` |
| `9` | `10486` | Hobbies and Leisure | `hobby`, `leisure`, `recreation`, `entertainment`, `fun`, `game`, `activity` |
| `10` | `10556` | Industry | `industry`, `factory`, `manufacturing`, `production`, `machinery`, `industrial` |
| `11` | `10584` | Landscapes | `landscape`, `scenery`, `vista`, `panorama`, `mountain`, `sea`, `beach`, `sky` |
| `12` | `10631` | Lifestyle | `lifestyle`, `living`, `daily`, `routine`, `home`, `family`, `domestic` |
| `13` | `10683` | People | `people`, `person`, `human`, `man`, `woman`, `child`, `portrait`, `face` |
| `14` | `10733` | Plants and Flowers | `plant`, `flower`, `tree`, `garden`, `botanical`, `floral`, `leaf`, `forest` |
| `15` | `10778` | Culture and Religion | `culture`, `religion`, `tradition`, `ritual`, `ceremony`, `belief`, `faith` |
| `16` | `10797` | Science | `science`, `research`, `laboratory`, `experiment`, `technology`, `innovation` |
| `17` | `10834` | Social Issues | `social`, `issue`, `problem`, `society`, `community`, `political`, `protest` |
| `18` | `10868` | Sports | `sport`, `athletic`, `game`, `competition`, `match`, `fitness`, `exercise` |
| `19` | `10927` | Technology | `technology`, `digital`, `computer`, `electronic`, `device`, `gadget`, `tech` |
| `20` | `10958` | Transport | `transport`, `vehicle`, `car`, `train`, `airplane`, `ship`, `traffic`, `travel` |
| `21` | `10988` | Travel | `travel`, `tourism`, `vacation`, `holiday`, `trip`, `journey`, `destination` |

---

## 3. Shutterstock Category Sets (`RJ_AIO_Metadata` Authoritative Reference)

Verified against `RJ_AIO_Metadata/src/services/AiPrompt.js` (`SHUTTERSTOCK_PHOTO_CATEGORY_IDS` & `SHUTTERSTOCK_VIDEO_CATEGORY_IDS`):
- **Photo / Vector / Illustration**: **26** categories.
- **Video**: **19** categories (strictly excludes **7** image-only categories: `Abstract`, `Beauty/Fashion`, `Celebrities`, `Interiors`, `Miscellaneous`, `Parks/Outdoor`, `Vintage`; note `Transportation` ID differs in DOM `0` vs `19`, while CSV uses category string names).
- **Arts Naming (`Arts`)**: Cross-checked directly against live Shutterstock Photo (`26`) and Video (`19`) DOM (`data-testid="Arts"`, value `11`): canonical Shutterstock label is strictly **`Arts`** across all v4 backend, frontend, and CSV schemas.

| Canonical v4 Category Name | Photo / Vector (`26`) | Video (`19`) | Legacy CSV `allowed_image` (`20`) | AIO DOM ID (Photo / Video) |
| :--- | :---: | :---: | :---: | :---: |
| `Abstract` | `[YES]` | `[NO]` *(image-only)* | `[YES]` | `26` / `—` |
| `Animals/Wildlife` | `[YES]` | `[YES]` | `[YES]` | `1` / `1` |
| `Arts` | `[YES]` | `[YES]` | `[YES]` (`Arts`) | `11` / `11` |
| `Backgrounds/Textures` | `[YES]` | `[YES]` | `[YES]` | `3` / `3` |
| `Beauty/Fashion` | `[YES]` | `[NO]` *(image-only)* | `[YES]` | `27` / `—` |
| `Buildings/Landmarks` | `[YES]` | `[YES]` | `[YES]` | `2` / `2` |
| `Business/Finance` | `[YES]` | `[YES]` | `[YES]` | `4` / `4` |
| `Celebrities` | `[YES]` | `[NO]` *(image-only)* | `[NO]` | `31` / `—` |
| `Education` | `[YES]` | `[YES]` | `[YES]` | `5` / `5` |
| `Food and drink` | `[YES]` | `[YES]` | `[YES]` | `6` / `6` |
| `Healthcare/Medical` | `[YES]` | `[YES]` | `[YES]` | `7` / `7` |
| `Holidays` | `[YES]` | `[YES]` | `[NO]` | `8` / `8` |
| `Industrial` | `[YES]` | `[YES]` | `[YES]` | `10` / `10` |
| `Interiors` | `[YES]` | `[NO]` *(image-only)* | `[NO]` | `21` / `—` |
| `Miscellaneous` | `[YES]` | `[NO]` *(image-only)* | `[NO]` | `22` / `—` |
| `Nature` *(video fallback)* | `[YES]` | `[YES]` | `[YES]` | `12` / `12` |
| `Objects` | `[YES]` | `[YES]` | `[YES]` | `9` / `9` |
| `Parks/Outdoor` | `[YES]` | `[NO]` *(image-only)* | `[NO]` | `25` / `—` |
| `People` | `[YES]` | `[YES]` | `[YES]` | `13` / `13` |
| `Religion` | `[YES]` | `[YES]` | `[YES]` | `14` / `14` |
| `Science` | `[YES]` | `[YES]` | `[YES]` | `15` / `15` |
| `Signs/Symbols` | `[YES]` | `[YES]` | `[YES]` | `17` / `17` |
| `Sports/Recreation` *(fix `Recreaction`)* | `[YES]` | `[YES]` | `[YES]` | `18` / `18` |
| `Technology` | `[YES]` | `[YES]` | `[YES]` | `16` / `16` |
| `Transportation` | `[YES]` | `[YES]` | `[YES]` | `0` / `19` |
| `Vintage` | `[YES]` | `[NO]` *(image-only)* | `[NO]` | `24` / `—` |

> **Legacy Scoring Weights (`for_adobestock.py` and `for_shutterstock.py`)**:
> - `+3` per keyword where any category seed term is a substring of the lowercased keyword
> - `+5` if any category seed term appears in the lowercased title (evaluated once per category)
> - `+1` if any category seed term appears in the lowercased description (evaluated once per category)
> - Zero-score result: `""` for Adobe Stock & Shutterstock Image; `"Nature"` for Shutterstock Video.

---

## 4. Per-Platform Format Compatibility & Zero-Compatible Skip (`PLATFORM_SUPPORTED_EXTENSIONS`)

`csv_service.py` filters exported items per platform based on lowercase extension (`filter_items_for_platform`). When a platform has `0` compatible completed assets in a job, CSV creation is skipped (`skipped=True`, `row_count=0`, no empty CSV written on disk, and skipped platforms do not trigger `423 CSV_FILE_LOCKED`).

| Platform | Supported Extensions (`PLATFORM_SUPPORTED_EXTENSIONS`) |
| :--- | :--- |
| **Adobe Stock** | `.ai`, `.eps`, `.svg`, `.jpg`, `.jpeg`, `.png`, `.mov`, `.mp4`, `.mpg`, `.mpeg` |
| **Shutterstock** | `.eps`, `.jpg`, `.jpeg`, `.tiff`, `.tif`, `.mov`, `.mp4` |
| **123RF** | `.eps`, `.jpg`, `.jpeg`, `.mov`, `.mp4`, `.wmv`, `.avi`, `.m2ts` |
| **Vecteezy** | `.eps`, `.ai`, `.svg`, `.jpg`, `.jpeg`, `.png`, `.mp4`, `.mov` |
| **Depositphotos** | `.eps`, `.ai`, `.jpg`, `.jpeg`, `.png`, `.mov`, `.mp4`, `.mpg`, `.mpeg`, `.avi`, `.wmv`, `.asf`, `.dv`, `.flv` |
| **Miri Canvas** | `.svg`, `.jpg`, `.jpeg`, `.png`, `.mp4`, `.gif` |

---

## 5. Canonical Per-Item `JobItem.platform_meta` Keys

Per-item platform metadata overrides persist in `JobItem.platform_meta_json` (`JobItemOut.platform_meta` / `JobItemPatchRequest.platform_meta`).

| Platform | Canonical Key | Accepted Aliases | Allowed Values / Default |
| :--- | :--- | :--- | :--- |
| **Adobe Stock** | `adobe_releases` | `releases_adobe_stock`, `adobe_stock_releases`, `releases` | Free text (`""` default) |
| **Shutterstock** | `shutterstock_editorial` | `editorial_shutterstock` | `"no"` (default) / `"yes"` |
| **Shutterstock** | `shutterstock_editorial_location` | `editorial_location` | Free text (`"City, State / Country"`, used when `shutterstock_editorial="yes"`) |
| **Shutterstock** | `shutterstock_editorial_date` | `editorial_date` | ISO `YYYY-MM-DD` (formatted as `Month Day Year` in Shutterstock CSV dateline) |
| **Shutterstock** | `shutterstock_mature` | `shutterstock_mature_content`, `mature_content_shutterstock`, `mature_shutterstock` | `"no"` (default) / `"yes"` |
| **Shutterstock** | `shutterstock_illustration` | `illustration_shutterstock` | `"yes"` for vectors (`.svg`, `.eps`, `.ai`), else `"no"` |
| **123RF** | `country_123rf` | `123rf_country` | ISO 3166-1 alpha-2 uppercase (`"ID"` default) |
| **Vecteezy** | `vecteezy_license` | `license_vecteezy` | `"pro"` (default) / `"free"` / `"editorial"` |
| **Depositphotos** | `depositphotos_nudity` | `nudity_depositphotos` | `"no"` (default) / `"yes"` |
| **Depositphotos** | `depositphotos_editorial` | `editorial_depositphotos` | `"no"` (default) / `"yes"` |
| **Miri Canvas** | `miricanvas_tier` | `tier_miricanvas` | `"Premium"` (default) / `"Standard"` |
| **Miri Canvas** | `miricanvas_content_type` | `content_type_miricanvas`, `miricanvas_contenttype` | `"Photo"`, `"Photo (cut-out)"`, `"SVG element"`, `"PNG element"`, `"Background"`, `"Video"`, `"None"` (auto-detected from extension if omitted; `.mp4`/video -> `"Video"`) |
