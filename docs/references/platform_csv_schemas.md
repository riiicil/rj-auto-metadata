# Platform CSV Schemas & Category Reference — RJ Auto Metadata

> **Purpose**: Authoritative compatibility reference for all 6 supported microstock CSV export platforms, Depositphotos official web format rules, and `RJ_AIO_Metadata`-aligned Adobe Stock and Shutterstock category sets.

---

## 1. Platform CSV Export Matrix

| Platform | Output File | Header Row (Exact) | Quoting & Field Rules | Legacy Bugs to Fix in Phase 3.3 |
| :--- | :--- | :--- | :--- | :--- |
| **Adobe Stock** | `adobe_stock_export.csv` | `Filename,Title,Keywords,Category,Releases` | `csv.writer` (`QUOTE_MINIMAL`); `Title` <= 200 chars, keeps `:`, ends with `.`; `Category` numeric ID (`"1"`..`"21"`); `Releases` `""`. | `write_to_platform_csvs_safe()` comments out `return` (`None` -> silent `False` in wrapper); `auto_kategori` discards AI category; `.` stripped before `rfind('.')`. |
| **Shutterstock** | `shutterstock_export.csv` | `Filename,Description,Keywords,Categories,Editorial,Mature content,illustration` | `csv.writer` (`QUOTE_MINIMAL`); `Description` <= 200 chars (legacy clamp); `Categories` uses v4 canonical **26 Image / 19 Video** set (`'The Arts'` canonical, `'Arts'` alias); `Editorial` `"no"`; `Mature content` `""`; `illustration` `"yes"` if vector else `""`. | Ignores AI `shutterstock_category`; computes category even when `auto_kategori_enabled=False`; legacy `allowed_image` dropped 6 valid photo categories (`Celebrities`, `Holidays`, `Interiors`, `Miscellaneous`, `Parks/Outdoor`, `Vintage`). |
| **123RF** | `123rf_export.csv` | `oldfilename,"123rf_filename","description","keywords","country"` | `123rf_filename` `""`; `description` <= 200 chars; `country` defaults `"ID"` (configurable in v4). | Bypasses `csv.writer` (unquoted `oldfilename` breaks on commas in filenames). |
| **Vecteezy** | `vecteezy_export.csv` | `Filename,Title,Description,Keywords,License,Id` | `Title` <= 200 chars (`:` -> ` -`, ends with `.`); `Description` <= 200 chars; keywords lowercased & `"vector"` stripped; `License` `"pro"`; `Id` `""`. | Bypasses `csv.writer` (unquoted `Filename`); substring `re.sub(r'vector', ...)` corrupts `"vectorized"` -> `"ized"`; string branch leaves `, , ` gaps. |
| **Depositphotos** | `depositphotos_export.csv` | `Filename,description,Keywords,Nudity,Editorial` | `csv.writer` (`QUOTE_MINIMAL`); canonical **5-column** format confirmed from official Depositphotos CSV tool docs & sample; max **50** keywords; `Nudity` `"no"` (`false`/`0`/`no`); `Editorial` `"no"`. | Legacy `README.md` erroneously listed 7 columns (`Title`, `Category`) not used by Depositphotos CSV uploader. |
| **Miri Canvas** | `miri_canvas_export.csv` | `fileName,"uniqueId","elementName","keywords","tier","contentType"` | `fileName` extension stripped (`os.path.splitext(filename)[0]`); `elementName` <= 100 chars; max **25** comma-joined keywords; `tier` `"Premium"`; `uniqueId` & `contentType` `""`. | Bypasses `csv.writer` (unquoted `fileName`, unescaped quotes in `elementName`/`keywords`); erroneously runs Vecteezy title & `"vector"` keyword stripping. |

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
- **Arts Naming (`The Arts` vs legacy `Arts`)**: `RJ_AIO_Metadata` uses `'The Arts'`; v4 normalizes `'Arts'` -> `'The Arts'` on Phase 3.3 cutover while Phase 0 baseline tests retain legacy `for_shutterstock.py` `'Arts'`.

| Canonical v4 Category Name | Photo / Vector (`26`) | Video (`19`) | Legacy CSV `allowed_image` (`20`) | AIO DOM ID (Photo / Video) |
| :--- | :---: | :---: | :---: | :---: |
| `Abstract` | `[YES]` | `[NO]` *(image-only)* | `[YES]` | `26` / `—` |
| `Animals/Wildlife` | `[YES]` | `[YES]` | `[YES]` | `1` / `1` |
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
| `The Arts` *(legacy alias `Arts`)* | `[YES]` | `[YES]` | `[YES]` (`Arts`) | `11` / `11` |
| `Transportation` | `[YES]` | `[YES]` | `[YES]` | `0` / `19` |
| `Vintage` | `[YES]` | `[NO]` *(image-only)* | `[NO]` | `24` / `—` |

> **Legacy Scoring Weights (`for_adobestock.py` and `for_shutterstock.py`)**:
> - `+3` per keyword where any category seed term is a substring of the lowercased keyword
> - `+5` if any category seed term appears in the lowercased title (evaluated once per category)
> - `+1` if any category seed term appears in the lowercased description (evaluated once per category)
> - Zero-score result: `""` for Adobe Stock & Shutterstock Image; `"Nature"` for Shutterstock Video.
