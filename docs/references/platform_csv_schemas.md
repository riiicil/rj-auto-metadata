# Platform CSV Schemas & Category Reference — RJ Auto Metadata

> **Purpose**: Authoritative compatibility reference for all 6 supported microstock CSV export platforms, category ID mappings (CSV vs Web DOM), and legacy sanitization contracts preserved or repaired in v4.

---

## 1. Platform CSV Export Matrix

| Platform | Output File | Header Row (Exact) | Quoting & Field Rules | Known Legacy Bugs to Fix in Phase 3.3 |
| :--- | :--- | :--- | :--- | :--- |
| **Adobe Stock** | `adobe_stock_export.csv` | `Filename,Title,Keywords,Category,Releases` | `csv.writer` (`QUOTE_MINIMAL`); `Title` <= 200 chars, keeps `:`, ends with `.`; `Category` numeric ID (`"1"`..`"21"`); `Releases` `""`. | `write_to_platform_csvs_safe()` comments out its `return` (`None` -> silent `False` in wrapper); `auto_kategori` discards AI category; `.` stripped before `rfind('.')`. |
| **Shutterstock** | `shutterstock_export.csv` | `Filename,Description,Keywords,Categories,Editorial,Mature content,illustration` | `csv.writer` (`QUOTE_MINIMAL`); `Description` <= 200 chars (legacy clamp); `Editorial` `"no"`; `Mature content` `""`; `illustration` `"yes"` if vector else `""`. | Ignores AI `shutterstock_category`; computes category even when `auto_kategori_enabled=False`; video fallback returns `"Nature"`. |
| **123RF** | `123rf_export.csv` | `oldfilename,"123rf_filename","description","keywords","country"` | `123rf_filename` `""`; `description` <= 200 chars; `country` defaults `"ID"` (make configurable in v4). | Bypasses `csv.writer` (unquoted `oldfilename` breaks on commas in filenames). |
| **Vecteezy** | `vecteezy_export.csv` | `Filename,Title,Description,Keywords,License,Id` | `Title` <= 200 chars (`:` -> ` -`, ends with `.`); `Description` <= 200 chars; keywords lowercased & `"vector"` stripped; `License` `"pro"`; `Id` `""`. | Bypasses `csv.writer` (unquoted `Filename`); substring `re.sub(r'vector', ...)` corrupts `"vectorized"` -> `"ized"`; string branch leaves `, , ` gaps. |
| **Depositphotos** | `depositphotos_export.csv` | `Filename,description,Keywords,Nudity,Editorial` | `csv.writer` (`QUOTE_MINIMAL`); `Nudity` `"no"`; `Editorial` `"no"`. | Legacy `README.md` listed 7 columns (`Title`, `Category` included) vs actual 5 columns in code (see `ADR-006`). |
| **Miri Canvas** | `miri_canvas_export.csv` | `fileName,"uniqueId","elementName","keywords","tier","contentType"` | `fileName` extension stripped (`os.path.splitext(filename)[0]`); `elementName` <= 100 chars; max **25** comma-joined keywords; `tier` `"Premium"`; `uniqueId` & `contentType` `""`. | Bypasses `csv.writer` (unquoted `fileName`, unescaped quotes in `elementName`/`keywords`); erroneously runs Vecteezy title & `"vector"` keyword stripping. |

> [!IMPORTANT]
> **Cross-Platform Legacy Behavior to Preserve & Tighten**:
> - `write_to_platform_csvs()` must surface `PermissionError` (e.g., file open in Excel) and partial platform failures instead of swallowing exceptions.
> - CSV `Title` must remain decoupled from filesystem collision renames (` (1)` suffixes must not leak into platform CSV titles).
> - Multi-word keywords containing spaces (e.g., `"railway station"`) must preserve spaces intact across all 6 CSV files and EXIF tags.
> - Keyword deduplication must be case-insensitive while preserving original casing of the first occurrence.

---

## 2. Adobe Stock Category Mapping: CSV (`1..21`) vs Web DOM (`10001..10988`)

Adobe Stock **CSV uploads** require the numeric string `"1"` through `"21"`, whereas browser-extension DOM dropdowns (`RJ_AIO_Metadata/src/services/AiPrompt.js`) use `"10001"` through `"10988"`. **CSV export in `RJ_Auto_Metadata` must always emit `"1"`..`"21"` (never `10001..10988`).**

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

## 3. Shutterstock Category Sets (Image vs Video)

| Category Name (`for_shutterstock.py`) | Image Scorer (`for_shutterstock.py`) | Legacy CSV `allowed_image` (`csv_exporter.py`) | Video (`for_shutterstock.py` & `allowed_video`) |
| :--- | :---: | :---: | :---: |
| `Abstract` | `[YES]` | `[YES]` | `[NO]` |
| `Animals/Wildlife` | `[YES]` | `[YES]` | `[YES]` |
| `Arts` *(DOM uses `The Arts` — see `ADR-006`)* | `[YES]` | `[YES]` | `[YES]` |
| `Backgrounds/Textures` | `[YES]` | `[YES]` | `[YES]` |
| `Beauty/Fashion` | `[YES]` | `[YES]` | `[NO]` |
| `Buildings/Landmarks` | `[YES]` | `[YES]` | `[YES]` |
| `Business/Finance` | `[YES]` | `[YES]` | `[YES]` |
| `Celebrities` | `[YES]` | `[NO]` | `[NO]` |
| `Education` | `[YES]` | `[YES]` | `[YES]` |
| `Food and drink` | `[YES]` | `[YES]` | `[YES]` |
| `Healthcare/Medical` | `[YES]` | `[YES]` | `[YES]` |
| `Holidays` | `[YES]` | `[NO]` | `[YES]` |
| `Industrial` | `[YES]` | `[YES]` | `[YES]` |
| `Interiors` | `[YES]` | `[NO]` | `[NO]` |
| `Miscellaneous` | `[YES]` | `[NO]` | `[NO]` |
| `Nature` *(video zero-match fallback)* | `[YES]` | `[YES]` | `[YES]` |
| `Objects` | `[YES]` | `[YES]` | `[YES]` |
| `Parks/Outdoor` | `[YES]` | `[NO]` | `[NO]` |
| `People` | `[YES]` | `[YES]` | `[YES]` |
| `Religion` | `[YES]` | `[YES]` | `[YES]` |
| `Science` | `[YES]` | `[YES]` | `[YES]` |
| `Signs/Symbols` | `[YES]` | `[YES]` | `[YES]` |
| `Sports/Recreation` *(fix prompt typo `Recreaction`)* | `[YES]` | `[YES]` | `[YES]` |
| `Technology` | `[YES]` | `[YES]` | `[YES]` |
| `Transportation` | `[YES]` | `[YES]` | `[YES]` |
| `Vintage` | `[YES]` | `[NO]` | `[NO]` |

> **Legacy Scoring Weights (`for_adobestock.py` and `for_shutterstock.py`)**:
> - `+3` per keyword where any category seed term is a substring of the lowercased keyword
> - `+5` if any category seed term appears in the lowercased title (evaluated once per category)
> - `+1` if any category seed term appears in the lowercased description (evaluated once per category)
> - Zero-score result: `""` for Adobe Stock & Shutterstock Image; `"Nature"` for Shutterstock Video.
